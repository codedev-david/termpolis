/**
 * OF32-DIAG (never lands): LAUNCH-TYPING. A new user's first thirty seconds: the app is launched, the person opens a
 * terminal and types into it at once, while everything the app starts at launch runs. Each key is timed from the
 * moment it was sent (its keydown's timeStamp) to its echo at the cursor (__termpolis_cursor_prefix, polled every
 * 1 ms), as e2e/terminal-gpu-stuck.spec.ts times it, from the first prompt until 30 s after the app's main process
 * started (its performance.timeOrigin). The p95 over that window must stay under 50 ms.
 *
 * Two arms, one test each:
 * - FIRST-RUN: a fresh profile. The onboarding tour is skipped, then + Add Terminal opens a terminal in a git repo of
 *   168 files (bigFiles(14)), so the pane mount starts the code index as it would for a new user.
 * - RETURNING: a seed launch first builds and saves the code graphs of that repo and of this checkout (the app's own
 *   source, a multi-MB graph) through the app's own code-graph:build, then quits; the measured launch runs on the same
 *   profile, so it loads the saved graphs at launch as a returning user's does. The profile also holds a returning
 *   user's memory store (STORE_ENTRIES memories with their vectors, written before the seed launch in the store's own
 *   line format); the seed launch loads it (and on a keychain platform encrypts it, as the app does to a plaintext
 *   store), searches it once so the app builds its HNSW graph (the store is over the 50,000 the graph needs), and
 *   quits only once the app has saved that graph. So the measured launch loads a big store, rebuilds its BM25 index,
 *   and has a saved graph to load on its first search, as a returning user's launch does.
 *
 * Typing is deterministic and paced like a person: lines `echo <words>` from a fixed word list and a seeded PRNG,
 * 60-300 ms between keys (mean about 155 ms), Enter, the next prompt awaited (not timed), then about 700 ms before the
 * next line. Letters and spaces are timed; Enter is not. Keys are sent on a timer without waiting for the page.
 *
 * Each copy logs one LT32 line (JSON): every key (line, sent, echoed), main's named spans (of25Stamp, prefixed lt<N>:
 * by the audit's job numbers), main's stalls over 16 ms (of32Probe), the memory host's spans and messages, the page's
 * long animation frames with their scripts, every process's CPU every 250 ms, and the saved graphs' sizes. All times
 * are ms since main's timeOrigin. A copy with fewer than MIN_SAMPLES timed keys is void and fails as such.
 */
import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { quitApp, ensureE2eBuild } from './helpers/launch'
import { makeRepo, bigFiles, launchWorldApp, createTerminal, removeDirs } from './helpers/world'
import { attachRendererLogOnFailure } from './helpers/rendererLog'
import { makeScratchHome } from './helpers/shellHistory'
import { projectKeyOf } from '../src/main/projectKey'

attachRendererLogOnFailure()

/** world-view.spec.ts's bound on the p95 keystroke-to-echo time (its P95_BUDGET_MS). */
const P95_BUDGET_MS = 50
/** The window: keys sent until this long after main's timeOrigin are timed. */
const WINDOW_MS = 30_000
/** The fewest timed keys for a copy to count. */
const MIN_SAMPLES = 40
const WORDS = ['the', 'quick', 'brown', 'fox', 'jumps', 'over', 'lazy', 'dog', 'git', 'status', 'build', 'notes', 'make', 'test', 'run', 'list', 'open', 'file', 'main', 'branch']
const LINE_PAUSE_MS = 700
/** The returning user's memory store: over the HNSW threshold (swarmMemory.ts hnswThreshold, 50,000), under the
 *  ~90-107k of the heaviest real store measured (475 MB, swarmMemory.ts/memoryHost.ts notes). */
const STORE_ENTRIES = 60_000
const EMBED_DIM = 384
/** How long the seed launch may take to build and save the HNSW graph (the save rides the indexer's 90 s pass). */
const HNSW_SAVE_TIMEOUT_MS = 300_000
const PREFIX = '[launch typing] '

type Win = {
  __lt?: LtState
  __termpolis_cursor_prefix?: () => string | null
}
type LtState = {
  down: number[]; echo: number[]; line: number[]; keys: string; base: number; lineNo: number; unread: number; done: boolean
  loaf: unknown[]; stop: () => void
}

