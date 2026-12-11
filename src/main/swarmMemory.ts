import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import * as crypto from 'crypto'
import { forEachShardLine, MAX_SINGLE_STRING_BYTES } from './fileLines' // byte-safe JSONL reader + the V8 max-string cliff
import { recordSwarmError } from './telemetry'
import { recordAnomaly } from './memoryAnomalyLog'
import { normalizeNewlines } from './lineEndings'
import { embedText, EMBED_DIM, isEmbedderReady, inBackgroundEmbeds, runAsDeferrableEmbeds } from './localEmbedder'
import { whenTypingQuiet } from './typingQuiet'
import { deriveKey, newSalt, encryptLine, decryptLine, isEncryptedLine } from './memoryCrypto'
import { VectorStore } from './vectorStore'
import { LexicalIndex } from './lexicalIndex'
import { TtlLruCache, rankScore, mergeRelated, gateByScore } from './memoryEconomy'
import { rerankEnabled, getRerankBatchScorerWithin, blendRerank, RERANK_POOL, RERANK_ALPHA } from './crossEncoderRerank'
import { initMemoryAudit, auditMemory, redactPreview } from './memoryAudit'
import { CANDIDATE_HASH_PREFIX, CANDIDATE_TAG, isCandidate } from './lessonSubstance'
import { isClaudeNote } from './claudeNotesParse'
import { mmrRerank } from './mmrRerank'
import { compactGraphLog, initMemoryGraph, addMemoryEdge, traverseGraph, edgesFrom, neighboursOf, graphStats, graphRelationStats, getAllEdges, expandWithGraph, effectiveWeight, EDGE_EPSILON, _resetGraphForTests, clearMemoryGraph, removeNodeEdges, isSuperseded, dropSuperseded, releaseSupersedes, isSupersedeReleased, supersedeEdgesSince, type MemoryEdge } from './memoryGraph'
import { relationPrior } from './mnemeGraphLogic'
import { isSupersedable, planSupersessions, type SupersedeEntry, type SupersedeReason } from './mnemeSupersede'
import { learnedUtility } from './mnemeRetrieval'
import { interestCentroid, cosineSim, tasteBoost } from './mnemeAdapt'
import { inferMemoryType, isLessonType } from './mnemeTypeInfer'
import { sampleGraph, graphNodeLabel, type GraphSample } from './memoryGraphSample'
import { weeklyGrowth, activityOp, type TimeBucket } from './memoryTimeline'
import { type ConsolEntry } from './mnemeConsolidate'
import { HnswIndex, type SerializedHnsw } from './hnswIndex'
import { inspectSecret, createSecretExclusive, retireSecretFile, listRetiredSecrets, keyStorageMode } from './secureKeyStore'
import { projectKeyOf, projectKeyAliases, liveProjectKeyAliases, hasShortPart, expandShortPath } from './projectKey'
import { abortError } from './hostLane'
import { offMainFiles } from './offMainFiles'
import type { CodeRef } from './codeGraph'
import type { WeaveEntry, WeaveNeighbour } from './mnemeWeave'
import { of25Wrap, of25Now, of25Span } from './of25Stamp'

// Shared swarm memory — a lightweight RAG layer so agents can write facts,
// decisions, and hand-offs once and have other agents retrieve them later
// without re-discovering the same context. Storage is JSONL in userData so
// we don't need native deps (better-sqlite3/sqlite-vec require per-Electron-
// ABI builds that are painful to ship on Windows). Vector search uses the
// in-process local embedder (bge-small via WASM — see localEmbedder.ts); if
// the model isn't ready it falls back to a keyword-overlap score that's
// "good enough" for small corpora. Either way the API is identical.

export interface MemoryEntry {
  id: string
  ts: number
  agentId: string                 // terminal id or logical name ("conductor")
  kind: 'message' | 'result' | 'decision' | 'fact' | 'note'
  content: string
  tags?: string[]
  taskId?: string
  embedding?: number[]            // LEGACY on-disk form: 384 JSON decimals (~7.7 KB of text). Read forever, never written.
  emb?: string                    // v1.28 on-disk form: base64 of the raw Float32Array bytes (~2 KB). See encodeEmbedding.
  source?: string                 // provenance (e.g. 'claude'|'codex'|'gemini' for ingested transcripts)
  project?: string                // normalized project slug (cwd basename) — current-directory recall
  projectKey?: string             // F19: stable unique key of the FULL path — disambiguates same-basename repos
  hash?: string                   // content hash for idempotent ingestion dedup
  // --- Mneme learning layer (see docs/learning-architecture.md). All optional and
  // additive: old records simply lack them, and JSONL round-trips them for free. ---
  memoryType?: 'episodic' | 'semantic' | 'procedural' | 'entity' | 'summary' // cognitive facet — ORTHOGONAL to `kind`
  importance?: number             // 0..1 base salience set at write (reflection sets this high for lessons)
  originEpisode?: string          // the task/session id a distilled lesson was derived from
  // F6: TRANSIENT write-result flag on the value RETURNED by memoryWrite — never persisted
  // and never present on stored entries. `durable === false` means the append did not reach
  // disk (the write is RAM-only this session and will be retried), so the caller isn't misled.
  durable?: boolean
  // F14: TRANSIENT — set on the returned entry when content exceeded MAX_CONTENT and its
  // tail was dropped, so the caller (agent) knows to split rather than believing it filed
  // the whole note. Never persisted.
  truncated?: boolean
  originalChars?: number
  // WP-G: TRANSIENT — how many secrets the memory-at-rest scrub redacted out of this write's
  // content before it was hashed/embedded/persisted. Present only on the value RETURNED by
  // memoryWrite (never on a stored entry, never on disk) so the caller can write an audit
  // entry. Absent ⇒ nothing was scrubbed.
  scrubbed?: number
  // v1.23 C2 — the memory<->code BRIDGE join key. Structured code anchors for the files/symbols
  // this memory is about, resolved through the code graph. Optional + additive (old records lack
  // it; JSONL round-trips it). symbolHistory() maps a code symbol back to the memories that carry it.
  codeRefs?: CodeRef[]
}

/** Normalize a cwd/path or bare name into a lowercase project slug (its basename). This is
 *  the DISPLAY scope; it collides across repos with the same folder name (see projectKeyOf).
 *
 *  The HOME directory is NOT a project, and this is the one basename that must never become one:
 *  on Windows and macOS it is the user's ACCOUNT NAME. Open a terminal in ~ and the slug was
 *  "davidengelhart" — which then became the memory's project scope, and, because a self-competence
 *  domain is just the project (mnemeReflex.ts:67), a competence domain. The dashboard drew a bar
 *  labelled with the user's own name, and every agent primer opened with "low competence in
 *  davidengelhart (1/1 succeeded)". Nothing downstream can un-derive that, so it must not happen
 *  here: home resolves to no project at all, and the callers already treat '' as "unscoped". */
export function normalizeProjectSlug(pathOrName: string): string {
  if (typeof pathOrName !== 'string') return ''
  const trimmed = pathOrName.trim().replace(/[\\/]+$/, '')
  if (isHomeDir(trimmed)) return ''
  const base = trimmed.split(/[\\/]/).pop() || ''
  return base.trim().toLowerCase().slice(0, 128)
}

/** Is this path the user's home directory itself? (Not a path INSIDE it — ~/repos/termpolis is a
 *  perfectly good project.) Separators and case are normalized: Windows gives us both C:\ and C:/,
 *  and its filesystem is case-insensitive.
 *
 *  normalizeProjectSlug is called on the memory-write path, so the home directory is resolved and
 *  normalized ONCE for the life of the process, not per call — homedir() is a syscall and this must
 *  not add work to a hot path. A length check rejects the overwhelming majority of paths before any
 *  normalization runs at all. */
let normalizedHome: string | null = null

function normPath(s: string): string {
  return s.replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase()
}

function isHomeDir(p: string): boolean {
  if (!p) return false
  if (normalizedHome === null) {
    try { normalizedHome = normPath(os.homedir() || '') } catch { normalizedHome = '' }
  }
  if (!normalizedHome) return false
  // No length short-circuit: normPath COLLAPSES repeated separators, so `C:\Users\\Dave` normalizes
  // to something shorter than it started and a length test would wave it through as a project named
  // after the user. One O(len) pass on a path we are already splitting is not a cost worth a hole.
  return normPath(p) === normalizedHome
}

// F19: projectKeyOf is now shared with the code graph (src/main/projectKey.ts) so the SAME repo
// resolves to the SAME key on both sides — the join the memory<->code bridge relies on. Imported
// above and re-exported here for back-compat with existing importers of swarmMemory.projectKeyOf.
export { projectKeyOf }

export interface MemorySearchResult extends MemoryEntry {
  score: number                   // 0..1, higher is better
}

// Semantic-search window kept hot in memory. The durable JSONL on disk is
// append-only and retains everything written; this only caps how many of the
// most-recent chunks stay loaded for vector/keyword search, to bound RAM.
// The machinery to carry a 500k window shipped across v1.11.66–69: embeddings
// live in a packed Float32Array (~1.5 KB/chunk; vectorStore.ts), the HNSW graph
// makes search sub-linear (hnsw.ts, recall-gated, brute-force fallback), its
// build is lazy/yielded so it can't freeze startup, and the graph persists to
// disk so relaunches skip the rebuild. Worst-case RAM at a FULL window is real
// but acceptable for a dev tool: ~750 MB of vectors (500k × 384 dims × 4 B)
// plus entry text — and a corpus only pays for what it actually has; typical
// brains are far below the cap. Configurable for tests.
const DEFAULT_MAX_ENTRIES = 500_000
let maxEntries = DEFAULT_MAX_ENTRIES
let evictedAny = false  // Tier-2: true once any entry was evicted beyond the hot window; blocks LOCAL-shard compaction that would otherwise drop on-disk overflow
const MAX_CONTENT = 16 * 1024      // cap per-entry content size
const MAX_EMBEDDING_DIM = 1024

// ---- State ----
let memPath: string | null = null     // active WRITE target: legacy local file OR this device's sync shard
let userDataDir: string | null = null
let legacyPath: string | null = null  // <userData>/swarm-memory.jsonl (default local store / migration source)
let deviceId = ''                     // stable per-machine id — names this device's shard
let syncDir: string | null = null     // null = local-only (default); a folder = cross-machine sync
const entries: MemoryEntry[] = []
const seenHashes = new Set<string>()  // content hashes present — idempotent ingest guard
const tombstones = new Set<string>()  // deleted entry ids (OR-Set) — propagate across devices via shards
const tombstonedHashes = new Set<string>() // F22: deleted CONTENT hashes — kills the dedup twin so a deleted memory can't resurface under a different id
let clearEpoch = 0                    // epoch tombstone: entries with ts <= this are cleared everywhere
let seq = 0
let embeddingsAvailable: boolean | null = null  // cached probe result
let embedOverride: ((text: string) => Promise<number[] | null>) | null = null
let scrubFn: MemoryScrubber | null = null   // WP-G: injected secret scrubber (null = store verbatim)
let scrubbedWrites = 0                      // WP-G: writes whose content was redacted before storage
let secretsRedacted = 0                     // WP-G: total secrets redacted out of those writes
let encKey: Buffer | null = null      // AES key for at-rest shard encryption (null = plaintext)
let readRing: Buffer[] = []           // retired keys that still unwrap: tried after encKey, never written under
let keyProblem: KeyFileProblem | null = null // the key FILE is there but can't be used (see KeyFileProblem)
let ownLock: LockReason | null = null // LOCKED: nothing may be appended to, or rewritten in, the own log
let lockedShards = false              // encrypted shards present that we couldn't read (need passphrase)
let initDegraded = false              // F5: init failed and fell back to a local writable store (writes still persist)
let corruptLinesSkipped = 0           // F28: unparseable shard lines dropped on the last reload (surfaced, not silent)
let lockedLinesSkipped = 0            // F28: encrypted-but-undecryptable lines on the last reload
let unreadableShards: string[] = []   // F31: shards the OS refused to hand us at all on the last reload
let activeShardBytes = -1             // F31: cached size of the active shard (-1 = unknown, stat once)
let fsyncCount = 0                    // F26: observable count of durable (fsync'd) appends — for tests
// Packed vector index: real (EMBED_DIM) embeddings live in one Float32Array
// instead of per-entry number[] (the memory win), with bidirectional maps to the
// owning entry. Non-EMBED_DIM vectors (tests/legacy) stay as number[] on the
// entry and use the exact per-object path, so behaviour there is unchanged.
// Tier-1 (BB8): int8 vector quantization — a pure IN-RAM representation (~4x less vector RAM).
// Disk keeps exact floats and re-packs on load, so this is safe to toggle. OFF by default; enable
// with TERMPOLIS_MEM_QUANTIZE=1. Every (re)build of the store goes through newVectorStore() so the
// setting survives reload / rebuild / compaction.
// How many lines OUR OWN shard has on disk, and which entry ids we contributed. Both are known
// without reading anything: we counted them at load, and we increment on every append.
//
// They exist so compactSelfShard can answer "is this even worth doing?" from MEMORY. The exact
// answer needs the whole shard read, every line AES-DECRYPTED and parsed, and every output line
// AES-RE-ENCRYPTED -- and the "not enough dead weight to bother" gate used to run AFTER all of
// that. Measured on a real 450 MB / 107k-line encrypted shard: 4.4 SECONDS of synchronous
// main-thread work, every 30 minutes, then thrown away. That was the app going "(Not Responding)".
let ownShardLines = 0
const ownShardAddIds = new Set<string>()

let quantizeVectors = false
/** An explicit user/app choice (Settings toggle). `null` = never chosen, fall back to env. */
let quantizeExplicit: boolean | null = null
function newVectorStore(): VectorStore { return new VectorStore(EMBED_DIM, 1024, { quantize: quantizeVectors }) }
/** @internal test-only */ export function _setQuantizeForTests(v: boolean): void { quantizeVectors = v }
/** @internal test-only */ export function _isVectorStoreQuantizedForTests(): boolean { return vectorStore.quantized }
let vectorStore = newVectorStore()
const rowToEntry = new Map<number, MemoryEntry>()    // store row → live entry
const entryRow = new WeakMap<MemoryEntry, number>()  // live entry → store row
// HNSW graph for sub-linear search once the store is large. Below the threshold,
// the exact brute-force scan over the packed store is already fast, so we don't
// bother. The graph is built LAZILY, in the BACKGROUND, and YIELDED on a frame
// budget (never at startup, so it can't reintroduce a launch freeze; never
// blocking the search that triggers it — that search falls back to the exact
// brute-force scan until the graph is ready) and kept fresh incrementally on write.
let hnsw: HnswIndex | null = null
let hnswStale = false
let hnswAdds = 0 // incremental adds to the live graph; with the graph and the entry fingerprint, says what's on disk
let hnswSaved: { graph: HnswIndex; fp: string; adds: number } | null = null
let hnswDeletedSinceBuild = 0                   // Tier-2: deletions excluded by the search-time `allow` filter but not yet rebuilt out of the graph
const HNSW_REPAIR_RATIO = 0.15                  // rebuild the graph once >15% of indexed rows are dead (below that the allow-filter handles it cheaply)
let hnswThreshold = 50_000
let hnswBuilding = false                       // a background build is in flight
let buildGen = 0                               // F34: bumped when the store is replaced (reload/rebuild) — an in-flight build aborts if this changed under it
let hnswBuildDone: Promise<void> = Promise.resolve() // resolves when it finishes (tests await this)
let hnswYieldMs = 8                            // yield to the event loop every N ms of build work
// OF-37: rows written while a build runs. The build inserts the live ones before it publishes, so a write no longer
// throws the build away (it used to, and only the next search started it again: a store written to during its build
// kept no graph file and was rebuilt in full after every launch).
let hnswPending: number[] = []
// Passes over the queued rows that still yield on the frame budget. The pass after them runs without a yield, so no
// write can land in it and the build always ends: a steady write stream cannot starve it. Each row it inserts costs
// what the incremental path charges a write on a fresh graph, one synchronous insert.
const HNSW_YIELD_PASSES = 2
// OF-37: a build that ends without a fresh graph (a reload replaced the store under it, or a prune left too many dead
// rows) starts again by itself this long after, once; more such ends while it waits push it back (no rebuild storm).
const HNSW_REBUILD_DELAY_MS = 5_000
let hnswRebuildDelayMs = HNSW_REBUILD_DELAY_MS
let hnswRebuildTimer: ReturnType<typeof setTimeout> | null = null
let hnswBuildsStarted = 0

// ---- Init / persistence ----
//
// Cross-machine sync model: the store is an append-only set of immutable entries
// keyed by id + content hash — i.e. a grow-only set, so merging two devices is a
// conflict-free union (order-independent, idempotent). Each device writes ONLY
// its own shard file (`<syncDir>/<deviceId>.jsonl`); a file-sync tool (Syncthing/
// Dropbox/git) moves shards around, and single-writer-per-file means there are
// never write conflicts. Deletes are tombstones (per-id) + a clear epoch, which
// propagate the same way. Local-only (no syncDir) keeps the original single-file
// behaviour byte-for-byte.

const SYNC_CONFIG_FILE = 'memory-sync.json'
const DEVICE_ID_FILE = 'device-id'
// v1.26: exported because MAIN now owns key provisioning (it holds the only safeStorage) while this
// module runs in a utilityProcess. memoryClient resolves the very same paths — exporting the names
// keeps ONE source of truth, so a rename here can't silently orphan the key main writes.
export const SALT_FILE = '.termpolis-salt'      // lives in the SYNC folder — shared across devices, not secret
export const KEY_CACHE_FILE = 'memory-sync.key' // lives in userData — LOCAL to this device, never synced
export const ENCRYPTION_OPTOUT_FILE = 'memory-encryption.optout' // WP-F: presence = user turned default-on encryption OFF
const DELETES_FILE = 'memory-deletes.json' // userData — device-local DURABLE floor of clearEpoch + tombstones

/** Why the key FILE can't be used right now. MAIN finds out (it holds the only keychain) and tells the
 *  store, which comes up LOCKED with this as the reason. None of them means the key is gone, which is
 *  exactly why the file is never touched: the keychain comes back, the old profile is restored, and
 *  the same file opens again. */
export type KeyFileProblem = 'keychain-unavailable' | 'key-unreadable' | 'key-invalid'
/** Why the store is LOCKED: the key file can't be used, or the key it holds opens none of the newest
 *  encrypted lines of this device's own log (a different key wrote them). */
export type LockReason = KeyFileProblem | 'key-mismatch'

/** How many of the newest encrypted own-log lines the mismatch check samples. One that opens is enough:
 *  a key that wrote recently is the key in force. */
const MISMATCH_PROBE_LINES = 32

// The key material MAIN injected, kept for the rest of the session. setVectorQuantization and
// setSyncDir re-run initSwarmMemory, and the memory host has no keychain to fall back on: a re-init
// that dropped the injected key read the whole encrypted brain as EMPTY, and the indexer then
// re-appended the entire history to it in plaintext. So a re-init without an explicit key reuses this,
// and every in-session key change (adopt, a new key, disable) updates it. Null for a store nobody
// injected keys into (the in-process path), which reads its key file afresh on every init instead.
let sessionKeys: { dir: string; encKey: Buffer | null; readKeys: Buffer[]; keyProblem: KeyFileProblem | null } | null = null

/** The device key in `keyPath`, or why it can't be used. `absent` is the only state in which a key may
 *  be minted; in every other one the file stays exactly as it is (Decision 1). */
export function inspectMemoryKey(keyPath: string): { key: Buffer | null; absent: boolean; problem: KeyFileProblem | null } {
  const found = inspectSecret(keyPath)
  if (found.state === 'absent') return { key: null, absent: true, problem: null }
  if (found.state === 'locked') return { key: null, absent: false, problem: found.reason === 'no-keychain' ? 'keychain-unavailable' : 'key-unreadable' }
  const key = Buffer.from(found.value as string, 'base64')
  return key.length === 32 ? { key, absent: false, problem: null } : { key: null, absent: false, problem: 'key-invalid' }
}

/** Retired device keys that still unwrap, newest first: the read ring. Memories written under an older
 *  key stay readable for as long as that key does. */
export function retiredMemoryKeys(keyPath: string): Buffer[] {
  const out: Buffer[] = []
  for (const f of listRetiredSecrets(keyPath)) {
    const { key } = inspectMemoryKey(f)
    if (key && !out.some((k) => k.equals(key))) out.push(key)
  }
  return out
}

/** Keep a key we are stepping away from in the read ring, so nothing still under it goes dark. */
function keepInRing(k: Buffer | null): void {
  if (k && !readRing.some((x) => x.equals(k))) readRing.unshift(k)
}

/** Record the key material in force now, so the next internal re-init keeps it (see sessionKeys). */
function rememberKeys(): void {
  if (sessionKeys) sessionKeys = { ...sessionKeys, encKey, readKeys: [...readRing], keyProblem }
}

/** Put this session's key material in force: what main injected, else the key file on disk. */
function applyKeyMaterial(): void {
  if (sessionKeys) {
    encKey = sessionKeys.encKey
    readRing = [...sessionKeys.readKeys]
    keyProblem = sessionKeys.keyProblem
  } else {
    const p = path.join(userDataDir as string, KEY_CACHE_FILE)
    const found = inspectMemoryKey(p)
    encKey = found.key
    keyProblem = found.problem
    readRing = retiredMemoryKeys(p)
  }
  ownLock = keyProblem
}

/** Open one encrypted line with whichever key we hold: the key in force first, then the retired ones. */
function decryptWithRing(line: string): string | null {
  if (encKey) { const d = decryptLine(encKey, line); if (d !== null) return d }
  for (const k of readRing) { const d = decryptLine(k, line); if (d !== null) return d }
  return null
}

// What each lock reason means, in the words an agent whose write was refused needs. The Memory panel
// carries its own, longer copy.
const LOCK_MESSAGES: Record<LockReason, string> = {
  'keychain-unavailable': "the OS keychain that protects this computer's memory key isn't available",
  'key-unreadable': "this computer couldn't unwrap its memory key",
  'key-invalid': 'the memory key file is damaged',
  'key-mismatch': "the memory key doesn't match the memories on disk",
}

/** Decision 2: while LOCKED every call that would append to, or rewrite, the own log refuses — with an
 *  error that says why, never a plaintext line beside the ciphertext or a line under the wrong key. */
function assertWritable(): void {
  if (ownLock) throw new Error(`Memory is locked (${ownLock}): ${LOCK_MESSAGES[ownLock]}. Nothing new is being saved; open the Memory panel to see why.`)
}
// F1: reject a clear epoch further than this into the future — a mis-clocked (dead-CMOS/
// drifted-VM) or corrupt peer must never be able to poison the global epoch and wipe the brain.
const MAX_CLOCK_SKEW_MS = 2 * 86_400_000

function deletesFile(): string | null { return userDataDir ? path.join(userDataDir, DELETES_FILE) : null }

// Device-local durable delete floor: the highest clear epoch and the union of tombstoned
// ids this device has ever observed, persisted in userData. It (a) refuses an absurd
// future epoch (F1), (b) keeps a clear/delete in force after the shard that first carried
// it is lost or lags (F10), and (c) is seeded into every reload instead of resetting to ∅.
function loadDeletesFloor(): { clearEpoch: number; tombstones: string[]; tombstonedHashes: string[] } {
  const f = deletesFile()
  if (!f) return { clearEpoch: 0, tombstones: [], tombstonedHashes: [] }
  try {
    if (fs.existsSync(f)) {
      const o = JSON.parse(fs.readFileSync(f, 'utf8')) as { clearEpoch?: unknown; tombstones?: unknown; tombstonedHashes?: unknown }
      const ce = typeof o.clearEpoch === 'number' && o.clearEpoch >= 0 && o.clearEpoch <= Date.now() + MAX_CLOCK_SKEW_MS ? o.clearEpoch : 0
      const ts = Array.isArray(o.tombstones) ? (o.tombstones as unknown[]).filter((x): x is string => typeof x === 'string') : []
      const th = Array.isArray(o.tombstonedHashes) ? (o.tombstonedHashes as unknown[]).filter((x): x is string => typeof x === 'string') : []
      return { clearEpoch: ce, tombstones: ts, tombstonedHashes: th }
    }
  } catch { /* corrupt → empty floor (never throws) */ }
  return { clearEpoch: 0, tombstones: [], tombstonedHashes: [] }
}
function persistDeletesFloor(): void {
  const f = deletesFile()
  if (!f) return
  try { fs.writeFileSync(f, JSON.stringify({ clearEpoch, tombstones: [...tombstones], tombstonedHashes: [...tombstonedHashes] })) } catch { /* best effort */ }
}

// F35: a coarse per-machine fingerprint. deviceId names this device's shard, and the
// merge model relies on single-writer-per-shard. If the device-id file rides along in a
// restored backup / cloned disk / imaged VM onto a DIFFERENT machine, that invariant breaks
// (two machines append to one shard → interleaved-write corruption). Binding the id to a
// machine fingerprint lets us detect the restore and mint a fresh id.
function machineFingerprint(): string {
  let host = ''
  try { host = os.hostname() } catch { /* ignore */ }
  return crypto.createHash('sha1').update(`${host}|${process.platform}|${process.arch}`).digest('hex').slice(0, 16)
}

function loadOrCreateDeviceId(dir: string): string {
  const p = path.join(dir, DEVICE_ID_FILE)
  const fp = machineFingerprint()
  try {
    const raw = fs.readFileSync(p, 'utf8').trim()
    let stored: { id?: unknown; fp?: unknown }
    try { stored = JSON.parse(raw) } catch { stored = { id: raw } } // legacy: a bare id string
    if (stored && typeof stored.id === 'string' && stored.id) {
      // Same machine (or a legacy file with no fingerprint) → adopt the id, upgrading the
      // format to record this machine's fingerprint. A DIFFERENT fingerprint means the file
      // was restored onto another machine → fall through and mint a fresh id.
      if (typeof stored.fp !== 'string' || stored.fp === fp) {
        if (stored.fp !== fp) { try { fs.writeFileSync(p, JSON.stringify({ id: stored.id, fp })) } catch { /* best effort */ } }
        return stored.id
      }
    }
  } catch { /* create below */ }
  const id = crypto.randomBytes(8).toString('hex')
  try { fs.writeFileSync(p, JSON.stringify({ id, fp })) } catch { /* best effort — falls back to an ephemeral id */ }
  return id
}

function readSyncConfig(dir: string): string | null {
  try {
    const obj = JSON.parse(fs.readFileSync(path.join(dir, SYNC_CONFIG_FILE), 'utf8'))
    return obj && typeof obj.dir === 'string' && obj.dir ? obj.dir : null
  } catch { return null }
}

function writeSyncConfig(dir: string, syncTo: string | null): void {
  try { fs.writeFileSync(path.join(dir, SYNC_CONFIG_FILE), JSON.stringify({ dir: syncTo })) } catch { /* best effort */ }
}

// Every shard this device should read in sync mode: all *.jsonl in the folder
// (own shard + peers'). In local-only mode it's just the single store file.
// F31: shard ROTATION. `fs.readFileSync` refuses any file over kIoMaxLength (2 GiB) with
// ERR_FS_FILE_TOO_LARGE, and while forEachShardLine no longer reads whole files, an append-only
// store that only ever grows is a ratchet with no release — and plenty of adjacent tooling
// (backups, editors, one-off scripts) still chokes at that size. So the active shard is capped
// well under the ceiling and rolled over to `<base>.<n>.jsonl`, which reloadFrom then reads like
// any other shard. Rotated shards are strictly read-only history: never `isOwn`, never compacted,
// never counted as sync "devices".
const MAX_SHARD_BYTES = 1_500_000_000
let maxShardBytes = MAX_SHARD_BYTES

/** Test seam. Production rotates at 1.5 GB, which no test can afford to write; pass a small cap to
 *  exercise the rollover, or 0 to restore the real one. */
export function _setMaxShardBytesForTests(n: number): void {
  maxShardBytes = n > 0 ? n : MAX_SHARD_BYTES
}

/** The `<base>.` prefix that a shard's rotated generations share (`swarm-memory.jsonl` → `swarm-memory.`). */
function rotationPrefix(active: string): string {
  return path.basename(active).replace(/\.jsonl$/, '') + '.'
}

/** Generation number if `file` is a rotated shard of `prefix`, else null. Digits ONLY, so a
 *  sibling like `swarm-memory.archive.jsonl` is never mistaken for a generation. */
function rotationGen(file: string, prefix: string): number | null {
  const b = path.basename(file)
  if (!b.startsWith(prefix) || !b.endsWith('.jsonl')) return null
  const mid = b.slice(prefix.length, b.length - '.jsonl'.length)
  return /^\d+$/.test(mid) ? Number(mid) : null
}

/** Rotated generations of the active shard, oldest first — read-only history. */
function rotatedShardFiles(active: string): string[] {
  const prefix = rotationPrefix(active)
  const dir = path.dirname(active)
  try {
    return fs
      .readdirSync(dir)
      .map((f) => ({ f, g: rotationGen(f, prefix) }))
      .filter((x) => x.g !== null)
      .sort((a, b) => (a.g as number) - (b.g as number))
      .map((x) => path.join(dir, x.f))
  } catch { return [] }
}

/** Every file that is THIS device's own append-only log: the active shard plus its rotated
 *  generations. A generation is not a peer's shard and it is not foreign history — it is our own
 *  writes that happen to have rolled over, and treating it as somebody else's is what let 3.2 GB of
 *  our own entries sit outside compaction's reach forever. */
function ownShardSet(): string[] {
  return memPath ? [memPath, ...rotatedShardFiles(memPath)] : []
}

function shardFiles(): string[] {
  if (!syncDir) return ownShardSet()
  try {
    return fs.readdirSync(syncDir).filter((f) => f.endsWith('.jsonl')).map((f) => path.join(syncDir as string, f))
  } catch { return ownShardSet() }
}

/** Roll the active shard over before `incoming` bytes would push it past the cap. This sits on the
 *  append path, so it must cost nothing in steady state: the size is cached and incremented per
 *  write, and only stat'd once per process (or after a rewrite invalidates it). */
