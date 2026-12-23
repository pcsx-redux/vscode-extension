// Fails when a link in templates.js, tools.js or splashedit.js answers 404.
const fs = require('node:fs')
const path = require('node:path')

const links = new Set()
for (const file of ['templates.js', 'tools.js', 'splashedit.js']) {
  const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8')
  for (const match of source.matchAll(/https?:\/\/[^'"`\s)<>\\]+/g)) {
    const url = match[0]
    const before = source.slice(0, match.index)
    const after = source.slice(match.index + url.length)
    // Skip the prefixes and templates that a full address is built from.
    if (url.includes('${')) continue
    if (/^['"`]\s*\+/.test(after)) continue
    if (/BaseURL\s*=\s*['"`]$/.test(before)) continue
    links.add(url)
  }
}

async function status(url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(30000) })
    await response.body?.cancel()
    return response.status
  } catch (error) {
    return error.cause?.code || error.name
  }
}

async function main() {
  const results = await Promise.all(
    [...links].map(async (url) => [await status(url), url])
  )
  for (const [code, url] of results) console.log(code, url)
  const dead = results.filter(([code]) => code === 404)
  // A run where nothing answers has checked nothing.
  if (dead.length || !results.some(([code]) => code === 200)) {
    console.error(`${dead.length} dead link(s) out of ${results.length}`)
    process.exitCode = 1
  }
}

main()
