'use strict'

const os = require('node:os')
const path = require('node:path')
const fs = require('fs-extra')
const Mustache = require('mustache')
const { simpleGit } = require('simple-git')
const tools = require('./tools.js')
const terminal = require('./terminal.js')
const progressNotification = require('./progressnotification.js')
const book = require('./book.js')
const madnight = require('./madnight.js')

let extensionUri

function combine(a, b) {
  const arraysThatAreInFactObjects = {
    configurations: 'name',
    tasks: 'label',
    files: 'name',
    modules: 'name'
  }

  function arrayToObject(array, subKeyName) {
    const result = {}
    for (const item of array) {
      if (typeof item !== 'object') throw new Error('Invalid array.')
      const newObject = {}
      for (const key in item) {
        if (key !== subKeyName) {
          newObject[key] = item[key]
        }
      }
      result[item[subKeyName]] = newObject
    }
    return result
  }

  function objectToArray(object, subKeyName) {
    const result = []
    for (const key in object) {
      if (typeof object[key] !== 'object') throw new Error('Invalid object.')
      const newObject = {}
      newObject[subKeyName] = key
      for (const subKey in object[key]) {
        newObject[subKey] = object[key][subKey]
      }
      result.push(newObject)
    }
    return result
  }

  if (Array.isArray(a) && Array.isArray(b)) {
    return a.concat(b)
  } else if (typeof a === 'object' && typeof b === 'object') {
    const result = {}
    for (const key in a) {
      result[key] = a[key]
    }
    for (const key in b) {
      if (key in result) {
        if (
          Array.isArray(a[key]) &&
          Array.isArray(b[key]) &&
          key in arraysThatAreInFactObjects
        ) {
          const subKeyName = arraysThatAreInFactObjects[key]
          result[key] = objectToArray(
            combine(
              arrayToObject(a[key], subKeyName),
              arrayToObject(b[key], subKeyName)
            ),
            subKeyName
          )
        } else {
          result[key] = combine(result[key], b[key])
        }
      } else {
        result[key] = b[key]
      }
    }
    return result
  } else {
    throw new Error('Cannot combine objects of unknown or different types.')
  }
}

/* eslint-disable no-template-curly-in-string */
const baseTemplate = {
  files: [
    {
      name: '.vscode/c_cpp_properties.json',
      type: 'json',
      content: {
        configurations: [
          {
            compilerPath:
              '${env:AppData}\\mips\\mips\\bin\\mipsel-none-elf-gcc.exe',
            cStandard: 'c17',
            cppStandard: 'c++20',
            defines: ['__STDC_HOSTED__ = 0'],
            includePath: ['${env:AppData}/mips/mips/include'],
            intelliSenseMode: 'gcc-x86',
            name: 'Win32'
          },
          {
            compilerPath: 'mipsel-none-elf-gcc',
            cStandard: 'c17',
            cppStandard: 'c++20',
            defines: ['__STDC_HOSTED__ = 0'],
            includePath: [
              '/usr/mipsel-none-elf/include',
              '/usr/local/mipsel-none-elf/include'
            ],
            intelliSenseMode: 'gcc-x86',
            name: 'linux'
          }
        ],
        version: 4
      }
    },
    {
      name: '.vscode/launch.json',
      type: 'json',
      content: {
        version: '0.2.0',
        configurations: [
          {
            name: 'Debug',
            type: 'cppdbg',
            request: 'launch',
            cwd: '${workspaceFolder}',
            MIMode: 'gdb',
            targetArchitecture: 'mips',
            miDebuggerPath: 'gdb-multiarch',
            miDebuggerServerAddress: 'localhost:3333',
            stopAtConnect: true,
            windows: {
              miDebuggerPath: 'gdb-multiarch.exe'
            },
            osx: {
              miDebuggerPath: 'gdb'
            },
            setupCommands: [
              {
                text: '-enable-pretty-printing',
                ignoreFailures: true
              },
              {
                text: 'cd ${workspaceFolder}'
              },
              {
                text: 'set substitute-path /project .'
              }
            ],
            launchCompleteCommand: 'None',
            visualizerFile: '${workspaceFolder}/src/mips/psyqo/psyqo.natvis',
            showDisplayString: true
          }
        ]
      }
    },
    // clangd is the IntelliSense engine; cpptools stays for debugging. clangd
    // only asks the cross compiler for its system headers with --query-driver.
    {
      name: '.vscode/settings.json',
      type: 'json',
      content: {
        'clangd.arguments': ['--query-driver=**/mipsel-*-g*'],
        'C_Cpp.intelliSenseEngine': 'disabled'
      }
    },
    {
      name: '.vscode/extensions.json',
      type: 'json',
      content: {
        recommendations: ['llvm-vs-code-extensions.vscode-clangd']
      }
    },
    {
      name: '.gitignore',
      type: 'textarray',
      content: ['PSX.Dev-README.md', '.cache/']
    }
  ]
}

