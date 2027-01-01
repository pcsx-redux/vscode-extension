'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { runTests } = require('@vscode/test-electron')

async function main () {
  const version = process.env.VSCODE_VERSION || require('../package.json').engines.vscode.replace(/^\^/, '')
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'psx-dev-test-'))
  try {
    await runTests({
      version,
      extensionDevelopmentPath: path.resolve(__dirname, '..'),
      extensionTestsPath: path.resolve(__dirname, 'suite', 'index.js'),
      launchArgs: [project, '--disable-extensions', '--disable-gpu']
    })
  } catch (err) {
    console.error(err)
    process.exitCode = 1
  } finally {
    fs.rmSync(project, { recursive: true, force: true })
  }
}

main()
