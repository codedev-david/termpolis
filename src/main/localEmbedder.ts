// Local, offline text embeddings for the memory / RAG layer.
//
// Replaces the old Ollama (`nomic-embed-text` over HTTP :11434) dependency
// with an in-process model so semantic memory "just works" with no server and
// — critically — NO native binary to ship.
//
// Stack (all native-free, empirically validated):
//   • Tokenizer: BertTokenizer (pure TS, byte-exact vs transformers.js)
//   • Inference: onnxruntime-web (WASM) running bge-small-en-v1.5 q8 (384-dim,
//     MIT-licensed). We ship `.wasm` DATA + the ONNX model, never a native
//     `.node`/`.dll` — so the installer stays ABI-agnostic across Electron
//     versions and adds zero new unsigned-binary surface for Windows Defender's
//     cloud-ML to flag (the whole reason we avoided onnxruntime-node).
//
// transformers.js, by contrast, hard-routes to the native onnxruntime-node in
// Node, so it is intentionally a DEV-only dependency (model prep + tokenizer
// validation), never shipped.
//
// Everything is guarded: if the model fails to load we degrade to "no
// embeddings" (keyword search still works) instead of crashing the app.

import * as fs from 'fs'
import * as path from 'path'
import { AsyncLocalStorage } from 'async_hooks'
import { BertTokenizer } from './bertTokenizer'
import { BGE_QUERY_PREFIX } from '../shared/world/askIndex'
import { msSinceTyping, whenTypingQuiet, QUIET_MS } from './typingQuiet'
import { of25Wrap, of25Span, of25Now } from './of25Stamp'

export const EMBED_DIM = 384

// bge retrieval models expect this instruction prefix on QUERY text only —
// stored passages are embedded verbatim. Mixing it up tanks recall.
// The query prefix lives in shared/world/askIndex.ts, the one source the exported page also reads.

const MODEL_DIR_NAME = 'bge-small-en-v1.5'
const ONNX_MODEL_FILE = 'model_quantized.onnx'
// Non-literal so bundlers/test runners don't statically resolve this
// runtime-only dependency. Resolved from node_modules at runtime.
const ORT_WEB_MODULE: string = 'onnxruntime-web'

// A backend turns prepared texts into row vectors. Swappable so the heavy
// inference path can be replaced with a worker or injected in tests.
export type EmbedBackend = (texts: string[]) => Promise<number[][]>

export interface EmbedOptions {
  /** Prefix with the bge query instruction. True for search queries, false for stored passages. */
  isQuery?: boolean
}

// Minimal shape of the onnxruntime-web runtime API we use (runtime-only dep,
// no imported types).
interface OrtTensorData {
  data: Float32Array
  dims: number[]
}
interface OrtSession {
  inputNames: string[]
  outputNames: string[]
  run(feeds: Record<string, unknown>): Promise<Record<string, OrtTensorData>>
}
interface OrtModule {
  env?: { wasm?: { numThreads?: number } }
  Tensor: new (type: string, data: BigInt64Array, dims: number[]) => unknown
  InferenceSession: { create(model: string): Promise<OrtSession> }
}

let injectedBackend: EmbedBackend | null = null
let backend: EmbedBackend | null = null
let loadPromise: Promise<EmbedBackend | null> | null = null
let loadFailed = false
// Test seams for exercising the real model-load path without a model/ort.
let injectedOrt: OrtModule | null = null
let assetDirResolver: (() => string | undefined) | null = null

/** Inject a deterministic backend (tests) — bypasses the real model load.
 *  Resolved lazily via getBackend on first use. */
export function _setBackendForTests(fn: EmbedBackend | null): void {
  injectedBackend = fn
  backend = null
  loadPromise = null
  loadFailed = false
}

/** Inject a fake onnxruntime-web module + asset-dir resolver so the real load
 *  path can be exercised in CI without a real model or native binary. */
export function _setOrtForTests(ort: unknown, assetDirFn?: (() => string | undefined) | null): void {
  injectedOrt = (ort as OrtModule | null) ?? null
  assetDirResolver = assetDirFn ?? null
}