const baseNuggetTemplate = combine(baseTemplate, {
  files: [
    {
      name: '.vscode/c_cpp_properties.json',
      content: {
        configurations: [
          {
            includePath: [
              '${workspaceFolder}/',
              '${workspaceFolder}/third_party/nugget'
            ],
            name: 'Win32'
          },
          {
            includePath: [
              '${workspaceFolder}/',
              '${workspaceFolder}/third_party/nugget'
            ],
            name: 'linux'
          }
        ]
      }
    },
    {
      name: '.vscode/launch.json',
      content: {
        configurations: [
          {
            name: 'Debug',
            program: '${workspaceFolder}/${workspaceRootFolderName}.elf',
            postRemoteConnectCommands: [
              {
                text: 'monitor reset shellhalt'
              },
              {
                text: 'load ./${workspaceRootFolderName}.elf'
              }
            ],
          }
        ]
      }
    },
    {
      name: '.vscode/tasks.json',
      type: 'json',
      content: {
        version: '2.0.0',
        tasks: [
          {
            label: 'Build Debug',
            type: 'shell',
            command: 'make BUILD=Debug',
            group: {
              kind: 'build',
              isDefault: true
            },
            problemMatcher: ['$gcc']
          },
          {
            label: 'Build Release',
            type: 'shell',
            command: 'make',
            group: {
              kind: 'build',
              isDefault: true
            },
            problemMatcher: ['$gcc']
          },
          {
            label: 'Clean',
            type: 'shell',
            command: 'make clean',
            group: {
              kind: 'build'
            }
          }
        ]
      }
    },
    {
      name: '.gitignore',
      content: ['*.elf', '*.map', '*.cpe', '*.ps-exe', '*.dep', '*.o', '*.a']
    }
  ],
  modules: [
    {
      name: 'third_party/nugget',
      url: 'https://github.com/pcsx-redux/nugget.git'
    }
  ]
})

const baseCMakeTemplate = combine(baseTemplate, {
  files: [
    {
      name: '.vscode/c_cpp_properties.json',
      content: {
        configurations: [
          {
            configurationProvider: 'ms-vscode.cmake-tools',
            includePath: ['${workspaceFolder}/src'],
            name: 'Win32'
          },
          {
            configurationProvider: 'ms-vscode.cmake-tools',
            includePath: ['${workspaceFolder}/src'],
            name: 'linux'
          }
        ]
      }
    },
    {
      name: '.vscode/launch.json',
      content: {
        configurations: [
          {
            name: 'Debug',
            program: '${workspaceFolder}/build/${workspaceRootFolderName}.elf',
            postRemoteConnectCommands: [
              {
                text: 'monitor reset shellhalt'
              },
              {
                text: 'load ./build/${workspaceRootFolderName}.elf'
              }
            ],
          }
        ]
      }
    },
    {
      name: '.vscode/settings.json',
      content: {
        'C_Cpp.default.configurationProvider': 'ms-vscode.cmake-tools',
        'cmake.buildDirectory': '${workspaceFolder}/build'
      }
    },
    {
      name: '.vscode/tasks.json',
      type: 'json',
      content: {
        version: '2.0.0',
        tasks: [
          {
            label: 'Configure Debug',
            type: 'cmake',
            command: 'configure',
            preset: 'debug',
            group: {
              kind: 'build'
            }
          },
          {
            label: 'Configure Release',
            type: 'cmake',
            command: 'configure',
            preset: 'release',
            group: {
              kind: 'build'
            }
          },
          {
            label: 'Configure Minimum Size Release',
            type: 'cmake',
            command: 'configure',
            preset: 'min-size-release',
            group: {
              kind: 'build'
            }
          },
          {
            label: 'Build Debug',
            type: 'cmake',
            command: 'build',
            preset: 'build',
            dependsOn: 'Configure Debug',
            group: {
              kind: 'build',
              isDefault: true
            }
          },
          {
            label: 'Build Release',
            type: 'cmake',
            command: 'build',
            preset: 'build',
            dependsOn: 'Configure Release',
            group: {
              kind: 'build',
              isDefault: true
            }
          },
          {
            label: 'Build Minimum Size Release',
            type: 'cmake',
            command: 'build',
            preset: 'build',
            dependsOn: 'Configure Minimum Size Release',
            group: {
              kind: 'build',
              isDefault: true
            }
          },
          {
            label: 'Clean',
            type: 'cmake',
            command: 'clean',
            group: {
              kind: 'build'
            }
          }
        ]
      }
    },
    {
      name: '.gitignore',
      content: [
        'build/',
        'env/',
        '__pycache__/',
        '*.pyc',
        '*.pyo',
        'CMakeUserPresets.json'
      ]
    }
  ]
})

const bareMetalCMakeTemplate = combine(baseCMakeTemplate, {
  files: [
    {
      name: '.vscode/c_cpp_properties.json',
      content: {
        configurations: [
          {
            includePath: [
              '${workspaceFolder}/ps1-bare-metal/src',
              '${workspaceFolder}/ps1-bare-metal/src/libc'
            ],
            name: 'Win32'
          },
          {
            includePath: [
              '${workspaceFolder}/ps1-bare-metal/src',
              '${workspaceFolder}/ps1-bare-metal/src/libc'
            ],
            name: 'linux'
          }
        ]
      }
    }
  ],
  modules: [
    {
      name: 'ps1-bare-metal',
      url: 'https://github.com/spicyjpeg/ps1-bare-metal.git',
      // Upstream renamed registers and removed source files after this commit,
      // which the CMake templates' sources and CMakeLists.txt still use.
      commit: '33df9422bd5191def47f631b6fe2ffa647822502'
    }
  ]
})

