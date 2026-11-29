// Lumopolis annotations: what a person confirmed in the pane, kept apart from the compiled world so a
// recompile never loses it. One JSON file per world under `<dir>/world/annotations/`, named by the
// sha256 of the world key (any key is safe as a file name), written atomically with async fs.
// DSN R6 (D6-1a): main is the one writer. Every write runs in one queue per annotations folder, shared by every store on
// that folder in the process (adoption included); the world host sends main its adds and copies (annotationClient) and
// waits for the answer. No lock file decides who wins. Each change carries an op id (D6-2), and an add inside a design's
// transaction is written pending until the design's save records its op id (D6-3).
// A display read shows nothing when the file cannot be read; a writer never writes after a failed read: a held file is read
// again, any other read error refuses the add (a fixed, path-free WorldReadError), and a file that does not parse reads as
// none and is moved aside to a numbered .bad backup by the next write (DSN R5, T5).
// DSN R7: no write runs before main holds the single-instance lock (D7-1, annotationWrites.ts); nothing joins a transaction
// implicitly, only work handed its handle runs in it (D7-2); a rename copy is an op in the queue settled like a design's add
// (D7-3); what shows is what the design (or the copy's record) records (D7-4); and an intent carries its op id, so a replay is
// answered from the first result (D7-5).
// DSN R8: a transaction is one sequential owner whose calls run one at a time and which ends when its function settles
// (D8-1); a caller is told only an op's durable status (D8-2); only the notes shown under an id count toward its cap (D8-3).
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomUUID } from 'node:crypto'
import { access, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { Claim, ClaimState, Evidence, EvidenceKind, WorldDoc } from '../../shared/world/types'
import { isRuntimeText, namesOfRuntimeText, runtimeText } from '../../shared/world/runtimeNames'
import { annotationWritesArmed, armAnnotationWrites } from './annotationWrites'
import { copyAside, moveAside, retryLocked, type Sleep } from './storeFiles'
import { WORLD_SAVE_FAILED, WorldReadError, worldFileName, type StoreTx, type WorldLoadOptions, type WorldStore } from './worldStore'

export const MAX_ANNOTATION_TEXT = 400
export const MAX_ANNOTATION_EVIDENCE = 8
export const MAX_ANNOTATIONS_PER_ITEM = 20
/** The longest evidence ref and excerpt kept; a longer one is cut and ends in an ellipsis. */
export const MAX_EVIDENCE_REF = 512
export const MAX_EVIDENCE_EXCERPT = 400
const capped = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max - 1)}…` : s)
/** What annotating an id that is not a building or line of the world answers. */
export const NO_PART = 'No part with that id.'

export interface AnnotationStore {
  /** Item id → its annotations, oldest first. Empty when none were stored or the file is unreadable. */
  list(key: string): Promise<Record<string, Claim[]>>
  /** Adds one annotation: text capped at MAX_ANNOTATION_TEXT, evidence at MAX_ANNOTATION_EVIDENCE, the oldest dropped past MAX_ANNOTATIONS_PER_ITEM.
   *  Rejects with WorldReadError (code ANNOTATIONS_READ_FAILED) when the stored annotations cannot be read, writing nothing.
   *  The same note on the part already, shown there, is not added again (DSN R4, D4-6).
   *  DSN R6 (D6-2, D6-3): the claim carries the op id of its add. Inside a transaction on a design (the designer's annotate)
   *  the add is written pending, with what its cap took: the transaction's end keeps it when the design's save recorded the
   *  op id, and otherwise takes back exactly that op's claim and puts back what it took, never acting by value.
   *  DSN R7: it joins a transaction only when handed its handle (`opts.tx`, D7-2), and only then is a design's add pending.
   *  `opts.op` is the op id a world host chose for the intent (D7-5): an op already applied is answered as it was, writing
   *  nothing (even once the cap evicted its note), and one settleOp refused rejects (WORLD_SAVE_FAILED). */
  add(key: string, itemId: string, claim: Claim, opts?: AddOptions): Promise<void>
  /**
   * Copies each renamed item's annotations (old id -> new id) to its new id, after any it already has, a claim held under
   * both kept once and the item capped as an add caps it (idMigration.ts). The old ids keep theirs (WP5 fix I2) but no longer
   * show them (MOVED_SUFFIX). Writes only when a claim was not yet under its new id or the record changes, and rejects when a
   * write fails.
   * DSN R7 (D7-3): an op in the folder's queue like any write, read inside its transaction, so an add queued before it is
   * copied. Its copies carry its op id and are pending until the record (MOVED_SUFFIX, its `#ops`) says the copy landed: a
   * crash between the two writes takes the copy back whole at the next transaction or start-up. A copy never evicts a note
   * the new id holds: past the cap the old id's notes stay under it, hidden, not lost. `opts.op` as for add.
   */
  copyRenamed(key: string, renames: Record<string, string>, opts?: AddOptions): Promise<void>
  /**
   * Adds, after each part's own and in the order given, the claims a part does not hold yet: a design file saved before
   * DSN R3-2 carried its notes, and a load moves the ones the store lacks into it. A claim the part holds, or one copied
   * away from it (MOVED_SUFFIX), is left out, so two loads at once add each once. The part is capped as an add caps it.
   * DSN R4 (D4-4): the same write marks the key as moved (listStrict's `migrated`), so a design's notes move once, across
   * restarts. DSN R5 (T2): a key marked already is skipped, writing nothing; it rejects, writing nothing and marking
   * nothing, when the stored annotations cannot be read. A runtime-names claim is added only to a part that holds none.
   * DSN R7 (D7-2): inside a transaction, it is handed the handle (`tx`).
   */
  addMissing(key: string, byItem: Record<string, Claim[]>, tx?: StoreTx): Promise<void>
  /**
   * DSN R4 (D4-4, D4-7): what list shows, and whether the key's design notes were moved into the store (addMissing marks
   * it, in the same write). Unlike list it rejects with WorldReadError (code ANNOTATIONS_READ_FAILED) when the stored
   * annotations cannot be read, held through the retries or not parsing, so a caller can tell none from unread.
   * DSN R7 (D7-2): handed the handle of a transaction on the key (`tx`), it shows what that transaction holds, its pending
   * adds included; otherwise only what is final (every add the design does not record taken back).
   */
  listStrict(key: string, missing?: Record<string, Claim[]>, tx?: StoreTx): Promise<{ byItem: Record<string, Claim[]>; migrated: boolean }>
  /** DSN R5: runs `work` as one transaction on the key's annotations (createAnnotationStore says how). DSN R7 (D7-2): with
   *  the handle of a running transaction (`tx`), it runs in that one; without it, it queues behind every write. DSN R8
   *  (D8-1): calls handed one handle run one at a time, each after the one before it settled, and a handle used once the
   *  function it was handed to settled rejects (TX_ENDED), writing nothing. `work` must await all it starts: awaiting, inside
   *  a transaction, a call on the same folder made without the handle never returns (it queues behind the transaction). */
  transact<T>(key: string, work: (tx: StoreTx) => Promise<T>, tx?: StoreTx): Promise<T>
  /** DSN R7 (D7-4): runs `work`, a read of a design and its notes together, in the folder's queue, so no write lands between
   *  the two (a newer generation's note never shows on an older design). With a running transaction's handle it runs at once
   *  (a handle whose transaction ended rejects, TX_ENDED, D8-1). */
  reading<T>(key: string, work: () => Promise<T>, tx?: StoreTx): Promise<T>
  /** DSN R7 (D7-5): whether the op an intent carried was applied. One that was not is refused from now on, in the same
   *  write, so a late copy of the intent never applies it: the answer is final either way. DSN R8 (D8-2): the op is fenced
   *  first, in this process: when the answer cannot be learned (this rejects), every later write to the key's file refuses it
   *  unless it was applied already, and the next transaction there writes the refusal down before anything else (begin). */
  settleOp(key: string, op: string): Promise<'applied' | 'refused'>
  /** DSN R6 (D6-3): at start-up, settles every file's pending adds as a transaction would (createAnnotationStore says how).
   *  Never rejects: a file that cannot be settled now is logged, and the next transaction on its key settles it first.
   *  DSN R7 (D7-1): does nothing before main holds the single-instance lock (startAnnotationWrites). */
  recover(): Promise<void>
}

/** DSN R7: how an add or a rename copy runs: in a running transaction (`tx`, D7-2), and as the op a world host chose (`op`,
 *  D7-5). */
export interface AddOptions {
  tx?: StoreTx
  op?: string
}

const STATES = new Set<string>(['proposed', 'observed', 'inferred', 'verified'])
export const EVIDENCE_KINDS = new Set<string>(['file', 'symbol', 'test', 'transcriptStep', 'memory', 'commit', 'trace', 'metric', 'log', 'deploy', 'person'])
const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** A well-formed, capped claim from whatever was given (or read back from disk), else null. */
export function cleanClaim(v: unknown): Claim | null {
  if (!isRec(v) || typeof v.text !== 'string' || !STATES.has(v.state as string) || !Array.isArray(v.evidence)) return null
  const evidence: Evidence[] = []
  for (const e of v.evidence) {
    if (evidence.length === MAX_ANNOTATION_EVIDENCE) break
    if (isRec(e) && EVIDENCE_KINDS.has(e.kind as string) && typeof e.ref === 'string') {
      // HOLD-B #92: a test's excerpt says where its result came from ("from a test report", testStatus.ts), and the card shows
      // it. Only the test status may say that, so a note's test evidence keeps none, written or read back.
      evidence.push(typeof e.excerpt === 'string' && e.kind !== 'test' ? { kind: e.kind as EvidenceKind, ref: capped(e.ref, MAX_EVIDENCE_REF), excerpt: capped(e.excerpt, MAX_EVIDENCE_EXCERPT) } : { kind: e.kind as EvidenceKind, ref: capped(e.ref, MAX_EVIDENCE_REF) })
    }
  }
  if (evidence.length === 0) return null
  // A runtime-names claim is rebuilt from its checked names: never cut mid-name by the text cap.
  const text = isRuntimeText(v.text) ? runtimeText(namesOfRuntimeText(v.text)) : v.text.slice(0, MAX_ANNOTATION_TEXT)
  return { text, state: v.state as ClaimState, evidence }
}

const isRuntime = (c: Claim): boolean => isRuntimeText(c.text)

/** The claims of one item as kept: the newest MAX_ANNOTATIONS_PER_ITEM notes, plus at most one runtime-names claim (the newest), which no cap counts. */
function capClaims(list: Claim[]): Claim[] {
  return [...list.filter((c) => !isRuntime(c)).slice(-MAX_ANNOTATIONS_PER_ITEM), ...list.filter(isRuntime).slice(-1)]
}

/**
 * DSN R8 (D8-3): one item's claims capped by what shows: the claims a rename hid under the id (`away`, claimKeys: MOVED_SUFFIX)
 * are capped among themselves, apart from those it shows, so a hidden note never takes a shown one's place, and a note
 * added or copied there never evicts a hidden one (an older build still shows it under the id: WP5 fix I2). Each group
 * keeps its newest, as capClaims keeps them, in their order.
 */
function capShown(list: Claim[], away: ReadonlySet<string>): Claim[] {
  if (away.size === 0) return capClaims(list)
  const keep = new Set([...capClaims(list.filter((c) => !away.has(claimKey(c)))), ...capClaims(list.filter((c) => away.has(claimKey(c))))])
  const kept = list.filter((c) => keep.has(c))
  return [...kept.filter((c) => !isRuntime(c)), ...kept.filter(isRuntime)]
}

/** DSN R8 (D8-3): the most a file keeps under one id, read back or written: what capShown keeps, the shown and the hidden. */
function capStored(list: Claim[]): Claim[] {
  return [...list.filter((c) => !isRuntime(c)).slice(-2 * MAX_ANNOTATIONS_PER_ITEM), ...list.filter(isRuntime).slice(-2)]
}

