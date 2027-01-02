'use strict'

// Builds a project and returns what the compiler said, for the language model
// tools. The buttons go through taskrunner.js, whose tasks only print.

const vscode = require('vscode')
const fs = require('node:fs')
const path = require('node:path')
const taskRunner = require('./taskrunner.js')
const { CapturedRun } = require('./capture.js')

const labels = { debug: 'Build Debug', release: 'Build Release' }

const samePath = (a, b) => path.relative(a, b) === ''

function openFolder () {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath
}

// The folder that a tool was given, or the one that is open.
function resolveProject (project) {
  if (!project) {
    const folder = openFolder()
    if (!folder) {
      throw new Error(
        'No folder is open in VS Code. Give the absolute path of the project in "project".'
      )
    }
    return folder
  }
  if (!path.isAbsolute(project)) {
    throw new Error(`"project" has to be an absolute path, which ${project} is not.`)
  }
  if (!fs.statSync(project, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`There is no folder ${project}.`)
  }
  return path.normalize(project)
}

function readJson (project, name) {
  const file = path.join(project, '.vscode', name)
  let text
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {
    return undefined
  }
  // VS Code takes comments and trailing commas in these files.
  const string = '"(?:\\\\.|[^"\\\\])*"'
  const plain = text
    .replace(new RegExp(`(${string})|//.*|/\\*[^]*?\\*/`, 'g'), (_, text) => text ?? ' ')
    .replace(new RegExp(`(${string})|,(?=\\s*[}\\]])`, 'g'), '$1')
  try {
    return JSON.parse(plain)
  } catch (error) {
    throw new Error(`${file} can't be read: ${error.message}`)
  }
}

// The variables of tasks.json and launch.json that the templates use, and a few
// more that need nothing but the project.
function expand (text, project) {
  return text.replace(/\$\{([^}]+)\}/g, (whole, name) => {
    switch (name) {
      case 'workspaceFolder':
      case 'workspaceRoot':
        return project
      case 'workspaceFolderBasename':
      case 'workspaceRootFolderName':
        return path.basename(project)
      case 'pathSeparator':
      case '/':
        return path.sep
    }
    const [, kind, key] = /^(env|config):(.+)$/.exec(name) || []
    if (kind === 'env') return process.env[key] ?? ''
    if (kind === 'config') {
      const value = vscode.workspace.getConfiguration().get(key)
      if (value !== undefined) return String(value)
    }
    throw new Error(
      `This project's tasks.json or launch.json uses ${whole}, which only VS Code itself can fill in. Ask the user to run the build from the PSX.Dev panel.`
    )
  })
}