const psyqoTemplate = combine(baseNuggetTemplate, {
  files: [
    {
      name: '.vscode/c_cpp_properties.json',
      content: {
        configurations: [
          {
            includePath: [
              '${workspaceFolder}/third_party/nugget/third_party/EASTL/include',
              '${workspaceFolder}/third_party/nugget/third_party/EABase/include/Common'
            ],
            name: 'Win32'
          },
          {
            includePath: [
              '${workspaceFolder}/third_party/nugget/third_party/EASTL/include',
              '${workspaceFolder}/third_party/nugget/third_party/EABase/include/Common'
            ],
            name: 'linux'
          }
        ]
      }
    }
  ]
})

// xmake puts its output in build/<plat>/<mode>, so the debugger and the load
// command have to agree on the mode the build tasks configure. Both point at
// debug, which is what the default build task selects.
const baseXMakeTemplate = combine(baseTemplate, {
  files: [
    {
      name: '.vscode/c_cpp_properties.json',
      content: {
        configurations: [
          {
            includePath: [
              '${workspaceFolder}/',
              '${workspaceFolder}/third_party/nugget'
            ],
            name: 'Win32'
          },
          {
            includePath: [
              '${workspaceFolder}/',
              '${workspaceFolder}/third_party/nugget'
            ],
            name: 'linux'
          }
        ]
      }
    },
    {
      name: '.vscode/launch.json',
      content: {
        configurations: [
          {
            name: 'Debug',
            program:
              '${workspaceFolder}/build/psx/debug/${workspaceRootFolderName}.elf',
            postRemoteConnectCommands: [
              {
                text: 'monitor reset shellhalt'
              },
              {
                text: 'load ./build/psx/debug/${workspaceRootFolderName}.elf'
              }
            ]
          }
        ]
      }
    },
    {
      name: '.vscode/tasks.json',
      type: 'json',
      content: {
        version: '2.0.0',
        // These are process tasks rather than shell ones: psxDev.xmakePath can
        // point at a standalone binary under the extension's storage, and that
        // path contains the user's name on Windows, so it can contain spaces.
        // A process task passes it as one argv entry with no quoting rules in
        // the way.
        tasks: [
          {
            label: 'Configure Debug',
            type: 'process',
            command: '${config:psxDev.xmakePath}',
            args: ['f', '-y', '-m', 'debug']
          },
          {
            label: 'Configure Release',
            type: 'process',
            command: '${config:psxDev.xmakePath}',
            args: ['f', '-y', '-m', 'release']
          },
          {
            label: 'Build Debug',
            type: 'process',
            command: '${config:psxDev.xmakePath}',
            args: ['build'],
            dependsOn: ['Configure Debug'],
            dependsOrder: 'sequence',
            group: {
              kind: 'build',
              isDefault: true
            },
            problemMatcher: ['$gcc']
          },
          {
            label: 'Build Release',
            type: 'process',
            command: '${config:psxDev.xmakePath}',
            args: ['build'],
            dependsOn: ['Configure Release'],
            dependsOrder: 'sequence',
            group: {
              kind: 'build',
              isDefault: true
            },
            problemMatcher: ['$gcc']
          },
          {
            label: 'Clean',
            type: 'process',
            command: '${config:psxDev.xmakePath}',
            args: ['clean'],
            group: {
              kind: 'build'
            }
          }
        ]
      }
    },
    {
      name: '.gitignore',
      content: [
        '*.elf',
        '*.map',
        '*.cpe',
        '*.ps-exe',
        '*.psexe',
        '*.dep',
        '*.o',
        '*.a',
        '.xmake/',
        'build/'
      ]
    }
  ],
  modules: [
    {
      name: 'third_party/nugget',
      url: 'https://github.com/pcsx-redux/nugget.git'
    }
  ]
})

const psyqoXMakeTemplate = combine(baseXMakeTemplate, {
  files: [
    {
      name: '.vscode/c_cpp_properties.json',
      content: {
        configurations: [
          {
            includePath: [
              '${workspaceFolder}/third_party/nugget/third_party/EASTL/include',
              '${workspaceFolder}/third_party/nugget/third_party/EABase/include/Common'
            ],
            name: 'Win32'
          },
          {
            includePath: [
              '${workspaceFolder}/third_party/nugget/third_party/EASTL/include',
              '${workspaceFolder}/third_party/nugget/third_party/EABase/include/Common'
            ],
            name: 'linux'
          }
        ]
      }
    }
  ]
})

const psyqTemplate = combine(baseNuggetTemplate, {
  files: [
    {
      name: '.vscode/c_cpp_properties.json',
      content: {
        configurations: [
          {
            includePath: ['${workspaceFolder}/third_party/psyq-iwyu/include'],
            name: 'Win32'
          },
          {
            includePath: ['${workspaceFolder}/third_party/psyq-iwyu/include'],
            name: 'linux'
          }
        ]
      }
    },
    {
      name: '.gitignore',
      content: ['third_party/psyq']
    }
  ],
  modules: [
    {
      name: 'third_party/psyq-iwyu',
      url: 'https://github.com/pcsx-redux/psyq_include_what_you_use.git'
    }
  ]
})

