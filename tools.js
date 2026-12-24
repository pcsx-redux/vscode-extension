'use strict'

const vscode = require('vscode')
const util = require('node:util')
const execFileAsync = require('node:child_process').execFile
const execFile = util.promisify(execFileAsync)
const terminal = require('./terminal.js')
const pcsxRedux = require('./pcsx-redux.js')
const splashEdit = require('./splashedit.js')
const fs = require('fs-extra')
const which = require('which')
const downloader = require('./downloader.js')
const unzipper = require('unzipper')
const path = require('node:path')
const axios = require('axios')
const os = require('node:os')

const mipsVersion = '16.2.0'

function githubApi(endpoint) {
  return axios.get('https://api.github.com/repos/' + endpoint, {
    headers: { Accept: 'application/vnd.github+json' }
  })
}

let globalStorageUri
let requiresReboot = false

async function checkInstalled(name) {
  const tool = tools[name]
  if (tool.installed === undefined) {
    if (tool.check) {
      tool.installed = await tool.check()
    } else if (tool.type === 'extension') {
      tool.installed = vscode.extensions.getExtension(tool.id) !== undefined
    } else if (tool.type === 'archive') {
      tool.installed = await checkLocalFile(tool.filename)
    }
  }
  return tool.installed
}

async function findCommand(commands, args) {
  for (const command of commands) {
    try {
      await execFile(command, args)
    } catch (error) {
      continue
    }
    return command
  }
  return null
}

async function checkCommands(commands, args) {
  return (await findCommand(commands, args)) !== null
}

// Debian's plain gdb only knows the host, and ships the MIPS-capable build as
// gdb-multiarch. Arch has no gdb-multiarch, but its plain gdb is built with every
// target. So on Linux, ask each candidate to switch to the R3000 rather than
// trusting its name.
async function findMipsGdb() {
  if (process.platform === 'darwin') return findCommand(['gdb'], ['--version'])
  if (process.platform !== 'linux') {
    return findCommand(['gdb-multiarch'], ['--version'])
  }
  return findCommand(
    ['gdb-multiarch', 'gdb'],
    ['--batch', '-nx', '-ex', 'set architecture mips:3000']
  )
}

// Windows gets the same prebuilt archives mips.ps1 installs, unpacked under the
// extension's own storage, and psxDev.toolchainPath pointing at them. Its bin/
// directory is put on PATH for the extension host and for every terminal and
// task VS Code starts, so nothing needs to edit the user's PATH or reboot.
const mipsGdbVersion = '17.2'
const mipsBaseURL = 'https://static.grumpycoder.net/pixel/mips/'
const gdbBaseURL = 'https://static.grumpycoder.net/pixel/gdb-multiarch-windows/'
let environmentCollection
// null until the first call, so activation always rewrites the collection: VS Code
// persists it across reloads, and the setting may have changed in between.
let appliedToolchainBin = null
// Whether process.env.PATH holds an entry this extension put there. A bin that was
// already on the user's PATH is left alone in both directions.
let addedToolchainBin = false
let win32ToolchainInstall

function toolchainBin() {
  const root = vscode.workspace.getConfiguration('psxDev').get('toolchainPath')
  return root ? path.join(root, 'bin') : undefined
}

function applyToolchainPath() {
  const bin = toolchainBin()
  if (bin === appliedToolchainBin) return
  const entries = (process.env.PATH || '').split(path.delimiter)
  if (addedToolchainBin) {
    const index = entries.indexOf(appliedToolchainBin)
    if (index !== -1) entries.splice(index, 1)
  }
  addedToolchainBin = !!bin && !entries.includes(bin)
  if (addedToolchainBin) entries.unshift(bin)
  process.env.PATH = entries.join(path.delimiter)
  if (environmentCollection) {
    environmentCollection.delete('PATH')
    if (bin) environmentCollection.prepend('PATH', bin + path.delimiter)
  }
  appliedToolchainBin = bin
  for (const name of ['toolchain', 'gdb', 'make']) tools[name].installed = undefined
}

