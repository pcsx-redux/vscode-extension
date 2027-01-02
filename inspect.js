'use strict'

// Looks at the PCSX-Redux that the chat's tools started, over its web server.

const axios = require('axios')
const fs = require('fs-extra')
const net = require('node:net')
const path = require('node:path')
const util = require('node:util')
const zlib = require('node:zlib')
const execFile = util.promisify(require('node:child_process').execFile)

const registerNames = (
  'zero at v0 v1 a0 a1 a2 a3 t0 t1 t2 t3 t4 t5 t6 t7 ' +
  's0 s1 s2 s3 s4 s5 s6 s7 t8 t9 k0 k1 gp sp s8 ra lo hi'
).split(' ')

function freePort () {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

// The arguments that turn the web server on, for this run only: PCSX-Redux keeps
// what its command line sets, so the script puts the user's own settings back.
// The registers aren't on the web server, and the script adds them.
async function serverArguments (settingsFolder) {
  const port = await freePort()
  let own
  try {
    own = (await fs.readJson(path.join(settingsFolder, 'pcsx.json'))).emulator?.Debug
  } catch {
    // The first start: the defaults, below.
  }
  const script = `
    local debug = PCSX.settings.emulator.Debug
    debug.WebServer = ${own?.WebServer === true}
    debug.WebServerPort = ${Number(own?.WebServerPort) || 8080}
    PCSX.WebServer = PCSX.WebServer or {}
    PCSX.WebServer.Handlers = PCSX.WebServer.Handlers or {}
    PCSX.WebServer.Handlers['psxdev-registers'] = function()
      local regs = PCSX.getRegisters()
      local values = { bit.tohex(regs.pc) }
      for i = 0, 33 do values[#values + 1] = bit.tohex(regs.GPR.r[i]) end
      for _, i in ipairs({ 12, 13, 14, 8 }) do values[#values + 1] = bit.tohex(regs.CP0.r[i]) end
      return table.concat(values, ' ')
    end`.replace(/\s+/g, ' ')
  return {
    port,
    args: ['-webserver', '-webserver-port', String(port), '-exec', script]
  }
}

async function request (port, method, endpoint, responseType = 'text') {
  try {
    const response = await axios.request({
      method,
      url: `http://127.0.0.1:${port}/api/v1/${endpoint}`,
      responseType,
      timeout: 15000
    })
    return response.data
  } catch (error) {
    const said = error.response?.data
    throw new Error(
      error.response
        ? `PCSX-Redux answered ${error.response.status}${said?.length < 500 ? ': ' + said : ''}.`
        : `PCSX-Redux doesn't answer: ${error.message}. It takes a second or two to start.`
    )
  }
}

const bytes = async (port, endpoint) =>
  Buffer.from(await request(port, 'get', endpoint, 'arraybuffer'))

async function running (port) {
  const flow = await request(port, 'get', 'execution-flow', 'json')
  return flow.running === true
}

// Width and height of a PNG, from its first chunk.
const pngSize = (png) => ({ width: png.readUInt32BE(16), height: png.readUInt32BE(20) })

async function screenshot (port) {
  const png = await bytes(port, 'screen/still')
  return { png, ...pngSize(png) }
}

// A PNG of a part of VRAM, which has 1024x512 pixels of 15 bits.
async function vram (port, { x = 0, y = 0, width = 1024 - x, height = 512 - y }) {
  const whole = [x, y, width, height].every(Number.isInteger)
  if (!whole || x < 0 || y < 0 || width < 1 || height < 1 || x + width > 1024 || y + height > 512) {
    throw new Error('VRAM is 1024 pixels wide and 512 high, and the area has to be inside of it.')
  }
  const pixels = await bytes(port, 'gpu/vram/raw')
  const rows = Buffer.alloc(height * (1 + width * 3))
  let at = 0
  for (let row = y; row < y + height; row++) {
    at++ // No filter for this row.
    for (let column = x; column < x + width; column++) {
      const pixel = pixels.readUInt16LE((row * 1024 + column) * 2)
      for (const shift of [0, 5, 10]) {
        const value = (pixel >> shift) & 31
        rows[at++] = (value << 3) | (value >> 2)
      }
    }
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const size = Buffer.alloc(4)
    size.writeUInt32BE(data.length)
    const sum = Buffer.alloc(4)
    sum.writeUInt32BE(crc(body))
    return Buffer.concat([size, body, sum])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 2, 0, 0, 0], 8)
  return {
    png: Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk('IHDR', header),
      chunk('IDAT', zlib.deflateSync(rows)),
      chunk('IEND', Buffer.alloc(0))
    ]),
    width,
    height
  }
}

