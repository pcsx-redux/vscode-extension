'use strict'

// The tools that an agent in the chat can call. Their names, descriptions and
// parameters are in package.json, under languageModelTools.

const vscode = require('vscode')
const fs = require('node:fs')
const path = require('node:path')
const builder = require('./builder.js')
const hardwareDocs = require('./hardwaredocs.js')
const pcsxRedux = require('./pcsx-redux.js')
const templates = require('./templates.js')
const tools = require('./tools.js')
const { CapturedRun } = require('./capture.js')

// A model reads all of an answer, so a long output is cut to its end.
const outputLimit = 12000
const messageLimit = 30

// The PCSX-Redux that the tools started, and how far its output was read.
let redux

function tail (text, limit = outputLimit) {
  if (text.length <= limit) return text
  const cut = text.slice(-limit)
  return `(The first ${text.length - limit} characters are left out.)\n${cut}`
}

const toolNames = (names) => names.map((name) => tools.list[name].name).join(', ')

const howToInstall =
  'The user can install what is missing in the TOOLS tab of the PSX.Dev panel (command "PSX.Dev: Show panel").'

function requireTrust () {
  if (!vscode.workspace.isTrusted) {
    throw new Error(
      'This window is in Restricted Mode. Ask the user to trust its folder first (command "Workspaces: Manage Workspace Trust").'
    )
  }
}

function absolute (file, what) {
  if (!path.isAbsolute(file)) {
    throw new Error(`"${what}" has to be an absolute path, which ${file} is not.`)
  }
  return path.normalize(file)
}

// What is asked before a tool runs. The values come from a model, so they are
// shown as they are, and not as markdown. The chat is narrow: paths go in the
// text, which wraps, as a code block would hide their end.
function confirm (title, text, values, commands) {
  const message = new vscode.MarkdownString(text)
  for (const value of values) message.appendMarkdown('\n\n').appendText(value)
  if (commands) {
    message.appendMarkdown('\n\nThis runs:').appendCodeblock(commands.join('\n'), 'sh')
  }
  return { title, message }
}

// What the user was shown, for each call that is being asked about: several, if
// the same one is asked about twice. Files can change while the question is open,
// and then something else would run.
const shown = new Map()

function show (tool, input, plan) {
  const key = tool + JSON.stringify(input)
  shown.set(key, [...(shown.get(key) ?? []), JSON.stringify(plan)])
}

function checkShown (tool, input, plan) {
  const plans = shown.get(tool + JSON.stringify(input)) ?? []
  const index = plans.indexOf(JSON.stringify(plan))
  if (index !== -1) plans.splice(index, 1)
  else if (plans.length > 0) {
    throw new Error(
      'What this would run has changed since the user was asked. Call the tool again.'
    )
  }
}

const listTemplates = {
  prepareInvocation: () => ({
    invocationMessage: 'Listing the PlayStation 1 templates'
  }),
  invoke: async () => {
    const all = Object.entries(templates.list)
    const missing = await tools.missing([
      ...new Set(all.flatMap(([, template]) => template.requiredTools))
    ])
    const lines = [
      'Not sure which one? psyqo_cube is a small 3D program and psyqo_sprite a small 2D game, both in C++ with the PSYQo library.'
    ]
    for (const [category, { description }] of Object.entries(templates.categories)) {
      lines.push('', `## ${category}`, description, '')
      for (const [id, template] of all) {
        if (template.category !== category) continue
        const needs = template.requiredTools.filter((name) => missing.includes(name))
        lines.push(
          `- ${id}: ${template.name}. ${template.description}` +
            (needs.length > 0 ? ` (missing: ${toolNames(needs)})` : '')
        )
      }
    }
    lines.push(
      '',
      missing.length > 0
        ? `A template can't be created while a tool it needs is missing. ${howToInstall}`
        : 'Every tool that the templates need is installed.'
    )
    return lines.join('\n')
  }
}

const createProject = {
  prepareInvocation: ({ template, name, directory }) => ({
    invocationMessage: `Creating the project ${name}`,
    confirmationMessages: confirm(
      'Create a PlayStation 1 project?',
      'With the libraries it needs downloaded from GitHub. The template and the new folder:',
      [templates.list[template]?.name ?? template, path.join(directory, name)]
    )
  }),
  invoke: async ({ template, name, directory }) => {
    requireTrust()
    const parent = absolute(directory, 'directory')
    const entry = Object.hasOwn(templates.list, template) && templates.list[template]
    if (!entry) {
      throw new Error(
        `There is no template "${template}". psxdev_list_templates returns the ids.`
      )
    }
    const missing = await tools.missing(entry.requiredTools)
    if (missing.length > 0) {
      throw new Error(`Not installed: ${toolNames(missing)}. ${howToInstall}`)
    }
    const folder = await templates.createProjectFromTemplate(tools.list, {
      template,
      name,
      path: parent,
      allowEmpty: true
    })
    const files = fs
      .readdirSync(folder, { withFileTypes: true })
      .filter((file) => file.name !== '.git')
      .map((file) => file.name + (file.isDirectory() ? '/' : ''))
    return [
      `Created ${folder} from ${template}.`,
      `In it: ${files.join(', ')}`,
      `Documentation: ${entry.url}`,
      `More examples: ${entry.examples}`,
      `Next: psxdev_build with "project": ${JSON.stringify(folder)}.`
    ].join('\n')
  }
}