/**
 * DSN R6 (D6-2): the op id each stored claim was written by, as its file keeps it (`op`). Kept beside the claim objects, not
 * in them, so a claim compares, dedupes and is recorded as moved by its value alone (claimKey), and a caller is handed plain
 * claims. A claim read back from a file without one (written before DSN R6) has none.
 */
const opOf = new WeakMap<Claim, string>()

/** DSN R4 (D4-4): the file's mark (its value `true`) that a design's notes were moved into it; never an item id. */
export const MIGRATED_KEY = '#migrated'
/** DSN R6 (D6-3): the file's list of adds not final yet (PendingOp); never an item id. DSN R7 (D7-8), an accepted limit: an
 *  older build drops the list when it writes the file, so the adds it held stay as they are, final, whatever their design
 *  recorded (older builds are not run side by side with this one). */
export const PENDING_KEY = '#pending'
/** DSN R7 (D7-5): the file's lists of the op ids of the intents it applied, and of those settleOp refused; never item ids.
 *  Each keeps the newest MAX_OP_MARKS: a world host asks again about an op within seconds of sending it (its call's timeout),
 *  so an op this many writes old is never asked about again. An older build drops both lists when it writes the file, and
 *  then a host's replay of an op from before that write is applied again (an accepted limit: older builds are not run
 *  side by side with this one; DSN R7, D7-8). */
export const APPLIED_KEY = '#applied'
export const REFUSED_KEY = '#refused'
export const MAX_OP_MARKS = 512
/** The intents' op ids a file records: those applied, and those refused. */
interface Marks {
  applied: string[]
  refused: string[]
}
const noMarks = (): Marks => ({ applied: [], refused: [] })
/** The list with `op` remembered as its newest entry, the oldest dropped past `max`. */
const remember = (list: readonly string[], op: string, max = MAX_OP_MARKS): string[] => [...list.filter((o) => o !== op), op].slice(-max)

/**
 * DSN R6 (D6-3): an add written inside a design's transaction, not final until the design's save records its op id. It
 * holds the world key (file names are hashes: start-up recovery finds the design by it), the part, what the add's cap took
 * (`evicted`: the oldest note, the runtime-names claim it replaced, or the copy it moved to the end), and, for a note copied
 * away from the part and added there again, its claimKey (`moved`), which a rollback copies away again.
 */
interface PendingOp {
  op: string
  key: string
  itemId: string
  evicted: Claim[]
  moved?: string
  /** DSN R7 (D7-3): a rename copy's entry (its itemId empty, nothing evicted): its op's claims are its copies, in any item,
   *  final once the record of claims copied away lists the op (`#ops`), taken back otherwise. */
  copy?: true
}

/** Whether a parsed file carries the mark. */
const markedIn = (parsed: unknown): boolean => isRec(parsed) && parsed[MIGRATED_KEY] === true
/** A claim as its file keeps it: with the op id that made it, when it has one. */
const onDisk = (c: Claim): Claim => {
  const op = opOf.get(c)
  return op === undefined ? c : ({ ...c, op } as Claim)
}
/** The file's text: the claims (each with its op id), the mark when `migrated`, the pending adds when there are any, and the
 *  intents' op ids applied and refused (D7-5) when there are any. */
const fileText = (all: Record<string, Claim[]>, migrated: boolean, pending: readonly PendingOp[] = [], marks: Marks = noMarks()): string => {
  const out: Record<string, unknown> = Object.create(null)
  for (const [id, list] of Object.entries(all)) out[id] = list.map(onDisk)
  if (migrated) out[MIGRATED_KEY] = true
  if (pending.length > 0) {
    out[PENDING_KEY] = pending.map((p) => ({ op: p.op, key: p.key, itemId: p.itemId, evicted: p.evicted.map(onDisk), ...(p.moved !== undefined ? { moved: p.moved } : {}), ...(p.copy ? { copy: true } : {}) }))
  }
  if (marks.applied.length > 0) out[APPLIED_KEY] = marks.applied
  if (marks.refused.length > 0) out[REFUSED_KEY] = marks.refused
  return JSON.stringify(out)
}

/** A claim read from a file, with the op id the file gives it. */
const readClaim = (raw: unknown): Claim | null => {
  const claim = cleanClaim(raw)
  if (claim && isRec(raw) && typeof raw.op === 'string' && raw.op !== '') opOf.set(claim, raw.op)
  return claim
}
const isClaim = (c: Claim | null): c is Claim => c !== null

/** The file holds `{ [itemId]: Claim[] }`; anything malformed in it is dropped rather than trusted. */
function cleanFile(parsed: unknown): Record<string, Claim[]> {
  const out: Record<string, Claim[]> = Object.create(null)
  if (!isRec(parsed)) return out
  for (const [id, list] of Object.entries(parsed)) {
    if (id === PENDING_KEY || id === APPLIED_KEY || id === REFUSED_KEY || !Array.isArray(list)) continue
    const claims = capStored(list.map(readClaim).filter(isClaim))
    if (claims.length > 0) out[id] = claims
  }
  return out
}

/** The file's pending adds; an entry of another shape is dropped (and the next write keeps a copy of the file first). */
function cleanPending(parsed: unknown): PendingOp[] {
  const list = isRec(parsed) ? parsed[PENDING_KEY] : undefined
  if (!Array.isArray(list)) return []
  return list.flatMap((p: unknown): PendingOp[] => {
    if (!isRec(p) || typeof p.op !== 'string' || typeof p.key !== 'string' || typeof p.itemId !== 'string' || !Array.isArray(p.evicted)) return []
    const evicted = p.evicted.map(readClaim).filter(isClaim)
    return [{ op: p.op, key: p.key, itemId: p.itemId, evicted, ...(typeof p.moved === 'string' ? { moved: p.moved } : {}), ...(p.copy === true ? { copy: true as const } : {}) }]
  })
}

/** The file's op ids under `name` (APPLIED_KEY, REFUSED_KEY), newest last; any entry not a non-empty string is dropped. */
function cleanOps(parsed: unknown, name: string): string[] {
  const list = isRec(parsed) ? parsed[name] : undefined
  return Array.isArray(list) ? list.filter((o): o is string => typeof o === 'string' && o !== '').slice(-MAX_OP_MARKS) : []
}

const annotationsFolder = (dir: string): string => join(dir, 'world', 'annotations')
const annotationsFileOf = (dir: string, key: string): string => join(annotationsFolder(dir), `${createHash('sha256').update(key).digest('hex')}.json`)

const pause = (ms: number): Promise<void> => new Promise((r) => { setTimeout(r, ms) })
const codeOf = (e: unknown): string => String((e as { code?: unknown } | null)?.code ?? '')

/** Each annotations folder's queue in this process: the tail of the work queued on it. */
const queues = new Map<string, Promise<void>>()
const folderId = (folder: string): string => resolve(folder)

/**
 * DSN R6 (D6-1a), R7 (D7-2): runs `work` alone among this process's writes to the folder, after every piece of work queued
 * on it before, whether that failed or not. Main is the one process that writes annotations, so this one queue decides the
 * order of every write. It never runs work at once because other work is running: nothing joins implicitly. Work inside a
 * transaction runs in it only when handed the transaction's handle (transact, reading); anything else, a timer or promise
 * the transaction started included, queues behind it.
 * DSN R8 (D8-1): a transaction ends when its function settles, so the queue moves on then, whatever that function started
 * and left running. A call on the folder made without the handle while a transaction runs queues normally and runs after
 * it; awaiting such a call inside the transaction is a programming error (it waits for the transaction, which waits for
 * it), so every production call inside a transaction passes the handle (withAnnotations and designer.ts do). Dev and test
 * builds report one that waits SELF_WAIT_MS behind the transaction it was started in (createAnnotationStore's `queued`).
 */
function serialized<T>(folder: string, work: () => Promise<T>): Promise<T> {
  const id = folderId(folder)
  const next = (queues.get(id) ?? Promise.resolve()).then(work)
  const tail = next.then(() => undefined, () => undefined)
  queues.set(id, tail)
  void tail.then(() => {
    if (queues.get(id) === tail) queues.delete(id)
  })
  return next
}

/** DSN R7 (D7-1): the error every write path rejects with before main holds the single-instance lock: nothing is written. */
const notArmed = (): Error => Object.assign(new Error(WORLD_SAVE_FAILED), { name: 'WorldSaveError', code: 'WORLD_SAVE_FAILED' })

/** DSN R8 (D8-1): the error a handle used after its transaction ended rejects with (its code TX_ENDED): nothing is written. */
const txEnded = (): Error => Object.assign(new Error(WORLD_SAVE_FAILED), { name: 'WorldSaveError', code: 'TX_ENDED' })

/** DSN R8 (D8-1): how long a call made without the handle may wait behind the open transaction it was started in before a
 *  dev or test build reports it (awaited there, it never runs). A call that is not awaited there runs once it ends. */
export const SELF_WAIT_MS = 1000
const devChecks = (): boolean => process.env.NODE_ENV === 'test' || process.env.NODE_ENV === 'development'
const SELF_WAIT = "[world annotations] a call made without its handle waits behind the transaction it was started in; awaited there it never runs: pass the handle"

/** DSN R8 (D8-2): each notes file's op ids settleOp fenced and could not yet write down as refused (the file's resolved path
 *  -> op ids). Shared by every store in the process, as the folder's queue is. */
const fences = new Map<string, Set<string>>()

/**
 * DSN R7 (D7-1): lets main write annotations, once it holds the single-instance lock, and settles at once what a crash left
 * pending (recover). Main calls it only after app.requestSingleInstanceLock() succeeded: a second launch never holds the
 * lock, so it never writes, and never takes back a note the first launch's live transaction wrote.
 */
export function startAnnotationWrites(store: Pick<AnnotationStore, 'recover'>): void {
  armAnnotationWrites()
  void store.recover()
}

/** The rename errors a virus scanner or the indexer holding the file causes on Windows, for a moment. A rename refused with
 *  one is tried again after 100 ms x the attempt, ANNOTATION_RENAME_ATTEMPTS times in all (about a second of pauses, as
 *  graceful-fs does and as gitSource's renameWithRetry does for a world's sources); any other error throws at once. */
export const ANNOTATION_RENAME_RETRY_CODES: readonly string[] = ['EPERM', 'EACCES', 'EBUSY']
const ANNOTATION_RENAME_ATTEMPTS = 5
export const ANNOTATION_RENAME_RETRY_TOTAL_MS = 100 * ((ANNOTATION_RENAME_ATTEMPTS - 1) * ANNOTATION_RENAME_ATTEMPTS) / 2

async function renameRetrying(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await rename(from, to)
    } catch (err) {
      if (attempt >= ANNOTATION_RENAME_ATTEMPTS || !ANNOTATION_RENAME_RETRY_CODES.includes(codeOf(err))) throw err
      await pause(100 * attempt)
    }
  }
}

/** Write `text` to `target` whole or not at all: a temp file beside it, then a rename (tried again while Windows refuses it
 *  for a moment). The temp file never outlives a failure. DSN R7 (D7-3): its folder is made here, by the first write, so a
 *  transaction that writes nothing (a rename copy with nothing to copy) leaves no folder behind. */
