'use strict'

// Searches psx-spx, the hardware reference, in the index that the site's own
// search box uses. It is fetched at the first search and kept: it is 3 MB (under
// 1 MB to download), as much as the rest of the extension, and the site changes
// more often than the extension does.

const axios = require('axios')
const fs = require('fs-extra')
const path = require('node:path')

const site = { url: 'https://psx-spx.consoledev.net/dev/' }

// How long an index is used without asking the site for a newer one.
const freshFor = 24 * 60 * 60 * 1000

// And an old one, when the site didn't answer.
const retryAfter = 10 * 60 * 1000

let storage
let loaded

const stopWords = new Set(
  ('a an and are as at be by can do does for from how i if in is it its of on or ' +
    'ps1 psx playstation register registers that the this to what when which with').split(' ')
)

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

// Words that a question has for what psx-spx calls something else.
const synonyms = new Map(Object.entries({
  copy: ['blitting'],
  exe: ['executable'],
  gamepad: ['controller'],
  joypad: ['controller'],
  quad: ['polygon'],
  sound: ['spu'],
  audio: ['spu'],
  sprite: ['rectangle'],
  transfer: ['blitting'],
  triangle: ['polygon'],
  upload: ['blitting']
}))

// psx-spx describes the drawing commands of GP0 by kind, and not each code.
const drawingCommands = {
  2: 'render polygon',
  3: 'render polygon',
  4: 'render line',
  5: 'render line',
  6: 'render rectangle',
  7: 'render rectangle',
  8: 'vram vram blitting 100',
  9: 'vram vram blitting 100',
  a: 'cpu vram blitting',
  b: 'cpu vram blitting',
  c: 'vram cpu blitting',
  d: 'vram cpu blitting'
}

// The index has each section as the HTML of its page.
function toText (html) {
  return html
    .replace(/<pre[^>]*>(?:<code[^>]*>)?/g, '\n```\n')
    .replace(/\n?(?:<\/code>)?<\/pre>/g, '\n```\n')
    .replace(/<li[^>]*>/g, '\n- ')
    .replace(/<\/t[dh]>\s*<t[dh][^>]*>/g, ' | ')
    .replace(/<br\s*\/?>|<\/p>|<\/tr>/g, '\n')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi, (whole, decimal, hex, name) => {
      if (decimal) return String.fromCodePoint(Number(decimal))
      if (hex) return String.fromCodePoint(parseInt(hex, 16))
      return entities[name.toLowerCase()] ?? whole
    })
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

// psx-spx writes 1F801814h for what a program has as 0x1f801814 or 0xbf801814,
// and the registers of the 24 voices of the SPU once, for the first one.
function hexWord (digits) {
  let value = digits.replace(/^0+(?=.)/, '')
  if (/^[9b]f80[0-9a-f]{4}$/.test(value)) value = '1' + value.slice(1)
  if (/^1f801(?:c[0-9a-f]|d[0-7])[0-9a-f]$/.test(value)) {
    value = '1f801c0' + value.at(-1)
  }
  return value + 'h'
}

function words (text) {
  const found = []
  const plain = text
    .toLowerCase()
    .replace(/cd-rom/g, 'cdrom')
    .replace(/ps-?x?[ -]exe\b/g, 'exe')
  for (const [word] of plain.matchAll(/[a-z0-9_]+/g)) {
    const hex =
      /^(?:0x([0-9a-f]+)|([0-9][0-9a-f]*)h|([19b]f80[0-9a-f]{4}))$/.exec(word)
    if (hex) found.push(hexWord(hex[1] ?? hex[2] ?? hex[3]))
    else if (!stopWords.has(word)) {
      // voices finds voice.
      found.push(word.length > 3 ? word.replace(/(?<![su])s$/, '') : word)
    }
  }
  return found
}

// The words of a text that follow each other: what goes from the CPU to VRAM has
// the same words as what comes back.
const pairs = (list) => list.slice(1).map((word, i) => list[i] + ' ' + word)

function count (list) {
  const counts = new Map()
  for (const word of list) counts.set(word, (counts.get(word) ?? 0) + 1)
  return counts
}

// How often a word of a title counts, next to one in the text. The sections of a
// page share its name, which says less about each than its own title does.
function weigh (title, page) {
  return new Map([
    ...words(page).map((word) => [word, 2]),
    ...words(title).map((word) => [word, 5])
  ])
}