function rotateShardIfNeeded(incoming: number): void {
  if (!memPath) return
  if (activeShardBytes < 0) {
    try { activeShardBytes = fs.statSync(memPath).size } catch { activeShardBytes = 0 }
  }
  if (activeShardBytes + incoming <= maxShardBytes) return
  const prefix = rotationPrefix(memPath)
  let next = 1
  for (const f of rotatedShardFiles(memPath)) {
    const g = rotationGen(f, prefix)
    if (g !== null) next = Math.max(next, g + 1)
  }
  const target = memPath.replace(/\.jsonl$/, `.${next}.jsonl`)
  try {
    fs.renameSync(memPath, target)
    fs.writeFileSync(memPath, '') // recreate at once, so init's existsSync(memPath) gate still holds
  } catch (err) {
    // Couldn't roll over — keep appending to the active shard rather than dropping the write. It
    // stays readable (forEachShardLine streams it), it just keeps growing.
    recordSwarmError('swarmMemory.shard.rotateFailed', err, { memPath, target })
    activeShardBytes = -1
    return
  }
  activeShardBytes = 0
  // These counters describe the OWN SET, not the active file, so a rotation must not clear them:
  // the lines did not go anywhere, they moved into a generation that compaction still owns and
  // still rewrites. Zeroing them here is what made the gate believe a freshly rotated store had
  // nothing to compact, so a 3.2 GB generation could roll off and never be looked at again.
  recordAnomaly('shard-rotated', `active shard rolled over to ${path.basename(target)} at ${activeShardBytesAtRotation(target)} bytes`)
}

/** Size of the generation we just sealed — read back for the anomaly log, best effort. */
function activeShardBytesAtRotation(target: string): number {
  try { return fs.statSync(target).size } catch { return maxShardBytes }
}

// The byte-safe line readers (forEachShardLine / forEachBufferLine) and the V8 max-string constant
// (MAX_SINGLE_STRING_BYTES) live in ./fileLines — a leaf module, so every JSONL loader in the app can
// share them without an import cycle (this file is imported by memoryGraph.ts, which also needs them).

type ShardLineClass =
  | { t: 'add'; entry: MemoryEntry }
  | { t: 'delete'; id: string }
  | { t: 'deleteHash'; hash: string } // F22: tombstone by content hash (kills the dedup twin)
  | { t: 'clear'; before: number }
  | { t: 'clearIds'; ids: string[] }
  | { t: 'reinforce'; deltas: Array<{ id: string; used: number; ts: number }> }
  | { t: 'patch'; hash: string; project: string; projectKey?: string } // F30: persisted project backfill
  | { t: 'codeRefsPatch'; id: string; codeRefs: CodeRef[] } // v1.23 C4: persisted bridge backfill by id
  | { t: 'embPatch'; id: string; emb: string } // OF-25: the vector of a background write, embedded after it was persisted
  | { t: 'locked' }   // encrypted line we couldn't decrypt (need passphrase)
  | { t: 'corrupt' }  // unparseable bytes (torn write / bit-rot / bad merge) — counted, not silent
  | { t: 'skip' }     // blank / valid-JSON-but-not-a-record

// Classify ONE shard line without mutating any module state. The stateful merge —
// tombstones, the clamped clear epoch, own-shard causal exemption — lives in reloadFrom
// so it can reason about which shard a line came from and where it sits in that shard.
function classifyShardLine(line: string): ShardLineClass {
  const s = line.trim()
  if (!s) return { t: 'skip' }
  let plain: string = s
  if (isEncryptedLine(s)) {
    const dec = decryptWithRing(s)
    if (dec === null) return { t: 'locked' } // no key / wrong key → can't read this entry
    plain = dec
  }
  let obj: { id?: unknown; content?: unknown; deleted?: unknown; deletedHash?: unknown; clearedBefore?: unknown; clearedIds?: unknown; reinforce?: unknown; patch?: unknown; codeRefsPatch?: unknown; embPatch?: unknown }
  try { obj = JSON.parse(plain) } catch { return { t: 'corrupt' } } // F28: a genuine parse failure is corruption, not noise
  if (!obj || typeof obj !== 'object') return { t: 'skip' }
  if (typeof obj.deleted === 'string') return { t: 'delete', id: obj.deleted }
  if (typeof obj.deletedHash === 'string') return { t: 'deleteHash', hash: obj.deletedHash }
  if (obj.codeRefsPatch && typeof obj.codeRefsPatch === 'object') {
    const p = obj.codeRefsPatch as { id?: unknown; codeRefs?: unknown }
    if (typeof p.id === 'string' && Array.isArray(p.codeRefs)) {
      return { t: 'codeRefsPatch', id: p.id, codeRefs: p.codeRefs as CodeRef[] }
    }
    return { t: 'skip' }
  }
  if (obj.embPatch && typeof obj.embPatch === 'object') {
    const p = obj.embPatch as { id?: unknown; emb?: unknown }
    if (typeof p.id === 'string' && typeof p.emb === 'string' && p.emb.length > 0) return { t: 'embPatch', id: p.id, emb: p.emb }
    return { t: 'skip' }
  }
  if (obj.patch && typeof obj.patch === 'object') {
    const p = obj.patch as { hash?: unknown; project?: unknown; projectKey?: unknown }
    if (typeof p.hash === 'string' && typeof p.project === 'string') {
      return { t: 'patch', hash: p.hash, project: p.project, projectKey: typeof p.projectKey === 'string' ? p.projectKey : undefined }
    }
    return { t: 'skip' }
  }
  if (Array.isArray(obj.clearedIds)) return { t: 'clearIds', ids: (obj.clearedIds as unknown[]).filter((x): x is string => typeof x === 'string') }
  if (typeof obj.clearedBefore === 'number') return { t: 'clear', before: obj.clearedBefore }
  if (Array.isArray(obj.reinforce)) {
    const deltas: Array<{ id: string; used: number; ts: number }> = []
    for (const r of obj.reinforce as Array<{ id?: unknown; used?: unknown; ts?: unknown }>) {
      if (r && typeof r.id === 'string' && typeof r.used === 'number') deltas.push({ id: r.id, used: r.used, ts: typeof r.ts === 'number' ? r.ts : 0 })
    }
    return { t: 'reinforce', deltas }
  }
  if (obj.id && typeof obj.content === 'string') return { t: 'add', entry: obj as unknown as MemoryEntry }
  return { t: 'skip' }
}

/** Does the own log hold encrypted lines of which none of the newest MISMATCH_PROBE_LINES opened?
 *  Files are walked oldest first — the rotated generations in order, then the active shard, which
 *  ownShardSet lists first — so "newest" means the end of the log as it was appended. */
function ownLogKeyMismatch(ownFiles: string[], seen: Map<string, { enc: number; lastOk: number }>): boolean {
  let total = 0
  let newestOk = -1
  for (const f of ownFiles.slice(1).concat(ownFiles.slice(0, 1))) {
    const s = seen.get(path.resolve(f))
    if (!s) continue // unreadable: F31 already reports it, and it says nothing about the key
    if (s.lastOk >= 0) newestOk = total + s.lastOk
    total += s.enc
  }
  // The window is the last MISMATCH_PROBE_LINES encrypted lines — or all of them, in a shorter log.
  return total > 0 && newestOk < Math.max(0, total - MISMATCH_PROBE_LINES)
}

// Rebuild the hot window from a set of shard files: union of adds, minus
// tombstones (deleted ids + clear epoch), deduped by id and content-hash,
// newest-maxEntries kept. Order-independent → safe to merge any device set.
/** OF25-DIAG (never lands): timed wrapper. */
function reloadFrom(...a: Parameters<typeof reloadFrom__of25>): ReturnType<typeof reloadFrom__of25> { return of25Wrap('reloadFrom', () => reloadFrom__of25(...a)) }
function reloadFrom__of25(paths: string[]): void {
  reloadFromImpl(paths) // 464 MB read + 108k decrypts, all synchronous
}

function reloadFromImpl(paths: string[]): void {
  dropEmbedQueue() // OF-25: the queue holds entries of the window being replaced
  entries.length = 0
  seenHashes.clear()
  // reloadFrom() only runs when the shard file EXISTS, so on a fresh store these would keep the
  // previous store's values and the compaction gate would be answered from stale facts.
  ownShardLines = 0
  ownShardAddIds.clear()
  // F1/F10: seed from the device-local durable floor rather than from ∅, so a clear/delete
  // survives the loss of whatever shard first carried it, and a bogus future epoch is
  // refused (loadDeletesFloor already clamps it) instead of poisoning the store.
  const floor = loadDeletesFloor()
  clearEpoch = floor.clearEpoch
  tombstones.clear()
  for (const id of floor.tombstones) tombstones.add(id)
  tombstonedHashes.clear()
  for (const h of floor.tombstonedHashes) tombstonedHashes.add(h)
  lockedShards = false
  unreadableShards = []
  corruptLinesSkipped = 0
  lockedLinesSkipped = 0
  pendingReinforce = []
  const skewCap = Date.now() + MAX_CLOCK_SKEW_MS
  const adds: MemoryEntry[] = []
  const patches: Array<{ hash: string; project: string; projectKey?: string }> = [] // F30
  const codeRefsPatches: Array<{ id: string; codeRefs: CodeRef[] }> = [] // v1.23 C4 bridge backfill
  const embPatches: Array<{ id: string; emb: string }> = [] // OF-25 deferred vectors
  const ownAddIds = new Set<string>()      // adds that came from THIS device's own shard
  let ownLineCount = 0 // lines physically in OUR shard, counted as we already walk them
  const ownVulnerable = new Set<string>()  // own adds appearing BEFORE an own clear line (pre-clear → epoch-droppable)
  const ownTombstoned = new Set<string>()  // ids the own shard already records (delete/clearIds) — re-emission dedup
  // Resolved once, not per file: `isOwn` is asked for every shard and each answer used to cost a
  // path.resolve. It now covers the rotated generations too (see ownShardSet) — they are this
  // device's own writes, so its entries must get the same causal exemption from a peer's clear
  // epoch that the active shard's do, and compaction must be able to see them.
  const ownFiles = ownShardSet()
  const ownSet = new Set(ownFiles.map((f) => path.resolve(f)))
  // Decision 2: for each own file, how many encrypted lines it holds and the index of the last one that
  // opened — enough to tell whether ANY of the newest encrypted lines of the whole log opened.
  const encSeen = new Map<string, { enc: number; lastOk: number }>()
  for (const p of paths) {
    const isOwn = ownSet.has(path.resolve(p))
    const shardAdds: string[] = [] // own-shard add ids seen so far — marked vulnerable when a clear line follows
    const seen = { enc: 0, lastOk: -1 }
    // Classify ONE LINE AT A TIME straight from the shard's bytes; never decode the whole file into a
    // single string, which fatals V8 uncatchably past ~512 MiB (see forEachShardLine / the v1.27.4 fix).
    const onLine = (line: string): void => {
      const c = classifyShardLine(line)
      if (isOwn) {
        const s = line.trim()
        if (s) {
          ownLineCount++
          if (isEncryptedLine(s)) { if (c.t !== 'locked') seen.lastOk = seen.enc; seen.enc++ }
        }
      }
      switch (c.t) {
        case 'add':
          adds.push(c.entry)
          if (isOwn) { ownAddIds.add(c.entry.id); shardAdds.push(c.entry.id) }
          break
        case 'delete':
          tombstones.add(c.id)
          if (isOwn) ownTombstoned.add(c.id)
          break
        case 'deleteHash':
          tombstonedHashes.add(c.hash)
          break
        case 'clearIds':
          for (const id of c.ids) { tombstones.add(id); if (isOwn) ownTombstoned.add(id) }
          break
        case 'clear':
          // F1: never let an unbounded/absurd future epoch (bad clock / corruption) poison the store.
          if (c.before > clearEpoch && c.before > 0 && c.before <= skewCap) clearEpoch = c.before
          // F23: entries written to this shard BEFORE this clear line pre-date the clear.
          if (isOwn) for (const id of shardAdds) ownVulnerable.add(id)
          break
        case 'reinforce':
          for (const d of c.deltas) pendingReinforce.push(d)
          break
        case 'patch':
          patches.push({ hash: c.hash, project: c.project, projectKey: c.projectKey })
          break
        case 'codeRefsPatch':
          codeRefsPatches.push({ id: c.id, codeRefs: c.codeRefs })
          break
        case 'embPatch':
          embPatches.push({ id: c.id, emb: c.emb })
          break
        case 'locked':
          lockedShards = true
          lockedLinesSkipped++
          break
        case 'corrupt':
          corruptLinesSkipped++ // F28: count, don't silently swallow
          break
        case 'skip':
          break
      }
    }
    try {
      forEachShardLine(p, onLine)
    } catch (err) {
      // F31: a shard the OS won't hand us is NOT an empty shard. Swallowing this is exactly how a
      // 2.27 GB store came up reporting zero memories and zero lessons — reloadFrom returned
      // "success" having loaded nothing, and the dashboard's "your brain is empty" copy was
      // indistinguishable from a brand-new install. Record it and keep the flag so the UI can say
      // what actually happened instead of inventing a fresh brain.
      unreadableShards.push(p)
      recordSwarmError('swarmMemory.shard.unreadable', err, { shard: p })
      continue
    }
    if (isOwn) encSeen.set(path.resolve(p), seen)
  }
  // Decision 2 — LOCKED. A key file we can't use locks the store outright. Otherwise the store is
  // locked when its own log holds encrypted lines and none of the newest MISMATCH_PROBE_LINES open:
  // a different key wrote them, so anything written now would sit beside them under the wrong key (or
  // in plaintext), and the indexer would re-append every memory it can no longer see. A store the user
  // deliberately turned plaintext (opted out, no key) has no key to mismatch: lines left encrypted
  // there were unreadable before it was turned off, and they don't make the plaintext log a liar.
  ownLock = keyProblem ?? (ownLogKeyMismatch(ownFiles, encSeen) && !(encKey === null && encryptionOptedOut()) ? 'key-mismatch' : null)
  // Publish what we learned about our own shard, so compaction can be gated from memory
  // instead of by re-reading and re-decrypting the entire thing.
  ownShardLines = ownLineCount
  ownShardAddIds.clear()
  for (const id of ownAddIds) ownShardAddIds.add(id)

  // F28: partial corruption used to shrink the brain invisibly. Surface it so the UI can
  // warn and the raw bytes can be recovered before the next rewrite overwrites them.
  if (corruptLinesSkipped > 0) {
    recordSwarmError('swarmMemory.reload.corruptLines', new Error(`skipped ${corruptLinesSkipped} corrupt shard line(s)`), { corruptLinesSkipped, lockedLinesSkipped })
  }
  adds.sort((a, b) => (a.ts || 0) - (b.ts || 0)) // stable, oldest→newest
  const seenIds = new Set<string>()
  const clearedByEpoch: string[] = [] // ids suppressed by the epoch this reload — pinned as identity tombstones
  for (const e of adds) {
    if (seenIds.has(e.id)) continue                 // same id in >1 file (e.g. legacy migration)
    if (tombstones.has(e.id)) continue              // explicitly deleted / identity-cleared
    if (e.hash && tombstonedHashes.has(e.hash)) continue // F22: content-hash tombstone kills the twin
    if ((e.ts || 0) <= clearEpoch) {
      // F23: the wall-clock epoch clears PEER entries (a peer's pre-clear content) and this
      // device's OWN entries only when they predate an own clear line — so a slow local
      // clock can never wipe this device's post-clear writes (own & not vulnerable).
      const own = ownAddIds.has(e.id)
      if (!own || ownVulnerable.has(e.id)) { clearedByEpoch.push(e.id); continue }
    }
    if (e.hash && seenHashes.has(e.hash)) continue  // same content from another shard
    seenIds.add(e.id)
    if ((e.ts || 0) > skewCap) e.ts = skewCap // Wave2: a mis-clocked peer can't pin an entry to the top of list/rank (and immune to decay) forever
    entries.push(e)
    if (e.hash) seenHashes.add(e.hash)
  }
  while (entries.length > maxEntries) {
    const dropped = entries.shift()
    evictedAny = true // Tier-2: hot-window overflow — disk may hold entries outside RAM
    if (dropped?.hash) { seenHashes.delete(dropped.hash); rememberForgot(dropped.hash) } // Wave2: evicted content must not re-ingest
  }
  // F30: apply persisted project backfills so legacy conversation chunks (written before
  // `project` existed) stay current-directory-recallable across reloads/sync — the docstring
  // used to promise this "for free" but the tags were RAM-only and vanished on every reload.
  if (patches.length > 0) {
    const byHash = new Map<string, MemoryEntry>()
    for (const e of entries) if (e.hash) byHash.set(e.hash, e)
    for (const p of patches) {
      const e = byHash.get(p.hash)
      if (e) { if (!e.project) e.project = p.project; if (p.projectKey && !e.projectKey) e.projectKey = p.projectKey }
    }
  }
  // v1.23 C4: replay bridge backfills so weave-stamped code anchors survive reload/sync. Applied
  // last so a later backfill wins; a compaction bakes them into the add (the entry is mutated).
  if (codeRefsPatches.length > 0) {
    const byId = new Map<string, MemoryEntry>()
    for (const e of entries) byId.set(e.id, e)
    for (const p of codeRefsPatches) {
      const e = byId.get(p.id)
      if (e && (!e.codeRefs || e.codeRefs.length === 0)) e.codeRefs = p.codeRefs
    }
  }
  // OF-25: a deferred vector joins its entry before the packed store is built. It never replaces a vector the entry
  // already has (an add written with one, or an earlier patch), and one for an entry not in the window is dropped.
  if (embPatches.length > 0) {
    const byId = new Map<string, MemoryEntry>()
    for (const e of entries) byId.set(e.id, e)
    for (const p of embPatches) {
      const e = byId.get(p.id)
      if (e && !e.emb && !e.embedding) e.emb = p.emb
    }
  }
  rebuildVectorIndex()
  // BB13: replay usage deltas now that the final entry/tombstone/clear state is known —
  // skip tombstoned ids, anything at/before the clear epoch, and ids not in the window.
  usageMap.clear()
  if (pendingReinforce.length > 0) {
    const liveIds = new Set(entries.map(e => e.id))
    for (const r of pendingReinforce) {
      if (tombstones.has(r.id) || r.ts <= clearEpoch || !liveIds.has(r.id)) continue
      usageMap.set(r.id, (usageMap.get(r.id) ?? 0) + r.used)
    }
  }
  pendingReinforce = []
  // F10: persist the observed delete state device-locally, and replicate into THIS device's
  // own shard any tombstone it knows but hasn't recorded there yet — so a deletion survives
  // losing the peer/originating shard that first carried it. Pin epoch-cleared ids by
  // identity too, so the clear holds even if its clearedBefore line is later lost.
  for (const id of clearedByEpoch) tombstones.add(id)
  persistDeletesFloor()
  if (syncDir && memPath) {
    const toEmit = [...tombstones].filter(id => !ownTombstoned.has(id))
    if (toEmit.length > 0) appendShardLine(JSON.stringify({ clearedIds: toEmit }), 'replicate-tombstones')
  }
  if (corruptLinesSkipped > 0) recordAnomaly('corrupt-lines', `${corruptLinesSkipped} unparseable shard line(s) skipped on reload`)
  if (unreadableShards.length > 0) recordAnomaly('unreadable-shard', `${unreadableShards.length} shard file(s) could not be read on reload — their memories are NOT loaded`)
  bumpSearchGen() // Wave2: a reload can add/drop entries (peer sync) — don't serve stale cached results
  // OF-25: every entry with no vector (a background write whose vector never landed because the app quit first, or a
  // write made while the model was out) gets one, BACKFILL_BATCH at a time and only at idle (see vectorSweep).
  if (deferEmbeds) { vectorSweep = true; queueVectorless(BACKFILL_BATCH) }
}

// v1.26: an at-rest key handed in by the CALLER, already unwrapped. The memory store now runs in
// an Electron `utilityProcess`, and that child has no `safeStorage` (DPAPI / Keychain / libsecret
// are main-process-only) — so it cannot read its own key file. Main unwraps the key and injects it
// here. It MUST be a 32-byte AES-256 key: a short/garbage buffer is a caller bug, and silently
// falling back to the key file (which the child cannot open) would present a fully populated
// encrypted store as EMPTY — the single worst failure mode this module has. Fail loud.
function normalizeInjectedKey(k: Buffer | null | undefined): Buffer | null {
  if (k === undefined || k === null) return null
  if (!Buffer.isBuffer(k) || k.length !== 32) {
    throw new Error('initSwarmMemory: encKey must be a 32-byte Buffer (AES-256)')
  }
  return k
}

/** Retired keys main handed over: 32-byte Buffers only, each once. */
function normalizeRing(keys: Buffer[] | undefined): Buffer[] {
  const out: Buffer[] = []
  for (const k of keys ?? []) if (Buffer.isBuffer(k) && k.length === 32 && !out.some((x) => x.equals(k))) out.push(k)
  return out
}

export function initSwarmMemory(
  userDataPath: string,
  opts: { syncDir?: string | null; encKey?: Buffer | null; readKeys?: Buffer[]; keyProblem?: KeyFileProblem | null } = {},
): void {
  if (!userDataPath || typeof userDataPath !== 'string' || !path.isAbsolute(userDataPath)) {
    throw new Error('initSwarmMemory: absolute userDataPath required')
  }
  // Validated up-front, BEFORE any state is touched, so a bad key can't leave a half-initialised
  // store behind. Injected key material — even an injected null — is AUTHORITATIVE: main read the key
  // file with the only keychain there is, and this process must not second-guess it. A re-init that
  // passes no key (setVectorQuantization, setSyncDir) reuses what was injected for this data dir.
  const injectedKey = normalizeInjectedKey(opts.encKey)
  const resolved = path.resolve(userDataPath)
  if (opts.encKey !== undefined) {
    sessionKeys = { dir: resolved, encKey: injectedKey, readKeys: normalizeRing(opts.readKeys), keyProblem: opts.keyProblem ?? null }
  } else if (sessionKeys && sessionKeys.dir !== resolved) {
    sessionKeys = null
  }
  userDataDir = resolved
  legacyPath = path.join(resolved, 'swarm-memory.jsonl')
  initMemoryGraph(resolved)
  // Immediately after load is the ONLY safe window: compaction rewrites from the in-memory graph
  // and aborts if the file has changed since, so it has to run before this process appends. It
  // no-ops unless the log is both large and grossly redundant, which is rare — and it is what
  // stops an append-only file that reached 115 MB from growing forever.
  compactGraphLog()
  initMemoryAudit(resolved) // WP-E: local, on-by-default memory/learning audit rooted at the data dir
  deviceId = loadOrCreateDeviceId(resolved)
  // explicit opt wins; otherwise the persisted choice; otherwise local-only
  syncDir = opts.syncDir !== undefined ? (opts.syncDir || null) : readSyncConfig(resolved)

  entries.length = 0
  // reloadFrom() only runs when the shard file EXISTS, so a brand-new store would otherwise
  // inherit the previous store's counters and gate compaction on stale facts.
  ownShardLines = 0
  ownShardAddIds.clear()
  seenHashes.clear()
  tombstones.clear()
  clearEpoch = 0
  lockedShards = false
  unreadableShards = []
  activeShardBytes = -1
  initDegraded = false
  seq = 0
  embeddingsAvailable = null
  // Tier-1: honor the quantization gate and (re)build the packed store in the chosen mode BEFORE any
  // vectors are loaded/added, so a fresh dir gets it too.
  //
  // Precedence: an EXPLICIT choice (the Settings toggle, via setVectorQuantization) beats everything.
  // It has to: the previous line was `quantizeVectors = quantizeVectors || env`, a one-way latch that
  // could turn the flag ON but never OFF — so a user un-ticking the box in the UI would have been
  // silently ignored. Absent an explicit choice we fall back to the env var (the dev/bench escape
  // hatch) or whatever was already set in-process.
  quantizeVectors =
    quantizeExplicit !== null
      ? quantizeExplicit
      : quantizeVectors || process.env.TERMPOLIS_MEM_QUANTIZE === '1'
  vectorStore = newVectorStore()
  rowToEntry.clear()
  // Load the device key (and any retired ones) BEFORE reading, so ciphertext decrypts — otherwise
  // every encrypted line is skipped and a full store looks empty. It is the same key in every branch
  // below, the degraded fallback included.
  applyKeyMaterial()

  try {
    if (syncDir) {
      fs.mkdirSync(syncDir, { recursive: true })
      memPath = path.join(syncDir, `${deviceId}.jsonl`)
      restoreInterruptedSwaps(memPath) // before the existence check below can recreate it empty
      // One-time migration: seed this device's shard from the legacy local store
      // so existing memories join the synced set.
      if (!fs.existsSync(memPath)) {
        if (legacyPath && fs.existsSync(legacyPath)) {
          try { fs.copyFileSync(legacyPath, memPath) } catch { fs.writeFileSync(memPath, '') }
        } else {
          fs.writeFileSync(memPath, '')
        }
      }
      ensureTrailingNewline(memPath) // F27: heal a torn tail before any new append
      reloadFrom(shardFiles())
    } else {
      memPath = legacyPath
      restoreInterruptedSwaps(memPath) // before the existence check below can recreate it empty
      if (fs.existsSync(memPath)) { ensureTrailingNewline(memPath); reloadFrom(shardFiles()) }
      else fs.writeFileSync(memPath, '')
    }
  } catch (err) {
    // Real failure — sync folder offline/not-yet-mounted, perms broken, disk full, etc.
    // F5: do NOT null memPath for the whole session (that silently discards every write
    // while the API keeps reporting success). Degrade to the local legacy store so writes
    // still persist, and flag it so the UI can warn; sync re-attaches on a later init.
    recordSwarmError('swarmMemory.init.failed', err, { memPath })
    initDegraded = true
    recordAnomaly('degraded-init', 'memory init failed — degraded to the local fallback store')
    try {
      memPath = legacyPath
      if (memPath) {
        if (fs.existsSync(memPath)) { ensureTrailingNewline(memPath); reloadFrom(shardFiles()) }
        else fs.writeFileSync(memPath, '')
      }
    } catch (err2) {
      recordSwarmError('swarmMemory.init.localFallback.failed', err2, {})
      memPath = null
    }
  }
  loadForgotSet() // BB15: device-local forgot-set (anti-thrash for the 30-min re-ingest)
  maybeAutoEncrypt() // WP-F: default-ON transparent at-rest encryption for a local store
}

/** Forget the store, and resolve once every write it queued on the thread pool under its data folder (the audit log,
 *  through offMainFiles) has landed: a caller that removes the folder after awaiting this never races such a write. */
export function _resetForTests(): Promise<void> {
  const was = userDataDir
  memPath = null
  userDataDir = null
  legacyPath = null
  deviceId = ''
  syncDir = null
  entries.length = 0
  evictedAny = false
  seenHashes.clear()
  forgotSet.clear()
  usageMap.clear()
  supersedeChecked.clear()
  pendingReinforce = []
  tombstones.clear()
  tombstonedHashes.clear()
  clearEpoch = 0
  encKey = null
  readRing = []
  keyProblem = null
  ownLock = null
  sessionKeys = null
  lockedShards = false
  unreadableShards = []
  activeShardBytes = -1
  maxShardBytes = MAX_SHARD_BYTES
  ownShardLines = 0
  ownShardAddIds.clear()
  quantizeVectors = false
  quantizeExplicit = null // a reset must clear the explicit choice too, or it leaks across tests
  vectorStore = newVectorStore()
  rowToEntry.clear()
  hnsw = null
  hnswStale = false
  hnswDeletedSinceBuild = 0
  hnswAdds = 0
  hnswSaved = null
  archiveCache = null
  archiveCacheKey = ''
  archiveReadCount = 0
  archiveMigrations = 0
  hnswThreshold = 50_000
  hnswBuilding = false
  buildGen = 0
  hnswBuildDone = Promise.resolve()
  hnswYieldMs = 8
  hnswPending = []
  if (hnswRebuildTimer) clearTimeout(hnswRebuildTimer)
  hnswRebuildTimer = null
  hnswRebuildDelayMs = HNSW_REBUILD_DELAY_MS
  hnswBuildsStarted = 0
  seq = 0
  maxEntries = DEFAULT_MAX_ENTRIES
  embeddingsAvailable = null
  embedOverride = null
  dropEmbedQueue()
  deferEmbeds = false
  deferStats.kills = 0
  deferStats.landed = 0
  scrubFn = null
  scrubbedWrites = 0
  secretsRedacted = 0
  initDegraded = false
  corruptLinesSkipped = 0
  lockedLinesSkipped = 0
  fsyncCount = 0
  searchGen = 0
  searchCache.clear()
  lexicalIndex.clear()
  // Retire any in-flight background build: bumping the generation makes it drop its work at
  // its next chunk instead of repopulating the index a test just cleared.
  lexicalGen++
  lexicalReady = true // empty index — trivially complete
  lexicalBuildDone = Promise.resolve()
  lexBuildLive = null
  lexicalYieldMs = 8
  graphFusionEnabled = false
  prfEnabled = false
  _resetGraphForTests()
  return was ? offMainFiles.idleUnder(was) : Promise.resolve()
}

export function _setMaxEntriesForTests(n: number): void {
  maxEntries = n
}

export function _setHnswThresholdForTests(n: number): void {
  hnswThreshold = n
}

/** Override the build's frame-budget yield (ms). 0 ⇒ yield every insert, which
 *  forces the background (async) build path for deterministic tests. */
export function _setHnswYieldMsForTests(ms: number): void {
  hnswYieldMs = ms
}

/** Resolves when the in-flight background HNSW build (if any) has finished —
 *  lets tests assert on the built/persisted graph without racing the build. */
export function _whenHnswSettledForTests(): Promise<void> {
  return hnswBuildDone
}

/** True once a fresh HNSW graph is in place (searches use it; before this they
 *  fall back to brute-force). Lets tests prove the search didn't block on it. */
export function _isHnswReadyForTests(): boolean {
  return hnsw !== null && !hnswStale
}

/** How long a build that ended without a fresh graph waits before it starts again (OF-37). */
export function _setHnswRebuildDelayMsForTests(ms: number): void {
  hnswRebuildDelayMs = ms
}

/** How many background builds have started since the last reset. */
export function _hnswBuildsStartedForTests(): number {
  return hnswBuildsStarted
}

/** The ids of the graph's top `k` rows for `q`, or null when there is no graph. */
export function _hnswTopKForTests(q: number[], k: number): string[] | null {
  return hnsw ? hnsw.search(Float32Array.from(q), k).map((h) => (rowToEntry.get(h.row) as MemoryEntry).id) : null
}

// BB15: device-local forgot-set — hashes of cold message chunks we've forgotten from
// the hot window. Stored DEVICE-LOCAL (userData), NEVER in synced shards (a synced
// {forgot:hash} would silently delete data another device actively uses). Consulted by
// memoryHasHash so the 30-min idempotent re-ingest doesn't resurrect what we forgot.
const forgotSet = new Set<string>()
const FORGOT_CAP = 50_000