/** mulberry32: the same key gaps and words in every copy of an arm. */
function prng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Writes a returning user's memory store to `dir`/swarm-memory.jsonl in the store's own line format (MemoryEntry, `emb`
 *  as base64 Float32, `hash` the sha256 contentHash gives this LF-only, trailing-space-free text, `projectKey` from
 *  projectKey.ts). Vectors are unit length, drawn around 400 topics so neighbours exist as in a real store; texts are
 *  50-600 words (mean about 1.5 KB), timestamps rise over 120 days. Deterministic. */
function writeMemoryStore(dir: string, projects: string[]): { entries: number; bytes: number; ms: number } {
  const started = Date.now()
  const rnd = prng(0x32d5)
  const vocab = [...WORDS, 'memory', 'index', 'graph', 'search', 'session', 'agent', 'commit', 'release', 'review', 'error', 'fix',
    'config', 'renderer', 'process', 'window', 'terminal', 'prompt', 'cursor', 'token', 'cache', 'worker', 'thread', 'queue',
    'latency', 'decision', 'because', 'when', 'then', 'with', 'from', 'that', 'this', 'into', 'after', 'before', 'never', 'always']
  const topics = Array.from({ length: 400 }, () => Float32Array.from({ length: EMBED_DIM }, () => rnd() * 2 - 1))
  const keyed = projects.map((p) => [path.basename(p), projectKeyOf(p)] as const)
  const kinds = ['note', 'note', 'note', 'message', 'result', 'decision', 'fact'] as const
  const file = path.join(dir, 'swarm-memory.jsonl')
  const fd = fs.openSync(file, 'w')
  const t0 = Date.now() - 120 * 86_400_000
  let batch: string[] = []
  try {
    for (let n = 0; n < STORE_ENTRIES; n++) {
      const topic = Math.floor(rnd() * topics.length)
      const v = new Float32Array(EMBED_DIM)
      let norm = 0
      for (let i = 0; i < EMBED_DIM; i++) { const x = topics[topic][i] + (rnd() * 2 - 1) * 0.6; v[i] = x; norm += x * x }
      norm = Math.sqrt(norm)
      for (let i = 0; i < EMBED_DIM; i++) v[i] /= norm
      const words = 50 + Math.floor(550 * Math.pow(rnd(), 1.5))
      const lines: string[] = []
      for (let w = 0; w < words; w += 12) {
        const row: string[] = []
        for (let k = w; k < Math.min(words, w + 12); k++) row.push(vocab[Math.floor(rnd() * vocab.length)])
        lines.push(row.join(' '))
      }
      const content = lines.join('\n')
      const [project, projectKey] = keyed[topic % keyed.length]
      const ts = Math.floor(t0 + (n / STORE_ENTRIES) * 120 * 86_400_000)
      batch.push(JSON.stringify({
        id: `mem-${ts}-${n}-${Math.floor(rnd() * 0xffffff).toString(16).padStart(6, '0')}`, ts, agentId: 'claude', kind: kinds[n % kinds.length],
        content, tags: [], source: 'claude', project, ...(projectKey ? { projectKey } : {}),
        hash: crypto.createHash('sha256').update(content).digest('hex'), emb: Buffer.from(v.buffer).toString('base64'),
        memoryType: n % 9 === 0 ? 'semantic' : 'episodic', importance: Math.round(rnd() * 100) / 100,
      }))
      if (batch.length === 1000) { fs.writeSync(fd, batch.join('\n') + '\n'); batch = [] }
    }
    if (batch.length) fs.writeSync(fd, batch.join('\n') + '\n')
  } finally {
    fs.closeSync(fd)
  }
  return { entries: STORE_ENTRIES, bytes: fs.statSync(file).size, ms: Date.now() - started }
}