const netyarozeTemplate = combine(psyqTemplate, {
  files: [
    {
      name: '.vscode/c_cpp_properties.json',
      content: {
        configurations: [
          {
            includePath: ['${workspaceFolder}/third_party/net-yaroze/include'],
            name: 'Win32'
          },
          {
            includePath: ['${workspaceFolder}/third_party/net-yaroze/include'],
            name: 'linux'
          }
        ]
      }
    }
  ],
  modules: [
    {
      name: 'third_party/net-yaroze',
      url: 'https://github.com/gwald/psyq_to_netyaroze.git'
    }
  ]
})

// A book example keeps the place it has in ps1dev/learn, under examples/, so
// its Makefile builds unchanged. The Makefile at the root only forwards to it,
// which keeps the tasks and commands of the other templates working.
function bookTemplate(example) {
  const dir = 'examples/' + example.name
  const elf = dir + '/' + example.name + '.elf'
  // A copy to edit, as combine() cannot replace a value, only add to a list.
  const template = structuredClone(baseNuggetTemplate)
  const file = (name) => template.files.find((file) => file.name === name)
  const debug = file('.vscode/launch.json').content.configurations[0]
  debug.program = '${workspaceFolder}/' + elf
  debug.postRemoteConnectCommands = [
    { text: 'monitor reset shellhalt' },
    { text: 'load ./' + elf }
  ]
  if (example.disc) {
    file('.gitignore').content.push(
      '*.bin',
      '*.cue',
      '*.raw',
      'level.dat',
      'level-sum.hh'
    )
  }
  template.files.push({
    name: 'Makefile',
    type: 'textarray',
    content: [
      '# python.org\'s installer for Windows has no python3, and by default it',
      '# only puts the py launcher in PATH.',
      'ifeq ($(OS),Windows_NT)',
      'PYTHON ?= $(if $(filter 1,$(shell python3 -c "print(1)")),python3,$(if $(filter 1,$(shell python -c "print(1)")),python,py))',
      'export PYTHON',
      'endif',
      '',
      'all:',
      '\t$(MAKE) -C ' + dir + ' all',
      '',
      'clean:',
      '\t$(MAKE) -C ' + dir + ' clean',
      '',
      '.PHONY: all clean',
      ''
    ]
  })
  template.modules[0].commit = book.learn.nugget
  return template
}

// A Madnight Engine project has the engine as its only submodule, which brings
// its own nugget. What it builds is in build/.
function madnightTemplate() {
  // A copy to edit, as combine() cannot replace a value, only add to a list.
  const template = structuredClone(baseNuggetTemplate)
  const file = (name) => template.files.find((file) => file.name === name)
  const elf = 'build/${workspaceRootFolderName}.elf'
  const debug = file('.vscode/launch.json').content.configurations[0]
  debug.program = '${workspaceFolder}/' + elf
  debug.postRemoteConnectCommands = [
    { text: 'monitor reset shellhalt' },
    { text: 'load ./' + elf }
  ]
  const nugget = '${workspaceFolder}/madnight_engine/third_party/nugget'
  for (const configuration of file('.vscode/c_cpp_properties.json').content
    .configurations) {
    configuration.includePath = configuration.includePath
      .filter((include) => !include.endsWith('/third_party/nugget'))
      .concat([
        '${workspaceFolder}/madnight_engine/src',
        nugget,
        nugget + '/third_party/EASTL/include',
        nugget + '/third_party/EABase/include/Common'
      ])
  }
  // The first build has the whole engine in it.
  for (const task of file('.vscode/tasks.json').content.tasks) {
    task.command = task.command.replace(/^make/, 'make -j4')
  }
  file('.gitignore').content.push('build/')
  template.modules = [
    {
      name: 'madnight_engine',
      url: madnight.engine.url,
      commit: madnight.engine.commit
    }
  ]
  return template
}
/* eslint-enable no-template-curly-in-string */

async function createGitRepository(fullPath, template, progressReporter) {
  progressReporter.report({ message: 'Generating files...' })
  await fs.mkdirp(fullPath)
  const git = simpleGit(fullPath)
  await git.init()
  if (template.files) {
    for (const file of template.files) {
      await fs.mkdirp(path.join(fullPath, path.dirname(file.name)))
      const fileFullPath = path.join(fullPath, file.name)
      if (file.type === 'json') {
        // The program is named after the project, and keeps that name when the
        // folder is renamed, or cloned under another one.
        const name = JSON.stringify(path.basename(fullPath)).slice(1, -1)
        await fs.writeFile(
          fileFullPath,
          JSON.stringify(file.content, null, 2).replaceAll(
            '${workspaceRootFolderName}',
            () => name
          )
        )
      } else if (file.type === 'text') {
        await fs.writeFile(fileFullPath, file.content)
      } else if (file.type === 'textarray') {
        await fs.writeFile(fileFullPath, file.content.join('\n'))
      }
      await git.add(fileFullPath)
    }
  }
  if (template.modules) {
    progressReporter.report({ message: 'Adding submodules...' })
    for (const module of template.modules) {
      await fs.mkdirp(path.join(fullPath, path.dirname(module.name)))
      await git.submoduleAdd(module.url, module.name)
      if (module.commit) {
        await simpleGit(path.join(fullPath, module.name)).checkout(module.commit)
        await git.add(module.name)
      }
    }
    await git.submoduleUpdate({ '--init': null, '--recursive': null })
  }

  return git
}