async function writeAtomic(target: string, text: string): Promise<void> {
  const tmp = `${target}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
  await mkdir(dirname(target), { recursive: true })
  try {
    await writeFile(tmp, text, 'utf8')
    await renameRetrying(tmp, target)
  } catch (err) {
    await rm(tmp, { force: true })
    throw err
  }
}

/** Beside a new key's file: the older keys whose files could not be read when it was adopted, to be tried on a later open. */
export const ADOPT_PENDING_SUFFIX = '.adopt-pending'

/** WP3 round 3 (M5): an older key that cannot be adopted is tried on at most ADOPT_RETRY_OPENS opens in all, each try
 *  after the first only once ADOPT_RETRY_BACKOFF_MS has passed, doubled after every try (1, 2, 4 ... 64 minutes: about two
 *  hours in all). A file held for good costs a few reads, never about a second on every open; then it is given up on and
 *  logged, its file is left as it was, and the record keeps it as given up. An open with nothing due reads only the
 *  record. */
export const ADOPT_RETRY_OPENS = 8
export const ADOPT_RETRY_BACKOFF_MS = 60_000
/** The `next` of a key given up on: it stays in the record, so no later open reads its file again. */
export const ADOPT_GIVEN_UP = Number.MAX_SAFE_INTEGER

/** One older key still to adopt: how many opens tried it, and the time from which the next one may. */
export interface PendingKey {
  key: string
  tries: number
  next: number
}

const isPendingKey = (v: unknown): v is PendingKey => {
  const p = v as Partial<PendingKey> | null
  return typeof p?.key === 'string' && Number.isFinite(p.tries) && Number.isFinite(p.next)
}

/** The older keys still to adopt, or null when nothing is pending (no marker, or one that cannot be read now). A round 2
 *  record (a list of keys) reads as tried once and due now; an entry of neither shape is dropped. */
async function readPending(file: string): Promise<PendingKey[] | null> {
  let parsed: unknown
  try {
    parsed = JSON.parse(await readFile(file, 'utf8'))
  } catch {
    return null
  }
  if (!Array.isArray(parsed)) return []
  return parsed.flatMap((v: unknown): PendingKey[] => (typeof v === 'string' ? [{ key: v, tries: 1, next: 0 }] : isPendingKey(v) ? [v] : []))
}

/** Records the older keys still to adopt, or removes the record when there are none. Resolves whether that landed. */
async function keepPending(file: string, keys: PendingKey[]): Promise<boolean> {
  try {
    if (keys.length > 0) await writeAtomic(file, JSON.stringify(keys))
    else await rm(file, { force: true })
    return true
  } catch {
    return false
  }
}

/**
 * WPA fix M2: a world key is its root's project key, and WPA gave a few spellings of a folder (Git Bash `/c/...`, Cygwin, WSL
 * `/mnt/c/...`, doubled separators) the canonical key instead of their own. A normal Windows root keeps its key, so this is a
 * no-op for it. For a root whose key changed, the annotations a person made under its older keys follow it to the new key the
 * first time the world opens. Fix round 2 (R-M2), DSN R6 (D6-1a): it runs in the annotations folder's queue, as every write
 * there does (so an add cannot replace the copy, nor the copy an add); every older key that has a file is merged in, in the order
 * given, a claim found under two keys kept once, each item capped as an add caps it; the file is written whole (a temp file,
 * then a rename). A file the new key already has keeps every claim it holds (they are the newer ones), no older file is
 * ever deleted, and it never throws. Resolves with the older keys it merged, or an empty list.
 * WP3 round 2: an older file that exists but cannot be read (held by another program through the retries) is not given up
 * on. Its key is recorded beside the new key's file (ADOPT_PENDING_SUFFIX), and every later open tries it again, even once
 * the new key has a file of its own: its claims then go in before the new key's own (which are newer), nothing of the new
 * key's file is lost, and the record goes once nothing is left to try. A new key's file that cannot be read keeps the record.
 * WP3 round 3 (M2): a record that adds keys is written BEFORE the merged file, so no crash between the two leaves a new
 * key's file without the record of what is still to try; a record that cannot be written means nothing is written, and the
 * next open starts over. A record that only shrinks is written after the merged file: a crash between them leaves keys
 * already merged in it, and merging them again changes nothing.
 * WP3 round 3 (M3): a new key's file that appears while the older files are read (the world host saved it meanwhile) is
 * merged into the same way, its own claims last, so what was read is not dropped. When that file cannot be read, every key
 * read or held goes in the record instead, for a later open to try again.
 * WP3 round 3 (M5): each key in the record carries its tries and when the next may run (ADOPT_RETRY_OPENS,
 * ADOPT_RETRY_BACKOFF_MS). An open before any key is due reads only the record; a key tried ADOPT_RETRY_OPENS times is
 * given up on, with a log line, and stays in the record so that no later open reads it again.
 * DSN R7 (D7-6, D7-1): all of it runs in the folder's queue, the record of keys still to adopt read and written there too,
 * so no write to the folder lands between what adoption reads and what it writes. The new key's file is read as a
 * transaction reads it (its pending adds settled first), and the merged file keeps its mark, its pending adds' outcome and
 * its intents' op ids. Before main holds the single-instance lock it adopts nothing and writes nothing.
 */
export async function adoptAnnotationAliases(dir: string, key: string, aliasKeys: readonly string[], deps: { sleep?: Sleep; now?: () => number } = {}): Promise<string[]> {
  return buildStore(dir, { sleep: deps.sleep, now: deps.now }).adopt(key, aliasKeys)
}

/** HOLD-B #17: the older keys the record beside `key`'s annotations still holds (due, waiting, or given up on), or none.
 *  Each was handed to adoptAnnotationAliases as this folder's on an earlier open. */
export async function pendingAdoptionKeys(dir: string, key: string): Promise<string[]> {
  return ((await readPending(`${annotationsFileOf(dir, key)}${ADOPT_PENDING_SUFFIX}`)) ?? []).map((p) => p.key)
}

/**
 * HOLD-B #37 (WP5 M4/N3): beside a world's annotations, the claims an id rename copied away from each old id, as
 * `{ [oldId]: claim JSON[] }`. The old id keeps them in its file (an older build, which still gives that id, finds them there:
 * WP5 fix I2), but this build no longer shows them under it, so a different part that later gets the old id shows only its
 * own: a namesake folder that took the plain name back once the other went, say. A part renamed back to the id, or the same
 * note added there again, shows again.
 */
export const MOVED_SUFFIX = '.moved'
type Moved = Record<string, string[]>
const claimKey = (c: Claim): string => JSON.stringify(c)

/** DSN R8 (D8-3): what the record's text holds: the claims copied away from each id, and the rename copies that landed
 *  (MOVED_OPS_KEY). None of either for no text, or text that does not parse. */
function parseMoved(text: string | null): { moved: Moved; ops: string[] } {
  const moved: Moved = Object.create(null)
  let parsed: unknown
  try {
    parsed = text === null ? undefined : JSON.parse(text)
  } catch {
    parsed = undefined
  }
  if (!isRec(parsed)) return { moved, ops: [] }
  for (const [id, list] of Object.entries(parsed)) {
    if (id === MOVED_OPS_KEY) continue
    const keys = Array.isArray(list) ? list.filter((k): k is string => typeof k === 'string') : []
    if (keys.length > 0) moved[id] = keys
  }
  const ops = parsed[MOVED_OPS_KEY]
  return { moved, ops: Array.isArray(ops) ? ops.filter((o): o is string => typeof o === 'string' && o !== '') : [] }
}

/** The record, empty when it is missing or cannot be read (what the file holds then shows, as before the record). */
async function readMoved(file: string): Promise<Moved> {
  return parseMoved(await readFile(file, 'utf8').catch(() => null)).moved
}

/**
 * DSN R7 (D7-3): the record's list of the rename copies that landed (their op ids, newest last), under MOVED_OPS_KEY: a copy's
 * write of the record is its commit point, so a copy pending in the notes file is final once its op id is here. Each later
 * transaction settles a pending copy first (begin), so a file holds at most one copy pending and the newest MAX_MOVED_OPS
 * always cover it. An older build drops the list when it writes the record, and then a copy still pending is taken back
 * (an accepted limit: older builds are not run side by side with this one; D7-8).
 */
const MOVED_OPS_KEY = '#ops'
export const MAX_MOVED_OPS = 64

/** The record's list of copies that landed, read strictly: none when the record is missing (or a folder: it cannot hold
 *  one) or does not parse; it rejects when the record cannot be read (a held one is read again first). */
async function readMovedOps(file: string, sleep: Sleep = pause, read: (file: string, encoding: 'utf8') => Promise<string> = readFile): Promise<string[]> {
  let text: string
  try {
    text = await retryLocked(() => read(file, 'utf8'), sleep)
  } catch (err) {
    if (isMissing(err) || codeOf(err) === 'EISDIR') return []
    throw err
  }
  return parseMoved(text).ops
}

/** Writes the record, keeping its list of copies that landed with `addOps` added (D7-3), or removes it when it holds
 *  nothing. Rejects when that fails, or when the list it keeps cannot be read. */
async function writeMoved(file: string, moved: Moved, addOps: readonly string[] = []): Promise<void> {
  let ops = await readMovedOps(file)
  for (const op of addOps) ops = remember(ops, op, MAX_MOVED_OPS)
  if (Object.keys(moved).length > 0 || ops.length > 0) await writeAtomic(file, JSON.stringify(ops.length > 0 ? { ...moved, [MOVED_OPS_KEY]: ops } : moved))
  else await rm(file, { force: true })
}

/** holdb-review M4: the record beside the new key's file (`target`) with each older key's record added, written before the
 *  merged file, so what an older key hid under an id stays hidden under the new key. A claim the new key's own file (`own`)
 *  shows under that id is newer than that record and stays shown, and so does one another older key in `found` shows there
 *  (holdb-codex-review round 2: the same note added there on its own): only the key that renamed it away hid it. Rejects when
 *  the record cannot be written; adoption then writes nothing and tries again later. */
async function carryMoved(dir: string, target: string, own: Record<string, Claim[]> | null, found: ReadonlyArray<[string, Record<string, Claim[]>]>): Promise<void> {
  const file = `${target}${MOVED_SUFFIX}`
  const have = await readMoved(file)
  const records: Array<[Record<string, Claim[]>, Moved]> = [[own ?? {}, have]]
  for (const [old, claims] of found) records.push([claims, await readMoved(`${annotationsFileOf(dir, old)}${MOVED_SUFFIX}`)])
  const shown = new Map<string, Set<string>>()
  for (const [claims, moved] of records) {
    for (const [id, list] of Object.entries(shownClaims(claims, moved))) shown.set(id, new Set([...(shown.get(id) ?? []), ...list.map(claimKey)]))
  }
  const out: Moved = Object.assign(Object.create(null), have)
  for (const [, moved] of records.slice(1)) {
    for (const [id, keys] of Object.entries(moved)) {
      const mine = shown.get(id) ?? new Set<string>()
      const add = keys.filter((k) => !mine.has(k))
      if (add.length > 0) out[id] = [...new Set([...(out[id] ?? []), ...add])]
    }
  }
  if (JSON.stringify(out) !== JSON.stringify(have)) await writeMoved(file, out)
}

/** The claims as shown: `all` less those the record says were copied away from their id. */
function shownClaims(all: Record<string, Claim[]>, moved: Moved): Record<string, Claim[]> {
  const out: Record<string, Claim[]> = Object.create(null)
  for (const [id, list] of Object.entries(all)) {
    const away = new Set(moved[id] ?? [])
    // DSN R8 (D8-3): the shown notes, capped (a file keeps the hidden ones besides: capStored).
    const keep = capClaims(list.filter((c) => !away.has(claimKey(c))))
    if (keep.length > 0) out[id] = keep
  }
  return out
}

/** The record once `map` has copied the claims `shown` (the ones shown before the copy): each old id's claims are copied away
 *  from it, and those copied to an id show there again (a part renamed back, or two parts that swapped ids). Null when
 *  unchanged. */
function movedAfter(shown: Record<string, Claim[]>, map: ReadonlyMap<string, string>, moved: Moved): Moved | null {
  const out: Moved = Object.create(null)
  for (const [id, keys] of Object.entries(moved)) out[id] = keys
  const pairs = [...map].filter(([from, to]) => from !== to && shown[from] !== undefined)
  for (const [from] of pairs) out[from] = [...new Set([...(out[from] ?? []), ...shown[from].map(claimKey)])]
  for (const [from, to] of pairs) {
    const back = new Set(shown[from].map(claimKey))
    const left = (out[to] ?? []).filter((k) => !back.has(k))
    if (left.length > 0) out[to] = left
    else delete out[to]
  }
  return JSON.stringify(out) === JSON.stringify(moved) ? null : out
}


/** A world's stored annotations as read: the claims, whether its design notes were moved in (MIGRATED_KEY), the adds not
 *  final yet (PENDING_KEY), and the intents' op ids it applied and refused (D7-5). */
interface Stored {
  all: Record<string, Claim[]>
  migrated: boolean
  pending: PendingOp[]
  marks: Marks
}

/** What a transaction read, and the backup its next write of the file needs first: none, the file moved aside (it does not
 *  parse), or a copy kept (it holds what this version cannot read). */
interface StoredForWrite extends Stored {
  backup: 'move' | 'copy' | null
}

/** Seams for tests: the file read, the wait between reads of a held file, the clock that stamps a backup, and the write of
 *  the annotations file (handed the real write, to make it or fail it). */
export interface AnnotationStoreDeps {
  readFile?: (file: string, encoding: 'utf8') => Promise<string>
  sleep?: Sleep
  now?: () => number
  writeFileAtomic?: (file: string, text: string, write: (file: string, text: string) => Promise<void>) => Promise<void>
}

/** One transaction on a world's annotations, inside its folder's queue: the adds it wrote pending, the op ids a design's
 *  save recorded in it, whether it still runs (`open`), and (DSN R8, D8-1) the transaction holding the queue it runs in
 *  (`root`: itself, for one the queue ran) with, on a root, the writes still landing (`writes`), which its end waits for. */
interface Tx {
  key: string
  file: string
  folder: string
  ops: string[]
  recorded: Set<string>
  open: boolean
  root: Tx
  writes: Set<Promise<void>>
  /** An older key's read for adoption: a file that cannot be read is not logged here; adoption's back-off logs once. */
  quiet: boolean
}

/** DSN R8 (D8-1): the one sequential owner a handle stands for: its transaction, the tail of the calls handed the handle
 *  (each runs once the one before it settled, and reads what it left), and whether the function handed it still runs. */
interface Owner {
  tx: Tx
  chain: Promise<unknown>
  open: boolean
}

/** DSN R7 (D7-2), R8 (D8-1): the owner each handle stands for. Work runs in a transaction only when handed its handle. */
const ownerOf = new WeakMap<StoreTx, Owner>()

/** DSN R8 (D8-1): the transaction the running code was started in, for the dev check on a call made without its handle. */
const context = new AsyncLocalStorage<Tx>()

const noop = (): void => undefined

/** DSN R8 (D8-1): the error for a handle used after the function it was handed to settled, logged where it is made. */
const ended = (): Error => {
  console.warn("[world annotations] a transaction's handle was used after the transaction ended; nothing was written")
  return txEnded()
}

/** No such file: a missing file reads as none. */
const isMissing = (err: unknown): boolean => codeOf(err) === 'ENOENT'

/**
 * DSN R6 (D6-2, D6-3): the claims with every pending entry `decide` does not keep taken back, newest first: exactly the
 * claims its op wrote go (a rename copy's in every item, D7-3), and what its cap took comes back; a note it showed again
 * that had been copied away from the part (`moved`) is copied away again. `decide` answers true (final), false (taken
 * back) or undefined (left pending, as it is). `moved` is null when the record is unchanged; `left` is the entries left
 * pending and `dropped` the ops taken back.
 * DSN R7 (D7-8), an accepted limit: what a rollback puts back goes first among the part's notes (oldest first, as it was),
 * not where it stood; the notes the rollback leaves keep their order.
 */
function rolledBack(all: Record<string, Claim[]>, pending: readonly PendingOp[], record: Moved, decide: (p: PendingOp) => boolean | undefined): { all: Record<string, Claim[]>; moved: Moved | null; left: PendingOp[]; dropped: Set<string> } {
  const out: Record<string, Claim[]> = Object.assign(Object.create(null), all)
  let moved: Moved | null = null
  const left: PendingOp[] = []
  const dropped = new Set<string>()
  for (const p of [...pending].reverse()) {
    const kept = decide(p)
    if (kept === undefined) left.unshift(p)
    if (kept !== false) continue
    dropped.add(p.op)
    const items = p.copy ? Object.keys(out) : [p.itemId]
    for (const id of items) {
      // DSN R8 (D8-3): capped by what shows, the note this op showed again hidden once more.
      const away = new Set([...((moved ?? record)[id] ?? []), ...(id === p.itemId && p.moved !== undefined ? [p.moved] : [])])
      const next = capShown([...(p.copy ? [] : p.evicted), ...(out[id] ?? []).filter((c) => opOf.get(c) !== p.op)], away)
      if (next.length > 0) out[id] = next
      else delete out[id]
    }
    if (p.moved !== undefined) {
      moved ??= Object.assign(Object.create(null), record) as Moved
      const away = moved[p.itemId] ?? []
      if (!away.includes(p.moved)) moved[p.itemId] = [...away, p.moved]
    }
  }
  return { all: out, moved, left, dropped }
}

/**
 * DSN R7 (D7-3): `all` with each renamed item's claims shown (`from`) copied to its new id, after any it already has, a
 * claim held under both kept once; null when nothing is copied. A copy never evicts: the new id takes only as many of the
 * old id's notes (the newest) as its cap has room for, and a runtime-names claim only when it holds none. What is not
 * copied stays under the old id (hidden there by the record, not lost). Each copy is a new claim carrying `op`, so a
 * rollback takes back exactly the copies.
 * DSN R8 (D8-3): only what the new id shows counts toward its room: a claim the record (`record`) hides under it, copied
 * away by an earlier rename, takes none, unless this copy shows it there again (movedAfter).
 */
function copyInto(all: Record<string, Claim[]>, map: ReadonlyMap<string, string>, from: Record<string, Claim[]>, op: string, record: Moved): Record<string, Claim[]> | null {
  let out: Record<string, Claim[]> | null = null
  for (const [id, list] of Object.entries(from)) {
    const to = map.get(id)
    if (to === undefined || to === id) continue
    const have = (out ?? all)[to] ?? []
    const seen = new Set(have.map(claimKey))
    const away = new Set(record[to] ?? [])
    const back = new Set(list.map(claimKey))
    const shows = have.filter((c) => !away.has(claimKey(c)) || back.has(claimKey(c)))
    const fresh = list.filter((c) => !seen.has(claimKey(c)))
    const room = MAX_ANNOTATIONS_PER_ITEM - shows.filter((c) => !isRuntime(c)).length
    const notes = fresh.filter((c) => !isRuntime(c))
    const take = new Set([...(room > 0 ? notes.slice(-room) : []), ...(shows.some(isRuntime) ? [] : fresh.filter(isRuntime).slice(-1))])
    const add = fresh.filter((c) => take.has(c))
    if (add.length === 0) continue
    out ??= Object.assign(Object.create(null), all) as Record<string, Claim[]>
    out[to] = [...have, ...add.map((c) => {
      const copy: Claim = { ...c }
      opOf.set(copy, op)
      return copy
    })]
  }
  return out
}

/** DSN R7 (D7-5): an intent's op that settleOp refused rejects as a write before the lock does (notArmed): nothing is written. */
const writeRefused = notArmed

export function createAnnotationStore(dir: string, deps: AnnotationStoreDeps = {}): AnnotationStore {
  return buildStore(dir, deps).store
}

/** The store, and the adoption of older keys' annotations (adoptAnnotationAliases), which writes through the same
 *  transactions. */
function buildStore(dir: string, deps: AnnotationStoreDeps): { store: AnnotationStore; adopt: (key: string, aliasKeys: readonly string[]) => Promise<string[]> } {
  const folder = annotationsFolder(dir)
  const fileOf = (key: string): string => annotationsFileOf(dir, key)
  const movedOf = (key: string): string => `${fileOf(key)}${MOVED_SUFFIX}`
  const designOf = (key: string): string | null => (key.startsWith('design:') ? join(dir, 'world', worldFileName(key)) : null)
  const readText = deps.readFile ?? readFile
  const sleep = deps.sleep ?? pause
  const now = deps.now ?? Date.now
  const writeFileAtomic = deps.writeFileAtomic ?? ((file, text, write) => write(file, text))

  /** DSN R8 (D8-1): the owner a handle stands for, when its transaction is on this folder (running or ended). */
  const ownerIn = (handle: StoreTx | undefined): Owner | undefined => {
    const owner = handle === undefined ? undefined : ownerOf.get(handle)
    return owner?.tx.folder === folderId(folder) ? owner : undefined
  }
  /** Whether the transaction is on the key's file. */
  const onFile = (tx: Tx, key: string): boolean => resolve(tx.file) === resolve(fileOf(key))

  /** A file's text, null when it is missing; it throws when the file cannot be read (a held one is read again first). */
  const readRaw = async (file: string): Promise<string | null> => {
    try {
      return await retryLocked(() => readText(file, 'utf8'), sleep)
    } catch (err) {
      if (isMissing(err)) return null
      throw err
    }
  }

  /** What a file's text holds: none for no file, and for one that does not parse (DSN R5, T5: read as empty, and moved
   *  aside by the next write), which `backup` says. */
  const parse = (text: string | null): StoredForWrite => {
    const none = (backup: StoredForWrite['backup']): StoredForWrite => ({ all: cleanFile(undefined), migrated: false, pending: [], marks: noMarks(), backup })
    if (text === null) return none(null)
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      return none('move')
    }
    const cleaned = cleanFile(parsed)
    const pending = cleanPending(parsed)
    const migrated = markedIn(parsed)
    const marks: Marks = { applied: cleanOps(parsed, APPLIED_KEY), refused: cleanOps(parsed, REFUSED_KEY) }
    // N1: a write keeps only what this version reads. A file holding more (an evidence kind or claim state it does not
    // know, a field or shape of a later version, past a cap) goes into the backups first, untouched.
    return { all: cleaned, migrated, pending, marks, backup: fileText(cleaned, migrated, pending, marks) !== JSON.stringify(parsed) ? 'copy' : null }
  }

  /** The stored annotations, read strictly: a file that cannot be read rejects (ANNOTATIONS_READ_FAILED). */
  const readStrict = async (file: string, what: string, quiet = false): Promise<StoredForWrite> => {
    try {
      return parse(await readRaw(file))
    } catch (err) {
      if (!quiet) console.warn(`[world annotations] a world's annotations could not be read${what}: ${String(err)}`)
      throw new WorldReadError('ANNOTATIONS_READ_FAILED')
    }
  }

  /**
   * DSN R6 (D6-3): the op ids the key's design records (WorldDoc.annotationOps); none for a key that is not a design's or a
   * design not saved. Rejects (WORLD_READ_FAILED) when the design cannot be read or is not a world: then no pending add can
   * be settled.
   */
  const recordedOps = async (key: string): Promise<Set<string>> => {
    const design = designOf(key)
    if (design === null) return new Set()
    let parsed: unknown
    try {
      const text = await readRaw(design)
      if (text === null) return new Set()
      parsed = JSON.parse(text)
    } catch (err) {
      console.warn(`[world annotations] a design could not be read, so its pending notes stay pending: ${String(err)}`)
      throw new WorldReadError('WORLD_READ_FAILED')
    }
    if (!isRec(parsed) || !Array.isArray(parsed.buildings)) {
      console.warn('[world annotations] a design is not a world, so its pending notes stay pending')
      throw new WorldReadError('WORLD_READ_FAILED')
    }
    const ops = parsed.annotationOps
    return new Set(Array.isArray(ops) ? ops.filter((o): o is string => typeof o === 'string') : [])
  }

  /** DSN R7 (D7-3): the rename copies that landed (the record's MOVED_OPS_KEY), read strictly. */
  const committedOps = async (key: string): Promise<Set<string>> => new Set(await readMovedOps(movedOf(key), sleep, readText))

  /**
   * DSN R6 (D6-3), R7 (D7-4): what a reader outside a transaction is shown: the stored annotations with every pending entry
   * not final taken back (in memory; nothing is written). What decides is only whether the op is recorded: a design's add
   * by its design's op ids (all taken back when the design cannot be read), a rename copy by the record of copies that
   * landed (taken back when it cannot be read). With pending entries, the file is read again after those, so what they say
   * is never older than the file it is applied to.
   * DSN R8 (D8-3): the record is read once, and both what it hides and the copies it lists come from that one read, so a
   * copy that commits meanwhile is either taken back and its notes shown where they were, or kept and shown where it put
   * them: never taken back by one read and hidden by another. A record that cannot be read is none (nothing hidden, no copy
   * landed).
   */
  const visible = async (key: string): Promise<{ stored: Stored; moved: Moved }> => {
    const file = fileOf(key)
    let stored = parse(await readRaw(file))
    const record = parseMoved(await retryLocked(() => readText(movedOf(key), 'utf8'), sleep).catch(() => null))
    if (stored.pending.length === 0) return { stored, moved: record.moved }
    const inDesign = stored.pending.some((p) => !p.copy) ? await recordedOps(key).catch(() => new Set<string>()) : new Set<string>()
    const landed = new Set(record.ops)
    stored = parse(await readRaw(file))
    const back = rolledBack(stored.all, stored.pending, record.moved, (p) => (p.copy ? landed.has(p.op) : inDesign.has(p.op)))
    return { stored: { all: back.all, migrated: stored.migrated, pending: [], marks: stored.marks }, moved: back.moved ?? record.moved }
  }

  /** The stored annotations as the transaction holds them. Rejects (ANNOTATIONS_READ_FAILED) when they cannot be read. */
  const readTx = (tx: Tx): Promise<StoredForWrite> => readStrict(tx.file, ', so nothing was added', tx.quiet)

  /**
   * DSN R8 (D8-1): runs `write`, one of the transaction `tx`'s writes, only while it may write: while `tx` runs and the
   * transaction holding the queue (its root) does, or for a settling write of `tx`'s end (`byEnd`), while that root does.
   * Otherwise it rejects (TX_ENDED), writing nothing: the queue may have moved on. A write let through is one the root's end
   * waits for, so none is left landing beside the next transaction.
   */
  const guarded = (tx: Tx, byEnd: boolean, write: () => Promise<void>): Promise<void> => {
    if (!(byEnd || tx.open) || !(tx.root === tx || tx.root.open)) return Promise.reject(txEnded())
    const out = write()
    const landing = out.then(noop, noop)
    tx.root.writes.add(landing)
    void landing.then(() => tx.root.writes.delete(landing))
    return out
  }

  /** The transaction's record of claims copied away (writeMoved), with the rename copies `ops` that landed. */
  const writeRecord = (tx: Tx, moved: Moved, ops: readonly string[] = [], byEnd = false): Promise<void> =>
    guarded(tx, byEnd, () => writeMoved(movedOf(tx.key), moved, ops))

  /** Writes the claims, the pending entries and the intents' op ids, after the backup the read asked for. Without that
   *  backup it writes nothing. */
  const writeTx = (tx: Tx, all: Record<string, Claim[]>, migrated: boolean, backup: StoredForWrite['backup'], pending: readonly PendingOp[], marks: Marks, byEnd = false): Promise<void> => guarded(tx, byEnd, async () => {
    if (backup === 'move') {
      // Kept for inspection, never written over: without the backup nothing is written.
      if (!(await moveAside(tx.file, { now, sleep }))) {
        console.warn("[world annotations] a world's annotations do not parse and could not be moved aside, so nothing was added")
        throw new WorldReadError('ANNOTATIONS_READ_FAILED')
      }
    } else if (backup === 'copy' && !(await copyAside(tx.file, { now, sleep }))) {
      console.warn("[world annotations] a world's annotations hold notes this version cannot read and could not be backed up, so nothing was added")
      throw new WorldReadError('ANNOTATIONS_READ_FAILED')
    }
    await writeFileAtomic(tx.file, fileText(all, migrated, pending, marks), (file, t) => writeAtomic(file, t))
  })

  /**
   * DSN R6 (D6-3), R7 (D7-3): settles the file's pending entries as one commit: `decide`, handed each entry and the rename
   * copies that landed, says which are final (they leave the list), which are taken back (rolledBack; their op ids leave the
   * applied list too, so a host's replay applies them) and which stay pending (undefined). The record of claims copied away is
   * written first, so a failure between the two leaves the entries pending and hidden, and settling again changes the record
   * no further. Rejects when a write fails, leaving the entries pending. `byEnd`: the settling of `tx`'s end (guarded).
   */
  const settle = async (tx: Tx, decide: (p: PendingOp, landed: ReadonlySet<string>) => boolean | undefined, byEnd = false): Promise<void> => {
    const { all, migrated, backup, pending, marks } = await readTx(tx)
    if (pending.length === 0) return
    const landed = pending.some((p) => p.copy) ? await committedOps(tx.key) : new Set<string>()
    const record = await readMoved(movedOf(tx.key))
    const back = rolledBack(all, pending, record, (p) => decide(p, landed))
    if (back.left.length === pending.length) return
    if (back.moved !== null) await writeRecord(tx, back.moved, [], byEnd)
    await writeTx(tx, back.all, migrated, backup, back.left, { applied: marks.applied.filter((o) => !back.dropped.has(o)), refused: marks.refused }, byEnd)
  }

  /** DSN R8 (D8-2): writes down as refused each op settleOp fenced on the transaction's file and could not write down, unless
   *  it was applied already. Rejects, the ops still fenced, when that write fails. */
  const fence = async (tx: Tx): Promise<void> => {
    const fenced = fences.get(resolve(tx.file))
    if (fenced === undefined) return
    const ops = [...fenced]
    const { all, migrated, backup, pending, marks } = await readTx(tx)
    const due = ops.filter((op) => !marks.applied.includes(op) && !marks.refused.includes(op))
    if (due.length > 0) await writeTx(tx, all, migrated, backup, pending, { ...marks, refused: due.reduce((list, op) => remember(list, op), marks.refused) })
    for (const op of ops) fenced.delete(op)
    if (fenced.size === 0) fences.delete(resolve(tx.file))
  }

  /** A transaction's first read: the annotations, with any pending entries an earlier transaction left (a crash, a failed
   *  commit) settled first, a design's adds by what the design records and rename copies by the record of those that
   *  landed, then (DSN R8, D8-2) the ops settleOp fenced on the file written down as refused. Rejects, writing nothing, when
   *  the annotations cannot be read, or the design or record cannot be while entries are pending; rejects when the settling
   *  or fencing write fails. `root`: the transaction holding the queue, for one run inside it (D8-1). */
  const begin = async (key: string, root?: Tx, quiet = false): Promise<Tx> => {
    const tx: Tx = { key, file: fileOf(key), folder: folderId(folder), ops: [], recorded: new Set(), open: true, root: undefined as unknown as Tx, writes: new Set(), quiet }
    tx.root = root ?? tx
    const { pending } = await readTx(tx)
    if (pending.length > 0) {
      const inDesign = pending.some((p) => !p.copy) ? await recordedOps(key) : new Set<string>()
      await settle(tx, (p, landed) => (p.copy ? landed.has(p.op) : inDesign.has(p.op)))
    }
    await fence(tx)
    return tx
  }

  /** A transaction's end: it writes nothing more, its writes still landing are waited for, and the adds it wrote pending are
   *  final when the design's save recorded their op ids (StoreTx.recorded, or the design file says so), taken back otherwise.
   *  A settling write that fails is logged and left pending, to be settled by the next transaction or start-up; it does not
   *  change the answer. So is one of a transaction run inside another that ended first (D8-1: the queue may have moved on). */
  const end = async (tx: Tx): Promise<void> => {
    tx.open = false
    while (tx.writes.size > 0) await Promise.allSettled([...tx.writes])
    if (tx.ops.length === 0) return
    try {
      const onDisk = await recordedOps(tx.key).catch(() => new Set<string>())
      await settle(tx, (p) => (tx.ops.includes(p.op) ? tx.recorded.has(p.op) || onDisk.has(p.op) : undefined), true)
    } catch (err) {
      console.warn(`[world annotations] a transaction's pending notes could not be settled now; the next one settles them: ${String(err)}`)
    }
  }

  /** DSN R8 (D8-1): runs `work` in the transaction `tx` as a new owner, handed a handle of its own: the calls handed that
   *  handle run one at a time, and it ends when `work` settles, whatever `work` started and left running. */
  const within = async <T>(tx: Tx, work: (tx: StoreTx) => Promise<T>): Promise<T> => {
    const owner: Owner = { tx, chain: Promise.resolve(), open: true }
    const handle: StoreTx = {
      pending: () => [...tx.ops],
      recorded: (ops) => { for (const op of ops) tx.recorded.add(op) }
    }
    ownerOf.set(handle, owner)
    try {
      return await context.run(tx, () => work(handle))
    } finally {
      owner.open = false
    }
  }

  /** Runs `work` as a transaction on the key's file, here and now: its caller holds the folder's queue, or is the running
   *  transaction `root` that holds it. It ends when `work` settles (D8-1). */
  const run = async <T>(key: string, work: (tx: StoreTx) => Promise<T>, root?: Tx): Promise<T> => {
    const tx = await begin(key, root)
    try {
      return await within(tx, work)
    } finally {
      await end(tx)
    }
  }

  /** DSN R8 (D8-1): runs `fn` on the owner's chain, after every call handed its handle before, once that settled. A handle
   *  whose function settled rejects (TX_ENDED), now or when its turn comes, and runs nothing. */
  const onChain = <T>(owner: Owner, fn: () => Promise<T>): Promise<T> => {
    if (!owner.open) return Promise.reject(ended())
    const next = owner.chain.then(() => {
      if (!owner.open) throw ended()
      return fn()
    })
    owner.chain = next.then(noop, noop)
    return next
  }

  /** The folder's queue (serialized). DSN R8 (D8-1), in dev and test builds: a call made without the handle inside a running
   *  transaction on the folder that still waits SELF_WAIT_MS later, while that transaction runs, is reported: awaited
   *  there, it never runs. */
  const queued = <T>(work: () => Promise<T>): Promise<T> => {
    const inside = context.getStore()
    if (inside === undefined || inside.folder !== folderId(folder) || !devChecks()) return serialized(folder, work)
    const timer = setTimeout(() => {
      if (inside.root.open) console.error(SELF_WAIT)
    }, SELF_WAIT_MS)
    timer.unref()
    return serialized(folder, () => {
      clearTimeout(timer)
      return work()
    })
  }

  /**
   * DSN R6, R7: the one transaction for every change to a world's notes, claims and names. It runs in the folder's queue
   * (serialized), so no other write of this process to the folder runs meanwhile, and main is the one process that writes.
   * It settles what an earlier one left pending (begin), runs `work`, and then settles the adds it wrote pending (end),
   * whether `work` resolved or rejected. D7-1: before main holds the single-instance lock it rejects (WORLD_SAVE_FAILED),
   * writing nothing. D7-2: only work handed `tx`, the handle of a running transaction, runs in it; without a handle it
   * queues behind every write.
   * DSN R8 (D8-1): a transaction is one sequential owner. A call handed its handle runs on the handle's chain, after the one
   * before it settled (on the same file in that transaction, on another file of the folder as a transaction of its own run
   * inside it), handed a handle of its own. The transaction ends when its function settles: a handle used after that rejects
   * (TX_ENDED) and writes nothing, and work it left running writes nothing more once it ended (guarded).
   */
  const transact = <T>(key: string, work: (tx: StoreTx) => Promise<T>, handle?: StoreTx): Promise<T> => {
    if (!annotationWritesArmed()) return Promise.reject(notArmed())
    const owner = ownerIn(handle)
    if (owner === undefined) return queued(() => run(key, work))
    return onChain(owner, () => (onFile(owner.tx, key) ? within(owner.tx, work) : run(key, work, owner.tx.root)))
  }

  /** The transaction a handle given to transact's work stands for. */
  const txIn = (handle: StoreTx): Tx => (ownerOf.get(handle) as Owner).tx

  /** Adds each claim of `byItem` a part does not hold yet, after its own, in the order given: one held, or copied away from
   *  the part (`moved`), is left out, and a runtime-names claim only when the part holds none (the store's is newer). The
   *  part is capped as an add caps it, and each claim added carries `op`. True when one was added. */
  const addInto = (all: Record<string, Claim[]>, moved: Moved, byItem: Record<string, Claim[]>, op?: string): boolean => {
    let added = false
    for (const [id, list] of Object.entries(byItem)) {
      const have = all[id] ?? []
      const held = new Set([...have.map(claimKey), ...(moved[id] ?? [])])
      let named = have.some(isRuntime)
      const more: Claim[] = []
      for (const claim of list.map(cleanClaim)) {
        if (claim === null || held.has(claimKey(claim))) continue
        if (isRuntime(claim)) {
          if (named) continue
          named = true
        }
        held.add(claimKey(claim))
        if (op !== undefined) opOf.set(claim, op)
        more.push(claim)
      }
      if (more.length === 0) continue
      all[id] = capShown([...have, ...more], new Set(moved[id] ?? []))
      added = true
    }
    return added
  }

  /** D7-5: whether an intent's op was answered already: true when applied (answer it as then), and a rejection when refused. */
  const answered = (marks: Marks, asked: string | undefined): boolean => {
    if (asked === undefined) return false
    if (marks.applied.includes(asked)) return true
    if (marks.refused.includes(asked)) throw writeRefused()
    return false
  }
  /** The intents' op ids with `asked` applied. */
  const applying = (marks: Marks, asked: string | undefined): Marks => (asked === undefined ? marks : { ...marks, applied: remember(marks.applied, asked) })

  const store: AnnotationStore = {
    list: async (key) => {
      try {
        const { stored, moved } = await visible(key)
        return shownClaims(stored.all, moved)
      } catch {
        return cleanFile(undefined)
      }
    },
    listStrict: async (key, missing, handle) => {
      const owner = ownerIn(handle)
      if (owner !== undefined && !owner.open) throw ended()
      let stored: Stored
      let moved: Moved
      if (owner !== undefined && onFile(owner.tx, key)) {
        // Inside its transaction, handed its handle, a writer sees every add, its own pending ones included: on the handle's
        // chain (D8-1), after the calls handed it before.
        const { tx } = owner
        ;({ stored, moved } = await onChain(owner, async () => ({ stored: await readTx(tx), moved: await readMoved(movedOf(key)) })))
      } else {
        try {
          ;({ stored, moved } = await visible(key))
        } catch (err) {
          console.warn(`[world annotations] a world's annotations could not be read: ${String(err)}`)
          throw new WorldReadError('ANNOTATIONS_READ_FAILED')
        }
      }
      // DSN R5 (T3): an unmarked key shows, in memory, what moving `missing` into it would hold. Nothing is written.
      if (missing && !stored.migrated) addInto(stored.all, moved, missing)
      return { byItem: shownClaims(stored.all, moved), migrated: stored.migrated }
    },
    transact,
    reading: (_key, work, handle) => {
      const owner = ownerIn(handle)
      if (owner === undefined) return queued(work)
      return owner.open ? work() : Promise.reject(ended())
    },
    add: async (key, itemId, claim, opts = {}) => {
      const clean = cleanClaim(claim)
      if (clean === null) throw new Error('annotation needs text, a state and evidence')
      const asked = opts.op
      // D6-3, D7-2: an add handed the running transaction of a design (the designer's annotate) is pending until its save
      // records it.
      const outer = ownerIn(opts.tx)
      const pends = key.startsWith('design:') && outer !== undefined && onFile(outer.tx, key)
      await transact(key, async (handle) => {
        const tx = txIn(handle)
        const { all, migrated, backup, pending, marks } = await readTx(tx)
        if (answered(marks, asked)) return
        const before = all[itemId] ?? []
        const moved = await readMoved(movedOf(key))
        const mine = claimKey(clean)
        const wasMoved = moved[itemId]?.includes(mine) ?? false
        // DSN R4 (D4-6): the same note on the part already, shown there, is not added again: no second slot under the cap.
        // An intent's op is still recorded as applied, so a replay is answered the same.
        if (!wasMoved && before.some((c) => claimKey(c) === mine)) {
          if (asked !== undefined) await writeTx(tx, all, migrated, backup, pending, applying(marks, asked))
          return
        }
        const op = asked ?? randomUUID()
        opOf.set(clean, op)
        // HOLD-B #37: a note copied away from this id and added here again is this part's now: shown, once, as the newest.
        // DSN R8 (D8-3): capped by what shows: a note hidden under the id takes no place and is never evicted for a shown one.
        const away = new Set((moved[itemId] ?? []).filter((k) => k !== mine))
        const next = capShown([...(wasMoved ? before.filter((c) => claimKey(c) !== mine) : before), clean], away)
        const kept = new Set(next)
        all[itemId] = next
        const entry: PendingOp[] = pends ? [{ op, key, itemId, evicted: before.filter((c) => !kept.has(c)), ...(wasMoved ? { moved: mine } : {}) }] : []
        await writeTx(tx, all, migrated, backup, [...pending, ...entry], applying(marks, asked))
        if (pends) tx.ops.push(op)
        if (wasMoved) {
          // After the file: a failure between the two leaves the note copied away, so an add that rejected shows nothing.
          const left = moved[itemId].filter((k) => k !== mine)
          if (left.length > 0) moved[itemId] = left
          else delete moved[itemId]
          await writeRecord(tx, moved)
        }
      }, opts.tx)
    },
    addMissing: (key, byItem, handle) =>
      transact(key, async (h) => {
        const tx = txIn(h)
        const { all, migrated, backup, pending, marks } = await readTx(tx)
        // DSN R5 (T2): computed in the transaction, from the store as it is now, and skipped once the key is marked.
        if (migrated) return
        addInto(all, await readMoved(movedOf(key)), byItem, randomUUID())
        await writeTx(tx, all, true, backup, pending, marks)
      }, handle),
    copyRenamed: async (key, renames, opts = {}) => {
      const map = new Map(Object.entries(renames))
      // Nothing renamed: nothing to copy or record, nothing queued (every compile calls it).
      if (![...map].some(([from, to]) => from !== to)) return
      const asked = opts.op
      await transact(key, async (handle) => {
        const tx = txIn(handle)
        const { all, migrated, backup, pending, marks } = await readTx(tx)
        if (answered(marks, asked)) return
        // holdb-codex-review: an id copies only the claims it shows. Those the record hides under it were copied away from it
        // by an earlier rename and are another part's; the file keeps them under the old id all the same.
        const record = await readMoved(movedOf(key))
        const shown = shownClaims(all, record)
        const op = asked ?? randomUUID()
        const copied = copyInto(all, map, shown, op, record)
        const moved = movedAfter(shown, map, record)
        if (copied === null && moved === null) {
          // Nothing to copy or record: only an intent's op is marked applied, one write.
          if (asked !== undefined) await writeTx(tx, all, migrated, backup, pending, applying(marks, asked))
          return
        }
        if (copied === null && asked === undefined) {
          // Only the record changes, and no op is to be marked: its one write is the whole copy (whole or not at all), and the
          // notes file is left as it is.
          await writeRecord(tx, moved as Moved)
          return
        }
        // D7-3: the copies (none when the new id has no room: the old id's notes stay there, hidden by the record) go down
        // pending, with the op, then the record that lists the op is the commit point: a crash between the two takes the copy
        // back whole (begin, recover), and a reader shows it only once the record lists it. A copy that only changes the
        // record takes the same two steps, so its op is never marked applied without the record, nor the record written
        // without the op marked. A record that cannot be written rejects, so the compile saves nothing and the next one
        // records again.
        await writeTx(tx, copied ?? all, migrated, backup, [...pending, { op, key, itemId: '', evicted: [], copy: true }], applying(marks, asked))
        const ours = (p: PendingOp, landed: ReadonlySet<string>): boolean | undefined => (p.op === op ? landed.has(op) : undefined)
        try {
          // A copy always changes the record (what it copies leaves the old id), so `moved` is set here.
          await writeRecord(tx, moved as Moved, [op])
        } catch (err) {
          // Not committed: taken back now when it can be, else by the next transaction or start-up (hidden till then).
          await settle(tx, ours).catch((e: unknown) => console.warn(`[world annotations] a rename copy that failed could not be taken back now; the next write does: ${String(e)}`))
          throw err
        }
        // Committed: it is final whatever happens next; the next transaction settles the entry if this write fails.
        await settle(tx, ours).catch((e: unknown) => console.warn(`[world annotations] a rename copy landed but its entry could not be settled now; the next write does: ${String(e)}`))
      }, opts.tx)
    },
    settleOp: (key, op) => {
      if (!annotationWritesArmed()) return Promise.reject(notArmed())
      return queued(() => {
        // DSN R8 (D8-2): fenced first, in its turn in the queue: the transaction's begin writes it down as refused unless it was
        // applied, and when it cannot, every later transaction on the file does so before anything else, so a late intent
        // never lands after this rejected (its caller then reports the save failed).
        const file = resolve(fileOf(key))
        const fenced = fences.get(file) ?? new Set<string>()
        fences.set(file, fenced.add(op))
        return run(key, async (handle) => ((await readTx(txIn(handle))).marks.applied.includes(op) ? 'applied' as const : 'refused' as const))
      })
    },
    recover: async () => {
      // D7-1: a launch without the single-instance lock settles nothing: the live writer's transaction may own the entries.
      if (!annotationWritesArmed()) return
      let names: string[]
      try {
        names = await readdir(folder)
      } catch {
        return
      }
      for (const name of names.filter((n) => /^[0-9a-f]{64}\.json$/.test(n))) {
        try {
          const { pending } = parse(await readRaw(join(folder, name)))
          const key = pending.find((p) => resolve(fileOf(p.key)) === resolve(folder, name))?.key
          // The empty transaction's begin settles the file's pending entries by what its design or record says.
          if (key !== undefined) await transact(key, async () => undefined)
        } catch (err) {
          console.warn(`[world annotations] a world's pending notes could not be settled at start-up; the next write settles them: ${String(err)}`)
        }
      }
    }
  }

  /** adoptAnnotationAliases (its comment says how), in the folder's queue from first read to last write (D7-6). */
  const adopt = async (key: string, aliasKeys: readonly string[]): Promise<string[]> => {
    const others = aliasKeys.filter((k, i) => k && k !== key && aliasKeys.indexOf(k) === i)
    if (!key || others.length === 0 || !annotationWritesArmed()) return []
    const target = fileOf(key)
    const pendingFile = `${target}${ADOPT_PENDING_SUFFIX}`
    const exists = (f: string): Promise<boolean> => access(f).then(() => true, () => false)
    // M3: whether the new key had a file when adoption was asked, before a write queued ahead of it made one: that write's
    // file is merged into, never taken for an adoption already done. The record of keys still to adopt is read in the queue.
    const hadWhenAsked = await exists(target)
    return serialized(folder, async () => {
      const had = hadWhenAsked && (await exists(target))
      // The common case, every open after the first: one look for a record.
      const pendingKeys = await readPending(pendingFile)
      if (had && !pendingKeys) return []
      const at = now()
      const prior = (pendingKeys ?? []).filter((p) => others.includes(p.key))
      const later = prior.filter((p) => p.next > at)
      const waits = (k: string): boolean => later.some((p) => p.key === k)
      // With a file of its own, the new key needs only the keys in the record; without one (nothing merged yet, or a crash
      // came between the record and the merged file) every key but those waiting out a back-off.
      const wanted = had ? prior.filter((p) => !waits(p.key)).map((p) => p.key) : others.filter((k) => !waits(k))
      if (wanted.length === 0 && later.length > 0) return [] // none due yet: no read (M5)
      /** M5: the record's entries for `keys`, tried once more now: due again after a longer back-off, or given up on. */
      const triedNow = (keys: string[]): PendingKey[] => keys.map((k): PendingKey => {
        const tries = (prior.find((p) => p.key === k)?.tries ?? 0) + 1
        if (tries < ADOPT_RETRY_OPENS) return { key: k, tries, next: at + ADOPT_RETRY_BACKOFF_MS * 2 ** (tries - 1) }
        console.warn(`[world annotations] an older key's annotations could not be adopted in ${tries} tries and are no longer tried; their file is left as it was`)
        return { key: k, tries, next: ADOPT_GIVEN_UP }
      })
      const found: Array<[string, Record<string, Claim[]>]> = []
      const unread: string[] = []
      for (const old of wanted) {
        // DSN R8 (D8-3): an older key's file is read as a transaction reads it, in this queue: the pending entries it holds are
        // settled first (a crash, a failed commit), and only the claims it then shows are copied: a note hidden under an id
        // there, or a pending add that never committed, never reaches the new key. It reads quietly: a key held through
        // every try logs once, when it is given up on (M5), not on every open's read.
        try {
          const { all } = await readTx(await begin(old, undefined, true))
          const claims = shownClaims(all, await readMoved(movedOf(old)))
          if (Object.keys(claims).length > 0) found.push([old, claims])
        } catch {
          unread.push(old)
        }
      }
      if (!had && !pendingKeys && found.length === 0 && unread.length === 0) return []
      try {
        // The new key's own claims, newer than any older key's, read as a transaction reads them (pending adds settled).
        let tx: Tx
        let own: StoredForWrite
        try {
          tx = await begin(key)
          own = await readTx(tx)
          // N1: notes this version cannot read are backed up before anything is written over them.
          if (own.backup === 'move' || (own.backup === 'copy' && !(await copyAside(target, { now, sleep })))) throw new Error('not adoptable')
        } catch {
          // A held-back merge never loses the new key's notes. Every key read or held stays in the record (or, for a file
          // that appeared meanwhile, goes in it) as tried once more, so a later open tries again after its back-off.
          await keepPending(pendingFile, [...later, ...triedNow([...found.map(([old]) => old), ...unread])])
          return []
        }
        const ownAll = (await exists(target)) ? own.all : null
        const record = [...later, ...triedNow(unread)]
        // On a first adoption every key in `unread` is new to the record: it goes down before the merged file.
        const first = !had && unread.length > 0
        if (first && !(await keepPending(pendingFile, record))) return []
        if (found.length > 0) {
          await carryMoved(dir, target, ownAll, found)
          const merged: Record<string, Claim[]> = Object.create(null)
          for (const claims of [...found.map(([, c]) => c), ...(ownAll ? [ownAll] : [])]) {
            for (const [id, list] of Object.entries(claims)) {
              const have = merged[id] ?? []
              const seen = new Set(have.map((c) => JSON.stringify(c)))
              merged[id] = [...have, ...list.filter((c) => !seen.has(JSON.stringify(c)))]
            }
          }
          // DSN R8 (D8-3): capped by what shows under the new key (the record just carried), so a note it hides there never
          // takes the place of one copied in.
          const record = await readMoved(movedOf(key))
          for (const id of Object.keys(merged)) merged[id] = capShown(merged[id], new Set(record[id] ?? []))
          await writeTx(tx, merged, own.migrated, null, own.pending, own.marks)
        }
        if (!first) await keepPending(pendingFile, record) // no key added: after the merged file
        return found.map(([old]) => old)
      } catch {
        // The file could not be written: every older key's file stays as it was. HOLD-B #17 (WP5 N1): every key this open
        // wanted goes in the record, tried once more, so a later open tries it again after its back-off. The record is also
        // what tells a later open that a lowered key was this folder's (adoptWorldAliases), once its recent-list line has moved.
        await keepPending(pendingFile, [...later, ...triedNow(wanted)])
        return []
      }
    })
  }

  return { store, adopt }
}