// zlib.crc32() is newer than the oldest VS Code's Node.
function crc (data) {
  let value = ~0
  for (const byte of data) {
    value ^= byte
    for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0)
  }
  return ~value >>> 0
}

async function registers (port) {
  const values = (await request(port, 'get', 'lua/psxdev-registers')).split(' ')
  const [pc, ...rest] = values
  const named = Object.fromEntries(registerNames.map((name, i) => [name, rest[i]]))
  const [status, cause, epc, badVaddr] = rest.slice(registerNames.length)
  return { pc, ...named, status, cause, epc, badVaddr }
}

// What the toolchain says about the program.
async function toolchain (tool, args) {
  const command = 'mipsel-none-elf-' + tool
  try {
    const { stdout } = await execFile(command, args, { maxBuffer: 1 << 26 })
    return stdout
  } catch (error) {
    throw new Error(
      error.code === 'ENOENT'
        ? `${command} isn't installed`
        : `${command} failed: ${(error.stderr || error.message).trim()}`
    )
  }
}

// The function and the line of each address.
async function places (elf, addresses) {
  const output = await toolchain('addr2line', ['-f', '-C', '-e', elf, ...addresses])
  const lines = output.split(/\r?\n/)
  return addresses.map((_, i) => {
    const name = lines[i * 2]
    const line = lines[i * 2 + 1]
    if (!name || name === '??') return undefined
    return line && !line.startsWith('??') ? `${name}, ${line}` : name
  })
}

// The address and size of a variable or function, by its name without namespace.
async function symbol (elf, name) {
  const found = []
  for (const line of (await toolchain('nm', ['-S', '-C', elf])).split(/\r?\n/)) {
    const match = /^([0-9a-f]+) (?:([0-9a-f]+) )?\w (.+)$/.exec(line)
    if (!match) continue
    const full = match[3]
    // Without the parameters of a function, and those of templates.
    let bare = full.replace(/ const$/, '')
    const group = /<[^<>()]*>|\([^<>()]*\)/g
    while (bare.search(group) >= 0) bare = bare.replace(group, '')
    if (full === name || bare === name || bare.endsWith('::' + name)) {
      found.push({
        name: full,
        address: parseInt(match[1], 16),
        size: parseInt(match[2] ?? '0', 16)
      })
    }
  }
  return found
}

async function memory (port, address, length) {
  const offset = address & 0x1fffffff
  const ram = await bytes(port, 'cpu/ram/raw')
  // The RAM repeats up to 8 MB.
  if (offset >= 0x800000) {
    throw new Error(
      `0x${address.toString(16)} isn't in the main RAM, which is at 0x80000000 to 0x801fffff. Registers of the hardware and the scratchpad can't be read here.`
    )
  }
  const start = offset % ram.length
  return ram.subarray(start, Math.min(start + length, ram.length))
}

function dump (data, address) {
  const lines = []
  for (let at = 0; at < data.length; at += 16) {
    const row = [...data.subarray(at, at + 16)]
    const hex = row.map((byte) => byte.toString(16).padStart(2, '0')).join(' ')
    const text = row
      .map((byte) => (byte >= 32 && byte < 127 ? String.fromCharCode(byte) : '.'))
      .join('')
    const where = (address + at).toString(16).padStart(8, '0')
    lines.push(`${where}  ${hex.padEnd(47)}  ${text}`)
  }
  return lines.join('\n')
}

const flow = (port, action) => request(port, 'post', `execution-flow?function=${action}`)
const state = (port, action, name) =>
  request(port, 'get', `state/${action}?name=${encodeURIComponent(name)}`)

exports.dump = dump
exports.flow = flow
exports.memory = memory
exports.places = places
exports.registers = registers
exports.running = running
exports.screenshot = screenshot
exports.serverArguments = serverArguments
exports.state = state
exports.stateList = (port) => request(port, 'get', 'state/usage')
exports.symbol = symbol
exports.vram = vram