async function createPythonEnv(fullPath, name, packages, requirementsFiles) {
  const pythonCommand = await tools.findPython()
  const pipCommand = path.join(
    fullPath,
    name,
    (process.platform === 'win32') ? 'Scripts' : 'bin',
    'pip'
  )

  await terminal.run(pythonCommand, ['-m', 'venv', name], {
    cwd: fullPath
  })
  if (packages && packages.length) {
    await terminal.run(pipCommand, ['install', ...packages], {
      cwd: fullPath
    })
  }
  if (requirementsFiles && requirementsFiles.length) {
    const options = requirementsFiles.flatMap((file) => ['-r', file])
    await terminal.run(pipCommand, ['install', ...options], {
      cwd: fullPath
    })
  }
}

async function copyTemplateDirectory(git, fullPath, name, templates, data) {
  const binaryExtensions = ['.bin', '.dat', '.png', '.tim']
  const ignoredFiles = ['PSX.Dev-README.md']

  for (const template of templates) {
    const files = await fs.readdir(template)
    for (const file of files) {
      const sourcePath = path.join(template, file)
      const destPath = path.join(fullPath, file)
      const stats = await fs.stat(sourcePath)
      if (stats.isFile()) {
        if (!binaryExtensions.includes(path.extname(file))) {
          const content = await fs.readFile(sourcePath, 'utf8')
          const rendered = Mustache.render(content, data)
          await fs.writeFile(destPath, rendered)
        } else {
          await fs.copyFile(sourcePath, destPath)
        }
        if (!ignoredFiles.includes(file)) {
          await git.add(destPath)
        }
      } else if (stats.isDirectory()) {
        await fs.mkdirp(destPath)
        await copyTemplateDirectory(git, destPath, name, [sourcePath], data)
      }
    }
  }
}

// The create() of a template: its repository and generated files, then the
// files under templates/common and templates/<directory>, then what is left.
function fromTemplate(template, directory, finish) {
  return async function (fullPath, name, progressReporter, tools) {
    const git = await createGitRepository(fullPath, template, progressReporter)
    await copyTemplateDirectory(
      git,
      fullPath,
      name,
      [
        path.join(extensionUri.fsPath, 'templates', 'common'),
        path.join(extensionUri.fsPath, 'templates', ...directory.split('/'))
      ],
      {
        projectName: name,
        isCMake: template === bareMetalCMakeTemplate,
        isXMake: template === baseXMakeTemplate || template === psyqoXMakeTemplate
      }
    )
    if (finish) await finish(fullPath, progressReporter, tools)
  }
}

async function setUpPythonEnv(fullPath, progressReporter) {
  progressReporter.report({ message: 'Setting up Python environment...' })
  await createPythonEnv(
    fullPath,
    'env',
    [],
    [path.join(fullPath, 'ps1-bare-metal', 'tools', 'requirements.txt')]
  )
}

function unpackPsyqInto(message) {
  return async function (fullPath, progressReporter, tools) {
    progressReporter.report({ message })
    await tools.psyq.unpack(path.join(fullPath, 'third_party', 'psyq'))
  }
}