/** True when a claim was added by a person (only annotations carry person evidence). */
const isPerson = (c: Claim): boolean => c.evidence.some((e) => e.kind === 'person')

/**
 * The doc with each building's and edge's annotations as its person claims: any person claim it carried
 * is replaced, so merging twice, or after the store dropped an old one, never duplicates or keeps a stale claim.
 * A claim of any other kind that exactly equals a stored one (an agent's note, which carries transcriptStep evidence)
 * is the stored one saved with the doc, so it is dropped before the stored ones go back (DSN R2, F1): a design saved
 * and loaded again shows each such note once, and a file that already holds copies of one is left with one.
 */
export function mergeAnnotations(doc: WorldDoc, byItem: Record<string, Claim[]>): WorldDoc {
  const runtimeNames: Record<string, string[]> = { ...doc.runtimeNames }
  const handSet = new Set<string>()
  const merge = <T extends { id: string; claims: Claim[] }>(item: T): T => {
    const own = Object.prototype.hasOwnProperty.call(byItem, item.id) ? byItem[item.id] : []
    // A hand-edited runtime-names claim is the part's service names (an empty one clears them), never a note on its card.
    const edited = own.filter(isRuntime).slice(-1)[0]
    if (edited) {
      handSet.add(item.id)
      const names = namesOfRuntimeText(edited.text)
      if (names.length > 0) runtimeNames[item.id] = names
      else delete runtimeNames[item.id]
    }
    const notes = own.filter((c) => !isRuntime(c))
    const kept = item.claims.filter((c) => !isPerson(c) && !isRuntime(c) && !notes.some((n) => isDeepStrictEqual(n, c)))
    return { ...item, claims: [...kept, ...notes] }
  }
  const buildings = doc.buildings.map(merge)
  const edges = doc.edges.map(merge)
  const base: WorldDoc = { ...doc }
  delete base.runtimeHandSet
  return { ...base, buildings, edges, runtimeNames, ...(handSet.size > 0 ? { runtimeHandSet: [...handSet].sort() } : {}) }
}