// Write the setting where toolchainBin() reads it: a workspace value shadows the
// global one, so updating only the global value would leave it unused.
async function setToolchainPath(root) {
  const config = vscode.workspace.getConfiguration('psxDev')
  const current = config.inspect('toolchainPath') || {}
  const target =
    current.workspaceValue !== undefined
      ? vscode.ConfigurationTarget.Workspace
      : vscode.ConfigurationTarget.Global
  await config.update('toolchainPath', root, target)
}

async function installWin32Toolchain() {
  if (!win32ToolchainInstall) {
    win32ToolchainInstall = (async () => {
      const root = vscode.Uri.joinPath(
        globalStorageUri,
        'mips',
        mipsVersion
      ).fsPath
      await downloader.downloadFile(
        mipsBaseURL + 'g++-mipsel-none-elf-' + mipsVersion + '.zip',
        root,
        true
      )
      await downloader.downloadFile(
        gdbBaseURL + 'gdb-multiarch-' + mipsGdbVersion + '.zip',
        root,
        true
      )
      await setToolchainPath(root)
      applyToolchainPath()
    })().finally(() => {
      win32ToolchainInstall = undefined
    })
  }
  return win32ToolchainInstall
}

// Without brew there is no packaged mipsel-none-elf toolchain for most Linux
// distributions (Arch's AUR packages are gone), so build it from source with
// nugget's spawn-compiler.sh, installed under the extension's storage the
// same way the Windows archives are.
const spawnCompilerURL =
  'https://raw.githubusercontent.com/pcsx-redux/nugget/main/tools/linux-mips/spawn-compiler.sh'

// gcc's build and spawn-compiler.sh's unquoted PREFIX both break on a path with
// spaces, which the storage path has under "Code - OSS".
function linuxToolchainBase() {
  const storage = globalStorageUri.fsPath
  if (!/\s/.test(storage)) return storage
  const base = path.join(os.homedir(), '.local', 'share', 'psx-dev')
  if (/\s/.test(base)) {
    throw new Error('No path without spaces to build the MIPS toolchain in.')
  }
  return base
}

let linuxToolchainBuild

function buildLinuxToolchain() {
  if (!linuxToolchainBuild) {
    linuxToolchainBuild = runLinuxToolchainBuild().finally(() => {
      linuxToolchainBuild = undefined
    })
  }
  return linuxToolchainBuild
}

async function runLinuxToolchainBuild() {
  if (await checkInstalled('pacman')) {
    await terminal.run(
      'sudo',
      ['pacman', '-S', '--needed', 'base-devel', 'wget'],
      { message: 'Installing the build dependencies requires root privileges.' }
    )
  } else if (await checkInstalled('apt')) {
    await terminal.run('sudo', ['apt', 'install', 'build-essential', 'wget'], {
      message: 'Installing the build dependencies requires root privileges.'
    })
  }
  const base = linuxToolchainBase()
  const root = path.join(base, 'mips', mipsVersion)
  const build = path.join(base, 'mips-build')
  const script = path.join(build, 'spawn-compiler.sh')
  await fs.remove(build)
  await downloader.downloadFile(spawnCompilerURL, script)
  await terminal.run('sh', [script], {
    cwd: build,
    env: { PREFIX: root },
    message: 'Building the MIPS toolchain from source. This takes a while.'
  })
  await fs.remove(build)
  await setToolchainPath(root)
  applyToolchainPath()
}

