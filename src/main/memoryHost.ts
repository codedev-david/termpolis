// v1.26 — the memory brain, hosted OUT of the Electron main process.
//
// WHY: initSwarmMemory() blocks for ~4,276 ms at launch on a real 475 MB / 90,817-entry store
// (rebuildVectorIndex alone is an 18.8 s pathological case — see the freeze diagnosis), and every
// search/write after that competes with the thread that echoes PTY keystrokes and paints the window.
// Moving the store into a `utilityProcess` (VS Code's model) makes that cost ZERO on the main thread.
//
// This file is the CHILD half: it owns the store and serves RPC over `process.parentPort`. The MAIN
// half is memoryClient.ts, which proxies the same API and is what src/main/index.ts talks to.
//
// Shape is deliberately the same as the embedding worker (embedWorker.ts + localEmbedder.ts): the
// integration edge (a real forked process) lives here, and the testable orchestration — spawn,
// timeout, crash, fallback — lives in the client behind an injectable transport.
//
// ── Two constraints the child cannot wish away ────────────────────────────────────────────────────
//
// 1. NO safeStorage. `require('electron')` resolves in a utilityProcess but exposes no `safeStorage`
//    (DPAPI / Keychain / libsecret are main-process-only). So the child cannot unwrap the at-rest AES
//    key, and it cannot wrap a new one. Main does both and injects the unwrapped key (`encKeyB64`).
//
// 2. NO scrubber. `setMemoryScrubber(fn)` installs a CALLBACK, and a function cannot cross IPC. A
//    naive port would silently drop it and start persisting unscrubbed secrets — so the scrub runs
//    in MAIN, on the client side, BEFORE content is sent here (see memoryClient.memoryWrite). The
//    secret therefore never enters this process at all, which is strictly better than today. Nothing
//    in this file installs a scrubber, and nothing in it should: content arriving here is already
//    scrubbed, and swarmMemory's own scrubContent() is a byte-for-byte no-op with none installed.

import {
  initSwarmMemory,
  adoptEncryptionKey,
  startNewMemoryKey,
  type KeyFileProblem,
  memoryWrite, memorySearch, memoryRelated, memoryLink, memoryGraphQuery, memoryFeedback,
  memoryListLong, memoryCount, memoryClear, memoryHasHash, memoryStats, memoryDashboardStats,
  memoryGraphSample, memoryRecentActivity, embeddingsReady, memorySourceById, memoryNoteById, memoryDelete,
  consolidationCandidates, consolidationSimOf,
  memoryPatchProjects, memoryLessons, memoryPruneCodePath, warmProbeEmbeddings, compactSelfShard,
  weaveCandidates, weaveNeighbours, backfillCodeRefs, symbolHistory, memoryArchive, searchArchive,
  memoryForget, memoryBackfillVectors, memoryScrubStats, setDeferredEmbeds, deferredEmbedStats,
  getSyncStatus, setSyncDir, reloadMemoryFromSync, setSyncPassphrase, disableSyncEncryption,
  enableLocalEncryption, disableEncryption,
  persistMemoryIndex, vectorRamStats, setVectorQuantization,
  exportMemorySnapshot, importMemorySnapshot, memorySupersedePass, memoryReleaseSupersedes, memoryActivity,
} from './swarmMemory'
// The graph is part of the brain, not a main-thread sidecar: initMemoryGraph() is called by
// initSwarmMemory(), which runs HERE. v1.26.0 ported the store and left these four behind in main,
// where they read an adjacency Map that nothing ever fills — see noGhostBrainState.test.ts.
import { graphStats, graphRelationStats, graphCreatorStats, edgeKeysIncident, exportGraphEdges, importGraphEdges } from './memoryGraph'
import { setSafeStorage } from './secureKeyStore'
import { lowerHostPriority, lowerHostThreads, setLanePriority } from './hostPriority'
import { createHostLane, abortError, LANE_LINGER_MS, type HostLaneName } from './hostLane'
import type { WeaveNeighbour } from './mnemeWeave'
// v1.56.0: the per-message model router's classifier runs beside the embedder it uses.
import { routerClassify, routerLearn, routerWarm } from './routerModel'
// v1.63: search reranking — the cross-encoder runs on a worker_thread this process spawns (rerankWorker.ts).
import { setRerankEnabled, prewarmRerank, setRerankWorkerSpawner, rerankEnabled, getRerankBatchScorer } from './crossEncoderRerank'
import { createRerankWorkerTransport } from './rerankWorker'
import { setWorkerSpawner, runAsBackgroundEmbeds, deferBackgroundEmbeds } from './localEmbedder'
import { noteTyping } from './typingQuiet'
import { createWorkerTransport } from './embedWorker'
import { offMainFiles } from './offMainFiles'
import { of25Wrap, of25Now, of25Stamps, of32Open, of25Span } from './of25Stamp'
import { of25ReadTasks, of25SelfTid } from './of25Tasks'

// ── Wire protocol ────────────────────────────────────────────────────────────────────────────────
// Discriminated on `kind` rather than "the first message is init, the rest are calls" — an ordering
// convention is exactly the kind of thing that breaks silently under a respawn race.

export interface SerializedError {
  message: string
  name: string
  stack?: string
}