function listMessages (title, messages) {
  if (messages.length === 0) return []
  const lines = ['', `${title} (${messages.length}):`, ...messages.slice(0, messageLimit)]
  if (messages.length > messageLimit) {
    lines.push(`and ${messages.length - messageLimit} more`)
  }
  return lines
}

const build = {
  prepareInvocation: (input) => {
    const { project, configuration = 'debug' } = input
    const folder = builder.resolveProject(project)
    const steps = builder.buildSteps(folder, configuration)
    show('build', input, steps)
    return {
      invocationMessage: `Building ${path.basename(folder)} (${configuration})`,
      confirmationMessages: confirm(
        'Build this PlayStation 1 project?',
        'In this folder:',
        [steps.at(-1).cwd],
        steps.map(({ text }) => text)
      )
    }
  },
  invoke: async (input, token) => {
    requireTrust()
    const { project, configuration = 'debug' } = input
    const folder = builder.resolveProject(project)
    const steps = builder.buildSteps(folder, configuration)
    checkShown('build', input, steps)
    const result = await builder.build(folder, configuration, steps, token)
    const commands = result.steps.map(({ text }) => text).join('; ')
    const ran = `Ran in ${result.steps.at(-1).cwd}: ${commands}`
    if (result.exitCode < 0) {
      throw new Error('The build was stopped before its end.')
    }
    if (result.exitCode === 0) {
      return [
        'The build succeeded.',
        ran,
        result.programs.length > 0
          ? `Programs, newest first: ${result.programs.slice(0, 5).join(', ')}`
          : 'No .ps-exe, .psexe or .elf file was found in the project.',
        ...(result.discs.length > 0
          ? [`Disc images: ${result.discs.slice(0, 5).join(', ')}`]
          : []),
        ...(result.warnings.length > 0
          ? listMessages('Warnings', result.warnings)
          : ['No warnings.'])
      ].join('\n')
    }
    const missing = await tools.missing([
      'toolchain',
      ...['make', 'cmake', 'xmake'].filter((name) =>
        result.steps.some(({ text }) => text.includes(name))
      )
    ])
    return [
      `The build failed, with exit code ${result.exitCode}.`,
      ran,
      ...(result.programs.length > 0
        ? [`${result.programs[0]} is from an earlier build.`]
        : []),
      ...(missing.length > 0
        ? [`Not installed: ${toolNames(missing)}. ${howToInstall}`]
        : []),
      ...(result.errors.length > 0
        ? listMessages('Errors', result.errors)
        : ['', 'No line of the output looks like an error of the compiler or the linker.']),
      ...listMessages('Warnings', result.warnings),
      '',
      'End of the output:',
      tail(result.output, 6000)
    ].join('\n')
  }
}

function wait (run, seconds, token) {
  const milliseconds = Math.min(Math.max(Number(seconds) || 0, 0), 60) * 1000
  return new Promise((resolve) => {
    const cancelled = token?.onCancellationRequested(() => done())
    const timer = setTimeout(() => done(), milliseconds)
    const done = () => {
      clearTimeout(timer)
      cancelled?.dispose()
      resolve()
    }
    run.done.then(done)
  })
}

function readRedux (started, fromStart) {
  const { run, program } = started
  const text = run.since(fromStart ? 0 : started.read)
  started.read = run.length
  const state = run.running
    ? `PCSX-Redux is running ${program}.`
    : run.exitCode < 0
      ? `PCSX-Redux was closed. It ran ${program}.`
      : `PCSX-Redux has ended with exit code ${run.exitCode}. It ran ${program}.`
  if (text.trim() === '') {
    return `${state}\nNothing ${fromStart ? 'was' : 'new was'} printed.`
  }
  return `${state}\nOutput:\n${tail(text)}`
}

