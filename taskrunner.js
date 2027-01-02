'use strict'

const vscode = require('vscode')
const fs = require('node:fs')
const path = require('node:path')

// What each button runs in a project that has no task of that name.
const buttons = {
  'Build Debug': 'BUILD=Debug',
  'Build Release': '',
  Clean: 'clean'
}
const source = 'PSX.Dev'
const makefiles = ['GNUmakefile', 'makefile', 'Makefile']

// What is chosen in the panel belongs to the user and not to the project, so it
// is kept by VS Code for the workspace, and never written in the project.
let workspaceState

function projectFolder () {
  return vscode.workspace.workspaceFolders?.[0]
}

function setting (name) {
  return vscode.workspace
    .getConfiguration('psxDev', projectFolder()?.uri)
    .get(name)
}

// Splits a line of NAME=value into arguments, without their quotes. What a shell
// would expand is refused, as each shell does it in its own way.
function parseVariables (line) {
  const words = line.match(/(?:[^\s"']|"[^"]*"?|'[^']*'?)+/g) || []
  return words.map((word) => {
    const text = word.replace(
      /"([^"]*)"|'([^']*)'/g,
      (_, double, single) => double ?? single
    )
    if (!/^[A-Za-z_][\w.-]*[:+?]?=/.test(text)) {
      throw new Error(
        `Build variables are written NAME=value, which '${word}' is not.`
      )
    }
    if (/["'`$]/.test(text) || (/\\/.test(text) && process.platform !== 'win32')) {
      throw new Error(
        `The build variable '${word}' has a character that can't be used here.`
      )
    }
    return text
  })
}

const needsQuotes = (argument) => !/^[\w./\\:=+@-]+$/.test(argument)

// For the end of a command line. VS Code hands that line to PowerShell in a way
// that loses double quotes, and sh takes single ones too.
function quote (argument) {
  return needsQuotes(argument) ? `'${argument}'` : argument
}

// For a list of arguments, where VS Code adds the quotes of the shell it uses.
function shellArgument (argument) {
  return needsQuotes(argument)
    ? { value: argument, quoting: vscode.ShellQuoting.Strong }
    : argument
}

function getVariables () {
  return workspaceState.get('buildVariables', '')
}

async function setVariables (line) {
  parseVariables(line)
  await workspaceState.update('buildVariables', line.trim() || undefined)
}

function getMakeFolder () {
  return workspaceState.get('makeFolder') || setting('makeFolder') || undefined
}

function hasMakefileIn (directory) {
  return makefiles.some((name) => fs.existsSync(path.join(directory, name)))
}

function hasMakefile (folder) {
  return hasMakefileIn(path.resolve(projectFolder().uri.fsPath, folder))
}

async function chooseMakeFolder () {
  const project = projectFolder()
  if (!project) throw new Error('Please open a project first.')
  const found = await vscode.workspace.findFiles(
    new vscode.RelativePattern(project, `**/{${makefiles.join(',')}}`),
    '**/node_modules/**'
  )
  if (found.length === 0) throw new Error('This project has no Makefile.')
  const folders = new Set(
    found.map(
      (uri) =>
        path.posix.relative(project.uri.path, path.posix.dirname(uri.path)) ||
        '.'
    )
  )
  const choice = await vscode.window.showQuickPick(
    [...folders].sort().map((folder) => ({
      label: folder === '.' ? project.name : folder,
      description: folder === '.' ? "the project's own folder" : '',
      folder
    })),
    { placeHolder: 'Folder to run make in' }
  )
  if (!choice) return undefined
  await workspaceState.update('makeFolder', choice.folder)
  return choice.folder
}

function makeArguments (name, variables) {
  // A BUILD of your own replaces the button's.
  const own =
    name === 'Build Debug' &&
    variables.some((text) => /^BUILD[:+?]?=/.test(text))
  return [own ? '' : buttons[name], ...variables].filter(Boolean)
}

function createTask (name, execution, scope, problemMatchers) {
  const task = new vscode.Task(
    { type: 'psxDev', task: name },
    scope,
    name,
    source,
    execution,
    problemMatchers
  )
  task.group =
    name === 'Clean' ? vscode.TaskGroup.Clean : vscode.TaskGroup.Build
  return task
}

function makeTask (name, folder, variables) {
  const project = projectFolder()
  const cwd = path.resolve(project.uri.fsPath, folder)
  // $gcc looks for the files from the project's folder, so in another one it
  // would list errors in files that don't exist.
  const atRoot = path.relative(cwd, project.uri.fsPath) === ''
  return createTask(
    name,
    new vscode.ShellExecution(
      'make',
      makeArguments(name, variables).map(shellArgument),
      { cwd }
    ),
    project,
    atRoot && name !== 'Clean' ? ['$gcc'] : []
  )
}

// The task of that name in the tasks of a tasks.json, as it is written there.
function findTask (tasks, name) {
  if (!Array.isArray(tasks)) return undefined
  const task = tasks.find(
    (task) =>
      (task.label ?? task.taskName) === name && task.type !== 'psxDev'
  )
  const system = { win32: 'windows', darwin: 'osx' }[process.platform] || 'linux'
  return task && { ...task, ...task[system] }
}

function configuredTask (name) {
  return findTask(
    vscode.workspace.getConfiguration('tasks', projectFolder()?.uri).get('tasks'),
    name
  )
}

const text = (value) => (typeof value === 'object' ? value.value : value)

const isMake = (program) =>
  /^(?:.*[\\/])?(?:g|mingw32-)?make(?:\.exe)?$/i.test(program)

// A command line whose last command is a call to make, and so can take more
// arguments at its end.
function endsWithMake (commandLine) {
  const last = /(?:^|[;&|])[ \t]*(?:\w+=[^\s"';&|]*[ \t]+)*(?:"([^"\n]+)"|([^\s"';&|]+))(?:[ \t][^;&|<>#\n]*)?$/.exec(
    commandLine.trim()
  )
  return last !== null && isMake(last[1] ?? last[2])
}

// VS Code runs the tasks of a tasks.json as they are written: to add variables
// to one takes a copy, which doesn't have the tasks that it depends on.
function withVariables (task, variables) {
  const { execution } = task
  const refuse = (why) => {
    throw new Error(
      `The build variables '${variables.join(' ')}' can't be added to this project's '${task.name}' task, as it ${why}. Empty them in the PSX.Dev panel to run it without.`
    )
  }
  if (configuredTask(task.name)?.dependsOn) refuse('depends on other tasks')
  let copy
  if (execution instanceof vscode.ProcessExecution) {
    if (isMake(execution.process)) {
      copy = new vscode.ProcessExecution(
        execution.process,
        [...execution.args, ...variables],
        execution.options
      )
    }
  } else if (execution instanceof vscode.ShellExecution) {
    if (execution.commandLine !== undefined) {
      if (endsWithMake(execution.commandLine)) {
        copy = new vscode.ShellExecution(
          [execution.commandLine.trimEnd(), ...variables.map(quote)].join(' '),
          execution.options
        )
      }
    } else if (isMake(text(execution.command))) {
      copy = new vscode.ShellExecution(
        execution.command,
        [...execution.args, ...variables.map(shellArgument)],
        execution.options
      )
    }
  }
  if (!copy) refuse("isn't a make command")
  const result = createTask(task.name, copy, task.scope, task.problemMatchers)
  result.presentationOptions = task.presentationOptions
  return result
}

async function run (name) {
  const project = projectFolder()
  if (!project) throw new Error('Please open a project first.')
  // The line may change while the tasks are fetched.
  const variables = parseVariables(getVariables())
  // This is what asks for trust.
  const tasks = await vscode.tasks.fetchTasks()
  if (!vscode.workspace.isTrusted) return undefined
  const task = tasks.find(
    (task) => task.name === name && task.source !== source
  )
  if (task) {
    return vscode.tasks.executeTask(
      variables.length === 0 || task.definition.type === 'psxDev'
        ? task
        : withVariables(task, variables)
    )
  }

  let folder = getMakeFolder()
  if (!folder || !hasMakefile(folder)) {
    if (hasMakefile('.')) {
      folder = '.'
      await workspaceState.update('makeFolder', folder)
    } else {
      folder = await chooseMakeFolder()
    }
  }
  if (!folder) return undefined
  return vscode.tasks.executeTask(makeTask(name, folder, variables))
}

// What the panel shows. It doesn't fetch the tasks, as that asks for trust.
function describe () {
  const project = projectFolder()
  if (!project) return {}
  const variables = parseVariables(getVariables())
  const folder = getMakeFolder() || (hasMakefile('.') ? '.' : undefined)
  const commands = Object.keys(buttons).map((name) => {
    const task = configuredTask(name)
    if (!task) {
      const command = ['make', ...makeArguments(name, variables).map(quote)]
      return { name, command: command.join(' ') }
    }
    const command = [task.command, ...(task.args || [])].map(text).join(' ')
    const takesVariables =
      ['shell', 'process', undefined].includes(task.type) &&
      !task.dependsOn &&
      endsWithMake(command)
    return {
      name,
      own: true,
      takesVariables,
      command: takesVariables ? [command, ...variables.map(quote)].join(' ') : undefined
    }
  })
  return {
    project: project.name,
    folder,
    variables: getVariables(),
    sets: setting('buildVariableSets') || {},
    commands
  }
}

// Offers the same tasks to Run Build Task, once the project has used them.
const taskProvider = {
  provideTasks () {
    const folder = projectFolder() && getMakeFolder()
    if (!folder || !hasMakefile(folder)) return []
    const variables = parseVariables(getVariables())
    return Object.keys(buttons)
      .filter((name) => !configuredTask(name))
      .map((name) => makeTask(name, folder, variables))
  },
  resolveTask (task) {
    const name = task.definition.task
    const folder = projectFolder() && (getMakeFolder() || '.')
    if (!folder || !(name in buttons)) return undefined
    const variables = parseVariables(getVariables())
    const { execution } = makeTask(name, folder, variables)
    // VS Code only takes an answer that has the definition it gave.
    return new vscode.Task(
      task.definition,
      task.scope ?? projectFolder(),
      task.name,
      source,
      execution,
      task.problemMatchers
    )
  }
}

exports.activate = (context) => {
  workspaceState = context.workspaceState
  context.subscriptions.push(
    vscode.tasks.registerTaskProvider('psxDev', taskProvider)
  )
}
exports.run = run
exports.describe = describe
exports.setVariables = setVariables
exports.chooseMakeFolder = chooseMakeFolder
exports.parseVariables = parseVariables

// For builder.js, which runs the same commands in its own way.
exports.buildVariables = () => parseVariables(getVariables())
exports.endsWithMake = endsWithMake
exports.findTask = findTask
exports.getMakeFolder = getMakeFolder
exports.hasMakefileIn = hasMakefileIn
exports.makeArguments = makeArguments
exports.quote = quote