export interface HostInitMsg {
  kind: 'init'
  userDataPath: string
  syncDir: string | null
  /** The user's persisted int8-quantization choice. Must be applied BEFORE the store is built: the
   *  packed vector array is allocated inside initSwarmMemory, so the mode has to be known by then.
   *  Setting it afterwards is not merely untidy — setVectorQuantization() rebuilds the packed store
   *  in the new mode, so the child would build the whole 90k-entry vector store TWICE on every launch. */
  quantize?: boolean
  /** Re-read each search's top hits with the cross-encoder (MemorySettings.rerankSearch). Absent => off, so a
   *  sender that never says (the unit suite, an older main) keeps the first-stage order and loads no model. */
  rerank?: boolean
  /** The already-unwrapped 32-byte AES key, base64. Main owns safeStorage; the child never does. */
  encKeyB64: string | null
  /** True when main MINTED this key on this launch (the store had none). The store on disk is then
   *  still PLAINTEXT and needs the one-time ciphertext rewrite that maybeAutoEncrypt() would have
   *  done. False for an existing key — rewriting a 475 MB shard on every boot is not free. */
  encKeyMinted?: boolean
  /** Retired keys main could still unwrap, base64: the read ring. Lines under them stay readable. */
  readKeysB64: string[]
  /** Why the key FILE couldn't be used, when it couldn't. The store then comes up LOCKED. */
  keyProblem: KeyFileProblem | null
  /** Whether MAIN has a working OS keychain. The child mirrors that answer rather than guessing, so
   *  its at-rest behaviour is identical to main's on the same machine (see installKeychainGuard). */
  osEncryptionAvailable?: boolean
}
export interface HostCallMsg {
  kind: 'call'
  id: number
  fn: string
  args: unknown[]
  /** WPA: 'interactive' for a call a person is waiting on (the Ask primer, an agent's memory_search); anything else is background. */
  lane?: HostLaneName
}
/** WPA: the caller gave up on call `id` (cancelled, or its timeout ran out). A read stops at its next await point, or is
 *  dropped if it has not started; a write is never cancelled. No reply: the caller already settled. */
export interface HostCancelMsg {
  kind: 'cancel'
  id: number
}
/** OF-1b: the app is quitting. Finish every call already here and every write they put on this process's thread pool
 *  (offMainFiles: the audit and correction lines), then answer 'drained'; main kills the host only after that answer, or
 *  once its bound (memoryClient MEMORY_HOST_DRAIN_MS) runs out. Main sends no call after this. */
export interface HostDrainMsg {
  kind: 'drain'
}
/** OF-25: someone typed in a terminal (main sends this at most 4 times a second). A queued background embed running now
 *  is stopped and queued again, and the next one waits for 500 ms without a key. No reply. */
export interface HostTypingMsg {
  kind: 'typing'
}
export type HostRequest = HostInitMsg | HostCallMsg | HostCancelMsg | HostDrainMsg | HostTypingMsg

export interface HostReadyMsg { kind: 'ready'; pid: number; entries: number }
export interface HostInitErrorMsg { kind: 'init-error'; error: SerializedError }
export interface HostOkMsg { kind: 'result'; id: number; ok: true; result: unknown }
export interface HostErrMsg { kind: 'result'; id: number; ok: false; error: SerializedError }
export interface HostDrainedMsg { kind: 'drained' }
export type HostResponse = HostReadyMsg | HostInitErrorMsg | HostOkMsg | HostErrMsg | HostDrainedMsg

/** Errors do not survive structured clone — an Error posted as-is arrives as `{}`. Flatten it, or a
 *  failed RPC reaches the client as a mystery and the caller sees "memory is empty" instead of why. */
export function serializeError(err: unknown): SerializedError {
  if (err instanceof Error) {
    return { message: err.message || String(err), name: err.name || 'Error', stack: err.stack }
  }
  return { message: typeof err === 'string' ? err : JSON.stringify(err) ?? 'unknown error', name: 'Error' }
}

// ── The dispatch whitelist ───────────────────────────────────────────────────────────────────────
// An EXPLICIT map, never `swarmMemory[msg.fn]`. A dynamic lookup on a name from the wire would let
// any message reach any export — including the test seams (_resetForTests, _setEmbedFnForTests) and
// module internals. The map is also the contract: if a name is not here, step 2 cannot call it, and
// it fails loudly at the seam instead of silently resolving `undefined`.
//
// `(...args: never[])` keeps this `any`-free: parameters are contravariant, so every concrete
// signature below is assignable to it, and the cast happens once at the call site.
type HostHandler = (...args: never[]) => unknown

// consolidationSimOf() returns a CLOSURE over the packed vector store. A function cannot cross a
// process boundary, and proxying it per-pair would be ~20,000 round trips per consolidation pass.
// So the pairwise matrix is computed HERE in one shot, over exactly the candidate set the caller is
// about to consolidate, and shipped as DATA. The client rebuilds an identical closure over it.
// Bonus: the O(n² · 384) cosine loop leaves the main thread along with everything else.
const MAX_SIM_CANDIDATES = 1000 // bounds the payload: n² floats. 200 (the real caller) => 40k.

export function consolidationSimMatrix(limit: number): { ids: string[]; sim: number[] } {
  const n0 = Math.max(0, Math.min(Math.floor(limit) || 0, MAX_SIM_CANDIDATES))
  const cands = consolidationCandidates(n0)
  const simOf = consolidationSimOf()
  const n = cands.length
  const sim = new Array<number>(n * n).fill(0)
  for (let i = 0; i < n; i++) {
    // The diagonal is computed, not assumed to be 1 — in-process, simOf(a, a) is 0 when the entry
    // has no vector (embedder off / model absent). Preserve that exactly.
    sim[i * n + i] = simOf(cands[i], cands[i])
    for (let j = i + 1; j < n; j++) {
      const s = simOf(cands[i], cands[j])
      sim[i * n + j] = s
      sim[j * n + i] = s // symmetric — cosine is
    }
  }
  return { ids: cands.map((c) => c.id), sim }
}