// An argument for the shell that runs the command line: sh, or cmd.exe.
function shellQuote (text) {
  if (/^[\w./\\:=+@-]+$/.test(text)) return text
  if (process.platform !== 'win32') return `'${text.replaceAll("'", "'\\''")}'`
  // There is no way to write these for cmd.exe that every program understands.
  if (/["%]/.test(text)) {
    throw new Error(
      `${text} has a character that can't be given to cmd.exe. Ask the user to run the build from the PSX.Dev panel.`
    )
  }
  return `"${text}"`
}

// The same argument where there is no shell, and the line is only shown.
const display = (text) => (/^[\w./\\:=+@-]+$/.test(text) ? text : `'${text}'`)

// What to run for the task of that name: its own command, after those of the
// tasks that it depends on.
function taskSteps (tasks, label, project, seen = []) {
  const task = taskRunner.findTask(tasks, label)
  if (!task || seen.includes(label)) {
    throw new Error(`This project's tasks.json has no usable task "${label}".`)
  }
  const refuse = (why) => {
    throw new Error(
      `The task "${label}" ${why}, which can't be run here. Ask the user to run the build from the PSX.Dev panel.`
    )
  }
  const steps = []
  const before = [task.dependsOn ?? []].flat()
  if (before.length > 1 && task.dependsOrder !== 'sequence') {
    refuse('depends on tasks that run at the same time')
  }
  if (task.isBackground) refuse('keeps running in the background')
  if (task.options?.shell) refuse('has a shell of its own')
  for (const name of before) {
    steps.push(...taskSteps(tasks, name, project, [...seen, label]))
  }
  const fill = (value) => expand(String(value?.value ?? value), project)
  const cwd = path.resolve(project, fill(task.options?.cwd ?? '.'))
  const env = Object.fromEntries(
    Object.entries(task.options?.env ?? {}).map(([key, value]) => [key, fill(value)])
  )
  const args = (task.args ?? []).map(fill)
  const add = (command, args, shell) => {
    const text = [command, ...args.map(shell ? shellQuote : display)].join(' ')
    steps.push(
      shell ? { command: text, text, cwd, env, shell } : { command, args, text, cwd, env }
    )
  }
  if (task.type === 'cmake') {
    // CMake Tools runs these. The presets say the same to cmake itself.
    if (task.command === 'configure') {
      add('cmake', ['--preset', fill(task.preset)])
    } else if (task.command === 'build') {
      add('cmake', ['--build', '--preset', fill(task.preset)])
    } else {
      refuse(`is a CMake ${task.command}`)
    }
  } else if (!['shell', 'process', undefined].includes(task.type)) {
    refuse(`is of the type ${task.type}`)
  } else if (task.command) {
    const command = fill(task.command)
    const shell = task.type === 'shell'
    // With arguments of its own, the command is a program and not a line.
    const isProgram = args.length > 0 || typeof task.command === 'object'
    const quoted = shell && isProgram && !/^(["']).*\1$/.test(command)
    add(quoted ? shellQuote(command) : command, args, shell)
  } else if (before.length === 0) {
    refuse('has no command')
  }
  return steps
}

// The command lines of a build, the same as those of the panel's buttons.
function buildSteps (project, configuration) {
  const label = labels[configuration]
  const isOpen = openFolder() !== undefined && samePath(project, openFolder())
  const tasks = isOpen
    ? vscode.workspace
      .getConfiguration('tasks', vscode.workspace.workspaceFolders[0].uri)
      .get('tasks')
    : readJson(project, 'tasks.json')?.tasks
  const variables = isOpen ? taskRunner.buildVariables() : []
  if (taskRunner.findTask(tasks, label)) {
    const steps = taskSteps(tasks, label, project)
    if (variables.length > 0) {
      const last = steps.at(-1)
      if (steps.length > 1 || !taskRunner.endsWithMake(last.text)) {
        throw new Error(
          `The build variables '${variables.join(' ')}' of the PSX.Dev panel can't be added to this project's '${label}' task. Ask the user to empty them in the panel's BUILD tab.`
        )
      }
      last.text = [last.text, ...variables.map(last.shell ? shellQuote : display)].join(' ')
      if (last.shell) last.command = last.text
      else last.args.push(...variables)
    }
    return steps
  }
  const chosen = path.resolve(project, (isOpen && taskRunner.getMakeFolder()) || '.')
  const cwd = taskRunner.hasMakefileIn(chosen) ? chosen : project
  if (!taskRunner.hasMakefileIn(cwd)) {
    throw new Error(
      `${cwd} has no Makefile, and no "${label}" task in .vscode/tasks.json. If the Makefile is in another folder, give that one in "project".`
    )
  }
  const args = taskRunner.makeArguments(label, variables)
  return [
    {
      command: 'make',
      args,
      text: ['make', ...args.map(display)].join(' '),
      cwd
    }
  ]
}

const messageLine =
  /^((?:[A-Za-z]:)?[^:\n]+):(\d+):(?:(\d+):)? (fatal error|error|warning): (.*)$/
// What the linker and make say has no column, and often no line either.
const linkLine =
  /undefined reference to|multiple definition of|cannot find -l|will not fit in region|region .* overflowed|No rule to make target/

// Adds the errors and warnings in the output of one step, with absolute paths.
function parseMessages (output, cwd, { errors, warnings }) {
  const folders = [cwd]
  for (const line of output.split(/\r?\n/)) {
    const move = /: (Entering|Leaving) directory ['`](.*)'$/.exec(line)
    if (move) {
      if (move[1] === 'Entering') folders.push(move[2])
      else if (folders.length > 1) folders.pop()
      continue
    }
    const message = messageLine.exec(line)
    if (message) {
      const [, file, row, column, severity, text] = message
      const full = folders
        .map((folder) => path.resolve(folder, file))
        .findLast((file) => fs.existsSync(file))
      const place = [full ?? file, row, column].filter(Boolean).join(':')
      const list = severity === 'warning' ? warnings : errors
      const entry = `${place}: ${severity}: ${text}`
      // The same header gets compiled many times.
      if (!list.includes(entry)) list.push(entry)
    } else if (linkLine.test(line)) {
      if (!errors.includes(line.trim())) errors.push(line.trim())
    }
  }
}

const programFile = /\.(?:ps-exe|psexe|elf)$/i
const discFile = /\.cue$/i

// The files of these kinds that builds left in the project, newest first.
function findBuilt (project, pattern) {
  const found = []
  const visit = (folder, depth) => {
    let entries
    try {
      entries = fs.readdirSync(folder, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const file = path.join(folder, entry.name)
      if (entry.isDirectory()) {
        // What the project is made with has programs of its own.
        const skip =
          /^(?:\.|node_modules$|third_party$|env$|madnight_engine$|ps1-bare-metal$)/
        if (depth < 6 && !skip.test(entry.name)) visit(file, depth + 1)
      } else if (pattern.test(entry.name)) {
        found.push({ file, time: fs.statSync(file).mtimeMs })
      }
    }
  }
  visit(project, 0)
  return found.sort((a, b) => b.time - a.time).map(({ file }) => file)
}

// The program with its names and lines, for a program that was built with it.
// make leaves it beside the other, and xmake in a folder near it.
function findElf (program, project) {
  if (/\.elf$/i.test(program)) return program
  const elf = program.replace(programFile, '.elf')
  if (fs.existsSync(elf)) return elf
  return (
    project &&
    findBuilt(project, /\.elf$/i).find((file) => path.basename(file) === path.basename(elf))
  )
}

function findOutputs (project) {
  // The .elf beside an executable is the same program, for the debugger.
  const programs = findBuilt(project, programFile)
  const stem = (file) => file.replace(programFile, '')
  return {
    programs: programs.filter(
      (file) =>
        !/\.elf$/i.test(file) ||
        !programs.some((other) => other !== file && stem(other) === stem(file))
    ),
    discs: findBuilt(project, discFile)
  }
}

let current

async function build (project, configuration, steps, token) {
  if (current) throw new Error('Another build is still running.')
  const run = new CapturedRun(
    // Messages in English, which is what gets looked for in them, and make says
    // which folder it is in, which the one of macOS doesn't on its own.
    steps.map((step) => ({
      ...step,
      env: { LC_ALL: 'C', MAKEFLAGS: process.env.MAKEFLAGS || 'w', ...step.env }
    }))
  )
  current = run
  const cancelled = token?.onCancellationRequested(() => run.kill())
  try {
    const open = vscode.workspace.workspaceFolders?.[0]
    const isOpen = open !== undefined && samePath(project, open.uri.fsPath)
    const label = labels[configuration]
    const task = new vscode.Task(
      // Another one than the button's: VS Code runs each task once at a time.
      { type: 'psxDev', task: `${label} (chat)` },
      isOpen ? open : vscode.TaskScope.Workspace,
      `${label} (chat)`,
      'PSX.Dev',
      new vscode.CustomExecution(async () => run.terminal),
      // $gcc takes the paths from the folder that is open.
      isOpen && steps.every(({ cwd }) => samePath(cwd, project)) ? ['$gcc'] : []
    )
    task.presentationOptions = {
      reveal: vscode.TaskRevealKind.Silent,
      clear: true
    }
    await vscode.tasks.executeTask(task)
    if (token?.isCancellationRequested) run.kill()
    await run.done
  } finally {
    cancelled?.dispose()
    current = undefined
  }
  const messages = { errors: [], warnings: [] }
  for (const { cwd, text } of run.sections()) parseMessages(text, cwd, messages)
  return {
    steps,
    exitCode: run.exitCode,
    output: run.output,
    ...messages,
    ...findOutputs(project)
  }
}

exports.build = build
exports.buildSteps = buildSteps
exports.findElf = findElf
exports.findOutputs = findOutputs
exports.resolveProject = resolveProject