// BB13/BB14: in-memory usage counts (how often a memory was confirmed helpful), keyed
// by id. Persisted as additive CRDT-safe DELTA control lines `{reinforce:[{id,used,ts}]}`
// in the shard and replayed on reload (pendingReinforce holds the parsed deltas until
// the full entry/tombstone/clear state is known). Bounded by USAGE_MAP_CAP.
const usageMap = new Map<string, number>()
// WP-C: a memory whose NET feedback falls to this or below is filtered out of recall entirely
// (a strong "this was wrong, stop surfacing it" signal). Recoverable — positive feedback lifts it
// back above the threshold; the entry is NEVER deleted, only excluded from results while suppressed.
const SUPPRESS_THRESHOLD = -3
const USAGE_MAP_CAP = 50_000
let pendingReinforce: Array<{ id: string; used: number; ts: number }> = []
function forgotFile(): string | null { return userDataDir ? path.join(userDataDir, 'memory-forgot.json') : null }
function loadForgotSet(): void {
  forgotSet.clear()
  const f = forgotFile()
  if (!f) return
  try {
    if (fs.existsSync(f)) for (const h of JSON.parse(fs.readFileSync(f, 'utf8')) as string[]) forgotSet.add(h)
  } catch { /* missing/corrupt → empty set */ }
}
function persistForgotSet(): void {
  const f = forgotFile()
  if (!f) return
  try { fs.writeFileSync(f, JSON.stringify([...forgotSet])) } catch { /* best effort */ }
}

// Add a content hash to the device-local forgot-set (anti-re-ingest), bounded by FORGOT_CAP.
function rememberForgot(hash: string): void {
  if (!hash) return
  forgotSet.add(hash)
  while (forgotSet.size > FORGOT_CAP) {
    const oldest = forgotSet.values().next().value
    if (oldest === undefined) break
    forgotSet.delete(oldest)
  }
}

/** True if a chunk with this content hash is already stored OR was forgotten on this
 *  device (so re-ingest skips it — the anti-thrash prize of BB15). */
export function memoryHasHash(hash: string): boolean {
  // Wave2 (consolidation-forget-resurrected): a content-hash tombstone (from memoryDelete /
  // the "sleep" forget pass) must also count as "already accounted for", so the auto-indexer
  // doesn't re-ingest a memory the fleet just forgot (which would flap + thrash the shard).
  return typeof hash === 'string' && (seenHashes.has(hash) || forgotSet.has(hash) || tombstonedHashes.has(hash))
}

/**
 * BB15 cold-chunk predicate: a chunk is forgettable ONLY if it's a cold, untethered
 * transcript message — kind 'message', older than `minAgeMs`, with no tags and no
 * outgoing graph edges (never a note/decision/fact, never something linked). Pure.
 */
export function isForgettable(
  entry: { kind: string; ts: number; tags?: string[] },
  now: number,
  hasOutgoingEdges: boolean,
  minAgeMs = 14 * 86_400_000,
): boolean {
  return entry.kind === 'message'
    && now - entry.ts >= minAgeMs
    && (!entry.tags || entry.tags.length === 0)
    && !hasOutgoingEdges
}

/** Backfill project scope onto already-stored entries by content hash — used by re-ingest
 *  so legacy conversation chunks (written before `project` existed) become current-directory-
 *  recallable. F30: the backfill is now PERSISTED as an additive `{patch}` control line and
 *  re-applied on reload, so it survives relaunch/sync (it used to be RAM-only and vanish).
 *  Never overwrites an existing tag. Returns how many entries were patched. */
export function memoryPatchProjects(patches: Array<{ hash: string; project: string }>): number {
  if (!Array.isArray(patches) || patches.length === 0) return 0
  assertWritable()
  const byHash = new Map<string, MemoryEntry>()
  for (const e of entries) { if (e.hash && !e.project) byHash.set(e.hash, e) }
  let patched = 0
  for (const p of patches) {
    if (!p || typeof p.hash !== 'string') continue
    const slug = p.project ? normalizeProjectSlug(p.project) : ''
    if (!slug) continue
    const e = byHash.get(p.hash)
    if (e && !e.project) {
      e.project = slug
      const key = projectKeyOf(p.project)
      if (key && !e.projectKey) e.projectKey = key
      appendShardLine(JSON.stringify({ patch: { hash: p.hash, project: slug, ...(key && { projectKey: key }) } }), 'patch-project')
      patched++
    }
  }
  if (patched > 0) bumpSearchGen() // scope changed → invalidate cached searches
  return patched
}

/** Store stats for observability / UI: current count + the hot-window capacity, plus
 *  how many corrupt shard lines the last reload skipped (F28 — a shrinking store is no
 *  longer indistinguishable from "nothing was there"). */
export function memoryStats(): {
  count: number
  capacity: number
  corruptLinesSkipped: number
  /** F31: shard files the last reload could not read AT ALL (every memory in them is missing). */
  unreadableShards: string[]
} {
  return { count: entries.length, capacity: maxEntries, corruptLinesSkipped, unreadableShards: [...unreadableShards] }
}

/** What the packed vector store is actually costing, and what the other mode would cost. */
export interface VectorRamStats {
  vectors: number
  dim: number
  quantized: boolean
  /** Vector RAM in the CURRENT mode. */
  ramBytes: number
  /** What the same vectors cost as exact float32 (4 B/component) … */
  ramBytesFloat: number
  /** … and as int8 (1 B/component). */
  ramBytesInt8: number
}

/**
 * Live vector-RAM figures for the Memory dashboard.
 *
 * This exists so the quantization toggle can be a DECISION AID rather than a mystery switch:
 * nobody can answer "should I enable int8 quantization?" in the abstract, but anyone can answer
 * "do I want to trade an approximation for 120 MB?" once they can see the 120 MB.
 *
 * These vectors live in the MAIN process — the same thread that pumps the PTY — so the number
 * that matters is not disk, it is resident heap on the thread whose stalls surface as typing lag.
 */
export function vectorRamStats(): VectorRamStats {
  const vectors = vectorStore.size
  const dim = vectorStore.dimension
  return {
    vectors,
    dim,
    quantized: vectorStore.quantized,
    ramBytes: vectors * dim * (vectorStore.quantized ? 1 : 4),
    ramBytesFloat: vectors * dim * 4,
    ramBytesInt8: vectors * dim * 1,
  }
}

/**
 * Turn int8 quantization on or off and REBUILD the packed store in the new mode.
 *
 * Safe and lossless in both directions, which is the whole reason this can be a runtime toggle
 * instead of a migration: the JSONL on disk always holds EXACT floats. Turning it off restores full
 * precision; nothing was ever destroyed.
 *
 * On: the exact floats are in RAM right now, so the store is re-packed in place (repackVectors) — no
 * disk read at all. Off: an int8 row can't give the exact float back, so those are re-read from disk
 * through initSwarmMemory, the path taken at every launch. That re-init used to run WITHOUT the key
 * main injected: in the memory host it read an encrypted brain as empty, and the indexer then
 * re-appended the whole history to it in plaintext. It now keeps the session's key material
 * (sessionKeys), and only runs when the mode actually changes.
 *
 * The HNSW graph survives either way: it stores only ADJACENCY (row -> neighbour rows) plus a vector
 * accessor, the re-pack keeps every row number, and a reload validates the persisted graph against
 * an *entries* fingerprint that does not change here. A graph whose links were chosen with exact
 * float distances is, if anything, better than one built from int8 — which is why enabling this
 * LATER costs nothing and is mildly preferable to having shipped it on.
 */
export function setVectorQuantization(on: boolean): VectorRamStats {
  quantizeExplicit = on === true
  quantizeVectors = quantizeExplicit
  // Before the store exists this is a pure flag write: initSwarmMemory allocates in the chosen mode.
  if (!userDataDir || vectorStore.quantized === quantizeVectors) return vectorRamStats()
  if (quantizeVectors) repackVectors()
  else initSwarmMemory(userDataDir, { syncDir })
  return vectorRamStats()
}

/** Re-pack the vector store in the current mode, row for row, so every row number — and with them the
 *  row↔entry maps and the HNSW graph, in memory and on disk — stays valid. A stored row re-adds
 *  cleanly: it was already a normalised, non-zero vector of the right dimension. */
function repackVectors(): void {
  const next = newVectorStore()
  for (let r = 0; r < vectorStore.size; r++) next.add(vectorStore.get(r) as Float32Array)
  vectorStore = next
}

export interface MemoryDashboardStats {
  total: number
  capacity: number
  byType: Record<string, number>   // episodic / semantic / procedural / entity / summary (inferred)
  bySource: Record<string, number> // claude / codex / gemini / code / mneme / …
  lessons: number                  // semantic + procedural (the distilled, reusable knowledge)
  timeline: TimeBucket[]           // cumulative store growth over the last 12 weeks
  /** F31: shard files the last reload could not read at all. NON-ZERO means every number above is a
   *  floor, not the truth — the UI must say "couldn't load your brain", never "your brain is empty". */
  unreadableShards: number
  /** Decision 2: LOCKED. The same rule as unreadableShards: the numbers cover only what this key could
   *  open, so the UI must never call a locked brain empty. */
  locked: boolean
}

/** One row of the dashboard's live activity ticker. */
export interface ActivityRow { ts: number; op: string; type: string; detail: string }

/** Store composition for the Memory & Learning dashboard: counts over the hot
 *  window by cognitive type and by authoring source, plus the lesson total.
 *  Computed on demand from live state — no persistence, no side effects. */
export function memoryDashboardStats(): MemoryDashboardStats {
  const byType: Record<string, number> = {}
  const bySource: Record<string, number> = {}
  let lessons = 0
  const items: Array<{ ts: number; lesson: boolean }> = []
  for (const e of entries) {
    // Read-time cognitive classification (mnemeTypeInfer): most legacy entries carry
    // no explicit memoryType, so we project their real kind/source onto a facet instead
    // of dumping everything into "untyped". An explicitly-typed entry keeps its type.
    const t = inferMemoryType(e)
    byType[t] = (byType[t] || 0) + 1
    const s = e.source || e.agentId || 'unknown'
    bySource[s] = (bySource[s] || 0) + 1
    const lesson = isLessonType(t)
    if (lesson) lessons++
    items.push({ ts: e.ts, lesson })
  }
  const timeline = weeklyGrowth(items, Date.now(), 12)
  return {
    total: entries.length,
    capacity: maxEntries,
    byType,
    bySource,
    lessons,
    timeline,
    unreadableShards: unreadableShards.length,
    locked: ownLock !== null,
  }
}

/** The most recent memory operations, newest first — the dashboard's live ticker. Reads
 *  the tail of the store (newest entries) and labels each with the op that created it
 *  (index / ingest / reflect / write). Cheap: only formats the last handful. */
export function memoryRecentActivity(limit = 14): ActivityRow[] {
  const tail = entries.slice(Math.max(0, entries.length - limit * 6))
  const rows: ActivityRow[] = tail.map((e) => {
    const isCode = e.source === 'code' || e.agentId === 'code-index'
    const type = inferMemoryType(e)
    const op = activityOp({ source: e.source, kind: e.kind, lesson: isLessonType(type) })
    return { ts: e.ts, op, type, detail: `${e.source || e.agentId} · ${graphNodeLabel(e.content, isCode, e.kind)}` }
  })
  return rows.sort((a, b) => b.ts - a.ts).slice(0, limit)
}

/** A legible sample of the live knowledge graph for the dashboard's connections view:
 *  the densest subgraph (see memoryGraphSample.ts), each node labeled from its content
 *  and colored by inferred cognitive type. Computed on demand from live state. */
export function memoryGraphSample(opts: { limit?: number } = {}): GraphSample {
  const byId = new Map(entries.map((e) => [e.id, e]))
  const meta = (id: string): { label: string; type: ReturnType<typeof inferMemoryType> } | null => {
    const e = byId.get(id)
    if (!e) return null
    const isCode = e.source === 'code' || e.agentId === 'code-index'
    return { label: graphNodeLabel(e.content, isCode, e.kind), type: inferMemoryType(e) }
  }
  const raw = getAllEdges().map((e) => ({ from: e.from, to: e.to, relation: e.relation }))
  return sampleGraph(raw, meta, { limit: opts.limit ?? 160 })
}

/** The authoring source (agent) of a stored memory by id — for cross-agent
 *  attribution: who authored a memory that another agent later reused. Prefers
 *  the provenance `source` (claude/codex/gemini/mneme) over the writer id. */
export function memorySourceById(id: string): string | undefined {
  const e = entries.find((x) => x.id === id)
  return e ? (e.source || e.agentId) : undefined
}

/** AUTORELAY (1.63.6): one stored note by its exact id, for an automatic fresh session's handoff, which is
 *  found by the id the old session printed, never by a search. Null when there is no entry of that id. */
export function memoryNoteById(id: string): { content: string; ts: number; agentId: string } | null {
  if (typeof id !== 'string' || !id) return null
  const e = entries.find((x) => x.id === id)
  return e ? { content: e.content, ts: e.ts, agentId: e.agentId } : null
}

// ---- Write ----

export interface WriteInput {
  agentId: string
  kind: MemoryEntry['kind']
  content: string
  tags?: string[]
  taskId?: string
  source?: string
  project?: string                // raw cwd/path or slug — normalized on write
  hash?: string
  memoryType?: MemoryEntry['memoryType'] // Mneme cognitive facet (episodic/semantic/procedural/entity/summary)
  importance?: number             // 0..1 base salience — clamped on write
  originEpisode?: string          // task/session id a distilled lesson was derived from
  ts?: number                     // optional backdate (ingestion / tests); defaults to Date.now()
  codeRefs?: CodeRef[]            // v1.23 C2 — structured code anchors (the memory<->code bridge)
}

// Auto-link only high-signal kinds so the knowledge graph stays meaningful (not
// flooded by transcript/code chunks); each links to its top-K nearest neighbours.
const AUTO_LINK_KINDS = new Set<MemoryEntry['kind']>(['decision', 'fact', 'result'])
const AUTO_LINK_K = 3
// v1.23 C7 — a minimum-cosine floor on the auto-link so curated writes stop accreting weak
// `relates-to` edges (the old `score > 0` gate minted an edge for ANY positive similarity, which
// inflated the graph with low-signal links redundant with the vector index). Below densify's 0.6
// but well above noise, so genuine relations still form.
const AUTO_LINK_MIN_COSINE = 0.35
// BB16: densify the bulk (message/note) too, but ONLY on a genuinely tight relation —
// a single best neighbour at high cosine — so the graph grows without flooding.
const DENSIFY_KINDS = new Set<MemoryEntry['kind']>(['message', 'note'])
const DENSIFY_MIN_COSINE = 0.6

/** Stable content-addressed hash for a memory's text — the key we use to skip
 *  storing the same information twice (in the vector store AND in the on-disk
 *  log). We normalize Unicode form and collapse/trim whitespace so trivially
 *  different copies (reflowed, padded) of the same text map to one entry. Case
 *  is preserved so we never merge genuinely distinct content. */
export function contentHash(content: string): string {
  // F25: normalize Unicode form and strip trailing whitespace per line + trailing blank
  // lines, but PRESERVE internal newlines/indentation — otherwise whitespace-significant
  // content (Python, YAML, diffs, Markdown fences, ASCII tables) false-dedups into a
  // different snippet and the second, genuinely-distinct write is silently dropped.
  // normalizeNewlines FIRST: the per-line strip below only removes [ \t]+, so a CRLF file kept a \r
  // at every line end and hashed differently than the same content saved with LF — the cross-machine
  // dedup miss this store's sync is supposed to prevent. See lineEndings.ts.
  const normalized = normalizeNewlines((content || '').normalize('NFC')).split('\n').map((l) => l.replace(/[ \t]+$/, '')).join('\n').replace(/\n+$/, '')
  return crypto.createHash('sha256').update(normalized).digest('hex')
}

/** WP-D: dedup key for an ENTITY node, SCOPED by projectKey so a same-named entity in two different
 *  repos (e.g. `parse` in repoA vs repoB) becomes a DISTINCT node instead of collapsing into one
 *  shared node — which used to manufacture false cross-repo connections. Only the dedup HASH is
 *  scoped; the entity's CONTENT stays the bare name (recall and `entities:[content]` must stay
 *  clean). With no projectKey this is exactly contentHash(name), so unscoped/global entities are
 *  byte-for-byte unchanged. The space + 16-hex projectKey suffix won't realistically collide. */
// Known code file extensions we canonicalize away so a file entity ("parser.ts") and its symbol
// entity ("parser") resolve to one node. Applied ONLY to a single token (no internal whitespace),
// so an extension is never stripped from the middle of a phrase.
const CODE_EXT_RE = /\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|rb|cpp|cc|cxx|hpp|cs|swift|kt|kts|php|scala|lua|dart|h|c|m|mm)$/

/** Tier-2 entity resolution: canonical form of an entity name for DEDUP only (the stored/displayed
 *  content keeps the original name). CONSERVATIVE by design — it merges high-confidence aliases:
 *    - Unicode/whitespace normalization + lowercasing ("Parser" == "parser")
 *    - a leading article the/a/an ("the parser" == "parser")
 *    - a trailing code file extension on a bare token ("parser.ts" == "parser", "src/x.py" == "src/x")
 *  It deliberately does NOT fold plurals ("parser" != "parsers") or separator/case styles
 *  ("parse_tree" != "parseTree"), which would risk collapsing genuinely distinct entities. */
export function canonicalEntityName(name: string): string {
  let n = (name || '').normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim()
  n = n.replace(/^(the|a|an) /, '')
  if (n.length > 0 && !/\s/.test(n)) n = n.replace(CODE_EXT_RE, '')
  return n
}

export function entityDedupHash(name: string, projectKey?: string): string {
  const n = canonicalEntityName(name)
  return projectKey ? contentHash(`${n} ${projectKey}`) : contentHash(n)
}

/** v1.23 C2 — the reverse side of the memory<->code bridge: every memory anchored to a code
 *  symbol or file. Matches a symbol id, a symbol name, a full file path, or a bare filename
 *  against each entry's codeRefs. Optionally repo-scoped. Newest first. This is what lets
 *  "what do we know about this function?" and the issue->location predictor cross from code to
 *  memory without traversing the disjoint id spaces. */
/** v1.23 C7 — the knowledge graph's edge mix by relation (causal/supersedes/entity vs the damped
 *  relates-to/follows co-occurrence). Surfaced so the memory dashboard can show the high-signal
 *  ratio. Thin passthrough to the graph so callers don't import memoryGraph directly. */
export function memoryGraphRelationStats(): Record<string, number> {
  return graphRelationStats()
}

export function symbolHistory(query: string, projectKey?: string): MemoryEntry[] {
  const q = (query ?? '').trim()
  if (!q) return []
  const base = q.split(/[\\/]/).pop() || q
  const out: MemoryEntry[] = []
  for (const e of entries) {
    const refs = e.codeRefs
    if (!refs || refs.length === 0) continue
    const hit = refs.some(
      (r) =>
        (!projectKey || r.projectKey === projectKey) &&
        (r.symbolId === q || r.symbol === q || r.file === q || (!!r.file && (r.file.split(/[\\/]/).pop() || '') === base)),
    )
    if (hit) out.push(e)
  }
  return out.sort((a, b) => b.ts - a.ts)
}

// ---- v1.23 C4: the weave (background connection-miner) reads these three seams ----

/** Durably stamp resolved code anchors onto an existing memory that lacked them — the weave
 *  bridge miner backfilling older memories that predate the C2 write-time stamping. Mutates the
 *  hot-window entry AND appends a control line so it survives reload/sync; a later compaction
 *  bakes it into the add via the mutated entry. No-op if the entry is gone or already anchored. */
export function backfillCodeRefs(id: string, refs: CodeRef[]): void {
  if (!id || !Array.isArray(refs) || refs.length === 0) return
  assertWritable()
  const e = entries.find((x) => x.id === id)
  if (!e || (e.codeRefs && e.codeRefs.length > 0)) return
  e.codeRefs = refs
  try { appendShardLine(JSON.stringify({ codeRefsPatch: { id, codeRefs: refs } }), 'codeRefsPatch') } catch { /* best effort */ }
  bumpSearchGen()
}

/** A code chunk's content is `${filePath}:${start}-${end}\n${body}` (chunkCode) — the same
 *  convention memoryPruneCodePath keys off. Recover the file so the weave's `explains` miner
 *  has an anchor on the CODE side of the bridge. */
function codeChunkFile(e: MemoryEntry): string | undefined {
  if (e.source !== 'code' || typeof e.content !== 'string') return undefined
  const nl = e.content.indexOf('\n')
  const m = /^(.*):\d+-\d+$/.exec(nl === -1 ? e.content : e.content.slice(0, nl))
  return m ? m[1] : undefined
}

/** A bounded, newest-first sample of high-signal embedded memories for the weave miner (raw
 *  message chatter excluded). Entity nodes expose their name as `entities` so the bridge miner
 *  can resolve them to code. */
export function weaveCandidates(limit = 300): WeaveEntry[] {
  const out: WeaveEntry[] = []
  for (let i = entries.length - 1; i >= 0 && out.length < limit; i--) {
    const e = entries[i]
    if (e.kind === 'message') continue
    out.push({
      id: e.id,
      kind: e.kind,
      memoryType: e.memoryType,
      source: e.source,
      projectKey: e.projectKey,
      entities: e.memoryType === 'entity' ? [e.content] : undefined,
      hasCodeRefs: !!(e.codeRefs && e.codeRefs.length),
      // v1.25 — anchors for the Weave's `explains` miner (the code<->purpose bridge). The
      // miner gates on BOTH cosine similarity and a shared file/symbol anchor, so without
      // these two fields projected it runs but can never anchor, and mints zero edges.
      codeRefs: e.codeRefs, // the SEMANTIC side's anchor (stamped at write time by mnemeGround)
      filePath: codeChunkFile(e), // the CODE side's anchor
    })
  }
  return out
}

/** Cross-store nearest neighbours of a memory (by its packed embedding), each tagged with its
 *  repo key so the miner can gate on CROSS-repo. Empty when the memory has no packed vector. */
export function weaveNeighbours(id: string, k = 6): WeaveNeighbour[] {
  // Newest first: the weave asks about the newest memories, so this stops within a few hundred steps
  // instead of walking the whole store from the oldest end.
  let self: MemoryEntry | undefined
  for (let i = entries.length - 1; i >= 0; i--) if (entries[i].id === id) { self = entries[i]; break }
  if (!self) return []
  const row = entryRow.get(self)
  const v = row !== undefined ? vectorStore.get(row) : null
  if (!v) return []
  // The repo key comes off the hit's own entry. This used to rebuild an id->entry Map of the WHOLE
  // store per call (~40 ms at 200k memories, x300 candidates per idle pass) just to read it back.
  return nearestNeighbours(Array.from(v), k, id).map((n) => ({ id: n.id, score: n.score, projectKey: n.projectKey }))
}

export async function memoryWrite(input: WriteInput): Promise<MemoryEntry> {
  const of25a = of25Now() // OF25-PREBURST (never lands): the write's phases on the host thread
  if (!input || typeof input.content !== 'string' || !input.content.trim()) {
    throw new Error('memoryWrite: content required')
  }
  assertWritable()
  // WPA: an 8.3 short spelling of the folder is stored under its long name's key (only the parts that look short, each by a folder listing).
  if (hasShortPart(input.project)) input = { ...input, project: await expandShortPath(input.project as string) }
  const kind = input.kind || 'note'
  const projectSlug = input.project ? normalizeProjectSlug(input.project) : ''
  const projectKey = input.project ? projectKeyOf(input.project) : undefined // F19
  // WP-G: scrub secrets out FIRST — ahead of the hash, the embed and the persist — so the
  // JSONL, the content hash and the vector all carry the REDACTED text. A secret that reaches
  // the brain isn't merely at rest on disk: recall would later re-inject it into another
  // agent's context. With no scrubber installed (or the setting off) this is a byte-for-byte
  // no-op and the content is stored exactly as written.
  const scrub = scrubContent(input.content)
  const truncated = scrub.content.length > MAX_CONTENT
  const content = truncated ? scrub.content.slice(0, MAX_CONTENT) : scrub.content

  // De-duplicate by content so the same information never lands twice — not in
  // the packed vector store, not in the JSONL on disk. Ingestion supplies its
  // own source-scoped hash (idempotent re-ingest of a transcript/file); direct
  // writes get a content hash. A hit returns the already-stored entry and skips
  // the embed + persist + index work entirely (the Memex content-addressed win).
  // F14: hash over the ORIGINAL (untruncated) content so a corrected/identical long
  // note dedups to one entry instead of proliferating truncated fragments. WP-G: over the
  // SCRUBBED text, so re-pasting the same note with a rotated key dedups to one redacted entry.
  // A held-back lesson (the substance gate's middle band) hashes in a space of its own: an agent that writes the same sentence as a
  // note of its own meant it to be found, and a lesson stored before 1.55 with these words is being shown. De-duplicated into the hidden
  // row, the note would be hidden with it, and its tag would be lost at the next restart (a dedup merge is held in memory only).
  const heldBack = !input.hash && isCandidate({ tags: input.tags, agentId: input.agentId || 'unknown' })
  const effectiveHash = input.hash || (heldBack ? CANDIDATE_HASH_PREFIX : '') + contentHash(scrub.content)
  if (seenHashes.has(effectiveHash)) {
    const existing = entries.find(e => e.hash === effectiveHash)
    if (existing) {
      // F15: a dedup hit must not silently discard the new call's scoping metadata — the
      // agent believes it filed the note under THIS project/tags/task. Backfill what's missing.
      let changed = false
      if (!existing.project && projectSlug) { existing.project = projectSlug; changed = true }
      // The substance gate's hold-back mark is the one tag that is not scoping metadata: added to a row that did not have it, it would
      // take away a lesson that was being shown (a resumed session derives the same sentence again). A row is held back when it
      // is WRITTEN so, never by a later write of the same words. (A row that has the mark keeps it through the merge below, so the
      // mark is never one of the tags to merge in.)
      const incoming = (Array.isArray(input.tags) ? input.tags : []).filter((t) => t !== CANDIDATE_TAG) // memory_write hands `tags` over as the model sent it
      if (incoming.length > 0) {
        const merged = Array.from(new Set([...(existing.tags || []), ...incoming])).slice(0, 20)
        if (merged.length !== (existing.tags?.length ?? 0)) { existing.tags = merged; changed = true }
      }
      if (!existing.taskId && input.taskId) { existing.taskId = input.taskId; changed = true }
      // Writing a replaced memory again says it holds after all: it comes back, and the pair is released
      // for good (the idle supersede pass will not draw it again).
      if (releaseSupersedes(existing.id, 'replaced') > 0) changed = true
      if (changed) bumpSearchGen() // scoping changed → invalidate cached searches
      await backfillVectorIfMissing(existing) // F18: upgrade a vector-less entry now that the embedder is back
      return existing
    }
  }

  const entry: MemoryEntry = {
    id: `mem-${Date.now()}-${++seq}-${crypto.randomBytes(3).toString('hex')}`,
    ts: Math.min(input.ts ?? Date.now(), Date.now() + MAX_CLOCK_SKEW_MS), // Wave2: clamp a future ts so it can't dominate ranking/list forever

    agentId: input.agentId || 'unknown',
    kind,
    content,
    ...(input.tags && input.tags.length > 0 && { tags: input.tags.slice(0, 20) }),
    ...(input.taskId && { taskId: input.taskId }),
    ...(input.source && { source: input.source }),
    ...(projectSlug && { project: projectSlug }),
    ...(projectKey && { projectKey }),
    ...(input.memoryType && { memoryType: input.memoryType }),
    ...(typeof input.importance === 'number' && { importance: Math.min(1, Math.max(0, input.importance)) }),
    ...(input.originEpisode && { originEpisode: input.originEpisode }),
    ...(input.codeRefs && input.codeRefs.length > 0 && { codeRefs: input.codeRefs }),
    hash: effectiveHash,
  }

  // OF-25: in the memory host, a background-lane write (ingest, notes, reflection, code index: nobody waits on its vector) is
  // persisted at once without one; the vector is embedded later, while nobody types, and lands as an embPatch line.
  const deferVector = deferEmbeds && inBackgroundEmbeds() && embeddingsAvailable !== false
  // Opportunistic embedding — swallow any failure silently
  const of25e = of25Now()
  of25Span('mw:pre', of25a, of25e)
  if (!deferVector) {
    try {
      const emb = await embed(content, false)
      if (emb) entry.embedding = emb
    } catch { /* ignore */ }
  }
  const of25p = of25Now()
  of25Span('mw:embed', of25e, of25p)

  // F17: the dedup check above ran BEFORE the embed await yielded the event loop, so a
  // concurrent write of identical content could have interleaved. Re-check now (no await
  // between here and the insert) so two racing writers can't both land the same content.
  if (seenHashes.has(effectiveHash)) {
    const existing = entries.find(e => e.hash === effectiveHash)
    if (existing) return existing
  }

  const durable = persist(entry) // disk gets the full entry incl. embedding, BEFORE we pack it
  const of25i = of25Now()
  of25Span('mw:persist', of25p, of25i)

  // Keep a lean copy in the hot window: its EMBED_DIM vector moves to the packed
  // store and the number[] is freed (the memory win). Return the ORIGINAL (with
  // embedding) so the write contract still exposes it.
  const stored: MemoryEntry = { ...entry }
  indexEntryVector(stored)
  lexicalIndex.add(stored.id, stored.content) // BB1: keep the lexical index in sync
  entries.push(stored)
  // F6: only guard the dedup hash once the write actually reached disk — a swallowed
  // append failure can then be retried by an identical re-write instead of being masked.
  if (durable && stored.hash) seenHashes.add(stored.hash)
  if (entries.length > maxEntries) {
    const dropped = entries.shift()
    evictedAny = true // Tier-2: hot-window overflow — disk may hold entries outside RAM
    if (dropped) {
      if (dropped.hash) { seenHashes.delete(dropped.hash); rememberForgot(dropped.hash) } // Wave2: evicted content must not re-ingest
      lexRemove(dropped.id)
      const r = entryRow.get(dropped)
      if (r !== undefined) rowToEntry.delete(r) // its packed row is now dead
    }
  }
  // BB10: trims leave orphaned vectors; compact them out IN MEMORY (no disk re-read)
  // once they exceed ~45% of the store, replacing the old full reloadFrom.
  const orphans = vectorStore.size - rowToEntry.size
  if (orphans > 0 && orphans / vectorStore.size > 0.45 && !hnswBuilding) compactVectorStore()

  bumpSearchGen() // a new entry invalidates cached searches
  if (deferVector) enqueueVector(stored)
  const of25u = of25Now()
  of25Span('mw:index', of25i, of25u)
  // WP-E: audit what the brain stored (secret-redacted preview; full content stays only in the store). No preview for a
  // row the product holds back from agents (a candidate lesson) or promises to take out whole (an imported note): the
  // audit file is plain text and would keep their words after the row is gone.
  if (durable) auditMemory({ event: 'write', id: stored.id, kind: stored.kind, agentId: stored.agentId, preview: isCandidate(stored) || isClaudeNote(stored) ? '' : redactPreview(stored.content) })
  const of25l = of25Now()
  of25Span('mw:audit', of25u, of25l)

  if (entry.embedding) linkNeighbours(entry, entry.embedding)
  of25Span('mw:link', of25l, of25Now())
  if (!durable) entry.durable = false // F6: surface a non-durable write so the API doesn't lie
  if (truncated) { entry.truncated = true; entry.originalChars = input.content.length } // F14
  // WP-G: report the scrub on the RETURNED entry only (set after `stored` was copied and after
  // persist(), so it never reaches the hot window or the disk) — the caller writes the audit.
  if (scrub.hits > 0) entry.scrubbed = scrub.hits
  return entry
}