async function installToolchain() {
  switch (process.platform) {
    case 'win32':
      try {
        await installWin32Toolchain()
      } catch (error) {
        vscode.window.showErrorMessage(
          'An error occurred while installing the MIPS toolchain. Please install it manually.'
        )
        throw error
      }
      break
    case 'linux':
      try {
        if (await checkInstalled('brew')) {
          await terminal.run('brew', [
            'install',
            'pcsx-redux/mips/mipsel-none-elf-binutils',
            'pcsx-redux/mips/mipsel-none-elf-gcc'
          ])
        } else {
          await buildLinuxToolchain()
        }
      } catch (error) {
        vscode.window.showErrorMessage(
          'An error occurred while installing the MIPS toolchain. Please install it manually.'
        )
        throw error
      }
      break
    case 'darwin':
      try {
        if (await checkInstalled('brew')) {
          await terminal.run('brew', [
            'install',
            'pcsx-redux/mips/mipsel-none-elf-binutils',
            'pcsx-redux/mips/mipsel-none-elf-gcc'
          ])
        } else {
          await terminal.run('/bin/bash', [
            '-c',
            '/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"'
          ])
          requiresReboot = true
          vscode.window.showInformationMessage(
            'Installing the Brew tool requires a reboot. Please reboot your computer before proceeding further.'
          )
        }
      } catch (error) {
        vscode.window.showErrorMessage(
          'An error occurred while installing the MIPS toolchain. Please install it manually.'
        )
        throw error
      }
      break
    default:
      vscode.window.showErrorMessage(
        'Your platform is not supported by this extension. Please install the MIPS toolchain manually.'
      )
      throw new Error('Unsupported platform')
  }
}

async function installGDB() {
  switch (process.platform) {
    case 'win32':
      try {
        await installWin32Toolchain()
      } catch (error) {
        vscode.window.showErrorMessage(
          'An error occurred while installing GDB Multiarch. Please install it manually.'
        )
        throw error
      }
      break
    case 'linux':
      try {
        if (await checkInstalled('apt')) {
          await terminal.run('sudo', ['apt', 'install', 'gdb-multiarch'], {
            message: 'Installing GDB Multiarch requires root privileges.'
          })
        } else if (await checkInstalled('pacman')) {
          await terminal.run('sudo', ['pacman', '-S', '--needed', 'gdb'], {
            message: 'Installing GDB requires root privileges.'
          })
        } else if (await checkInstalled('brew')) {
          await terminal.run('brew', ['install', 'gdb-multiarch'])
        } else {
          vscode.window.showErrorMessage(
            'Your Linux distribution is not supported. You need to install the MIPS toolchain manually. Alternatively, you can install linuxbrew, and refresh this panel.'
          )
          throw new Error('Unsupported platform')
        }
      } catch (error) {
        vscode.window.showErrorMessage(
          'An error occurred while installing GDB Multiarch. Please install it manually.'
        )
        throw error
      }
      break
    case 'darwin':
      try {
        if (await checkInstalled('brew')) {
          await terminal.run('brew', ['install', 'gdb'])
        } else {
          await terminal.run('/bin/bash', [
            '-c',
            '/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"'
          ])
          requiresReboot = true
          vscode.window.showInformationMessage(
            'Installing the Brew tool requires a reboot. Please reboot your computer before proceeding further.'
          )
        }
      } catch (error) {
        vscode.window.showErrorMessage(
          'An error occurred while installing GDB Multiarch. Please install it manually. Alternatively, you can install linuxbrew, and refresh this panel.'
        )
        throw error
      }
      break
    default:
      vscode.window.showErrorMessage(
        'Your platform is not supported by this extension. Please install GDB Multiarch manually.'
      )
      throw new Error('Unsupported platform')
  }
}

async function installMake() {
  switch (process.platform) {
    case 'win32':
      try {
        await installWin32Toolchain()
      } catch (error) {
        vscode.window.showErrorMessage(
          'An error occurred while installing GNU Make. Please install it manually.'
        )
        throw error
      }
      break
    case 'linux':
      try {
        if (await checkInstalled('apt')) {
          await terminal.run('sudo', ['apt', 'install', 'build-essential'], {
            message: 'Installing GNU Make requires root privileges.'
          })
        } else {
          vscode.window.showErrorMessage(
            'Your Linux distribution is not supported. You need to install the MIPS toolchain manually.'
          )
          throw new Error('Unsupported platform')
        }
      } catch (error) {
        vscode.window.showErrorMessage(
          'An error occurred while installing GNU Make. Please install it manually.'
        )
        throw error
      }
      break
    default:
      vscode.window.showErrorMessage(
        'Your platform is not supported by this extension. Please install GNU Make manually.'
      )
      throw new Error('Unsupported platform')
  }
}