const ownKey = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k)
/** What `byItem` gives the part `id`: its claims, none when it gives the part nothing. */
const claimsOf = (byItem: Record<string, Claim[]>, id: string): Claim[] => (ownKey(byItem, id) ? byItem[id] : [])
/** The part's runtime-names claim in `byItem` (the newest), if any. */
const runtimeOf = (byItem: Record<string, Claim[]>, id: string): Claim | undefined => claimsOf(byItem, id).filter(isRuntime).slice(-1)[0]

/**
 * The doc with one more stored note on the part `itemId`, as a merge with it would show it: a hand-edited runtime-names
 * note sets the part's service names (an empty one clears them); any other note goes on the part's card, unless the part
 * holds that very note already (DSN R4, D4-6: the store adds it once).
 */
export function addClaim(doc: WorldDoc, itemId: string, claim: Claim): WorldDoc {
  if (isRuntime(claim)) {
    const runtimeNames = { ...doc.runtimeNames }
    const names = namesOfRuntimeText(claim.text)
    if (names.length > 0) runtimeNames[itemId] = names
    else delete runtimeNames[itemId]
    return { ...doc, runtimeNames, runtimeHandSet: [...new Set([...(doc.runtimeHandSet ?? []), itemId])].sort() }
  }
  const add = <T extends { id: string; claims: Claim[] }>(item: T): T =>
    (item.id === itemId && !item.claims.some((c) => isDeepStrictEqual(c, claim)) ? { ...item, claims: [...item.claims, claim] } : item)
  return { ...doc, buildings: doc.buildings.map(add), edges: doc.edges.map(add) }
}