/** Reset all module state between tests. */
export function _resetEmbedderForTests(): void {
  injectedBackend = null
  backend = null
  loadPromise = null
  loadFailed = false
  injectedOrt = null
  assetDirResolver = null
  resetWorker()
}

/** True once a backend has been loaded/injected and is usable. */
export function isEmbedderReady(): boolean {
  return backend !== null
}

async function getBackend(): Promise<EmbedBackend | null> {
  if (backend) return backend
  if (injectedBackend) {
    backend = injectedBackend
    return backend
  }
  if (loadFailed) return null
  if (!loadPromise) loadPromise = loadDefaultBackend()
  return loadPromise
}

function markFailed(): null {
  loadFailed = true
  loadPromise = null
  return null
}

// Locate the bundled model assets (packaged), falling back to the
// transformers.js download cache in dev. Returns a dir containing
// tokenizer.json or undefined.
function resolveAssetDir(): string | undefined {
  const candidates: string[] = []
  if (process.resourcesPath) candidates.push(path.join(process.resourcesPath, 'models', MODEL_DIR_NAME))
  // The repo-relative bundling source (scripts/download-embedding-model.sh
  // target). Lets the REAL backend load without a packaged app — in dev and,
  // crucially, in CI's package-verify job where the model is downloaded here.
  candidates.push(path.join(process.cwd(), 'resources', 'models', MODEL_DIR_NAME))
  // transformers.js dev download cache (present on machines that ran model prep).
  candidates.push(
    path.join(process.cwd(), 'node_modules', '@huggingface', 'transformers', '.cache', 'Xenova', MODEL_DIR_NAME),
  )
  for (const c of candidates) {
    try {
      if (fs.existsSync(path.join(c, 'tokenizer.json'))) return c
    } catch {
      /* ignore */
    }
  }
  return undefined
}

function resolveOnnxModel(dir: string): string | undefined {
  for (const c of [path.join(dir, ONNX_MODEL_FILE), path.join(dir, 'onnx', ONNX_MODEL_FILE)]) {
    try {
      if (fs.existsSync(c)) return c
    } catch {
      /* ignore */
    }
  }
  return undefined
}

/**
 * Where the embedding model sits, for the Lumopolis export (it copies the model into a smart Ask page): the folder
 * holding tokenizer.json and tokenizer_config.json, and the ONNX model file. Undefined when either is missing. Uses
 * the same resolvers, test override included, as the embedder itself, so the export and Ask find one model.
 */
export function resolveEmbedderAssets(): { dir: string; model: string } | undefined {
  const dir = (assetDirResolver ?? resolveAssetDir)()
  if (!dir) return undefined
  const model = resolveOnnxModel(dir)
  return model ? { dir, model } : undefined
}

function meanPoolNormalize(
  hidden: Float32Array,
  mask: number[][],
  B: number,
  S: number,
  H: number,
): number[][] {
  const out: number[][] = []
  for (let b = 0; b < B; b++) {
    const v = new Float64Array(H)
    let cnt = 0
    for (let s = 0; s < S; s++) {
      if (!mask[b][s]) continue
      cnt++
      const base = (b * S + s) * H
      for (let h = 0; h < H; h++) v[h] += hidden[base + h]
    }
    let norm = 0
    for (let h = 0; h < H; h++) {
      v[h] /= cnt || 1
      norm += v[h] * v[h]
    }
    norm = Math.sqrt(norm) || 1
    const row = new Array<number>(H)
    for (let h = 0; h < H; h++) row[h] = v[h] / norm
    out.push(row)
  }
  return out
}