// xmake publishes a standalone single-binary bundle per platform, which needs no
// installer and no PATH change. There is no linux arm64 one, so that case falls
// back to a package manager.
const xmakeBundles = {
  win32_x64: 'win64.exe',
  win32_ia32: 'win32.exe',
  win32_arm64: 'arm64.exe',
  linux_x64: 'linux.x86_64',
  darwin_x64: 'macos.x86_64',
  darwin_arm64: 'macos.arm64'
}

function xmakeBundleSuffix() {
  return xmakeBundles[process.platform + '_' + process.arch]
}

function xmakeBinaryPath() {
  return vscode.Uri.joinPath(
    globalStorageUri,
    'xmake',
    process.platform === 'win32' ? 'xmake.exe' : 'xmake'
  ).fsPath
}

function configuredXMakePath() {
  return vscode.workspace.getConfiguration('psxDev').get('xmakePath') || 'xmake'
}

async function installXMake() {
  const suffix = xmakeBundleSuffix()
  if (suffix === undefined) {
    // No bundle for this platform, so fall back to a package manager and to
    // whatever PATH the user ends up with.
    try {
      if (await checkInstalled('brew')) {
        await terminal.run('brew', ['install', 'xmake'])
      } else if (await checkInstalled('apt')) {
        await terminal.run('sudo', ['apt', 'install', 'xmake'], {
          message: 'Installing xmake requires root privileges.'
        })
      } else {
        vscode.window.showErrorMessage(
          'There is no standalone xmake build for your platform. You need to install xmake manually.'
        )
        throw new Error('Unsupported platform')
      }
    } catch (error) {
      vscode.window.showErrorMessage(
        'An error occurred while installing xmake. Please install it manually.'
      )
      throw error
    }
    requiresReboot = true
    return
  }

  const release = await githubApi('xmake-io/xmake/releases/latest')
  const wanted = 'xmake-bundle-' + release.data.tag_name + '.' + suffix
  const asset = release.data.assets.find((asset) => asset.name === wanted)
  if (!asset) {
    vscode.window.showErrorMessage(
      'Could not find ' + wanted + ' in the latest xmake release. Please install xmake manually.'
    )
    return
  }
  const destination = xmakeBinaryPath()
  await downloader.downloadFile(asset.browser_download_url, destination)
  if (process.platform !== 'win32') await fs.chmod(destination, 0o775)
  await vscode.workspace
    .getConfiguration('psxDev')
    .update('xmakePath', destination, vscode.ConfigurationTarget.Global)
}