// Knowledge graph: auto-link a curated memory to its nearest neighbours so the
// graph grows passively as you work. High-value kinds only (transcript/code
// chunks would flood it; the agent can still link anything via memory_link).
// OF-25: also run when a deferred vector lands, with that vector.
function linkNeighbours(entry: MemoryEntry, vec: number[]): void {
  if (AUTO_LINK_KINDS.has(entry.kind)) {
    try {
      // Side-effect-free neighbour lookup: reuse the embedding we just computed and
      // scan the packed store directly, so growing the graph never kicks an HNSW
      // (re)build or a disk-persist — those stay owned by memorySearch alone.
      for (const n of nearestNeighbours(vec, AUTO_LINK_K, entry.id)) {
        if (n.score < AUTO_LINK_MIN_COSINE) continue // C7: floor out weak, low-signal auto-links
        addMemoryEdge({ from: entry.id, to: n.id, relation: 'relates-to', weight: n.score, createdBy: 'auto', ts: entry.ts })
      }
    } catch { /* best effort — linking never blocks a write */ }
  } else if (DENSIFY_KINDS.has(entry.kind)) {
    // BB16: link a message/note chunk to its single best neighbour, but only when
    // the relation is genuinely tight (cosine >= 0.6) — densifies the bulk without
    // flooding the graph. Idempotent via upsertEdge; never blocks a write.
    try {
      const [n] = nearestNeighbours(vec, 1, entry.id)
      if (n && n.score >= DENSIFY_MIN_COSINE) {
        addMemoryEdge({ from: entry.id, to: n.id, relation: 'relates-to', weight: n.score, createdBy: 'auto', ts: entry.ts })
      }
    } catch { /* best effort */ }
  }
}

// Append one raw JSON line to this device's shard, encrypting it at rest when a key
// is set. Returns whether the bytes reached disk so callers can stop pretending a
// failed write succeeded (F6). F26: `fsync` forces the OS to flush before returning,
// so a power loss right after can't roll back an acknowledged high-value write.
function appendShardLine(raw: string, ctx: string, opts: { fsync?: boolean } = {}): boolean {
  // LOCKED (Decision 2): every public writer refuses before it gets here; this is the backstop, so no
  // path can ever put a plaintext line, or one under the wrong key, into a log we can't read.
  if (!memPath || ownLock) return false
  const line = (encKey ? encryptLine(encKey, raw) : raw) + '\n'
  const bytes = Buffer.byteLength(line)
  rotateShardIfNeeded(bytes) // F31: roll over BEFORE the write, so this line's id belongs to the new shard
  try {
    if (opts.fsync) {
      const fd = fs.openSync(memPath, 'a')
      try { fs.appendFileSync(fd, line); fs.fsyncSync(fd); fsyncCount++ } finally { fs.closeSync(fd) }
    } else {
      fs.appendFileSync(memPath, line)
    }
    ownShardLines++ // keep the compaction gate answerable without reading the file back
    if (activeShardBytes >= 0) activeShardBytes += bytes
    return true
  } catch (err) {
    // Append failure means this swarm fact never reaches disk — agents would lose
    // context on next launch. Surface it AND report non-durability to the caller.
    recordSwarmError('swarmMemory.persist.failed', err, { entryId: ctx })
    return false
  }
}

// F26: curated knowledge (decision/fact/result) is fsync'd; bulk transcript/code
// chunks (message/note) trade durability for throughput on a big ingest pass.
const FSYNC_KINDS = new Set<MemoryEntry['kind']>(['decision', 'fact', 'result'])

/**
 * The append path's line format.
 *
 * The compact encoding has shipped since v1.28 and decodeEmbedding has always understood both
 * forms, but the only writers of it were compaction — gated off on a healthy store — and export.
 * The one-time migration meant to convert the append path
 * (docs/superpowers/specs/2026-07-16-packed-vector-encoding-design.md) was never built, so every
 * line ever appended carried 384 JSON decimals: ~3.8 KB where ~2 KB would do, which is roughly
 * half of a multi-gigabyte store spent spelling out a float32 in base ten.
 *
 * serializeEntry cannot do this job: it reads the vector from vectorStore, and persist() runs
 * BEFORE the entry is packed into it, while `embedding` is still on the entry itself. Writing
 * `{...e, emb}` there would emit the vector TWICE.
 *
 * Total by construction — a malformed vector falls back to the old line rather than throwing.
 * Durability outranks bytes: a weird embedding costs disk, a thrown encoder costs the memory.
 */
export function packEntryLine(entry: MemoryEntry): string {
  const vec = (entry as { embedding?: unknown }).embedding
  if (!Array.isArray(vec) || vec.length === 0) return JSON.stringify(entry)
  try {
    const { embedding: _drop, ...rest } = entry as MemoryEntry & { embedding?: unknown }
    return JSON.stringify({ ...rest, emb: encodeEmbedding(vec as ArrayLike<number>) })
  } catch {
    return JSON.stringify(entry)
  }
}

function persist(entry: MemoryEntry): boolean {
  const ok = appendShardLine(packEntryLine(entry), entry.id, { fsync: FSYNC_KINDS.has(entry.kind) })
  // Record that THIS device contributed this id. The compaction gate needs it to work out how
  // much of our own shard is still live -- without which it has to re-read and re-decrypt the
  // whole file just to find out, which is the 4.4-second freeze this all exists to kill.
  if (ok) ownShardAddIds.add(entry.id)
  return ok
}

// Atomic whole-file write: temp + fsync + rename, so a crash or a concurrent cloud-sync
// read during a full-file rewrite can never leave a truncated or half-written file. The
// original is untouched until the rename, so a failure loses nothing (F7/F33).
function atomicWriteFile(target: string, data: string): void {
  const tmp = target + '.tmp'
  const fd = fs.openSync(tmp, 'w')
  try { fs.writeFileSync(fd, data); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
  try {
    fs.renameSync(tmp, target)
  } catch (err) {
    // Windows can reject a rename over an existing/locked target — unlink then rename
    // (the contextPinStore fallback). On any failure, drop the temp and surface.
    try { fs.rmSync(target, { force: true }); fs.renameSync(tmp, target) }
    catch (err2) { try { fs.rmSync(tmp, { force: true }) } catch { /* ignore */ } throw err2 }
  }
}

/**
 * Atomic whole-file write from LINES -- without ever building one giant string.
 *
 * compactSelfShard used to finish with `atomicWriteFile(memPath, out.join('\n') + '\n')`, which
 * materialises the ENTIRE shard as a single JS string. V8 caps a string at MAX_STRING_LENGTH --
 * 536,870,888 chars (512 MB) on 64-bit -- and a real store here is already 450 MB. That is 12%
 * of headroom.
 *
 * Cross it and `join()` throws RangeError. The 30-minute compaction timer catches and swallows
 * it, so compaction would SILENTLY never run again -- forever -- while the shard grew without
 * bound. A failure with no error message anywhere is the worst kind there is, and this one
 * strands the whole store.
 *
 * Writing incrementally has no cap and costs nothing. Same bytes, same atomicity (temp + fsync +
 * rename), same durability -- it simply never asks V8 for a half-gigabyte string.
 */
function atomicWriteLines(target: string, lines: string[]): void {
  const tmp = target + '.tmp'
  const fd = fs.openSync(tmp, 'w')
  try {
    // Batch so we are not doing a syscall per line, while never holding more than a few MB.
    const CHUNK = 4 * 1024 * 1024
    let buf = ''
    for (const line of lines) {
      buf += line + '\n'
      if (buf.length >= CHUNK) { fs.writeFileSync(fd, buf); buf = '' }
    }
    if (buf) fs.writeFileSync(fd, buf)
    fs.fsyncSync(fd)
  } finally { fs.closeSync(fd) }
  try {
    fs.renameSync(tmp, target)
  } catch (err) {
    // Windows can reject a rename over an existing/locked target -- unlink then rename.
    try { fs.rmSync(target, { force: true }); fs.renameSync(tmp, target) }
    catch (err2) { try { fs.rmSync(tmp, { force: true }) } catch { /* ignore */ } throw err2 }
  }
}

// F27: guarantee JSONL frame integrity. A crash mid-append can leave the shard ending
// in a truncated, newline-less line; the NEXT append would then land on that same
// physical line and corrupt an otherwise-good record. If the file doesn't end in '\n',
// terminate the torn line so a torn tail costs at most the torn entry, never the next.
function ensureTrailingNewline(p: string): void {
  try {
    const size = fs.statSync(p).size
    if (size === 0) return
    const fd = fs.openSync(p, 'r')
    let last = 0x0a
    try { const b = Buffer.alloc(1); fs.readSync(fd, b, 0, 1, size - 1); last = b[0] } finally { fs.closeSync(fd) }
    if (last !== 0x0a) fs.appendFileSync(p, '\n')
  } catch { /* best effort — a repair failure must never block init */ }
}

// ---- Packed vector index helpers ----

// Move a real (EMBED_DIM) embedding into the packed store and free the number[]
// from RAM. Non-EMBED_DIM vectors are left on the entry for the per-object path.
// --- on-disk vector codec (v1.28) ---------------------------------------------------------------
// The vector used to be written as a JSON DECIMAL ARRAY: `Array.from(Float32Array)` renders 384
// numbers like 0.023456789012345678 — ~7.7 KB of text per memory. That was ~85% of every line and
// ~100% of the store's growth (13 KB/memory — which is what crossed V8's 512 MiB string limit and
// crash-looped v1.27.4), and it cost 1,493 ms of EVERY launch just to JSON.parse ~36M floats back.
// Measured at the real 93,988 entries: legacy 1,493 ms vs packed 178 ms — 8.4x. So: write the raw
// f32 bytes as base64 instead.
//
// f32 and deliberately NOT int8: int8 would be ~12x smaller and v1.24 measured recall@10 identical,
// but that was IN-MEMORY search with the f32 source still on disk as ground truth. Quantising the
// CANONICAL on-disk form destroys the originals irreversibly and forecloses any future model or
// reranker that wants the precision. int8 stays a runtime choice (setVectorQuantization).
//
// Endianness: Float32Array uses platform order. Every target (x64/arm64, Win/mac/Linux) is
// little-endian, so a shard stays readable across the machines this syncs between.

/** Encode a vector as base64 of its raw Float32Array bytes — the on-disk form since v1.28. */
export function encodeEmbedding(vec: ArrayLike<number>): string {
  const f = vec instanceof Float32Array ? vec : Float32Array.from(vec)
  return Buffer.from(f.buffer, f.byteOffset, f.byteLength).toString('base64')
}

/**
 * The vector off a parsed entry, from EITHER on-disk form — packed `emb` or legacy `embedding`.
 * Returns null when absent or the wrong dimension; the caller then leaves the entry vectorless and
 * the existing backfill re-embeds it (which is also how a downgrade to <=1.27.x self-heals).
 *
 * The packed branch copies into a fresh Uint8Array before viewing it as f32: Buffer.from(base64)
 * can land at any offset inside Node's shared pool, and Float32Array demands a 4-byte-aligned
 * byteOffset — viewing the pooled buffer directly throws RangeError on unlucky allocations. The copy
 * is 1.5 KB of memcpy, still ~8x cheaper than parsing 384 decimals.
 */
export function decodeEmbedding(entry: { emb?: unknown; embedding?: unknown }): ArrayLike<number> | null {
  const packed = entry.emb
  if (typeof packed === 'string' && packed.length > 0) {
    try {
      const buf = Buffer.from(packed, 'base64')
      if (buf.byteLength !== EMBED_DIM * 4) return null // wrong dim / truncated → re-embed, don't guess
      const bytes = new Uint8Array(buf.byteLength)
      bytes.set(buf)
      return new Float32Array(bytes.buffer)
    } catch {
      return null
    }
  }
  const legacy = entry.embedding
  if (Array.isArray(legacy) && legacy.length === EMBED_DIM) return legacy as number[]
  return null
}

function indexEntryVector(entry: MemoryEntry): void {
  const vec = decodeEmbedding(entry)
  if (!vec) return
  const row = vectorStore.add(vec)
  if (row < 0) return
  rowToEntry.set(row, entry)
  entryRow.set(entry, row)
  delete entry.embedding
  delete entry.emb // both on-disk forms freed — the vector lives in the packed store now
  if (hnswBuilding) hnswPending.push(row) // OF-37: the build inserts it (if still live) before it publishes
  if (hnsw && !hnswStale) { hnsw.add(row); hnswAdds++ }        // keep the graph fresh incrementally
  else if (vectorStore.size >= hnswThreshold) hnswStale = true // crossed the threshold → (re)build on next search
}

// F18: an entry stored while the embedder was down carries no packed vector, so it is
// reachable ONLY by lexical/BM25 overlap — never by semantic similarity — and dedup
// otherwise blocks it from ever being re-embedded. If the embedder is back and this entry
// lacks a vector, embed + index it so it becomes first-class semantically recallable.
async function backfillVectorIfMissing(entry: MemoryEntry): Promise<void> {
  if (entryRow.has(entry)) return                                                       // already packed
  // decodeEmbedding, not entry.embedding: since v1.28 the on-disk vector arrives as `emb` (base64).
  // Reading the legacy field alone would see nothing here and re-embed EVERY packed entry.
  if (decodeEmbedding(entry)) { indexEntryVector(entry); bumpSearchGen(); return }
  if (entry.embedding || entry.emb) return                                              // present but wrong dim — leave it, don't re-embed blind
  if (embeddingsAvailable === false) return
  if (deferEmbeds) { enqueueVector(entry); return } // OF-25: the host embeds it when nobody types, and persists it
  try {
    const emb = await embed(entry.content, false)
    if (emb && emb.length === EMBED_DIM) { entry.embedding = emb; indexEntryVector(entry); bumpSearchGen() }
  } catch { /* best effort — a backfill failure never breaks the write */ }
}

/** F18 / OF-25: queue the newest `max` hot-window entries that have no vector (written during a model outage, or a
 *  background write whose vector never landed because the app quit first) to be embedded while nobody types, each
 *  vector persisted as an embPatch line. Returns how many it queued. One bounded batch: the sweep that takes every such
 *  entry in batches is the one a load starts (vectorSweep). */
export function memoryBackfillVectors(max = BACKFILL_BATCH): number {
  noVector = new WeakSet() // an explicit pass tries again the entries an earlier pass got no vector for
  return queueVectorless(max)
}

/** Queue up to `max` of the newest entries with no vector, skipping the ones this sweep already got no vector for. */
function queueVectorless(max: number): number {
  if (embeddingsAvailable === false) return 0
  let queued = 0
  for (let i = entries.length - 1; i >= 0 && queued < max; i--) {
    // `|| e.emb`: an entry carrying a packed vector that failed to decode (wrong dim / truncated)
    // still HAS a vector field — same as the legacy branch, leave it rather than silently re-embed.
    if (enqueueVector(entries[i])) queued++
  }
  return queued
}

// ---- OF-25: deferred vectors -------------------------------------------------------------------------------------
// The memory host (setDeferredEmbeds(true)) persists a background-lane write before its vector exists. The vector is
// embedded here, one at a time, only after 500 ms without a key (main sends a typing pulse at most 4 times a second;
// a pulse stops an embed in flight, and the entry goes back on the queue). One stopped 3 times waits for 2 s of quiet.
const DEFER_QUIET_MS = 500
const DEFER_LONG_QUIET_MS = 2_000
const DEFER_KILLS_BEFORE_LONG_QUIET = 3
// The sweep at load queues this many vectorless entries, newest first, and the next batch each time the queue runs dry,
// until none is left. Every entry gets its vector, one embed at a time and each after the quiet period, so a long backlog
// (a model outage of weeks) costs idle time only. Progress survives a restart: a landed vector is an embPatch line that
// the next load applies, so that load's sweep starts from the entries still without one. An entry whose embed answers
// no vector is not queued again by this sweep (no retry loop on one bad passage); the next load tries it again.
const BACKFILL_BATCH = 200
let vectorSweep = false
let noVector = new WeakSet<MemoryEntry>()
let deferEmbeds = false
const embedQueue: Array<{ e: MemoryEntry; kills: number }> = []
const queuedEntries = new Set<MemoryEntry>()
let queueGen = 0
let drainer: Promise<void> | null = null
const deferStats = { kills: 0, landed: 0 }

/** OF-25: the memory host turns this on, before it loads the store. Main's in-process store keeps inline embeds. */
export function setDeferredEmbeds(on: boolean): void {
  deferEmbeds = on
}

/** OF-25: entries waiting for a vector, embeds stopped by typing, and vectors landed, since the store was opened. */
export function deferredEmbedStats(): { queued: number; kills: number; landed: number } {
  return { queued: embedQueue.length, kills: deferStats.kills, landed: deferStats.landed }
}

/** Whether `e` is still in the hot window without a vector. */
function wantsVector(e: MemoryEntry): boolean {
  return !entryRow.has(e) && !e.embedding && !e.emb && entries.lastIndexOf(e) >= 0
}

function enqueueVector(e: MemoryEntry): boolean {
  if (embeddingsAvailable === false || queuedEntries.has(e) || noVector.has(e) || !wantsVector(e)) return false
  embedQueue.push({ e, kills: 0 })
  queuedEntries.add(e)
  startDrainer()
  return true
}

function startDrainer(): void {
  if (drainer) return
  const gen = queueGen
  // The loop starts a microtask later, so `drainer` is set before it can see an empty queue and clear it: a drainer that
  // sees the queue empty clears `drainer` in that same step, so an entry queued at any later moment starts a new one.
  drainer = Promise.resolve().then(() => drainEmbedQueue(gen)).catch((err) => {
    recordSwarmError('swarmMemory.deferredEmbed.failed', err, {})
    if (queueGen === gen) drainer = null // what is still queued waits for the next write or load to start a drainer
  })
}

/** The queue holds entries of a window being replaced (reload) or forgotten (reset): a running drainer stops at its next step. */
function dropEmbedQueue(): void {
  embedQueue.length = 0
  queuedEntries.clear()
  queueGen++
  drainer = null
  vectorSweep = false
  noVector = new WeakSet()
}

async function drainEmbedQueue(gen: number): Promise<void> {
  for (;;) {
    if (queueGen !== gen) return // dropped: a newer drainer (if any) owns the queue
    if (embeddingsAvailable === false) { embedQueue.length = 0; queuedEntries.clear() }
    if (embedQueue.length === 0) {
      if (vectorSweep && queueVectorless(BACKFILL_BATCH) > 0) continue // the next batch (this drainer is running, so none starts)
      vectorSweep = false
      drainer = null
      return
    }
    const item = embedQueue[0]
    if (!wantsVector(item.e)) { embedQueue.shift(); queuedEntries.delete(item.e); continue }
    const quietMs = item.kills >= DEFER_KILLS_BEFORE_LONG_QUIET ? DEFER_LONG_QUIET_MS : DEFER_QUIET_MS
    await whenTypingQuiet({ quietMs, maxWaitMs: Number.POSITIVE_INFINITY })
    if (queueGen !== gen) return
    let vec: number[] | null
    const of25q = of25Now() // OF25-REPROOF (never lands): each deferred embed's span, and each stop, by entry id
    try {
      vec = await runAsDeferrableEmbeds(quietMs, () => embed(item.e.content, false))
      of25Span(`vec:embed:${item.e.id}`, of25q, of25Now())
    } catch {
      of25Span(`vec:kill:${item.e.id}`, of25q, of25Now())
      // embed() answers null for every failure and throws only EmbedDeferred: someone typed, so wait again
      item.kills++
      deferStats.kills++
      continue
    }
    if (queueGen !== gen) return
    embedQueue.shift()
    queuedEntries.delete(item.e)
    if (vec && vec.length === EMBED_DIM) landVector(item.e, vec)
    else noVector.add(item.e)
  }
}

/** The vector of a background write is persisted as `{"embPatch":{id,emb}}` (a reader before OF-25 skips the line; reload
 *  applies it; compaction bakes it into the add line), then packed, searched and linked like an inline one. */
function landVector(e: MemoryEntry, vec: number[]): void {
  if (!wantsVector(e)) return // deleted, evicted or given a vector while this one was embedded
  const of25v = of25Now() // OF25-REPROOF (never lands): the vector landing (patch line, index, links), by entry id
  appendShardLine(JSON.stringify({ embPatch: { id: e.id, emb: encodeEmbedding(vec) } }), e.id)
  e.embedding = vec
  indexEntryVector(e)
  bumpSearchGen()
  linkNeighbours(e, vec)
  deferStats.landed++
  of25Span(`vec:land:${e.id}`, of25v, of25Now())
}

/** localEmbedder's EmbedDeferred, told by its name (as an error is across any boundary that drops its prototype). */
function isEmbedDeferred(err: unknown): boolean {
  return err instanceof Error && err.name === 'EmbedDeferred'
}

/** Test seam: resolves once the queue is empty (or dropped). */
export async function _drainEmbedQueueForTests(): Promise<void> {
  while (drainer) await drainer
}

// Rebuild the packed store from the current hot window (after reload/trim/clear).
//
// This USED to be the single most expensive synchronous thing the main thread does. It runs as the
// last step of reloadFromImpl, so on launch it landed back-to-back with a 475 MB read, and it walked
// every entry building BOTH the packed vector store AND the BM25 inverted index in one unbroken
// loop. Measured at launch on the real store: a ~10-second freeze, the app painting "(Not
// Responding)" while it ran.
//
// The two halves have wildly different costs, so they are no longer treated the same:
//
//   VECTORS  — cheap (a Float32Array row copy per embedded entry) and search cannot be correct
//              without it, so it stays synchronous.
//   BM25     — ~5 seconds, irreducibly (it is Map-hashing 16.4M tokens; the typed-array repack
//              cut its memory 4.8x and its build time by ~0). It now builds in the BACKGROUND,
//              yielding to the event loop, so the main thread keeps echoing keystrokes while it
//              runs. Searches that need it await it; nothing else does.
/** OF25-DIAG (never lands): timed wrapper. */
function rebuildVectorIndex(...a: Parameters<typeof rebuildVectorIndex__of25>): ReturnType<typeof rebuildVectorIndex__of25> { return of25Wrap('rebuildVectorIndex', () => rebuildVectorIndex__of25(...a)) }
function rebuildVectorIndex__of25(): void {
  buildGen++ // F34: invalidate any in-flight HNSW build — the store rows it indexes are about to change
  vectorStore = newVectorStore()
  rowToEntry.clear()
  hnsw = null
  for (const e of entries) indexEntryVector(e)
  hnswStale = vectorStore.size >= hnswThreshold
  scheduleLexicalRebuild() // BB1: rebuild the lexical index alongside — but off the critical path
}

// BB10: compact orphaned vectors out of the packed store IN MEMORY, remapping the
// row↔entry maps. The HNSW graph indexes by row, so it must be discarded (file +
// memory): entriesFingerprint is unchanged by compaction, so leaving the file would
// make the next launch load the OLD-row graph against the remapped store (silent
// mis-scoring). The yielded ensureHnsw rebuilds it on the next large search.
function compactVectorStore(): void {
  if (hnswBuilding) return // never compact mid-build — rows would shift under it
  const live: number[] = []
  const liveEntries: MemoryEntry[] = []
  for (const e of entries) {
    const r = entryRow.get(e)
    if (r !== undefined && rowToEntry.get(r) === e) { live.push(r); liveEntries.push(e) }
  }
  const remap = vectorStore.compact(live)
  rowToEntry.clear()
  for (let i = 0; i < liveEntries.length; i++) {
    const nr = remap.get(live[i])
    if (nr === undefined) continue
    rowToEntry.set(nr, liveEntries[i])
    entryRow.set(liveEntries[i], nr) // overwrite the stale row
  }
  hnswSaved = null; try { const hp = hnswFile(); if (hp) fs.rmSync(hp, { force: true }) } catch { /* best effort */ }
  hnsw = null
  hnswStale = vectorStore.size >= hnswThreshold
}

export function _vectorStoreSizeForTests(): number { return vectorStore.size }

// Ensure an HNSW graph exists for the current (large) store, WITHOUT blocking the
// caller. Below the threshold there's no graph (brute-force is fast). On disk a
// saved graph loads instantly. Otherwise a build is kicked off in the BACKGROUND
// and this returns immediately — the triggering search uses the exact brute-force
// fallback until `hnsw` is set. The build yields on a frame budget so it never
// freezes the UI, and only ONE build runs at a time. Small stores (tests) finish
// the build synchronously before the first yield, so callers see the graph at once.
/** OF25-DIAG (never lands): timed wrapper. */
function ensureHnsw(...a: Parameters<typeof ensureHnsw__of25>): ReturnType<typeof ensureHnsw__of25> { return of25Wrap('ensureHnsw', () => ensureHnsw__of25(...a)) }
async function ensureHnsw__of25(): Promise<void> {
  if (vectorStore.size < hnswThreshold) { hnsw = null; hnswStale = false; return }
  if (hnsw && !hnswStale) return
  if (hnswBuilding) return // a build is already in flight → search uses brute-force meanwhile
  // Try the on-disk graph first — skips the O(n log n) rebuild when the store is
  // unchanged since it was saved (e.g. a fresh launch over a large store).
  const loaded = loadPersistedHnsw()
  if (loaded) { hnsw = loaded; hnswStale = false; hnswDeletedSinceBuild = 0; hnswSaved = { graph: loaded, fp: entriesFingerprint(), adds: hnswAdds }; return }
  hnswBuilding = true
  hnswBuildsStarted++
  hnswPending = []
  const gen = buildGen // F34: capture the store generation; abort if a sync reload swaps the store under us
  hnswBuildDone = (async () => {
    let aborted = false
    try {
      const idx = new HnswIndex((r) => vectorStore.get(r))
      const inserted: number[] = []
      let last = Date.now()
      // Pass 0 walks a snapshot of the store; each later pass takes the rows written during the one before (OF-37).
      // The yield comes BEFORE the generation check, so no await separates the last check from the publish.
      for (let pass = 0, batch = [...rowToEntry.keys()]; batch.length > 0; pass++, batch = hnswPending.splice(0)) {
        for (const row of batch) {
          if (pass <= HNSW_YIELD_PASSES && Date.now() - last >= hnswYieldMs) { await new Promise<void>((r) => setImmediate(r)); last = Date.now() }
          // F34: a reload replaced the VectorStore (rows now point at DIFFERENT entries' vectors) —
          // abandon this build so it can't wire a mis-matched graph or mark itself fresh/persist.
          if (buildGen !== gen) { aborted = true; return }
          if (!rowToEntry.has(row)) continue // deleted mid-build (a snapshot row or a queued one) → skip
          idx.add(row)
          inserted.push(row)
        }
      }
      hnsw = idx
      // Rows deleted after the build inserted them are dead nodes, exactly as if they had been deleted just after
      // it: the search-time `allow` filter drops them, and past the repair ratio the graph is built again.
      let dead = 0
      for (const row of inserted) if (!rowToEntry.has(row)) dead++
      if (dead > HNSW_REPAIR_RATIO * Math.max(1, vectorStore.size)) { hnswStale = true; hnswDeletedSinceBuild = 0; scheduleHnswRebuild() }
      else { hnswStale = false; hnswDeletedSinceBuild = dead; savePersistedHnsw() }
    } finally {
      hnswBuilding = false
      hnswPending = []
      if (aborted) scheduleHnswRebuild()
    }
  })()
}

// OF-37: start the build again a while after one ended without a fresh graph, without waiting for a search. A pending
// start is pushed back, not doubled. If a search started a build meanwhile, ensureHnsw leaves that one be.
function scheduleHnswRebuild(): void {
  if (hnswRebuildTimer) clearTimeout(hnswRebuildTimer)
  hnswRebuildTimer = setTimeout(() => { hnswRebuildTimer = null; void ensureHnsw() }, hnswRebuildDelayMs)
  hnswRebuildTimer.unref?.()
}

// ---- HNSW on-disk persistence ----
// The graph is device-local (it indexes this device's packed rows), so it lives
// in userData, NOT the synced folder. It's keyed to the hot window by a content
// fingerprint: same entry set+order ⇒ same packed rows ⇒ the saved graph is
// valid; any change invalidates it (→ rebuild + re-save). A stale/corrupt file
// is simply ignored.
const HNSW_FILE = 'memory-hnsw.json'
function hnswFile(): string | null { return userDataDir ? path.join(userDataDir, HNSW_FILE) : null }

function entriesFingerprint(): string {
  const h = crypto.createHash('sha1')
  h.update(String(entries.length))
  for (const e of entries) { h.update(e.id); h.update('\n') }
  return h.digest('hex')
}

/** OF25-DIAG (never lands): timed wrapper. */
function loadPersistedHnsw(...a: Parameters<typeof loadPersistedHnsw__of25>): ReturnType<typeof loadPersistedHnsw__of25> { return of25Wrap('loadPersistedHnsw', () => loadPersistedHnsw__of25(...a)) }
function loadPersistedHnsw__of25(): HnswIndex | null {
  const p = hnswFile()
  if (!p) return null
  try {
    // The index is one JSON object, so it can't be line-streamed like a shard — but reading a file
    // past V8's max string length as 'utf8' FATALS uncatchably (see forEachShardLine). A file no
    // larger than that limit is guaranteed safe to decode (UTF-8 byte length ≥ decoded length), so
    // if the persisted index ever grew past it, degrade to a rebuild (return null) instead of dying.
    if (fs.statSync(p).size > MAX_SINGLE_STRING_BYTES) return null
    const obj = JSON.parse(fs.readFileSync(p, 'utf8')) as { fp?: string; ids?: unknown; graph?: SerializedHnsw }
    if (!obj || obj.fp !== entriesFingerprint() || obj.graph?.v !== 2) return null // stale / wrong format
    const rows = hnswRowsNow(obj.ids, obj.graph.nodes)
    if (!rows) return null // OF-38: no map (a file saved before it existed) or a broken one → rebuild, once
    const idx = HnswIndex.fromJSON(obj.graph, (r) => vectorStore.get(r), (r) => rows.get(r))
    for (const row of rowToEntry.keys()) idx.add(row) // a live row the file left out goes in (add skips the rest)
    return idx
  } catch { return null }
}

// OF-38: saved row → the row its entry has now, from the file's per-node entry ids. A node whose entry is gone maps to
// nothing (fromJSON leaves it out). Null — reject the file — when the map is missing, the wrong length, holds anything
// but ids and nulls, or names one entry twice.
function hnswRowsNow(ids: unknown, nodes: SerializedHnsw['nodes']): Map<number, number> | null {
  if (!Array.isArray(ids) || ids.length !== nodes.length) return null
  const rowOf = new Map<string, number>()
  for (const [row, e] of rowToEntry) rowOf.set(e.id, row)
  const out = new Map<number, number>()
  const taken = new Set<number>()
  for (let i = 0; i < ids.length; i++) {
    const id: unknown = ids[i]
    if (id === null) continue
    if (typeof id !== 'string') return null
    const row = rowOf.get(id)
    if (row === undefined) continue
    if (taken.has(row)) return null
    taken.add(row)
    out.set(nodes[i][0], row)
  }
  return out
}

// Runs on the background indexer's timer — i.e. on a CADENCE, against a live app. A multi-MB
// JSON.stringify of the whole graph plus a sha1 over every entry id, all in one synchronous
// statement, is exactly the shape of a freeze that shows up "randomly" every couple of minutes.
/** OF25-DIAG (never lands): timed wrapper. */
function savePersistedHnsw(...a: Parameters<typeof savePersistedHnsw__of25>): ReturnType<typeof savePersistedHnsw__of25> { return of25Wrap('savePersistedHnsw', () => savePersistedHnsw__of25(...a)) }
function savePersistedHnsw__of25(): void {
  const p = hnswFile()
  // LOCKED: the graph over a hot window missing everything we can't decrypt must not replace the
  // persisted one built over the whole brain.
  if (!p || !hnsw || ownLock) return
  // persistMemoryIndex runs on every 90 s tick. The graph file is tens of MB of JSON at 200k
  // memories, and stringifying it blocks the memory host's one thread. Write it only when it would
  // say something different: another graph, a graph that grew, or a changed entry set. (Every place
  // that deletes the file clears hnswSaved, so a deleted file is always written again.)
  const fp = entriesFingerprint()
  if (hnswSaved && hnswSaved.graph === hnsw && hnswSaved.adds === hnswAdds && hnswSaved.fp === fp) return
  try {
    // OF-38: the graph is keyed by THIS session's rows, and the next launch numbers rows afresh (no gaps from
    // deletes), so the file names the entry of every node; the load maps each node to that entry's row then.
    // A node whose entry was deleted after the build is null.
    const graph = hnsw.toJSON()
    const ids = graph.nodes.map(([r]) => rowToEntry.get(r)?.id ?? null)
    fs.writeFileSync(p, JSON.stringify({ fp, ids, graph }))
    hnswSaved = { graph: hnsw, fp, adds: hnswAdds }
  } catch { /* best effort */ }
}

// Persist the current graph if it's fresh — called from the background indexer so
// the on-disk graph tracks recent state. Safe no-op when there's no graph yet.
export function persistMemoryIndex(): void {
  if (hnsw && !hnswStale) savePersistedHnsw()
}

// Serialize an entry for disk, reconstructing its embedding from the packed store
// when it was moved there — so snapshots/exports never lose a vector.
function serializeEntry(e: MemoryEntry): string {
  const row = entryRow.get(e)
  if (row === undefined) return JSON.stringify(e)
  const v = vectorStore.get(row)
  // `emb` (base64 f32), never `embedding` (384 JSON decimals) — see the codec above. Array.from(v)
  // here was ~7.7 KB of decimal text per memory: 85% of the line, 100% of the growth, and 1.5 s of
  // every launch to parse back.
  return JSON.stringify(v ? { ...e, emb: encodeEmbedding(v) } : e)
}

// F19: match a project scope by the precise full-path key when the search supplied one
// (so `.../acme/api` and `.../globex/api` never collide), falling back to the display slug
// for bare-name searches and legacy entries written before projectKey existed.
// WPA: a note keeps the key it was written with, so a scope matches every key an older spelling of the same folder was given
// (projectKeyAliases, see projectKey.ts). `strictProject` (the map's label search) leaves out a legacy note with no key at all:
// a folder NAME is all such a note has, and two repositories can share one.
function matchesProject(e: MemoryEntry, opts: SearchOptions): boolean {
  if (!opts.project) return true
  if (opts.projectKey) {
    if (e.projectKey) return e.projectKey === opts.projectKey || !!opts.projectKeys?.includes(e.projectKey)
    return !opts.strictProject && e.project === opts.project // legacy entry (no key) — best-effort slug match
  }
  return e.project === opts.project
}

/** WPA: a cancelled read stops at its next await point with an AbortError, and is never cached. */
function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw abortError()
}