/** OF25-DIAG (never lands): timed wrapper. */
function loadDefaultBackend(...a: Parameters<typeof loadDefaultBackend__of25>): ReturnType<typeof loadDefaultBackend__of25> { return of25Wrap('loadDefaultBackend', () => loadDefaultBackend__of25(...a)) }
async function loadDefaultBackend__of25(): Promise<EmbedBackend | null> {
  try {
    const dir = (assetDirResolver ?? resolveAssetDir)()
    if (!dir) return markFailed()
    const modelPath = resolveOnnxModel(dir)
    if (!modelPath) return markFailed()

    const tokJson = JSON.parse(fs.readFileSync(path.join(dir, 'tokenizer.json'), 'utf8'))
    const tokCfg = JSON.parse(fs.readFileSync(path.join(dir, 'tokenizer_config.json'), 'utf8'))
    const tokenizer = BertTokenizer.fromJSON(tokJson, tokCfg)

    const ort: OrtModule = injectedOrt ?? (await import(/* @vite-ignore */ ORT_WEB_MODULE))
    if (ort.env?.wasm) ort.env.wasm.numThreads = 1 // no extra worker spawn from main
    const session = await of25Wrap('ort:sessionCreate', () => ort.InferenceSession.create(modelPath))
    const wantTypeIds = session.inputNames.includes('token_type_ids')

    const fn: EmbedBackend = async (texts) => {
      const enc = tokenizer.encodeBatch(texts)
      const B = enc.inputIds.length
      const S = B > 0 ? enc.inputIds[0].length : 0
      const ids = BigInt64Array.from(enc.inputIds.flat(), (x) => BigInt(x))
      const attn = BigInt64Array.from(enc.attentionMask.flat(), (x) => BigInt(x))
      const feeds: Record<string, unknown> = {
        input_ids: new ort.Tensor('int64', ids, [B, S]),
        attention_mask: new ort.Tensor('int64', attn, [B, S]),
      }
      if (wantTypeIds) feeds.token_type_ids = new ort.Tensor('int64', new BigInt64Array(B * S), [B, S])
      const result = await of25Wrap('ort:run', () => session.run(feeds))
      const hidden = result.last_hidden_state ?? result[session.outputNames[0]]
      const H = hidden.dims[hidden.dims.length - 1]
      return meanPoolNormalize(hidden.data as Float32Array, enc.attentionMask, B, S, H)
    }
    backend = fn
    // F29: verify the model's real output dimension matches EMBED_DIM before trusting it.
    // A wrong bundled model (e.g. bge-base at 768) would otherwise be accepted, fail the
    // packed-store's ===EMBED_DIM check, and silently collapse recall onto the slow path.
    // Treat a mismatch as a hard load failure (keyword-only) rather than a corrupt index.
    const probe = await fn(['dimension contract check'])
    if (!probe[0] || probe[0].length !== EMBED_DIM) { backend = null; return markFailed() }
    return fn
  } catch {
    // Load failure degrades to keyword-only search. Once the model is bundled
    // a failure here is worth surfacing; for now we stay silent so a missing
    // dev model doesn't spam telemetry.
    return markFailed()
  }
}

/** Embed a single text. Returns null on empty input or any backend failure. */
export async function embedText(text: string, opts?: EmbedOptions): Promise<number[] | null> {
  if (!text || !text.trim()) return null
  const out = await embedBatch([text], opts)
  return out[0] ?? null
}

// BB11: optional off-main-thread embedding. A worker_thread keeps the ORT session warm
// and embeds ONE text per message, so per-chunk forward passes during background ingest
// don't stall the Electron main thread. The transport is INJECTABLE (vitest exercises the
// spawn/timeout/fallback orchestration without a real worker); when no spawner is set the
// in-process path runs unchanged. Any spawn/timeout/failure disables the worker and falls
// back to in-process, then keyword.
export interface WorkerTransport {
  embed: (text: string) => Promise<number[] | null>
  dispose?: () => void
}
let workerTransport: WorkerTransport | null = null
let workerTried = false
let workerSpawner: (() => WorkerTransport | null) | null = null
let workerBackgroundOnly = false
/** The bound on an embed someone waits on (main's plain worker), its wait for the worker and its run together, and on any one run. */
const WORKER_TIMEOUT_MS = 10_000
/** How long a background embed may take on the worker before the worker is given up. A busy machine was measured at up to
 *  25 s for one ingest passage (a Windows runner drawing the map in software), and nothing waits on a background embed, so
 *  the 10 s bound would drop the worker (and put every later passage back on the calling thread) for no gain. */