async function installCMake() {
  switch (process.platform) {
    case 'win32':
      const release = await githubApi('Kitware/CMake/releases/latest')
      const asset = release.data.assets.find((asset) => {
        return /^cmake-.*-windows-x86_64\.msi/.test(asset.name)
      })
      if (!asset) {
        vscode.window.showErrorMessage(
          'Could not find the latest CMake release. Please install it manually.'
        )
        return
      }
      const filename = path.join(
        os.tmpdir(),
        asset.browser_download_url.split('/').pop()
      )
      await downloader.downloadFile(asset.browser_download_url, filename)
      // Not in a terminal: VS Code doesn't see a windowed program exit there.
      await execFile('msiexec', ['/i', filename])
      requiresReboot = true
      break
    case 'linux':
      try {
        if (await checkInstalled('apt')) {
          await terminal.run('sudo', ['apt', 'install', 'cmake'], {
            message: 'Installing CMake requires root privileges.'
          })
        } else if (await checkInstalled('trizen')) {
          await terminal.run('trizen', ['-S', 'cmake'])
        } else if (await checkInstalled('brew')) {
          await terminal.run('brew', ['install', 'cmake'])
        } else {
          vscode.window.showErrorMessage(
            'Your Linux distribution is not supported. You need to install CMake manually. Alternatively, you can install linuxbrew, and refresh this panel.'
          )
          throw new Error('Unsupported platform')
        }
      } catch (error) {
        vscode.window.showErrorMessage(
          'An error occurred while installing CMake. Please install it manually.'
        )
        throw error
      }
      break
    case 'darwin':
      try {
        if (await checkInstalled('brew')) {
          await terminal.run('brew', ['install', 'cmake'])
        } else {
          await terminal.run('/bin/bash', [
            '-c',
            '/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"'
          ])
          requiresReboot = true
          vscode.window.showInformationMessage(
            'Installing the Brew tool requires a reboot. Please reboot your computer before proceeding further.'
          )
        }
      } catch (error) {
        vscode.window.showErrorMessage(
          'An error occurred while installing CMake. Please install it manually. Alternatively, you can install linuxbrew, and refresh this panel.'
        )
        throw error
      }
      break
    default:
      vscode.window.showErrorMessage(
        'Your platform is not supported by this extension. Please install CMake manually.'
      )
      throw new Error('Unsupported platform')
  }
}

async function installGit() {
  switch (process.platform) {
    case 'win32': {
      const release = await githubApi('git-for-windows/git/releases/latest')
      const asset = release.data.assets.find((asset) => {
        return /^Git-.*-64-bit\.exe/.test(asset.name)
      })
      if (!asset) {
        vscode.window.showErrorMessage(
          'Could not find the latest Git for Windows release. Please install it manually.'
        )
        return
      }
      const filename = path.join(
        os.tmpdir(),
        asset.browser_download_url.split('/').pop()
      )
      await downloader.downloadFile(asset.browser_download_url, filename)
      await execFile(filename)
      requiresReboot = true
      break
    }
    case 'linux':
      if (await checkInstalled('apt')) {
        return terminal.run('sudo', ['apt', 'install', 'git'], {
          message: 'Installing Git requires root privileges.'
        })
      }
    // eslint-disable-next-line no-fallthrough -- intentional
    default:
      return vscode.env.openExternal(
        vscode.Uri.parse('https://git-scm.com/downloads')
      )
  }
}

async function installPython() {
  switch (process.platform) {
    case 'win32':
      const tags = await githubApi('python/cpython/tags')
      let latestVersion = [3, 12, 0]
      for (const release of tags.data) {
        const match = /v(3)\.([0-9]+)\.([0-9]+)$/.exec(release.name)
        if (!match) {
          continue
        }
        const version = match.slice(1).map((value) => parseInt(value))
        if (version > latestVersion) {
          latestVersion = version
        }
      }
      const versionStr = latestVersion.join('.')
      const url = `https://python.org/ftp/python/${versionStr}/python-${versionStr}-amd64.exe`
      const filename = path.join(
        os.tmpdir(),
        url.split('/').pop()
      )
      await downloader.downloadFile(url, filename)
      await execFile(filename)
      requiresReboot = true
      break
    case 'linux':
      try {
        if (await checkInstalled('apt')) {
          await terminal.run('sudo', ['apt', 'install', 'python3'], {
            message: 'Installing Python requires root privileges.'
          })
        } else if (await checkInstalled('brew')) {
          await terminal.run('brew', ['install', 'python@3.12'])
        } else {
          vscode.window.showErrorMessage(
            'Your Linux distribution is not supported. You need to install Python manually. Alternatively, you can install linuxbrew, and refresh this panel.'
          )
          throw new Error('Unsupported platform')
        }
      } catch (error) {
        vscode.window.showErrorMessage(
          'An error occurred while installing Python. Please install it manually. Alternatively, you can install linuxbrew, and refresh this panel.'
        )
        throw error
      }
      break
    default:
      vscode.window.showErrorMessage(
        'Your platform is not supported by this extension. Please install Python manually.'
      )
      throw new Error('Unsupported platform')
  }
}