function prepare (index) {
  const pages = new Map()
  const sections = []
  let headings = []
  for (const { location, title, text } of index.docs) {
    const [page, anchor] = location.split('#')
    // The list of changes has a bit of everything in it.
    if (page.startsWith('whatschanged')) continue
    const name = toText(title)
    if (!anchor) {
      pages.set(page, name)
      headings = []
    }
    headings.push({ location, name })
    // A heading with nothing under it belongs to the section that follows it.
    if (text === '') continue
    const body = toText(text)
    const titles = [...new Set(headings.map(({ name }) => name))]
    sections.push({
      page: pages.get(page) ?? page,
      title: titles.join(' > '),
      location: headings[0].location,
      body,
      titleWords: weigh(titles.join(' '), pages.get(page) ?? ''),
      titlePairs: new Set(titles.flatMap((title) => pairs(words(title)))),
      words: count(words(body))
    })
    headings = []
  }
  for (const section of sections) {
    section.length = [...section.words.values()].reduce((sum, n) => sum + n, 0)
  }
  const documents = new Map()
  for (const section of sections) {
    for (const word of new Set([...section.words.keys(), ...section.titleWords.keys()])) {
      documents.set(word, (documents.get(word) ?? 0) + 1)
    }
  }
  const total = sections.reduce((sum, { length }) => sum + length, 0)
  return { sections, documents, average: total / sections.length || 1 }
}

// The index, from the site or from the copy that was kept.
async function load () {
  const file = path.join(storage, 'psx-spx-index.json')
  if (loaded && Date.now() < loaded.until) return loaded.index
  let kept
  let index
  try {
    kept = await fs.readJson(file)
    index = prepare(kept)
  } catch {
    // None yet, or one that was cut short. The one in use may not have been kept.
    kept = loaded?.kept
    index = loaded?.index
  }
  let until = kept?.checked + freshFor
  if (kept?.url !== site.url || !(Date.now() < until)) {
    const known = kept?.url === site.url ? kept : undefined
    if (!known) index = undefined
    try {
      const response = await axios.get(site.url + 'search/search_index.json', {
        timeout: 30000,
        headers: known?.etag ? { 'If-None-Match': known.etag } : {},
        validateStatus: (status) => status === 200 || status === 304
      })
      const docs = response.status === 304 ? known.docs : response.data?.docs
      if (!Array.isArray(docs)) throw new Error('the answer has no index in it')
      // One that can't be used doesn't replace the one that is there.
      if (response.status !== 304) index = prepare({ docs })
      kept = {
        url: site.url,
        etag: response.headers.etag ?? known?.etag,
        checked: Date.now(),
        docs
      }
      until = kept.checked + freshFor
    } catch (error) {
      // An old one is better than none.
      if (!known) {
        throw new Error(`The index of ${site.url} can't be read: ${error.message}`)
      }
      kept = known
      until = Date.now() + retryAfter
    }
    if (kept !== known) {
      try {
        await fs.mkdirp(storage)
        await fs.writeJson(file, kept)
      } catch (error) {
        // It works without the copy, until VS Code is closed.
        console.error(`The index of ${site.url} can't be kept: ${error.message}`)
      }
    }
  }
  loaded = { until, kept, index }
  return loaded.index
}

// The sections that fit the words of a query best, by BM25, where a word in the
// title counts as several in the text. Being short is no merit: a note of one line
// would go before the table that it is about.
async function search (query, limit) {
  const { sections, documents, average } = await load()
  const asked = words(
    query.replace(
      /\bgp0\s*\(?(?:0x)?([2-9a-d])[0-9a-f]h?\b\)?/gi,
      (_, kind) => 'gp0 command ' + drawingCommands[kind.toLowerCase()]
    )
  )
  const wanted = [...new Set(asked)]
  const wantedPairs = pairs(asked)
  const scored = []
  for (const section of sections) {
    let score = 0
    let hits = 0
    for (const word of wanted) {
      let best = 0
      for (const name of [word, ...(synonyms.get(word) ?? [])]) {
        const times =
          (section.words.get(name) ?? 0) + (section.titleWords.get(name) ?? 0)
        if (times === 0) continue
        const rarity = Math.log(1 + sections.length / documents.get(name))
        best = Math.max(
          best,
          (rarity * times * 2.2) /
            (times + 1.2 * (0.25 + (0.75 * Math.max(section.length, average)) / average))
        )
      }
      if (best > 0) hits++
      score += best
    }
    // One section with all of the words goes before one with many of a single one.
    if (hits === 0) continue
    score *= hits / wanted.length
    for (const pair of wantedPairs) {
      if (section.titlePairs.has(pair)) score *= 1.2
    }
    scored.push({ section, score })
  }
  scored.sort((a, b) => b.score - a.score)
  return {
    unknown: wanted.filter((word) => !documents.has(word)),
    found: scored.slice(0, limit).map(({ section }) => ({
      page: section.page,
      title: section.title,
      url: site.url + section.location,
      text: section.body
    }))
  }
}

exports.search = search
exports.site = site
exports.toText = toText
exports.words = words
exports.setStorage = (folder) => {
  storage = folder
  loaded = undefined
}
