#!/usr/bin/env node
// Runs the eval pack on a real model, the way the app does (package BRAIN): node-llama-cpp on the CPU, 4 threads, a
// 1024-token context, the question's JSON schema as a grammar, temperature 0.2, the app's own validator on the result.
//
//   node run-pack.mjs --pack <dir> --model <file.gguf> [--threads 4] [--context 1024] [--repeat 1] [--timeout-ms 20000]
//
// Needs `node-llama-cpp` (3.22.4) installed where this runs (e.g. `npm i node-llama-cpp@3.22.4` in a scratch folder,
// then run this file from it). Reads <dir>/pack.jsonl, world.json and brain-eval.bundle.mjs from build-pack.mjs and
// writes <dir>/results.jsonl, one line per model question per repeat. Score it with score.py.
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const args = new Map()
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i].replace(/^--/, ''), process.argv[i + 1])
const dir = resolve(args.get('pack') ?? '.')
const modelPath = args.get('model')
if (!modelPath) { console.error('usage: run-pack.mjs --pack <dir> --model <file.gguf> [--threads 4] [--context 1024] [--repeat 1]'); process.exit(2) }
const threads = Number(args.get('threads') ?? 4)
const contextSize = Number(args.get('context') ?? 1024)
const repeat = Number(args.get('repeat') ?? 1)
const timeoutMs = Number(args.get('timeout-ms') ?? 20000)
const TEMPERATURE = 0.2

const lib = await import(pathToFileURL(join(dir, 'brain-eval.bundle.mjs')).href)
const doc = JSON.parse(readFileSync(join(dir, 'world.json'), 'utf8'))
const pack = readFileSync(join(dir, 'pack.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.route === 'model')

const { getLlama, LlamaChatSession } = await import('node-llama-cpp')
const t0 = Date.now()
const llama = await getLlama({ gpu: false })
const model = await llama.loadModel({ modelPath })
const context = await model.createContext({ contextSize, threads })
const loadMs = Date.now() - t0
console.log(`loaded ${modelPath} in ${loadMs} ms (threads ${threads}, context ${contextSize})`)

const out = []
for (let round = 0; round < repeat; round++) {
  for (const rec of pack) {
    const grammar = await llama.createGrammarForJsonSchema(rec.request.schema)
    // A disposed sequence is handed back a moment later on some models (Gemma 3): wait for it, as the app's own gap between questions does.
    let sequence = null
    let waited = 0
    for (;;) { try { sequence = context.getSequence(); break } catch (e) { if (waited >= 3000) throw e; waited += 50; await new Promise((r) => setTimeout(r, 50)) } }
    if (waited) console.log(`  getSequence waited ${waited} ms`)
    const session = new LlamaChatSession({ contextSequence: sequence, systemPrompt: rec.request.system })
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), timeoutMs)
    const start = Date.now()
    let raw = ''
    let error = ''
    try {
      raw = await session.prompt(rec.request.user, { grammar, maxTokens: rec.request.maxTokens, temperature: TEMPERATURE, signal: ctl.signal, stopOnAbortSignal: true })
    } catch (e) { error = String(e && e.message ? e.message : e) }
    clearTimeout(timer)
    const ms = Date.now() - start
    const timedOut = ctl.signal.aborted
    try { session.dispose?.() } catch { /* gone */ }
    try { sequence.dispose() } catch { /* gone */ }
    const verdict = error || timedOut ? { ok: false, reason: timedOut ? 'timeout' : 'error' } : lib.validateAnswer(raw, { question: rec.question, facts: rec.facts, doc })
    out.push({ id: rec.id, round, ms, first: out.length === 0, timedOut, error, raw, verdict })
    console.log(`${rec.id} ${ms} ms ${verdict.ok ? 'ok' : verdict.reason}`)
  }
}
writeFileSync(join(dir, 'results.jsonl'), out.map((r) => JSON.stringify(r)).join('\n') + '\n')
writeFileSync(join(dir, 'run.json'), JSON.stringify({ model: modelPath, threads, contextSize, loadMs, repeat, timeoutMs }, null, 2))
await model.dispose()