/** Main's clock origin (epoch ms), and a 250 ms CPU sampler of every app process plus the machine, from now. */
async function startMainDiag(app: ElectronApplication): Promise<number> {
  return app.evaluate(({ app: eapp }) => {
    const clock = (): number => performance.timeOrigin + performance.now()
    const s = { cpu: [] as [number, number, string][], stop: () => {} }
    ;(globalThis as unknown as { __lt32: typeof s }).__lt32 = s
    type Cpu = { times: { user: number; nice: number; sys: number; idle: number; irq: number } }
    const os = (process as unknown as { getBuiltinModule?: (m: string) => { cpus: () => Cpu[] } | undefined }).getBuiltinModule?.('os')
    const ticks = (): [number, number] => (os ? os.cpus() : []).reduce<[number, number]>((a, c) => { const t = c.times; return [a[0] + t.idle, a[1] + t.user + t.nice + t.sys + t.idle + t.irq] }, [0, 0])
    let prev = ticks()
    eapp.getAppMetrics()
    const timer = setInterval(() => {
      const a = clock()
      const now = ticks()
      const total = now[1] - prev[1]
      const machine = os && total > 0 ? 100 * (1 - (now[0] - prev[0]) / total) * os.cpus().length : -1
      prev = now
      const per = eapp.getAppMetrics().map((m) => `${m.type}${m.name ? ':' + m.name : ''}=${m.cpu.percentCPUUsage.toFixed(0)}`).join(',')
      // The sample's own cost on main is kept with it ([at, cost ms, values]), so it can be told apart from the jobs.
      s.cpu.push([a, clock() - a, `machine=${machine.toFixed(0)},${per}`])
    }, 250)
    s.stop = () => clearInterval(timer)
    return performance.timeOrigin
  })
}

/** The page's side: keydown stamps, the 1 ms echo poll at the cursor, and long animation frames with their scripts. */
async function startPageDiag(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as Win
    const s: LtState = { down: [], echo: [], line: [], keys: '', base: 0, lineNo: 0, unread: 0, done: false, loaf: [], stop: () => {} }
    w.__lt = s
    let obs: PerformanceObserver | null = null
    try {
      obs = new PerformanceObserver((list) => {
        for (const e of list.getEntries() as unknown as Array<{ startTime: number; duration: number; blockingDuration?: number; scripts?: Array<{ invoker?: string; sourceURL?: string; sourceFunctionName?: string; startTime: number; duration: number }> }>) {
          s.loaf.push([e.startTime, e.duration, e.blockingDuration ?? -1,
            (e.scripts ?? []).filter((x) => x.duration >= 5).map((x) => [x.startTime, x.duration, `${x.invoker ?? ''}|${x.sourceFunctionName ?? ''}|${(x.sourceURL ?? '').split('/').pop()}`])])
        }
      })
      obs.observe({ type: 'long-animation-frame', buffered: true })
    } catch { /* no LoAF here */ }
    s.stop = () => obs?.disconnect()
    window.addEventListener('keydown', (e) => {
      if (!/^[a-z ]$/.test(e.key) || e.ctrlKey || e.metaKey || e.altKey) return
      if (!(e.target instanceof Element) || !e.target.closest('.xterm')) return
      s.down.push(e.timeStamp)
      s.echo.push(Number.NaN)
      s.line.push(s.lineNo)
      s.keys += e.key
    }, true)
    const poll = (): void => {
      if (s.done) return
      const typed = w.__termpolis_cursor_prefix?.() ?? null
      if (typed === null) { s.unread++; setTimeout(poll, 1); return }
      const mine = s.keys.slice(s.base)
      let seen = 0
      for (let n = mine.length; n > 0; n--) if (typed.endsWith(mine.slice(0, n))) { seen = n; break }
      const now = performance.now()
      for (let i = 0; i < seen; i++) if (Number.isNaN(s.echo[s.base + i])) s.echo[s.base + i] = now
      setTimeout(poll, 1)
    }
    poll()
  })
}

