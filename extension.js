'use strict'

const vscode = require('vscode')
const path = require('node:path')
const fs = require('fs-extra')
const tools = require('./tools.js')
const pcsxRedux = require('./pcsx-redux.js')
const templates = require('./templates.js')
const os = require('node:os')
const taskRunner = require('./taskrunner.js')
const lmTools = require('./lmtools.js')
const util = require('node:util')
const openExplorer = util.promisify(require('open-file-explorer'))
const terminal = require('./terminal.js')

let globalStorageUri

let globalState

class PSXDevPanel {
  static currentPanel = undefined

  static createOrShow (extensionUri) {
    const column = vscode.window.activeTextEditor
      ? vscode.window.activeTextEditor.viewColumn
      : undefined
    // If we already have a panel, show it.
    if (PSXDevPanel.currentPanel) {
      PSXDevPanel.currentPanel._panel.reveal(column)
      return
    }
    // Otherwise, create a new panel.
    const panel = vscode.window.createWebviewPanel(
      PSXDevPanel.viewType,
      'PSX.Dev',
      column || vscode.ViewColumn.One,
      getWebviewOptions(extensionUri)
    )
    PSXDevPanel.currentPanel = new PSXDevPanel(panel, extensionUri)
  }

  static revive (panel, extensionUri) {
    PSXDevPanel.currentPanel = new PSXDevPanel(panel, extensionUri)
  }

  constructor (panel, extensionUri) {
    this._disposables = []
    this._panel = panel
    this._extensionUri = extensionUri
    // Set the webview's initial html content
    this._update()
    // Listen for when the panel is disposed
    // This happens when the user closes the panel or when the panel is closed programmatically
    this._panel.onDidDispose(() => this.dispose(), null, this._disposables)
    // Update the content based on view changes
    this._panel.onDidChangeViewState(
      () => {
        if (this._panel.visible) {
          this._update()
        }
      },
      null,
      this._disposables
    )

    // Handle messages from the webview
    this._panel.webview.onDidReceiveMessage(
      (message) => {
        switch (message.command) {
          case 'alert':
            vscode.window.showErrorMessage(message.text)
            break
          case 'getTemplates':
            this._panel.webview.postMessage({
              command: 'templates',
              templates: templates.list,
              categories: templates.categories
            })
            break
          case 'refreshTools':
            tools.refreshAll().then((tools) => {
              this._panel.webview.postMessage({ command: 'tools', tools })
            })
            break
          case 'openUrl':
            vscode.env.openExternal(vscode.Uri.parse(message.url))
            break
          case 'installTools':
            tools
              .install(message.tools, message.force)
              .then((requiresReboot) => {
                if (requiresReboot) {
                  this._panel.webview.postMessage({ command: 'requireReboot' })
                  vscode.window.showInformationMessage(
                    'Some tools require a reboot to work properly. Please reboot your system before resuming installing more tools.'
                  )
                } else {
                  return tools.refreshAll()
                }
              })
              .then((tools) => {
                this._panel.webview.postMessage({ command: 'tools', tools })
              })
              .catch(async (err) => {
                vscode.window.showErrorMessage(err.message)
                // Some of the batch may have installed before the failure.
                await tools.refreshAll()
                this._panel.webview.postMessage({
                  command: 'tools',
                  tools: tools.list
                })
              })
            break
          case 'openWalkthrough':
            vscode.commands.executeCommand(
              'workbench.action.openWalkthrough',
              'grumpycoders.psx-dev#psxDev'
            )
            break
          case 'launchRedux':
            launchRedux()
            break
          case 'launchTool':
            tools.list[message.tool].launch().catch(() => {
              vscode.window.showErrorMessage(
                tools.list[message.tool].name + ' exited with an error.'
              )
            })
            break
          case 'restorePsyq':
            restorePsyq()
            break
          case 'restorePythonEnv':
            restorePythonEnv()
            break
          case 'updateModules':
            updateModules()
            break
          case 'requestHomeDirectory':
            this._panel.webview.postMessage({
              command: 'projectDirectory',
              path: os.homedir()
            })
            break
          case 'browseForProjectDirectory':
            vscode.window
              .showOpenDialog({
                canSelectFiles: false,
                canSelectFolders: true,
                canSelectMany: false,
                openLabel: 'Select',
                title: "Select project's parent directory"
              })
              .then((result) => {
                if (result) {
                  this._panel.webview.postMessage({
                    command: 'projectDirectory',
                    path: result[0].fsPath
                  })
                }
              })
            break
          case 'createProjectFromTemplate':
            templates
              .createProjectFromTemplate(tools.list, message)
              .then(async (fullPath) => {
                // The walkthrough follows its cube into the new window.
                if (message.template === 'psyqo_cube') {
                  await globalState.update('walkthroughFolder', fullPath)
                }
                vscode.commands.executeCommand(
                  'vscode.openFolder',
                  vscode.Uri.file(fullPath)
                )
              })
              .catch((err) => {
                vscode.window.showErrorMessage(err.message)
              })
            break
          case 'showReduxSettings':
            showReduxSettings()
            break
          case 'getBuild':
            this.updateBuild()
            break
          case 'setBuildVariables':
            this._build(() => taskRunner.setVariables(message.variables))
            break
          case 'chooseMakeFolder':
            this._build(() => taskRunner.chooseMakeFolder())
            break
          case 'build':
            this._build(async () => {
              await taskRunner.setVariables(message.variables)
              await taskRunner.run(message.name)
            })
            break
        }
      },
      null,
      this._disposables
    )
  }

