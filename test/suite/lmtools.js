'use strict'

// Calls the language model tools as an agent would, in the editors that have
// them. PCSX-Redux and the MIPS compiler are stood in for by other programs, as
// the machines that run this have neither.

const assert = require('node:assert')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const vscode = require('vscode')
const which = require('which')
const templates = require('../../templates.js')
const zlib = require('node:zlib')
const hardwareDocs = require('../../hardwaredocs.js')
const lmTools = require('../../lmtools.js')

const names = [
  'psxdev_list_templates',
  'psxdev_create_project',
  'psxdev_build',
  'psxdev_run_in_redux',
  'psxdev_read_redux_output',
  'psxdev_search_hardware_docs',
  'psxdev_screenshot',
  'psxdev_view_vram',
  'psxdev_read_registers',
  'psxdev_read_memory',
  'psxdev_control_redux'
]

const fakeRedux = `#!/bin/sh
echo "args: $*"
sleep 2
echo "second line"
sleep 60
`

// A PCSX-Redux with nothing but a web server.
const fakeServer = `#!/usr/bin/env node
const port = Number(process.argv[process.argv.indexOf('-webserver-port') + 1])
const ram = Buffer.alloc(0x200000)
ram.write('hello', 0x10020)
const vram = Buffer.alloc(0x100000)
vram.writeUInt16LE(0x7c1f, (5 * 1024 + 10) * 2)
const png = Buffer.alloc(32)
png.writeUInt32BE(320, 16)
png.writeUInt32BE(240, 20)
let running = true
const named = []
require('http').createServer((request, response) => {
  const { pathname, searchParams } = new URL(request.url, 'http://localhost')
  const name = searchParams.get('name')
  const answers = {
    'screen/still': () => png,
    'gpu/vram/raw': () => vram,
    'cpu/ram/raw': () => ram,
    'lua/psxdev-registers': () =>
      Array.from({ length: 39 }, (_, i) => (i === 36 ? 0x10 : i).toString(16).padStart(8, '0')).join(' '),
    'execution-flow': () => {
      if (request.method === 'POST') running = searchParams.get('function') === 'resume'
      return JSON.stringify({ running })
    },
    'state/usage': () => JSON.stringify(named.length ? { named } : {}),
    'state/save': () => { named.push({ name }); return 'saved' },
    'state/load': () => 'loaded'
  }
  const answer = answers[pathname.replace('/api/v1/', '')]
  response.writeHead(answer ? 200 : 404)
  response.end(answer ? answer() : '')
}).listen(port, '127.0.0.1', () => console.log('serving'))
`

let pictures

async function call (name, input = {}, token = undefined) {
  const result = await vscode.lm.invokeTool(name, {
    input,
    toolInvocationToken: undefined
  }, token)
  // Pictures have no value, and are returned with the text.
  pictures = result.content.filter((part) => part.value === undefined)
  const text = result.content.map((part) => part.value ?? '').join('')
  console.log(`--- ${name} ${JSON.stringify(input)}\n${text}`)
  return text
}