async function findPython() {
  switch (process.platform) {
    case 'win32':
      /*
       * We cannot simply run 'python --version' here as Windows ships by
       * default with fake (zero-byte) 'python' and 'python3' executables in its
       * PATH. These files are actually links to UWP apps, implemented using a
       * specific NTFS reparse tag. If Python is installed from the Microsoft
       * Store they behave as if they were symlinks to the actual executables;
       * if not, however, attempting to run them will result in the store
       * popping up and prompting the user to install Python.
       *
       * A kludge is thus needed here in order to prevent this from happening.
       * We run the non-empty executables found in PATH first, and only try the
       * empty ones if Windows lists a UWP Python package. This ensures both UWP
       * and non-UWP installs will be detected somewhat reliably.
       *
       * IMPORTANT: this assumes that the project's build system will also be
       * able to detect and ignore the fake executables (rather than e.g.
       * blindly executing 'python'). This is currently the case for the
       * CMake-based templates.
       */
      // Real executables first, the empty Store aliases only if none of them
      // runs: asking PowerShell about Store packages takes seconds.
      const aliases = []
      const runs = async (fullPath) => {
        try {
          // Fails on a Python 2, which also answers to --version.
          await execFile(fullPath, ['-c', 'import venv'])
          return true
        } catch (error) {
          return false
        }
      }
      for (const command of ['python3', 'python', 'py']) {
        // Without nothrow, a missing python3 (python.org's installer has none)
        // ends the search before python and py are tried.
        const matches =
          (await which(command, { all: true, nothrow: true })) || []
        for (const fullPath of matches) {
          const stats = await fs.stat(fullPath)
          if (!stats.size) aliases.push(fullPath)
          else if (await runs(fullPath)) return fullPath
        }
      }
      if (!aliases.length) return null
      try {
        const result = await execFile('powershell', [
          '-c',
          'Get-AppxPackage -Name PythonSoftwareFoundation.Python.*'
        ])
        if (result.stdout.trim() === '') return null
      } catch (error) {
        return null
      }
      for (const fullPath of aliases) {
        if (await runs(fullPath)) return fullPath
      }
      return null
    default:
      return await findCommand(['python3', 'python'], ['--version'])
  }
}

function unpackPsyq(destination) {
  const filename = vscode.Uri.joinPath(
    globalStorageUri,
    tools.psyq.filename
  ).fsPath

  return fs
    .createReadStream(filename)
    .pipe(unzipper.Parse())
    .on('entry', function (entry) {
      const fragments = entry.path.split('/')
      fragments.shift()
      const outputPath = path.join(destination, ...fragments)
      if (entry.type === 'Directory') {
        fs.mkdirSync(outputPath, { recursive: true })
        entry.autodrain()
      } else {
        entry.pipe(fs.createWriteStream(outputPath))
      }
    })
    .promise()
}