  updateBuild () {
    this._panel.webview.postMessage({
      command: 'build',
      build: taskRunner.describe()
    })
  }

  async _build (action) {
    try {
      await action()
    } catch (err) {
      vscode.window.showErrorMessage(err.message)
      // Keep what was typed, so that it can be corrected.
      return
    }
    if (PSXDevPanel.currentPanel === this) this.updateBuild()
  }

  dispose () {
    PSXDevPanel.currentPanel = undefined
    // Clean up our resources
    this._panel.dispose()
    while (this._disposables.length) {
      const x = this._disposables.pop()
      if (x) {
        x.dispose()
      }
    }
  }

  _update () {
    const webview = this._panel.webview
    webview.html = this._getHtmlForWebview(webview)
  }

  _getHtmlForWebview (webview) {
    const scriptPathOnDisk = vscode.Uri.joinPath(
      this._extensionUri,
      'media',
      'main.js'
    )
    const scriptUri = webview.asWebviewUri(scriptPathOnDisk)
    const nonce = getNonce()
    return `<!DOCTYPE html>
      <html lang="en">
      <head>
        <meta charset="UTF-8">

        <!--
          Use a content security policy to only allow loading images from https or from our extension directory,
          and only allow scripts that have a specific nonce.
        -->
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; img-src ${webview.cspSource} https:; script-src 'nonce-${nonce}';">

        <meta name="viewport" content="width=device-width, initial-scale=1.0">

        <title>PSX.Dev</title>
      </head>
      <body>
        <vscode-button id="refresh">Refresh</vscode-button>
        <vscode-panels id="main-panels">
          <vscode-panel-tab id="welcome-tab">WELCOME</vscode-panel-tab>
          <vscode-panel-tab id="templates-tab">TEMPLATES</vscode-panel-tab>
          <vscode-panel-tab id="build-tab">BUILD</vscode-panel-tab>
          <vscode-panel-tab id="tools-tab">TOOLS</vscode-panel-tab>
          <vscode-panel-view id="welcome-view">
            <div>
              <h1>Welcome to the PSX.Dev VSCode extension</h1>
              <vscode-button id="open-walkthrough">Make your first program</vscode-button>
              <h2>New here?</h2>
              <ul>
                <li><vscode-link href="https://learn.consoledev.net" target="_blank">Learning the PlayStation</vscode-link>, the book: for anyone who has never written a program for this console.</li>
                <li><vscode-link href="https://github.com/psxsplash/splashedit-ng" target="_blank">SplashEdit NG</vscode-link>: for making a game with little or no programming. Download it in the TOOLS tab; there is only a nightly build so far.</li>
                <li><vscode-link href="https://psx-spx.consoledev.net/dev/" target="_blank">Hardware reference</vscode-link>: for when you want to know what a register does.</li>
                <li><vscode-link href="https://github.com/pcsx-redux/nugget/tree/main/psyqo#how" target="_blank">PSYQo guide</vscode-link>: for C++ programmers, the library behind the PSYQo templates.</li>
                <li><vscode-link href="https://tools.psx.dev" target="_blank">tools.psx.dev</vscode-link>: tools that run in your browser, for preparing and inspecting game data.</li>
                <li><vscode-link href="https://psx.dev/" target="_blank">PSX.Dev</vscode-link> and the <vscode-link href="https://discord.gg/QByKPpH" target="_blank">Discord server</vscode-link>: for everything else, and anyone with a question.</li>
              </ul>
              <h2>Not sure where to start?</h2>
              <div id="pick"></div>
              <hr/>
              <p>Using this extension, you can install and maintain the necessary tools to develop PS1 software, and create projects based on templates. Click on the tabs above to get started. </p>
              <p>You can always use the commands in the Command Palette (Ctrl+Shift+P) to access this panel again. Search for the <b>PSX.Dev: Show panel</b> command.</p>
              <p><b>TEMPLATES</b> creates a new project, once its required tools are installed.</p>
              <p><b>BUILD</b> builds the open project, with your own make variables if it needs some.</p>
              <p><b>TOOLS</b> installs what is missing; where it can't, see the <vscode-link href="https://github.com/pcsx-redux/nugget/blob/main/psyqo/GETTING_STARTED.md" target="_blank">installation instructions</vscode-link>.</p>
              <p>And finally, the <b>Refresh</b> button above will rescan the list of tools installed on your system.</p>
              <hr/>
              <p>Before debugging a PlayStation 1 application, you'll need to have a target able to run PlayStation 1 code accessible through the gdb protocol. You can <vscode-link href="https://unirom.github.io/debug_gdb/" target="_blank">connect to a real PlayStation 1</vscode-link>, or you can run an emulator with a gdb server. You can click the button below to launch the <vscode-link href="https://pcsx-redux.consoledev.net" target="_blank">PCSX-Redux</vscode-link> PlayStation 1 emulator in debugger mode.</p><br/>
              <vscode-button id="show-redux-settings" appearance="secondary">Open Settings folder</vscode-button> <vscode-button id="launch-redux">Launch PCSX-Redux</vscode-button><br/>
              <hr/>
              <p>After cloning a project that uses Psy-Q libraries or a Python virtual environment, it'll be necessary to restore them. Use the buttons below in order to restore the appropriate dependencies into the current workspace.</p><br/>
              <vscode-button id="restore-psyq">Restore Psy-Q</vscode-button> <vscode-button id="restore-python-env">Restore Python environment</vscode-button><br/>
              <hr/>
              <p>The templates will create git repositories with submodules. These submodules may update frequently with bug fixes and new features. The updates should not break backward compatibility in general, and should be safe to do. Press the button below to update the submodules in the current workspace.</p><br/>
              <vscode-button id="update-modules">Update modules</vscode-button><br/>
              <hr/>
            </div>
          </vscode-panel-view>
          <vscode-panel-view id="templates-view"><vscode-progress-ring></vscode-progress-ring></vscode-panel-view>
          <vscode-panel-view id="build-view"></vscode-panel-view>
          <vscode-panel-view id="tools-view"><vscode-progress-ring></vscode-progress-ring></vscode-panel-view>
        </vscode-panels>
        <script type="module" nonce="${nonce}" src="${scriptUri}"></script>
      </body>
      </html>`
  }
}