/** Bounds the id-set matrix the same way MAX_SIM_CANDIDATES bounds the consolidation one. The real
 *  caller (memory_pool) asks for 200 → 40k floats; anything past this is a caller bug, and
 *  truncating is better than shipping a payload that stalls the host. */
export const MAX_SIM_IDS = 400

/**
 * Pairwise similarity over an ARBITRARY id set, row-major, `ids.length²` long.
 *
 * consolidationSimMatrix answers "how alike are the entries consolidation is looking at" — the set
 * is chosen by the host. This answers "how alike are THESE entries", where the caller chose them.
 * memory_pool needs the second: it has just read the lesson rows and wants to group the ones that
 * mean the same thing, which shared words alone cannot see.
 *
 * An id with no vector scores 0 against everything INCLUDING itself, and keeps its row — dropping
 * it would shift every later index and silently pool the wrong pair.
 */
export function entrySimMatrix(ids: string[]): number[] {
  const use = ids.slice(0, MAX_SIM_IDS)
  const n = use.length
  if (n === 0) return []
  const simOf = consolidationSimOf()
  const sim = new Array<number>(n * n).fill(0)
  for (let i = 0; i < n; i++) {
    const a = { id: use[i] } as Parameters<typeof simOf>[0]
    // Symmetric: compute the upper triangle and mirror it. The diagonal goes through simOf too,
    // so an id with no vector reads 0 there rather than a fabricated 1.
    for (let j = i; j < n; j++) {
      const v = simOf(a, { id: use[j] } as Parameters<typeof simOf>[1])
      sim[i * n + j] = v
      sim[j * n + i] = v
    }
  }
  return sim
}

// runWeave calls neighbours(id, k) INSIDE its candidate loop — 300 candidates means 300 calls. In
// process that was 300 array lookups; over RPC it is 300 round trips per idle pass. So the whole
// neighbourhood is fetched in ONE call and the caller hands runWeave a sync `(id) => map.get(id)`.
// (An object, not a Map: a Map survives structured clone, but keeping the wire plain-JSON-ish means
// the payload is inspectable in the same way every other handler's is.)
const MAX_NEIGHBOUR_IDS = 1000 // the real caller passes 300; bounds the payload at ids × k

// Each neighbour query is an exact scan of the whole packed store: ~100 ms at 200k memories. The host
// has ONE thread, so 300 of them back to back held every search behind this call for 45-115 s (the
// app log showed memory_primer calls taking exactly that, ending the second the weave finished, and
// agent launches waiting on them). Handing the thread back between queries lets a search or a primer
// that arrives mid-batch run after at most one query. Same queries, same order, same answers.
const WEAVE_YIELD_MS = 20
// WPA: and while a call a person is waiting on is in the interactive lane, the batch waits for it to finish before its next query.
const yieldToQueue = async (): Promise<void> => {
  await new Promise<void>((resolve) => setImmediate(resolve))
  await lane.idle()
}

export async function weaveNeighboursBatch(ids: string[], k: number): Promise<Record<string, WeaveNeighbour[]>> {
  const out: Record<string, WeaveNeighbour[]> = {}
  if (!Array.isArray(ids)) return out
  let slice = Date.now()
  for (const id of ids.slice(0, MAX_NEIGHBOUR_IDS)) {
    if (typeof id !== 'string' || !id) continue
    if (out[id]) continue // a duplicate id would re-run the ANN query for nothing
    if (Date.now() - slice >= WEAVE_YIELD_MS) { await yieldToQueue(); slice = Date.now() }
    // Per-id try/catch: one bad id must not lose the other 299 neighbourhoods. An empty list is
    // exactly what the in-process weaveNeighbours returns for a vector-less memory, so a failure
    // here degrades to "no analogies for this one", never to a wrong edge.
    try { out[id] = weaveNeighbours(id, k) } catch { out[id] = [] }
  }
  return out
}

// Same shape, same reason: conversationIngest/codeIngest ask hasHash() once PER CHUNK, and a real
// history is tens of thousands of chunks per pass. Batched per FILE, that is one round trip per
// file. Returns the subset already stored — the caller rebuilds a Set and answers synchronously.
//
// This one is load-bearing for CORRECTNESS, not just speed: `hasHash` is consumed as a SYNC
// predicate (`if (deps.hasHash(h))`), and a Promise is TRUTHY — so a per-chunk async proxy would
// report every chunk as already-stored and ingestion would silently write NOTHING, forever.
const MAX_HASH_QUERY = 5000

export function memoryKnownHashes(hashes: string[]): string[] {
  if (!Array.isArray(hashes)) return []
  const out: string[] = []
  for (const h of hashes.slice(0, MAX_HASH_QUERY)) {
    if (typeof h === 'string' && h && memoryHasHash(h)) out.push(h)
  }
  return out
}

// GOTCHA: a Buffer does NOT survive structured clone AS a Buffer — it arrives as a plain Uint8Array,
// and `Buffer.isBuffer()` on it is false. So key material crosses the wire as base64, never as a
// Buffer, and is rehydrated here. (Every other handler below takes/returns plain JSON-ish data.)
export function adoptEncryptionKeyB64(b64: string): ReturnType<typeof adoptEncryptionKey> {
  return adoptEncryptionKey(Buffer.from(String(b64 ?? ''), 'base64'))
}

