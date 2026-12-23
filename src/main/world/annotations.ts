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
import { access, mkdir, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { NOTES_NOT_MOVED_MESSAGE, type Claim, type ClaimState, type Evidence, type EvidenceKind, type WorldDoc } from '../../shared/world/types'
import { isRuntimeText, namesOfRuntimeText, runtimeText } from '../../shared/world/runtimeNames'
import { createKeyedLock } from './keyedLock'
import { copyClaims } from './idMigration'
import { annotationWritesArmed, armAnnotationWrites } from './annotationWrites'
import { copyAside, moveAside, retryLocked, type BackupDeps, type Sleep } from './storeFiles'
import { SNAPSHOT_CHANGED, WORLD_SAVE_FAILED, WorldReadError, worldFileName, type StoreTx, type WorldLoadOptions, type WorldStore } from './worldStore'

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
   * copied. DSN R9 (D9-1): it stages the files as they were in the notes file, writes the record (MOVED_SUFFIX), and
   * commits last (the notes file with its op applied): a failure before the commit puts both back and refuses the op, and
   * a crash or a put-back that fails leaves the change staged, never shown, for the next transaction to put back. A copy
   * never evicts a note the new id holds: past the cap the old id's notes stay under it, hidden, not lost. `opts.op` as for
   * add.
   */
  copyRenamed(key: string, renames: Record<string, string>, opts?: AddOptions): Promise<void>
  /**
   * Adds, after each part's own and in the order given, the claims a part does not hold yet: a design file saved before
   * DSN R3-2 carried its notes, and a load moves the ones the store lacks into it. A claim the part holds, or one copied
   * away from it (MOVED_SUFFIX), is left out, so two loads at once add each once. The part is capped as an add caps it.
   * DSN R4 (D4-4): the same write marks the key as moved (listStrict's `migrated`), so a design's notes move once, across
   * restarts. DSN R5 (T2): a key marked already is skipped, writing nothing; it rejects, writing nothing and marking
   * nothing, when the stored annotations cannot be read. A runtime-names claim is added only to a part that holds none.
   * DSN R7 (D7-2): inside a transaction, it is handed the handle (`tx`). DSN R12: only notes are added (cleanNote): a
   * project world's import holding a compiled claim's shape is refused whole, marking nothing (D12-3); a project key marked
   * already still takes the notes it lacks, writing nothing when there are none (D12-2: a snapshot can come back).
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
  reading<T>(key: string, work: (tx?: StoreTx) => Promise<T>, tx?: StoreTx): Promise<T>
  /** DSN R7 (D7-5): whether the op an intent carried was applied. One that was not is refused from now on, so a late copy
   *  of the intent never applies it: the answer is final either way. DSN R9 (D9-2): main's session holds the refusals, with
   *  no write: the ids it issued and has not settled (DSN R11: only those, so one never settled holds nothing else back);
   *  every other id is answered by its file and refused unless applied. Rejects only when that file cannot be read. */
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

/** DSN R11 (Codex R8 HIGH :1768, Opus R11 B2): a note as given, cleaned (cleanClaim), or null when it is not one: malformed,
 *  or exactly what the compiler writes (isCompiledClaim). A snapshot keeps compiled claims, so a note of that shape would
 *  show from the snapshot after the store dropped it. DSN R12 (D12-3, Codex R11 MED, Opus R12 nit 2): the one validator of
 *  a note, at every door (the store's add and import, the designer, the gateway, IPC): a blank text is no note, and the
 *  shape is judged on the text trimmed, as the gateway and IPC store it, and on the evidence as the store keeps it (a test's
 *  excerpt dropped), so every door refuses the same notes. Lookalikes (another Unicode space, a homoglyph) are not the
 *  compiler's text, so they never pass for a compiled claim and need no refusing. */
export function cleanNote(v: unknown): Claim | null {
  const clean = cleanClaim(v)
  if (clean === null || clean.text.trim() === '' || isCompiledClaim({ ...clean, text: clean.text.trim() })) return null
  return clean
}

/** DSN R12 (D12-3): why `v` is no note (cleanNote), in the words the store's add and import refuse it with. */
export function noteRefusal(v: unknown): string {
  const clean = cleanClaim(v)
  return clean === null || clean.text.trim() === '' ? 'annotation needs text, a state and evidence' : COMPILED_NOTE_MESSAGE
}

const isRuntime = (c: Claim): boolean => isRuntimeText(c.text)

/** The claims of one item as kept: the newest MAX_ANNOTATIONS_PER_ITEM notes, plus at most one runtime-names claim (the newest), which no cap counts. */
function capClaims(list: Claim[]): Claim[] {
  return [...list.filter((c) => !isRuntime(c)).slice(-MAX_ANNOTATIONS_PER_ITEM), ...list.filter(isRuntime).slice(-1)]
}

/**
 * DSN R6 (D6-2): the op id each stored claim was written by, as its file keeps it (`op`). Kept beside the claim objects, not
 * in them, so a claim compares, dedupes and is recorded as moved by its value alone (claimKey), and a caller is handed plain
 * claims. A claim read back from a file without one (written before DSN R6) has none.
 */
const opOf = new WeakMap<Claim, string>()

/** DSN R4 (D4-4): the file's mark (its value `true`) that a design's notes were moved into it; never an item id. */
export const MIGRATED_KEY = '#migrated'
/** DSN R6 (D6-3): the file's list of a design's adds not final yet (PendingOp); never an item id. DSN R7 (D7-8), an accepted
 *  limit: an older build drops the list when it writes the file, so the adds it held stay as they are, final, whatever their
 *  design recorded (older builds are not run side by side with this one). */
export const PENDING_KEY = '#pending'
/** DSN R7 (D7-5): the file's list of the op ids of the intents it applied, the newest MAX_OP_MARKS; never an item id.
 *  DSN R9 (D9-1): an intent's op id goes in with the write that commits the intent, its last. A refusal is never written
 *  here: refusals are this main session's (nextAnnotationOp) and never expire (D9-2). */
export const APPLIED_KEY = '#applied'
/** DSN R9 (D9-1): a change of more than one write that has not committed yet (Staged); never an item id. */
export const STAGED_KEY = '#staged'
/** DSN R11 (Codex R8 MED :1586, Opus R11 N2): an op whose note a claim still carries answers applied however old its mark
 *  (madeBy). DSN R12 (Codex R11 LOW, Opus R12 nit 3): the answer this cap can still change is that of any op no claim
 *  carries any more, whatever the reason: an add of a note shown already (only its mark went in), a note the per-part cap
 *  evicted since, a rename copy that copied nothing or whose copies are gone. After MAX_OP_MARKS later intents on the file
 *  it answers refused: nothing it wrote shows by that op then, and a replay of it adds the note at most once again. */
export const MAX_OP_MARKS = 512
/** DSN R10 (D10-1): the start of an adoption's marker in the applied list: `adopt:` and the sha256 of the older key whose
 *  notes the merge brought in. An intent's op id never starts with it (intentOf). */
export const ADOPT_MARK = 'adopt:'
/** DSN R10 (D10-1): the applied list's marker that the older key's notes were merged into the file's key. */
export const adoptMarkOf = (old: string): string => `${ADOPT_MARK}${createHash('sha256').update(old).digest('hex')}`
const isAdoptMark = (o: string): boolean => o.startsWith(ADOPT_MARK)
/** The applied list capped, in its order: the newest MAX_OP_MARKS intents' op ids, and apart from them (D10-1: so no number
 *  of later intents pushes one out and lets a record a crash left bring evicted notes back) the newest MAX_OP_MARKS adoption
 *  markers, one per older key of the folder (a few). */
const capMarks = (list: readonly string[]): string[] => {
  let ops = list.filter((o) => !isAdoptMark(o)).length - MAX_OP_MARKS
  let marks = list.filter(isAdoptMark).length - MAX_OP_MARKS
  return list.filter((o) => (isAdoptMark(o) ? marks-- <= 0 : ops-- <= 0))
}
/** The list with `op` remembered as its newest entry, the oldest dropped past MAX_OP_MARKS. */
const remember = (list: readonly string[], op: string): string[] => capMarks([...list.filter((o) => o !== op), op])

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
}

/**
 * DSN R9 (D9-1): a change that writes more than the notes file (the record of claims copied away, MOVED_SUFFIX, too), not
 * committed yet. The notes file carries it from the change's first write; the change's last write, the notes file without
 * it (and with the intent's op id applied), is its one commit point. It holds the op, the world key (start-up recovery
 * finds the file's key by it), and both files as they were before the change: their text, null for no file. A reader shows
 * the files as it says they were; the next transaction on the file (begin) and start-up (recover) put them back.
 */
interface Staged {
  op: string
  key: string
  notes: string | null
  moved: string | null
}

/** Whether a parsed file carries the mark. */
const markedIn = (parsed: unknown): boolean => isRec(parsed) && parsed[MIGRATED_KEY] === true
/** A claim as its file keeps it: with the op id that made it, when it has one. */
const onDisk = (c: Claim): Claim => {
  const op = opOf.get(c)
  return op === undefined ? c : ({ ...c, op } as Claim)
}

/** What a notes file holds besides its claims' order: the claims, the mark, a design's pending adds and the intents applied. */
interface Notes {
  all: StoredClaims
  migrated: boolean
  pending: readonly PendingOp[]
  applied: readonly string[]
}

/** The file's text: the claims (each with its op id), the mark when `migrated`, the pending adds and the intents' op ids
 *  applied when there are any, and the change not committed yet (`staged`), if any. */
const fileText = (n: Notes, staged?: Staged): string => {
  const out: Record<string, unknown> = Object.create(null)
  for (const id of Object.keys(n.all)) out[id] = claimsAt(n.all, id).onDisk()
  if (n.migrated) out[MIGRATED_KEY] = true
  if (n.pending.length > 0) {
    out[PENDING_KEY] = n.pending.map((p) => ({ op: p.op, key: p.key, itemId: p.itemId, evicted: p.evicted.map(onDisk), ...(p.moved !== undefined ? { moved: p.moved } : {}) }))
  }
  if (n.applied.length > 0) out[APPLIED_KEY] = n.applied
  if (staged !== undefined) out[STAGED_KEY] = { op: staged.op, key: staged.key, notes: staged.notes, moved: staged.moved }
  return JSON.stringify(out)
}

/** Whether `text`, a notes file as a change would write it, says what the file as found (`prior`) says: then nothing is
 *  written. A file that is not there holds nothing, and one only spaced differently says the same. */
const sameNotes = (text: string, prior: string | null): boolean => {
  if (prior === null) return text === '{}'
  if (text === prior) return true
  try {
    return JSON.stringify(JSON.parse(prior)) === text
  } catch {
    return false
  }
}

/** A claim read from a file, with the op id the file gives it. */
const readClaim = (raw: unknown): Claim | null => {
  const claim = cleanClaim(raw)
  if (claim && isRec(raw) && typeof raw.op === 'string' && raw.op !== '') opOf.set(claim, raw.op)
  return claim
}
const isClaim = (c: Claim | null): c is Claim => c !== null

/** The keys of a notes file that are never item ids. */
const META_KEYS: ReadonlySet<string> = new Set([MIGRATED_KEY, PENDING_KEY, APPLIED_KEY, STAGED_KEY])

/** The file holds `{ [itemId]: Claim[] }`; anything malformed in it is dropped rather than trusted. */
function cleanFile(parsed: unknown): StoredClaims {
  const out: Record<string, Claim[]> = Object.create(null)
  if (!isRec(parsed)) return out
  for (const [id, list] of Object.entries(parsed)) {
    if (META_KEYS.has(id) || !Array.isArray(list)) continue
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
    return [{ op: p.op, key: p.key, itemId: p.itemId, evicted, ...(typeof p.moved === 'string' ? { moved: p.moved } : {}) }]
  })
}

