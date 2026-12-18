#!/usr/bin/env node
// The command section of the eval: no model, no node-llama-cpp. Checks the app's deterministic command layer on the
// fixture worlds in <pack dir>/commands.json, and writes <pack dir>/commands-results.json.
//   node run-commands.mjs --pack <dir>
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const args = new Map()
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i].replace(/^--/, ''), process.argv[i + 1])
const dir = resolve(args.get('pack') ?? '.')
const lib = await import(pathToFileURL(join(dir, 'brain-eval.bundle.mjs')).href)
const worlds = { chain: lib.chainWorld, twoDatabase: lib.twoDatabaseWorld, tie: lib.tieWorld }
const cases = JSON.parse(readFileSync(join(dir, 'commands.json'), 'utf8'))
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const results = cases.map((c) => {
  const o = lib.runCommand(worlds[c.world](), c.q)
  const e = c.expect
  let why = ''
  if (o.type !== e.type) why = `type ${o.type}, wanted ${e.type}`
  else if (e.type === 'answer' && o.command !== e.command) why = `command ${o.command}, wanted ${e.command}`
  else if (e.type === 'answer' && !same(o.actions, e.actions)) why = `actions ${JSON.stringify(o.actions)}`
  else if (e.type === 'handoff' && o.reason !== e.reason) why = `reason ${o.reason}, wanted ${e.reason}`
  else if (e.type === 'handoff' && !e.says.every((s) => o.note.includes(s))) why = `note "${o.note}" does not name ${e.says.join(', ')}`
  return { world: c.world, q: c.q, pass: why === '', why }
})
writeFileSync(join(dir, 'commands-results.json'), JSON.stringify(results, null, 2))
const bad = results.filter((r) => !r.pass)
for (const r of bad) console.log(`FAIL [${r.world}] ${r.q}: ${r.why}`)
console.log(`commands: ${results.length - bad.length}/${results.length} pass`)
process.exit(bad.length ? 1 : 0)
