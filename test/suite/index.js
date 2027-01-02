'use strict'

const assert = require('node:assert')
const vscode = require('vscode')
const build = require('./build.js')
const lmTools = require('./lmtools.js')
const downloads = require('./downloads.js')

exports.run = async () => {
  const extension = vscode.extensions.getExtension('grumpycoders.psx-dev')
  assert.ok(extension, 'extension not found')
  await extension.activate()
  assert.ok(extension.isActive, 'extension did not activate')
  const commands = await vscode.commands.getCommands(true)
  assert.ok(commands.includes('psxDev.showPanel'), 'psxDev.showPanel is not registered')
  await vscode.commands.executeCommand('psxDev.showPanel')
  await build.run()
  const tools = await lmTools.run(extension)
  await downloads.run()
  console.log('PSXDEV_TEST_OK vscode ' + vscode.version + (tools ? ' with' : ' without') + ' tools' + ' node ' + process.versions.node)
}