const templates = {
  nugget_empty: {
    name: 'Empty (Nugget)',
    category: 'Bare metal',
    description:
      'An empty project, with just the barebone setup to get started.',
    url: 'https://github.com/pcsx-redux/nugget/blob/main/doc/README.md',
    examples: 'https://github.com/pcsx-redux/nugget/tree/main/examples',
    requiredTools: ['git', 'make', 'toolchain'],
    recommendedTools: ['gdb', 'debugger', 'redux', 'clangd'],
    create: fromTemplate(baseNuggetTemplate, 'bare-metal/empty-nugget')
  },
  cmake_empty: {
    name: 'Empty (CMake)',
    category: 'Bare metal',
    description:
      'An empty project, with just the barebone setup to get started using a CMake-based build system.',
    url: 'https://github.com/spicyjpeg/ps1-bare-metal',
    examples: 'https://github.com/spicyjpeg/ps1-bare-metal/blob/main/README.md',
    requiredTools: [
      'git',
      'make',
      'cmake',
      'cmaketools',
      'python',
      'toolchain'
    ],
    recommendedTools: ['gdb', 'debugger', 'redux', 'clangd'],
    create: fromTemplate(bareMetalCMakeTemplate, 'bare-metal/empty-cmake', setUpPythonEnv)
  },
  cmake_cube: {
    name: 'Cube (CMake)',
    category: 'Bare metal',
    description:
      'A project showing a spinning cube using a CMake-based build system. Includes a minimal GPU and font library.',
    url: 'https://github.com/spicyjpeg/ps1-bare-metal',
    examples: 'https://github.com/spicyjpeg/ps1-bare-metal/blob/main/README.md',
    requiredTools: [
      'git',
      'make',
      'cmake',
      'cmaketools',
      'python',
      'toolchain'
    ],
    recommendedTools: ['gdb', 'debugger', 'redux', 'clangd'],
    create: fromTemplate(bareMetalCMakeTemplate, 'bare-metal/cmake-cube', setUpPythonEnv)
  },
  xmake_empty: {
    name: 'Empty (xmake)',
    category: 'Bare metal',
    description:
      'An empty project, with just the barebone setup to get started using an xmake-based build system.',
    url: 'https://github.com/pcsx-redux/nugget/blob/main/doc/README.md',
    examples: 'https://github.com/pcsx-redux/nugget/tree/main/examples',
    requiredTools: ['git', 'xmake', 'toolchain'],
    recommendedTools: ['gdb', 'debugger', 'redux', 'clangd'],
    create: fromTemplate(baseXMakeTemplate, 'bare-metal/empty-xmake')
  },
  psyq_cube: {
    name: 'Psy-Q Cube',
    category: 'Psy-Q SDK',
    description: 'A project showing a spinning cube using the Psy-Q SDK.',
    url: 'https://psx.arthus.net/sdk/Psy-Q/DOCS/',
    examples: 'https://github.com/ABelliqueux/nolibgs_hello_worlds',
    requiredTools: ['git', 'make', 'toolchain', 'psyq'],
    recommendedTools: ['gdb', 'debugger', 'redux', 'clangd'],
    create: fromTemplate(psyqTemplate, 'psyq/cube', unpackPsyqInto('Unpacking psyq...'))
  },
  psyqo_hello: {
    name: 'PSYQo Hello World',
    category: 'PSYQo SDK',
    description: 'A project simply displaying Hello World using the PSYQo SDK.',
    url: 'https://github.com/pcsx-redux/nugget/tree/main/psyqo#how',
    examples:
      'https://github.com/pcsx-redux/nugget/tree/main/psyqo/examples',
    requiredTools: ['git', 'make', 'toolchain'],
    recommendedTools: ['gdb', 'debugger', 'redux', 'clangd'],
    create: fromTemplate(psyqoTemplate, 'psyqo/hello')
  },
  psyqo_cube: {
    name: 'PSYQo Cube',
    category: 'PSYQo SDK',
    description: 'A project featuring a rotating cube using the PSYQo SDK.',
    url: 'https://github.com/pcsx-redux/nugget/tree/main/psyqo#how',
    examples:
      'https://github.com/pcsx-redux/nugget/tree/main/psyqo/examples',
    requiredTools: ['git', 'make', 'toolchain'],
    recommendedTools: ['gdb', 'debugger', 'redux', 'clangd'],
    create: fromTemplate(psyqoTemplate, 'psyqo/cube')
  },
  psyqo_sprite: {
    name: 'PSYQo 2D Sprite',
    category: 'PSYQo SDK',
    description: 'A small 2D game to start from: a character walked with the pad over a tiled background, using the PSYQo SDK.',
    url: 'https://github.com/pcsx-redux/nugget/tree/main/psyqo#how',
    examples:
      'https://github.com/pcsx-redux/nugget/tree/main/psyqo/examples',
    requiredTools: ['git', 'make', 'toolchain'],
    recommendedTools: ['gdb', 'debugger', 'redux', 'clangd'],
    create: fromTemplate(psyqoTemplate, 'psyqo/sprite')
  },
  psyqo_hello_xmake: {
    name: 'PSYQo Hello World (xmake)',
    category: 'PSYQo SDK',
    description:
      'A project simply displaying Hello World using the PSYQo SDK and an xmake-based build system.',
    url: 'https://github.com/pcsx-redux/nugget/tree/main/psyqo#how',
    examples:
      'https://github.com/pcsx-redux/nugget/tree/main/psyqo/examples',
    requiredTools: ['git', 'xmake', 'toolchain'],
    recommendedTools: ['gdb', 'debugger', 'redux', 'clangd'],
    create: fromTemplate(psyqoXMakeTemplate, 'psyqo/hello-xmake')
  },
  psyqo_cube_xmake: {
    name: 'PSYQo Cube (xmake)',
    category: 'PSYQo SDK',
    description:
      'A project featuring a rotating cube using the PSYQo SDK and an xmake-based build system.',
    url: 'https://github.com/pcsx-redux/nugget/tree/main/psyqo#how',
    examples:
      'https://github.com/pcsx-redux/nugget/tree/main/psyqo/examples',
    requiredTools: ['git', 'xmake', 'toolchain'],
    recommendedTools: ['gdb', 'debugger', 'redux', 'clangd'],
    create: fromTemplate(psyqoXMakeTemplate, 'psyqo/cube-xmake')
  },
  psyqo_sprite_xmake: {
    name: 'PSYQo 2D Sprite (xmake)',
    category: 'PSYQo SDK',
    description:
      'A small 2D game to start from: a character walked with the pad over a tiled background, using the PSYQo SDK and an xmake-based build system.',
    url: 'https://github.com/pcsx-redux/nugget/tree/main/psyqo#how',
    examples:
      'https://github.com/pcsx-redux/nugget/tree/main/psyqo/examples',
    requiredTools: ['git', 'xmake', 'toolchain'],
    recommendedTools: ['gdb', 'debugger', 'redux', 'clangd'],
    create: fromTemplate(psyqoXMakeTemplate, 'psyqo/sprite-xmake')
  },
  psyq_netyaroze: {
    name: 'Net Yaroze Sprite',
    category: 'Psy-Q SDK',
    description:
      'A SCEE Net Yaroze tutorial showing 2D sprite movement, scaling and rotation using a subset of Psy-Q SDK (full compatibility is still Work In Progress).',
    url: 'https://github.com/gwald/psyq_to_netyaroze/',
    examples: 'https://github.com/gwald/netyaroze_demo',
    requiredTools: ['git', 'make', 'toolchain', 'psyq'],
    recommendedTools: ['gdb', 'debugger', 'redux', 'clangd'],
    create: fromTemplate(netyarozeTemplate, 'psyq/net-yaroze', unpackPsyqInto('Unpacking Net Yaroze...'))
  }
}