const tools = {
  apt: {
    type: 'internal',
    check: () => checkCommands(['apt-get'], ['--version'])
  },
  pacman: {
    type: 'internal',
    check: () => checkCommands(['pacman'], ['--version'])
  },
  trizen: {
    type: 'internal',
    check: () => checkCommands(['trizen'], ['--version'])
  },
  brew: {
    type: 'internal',
    install: 'https://brew.sh/',
    check: () => checkCommands(['brew'], ['--version'])
  },
  toolchain: {
    type: 'package',
    name: 'MIPS Toolchain',
    description: 'The toolchain used to compile code for the PlayStation 1',
    homepage: 'https://gcc.gnu.org/',
    install: installToolchain,
    check: () => checkCommands(
      ['mipsel-none-elf-g++'],
      ['--version']
    )
  },
  gdb: {
    type: 'package',
    name: 'GDB Multiarch',
    description: 'The tool to debug code for the PlayStation 1',
    homepage: 'https://www.sourceware.org/gdb/',
    install: installGDB,
    check: async () => (await findMipsGdb()) !== null
  },
  make: {
    type: 'package',
    name: 'GNU Make',
    description: 'Build code and various targets with this tool',
    homepage: 'https://www.gnu.org/software/make/',
    install: installMake,
    check: () => checkCommands(['make'], ['--version'])
  },
  cmake: {
    type: 'package',
    name: 'CMake',
    description: 'A more advanced building tool for projects that require it',
    homepage: 'https://cmake.org/',
    install: installCMake,
    check: () => checkCommands(['cmake'], ['--version'])
  },
  xmake: {
    type: 'package',
    name: 'xmake',
    description: 'A build system used by some of the project templates',
    homepage: 'https://xmake.io/',
    install: installXMake,
    // Either an xmake already on PATH or the standalone copy we downloaded; the
    // setting holds whichever one the generated tasks should call.
    check: () => checkCommands([configuredXMakePath()], ['--version'])
  },
  git: {
    type: 'package',
    name: 'Git',
    description:
      'Tool to maintain your code, and initialize your project templates',
    homepage: 'https://git-scm.com/',
    install: installGit,
    check: () => checkCommands(['git'], ['--version'])
  },
  python: {
    type: 'package',
    name: 'Python',
    description:
      'Python language runtime, required to run some project templates\' scripts',
    homepage: 'https://python.org/',
    install: installPython,
    check: async () => (await findPython()) !== null
  },
  clangd: {
    type: 'extension',
    name: 'clangd',
    description:
      'A VSCode extension providing code completion within VSCode, and other features',
    homepage:
      'https://marketplace.visualstudio.com/items?itemName=llvm-vs-code-extensions.vscode-clangd',
    id: 'llvm-vs-code-extensions.vscode-clangd'
  },
  cmaketools: {
    type: 'extension',
    name: 'CMake Tools extension',
    description:
      'A VSCode extension providing support for configuring and building CMake-based projects',
    homepage:
      'https://marketplace.visualstudio.com/items?itemName=ms-vscode.cmake-tools',
    id: 'ms-vscode.cmake-tools'
  },
  debugger: {
    type: 'extension',
    name: 'Debugger connector',
    description:
      'A VSCode extension to connect to the PlayStation 1 or an emulator, and debug your code',
    homepage:
      'https://marketplace.visualstudio.com/items?itemName=ms-vscode.cpptools',
    id: 'ms-vscode.cpptools'
  },
  mipsassembly: {
    type: 'extension',
    name: 'MIPS assembly extension',
    description:
      'A VSCode extension that provides syntax highlighting for MIPS assembly code',
    homepage:
      'https://marketplace.visualstudio.com/items?itemName=kdarkhan.mips',
    id: 'kdarkhan.mips'
  },
  psyq: {
    type: 'archive',
    name: 'Psy-Q SDK',
    description:
      'The original SDK made by Sony used to develop code for the PlayStation 1. Please note that you are not going to receive a license to use this SDK from Sony by downloading it, and so using it should be at your own risks.',
    homepage: 'https://github.com/pcsx-redux/psyq-converted',
    filename: 'psyq-4_7-converted-light-v2.zip',
    url: 'https://github.com/pcsx-redux/psyq-converted/releases/download/v4.7-2/psyq-4_7-converted-light-v2.zip',
    unpack: unpackPsyq
  },
  redux: {
    type: 'archive',
    name: 'PCSX-Redux',
    description:
      'A PlayStation 1 emulator focusing on development features, enabling you to debug your code easily.',
    homepage: 'https://pcsx-redux.consoledev.net/',
    launch: pcsxRedux.launch,
    install: pcsxRedux.install,
    check: pcsxRedux.check
  },
  splashedit: {
    type: 'archive',
    name: 'SplashEdit NG',
    description:
      'A scene editor for making PlayStation 1 games without setting up a compiler: build a scene, script it in Lua, press Play. There is only a nightly build so far.',
    homepage: 'https://github.com/psxsplash/splashedit-ng',
    nightly: true,
    launchable: true,
    launch: splashEdit.launch,
    install: splashEdit.install,
    check: splashEdit.check
  }
}

