'use strict'

// Downloads from a server of its own that fails in the ways servers do.

const assert = require('node:assert')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const downloader = require('../../downloader.js')
const tools = require('../../tools.js')

// A zip file with one file in it, "hello.txt", which holds "hello".
const zip = Buffer.from(
  'UEsDBBQAAAAAAAAAIQCGphA2BQAAAAUAAAAJAAAAaGVsbG8udHh0aGVsbG9QSwECFAMUAAAAAAAAACEAhqYQNgUAAAAFAAAACQAAAAAAAAAAAAAAgAEAAAAAaGVsbG8udHh0UEsFBgAAAAABAAEANwAAACwAAAAAAA==',
  'base64'
)

function serve (request, response) {
  switch (request.url) {
    case '/file':
      return response.end('all of it')
    case '/zip':
      return response.end(zip)
    case '/missing':
      response.statusCode = 404
      return response.end('<html>not here</html>')
    case '/cut':
      response.setHeader('content-length', 1000000)
      response.write(Buffer.alloc(1000))
      return setTimeout(() => response.destroy(), 100)
  }
}

const inTime = (promise) =>
  Promise.race([
    promise,
    new Promise((resolve, reject) =>
      setTimeout(() => reject(new assert.AssertionError({ message: 'still waiting' })), 10000)
    )
  ])

const fails = (promise) =>
  assert.rejects(inTime(promise), (err) => !(err instanceof assert.AssertionError))

exports.run = async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'psx-dev-downloads-'))
  const server = http.createServer(serve)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${server.address().port}/`
  try {
    const file = path.join(dir, 'tool.zip')
    // A tool counts as installed once its file is there.
    await fails(downloader.downloadFile(url + 'missing', file))
    assert.deepStrictEqual(fs.readdirSync(dir), [])
    await fails(downloader.downloadFile(url + 'cut', file))
    assert.deepStrictEqual(fs.readdirSync(dir), [])
    await inTime(downloader.downloadFile(url + 'file', file))
    assert.strictEqual(fs.readFileSync(file, 'utf8'), 'all of it')
    // A new copy that doesn't arrive leaves the old one.
    await fails(downloader.downloadFile(url + 'cut', file))
    assert.strictEqual(fs.readFileSync(file, 'utf8'), 'all of it')

    const unpacked = path.join(dir, 'unpacked')
    await fails(downloader.downloadFile(url + 'missing', unpacked, true))
    await fails(downloader.downloadFile(url + 'cut', unpacked, true))
    await inTime(downloader.downloadFile(url + 'zip', unpacked, true))
    assert.strictEqual(fs.readFileSync(path.join(unpacked, 'hello.txt'), 'utf8'), 'hello')
    assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['tool.zip', 'unpacked'])
  } finally {
    server.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }

  // What was installed once isn't installed again by the next command.
  let installs = 0
  tools.list.test = {
    install: async () => { installs++ },
    check: async () => installs > 0
  }
  try {
    await tools.maybeInstall('test')
    await tools.maybeInstall('test')
    assert.strictEqual(installs, 1)
  } finally {
    delete tools.list.test
  }

  assert.strictEqual(
    tools.newestPython(['v3.15.0rc1', 'v3.14.9', 'v3.14.11', 'v3.14.10', 'v3.9.25']),
    '3.14.11'
  )
}