PSXDevPanel.viewType = 'psxDev'

exports.activate = (context) => {
  tools.setGlobalStorageUri(context.globalStorageUri)
  templates.setExtensionUri(context.extensionUri)
  pcsxRedux.setGlobalStorageUri(context.globalStorageUri)
  globalStorageUri = context.globalStorageUri
  tools.applyToolchainPath(context.environmentVariableCollection)

  context.subscriptions.push(
    vscode.debug.registerDebugConfigurationProvider('cppdbg', {
      resolveDebugConfiguration: (folder, configuration) =>
        tools.resolveMipsGdb(configuration)
    })
  )

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('psxDev.toolchainPath')) {
        tools.applyToolchainPath()
      }
      // Setting or clearing the path changes whether Launch PCSX-Redux has to
      // download a copy first.
      if (event.affectsConfiguration('psxDev.reduxPath')) {
        tools.list.redux.installed = undefined
      }
      if (
        event.affectsConfiguration('psxDev') ||
        event.affectsConfiguration('tasks')
      ) {
        PSXDevPanel.currentPanel?.updateBuild()
      }
    })
  )

  globalState = context.globalState
  taskRunner.activate(context)
  lmTools.activate(context)
  trackWalkthrough(context)

  context.subscriptions.push(
    vscode.commands.registerCommand('psxDev.showPanel', () => {
      PSXDevPanel.createOrShow(context.extensionUri)
    })
  )

  for (const [command, name] of [
    ['psxDev.buildDebug', 'Build Debug'],
    ['psxDev.buildRelease', 'Build Release'],
    ['psxDev.clean', 'Clean']
  ]) {
    context.subscriptions.push(
      vscode.commands.registerCommand(command, async () => {
        try {
          await taskRunner.run(name)
          // The first build may have chosen the folder.
          PSXDevPanel.currentPanel?.updateBuild()
        } catch (err) {
          vscode.window.showErrorMessage(err.message)
        }
      })
    )
  }

  context.subscriptions.push(
    vscode.commands.registerCommand('psxDev.launchRedux', () => {
      launchRedux()
    })
  )

  context.subscriptions.push(
    vscode.commands.registerCommand('psxDev.restorePsyq', () => {
      restorePsyq()
    })
  )

  context.subscriptions.push(
    vscode.commands.registerCommand('psxDev.restorePythonEnv', () => {
      restorePythonEnv()
    })
  )

  context.subscriptions.push(
    vscode.commands.registerCommand('psxDev.updateModules', () => {
      updateModules()
    })
  )

  context.subscriptions.push(
    vscode.commands.registerCommand('psxDev.showReduxSettings', () => {
      showReduxSettings()
    })
  )

  vscode.window.registerWebviewPanelSerializer(PSXDevPanel.viewType, {
    async deserializeWebviewPanel (webviewPanel) {
      webviewPanel.webview.options = getWebviewOptions(context.extensionUri)
      PSXDevPanel.revive(webviewPanel, context.extensionUri)
    }
  })
}