/** The file's op ids applied, newest last; any entry not a non-empty string is dropped. */
function cleanApplied(parsed: unknown): string[] {
  const list = isRec(parsed) ? parsed[APPLIED_KEY] : undefined
  return Array.isArray(list) ? capMarks(list.filter((o): o is string => typeof o === 'string' && o !== '')) : []
}

const textOrNull = (v: unknown): v is string | null => v === null || typeof v === 'string'

/** The file's change not committed yet, when it holds one of the right shape (one of another shape is not trusted: the
 *  file's claims show as they are, and the next write keeps a copy of the file first). */
function cleanStaged(parsed: unknown): Staged | undefined {
  const s = isRec(parsed) ? parsed[STAGED_KEY] : undefined
  if (!isRec(s) || typeof s.op !== 'string' || typeof s.key !== 'string' || !textOrNull(s.notes) || !textOrNull(s.moved)) return undefined
  return { op: s.op, key: s.key, notes: s.notes, moved: s.moved }
}

const annotationsFolder = (dir: string): string => join(dir, 'world', 'annotations')
const annotationsFileOf = (dir: string, key: string): string => join(annotationsFolder(dir), `${createHash('sha256').update(key).digest('hex')}.json`)

const pause = (ms: number): Promise<void> => new Promise((r) => { setTimeout(r, ms) })
const codeOf = (e: unknown): string => String((e as { code?: unknown } | null)?.code ?? '')
const noop = (): void => undefined

/** Each annotations folder's queue in this process: the tail of the work queued on it, by the folder's canonical name. */
const queues = new Map<string, Promise<void>>()

/** DSN R10 (D10-6): the canonical name of a folder (resolved), the one key of its queue whatever spelling reached it: the real
 *  path of the folder, or of its nearest parent there is (an annotations folder is made by its first write) with the rest
 *  after it as given. DSN R12 (D12-1, Codex R11 HIGH): no case is folded here. The disk says which spellings are one folder
 *  (the native real path names a folder as it is stored, on a file system that ignores case), so two folders whose names
 *  differ only in case, on one that keeps case (Linux, a case-sensitive APFS volume or Windows folder), stay two. It never
 *  rejects: with no part to resolve, the resolved name. */
async function canonicalOf(lexical: string): Promise<string> {
  const rest: string[] = []
  for (let at = lexical; ; ) {
    try {
      return join(await realpath(at), ...rest)
    } catch {
      const up = dirname(at)
      if (up === at) return lexical
      rest.unshift(basename(at))
      at = up
    }
  }
}

/** DSN R10 (D10-6): each resolved folder's canonical name, worked out once in this process. */
const canonicalIds = new Map<string, Promise<string>>()
function folderIdOf(lexical: string): Promise<string> {
  let id = canonicalIds.get(lexical)
  if (id === undefined) {
    id = canonicalOf(lexical)
    canonicalIds.set(lexical, id)
  }
  return id
}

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
 * DSN R9 (D9-4): every read runs here too, so a read is a snapshot no write of this process lands in.
 */
function serialized<T>(id: string, work: () => Promise<T>): Promise<T> {
  const next = (queues.get(id) ?? Promise.resolve()).then(work)
  const tail = next.then(noop, noop)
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

/** DSN R9 (D9-3b): the error a write through a read's handle rejects with (its code READ_ONLY): nothing is written. */
const readOnly = (): Error => Object.assign(new Error(WORLD_SAVE_FAILED), { name: 'WorldSaveError', code: 'READ_ONLY' })

/** DSN R8 (D8-1): how long a call made without the handle may wait behind the open transaction it was started in before a
 *  dev or test build reports it (awaited there, it never runs). A call that is not awaited there runs once it ends. */
export const SELF_WAIT_MS = 1000
const devChecks = (): boolean => process.env.NODE_ENV === 'test' || process.env.NODE_ENV === 'development'
const SELF_WAIT = "[world annotations] a call made without its handle waits behind the transaction it was started in; awaited there it never runs: pass the handle"

/** DSN R9 (D9-3d): the error a call handed the handle of a call it runs inside rejects with (its code SELF_WAIT): it would
 *  wait for the call it was made in, which waits for it, and wedge the folder's queue. Nothing runs or is written. */
const selfWait = (): Error => {
  console.error("[world annotations] a call was handed the handle of a call it runs inside; it would wait for itself, so it is refused: pass the handle the inner call was handed")
  return Object.assign(new Error(WORLD_SAVE_FAILED), { name: 'WorldSaveError', code: 'SELF_WAIT' })
}

// ── DSN R9 (D9-2): this main session's op ids ─────────────────────────────────────────────────────

/** This main session's id: the first part of every op id it issues (nextAnnotationOp). */
const SESSION = randomUUID()
/** The sequence number of the next op id this session issues. */
let issued = 0
/** DSN R11 (Codex R8 MED :459): the op ids this session issued and has not settled. Every other id of this session is
 *  settled, and refused unless its file says applied: the session holds no result past an id's settling, so one id never
 *  settled (in flight, in doubt, pending) keeps nothing else tracked. */
const unsettledOps = new Set<string>()
/** The ops whose last write could not be read back (their status unknown until the next transaction on their file reads
 *  it): op id -> the file's one name (fileIdOf). */
const doubtOps = new Map<string, string>()
/** DSN R11 (Opus R11 I1): the most ops held in doubt. Past it the oldest is no longer held: from then on it is refused unless
 *  its file says applied, which settleOp and every add ask first, as for any settled op, so a file nobody visits again holds
 *  no more than this. */
export const MAX_DOUBT_OPS = 256
const holdDoubt = (op: string, file: string): void => {
  doubtOps.delete(op)
  doubtOps.set(op, file)
  for (const [old] of doubtOps) {
    if (doubtOps.size <= MAX_DOUBT_OPS) break
    doubtOps.delete(old)
    unsettledOps.delete(old)
  }
}
/** DSN R10 (D10-4): the ops of a design's adds written pending (a hint, never an answer): the transaction's end, or the next
 *  one on the file, settles each applied or refused by what the design recorded. settleOp reads the file for them. */
const pendingOps = new Set<string>()
/** DSN R12 (Opus R12 nit 4): the most pending ops held. Past it the oldest is no longer held: from then on it is refused
 *  unless its file says applied (its claim carries it, which every add and settleOp ask first), as for a doubt past
 *  MAX_DOUBT_OPS, so one long design transaction holds no more than this. */
export const MAX_PENDING_OPS = 256
const holdPending = (op: string): void => {
  pendingOps.delete(op)
  pendingOps.add(op)
  for (const old of pendingOps) {
    if (pendingOps.size <= MAX_PENDING_OPS) break
    pendingOps.delete(old)
    unsettledOps.delete(old)
  }
}

/** DSN R9 (D9-2): a new op id for an intent: this main session's id and the next number of its sequence. */
export function nextAnnotationOp(): string {
  const op = `${SESSION}:${issued++}`
  unsettledOps.add(op)
  return op
}

/** DSN R9 (D9-2): how many op ids the session holds a status for (bounded by those not settled: a test reads it). */
export function trackedAnnotationOps(): number {
  return new Set([...unsettledOps, ...doubtOps.keys(), ...pendingOps]).size
}

/**
 * DSN R10 (D10-5): issues an op id for one user action and settles it in the same place: `work` is handed the id, and once it
 * settles, an id no write took (still open, and not pending in a design's transaction) is settled refused, whether `work`
 * resolved, threw or rejected. So no id this session issued stays tracked once its action ends (DSN R11). The caller
 * makes every check that can refuse the action before this issues the id.
 */
export async function withAnnotationOp<T>(work: (op: string) => Promise<T>): Promise<T> {
  const op = nextAnnotationOp()
  try {
    return await work(op)
  } finally {
    if (trackedStatus(op) === 'open' && !pendingOps.has(op)) settleTracked(op, 'refused')
  }
}


/**
 * What this session knows of an op: in doubt; open (one it issued and has not settled); or refused (any other: settled,
 * another session's, one this session never issued, or one of no session's sequence). A refused one is refused unless its
 * file says applied, which is asked first: an applied op's answer is its file's (D10-4). DSN R12 (D12-4, Codex R11 MED): an
 * id of no session's sequence is never open, so a write that can replay runs only as an id this session issued
 * (nextAnnotationOp), and what the session holds of the others is nothing: a write that failed before landing, its id
 * pushed out of the doubts held, never replays as a new one.
 */
const trackedStatus = (op: string): 'refused' | 'doubt' | 'open' => {
  if (doubtOps.has(op)) return 'doubt'
  return unsettledOps.has(op) ? 'open' : 'refused'
}

/** Settles an op: this session holds nothing of it from then on (D9-2: bounded, no expiry). */
const settleTracked = (op: string, _status: 'applied' | 'refused'): void => {
  doubtOps.delete(op)
  pendingOps.delete(op)
  unsettledOps.delete(op)
}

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

/** DSN R10 (D10-3): the seam a rename goes through (a test's, to fail an attempt): handed the real rename. */
type RenameSeam = (from: string, to: string, rename: (from: string, to: string) => Promise<void>) => Promise<void>
const plainRename: RenameSeam = (from, to, real) => real(from, to)

// ── DSN R10 (D10-3): the one guarded primitive per file call ──────────────────────────────────────────────────────────
// Every write, rename, removal and folder made in this file is one of these four. Each asks `check` (the issuing handle's
// guard; noop for work that holds the folder's queue itself) immediately before its file call, and a rename before EACH of
// its attempts, so a retry after the owner ended never lands (worldAnnotationsR9Static.test.ts lists them).

/** A rename, tried again while Windows refuses it for a moment, `check` asked before each attempt. */
async function checkedRename(from: string, to: string, check: () => void, seam: RenameSeam): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      check()
      return await seam(from, to, rename)
    } catch (err) {
      if (attempt >= ANNOTATION_RENAME_ATTEMPTS || !ANNOTATION_RENAME_RETRY_CODES.includes(codeOf(err))) throw err
      await pause(100 * attempt)
    }
  }
}

/** A file's bytes written, `check` asked right before. */
async function checkedWriteFile(file: string, data: string | Buffer, check: () => void): Promise<void> {
  check()
  await writeFile(file, data)
}

/** A file removed (none there is fine), `check` asked right before. */
async function checkedRemove(file: string, check: () => void): Promise<void> {
  check()
  await rm(file, { force: true })
}

/** A folder made (with its parents), `check` asked right before. */
async function checkedMkdir(folder: string, check: () => void): Promise<void> {
  check()
  await mkdir(folder, { recursive: true })
}

/** Write `text` to `target` whole or not at all: a temp file beside it, then a rename (tried again while Windows refuses it
 *  for a moment). The temp file never outlives a failure. DSN R7 (D7-3): its folder is made here, by the first write, so a
 *  transaction that writes nothing leaves no folder behind. DSN R9 (D9-3a), R10 (D10-3): `check` (the issuing handle's
 *  guard) is asked right before each file call, each rename attempt included, and stops the write when it throws. */