/** The read ring as Buffers. A message from an older sender (or a malformed one) carries none. */
export function readKeysOf(readKeysB64: unknown): Buffer[] {
  return Array.isArray(readKeysB64) ? readKeysB64.map((k) => Buffer.from(String(k), 'base64')) : []
}

/** The "Re-read search results" switch. Only a literal true turns it on; on also starts the model loading (on its
 *  worker, in the forked host) so the next search does not wait for it, except at init: there the app's launch
 *  warm-up loads it once typing is quiet (warmRerank, launchWarmup.ts, OF-25). */
export function setRerankSearch(on: unknown, prewarm = true): boolean {
  const v = on === true
  setRerankEnabled(v)
  if (v && prewarm) prewarmRerank()
  return v
}

/** Load the re-reader's model now, when reranking is on (the launch warm-up's last step, and a respawned host's).
 *  Resolves once it is loaded: true when it can score, false when reranking is off or the model cannot load. */
export async function warmRerank(): Promise<boolean> {
  if (!rerankEnabled()) return false
  return (await getRerankBatchScorer()) !== null
}

/** Same wire rule: the new key and the retired keys that still unwrap cross as base64. */
export function startNewMemoryKeyB64(b64: string, readKeysB64: string[]): ReturnType<typeof startNewMemoryKey> {
  return startNewMemoryKey(Buffer.from(String(b64 ?? ''), 'base64'), readKeysOf(readKeysB64))
}

export const HOST_HANDLERS: Record<string, HostHandler> = {
  // reads
  // memoryList is served by memoryListLong: an 8.3 short folder is spelled out first, as memorySearch does (WPA fix I5).
  memorySearch, memoryRelated, memoryGraphQuery, memoryList: memoryListLong, memoryCount, memoryHasHash,
  memoryStats, memoryDashboardStats, memoryGraphSample, memoryRecentActivity, embeddingsReady,
  memorySourceById, memoryNoteById, memoryLessons, searchArchive, symbolHistory, weaveCandidates, weaveNeighbours,
  consolidationCandidates, vectorRamStats, memoryScrubStats, getSyncStatus, exportMemorySnapshot,
  // the graph — counted in place, so only the tallies cross the wire, never the edge set
  graphStats, graphRelationStats, graphCreatorStats, edgeKeysIncident, exportGraphEdges,
  // writes / mutations
  memoryWrite, memoryLink, memoryFeedback, memoryDelete, memoryArchive, memoryClear,
  memoryPatchProjects, memoryPruneCodePath, memoryForget, backfillCodeRefs, importMemorySnapshot,
  importGraphEdges,
  // maintenance / lifecycle
  warmProbeEmbeddings, compactSelfShard, persistMemoryIndex, reloadMemoryFromSync,
  memoryBackfillVectors, setVectorQuantization, memorySupersedePass, memoryReleaseSupersedes, memoryActivity,
  setRerankSearch, warmRerank,
  // encryption + sync. NOTE: setSyncPassphrase / enableLocalEncryption need safeStorage to PERSIST
  // the key, which this process does not have — memoryClient wraps both and does the keychain half
  // in main. adoptEncryptionKeyB64 is the injection point it calls.
  setSyncDir, setSyncPassphrase, disableSyncEncryption, enableLocalEncryption, disableEncryption,
  adoptEncryptionKeyB64, startNewMemoryKeyB64,
  // composites (not 1:1 swarmMemory exports — see above). Each collapses a per-item RPC that the
  // consumer calls from INSIDE a sync loop into one round trip.
  consolidationSimMatrix, entrySimMatrix, weaveNeighboursBatch, memoryKnownHashes,
  // the per-message model router (routerModel.ts)
  routerClassify, routerLearn, routerWarm,
}

// ── Fail-CLOSED keychain guard ───────────────────────────────────────────────────────────────────
// secureKeyStore.writeSecret() falls back to writing PLAINTEXT when no safeStorage impl is installed:
//
//     if (impl) { fs.writeFileSync(p, OSK_PREFIX + impl.encryptString(s)) }
//     else      { fs.writeFileSync(p, secret) }        // <-- the raw AES key, in the clear
//
// That fallback is sound in main (an impl is always wired there) and a LEAK here. The store no longer
// writes a key through it — maybeAutoEncrypt mints with createSecretExclusive, which refuses plaintext
// — but anything that ever did would drop the key beside the ciphertext. An impl that reports
// available and then THROWS makes every wrap and unwrap here fail CLOSED instead: a mint is refused
// with nothing on disk, and a wrapped key file reads as 'locked', never as absent, so nothing is ever
// minted over it. Keys are main's business; it injects them.
//
// When main has NO keychain we install nothing, mirroring main exactly. The child must not be MORE
// broken than main, and it must not be different.
export function installKeychainGuard(osEncryptionAvailable: boolean): void {
  if (!osEncryptionAvailable) {
    setSafeStorage(null) // mirror main on a keyring-less box: honest plaintext, encrypted:false
    return
  }
  setSafeStorage({
    isEncryptionAvailable: () => true, // must be true, or setSafeStorage() drops the impl -> plaintext fallback
    encryptString: () => { throw new Error('memoryHost: no safeStorage in a utilityProcess — main owns the keychain') },
    decryptString: () => { throw new Error('memoryHost: no safeStorage in a utilityProcess — main owns the keychain') },
  })
}