export const BACKGROUND_WORKER_TIMEOUT_MS = 60_000
/** How long a worker that failed (timed out, or crashed) rests before the next embed starts a new one (the calling thread embeds meanwhile). */
export const WORKER_RETRY_MS = 5 * 60_000
/** Failures in a row (timeouts, or null answers from a worker that crashed or exited), with no answer between them, after
 *  which the worker is retired for the session. */
export const WORKER_MAX_TIMEOUTS = 3
/** Failures since a worker last answered. */
let workerTimeouts = 0
/** When a rested worker may be started again; 0 when none is resting. */
let workerRetryAt = 0
/** The embed the worker is on: the next waits for it, so each one's give-up clock starts when the worker starts it, not
 *  while it waits behind other passages (RESP review M-1: three ingest passes at once queued a passage past 60 s). */
let workerTurn: Promise<void> = Promise.resolve()

/** Set the worker spawner (the app wires this to a real worker_thread; tests inject a mock). With `backgroundOnly`, only the
 *  embeds run inside runAsBackgroundEmbeds go to the worker; the rest stay on the calling thread (the memory host: see there). */
export function setWorkerSpawner(fn: (() => WorkerTransport | null) | null, opts: { backgroundOnly?: boolean } = {}): void {
  workerSpawner = fn
  workerTransport = null
  workerTried = false
  workerBackgroundOnly = opts.backgroundOnly === true
  workerTimeouts = 0
  workerRetryAt = 0
  workerTurn = Promise.resolve() // an embed still out on the old worker falls out through `workerTransport !== w`
}

const backgroundEmbeds = new AsyncLocalStorage<true>()

/** Runs `fn` with every embed it starts (across its awaits) marked as background work: bulk ingest, the notes pass. Under a
 *  backgroundOnly spawner those embeds run on the worker, so the calling thread stays free for the calls someone waits on. */
export function runAsBackgroundEmbeds<T>(fn: () => Promise<T>): Promise<T> {
  return backgroundEmbeds.run(true, fn)
}

/** Whether the code running now is inside runAsBackgroundEmbeds. */
export function inBackgroundEmbeds(): boolean {
  return backgroundEmbeds.getStore() === true
}

/** OF-25: the quiet period (ms) a deferrable embed needs, for the code running inside runAsDeferrableEmbeds. */
const deferrableEmbeds = new AsyncLocalStorage<number>()

/** OF-25: a deferrable embed did not run, or was stopped, because someone typed. Nothing failed: the caller queues it again. */
export class EmbedDeferred extends Error {
  constructor() {
    super('embed deferred: someone is typing')
    this.name = 'EmbedDeferred'
  }
}

/** OF-25: runs `fn` with its embeds marked as background work that gives way to typing (swarmMemory's queued embeds of
 *  background-lane writes). Such an embed is not posted unless nobody has typed for `quietMs`; a typing pulse while it runs
 *  on the worker terminates the worker (deferBackgroundEmbeds); either way embedBatch throws EmbedDeferred instead of
 *  answering on the calling thread. A stop is not a failure of the worker: it is neither rested nor counted. */
export function runAsDeferrableEmbeds<T>(quietMs: number, fn: () => Promise<T>): Promise<T> {
  return backgroundEmbeds.run(true, () => deferrableEmbeds.run(quietMs, fn))
}

/** The worker running an embed a typing pulse stops, if any: a deferrable embed, or any background embed on a worker that
 *  has not answered yet (its model is still loading). */
let killableInFlight: WorkerTransport | null = null
/** Workers that have answered an embed: their model is loaded. */
let warmWorkers = new WeakSet<WorkerTransport>()
/** Workers terminated for typing: an embed that was on one, or waiting for one, is deferred, not failed. */
let killedForTyping = new WeakSet<WorkerTransport>()

/** OF-25: someone typed. If a deferrable embed is running on the worker (its model load included, on a new worker), or a
 *  background embed is waiting on a new worker's model load, the worker is terminated at once: a deferrable embed answers
 *  EmbedDeferred, a plain one waits for the next worker. No new worker starts until nobody has typed for QUIET_MS
 *  (ensureWorker). Returns whether it stopped one. Anything else on the worker is left alone. */