async function writeAtomic(target: string, text: string, check: () => void, seam: RenameSeam): Promise<void> {
  const tmp = `${target}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
  await checkedMkdir(dirname(target), check)
  try {
    await checkedWriteFile(tmp, text, check)
    await checkedRename(tmp, target, check, seam)
  } catch (err) {
    // Its own temp file, removed whatever the guard says: it is no one's write.
    await checkedRemove(tmp, noop)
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

/** The keys a record's text holds: a round 2 record (a list of keys) reads as tried once and due now; an entry of neither
 *  shape is dropped, and so is a record that is not a list. */
const pendingIn = (text: string): PendingKey[] => {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  return parsed.flatMap((v: unknown): PendingKey[] => (typeof v === 'string' ? [{ key: v, tries: 1, next: 0 }] : isPendingKey(v) ? [v] : []))
}

/** The older keys still to adopt, or null when nothing is pending (no marker, or one that cannot be read now). */
async function readPending(file: string): Promise<PendingKey[] | null> {
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch {
    return null
  }
  return pendingIn(text)
}

/** Records the older keys still to adopt (through `write`), or removes the record when there are none. Resolves whether
 *  that landed. */
async function keepPending(file: string, keys: PendingKey[], write: (file: string, text: string) => Promise<void>, remove: (file: string) => Promise<void>): Promise<boolean> {
  try {
    if (keys.length > 0) await write(file, JSON.stringify(keys))
    else await remove(file)
    return true
  } catch (err) {
    // DSN R10 (D10-1): a record left behind is harmless (the next open finds its keys' markers applied and merges nothing),
    // but it is logged.
    console.warn(`[world annotations] an adoption's record could not be ${keys.length > 0 ? 'written' : 'removed'}; the next open tries again: ${String(err)}`)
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
 * so no write to the folder lands between what adoption reads and what it writes. Before main holds the single-instance
 * lock it adopts nothing and writes nothing.
 * DSN R9: an older key's record of claims copied away (MOVED_SUFFIX) that cannot be read defers that key, as a file that
 * cannot be read does (D9-4); the merged notes and the carried record go down as one change, committed by its last write
 * and put back whole when it fails (D9-1).
 */
export async function adoptAnnotationAliases(dir: string, key: string, aliasKeys: readonly string[], deps: AnnotationStoreDeps = {}): Promise<string[]> {
  return buildStore(dir, deps).adopt(key, aliasKeys)
}

/** HOLD-B #17: the older keys the record beside `key`'s annotations still holds (due, waiting, or given up on), or none.
 *  Each was handed to adoptAnnotationAliases as this folder's on an earlier open. */
export async function pendingAdoptionKeys(dir: string, key: string): Promise<string[]> {
  return ((await readPending(`${annotationsFileOf(dir, key)}${ADOPT_PENDING_SUFFIX}`)) ?? []).map((p) => p.key)
}

/**
 * DSN R9 (D9-6): writes down, beside `key`'s annotations, the older keys `olds` whose notes adoption is to bring to `key`,
 * due now, before anything that makes them harder to find again (adoptWorldAliases removes their recent-list lines after
 * this). The next open's adoption reads the record, so a stop before adoptAnnotationAliases runs leaves nothing behind.
 * Resolves whether the record holds them: false before main holds the single-instance lock, or when the record cannot be
 * read or written (the caller then leaves the recent-list lines where they are).
 */
export async function recordAdoptionIntent(dir: string, key: string, olds: readonly string[], deps: AnnotationStoreDeps = {}): Promise<boolean> {
  if (!annotationWritesArmed()) return false
  return buildStore(dir, deps).recordIntent(key, olds)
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
/** DSN R10 (D10-8): a world's claims as its file stores them, by part: those the record hides included. Read by claimsAt only. */
type StoredClaims = Record<string, Claim[]> & { readonly [storedClaims]?: never }
declare const storedClaims: unique symbol
const claimKey = (c: Claim): string => JSON.stringify(c)

/** What the record's text holds: the claims copied away from each id. None for no text, or text that does not parse; a key
 *  starting with `#` (an earlier round's list of copies) is not an id. */
function parseMoved(text: string | null): Moved {
  const moved: Moved = Object.create(null)
  let parsed: unknown
  try {
    parsed = text === null ? undefined : JSON.parse(text)
  } catch {
    parsed = undefined
  }
  if (!isRec(parsed)) return moved
  for (const [id, list] of Object.entries(parsed)) {
    if (id.startsWith('#')) continue
    const keys = Array.isArray(list) ? list.filter((k): k is string => typeof k === 'string') : []
    if (keys.length > 0) moved[id] = keys
  }
  return moved
}

/**
 * DSN R9 (D9-5): the one view of an id's stored claims that every decision takes, its cap, a copy's room, a migration's,
 * dedupe and runtime-names checks: the claims less those the record hides under the id (`hidden`, claimKeys). A hidden
 * claim is another part's (an earlier rename copied it away); it decides nothing here.
 */
function visibleClaims(list: readonly Claim[], hidden: ReadonlySet<string>): Claim[] {
  return hidden.size === 0 ? [...list] : list.filter((c) => !hidden.has(claimKey(c)))
}

/**
 * DSN R8 (D8-3): one item's claims capped by what shows: the claims a rename hid under the id (`away`, claimKeys: MOVED_SUFFIX)
 * are capped among themselves, apart from those it shows, so a hidden note never takes a shown one's place, and a note
 * added or copied there never evicts a hidden one (an older build still shows it under the id: WP5 fix I2). Each group
 * keeps its newest, as capClaims keeps them, in their order.
 */
function capShown(list: Claim[], away: ReadonlySet<string>): Claim[] {
  if (away.size === 0) return capClaims(list)
  const keep = new Set([...capClaims(visibleClaims(list, away)), ...capClaims(list.filter((c) => away.has(claimKey(c))))])
  const kept = list.filter((c) => keep.has(c))
  return [...kept.filter((c) => !isRuntime(c)), ...kept.filter(isRuntime)]
}

/** DSN R8 (D8-3): the most a file keeps under one id, read back or written: what capShown keeps, the shown and the hidden. */
function capStored(list: Claim[]): Claim[] {
  return [...list.filter((c) => !isRuntime(c)).slice(-2 * MAX_ANNOTATIONS_PER_ITEM), ...list.filter(isRuntime).slice(-2)]
}

/** DSN R10 (D10-8): one id's stored claims, as every decision and every dedupe takes them. The list itself stays inside. */
interface IdClaims {
  /** The claims that show (visibleClaims): what a cap's room, a dedupe of what shows and a runtime-names check count. */
  visible(): Claim[]
  /** Whether the list holds the claim's key, shown or hidden: a key is held once. */
  holds(c: Claim): boolean
  /** The list with `more` after its own (before it: `older`), capped by what shows (capShown). */
  capped(more: readonly Claim[], older?: boolean): Claim[]
  /** The list with `more` after its own, not capped (a copy that counted its room on the visible claims). */
  appended(more: readonly Claim[]): Claim[]
  /** The same id's claims less those `drop` matches. */
  without(drop: (c: Claim) => boolean): IdClaims
  /** The claims of the list that `kept` leaves out (an add's evicted ones). */
  notIn(kept: readonly Claim[]): Claim[]
  /** The claims of the list `other` does not hold, in order. */
  missingFrom(other: IdClaims): Claim[]
  /** The list as its file holds it (each claim with its op id). */
  onDisk(): Claim[]
  /** DSN R11 (Codex R8 MED :1586): whether a claim of the list, shown or hidden, was written by the op (its file says so). */
  carries(op: string): boolean
}

/** DSN R10 (D10-8): the view of a list, hidden by `hidden` (claimKeys). */
function idView(list: readonly Claim[], hidden: ReadonlySet<string>): IdClaims {
  const keys = new Set(list.map(claimKey))
  return {
    visible: () => visibleClaims(list, hidden),
    holds: (c) => keys.has(claimKey(c)),
    capped: (more, older = false) => capShown(older ? [...more, ...list] : [...list, ...more], hidden),
    appended: (more) => [...list, ...more],
    without: (drop) => idView(list.filter((c) => !drop(c)), hidden),
    notIn: (kept) => list.filter((c) => !kept.includes(c)),
    missingFrom: (other) => list.filter((c) => !other.holds(c)),
    onDisk: () => list.map(onDisk),
    carries: (op) => list.some((c) => opOf.get(c) === op)
  }
}

/** DSN R10 (D10-8): the one reader of a stored claims record: `id`'s claims, less those `hidden` hides (none by default). */
function claimsAt(all: StoredClaims, id: string, hidden: ReadonlySet<string> = new Set()): IdClaims {
  return idView(all[id] ?? [], hidden)
}

/** holdb-review M4: the new key's record (`have`) with each older key's record added, so what an older key hid under an id
 *  stays hidden under the new key. A claim the new key's own file (`own`) shows under that id is newer than that record and
 *  stays shown, and so does one another older key in `found` shows there (holdb-codex-review round 2: the same note added
 *  there on its own): only the key that renamed it away hid it. Null when the record is unchanged. */
function carried(own: StoredClaims, have: Moved, found: ReadonlyArray<[string, Record<string, Claim[]>, Moved]>): Moved | null {
  const records: Array<[StoredClaims, Moved]> = [[own, have], ...found.map(([, claims, moved]): [StoredClaims, Moved] => [claims, moved])]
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
  return JSON.stringify(out) === JSON.stringify(have) ? null : out
}

/** The claims as shown: `all` less those the record says were copied away from their id. */
function shownClaims(all: StoredClaims, moved: Moved): Record<string, Claim[]> {
  const out: Record<string, Claim[]> = Object.create(null)
  for (const id of Object.keys(all)) {
    // DSN R8 (D8-3): the shown notes, capped (a file keeps the hidden ones besides: capStored).
    const keep = capClaims(claimsAt(all, id, new Set(moved[id] ?? [])).visible())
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

/** A world's stored annotations as read: the claims, the mark, a design's adds not final yet and the intents applied. */
interface Stored extends Notes {
  pending: PendingOp[]
  applied: string[]
}

/** What a write reads: the stored annotations, the backup its next write of the file needs first (none, the file moved
 *  aside: it does not parse, or a copy kept: it holds what this version cannot read), the file's text (null for none), and
 *  the change it holds not committed yet (Staged), if any. */
interface StoredForWrite extends Stored {
  backup: 'move' | 'copy' | null
  text: string | null
  staged?: Staged
}

/** Seams for tests: the file read, the wait between reads of a held file, the clock that stamps a backup, and the write of
 *  a notes file, a record of claims copied away or an adoption record (handed the real write, to make it or fail it). */
export interface AnnotationStoreDeps {
  readFile?: (file: string, encoding: 'utf8') => Promise<string>
  sleep?: Sleep
  now?: () => number
  writeFileAtomic?: (file: string, text: string, write: (file: string, text: string) => Promise<void>) => Promise<void>
  /** DSN R9 (D9-1): the removal of a record put back to none or emptied (handed the real removal, to make it or fail it). */
  removeFile?: (file: string, remove: () => Promise<void>) => Promise<void>
  /** DSN R10 (D10-3): each attempt of a rename (handed the real rename, to make it or fail it). */
  rename?: RenameSeam
}

/** One transaction on a world's annotations, inside its folder's queue: the adds it wrote pending, the op ids a design's
 *  save recorded in it, whether it still runs (`open`), and (DSN R8, D8-1) the transaction holding the queue it runs in
 *  (`root`: itself, for one the queue ran) with, on a root, the writes still landing (`writes`), which its end waits for.
 *  DSN R9 (D9-4): a read's own (`view`), for a read made outside a transaction: it settles nothing and writes nothing. */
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
  view: boolean
}

/** DSN R8 (D8-1), R9 (D9-3a): the one sequential owner a handle stands for: its transaction, the tail of the calls handed
 *  the handle (each runs once the one before it settled, and reads what it left), whether the function handed it still runs,
 *  the owner of the call it was made in (`parent`: every one of them must still run for it to write), and whether it only
 *  reads (`read`: reading's work). */
interface Scope {
  tx: Tx
  chain: Promise<unknown>
  open: boolean
  parent?: Scope
  read: boolean
}

/** DSN R7 (D7-2), R8 (D8-1): the owner each handle stands for. Work runs in a transaction only when handed its handle. */
const ownerOf = new WeakMap<StoreTx, Scope>()

/** DSN R8 (D8-1), R9 (D9-3d): the owner the running code was started in. It catches a call handed an enclosing call's handle
 *  (SELF_WAIT), so it runs in every build (Opus R9 L2 ruled out): measured at under a microsecond a call (DSN R9 report). */
const context = new AsyncLocalStorage<Scope>()

/** DSN R8 (D8-1): the error for a handle used after the function it was handed to settled, logged where it is made. */
const ended = (): Error => {
  console.warn("[world annotations] a transaction's handle was used after the transaction ended; nothing was written")
  return txEnded()
}

/** No such file: a missing file reads as none. */
const isMissing = (err: unknown): boolean => codeOf(err) === 'ENOENT'

/** DSN R11 (Codex R8 MED :1586): whether the file as read says the op wrote: marked applied, or a claim it holds carries the
 *  op (a mark the cap dropped leaves the note it wrote, which still answers for it). */
const madeBy = (stored: Pick<Stored, 'applied' | 'all'>, op: string): boolean =>
  stored.applied.includes(op) || Object.keys(stored.all).some((id) => claimsAt(stored.all, id).carries(op))

/** DSN R10 (D10-4): whether the file as read holds the op applied: it wrote (madeBy), and not as a design's add still pending. */
const appliedIn = (stored: Pick<Stored, 'applied' | 'pending' | 'all'>, op: string): boolean => madeBy(stored, op) && !stored.pending.some((p) => p.op === op)

/** DSN R9 (D9-3a): whether the owner and every owner it was made in still run: only then may it write. */
const live = (scope: Scope): boolean => {
  for (let s: Scope | undefined = scope; s !== undefined; s = s.parent) if (!s.open) return false
  return true
}

/**
 * DSN R6 (D6-2, D6-3): the claims with every pending entry `decide` does not keep taken back, newest first: exactly the
 * claims its op wrote go, and what its cap took comes back; a note it showed again that had been copied away from the part
 * (`moved`) is copied away again. `decide` answers true (final), false (taken back) or undefined (left pending, as it is).
 * `moved` is null when the record is unchanged; `left` is the entries left pending and `dropped` the ops taken back.
 * DSN R7 (D7-8), an accepted limit: what a rollback puts back goes first among the part's notes (oldest first, as it was),
 * not where it stood; the notes the rollback leaves keep their order.
 */
function rolledBack(all: StoredClaims, pending: readonly PendingOp[], record: Moved, decide: (p: PendingOp) => boolean | undefined): { all: StoredClaims; moved: Moved | null; left: PendingOp[]; dropped: Set<string> } {
  const out: StoredClaims = Object.assign(Object.create(null), all)
  let moved: Moved | null = null
  const left: PendingOp[] = []
  const dropped = new Set<string>()
  for (const p of [...pending].reverse()) {
    const kept = decide(p)
    if (kept === undefined) left.unshift(p)
    if (kept !== false) continue
    dropped.add(p.op)
    // DSN R8 (D8-3): capped by what shows, the note this op showed again hidden once more.
    const away = new Set([...((moved ?? record)[p.itemId] ?? []), ...(p.moved !== undefined ? [p.moved] : [])])
    const next = claimsAt(out, p.itemId, away).without((c) => opOf.get(c) === p.op).capped(p.evicted, true)
    if (next.length > 0) out[p.itemId] = next
    else delete out[p.itemId]
    if (p.moved !== undefined) {
      moved ??= Object.assign(Object.create(null), record) as Moved
      const was = moved[p.itemId] ?? []
      if (!was.includes(p.moved)) moved[p.itemId] = [...was, p.moved]
    }
  }
  return { all: out, moved, left, dropped }
}

/**
 * DSN R7 (D7-3): `all` with each renamed item's claims shown (`from`) copied to its new id, after any it already has, a
 * claim held under both kept once; null when nothing is copied. A copy never evicts: the new id takes only as many of the
 * old id's notes (the newest) as its cap has room for, and a runtime-names claim only when it shows none. What is not
 * copied stays under the old id (hidden there by the record, not lost). Each copy is a new claim carrying `op`.
 * DSN R8 (D8-3), R9 (D9-5): only what the new id shows counts toward its room (visibleClaims): a claim the record (`record`)
 * hides under it, copied away by an earlier rename, takes none, unless this copy shows it there again (movedAfter).
 */
function copyInto(all: StoredClaims, map: ReadonlyMap<string, string>, from: Record<string, Claim[]>, op: string, record: Moved): StoredClaims | null {
  let out: StoredClaims | null = null
  for (const [id, list] of Object.entries(from)) {
    const to = map.get(id)
    if (to === undefined || to === id) continue
    const back = new Set(list.map(claimKey))
    const have = claimsAt(out ?? all, to, new Set((record[to] ?? []).filter((k) => !back.has(k))))
    const shows = have.visible()
    const fresh = list.filter((c) => !have.holds(c))
    const room = MAX_ANNOTATIONS_PER_ITEM - shows.filter((c) => !isRuntime(c)).length
    const notes = fresh.filter((c) => !isRuntime(c))
    const take = new Set([...(room > 0 ? notes.slice(-room) : []), ...(shows.some(isRuntime) ? [] : fresh.filter(isRuntime).slice(-1))])
    const add = fresh.filter((c) => take.has(c))
    if (add.length === 0) continue
    out ??= Object.assign(Object.create(null), all) as StoredClaims
    out[to] = have.appended(add.map((c) => {
      const copy: Claim = { ...c }
      opOf.set(copy, op)
      return copy
    }))
  }
  return out
}

/** DSN R7 (D7-5): an intent's op that is refused rejects as a write before the lock does (notArmed): nothing is written. */
const writeRefused = notArmed

export function createAnnotationStore(dir: string, deps: AnnotationStoreDeps = {}): AnnotationStore {
  return buildStore(dir, deps).store
}

/** DSN R9 (D9-3a): who a write is made for: the transaction whose root's end waits for it (`tx`), and the guard asked right
 *  before each file call (`check`), which throws when that owner may no longer write. */
interface Writer {
  tx: Tx
  check: () => void
}

/** DSN R9 (D9-1): one change to a notes file: its op, the intent's op id (`asked`) when it is one, the backup the read asked
 *  for, the notes as the change leaves them, the record of claims copied away as it leaves it (`moved`, its text: undefined
 *  when the change leaves it as it is), and both files' text as the change found them (`prior`). */
interface Change {
  op: string
  asked?: string
  backup: StoredForWrite['backup']
  notes: Notes
  moved?: string
  prior: { notes: string | null; moved: string | null }
}

/** What a write reads: the stored annotations, and the record of claims copied away, as text and as read. */
interface Snap {
  stored: StoredForWrite
  movedText: string | null
  moved: Moved
}

/** The store, the adoption of older keys' annotations (adoptAnnotationAliases), which writes through the same
 *  transactions, and the record of an adoption to come (recordAdoptionIntent). */
function buildStore(dir: string, deps: AnnotationStoreDeps): { store: AnnotationStore; adopt: (key: string, aliasKeys: readonly string[]) => Promise<string[]>; recordIntent: (key: string, olds: readonly string[]) => Promise<boolean> } {
  const folder = annotationsFolder(dir)
  // DSN R10 (D10-6): the folder's queue is by its canonical name (folderIdOf), known once worked out; until then a call
  // waits for it, and every call after one waiting waits too, so the queue is joined in the order the calls were made.
  const lexical = resolve(folder)
  let folderId: string | undefined
  let waiting = 0
  const idReady = folderIdOf(lexical).then((id) => {
    folderId = id
  })
  const inQueue = <T>(work: () => Promise<T>): Promise<T> => {
    if (folderId !== undefined && waiting === 0) return serialized(folderId, work)
    waiting++
    return idReady.then(() => {
      waiting--
      return serialized(folderId as string, work)
    })
  }
  /** Whether a transaction is on this folder, by any spelling (before the canonical name is known: by its own). */
  const onFolder = (tx: Tx): boolean => tx.folder === (folderId ?? lexical)
  const fileOf = (key: string): string => annotationsFileOf(dir, key)
  const movedOf = (key: string): string => `${fileOf(key)}${MOVED_SUFFIX}`
  const designOf = (key: string): string | null => (key.startsWith('design:') ? join(dir, 'world', worldFileName(key)) : null)
  const readText = deps.readFile ?? readFile
  const sleep = deps.sleep ?? pause
  const now = deps.now ?? Date.now
  const writeFileAtomic = deps.writeFileAtomic ?? ((file, text, write) => write(file, text))
  const removeFile = deps.removeFile ?? ((_file, remove) => remove())
  const renameSeam = deps.rename ?? plainRename
  /** DSN R10 (D10-3): what a backup (storeFiles) is handed: the writer's check, asked before each of its file calls, and the
   *  rename seam. */
  const backupDeps = (check: () => void): BackupDeps => ({ now, sleep, check, rename: (from, to) => renameSeam(String(from), String(to), rename) })

  /** DSN R8 (D8-1): the owner a handle stands for, when its transaction is on this folder (running or ended). */
  const scopeIn = (handle: StoreTx | undefined): Scope | undefined => {
    const scope = handle === undefined ? undefined : ownerOf.get(handle)
    return scope !== undefined && onFolder(scope.tx) ? scope : undefined
  }
  /** DSN R11 (Opus R11 N1): a notes file's one name, whatever spelling reached it: the folder's canonical name (known in any
   *  transaction) and the file's own name (DSN R12, D12-1: as this store names it, never folded). */
  const fileIdOf = (folderOfTx: string, file: string): string => join(folderOfTx, basename(file))
  /** Whether the transaction is on the key's file (by its one name: fileIdOf). */
  const onFile = (tx: Tx, key: string): boolean => onFolder(tx) && fileIdOf(tx.folder, tx.file) === fileIdOf(tx.folder, fileOf(key))
  /** DSN R11 (Codex R8 MED :1002): a call handed a transaction's handle before this folder's canonical name is known waits
   *  for the name first, and is then told apart by it (scopeIn): an alias store made inside the transaction runs its call in
   *  it, never in the queue behind it. */
  const known = <T>(handle: StoreTx | undefined, call: () => Promise<T>): Promise<T> =>
    handle !== undefined && folderId === undefined && ownerOf.has(handle) ? idReady.then(call) : call()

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
    const none = (backup: StoredForWrite['backup']): StoredForWrite => ({ all: cleanFile(undefined), migrated: false, pending: [], applied: [], backup, text })
    if (text === null) return none(null)
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      return none('move')
    }
    const notes: Stored = { all: cleanFile(parsed), migrated: markedIn(parsed), pending: cleanPending(parsed), applied: cleanApplied(parsed) }
    const staged = cleanStaged(parsed)
    // N1: a write keeps only what this version reads. A file holding more (an evidence kind or claim state it does not
    // know, a field or shape of a later version, past a cap) goes into the backups first, untouched.
    return { ...notes, backup: fileText(notes, staged) !== JSON.stringify(parsed) ? 'copy' : null, text, ...(staged !== undefined ? { staged } : {}) }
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

  /** DSN R9 (D9-4): the key's record of claims copied away, read strictly: null when it is missing; a held one is read again
   *  with back-off, and one that still cannot be read (or is not a file) rejects (ANNOTATIONS_READ_FAILED), never "empty". */
  const readMovedText = async (key: string, quiet = false): Promise<string | null> => {
    try {
      return await readRaw(movedOf(key))
    } catch (err) {
      if (!quiet) console.warn(`[world annotations] a world's record of moved notes could not be read: ${String(err)}`)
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

  /**
   * DSN R9 (D9-4): a snapshot of the key's notes, read in the folder's queue (or on a handle's chain, which holds it), in
   * one fixed order: the record of claims copied away first, then the notes file. A change not committed (Staged) shows as
   * the files were before it. `visible`: what a reader outside the transaction is shown, a design's adds its design does not
   * record taken back (all of them when the design cannot be read); `tx`: what the transaction holds, its pending adds
   * included. Nothing is written. Rejects (ANNOTATIONS_READ_FAILED) when either file cannot be read.
   */
  const snapshot = async (key: string, mode: 'visible' | 'tx', quiet = false): Promise<{ stored: Stored; moved: Moved }> => {
    const movedText = await readMovedText(key, quiet)
    let stored: Stored = await readStrict(fileOf(key), '', quiet)
    let moved = parseMoved(movedText)
    const staged = (stored as StoredForWrite).staged
    if (staged !== undefined) {
      stored = parse(staged.notes)
      moved = parseMoved(staged.moved)
    }
    if (mode === 'visible' && stored.pending.length > 0) {
      const inDesign = await recordedOps(key).catch(() => new Set<string>())
      const back = rolledBack(stored.all, stored.pending, moved, (p) => inDesign.has(p.op))
      stored = { all: back.all, migrated: stored.migrated, pending: [], applied: stored.applied }
      moved = back.moved ?? moved
    }
    return { stored, moved }
  }

  /** DSN R9 (D9-3a): the writer for an owner: it may write while it and every owner it was made in run, and never for a read. */
  const scopeWriter = (scope: Scope): Writer => ({
    tx: scope.tx,
    check: () => {
      if (scope.read) throw readOnly()
      if (!live(scope)) throw txEnded()
    }
  })
  /** The writer for the settling of a transaction's end: while the transaction holding the queue (its root) runs. */
  const endWriter = (tx: Tx): Writer => ({
    tx,
    check: () => {
      if (tx.root !== tx && !tx.root.open) throw txEnded()
    }
  })
  /** The writer for work that holds the folder's queue itself (a root transaction's begin, adoption). */
  const queueWriter = (tx: Tx): Writer => ({ tx, check: noop })

  /**
   * DSN R8 (D8-1), R9 (D9-3a): runs `write`, one of the writer's writes, only while the writer may write (its check, asked
   * now and again right before each file call). Otherwise it rejects (TX_ENDED, READ_ONLY), writing nothing: the queue may
   * have moved on. A write let through is one the root's end waits for, so none is left landing beside the next transaction.
   */
  const guardedWrite = <T>(w: Writer, write: () => Promise<T>): Promise<T> => {
    try {
      w.check()
    } catch (err) {
      if (codeOf(err) === 'TX_ENDED') console.warn("[world annotations] a write was made for a call that had ended; nothing was written")
      return Promise.reject(err)
    }
    const out = write()
    const landing = out.then(noop, noop)
    w.tx.root.writes.add(landing)
    void landing.then(() => w.tx.root.writes.delete(landing))
    return out
  }
  /** A file written whole for the writer, through the seam (writeFileAtomic). */
  const writeVia = (w: Writer, file: string, text: string): Promise<void> => guardedWrite(w, () => writeFileAtomic(file, text, (f, t) => writeAtomic(f, t, w.check, renameSeam)))
  /** A file as it was: its text, or no file. */
  const restore = (w: Writer, file: string, text: string | null): Promise<void> =>
    text === null
      ? guardedWrite(w, () => removeFile(file, () => checkedRemove(file, w.check)))
      : writeVia(w, file, text)
  /** The backup a read asked for, before the file is written over. Without it nothing is written. */
  const backUp = (w: Writer, file: string, backup: 'move' | 'copy'): Promise<void> => guardedWrite(w, async () => {
    if (backup === 'move') {
      // Kept for inspection, never written over: without the backup nothing is written.
      if (!(await moveAside(file, backupDeps(w.check)))) {
        console.warn("[world annotations] a world's annotations do not parse and could not be moved aside, so nothing was added")
        throw new WorldReadError('ANNOTATIONS_READ_FAILED')
      }
    } else if (!(await copyAside(file, backupDeps(w.check)))) {
      console.warn("[world annotations] a world's annotations hold notes this version cannot read and could not be backed up, so nothing was added")
      throw new WorldReadError('ANNOTATIONS_READ_FAILED')
    }
  })

  /** DSN R9 (D9-1): puts the key's record of claims copied away, then its notes file, back as the change found them. */
  const rollBack = async (w: Writer, key: string, staged: Staged): Promise<void> => {
    await restore(w, movedOf(key), staged.moved)
    await restore(w, fileOf(key), staged.notes)
  }

  /**
   * DSN R9 (D9-4, D9-1): what a write reads, in the queue, the record first and then the notes file. A change a failure left
   * not committed is put back first (rollBack), as the next transaction on the file must: then the files are read again.
   * Rejects (ANNOTATIONS_READ_FAILED) when either cannot be read, and when the change cannot be put back.
   */
  const readForWrite = async (w: Writer, key: string, quiet = false): Promise<Snap> => {
    const read = async (): Promise<Snap> => {
      const movedText = await readMovedText(key, quiet)
      const stored = await readStrict(fileOf(key), ', so nothing was added', quiet)
      return { stored, movedText, moved: parseMoved(movedText) }
    }
    const first = await read()
    if (first.stored.staged === undefined) return first
    await rollBack(w, key, { ...first.stored.staged, key })
    return read()
  }

  /**
   * DSN R9 (D9-1): makes one change, the applied marker (the intent's op id, or for any other change the notes without the
   * staged entry) its one commit point, written last. A change that writes only the notes file is that one write. One that
   * writes the record of claims copied away too writes the notes file with the change staged (the files as it found them),
   * then the record, then the notes file without it. A failure reads the notes file back: the commit landed (the change
   * stands, and resolves), or it did not, and then the files are put back as they were (an evicted note comes back) and the
   * change rejects, its intent refused. When the file cannot be read back, the intent is in doubt until the next transaction
   * on the file reads it. A change that leaves both files as they are writes nothing.
   */
  /** A record of claims copied away as written: none when it lists nothing (the file is removed). */
  const recordText = (moved: string): string | null => (moved === '{}' ? null : moved)
  const commit = async (w: Writer, key: string, c: Change): Promise<void> => {
    const file = fileOf(key)
    const notes = fileText(c.notes)
    if (sameNotes(notes, c.prior.notes) && c.asked === undefined) {
      // Only the record changes, and no op is to be marked: its one write is the whole change (whole or not at all), and the
      // notes file is left as it is. Nothing changing writes nothing.
      if (c.moved !== undefined) await restore(w, movedOf(key), recordText(c.moved))
      return
    }
    const staged: Staged = { op: c.op, key, notes: c.backup === 'move' ? null : c.prior.notes, moved: c.prior.moved }
    let movedDone = false
    try {
      if (c.backup !== null) await backUp(w, file, c.backup)
      if (c.moved !== undefined) {
        await writeVia(w, file, fileText(c.notes, staged))
        await restore(w, movedOf(key), recordText(c.moved))
        movedDone = true
      }
      await writeVia(w, file, notes)
    } catch (err) {
      let text: string | null
      try {
        text = await readRaw(file)
      } catch {
        if (c.asked !== undefined) holdDoubt(c.asked, fileIdOf(w.tx.folder, file))
        throw err
      }
      if (text === notes && (c.moved === undefined || movedDone)) {
        landed(c)
        return
      }
      if (c.moved !== undefined && parse(text).staged?.op === c.op) {
        await rollBack(w, key, staged).catch((e: unknown) => console.warn(`[world annotations] a change that failed could not be put back now; the next write does: ${String(e)}`))
      }
      if (c.asked !== undefined) settleTracked(c.asked, 'refused')
      throw err
    }
    landed(c)
  }
  /** DSN R10 (D10-4): a change's commit landed. Its intent's op is applied, unless the change wrote it pending (a design's add,
   *  final only once its save records it): then it is only a hint, and the transaction's end settles it (settlePending). */
  const landed = (c: Change): void => {
    if (c.asked === undefined) return
    if (c.notes.pending.some((p) => p.op === c.asked)) holdPending(c.asked)
    else settleTracked(c.asked, 'applied')
  }

  /** DSN R6 (D6-3): settles the file's pending design adds as one change (commit): `decide` says which are final (they leave
   *  the list), which are taken back (rolledBack; their op ids leave the applied list too) and which stay (undefined). */
  const settlePending = async (w: Writer, key: string, decide: (p: PendingOp) => boolean | undefined): Promise<void> => {
    const { stored, moved, movedText } = await readForWrite(w, key)
    if (stored.pending.length === 0) return
    const back = rolledBack(stored.all, stored.pending, moved, decide)
    if (back.left.length === stored.pending.length) return
    await commit(w, key, {
      op: randomUUID(),
      backup: stored.backup,
      notes: { all: back.all, migrated: stored.migrated, pending: back.left, applied: stored.applied.filter((o) => !back.dropped.has(o)) },
      ...(back.moved !== null ? { moved: JSON.stringify(back.moved) } : {}),
      prior: { notes: stored.text, moved: movedText }
    })
    // DSN R10 (D10-4): settled now it is durable: a final add's op applied, one taken back refused.
    const settled = stored.pending.filter((p) => !back.left.includes(p))
    for (const p of settled) settleTracked(p.op, back.dropped.has(p.op) ? 'refused' : 'applied')
  }

  /** A transaction's first read: the annotations, with a change a failure left not committed put back (D9-1) and any
   *  pending design adds an earlier transaction left settled by what the design records, then (D9-2) the status of an
   *  intent in doubt on the file learned from what it now holds. Rejects, writing nothing, when the files cannot be read, or
   *  the design cannot be while adds are pending; rejects when a settling write fails. `root`: the transaction holding the
   *  queue, for one run inside it (D8-1), and `parent` the owner that made it, whose guard its settling writes take. */
  const begin = async (key: string, root?: Tx, quiet = false, parent?: Scope): Promise<Tx> => {
    const tx: Tx = { key, file: fileOf(key), folder: folderId as string, ops: [], recorded: new Set(), open: true, root: undefined as unknown as Tx, writes: new Set(), quiet, view: false }
    tx.root = root ?? tx
    const w: Writer = parent === undefined ? queueWriter(tx) : { tx, check: scopeWriter(parent).check }
    const { stored } = await readForWrite(w, key, quiet)
    if (stored.pending.length > 0) {
      const inDesign = await recordedOps(key)
      await settlePending(w, key, (p) => inDesign.has(p.op))
    }
    const file = fileIdOf(tx.folder, tx.file)
    const doubts = [...doubtOps].filter(([, f]) => f === file).map(([op]) => op)
    if (doubts.length > 0) {
      const { stored: now } = await readForWrite(w, key, quiet)
      for (const op of doubts) settleTracked(op, appliedIn(now, op) ? 'applied' : 'refused')
    }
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
      const onDiskOps = await recordedOps(tx.key).catch(() => new Set<string>())
      await settlePending(endWriter(tx), tx.key, (p) => (tx.ops.includes(p.op) ? tx.recorded.has(p.op) || onDiskOps.has(p.op) : undefined))
    } catch (err) {
      console.warn(`[world annotations] a transaction's pending notes could not be settled now; the next one settles them: ${String(err)}`)
    }
  }

  /** DSN R8 (D8-1), R9 (D9-3): runs `work` in the transaction `tx` as a new owner made by `parent` (none for one the queue
   *  ran), handed a handle of its own: the calls handed that handle run one at a time, its writes are guarded by its own
   *  lifetime and every enclosing one, and it ends when `work` settles, whatever `work` started and left running. A `read`
   *  owner writes nothing. */
  const within = async <T>(tx: Tx, work: (tx: StoreTx) => Promise<T>, parent?: Scope, read = false): Promise<T> => {
    const scope: Scope = { tx, chain: Promise.resolve(), open: true, read, ...(parent !== undefined ? { parent } : {}) }
    const writer = scopeWriter(scope)
    const handle: StoreTx = {
      pending: () => [...tx.ops],
      recorded: (ops) => { for (const op of ops) tx.recorded.add(op) },
      check: writer.check,
      // DSN R10 (D10-7): a world's save and load handed the handle (worldStore.ts) enter through its chain, as every call
      // handed it does: after the calls made before, and never once its function settled (TX_ENDED).
      write: (fs) => onChain(scope, () => guardedWrite(writer, fs)),
      run: (fn) => onChain(scope, fn)
    }
    ownerOf.set(handle, scope)
    try {
      return await context.run(scope, () => work(handle))
    } finally {
      scope.open = false
    }
  }

  /** Runs `work` as a transaction on the key's file, here and now: its caller holds the folder's queue, or is the running
   *  transaction `root` that holds it, made by `parent`. It ends when `work` settles (D8-1). */
  const run = async <T>(key: string, work: (tx: StoreTx) => Promise<T>, root?: Tx, parent?: Scope): Promise<T> => {
    const tx = await begin(key, root, false, parent)
    try {
      return await within(tx, work, parent)
    } finally {
      await end(tx)
    }
  }

  /** DSN R8 (D8-1): runs `fn` on the owner's chain, after every call handed its handle before, once that settled. A handle
   *  whose function settled rejects (TX_ENDED), now or when its turn comes, and runs nothing. DSN R9 (D9-3d): so does a call
   *  made inside a call on the chain (an owner the running code was started in, made by this one, all of them still
   *  running): it would wait for the call it runs in, so it rejects (SELF_WAIT) and the folder's queue moves on. */
  const onChain = <T>(owner: Scope, fn: () => Promise<T>): Promise<T> => {
    if (!owner.open) return Promise.reject(ended())
    const current = context.getStore()
    if (current !== undefined && current !== owner) {
      let s: Scope | undefined = current
      let running = true
      while (s !== undefined && s !== owner) {
        running &&= s.open
        s = s.parent
      }
      if (s === owner && running) return Promise.reject(selfWait())
    }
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
    if (inside === undefined || !onFolder(inside.tx) || !devChecks()) return inQueue(work)
    const timer = setTimeout(() => {
      if (inside.tx.root.open) console.error(SELF_WAIT)
    }, SELF_WAIT_MS)
    timer.unref()
    return inQueue(() => {
      clearTimeout(timer)
      return work()
    })
  }

  /** DSN R9 (D9-4): a read's own transaction, for a read outside one: it settles nothing, and its owner writes nothing. */
  const viewOf = (key: string): Tx => {
    const tx: Tx = { key, file: fileOf(key), folder: folderId as string, ops: [], recorded: new Set(), open: true, root: undefined as unknown as Tx, writes: new Set(), quiet: false, view: true }
    tx.root = tx
    return tx
  }

  /**
   * DSN R6, R7: the one transaction for every change to a world's notes, claims and names. It runs in the folder's queue
   * (serialized), so no other write of this process to the folder runs meanwhile, and main is the one process that writes.
   * It settles what an earlier one left pending (begin), runs `work`, and then settles the adds it wrote pending (end),
   * whether `work` resolved or rejected. D7-1: before main holds the single-instance lock it rejects (WORLD_SAVE_FAILED),
   * writing nothing. D7-2: only work handed `tx`, the handle of a running transaction, runs in it; without a handle it
   * queues behind every write.
   * DSN R8 (D8-1), R9 (D9-3): a transaction is one sequential owner. A call handed its handle runs on the handle's chain,
   * after the one before it settled (on the same file in that transaction, on another file of the folder as a transaction of
   * its own run inside it), handed a handle of its own with its own lifetime. A handle used after its function settled
   * rejects (TX_ENDED) and writes nothing, and so does a write of work it left running once it ended, or once any call it
   * was made in ended (guarded). A read's handle (reading) cannot start one (READ_ONLY).
   */
  const transact = <T>(key: string, work: (tx: StoreTx) => Promise<T>, handle?: StoreTx): Promise<T> => {
    if (!annotationWritesArmed()) return Promise.reject(notArmed())
    return known(handle, () => {
      const owner = scopeIn(handle)
      if (owner === undefined) return queued(() => run(key, work))
      if (owner.read || owner.tx.view) return Promise.reject(readOnly())
      return onChain(owner, () => (onFile(owner.tx, key) ? within(owner.tx, work, owner) : run(key, work, owner.tx.root, owner)))
    })
  }

  /** The owner a handle given to transact's work stands for. */
  const scopeOf = (handle: StoreTx): Scope => ownerOf.get(handle) as Scope

  /** Adds each claim of `byItem` a part does not hold yet, after its own, in the order given: one held, or copied away from
   *  the part (`moved`), is left out, and a runtime-names claim only when the part shows none (the store's is newer; D9-5:
   *  one hidden there is another part's). The part is capped as an add caps it, and each claim added carries `op`. True
   *  when one was added. */
  const addInto = (all: StoredClaims, moved: Moved, byItem: Record<string, Claim[]>, op?: string, older = false): boolean => {
    let added = false
    for (const [id, list] of Object.entries(byItem)) {
      const hidden = new Set(moved[id] ?? [])
      const have = claimsAt(all, id, hidden)
      const held = new Set(hidden)
      let named = have.visible().some(isRuntime)
      const more: Claim[] = []
      for (const claim of list.map(cleanNote)) {
        if (claim === null || have.holds(claim) || held.has(claimKey(claim))) continue
        if (isRuntime(claim)) {
          if (named) continue
          named = true
        }
        held.add(claimKey(claim))
        if (op !== undefined) opOf.set(claim, op)
        more.push(claim)
      }
      if (more.length === 0) continue
      // DSN R10 (D10-2): a project snapshot's notes are older than any the store holds, so they go before, and the cap
      // drops them first.
      all[id] = have.capped(more, older)
      added = true
    }
    return added
  }

  /** D7-5, D9-2: whether an intent's op was answered already: true when the file says it wrote (DSN R10, D10-4: the file
   *  alone, never this session's memory; DSN R11: madeBy), and a rejection when refused (any op of this session it issued
   *  and settled, or another session's: trackedStatus). */
  const answered = (stored: Pick<Stored, 'applied' | 'all'>, asked: string | undefined): boolean => {
    if (asked === undefined) return false
    if (madeBy(stored, asked)) return true
    if (trackedStatus(asked) === 'refused') throw writeRefused()
    return false
  }

  const store: AnnotationStore = {
    list: (key) => queued(() => snapshot(key, 'visible')).then(({ stored, moved }) => shownClaims(stored.all, moved), () => cleanFile(undefined)),
    listStrict: (key, missing, handle) => known(handle, async () => {
      const owner = scopeIn(handle)
      // DSN R9 (D9-3b, D9-4): a snapshot in the queue, or on the handle's chain after the calls handed it before. Inside its
      // transaction, handed its handle, a writer sees every add, its own pending ones included.
      const read = (): Promise<{ stored: Stored; moved: Moved }> => snapshot(key, owner !== undefined && !owner.tx.view && onFile(owner.tx, key) ? 'tx' : 'visible')
      const { stored, moved } = await (owner === undefined ? queued(read) : onChain(owner, read))
      // DSN R5 (T3): an unmarked key shows, in memory, what moving `missing` into it would hold. Nothing is written.
      if (missing && !stored.migrated) addInto(stored.all, moved, missing)
      return { byItem: shownClaims(stored.all, moved), migrated: stored.migrated }
    }),
    transact,
    reading: (key, work, handle) => known(handle, () => {
      const owner = scopeIn(handle)
      // DSN R9 (D9-3b): in the queue, or on the handle's chain; the work is handed a read's handle of its own.
      if (owner === undefined) return queued(() => within(viewOf(key), work, undefined, true))
      return onChain(owner, () => within(owner.tx, work, owner, true))
    }),
    add: (key, itemId, claim, opts = {}) => known(opts.tx, async () => {
      const clean = cleanNote(claim)
      if (clean === null) throw new Error(noteRefusal(claim))
      const asked = opts.op
      // D6-3, D7-2: an add handed the running transaction of a design (the designer's annotate) is pending until its save
      // records it.
      const outer = scopeIn(opts.tx)
      const pends = key.startsWith('design:') && outer !== undefined && !outer.tx.view && onFile(outer.tx, key)
      await transact(key, async (handle) => {
        const scope = scopeOf(handle)
        const w = scopeWriter(scope)
        const { stored, moved, movedText } = await readForWrite(w, key)
        const { all, migrated, backup, pending, applied, text } = stored
        if (answered(stored, asked)) return
        const prior = { notes: text, moved: movedText }
        const mine = claimKey(clean)
        const wasMoved = moved[itemId]?.includes(mine) ?? false
        const away = new Set((moved[itemId] ?? []).filter((k) => k !== mine))
        const before = claimsAt(all, itemId, away)
        // DSN R4 (D4-6): the same note shown on the part already is not added again: no second slot under the cap. An
        // intent's op is still recorded as applied, so a replay is answered the same.
        if (!wasMoved && before.visible().some((c) => claimKey(c) === mine)) {
          if (asked !== undefined) await commit(w, key, { op: asked, asked, backup, notes: { all, migrated, pending, applied: remember(applied, asked) }, prior })
          return
        }
        const op = asked ?? randomUUID()
        opOf.set(clean, op)
        // HOLD-B #37: a note copied away from this id and added here again is this part's now: shown, once, as the newest.
        // DSN R8 (D8-3): capped by what shows: a note hidden under the id takes no place and is never evicted for a shown one.
        const next = (wasMoved ? before.without((c) => claimKey(c) === mine) : before).capped([clean])
        all[itemId] = next
        const entry: PendingOp[] = pends ? [{ op, key, itemId, evicted: before.notIn(next), ...(wasMoved ? { moved: mine } : {}) }] : []
        let movedNext: string | undefined
        if (wasMoved) {
          // DSN R9 (D9-1, Opus R9 L3): the record showing the note again goes down before the marker that commits the add.
          const left = moved[itemId].filter((k) => k !== mine)
          if (left.length > 0) moved[itemId] = left
          else delete moved[itemId]
          movedNext = JSON.stringify(moved)
        }
        await commit(w, key, { op, ...(asked !== undefined ? { asked } : {}), backup, notes: { all, migrated, pending: [...pending, ...entry], applied: asked !== undefined ? remember(applied, asked) : applied }, ...(movedNext !== undefined ? { moved: movedNext } : {}), prior })
        if (pends) scope.tx.ops.push(op)
      }, opts.tx)
    }),
    addMissing: async (key, byItem, handle) => {
      const design = key.startsWith('design:')
      // DSN R12 (D12-3, Codex R11 MED): a project world's import (a host's intent) carrying a note of a compiled claim's shape
      // is refused whole, before anything is written, so the key is not marked; a design file's own such note is not moved
      // (addInto takes notes through cleanNote) and the rest are.
      const refused = design ? undefined : Object.values(byItem).flat().find((c) => cleanClaim(c) !== null && cleanNote(c) === null)
      if (refused !== undefined) throw new Error(noteRefusal(refused))
      return transact(key, async (h) => {
        const w = scopeWriter(scopeOf(h))
        const { stored, moved, movedText } = await readForWrite(w, key)
        // DSN R5 (T2): computed in the transaction, from the store as it is now, and skipped once a design's key is marked.
        // DSN R12 (D12-2): a project world's are added whenever a snapshot holds notes the store has not (a snapshot of the
        // same version can come back after the key was marked); the key is written only when that adds one or marks it.
        if (stored.migrated && design) return
        const all = stored.all
        const added = addInto(all, moved, byItem, randomUUID(), !design)
        if (stored.migrated && !added) return
        await commit(w, key, { op: randomUUID(), backup: stored.backup, notes: { all, migrated: true, pending: stored.pending, applied: stored.applied }, prior: { notes: stored.text, moved: movedText } })
      }, handle)
    },
    copyRenamed: async (key, renames, opts = {}) => {
      const map = new Map(Object.entries(renames))
      // Nothing renamed: nothing to copy or record, nothing queued (every compile calls it).
      if (![...map].some(([from, to]) => from !== to)) return
      const asked = opts.op
      await transact(key, async (handle) => {
        const w = scopeWriter(scopeOf(handle))
        const { stored, moved: record, movedText } = await readForWrite(w, key)
        const { all, migrated, backup, pending, applied, text } = stored
        if (answered(stored, asked)) return
        // holdb-codex-review: an id copies only the claims it shows. Those the record hides under it were copied away from it
        // by an earlier rename and are another part's; the file keeps them under the old id all the same.
        const shown = shownClaims(all, record)
        const op = asked ?? randomUUID()
        const copied = copyInto(all, map, shown, op, record)
        const moved = movedAfter(shown, map, record)
        // D7-3, D9-1: the copies (none when the new id has no room: the old id's notes stay there, hidden by the record) and
        // the record are one change, committed by its last write; one with nothing to copy or record only marks an intent's
        // op applied. A change that fails is put back whole, so the compile saves nothing and the next one copies again.
        await commit(w, key, {
          op,
          ...(asked !== undefined ? { asked } : {}),
          backup,
          notes: { all: copied ?? all, migrated, pending, applied: asked !== undefined ? remember(applied, asked) : applied },
          ...(moved !== null ? { moved: JSON.stringify(moved) } : {}),
          prior: { notes: text, moved: movedText }
        })
      }, opts.tx)
    },
    settleOp: (key, op) => {
      if (!annotationWritesArmed()) return Promise.reject(notArmed())
      return queued(async () => {
        // DSN R9 (D9-2): in its turn in the queue, after every write queued before it. An op id this session issued and no
        // write took (not settled, not in doubt, not pending) is refused from now on, with no read. Any other (in doubt,
        // settled, another session's, or of no session) is answered by what its file holds, read as a transaction reads it
        // (a change a failure left is put back first), and refused from then on unless applied.
        // DSN R10 (D10-4): applied is answered only from the file, read now. DSN R12 (D12-4): an op of no session's sequence
        // is answered from its file too, and nothing of it is kept: it is refused for every write whatever is answered.
        if (trackedStatus(op) === 'open' && !pendingOps.has(op)) {
          settleTracked(op, 'refused')
          return 'refused'
        }
        return run(key, async (handle) => {
          const { stored } = await readForWrite(scopeWriter(scopeOf(handle)), key)
          const answer = appliedIn(stored, op) ? 'applied' as const : 'refused' as const
          settleTracked(op, answer)
          return answer
        })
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
          const { pending, staged } = parse(await readRaw(join(folder, name)))
          const keys = [...(staged !== undefined ? [staged.key] : []), ...pending.map((p) => p.key)]
          const key = keys.find((k) => resolve(fileOf(k)) === resolve(folder, name))
          // The empty transaction's begin puts back a change not committed (D9-1) and settles pending adds.
          if (key !== undefined) await transact(key, async () => undefined)
        } catch (err) {
          console.warn(`[world annotations] a world's pending notes could not be settled at start-up; the next write settles them: ${String(err)}`)
        }
      }
    }
  }

  /** A record of keys still to adopt, written through the seam. */
  const keep = (file: string, keys: PendingKey[]): Promise<boolean> => keepPending(file, keys, (f, t) => writeFileAtomic(f, t, (ff, tt) => writeAtomic(ff, tt, noop, renameSeam)), (f) => removeFile(f, () => checkedRemove(f, noop)))

  /** recordAdoptionIntent (its comment says how), in the folder's queue. */
  const recordIntent = (key: string, olds: readonly string[]): Promise<boolean> => {
    const wanted = olds.filter((k, i) => k && k !== key && olds.indexOf(k) === i)
    if (!key || wanted.length === 0) return Promise.resolve(true)
    const file = `${fileOf(key)}${ADOPT_PENDING_SUFFIX}`
    return inQueue(async () => {
      let text: string | null
      try {
        text = await readRaw(file)
      } catch {
        return false
      }
      const have = text === null ? [] : pendingIn(text)
      const add = wanted.filter((k) => !have.some((p) => p.key === k))
      if (add.length === 0) return true
      return keep(file, [...have, ...add.map((k): PendingKey => ({ key: k, tries: 0, next: 0 }))])
    })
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
    return inQueue(async () => {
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
      const found: Array<[string, StoredClaims, Moved]> = []
      const unread: string[] = []
      for (const old of wanted) {
        // DSN R8 (D8-3): an older key's file is read as a transaction reads it, in this queue: a change or pending entries it
        // holds are settled first, and only the claims it then shows are copied: a note hidden under an id there, or a pending
        // add that never committed, never reaches the new key. DSN R9 (D9-4): a record of claims copied away that cannot be
        // read defers the key, as a file that cannot be read does. It reads quietly: a key held through every try logs once,
        // when it is given up on (M5), not on every open's read.
        try {
          const oldTx = await begin(old, undefined, true)
          const { stored, moved } = await readForWrite(queueWriter(oldTx), old, true)
          const claims = shownClaims(stored.all, moved)
          if (Object.keys(claims).length > 0) found.push([old, claims, moved])
        } catch {
          unread.push(old)
        }
      }
      if (!had && !pendingKeys && found.length === 0 && unread.length === 0) return []
      try {
        // The new key's own claims, newer than any older key's, read as a transaction reads them (pending adds settled).
        let tx: Tx
        let own: Snap
        try {
          tx = await begin(key)
          own = await readForWrite(queueWriter(tx), key)
          // N1: notes this version cannot read are backed up before anything is written over them.
          if (own.stored.backup === 'move' || (own.stored.backup === 'copy' && !(await copyAside(target, backupDeps(noop))))) throw new Error('not adoptable')
        } catch {
          // A held-back merge never loses the new key's notes. Every key read or held stays in the record (or, for a file
          // that appeared meanwhile, goes in it) as tried once more, so a later open tries again after its back-off.
          await keep(pendingFile, [...later, ...triedNow([...found.map(([old]) => old), ...unread])])
          return []
        }
        const ownAll = own.stored.text !== null ? own.stored.all : null
        // DSN R10 (D10-1): an older key whose merge this file marks applied is never merged again: a record a crash or a
        // failed removal left names it still, and merging it again would bring back the notes evicted since. It is done.
        const done = (old: string): boolean => own.stored.applied.includes(adoptMarkOf(old))
        const fresh = found.filter(([old]) => !done(old))
        const record = [...later, ...triedNow(unread.filter((old) => !done(old)))]
        // On a first adoption every key in `unread` is new to the record: it goes down before the merged file.
        const first = !had && unread.length > 0
        if (first && !(await keep(pendingFile, record))) return []
        if (fresh.length > 0) {
          const carry = carried(ownAll ?? {}, own.moved, fresh)
          const shownRecord = carry ?? own.moved
          const merged: StoredClaims = Object.create(null)
          const sources: StoredClaims[] = fresh.map(([, c]) => c)
          if (ownAll) sources.push(ownAll)
          for (const claims of sources) {
            for (const id of Object.keys(claims)) {
              const have = claimsAt(merged, id)
              merged[id] = have.appended(claimsAt(claims, id).missingFrom(have))
            }
          }
          // DSN R8 (D8-3): capped by what shows under the new key (the record carried), so a note it hides there never takes
          // the place of one copied in. DSN R9 (D9-1): the carried record and the merged notes are one change.
          for (const id of Object.keys(merged)) merged[id] = claimsAt(merged, id, new Set(shownRecord[id] ?? [])).capped([])
          await commit(queueWriter(tx), key, {
            op: randomUUID(),
            backup: null,
            notes: { all: merged, migrated: own.stored.migrated, pending: own.stored.pending, applied: fresh.reduce((list, [old]) => remember(list, adoptMarkOf(old)), [...own.stored.applied]) },
            ...(carry !== null ? { moved: JSON.stringify(carry) } : {}),
            prior: { notes: own.stored.text, moved: own.movedText }
          })
        }
        if (!first) await keep(pendingFile, record) // no key added: after the merged file
        return found.map(([old]) => old)
      } catch {
        // The files could not be written (and were put back): every older key's file stays as it was. HOLD-B #17 (WP5 N1):
        // every key this open wanted goes in the record, tried once more, so a later open tries it again after its back-off.
        // The record is also what tells a later open that a lowered key was this folder's (adoptWorldAliases), once its
        // recent-list line has moved.
        await keep(pendingFile, [...later, ...triedNow(wanted)])
        return []
      }
    })
  }

  return { store, adopt, recordIntent }
}

/** DSN R11 (Codex R8 HIGH :1768): why a note of a compiled claim's shape is refused. */
export const COMPILED_NOTE_MESSAGE = 'A note cannot be what the compiler writes ("Seen in code" citing files alone, or a test status): say what was seen.'

/** DSN R12 (D12-2): how many moved snapshots' notes a project world's store remembers (withAnnotations), and how many times
 *  a project save over a snapshot that changed under it moves its notes and tries again before it rejects. */
const MAX_MOVED_SNAPSHOTS = 8
const MAX_SAVE_TRIES = 3

/** True when a claim was added by a person (only annotations carry person evidence). */
const isPerson = (c: Claim): boolean => c.evidence.some((e) => e.kind === 'person')

/** The texts of the test status's claims (testStatus.ts testClaims), with the suffix naming a weaker source. */
const TEST_CLAIM_TEXT = /^(?:(Its \d+ linked tests passed)|\d+ of \d+ linked tests failed)(?: \((?:agent transcript and CI|agent transcript|CI)\))?$/

/**
 * DSN R10 (D10-2): whether a claim on a project snapshot is one the compiler made, the only claims a snapshot holds of its
 * own: a line's "Seen in code" (observed, citing files only, no excerpt; compile.ts seenIn) or a building's test status
 * (testStatus.ts testClaims: verified when passed, observed when failed, citing tests each with where its result came
 * from). Every other claim on a snapshot is a note, and notes show from the annotation store alone. DSN R12 (Opus R12 nit
 * 3): no note can have a compiled claim's shape. A note's test evidence keeps no excerpt (cleanClaim), so it never passes
 * for the test status, and every door refuses a note that would pass for either, its text trimmed (cleanNote).
 */
export function isCompiledClaim(c: Claim): boolean {
  if (c.evidence.length === 0) return false
  if (c.text === 'Seen in code') return c.state === 'observed' && c.evidence.every((e) => e.kind === 'file' && e.excerpt === undefined)
  const test = TEST_CLAIM_TEXT.exec(c.text)
  if (test === null || c.state !== (test[1] !== undefined ? 'verified' : 'observed')) return false
  return c.evidence.every((e) => e.kind === 'test' && typeof e.excerpt === 'string')
}

/**
 * The doc with each building's and edge's annotations as its notes. DSN R10 (D10-2): the doc is never a source of notes:
 * of its own claims only the compiled ones stay (isCompiledClaim), so merging twice, or after the store dropped or capped
 * one, shows exactly what the store holds. A compiled claim equal to a stored note is that note (DSN R2, F1), shown once.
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
    const kept = item.claims.filter((c) => isCompiledClaim(c) && !notes.some((n) => isDeepStrictEqual(n, c)))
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

/** DSN R10 (D10-2): each part's notes on a project snapshot saved before D10-2 (claims neither compiled nor a person's, a
 *  person's being in the store already, nor runtime names), each once: what moving it into the store adds. */
function snapshotNotes(doc: WorldDoc): Record<string, Claim[]> {
  const all: Record<string, Claim[]> = Object.create(null)
  for (const item of [...doc.buildings, ...doc.edges]) {
    const notes: Claim[] = []
    // DSN R12 (D12-3): only what the store takes as a note (cleanNote), so a snapshot's import is never refused for it.
    for (const c of item.claims) if (!isCompiledClaim(c) && cleanNote(c) !== null && !isPerson(c) && !isRuntime(c) && !notes.some((n) => isDeepStrictEqual(n, c))) notes.push(c)
    if (notes.length > 0) all[item.id] = notes.slice(-MAX_ANNOTATIONS_PER_ITEM)
  }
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
  // both reads run in it and show what it holds. DSN R9 (D9-3b): both are handed the read's own handle (`h`), so they run on
  // its chain, one after the other.
  const loadMerged = async (key: string, opts?: WorldLoadOptions): Promise<WorldDoc | null> => {
    if (!isDesign(key)) {
      const doc = await store.load(key, opts)
      if (doc) await importLegacy(key, doc, opts?.tx)
      return doc
    }
    return annotations.reading(key, async (h) => {
      const doc = await store.load(key, { ...opts, tx: h })
      if (!doc) return doc
      const { byItem, migrated } = await annotations.listStrict(key, fileNotes(doc), h)
      const out = mergeDesign(withoutNotes(doc), byItem, doc.runtimeHandSet, !migrated)
      // The op ids a save recorded are the store's business (D6-3): each save records its own.
      delete out.annotationOps
      return out
    }, opts?.tx)
  }
  /** DSN R12 (D12-2, Codex R11 MED): per project world, the notes of the snapshots this store moved into the annotation store
   *  (snapshotNotes, as text), its newest MAX_MOVED_SNAPSHOTS: a save replaces a snapshot only when its notes are among them
   *  or it holds none, so a snapshot that came back after the move read the one before (the same version or not, after a
   *  load that found no notes or not) is moved too, never written over. */
  const moved = new Map<string, Set<string>>()
  const notesText = (notes: Record<string, Claim[]>): string => JSON.stringify(notes)
  const covered = (key: string, notes: Record<string, Claim[]>): boolean =>
    Object.keys(notes).length === 0 || (moved.get(key)?.has(notesText(notes)) ?? false)
  const markMoved = (key: string, notes: Record<string, Claim[]>): void => {
    const set = moved.get(key) ?? new Set<string>()
    const text = notesText(notes)
    set.delete(text)
    set.add(text)
    for (const old of set) {
      if (set.size <= MAX_MOVED_SNAPSHOTS) break
      set.delete(old)
    }
    moved.set(key, set)
  }
  /** DSN R12 (Opus R12 nit 1): the project worlds whose last move failed and was logged; logged again once one succeeds. */
  const warned = new Set<string>()
  /** DSN R10 (D10-2): a project snapshot saved before D10-2 holds its notes; they move into the store (addMissing, older
   *  than its own) and a save leaves them out. A move that fails is logged (once until one succeeds) and tried at the next
   *  load or save: the notes shown are the store's either way. `strict` (a save's) rejects then with code NOTES_NOT_MOVED
   *  and words a person can read (NOTES_NOT_MOVED_MESSAGE), which the host shows (DSN R12, Opus R12 nit 1). */
  const importLegacy = async (key: string, doc: WorldDoc, tx?: StoreTx, strict = false): Promise<void> => {
    if (doc.savedByNewer) return
    const legacy = snapshotNotes(doc)
    if (covered(key, legacy)) return
    try {
      await annotations.addMissing(key, legacy, tx)
      markMoved(key, legacy)
      warned.delete(key)
    } catch (err) {
      if (!warned.has(key)) console.warn(`[annotations] a world's notes from before could not be moved into the store; they are tried again: ${String(err)}`)
      warned.add(key)
      if (strict) throw Object.assign(new Error(NOTES_NOT_MOVED_MESSAGE), { code: 'NOTES_NOT_MOVED' })
    }
  }
  /** DSN R10 (D10-2): a project snapshot as saved: its compiled claims only (isCompiledClaim), so no note is ever read back
   *  from it. DSN R11 (Codex R8 HIGH :1998, Opus R11 B1), R12 (D12-2): it replaces the snapshot on disk only when that one's
   *  notes moved (or it holds none), checked just before the rename (WorldSaveOptions.replaces). One whose notes have not
   *  moved has them moved first, and the save is tried again; a save that cannot move them is refused (NOTES_NOT_MOVED),
   *  so the file keeps them and the next load or save tries again. */
  const saveProject = async (doc: WorldDoc, opts?: Parameters<WorldStore['save']>[1]): Promise<void> => {
    const key = doc.projectKey
    const keep = <T extends { claims: Claim[] }>(item: T): T => ({ ...item, claims: item.claims.filter(isCompiledClaim) })
    const out = { ...doc, buildings: doc.buildings.map(keep), edges: doc.edges.map(keep) }
    const replaces = (onDisk: WorldDoc | null): boolean => onDisk === null || covered(key, snapshotNotes(onDisk))
    for (let tries = 1; ; tries++) {
      try {
        await store.save(out, { ...opts, replaces })
        break
      } catch (err) {
        if (codeOf(err) !== SNAPSHOT_CHANGED || tries === MAX_SAVE_TRIES) throw err
        const old = await store.load(key, opts?.tx ? { tx: opts.tx } : undefined)
        if (old) await importLegacy(key, old, opts?.tx, true)
      }
    }
    // The store marks a newer version's world on the doc it saves: the caller's doc is that world too.
    if (out.savedByNewer) doc.savedByNewer = true
  }
  /** The move of a design's notes into the store (D4-4), inside a write's transaction (`tx`): once per key, never for a
   *  newer Termpolis's design, and from the design and store as they are now. */
  const migrate = async (key: string, tx: StoreTx): Promise<void> => {
    const doc = await store.load(key, { tx })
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
      if (!isDesign(doc.projectKey)) return saveProject(doc, opts)
      const key = doc.projectKey
      await transact(key, async (tx) => {
        const { byItem } = await annotations.listStrict(key, undefined, tx)
        const out = withoutStored(withoutNotes(doc), byItem)
        // DSN R6 (D6-3): the design records the op ids of the notes this transaction added, so they are final once it lands.
        const ops = tx.pending()
        if (ops.length > 0) out.annotationOps = [...ops]
        else delete out.annotationOps
        delete out.savedByNewer
        // DSN R9 (D9-3c): the save goes through the transaction's guard (its own handle), so one left running once the
        // transaction ended writes nothing.
        await store.save(out, { ...opts, tx })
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
 *  each carries the op id main chose (`id`, nextAnnotationOp), so a replay of it is answered from the first result, never
 *  applied twice; a compile's rename copy carries none (nothing asks about it later). DSN R9 (D9-4): a host's reads are
 *  intents too (`list`), so every read is a snapshot taken in main's queue. */
export type AnnotationIntent =
  | { op: 'add'; id?: string; key: string; itemId: string; claim: Claim }
  | { op: 'copyRenamed'; id?: string; key: string; renames: Record<string, string> }
  | { op: 'list'; key: string; missing?: Record<string, Claim[]> }
  | { op: 'import'; key: string; byItem: Record<string, Claim[]> }

/** What main read for a host (listStrict's answer). */
export interface AnnotationList {
  byItem: Record<string, Claim[]>
  migrated: boolean
}

/** Main's answer to an intent, as it crosses the process boundary (an Error does not survive structured clone). */
export type AnnotationAnswer = { ok: true; value?: AnnotationList } | { ok: false; error: { message: string; name: string; code?: string } }

/** The fixed answer when main has no writer to make a write, or the write failed on the disk: WORLD_SAVE_FAILED's words. */
const saveFailedError = { message: WORLD_SAVE_FAILED, name: 'WorldSaveError', code: 'WORLD_SAVE_FAILED' }
const saveFailed = (): AnnotationAnswer => ({ ok: false, error: { ...saveFailedError } })

/** The intent `raw` carries when it is well formed: a write to a project world's key (a design is written by its designer,
 *  in main), or a read of any key. */
function intentOf(raw: unknown): AnnotationIntent | null {
  if (!isRec(raw) || typeof raw.key !== 'string' || raw.key === '') return null
  if (raw.op === 'list') return { op: 'list', key: raw.key, ...(isRec(raw.missing) ? { missing: raw.missing as Record<string, Claim[]> } : {}) }
  if (raw.key.startsWith('design:')) return null
  if (raw.id !== undefined && (typeof raw.id !== 'string' || raw.id === '' || isAdoptMark(raw.id))) return null
  const id = raw.id === undefined ? {} : { id: raw.id }
  if (raw.op === 'add' && typeof raw.itemId === 'string') return { op: 'add', ...id, key: raw.key, itemId: raw.itemId, claim: raw.claim as Claim }
  if (raw.op === 'copyRenamed' && isRec(raw.renames) && Object.values(raw.renames).every((v) => typeof v === 'string')) {
    return { op: 'copyRenamed', ...id, key: raw.key, renames: raw.renames as Record<string, string> }
  }
  // DSN R10 (D10-2): a project snapshot's notes from before, moved into the store once (the key's mark, in the same write).
  if (raw.op === 'import' && raw.id === undefined && isRec(raw.byItem) && Object.values(raw.byItem).every(Array.isArray)) {
    return { op: 'import', key: raw.key, byItem: raw.byItem as Record<string, Claim[]> }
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
    if (intent.op === 'list') return { ok: true, value: await store.listStrict(intent.key, intent.missing) }
    if (intent.op === 'import') {
      await store.addMissing(intent.key, intent.byItem)
      return { ok: true }
    }
    const opts = intent.id === undefined ? {} : { op: intent.id }
    if (intent.op === 'add') await store.add(intent.key, intent.itemId, intent.claim, opts)
    else await store.copyRenamed(intent.key, intent.renames, opts)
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
 * DSN R6 (D6-1a): a world host's annotation store. Each call is an intent `ask` sends to main, resolving or rejecting as
 * main's answer says, so the host never touches a notes file itself. A host has no transaction, no move of a design's notes
 * and no start-up settling of its own: those are main's, and reject here.
 * DSN R7 (D7-5): an intent carries the caller's op id (`opts.op`, main's, so a caller that timed out can ask main about it by
 * id). DSN R9 (D9-4): its reads are main's snapshots, taken in main's queue: list shows nothing when main could not read,
 * listStrict rejects.
 */
export function annotationClient(ask: (intent: AnnotationIntent) => Promise<AnnotationAnswer>): AnnotationStore {
  const call = async (intent: AnnotationIntent): Promise<AnnotationList | undefined> => {
    const answer = await ask(intent)
    if (!answer.ok) throw answerError(answer.error)
    return answer.value
  }
  const read = async (key: string, missing?: Record<string, Claim[]>): Promise<AnnotationList> => {
    const value = await call({ op: 'list', key, ...(missing !== undefined ? { missing } : {}) })
    return { byItem: isRec(value?.byItem) ? (value.byItem as Record<string, Claim[]>) : {}, migrated: value?.migrated === true }
  }
  const mainOnly = async (): Promise<never> => {
    throw new Error('annotations: only main writes this')
  }
  const idOf = (opts?: AddOptions): { id?: string } => (opts?.op !== undefined ? { id: opts.op } : {})
  return {
    list: (key) => read(key).then((r) => r.byItem, () => ({})),
    listStrict: (key, missing) => read(key, missing),
    // A host holds no queue and no handle: its reads are main's, one at a time.
    reading: (_key, work) => work(),
    add: async (key, itemId, claim, opts) => {
      await call({ op: 'add', ...idOf(opts), key, itemId, claim })
    },
    // Nothing renamed: nothing to copy, so nothing is asked (every compile calls it).
    copyRenamed: async (key, renames, opts) => {
      if (Object.keys(renames).length > 0) await call({ op: 'copyRenamed', ...idOf(opts), key, renames })
    },
    // DSN R10 (D10-2): a project world's notes from an old snapshot, moved by main (a design's are main's designer's).
    addMissing: async (key, byItem) => {
      if (key.startsWith('design:')) return mainOnly()
      await call({ op: 'import', key, byItem })
    },
    transact: mainOnly,
    settleOp: mainOnly,
    recover: mainOnly
  }
}