function passesFilter(e: MemoryEntry, opts: SearchOptions): boolean {
  if (!opts.includeEntities && e.memoryType === 'entity') return false
  if (opts.agentId && e.agentId !== opts.agentId) return false
  if (opts.kind && e.kind !== opts.kind) return false
  if (opts.taskId && e.taskId !== opts.taskId) return false
  if (!opts.crossProject && !matchesProject(e, opts)) return false // C6: crossProject keeps all repos
  return true
}

// ---- Search ----

export interface SearchOptions {
  query: string
  limit?: number
  agentId?: string
  kind?: MemoryEntry['kind']
  taskId?: string
  project?: string                // path or slug — normalized on entry
  projectKey?: string             // F19: internal — the full-path key, derived from `project` in memorySearch
  projectKeys?: string[]          // WPA: internal — every key that folder's notes may carry (projectKeyAliases)
  strictProject?: boolean         // WPA: a note with no project key never matches a scope by folder name (label searches)
  signal?: AbortSignal            // WPA: the caller gave up; checked after the query embed, the keyword step and around the rerank
  diversify?: boolean             // BB2: over-fetch + MMR re-rank so near-dups don't crowd the top
  rerank?: boolean                // Tier-1: opt-in cross-encoder relevance rerank of the candidate pool
  fuseGraph?: boolean             // BB7: expand top hits one hop along graph edges (agent-facing recall)
  includeEntities?: boolean       // entity stubs (a bare file / function / error name reflection links lessons to) are graph
                                  // nodes, not answers: left out of search unless asked for (memory_graph seeds ask)
  crossProject?: boolean          // v1.23 C6: unified-brain recall — include OTHER repos' memories,
                                  // ranked BELOW same-project (relevance-scoped) instead of excluded
  namedIds?: boolean              // 1.63.3: a memory id named in the query comes first (the MCP and Memory panel doors only)
}

// v1.23 C6: how much to damp an out-of-project hit under crossProject recall, so same-project
// wins ties but a strong cross-repo lesson still surfaces (the "one unified brain, but scoped"
// choice). Multiplicative on the 0..1 score, so a penalized hit can fall under the gate.
const CROSS_PROJECT_PENALTY = 0.6

// Search-result cache — identical repeated searches return instantly. Any write
// (or a test embed-fn / availability swap) bumps `searchGen`, which is part of the
// cache key, so old-generation entries simply age out and results are never stale.
let searchGen = 0
const searchCache = new TtlLruCache<MemorySearchResult[]>(128, 5 * 60 * 1000)
function bumpSearchGen(): void { searchGen++ }

// BB7: GraphRAG one-hop fusion in the hot retrieval path. Default OFF — the
// mechanism is fully wired and tested, but the roadmap gates enabling it on a
// measured recall delta vs a plain vector-limit bump (much auto-edge gain is
// illusory). When off, memorySearch is byte-identical to the pre-BB7 behavior.
let graphFusionEnabled = false
export function _setGraphFusionForTests(v: boolean): void { graphFusionEnabled = v; bumpSearchGen() }

// Frontier: training-free taste-vector adaptation (mnemeAdapt). DEFAULT OFF — the
// review found full corpus-whitening's payoff uncertain for an already-tuned bge model,
// so this ships the endorsed positive-only interest-centroid boost, gated on a measured
// recall lift before enabling. When off, memorySearch ranking is byte-identical.
let adaptEnabled = false
export function _setAdaptForTests(v: boolean): void { adaptEnabled = v; bumpSearchGen() }

// BB1: BM25 lexical index maintained beside the vector store — the exact-token half
// of hybrid retrieval and the graceful-degrade signal when the embedder is down.
const lexicalIndex = new LexicalIndex()
// Saturate unbounded BM25 into 0..1 for the calibrated fusion: bm25 / (bm25 + K).
const LEX_SAT_K = 1

// ---------------------------------------------------------------------------------------
// v1.25.17 — the BM25 index is built in the BACKGROUND, yielded. This is the launch freeze.
//
// MEASURED on the real 94,430-entry store, in a real Electron main process: building this
// index costs ~5 SECONDS, and that cost is Map-hashing 16.4 million tokens. Packing the
// storage into typed arrays cut its MEMORY by 4.8x (551 MB) but its build time by ~0. The
// build cannot be optimized away — so it must never run as one unbroken block on the main
// thread, because the main thread is the thread that echoes every PTY keystroke.
//
// The yield MUST be setImmediate. `await` on an already-resolved promise queues a MICROTASK,
// and Node drains the microtask queue to completion before the event loop turns — so it does
// not yield at all. That exact mistake was the v1.25.11 freeze: 2,777 ms of unbroken work
// with ZERO loop ticks, same wall time as the yielding version, but uninterruptible.
//
// Chunk size chosen by measurement (chunk=200: 4.9 s total, longest burst well under the
// ~50 ms perceptibility threshold; chunk=2000 tripled the burst for no gain).
const LEXICAL_CHUNK = 200
let lexicalGen = 0
let lexicalReady = true // an empty index is trivially ready
let lexicalBuildDone: Promise<void> = Promise.resolve()
let lexBuildLive: Set<string> | null = null // ids the in-flight build is still allowed to index
let lexicalYieldMs = 8

/**
 * Remove a doc from the BM25 index — and retract it from any in-flight background build.
 *
 * Without the second half, a memory deleted WHILE the index is building gets resurrected: the
 * build walks a snapshot taken before the delete, reaches that id, and re-indexes it.
 *
 * To be precise about the harm, because it is easy to overstate: such a document is NOT
 * recallable. memorySearch gates every lexical hit through an `allow` callback that resolves
 * the id against `entries`, and a deleted memory is no longer there — so it can never be
 * returned. The damage is subtler and permanent: a phantom document still counts toward N and
 * toward totalLen, so it shifts the idf and the avgdl used to score EVERY OTHER query, and the
 * index grows without bound across rebuilds. Wrong scores everywhere, quietly, rather than a
 * leak — which is exactly why the obvious test (search for it; it's absent) passes against a
 * broken retraction and proves nothing. Assert on the index's size instead.
 */
function lexRemove(id: string): void {
  lexicalIndex.remove(id)
  lexBuildLive?.delete(id)
}

/** Mark the BM25 index stale and start a yielded background rebuild. Never blocks. */
function scheduleLexicalRebuild(): void {
  lexicalGen++
  lexicalReady = false
  lexicalBuildDone = Promise.resolve()
  // Start now rather than on first search, so the index is usually warm before anything
  // asks for it — but init never waits on it.
  void ensureLexical()
}

/**
 * Ensure the BM25 index is built, yielding to the event loop throughout. Callers that need
 * lexical results await it; the first search after launch may wait, but the main thread stays
 * free the whole time, so the app is interactive rather than frozen.
 */
async function ensureLexical(): Promise<void> {
  if (lexicalReady) return
  if (lexBuildLive) return lexicalBuildDone // a build is already in flight
  const gen = lexicalGen
  lexicalBuildDone = of25Wrap('lt5:lexical', () => (async () => {
    // Snapshot ids+content up front: a mid-build write or trim must not shift the walk.
    const snapshot = entries.map((e) => ({ id: e.id, content: e.content }))
    const live = new Set(snapshot.map((d) => d.id))
    lexBuildLive = live
    lexicalIndex.clear()
    try {
      let i = 0
      let last = Date.now()
      while (i < snapshot.length) {
        if (gen !== lexicalGen) return // superseded by a newer rebuild — drop this one
        const chunk: Array<{ id: string; content: string }> = []
        while (i < snapshot.length && chunk.length < LEXICAL_CHUNK) {
          const d = snapshot[i++]
          if (live.has(d.id)) chunk.push(d) // deleted mid-build → never index it
        }
        if (chunk.length > 0) lexicalIndex.addMany(chunk)
        if (Date.now() - last >= lexicalYieldMs) {
          await new Promise<void>((r) => setImmediate(r))
          last = Date.now()
        }
      }
      if (gen !== lexicalGen) return
      lexicalReady = true
    } finally {
      if (gen === lexicalGen) lexBuildLive = null
    }
  })())
  return lexicalBuildDone
}

/** Resolves when the in-flight background BM25 build (if any) has finished. */
export function _whenLexicalSettledForTests(): Promise<void> {
  return ensureLexical()
}

/** True once the BM25 index reflects the whole hot window. */
export function _isLexicalReadyForTests(): boolean {
  return lexicalReady
}

/** Force the build to yield after every chunk, so tests can prove it yields at all. */
export function _setLexicalYieldMsForTests(ms: number): void {
  lexicalYieldMs = ms
}

/**
 * How many documents the BM25 index believes it holds.
 *
 * This exists because it is the ONLY observable that a mid-build delete/clear was honoured.
 * A phantom document cannot be searched for (memorySearch filters lexical hits against
 * `entries`), so a test that searches for it passes even when the retraction is completely
 * broken. It must equal memoryCount(); if it drifts, idf and avgdl are being computed from a
 * document count that includes memories that no longer exist.
 */
export function _lexicalSizeForTests(): number {
  return lexicalIndex.size
}

// BB3: pseudo-relevance feedback (Rocchio, dense-only). DEFAULT OFF — enabling is
// gated on a measured recall lift over a labeled set. When on, a moderately-relevant
// thin result expands the query toward the centroid of its top hits and unions a
// second pass by MAX cosine (never RRF — preserves the 0..1 score contract).
let prfEnabled = false
export function _setPrfForTests(v: boolean): void { prfEnabled = v; bumpSearchGen() }
const PRF_M = 3       // top hits whose centroid feeds the expansion
const PRF_MIN = 0.3   // below this top-1 cosine there's nothing worth expanding around
const PRF_MAX = 0.65  // above this the first pass is already strong
const PRF_BETA = 0.3  // expansion strength toward the centroid

/** Rocchio dense query expansion: normalize(q + beta * mean(topVecs)). Pure. */
export function rocchioExpand(q: number[], topVecs: number[][], beta = PRF_BETA): number[] {
  const dim = q.length
  const out = q.slice()
  if (topVecs.length > 0) {
    const mean = new Array(dim).fill(0)
    for (const v of topVecs) for (let i = 0; i < dim; i++) mean[i] += v[i] ?? 0
    for (let i = 0; i < dim; i++) out[i] += beta * (mean[i] / topVecs.length)
  }
  let norm = 0
  for (let i = 0; i < dim; i++) norm += out[i] * out[i]
  norm = Math.sqrt(norm) || 1
  for (let i = 0; i < dim; i++) out[i] /= norm
  return out
}
function searchCacheKey(o: SearchOptions, limit: number): string {
  return `${searchGen}|${o.query}|${limit}|${o.agentId ?? ''}|${o.kind ?? ''}|${o.taskId ?? ''}|${o.project ?? ''}|${o.projectKey ?? ''}|${o.projectKeys ? o.projectKeys.join(',') : ''}|${o.strictProject ? 's' : ''}|${o.diversify ? 'd' : ''}|${(o.rerank ?? rerankEnabled()) ? 'r' : ''}|${o.fuseGraph ? 'g' : ''}|${o.crossProject ? 'x' : ''}|${o.includeEntities ? 'e' : ''}`
}

// 1.63.3: a memory is found by its own id. The relay ("Fresh session") starts the new session with "call memory_search for
// that id first", and neither index reads ids (the embedding and BM25 see content only): the search answered with transcript
// lines that QUOTE the id, never the note. A search that asks for it (`namedIds`: only the MCP memory_search door and the
// Memory panel's search, where an agent or a person types the query) puts a well-formed id it names first, in the order
// named, ahead of the ranked rows; at most MAX_NAMED_IDS ids are taken from one query. Every other caller (labels, related
// memories, primers, the recall bench) ranks an id like any other text. A named note obeys the scope the caller set, as a
// ranked row does (entity stubs, agent, kind, task, project and a strict project), and never crosses the project, not even
// under crossProject. A note filed under no project belongs to none, so it is not another project's: it is found under any
// project scope but a strict one, because the relay's old session may have written its handoff without one. Every row a
// normal read leaves out stays out (a deleted or locked row is not in `entries`; a downvoted or superseded memory and a
// held-back lesson are skipped here). A retraction is the read path's (applyCorrections in index.ts): it drops the row; the
// score of 1 keeps a named note on top of that path's re-sort by score. Named rows are worked out fresh on every call and
// never cached, so `namedIds` is not part of the search cache key: the cached ranked part never reads it.
const MEMORY_ID_TOKEN = /^mem-\d{10,}-\d+-[0-9a-f]{6}$/

const MAX_NAMED_IDS = 10

function namedMemoryIds(query: string): string[] {
  const ids: string[] = []
  for (const token of query.split(/[^A-Za-z0-9-]+/)) {
    if (ids.length === MAX_NAMED_IDS) break
    if (MEMORY_ID_TOKEN.test(token) && !ids.includes(token)) ids.push(token)
  }
  return ids
}

function namedInScope(e: MemoryEntry, opts: SearchOptions): boolean {
  return passesFilter(e, e.project || opts.strictProject ? { ...opts, crossProject: false } : { ...opts, project: undefined })
}

function namedMemories(ids: string[], opts: SearchOptions): MemorySearchResult[] {
  const wanted = new Set(ids)
  const found = new Map<string, MemoryEntry>()
  for (const e of entries) if (wanted.has(e.id)) found.set(e.id, e)
  const out: MemorySearchResult[] = []
  for (const id of ids) {
    const e = found.get(id)
    if (!e || !namedInScope(e, opts)) continue
    if ((usageMap.get(id) ?? 0) <= SUPPRESS_THRESHOLD || isSuperseded(id) || isCandidate(e)) continue
    out.push({ ...e, score: 1 })
  }
  return out
}

export async function memorySearch(opts: SearchOptions): Promise<MemorySearchResult[]> {
  if (!opts || typeof opts.query !== 'string' || !opts.query.trim()) return []
  throwIfAborted(opts.signal)
  // WPA: an 8.3 short spelling of the folder is read as its long name first (only the parts that look short, each by a folder listing).
  // WP5 (review I6): the keys of the spelling asked with stay aliases, so a note written under it keeps matching.
  const asked = opts.project
  if (hasShortPart(opts.project)) opts = { ...opts, project: await expandShortPath(opts.project as string) }
  const limit = Math.min(Math.max(opts.limit ?? 10, 1), 100)
  // Accept either a raw cwd/path or an already-normalized slug for `project`.
  const projectSlug = opts.project ? normalizeProjectSlug(opts.project) : ''
  if (opts.project && !projectSlug) return []
  const projectKey = opts.project ? projectKeyOf(opts.project) : undefined // F19: precise full-path scope
  // WP5 fix I1: on Linux the lowercased key from before WP5 counts only while no other folder has that spelling.
  const projectKeys = opts.project ? await liveProjectKeyAliases(opts.project, process.platform, asked) : []
  if (projectSlug) opts = { ...opts, project: projectSlug, projectKey, ...(projectKeys.length > 1 ? { projectKeys } : {}) }
  const ranked = await rankedSearch(opts, limit)
  const ids = opts.namedIds ? namedMemoryIds(opts.query) : []
  if (ids.length === 0) return ranked
  const named = namedMemories(ids, opts)
  const have = new Set(named.map((r) => r.id))
  return [...named, ...ranked.filter((r) => !have.has(r.id))].slice(0, limit)
}

async function rankedSearch(opts: SearchOptions, limit: number): Promise<MemorySearchResult[]> {
  // BB2: when diversifying, over-fetch a wider candidate pool so MMR has room to swap
  // near-duplicates for distinct hits; otherwise fetch exactly the requested count.
  const fetchN = opts.diversify ? Math.min(Math.max(limit * 4, limit), 100) : limit
  const cacheKey = searchCacheKey(opts, limit)
  const cached = searchCache.get(cacheKey)
  if (cached) return cached

  // Filter pool first — cheap wins
  // An entity stub is a bare name ("agentConfigIO.ts") whose whole text matches a file or symbol query, so it used to take
  // most of a `kind: fact` page on the real brain. It is a node for the graph to hang lessons on; memory_graph reaches it.
  let pool = opts.includeEntities ? entries : entries.filter(e => e.memoryType !== 'entity')
  if (opts.agentId) pool = pool.filter(e => e.agentId === opts.agentId)
  if (opts.kind) pool = pool.filter(e => e.kind === opts.kind)
  if (opts.taskId) pool = pool.filter(e => e.taskId === opts.taskId)
  // C6: a project scope normally hard-filters to that repo; crossProject keeps every repo in the
  // pool (they're damped below, not excluded) so a lesson learned elsewhere can still surface.
  if (opts.project && !opts.crossProject) pool = pool.filter(e => matchesProject(e, opts))
  if (pool.length === 0) return []

  // Try vector search first
  let queryEmb: number[] | null = null
  try { queryEmb = await embed(opts.query, true) } catch { /* fall back */ }
  throwIfAborted(opts.signal)

  const scored: MemorySearchResult[] = []
  if (queryEmb) {
    // Fast path: packed Float32 store for real EMBED_DIM vectors — a tight,
    // cache-friendly scan over half-the-memory storage (HNSW will make it
    // sub-linear). Exact cosine, since stored vectors are normalized.
    if (queryEmb.length === EMBED_DIM && vectorStore.size > 0) {
      void ensureHnsw() // kicks a background build when large; never blocks this search
      const allow = (row: number): boolean => {
        const e = rowToEntry.get(row)
        return e ? passesFilter(e, opts) : false
      }
      let hits: { row: number; score: number }[] = []
      // HNSW compares against the packed Float32 store, so match that precision
      // for the query too (cheap: one 384-float copy per search, ~µs).
      const queryF32 = Float32Array.from(queryEmb)
      // Use the graph only when it's fresh; while it's (re)building in the
      // background `hnsw` is null or stale, so we serve the exact brute-force scan.
      if (hnsw && !hnswStale) { try { hits = hnsw.search(queryF32, fetchN, allow) } catch { hits = [] } }
      // Wave2 (hnsw-filtered-underrecall): HNSW applies `allow` AFTER walking ~ef GLOBAL neighbours,
      // so a SELECTIVE filter (project/agent/kind/task) can leave most of them rejected and in-scope
      // hits unreturned. When a filter is active and the graph result is short, run the exact scan
      // (which is filter-exhaustive across the whole store) instead of only falling back on empty.
      const filtered = !!(opts.project || opts.agentId || opts.kind || opts.taskId)
      if (hits.length === 0 || (filtered && hits.length < fetchN)) hits = vectorStore.searchTopK(queryF32, fetchN, allow)
      // BB3: optional pseudo-relevance feedback (default OFF). When the top hit is only
      // MODERATELY relevant and the result is thin, expand the query toward the centroid
      // of the top-m hits and union a second pass by MAX cosine.
      if (prfEnabled && hits.length > 0 && hits.length < limit && hits[0].score >= PRF_MIN && hits[0].score <= PRF_MAX) {
        const topVecs: number[][] = []
        for (const h of hits.slice(0, PRF_M)) { const v = vectorStore.get(h.row); if (v) topVecs.push(Array.from(v)) }
        if (topVecs.length > 0) {
          const q2 = Float32Array.from(rocchioExpand(queryEmb, topVecs))
          const byRow = new Map<number, number>(hits.map(h => [h.row, h.score]))
          for (const h of vectorStore.searchTopK(q2, fetchN, allow)) {
            const prev = byRow.get(h.row)
            if (prev === undefined || h.score > prev) byRow.set(h.row, h.score) // union by MAX cosine
          }
          hits = [...byRow.entries()].map(([row, score]) => ({ row, score })).sort((a, b) => b.score - a.score)
        }
      }
      for (const h of hits) {
        const e = rowToEntry.get(h.row)
        if (e) scored.push({ ...e, score: h.score })
      }
    }
    // Legacy path: entries still holding a number[] embedding (non-EMBED_DIM,
    // e.g. tests). An entry is in exactly one of the two paths — never both.
    for (const entry of pool) {
      if (!entry.embedding || entry.embedding.length !== queryEmb.length) continue
      scored.push({ ...entry, score: cosineSimilarity(queryEmb, entry.embedding) })
    }
    // Nothing scored via vectors (entries written before the embedder was ready)
    // → keyword safety net.
    if (scored.length === 0) {
      for (const entry of pool) scored.push({ ...entry, score: keywordScore(opts.query, entry.content) })
    }
  } else {
    for (const entry of pool) scored.push({ ...entry, score: keywordScore(opts.query, entry.content) })
  }

  // BB1: fuse the dense ranking with a BM25 lexical signal so exact tokens (paths,
  // symbols, error codes, CLI flags) that bge blurs are recalled — and the lexical
  // index is the graceful-degrade path when the embedder is down. The score stays a
  // calibrated 0..1 (soft-OR of dense + saturated BM25), so the adaptiveGate /
  // gateByScore 0.25-floor contract still holds.
  //
  // The index now builds in the background, so wait for it here rather than fusing against a
  // half-built one — a PARTIAL BM25 index is worse than none: its idf is computed from a
  // document count that is still climbing, so it would score the same query differently
  // depending on when it was asked. Waiting costs the first recall after launch a few seconds;
  // it does NOT block the main thread, which is free to paint and echo keystrokes throughout.
  await ensureLexical()
  throwIfAborted(opts.signal)
  if (lexicalIndex.size > 0) {
    const byId = new Map<string, MemorySearchResult>()
    for (const s of scored) byId.set(s.id, s)
    let entriesById: Map<string, MemoryEntry> | null = null
    const resolve = (id: string): MemoryEntry | undefined => {
      if (!entriesById) entriesById = new Map(entries.map(e => [e.id, e]))
      return entriesById.get(id)
    }
    const candidateN = Math.min(Math.max(limit * 4, limit), 100)
    const lexHits = lexicalIndex.search(opts.query, candidateN, (id) => {
      const e = resolve(id)
      return e ? passesFilter(e, opts) : false
    })
    for (const lh of lexHits) {
      const lexSat = lh.score / (lh.score + LEX_SAT_K)
      const existing = byId.get(lh.id)
      if (existing) {
        existing.score = 1 - (1 - existing.score) * (1 - lexSat) // soft-OR boost (in place)
      } else {
        const e = resolve(lh.id)
        if (e) { const hit: MemorySearchResult = { ...e, score: lexSat }; byId.set(lh.id, hit); scored.push(hit) }
      }
    }
  }

  // QW1: fuse relevance with recency + per-kind importance. Decorate ONCE per
  // candidate (never call rankScore inside the comparator over the keyword pool),
  // then sort by the stored rank, keeping the original recency tie-break. The
  // score>0 gate is preserved because rank>0 ⇔ relevance>0 (positive multipliers).
  const now = Date.now()
  // C6: relevance-scoped cross-repo — damp OTHER repos' hits so an equally-similar same-project
  // memory ranks above them, while a strong cross-repo lesson still clears the gate. Only when
  // crossProject recall is requested against a known target key; leaves same-project untouched.
  if (opts.crossProject && opts.projectKey) {
    for (const r of scored) {
      if (r.projectKey && r.projectKey !== opts.projectKey && !opts.projectKeys?.includes(r.projectKey)) r.score *= CROSS_PROJECT_PENALTY
    }
  }
  // P4: learned utility — the existing recency+kind rank and capped usage nudge,
  // PLUS a capped boost from a typed memory's `importance` (reflection sets lessons
  // high). Byte-identical for memories with no importance field; the score>0 gate is
  // preserved (all factors positive, relevance 0 → 0).
  const ranked = scored.map(r => ({ r, k: learnedUtility({ id: r.id, relevance: rankScore({ relevance: r.score, ts: r.ts, kind: r.kind, now }), importance: r.importance, useCount: usageMap.get(r.id) ?? 0 }, now) }))
  if (adaptEnabled) applyTasteBoost(ranked) // frontier: default-off interest-centroid nudge
  ranked.sort((a, b) => b.k - a.k || b.r.ts - a.r.ts)
  // P3: drop superseded memories BEFORE the pool is cut, so a replaced decision can't take a slot and
  // leave the answer one short (the final filter below still catches graph-fusion re-entries).
  let survivors = ranked.map(x => x.r).filter(r => r.score > 0 && (usageMap.get(r.id) ?? 0) > SUPPRESS_THRESHOLD && !isSuperseded(r.id)) // WP-C: drop strongly-downvoted memories
  let result: MemorySearchResult[]
  // Cross-encoder rerank (crossEncoderRerank.ts): re-read the first stage's top RERANK_POOL hits
  // jointly with the query and reorder them by a blend of the two signals. The blend only decides the
  // ORDER: the pool's own scores are handed back out in the new order, so the calibrated 0..1 scale the
  // 0.25 gates and MMR read is unchanged, and the gate/MMR below run exactly as they always have.
  // The pool holds only hits that already pass the 0.25 relevance gate. A sub-gate hit promoted into
  // first place would otherwise inherit a passer's score and walk through the gate as if relevant.
  // Hits past the pool keep the first-stage order behind it (every one scores at or below the pool's
  // lowest, which the reranked pool still holds). No scorer (model absent, load failed, rerank off)
  // and a pool under two skip this byte-identically.
  if ((opts.rerank ?? rerankEnabled()) && survivors.length > 1) {
    // Pool by score, the same key the gate below ranks on (survivors are in learned-utility order).
    const byScore = [...survivors].sort((a, b) => b.score - a.score)
    const pool = byScore.filter((r) => r.score >= 0.25).slice(0, RERANK_POOL)
    throwIfAborted(opts.signal)
    const rerankScorer = pool.length > 1 ? await getRerankBatchScorerWithin() : null
    throwIfAborted(opts.signal)
    if (rerankScorer) {
      const blended = await blendRerank(opts.query, pool, rerankScorer, RERANK_ALPHA)
      throwIfAborted(opts.signal)
      const scores = pool.map((r) => r.score) // already best-first
      const inPool = new Set<MemorySearchResult>(pool)
      survivors = [
        ...blended.map(({ rerankScore: _ce, blended: _b, ...r }, i) => ({ ...r, score: scores[i] }) as MemorySearchResult),
        ...byScore.filter((r) => !inPool.has(r)),
      ]
    }
  }
  if (opts.diversify) {
    // BB2: gate to the relevant pool (with a floor), then MMR-rerank to `limit` using
    // cosine over the packed vectors (token-Jaccard fallback when vectors are absent),
    // so a cluster of near-identical hits doesn't crowd out diverse context.
    let rowById: Map<string, number> | null = null
    const simFn = (a: MemorySearchResult, b: MemorySearchResult): number => {
      if (!rowById) rowById = new Map<string, number>([...rowToEntry].map(([row, e]) => [e.id, row]))
      const ra = rowById.get(a.id), rb = rowById.get(b.id)
      if (ra !== undefined && rb !== undefined) {
        const va = vectorStore.get(ra), vb = vectorStore.get(rb)
        if (va && vb) { let s = 0; for (let i = 0; i < va.length; i++) s += va[i] * vb[i]; return Math.max(0, s) }
      }
      return jaccardContentSim(a.content, b.content)
    }
    const gated = gateByScore(survivors, { minScore: 0.25, floor: Math.min(3, limit), cap: survivors.length })
    result = mmrRerank(gated, simFn, { lambda: 0.7, k: limit })
  } else {
    // Wave2 (diversify-false-no-relevance-floor): apply the same 0.25 relevance floor (with a
    // floor-count so a thin result never starves) on the non-diversify path too, so internal
    // callers (memory_related, the graph-seed search) don't treat sub-0.25 dense noise as a hit.
    result = gateByScore(survivors, { minScore: 0.25, floor: Math.min(3, limit), cap: limit })
  }

  // BB7: fold in graph-connected neighbours of the top results (off by default, and
  // skipped when the graph is empty — byte-identical to the non-fused path then).
  if ((graphFusionEnabled || opts.fuseGraph) && graphStats().edges > 0) {
    const entriesById = new Map<string, MemoryEntry>(entries.map(e => [e.id, e]))
    result = expandWithGraph(
      result,
      (id) => neighboursOf(id),
      (id, score) => {
        const e = entriesById.get(id)
        // WP-C: never let a suppressed (strongly-downvoted) memory re-enter via graph fusion.
        return e && passesFilter(e, opts) && (usageMap.get(id) ?? 0) > SUPPRESS_THRESHOLD ? { ...e, score } : null
      },
      { seeds: 5, tau: 0.1, lambda: 0.5, cap: limit },
    ).slice(0, limit)
  }

  // F2: never hand back a memory that a later one supersedes. The memory_link tool
  // actively solicits supersedes/superseded-by edges to keep replaced decisions from
  // resurfacing, but only the graph-query path honored them — search (and the primer that
  // rides on it) returned the deprecated answer as top recall. Filter it here too.
  const active = dropSuperseded(result)
  searchCache.set(cacheKey, active)
  return active
}