// Which program to start, and which disc is in the drive.
function whatToRun ({ project, executable, disc }) {
  let folder
  try {
    folder = builder.resolveProject(project)
  } catch (error) {
    // Paths are enough, if they were given.
    if (project || !(executable || disc)) throw error
  }
  const existing = (file, what) => {
    const full = absolute(file, what)
    if (!fs.existsSync(full)) throw new Error(`There is no ${full}.`)
    return full
  }
  const image = disc && existing(disc, 'disc')
  let program = executable && existing(executable, 'executable')
  if (!program && !image) {
    program = builder.findOutputs(folder).programs[0]
    if (!program) {
      throw new Error(
        `There is no built program in ${folder}. Build it first, with psxdev_build.`
      )
    }
  }
  return { folder, program, image }
}

const runInRedux = {
  prepareInvocation: (input) => {
    const { program, image } = whatToRun(input)
    show('run', input, [program, image])
    return {
      invocationMessage: 'Starting PCSX-Redux',
      confirmationMessages: confirm(
        'Start PCSX-Redux?',
        'The PlayStation 1 emulator opens in a window of its own' +
          (redux?.run.running ? ', in place of the one that is running' : '') +
          ', with:',
        [program, image].filter(Boolean)
      )
    }
  },
  invoke: async (input, token) => {
    requireTrust()
    const { folder, program, image } = whatToRun(input)
    checkShown('run', input, [program, image])
    if ((await tools.missing(['redux'])).length > 0) {
      throw new Error(`PCSX-Redux isn't installed. ${howToInstall}`)
    }
    const { program: command, args, cwd } = await pcsxRedux.launchCommand(folder)
    if (image) args.push('-iso', image)
    if (program) args.push('-loadexe', program)
    args.push('-run')
    if (redux?.run.running) {
      redux.run.kill()
      await redux.run.done
    }
    const run = new CapturedRun([{ command, args, cwd, text: 'PCSX-Redux' }])
    // Another call may start one of its own during the wait.
    const started = { run, program: program ?? image, read: 0 }
    redux = started
    vscode.window.createTerminal({ name: 'PCSX-Redux', pty: run.terminal }).show(true)
    await wait(run, input.waitSeconds ?? 5, token)
    return readRedux(started)
  }
}

const readReduxOutput = {
  prepareInvocation: () => ({
    invocationMessage: 'Reading the output of PCSX-Redux'
  }),
  invoke: async ({ waitSeconds = 0, fromStart = false }, token) => {
    if (!redux) {
      throw new Error(
        'psxdev_run_in_redux has not started PCSX-Redux yet. The output of one that the user started is in its terminal, and can\'t be read here.'
      )
    }
    const started = redux
    await wait(started.run, waitSeconds, token)
    return readRedux(started, fromStart)
  }
}

const searchHardwareDocs = {
  prepareInvocation: ({ query }) => ({
    invocationMessage: `Searching psx-spx for ${query}`
  }),
  invoke: async ({ query, maxSections = 3 }) => {
    const limit = Math.min(Math.max(Math.trunc(Number(maxSections)) || 3, 1), 8)
    const { found, unknown } = await hardwareDocs.search(query, limit)
    const lines = []
    if (unknown.length > 0) {
      lines.push(`Nowhere in psx-spx: ${unknown.join(', ')}.`)
    }
    if (found.length === 0) {
      lines.push(
        'Nothing found. That is about the words of the query, and not about the hardware: try the name or the address of a register, or the name of the chip.'
      )
    }
    // The best one in full, as far as it goes, and less of the others.
    found.forEach(({ page, title, url, text }, index) => {
      const length = index === 0 ? 8000 : 3000
      lines.push(
        '',
        `## ${page}: ${title}`,
        url,
        '',
        text.length > length
          ? `${text.slice(0, length)}\n(Cut here. ${text.length - length} more characters are at the link.)`
          : text
      )
    })
    return lines.join('\n').trim()
  }
}

exports.activate = (context) => {
  // VS Code has this since 1.95. Other editors based on it may not.
  if (typeof vscode.lm?.registerTool !== 'function') return
  hardwareDocs.setStorage(context.globalStorageUri.fsPath)
  for (const [name, tool] of Object.entries({
    psxdev_list_templates: listTemplates,
    psxdev_create_project: createProject,
    psxdev_build: build,
    psxdev_run_in_redux: runInRedux,
    psxdev_read_redux_output: readReduxOutput,
    psxdev_search_hardware_docs: searchHardwareDocs
  })) {
    context.subscriptions.push(
      vscode.lm.registerTool(name, {
        prepareInvocation: ({ input }) => tool.prepareInvocation(input ?? {}),
        invoke: async ({ input }, token) =>
          new vscode.LanguageModelToolResult([
            new vscode.LanguageModelTextPart(await tool.invoke(input ?? {}, token))
          ])
      })
    )
  }
  context.subscriptions.push({ dispose: () => redux?.run.kill() })
}