// ── Request handling ─────────────────────────────────────────────────────────────────────────────

let initialised = false

// WPA: the interactive fast lane (hostLane.ts). A forked host that lowered itself at start-up goes back to normal priority
// while a call a person is waiting on is in the lane, and below normal again when the lane empties. Only a host that lowered
// itself does: main and the unit suite import this module, and must never have their own priority changed by it.
let hostLowered = false
const lane = createHostLane((on) => { if (hostLowered) setLanePriority(on, { host: 'memory' }) }, { lingerMs: LANE_LINGER_MS })

/** WPA: the reads a caller may cancel. Every other call (each write above all) runs to the end once it has started. */
export const CANCELLABLE_READS: ReadonlySet<string> = new Set(['memorySearch', 'memoryList', 'memoryRelated', 'memoryGraphQuery'])

/** WPA Ruling 13 (fix round 2, R-I1): the calls that never queue on the lane. Every other non-interactive call (the sync reload,
 *  compaction, the imports, the supersede, archive and forget passes, Weave and the consolidation reads, the backfills and the
 *  key and encryption calls) waits while an interactive call is in the lane, at most BACKGROUND_MAX_WAIT_MS, so a long
 *  synchronous pass never starts in the middle of a call a person is waiting on, and never starves either. These skip it:
 *  - memoryWrite, memoryLink, memoryFeedback, memoryDelete, memoryReleaseSupersedes, routerLearn: one write each, made for an
 *    agent's tool call, the router or a click, with the caller waiting on it; each is small, and none rereads the store.
 *    Fix round 3 (R2-M1): the bulk writers (transcript, code and notes ingest, consolidation summaries, the agent-activity
 *    auto-ingest, and reflection's lessons and entity stubs since the final minors, R3-M1) send their writes and removals with
 *    `lane: 'background'`, and a call sent so always waits, whatever its name.
 *  - getSyncStatus, memoryCount, memoryHasHash, embeddingsReady: status reads of a few fields. lockAwareBuild reads the lock
 *    beside each primer build, and the search path asks embeddingsReady after each search; holding them would only slow the
 *    call a person is waiting on. */
export const LANE_FREE_CALLS: ReadonlySet<string> = new Set([
  'memoryWrite', 'memoryLink', 'memoryFeedback', 'memoryDelete', 'memoryReleaseSupersedes', 'routerLearn',
  'getSyncStatus', 'memoryCount', 'memoryHasHash', 'embeddingsReady',
])

/** WPA: the arguments a cancellable read is called with: memorySearch takes the signal in its options, and checks it at its
 *  await points. Shared with memoryClient's in-process path, so a cancel reaches the search the same way in both. */
export function argsWithSignal(fn: string, args: unknown[], signal: AbortSignal | undefined): unknown[] {
  if (!signal || fn !== 'memorySearch') return args
  const [opts, ...rest] = args
  return [{ ...((opts && typeof opts === 'object' ? opts : {}) as object), signal }, ...rest]
}

const inflight = new Map<number, AbortController>()
// OF-1b: every call this host is running, so a drain waits for the writes they have yet to queue.
const running = new Set<Promise<HostResponse>>()

/** Calls that warm this thread's embedder, so they embed here whatever lane they come on: the startup warm probe and the
 *  router's seed embeds. Every interactive embed runs on this thread, so a warm-up sent to the worker would leave the model the
 *  first Ask, an agent's search and routerClassify (5 s deadline) use cold, and would report embeddings ready while it never
 *  loaded (RESP review I-1). The worker loads its own copy on the first background embed, which nothing waits on. */
export const ON_THREAD_CALLS: ReadonlySet<string> = new Set(['warmProbeEmbeddings', 'routerWarm'])

/** Whether a call's embeds go to the embedding worker (wired in the host block below) rather than this thread: a call on the
 *  background lane, or a bulk call sent with no lane. One ingest passage takes seconds to embed on a busy machine, and on this
 *  thread it held every call behind it (world-responsive t3). A read sent with no lane (an agent's search) and every
 *  interactive or single call embed here, as before: a query embed takes about 140 ms, and on the worker it would queue behind
 *  the passages. */
export function embedsOffThread(msg: Pick<HostCallMsg, 'fn' | 'lane'>): boolean {
  if (ON_THREAD_CALLS.has(msg.fn)) return false
  if (msg.lane === 'background') return true
  return msg.lane === undefined && !LANE_FREE_CALLS.has(msg.fn) && !CANCELLABLE_READS.has(msg.fn)
}

/** Run one call against the whitelist. Sync and async exports are handled uniformly (`await` on a
 *  non-promise is the value itself), so the client only ever sees Promises. */
