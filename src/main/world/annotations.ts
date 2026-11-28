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
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomUUID } from 'node:crypto'
import { access, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { Claim, ClaimState, Evidence, EvidenceKind, WorldDoc } from '../../shared/world/types'
import { isRuntimeText, namesOfRuntimeText, runtimeText } from '../../shared/world/runtimeNames'
import { copyClaims } from './idMigration'
import { copyAside, moveAside, retryLocked, type Sleep } from './storeFiles'
import { WORLD_SAVE_FAILED, WorldReadError, worldFileName, type StoreTx, type WorldStore } from './worldStore'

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
   *  op id, and otherwise takes back exactly that op's claim and puts back what it took, never acting by value. */
  add(key: string, itemId: string, claim: Claim): Promise<void>
  /**
   * Copies each renamed item's annotations (old id -> new id) to its new id, after any it already has, a claim held under
   * both kept once and the item capped as an add caps it (idMigration.ts). The old ids keep theirs (WP5 fix I2) but no longer
   * show them (MOVED_SUFFIX). Writes only when a claim was not yet under its new id or the record changes, and rejects when a
   * write fails.
   */
  copyRenamed(key: string, renames: Record<string, string>): Promise<void>
  /**
   * Adds, after each part's own and in the order given, the claims a part does not hold yet: a design file saved before
   * DSN R3-2 carried its notes, and a load moves the ones the store lacks into it. A claim the part holds, or one copied
   * away from it (MOVED_SUFFIX), is left out, so two loads at once add each once. The part is capped as an add caps it.
   * DSN R4 (D4-4): the same write marks the key as moved (listStrict's `migrated`), so a design's notes move once, across
   * restarts. DSN R5 (T2): a key marked already is skipped, writing nothing; it rejects, writing nothing and marking
   * nothing, when the stored annotations cannot be read. A runtime-names claim is added only to a part that holds none.
   */
  addMissing(key: string, byItem: Record<string, Claim[]>): Promise<void>
  /**
   * DSN R4 (D4-4, D4-7): what list shows, and whether the key's design notes were moved into the store (addMissing marks
   * it, in the same write). Unlike list it rejects with WorldReadError (code ANNOTATIONS_READ_FAILED) when the stored
   * annotations cannot be read, held through the retries or not parsing, so a caller can tell none from unread.
   */
  listStrict(key: string, missing?: Record<string, Claim[]>): Promise<{ byItem: Record<string, Claim[]>; migrated: boolean }>
  /** DSN R5: runs `work` as one transaction on the key's annotations (createAnnotationStore says how). */
  transact<T>(key: string, work: (tx: StoreTx) => Promise<T>): Promise<T>
  /** DSN R6 (D6-3): at start-up, settles every file's pending adds as a transaction would (createAnnotationStore says how).
   *  Never rejects: a file that cannot be settled now is logged, and the next transaction on its key settles it first. */
  recover(): Promise<void>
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
 * DSN R6 (D6-2): the op id each stored claim was written by, as its file keeps it (`op`). Kept beside the claim objects, not
 * in them, so a claim compares, dedupes and is recorded as moved by its value alone (claimKey), and a caller is handed plain
 * claims. A claim read back from a file without one (written before DSN R6) has none.
 */
const opOf = new WeakMap<Claim, string>()

/** DSN R4 (D4-4): the file's mark (its value `true`) that a design's notes were moved into it; never an item id. */
export const MIGRATED_KEY = '#migrated'
/** DSN R6 (D6-3): the file's list of adds not final yet (PendingOp); never an item id. */
export const PENDING_KEY = '#pending'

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

/** Whether a parsed file carries the mark. */
const markedIn = (parsed: unknown): boolean => isRec(parsed) && parsed[MIGRATED_KEY] === true
/** A claim as its file keeps it: with the op id that made it, when it has one. */
const onDisk = (c: Claim): Claim => {
  const op = opOf.get(c)
  return op === undefined ? c : ({ ...c, op } as Claim)
}
/** The file's text: the claims (each with its op id), the mark when `migrated`, and the pending adds when there are any. */
const fileText = (all: Record<string, Claim[]>, migrated: boolean, pending: readonly PendingOp[] = []): string => {
  const out: Record<string, unknown> = Object.create(null)
  for (const [id, list] of Object.entries(all)) out[id] = list.map(onDisk)
  if (migrated) out[MIGRATED_KEY] = true
  if (pending.length > 0) {
    out[PENDING_KEY] = pending.map((p) => ({ op: p.op, key: p.key, itemId: p.itemId, evicted: p.evicted.map(onDisk), ...(p.moved !== undefined ? { moved: p.moved } : {}) }))
  }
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
    if (id === PENDING_KEY || !Array.isArray(list)) continue
    const claims = capClaims(list.map(readClaim).filter(isClaim))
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

const annotationsFolder = (dir: string): string => join(dir, 'world', 'annotations')
const annotationsFileOf = (dir: string, key: string): string => join(annotationsFolder(dir), `${createHash('sha256').update(key).digest('hex')}.json`)

const pause = (ms: number): Promise<void> => new Promise((r) => { setTimeout(r, ms) })
const codeOf = (e: unknown): string => String((e as { code?: unknown } | null)?.code ?? '')

/**
 * DSN R6 (D6-1a): the writes running in this async context, by annotations folder: each one's transactions open on its
 * files. `open` goes false when the queued write that made it ends, so work it left running joins nothing.
 */
interface Writing {
  open: boolean
  txs: Map<string, Tx>
}
const writing = new AsyncLocalStorage<ReadonlyMap<string, Writing>>()
/** Each annotations folder's queue in this process: the tail of the writes queued on it. */
const queues = new Map<string, Promise<void>>()
const folderId = (folder: string): string => resolve(folder)

/**
 * DSN R6 (D6-1a): runs `work` alone among this process's writes to the folder. Inside a write already running on the folder
 * it runs at once (that write holds the queue); otherwise after every write queued on the folder before it, whether it
 * failed or not. Main is the one process that writes annotations, so this one queue decides the order of every write.
 */
function serialized<T>(folder: string, work: () => Promise<T>): Promise<T> {
  const id = folderId(folder)
  const outer = writing.getStore()
  if (outer?.get(id)?.open) return work()
  const mine: Writing = { open: true, txs: new Map() }
  const run = (): Promise<T> =>
    writing.run(new Map([...(outer ?? []), [id, mine]]), async () => {
      try {
        return await work()
      } finally {
        mine.open = false
      }
    })
  const next = (queues.get(id) ?? Promise.resolve()).then(run)
  const tail = next.then(() => undefined, () => undefined)
  queues.set(id, tail)
  void tail.then(() => {
    if (queues.get(id) === tail) queues.delete(id)
  })
  return next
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
 *  for a moment). The temp file never outlives a failure. */
async function writeAtomic(target: string, text: string): Promise<void> {
  const tmp = `${target}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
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

/** An older key's claims; 'none' when its file is missing, empty or does not parse (nothing to take, now or later);
 *  'unread' when it exists but could not be read even after the retries (held by another program, say): tried again later. */
async function readAlias(file: string, sleep: Sleep): Promise<Record<string, Claim[]> | 'none' | 'unread'> {
  let text: string
  try {
    text = await retryLocked(() => readFile(file, 'utf8'), sleep)
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'none' : 'unread'
  }
  try {
    const claims = cleanFile(JSON.parse(text))
    return Object.keys(claims).length > 0 ? claims : 'none'
  } catch {
    return 'none'
  }
}

/** N1: whether writing `cleaned` back would lose part of what the file held (`parsed`). A file this version wrote reads back
 *  the same; anything this version does not read (an evidence kind or claim state it does not know, a field or shape of a
 *  later version, past a cap) makes it differ. */
const loses = (cleaned: Record<string, Claim[]>, parsed: unknown): boolean => fileText(cleaned, markedIn(parsed)) !== JSON.stringify(parsed)

/** The new key's own claims, or null when its file cannot be read, does not parse, or holds notes this version cannot read
 *  that could not be backed up first (then nothing is written over it). */
async function readOwn(file: string, sleep: Sleep, now: () => number): Promise<Record<string, Claim[]> | null> {
  let parsed: unknown
  try {
    parsed = JSON.parse(await retryLocked(() => readFile(file, 'utf8'), sleep))
  } catch {
    return null
  }
  const claims = cleanFile(parsed)
  return loses(claims, parsed) && !(await copyAside(file, { now, sleep })) ? null : claims
}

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
 */
export async function adoptAnnotationAliases(dir: string, key: string, aliasKeys: readonly string[], deps: { sleep?: Sleep; now?: () => number } = {}): Promise<string[]> {
  const others = aliasKeys.filter((k, i) => k && k !== key && aliasKeys.indexOf(k) === i)
  if (!key || others.length === 0) return []
  const sleep = deps.sleep ?? pause
  const now = deps.now ?? Date.now
  const target = annotationsFileOf(dir, key)
  const pendingFile = `${target}${ADOPT_PENDING_SUFFIX}`
  const exists = (f: string): Promise<boolean> => access(f).then(() => true, () => false)
  const had = await exists(target)
  // The common case, every open after the first: one look for a record, nothing queued.
  const pending = await readPending(pendingFile)
  if (had && !pending) return []
  const at = now()
  const prior = (pending ?? []).filter((p) => others.includes(p.key))
  const later = prior.filter((p) => p.next > at)
  const waits = (k: string): boolean => later.some((p) => p.key === k)
  // With a file of its own, the new key needs only the keys in the record; without one (nothing merged yet, or a crash
  // came between the record and the merged file) every key but those waiting out a back-off.
  const wanted = had ? prior.filter((p) => !waits(p.key)).map((p) => p.key) : others.filter((k) => !waits(k))
  if (wanted.length === 0 && later.length > 0) return [] // none due yet: no read, nothing queued (M5)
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
    const claims = await readAlias(annotationsFileOf(dir, old), sleep)
    if (claims === 'unread') unread.push(old)
    else if (claims !== 'none') found.push([old, claims])
  }
  if (!had && !pending && found.length === 0 && unread.length === 0) return []
  try {
    return await serialized(annotationsFolder(dir), async () => {
      let own: Record<string, Claim[]> | null = null
      if (await exists(target)) {
        // The new key's own claims, newer than any older key's; when `had` is false, the world host saved them while we read.
        own = await readOwn(target, sleep, now)
        if (!own) {
          // A held-back merge never loses the new key's notes. Every key read or held stays in the record (or, for a file
          // that appeared while we read, goes in it) as tried once more, so a later open tries again after its back-off.
          await keepPending(pendingFile, [...later, ...triedNow([...found.map(([old]) => old), ...unread])])
          return []
        }
      }
      const record = [...later, ...triedNow(unread)]
      // On a first adoption every key in `unread` is new to the record: it goes down before the merged file.
      const first = !had && unread.length > 0
      if (first && !(await keepPending(pendingFile, record))) return []
      if (found.length > 0) {
        await carryMoved(dir, target, own, found)
        const merged: Record<string, Claim[]> = Object.create(null)
        for (const claims of [...found.map(([, c]) => c), ...(own ? [own] : [])]) {
          for (const [id, list] of Object.entries(claims)) {
            const have = merged[id] ?? []
            const seen = new Set(have.map((c) => JSON.stringify(c)))
            merged[id] = [...have, ...list.filter((c) => !seen.has(JSON.stringify(c)))]
          }
        }
        for (const id of Object.keys(merged)) merged[id] = capClaims(merged[id])
        await writeAtomic(target, fileText(merged, false))
      }
      if (!first) await keepPending(pendingFile, record) // no key added: after the merged file
      return found.map(([old]) => old)
    })
  } catch {
    // The file could not be written: every older key's file stays as it was. HOLD-B #17 (WP5 N1): every key this open wanted
    // goes in the record, tried once more, so a later open tries it again after its back-off. The record is also what tells a
    // later open that a lowered key was this folder's (adoptWorldAliases), once its recent-list line has moved.
    await keepPending(pendingFile, [...later, ...triedNow(wanted)])
    return []
  }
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

/** The record, empty when it is missing or cannot be read (what the file holds then shows, as before the record). */
async function readMoved(file: string): Promise<Moved> {
  const out: Moved = Object.create(null)
  let parsed: unknown
  try {
    parsed = JSON.parse(await readFile(file, 'utf8'))
  } catch {
    return out
  }
  if (!isRec(parsed)) return out
  for (const [id, list] of Object.entries(parsed)) {
    const keys = Array.isArray(list) ? list.filter((k): k is string => typeof k === 'string') : []
    if (keys.length > 0) out[id] = keys
  }
  return out
}

/** Writes the record, or removes it when it holds nothing. Rejects when that fails. */
async function writeMoved(file: string, moved: Moved): Promise<void> {
  if (Object.keys(moved).length > 0) await writeAtomic(file, JSON.stringify(moved))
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
    const keep = list.filter((c) => !away.has(claimKey(c)))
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


/** A world's stored annotations as read: the claims, whether its design notes were moved in (MIGRATED_KEY), and the adds
 *  not final yet (PENDING_KEY). */
interface Stored {
  all: Record<string, Claim[]>
  migrated: boolean
  pending: PendingOp[]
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

/** One transaction on a world's annotations, inside its folder's queued write: the adds it wrote pending, and the op ids a
 *  design's save recorded in it. */
interface Tx {
  key: string
  file: string
  ops: string[]
  recorded: Set<string>
}

/** No such file: a missing file reads as none. */
const isMissing = (err: unknown): boolean => codeOf(err) === 'ENOENT'

/**
 * DSN R6 (D6-2, D6-3): the claims with every pending add that is not kept taken back, newest first: exactly the claims its
 * op wrote go, and what its cap took comes back (oldest first, as it was); a note it showed again that had been copied away
 * from the part (`moved`) is copied away again. `moved` is null when the record is unchanged.
 */
function rolledBack(all: Record<string, Claim[]>, pending: readonly PendingOp[], record: Moved, keep: (op: string) => boolean): { all: Record<string, Claim[]>; moved: Moved | null } {
  const out: Record<string, Claim[]> = Object.assign(Object.create(null), all)
  let moved: Moved | null = null
  for (const p of [...pending].reverse()) {
    if (keep(p.op)) continue
    const next = capClaims([...p.evicted, ...(out[p.itemId] ?? []).filter((c) => opOf.get(c) !== p.op)])
    if (next.length > 0) out[p.itemId] = next
    else delete out[p.itemId]
    if (p.moved !== undefined) {
      moved ??= Object.assign(Object.create(null), record) as Moved
      const away = moved[p.itemId] ?? []
      if (!away.includes(p.moved)) moved[p.itemId] = [...away, p.moved]
    }
  }
  return { all: out, moved }
}

export function createAnnotationStore(dir: string, deps: AnnotationStoreDeps = {}): AnnotationStore {
  const folder = annotationsFolder(dir)
  const fileOf = (key: string): string => annotationsFileOf(dir, key)
  const movedOf = (key: string): string => `${fileOf(key)}${MOVED_SUFFIX}`
  const designOf = (key: string): string | null => (key.startsWith('design:') ? join(dir, 'world', worldFileName(key)) : null)
  const readText = deps.readFile ?? readFile
  const sleep = deps.sleep ?? pause
  const now = deps.now ?? Date.now
  const writeFileAtomic = deps.writeFileAtomic ?? ((file, text, write) => write(file, text))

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
    const none = (backup: StoredForWrite['backup']): StoredForWrite => ({ all: cleanFile(undefined), migrated: false, pending: [], backup })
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
    // N1: a write keeps only what this version reads. A file holding more (an evidence kind or claim state it does not
    // know, a field or shape of a later version, past a cap) goes into the backups first, untouched.
    return { all: cleaned, migrated, pending, backup: fileText(cleaned, migrated, pending) !== JSON.stringify(parsed) ? 'copy' : null }
  }

  /** The stored annotations, read strictly: a file that cannot be read rejects (ANNOTATIONS_READ_FAILED). */
  const readStrict = async (file: string, what: string): Promise<StoredForWrite> => {
    try {
      return parse(await readRaw(file))
    } catch (err) {
      console.warn(`[world annotations] a world's annotations could not be read${what}: ${String(err)}`)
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
   * DSN R6 (D6-3): what a reader outside a transaction is shown: the stored annotations with every pending add the design
   * does not record taken back (in memory; nothing is written), all of them when the design cannot be read. With pending
   * adds, the file is read again after the design, so what the design says is never older than the file it is applied to: a
   * pending add read then was not settled yet, so a design without its op id was saved before its op was recorded.
   */
  const visible = async (key: string): Promise<{ stored: Stored; moved: Moved }> => {
    const file = fileOf(key)
    let stored = parse(await readRaw(file))
    if (stored.pending.length === 0) return { stored, moved: await readMoved(movedOf(key)) }
    const inDesign = await recordedOps(key).catch(() => new Set<string>())
    stored = parse(await readRaw(file))
    const record = await readMoved(movedOf(key))
    const back = rolledBack(stored.all, stored.pending, record, (op) => inDesign.has(op))
    return { stored: { all: back.all, migrated: stored.migrated, pending: [] }, moved: back.moved ?? record }
  }

  /** The transaction running here on the key's file, if any (one begun by any store on the same folder). */
  const current = (key: string): Tx | undefined => {
    const w = writing.getStore()?.get(folderId(folder))
    return w?.open ? w.txs.get(resolve(fileOf(key))) : undefined
  }

  /** The stored annotations as the transaction holds them. Rejects (ANNOTATIONS_READ_FAILED) when they cannot be read. */
  const readTx = (tx: Tx): Promise<StoredForWrite> => readStrict(tx.file, ', so nothing was added')

  /** Writes the claims and the pending adds, after the backup the read asked for. Without that backup it writes nothing. */
  const writeTx = async (tx: Tx, all: Record<string, Claim[]>, migrated: boolean, backup: StoredForWrite['backup'], pending: readonly PendingOp[]): Promise<void> => {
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
    await writeFileAtomic(tx.file, fileText(all, migrated, pending), (file, t) => writeAtomic(file, t))
  }

  /**
   * DSN R6 (D6-3): settles the file's pending adds as one commit: each one whose op id is in `kept` is final (it leaves the
   * list), every other one is taken back (rolledBack). The record of claims copied away is written first, so a failure
   * between the two leaves the add pending and hidden, and settling it again changes the record no further. Rejects when a
   * write fails, leaving the adds pending.
   */
  const settle = async (tx: Tx, kept: ReadonlySet<string>): Promise<void> => {
    const { all, migrated, backup, pending } = await readTx(tx)
    if (pending.length === 0) return
    const record = await readMoved(movedOf(tx.key))
    const back = rolledBack(all, pending, record, (op) => kept.has(op))
    if (back.moved !== null) await writeMoved(movedOf(tx.key), back.moved)
    await writeTx(tx, back.all, migrated, backup, [])
  }

  /** A transaction's first read: the annotations, with any pending adds an earlier transaction left (a crash, a failed
   *  commit) settled first by what the design records. Rejects, writing nothing, when the annotations cannot be read, or the
   *  design cannot be while adds are pending; rejects when the settling write fails. */
  const begin = async (key: string): Promise<Tx> => {
    await mkdir(folder, { recursive: true })
    const tx: Tx = { key, file: fileOf(key), ops: [], recorded: new Set() }
    const { pending } = await readTx(tx)
    if (pending.length > 0) await settle(tx, await recordedOps(key))
    return tx
  }

  /**
   * DSN R6: the one transaction for every change to a world's notes, claims and names. It runs in the folder's queue
   * (serialized), so no other write of this process to the folder runs meanwhile, and main is the one process that writes.
   * It settles what an earlier one left pending (begin), runs `work`, whose reads and writes in this store go through it,
   * and then settles the adds it wrote pending: final when the design's save recorded their op ids (StoreTx.recorded, or
   * the design file says so), taken back otherwise, whether `work` resolved or rejected. A settling write that fails is
   * logged and left pending, to be settled by the next transaction or start-up; it does not change the answer. A call from
   * inside a transaction on the same key joins it.
   */
  const transact = <T>(key: string, work: (tx: StoreTx) => Promise<T>): Promise<T> => {
    const handle = (tx: Tx): StoreTx => ({
      pending: () => [...tx.ops],
      recorded: (ops) => { for (const op of ops) tx.recorded.add(op) }
    })
    const joined = current(key)
    if (joined) return work(handle(joined))
    return serialized(folder, async () => {
      const w = writing.getStore()?.get(folderId(folder)) as Writing
      const tx = await begin(key)
      const id = resolve(tx.file)
      w.txs.set(id, tx)
      const end = async (): Promise<void> => {
        w.txs.delete(id)
        if (tx.ops.length === 0) return
        try {
          const onDisk = await recordedOps(key).catch(() => new Set<string>())
          await settle(tx, new Set([...tx.recorded, ...[...onDisk].filter((op) => tx.ops.includes(op))]))
        } catch (err) {
          console.warn(`[world annotations] a transaction's pending notes could not be settled now; the next one settles them: ${String(err)}`)
        }
      }
      try {
        const out = await work(handle(tx))
        await end()
        return out
      } catch (err) {
        await end()
        throw err
      }
    })
  }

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
      all[id] = capClaims([...have, ...more])
      added = true
    }
    return added
  }

  return {
    list: async (key) => {
      try {
        const { stored, moved } = await visible(key)
        return shownClaims(stored.all, moved)
      } catch {
        return cleanFile(undefined)
      }
    },
    listStrict: async (key, missing) => {
      const tx = current(key)
      let stored: Stored
      let moved: Moved
      if (tx) {
        // Inside its transaction a writer sees every add, its own pending ones included.
        stored = await readTx(tx)
        moved = await readMoved(movedOf(key))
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
    add: async (key, itemId, claim) => {
      const clean = cleanClaim(claim)
      if (clean === null) throw new Error('annotation needs text, a state and evidence')
      // D6-3: an add inside a design's running transaction (the designer's annotate) is pending until its save records it.
      const pends = key.startsWith('design:') && current(key) !== undefined
      await transact(key, async () => {
        const tx = current(key) as Tx
        const { all, migrated, backup, pending } = await readTx(tx)
        const before = all[itemId] ?? []
        const moved = await readMoved(movedOf(key))
        const mine = claimKey(clean)
        const wasMoved = moved[itemId]?.includes(mine) ?? false
        // DSN R4 (D4-6): the same note on the part already, shown there, is not added again: no second slot under the cap.
        if (!wasMoved && before.some((c) => claimKey(c) === mine)) return
        const op = randomUUID()
        opOf.set(clean, op)
        // HOLD-B #37: a note copied away from this id and added here again is this part's now: shown, once, as the newest.
        const next = capClaims([...(wasMoved ? before.filter((c) => claimKey(c) !== mine) : before), clean])
        const kept = new Set(next)
        all[itemId] = next
        const entry: PendingOp[] = pends ? [{ op, key, itemId, evicted: before.filter((c) => !kept.has(c)), ...(wasMoved ? { moved: mine } : {}) }] : []
        await writeTx(tx, all, migrated, backup, [...pending, ...entry])
        if (pends) tx.ops.push(op)
        if (wasMoved) {
          // After the file: a failure between the two leaves the note copied away, so an add that rejected shows nothing.
          const left = moved[itemId].filter((k) => k !== mine)
          if (left.length > 0) moved[itemId] = left
          else delete moved[itemId]
          await writeMoved(movedOf(key), moved)
        }
      })
    },
    addMissing: (key, byItem) =>
      transact(key, async () => {
        const tx = current(key) as Tx
        const { all, migrated, backup, pending } = await readTx(tx)
        // DSN R5 (T2): computed in the transaction, from the store as it is now, and skipped once the key is marked.
        if (migrated) return
        addInto(all, await readMoved(movedOf(key)), byItem, randomUUID())
        await writeTx(tx, all, true, backup, pending)
      }),
    copyRenamed: async (key, renames) => {
      const map = new Map(Object.entries(renames))
      // holdb-codex-review: an id copies only the claims it shows. Those the record hides under it were copied away from it
      // by an earlier rename and are another part's; the file keeps them under the old id all the same.
      const plan = (all: Record<string, Claim[]>, record: Moved): { next: Record<string, Claim[]> | null; moved: Moved | null } => {
        const shown = shownClaims(all, record)
        const next = copyClaims(all, map, shown)
        return { next: next === all ? null : next, moved: movedAfter(shown, map, record) }
      }
      // The common case: nothing to copy and nothing to record, nothing queued. A file that cannot be read has nothing to copy.
      const first = await visible(key).then(({ stored, moved }) => plan(stored.all, moved), () => ({ next: null, moved: null }))
      if (first.next === null && first.moved === null) return
      await transact(key, async () => {
        const tx = current(key) as Tx
        const { all, migrated, backup, pending } = await readTx(tx)
        const { next, moved } = plan(all, await readMoved(movedOf(key)))
        if (next !== null) {
          for (const id of Object.keys(next)) next[id] = capClaims(next[id])
          await writeTx(tx, next, migrated, backup, pending)
        }
        // HOLD-B #37: after the copy, so a failure between the two leaves the old id's claims shown, as before the record.
        // A record that cannot be written rejects, so the compile saves nothing and the next one copies and records again.
        if (moved !== null) await writeMoved(movedOf(key), moved)
      })
    },
    recover: async () => {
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
          // The empty transaction's begin settles the file's pending adds by what its design records.
          if (key !== undefined) await transact(key, async () => undefined)
        } catch (err) {
          console.warn(`[world annotations] a world's pending notes could not be settled at start-up; the next write settles them: ${String(err)}`)
        }
      }
    }
  }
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
export function withAnnotations(store: WorldStore, annotations: Pick<AnnotationStore, 'listStrict' | 'addMissing' | 'transact'>): WorldStore {
  const isDesign = (key: string): boolean => key.startsWith('design:')
  // DSN R6 (D6-4): every load of a design only reads, a write's included: one that does not read rejects (WORLD_READ_FAILED)
  // and nothing is moved aside or written. Only a save's own load, about to replace a file it found broken, moves it aside.
  const loadMerged = async (key: string): Promise<WorldDoc | null> => {
    const doc = await store.load(key)
    if (!doc || !isDesign(key)) return doc
    const { byItem, migrated } = await annotations.listStrict(key, fileNotes(doc))
    const out = mergeDesign(withoutNotes(doc), byItem, doc.runtimeHandSet, !migrated)
    // The op ids a save recorded are the store's business (D6-3): each save records its own.
    delete out.annotationOps
    return out
  }
  /** The move of a design's notes into the store (D4-4), inside a write's transaction: once per key, never for a newer
   *  Termpolis's design, and from the design and store as they are now. */
  const migrate = async (key: string): Promise<void> => {
    const doc = await store.load(key)
    if (!doc || doc.savedByNewer) return
    if ((await annotations.listStrict(key)).migrated) return
    await annotations.addMissing(key, fileNotes(doc))
  }
  const transact = <T>(key: string, work: (tx: StoreTx) => Promise<T>): Promise<T> =>
    annotations.transact(key, async (tx) => {
      if (isDesign(key)) await migrate(key)
      return work(tx)
    })
  return {
    ...store,
    load: loadMerged,
    transact,
    save: async (doc, opts) => {
      if (!isDesign(doc.projectKey)) return store.save(doc, opts)
      const key = doc.projectKey
      await transact(key, async (tx) => {
        const { byItem } = await annotations.listStrict(key)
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
      })
    }
  }
}

/** The claim a person's hand-set service names are stored as (ipc.ts makes the same one). */
const handMade = (names: string[]): Claim => ({ text: runtimeText(names), state: 'verified', evidence: [{ kind: 'person', ref: 'confirmed in Lumopolis' }] })

// ── DSN R6 (D6-1a): one writer ───────────────────────────────────────────────────────────────────

/** A write a world host asks main to make on its notes: main's queue makes every write, the host makes none. */
export type AnnotationIntent =
  | { op: 'add'; key: string; itemId: string; claim: Claim }
  | { op: 'copyRenamed'; key: string; renames: Record<string, string> }

/** Main's answer to an intent, as it crosses the process boundary (an Error does not survive structured clone). */
export type AnnotationAnswer = { ok: true } | { ok: false; error: { message: string; name: string; code?: string } }

/** The fixed answer when main has no writer to make a write, or the write failed on the disk: WORLD_SAVE_FAILED's words. */
const saveFailedError = { message: WORLD_SAVE_FAILED, name: 'WorldSaveError', code: 'WORLD_SAVE_FAILED' }
const saveFailed = (): AnnotationAnswer => ({ ok: false, error: { ...saveFailedError } })

/** The intent `raw` carries when it is well formed: a project world's key (a design is written by its designer, in main). */
function intentOf(raw: unknown): AnnotationIntent | null {
  if (!isRec(raw) || typeof raw.key !== 'string' || raw.key === '' || raw.key.startsWith('design:')) return null
  if (raw.op === 'add' && typeof raw.itemId === 'string') return { op: 'add', key: raw.key, itemId: raw.itemId, claim: raw.claim as Claim }
  if (raw.op === 'copyRenamed' && isRec(raw.renames) && Object.values(raw.renames).every((v) => typeof v === 'string')) {
    return { op: 'copyRenamed', key: raw.key, renames: raw.renames as Record<string, string> }
  }
  return null
}

/**
 * DSN R6 (D6-1a): main makes a host's write in its one queue and answers. With no store (main has none, so nothing can be
 * written) the answer is WORLD_SAVE_FAILED and nothing is written. A read failure keeps its code (ANNOTATIONS_READ_FAILED);
 * a failure on the disk goes out as WORLD_SAVE_FAILED, so no path on this computer leaves main, and the log gets the error.
 */
export async function answerAnnotationIntent(store: AnnotationStore | undefined, raw: unknown): Promise<AnnotationAnswer> {
  const intent = intentOf(raw)
  if (intent === null) return { ok: false, error: { message: 'annotation intent is not one main makes', name: 'Error' } }
  if (!store) return saveFailed()
  try {
    if (intent.op === 'add') await store.add(intent.key, intent.itemId, intent.claim)
    else await store.copyRenamed(intent.key, intent.renames)
    return { ok: true }
  } catch (err) {
    if (err instanceof WorldReadError) return { ok: false, error: { message: err.message, name: err.name, code: err.code } }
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
    add: (key, itemId, claim) => send({ op: 'add', key, itemId, claim }),
    // Nothing renamed: nothing to copy, so nothing is asked (every compile calls it).
    copyRenamed: async (key, renames) => (Object.keys(renames).length > 0 ? send({ op: 'copyRenamed', key, renames }) : undefined),
    addMissing: mainOnly,
    transact: mainOnly,
    recover: mainOnly
  }
}