/**
 * The stored claims with one more on the part `itemId`, as the store's add keeps them: once (DSN R4, D4-6), and capped.
 * For a design whose stored notes cannot be read back just after one was added (DSN R4, D4-7).
 */
export function withClaim(byItem: Record<string, Claim[]>, itemId: string, claim: Claim): Record<string, Claim[]> {
  const have = claimsOf(byItem, itemId)
  if (have.some((c) => isDeepStrictEqual(c, claim))) return byItem
  return { ...byItem, [itemId]: capClaims([...have, claim]) }
}

/** Each part's claims less a person's, runtime names, and any equal to one `byItem` gives the part. */
const stripClaims = <T extends { id: string; claims: Claim[] }>(item: T, byItem: Record<string, Claim[]>): T => {
  const own = claimsOf(byItem, item.id)
  return { ...item, claims: item.claims.filter((c) => !isPerson(c) && !isRuntime(c) && !own.some((n) => isDeepStrictEqual(n, c))) }
}

/**
 * The design with each part's claims less a person's, runtime names, and any equal to one `byItem` gives the part: the
 * claims a design file of its own holds (DSN R3-2). Its service names stay as they are.
 */
export function stripNotes(doc: WorldDoc, byItem: Record<string, Claim[]>): WorldDoc {
  return { ...doc, buildings: doc.buildings.map((b) => stripClaims(b, byItem)), edges: doc.edges.map((e) => stripClaims(e, byItem)) }
}