export async function handleCall(msg: HostCallMsg): Promise<HostResponse> {
  const handler = HOST_HANDLERS[msg.fn]
  if (typeof handler !== 'function') {
    // Not "return undefined" — an unknown fn is a wiring bug, and a silent undefined would read as
    // "the memory store is empty", which is the failure mode this whole design exists to prevent.
    return { kind: 'result', id: msg.id, ok: false, error: { name: 'Error', message: `memoryHost: unknown fn "${String(msg.fn)}"` } }
  }
  if (!initialised) {
    return { kind: 'result', id: msg.id, ok: false, error: { name: 'Error', message: `memoryHost: not initialised (fn "${String(msg.fn)}")` } }
  }
  const ctl = CANCELLABLE_READS.has(msg.fn) ? new AbortController() : null
  if (ctl) inflight.set(msg.id, ctl)
  let release: (() => void) | null = null
  try {
    // An interactive call enters the lane (and holds the host at normal priority while it runs). A call sent on the background
    // lane (ingest's writes and removals, fix round 3) and every other call but the LANE_FREE_CALLS waits here (an await: the thread stays free) while an interactive one is in the lane, at most
    // BACKGROUND_MAX_WAIT_MS (Ruling 13). Once started, a call finishes; one whose caller has already timed out still lands,
    // and main logs its late outcome by name and fires the change boundary again for a changing call (memoryClient).
    if (msg.lane === 'interactive') release = await lane.enter('interactive')
    else if (msg.lane === 'background' || !LANE_FREE_CALLS.has(msg.fn)) release = await lane.enter('background', ctl?.signal)
    of25.entered.set(msg.id, of25Now())
    if (ctl?.signal.aborted) throw abortError()
    const args = argsWithSignal(msg.fn, Array.isArray(msg.args) ? msg.args : [], ctl?.signal)
    const run = async (): Promise<unknown> => await (handler as (...a: unknown[]) => unknown)(...args)
    const result = embedsOffThread(msg) ? await runAsBackgroundEmbeds(run) : await run()
    return { kind: 'result', id: msg.id, ok: true, result }
  } catch (err) {
    return { kind: 'result', id: msg.id, ok: false, error: serializeError(err) }
  } finally {
    release?.()
    if (ctl) inflight.delete(msg.id)
  }
}

/** WPA: cancel a read in flight, or drop it while it waits for the lane. A write, an unknown id or a finished call: nothing. */
export function handleCancel(msg: HostCancelMsg): void {
  inflight.get(msg.id)?.abort()
}

/** Bring the store up with the key main unwrapped (or minted) for us. */
export function handleInit(msg: HostInitMsg): HostResponse {
  try {
    installKeychainGuard(msg.osEncryptionAvailable !== false)
    // Quantization mode BEFORE the store is built — the packed vector array is allocated inside
    // initSwarmMemory. Setting it after would work, but only by rebuilding the packed store a second
    // time on every launch. Before the store exists this is a pure flag write (userDataDir is unset,
    // so it rebuilds nothing), which is precisely how index.ts sequenced it in-process.
    try { setVectorQuantization(msg.quantize === true) } catch { /* fall back to exact floats */ }
    // A truncated/garbage key makes initSwarmMemory throw (it validates 32 bytes) — which is exactly
    // right: the client then falls back to in-process rather than serving an "empty" store that is
    // really a fully populated ENCRYPTED one we simply cannot read.
    const encKey = msg.encKeyB64 ? Buffer.from(msg.encKeyB64, 'base64') : null
    of25Wrap('init:initSwarmMemory', () => {
    initSwarmMemory(msg.userDataPath, { syncDir: msg.syncDir ?? null, encKey, readKeys: readKeysOf(msg.readKeysB64), keyProblem: msg.keyProblem })
    })
    // Main minted this key on THIS launch, so the shard on disk is still plaintext: initSwarmMemory
    // read it fine (plaintext and ciphertext lines coexist) but maybeAutoEncrypt() early-returned
    // with a key already set, so nothing rewrote it. Do that one-time rewrite now — it is precisely
    // the half of maybeAutoEncrypt() a child process CAN do; the mint + keychain write happened in main.
    //
    // Its failure must not fail the init: the store is up, the new key is in force (new lines are
    // ciphertext) and every old line is still readable plaintext. Failing here would push the whole
    // brain onto the main thread over a rewrite that is safe to skip. A LOCKED store refuses it too —
    // its log isn't the plaintext this was meant for.
    if (encKey && msg.encKeyMinted) {
      of25Wrap('init:adoptEncryptionKey', () => {
      try { adoptEncryptionKey(encKey) } catch { /* a failed rewrite is recorded by the store; see above */ }
      })
    }
    initialised = true
    // After the store is up. The model itself is not loaded here: the app's launch warm-up (or, for a respawn,
    // memoryClient's warmLateHost) calls warmRerank once typing is quiet (OF-25).
    of25Wrap('init:setRerankSearch', () => {
    setRerankSearch(msg.rerank === true, false)
    })
    return { kind: 'ready', pid: process.pid, entries: memoryCount() }
  } catch (err) {
    initialised = false
    return { kind: 'init-error', error: serializeError(err) }
  }
}

/** Route one inbound message. Exported so the unit suite can drive the child half without a fork. */
/** OF25-DIAG (never lands): every message the host took (kind, fn, lane, received, lane entered, answered; epoch ms), the
 *  host's CPU (all threads, % of one core) and its main thread's event-loop use every 100 ms for its first 20 s, with the
 *  fns running at each sample, and the named spans (of25Stamp). Main asks for it with { kind: 'of25dump' }. */
const of25 = {
  msgs: [] as [string, string, string, number, number, number][],
  cpu: [] as [number, number, number, string, number, number][],
  entered: new Map<number, number>(),
  live: new Map<number, string>(),
  // OF25-D0 (never lands): this process's threads every 100 ms (Linux): [t, rows], a row only when its ticks or nice
  // changed since the last sample (every row in the first): [tid, name, nice, utime+stime ticks].
  tasks: [] as [number, [number, string, number, number][]][],
  hostTid: -1,
}

