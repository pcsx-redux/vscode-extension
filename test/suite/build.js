'use strict'

// Runs the build commands in an empty project that gets its files here, with a
// Makefile that writes down what it was given.

const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')
const vscode = require('vscode')
const taskRunner = require('../../taskrunner.js')

const makefile = `BUILD ?= Release
BOOT = rom
all:
	@printf '%s\\n' 'build $(BUILD) $(BOOT) $(FLAGS)' > ran.txt
clean:
	@printf '%s\\n' 'clean $(BOOT)' > ran.txt
`

async function until (what, check) {
  for (let i = 0; i < 200; i++) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  assert.fail('timed out waiting for ' + what)
}

exports.run = async () => {
  const root = vscode.workspace.workspaceFolders[0].uri.fsPath
  const write = (name, content) => {
    const file = path.join(root, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
  }

  // Runs one button, and returns the line its make wrote.
  async function ran (name, folder) {
    const file = path.join(root, folder, 'ran.txt')
    fs.rmSync(file, { force: true })
    let execution
    let ended
    const end = new Promise((resolve) => {
      ended = vscode.tasks.onDidEndTask((event) => {
        if (event.execution.task.name === name) resolve()
      })
    })
    try {
      execution = await taskRunner.run(name)
      assert.ok(execution, name + ' ran nothing')
      await Promise.race([
        end,
        new Promise((resolve, reject) =>
          setTimeout(() => reject(new Error(name + ' did not end')), 60000)
        )
      ])
    } finally {
      ended.dispose()
    }
    assert.ok(fs.existsSync(file), `${name} did not run make in ${folder}`)
    return fs.readFileSync(file, 'utf8').trim()
  }

  const provided = async () =>
    (await vscode.tasks.fetchTasks({ type: 'psxDev' })).map(({ name }) => name)

  // A project without tasks or a Makefile.
  await assert.rejects(taskRunner.run('Build Debug'), /no Makefile/)
  assert.deepStrictEqual(await provided(), [])

  // One with a Makefile in a folder that its settings name.
  write('bios/Makefile', makefile)
  await vscode.workspace
    .getConfiguration('psxDev')
    .update('makeFolder', 'bios', vscode.ConfigurationTarget.Workspace)
  assert.strictEqual(await ran('Build Debug', 'bios'), 'build Debug rom')
  assert.strictEqual(await ran('Build Release', 'bios'), 'build Release rom')
  assert.strictEqual(await ran('Clean', 'bios'), 'clean rom')
  assert.deepStrictEqual(await provided(), [
    'Build Debug',
    'Build Release',
    'Clean'
  ])

  // The variables are on the command line: BOOT is a plain = in the Makefile.
  await taskRunner.setVariables('BOOT=cart  FLAGS="two words; echo"')
  assert.strictEqual(
    await ran('Build Debug', 'bios'),
    'build Debug cart two words; echo'
  )
  assert.strictEqual(
    await ran('Build Release', 'bios'),
    'build Release cart two words; echo'
  )
  assert.strictEqual(await ran('Clean', 'bios'), 'clean cart')
  await taskRunner.setVariables('BUILD=SmallDebug')
  assert.strictEqual(await ran('Build Debug', 'bios'), 'build SmallDebug rom')
  assert.strictEqual(
    taskRunner.describe().commands[0].command,
    'make BUILD=SmallDebug'
  )

  // A line that is refused leaves the one before.
  for (const line of ['cart', 'A=1 cart', 'A=$(id)', 'A=`id`', 'A="1', '=1']) {
    await assert.rejects(taskRunner.setVariables(line), /build variable/i, line)
  }
  assert.strictEqual(taskRunner.describe().variables, 'BUILD=SmallDebug')
  await taskRunner.setVariables('')

  // Tasks of the project's own, as the templates write them, go first.
  write('Makefile', makefile)
  const own = async (tasks) => {
    write(
      '.vscode/tasks.json',
      JSON.stringify({ version: '2.0.0', tasks })
    )
    const wanted = JSON.stringify(tasks)
    await until('tasks.json', async () => {
      const read = vscode.workspace.getConfiguration('tasks').get('tasks')
      return JSON.stringify(read) === wanted
    })
    await until('the tasks', async () => {
      const found = (await vscode.tasks.fetchTasks()).filter(
        (task) => task.source === 'Workspace'
      )
      return found.length === tasks.length
    })
  }
  const debug = { label: 'Build Debug', type: 'shell' }
  await own([
    { ...debug, command: 'make BUILD=Debug OWN=1', problemMatcher: [] },
    { label: 'Clean', type: 'process', command: 'make', args: ['clean'] }
  ])
  assert.strictEqual(await ran('Build Debug', '.'), 'build Debug rom')
  assert.strictEqual(await ran('Build Release', 'bios'), 'build Release rom')
  assert.deepStrictEqual(await provided(), ['Build Release'])
  await taskRunner.setVariables('BOOT=cart BUILD=Small FLAGS="a; b,c"')
  assert.strictEqual(await ran('Build Debug', '.'), 'build Small cart a; b,c')
  await taskRunner.setVariables('BOOT=cart BUILD=Small FLAGS="a b"')
  assert.strictEqual(await ran('Build Debug', '.'), 'build Small cart a b')
  assert.strictEqual(await ran('Clean', '.'), 'clean cart')
  assert.strictEqual(
    taskRunner.describe().commands[0].command,
    'make BUILD=Debug OWN=1 BOOT=cart BUILD=Small \'FLAGS=a b\''
  )

  await own([{ ...debug, command: 'make', args: ['BUILD=Debug'] }])
  assert.strictEqual(await ran('Build Debug', '.'), 'build Small cart a b')

  // Where the variables can't be added, nothing is built without them.
  for (const task of [
    { ...debug, command: 'make && echo done' },
    { ...debug, command: 'make\necho done' },
    { ...debug, command: 'cmake --build make' },
    { ...debug, command: 'make', dependsOn: 'Clean' }
  ]) {
    await own([task, { label: 'Clean', type: 'shell', command: 'make clean' }])
    await assert.rejects(taskRunner.run('Build Debug'), /can't be added/)
    assert.strictEqual(
      taskRunner.describe().commands[0].takesVariables,
      false
    )
  }
  await taskRunner.setVariables('')
  assert.strictEqual(await ran('Build Debug', '.'), 'build Release rom')
}