export function deferBackgroundEmbeds(): boolean {
  const w = killableInFlight
  if (w === null || workerTransport !== w) return false
  killableInFlight = null
  killedForTyping.add(w)
  workerTransport = null
  workerTried = false
  try { w.dispose?.() } catch { /* already gone */ }
  return true
}

function resetWorker(): void {
  try { workerTransport?.dispose?.() } catch { /* ignore */ }
  workerTransport = null
  workerTried = false
  workerSpawner = null
  workerBackgroundOnly = false
  workerTimeouts = 0
  workerRetryAt = 0
  workerTurn = Promise.resolve()
  killableInFlight = null
  warmWorkers = new WeakSet<WorkerTransport>()
  killedForTyping = new WeakSet<WorkerTransport>()
}

/** OF25-DIAG (never lands): timed wrapper. */
function ensureWorker(...a: Parameters<typeof ensureWorker__of25>): ReturnType<typeof ensureWorker__of25> { return of25Wrap('ensureWorker', () => ensureWorker__of25(...a)) }
async function ensureWorker__of25(): Promise<WorkerTransport | null> {
  for (;;) {
    if (workerRetryAt > 0 && Date.now() >= workerRetryAt) { workerRetryAt = 0; workerTried = false } // rested: start a new one
    if (workerTried) return workerTransport
    // OF-25: starting a worker, and the model load its first embed runs, are background work. For a background embed they
    // start only once nobody has typed for QUIET_MS, with no cap: a model load is not a short slice that may go ahead
    // anyway. A deferrable embed is deferred instead (its queue waits); a plain one waits here, then looks again, as another
    // embed may have started the worker meanwhile. An embed someone waits on starts it at once, as before.
    if (!inBackgroundEmbeds() || msSinceTyping() >= QUIET_MS) break
    if (deferrableEmbeds.getStore() !== undefined) { of25Span('worker:spawnDeferred', of25Now(), of25Now()); throw new EmbedDeferred() }
    const gateAt = of25Now() // OF25-REPROOF2 (never lands): how long a spawn waited at the gate
    await whenTypingQuiet()
    of25Span('worker:spawnGate', gateAt, of25Now())
  }
  workerTried = true
  const spawnAt = of25Now() // OF25-REPROOF2 (never lands): every worker start, kept whatever its length
  try { workerTransport = workerSpawner ? workerSpawner() : null } catch { workerTransport = null }
  of25Span('worker:spawn', spawnAt, of25Now())
  return workerTransport
}

const WORKER_MISS = { ok: false, vec: null } as const
/** OF-25: the worker was terminated for typing (deferBackgroundEmbeds), or a deferrable embed's quiet period was broken. */
const WORKER_DEFERRED = { ok: false, vec: null, deferred: true } as const
type WorkerAnswer = { ok: boolean; vec: number[] | null; deferred?: boolean }

/** `p`, or `fallback` once `ms` have passed. */
async function within<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([p, new Promise<T>((r) => { timer = setTimeout(() => r(fallback), Math.max(0, ms)) })])
  } finally {
    clearTimeout(timer)
  }
}

/** Embed one (already-prepared) text via the worker. `ok=false` means the worker is unavailable or failed, or the caller's
 *  deadline passed, and the caller must fall back to in-process. Embeds go to the worker one at a time (`workerTurn`), so a
 *  run's `timeoutMs` counts from when the worker starts it. A background embed (`deadline` null) waits its turn however long,
 *  as each one ahead has its own bound. One someone waits on (main's plain worker: an Ask's query) is answered in process at
 *  its `deadline`, which covers its wait and its run together (RESP fix-1 F-3); a run it gave up on stays on the worker's
 *  turn until the worker answers or its own bound passes, so the next embed's clock still starts when the worker is free.
 *  Once the deadline has passed, before the turn or when it comes, the text is not posted at all: its caller is answered in
 *  process, and nobody would read the worker's answer (RESP fix-2 R2-1). */