// The walkthrough steps that no command or link completes on their own.
async function trackWalkthrough (context) {
  const done = (key) =>
    vscode.commands.executeCommand('setContext', 'psxDev.' + key, true)
  const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath
  // Creating a project reopens the window on it, so this is where to notice it.
  const isProject =
    folder !== undefined &&
    fs.existsSync(path.join(folder, 'third_party', 'nugget'))
  // Only the first folder is the project: in a multi-root workspace, the others
  // don't count.
  const inProject = (workspaceFolder) =>
    isProject && workspaceFolder?.uri.fsPath === folder
  context.subscriptions.push(
    vscode.debug.onDidStartDebugSession((session) => {
      if (inProject(session.workspaceFolder) && session.type === 'cppdbg') {
        done('debugStarted')
      }
    }),
    vscode.workspace.onDidSaveTextDocument((document) => {
      const owner = vscode.workspace.getWorkspaceFolder(document.uri)
      if (inProject(owner) && /\.(c|cpp)$/.test(document.fileName)) {
        done('sourceSaved')
      }
    })
  )
  // VS Code only ticks a step for a context set while it knows the walkthrough,
  // so open that first.
  const created = context.globalState.get('walkthroughFolder')
  if (isProject && created && path.relative(created, folder) === '') {
    await context.globalState.update('walkthroughFolder', undefined)
    await vscode.commands.executeCommand(
      'workbench.action.openWalkthrough',
      context.extension.id + '#psxDev'
    )
    // Ticks "Install the tools", which was done in another window.
    await tools.refreshAll()
  }
  if (isProject) done('projectOpened')
}