function checkLocalFile(filename) {
  return new Promise((resolve) => {
    filename = vscode.Uri.joinPath(globalStorageUri, filename).fsPath
    fs.access(filename, fs.constants.F_OK, (err) => {
      resolve(!err)
    })
  })
}

exports.refreshAll = async () => {
  for (const [, tool] of Object.entries(tools)) {
    if (tool.check) {
      try {
        tool.installed = await tool.check()
      } catch (error) {
        tool.installed = false
      }
    } else if (tool.type === 'extension') {
      tool.installed = vscode.extensions.getExtension(tool.id) !== undefined
    } else if (tool.type === 'archive') {
      tool.installed = await checkLocalFile(tool.filename)
    }
  }
  // Completes the walkthrough's "install the tools" step: what the PSYQo cube
  // needs to be created, built and run.
  const needed = ['git', 'make', 'toolchain', 'gdb', 'debugger', 'redux', 'clangd']
  if (needed.every((name) => tools[name].installed)) {
    vscode.commands.executeCommand('setContext', 'psxDev.toolsReady', true)
  }
  return tools
}

exports.list = tools

exports.setGlobalStorageUri = (uri) => {
  globalStorageUri = uri
  splashEdit.setGlobalStorageUri(uri)
}

// Called once at activation with the extension's environment variable collection,
// and again whenever psxDev.toolchainPath changes.
exports.applyToolchainPath = (collection) => {
  if (collection) environmentCollection = collection
  applyToolchainPath()
}

exports.findPython = findPython
exports.findMipsGdb = findMipsGdb

// The project templates' launch configurations call gdb-multiarch on Linux. Where
// the MIPS-capable gdb has another name (plain gdb on Arch), substitute it when the
// session starts, so nothing machine-specific is written into the project.
exports.resolveMipsGdb = async (configuration) => {
  if (
    process.platform === 'linux' &&
    configuration.miDebuggerPath === 'gdb-multiarch' &&
    !(await checkCommands(['gdb-multiarch'], ['--version']))
  ) {
    const gdb = await findMipsGdb()
    if (gdb) configuration.miDebuggerPath = gdb
  }
  return configuration
}

exports.install = async (toInstall, force) => {
  if (requiresReboot) {
    return true
  }
  // One tool that fails, or has no build for this system, doesn't stop the others.
  let failure
  for (const tool of toInstall) {
    if (!force && (await checkInstalled(tool))) continue
    try {
      if (tools[tool].install) {
        if (typeof tools[tool].install === 'string') {
          vscode.env.openExternal(vscode.Uri.parse(tools[tool].install))
        } else {
          await tools[tool].install(force)
        }
      } else if (tools[tool].type === 'extension') {
        const extensionId = tools[tool].id
        await vscode.commands.executeCommand(
          'workbench.extensions.installExtension',
          extensionId
        )
      } else if (tools[tool].type === 'archive') {
        await downloader.downloadFile(
          tools[tool].url,
          vscode.Uri.joinPath(globalStorageUri, tools[tool].filename).fsPath
        )
      }
    } catch (error) {
      // A terminal that exits nonzero rejects with no value at all.
      failure = failure || error || new Error('Installing ' + tool + ' failed.')
    }
  }
  if (failure) throw failure
  return requiresReboot
}

exports.maybeInstall = async (toInstall) => {
  const installed = await checkInstalled(toInstall)
  if (!installed && !requiresReboot) {
    return exports.install([toInstall])
  }
  return requiresReboot
}