async function tryWorkerEmbed(w: WorkerTransport, text: string, timeoutMs: number, deadline: number | null): Promise<WorkerAnswer> {
  if (deadline !== null && Date.now() >= deadline) return WORKER_MISS
  const before = workerTurn
  let done!: () => void
  workerTurn = new Promise<void>((r) => { done = r })
  const myTurn = before.then(() => true)
  if (!(await (deadline === null ? myTurn : within(myTurn, deadline - Date.now(), false)))) {
    void before.then(done) // the next embed's turn still comes after the one ahead
    return WORKER_MISS
  }
  if (deadline !== null && Date.now() >= deadline) { done(); return WORKER_MISS } // the turn came at the deadline
  const run = runOnWorker(w, text, timeoutMs).finally(done)
  return deadline === null ? run : within(run, deadline - Date.now(), WORKER_MISS)
}

/** One embed on the worker, bounded by `timeoutMs`. A timeout, a throw, or a null answer (embedWorker's failAll answers the
 *  embed in flight with null when the thread errors or exits) is a failure of the worker: it is given up at once, so nothing
 *  more is posted to a dead thread, and rested (RESP fix-1 F-1). */
async function runOnWorker(w: WorkerTransport, text: string, timeoutMs: number): Promise<WorkerAnswer> {
  if (workerTransport !== w) return killedForTyping.has(w) ? WORKER_DEFERRED : WORKER_MISS // given up while this one waited: in process
  const quietMs = deferrableEmbeds.getStore()
  if (quietMs !== undefined && msSinceTyping() < quietMs) return WORKER_DEFERRED // typed while it waited its turn: not posted
  if (quietMs !== undefined || (inBackgroundEmbeds() && !warmWorkers.has(w))) killableInFlight = w
  const cold = !warmWorkers.has(w) // OF25-REPROOF2 (never lands): a cold worker's first answer spans its model load
  const postAt = of25Now()
  let timer: ReturnType<typeof setTimeout> | undefined
  let vec: number[] | null = null
  try {
    vec = await Promise.race([
      w.embed(text),
      new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error('worker timeout')), timeoutMs) }),
    ])
  } catch {
    vec = null
  } finally {
    clearTimeout(timer)
    if (killableInFlight === w) killableInFlight = null
  }
  if (cold) of25Span(vec !== null ? 'worker:modelLoad' : 'worker:modelLoadStopped', postAt, of25Now())
  if (vec !== null) { warmWorkers.add(w); workerTimeouts = 0; return { ok: true, vec } }
  if (killedForTyping.has(w)) return WORKER_DEFERRED // stopped for typing: not a failure, not counted
  failWorker(w)
  // F9: a null is a MISS, not a success: embedBatch falls through to the in-process backend instead of returning a null
  // vector (which swarmMemory would read as "embedder dead", the whole session keyword-only).
  return WORKER_MISS
}

/** Give up a worker that failed: dispose it and rest it, so the next embed after WORKER_RETRY_MS starts a new one; retired for
 *  the session after WORKER_MAX_TIMEOUTS failures in a row. A worker already replaced (a new spawner) is only disposed. */
function failWorker(w: WorkerTransport): void {
  try { w.dispose?.() } catch { /* ignore */ }
  if (workerTransport !== w) return
  workerTransport = null
  if (++workerTimeouts < WORKER_MAX_TIMEOUTS) workerRetryAt = Date.now() + WORKER_RETRY_MS
  else {
    workerRetryAt = 0
    console.warn(`[termpolis][embed] embedding worker given up after ${workerTimeouts} failures in a row: embeds run on the calling thread`)
  }
}

/**
 * BB12: length-bucket texts into sub-batches bounded by total ESTIMATED tokens
 * (~chars/4) and a hard count cap, so one backend run can't become a multi-hundred-
 * ms main-thread freeze on a batch of near-max chunks, while the many tiny tail
 * chunks still batch efficiently. Sorts by length first (homogeneous buckets); an
 * oversized chunk gets its own bucket (the model windows it). Pure — returns arrays
 * of indices into `texts` so the caller reassembles results in original order.
 */
export function bucketByTokens(texts: string[], maxTokens = 1024, maxCount = 16): number[][] {
  const order = texts
    .map((t, i) => ({ i, n: Math.ceil((t?.length ?? 0) / 4) }))
    .sort((a, b) => a.n - b.n)
  const buckets: number[][] = []
  let cur: number[] = []
  let curTokens = 0
  for (const { i, n } of order) {
    if (cur.length > 0 && (curTokens + n > maxTokens || cur.length >= maxCount)) {
      buckets.push(cur); cur = []; curTokens = 0
    }
    cur.push(i)
    curTokens += n
  }
  if (cur.length > 0) buckets.push(cur)
  return buckets
}

