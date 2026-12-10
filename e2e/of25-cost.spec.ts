/**
 * OF-25 cost measurement (wip/dsn-of25-cost only, never lands). No bar: it prints, and fails only when a model is
 * missing or a result is wrong.
 *
 * 1. In this (Node) process, with the bundled models, the costs the launch warm-up moved: the first routed message on a
 *    first launch ever (embedder load + the 56 seed embeds + the message's), on a later launch (embedder load, seeds
 *    from the cache file), a warm one, the first recall's embedder load, and the re-reader's cold load. The app runs the
 *    same code on the memory host's thread (one WASM thread); the re-reader there runs on its worker with
 *    floor(cores / 2) threads, here on one.
 * 2. The real app, launched and left alone: its launch warm-up line from the app log (each step's start and run).
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { test, expect } from '@playwright/test'
import { quitApp, ensureE2eBuild } from './helpers/launch'
import { launchWorldApp, removeDirs } from './helpers/world'

const say = (s: string): void => console.log(`[OF25COST] ${s}`)
const ms = (t: number): number => Math.round(performance.now() - t)

test('the costs in this process', async () => {
  test.setTimeout(300_000)
  say(`cores ${os.cpus().length}, ${os.cpus()[0]?.model ?? '?'}`)
  for (const m of ['bge-small-en-v1.5', 'ms-marco-MiniLM-L-6-v2']) {
    expect(fs.existsSync(path.join('resources', 'models', m, 'onnx', 'model_quantized.onnx')), `${m} is present`).toBe(true)
  }
  const emb = await import('../src/main/localEmbedder')
  const rm = await import('../src/main/routerModel')
  const ce = await import('../src/main/crossEncoderRerank')
  const msg = 'refactor the auth module and add tests for the edge cases'
  for (let round = 1; round <= 3; round++) {
    emb._resetEmbedderForTests(); rm._resetRouterModelForTests(); ce._resetRerankForTests()
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'of25cost-'))
    let t = performance.now()
    const first = await rm.routerClassify(dir, msg)
    say(`round ${round}: first routed message, first launch ever (embedder load + 56 seed embeds + 1): ${ms(t)} ms, cls ${first.cls?.label ?? 'null'}`)
    expect(first.cls).not.toBeNull()
    t = performance.now()
    const warm = await rm.routerClassify(dir, 'what does this error mean')
    say(`round ${round}: a routed message, warm: ${ms(t)} ms, cls ${warm.cls?.label ?? 'null'}`)
    emb._resetEmbedderForTests(); rm._resetRouterModelForTests()
    t = performance.now()
    const later = await rm.routerClassify(dir, msg)
    say(`round ${round}: first routed message, later launch (embedder load, seeds from the cache): ${ms(t)} ms, cls ${later.cls?.label ?? 'null'}`)
    expect(later.cls?.label).toBe(first.cls?.label)
    emb._resetEmbedderForTests()
    t = performance.now()
    const v = await emb.embedText('warm probe')
    say(`round ${round}: embedder cold load + one embed (the first recall's extra): ${ms(t)} ms`)
    expect(v?.length).toBe(384)
    ce.setRerankEnabled(true)
    t = performance.now()
    const scorer = await ce.getRerankBatchScorer()
    say(`round ${round}: re-reader cold load (one thread): ${ms(t)} ms`)
    expect(scorer).not.toBeNull()
    t = performance.now()
    const scores = await scorer!('how do I reset my git branch', ['git reset --hard origin/main resets the branch to the remote', 'bananas are rich in potassium'])
    say(`round ${round}: re-reader scores 2 docs: ${ms(t)} ms, ${scores.map((x) => x.toFixed(2)).join(' / ')}`)
    expect(scores[0]).toBeGreaterThan(scores[1])
    removeDirs([dir])
  }
})

test('the real app, left alone: its launch warm-up line', async () => {
  test.setTimeout(150_000)
  ensureE2eBuild()
  const launchedAt = Date.now()
  const { app, userDataDir } = await launchWorldApp({})
  try {
    const file = path.join(userDataDir, 'app.log')
    let line: string | undefined
    while (!line && Date.now() - launchedAt < 100_000) {
      await new Promise((resolve) => setTimeout(resolve, 250))
      try { line = fs.readFileSync(file, 'utf8').split(/\r?\n/).find((l) => l.includes('launch warm-up done')) } catch { /* not yet */ }
    }
    say(`app warm-up: ${line ?? 'no line within 100 s'} (spec saw it ${Date.now() - launchedAt} ms after electron.launch)`)
    expect(line, 'the warm-up line').toBeTruthy()
    expect(line).not.toContain('FAILED')
  } finally {
    await quitApp(app)
    removeDirs([userDataDir])
  }
})
