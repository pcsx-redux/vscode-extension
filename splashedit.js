'use strict'

const vscode = require('vscode')
const fs = require('fs-extra')
const path = require('node:path')
const util = require('node:util')
const execFile = util.promisify(require('node:child_process').execFile)
const downloader = require('./downloader.js')
const terminal = require('./terminal.js')

// SplashEdit NG only has a nightly release, one archive per system, with the
// editor, the psxsplash engine and PCSX-Redux inside.
const archives = {
  win32_x64: {
    url: 'https://github.com/psxsplash/splashedit-ng/releases/download/nightly/splashedit-windows.zip',
    binary: ['splashedit.exe']
  },
  linux_x64: {
    url: 'https://github.com/psxsplash/splashedit-ng/releases/download/nightly/splashedit-linux.tar.gz',
    binary: ['splashedit']
  },
  darwin_arm64: {
    url: 'https://github.com/psxsplash/splashedit-ng/releases/download/nightly/splashedit-macos.tar.gz',
    binary: ['SplashEdit.app', 'Contents', 'MacOS', 'splashedit']
  }
}

const archive = archives[process.platform + '_' + process.arch]

let globalStorageUri

function installDir() {
  return vscode.Uri.joinPath(globalStorageUri, 'splashedit-ng').fsPath
}

function binaryPath() {
  if (!archive) return undefined
  // Every archive holds a single "splashedit" directory.
  return path.join(installDir(), 'splashedit', ...archive.binary)
}

exports.setGlobalStorageUri = (uri) => {
  globalStorageUri = uri
}

exports.check = async () => {
  const binary = binaryPath()
  return binary !== undefined && fs.pathExists(binary)
}

// A second click while the download runs gets the same install, not a second one
// over the same staging directory.
let installing

exports.install = () => {
  installing ??= install().finally(() => {
    installing = undefined
  })
  return installing
}

async function install() {
  if (!archive) {
    throw new Error(
      'SplashEdit NG has builds for Windows and Linux on x86-64, and for macOS on Apple silicon.'
    )
  }
  const staging = installDir() + '.download'
  await fs.remove(staging)
  await fs.mkdirp(staging)
  if (archive.url.endsWith('.zip')) {
    await downloader.downloadFile(archive.url, staging, true)
  } else {
    const tarball = path.join(staging, 'splashedit.tar.gz')
    await downloader.downloadFile(archive.url, tarball)
    await execFile('tar', ['-xzf', tarball, '-C', staging])
    await fs.remove(tarball)
  }
  // The previous install is only replaced once the new one has unpacked. It moves
  // away whole, or not at all if Windows holds it because the editor is running.
  const previous = installDir() + '.old'
  if (await fs.pathExists(installDir())) {
    // Without an install in place, the leftover may be the only copy.
    await fs.remove(previous)
    try {
      await fs.rename(installDir(), previous)
    } catch (error) {
      await fs.remove(staging)
      throw new Error(
        'Could not replace SplashEdit NG. Close it, then download again.',
        { cause: error }
      )
    }
  }
  try {
    await fs.rename(staging, installDir())
  } catch (error) {
    if (await fs.pathExists(previous)) await fs.rename(previous, installDir())
    throw error
  }
  await fs.remove(previous)
}

exports.launch = async () => {
  const binary = binaryPath()
  // It is a windowed program on Windows, and VS Code doesn't see those exit in
  // a terminal.
  if (process.platform === 'win32') {
    return execFile(binary, [], { cwd: path.dirname(binary), maxBuffer: Infinity })
  }
  return terminal.run(binary, [], {
    name: 'SplashEdit NG',
    cwd: path.dirname(binary)
  })
}