export async function handleMessage(msg: HostRequest): Promise<HostResponse | null> {
  if (!msg || typeof msg !== 'object') return null
  if ((msg as { kind: string }).kind === 'of25dump') {
    const worker = (globalThis as unknown as { __of25worker?: { tid: number; stamps: [string, number, number][] } }).__of25worker ?? null
    return { kind: 'of25', t0: performance.timeOrigin, msgs: of25.msgs.slice(), cpu: of25.cpu.slice(), stamps: [...of25Stamps(), ...of32Open().map(([n, a]) => [n, a, of25Now()])],
      pid: process.pid, hostTid: of25.hostTid, tasks: of25.tasks.slice(), worker, defer: deferredEmbedStats() } as unknown as HostResponse // OF25-REPROOF: the deferred queue
  }
  const recv = of25Now()
  const id = msg.kind === 'call' ? msg.id : -1
  if (id >= 0) of25.live.set(id, (msg as HostCallMsg).fn)
  try { return await handleMessageOf25(msg) } finally {
    of25.live.delete(id)
    if (of25.msgs.length >= 4000) of25.msgs.shift()
    of25.msgs.push([msg.kind, msg.kind === 'call' ? String(msg.fn) : '', msg.kind === 'call' ? String(msg.lane ?? '') : '', recv, of25.entered.get(id) ?? recv, of25Now()])
    of25.entered.delete(id)
  }
}

async function handleMessageOf25(msg: HostRequest): Promise<HostResponse | null> {
  if (msg.kind === 'init') return handleInit(msg)
  if (msg.kind === 'call') {
    const call = handleCall(msg)
    running.add(call)
    try { return await call } finally { running.delete(call) }
  }
  if (msg.kind === 'cancel') { handleCancel(msg); return null }
  if (msg.kind === 'typing') { noteTyping(); deferBackgroundEmbeds(); return null }
  if (msg.kind === 'drain') return await handleDrain()
  return null
}

/** OF-1b: resolves once no call is running and nothing is waiting or running on this process's thread pool. The calls
 *  first, since a call that finishes may queue a write. Every call main sent before the drain is in `running` by now
 *  (each message is dispatched in order, and a call enters `running` before its first await), and main sends none after
 *  it, so once `running` is empty it stays empty; offMainFiles.idle() itself waits for a write that queues another. */
export async function handleDrain(): Promise<HostDrainedMsg> {
  while (running.size > 0) await Promise.all(running) // handleCall never rejects: it answers an error instead
  await offMainFiles.idle()
  return { kind: 'drained' }
}

/** @internal test-only — the child is a module singleton; let the suite re-drive init. */
export function _resetHostForTests(): void {
  initialised = false
  hostLowered = false
}

/** The forked host lowered its own priority at start-up, so its interactive lane may raise it again (see `lane`). Exported for
 *  the bootstrap below and for the suite, which drives it with the priority deps faked. */
export function _setHostLoweredForTests(v: boolean): void {
  hostLowered = v
}

/** @internal test-only — what the lane holds right now. */
export function _hostLaneForTests(): { interactive: number; waiting: number; inflight: number } {
  return { interactive: lane.interactive(), waiting: lane.waiting(), inflight: inflight.size }
}

// ── Child-process bootstrap ──────────────────────────────────────────────────────────────────────
// `process.parentPort` exists ONLY when this module is running as a forked utilityProcess, so
// importing it from main (or from the unit suite) is a no-op — same guard as embedWorker.ts's
// `parentPort?.on(...)`.
//
// GOTCHA, and it is asymmetric: in the CHILD the listener receives an Electron MessageEvent and the
// payload is `e.data`; in the PARENT, `child.on('message', ...)` receives the payload DIRECTLY. Get
// this backwards and every message arrives as `undefined` — which, again, looks exactly like "the
// memory store is empty".
interface ParentPortLike {
  on(channel: 'message', cb: (e: { data: HostRequest }) => void): void
  postMessage(msg: HostResponse): void
  start?: () => void
}

const parentPort = (process as NodeJS.Process & { parentPort?: ParentPortLike }).parentPort