// Nudge the ranking toward the centroid of the memories the fleet has reinforced
// (positive-only, capped — a zero-relevance hit stays zero). Only invoked when
// adaptEnabled (default off); best-effort, skips any candidate without a packed vector.
function applyTasteBoost(ranked: Array<{ r: MemorySearchResult; k: number }>): void {
  const byId = new Map(entries.map(e => [e.id, e]))
  const vecOf = (id: string): number[] | null => {
    const e = byId.get(id); if (!e) return null
    const row = entryRow.get(e); if (row === undefined) return null
    const v = vectorStore.get(row); return v ? Array.from(v) : null
  }
  const reinforcedIds = [...usageMap.entries()]
    .filter(([, c]) => c > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 200)
    .map(([id]) => id)
  const reinforced: number[][] = []
  for (const id of reinforcedIds) { const v = vecOf(id); if (v) reinforced.push(v) }
  const centroid = interestCentroid(reinforced)
  if (!centroid) return
  for (const x of ranked) { const v = vecOf(x.r.id); if (v) x.k = tasteBoost(x.k, cosineSim(v, centroid)) }
}

export interface RelatedOptions {
  id?: string
  query?: string
  limit?: number
  project?: string
}

// One-hop "what connects to this?" traversal over the memory graph (the HNSW
// nearest-neighbour links). By id: use that entry's content as the query and drop
// the entry itself; by query: a plain semantic search. Cheap — reuses memorySearch
// (and its cache). The first concrete step toward an explicit knowledge graph.
export async function memoryRelated(opts: RelatedOptions): Promise<Array<MemorySearchResult & { relation?: string }>> {
  if (!opts || (!opts.id && !opts.query)) return []
  const limit = Math.min(Math.max(opts.limit ?? 5, 1), 100)

  // Query mode is unchanged — a plain semantic search.
  if (!opts.id) {
    const query = opts.query
    if (!query || !query.trim()) return []
    return memorySearch({ query, limit, project: opts.project })
  }

  // Id mode (QW6): hybrid of typed-edge neighbours + vector neighbours, so
  // memory_related actually "follows the thread" (its documented contract) instead
  // of being a relabeled vector search — and degrades to edges when embeddings are
  // off (an explicit link surfaces even with zero content overlap).
  const src = entries.find(e => e.id === opts.id)
  if (!src) return []
  const vectorHits = (await memorySearch({ query: src.content, limit: limit + 1, project: opts.project }))
    .filter(r => r.id !== opts.id)
  // C7: UNDIRECTED — a node reachable only by an INCOMING edge (e.g. a fix reachable via
  // bug --solved-by--> fix) now surfaces, consistent with memory_graph's traversal. edgesFrom
  // (forward-only) silently dropped those, so "follow the thread" from a fix to its bug failed.
  const edges = neighboursOf(opts.id)
    .filter(e => e.id !== opts.id)
    .map(e => ({ id: e.id, relation: e.relation, weight: e.weight }))
  const merged = mergeRelated({ vectorHits: vectorHits.map(r => ({ id: r.id, score: r.score })), edges })

  // Resolve ids back to entries. An edge can point to an entry outside the vector
  // hits (or trimmed from the hot window) — skip ids we can't resolve.
  const vById = new Map(vectorHits.map(r => [r.id, r]))
  const byId = new Map(entries.map(e => [e.id, e]))
  const out: Array<MemorySearchResult & { relation?: string }> = []
  for (const m of merged) {
    const e = vById.get(m.id) || byId.get(m.id)
    if (!e) continue
    out.push(m.relation ? { ...e, score: m.score, relation: m.relation } : { ...e, score: m.score })
    if (out.length >= limit) break
  }
  return out
}

export interface GraphQueryOptions { id?: string; query?: string; relation?: string; depth?: number; limit?: number }

// BB5: per-hop discount for graph-proximity path scoring (score ~ pathWeight * gamma^(hops-1)).
const GRAPH_GAMMA = 0.8

// Walk the knowledge graph from a seed memory (by id, or by a query that finds the
// seed) and resolve the connected entries — the agent-facing "follow the chain".
export async function memoryGraphQuery(opts: GraphQueryOptions): Promise<Array<MemorySearchResult & { relation: string; distance: number }>> {
  if (!opts || (!opts.id && !opts.query)) return []
  let startId = opts.id
  if (!startId && opts.query) {
    const seed = await memorySearch({ query: opts.query, limit: 1, includeEntities: true })
    startId = seed[0]?.id
  }
  if (!startId) return []
  const hits = traverseGraph(startId, { relation: opts.relation, depth: opts.depth ?? 2, limit: opts.limit ?? 20 })
  if (hits.length === 0) return []
  const byId = new Map<string, MemoryEntry>(entries.map(e => [e.id, e]))
  const out: Array<MemorySearchResult & { relation: string; distance: number }> = []
  const now = Date.now()
  for (const h of hits) {
    const e = byId.get(h.id)
    if (!e) continue
    // BB5: graph-proximity weighted-path score — the product of clamped edge weights
    // along the path (h.pathWeight) discounted by gamma^(hops-1), then time-decayed by
    // the freshest edge's recency (QW5). So a strong, short, recent connection scores
    // highest; stale or weak paths fall below EDGE_EPSILON and drop out.
    // P3: causal/solution edges (solves/causes/...) outrank generic 'relates-to'
    // links via a per-relation prior — the graph now knows a fix matters more than
    // a mere association.
    const score = h.pathWeight * Math.pow(GRAPH_GAMMA, h.distance - 1) * effectiveWeight(1, h.ts, now) * relationPrior(h.relation)
    if (score < EDGE_EPSILON) continue
    out.push({ ...e, score, relation: h.relation, distance: h.distance })
  }
  // P3: never hand back a memory that a later one supersedes — the "no confusion as
  // the store grows" guarantee (superseded ids derive from supersedes/superseded-by edges).
  const active = dropSuperseded(out)
  active.sort((a, b) => b.score - a.score)
  return active
}

// Record a typed connection between two memories (agent-facing memory_link).
export function memoryLink(input: { from: string; to: string; relation?: string; weight?: number; createdBy?: string; ts?: number; validFrom?: number; validTo?: number }): MemoryEdge | null {
  const edge = addMemoryEdge(input)
  // BB7: an explicit edge changes graph-fused results — invalidate the search cache
  // so the new connection is reflected (auto-link writes already bump via memoryWrite).
  if (edge) bumpSearchGen()
  return edge
}

// BB2: token-Jaccard similarity between two snippets — the MMR diversity fallback
// when packed vectors aren't available (embedder down / legacy entries).
function jaccardContentSim(a: string, b: string): number {
  const ta = new Set((a || '').toLowerCase().split(/\W+/).filter(t => t.length > 2))
  const tb = new Set((b || '').toLowerCase().split(/\W+/).filter(t => t.length > 2))
  if (ta.size === 0 || tb.size === 0) return 0
  let inter = 0
  for (const t of ta) if (tb.has(t)) inter++
  return inter / (ta.size + tb.size - inter)
}

function keywordScore(query: string, content: string): number {
  const q = query.toLowerCase()
  const c = content.toLowerCase()
  if (c.includes(q)) return 1                              // direct substring
  const qTokens = new Set(q.split(/\W+/).filter(t => t.length > 2))
  const cTokens = new Set(c.split(/\W+/).filter(t => t.length > 2))
  if (qTokens.size === 0 || cTokens.size === 0) return 0
  let hits = 0
  for (const t of qTokens) if (cTokens.has(t)) hits++
  return hits / qTokens.size
}

function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0, magA = 0, magB = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    magA += a[i] * a[i]
    magB += b[i] * b[i]
  }
  const denom = Math.sqrt(magA) * Math.sqrt(magB)
  return denom === 0 ? 0 : dot / denom
}

// Top-k nearest neighbours of an embedding with NO side effects — pure reads over
// the in-memory store. Unlike memorySearch it never calls ensureHnsw() (so no
// background graph build) and never persists, so auto-linking can grow the
// knowledge graph on every curated write without disturbing the search index's
// build/persist lifecycle. Exact brute-force, which is what such writes want.
function nearestNeighbours(queryEmb: number[], k: number, excludeId: string): Array<{ id: string; score: number; projectKey?: string }> {
  // Packed path: real EMBED_DIM vectors live in the Float32 store. Exact
  // brute-force top-k (the same fallback memorySearch uses) — no graph build.
  if (queryEmb.length === EMBED_DIM && vectorStore.size > 0) {
    const queryF32 = Float32Array.from(queryEmb)
    const allow = (row: number): boolean => {
      const e = rowToEntry.get(row)
      return !!e && e.id !== excludeId
    }
    const out: Array<{ id: string; score: number; projectKey?: string }> = []
    for (const h of vectorStore.searchTopK(queryF32, k, allow)) {
      const e = rowToEntry.get(h.row)
      if (e) out.push({ id: e.id, score: h.score, projectKey: e.projectKey })
    }
    return out
  }
  // Legacy path: entries still carrying a number[] embedding (e.g. tests with
  // injected non-EMBED_DIM vectors). One-pass cosine, top-k.
  const out: Array<{ id: string; score: number; projectKey?: string }> = []
  for (const e of entries) {
    if (e.id === excludeId || !e.embedding || e.embedding.length !== queryEmb.length) continue
    out.push({ id: e.id, score: cosineSimilarity(queryEmb, e.embedding), projectKey: e.projectKey })
  }
  out.sort((a, b) => b.score - a.score)
  return out.slice(0, k)
}

// ---- List ----

export interface ListOptions {
  limit?: number
  agentId?: string
  kind?: MemoryEntry['kind']
  since?: number
  /** Normalized project slug — scope the listing to one repo (display-level scope). */
  project?: string
  /** F19 stable key of the FULL path — disambiguates two repos with the same basename. */
  projectKey?: string
  /** Only entries strictly OLDER than this ts: a cursor for paging back past the 500 cap. */
  before?: number
  /** Leave out what a search would not return: a memory a later one supersedes, one whose net feedback has fallen
   *  to the suppression bar, and entity stubs (graph nodes, not answers). Off by default (the Memory panel lists
   *  everything); the primer's freshness lane and the agents' memory_list ask. */
  active?: boolean
  /** Internal (memoryListLong): every key the folder's notes may carry, when the caller worked them out (projectKeyAliases). */
  projectKeys?: string[]
}

export function memoryList(opts: ListOptions = {}): MemoryEntry[] {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 500)
  // P0: order by real conversation ts (desc), not insertion order — a backdated
  // re-ingest is appended LAST but must not masquerade as newest. Reverse first so
  // the stable sort keeps newest-inserted first among equal-ts entries.
  let pool = entries.slice().reverse().sort((a, b) => (b.ts || 0) - (a.ts || 0))
  if (opts.agentId) pool = pool.filter(e => e.agentId === opts.agentId)
  if (opts.kind) pool = pool.filter(e => e.kind === opts.kind)
  if (opts.since) pool = pool.filter(e => e.ts >= opts.since!)
  if (opts.before !== undefined) pool = pool.filter(e => (e.ts || 0) < opts.before!)
  // Reuse the SAME scoping rule as search: prefer the exact projectKey, fall back to the
  // slug for legacy entries written before keys existed. Anything else would let two repos
  // with the same folder name bleed into each other's "what did we just do" listing.
  // Like memorySearch, `project` accepts either a raw cwd/path or an already-normalized slug.
  if (opts.project) {
    const slug = normalizeProjectSlug(opts.project)
    if (!slug) return []
    const key = opts.projectKey ?? projectKeyOf(opts.project)
    const keys = opts.projectKey ? [] : (opts.projectKeys ?? projectKeyAliases(opts.project))
    pool = pool.filter(e => matchesProject(e, { query: '', project: slug, projectKey: key, ...(keys.length > 1 ? { projectKeys: keys } : {}) }))
  }
  // The same exclusions memorySearch applies to its results, applied to the (by now narrow) pool before it is cut.
  if (opts.active && pool.length > 0) pool = dropSuperseded(pool).filter(e => e.memoryType !== 'entity' && (usageMap.get(e.id) ?? 0) > SUPPRESS_THRESHOLD)
  return pool.slice(0, limit)
}

/** memoryList as the memory host serves it (WPA fix I5): an 8.3 short spelling of the folder is read as its long name first, as a
 *  search's is, so the primer's recent listing finds the notes a search finds. memoryList itself stays sync for the store's own
 *  callers, which only ever pass a folder already spelled out. */
export async function memoryListLong(opts: ListOptions = {}): Promise<MemoryEntry[]> {
  if (typeof opts?.project === 'string' && !opts.projectKey) {
    const asked = opts.project
    const project = hasShortPart(asked) ? await expandShortPath(asked) : asked
    // WP5 (review I6): the keys of the spelling asked with stay aliases, as memorySearch keeps them. WP5 fix I1: on Linux the
    // lowercased key from before WP5 counts only while no other folder has that spelling.
    opts = { ...opts, project, projectKeys: await liveProjectKeyAliases(project, process.platform, asked) }
  }
  return memoryList(opts)
}

export function memoryCount(): number {
  return entries.length
}

// Memories memorySupersedePass has already compared against everything older. Session-only: after a
// restart the pass starts again from the newest, and a re-drawn edge is a no-op (addMemoryEdge
// writes nothing for an edge it already holds).
const supersedeChecked = new Set<string>()

/**
 * Idle pass: draw `supersedes` edges from newer agent-written decisions / facts / lessons to the older
 * ones they replace (mnemeSupersede.ts has the rules). Compares up to `batch` not-yet-checked memories,
 * newest first, against every older eligible memory in the same project, by the packed vectors. A
 * memory without a vector is skipped and stays unchecked, so it is picked up once it is embedded.
 * Yields between candidates so a search arriving mid-pass waits for one candidate at most.
 */
export async function memorySupersedePass(opts: { batch?: number; max?: number; exclude?: string[] } = {}): Promise<{ considered: number; minted: number }> {
  const batch = Math.max(1, Math.min(opts.batch ?? 100, 1000))
  // Memories with a correction on file (main's overlay): they neither replace nor get replaced, and
  // whatever one of them replaced before it was corrected comes back.
  const exclude = new Set(opts.exclude ?? [])
  for (const id of exclude) releaseSupersedes(id, 'replacer')
  const vecOf = new Map<string, Float32Array>()
  const pool: SupersedeEntry[] = []
  for (const e of entries) {
    const se: SupersedeEntry = { id: e.id, ts: e.ts, kind: e.kind, content: e.content, memoryType: e.memoryType, source: e.source, projectKey: e.projectKey, tags: e.tags }
    if (!isSupersedable(se) || !se.projectKey || exclude.has(se.id)) continue
    const row = entryRow.get(e)
    const v = row !== undefined ? vectorStore.get(row) : null
    if (!v) continue
    vecOf.set(e.id, v)
    pool.push(se)
  }
  const fresh = pool.filter((e) => !supersedeChecked.has(e.id)).sort((a, b) => b.ts - a.ts).slice(0, batch)
  const cosine = (a: string, b: string): number | null => {
    const va = vecOf.get(a), vb = vecOf.get(b)
    if (!va || !vb) return null
    let s = 0
    for (let i = 0; i < va.length; i++) s += va[i] * vb[i]
    return s
  }
  let minted = 0
  let budget = Math.max(0, opts.max ?? 200)
  let slice = Date.now()
  for (const n of fresh) {
    if (budget <= 0) break
    if (Date.now() - slice >= 20) { await new Promise<void>((r) => setImmediate(r)); slice = Date.now() }
    const edges = planSupersessions([n], pool, cosine, { max: budget, alreadySuperseded: isSuperseded, released: isSupersedeReleased })
    for (const ed of edges) {
      if (addMemoryEdge({ from: ed.from, to: ed.to, relation: 'supersedes', createdBy: `supersede:${ed.reason}` })) minted++
    }
    budget -= edges.length
    // Only a memory compared against the whole pool counts as checked. One the edge budget cut short
    // stays fresh, so the next pass finishes it.
    if (budget > 0) supersedeChecked.add(n.id)
  }
  if (minted > 0) bumpSearchGen() // a cached answer may still hold a memory that is now replaced
  return { considered: fresh.length, minted }
}

/** memory_correct on `id`: whatever it replaced comes back, for good (memoryGraph.releaseSupersedes). */
export function memoryReleaseSupersedes(id: string): number {
  const n = releaseSupersedes(id, 'replacer')
  if (n > 0) bumpSearchGen()
  return n
}

// ---- Activity ("This week" in the Memory panel) ----

export const ACTIVITY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000
export const ACTIVITY_LEARNED_MAX = 50
export const ACTIVITY_REPLACED_MAX = 30
const ACTIVITY_REPLACED_SCAN = 500
const ACTIVITY_SNIPPET = 240

export interface ActivityMemory { id: string; ts: number; kind: MemoryEntry['kind']; lesson: boolean; agent: string; project?: string; content: string }
/** Why the newer memory replaced the older one: the idle pass's reason, or 'linked' for an agent's memory_link. */
export type ActivityReplaceReason = SupersedeReason | 'linked'
export interface ActivityReplacement { ts: number; reason: ActivityReplaceReason; newer: ActivityMemory; older: ActivityMemory }
export interface MemoryActivity {
  sinceMs: number
  counts: { lessons: number; decisions: number; facts: number; notes: number; replaced: number }
  learned: ActivityMemory[]
  replaced: ActivityReplacement[]
  /** More was learned or replaced than the lists carry. */
  more: boolean
}

function activityRow(e: MemoryEntry): ActivityMemory {
  const lesson = e.memoryType === 'semantic' || e.memoryType === 'procedural'
  const text = e.content.length > ACTIVITY_SNIPPET ? e.content.slice(0, ACTIVITY_SNIPPET - 1) + '…' : e.content
  return { id: e.id, ts: e.ts, kind: e.kind, lesson, agent: e.source || e.agentId, ...(e.project ? { project: e.project } : {}), content: text }
}

function replaceReason(createdBy: string | undefined): ActivityReplaceReason {
  const r = createdBy?.startsWith('supersede:') ? createdBy.slice('supersede:'.length) : ''
  return r === 'restated' || r === 'contradicts' || r === 'explicit' ? r : 'linked'
}

/**
 * What the brain learned and replaced since `sinceMs` (default: the last 7 days). Learned = the memories
 * that state knowledge (isSupersedable: a distilled lesson, or an agent's own decision / fact / note),
 * newest first. Replaced = supersessions drawn in the window, newest first; an edge from an old log line
 * with no timestamp counts as earlier. One pass over the store; both lists are capped.
 */
export function memoryActivity(opts: { sinceMs?: number } = {}): MemoryActivity {
  const sinceMs = typeof opts.sinceMs === 'number' && Number.isFinite(opts.sinceMs) ? opts.sinceMs : Date.now() - ACTIVITY_WINDOW_MS
  const counts = { lessons: 0, decisions: 0, facts: 0, notes: 0, replaced: 0 }
  const edges = supersedeEdgesSince(sinceMs, ACTIVITY_REPLACED_SCAN)
  const wanted = new Set<string>()
  for (const r of edges) { wanted.add(r.newer); wanted.add(r.older) }
  const byId = new Map<string, MemoryEntry>()
  const learned: MemoryEntry[] = []
  for (const e of entries) {
    if (wanted.has(e.id)) byId.set(e.id, e)
    if (e.ts < sinceMs || !isSupersedable(e)) continue
    if (e.memoryType === 'semantic' || e.memoryType === 'procedural') counts.lessons++
    else if (e.kind === 'decision') counts.decisions++
    else if (e.kind === 'fact') counts.facts++
    else counts.notes++
    learned.push(e)
  }
  const replaced: ActivityReplacement[] = []
  for (const r of edges) {
    const newer = byId.get(r.newer)
    const older = byId.get(r.older)
    if (!newer || !older) continue
    counts.replaced++
    if (replaced.length < ACTIVITY_REPLACED_MAX) replaced.push({ ts: r.ts, reason: replaceReason(r.createdBy), newer: activityRow(newer), older: activityRow(older) })
  }
  learned.sort((a, b) => b.ts - a.ts)
  return {
    sinceMs,
    counts,
    learned: learned.slice(0, ACTIVITY_LEARNED_MAX).map(activityRow),
    replaced,
    more: learned.length > ACTIVITY_LEARNED_MAX || counts.replaced > replaced.length || edges.length >= ACTIVITY_REPLACED_SCAN,
  }
}

/** F13: the lessons (semantic/procedural) in the hot window, newest-first, up to `limit` —
 *  scanning the FULL window so distilled, cross-validated knowledge isn't missed just because
 *  newer bulk transcript chunks fill the most-recent rows. Powers memory_pool. */
export function memoryLessons(limit = 200): MemoryEntry[] {
  const cap = Math.min(Math.max(limit, 1), 5000)
  const out: MemoryEntry[] = []
  for (let i = entries.length - 1; i >= 0 && out.length < cap; i--) {
    const e = entries[i]
    if (e.memoryType === 'semantic' || e.memoryType === 'procedural') out.push(e)
  }
  return out
}

export function memoryClear(): void {
  // LOCKED: a local clear truncates the log, and most of what a locked log holds is memories this
  // session can't even see. Clearing them is the one thing never to do on their behalf.
  assertWritable()
  const liveIds = entries.map(e => e.id) // F23: capture the concrete live set BEFORE wiping
  const liveHashes = entries.map(e => e.hash).filter((h): h is string => typeof h === 'string')
  entries.length = 0
  evictedAny = false // a cleared store has no on-disk overflow
  seenHashes.clear()
  forgotSet.clear()
  // Wave2 (memory-clear-undone-by-reingest): remember the cleared content hashes so the
  // auto-indexer doesn't silently re-ingest the same on-disk transcripts minutes later and
  // undo the clear (clear doesn't touch ~/.claude etc; forgotSet is the anti-re-ingest guard).
  for (const h of liveHashes) rememberForgot(h)
  persistForgotSet()
  supersedeChecked.clear()
  usageMap.clear()
  vectorStore = newVectorStore()
  rowToEntry.clear()
  lexicalIndex.clear()
  // A background build started before the clear is walking a snapshot of the entries we just
  // dropped. Retire it, or it would faithfully re-index every memory the user asked us to
  // erase — and for a store that scrubs secrets, "the clear silently undid itself a few
  // seconds later" is not a cosmetic bug.
  lexicalGen++
  lexicalReady = true // empty store — the index is complete by being empty
  lexicalBuildDone = Promise.resolve()
  lexBuildLive = null
  hnsw = null
  hnswStale = false
  hnswSaved = null; try { const hp = hnswFile(); if (hp) fs.rmSync(hp, { force: true }) } catch { /* best effort */ }
  clearMemoryGraph() // Wave2 (clear-doesnt-reset-graph): don't leave dangling edges / a growing graph file
  bumpSearchGen() // Wave2: a cleared store must not serve pre-clear results from the search cache
  if (!memPath) return
  if (syncDir) {
    // Propagating clear: the (clamped) epoch sweeps not-yet-synced OLDER peer content by
    // time, while an IDENTITY clear (F23) tombstones the concrete set we currently know —
    // so a fast-clock peer's future-ts entry can't survive, and a slow local clock can't
    // over-delete future writes (they get fresh, un-tombstoned ids). Both persist in the
    // device-local floor (F10) so the clear holds even if this shard is later lost.
    clearEpoch = Date.now()
    for (const id of liveIds) tombstones.add(id)
    appendShardLine(JSON.stringify({ clearedBefore: clearEpoch }), 'clear', { fsync: true })
    if (liveIds.length > 0) appendShardLine(JSON.stringify({ clearedIds: liveIds }), 'clear-ids', { fsync: true })
    persistDeletesFloor()
  } else {
    // Local-only: truncating the single file is a real, durable clear (no peers to merge).
    try { atomicWriteFile(memPath, '') } catch { /* best effort */ } // F33: atomic truncate
    clearEpoch = 0
    tombstones.clear()
    persistDeletesFloor()
  }
}

/** Delete a single entry everywhere — writes a tombstone that propagates via shards. */
/** A bounded snapshot of the oldest hot-window entries as P2 consolidation
 *  candidates — with edge presence and usage attached so that curated, connected,
 *  or frequently-recalled memories are protected from the "sleep" pass. */
export function consolidationCandidates(limit = 500): ConsolEntry[] {
  const edgeIds = new Set<string>()
  for (const e of getAllEdges()) {
    // Wave2 (consolidation-decay-inert): the BB6 'follows' temporal backbone + auto 'relates-to'
    // links give nearly EVERY message chunk an edge, so the isForgettable !hasEdges guard
    // protected almost everything and the sleep pass forgot nothing. Only MEANINGFUL links
    // (explicit memory_link, causal solves/causes/part-of/supersedes) should protect a memory.
    if (e.relation === 'follows' || e.createdBy === 'auto') continue
    edgeIds.add(e.from); edgeIds.add(e.to)
  }
  return entries.slice(0, Math.max(0, limit)).map((e) => ({
    id: e.id,
    content: e.content,
    ts: e.ts,
    kind: e.kind,
    memoryType: e.memoryType,
    importance: e.importance ?? 0.2, // un-scored raw chunks decay as low-value noise (consolidation-only default)
    useCount: usageMap.get(e.id) ?? 0,
    tags: e.tags,
    hasEdges: edgeIds.has(e.id),
  }))
}

/** A fast id→vector cosine similarity over the current hot window, for P2 near-
 *  duplicate clustering (summaries). Returns 0 when vectors are unavailable (embedder
 *  off / model absent), so summarization cleanly no-ops without the model. */
export function consolidationSimOf(): (a: ConsolEntry, b: ConsolEntry) => number {
  const vecById = new Map<string, Float32Array>()
  for (const e of entries) {
    const row = entryRow.get(e)
    if (row === undefined) continue
    const v = vectorStore.get(row)
    if (v) vecById.set(e.id, v)
  }
  return (a, b) => {
    const va = vecById.get(a.id)
    const vb = vecById.get(b.id)
    if (!va || !vb) return 0
    let s = 0
    for (let i = 0; i < va.length; i++) s += va[i] * vb[i]
    return Math.max(0, s)
  }
}

/** `keepContentHash` deletes this one memory without tombstoning its text, so the same words written
 *  again later are kept (the memory tour removes its demo fact this way: the fact is the user's own). */
export function memoryDelete(id: string, opts: { keepContentHash?: boolean } = {}): void {
  if (!id) return
  assertWritable()
  let removedHash: string | undefined
  const idx = entries.findIndex((e) => e.id === id)
  if (idx !== -1) {
    const [removed] = entries.splice(idx, 1)
    if (removed) {
      removedHash = removed.hash
      if (removed.hash) seenHashes.delete(removed.hash)
      const r = entryRow.get(removed)
      if (r !== undefined) rowToEntry.delete(r)
    }
  }
  lexRemove(id)
  removeNodeEdges(id) // Wave2 (graph-edges-dangle-after-delete): prune incident edges so traversals don't hit a dangling link
  tombstones.add(id)
  appendShardLine(JSON.stringify({ deleted: id }), 'delete', { fsync: true })
  // F22: dedup is content-addressed but deletion was id-addressed, so deleting one copy of
  // de-duplicated content left the twin (same hash, different id) alive to resurface on the
  // next reload. Tombstone the CONTENT hash too, and drop any in-window twins right now.
  if (removedHash && opts.keepContentHash) {
    seenHashes.delete(removedHash)
  } else if (removedHash) {
    tombstonedHashes.add(removedHash)
    appendShardLine(JSON.stringify({ deletedHash: removedHash }), 'deleteHash', { fsync: true })
    for (let i = entries.length - 1; i >= 0; i--) {
      if (entries[i].hash === removedHash) {
        const [twin] = entries.splice(i, 1)
        if (twin) {
          tombstones.add(twin.id)
          lexRemove(twin.id)
          const r = entryRow.get(twin)
          if (r !== undefined) rowToEntry.delete(r)
        }
      }
    }
    seenHashes.delete(removedHash)
  }
  bumpSearchGen() // deleted entries must not linger in cached search results
  hnswStaleAfterDelete()
  persistDeletesFloor() // F10: durable device-local floor so the delete survives shard loss
}

