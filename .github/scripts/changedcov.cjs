#!/usr/bin/env node
// Changed-line coverage: every statement, function and branch arm that starts on a line added under src/ between two
// commits must have run at least once in the given istanbul coverage-final.json.
//
//   node .github/scripts/changedcov.cjs <coverage-final.json> <base> <head> [--types-only a.ts,b.ts]
//
// Run it from the repository root. It diffs `git diff -U0 <base> <head> -- src` itself. It exits 1 on any miss, when
// nothing at all was checked (an empty diff, or a json of other files, never reads as a pass), and when a changed src
// file has no coverage entry and is not named in --types-only. --types-only names files whose changes are types only
// (interfaces, type aliases): they compile to no JavaScript, so coverage has no entry for them.
'use strict'
const fs = require('fs')
const { execFileSync } = require('child_process')

/** The lines added per file, from a `git diff -U0` text. */
function addedLines(diffText) {
  const added = new Map()
  let file = null
  let ln = 0
  for (const l of diffText.split(/\r?\n/)) {
    if (l.startsWith('+++ ')) {
      const p = l.slice(4).trim()
      file = p === '/dev/null' ? null : p.replace(/^b\//, '')
      if (file !== null && !added.has(file)) added.set(file, new Set())
      continue
    }
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l)
    if (h) { ln = Number(h[1]); continue }
    if (file === null) continue
    if (l.startsWith('+')) { added.get(file).add(ln); ln++ } else if (l.startsWith(' ')) ln++
  }
  return added
}

const norm = (p) => p.replace(/\\/g, '/').toLowerCase()

/** Checks a coverage map against a diff. Returns the report lines and whether it passes. */
function check(cov, diffText, typesOnly = []) {
  const out = []
  const types = new Set(typesOnly.map((f) => norm(f)))
  let missed = 0
  let checked = 0
  let files = 0
  for (const [f, lines] of addedLines(diffText)) {
    if (!/^src\/.*\.(ts|tsx|js|jsx|cjs|mjs)$/.test(f) || /\.d\.ts$/.test(f) || lines.size === 0) continue
    const key = Object.keys(cov).find((k) => norm(k).endsWith('/' + norm(f)))
    if (!key) {
      if (types.has(norm(f))) { out.push(`types only, no coverage entry: ${f}`); continue }
      out.push(`NO COVERAGE ENTRY ${f} (${lines.size} added lines)`)
      missed++
      continue
    }
    files++
    const c = cov[key]
    for (const [id, loc] of Object.entries(c.statementMap)) {
      if (!lines.has(loc.start.line)) continue
      checked++
      if (!c.s[id]) { missed++; out.push(`stmt ${f}:${loc.start.line}`) }
    }
    for (const [id, fn] of Object.entries(c.fnMap)) {
      if (!lines.has(fn.decl.start.line)) continue
      checked++
      if (!c.f[id]) { missed++; out.push(`fn ${f}:${fn.decl.start.line} ${fn.name}`) }
    }
    for (const [id, br] of Object.entries(c.branchMap)) {
      br.locations.forEach((loc, i) => {
        const at = (loc && loc.start && loc.start.line) || br.loc.start.line
        if (!lines.has(at) && !lines.has(br.loc.start.line)) return
        checked++
        if (!c.b[id][i]) { missed++; out.push(`branch ${f}:${at} ${br.type} arm ${i}`) }
      })
    }
  }
  out.push(`files ${files}, checked ${checked}, missed ${missed}`)
  let pass = true
  if (checked === 0) { out.push('FAIL: nothing was checked'); pass = false } else if (missed > 0) { out.push('FAIL: changed lines missed'); pass = false } else out.push('PASS')
  return { pass, files, checked, missed, out }
}

function main(argv, cwd = process.cwd()) {
  const args = argv.slice()
  let typesOnly = []
  const at = args.indexOf('--types-only')
  if (at !== -1) {
    typesOnly = (args[at + 1] || '').split(',').map((s) => s.trim()).filter(Boolean)
    args.splice(at, 2)
  }
  if (args.length !== 3) {
    console.error('usage: node .github/scripts/changedcov.cjs <coverage-final.json> <base> <head> [--types-only a,b]')
    return 2
  }
  const [json, base, head] = args
  const cov = JSON.parse(fs.readFileSync(json, 'utf8'))
  const diff = execFileSync('git', ['-c', 'core.quotepath=off', 'diff', '--no-color', '--no-ext-diff', '-U0', base, head, '--', 'src'],
    { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
  const r = check(cov, diff, typesOnly)
  for (const l of r.out) console.log(l)
  return r.pass ? 0 : 1
}

module.exports = { addedLines, check, main }
if (require.main === module) process.exit(main(process.argv.slice(2)))