/** The design with no claim on any part and no hand-set list: for a key whose notes the store holds (DSN R4, D4-4). */
function withoutNotes(doc: WorldDoc): WorldDoc {
  const none = <T extends { claims: Claim[] }>(item: T): T => ({ ...item, claims: [] })
  const base: WorldDoc = { ...doc, buildings: doc.buildings.map(none), edges: doc.edges.map(none) }
  delete base.runtimeHandSet
  return base
}

/**
 * The design as its file keeps it (DSN R3-2): without the claims the annotation store holds, so the store's cap and a
 * failed store write decide what shows. Each part's person and runtime-names claims are left out (a load puts the stored
 * ones back), as is any other claim equal to one `byItem` gives the part (an agent's note). A claim the store lacks stays,
 * for a load to move into the store.
 * DSN R4 (D4-5): a part's service names are left out only when they equal those of the runtime-names claim `byItem` gives
 * it, which makes them again. Names that differ were set in the design since (a design op), so they stay, an empty list
 * when the design cleared them, and win on a load (mergeDesign). The hand-set list keeps only the parts `byItem` gives no
 * runtime-names claim: a file saved before DSN R3-2 marked them, and a load moves them into the store.
 */
export function withoutStored(doc: WorldDoc, byItem: Record<string, Claim[]>): WorldDoc {
  const runtimeNames: Record<string, string[]> = { ...doc.runtimeNames }
  const mine: Record<string, string[]> = doc.runtimeNames ?? {}
  const stored = new Set<string>()
  const strip = <T extends { id: string; claims: Claim[] }>(item: T): T => {
    const claim = runtimeOf(byItem, item.id)
    if (claim) {
      stored.add(item.id)
      const names = ownKey(mine, item.id) ? mine[item.id] : []
      if (isDeepStrictEqual(names, namesOfRuntimeText(claim.text))) delete runtimeNames[item.id]
      else runtimeNames[item.id] = names
    }
    return stripClaims(item, byItem)
  }
  const base: WorldDoc = { ...doc }
  delete base.runtimeHandSet
  const buildings = doc.buildings.map(strip)
  const edges = doc.edges.map(strip)
  const handSet = (doc.runtimeHandSet ?? []).filter((id) => !stored.has(id))
  return { ...base, buildings, edges, runtimeNames, ...(handSet.length > 0 ? { runtimeHandSet: handSet } : {}) }
}

/**
 * A design file shown with the claims the store holds (DSN R4, D4-5): mergeAnnotations, except that service names the
 * file sets for a part (withoutStored keeps them only when they differ from the stored claim's) are the design's newer
 * edit and win over that claim; an empty list there means the design cleared them, except for a part in `legacyHandSet`,
 * the parts a file from before DSN R3-2 marks hand-set, whose names are older than the store's (NIT R5-4). With
 * `keepFileHandSet`, for a key whose notes have not moved into the store yet, those of its parts the store gives no
 * runtime-names claim stay hand-set, so such a file never loses the mark.
 */
export function mergeDesign(doc: WorldDoc, byItem: Record<string, Claim[]>, legacyHandSet: readonly string[] = [], keepFileHandSet = false): WorldDoc {
  const names: Record<string, string[]> = doc.runtimeNames ?? {}
  const shown: Record<string, Claim[]> = Object.create(null)
  for (const [id, list] of Object.entries(byItem)) {
    const claim = runtimeOf(byItem, id)
    // NIT R5-4: names a file from before DSN R3-2 marks set by hand are older than any claim the store holds for the part.
    const fileWins = claim !== undefined && ownKey(names, id) && !legacyHandSet.includes(id) && !isDeepStrictEqual(names[id], namesOfRuntimeText(claim.text))
    shown[id] = fileWins ? list.filter((c) => !isRuntime(c)) : list
  }
  const merged = mergeAnnotations(doc, shown)
  const runtimeNames: Record<string, string[]> = {}
  for (const [id, list] of Object.entries(merged.runtimeNames)) if (list.length > 0) runtimeNames[id] = list
  const handSet = new Set(merged.runtimeHandSet ?? [])
  if (keepFileHandSet) for (const id of legacyHandSet) if (hasPart(doc, id) && !runtimeOf(byItem, id)) handSet.add(id)
  const out: WorldDoc = { ...merged, runtimeNames }
  delete out.runtimeHandSet
  return { ...out, ...(handSet.size > 0 ? { runtimeHandSet: [...handSet].sort() } : {}) }
}