function getWebviewOptions (extensionUri) {
  return {
    enableScripts: true,
    localResourceRoots: [
      vscode.Uri.joinPath(extensionUri, 'media'),
      vscode.Uri.joinPath(
        extensionUri,
        'node_modules',
        '@vscode',
        'webview-ui-toolkit',
        'dist'
      )
    ]
  }
}

function getNonce () {
  let text = ''
  const possible =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
  for (let i = 0; i < 32; i++) {
    text += possible.charAt(Math.floor(Math.random() * possible.length))
  }
  return text
}

// VS Code opens a new project in Restricted Mode. The extension runs there, for
// the walkthrough, but nothing may run on the project's files before the user
// trusts it.
function requireTrust () {
  if (vscode.workspace.isTrusted) return true
  vscode.window
    .showWarningMessage('This needs a trusted folder.', 'Manage trust')
    .then((choice) => {
      if (choice) vscode.commands.executeCommand('workbench.trust.manage')
    })
  return false
}

function launchRedux () {
  tools
    .maybeInstall('redux')
    .then(() => tools.list.redux.launch())
    .catch((err) => {
      vscode.window.showErrorMessage(err.message)
    })
}

function restorePsyq () {
  // The project may link third_party/psyq to anywhere on the disk.
  if (!requireTrust()) return
  if (vscode.workspace.workspaceFolders) {
    tools
      .maybeInstall('psyq')
      .then(() =>
        tools.list.psyq.unpack(
          vscode.Uri.joinPath(
            vscode.workspace.workspaceFolders[0].uri,
            'third_party',
            'psyq'
          ).fsPath
        )
      )
      .catch((err) => {
        vscode.window.showErrorMessage(err.message)
      })
  } else {
    vscode.window.showErrorMessage('Please open a project first.')
  }
}

function restorePythonEnv () {
  if (!requireTrust()) return
  if (vscode.workspace.workspaceFolders) {
    templates
      .createPythonEnv({
        path: vscode.workspace.workspaceFolders[0].uri.fsPath,
        name: 'env',
        requirementsFiles: [
          vscode.Uri.joinPath(
            vscode.workspace.workspaceFolders[0].uri,
            'ps1-bare-metal',
            'tools',
            'requirements.txt'
          ).fsPath
        ]
      })
      .catch((err) => {
        vscode.window.showErrorMessage(err.message)
      })
  } else {
    vscode.window.showErrorMessage('Please open a project first.')
  }
}

function showReduxSettings () {
  const pathToOpen = vscode.Uri.joinPath(
    globalStorageUri,
    'pcsx-redux-settings'
  ).fsPath
  openExplorer(pathToOpen).catch((err) => {
    vscode.window.showErrorMessage(err.message)
  })
}

function updateModules () {
  if (!requireTrust()) return
  if (vscode.workspace.workspaceFolders) {
    tools
      .maybeInstall('git')
      .then(() =>
        terminal.run('git', ['submodule', 'update', '--init', '--recursive'], {
          cwd: vscode.workspace.workspaceFolders[0].uri.fsPath
        })
      )
      .catch((err) => {
        vscode.window.showErrorMessage(err.message)
      })
  } else {
    vscode.window.showErrorMessage('Please open a project first.')
  }
}
