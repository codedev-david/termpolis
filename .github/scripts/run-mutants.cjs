#!/usr/bin/env node
// Runs one shard of a mutation batch for the "Unit run" workflow (unit-run.yml).
//
// Usage: node run-mutants.cjs <mutants.json> <shard> <shards> <out.json>
//
// mutants.json is an array of:
//   { "id": "resize-no-pause",            // unique name, used in the results
//     "file": "src/renderer/.../x.ts",     // file to mutate, relative to the repo root
//     "find": "exact text",                // must occur exactly once, unless "occurrence" is given
//     "replace": "mutated text",
//     "occurrence": 2,                     // optional: which match (1-based) to replace
//     "tests": ["tests/a.test.ts", "-t", "name"],  // vitest args that should kill it
//     "expect": "survive" }                // optional: a control mutant those tests must NOT kill
//                                          // (default "kill"); any other value makes the mutant invalid
//
// Mutant i belongs to shard i % shards. The shard first runs each distinct test set unmutated: a red
// baseline marks its mutants "invalid", never "killed". So does a baseline that runs no test at all:
// a -t pattern that matches no test name makes vitest skip everything and exit 0, which would
// otherwise read every one of its mutants as "survived". A mutant is "killed" when its tests fail,
// "survived" when they pass having run at least one test, and "invalid" when its find text does not
// match as stated, its tests cannot start, or its run passed without running a test. The file is
// restored after every mutant, whatever happens. Each row carries "expect" ("killed", or "survived" for
// a control mutant), and the summary job fails on any row whose status is not the one it expected.
'use strict'
const fs = require('fs')
const path = require('path')
const osMod = require('os')
const { spawnSync } = require('child_process')

const [listPath, shardArg, shardsArg, outPath] = process.argv.slice(2)
if (!listPath || !outPath) {
  console.error('usage: run-mutants.cjs <mutants.json> <shard> <shards> <out.json>')
  process.exit(2)
}
const shard = Number(shardArg) || 0
const shards = Math.max(1, Number(shardsArg) || 1)
const os = process.env.RUNNER_OS || process.platform
const all = JSON.parse(fs.readFileSync(listPath, 'utf8'))
if (!Array.isArray(all)) throw new Error('mutants file must hold an array')
const mine = all.filter((_, i) => i % shards === shard)
const TIMEOUT_MS = 20 * 60 * 1000

const VITEST = path.resolve('node_modules', 'vitest', 'vitest.mjs')
let runNo = 0
// passed: how many tests passed, read from vitest's json report; null when no report was written.
function vitest(args) {
  const report = path.join(osMod.tmpdir(), `mutant-run-${process.pid}-${runNo++}.json`)
  try { fs.unlinkSync(report) } catch {}
  // vitest's own entry under node, with no shell: on Windows `npx` needs cmd.exe, which re-splits every
  // argument at its spaces, so a `-t "two words"` pattern reached vitest as two arguments and the batch
  // read as a red baseline.
  const r = spawnSync(process.execPath, [VITEST, 'run', ...args, '--retry=0', '--reporter=dot', '--reporter=json',
    `--outputFile.json=${report}`], {
    encoding: 'utf8',
    timeout: TIMEOUT_MS,
    maxBuffer: 64 * 1024 * 1024,
  })
  const tail = `${r.stdout || ''}${r.stderr || ''}`.split('\n').filter(Boolean).slice(-6).join(' ')
  let passed = null
  try {
    passed = Number(JSON.parse(fs.readFileSync(report, 'utf8')).numPassedTests) || 0
  } catch {}
  try { fs.unlinkSync(report) } catch {}
  return { code: r.status, timedOut: r.error && r.error.code === 'ETIMEDOUT', tail, passed }
}

function nthIndex(text, find, n) {
  let at = -1
  for (let k = 0; k < n; k++) {
    at = text.indexOf(find, at + 1)
    if (at < 0) return -1
  }
  return at
}

function count(text, find) {
  let c = 0
  for (let at = text.indexOf(find); at >= 0; at = text.indexOf(find, at + 1)) c++
  return c
}

const results = []
const baseline = new Map()
for (const m of mine) {
  const key = JSON.stringify(m.tests || [])
  if (!baseline.has(key)) {
    const b = vitest(m.tests || [])
    baseline.set(key, b)
    console.log(`baseline ${key}: exit ${b.code}, ${b.passed} test(s) passed`)
  }
}

for (const m of mine) {
  const want = m.expect === undefined ? 'kill' : m.expect
  const row = { id: m.id, os, file: m.file, status: 'invalid', expect: want === 'survive' ? 'survived' : 'killed', note: '' }
  results.push(row)
  if (want !== 'kill' && want !== 'survive') {
    row.note = `expect must be "kill" or "survive", not ${JSON.stringify(m.expect)}`
    continue
  }
  const base = baseline.get(JSON.stringify(m.tests || []))
  if (base.code !== 0) {
    row.note = `baseline red: ${base.tail}`
    continue
  }
  if (!(base.passed > 0)) {
    row.note = `baseline ran no test (a -t pattern or file filter that matches nothing?): ${base.tail}`
    continue
  }
  const file = path.resolve(m.file)
  let original
  try {
    original = fs.readFileSync(file, 'utf8')
  } catch (e) {
    row.note = `cannot read ${m.file}: ${e.message}`
    continue
  }
  // A Windows checkout has CRLF line ends (core.autocrlf), so a find text that spans lines is
  // written with \n in the mutants file but sits in the file with \r\n: match it in the file's own
  // line ending, and write the replacement the same way.
  const crlf = original.includes('\r\n')
  const eol = (s) => (crlf ? String(s).replace(/\r?\n/g, '\r\n') : s)
  const find = eol(m.find)
  const replace = eol(m.replace)
  const hits = count(original, find)
  const n = m.occurrence || 1
  if (m.occurrence ? hits < n : hits !== 1) {
    row.note = `find text matches ${hits} time(s)`
    continue
  }
  const at = nthIndex(original, find, n)
  const mutated = original.slice(0, at) + replace + original.slice(at + find.length)
  if (mutated === original) {
    row.note = 'replace equals find'
    continue
  }
  try {
    fs.writeFileSync(file, mutated)
    const r = vitest(m.tests || [])
    if (r.timedOut) {
      row.status = 'killed'
      row.note = 'tests timed out'
    } else if (r.code === null) {
      row.note = `tests did not run: ${r.tail}`
    } else if (r.code === 0 && !(r.passed > 0)) {
      row.note = `mutated run passed without running a test: ${r.tail}`
    } else {
      row.status = r.code === 0 ? 'survived' : 'killed'
      row.note = r.tail
    }
  } finally {
    fs.writeFileSync(file, original)
  }
  console.log(`${row.id}: ${row.status}${row.status === 'invalid' || row.status === row.expect ? '' : ` (expected ${row.expect})`}`)
}

fs.writeFileSync(outPath, JSON.stringify(results, null, 2))
const k = results.filter((r) => r.status === 'killed').length
const s = results.filter((r) => r.status === 'survived').length
console.log(`shard ${shard}/${shards} on ${os}: killed ${k}, survived ${s}, invalid ${results.length - k - s}`)