// The files of one example, cut out of a clone of ps1dev/learn.
async function copyBookExample(git, fullPath, example) {
  const clone = await fs.mkdtemp(path.join(os.tmpdir(), 'psxdev-learn-'))
  try {
    await simpleGit().clone(book.learn.url, clone)
    await simpleGit(clone).checkout(book.learn.commit)
    const files = [
      'examples/book.mk',
      'examples/' + example.name,
      'ci/ci.hh',
      'ci/vram.hh'
    ]
    if (example.disc) files.push('tools/make-disc.py')
    for (const file of files) {
      await fs.copy(path.join(clone, file), path.join(fullPath, file))
      await git.add(file)
    }
  } finally {
    await fs.remove(clone)
  }
}

// clangd reads the flags of the PSYQo templates, as changed by edit().
async function writeClangdFiles(git, fullPath, edit) {
  const psyqo = path.join(extensionUri.fsPath, 'templates', 'psyqo', 'cube')
  await fs.copy(
    path.join(psyqo, '.clangd'),
    path.join(fullPath, '.clangd')
  )
  const flags = await fs.readFile(
    path.join(psyqo, 'compile_flags.txt'),
    'utf8'
  )
  await fs.writeFile(
    path.join(fullPath, 'compile_flags.txt'),
    edit(flags.trimEnd())
  )
  await git.add(['.clangd', 'compile_flags.txt'])
}

// Plus the example's two include directories.
function writeBookClangdFiles(git, fullPath, example) {
  // voices encodes its samples at compile time, past clang's default limit.
  return writeClangdFiles(git, fullPath, (flags) =>
    flags +
      '\n-Ici\n-Iexamples/' + example.name +
      '\n-fconstexpr-steps=10000000\n'
  )
}

for (const example of book.examples) {
  const { number, name, chapter } = example
  const requiredTools = ['git', 'make', 'toolchain']
  if (example.disc) requiredTools.push('python')
  templates['book_' + name] = {
    name: number + '. ' + chapter.title + ': ' + name,
    category: 'The book',
    description: example.description,
    url: 'https://learn.consoledev.net/' + chapter.page + '/',
    examples:
      'https://github.com/ps1dev/learn/tree/main/examples/' + name,
    requiredTools,
    recommendedTools: ['gdb', 'debugger', 'redux', 'clangd'],
    create: async function (fullPath, projectName, progressReporter) {
      const git = await createGitRepository(
        fullPath,
        bookTemplate(example),
        progressReporter
      )
      progressReporter.report({ message: 'Fetching the example...' })
      await copyBookExample(git, fullPath, example)
      await writeBookClangdFiles(git, fullPath, example)
      await copyTemplateDirectory(
        git,
        fullPath,
        projectName,
        [path.join(extensionUri.fsPath, 'templates', 'common')],
        {
          projectName,
          isCMake: false,
          book: {
            url: 'https://learn.consoledev.net/' + chapter.page + '/',
            number,
            example: name,
            disc: example.disc
          }
        }
      )
    }
  }
}

// The files of one of the engine's templates, from the project's own copy of
// the engine.
async function copyMadnightTemplate(git, fullPath, name, directory) {
  const source = path.join(fullPath, 'madnight_engine', 'templates', directory)
  for (const file of await fs.readdir(source)) {
    if (file !== 'Makefile') {
      await fs.copy(path.join(source, file), path.join(fullPath, file))
    }
  }
  const makefile = await fs.readFile(path.join(source, 'Makefile'), 'utf8')
  const nameLine = /^NAME = .*$/m
  if (!nameLine.test(makefile)) {
    throw new Error('The Makefile of ' + directory + ' has no NAME.')
  }
  await fs.writeFile(
    path.join(fullPath, 'Makefile'),
    makefile
      .replace(nameLine, 'NAME = ' + name)
      // Its comments name the disc image too.
      .replaceAll('build/' + directory + '.', 'build/' + name + '.')
  )
  await git.add(['Makefile', 'src'])
  if (await fs.pathExists(path.join(fullPath, 'assets'))) {
    await git.add('assets')
  }
}

