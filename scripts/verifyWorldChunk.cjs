#!/usr/bin/env node
/**
 * The build check for Lumopolis's World chunk (OF-3).
 *
 * Try again in the Lumopolis pane loads the World chunk again at a new address,
 * `<entry dir>/lumopolis-world.js?attempt=N` (src/renderer/src/components/World/worldChunk.ts). That only
 * works while the build keeps the World code in one chunk under that fixed name, loaded by the entry chunk,
 * importing nothing but the entry: a second chunk of World code would not load afresh, and a renamed one
 * would not load at all. Unit tests cannot see the build, so this reads what was built.
 *
 * Usage: node scripts/verifyWorldChunk.cjs [out/renderer]
 */
const { existsSync, readFileSync, readdirSync } = require('fs')
const { join, resolve, basename } = require('path')

const NAME_SOURCE = join(__dirname, '..', 'src', 'renderer', 'src', 'components', 'World', 'worldChunkName.ts')

/** The name the app asks for, read from the source, so the two cannot drift. */
function worldChunkName() {
  const m = /WORLD_CHUNK\s*=\s*['"]([^'"]+)['"]/.exec(readFileSync(NAME_SOURCE, 'utf8'))
  return m[1]
}

/** The start of the retry's address for the chunk `name` (worldChunkName.ts's WORLD_RETRY, which only the retry uses). */
function retryAddress(name) {
  return `./${name}?attempt=`
}

/**
 * The specifiers of a chunk's static imports and re-exports (`import x from`, `import"..."`, `export * from`).
 * Rollup writes all of them in one block at the top of the chunk, before any code (a banner comment may come
 * first), so only that block is read: further down, a string such as "Proposal to export" followed by another
 * string would read as an import.
 */
function staticImports(src) {
  const out = []
  const skip = /(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*/y
  const statement = /(?:import|export)\s*(?:[\w$*{}\s,]+?\s*from\s*)?["']([^"']+)["']\s*;?/y
  let at = 0
  for (;;) {
    skip.lastIndex = at
    skip.exec(src)
    statement.lastIndex = skip.lastIndex
    const m = statement.exec(src)
    if (m === null) return out
    out.push(m[1])
    at = statement.lastIndex
  }
}

/** The specifiers a chunk imports lazily, with import("..."). */
function dynamicImports(src) {
  const out = []
  const re = /\bimport\(\s*["']([^"']+)["']\s*\)/g
  for (let m = re.exec(src); m !== null; m = re.exec(src)) out.push(m[1])
  return out
}

/** The entry chunk's file name, from the page's module script, or null. */
function entryChunk(dir) {
  const page = readFileSync(join(dir, 'index.html'), 'utf8')
  const m = /<script\b[^>]*type="module"[^>]*\bsrc="[^"]*\/([^"/]+\.js)"/.exec(page)
  return m ? m[1] : null
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Every way the build at `dir` breaks the retry; empty when it is sound. */
function verify(dir, name) {
  const problems = []
  const assets = join(dir, 'assets')
  const stray = readdirSync(assets).filter((f) => f !== name && f.startsWith(name.replace(/\.js$/, '')) && f.endsWith('.js'))
  for (const f of stray) problems.push(`assets/${f} is World code under another name than assets/${name}`)

  const entry = entryChunk(dir)
  if (entry === null) problems.push('index.html has no module script, so the entry chunk is unknown')

  const worldPath = join(assets, name)
  if (!existsSync(worldPath)) {
    problems.push(`assets/${name} is missing: the build no longer names the World chunk (electron.vite.config.ts chunkFileNames)`)
  } else {
    const world = readFileSync(worldPath, 'utf8')
    for (const spec of staticImports(world)) {
      if (spec !== `./${entry}`) problems.push(`assets/${name} imports ${spec}: the World code is split, and a retry would not load that part afresh`)
    }
    for (const spec of dynamicImports(world)) {
      problems.push(`assets/${name} loads ${spec} lazily: that part of the World code would not load afresh on a retry`)
    }
  }

  if (entry !== null) {
    const src = readFileSync(join(assets, entry), 'utf8')
    if (!dynamicImports(src).includes(`./${name}`)) problems.push(`${entry} does not load ./${name}`)
    // The retry's address starts with a string of its own. The name alone proves nothing: the import's own string
    // has it, and so does the slow pane's log line, which names the file but builds no address.
    if (!new RegExp(`["'\`]${escape(retryAddress(name))}`).test(src)) {
      problems.push(`${entry} does not carry the retry's address ${retryAddress(name)} (WORLD_RETRY, components/World/worldChunk.ts)`)
    }
  }
  return problems
}

function main(argv) {
  const dir = resolve(argv[0] || 'out/renderer')
  if (!existsSync(dir)) {
    console.error(`FAIL: ${dir} does not exist. Run \`npm run build\` first.`)
    return 2
  }
  const name = worldChunkName()
  const problems = verify(dir, name)
  if (problems.length > 0) {
    for (const p of problems) console.error(`FAIL: ${p}`)
    return 1
  }
  console.log(`OK: ${join(basename(dir), 'assets', name)} is the one World chunk, loaded by the entry, which carries the retry's address.`)
  return 0
}

/** Run by node (isMain), checks the build and exits with main's code; required by a test, does nothing. */
function cli(isMain, argv, exit) {
  if (isMain) exit(main(argv))
}

module.exports = { worldChunkName, retryAddress, staticImports, dynamicImports, entryChunk, verify, main, cli }

cli(require.main === module, process.argv.slice(2), process.exit)