/**
 * Each part's newest MAX_ANNOTATIONS_PER_ITEM notes in a design file (claims neither a person's nor runtime names), each
 * once (older ones were past the store's cap already), and, for each part the file marks hand-set, the claim that makes its
 * names again (D4-5; added only where the store holds no runtime-names claim): what moving the file's notes adds.
 */
function fileNotes(doc: WorldDoc): Record<string, Claim[]> {
  const all: Record<string, Claim[]> = Object.create(null)
  for (const item of [...doc.buildings, ...doc.edges]) {
    const notes: Claim[] = []
    for (const c of item.claims) if (!isPerson(c) && !isRuntime(c) && !notes.some((n) => isDeepStrictEqual(n, c))) notes.push(c)
    if (notes.length > 0) all[item.id] = notes.slice(-MAX_ANNOTATIONS_PER_ITEM)
  }
  for (const id of doc.runtimeHandSet ?? []) if (hasPart(doc, id)) all[id] = [...claimsOf(all, id), handMade(doc.runtimeNames[id] ?? [])]
  return all
}

/** Whether `id` names a building or an edge of the doc (the parts a person can annotate). */
export const hasPart = (doc: WorldDoc, id: string): boolean => doc.buildings.some((b) => b.id === id) || doc.edges.some((e) => e.id === id)

/**
 * A store whose design worlds (keys `design:<id>`) show the annotations the annotation store holds, and only those: a
 * load merges them in, and a save leaves them out of the file (DSN R3-2), so the store's cap and a failed store write
 * decide what shows. A design file saved before that carried its notes; they move into the store once per key, across
 * restarts, the key marked in the same write (DSN R4, D4-4).
 * DSN R5, R6: every change goes through one transaction (AnnotationStore.transact, `transact` here). A load only reads (T3): a
 * key not marked yet shows, in memory, the store's notes and what the move would add, and writes nothing, and a store that
 * cannot be read fails the load (T4), whether the key is marked or not. The move happens in a write's transaction, computed
 * there from the design and the store as they are then, and is skipped once the key is marked (T2); a design a newer
 * Termpolis saved is never moved (D4-3). Once a key is marked the file's own hand-set mark is ignored (R5-4).
 * Other keys pass through (a project world is recompiled, which merges them).
 */
export function withAnnotations(store: WorldStore, annotations: Pick<AnnotationStore, 'listStrict' | 'addMissing' | 'transact' | 'reading'>): WorldStore {
  const isDesign = (key: string): boolean => key.startsWith('design:')
  // DSN R6 (D6-4): every load of a design only reads, a write's included: one that does not read rejects (WORLD_READ_FAILED)
  // and nothing is moved aside or written. Only a save's own load, about to replace a file it found broken, moves it aside.
  // DSN R7 (D7-4): the design and its notes are read together in the folder's queue (reading), so no write lands between the
  // two: a note shows only once the design read with it records it. Inside a transaction, handed its handle (`opts.tx`),
  // both reads run in it and show what it holds.
  const loadMerged = async (key: string, opts?: WorldLoadOptions): Promise<WorldDoc | null> => {
    if (!isDesign(key)) return store.load(key, opts)
    return annotations.reading(key, async () => {
      const doc = await store.load(key, opts)
      if (!doc) return doc
      const { byItem, migrated } = await annotations.listStrict(key, fileNotes(doc), opts?.tx)
      const out = mergeDesign(withoutNotes(doc), byItem, doc.runtimeHandSet, !migrated)
      // The op ids a save recorded are the store's business (D6-3): each save records its own.
      delete out.annotationOps
      return out
    }, opts?.tx)
  }
  /** The move of a design's notes into the store (D4-4), inside a write's transaction (`tx`): once per key, never for a
   *  newer Termpolis's design, and from the design and store as they are now. */
  const migrate = async (key: string, tx: StoreTx): Promise<void> => {
    const doc = await store.load(key)
    if (!doc || doc.savedByNewer) return
    if ((await annotations.listStrict(key, undefined, tx)).migrated) return
    await annotations.addMissing(key, fileNotes(doc), tx)
  }
  // DSN R7 (D7-2): with the handle of a running transaction (`outer`) the work runs in it; the work is handed the handle.
  const transact = <T>(key: string, work: (tx: StoreTx) => Promise<T>, outer?: StoreTx): Promise<T> =>
    annotations.transact(key, async (tx) => {
      if (isDesign(key)) await migrate(key, tx)
      return work(tx)
    }, outer)
  return {
    ...store,
    load: loadMerged,
    transact,
    save: async (doc, opts) => {
      if (!isDesign(doc.projectKey)) return store.save(doc, opts)
      const key = doc.projectKey
      await transact(key, async (tx) => {
        const { byItem } = await annotations.listStrict(key, undefined, tx)
        const out = withoutStored(withoutNotes(doc), byItem)
        // DSN R6 (D6-3): the design records the op ids of the notes this transaction added, so they are final once it lands.
        const ops = tx.pending()
        if (ops.length > 0) out.annotationOps = [...ops]
        else delete out.annotationOps
        delete out.savedByNewer
        await store.save(out, opts)
        // A design key saves a copy: the newer-world mark the store puts on it belongs to the caller's doc too. A refused
        // save recorded nothing, so the notes are taken back.
        if (out.savedByNewer) doc.savedByNewer = true
        else tx.recorded(ops)
      }, opts?.tx)
    }
  }
}

/** The claim a person's hand-set service names are stored as (ipc.ts makes the same one). */
const handMade = (names: string[]): Claim => ({ text: runtimeText(names), state: 'verified', evidence: [{ kind: 'person', ref: 'confirmed in Lumopolis' }] })

// ── DSN R6 (D6-1a): one writer ───────────────────────────────────────────────────────────────────

/** A write a world host asks main to make on its notes: main's queue makes every write, the host makes none. DSN R7 (D7-5):
 *  each carries the op id the host chose (`id`), so a replay of it is answered from the first result, never applied twice. */
export type AnnotationIntent =
  | { op: 'add'; id: string; key: string; itemId: string; claim: Claim }
  | { op: 'copyRenamed'; id: string; key: string; renames: Record<string, string> }

/** Main's answer to an intent, as it crosses the process boundary (an Error does not survive structured clone). */
export type AnnotationAnswer = { ok: true } | { ok: false; error: { message: string; name: string; code?: string } }

/** The fixed answer when main has no writer to make a write, or the write failed on the disk: WORLD_SAVE_FAILED's words. */
const saveFailedError = { message: WORLD_SAVE_FAILED, name: 'WorldSaveError', code: 'WORLD_SAVE_FAILED' }
const saveFailed = (): AnnotationAnswer => ({ ok: false, error: { ...saveFailedError } })

/** The intent `raw` carries when it is well formed: a project world's key (a design is written by its designer, in main). */
function intentOf(raw: unknown): AnnotationIntent | null {
  if (!isRec(raw) || typeof raw.key !== 'string' || raw.key === '' || raw.key.startsWith('design:')) return null
  if (typeof raw.id !== 'string' || raw.id === '') return null
  if (raw.op === 'add' && typeof raw.itemId === 'string') return { op: 'add', id: raw.id, key: raw.key, itemId: raw.itemId, claim: raw.claim as Claim }
  if (raw.op === 'copyRenamed' && isRec(raw.renames) && Object.values(raw.renames).every((v) => typeof v === 'string')) {
    return { op: 'copyRenamed', id: raw.id, key: raw.key, renames: raw.renames as Record<string, string> }
  }
  return null
}

/**
 * DSN R6 (D6-1a): main makes a host's write in its one queue and answers. With no store (main has none, so nothing can be
 * written) the answer is WORLD_SAVE_FAILED and nothing is written. A read failure keeps its code (ANNOTATIONS_READ_FAILED);
 * a failure on the disk goes out as WORLD_SAVE_FAILED, so no path on this computer leaves main, and the log gets the error.
 * DSN R7 (D7-5): the write runs as the intent's op (its `id`): one applied already is answered as it was, writing nothing,
 * and one settleOp refused is answered WORLD_SAVE_FAILED.
 */
export async function answerAnnotationIntent(store: AnnotationStore | undefined, raw: unknown): Promise<AnnotationAnswer> {
  const intent = intentOf(raw)
  if (intent === null) return { ok: false, error: { message: 'annotation intent is not one main makes', name: 'Error' } }
  if (!store) return saveFailed()
  try {
    if (intent.op === 'add') await store.add(intent.key, intent.itemId, intent.claim, { op: intent.id })
    else await store.copyRenamed(intent.key, intent.renames, { op: intent.id })
    return { ok: true }
  } catch (err) {
    if (err instanceof WorldReadError) return { ok: false, error: { message: err.message, name: err.name, code: err.code } }
    if ((err as { code?: unknown } | null)?.code === 'WORLD_SAVE_FAILED') return saveFailed()
    if (err instanceof Error && typeof (err as NodeJS.ErrnoException).syscall !== 'string') return { ok: false, error: { message: err.message, name: err.name } }
    console.warn('[annotations] a write failed:', err)
    return saveFailed()
  }
}

/** The error an answer carries, as the store would have thrown it (a read failure is a WorldReadError again). */
function answerError(e: { message?: unknown; name?: unknown; code?: unknown } | undefined): Error {
  const code = typeof e?.code === 'string' ? e.code : undefined
  if (code === 'WORLD_READ_FAILED' || code === 'ANNOTATIONS_READ_FAILED' || code === 'SOURCES_READ_FAILED') return new WorldReadError(code)
  // An answer with no words (a malformed one) is the save's failure.
  if (typeof e?.message !== 'string' || e.message === '') return answerError(saveFailedError)
  const err: Error & { code?: string } = new Error(e.message)
  err.name = typeof e.name === 'string' && e.name !== '' ? e.name : 'Error'
  if (code !== undefined) err.code = code
  return err
}

/**
 * DSN R6 (D6-1a): a world host's annotation store. Its reads are `local`'s, which only read; each write is an intent `ask`
 * sends to main, resolving or rejecting as main's answer says, so the host never writes a notes file itself. A host has no
 * transaction, no move of a design's notes and no start-up settling of its own: those are main's, and reject here.
 * DSN R7 (D7-5): each intent carries an op id, the caller's (`opts.op`, so a caller that timed out can ask main about it by
 * id) or a new one. The host's reads run at once: a host holds no queue (main's decides the order of every write).
 */
export function annotationClient(local: Pick<AnnotationStore, 'list' | 'listStrict'>, ask: (intent: AnnotationIntent) => Promise<AnnotationAnswer>): AnnotationStore {
  const send = async (intent: AnnotationIntent): Promise<void> => {
    const answer = await ask(intent)
    if (!answer.ok) throw answerError(answer.error)
  }
  const mainOnly = async (): Promise<never> => {
    throw new Error('annotations: only main writes this')
  }
  return {
    list: (key) => local.list(key),
    listStrict: (key, missing) => local.listStrict(key, missing),
    reading: (_key, work) => work(),
    add: (key, itemId, claim, opts) => send({ op: 'add', id: opts?.op ?? randomUUID(), key, itemId, claim }),
    // Nothing renamed: nothing to copy, so nothing is asked (every compile calls it).
    copyRenamed: async (key, renames, opts) => (Object.keys(renames).length > 0 ? send({ op: 'copyRenamed', id: opts?.op ?? randomUUID(), key, renames }) : undefined),
    addMissing: mainOnly,
    transact: mainOnly,
    settleOp: mainOnly,
    recover: mainOnly
  }
}