// Integration code: `parentPort` is undefined outside a real fork, so the unit suite can never enter
// this block — it drives handleMessage() directly instead. It IS covered, by a real Electron
// utilityProcess probe. Excluded for the same reason embedWorker.ts's main half is.
/* c8 ignore start */
if (parentPort) {
  // The first thing a forked host does: lower its OWN priority (never another process's, never main's).
  // Kill switch TERMPOLIS_NO_HOST_PRIORITY=1. Inside this block, so main and the unit suite never run it.
  lowerHostPriority({ host: 'memory' })
  // OF-25 D1: on Linux that lowered only this thread (a nice value is per thread there); V8's own threads, started with the
  // process, are lowered too, each checked to be ours (hostPriority.ts). Windows and macOS: nothing to do. Same kill switch.
  lowerHostThreads({ host: 'memory' })
  // WPA: from here the interactive lane may put it back to normal while someone waits on a call (see `lane`). Under the
  // kill switch the lane's setLanePriority is switched off by the same switch, so a host that stayed normal stays normal.
  hostLowered = true
  // Search reranking runs its model on a worker_thread of this process (several WASM threads of its own), so a
  // rerank never blocks the thread that serves writes, the primer and every other memory call.
  setRerankWorkerSpawner(() => createRerankWorkerTransport())
  // The same for the embeds of background calls (ingest's writes, the notes pass, Weave, a sync reload): they run on an
  // embedding worker_thread, while an interactive or a single call embeds here as before. One ingest passage was measured
  // at 3.5 to 4.6 s to embed (median), up to 25 s, on a Windows runner drawing the map in software; on this thread it held
  // every call behind it, and an Ask arriving during it ran past its 10 s budget and answered without the project's memory
  // (world-responsive t3). The worker falls back to this thread if it cannot start or fails, as in main.
  setWorkerSpawner(() => createWorkerTransport(), { backgroundOnly: true })
  // OF-25: and a background write is persisted before its vector, which is embedded later on that worker while nobody
  // types (main's typing pulses stop one in flight). Set before init: the load queues the vectors a crash left unwritten.
  setDeferredEmbeds(true)
  // Electron 37 stopped ending a utility process on an unhandled rejection: it only warns now.
  // The parent restarts this child when it dies and falls back when it keeps dying, which assumes
  // a child in an unknown state goes away. So it still does. Inside this block, not at the top:
  // main imports this module too, and there it must not exit the app.
  process.on('unhandledRejection', (reason) => {
    console.error('[memory host] unhandled rejection:', reason)
    process.exit(1)
  })
  {
    // OF25-DIAG (never lands): the host's own CPU and event-loop use, 100 ms apart, for its first 20 s.
    // The event-loop reading is NOT performance.eventLoopUtilization(): Electron runs Node's loop inside its own message
    // loop and never marks Node's loop start (performance.nodeTiming.loopStart stays -1), so that call answers
    // { idle: 0, active: 0, utilization: 0 } in main and in a utility process alike (measured on Electron 30 locally; the
    // DIAG-FIX2 run on Electron 43 read 0 in all 1743 samples). Instead: (1) this thread's own CPU, process.threadCpuUsage()
    // where Node has it (23.9+; -1 where it does not), and (2) a timer probe: a 5 ms timer chain whose every gap past the
    // timer floor (the 25th percentile of its last 64 gaps) is time the loop could not run a callback. Checked locally in a
    // utility process: idle 1-5 %, a 50 ms block per 100 ms 33-48 %, 90 ms 67-72 % on Windows, where the 15.6 ms floor
    // takes up to one floor off each block; on Linux the floor is about 5 ms.
    // Tuple: [t, process CPU %, this thread's CPU % or -1, live calls, loop blocked %, longest probe gap ms].
    const threadCpu = (process as unknown as { threadCpuUsage?: (p?: NodeJS.CpuUsage) => NodeJS.CpuUsage }).threadCpuUsage
    const ring: number[] = []
    let floor = 5, blocked = 0, maxGap = 0, lastTick = of25Now(), probeOn = true
    const tick = (): void => {
      if (!probeOn) return
      const t = of25Now(), gap = t - lastTick
      lastTick = t
      ring.push(gap); if (ring.length > 64) ring.shift()
      if (ring.length >= 8) { const sorted = ring.slice().sort((a, b) => a - b); floor = sorted[Math.floor(sorted.length / 4)] }
      if (gap > maxGap) maxGap = gap
      blocked += Math.max(0, gap - floor)
      setTimeout(tick, 5).unref?.()
    }
    setTimeout(tick, 5).unref?.()
    let lastCpu = process.cpuUsage()
    let lastThread = threadCpu ? threadCpu.call(process) : null
    let lastT = of25Now()
    const born = lastT
    of25.hostTid = of25SelfTid()
    const seen = new Map<number, string>()
    const sampleTasks = (t: number): void => {
      const rows = of25ReadTasks().filter((r) => { const k = `${r[2]}:${r[3]}`; if (seen.get(r[0]) === k) return false; seen.set(r[0], k); return true })
      if (rows.length) of25.tasks.push([t, rows])
    }
    sampleTasks(lastT)
    const timer = setInterval(() => {
      const t = of25Now()
      const c = process.cpuUsage(lastCpu)
      const th = threadCpu && lastThread ? threadCpu.call(process, lastThread) : null
      const open = Math.max(0, t - lastTick - floor)
      of25.cpu.push([t, Math.round(((c.user + c.system) / 10) / (t - lastT)), th ? Math.round(((th.user + th.system) / 10) / (t - lastT)) : -1,
        [...of25.live.values()].join('|'), Math.round((100 * (blocked + open)) / (t - lastT)), Math.round(Math.max(maxGap, t - lastTick))])
      blocked = -open; maxGap = 0
      sampleTasks(t)
      lastCpu = process.cpuUsage(); lastThread = threadCpu ? threadCpu.call(process) : null; lastT = t
      if (t - born > 20_000) { clearInterval(timer); probeOn = false }
    }, 100)
    timer.unref?.()
  }
  parentPort.on('message', (e) => {
    void (async () => {
      try {
        const res = await handleMessage(e?.data)
        // OF25-PREBURST (never lands): a write's answer posted back to main (structured clone of the entry and its vector).
        const of25w = (e?.data as HostCallMsg | undefined)?.fn === 'memoryWrite' ? of25Now() : -1
        if (res) parentPort.postMessage(res)
        if (of25w >= 0) of25Span('host:post', of25w, of25Now())
      } catch (err) {
        // Last-resort net. A throw that escapes here would leave the caller's promise pending
        // FOREVER — a hang is worse than an error, because nothing upstream can even see it.
        const id = (e?.data as HostCallMsg | undefined)?.id
        if (typeof id === 'number') {
          parentPort.postMessage({ kind: 'result', id, ok: false, error: serializeError(err) })
        }
      }
    })()
  })
  parentPort.start?.()
}
/* c8 ignore stop */