// One-time diagnostic (dev/live only, silent under test): announce whether embedding
// runs on the off-main worker_thread or fell back to the in-process (main-thread) path,
// so a run can confirm the typing-lag fix is actually engaged. console is already used
// across src/main.
let workerStatusLogged = false
function noteWorkerStatus(usedWorker: boolean): void {
  if (workerStatusLogged) return
  workerStatusLogged = true
  if (process.env.NODE_ENV === 'test') return
  try {
    console.log(
      usedWorker
        ? '[termpolis][embed] worker_thread active — embedding OFF the main thread'
        : '[termpolis][embed] in-process fallback — embedding on the MAIN thread',
    )
  } catch { /* ignore */ }
}

/**
 * Embed many texts at once (efficient for indexing). Returns one slot per
 * input in order; failed/missing rows are null. Runs are token-bucketed (BB12).
 */
export async function embedBatch(texts: string[], opts?: EmbedOptions): Promise<(number[] | null)[]> {
  if (!Array.isArray(texts) || texts.length === 0) return []
  const prepared = opts?.isQuery ? texts.map((t) => BGE_QUERY_PREFIX + t) : texts
  // BB11: try the off-thread worker first (single-text protocol). If it embeds every
  // text we're done; any miss disables it for this call and we use the in-process path.
  // A backgroundOnly worker (the memory host) takes only the background embeds.
  // A blank text is never sent to the worker: it answers null for one, which would read as a crash. Its slot is null, as
  // the worker and embedText give a blank, and the rest of the batch still goes to the worker (RESP fix-2 R2-2). A batch of
  // blanks only stays here, as before.
  const background = inBackgroundEmbeds()
  // OF-25: a deferrable embed never runs while someone types, and never falls back to this thread for that reason.
  const quietMs = deferrableEmbeds.getStore()
  const typedWithin = (): boolean => quietMs !== undefined && msSinceTyping() < quietMs
  if (typedWithin()) throw new EmbedDeferred()
  const isBlank = (p: unknown): boolean => typeof p !== 'string' || !p.trim()
  let worker = !prepared.every(isBlank) && (!workerBackgroundOnly || background) ? await ensureWorker() : null
  if (worker) {
    const out: (number[] | null)[] = []
    let ok = true
    const timeoutMs = background ? BACKGROUND_WORKER_TIMEOUT_MS : WORKER_TIMEOUT_MS
    const deadline = background ? null : Date.now() + WORKER_TIMEOUT_MS // one bound for the whole call
    for (const p of prepared) {
      if (isBlank(p)) { out.push(null); continue }
      let r = await tryWorkerEmbed(worker, p, timeoutMs, deadline)
      if (r.deferred) {
        if (quietMs !== undefined) throw new EmbedDeferred()
        // A plain background embed stopped for typing, or that waited behind one, goes to the next worker, not to this thread;
        // the next worker starts once nobody has typed for QUIET_MS (ensureWorker).
        const next = await ensureWorker()
        if (next) { worker = next; r = await tryWorkerEmbed(next, p, timeoutMs, deadline) }
      }
      if (!r.ok) { ok = false; break }
      out.push(r.vec)
    }
    if (ok) { noteWorkerStatus(true); return out }
  }
  if (typedWithin()) throw new EmbedDeferred()
  noteWorkerStatus(false)
  const be = await getBackend()
  if (!be) return texts.map(() => null)
  const out: (number[] | null)[] = new Array(texts.length).fill(null)
  for (const bucket of bucketByTokens(prepared)) {
    try {
      const vecs = await be(bucket.map((i) => prepared[i]))
      for (let j = 0; j < bucket.length; j++) {
        const v = vecs?.[j]
        out[bucket[j]] = Array.isArray(v) ? v : null
      }
    } catch { /* leave this bucket's slots null */ }
  }
  return out
}