const ARCHIVE_FILE = 'swarm-memory.archive.jsonl'
function archivePath(): string | null {
  return userDataDir ? path.join(userDataDir, ARCHIVE_FILE) : null
}
// Tier-2: parsed-archive cache, keyed by the file's size+mtime, so repeated deep-recall queries
// don't re-read + re-parse the whole archive JSONL each time. Self-invalidates when the file changes
// (a new archive append, a different data dir), so it can never serve stale results.
let archiveCache: MemoryEntry[] | null = null
let archiveCacheKey = ''
let archiveReadCount = 0 // test-only: counts actual archive file reads (cache misses)
/** @internal test-only — how many times searchArchive re-read+parsed the archive from disk. */
export function _archiveReadCountForTests(): number { return archiveReadCount }

/** v1.23 C6 — RECOVERABLE cold storage, the "rock solid: never silently lose memory" guarantee.
 *  Unlike memoryDelete (which permanently tombstones the id AND the content hash), archive moves a
 *  cold, low-value entry OUT of the searchable hot window but PRESERVES its full content in a
 *  device-local archive so it stays recoverable + reachable via searchArchive. The ID is
 *  tombstoned so the hot window skips it on reload; the CONTENT hash is deliberately NOT
 *  tombstoned, so the same information may legitimately return later. */
export function memoryArchive(id: string): void {
  if (!id) return
  assertWritable()
  const idx = entries.findIndex((e) => e.id === id)
  if (idx === -1) return
  const [removed] = entries.splice(idx, 1)
  if (!removed) return
  // The archive is the same memories, colder: kept under the same key as the log it came from, and
  // part of every encryption rewrite (rewriteEncryptionSet). An entry in the hot window means the
  // store is initialised, so the archive has a path.
  const raw = JSON.stringify(removed)
  try { fs.appendFileSync(archivePath() as string, (encKey ? encryptLine(encKey, raw) : raw) + '\n') } catch { /* best effort — worst case it stays in the shard */ }
  if (removed.hash) seenHashes.delete(removed.hash)
  const r = entryRow.get(removed)
  if (r !== undefined) rowToEntry.delete(r)
  lexRemove(id)
  tombstones.add(id) // hot-window skip on reload (NOT a content-hash tombstone)
  appendShardLine(JSON.stringify({ deleted: id }), 'archive', { fsync: true })
  bumpSearchGen()
  persistDeletesFloor()
}

/**
 * Before v1.53 an archived memory was appended in plaintext even while the store was encrypted, and
 * nothing re-encodes the archive unless a NEW key is adopted, so an archive from those versions kept
 * its plaintext lines indefinitely. Deep recall reads every line anyway; when it meets readable
 * plaintext under a key in force, this re-encodes the archive under that key, once.
 *
 * Never loses or locks anything: it is rewriteEncryptionSet's own transcode → read-back → swap, for the
 * one file. Lines this session can't open are copied through byte for byte, each line's text is
 * encrypted as it stands (never parsed and re-serialised, so big integers survive), and a temp file
 * that does not read back as written is dropped with the original untouched. A store that is locked
 * (its key unopenable, or read-only) is left exactly as it is, plaintext and all.
 */
function migratePlaintextArchive(ap: string): void {
  if (!encKey || ownLock) return
  const target = encKey
  const tmp = ap + REKEY_SUFFIX
  try {
    verifyTranscoded(tmp, target, transcodeFile(ap, tmp, target))
    replaceFile(tmp, ap)
    // The same memories, now under the key: the parsed cache stays valid for the new file.
    const st = fs.statSync(ap)
    archiveCacheKey = `${st.size}:${st.mtimeMs}`
    archiveMigrations++
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }) } catch { /* ignore */ }
    recordSwarmError('swarmMemory.archive.migrateFailed', err, {})
  }
}
let archiveMigrations = 0
/** @internal test-only — how many times the archive was re-encoded off plaintext. */
export function _archiveMigrationsForTests(): number { return archiveMigrations }

/** v1.23 C6 — DEEP recall over the archive: keyword-scan cold/archived memories that have left the
 *  hot window, so nothing is permanently unrecallable. A recovery tier, not the hot search path. */
export function searchArchive(query: string, limit = 20): MemoryEntry[] {
  const ap = archivePath()
  if (!ap) return []
  const terms = (query || '').toLowerCase().split(/\W+/).filter((w) => w.length > 2)
  if (terms.length === 0) return []
  // Tier-2: parse the archive ONCE and reuse it across queries, re-reading only when the file
  // actually changed (size+mtime key) — instead of re-reading+re-parsing the whole JSONL per query.
  let stat: import('fs').Stats
  try { stat = fs.statSync(ap) } catch { archiveCache = null; archiveCacheKey = ''; return [] }
  const key = `${stat.size}:${stat.mtimeMs}`
  if (!archiveCache || archiveCacheKey !== key) {
    archiveReadCount++
    const parsed: MemoryEntry[] = []
    let plaintextLines = 0
    try {
      // Stream the archive JSONL from bytes — it can grow as large as the live shard, and reading a
      // >512 MiB file as one 'utf8' string fatals V8 uncatchably (see forEachShardLine).
      forEachShardLine(ap, (line) => {
        const s = line.trim()
        if (!s) return
        const enc = isEncryptedLine(s)
        const plain = enc ? decryptWithRing(s) : s
        if (plain === null) return // under a key this session doesn't hold: skipped, like a locked shard line
        try { parsed.push(JSON.parse(plain) as MemoryEntry); if (!enc) plaintextLines++ } catch { /* skip corrupt line */ }
      })
    } catch { return [] }
    archiveCache = parsed
    archiveCacheKey = key
    if (plaintextLines > 0) migratePlaintextArchive(ap)
  }
  const scored: Array<{ e: MemoryEntry; score: number }> = []
  for (const e of archiveCache) {
    const text = (e.content || '').toLowerCase()
    let score = 0
    for (const w of terms) if (text.includes(w)) score++
    if (score > 0) scored.push({ e, score })
  }
  scored.sort((a, b) => b.score - a.score || (b.e.ts || 0) - (a.e.ts || 0))
  return scored.slice(0, Math.max(1, limit)).map((s) => s.e)
}

/** Wave2 (codeIngest-stale-chunks): remove all stored code chunks for a file path so a
 *  re-index of an EDITED file REPLACES its chunks instead of accumulating stale copies with
 *  wrong line numbers / deleted code (code chunks are kind:'note', so the sleep pass never
 *  reclaims them). Tombstones by id (propagates + survives reload) but NOT by content hash,
 *  so unchanged regions can be re-written on the same pass. Returns how many were pruned. */
export function memoryPruneCodePath(filePath: string): number {
  if (!filePath || typeof filePath !== 'string') return 0
  assertWritable()
  const prefix = `${filePath}:`
  const victims = entries.filter(e => e.source === 'code' && typeof e.content === 'string' && e.content.startsWith(prefix))
  for (const v of victims) {
    const idx = entries.indexOf(v)
    if (idx !== -1) entries.splice(idx, 1)
    if (v.hash) seenHashes.delete(v.hash) // NOT tombstonedHashes — the new chunk for an unchanged region may reuse the hash
    const r = entryRow.get(v); if (r !== undefined) rowToEntry.delete(r)
    lexRemove(v.id)
    removeNodeEdges(v.id)
    tombstones.add(v.id)
    appendShardLine(JSON.stringify({ deleted: v.id }), 'prune-code')
  }
  if (victims.length > 0) { hnswStaleAfterDelete(); bumpSearchGen(); persistDeletesFloor() }
  return victims.length
}

// Shared with memoryDelete/prune: a removal leaves an orphan packed row + a graph the HNSW
// index no longer matches — mark stale + drop the persisted graph so it can't reload against
// the renumbered store and silently mis-rank recall.
function hnswStaleAfterDelete(): void {
  // OF-37: a delete during a build no longer aborts it; the build skips the row, or counts it dead if it was already in.
  if (!hnsw || hnswStale) return // nothing fresh to repair — the `allow` filter or a pending rebuild already excludes it
  // Tier-2 delete-repair: a deleted row is dropped from results by the search-time `allow` filter
  // immediately, so we no longer rebuild the WHOLE graph on every delete (the old behavior — a full
  // rebuild per delete under churn). We rebuild only once enough of the graph is dead that traversal
  // cost/quality would degrade.
  hnswDeletedSinceBuild++
  if (hnswDeletedSinceBuild > HNSW_REPAIR_RATIO * Math.max(1, vectorStore.size)) {
    hnswStale = true
    hnswDeletedSinceBuild = 0
    hnswSaved = null; try { const hp = hnswFile(); if (hp) fs.rmSync(hp, { force: true }) } catch { /* best effort */ }
  }
}

/**
 * BB15: forget up to `max` (≤200) cold message chunks — drop them from the hot window
 * + indexes and record their hashes in the DEVICE-LOCAL forgot-set so re-ingest won't
 * resurrect them. NOT a CRDT delete (no tombstone — it's a local working-set trim, not
 * a propagated deletion). Returns the number forgotten. Off by default — callable for
 * a power-user near the cap; never auto-runs.
 */
export function memoryForget(opts: { now?: number; max?: number } = {}): number {
  const now = opts.now ?? Date.now()
  const max = Math.min(Math.max(opts.max ?? 200, 0), 200)
  if (max === 0) return 0
  const victims: MemoryEntry[] = []
  for (const e of entries) {
    if (victims.length >= max) break
    if (isForgettable(e, now, edgesFrom(e.id).length > 0)) victims.push(e)
  }
  for (const v of victims) {
    if (v.hash) {
      forgotSet.add(v.hash)
      while (forgotSet.size > FORGOT_CAP) { // cap, evict oldest (insertion order)
        const oldest = forgotSet.values().next().value
        if (oldest === undefined) break
        forgotSet.delete(oldest)
      }
      seenHashes.delete(v.hash)
    }
    const idx = entries.indexOf(v)
    if (idx !== -1) entries.splice(idx, 1)
    const r = entryRow.get(v)
    if (r !== undefined) rowToEntry.delete(r)
    lexRemove(v.id)
  }
  if (victims.length > 0) {
    persistForgotSet()
    if (!hnswBuilding) compactVectorStore() // reclaim the orphaned rows after the batch
    bumpSearchGen()
  }
  return victims.length
}

/**
 * BB14 / WP-C: record agent feedback on a memory. `helpful=true` bumps an additive, CRDT-safe
 * usage counter (+1); `helpful=false` DECREMENTS it (-1) — both persisted as `{reinforce}` DELTA
 * control lines and replayed on reload. A net-positive count gently lifts a repeatedly-useful
 * memory in ranking (capped, never overrides relevance); a net-negative count DEMOTES it via
 * learnedUtility, and once it reaches SUPPRESS_THRESHOLD the memory is filtered out of recall
 * entirely (recoverable — later positive feedback lifts it back). This closes the previously
 * positive-only loop. POSITIVE feedback does NOT bump searchGen (a small rank nudge shouldn't
 * invalidate every cached search); NEGATIVE feedback DOES, so a demotion/suppression takes effect
 * on the very next search instead of lingering until the cache turns over.
 */
export function memoryFeedback(input: { id: string; helpful?: boolean; query?: string }): { id: string; used: number } {
  const id = input?.id
  if (!id || typeof id !== 'string') return { id: '', used: 0 }
  assertWritable()
  const delta = input.helpful === false ? -1 : 1 // WP-C: negative feedback is a real signal now
  const used = (usageMap.get(id) ?? 0) + delta
  usageMap.set(id, used)
  while (usageMap.size > USAGE_MAP_CAP) { // bound the map (evict oldest)
    const oldest = usageMap.keys().next().value
    if (oldest === undefined) break
    usageMap.delete(oldest)
  }
  appendShardLine(JSON.stringify({ reinforce: [{ id, used: delta, ts: Date.now() }] }), 'reinforce') // ±1 DELTA, not cumulative
  if (delta < 0) bumpSearchGen() // WP-C: negative feedback changes suppression/rank — invalidate cached searches so it applies to the NEXT search
  auditMemory({ event: 'learn', kind: 'feedback', detail: `${id} ${delta < 0 ? 'not-helpful' : 'helpful'} (net ${used})` }) // WP-E
  return { id, used }
}

// ---- Cross-machine sync control ----

export interface SyncStatus {
  syncing: boolean
  dir: string | null
  deviceId: string
  devices: number // shard files in the sync folder (≈ machines sharing this brain)
  count: number
  encrypted: boolean // this device holds the key and writes ciphertext at rest
  locked: boolean    // encrypted shards present that we can't read yet (passphrase needed)
  /** Decision 2 — LOCKED: nothing new is being saved, because the memory key can't be used or doesn't
   *  match the memories on disk. Stronger than `locked`, which only says some lines didn't open. */
  ownLocked: boolean
  lockReason: LockReason | null
  degraded: boolean  // F5: init failed and fell back to a local writable store (sync unavailable)
  corruptLinesSkipped: number // F28: unparseable shard lines dropped on the last reload
  unreadableShards: number    // F31: shard files the last reload couldn't open/read at all
  embeddings: EmbeddingsStatus // honest tri-state — must not imply healthy before the first embed
}

export type EmbeddingsStatus = 'ready' | 'unavailable' | 'unprobed'

/** Honest embedder state: 'ready' (a real embed has SUCCEEDED), 'unavailable' (the model is
 *  known-dead or forced off), or 'unprobed' (not exercised yet — the status must NOT read as
 *  healthy before the first embed, which is the embeddingsready-overreports bug). */
export function embeddingsStatus(): EmbeddingsStatus {
  return embeddingsAvailable === true ? 'ready' : embeddingsAvailable === false ? 'unavailable' : 'unprobed'
}

/** Off-thread warm probe: if the embedder hasn't been exercised yet, run ONE embed to move the
 *  status out of 'unprobed'. It goes through the normal embed path, which uses the worker thread
 *  when one is registered — so it never blocks the PTY/main thread (that was the whole point of
 *  not doing this at init). Idempotent; only latches TRUE on success (a transient failure is left
 *  for the normal dead-model detection to latch, so we never false-downgrade to keyword-only). */
export async function warmProbeEmbeddings(): Promise<boolean> {
  // Done once the model is known dead, or loaded on this thread. An embed that worked is not enough: a background embed the
  // worker ran sets embeddingsAvailable while this thread's model, the one every interactive embed uses, is still cold
  // (RESP fix-1 F-2).
  if (embeddingsAvailable === false) return false
  if (embeddingsAvailable === true && isEmbedderReady()) return true
  try {
    const vec = await embed('warm probe', true)
    if (vec && vec.length > 0 && embeddingsAvailable === null) embeddingsAvailable = true
  } catch {
    /* leave the state to the normal path's dead-model latch */
  }
  return embeddingsAvailable === true
}

/** Re-read all shards to pick up entries synced from other devices. No-op when local-only. */
/** OF25-DIAG (never lands): timed wrapper. */
export function reloadMemoryFromSync(...a: Parameters<typeof reloadMemoryFromSync__of25>): ReturnType<typeof reloadMemoryFromSync__of25> { return of25Wrap('reloadMemoryFromSync', () => reloadMemoryFromSync__of25(...a)) }
function reloadMemoryFromSync__of25(): void {
  if (!syncDir) return
  reloadFrom(shardFiles())
}

export function getSyncStatus(): SyncStatus {
  let devices = 0
  if (syncDir) {
    // F31: `<device>.<n>.jsonl` are rotated generations of ONE device's shard, not extra machines.
    try { devices = fs.readdirSync(syncDir).filter((f) => f.endsWith('.jsonl') && !/\.\d+\.jsonl$/.test(f)).length } catch { devices = 0 }
  }
  return {
    syncing: !!syncDir,
    dir: syncDir,
    deviceId,
    devices,
    count: entries.length,
    encrypted: encKey !== null,
    locked: lockedShards,
    ownLocked: ownLock !== null,
    lockReason: ownLock,
    degraded: initDegraded,
    corruptLinesSkipped,
    unreadableShards: unreadableShards.length,
    embeddings: embeddingsStatus(),
  }
}

// ---- At-rest encryption ----
//
// When on, every shard line is AES-256-GCM encrypted: a local store under a random per-device key
// that the OS keychain wraps (memory-sync.key), a v1 synced store under a key derived (scrypt) from
// the user's passphrase + a per-store salt (the salt lives in the sync folder; the derived key is
// held for the session only, never synced and never written to the device key's file). The sync
// provider sees only ciphertext; Termpolis, holding the key, reads it. Plaintext and ciphertext
// lines coexist, so enabling/disabling never corrupts a store.

function keyCachePath(): string | null { return userDataDir ? path.join(userDataDir, KEY_CACHE_FILE) : null }
function saltPath(): string | null { return syncDir ? path.join(syncDir, SALT_FILE) : null }
function optoutPath(): string | null { return userDataDir ? path.join(userDataDir, ENCRYPTION_OPTOUT_FILE) : null }
function encryptionOptedOut(): boolean { const p = optoutPath(); return !!p && fs.existsSync(p) }

// WP-F: default-ON, transparent at-rest encryption for a LOCAL-ONLY store. A random per-device key is
// stored in the OS keychain (safeStorage: DPAPI / Keychain / libsecret), so the on-disk store is
// AES-256-GCM ciphertext under a key that is NOT sitting in plaintext beside it. Synced stores are
// deliberately NOT auto-keyed here — a per-device key can't be shared across peers, so those use the
// passphrase model (setSyncPassphrase). Honest: if the OS keychain is unavailable we stay plaintext
// (never write a plaintext key) and getSyncStatus reports encrypted:false. Idempotent + migration-safe:
// enabling rewrites this device's whole own set (see rewriteEncryptionSet) and plaintext/ciphertext
// lines coexist.
//
// It mints ONLY when there is no key file at all (Decision 1). A file that is there but didn't open is
// a key the keychain refused, not a missing one: minting over it is how a brain loses its key. A file
// that did open is already in force (encKey) and a damaged one has LOCKED the store, so both returned
// above; createSecretExclusive refuses whatever might have appeared since.
function maybeAutoEncrypt(): void {
  if (syncDir || encKey || ownLock) return // synced (passphrase-driven), already encrypted, or LOCKED
  if (encryptionOptedOut()) return         // the user turned it off
  if (keyStorageMode() !== 'keychain') return // no keychain → honest plaintext, encrypted:false
  if (!memPath) return
  const key = crypto.randomBytes(32)
  try {
    createSecretExclusive(keyCachePath() as string, key.toString('base64')) // OS-encrypted at rest, never over an existing file
  } catch (err) {
    recordSwarmError('swarmMemory.autoEncrypt.failed', err, {})
    return
  }
  // The key is on disk from here on, so it is in force whatever the rewrite does: a rewrite that fails
  // leaves the old lines as readable plaintext, and new ones are ciphertext.
  encKey = key
  rememberKeys()
  try { rewriteEncryptionSet(key) } catch (err) { recordSwarmError('swarmMemory.autoEncrypt.rewriteFailed', err, {}) }
  reloadFrom(shardFiles())
}

/** WP-F: explicitly turn ON transparent at-rest encryption for a local store (also clears an opt-out).
 *  Reports honestly (encrypted:false) and is a no-op when the OS keychain is unavailable. */
export function enableLocalEncryption(): SyncStatus {
  if (!userDataDir) throw new Error('enableLocalEncryption: memory not initialised')
  assertWritable()
  const op = optoutPath()
  if (op) { try { fs.rmSync(op, { force: true }) } catch { /* ignore */ } } // clear the opt-out so it stays on
  maybeAutoEncrypt()
  return getSyncStatus()
}

/** WP-F: turn OFF at-rest encryption for a local store — decrypt this device's WHOLE own set and the
 *  archive back to plaintext, retire the device key, and REMEMBER the opt-out so default-on won't
 *  re-enable on the next launch. (For a cross-machine synced store, use disableSyncEncryption.)
 *
 *  The old version decrypted only the active shard — and swallowed even that failure — then deleted
 *  the key: every rotated generation was left as ciphertext under a key that no longer existed. Now
 *  the rewrite covers everything and proves it read back BEFORE the key moves, a failure throws with
 *  nothing changed, and the key is retired (renamed aside), never deleted (Decisions 1 and 4). */
export function disableEncryption(): SyncStatus {
  if (!userDataDir) throw new Error('disableEncryption: memory not initialised')
  assertWritable()
  if (encKey) {
    rewriteEncryptionSet(null) // decrypts with the key still set; throws if anything didn't read back
    keepInRing(encKey) // a line we couldn't open was copied through as-is: it stays readable this session
    encKey = null
  }
  const p = keyCachePath() as string
  if (!inspectMemoryKey(p).absent) {
    // Moved aside so the next launch doesn't pick it back up — and kept, in the read ring, for good.
    try { retireSecretFile(p, 'encryption-disabled') } catch (err) { recordSwarmError('swarmMemory.disableEncryption.retireFailed', err, {}) }
  }
  const op = optoutPath()
  if (op) { try { fs.writeFileSync(op, '1') } catch { /* ignore */ } } // remember the choice across launches
  rememberKeys()
  reloadFrom(shardFiles())
  return getSyncStatus()
}

/**
 * v1.26 — the WRITE half of key injection, and the reason `encKey` alone is not enough.
 *
 * maybeAutoEncrypt() MINTS a key and persists it with `writeSecret` → `safeStorage`. In the memory
 * utilityProcess there is no safeStorage, so `isOsEncryptionAvailable()` is false and maybeAutoEncrypt
 * early-returns — meaning enableLocalEncryption() would be a SILENT NO-OP there: the user ticks
 * "encrypt my memory", nothing happens, and the store stays plaintext.
 *
 * So the mint + keychain write stay in MAIN (the only process that has a keychain), and the already-
 * unwrapped key is adopted here: encrypt this device's existing plaintext shard under it and reload.
 * That is exactly maybeAutoEncrypt() minus the two steps a child process cannot perform.
 *
 * Re-keying is REFUSED, not silently applied: a different key would render every existing ciphertext
 * line permanently unreadable.
 *
 * CONTRACT: this ALWAYS rewrites this device's whole own set and the archive, so call it only when the
 * key is genuinely NEW (main just minted it, or the user re-enabled encryption) — never on every
 * launch, or a 475 MB store gets decrypted and re-encrypted at every boot. Passing the key that is
 * already in force is legal (it is how a fresh mint ciphertext-ifies a store that initSwarmMemory just
 * read as plaintext), but it is not free.
 *
 * A rewrite that fails throws — with the key still in force, since it is already on disk: new lines
 * are ciphertext, and the lines it didn't get to stay readable plaintext.
 */
export function adoptEncryptionKey(key: Buffer): SyncStatus {
  if (!userDataDir) throw new Error('adoptEncryptionKey: memory not initialised')
  const k = normalizeInjectedKey(key)
  if (!k) throw new Error('adoptEncryptionKey: key required')
  if (encKey && !encKey.equals(k)) {
    throw new Error('adoptEncryptionKey: a different key is already active — refusing to re-key')
  }
  assertWritable()
  const op = optoutPath()
  if (op) { try { fs.rmSync(op, { force: true }) } catch { /* ignore */ } } // adopting a key clears the opt-out
  encKey = k
  rememberKeys()
  try {
    rewriteEncryptionSet(k) // ciphertext-ify any plaintext still in our own set and the archive
  } catch (err) {
    recordSwarmError('swarmMemory.adoptKey.rewriteFailed', err, {})
    throw err
  }
  reloadFrom(shardFiles())
  return getSyncStatus()
}

/**
 * Decision 1 — the ONLY way past LOCKED: start writing under a NEW key.
 *
 * Main has already moved the old key file aside (renamed, byte-verified, never deleted) and minted this
 * one exclusively; it passes every retired key that still unwraps. Nothing is rewritten: memories under
 * the old key stay on disk exactly as they are, readable again the moment that key works (it is
 * retried on every launch). The one line appended is an encrypted key-epoch marker — the newest
 * encrypted line of the log now opens under the key in force, so the next launch's mismatch check
 * passes instead of locking the store all over again.
 */
export function startNewMemoryKey(key: Buffer, readKeys: Buffer[] = []): SyncStatus {
  if (!userDataDir) throw new Error('startNewMemoryKey: memory not initialised')
  const k = normalizeInjectedKey(key)
  if (!k) throw new Error('startNewMemoryKey: key required')
  const before = { encKey, readRing: [...readRing], keyProblem, ownLock }
  keepInRing(encKey) // the key we are leaving may still open older lines
  for (const r of normalizeRing(readKeys)) keepInRing(r)
  readRing = readRing.filter((r) => !r.equals(k))
  encKey = k
  keyProblem = null
  ownLock = null
  if (!appendShardLine(JSON.stringify({ keyEpoch: Date.now() }), 'key-epoch', { fsync: true })) {
    // Without the marker the next launch would lock again; say so now instead, and stay as we were.
    ;({ encKey, readRing, keyProblem, ownLock } = before)
    throw new Error('Could not write to the memory log, so the new key was not started. Nothing was changed.')
  }
  try { fs.rmSync(path.join(userDataDir, ENCRYPTION_OPTOUT_FILE), { force: true }) } catch { /* ignore */ } // a new key means encryption is on
  rememberKeys()
  bumpSearchGen()
  return getSyncStatus()
}

function loadOrCreateSalt(): Buffer {
  const p = saltPath()
  if (!p) return newSalt()
  // F4: an existing salt is AUTHORITATIVE — read it and NEVER overwrite it. Minting a
  // replacement on a transient read hiccup, a half-synced file, or a bad merge would
  // re-derive a different key and permanently orphan every peer's ciphertext. Surface it.
  if (fs.existsSync(p)) {
    let b: Buffer
    try { b = Buffer.from(fs.readFileSync(p, 'utf8').trim(), 'base64') }
    catch { throw new Error('memory salt unavailable — retry (the encryption salt could not be read)') }
    if (b.length !== 16) throw new Error('memory salt malformed — retry (refusing to overwrite the existing salt)')
    return b
  }
  // F11: create write-once. If a peer wins the race after existsSync, adopt the winner
  // rather than clobbering it — the same passphrase must derive the same key everywhere.
  const s = newSalt()
  try {
    fs.writeFileSync(p, s.toString('base64'), { flag: 'wx' })
    return s
  } catch {
    try {
      const b = Buffer.from(fs.readFileSync(p, 'utf8').trim(), 'base64')
      if (b.length === 16) return b
    } catch { /* fall through to surface */ }
    throw new Error('memory salt unavailable — retry (could not create or read the encryption salt)')
  }
}

// Find one encrypted line across the synced shards, to validate a passphrase.
function findAnyEncryptedLine(): string | null {
  for (const f of shardFiles()) {
    let found: string | null = null
    // Stream from bytes and stop at the first hit — never decode a whole (possibly >512 MiB) shard
    // into one string (see forEachShardLine).
    try {
      forEachShardLine(f, (line) => {
        const s = line.trim()
        if (isEncryptedLine(s)) { found = s; return false }
      })
    } catch { continue }
    if (found !== null) return found
  }
  return null
}

// ---- Decision 4: the encryption rewrite ----

const REKEY_SUFFIX = '.rekey.tmp'

/**
 * Re-encode every line this device owns under `target` — or as plaintext, for null: the WHOLE own set
 * (every rotated generation, not only the active file) and the archive.
 *
 * Its predecessor rewrote only the active file and swallowed its own failures, and its callers then
 * deleted the key. On a rotated store that left whole generations as ciphertext under a key that no
 * longer existed. So, in this order — and the caller retires nothing until it returns:
 *   1. every file is streamed into `<file>.rekey.tmp` and fsync'd; the originals are untouched;
 *   2. every temp file is read BACK from disk and must hold exactly the lines that were written, each
 *      one we re-encoded opening under the target and parsing — else every temp is dropped and it
 *      throws, having changed nothing;
 *   3. only then does each temp replace its original.
 * A crash in 1-2 changes nothing. A crash in 3 leaves some files old and some new, and the ring reads
 * both, because the caller still holds every key. Lines this session can't open, and torn lines, are
 * copied through byte for byte — never re-encoded, never dropped.
 */
function rewriteEncryptionSet(target: Buffer | null): void {
  const files = [...ownShardSet(), archivePath() as string].filter((f) => fs.existsSync(f))
  const staged: string[] = []
  try {
    for (const file of files) {
      const tmp = file + REKEY_SUFFIX
      staged.push(tmp)
      verifyTranscoded(tmp, target, transcodeFile(file, tmp, target))
    }
  } catch (err) {
    for (const tmp of staged) { try { fs.rmSync(tmp, { force: true }) } catch { /* ignore */ } }
    throw err
  }
  // A swap that fails partway leaves some files new and some old — every caller still holds every key,
  // so both read — but it must not leave the unswapped temps lying beside them.
  let swapped = 0
  try {
    for (const file of files) { replaceFile(file + REKEY_SUFFIX, file); swapped++ }
  } finally {
    for (const file of files.slice(swapped)) { try { fs.rmSync(file + REKEY_SUFFIX, { force: true }) } catch { /* ignore */ } }
    activeShardBytes = -1 // rewritten from scratch — re-stat on the next append
    archiveCache = null
    archiveCacheKey = ''
  }
}

function parsesAsJson(s: string): boolean {
  try { JSON.parse(s); return true } catch { return false }
}

/** Stream `src` into `tmp`, re-encoding every line we can open, and fsync it. Never holds the file:
 *  this is the own log, which is the one that can be past V8's string cliff (see forEachShardLine).
 *  Returns what the read-back must find. */
function transcodeFile(src: string, tmp: string, target: Buffer | null): { lines: number; readable: number } {
  let lines = 0
  let readable = 0
  const fd = fs.openSync(tmp, 'w')
  try {
    let buf = ''
    forEachShardLine(src, (line) => {
      const s = line.trim()
      if (!s) return
      lines++
      const plain = isEncryptedLine(s) ? decryptWithRing(s) : s
      let out = s // not ours to re-encode: copied through as it is
      if (plain !== null && parsesAsJson(plain)) { out = target ? encryptLine(target, plain) : plain; readable++ }
      buf += out + '\n'
      if (buf.length >= 4 * 1024 * 1024) { fs.writeFileSync(fd, buf); buf = '' }
    })
    if (buf) fs.writeFileSync(fd, buf)
    fs.fsyncSync(fd)
  } finally { fs.closeSync(fd) }
  return { lines, readable }
}

/** Read a transcoded file back from DISK: the same number of lines, and every line we re-encoded
 *  opening under the target and parsing. Anything else means what is on disk is not what we wrote. */
function verifyTranscoded(tmp: string, target: Buffer | null, wrote: { lines: number; readable: number }): void {
  let lines = 0
  let readable = 0
  // Our own output has no blank lines, so every line counts — a blank one would be a mismatch.
  forEachShardLine(tmp, (line) => {
    const s = line.trim()
    lines++
    const enc = isEncryptedLine(s)
    const plain = target ? (enc ? decryptLine(target, s) : null) : (enc ? null : s)
    if (plain !== null && parsesAsJson(plain)) readable++
  })
  if (lines !== wrote.lines || readable !== wrote.readable) {
    throw new Error(`encryption rewrite: ${path.basename(tmp)} did not read back as written (${readable}/${wrote.readable} readable, ${lines}/${wrote.lines} lines) — nothing was changed`)
  }
}

