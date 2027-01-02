'use strict'

// Calls the language model tools as an agent would, in the editors that have
// them. PCSX-Redux and the MIPS compiler are stood in for by other programs, as
// the machines that run this have neither.

const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const vscode = require('vscode')
const which = require('which')

const names = [
  'psxdev_list_templates',
  'psxdev_create_project',
  'psxdev_build',
  'psxdev_run_in_redux',
  'psxdev_read_redux_output'
]

const fakeRedux = `#!/bin/sh
echo "args: $*"
sleep 2
echo "second line"
sleep 60
`

async function call (name, input = {}) {
  const result = await vscode.lm.invokeTool(name, {
    input,
    toolInvocationToken: undefined
  })
  const text = result.content.map((part) => part.value).join('')
  console.log(`--- ${name} ${JSON.stringify(input)}\n${text}`)
  return text
}

exports.run = async (extension) => {
  // Some agents call a tool by its reference name. The descriptions name other
  // tools, so the two have to be the same.
  for (const key of ['name', 'toolReferenceName']) {
    assert.deepStrictEqual(
      extension.packageJSON.contributes.languageModelTools.map((tool) => tool[key]),
      names
    )
  }
  if (typeof vscode.lm?.registerTool !== 'function') {
    console.log('no language model tools in vscode ' + vscode.version)
    return false
  }
  for (const name of names) {
    assert.ok(vscode.lm.tools.some((tool) => tool.name === name), name)
  }

  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'psx-dev-lm-')))
  const configuration = vscode.workspace.getConfiguration('psxDev')
  const setRedux = (value) =>
    configuration.update('reduxPath', value, vscode.ConfigurationTarget.Workspace)
  const searchPath = process.env.PATH
  const exe = process.platform === 'win32' ? '.exe' : ''
  const node = await which('node')
  try {
    // The templates, and what they need that isn't there.
    process.env.PATH = folder
    assert.match(
      await call('psxdev_list_templates'),
      /psyqo_cube: PSYQo Cube\. .*\(missing: Git, GNU Make, MIPS Toolchain\)/
    )
    await assert.rejects(
      call('psxdev_create_project', { template: 'nugget_empty', name: 'empty', directory: folder }),
      /Not installed: Git, GNU Make, MIPS Toolchain/
    )
    assert.ok(!fs.existsSync(path.join(folder, 'empty')))

    // Anything that answers to --version passes for the compiler.
    const bin = path.join(folder, 'bin')
    fs.mkdirSync(bin)
    fs.copyFileSync(node, path.join(bin, 'mipsel-none-elf-g++' + exe))
    process.env.PATH = bin + path.delimiter + searchPath
    assert.match(
      await call('psxdev_list_templates'),
      /- psyqo_cube: PSYQo Cube\. [^(]*$/m
    )

    // A project in a new folder, and in one that is there and empty.
    fs.mkdirSync(path.join(folder, 'empty'))
    const created = await call('psxdev_create_project', {
      template: 'nugget_empty',
      name: 'empty',
      directory: folder
    })
    assert.match(created, /Makefile, .*main\.c/)
    assert.ok(fs.existsSync(path.join(folder, 'empty', 'third_party', 'nugget', 'common.mk')))
    for (const [input, error] of [
      [{ template: 'nugget_empty', name: 'empty', directory: folder }, /already exists/],
      [{ template: 'nothing', name: 'other', directory: folder }, /no template "nothing"/],
      [{ template: 'nugget_empty', name: 'a b', directory: folder }, /invalid characters/],
      [{ template: 'nugget_empty', name: 'other', directory: 'here' }, /absolute path/]
    ]) {
      await assert.rejects(call('psxdev_create_project', input), error)
    }

    // A build that works, one that doesn't compile, and one that can't start.
    const project = path.join(folder, 'project')
    const source = path.join(project, 'src', 'main.c')
    fs.mkdirSync(path.dirname(source), { recursive: true })
    fs.writeFileSync(path.join(project, 'Makefile'), 'all:\n\t$(MAKE) -C src\n')
    fs.writeFileSync(
      path.join(project, 'src', 'Makefile'),
      'all:\n\tgcc -c main.c -o main.o\n\t@echo built > ../game.ps-exe\n'
    )
    fs.writeFileSync(source, 'int main() { return 0; }\n')
    const built = await call('psxdev_build', { project })
    assert.match(built, /^The build succeeded/)
    assert.match(built, /make BUILD=Debug\n/)
    const program = path.join(project, 'game.ps-exe')
    assert.ok(built.includes(program))
    fs.writeFileSync(source, 'int main() {\n  return nothing;\n}\n')
    const broken = await call('psxdev_build', { project, configuration: 'release' })
    assert.match(broken, /^The build failed, with exit code 2/)
    assert.ok(
      broken.replaceAll('\\', '/').includes(
        source.replaceAll('\\', '/') + ':2:10: error: '
      ),
      'no file and line'
    )
    await assert.rejects(
      call('psxdev_build', { project: bin }),
      /has no Makefile/
    )

    // The emulator: none, one that ends at once, and one that keeps printing.
    await assert.rejects(call('psxdev_read_redux_output'), /has not started/)
    await assert.rejects(
      call('psxdev_run_in_redux', { project: bin }),
      /no built program/
    )
    await assert.rejects(
      call('psxdev_run_in_redux', { project }),
      /PCSX-Redux isn't installed/
    )
    await setRedux(node)
    assert.match(
      await call('psxdev_run_in_redux', { project, waitSeconds: 30 }),
      /ended with exit code 9.*\nOutput:\n.*-stdout/s
    )
    if (process.platform !== 'win32') {
      const script = path.join(folder, 'redux.sh')
      fs.writeFileSync(script, fakeRedux, { mode: 0o755 })
      await setRedux(script)
      const started = await call('psxdev_run_in_redux', { project, waitSeconds: 1 })
      assert.match(started, /^PCSX-Redux is running/)
      assert.ok(started.includes(`-loadexe ${program} -run\n`), 'arguments')
      assert.match(
        await call('psxdev_read_redux_output', { waitSeconds: 3 }),
        /Output:\nsecond line\n$/
      )
      assert.match(await call('psxdev_read_redux_output'), /Nothing new was printed/)
      assert.match(
        await call('psxdev_read_redux_output', { fromStart: true }),
        /args: .*second line/s
      )
      // The user closes it.
      vscode.window.terminals.find(({ name }) => name === 'PCSX-Redux').dispose()
      assert.match(
        await call('psxdev_read_redux_output', { waitSeconds: 10 }),
        /^PCSX-Redux was closed/
      )
    }
  } finally {
    process.env.PATH = searchPath
    await setRedux(undefined)
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 10 })
  }
  return true
}
