#!/usr/bin/env node
// Builds the eval pack for the answer model, from the app's own prompt format (package BRAIN).
//
//   node scripts/brain-eval/build-pack.mjs --out <dir> [--world <world.json> | --fixture chain|twoDatabase|tie] [--questions <file>]
//
// Run it in a checkout (it needs the repo's esbuild; it does NOT need node-llama-cpp). It writes, into <dir>:
//   brain-eval.bundle.mjs  the app's brain modules, bundled (so run-pack.mjs runs without the repo)
//   world.json             the world the questions are about
//   pack.jsonl             one line per question: how the app routes it, and for the ones the model phrases, the exact
//                          request (system, user, JSON schema, max tokens) the app would send, plus its facts
//   commands.json          the command section's cases (no model needed)
// --questions is a text file, one question per line (blank lines and lines starting with # are skipped).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..', '..')
const args = new Map()
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i].replace(/^--/, ''), process.argv[i + 1])
const out = args.get('out')
if (!out) { console.error('usage: build-pack.mjs --out <dir> [--world <json> | --fixture chain] [--questions <file>]'); process.exit(2) }
mkdirSync(out, { recursive: true })

const require = createRequire(import.meta.url)
const esbuild = require(join(root, 'node_modules', 'esbuild'))
const bundle = join(out, 'brain-eval.bundle.mjs')
await esbuild.build({ entryPoints: [join(here, 'entry.mjs')], bundle: true, format: 'esm', platform: 'node', target: 'node20', outfile: bundle, logLevel: 'warning' })
const lib = await import(pathToFileURL(bundle).href)

const fixtures = { chain: lib.chainWorld, twoDatabase: lib.twoDatabaseWorld, tie: lib.tieWorld }
const doc = args.get('world') ? JSON.parse(readFileSync(args.get('world'), 'utf8')) : fixtures[args.get('fixture') ?? 'chain']()
writeFileSync(join(out, 'world.json'), JSON.stringify(doc))

const DEFAULT_QUESTIONS = [
  'how does the orders service save orders',
  'what does the order repository do',
  'why does the orders store exist',
  'what is the web screen for',
  'what does the report builder do',
  'zoom in on the orders service',
  'show the path this app takes to pass data to the database',
  'fix the orders service',
  'what changed in the orders service last week',
  'what is the weather today'
]
const questions = args.get('questions')
  ? readFileSync(args.get('questions'), 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
  : DEFAULT_QUESTIONS

const index = lib.buildIndex(doc)
const lines = []
for (const [n, question] of questions.entries()) {
  let request = null
  // The capturing phraser records the request the app would send, then fails on purpose so the app's own extractive
  // answer is what comes back: that is the answer the model has to beat.
  const phraser = async (req) => { request = req; throw new Error('captured') }
  const res = await lib.answerLocally({ question, doc, index, phraser })
  const rec = { id: `q${n + 1}`, question }
  if (res.route === 'agent') Object.assign(rec, { route: 'agent', reason: res.reason, note: res.note })
  else if (res.via === 'command') Object.assign(rec, { route: 'command' })
  else if (request) {
    const facts = [...request.user.matchAll(/^\[(E\d+|A\d+)\] ([^:]*): (.*)$/gm)].map((m) => ({ label: m[1], part: m[2], text: m[3] }))
    Object.assign(rec, { route: 'model', request, facts, extractive: res.raw })
  } else Object.assign(rec, { route: 'extractive', extractive: res.raw })
  lines.push(JSON.stringify(rec))
}
writeFileSync(join(out, 'pack.jsonl'), lines.join('\n') + '\n')
const { COMMAND_CASES } = await import(pathToFileURL(join(here, 'commandCases.mjs')).href)
writeFileSync(join(out, 'commands.json'), JSON.stringify(COMMAND_CASES, null, 2))
const by = (r) => lines.filter((l) => JSON.parse(l).route === r).length
console.log(`pack: ${lines.length} questions (model ${by('model')}, command ${by('command')}, agent ${by('agent')}, extractive ${by('extractive')}) in ${out}`)