// The tasks of a project that isn't open, which VS Code doesn't run for us.
async function buildTasks ({ folder, node }) {
  const project = path.join(folder, 'tasks')
  fs.mkdirSync(path.join(project, '.vscode'), { recursive: true })
  fs.mkdirSync(path.join(project, 'first'))
  fs.writeFileSync(path.join(project, 'first', 'a.c'), '')
  fs.writeFileSync(path.join(project, 'a.c'), '')
  fs.writeFileSync(
    path.join(project, 'print.js'),
    'console.log(process.argv.slice(2).join("|"))\nprocess.exit(Number(process.env.CODE))\n'
  )
  const print = '${workspaceFolder}/print.js'
  const write = (tasks) =>
    fs.writeFileSync(
      path.join(project, '.vscode', 'tasks.json'),
      `{ // as people write it\n "tasks": ${JSON.stringify(tasks)}, /* and, } */ }`
    )
  const first = {
    label: 'First',
    type: 'process',
    command: node,
    args: [print, 'a.c:1:2: error: in the first'],
    options: { cwd: '${workspaceFolder}/first', env: { CODE: '3' } }
  }
  const debug = { ...first, label: 'Build Debug', dependsOn: 'First', options: {} }
  write([first, debug])
  const failed = await call('psxdev_build', { project })
  assert.match(failed, /^The build failed, with exit code 3/)
  const place = path.join(project, 'first', 'a.c') + ':1:2: error: in the first'
  assert.ok(failed.includes('Errors (1):\n' + place), 'folder of the first step')

  // Arguments with spaces and an apostrophe, for the shell.
  write([{ ...first, label: 'Build Debug', type: 'shell', args: [print, "a b|it's"] }])
  assert.match(
    await call('psxdev_build', { project }),
    /End of the output:\na b\|it's\n/
  )

  // Without a shell, any argument will do, and one that none takes is an error.
  write([{ ...first, label: 'Build Debug', args: [print, 'a"%b'] }])
  assert.match(await call('psxdev_build', { project }), /\na"%b\n/)
  write([{ ...first, label: 'Build Debug', args: [print, 'a\0b'] }])
  assert.match(await call('psxdev_build', { project }), /exit code 127/)

  // A program in a folder with an apostrophe, and a comment between two values.
  if (process.platform !== 'win32') {
    const program = path.join(project, "it's")
    fs.symlinkSync(node, program)
    write([{ ...first, label: 'Build Debug', type: 'shell', command: program }])
    assert.match(await call('psxdev_build', { project }), /in the first\n/)
  }
  fs.writeFileSync(path.join(project, '.vscode', 'tasks.json'), '{ "a": 1/* */2 }')
  await assert.rejects(call('psxdev_build', { project }), /tasks\.json can't be read/)

  for (const [task, error] of [
    ...(process.platform === 'win32'
      ? ['a"&b', '%PATH%'].map((text) => [
          { ...first, type: 'shell', args: [text] },
          /given to cmd\.exe/
        ])
      : []),
    [{ ...first, isBackground: true }, /background/],
    [{ ...first, type: 'npm' }, /of the type npm/],
    [{ ...first, options: { shell: { executable: 'sh' } } }, /a shell of its own/],
    [{ dependsOn: ['First', 'First'] }, /at the same time/],
    [{ dependsOn: ['Build Debug'] }, /no usable task/]
  ]) {
    write([first, { ...task, label: 'Build Debug' }])
    await assert.rejects(call('psxdev_build', { project }), error)
  }
  fs.writeFileSync(path.join(project, '.vscode', 'tasks.json'), '{ "tasks": [')
  await assert.rejects(call('psxdev_build', { project }), /tasks\.json can't be read/)

  // Stopping a build whose first process has ended, and left another one.
  if (process.platform === 'win32') return
  write([{ label: 'Build Debug', type: 'shell', command: 'sleep 50 & echo started' }])
  const source = new vscode.CancellationTokenSource()
  setTimeout(() => source.cancel(), 2000)
  const before = Date.now()
  await assert.rejects(call('psxdev_build', { project }, source.token))
  assert.ok(Date.now() - before < 20000, 'the build was not stopped')
  write([{ ...first, label: 'Build Debug', options: { env: { CODE: '0' } } }])
  assert.match(await call('psxdev_build', { project }), /^The build succeeded/)
}

// The hardware reference, from a small site and then from none.
async function searchDocs (folder) {
  const docs = [
    { location: 'gpu/', title: 'GPU', text: '<p>Draws.</p>' },
    { location: 'gpu/#status', title: 'Status', text: '' },
    {
      location: 'gpu/#stat',
      title: '<code>1F801814h</code> GPUSTAT',
      text: '<p>Bits:</p> <pre><code>  31  Even/odd &amp; more\n</code></pre>'
    },
    { location: 'gpu/#in', title: 'VRAM to CPU blitting', text: '<p>Reads, reads.</p>' },
    { location: 'gpu/#out', title: 'CPU to VRAM blitting', text: '<p>Writes.</p>' },
    { location: 'spu/', title: 'SPU', text: '<p>Sound. 1F801C04h+N*10h is the pitch.</p>' }
  ]
  const requests = []
  let broken = false
  const server = http.createServer((request, response) => {
    requests.push(request.headers['if-none-match'])
    if (!broken && request.headers['if-none-match'] === '"one"') {
      response.writeHead(304).end()
      return
    }
    response.writeHead(200, {
      'Content-Type': 'application/json',
      ETag: broken ? '"two"' : '"one"'
    })
    response.end(JSON.stringify({ docs: broken ? [{ location: 'gpu/' }] : docs }))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const site = hardwareDocs.site.url
  const name = 'psxdev_search_hardware_docs'
  const file = path.join(folder, 'psx-spx-index.json')
  try {
    hardwareDocs.site.url = 'http://127.0.0.1:1/'
    hardwareDocs.setStorage(folder)
    await assert.rejects(call(name, { query: 'GPUSTAT' }), /can't be read/)

    const url = `http://127.0.0.1:${server.address().port}/`
    hardwareDocs.site.url = url
    assert.strictEqual(
      await call(name, { query: 'gpustat bits', maxSections: 1 }),
      `## GPU: Status > 1F801814h GPUSTAT\n${url}gpu/#status\n\nBits:\n\n\`\`\`\n  31  Even/odd & more\n\`\`\``
    )
    assert.match(await call(name, { query: '0xBF801814' }), /^## GPU: Status/)
    for (const query of ['1F801814', '$9f801814']) {
      assert.match(await call(name, { query }), /^## GPU: Status/)
    }
    // Both have the same words.
    assert.match(await call(name, { query: 'GP0(A0h)' }), /^(?:Nowhere.*\n\n)?## GPU: CPU to/)
    assert.match(await call(name, { query: 'GP0(C0h)' }), /^(?:Nowhere.*\n\n)?## GPU: VRAM to/)
    assert.match(await call(name, { query: 'GP0 address' }), /^Nowhere in psx-spx: gp0, address\./)
    assert.match(await call(name, { query: 'constructor' }), /Nothing found/)
    // The third voice's register is described with the first one's.
    assert.match(await call(name, { query: '0x1f801c24' }), /^## SPU: SPU/)
    assert.match(
      await call(name, { query: 'zzqx' }),
      /^Nowhere in psx-spx: zzqx\.\nNothing found/
    )
    assert.strictEqual(requests.length, 1)

    // After a day, the site is asked again, and isn't needed.
    const age = () => {
      const kept = JSON.parse(fs.readFileSync(file, 'utf8'))
      fs.writeFileSync(file, JSON.stringify({ ...kept, checked: 0 }))
      hardwareDocs.setStorage(folder)
    }
    age()
    assert.match(await call(name, { query: 'gpustat' }), /^## GPU: Status/)
    assert.deepStrictEqual(requests, [undefined, '"one"'])

    // One that can't be used doesn't replace it.
    broken = true
    age()
    assert.match(await call(name, { query: 'gpustat' }), /^## GPU: Status/)
    assert.strictEqual(requests.length, 3)
    assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).etag, '"one"')
    broken = false

    // A folder that can't be written to doesn't stop a search, also when the index
    // in use gets old.
    hardwareDocs.setStorage(path.join(file, 'no-folder'))
    assert.match(await call(name, { query: 'gpustat' }), /^## GPU: Status/)
    const now = Date.now
    try {
      Date.now = () => now() + 25 * 60 * 60 * 1000
      assert.match(await call(name, { query: 'gpustat' }), /^## GPU: Status/)
      assert.strictEqual(requests.at(-1), '"one"')
      broken = true
      Date.now = () => now() + 50 * 60 * 60 * 1000
      assert.match(await call(name, { query: 'gpustat' }), /^## GPU: Status/)
    } finally {
      Date.now = now
      broken = false
    }

    const closed = new Promise((resolve) => server.close(resolve))
    server.closeAllConnections?.()
    await closed
    age()
    assert.match(await call(name, { query: 'gpustat' }), /^## GPU: Status/)
  } finally {
    server.close()
    hardwareDocs.site.url = site
    hardwareDocs.setStorage(folder)
  }
}

// The PNG of an answer. Versions without pictures in an answer get a file.
function png (text) {
  if (typeof vscode.LanguageModelDataPart?.image === 'function') {
    assert.strictEqual(pictures[0].mimeType, 'image/png')
    return Buffer.from(pictures[0].data)
  }
  return fs.readFileSync(/\nThe picture is in (.+)$/.exec(text)[1])
}

async function look ({ bin, folder, project, program, setRedux }) {
  await assert.rejects(call('psxdev_screenshot'), /not running any more/)
  const script = path.join(folder, 'server.js')
  fs.writeFileSync(script, fakeServer, { mode: 0o755 })
  fs.writeFileSync(
    path.join(bin, 'mipsel-none-elf-nm'),
    `#!/bin/sh
echo '80010020 00000005 D game::g_text'
echo '80010022 00000002 T game::update(int, void (*)())'
echo '80010024 00000001 D decade'
`,
    { mode: 0o755 }
  )
  fs.writeFileSync(
    path.join(bin, 'mipsel-none-elf-addr2line'),
    "#!/bin/sh\nprintf 'main\\nmain.cpp:10\\n??\\n??:0\\nfault\\n??:0\\n'\n",
    { mode: 0o755 }
  )
  const elf = program.replace('.ps-exe', '.elf')
  fs.writeFileSync(elf, 'one')
  await setRedux(script)
  assert.match(
    await call('psxdev_run_in_redux', { project, waitSeconds: 3 }),
    /serving/
  )

  const screen = await call('psxdev_screenshot')
  assert.match(screen, /320x240/)
  assert.strictEqual(png(screen).readUInt32BE(16), 320)
  const vram = await call('psxdev_view_vram', { x: 10, y: 5, width: 2, height: 1 })
  assert.match(vram, /^VRAM from 10,5, 2x1/)
  // One row without a filter, of a magenta pixel and a black one.
  const image = png(vram)
  const data = image.subarray(image.indexOf('IDAT') + 4, image.indexOf('IEND') - 8)
  assert.deepStrictEqual([...zlib.inflateSync(data)], [0, 255, 0, 255, 0, 0, 0])
  await assert.rejects(call('psxdev_view_vram', { x: 1000, width: 100 }), /inside/)

  const registers = await call('psxdev_read_registers')
  assert.match(
    registers,
    /is running.*\npc: 0x00000000 \(main, main\.cpp:10\)\nra: 0x00000020\n/
  )
  assert.match(registers, /a read from an address that is not aligned/)
  assert.match(registers, /, at 0x[0-9a-f]{8} \(fault\)\.$/)

  assert.match(
    await call('psxdev_read_memory', { address: 'g_text' }),
    /^game::g_text is at 0x80010020, 5 bytes\.\n.*\n80010020 {2}68 65 6c 6c 6f +hello$/
  )
  assert.match(
    await call('psxdev_read_memory', { address: '0xa0010021', length: 2 }),
    /\na0010021 {2}65 6c +el$/
  )
  const read = (address) => call('psxdev_read_memory', { address })
  assert.match(await read('update'), /^game::update\(.* is at 0x80010022, 2 bytes/)
  assert.match(await read('decade'), /^decade is at 0x80010024, 1 bytes/)
  assert.match(await read('a0010020'), /\na0010020 {2}68 65/)
  for (const [address, error] of [
    ['g_nothing', /no variable or function/],
    ['0x1f801814', /isn't in the main RAM/]
  ]) {
    await assert.rejects(call('psxdev_read_memory', { address }), error)
  }

  const control = (action, name) => call('psxdev_control_redux', { action, name })
  assert.strictEqual(await control('pause'), 'The program is paused.')
  assert.strictEqual(await control('resume'), 'The program is running.')
  await assert.rejects(control('load_state', 'one'), /None was saved/)
  await assert.rejects(control('save_state', '../one'), /needs a "name"/)
  assert.match(await control('save_state', 'one'), /Saved/)
  assert.match(await control('load_state', 'one'), /Loaded/)
  assert.match(await read('g_text'), /^game::g_text/)

  // Names are only used for the build that is running.
  fs.writeFileSync(elf, 'two')
  await assert.rejects(read('g_text'), /is not the program that is running/)
  assert.match(await read('0x80010020'), /68 65 6c/)
  assert.match(await call('psxdev_read_registers'), /\nNo functions and lines: .* is not the program/)
  await control('stop')
  await call('psxdev_run_in_redux', { project, waitSeconds: 3 })
  assert.match(await read('g_text'), /^game::g_text/)
  await control('save_state', 'two')
  const states = lmTools.statesFile()
  const builds = JSON.parse(fs.readFileSync(states, 'utf8'))
  fs.writeFileSync(states, JSON.stringify({ ...builds, two: builds.one }))
  await control('load_state', 'two')
  await assert.rejects(read('g_text'), /a state of another build/)
  fs.rmSync(path.join(bin, 'mipsel-none-elf-nm'))
  fs.writeFileSync(elf, 'one')
  await assert.rejects(read('g_text'), /can't be looked up: mipsel-none-elf-nm (?:isn't installed|failed)/)
  assert.strictEqual(await control('stop'), 'PCSX-Redux is closed.')
  await assert.rejects(control('pause'), /not running any more/)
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
  const node = await which('node')
  try {
    await searchDocs(folder)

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
    const compiler = path.join(bin, 'mipsel-none-elf-g++')
    if (process.platform === 'win32') {
      fs.copyFileSync(node, compiler + '.exe')
    } else {
      fs.writeFileSync(compiler, '#!/bin/sh\n', { mode: 0o755 })
    }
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
    for (const name of ['Makefile', 'main.c', 'third_party/']) {
      assert.ok(created.includes(name), name)
    }
    assert.ok(fs.existsSync(path.join(folder, 'empty', 'third_party', 'nugget', 'common.mk')))
    for (const [input, error] of [
      [{ template: 'nugget_empty', name: 'empty', directory: folder }, /already exists/],
      [{ template: 'nothing', name: 'other', directory: folder }, /no template "nothing"/],
      [{ template: 'nugget_empty', name: 'a b', directory: folder }, /invalid characters/],
      [{ template: 'nugget_empty', name: 'other', directory: 'here' }, /absolute path/]
    ]) {
      await assert.rejects(call('psxdev_create_project', input), error)
    }

    // What a failure leaves of the folder: nothing, or what was there before it.
    templates.list.broken = {
      requiredTools: [],
      create: async (target) => {
        fs.writeFileSync(path.join(target, 'notes.txt'), '')
        throw new Error('No luck.')
      }
    }
    try {
      const input = { template: 'broken', name: 'broken', directory: folder }
      await assert.rejects(call('psxdev_create_project', input), /No luck\.$/)
      assert.ok(!fs.existsSync(path.join(folder, 'broken')))
      fs.mkdirSync(path.join(folder, 'broken'))
      await assert.rejects(
        call('psxdev_create_project', input),
        /No luck\. .* was there before/
      )
      assert.ok(fs.existsSync(path.join(folder, 'broken', 'notes.txt')))
    } finally {
      delete templates.list.broken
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

    await buildTasks({ folder, node })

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
      assert.ok(started.includes(` -loadexe ${program} -run\n`), 'arguments')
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
      await look({ bin, folder, project, program, setRedux })
    }
  } finally {
    process.env.PATH = searchPath
    await setRedux(undefined)
    try {
      fs.rmSync(folder, { recursive: true, force: true, maxRetries: 10 })
    } catch (error) {
      // Windows may not let go of a program that has just ended, and an error
      // here would hide the one of a test.
      console.log(error.message)
    }
  }
  return true
}