const ASIDE_SUFFIX = '.replaced'

/**
 * Rename `tmp` over `target`. Windows refuses a rename over a file something holds open, and the usual
 * fix — delete the target, then rename — would destroy the only copy if the retry failed too. So the
 * target is moved aside instead, moved back if the swap can't complete, and only dropped once the new
 * file is in place. (A crash between the two renames is repaired at the next init: see
 * restoreInterruptedSwaps.)
 */
function replaceFile(tmp: string, target: string): void {
  try { fs.renameSync(tmp, target); return } catch { /* held open: swap it aside */ }
  const aside = target + ASIDE_SUFFIX
  try { fs.rmSync(aside, { force: true }) } catch { /* ignore */ }
  fs.renameSync(target, aside)
  try { fs.renameSync(tmp, target) }
  catch (err) { try { fs.renameSync(aside, target) } catch { /* ignore */ } throw err }
  try { fs.rmSync(aside, { force: true }) } catch { /* ignore */ }
}

/**
 * A crash between replaceFile's two renames leaves an original ONLY under `<file>.replaced`. Left like
 * that, init would recreate `<file>` empty — the memories in it invisible — and the next swap of that
 * file would clear the aside, deleting the only copy. So before anything recreates an own file (the
 * active shard, a rotated generation, the archive), one found only as its aside is put back. Restoring
 * the original is always safe: whoever was swapping still held every key that reads it. Nothing is
 * deleted; an aside whose file exists was a completed swap, and the next swap clears it.
 */
function restoreInterruptedSwaps(active: string): void {
  const dir = path.dirname(active)
  const prefix = rotationPrefix(active)
  const targets = [archivePath() as string]
  try {
    for (const n of fs.readdirSync(dir)) {
      if (!n.endsWith(ASIDE_SUFFIX)) continue
      const base = n.slice(0, -ASIDE_SUFFIX.length)
      if (base === path.basename(active) || rotationGen(base, prefix) !== null) targets.push(path.join(dir, base))
    }
  } catch { /* an unreadable folder: init reports it in a moment */ }
  for (const target of targets) {
    if (fs.existsSync(target) || !fs.existsSync(target + ASIDE_SUFFIX)) continue
    try {
      fs.renameSync(target + ASIDE_SUFFIX, target)
      recordAnomaly('swap-restored', `${path.basename(target)} was restored from an interrupted rewrite`)
    } catch (err) {
      recordSwarmError('swarmMemory.swap.restoreFailed', err, { target })
    }
  }
}

// Shard compaction thresholds — only worth rewriting a large shard that's mostly dead lines.
const COMPACT_MIN_LINES = 200
const COMPACT_DEAD_RATIO = 0.5
// ...except that "dead LINES" is the wrong unit once a store gets big, and being wrong about the
// unit is how a 3.2 GB generation sat uncompacted forever.
//
// Compaction replaces a deleted entry's add line with a tombstone line. In LINES that is a wash —
// one line out, one line in — so a store with 84k deleted entries out of 388k scored a dead ratio
// of roughly ZERO and was judged healthy. In BYTES it is nothing of the sort: the add carried ~8 KB
// of content and embedding, the tombstone is ~60 bytes. That store was ~700 MB of pure dead weight,
// re-read and re-decrypted at every launch, sitting behind a gate that said "nothing to do here".
//
// So: a second trigger, on the fraction of our own ADDS that are dead. Adds are where the bytes
// are, which makes this a byte estimate that costs no I/O.
const COMPACT_DEAD_ADD_RATIO = 0.15

/**
 * Compact THIS device's append-only shard (shard-never-compacted). The log accumulates a line
 * per write/edit/delete/reinforce forever, so per-reload parse cost grows even as the live count
 * stays flat. Compaction rewrites the shard down to its EXACT CRDT contribution — the current
 * live own entries (dropping superseded edits + adds for since-deleted entries), the coalesced
 * usage deltas, and every tombstone / deleted-hash / clear-epoch line (kept so the deletions
 * still propagate to peers). A reload here or on any peer therefore converges to the identical
 * state. It is ATOMIC (temp+rename) and ABORTS if any line is locked/corrupt, so it can never
 * drop data it couldn't account for. Gated on size + dead-ratio unless forced.
 */
/**
 * Would compaction actually rewrite anything? Answered from MEMORY, without touching the disk.
 *
 * This exists because the real answer is ruinously expensive: read the entire shard, AES-decrypt
 * every line, JSON.parse it, rebuild, then AES-RE-ENCRYPT every output line -- and only THEN ask
 * "was there enough dead weight to bother?". Measured on a real 450 MB / 107k-line encrypted shard:
 *
 *     readFileSync                   792 ms
 *     split                           56 ms
 *     decrypt + parse x 107,288     1592 ms
 *     re-encrypt x 107,288          1835 ms
 *     join                           120 ms
 *     ------------------------------------
 *     4.4 SECONDS of synchronous main-thread work, every 30 minutes -- and then DISCARDED,
 *     because a healthy store is never 50% dead. That was the app going "(Not Responding)".
 *
 * The gate only ever needed an ESTIMATE, and an estimate is free: we know how many lines our own
 * shard has (we wrote them) and which of our entries are still live (they are in memory).
 *
 * Deliberately biased toward saying YES. The estimate omits patch/reinforce/clear lines, so it can
 * only ever OVER-state dead weight -- meaning it may send us off to do work that turns out to be
 * unnecessary, but it can never skip a compaction that was genuinely needed. A wrong guess costs
 * time; it cannot cost correctness.
 */
function compactionMayBeWorthwhile(): boolean {
  // An over-cap file is its own reason, independent of how live it is: a generation past the cap is
  // one nothing else will ever split, and splitting it is the only way the read cost comes down.
  // A handful of stats once per 30 minutes.
  if (ownSetHasOversizedFile()) return true
  if (ownShardLines < COMPACT_MIN_LINES) return false
  if (ownShardAddIds.size === 0) return true // we know nothing about our shard -> go and look properly
  const liveIds = new Set<string>(entries.map((e) => e.id))
  let liveOwn = 0
  for (const id of ownShardAddIds) if (liveIds.has(id)) liveOwn++
  // Under-counts the real `after` (ignores patch/reinforce/clear lines) -> OVER-states dead weight.
  const estimatedAfter = liveOwn + tombstones.size + tombstonedHashes.size
  const estimatedDeadRatio = (ownShardLines - estimatedAfter) / ownShardLines
  if (estimatedDeadRatio >= COMPACT_DEAD_RATIO) return true
  // The byte-shaped trigger (see COMPACT_DEAD_ADD_RATIO). Counted over ADDS only, so the small
  // bookkeeping lines can't inflate it into firing on a healthy store.
  return (ownShardAddIds.size - liveOwn) / ownShardAddIds.size >= COMPACT_DEAD_ADD_RATIO
}

/** Is any file in our own set past the rotation cap? True for a generation sealed before rotation
 *  existed, which is precisely the file that most needs splitting and that nothing else will. */
function ownSetHasOversizedFile(): boolean {
  for (const f of ownShardSet()) {
    try { if (fs.statSync(f).size > maxShardBytes) return true } catch { /* gone / unreadable */ }
  }
  return false
}

/** The same two triggers, decided on the REAL numbers once the output shape is known. Kept beside
 *  the estimate so the two can't drift into disagreeing about what "worth it" means. */
function worthRewriting(before: number, after: number, liveOwn: number, ownAdds: number): boolean {
  if (ownSetHasOversizedFile()) return true
  if (before < COMPACT_MIN_LINES) return false
  if ((before - after) / before >= COMPACT_DEAD_RATIO) return true
  return ownAdds > 0 && (ownAdds - liveOwn) / ownAdds >= COMPACT_DEAD_ADD_RATIO
}

/** @internal test-only */
export function _compactionMayBeWorthwhileForTests(): boolean { return compactionMayBeWorthwhile() }
/** @internal test-only */
export function _ownShardStateForTests(): { lines: number; addIds: number } {
  return { lines: ownShardLines, addIds: ownShardAddIds.size }
}

export function compactSelfShard(opts?: { force?: boolean }): { compacted: boolean; before: number; after: number } {
  // The measured worst offender in this file (see the cost table above): when the gate says yes, this
  // reads the whole shard, decrypts every line and re-encrypts every line — synchronously, on the
  // thread that pumps the PTY. If it stalls, the stall must say `memory:compact`, not `sync-work`.
  return compactSelfShardImpl(opts)
}

function compactSelfShardImpl(opts?: { force?: boolean }): { compacted: boolean; before: number; after: number } {
  // LOCKED: compaction rewrites the own log from what it can read, and a locked log is mostly what
  // it can't. It already aborts on the first unreadable line; this says so before reading a byte.
  if (!memPath || ownLock) return { compacted: false, before: 0, after: 0 }
  // Tier-2: a LOCAL-only store (no syncDir) is now compactable too — but ONLY when nothing has been
  // evicted, else on-disk entries outside the 500k hot window would be dropped. Sync shards: as before.
  if (!syncDir && evictedAny) return { compacted: false, before: 0, after: 0 }
  // THE GATE, MOVED IN FRONT OF THE WORK. Everything below -- the 450 MB read, the 107k
  // decrypts, the 107k re-encrypts -- used to run BEFORE we asked whether it was worth doing.
  if (!opts?.force && !compactionMayBeWorthwhile()) {
    return { compacted: false, before: ownShardLines, after: ownShardLines }
  }
  // Stream the shard from its bytes (see forEachShardLine): a >512 MiB shard read as one 'utf8'
  // string fatals V8 uncatchably, and compaction runs on a timer, so it must be safe at any size.
  //
  // v1.38.2 — read the whole OWN SET (active + rotated generations), not just the active file. A
  // rotated generation was previously unreachable by every compaction path there is, so a store
  // that rolled over kept its dead weight permanently and re-decrypted it on every single launch.
  // Counting lines instead of holding them: `rawLines` for a 3.2 GB set is millions of strings and
  // roughly the file's own size in RAM, on top of the hot window we already hold.
  const files = ownShardSet()
  const ownAddIds = new Set<string>()
  const shardTombstones = new Set<string>()
  const shardDeletedHashes = new Set<string>()
  const shardClearedIds = new Set<string>()
  let shardClearEpoch = 0
  const shardReinforce = new Map<string, number>()
  const patchLines: string[] = []
  let before = 0
  let unreadable = false
  let unaccountable = false // a locked or corrupt line — bytes we cannot rewrite over
  for (const f of files) {
    if (unaccountable) break
    try {
      forEachShardLine(f, (line) => {
        if (unaccountable || !line.trim()) return
        before++
        // Accumulate as we stream and retain NOTHING per line. The old shape collected the shard's
        // raw lines first and classified afterwards, which for a 3.2 GB set means millions of live
        // strings — the file's own size in RAM, on top of the hot window this process already holds,
        // inside the very process whose memory footprint is the reason the store moved out of main.
        const c = classifyShardLine(line)
        switch (c.t) {
          case 'add': ownAddIds.add(c.entry.id); break
          case 'delete': shardTombstones.add(c.id); break
          case 'deleteHash': shardDeletedHashes.add(c.hash); break
          case 'clear': shardClearEpoch = Math.max(shardClearEpoch, c.before); break
          case 'clearIds': for (const id of c.ids) shardClearedIds.add(id); break
          case 'reinforce': for (const d of c.deltas) shardReinforce.set(d.id, (shardReinforce.get(d.id) ?? 0) + d.used); break
          case 'patch': patchLines.push(JSON.stringify({ patch: { hash: c.hash, project: c.project, ...(c.projectKey && { projectKey: c.projectKey }) } })); break
          case 'locked':
          case 'corrupt':
            unaccountable = true // never rewrite over data we can't read
            break
          case 'skip':
            break
        }
      })
    } catch {
      // An unreadable generation is not an empty one (F31). Rewriting the set now would silently
      // drop everything that file holds, so do nothing at all and leave the bytes for a later run.
      unreadable = true
      break
    }
  }
  if (unreadable) return { compacted: false, before: 0, after: 0 }
  if (unaccountable) return { compacted: false, before, after: before }
  if (before === 0) return { compacted: false, before: 0, after: 0 }

  // Live own entries = own add-ids still present in the merged hot window (all tombstones / clears
  // / dedup already applied), re-emitted in their CURRENT form.
  const liveById = new Map<string, MemoryEntry>(entries.map((e) => [e.id, e] as [string, MemoryEntry]))
  let liveOwnCount = 0
  for (const id of ownAddIds) if (liveById.has(id)) liveOwnCount++

  const emit = (plain: string): string => (encKey ? encryptLine(encKey, plain) : plain)
  const reinforce = [...shardReinforce.entries()].filter(([id, u]) => u !== 0 && liveById.has(id)).map(([id, used]) => ({ id, used, ts: Date.now() }))

  // The compacted set, YIELDED rather than collected. Materialising it was fine for one 450 MB
  // shard; for a whole set it is the re-encrypted text of every live entry — ~2.5 GB of strings in
  // the field — held all at once, in the same 4 GB heap that already holds the parsed hot window.
  // The writer below consumes this lazily, so peak cost is one line plus a 4 MB buffer.
  //
  // Clear lines lead, exactly as before: reloadFrom only marks an own add as epoch-vulnerable when
  // it appears BEFORE a clear line in the same file, so emitting clears first means nothing this
  // device wrote can be retro-cleared by a peer's wall clock.
  function* compacted(): Generator<string> {
    if (shardClearEpoch > 0) yield emit(JSON.stringify({ clearedBefore: shardClearEpoch }))
    if (shardClearedIds.size > 0) yield emit(JSON.stringify({ clearedIds: [...shardClearedIds] }))
    for (const id of ownAddIds) { const e = liveById.get(id); if (e) yield emit(serializeEntry(e)) }
    if (reinforce.length > 0) yield emit(JSON.stringify({ reinforce }))
    for (const id of shardTombstones) yield emit(JSON.stringify({ deleted: id }))
    for (const hash of shardDeletedHashes) yield emit(JSON.stringify({ deletedHash: hash }))
    for (const p of patchLines) yield emit(p)
  }

  // The line count the output WILL have — known without generating it, so the gate stays in front
  // of the work.
  const after = (shardClearEpoch > 0 ? 1 : 0) + (shardClearedIds.size > 0 ? 1 : 0) + liveOwnCount +
    (reinforce.length > 0 ? 1 : 0) + shardTombstones.size + shardDeletedHashes.size + patchLines.length
  if (!opts?.force && !worthRewriting(before, after, liveOwnCount, ownAddIds.size)) {
    return { compacted: false, before, after: before } // not enough dead weight to bother
  }
  try {
    writeOwnSet(compacted())
  } catch (err) {
    recordSwarmError('swarmMemory.compact.failed', err, { memPath })
    return { compacted: false, before, after: before }
  }
  activeShardBytes = -1 // the shard was rewritten from scratch — re-stat on the next append
  reloadFrom(shardFiles())
  return { compacted: true, before, after }
}

/**
 * Replace this device's whole own set with `out`, split so no file exceeds the rotation cap.
 *
 * The ordering is the entire point and it is not the obvious one. There is no atomic multi-file
 * swap, so a crash mid-way must leave the union of what is on disk a SUPERSET of the live state,
 * never a subset: reloadFrom dedups adds by id, so seeing an entry twice is free, while missing one
 * is unrecoverable. Hence — write every new generation under numbers that do not exist yet, THEN
 * empty the active shard, THEN delete the old generations. Interrupt it at any point and the worst
 * outcome is a store that is temporarily larger than it needs to be, which the next run fixes.
 *
 * Writing straight into `<base>.jsonl` first, the natural way to do this, would be the subset case.
 */
function writeOwnSet(out: Iterable<string>): void {
  if (!memPath) return
  const active = memPath
  const prefix = rotationPrefix(active)
  const existing = rotatedShardFiles(active)
  let nextGen = 1
  for (const f of existing) {
    const g = rotationGen(f, prefix)
    if (g !== null) nextGen = Math.max(nextGen, g + 1)
  }

  // One file at a time, streamed: open a temp, append until the cap, then roll. Same durability
  // contract as atomicWriteLines (temp + fsync + rename) — not reused because it takes a whole
  // file's worth of lines up front, and never holding that is the entire point here.
  //
  // The LAST chunk becomes the active shard and every earlier one becomes a generation, which is
  // why a chunk is only renamed once the next line proves it wasn't the last. That ordering keeps
  // the ordinary case ordinary: output that fits under the cap produces exactly one file, named
  // exactly what it was named before, and compaction stays invisible to every store but the huge
  // ones. Appends also keep landing in a file that already holds the newest entries.
  const CHUNK = 4 * 1024 * 1024
  let fd: number | null = null
  let tmp = ''
  let buf = ''
  let bytes = 0
  const fresh: string[] = []
  const openNext = (): number => {
    tmp = active + '.compact-' + String(fresh.length) + '.tmp'
    buf = ''
    bytes = 0
    return fs.openSync(tmp, 'w')
  }
  const seal = (target: string): void => {
    if (fd === null) return
    try {
      if (buf) fs.writeFileSync(fd, buf)
      fs.fsyncSync(fd)
    } finally { fs.closeSync(fd); fd = null }
    // The target can be the active shard: replaceFile never deletes it before the new one is in place.
    replaceFile(tmp, target)
    fresh.push(target)
  }
  try {
    for (const line of out) {
      const size = Buffer.byteLength(line, 'utf8') + 1
      // A single line bigger than the cap still gets written — it just gets a file to itself. The
      // cap is a target for read cost; data is not negotiable.
      if (fd !== null && bytes > 0 && bytes + size > maxShardBytes) seal(active.replace(/[.]jsonl$/, '.' + String(nextGen++) + '.jsonl'))
      if (fd === null) fd = openNext()
      buf += line + "\n"
      bytes += size
      if (buf.length >= CHUNK) { fs.writeFileSync(fd, buf); buf = '' }
    }
    // Whatever is still open was the tail, so it lands on the active shard. Renaming over it is the
    // one name we cannot avoid reusing — and it is safe here precisely because everything that file
    // used to hold is either already sealed into a new generation above or is in this very chunk.
    if (fd !== null) seal(active)
    else atomicWriteLines(active, []) // nothing survived compaction at all
  } catch (err) {
    // Leave every pre-existing file exactly where it is and clean up after ourselves: the old set is
    // still the complete store, so a failed compaction costs nothing but the time it took.
    if (fd !== null) { try { fs.closeSync(fd) } catch { /* ignore */ } }
    try { if (tmp) fs.rmSync(tmp, { force: true }) } catch { /* ignore */ }
    for (const f of fresh) { if (f !== active) { try { fs.rmSync(f, { force: true }) } catch { /* ignore */ } } }
    throw err
  }
  // Every line is durable. ONLY NOW may the originals go.
  for (const f of existing) {
    try { fs.unlinkSync(f) } catch (err) { recordSwarmError('swarmMemory.compact.unlinkFailed', err, { shard: f }) }
  }
}

// ---- Brain export / import (portable .zip) --------------------------------

/** Serialize the FULL current brain (the live merged entries + usage) as an ARRAY of JSONL lines —
 *  the portable memory content for an export. Returns the array rather than one joined string on
 *  purpose: a large brain (568 MB in the field) joined into a single string exceeds V8's max string
 *  length and throws RangeError, breaking export for exactly the biggest brains (see fileLines.ts).
 *  Each line crosses the memory-process IPC and lands in the zip independently. Always plaintext (the
 *  archive carries its own integrity/opt encryption). Deliberately add-only: no tombstones/clear
 *  lines, so importing this into another brain never DELETES anything there — it only contributes. */
export function exportMemorySnapshot(): string[] {
  const lines: string[] = entries.map(serializeEntry)
  const reinforce = [...usageMap.entries()].filter(([, u]) => u !== 0).map(([id, used]) => ({ id, used, ts: Date.now() }))
  if (reinforce.length > 0) lines.push(JSON.stringify({ reinforce }))
  return lines
}

/** Merge an exported memory snapshot (an ARRAY of JSONL lines — see exportMemorySnapshot) into THIS
 *  brain (grow-only CRDT union — additive, never destructive). Takes lines, not one joined string, so
 *  a >512 MiB brain imports without ever building a string past V8's max length. Adds are deduped by
 *  id/content-hash on reload; usage deltas are folded in. Lines are appended through the normal path,
 *  so they inherit at-rest encryption if this store is encrypted. Returns how many rows were added. */
export function importMemorySnapshot(lines: string[]): { imported: number } {
  if (!memPath || !lines || lines.length === 0) return { imported: 0 }
  assertWritable()
  let imported = 0
  for (const line of lines) {
    const s = line.trim()
    if (!s) continue
    const c = classifyShardLine(s)
    if (c.t !== 'add' && c.t !== 'reinforce') continue // only additive content is imported
    if (appendShardLine(s, 'brain-import', { fsync: false }) && c.t === 'add') {
      ownShardAddIds.add(c.entry.id) // imported adds are ours too, for the compaction gate
      imported++
    }
  }
  reloadFrom(shardFiles())
  return { imported }
}

// Enable encryption (first time) OR unlock an already-encrypted store on a new
// device: derive the key from the passphrase + the store's salt, validate it
// against any existing ciphertext, (re-)encrypt this device's shard set, and reload.
//
// It is also v1's way past a locked SYNC shard, so it is the one writer that runs while LOCKED: the
// passphrase is checked against the ciphertext before anything is re-encoded.
//
// The passphrase key is NOT persisted. v1 cached it in memory-sync.key — the DEVICE key's own file —
// overwriting the key the local brain is encrypted under (Decision 1). It lives for this session, and
// the key it replaces stays in the read ring, so nothing goes dark mid-session.
export function setSyncPassphrase(passphrase: string): SyncStatus {
  if (!syncDir) throw new Error('setSyncPassphrase: cross-machine sync is not enabled')
  if (!passphrase || !passphrase.trim()) throw new Error('setSyncPassphrase: passphrase required')
  const key = deriveKey(passphrase, loadOrCreateSalt())
  // If the store already holds ciphertext, the passphrase must decrypt it.
  const sample = findAnyEncryptedLine()
  if (sample && decryptLine(key, sample) === null) {
    throw new Error('Incorrect passphrase for the existing encrypted memory.')
  }
  const prev = encKey
  keepInRing(prev)
  encKey = key
  try {
    rewriteEncryptionSet(key) // the own sync shard set and the archive
  } catch (err) {
    // Nothing was re-keyed, so nothing should be written under the new key either. It stays in the
    // ring all the same: a rewrite that died while swapping files may have left one of them under it.
    keepInRing(key)
    encKey = prev
    throw err
  }
  reloadFrom(shardFiles())
  return getSyncStatus()
}

// Turn encryption off: decrypt this device's shard set back to plaintext. (Peers stay encrypted until
// they do the same.) It never touches a key file (Decision 5): v1 deleted memory-sync.key here, and
// that file is the DEVICE key, which the local brain needs whatever this folder does.
export function disableSyncEncryption(): SyncStatus {
  if (!syncDir) throw new Error('disableSyncEncryption: cross-machine sync is not enabled')
  assertWritable()
  if (encKey) {
    rewriteEncryptionSet(null) // decrypts with the key still set; throws having changed nothing
    keepInRing(encKey)
    encKey = null
  }
  reloadFrom(shardFiles())
  return getSyncStatus()
}

// Turn cross-machine sync on (point at a synced folder) or off (null = local-only).
// Persists the choice and re-initialises from the new location, with this session's key material.
export function setSyncDir(dir: string | null): SyncStatus {
  if (!userDataDir) throw new Error('setSyncDir: memory not initialised')
  const clean = dir && dir.trim() ? path.resolve(dir.trim()) : null
  // Already off: nothing to do. This used to re-run init anyway — a full reload of the brain for
  // nothing, and in the memory host a reload without its key (Decision 3).
  if (!clean && !syncDir) return getSyncStatus()
  // Turning sync OFF never writes the local brain file (Decision 5). v1 snapshotted the merged union
  // OVER swarm-memory.jsonl: this computer's own log, encrypted under the device key, replaced by a
  // copy made under whatever key sync happened to be using. Now the local log is simply reopened as
  // it was left. Memories written while syncing stay in the folder's shard, where nothing removes them.
  writeSyncConfig(userDataDir, clean)
  initSwarmMemory(userDataDir, { syncDir: clean })
  return getSyncStatus()
}

// ---- WP-G: memory-at-rest secret scrub ----
//
// Secrets must be redacted OUT of a memory BEFORE the brain stores it. A key that reaches the
// store isn't just at rest on disk — it's embedded into a vector and later RECALLED and
// re-injected into another agent's context, which is exactly the leak the AI Security Center
// exists to close. So the scrub runs on the WRITE path, ahead of the hash/embed/persist.
//
// The ~70-rule scanner lives in aiSecurity.ts, which imports `electron` at module scope —
// importing it here would drag electron into swarmMemory's electron-free unit suite. So the
// scrubber is INJECTED, exactly like the embedder (embedOverride/_setEmbedFnForTests): main
// installs the real one at startup, tests inject a fake, and with nothing installed the write
// path is a byte-for-byte no-op. aiSecurity's ScanResult is a superset of MemoryScrubResult,
// so `scanText` satisfies this contract directly.

/** What swarmMemory needs back from a secret scanner: the redacted text + how many it found. */
export interface MemoryScrubResult {
  redacted: string
  hitCount: number
}

export type MemoryScrubber = (content: string) => MemoryScrubResult

/** Install the secret scrubber used on the write path (src/main/index.ts wires aiSecurity's
 *  scanText, gated on the `memoryScrub` setting). `null` uninstalls it — content is then
 *  stored verbatim, which is also the default when main never wires one up. */
export function setMemoryScrubber(fn: MemoryScrubber | null): void {
  scrubFn = fn
}

/** @internal test-only — the same seam under the file's test-seam naming. */
export function _setScrubFnForTests(fn: MemoryScrubber | null): void {
  scrubFn = fn
}

/** Observable proof the scrub is doing work: how many writes were redacted this session and
 *  how many secrets that removed. Feeds the security panel / dashboard; per-write reporting
 *  rides on the TRANSIENT `scrubbed` count of the entry memoryWrite returns. */
export function memoryScrubStats(): { scrubbedWrites: number; secretsRedacted: number } {
  return { scrubbedWrites, secretsRedacted }
}

// Run the installed scrubber over a memory's content. Returns the text to store and how many
// secrets were redacted out of it.
function scrubContent(raw: string): { content: string; hits: number } {
  if (!scrubFn) return { content: raw, hits: 0 }
  try {
    const r = scrubFn(raw)
    // Swap the text in ONLY when a secret was actually found (and the scrubber handed back a
    // usable string): secret-free content must land byte-for-byte as the agent wrote it — no
    // silent normalization via a scanner round-trip.
    if (!r || typeof r.redacted !== 'string' || !(r.hitCount > 0)) return { content: raw, hits: 0 }
    scrubbedWrites++
    secretsRedacted += r.hitCount
    return { content: r.redacted, hits: r.hitCount }
  } catch (err) {
    // Fail OPEN, loudly. The scanner is pure regex and shouldn't throw; if it does, dropping the
    // agent's memory would be the bigger harm — so store it and surface the failure rather than
    // letting a broken scrubber silently disable the protection.
    recordSwarmError('swarmMemory.scrub.failed', err, { kind: 'memory-scrub' })
    recordAnomaly('scrub-failed', 'secret scrubber threw — content was stored unscrubbed')
    return { content: raw, hits: 0 }
  }
}

// ---- Embedding helper ----
//
// Delegates to the in-process local embedder (bge-small via WASM). The
// embedOverride seam lets tests inject deterministic vectors, and the
// embeddingsAvailable flag both forces keyword-only mode in tests and caches a
// "model is dead, stop trying" signal so we don't repeatedly attempt loads.

async function embed(text: string, isQuery: boolean): Promise<number[] | null> {
  if (embedOverride) {
    try {
      const r = await embedOverride(text)
      if (!Array.isArray(r)) return null
      if (r.length > MAX_EMBEDDING_DIM) return null
      return r
    } catch (err) {
      if (isEmbedDeferred(err)) throw err // OF-25: stopped for typing, not failed
      return null
    }
  }
  if (embeddingsAvailable === false) return null  // forced off (tests) / known-dead model
  try {
    const emb = await embedText(text, { isQuery })
    // F29: the REAL model must output EXACTLY EMBED_DIM — a wrong bundled model (e.g. 768)
    // would otherwise pass a loose <=1024 gate, fail the packed store's ===EMBED_DIM check,
    // and silently collapse recall onto the slow/legacy path.
    if (!emb || emb.length !== EMBED_DIM) {
      // F8: only latch OFF when the model is genuinely dead (localEmbedder owns the terminal
      // loadFailed latch → isEmbedderReady()===false). A transient per-call null with a
      // loaded model must NOT permanently downgrade the whole session to keyword-only.
      // (embeddingsAvailable is true|null here — the early `=== false` return excluded false.)
      if (!isEmbedderReady()) {
        embeddingsAvailable = false
        recordSwarmError('swarmMemory.embed.unavailable', new Error('embedder not ready or wrong dim'), {})
      }
      return null
    }
    embeddingsAvailable = true
    return emb
  } catch (err) {
    if (isEmbedDeferred(err)) throw err // OF-25: stopped for typing, not failed: never latch keyword-only for it
    if (!isEmbedderReady()) {
      embeddingsAvailable = false
      recordSwarmError('swarmMemory.embed.unavailable', err, {})
    }
    return null
  }
}

/** Whether the local semantic embedder is available (vs the keyword-only fallback).
 *  Not-yet-probed (null) reports true — the bge model is bundled and normally loads; a
 *  probe flips it false only on a real failure. Feeds the dashboard reliability SLI. */
export function embeddingsReady(): boolean {
  return embeddingsAvailable !== false
}

// Exposed for tests
export function _setEmbeddingsAvailable(v: boolean | null): void {
  embeddingsAvailable = v
  bumpSearchGen() // toggling embed availability changes results — invalidate the cache
}

export function _setEmbedFnForTests(fn: ((text: string) => Promise<number[] | null>) | null): void {
  embedOverride = fn
  bumpSearchGen() // swapping the embedder changes results — invalidate the cache
}

/** F26: how many durable (fsync'd) appends have happened — lets tests prove high-value
 *  writes are flushed to disk while bulk chunks are not, without spying on fs. */
export function _fsyncCountForTests(): number { return fsyncCount }