// With the engine's include directories.
function writeMadnightClangdFiles(git, fullPath, assets) {
  return writeClangdFiles(git, fullPath, (flags) =>
    flags.replaceAll('-Ithird_party/', '-Imadnight_engine/third_party/') +
      '\n-Imadnight_engine/src\n' +
      (assets ? '-DPCDRV\n' : '')
  )
}

for (const example of madnight.examples) {
  const { directory, assets } = example
  const requiredTools = ['git', 'make', 'toolchain']
  if (assets) requiredTools.push('python')
  templates[example.id] = {
    name: 'Madnight ' + example.name,
    category: 'Madnight Engine',
    description: example.description,
    url: example.url,
    examples:
      'https://github.com/Forceh91/psyqo-madnight-engine/tree/' +
      madnight.engine.release + '/templates',
    requiredTools,
    recommendedTools: ['gdb', 'debugger', 'redux', 'clangd'],
    create: async function (fullPath, projectName, progressReporter) {
      const git = await createGitRepository(
        fullPath,
        madnightTemplate(),
        progressReporter
      )
      await copyMadnightTemplate(git, fullPath, projectName, directory)
      await writeMadnightClangdFiles(git, fullPath, assets)
      await copyTemplateDirectory(
        git,
        fullPath,
        projectName,
        [path.join(extensionUri.fsPath, 'templates', 'common')],
        {
          projectName,
          isCMake: false,
          madnight: {
            url: madnight.site,
            release: madnight.engine.release,
            assets
          }
        }
      )
    }
  }
}

exports.list = templates
exports.categories = {
  'The book': {
    description:
      'The examples of "Learning the PlayStation" (learn.consoledev.net), in the order of its chapters. Documentation opens the chapter that walks through the example. Each project is fetched from ps1dev/learn when you create it.'
  },
  'Madnight Engine': {
    description:
      'Small 3D games to start from, made with the Madnight Engine by Matt Hadden (forceh). It is written in C++20 on top of PSYQo, and comes with models, animations, cameras, menus and more. The files of a template are yours to use as you like (MIT-0). The engine itself is LGPL-2.1.'
  },
  'Bare metal': {
    description:
      'Bare metal projects. These examples are using little to no external dependencies to work.'
  },
  'Psy-Q SDK': {
    description:
      'Projects using the Psy-Q SDK. This SDK was the original one published by Sony to create software for the PlayStation 1. Please note that while it is probably considered abandonware at this point, you will not receive a proper license from Sony. Use it at your own risk. Additionally, while the project folder on your harddrive will have the SDK installed on it, the created git repository will not. If you publish the created git repository, users who clone it will need to restore the SDK using the WELCOME page button.'
  },
  'PSYQo SDK': {
    description:
      'Projects using the PSYQo SDK. The PSYQo library is a C++-20 MIT-licensed framework cleanly written from scratch, allowing you to write modern, readable code targeting the PlayStation 1, while still being efficient. Additionally, you will have access to the EASTL library, which is a BSD-3-Clause licensed implementation of the C++ Standard Template Library.'
  }
}

async function isEmptyDirectory(directory) {
  try {
    return (await fs.readdir(directory)).length === 0
  } catch {
    return false
  }
}

exports.createProjectFromTemplate = async function (tools, options) {
  const fullPath = path.join(options.path, options.name)
  const template = templates[options.template]
  if (!template) {
    throw new Error('Unknown template: ' + options.template)
  }
  if (options.name === '') {
    throw new Error('The project name cannot be empty.')
  }
  if (!/^[a-zA-Z0-9_-]+$/.test(options.name)) {
    throw new Error(
      'The project name contains invalid characters. Please use only letters, numbers, dashes and underscores.'
    )
  }
  if (fullPath.includes(' ')) {
    throw new Error('The project path cannot contain spaces.')
  }
  // Making the directory here says it is this call's to remove if it fails.
  await fs.mkdirp(options.path)
  let created = true
  try {
    await fs.mkdir(fullPath)
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    created = false
    // An empty one will do, such as a folder just made and opened in VS Code.
    if (!options.allowEmpty || !(await isEmptyDirectory(fullPath))) {
      throw new Error('The project directory already exists.')
    }
  }
  let resolver
  let rejecter
  const { progressReporter, progressResolver } =
    await progressNotification.notify(
      'Creating project',
      'Creating directories...'
    )
  const ret = new Promise((resolve, reject) => {
    resolver = resolve
    rejecter = reject
  })
  template
    .create(fullPath, options.name, progressReporter, tools)
    .then(() => {
      progressResolver()
      resolver(fullPath)
    })
    .catch(async (err) => {
      progressResolver()
      // A half project would only stand in the way of the next try. But what was
      // put in a folder that was there before may be somebody else's.
      if (created) {
        await fs.remove(fullPath).catch(() => {})
      } else {
        err = new Error(
          `${err?.message ?? 'Creating the project failed.'} ${fullPath} was there before, so what is in it now is left there. It has to be empty for another try.`
        )
      }
      rejecter(err)
    })
  return ret
}
exports.createPythonEnv = async function (options) {
  await createPythonEnv(
    options.path,
    options.name,
    options.packages,
    options.requirementsFiles
  )
}

exports.setExtensionUri = (uri) => {
  extensionUri = uri
}