/** Types lines until `deadline` (epoch ms): returns the lines typed. Every key sent before the deadline is timed. */
async function typeUntil(page: Page, deadline: number, rnd: () => number): Promise<number> {
  const cursor = (): Promise<string | null> => page.evaluate(() => (window as unknown as Win).__termpolis_cursor_prefix?.() ?? null)
  let lines = 0
  while (Date.now() < deadline) {
    const words = Array.from({ length: 3 + Math.floor(rnd() * 4) }, () => WORDS[Math.floor(rnd() * WORDS.length)])
    const text = `echo ${words.join(' ')}`
    await page.evaluate((n) => { const s = (window as unknown as Win).__lt!; s.base = s.keys.length; s.lineNo = n }, lines)
    const sent: Promise<void>[] = []
    let typed = ''
    for (const ch of text) {
      if (Date.now() >= deadline) break
      sent.push(page.keyboard.press(ch === ' ' ? 'Space' : ch))
      typed += ch
      await new Promise((r) => setTimeout(r, 60 + 240 * Math.pow(rnd(), 1.5)))
    }
    await Promise.all(sent)
    lines++
    // Every key of the line shows at the cursor before the next line starts (a key never shown fails the copy below).
    await expect.poll(() => page.evaluate(() => { const s = (window as unknown as Win).__lt!; return s.echo.slice(s.base).filter((t) => Number.isNaN(t)).length }),
      { timeout: 20_000, message: `the keys of line ${lines} show at the cursor` }).toBe(0)
    if (typed.length < text.length) break
    await page.keyboard.press('Enter')
    // The next prompt, not timed: the cursor's text no longer holds the line and ends as a prompt does.
    await expect.poll(async () => { const c = await cursor(); return c !== null && !c.includes(text) && /[>$#%]\s*$/.test(c) },
      { timeout: 15_000, intervals: [20], message: `a prompt after line ${lines}` }).toBe(true)
    await new Promise((r) => setTimeout(r, LINE_PAUSE_MS))
  }
  return lines
}

/** Reads every record, logs one LT32 line, and returns the timed keys' latencies. */
async function dump(app: ElectronApplication, page: Page, arm: string, mainOrigin: number, userDataDir: string, extra: Record<string, unknown>): Promise<{ lat: number[]; unechoed: number; unread: number }> {
  const pd = await page.evaluate(() => {
    const s = (window as unknown as Win).__lt!
    s.done = true
    s.stop()
    return { origin: performance.timeOrigin, down: s.down, echo: s.echo.map((t) => (Number.isNaN(t) ? null : t)), line: s.line, keys: s.keys, unread: s.unread, loaf: s.loaf }
  })
  const md = await app.evaluate(async () => {
    const g = globalThis as unknown as {
      __lt32?: { cpu: [number, number, string][]; stop: () => void }
      __of25stamps?: { stamps: [string, number, number][] }
      __of32probe?: { gaps: [number, number][]; ticks: number; stop: () => void }
      __of25calls?: [string, number, number, string][]
      __of32open?: () => [string, number][]
      __of25hostDump?: () => Promise<{ t0: number; msgs: [string, string, string, number, number, number][]; cpu: unknown[]; stamps: [string, number, number][] } | null>
    }
    g.__lt32?.stop()
    const host = g.__of25hostDump ? await g.__of25hostDump() : null
    return {
      cpu: g.__lt32?.cpu ?? [], stamps: g.__of25stamps?.stamps.slice() ?? [], gaps: g.__of32probe?.gaps.slice() ?? null, ticks: g.__of32probe?.ticks ?? 0,
      calls: (g.__of25calls ?? []).slice(), host, open: g.__of32open?.() ?? [], at: performance.timeOrigin + performance.now(),
    }
  })
  // Every time as ms since main's timeOrigin: page times through the page's own origin.
  const r1 = (x: number): number => Math.round(x * 10) / 10
  const pg = (t: number): number => r1(pd.origin + t - mainOrigin)
  const ep = (t: number): number => r1(t - mainOrigin)
  const graphs = fs.readdirSync(userDataDir).filter((f) => /^code-graph-[0-9a-f]{16}\.json$/.test(f)).map((f) => [f, fs.statSync(path.join(userDataDir, f)).size])
  const storeFiles = fs.readdirSync(userDataDir).filter((f) => /^(swarm-memory.*\.jsonl|memory-hnsw\.json|memory-graph\.jsonl)$/.test(f)).map((f) => [f, fs.statSync(path.join(userDataDir, f)).size])
  const lt = {
    v: 1, arm, os: process.platform, budgetMs: P95_BUDGET_MS, windowMs: WINDOW_MS, pageOrigin: r1(pd.origin - mainOrigin), ...extra, graphs, storeFiles,
    keys: pd.keys, line: pd.line, down: pd.down.map(pg), echo: pd.echo.map((t) => (t === null ? null : pg(t))), unread: pd.unread,
    // Spans still open when read end at the read (`open` lists them by name).
    stamps: [...md.stamps, ...md.open.map(([n, a]) => [n, a, md.at] as [string, number, number])].map(([n, a, b]) => [n, ep(a), ep(b)]),
    open: md.open.map(([n]) => n),
    gaps: md.gaps && md.gaps.map(([t, g]) => [ep(t - g), r1(g)]), probeTicks: md.ticks,
    loaf: (pd.loaf as Array<[number, number, number, Array<[number, number, string]>]>).map(([a, d, b, sc]) => [pg(a), r1(d), r1(b), sc.map(([x, y, z]) => [pg(x), r1(y), z])]),
    cpu: md.cpu.map(([t, c, v]) => [ep(t), r1(c), v]),
    calls: md.calls.map(([fn, a, b, how]) => [fn, ep(a), ep(b), how]),
    host: md.host && { stamps: md.host.stamps.map(([n, a, b]) => [n, ep(a), ep(b)]), msgs: md.host.msgs.map(([k, fn, lane, a, b, c]) => [k, fn, lane, ep(a), ep(b), ep(c)]) },
  }
  console.log(`${PREFIX}LT32 ${JSON.stringify(lt)}`)
  const lat = pd.down.map((d, i) => (pd.echo[i] === null ? Number.NaN : (pd.echo[i] as number) - d)).filter((x) => !Number.isNaN(x)).sort((a, b) => a - b)
  return { lat, unechoed: pd.echo.filter((t) => t === null).length, unread: pd.unread }
}

async function measured(arm: string, project: string, userDataDir: string | undefined, home: string | undefined, seed: number, extra: Record<string, unknown>): Promise<string> {
  const launchedAt = Date.now()
  const launched = await launchWorldApp({ ...(userDataDir ? { userDataDir } : {}), ...(home ? { env: { USERPROFILE: home } } : {}) })
  const { app, page } = launched
  try {
    const mainOrigin = await startMainDiag(app)
    await startPageDiag(page)
    await createTerminal(page, 'First typing', project)
    await expect.poll(() => page.evaluate(() => { const c = (window as unknown as Win).__termpolis_cursor_prefix?.() ?? null; return c !== null && /[>$#%]\s*$/.test(c) }),
      { timeout: 60_000, intervals: [20], message: 'the first prompt' }).toBe(true)
    const promptAt = Date.now() - mainOrigin
    await page.locator('.xterm-helper-textarea').first().focus()
    const lines = await typeUntil(page, mainOrigin + WINDOW_MS, prng(seed + test.info().repeatEachIndex))
    const r = await dump(app, page, arm, mainOrigin, launched.userDataDir, { ...extra, launchedAt: launchedAt - mainOrigin, promptAt, lines })
    const n = r.lat.length
    const p95 = n ? r.lat[Math.min(n - 1, Math.ceil(n * 0.95) - 1)] : Number.NaN
    const slow = r.lat.filter((x) => x > P95_BUDGET_MS).length
    const summary = `${arm}: prompt at ${promptAt} ms, ${lines} lines, samples=${n}, slow(>${P95_BUDGET_MS})=${slow}, p50=${r.lat[Math.floor(n / 2)]?.toFixed(1)} p95=${p95.toFixed(1)} max=${r.lat[n - 1]?.toFixed(1)} ms, unechoed=${r.unechoed}, cursor unread=${r.unread}`
    console.log(PREFIX + summary)
    test.info().annotations.push({ type: 'launch-typing', description: summary })
    expect(r.unechoed, `every key typed shows at the cursor: ${summary}`).toBe(0)
    expect(n, `VOID: too few keys in the window: ${summary}`).toBeGreaterThanOrEqual(MIN_SAMPLES)
    expect(p95, `p95 keystroke echo over budget in the first ${WINDOW_MS / 1000} s: ${summary}`).toBeLessThan(P95_BUDGET_MS)
    return launched.userDataDir
  } finally {
    await quitApp(app)
  }
}

test.beforeAll(() => ensureE2eBuild())

// OF37-DIAG (never lands): the seed's HNSW record (swarmMemory of37State), from the memory host or from main.
type Of37Build = { a: number; n: number; done: number; b?: number; end?: string; adds: number; dels: number; reloads: number; srcs: Record<string, number> }
type Of37 = { at: number; t0: number; size: number; rows: number; threshold: number; hnsw: boolean; stale: boolean; building: boolean; buildGen: number
  lock: unknown; adds: number; saved: boolean; ensure: Record<string, number>; ensureLog: [number, string][]; builds: Of37Build[]; saves: [number, string][]
  persists: Record<string, number>; reloads: number }
async function of37Read(app: ElectronApplication): Promise<{ where: string; s: Of37 | null; ingest: [string, number, number][]; error?: string }> {
  try {
    return await app.evaluate(async () => {
      const g = globalThis as unknown as { __of37?: () => unknown; __of37hostDump?: () => Promise<unknown>; __of25stamps?: { stamps: [string, number, number][] }; __of32open?: () => [string, number][] }
      const host = (g.__of37hostDump ? await g.__of37hostDump() : null) as { size?: number } | null
      const main = (g.__of37?.() ?? null) as { size?: number } | null
      const now = performance.timeOrigin + performance.now()
      const ingest = [...(g.__of25stamps?.stamps ?? []), ...(g.__of32open?.() ?? []).map(([n, a]) => [n, a, now] as [string, number, number])]
        .filter(([n]) => /ingest|syncReload|notes|memoryWrite/.test(n)).slice(-60)
      // The store lives where it has rows: the host when memory runs out of process, else main.
      const where = host && (host.size ?? 0) > 0 ? 'host' : main && (main.size ?? 0) > 0 ? 'main' : host ? 'host-empty' : 'main-empty'
      return { where, s: (where.startsWith('host') ? host : main) as never, ingest }
    })
  } catch (e) { return { where: 'error', s: null, ingest: [], error: String(e) } }
}
/** Names which of causes 1-3 kept the graph file unwritten (several can hold). */
function of37Verdict(s: Of37 | null, saved: boolean): string[] {
  if (!s) return ['no-state']
  const v: string[] = []
  if (s.lock || s.saves.some(([, o]) => o === 'locked')) v.push('cause3-locked')
  if (s.builds.some((b) => b.end !== undefined && b.end !== 'fresh' && b.adds + b.dels + b.reloads > 0)) v.push('cause1-store-changed-during-build')
  const cur = s.builds.find((b) => b.end === undefined)
  if (cur) v.push(`cause2-build-running ${cur.done}/${cur.n} for ${Math.round(s.at - cur.a)} ms`)
  if (s.builds.some((b) => b.end === 'fresh' && (b.b ?? 0) - b.a > HNSW_SAVE_TIMEOUT_MS)) v.push('cause2-build-over-timeout')
  if (!s.builds.length) v.push(s.size < s.threshold ? 'other-below-threshold' : 'other-no-build-started')
  if (!saved && !s.building && (s.stale || !s.hnsw) && s.builds.length) v.push('no-rebuild-pending')
  if (saved) v.push('saved')
  return v.length ? v : ['other-unexplained']
}

test('FIRST-RUN: typing from the first prompt to 30 s after launch stays within the typing bound', async () => {
  test.setTimeout(240_000)
  const project = makeRepo('lt32first', bigFiles(14))
  const home = process.platform === 'win32' ? makeScratchHome() : undefined
  let userDataDir: string | undefined
  try {
    userDataDir = await measured('FIRST-RUN', project, undefined, home, 0x32f1, {})
  } finally {
    removeDirs([userDataDir, project, home])
  }
})

test('RETURNING: typing from the first prompt to 30 s after launch, with saved code graphs and a big memory store, stays within the bound', async () => {
  test.setTimeout(900_000)
  const project = makeRepo('lt32back', bigFiles(14))
  const home = process.platform === 'win32' ? makeScratchHome() : undefined
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'termpolis-world-ud-'))
  type Api = {
    codeGraphBuild: (r: string) => Promise<{ success: boolean; error?: string; data?: { files?: number; symbols?: number } }>
    memorySearch: (o: { query: string; limit?: number }) => Promise<{ success: boolean; error?: string; data?: unknown[] }>
    memorySyncStatus: () => Promise<{ success: boolean; error?: string; data?: { count?: number; encrypted?: boolean; locked?: boolean } }>
  }
  try {
    const store = writeMemoryStore(userDataDir, [project, path.resolve('.'), path.join(os.tmpdir(), 'lt32-notes')])
    // The seed launch: the code graphs of the project and of this checkout built and saved by the app itself, the store
    // loaded (and encrypted where the app does that), searched once, and its HNSW graph saved by the app.
    const seed = await launchWorldApp({ userDataDir, ...(home ? { env: { USERPROFILE: home } } : {}) })
    const built: Array<[string, unknown, number, number, number]> = []
    const mem: Record<string, unknown> = { store }
    try {
      for (const root of [project, path.resolve('.')]) {
        const t = Date.now()
        const res = await seed.page.evaluate((r) => (window as unknown as { termpolis: Api }).termpolis.codeGraphBuild(r), root)
        built.push([path.basename(root), res?.success ? 'ok' : res?.error ?? 'failed', Date.now() - t, res?.data?.files ?? -1, res?.data?.symbols ?? -1])
      }
      let t = Date.now()
      const found = await seed.page.evaluate(() => (window as unknown as { termpolis: Api }).termpolis.memorySearch({ query: 'git branch build notes', limit: 5 }))
      mem.search = [found?.success ? found.data?.length ?? 0 : found?.error ?? 'failed', Date.now() - t]
      const hnswFile = path.join(userDataDir, 'memory-hnsw.json')
      t = Date.now()
      // OF37-DIAG: a sample every 5 s while the file is waited for, and the whole record (with a verdict) after it.
      const t37 = Date.now()
      const series: unknown[] = []
      let busy = false
      const tick = setInterval(() => {
        if (busy) return
        busy = true
        void of37Read(seed.app).then(({ where, s }) => {
          const b = s?.builds[s.builds.length - 1]
          series.push([Date.now() - t37, where, s?.size, s?.rows, s?.hnsw, s?.stale, s?.building, s?.lock ?? null, s?.builds.length, b ? `${b.done}/${b.n}:${b.end ?? 'run'}:a${b.adds}d${b.dels}r${b.reloads}` : null,
            fs.existsSync(hnswFile) ? fs.statSync(hnswFile).size : 0])
        }).finally(() => { busy = false })
      }, 5000)
      try {
        await expect.poll(() => (fs.existsSync(hnswFile) ? fs.statSync(hnswFile).size : 0),
          { timeout: HNSW_SAVE_TIMEOUT_MS, intervals: [1000], message: 'the seed launch saved the HNSW graph of the store' }).toBeGreaterThan(0)
      } finally {
        clearInterval(tick)
        const fin = await of37Read(seed.app)
        const saved = fs.existsSync(hnswFile) && fs.statSync(hnswFile).size > 0
        const st37 = await seed.page.evaluate(() => (window as unknown as { termpolis: Api }).termpolis.memorySyncStatus()).catch((e) => ({ success: false, error: String(e) }))
        const rel = (x: number): number => Math.round(x - (fin.s?.t0 ?? 0))
        console.log(`${PREFIX}OF37 ${JSON.stringify({
          verdict: of37Verdict(fin.s, saved), saved, waitedMs: Date.now() - t37, where: fin.where, error: fin.error, status: st37,
          state: fin.s && { size: fin.s.size, rows: fin.s.rows, threshold: fin.s.threshold, hnsw: fin.s.hnsw, stale: fin.s.stale, building: fin.s.building, lock: fin.s.lock,
            buildGen: fin.s.buildGen, adds: fin.s.adds, ensure: fin.s.ensure, persists: fin.s.persists, reloads: fin.s.reloads,
            ensureLog: fin.s.ensureLog.map(([a, w]) => [rel(a), w]), saves: fin.s.saves.map(([a, o]) => [rel(a), o]),
            builds: fin.s.builds.map((b) => ({ ...b, a: rel(b.a), b: b.b === undefined ? null : rel(b.b), ms: b.b === undefined ? null : b.b - b.a })) },
          ingest: fin.ingest.map(([n, a, b]) => [n, rel(a), Math.round(b - a)]), series })}`)
      }
      mem.hnswWaitMs = Date.now() - t
      const st = await seed.page.evaluate(() => (window as unknown as { termpolis: Api }).termpolis.memorySyncStatus())
      mem.status = st?.success ? { count: st.data?.count, encrypted: st.data?.encrypted, locked: st.data?.locked } : st?.error ?? 'failed'
    } finally {
      await quitApp(seed.app)
    }
    console.log(`${PREFIX}seed builds ${JSON.stringify(built)} memory ${JSON.stringify(mem)}`)
    expect(built.every(([, ok]) => ok === 'ok'), `the seed launch built both graphs: ${JSON.stringify(built)}`).toBe(true)
    expect((mem.status as { count?: number })?.count, `the seed launch loaded the whole store: ${JSON.stringify(mem)}`).toBeGreaterThanOrEqual(STORE_ENTRIES)
    await measured('RETURNING', project, userDataDir, home, 0x32b2, { seed: built, memory: mem })
  } finally {
    removeDirs([userDataDir, project, home])
  }
})
