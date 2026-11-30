// Lumopolis world host: the CHILD half of the world compiler, run in its own utilityProcess
// (serviceName `termpolis-lumopolis`) so reading a whole repository, detecting boundaries and laying
// out a world never runs on the main thread that echoes keystrokes. worldClient.ts is the MAIN half.
//
// Same shape as memoryHost.ts: an `init` message, then `call` messages answered with `result`, all
// discriminated on `kind`. Three extras:
//   - pushes: `progress` while a world compiles, and `updated` after every save (compile, relayout, watcher recompile);
//   - a reverse RPC for labelling: the host posts `llm`, main posts `llm-started` once the call has one of the
//     computer's labelling slots (llmGate.ts) and answers `llm-result`; a host that stops waiting posts `llm-cancel`. The model call
//     runs in MAIN because it needs the token-proxy environment main owns (claudeLaunchEnv), and
//     because spawning an agent CLI from here would put a second spawner beside procHost;
//   - per-project serialisation, so a compile and a watcher recompile never race to save.
//
// The ONLY Electron touch is `process.parentPort` at the bottom. Nothing here imports 'electron'
// (tests/electron/worldHostImports.test.ts guards the whole import graph), because a named import of
// an Electron API that a utilityProcess lacks is a link-time error that kills the child silently.
import * as fsp from 'node:fs/promises'
import { join } from 'node:path'
import type { GraphSnapshot } from '../codeGraph'
import { lowerHostPriority } from '../hostPriority'
import { cardText } from './cardText'
import { COMPILE_STOPPED_MESSAGE, type Claim, type Evidence, type Proposal, type WorldDoc, type WorldFirstMap, type WorldQuery, type WorldReadResult } from '../../shared/world/types'
import { createAnnotationStore, hasPart, mergeAnnotations, NO_PART, withAnnotations, type AnnotationStore } from './annotations'
import { compileWorld, compileWorldStaged, createRecompileScheduler, firstMap, readProgress, scanFile, type CompileDeps, type CompileStage, type StagedInput } from './compile'
import { readerFailure, snapshotFromFiles, type FileListing } from './fileSnapshot'
import type { StageCache, StageFile } from './stageCache'
import { RUNS_WAIT_MS, type TestRun } from './testStatus'
import { cleanTranscriptFiles, readTranscriptRuns, TRANSCRIPT_CACHE_MS } from './transcriptRuns'
import { MAX_DETECT_FILE_CHARS } from './detectors'
import { confinedReader, isCloneRoot } from './folderSafety'
import {
  CANCELLED_MESSAGE,
  CLONE_TIMEOUT_MS,
  cloneKey,
  cloneRepo,
  dirSizeOf,
  nodeExecFile,
  removeDir,
  TIMEOUT_MESSAGE,
  type CloneDeps,
  type CloneResult,
  type LoginRun,
  type NeedsLogin
} from './gitSource'
import { normalizeToken, TOKEN_REJECTED_MESSAGE } from '../../shared/world/repoAccess'
import { resolveGitBin } from '../binPath'
import { LABEL_ANSWER_LIMIT_MS, type LabelDeps } from './label'
import { createWorldStore, WORLD_SAVE_FAILED, WorldSavedByNewerError, type WorldStore } from './worldStore'
import { createGiveWay, GiveWayCancelled, type GiveWayOwner } from './typingGiveWay'
import { validateWorld } from '../../shared/world/validate'

// ── Wire protocol ────────────────────────────────────────────────────────────────────────────────

export interface SerializedError {
  message: string
  name: string
  /** The error's code (WORLD_READ_FAILED, ENOENT) when it is a short constant; anything else is left out. */
  code?: string
}

export interface WorldHead {
  head: string
  dirty: boolean
}

export interface WorldInitMsg {
  kind: 'init'
  /** Electron's userData folder; the store lives under `<userDataPath>/world/`. */
  userDataPath: string
  /** The `worldLabelling` setting. False: the host labels from the code alone (`llm: null`). */
  labelling: boolean
  /** Who labels (the Lumopolis agent and its model): a reply that described nothing is held under it (LabelDeps.heldBy). */
  labeller?: string
  /** The askpass Termpolis ships (resources/git-askpass/askpass.sh); a token run needs it. */
  askpassPath?: string
}
export interface WorldCallMsg {
  kind: 'call'
  id: number
  fn: string
  args: unknown[]
}
export interface WorldLlmResultMsg {
  kind: 'llm-result'
  id: number
  text: string | null
}
/** Main gave a labelling request a slot and started its model call: the host's limit for the call starts now. */
export interface WorldLlmStartedMsg {
  kind: 'llm-started'
  id: number
}
/** The worlds removed since they were last asked for (all of them, each time): their label runs ask nothing more. */
export interface WorldLabellingStoppedMsg {
  kind: 'labelling-stopped'
  keys: string[]
}
/** The `worldLabelling` setting changed: the next compile or watcher recompile honours it, no restart. */
export interface WorldSettingsMsg {
  kind: 'settings'
  labelling: boolean
  /** As in init; absent: unnamed. */
  labeller?: string
}
/** Main's answer to a `context` request: the evidence it found for the building (empty when it found none). */
export interface WorldContextResultMsg {
  kind: 'context-result'
  id: number
  evidence: Evidence[]
}
/**
 * Main's answer to a `runs` request: for `ci`, the test runs; for `transcript`, only the FILES to read (the host
 * reads and parses them, so main never does). Empty when there are none. For `ci` (WP4b fix round 1, I2 and M1),
 * `head` is the commit main judged (null: CI is not read here, so none) and `age` how long ago it found the
 * answer; runs null is no answer at all (git or gh failed), which the host keeps nothing of.
 */
export interface WorldRunsResultMsg {
  kind: 'runs-result'
  id: number
  runs: TestRun[] | null
  files?: string[]
  head?: string | null
  age?: number
}
/** Someone typed in a terminal (main sends it at most every TYPING_NOTE_MS): the host's reads give way (typingGiveWay.ts). */
export interface WorldTypingMsg {
  kind: 'typing'
}
export type WorldHostRequest =
  | WorldInitMsg
  | WorldCallMsg
  | WorldLlmResultMsg
  | WorldLlmStartedMsg
  | WorldContextResultMsg
  | WorldRunsResultMsg
  | WorldSettingsMsg
  | WorldLabellingStoppedMsg
  | WorldTypingMsg

export interface WorldReadyMsg { kind: 'ready'; pid: number }
export interface WorldInitErrorMsg { kind: 'init-error'; error: SerializedError }
export interface WorldOkMsg { kind: 'result'; id: number; ok: true; result: unknown }
export interface WorldErrMsg { kind: 'result'; id: number; ok: false; error: SerializedError }
/** `run`: main's id for the call this progress belongs to (its compile, snapshot or clone), when main gave one (FLAKES
 *  R2, FX-1): main's pacer routes by it alone. A run no call of main's asked for (a watcher's, a label pass) has none. */
export interface WorldProgressMsg { kind: 'progress'; projectKey: string; stage: string; pct: number; run?: number }
/** A world was saved (or, with `error`, the run that drew a first map ended without one: the pane drops that map and
 *  shows the error, fix round 1 I2). */
export interface WorldUpdatedMsg {
  kind: 'updated'; projectKey: string; error?: string
  /** Only test status changed (the late CI recompile, WP4b fix round 1, M6): the pane restyles the parts in place. */
  statusOnly?: true
  /** Main's id for the run whose world, first map or failure this is (FLAKES R4, FR4-1): main tells only the page that
   *  waits on that run. A watcher's save or a label pass has none. */
  run?: number
}
export interface WorldLlmMsg { kind: 'llm'; id: number; projectKey: string; prompt: string }
/** The host stopped waiting for a labelling request (its limit passed): main drops it, and never starts it if it still waits. */
export interface WorldLlmCancelMsg { kind: 'llm-cancel'; id: number }
/** The host asks main for commit, docs and memory evidence about a building's files. */
export interface WorldContextMsg { kind: 'context'; id: number; projectKey: string; members: string[] }
/** The host asks main for test runs: the agent transcripts' (`transcript`) or the newest CI conclusion's (`ci`). */
export interface WorldRunsMsg { kind: 'runs'; id: number; projectKey: string; source: 'transcript' | 'ci' }
export type WorldHostResponse =
  | WorldReadyMsg
  | WorldInitErrorMsg
  | WorldOkMsg
  | WorldErrMsg
  | WorldProgressMsg
  | WorldUpdatedMsg
  | WorldLlmMsg
  | WorldLlmCancelMsg
  | WorldContextMsg
  | WorldRunsMsg

/** Errors do not survive structured clone (an Error posts as `{}`), so flatten them. */
const ERROR_CODE = /^[A-Z][A-Z0-9_]{0,63}$/

export function serializeError(err: unknown): SerializedError {
  if (err instanceof Error) {
    const code = (err as { code?: unknown }).code
    return { message: err.message || String(err), name: err.name || 'Error', ...(typeof code === 'string' && ERROR_CODE.test(code) ? { code } : {}) }
  }
  return { message: typeof err === 'string' ? err : String(err), name: 'Error' }
}

/** What leaves the host for the window (WP3 round 2). A file-system error (one naming its syscall) carries paths on this
 *  computer, and main shows a failure's message as it is, so it goes out as the fixed, coded WORLD_SAVE_FAILED and only the
 *  log gets the raw error. Anything else is serializeError's. */
export function outwardError(err: unknown): SerializedError {
  if (!(err instanceof Error) || typeof (err as NodeJS.ErrnoException).syscall !== 'string') return serializeError(err)
  console.warn('[world host] a file operation failed:', err)
  return { message: WORLD_SAVE_FAILED, name: 'WorldSaveError', code: 'WORLD_SAVE_FAILED' }
}

// ── File-system deps ─────────────────────────────────────────────────────────────────────────────

/** Files larger than this read as absent: the biggest test report the status reader accepts. */
export const MAX_READ_BYTES = 16 * 1024 * 1024
/** Source files larger than this read as absent. The boundary scan drops a file over MAX_DETECT_FILE_CHARS
 *  characters anyway; a UTF-8 character is at least one byte, so this cap never drops a file the scan
 *  would keep, bar one whose multi-byte text runs past the margin. */
export const MAX_SOURCE_READ_BYTES = MAX_DETECT_FILE_CHARS + 64 * 1024
/** Report files one glob may return; a repository with more is not a normal one. */
export const MAX_GLOB_RESULTS = 2000
/** Lines an excerpt spans: centred on the line when one is given, else the file's start. */
export const EXCERPT_LINES = 40
/** How long a compile waits for main to answer one labelling request once main starts it, before labelling from
 *  code: main's gate uses the same figure (label.ts). */
export const LLM_TIMEOUT_MS = LABEL_ANSWER_LIMIT_MS
/** How long a labelling request may wait in main for a slot (behind other worlds' calls) before the host stops waiting.
 *  The wait is not the call's time: LLM_TIMEOUT_MS starts when main says the call started. */
export const LLM_QUEUE_TIMEOUT_MS = 30 * 60_000
/** How long a compile waits for main's commit, docs and memory evidence for one building. */
export const CONTEXT_WAIT_MS = 10_000
/** How long a compile waits for main's test runs: one figure with the compile's own wait for them (testStatus.ts). */
export { RUNS_WAIT_MS }
/**
 * How long a compile waits for main's CI results before it draws the map without them (WP4b #26). main asks `gh`,
 * which can hang on a slow network; the ask goes on past this, and when it answers the world is compiled again with
 * them. Short, so a person opening a world never watches the bar stand at status for the network.
 */
export const CI_ASK_MS = 1_500
/** How long main's CI answer for one project and commit is kept: main keeps its own as long, and the host's ends
 *  with main's (the answer's age counts). */
export const CI_MEMO_MS = 10 * 60_000
/**
 * The watcher recompile's debounce. Its input is already paced: main tells the host only after the code
 * watcher's window (CODE_WATCH_MS) and its re-index, and no more often than every 2 s. So this wait only gathers what
 * lands together; a longer one would add itself to the time from a saved file to the world showing it.
 */
export const WATCH_RECOMPILE_MS = 100
const MAX_RUNS = 5000

/** What main answered a `runs` ask with, unchecked. */
interface RunsAnswer {
  runs?: unknown
  files?: unknown
  head?: unknown
  age?: unknown
}

/**
 * Main's CI answer, judged against the commit the compile is for (WP4b fix round 1, I2). Runs of another commit
 * (HEAD moved while main looked) are no answer for this one: never used, kept or compiled in. Runs null, or an answer
 * naming no commit it judged, are no answer either (git or gh failed: M1). An answer naming none (head null: CI is not
 * read here) is no runs, used but never kept, so turning CI on shows at the next compile. `age` is main's: the host's
 * memo ends when main's does.
 */
export function ciOf(a: RunsAnswer | null, commit: string): { runs: TestRun[]; keep: boolean; age: number } | null {
  if (a === null || !Array.isArray(a.runs)) return null
  if (a.head === null) return { runs: [], keep: false, age: 0 }
  if (typeof a.head !== 'string' || commit === '' || a.head.toLowerCase() !== commit) return null
  const age = typeof a.age === 'number' && Number.isFinite(a.age) ? Math.min(Math.max(a.age, 0), CI_MEMO_MS) : 0
  return { runs: cleanRuns(a.runs, 'ci'), keep: true, age }
}

/** Main's test runs, checked: whole runs only, as `source`, at most MAX_RUNS. */
export function cleanRuns(v: unknown, source: TestRun['source']): TestRun[] {
  if (!Array.isArray(v)) return []
  const out: TestRun[] = []
  for (const r of v) {
    if (out.length === MAX_RUNS) break
    if (typeof r === 'object' && r !== null && isStr((r as TestRun).file) && typeof (r as TestRun).passed === 'boolean' && Number.isFinite((r as TestRun).at)) {
      out.push({ file: (r as TestRun).file, passed: (r as TestRun).passed, at: (r as TestRun).at, source })
    }
  }
  return out
}
const CONTEXT_KINDS = new Set(['file', 'commit', 'memory'])
const MAX_CONTEXT_ITEMS = 11

/** Main's evidence list, checked: only whole file, commit and memory items with text survive. */
export function cleanEvidence(v: unknown): Evidence[] {
  if (!Array.isArray(v)) return []
  const out: Evidence[] = []
  for (const e of v) {
    if (out.length === MAX_CONTEXT_ITEMS) break
    if (typeof e === 'object' && e !== null && CONTEXT_KINDS.has((e as Evidence).kind) && isStr((e as Evidence).ref) && isStr((e as Evidence).excerpt)) {
      out.push({ kind: (e as Evidence).kind, ref: (e as Evidence).ref, excerpt: (e as Evidence).excerpt })
    }
  }
  return out
}

const SKIP_DIRS = new Set(['node_modules', '.git'])

/** The slice of an open file readCapped uses (a `fs.promises` FileHandle fits it). */
export interface ReadHandle {
  stat(): Promise<{ isFile(): boolean; size: number }>
  read(buffer: Buffer, offset: number, length: number, position: number): Promise<{ bytesRead: number }>
  close(): Promise<void>
}

const openForRead = (p: string): Promise<ReadHandle> => fsp.open(p, 'r')

/**
 * Reads a UTF-8 file, or null when it is missing, not a file, bigger than `max`, or unreadable.
 * A bounded read: one buffer of the file's size + 1 bytes, never more, so a file that grows past what
 * stat said (one being written) reads as absent instead of being read without limit.
 */
export async function readCapped(
  p: string,
  max = MAX_READ_BYTES,
  open: (p: string) => Promise<ReadHandle> = openForRead
): Promise<string | null> {
  let handle: ReadHandle
  try {
    handle = await open(p)
  } catch {
    return null
  }
  try {
    const st = await handle.stat()
    if (!st.isFile() || st.size > max) return null
    const buf = Buffer.alloc(st.size + 1)
    let filled = 0
    for (;;) {
      const { bytesRead } = await handle.read(buf, filled, buf.length - filled, filled)
      if (bytesRead === 0) break
      filled += bytesRead
      if (filled === buf.length) return null
    }
    return buf.toString('utf8', 0, filled)
  } catch {
    return null
  } finally {
    await handle.close().catch(() => undefined)
  }
}

export type GlobFn = (
  patterns: string[],
  opts: { cwd: string; exclude: (p: string) => boolean }
) => AsyncIterable<string>

/** node's fs.promises.glob (Node 22+); absent on an older runtime, which then finds no reports. */
const nodeGlob = (fsp as unknown as { glob?: GlobFn }).glob

/**
 * Absolute paths under `root` matching the positive patterns. `!` patterns are dropped (node's glob
 * has no negation); node_modules and .git are never entered instead. Never rejects.
 */
export async function globFiles(root: string, patterns: string[], globFn: GlobFn | undefined = nodeGlob, signal?: AbortSignal): Promise<string[]> {
  const positive = patterns.filter((p) => !p.startsWith('!'))
  // A call, not a field read: the signal aborts while the walk runs.
  const stopped = (): boolean => signal?.aborted === true
  if (typeof globFn !== 'function' || positive.length === 0 || stopped()) return []
  const out: string[] = []
  try {
    // Once the compile stops waiting (signal aborted), every entry is excluded, so the walk enters nothing more and ends.
    const exclude = (p: string): boolean => stopped() || String(p).split(/[\\/]/).some((part) => SKIP_DIRS.has(part))
    for await (const rel of globFn(positive, { cwd: root, exclude })) {
      if (stopped()) break
      out.push(join(root, rel))
      if (out.length >= MAX_GLOB_RESULTS) break
    }
  } catch {
    // an unreadable folder ends the walk; what was found so far still counts
  }
  return out
}

/** About EXCERPT_LINES lines of `text` around 1-based `line`, or from the top without one. */
export function excerptOf(text: string, line?: number): string {
  const lines = text.split(/\r?\n/)
  const at = typeof line === 'number' && Number.isFinite(line) ? Math.max(0, Math.floor(line) - 1 - EXCERPT_LINES / 2) : 0
  return lines.slice(at, at + EXCERPT_LINES).join('\n')
}

// ── read(): a filtered view of a stored world ────────────────────────────────────────────────────

export const DEFAULT_READ_LIMIT = 20
export const MAX_READ_LIMIT = 200

type Item = WorldReadResult['items'][number]
const isStr = (v: unknown): v is string => typeof v === 'string'
/** The labeller an init or settings message names: a non-empty string, else none. */
const labellerIn = (msg: { labeller?: unknown }): { labeller?: string } =>
  isStr(msg.labeller) && msg.labeller !== '' ? { labeller: msg.labeller } : {}

function claimsOf(item: Item): Claim[] {
  const rec = item as unknown as Record<string, unknown>
  const how = Array.isArray(rec.how) ? (rec.how as Claim[]) : []
  const why = Array.isArray(rec.why) ? (rec.why as Claim[]) : []
  // The facts beyond how and why (tests, code, a person) cite evidence too: a test's source rides on it.
  const known = Array.isArray(rec.claims) ? (rec.claims as Claim[]) : []
  return [...how, ...why, ...known]
}

/**
 * Every text field an item is searched by: id, names, labels, members, tech words and claim text. NFC on both
 * sides: a name read from a macOS disk can arrive decomposed (e + U+0301) while the same name is typed composed.
 */
function wordsOf(item: Item): string {
  const rec = item as unknown as Record<string, unknown>
  const out: string[] = [item.id]
  for (const k of ['name', 'label', 'subtitle', 'techLabel', 'cargo', 'process', 'rate']) {
    if (isStr(rec[k])) out.push(rec[k] as string)
  }
  for (const k of ['members', 'stack', 'tech']) {
    if (Array.isArray(rec[k])) out.push(...(rec[k] as unknown[]).filter(isStr))
  }
  for (const c of claimsOf(item)) out.push(c.text)
  return out.join('\n').normalize('NFC').toLowerCase()
}

/** Districts, buildings and edges matching every given filter (ids, then text), and their claims' evidence. */
export function filterWorld(doc: WorldDoc | null, query: WorldQuery | null | undefined): WorldReadResult {
  const q = query ?? {}
  if (!doc) {
    return { items: [], evidence: [], ...(q.cards === true ? { cards: {} } : {}), ...(q.plan === true ? { plan: { proposals: [] } } : {}) }
  }
  const limit =
    typeof q.limit === 'number' && Number.isFinite(q.limit)
      ? Math.min(MAX_READ_LIMIT, Math.max(1, Math.floor(q.limit)))
      : DEFAULT_READ_LIMIT
  const ids = Array.isArray(q.ids) ? new Set(q.ids.filter(isStr)) : null
  const text = isStr(q.text) ? q.text.trim().normalize('NFC').toLowerCase() : ''
  const all: Item[] = [...doc.districts, ...doc.buildings, ...doc.edges]
  const items = all.filter((it) => (ids === null || ids.has(it.id)) && (text === '' || wordsOf(it).includes(text))).slice(0, limit)
  const seen = new Set<string>()
  const evidence: Evidence[] = []
  for (const it of items) {
    for (const c of claimsOf(it)) {
      for (const e of c.evidence) {
        const key = `${e.kind}\n${e.ref}`
        if (seen.has(key)) continue
        seen.add(key)
        evidence.push(e)
      }
    }
  }
  return {
    items, evidence,
    ...(q.cards === true ? { cards: cardsOf(doc, items) } : {}),
    ...(q.plan === true ? { plan: { proposals: doc.layers.plan.map(proposalPlan) } } : {})
  }
}

/** A plain-text card for each building and line among the items (a district has none). */
function cardsOf(doc: WorldDoc, items: Item[]): Record<string, string> {
  const out: Record<string, string> = Object.create(null)
  for (const it of items) {
    const text = cardText(doc, it.id)
    if (text !== '') out[it.id] = text
  }
  return out
}

/**
 * One proposal against the built code. The linked design carries what reconcilePlan found when the world
 * compiled (missing, changed while the build still falls short of the plan, extra); a hand-sketched one has
 * nothing built to compare with, so all its buildings are missing.
 */
function proposalPlan(p: Proposal): NonNullable<WorldReadResult['plan']>['proposals'][number] {
  const r = p.reconcile
  return {
    id: p.id, title: p.title,
    missing: r ? [...r.missing] : p.buildings.map((b) => b.id),
    changed: r ? [...r.changed] : [], extra: r ? [...r.extra] : [], removes: [...(p.removes ?? [])],
    ...(r ? { planAt: r.planAt } : {})
  }
}

// ── The host ─────────────────────────────────────────────────────────────────────────────────────

export interface WorldHostDeps {
  /** A plain compile (tests); without it the host compiles with the stage cache (compileWorldStaged). */
  compile?: typeof compileWorld
  /** Lists a folder's files for snapshotFromFiles (default: listSourceFiles, git's listing or a walk). */
  listFiles?: (root: string) => Promise<FileListing>
  createStore?: (dir: string) => WorldStore
  /** The annotation store for a userData folder (default: annotations.ts's). */
  createAnnotations?: (dir: string) => AnnotationStore
  /** Reads test reports (default: readCapped up to MAX_READ_BYTES); also source when `readSource` is absent. */
  readFile?: (p: string) => Promise<string | null>
  /** Reads source for the boundary scan and labelling excerpts (default: readCapped up to MAX_SOURCE_READ_BYTES). */
  readSource?: (p: string) => Promise<string | null>
  glob?: CompileDeps['glob']
  now?: () => number
  /** The rest between slices of reads while someone types (typingGiveWay.ts; default: a timer). */
  sleep?: (ms: number) => Promise<void>
  /** The watcher recompile's debounce (default WATCH_RECOMPILE_MS). */
  debounceMs?: number
  /** How long one labelling call may run once main has started it (default LLM_TIMEOUT_MS). */
  llmTimeoutMs?: number
  /** How long a labelling request may wait for main to start it (default LLM_QUEUE_TIMEOUT_MS). */
  llmQueueTimeoutMs?: number
  /** How long to wait for main's evidence for one building (default CONTEXT_WAIT_MS). */
  contextTimeoutMs?: number
  /** How long to wait for main's test runs (default RUNS_WAIT_MS). */
  runsTimeoutMs?: number
  /** How long a compile waits for main's CI answer before it goes on without it (default CI_ASK_MS). */
  ciAskMs?: number
  /** Clones a git source (default: gitSource's cloneRepo with the real git, size check and remover). */
  cloneRepo?: typeof cloneRepo
  /** Overrides for the real clone deps (tests). */
  cloneDeps?: Partial<CloneDeps>
  /** Called as a project's label run ends, whatever ended it (tests: a run's end, not a wait, says nothing more comes). */
  onLabelRunEnd?: (projectKey: string) => void
  /** The fewest files a listing needs for a first map drawn from it (default PROVISIONAL_MIN_FILES). */
  provisionalMinFiles?: number
  /** How long a compile waits for its first map still being drawn (default FIRST_MAP_WAIT_MS). */
  firstMapWaitMs?: number
}

/**
 * A listing of at least this many files gets a first map drawn from it (paths only, no lines yet) while the files are
 * read: below it, the whole compile is quick enough that a second drawing would only flicker.
 */
export const PROVISIONAL_MIN_FILES = 2000
export { COMPILE_STOPPED_MESSAGE }

/** A person's stop of a project's mapping, as a run that started before it sees it (WP4b F-R6). */
export interface Stop {
  stopped(): boolean
  /** Settles when the stop comes; never when none does. */
  when: Promise<void>
  /** The run is over: the stop no longer has it to stop. */
  release(): void
}

/** `start()`, or `none` as soon as `stop` comes (at once, starting nothing, when it came already). */
const cutBy = <T>(stop: Stop, start: () => Promise<T>, none: T): Promise<T> =>
  stop.stopped() ? Promise.resolve(none) : Promise.race([start(), stop.when.then(() => none)])

/** The compile's deps once the person stops it: no file is read, no search or test source is waited for, nothing is
 *  reported or copied. What the compile still builds from what it got is never saved (the handler checks before). */
export const stoppable = (d: CompileDeps, stop: Stop): CompileDeps => {
  const { readSource, transcriptRuns, ciRuns, copyAnnotations, onProgress } = d
  return {
    ...d,
    readFile: (p) => cutBy(stop, () => d.readFile(p), null),
    ...(readSource ? { readSource: (p: string) => cutBy(stop, () => readSource(p), null) } : {}),
    glob: (root, patterns, o) => cutBy(stop, () => d.glob(root, patterns, o), []),
    ...(transcriptRuns ? { transcriptRuns: () => cutBy(stop, transcriptRuns, null) } : {}),
    ...(ciRuns ? { ciRuns: () => cutBy(stop, ciRuns, null) } : {}),
    ...(copyAnnotations ? { copyAnnotations: async (renames: Record<string, string>) => (stop.stopped() ? undefined : copyAnnotations(renames)) } : {}),
    ...(onProgress ? { onProgress: (stage: CompileStage, pct: number) => (stop.stopped() ? undefined : onProgress(stage, pct)) } : {})
  }
}
/** How long a compile waits for its first map still being drawn before it starts without it (M4). */
export const FIRST_MAP_WAIT_MS = 10_000


function isHead(v: unknown): v is WorldHead {
  return typeof v === 'object' && v !== null && isStr((v as WorldHead).head) && typeof (v as WorldHead).dirty === 'boolean'
}

export interface WorldHost {
  /** Routes one inbound message; every answer and push goes out through `post`. Never rejects. */
  handle(msg: WorldHostRequest | null | undefined): Promise<void>
  /** How many runs the host keeps state for (FR4-2): none outlives its run, so a test can tell. */
  openRuns(): number
}

interface Latest {
  snap: GraphSnapshot
  head: WorldHead
  plan?: WorldDoc
}

/** The linked design main sent along, kept only when it is a valid world (anything else is ignored). */
const planArg = (plan: unknown): { plan?: WorldDoc } => (plan && validateWorld(plan).ok ? { plan: plan as WorldDoc } : {})

const refOf = (ref: unknown): string | undefined => (isStr(ref) && ref !== '' ? ref : undefined)

/** What opening a repository answers: its folder, or why not (with the host to sign in to when that is why). */
export type CloneSourceResult = { ok: true; root: string } | { ok: false; error: string; needsLogin?: NeedsLogin }
/** What a background update answers: whether anything new came down, or why not. */
export type UpdateSourceResult = { ok: true; changed: boolean } | { ok: false; error: string; needsLogin?: NeedsLogin }

/**
 * The git run a person's request asks for. No access (or anything that is not one) is a run with no
 * login; `machine` from a person is interactive; a token is trimmed and checked, and a refused one is
 * its message, so git never sees it. The token stays a local of the call that asked for it.
 */
function accessRun(access: unknown): { run: LoginRun } | { error: string } {
  if (!access || typeof access !== 'object') return { run: { mode: 'none' } }
  const a = access as { mode?: unknown; value?: unknown }
  if (a.mode === 'machine') return { run: { mode: 'machine', interactive: true } }
  if (a.mode !== 'token') return { run: { mode: 'none' } }
  const t = normalizeToken(a.value)
  return t.ok ? { run: { mode: 'token', value: t.value } } : { error: t.error }
}

/** Main's id for the call a run belongs to (FX-1): a whole number, or none. */
const runOf = (v: unknown): number | undefined => (typeof v === 'number' && Number.isSafeInteger(v) ? v : undefined)

/** A clone's progress: none (a background update is silent), or posted with main's id for the call that asked (FX-1),
 *  from that call's run state (FR4-2). */
type CloneProgress = { run?: number; clone?: string } | null

const cloneProgress = (projectKey: string, pct: number, progress: { run?: number }): WorldProgressMsg => ({
  kind: 'progress',
  projectKey,
  stage: 'cloning',
  pct,
  ...(progress.run !== undefined ? { run: progress.run } : {})
})

/** A background update with no access: a repository opened with this computer's login asks for no prompt. */
function backgroundRun(login: unknown): LoginRun {
  return login === 'machine' ? { mode: 'machine', interactive: false } : { mode: 'none' }
}

/** True for an access that asks for a token run (its value is checked later by normalizeToken). */
const isTokenAccess = (access: unknown): boolean =>
  !!access && typeof access === 'object' && (access as { mode?: unknown }).mode === 'token'

/** Two runs are the same run: same mode, same prompt choice, same token (compared here, never kept in a key). */
function sameRun(a: LoginRun, b: LoginRun): boolean {
  if (a.mode !== b.mode) return false
  if (a.mode === 'machine') return a.interactive === (b as typeof a).interactive
  if (a.mode === 'token') return a.value === (b as typeof a).value
  return true
}

function needKey(projectKey: unknown): string {
  if (!isStr(projectKey) || projectKey === '') throw new Error('worldHost: projectKey required')
  return projectKey
}

interface HostState {
  store: WorldStore
  annotations: AnnotationStore
  userDataPath: string
  labelling: boolean
  /** From init and settings: who labels (LabelDeps.heldBy). Absent: unnamed. */
  labeller?: string
  /** From init: the shipped askpass, handed to every clone run (a token run is refused without it). */
  askpassPath?: string
  /**
   * Projects whose stage cache a compile under this init checked against every file's text. Until then (a
   * restart: files may have changed while no host ran) and after a failed run (its stages were never
   * saved), a watcher recompile reads every file, keeping a cached scan only where the hash matches.
   */
  checked: Set<string>
  /** The changed files of a failed watcher run, carried into the next run so their buildings are re-labelled. */
  carried: Map<string, string[]>
}

export function createWorldHost(post: (msg: WorldHostResponse) => void, deps: WorldHostDeps = {}): WorldHost {
  const plain = deps.compile
  const compile = async (input: StagedInput, d: CompileDeps): Promise<{ doc: WorldDoc; cache: StageCache | null }> =>
    plain ? { doc: await plain(input, d), cache: null } : compileWorldStaged(input, d)
  const createStore = deps.createStore ?? createWorldStore
  const createAnnotations = deps.createAnnotations ?? createAnnotationStore
  const readFile = deps.readFile ?? ((p: string) => readCapped(p))
  const glob = deps.glob ?? ((root: string, patterns: string[], opts: { signal: AbortSignal }) => globFiles(root, patterns, undefined, opts.signal))
  const now = deps.now ?? Date.now
  // Every source read (the snapshot's, the compile's, labelling's excerpts) waits its turn while someone types, so on
  // a busy machine the compile leaves the keyboard's processes the CPU (TYPEFLAKE). Nobody typing: it goes at once.
  const giveWay = createGiveWay({ now, ...(deps.sleep ? { sleep: deps.sleep } : {}) })
  const sourceRead = deps.readSource ?? deps.readFile ?? ((p: string) => readCapped(p, MAX_SOURCE_READ_BYTES))
  // One gate for every read (FLAKES R1, FR-2): the read's start and its text's hand-back each wait their turn, so a
  // rest's end never lets every held text go at once (each file's scan straight after its read, back to back). The
  // reader is called in the turn the gate lets it go; what it throws outright is passed on as readerFailure, which ends
  // a snapshot as the throw does with no rest (fix round 1 M2), whereas a rejection reads as an absent file. When the
  // read went at once, that failure is thrown in the caller's own turn, as with no gate, so the snapshot stops before
  // its other readers start their next reads (fix round 1 M9); after a rest it rejects, and ends the snapshot the same
  // way. A read of a run (`owner`, its Stop) that the person stopped while it waited reads nothing: it answers null,
  // never starting.
  const gatedRead = (owner?: GiveWayOwner) => (p: string): Promise<string | null> => {
    let outright = null as Error | null
    const started = giveWay.run(() => {
      try {
        return sourceRead(p)
      } catch (e) {
        outright = readerFailure(e)
        return Promise.reject(outright)
      }
    }, owner)
    if (outright) {
      started.catch(() => undefined)
      throw outright
    }
    return started
      .then((text) => giveWay.pass(text, owner))
      .catch((e: unknown) => (e instanceof GiveWayCancelled ? null : Promise.reject(e)))
  }
  const readSource = gatedRead()
  const provisionalMin = deps.provisionalMinFiles ?? PROVISIONAL_MIN_FILES
  const firstMapWait = deps.firstMapWaitMs ?? FIRST_MAP_WAIT_MS
  const withPrescan = (d: CompileDeps, scans: Map<string, StageFile | null> | undefined): CompileDeps =>
    scans ? { ...d, scanned: (f) => scans.get(f) } : d
  /**
   * One run's state (FLAKES R4, FR4-2). Everything a run keeps between its calls lives here, in one object keyed by
   * main's id for the run (`r<id>`), never by folder or project, so two runs of one folder never take each other's
   * scans, percentage or first map (Codex R4 High worldHost.ts:689). A call no id came with (a watcher's, a test's)
   * has a state of its own for that call alone (`a<n>`). A state is made when its run starts and deleted only by
   * closeRun: for main's run, when main says the run is over (endRun, from the client's one finally over it), and for a
   * call alone, in that call's finally.
   */
  interface RunState {
    /** The project the run maps (a clone's: `clone:<hash>`). */
    key: string
    /** Main's id for the run, carried on its progress and its pushes; none for a call alone. */
    run?: number
    /** The highest progress posted while the run goes on, so the pane's percentage only rises (FR3-1). */
    pct?: number
    /** The scans its snapshot made from the text it read, for its compile, which then reads no file again (WP4a). */
    prescan?: Map<string, StageFile | null>
    /** The first map it drew from the listing, served by the pane's get until a world is saved (drawFirst). */
    provisional?: WorldDoc
    /** Its first map being drawn now, which its compile waits for (bounded) before it starts (M4). */
    drawing?: Promise<void>
    /** The clone it is attached to (cloneKey), told 0 when it attaches and 100 when the clone succeeds (FR3-1). */
    clone?: string
    /** Its compile is running. */
    compiling: boolean
    /** Nothing more is drawn for it: its compile saved a world, or it failed or was stopped. */
    over: boolean
    /** Main ended the run while its compile still ran: the compile's end closes it. */
    ended: boolean
  }
  const runs = new Map<string, RunState>()
  let alone = 0
  /** The state of main's run `run` (made by its first call), or a new one for a call with no id. */
  const runFor = (key: string, run?: number): { lane: string; state: RunState } => {
    const lane = run === undefined ? `a${++alone}` : `r${run}`
    let state = runs.get(lane)
    if (!state) {
      state = { key, ...(run !== undefined ? { run } : {}), compiling: false, over: false, ended: false }
      runs.set(lane, state)
    }
    return { lane, state }
  }
  /** A push's run: main's id, so main tells only the page that waits on that run (FR4-1). */
  const runTag = (state?: RunState): { run?: number } => (state?.run !== undefined ? { run: state.run } : {})
  /**
   * The first map the pane is shown for a project: the one a run of it drew, if any is up. It names the run that holds it
   * now, so a pane that heard that run end drops it (FLAKES R10). Only a run with an id holds one: only such a run draws one
   * (onListed), and one is handed only to such a run's compile (dropFirst), so there is no run-less map and no sentinel
   * id. The id is main's (1 and up) or, for a call no page asked for, the client's quiet one (below 0): the two never meet,
   * and the pane compares ids only for equality, so a quiet run's map goes when its end is pushed like any other (FLAKES
   * R11, N-1). A bare host call may have none.
   */
  const firstShown = (key: string): WorldFirstMap | undefined => {
    for (const s of runs.values()) if (s.key === key && s.provisional && s.run !== undefined) return { ...s.provisional, provisional: true, mapRun: s.run }
    return undefined
  }
  /** A run of the project draws, shows or compiles a first map: no second one is drawn (M1). */
  const firstBusy = (key: string): boolean => {
    for (const s of runs.values()) if (s.key === key && (s.drawing || s.provisional || s.compiling)) return true
    return false
  }
  /**
   * The run ended without a world while its first map was up: the map goes, and the pane is told why, so it shows the
   * error and its Try again rather than the first map for good (fix round 1, I2). Only a map this run holds, and never
   * from under another run's compile (FR3-1).
   */
  const dropFirst = (state: RunState, e: unknown): void => {
    const doc = state.provisional
    if (!doc) return
    delete state.provisional
    // Another run of the project compiles from it: the map is left to that compile, which replaces it or drops it. Only a
    // run with an id (main's, or a quiet one) takes it, so the map the pane is shown always names its run (FLAKES R10, R11).
    for (const s of runs.values())
      if (s !== state && s.key === state.key && s.compiling && !s.provisional && s.run !== undefined) {
        s.provisional = doc
        return
      }
    post({ kind: 'updated', projectKey: state.key, error: e instanceof Error ? e.message : String(e), ...runTag(state) })
  }
  /** What a pane on a first map is told when the run that drew it never compiled (fix round 2, m3). */
  const UNFINISHED = 'The map was not finished.'
  /** The one place a run's state is deleted (FR4-2). A first map it drew goes with it, and a pane still on that map is
   *  told (fix round 2, m3). */
  const closeRun = (lane: string): void => {
    const state = runs.get(lane)
    if (!state) return
    runs.delete(lane)
    state.over = true
    dropFirst(state, new Error(UNFINISHED))
  }
  /** Per project: the line a person's stop cuts (cancelCompile), and how many runs hold it. A snapshot or compile takes the
   *  line in place when it is asked for, so a stop reaches it while it waits in the queue too; a stop starts a new line,
   *  so a run asked for after it is not stopped (WP4b F-R6). */
  const stopLines = new Map<string, { users: number; cut: boolean; when: Promise<void>; fire: () => void }>()
  const stopFor = (key: string): Stop => {
    let line = stopLines.get(key)
    if (!line) {
      let fire!: () => void
      const when = new Promise<void>((r) => (fire = r))
      line = { users: 0, cut: false, when, fire }
      stopLines.set(key, line)
    }
    const mine = line
    mine.users++
    return {
      // Its own line's mark, never whether the line is still current: a run over and released is not stopped.
      stopped: () => mine.cut,
      when: mine.when,
      // Each run releases once (the compile's serial finally, the snapshot's finally).
      release: () => {
        mine.users--
        if (mine.users === 0 && stopLines.get(key) === mine) stopLines.delete(key)
      }
    }
  }
  const stoppedError = (): Error => new Error(COMPILE_STOPPED_MESSAGE)
  /** Posts a run's progress: its percentage only rises while the run goes on (FR3-1), and carries main's id for it. A
   *  pass no run owns (a watcher's, a label run's) posts what it reports. */
  const postProgress = (projectKey: string, stage: CompileStage, pct: number, state?: RunState): void => {
    const top = state?.pct
    const shown = top === undefined ? pct : Math.max(top, pct)
    if (state && top !== undefined) state.pct = shown
    post({ kind: 'progress', projectKey, stage, pct: shown, ...runTag(state) })
  }
  const llmTimeoutMs = deps.llmTimeoutMs ?? LLM_TIMEOUT_MS
  const llmQueueTimeoutMs = deps.llmQueueTimeoutMs ?? LLM_QUEUE_TIMEOUT_MS
  const contextTimeoutMs = deps.contextTimeoutMs ?? CONTEXT_WAIT_MS
  const runsTimeoutMs = deps.runsTimeoutMs ?? RUNS_WAIT_MS
  const ciAskMs = deps.ciAskMs ?? CI_ASK_MS
  const clone = deps.cloneRepo ?? cloneRepo

  /** Set by init. `labelling` is read each time a compile starts, so a settings message applies to the next one. */
  let state: HostState | null = null
  const chains = new Map<string, Promise<unknown>>()
  const latest = new Map<string, Latest>()
  const schedulers = new Map<string, ReturnType<typeof createRecompileScheduler>>()
  const llmWaiting = new Map<number, (text: string | null) => void>()
  /** Requests main has not started yet, by id: called when main says it started one. */
  const llmStarting = new Map<number, () => void>()
  /** Worlds main says were removed: their label runs ask nothing more and save nothing (main's labelling-stopped). */
  let removed = new Set<string>()
  let llmSeq = 0
  const contextWaiting = new Map<number, (evidence: Evidence[]) => void>()
  const runsWaiting = new Map<number, (msg: RunsAnswer) => void>()
  /** cloneKey → the running clone and its abort controller: a repeat call joins it, cancel aborts it. */
  const clones = new Map<string, { ctl: AbortController; done: Promise<CloneResult>; run: LoginRun }>()
  // Calls waiting behind a different run, and how many cancels came while any waited, by clone key.
  // Both are dropped when the last waiter of a key is done.
  const queued = new Map<string, number>()
  const cancels = new Map<string, number>()

  /** Runs `fn` after every earlier job for the same project, so saves never interleave. */
  const serial = <T>(key: string, fn: () => Promise<T>): Promise<T> => {
    const next = (chains.get(key) ?? Promise.resolve()).then(fn)
    chains.set(
      key,
      next.catch(() => undefined)
    )
    return next
  }

  // A labelling request waits, first for main to give it a slot (llmGate.ts: other worlds' calls may hold them all),
  // then for its answer. Only the call itself is timed: llmTimeoutMs starts when main says it started, and the
  // label run's own clock starts then too (`started`). A request answered without ever starting (no consent, no
  // agent, cancelled while it waited) is marked started as it is answered, so it counts as reaching no model.
  const askMain =
    (projectKey: string) =>
    (prompt: string, started?: () => void): Promise<string | null> =>
      new Promise((resolve) => {
        const id = ++llmSeq
        let begun = false
        const begin = (): void => {
          if (begun) return
          begun = true
          started?.()
        }
        const finish = (text: string | null): void => {
          clearTimeout(timer)
          llmWaiting.delete(id)
          llmStarting.delete(id)
          begin()
          resolve(text)
        }
        // Main is told, so a request still waiting there leaves its line and never starts a CLI.
        const giveUp = (): void => {
          post({ kind: 'llm-cancel', id })
          finish(null)
        }
        let timer = setTimeout(giveUp, llmQueueTimeoutMs)
        llmStarting.set(id, () => {
          llmStarting.delete(id)
          begin()
          clearTimeout(timer)
          timer = setTimeout(giveUp, llmTimeoutMs)
        })
        llmWaiting.set(id, finish)
        post({ kind: 'llm', id, projectKey, prompt })
      })

  /** Asks main for evidence about a building; no answer in time is no evidence. */
  const askContext =
    (projectKey: string) =>
    (members: string[]): Promise<Evidence[]> =>
      new Promise((resolve) => {
        const id = ++llmSeq
        const timer = setTimeout(() => {
          contextWaiting.delete(id)
          resolve([])
        }, contextTimeoutMs)
        contextWaiting.set(id, (evidence) => {
          clearTimeout(timer)
          contextWaiting.delete(id)
          resolve(evidence)
        })
        post({ kind: 'context', id, projectKey, members })
      })

  /** Asks main about test runs from `source`; null: no answer in time, so the runs are not known (fix round 3, N2). */
  const askRunsMain = (projectKey: string, source: 'transcript' | 'ci'): Promise<RunsAnswer | null> =>
    new Promise((resolve) => {
      const id = ++llmSeq
      const timer = setTimeout(() => {
        runsWaiting.delete(id)
        resolve(null)
      }, runsTimeoutMs)
      runsWaiting.set(id, (msg) => {
        clearTimeout(timer)
        runsWaiting.delete(id)
        resolve(msg)
      })
      post({ kind: 'runs', id, projectKey, source })
    })
  /**
   * main's CI results for a project at a commit (WP4b #26). A compile waits ciAskMs for them, then goes on without
   * them (null: not known, so the status stage keeps what each building showed). The ask goes on: compiles meanwhile
   * share it, its answer is kept per project and commit for CI_MEMO_MS, and when it came after a compile stopped
   * waiting, the stored world is compiled again with it (ciLanded). No answer at all (null) is not kept.
   */
  const ciMemo = new Map<string, { at: number; commit: string; runs: TestRun[] }>()
  const ciAsking = new Map<string, { commit: string; answer: Promise<TestRun[] | null>; late: boolean }>()
  const askCi = (projectKey: string, head: WorldHead) => async (): Promise<TestRun[] | null> => {
    const commit = head.head.toLowerCase()
    const hit = ciMemo.get(projectKey)
    if (hit && hit.commit === commit && now() - hit.at < CI_MEMO_MS) return hit.runs
    let ask = ciAsking.get(projectKey)
    if (!ask || ask.commit !== commit) {
      const judged = askRunsMain(projectKey, 'ci').then((a) => ciOf(a, commit))
      const answer = judged.then((j) => (j === null ? null : j.runs))
      const mine = { commit, answer, late: false }
      ciAsking.set(projectKey, mine)
      void judged.then((j) => {
        // An ask for an older commit, replaced by a newer one meanwhile, is not this project's any more.
        if (ciAsking.get(projectKey) !== mine) return
        ciAsking.delete(projectKey)
        // Kept only when main judged this very commit, and only for what is left of main's own CI_MEMO_MS.
        if (j === null || !j.keep) return
        ciMemo.set(projectKey, { at: now() - j.age, commit, runs: j.runs })
        if (mine.late) ciLanded(projectKey, commit)
      })
      ask = mine
    }
    const waiting = ask
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<'late'>((r) => (timer = setTimeout(() => r('late'), ciAskMs)))
    const got = await Promise.race([waiting.answer, late])
    clearTimeout(timer)
    if (got !== 'late') return got
    waiting.late = true
    return null
  }
  /** Main names the transcript files; this host reads the tail of each, parses it and yields between files. */
  const transcriptCache = new Map<string, { at: number; runs: TestRun[] }>()
  const askTranscripts = (projectKey: string, root: string) => async (): Promise<TestRun[] | null> => {
    const hit = transcriptCache.get(projectKey)
    if (hit && now() - hit.at < TRANSCRIPT_CACHE_MS) return hit.runs
    const answer = await askRunsMain(projectKey, 'transcript')
    // No answer is not kept: the next compile asks again.
    if (answer === null) return null
    const files = cleanTranscriptFiles(answer.files)
    const runs = await readTranscriptRuns(files, root, { now })
    transcriptCache.set(projectKey, { at: now(), runs })
    return runs
  }

  /** A cloned repository is someone else's content: its reads never follow a link out of the clone. */
  const confinedTo = (root: string, read: (p: string) => Promise<string | null>): ((p: string) => Promise<string | null>) => {
    const inside = confinedReader(root, read)
    return (p) => inside(p).catch(() => null)
  }

  /** The project's stage cache, or null (none stored, a store without one, or a wrong shape). */
  const stagesOf = async (st: HostState, key: string): Promise<StageCache | null> => (st.store.loadStages ? st.store.loadStages(key) : null)

  /** The stage cache (and the files to read again) as compile input; nothing at all without a cache. */
  const stagedArg = (cache: StageCache | null, reread?: string[]): Pick<StagedInput, 'cache' | 'reread'> =>
    cache ? { cache, ...(reread ? { reread } : {}) } : {}

  /** Keeps the stage cache for the next compile; best effort (the store never rejects). */
  const keepStages = async (st: HostState, key: string, cache: StageCache | null): Promise<void> => {
    if (cache && st.store.saveStages) await st.store.saveStages(key, cache)
  }

  /** Per project: bumped on every save, so a label follow-up can tell that a newer world landed meanwhile. */
  const generations = new Map<string, number>()
  /** Per project: what the stored world was compiled from, for a follow-up that must compile it again. */
  const compiledFrom = new Map<string, Latest>()
  const bump = (key: string): void => void generations.set(key, (generations.get(key) ?? 0) + 1)

  /** Saves a compiled world and its stage cache, records what it came from, and pushes `updated` (`statusOnly`: the
   *  world changed test status only). */
  const saveCompiled = async (st: HostState, key: string, out: { doc: WorldDoc; cache: StageCache | null }, from: Latest, statusOnly = false, state?: RunState): Promise<void> => {
    await st.store.save(out.doc)
    await keepStages(st, key, out.cache)
    bump(key)
    compiledFrom.set(key, from)
    post({ kind: 'updated', projectKey: key, ...(statusOnly ? { statusOnly: true as const } : {}), ...runTag(state) })
  }

  /** One labelled run in flight. `again` asks for one more after it, for `changed` files (null: every file). */
  interface LabelRun { again: boolean; changed: string[] | null }
  /** Per project: the labelling run in flight; at most one per project at a time (fix wave I1). */
  const labelRuns = new Map<string, LabelRun>()
  interface RunInput { base: WorldDoc; from: Latest; cache: StageCache | null; changed: string[] | undefined; generation: number | undefined }

  /**
   * One labelled pass: the model is asked outside the project's queue, so a file change meanwhile still saves
   * and draws at once; every accepted reply also lands in the label cache. Then, in the queue: labelling
   * turned off meanwhile saves nothing; when no newer world was saved since `base`, the labelled world is
   * saved as it is; when one was, that newer world is compiled again from the label cache (which now holds
   * the replies) for the same files, so the labels merge into it.
   */
  const labelOnce = async (st: HostState, key: string, r: RunInput): Promise<void> => {
    const only = r.changed ? { changed: r.changed } : {}
    // Latched: a pass the removal ever stopped left the batches it then reached blank, cached or not (label.ts).
    let wasStopped = false
    const stopped = (): boolean => {
      if (removed.has(key)) wasStopped = true
      return wasStopped
    }
    const out = await compile(
      { snap: r.from.snap, projectKey: key, head: r.from.head, previous: r.base, ...only, ...stagedArg(r.cache, []), ...planArg(r.from.plan) },
      depsFor(st, key, r.from.snap, r.from.head, askMain(key), stopped)
    )
    await serial(key, async () => {
      if (!st.labelling || removed.has(key)) return
      // A pass that was stopped, then taken back before here (a person opened the world), is not saved as it is: the
      // stored world is compiled again from the label cache, which holds every reply that landed, so no label is lost.
      if (generations.get(key) === r.generation && !wasStopped) return saveCompiled(st, key, out, r.from)
      const now = compiledFrom.get(key) as Latest
      const previous = await st.store.load(key)
      if (!previous) return
      const fromCache = async (): Promise<null> => null
      const again = await compile(
        { snap: now.snap, projectKey: key, head: now.head, previous, ...only, ...stagedArg(await stagesOf(st, key), []), ...planArg(now.plan) },
        depsFor(st, key, now.snap, now.head, fromCache)
      )
      await saveCompiled(st, key, again, now)
    })
  }

  /**
   * Labels with the model after a pass that labelled from the label cache only (film bug 8). One run per
   * project at a time: a trigger while one runs only marks it to run once more after, for the union of the
   * changed files (a full pass when any trigger was one). That run starts from the stored world, so the label
   * cache answers whatever is already labelled and the model is asked only for what is still missing.
   */
  const labelLater = (st: HostState, key: string, base: WorldDoc, from: Latest, cache: StageCache | null, changed?: string[]): void => {
    // Labelling turned off, or the world removed, since the cache-only pass started asks no model.
    if (!st.labelling || removed.has(key)) return
    const running = labelRuns.get(key)
    if (running) {
      running.changed = !running.again ? (changed ?? null) : running.changed && changed ? [...new Set([...running.changed, ...changed])].sort() : null
      running.again = true
      return
    }
    const run: LabelRun = { again: false, changed: null }
    labelRuns.set(key, run)
    const loop = async (): Promise<void> => {
      let next: RunInput | null = { base, from, cache, changed, generation: generations.get(key) }
      while (next) {
        await labelOnce(st, key, next).catch((err: unknown) => console.error('[world host] labelled follow-up failed:', err))
        if (!run.again || !st.labelling || removed.has(key)) break
        const files = run.changed ?? undefined
        run.again = false
        run.changed = null
        next = await serial(key, async () => {
          const stored = await st.store.load(key)
          if (!stored) return null
          return { base: stored, from: compiledFrom.get(key) as Latest, cache: await stagesOf(st, key), changed: files, generation: generations.get(key) }
        })
      }
    }
    // Whatever happens, the project is freed, so a failed run never stops the next trigger from labelling.
    void loop()
      .catch((err: unknown) => console.error('[world host] labelling rerun failed:', err))
      .finally(() => {
        labelRuns.delete(key)
        deps.onLabelRunEnd?.(key)
      })
  }

  /**
   * main's CI results came after the compile of this commit stopped waiting for them (WP4b #26): the stored world is
   * compiled again, in the project's queue, from what it was compiled from, with no file read again (changed and
   * reread empty), so only the status stage changes, and it is saved and pushed. Nothing is compiled for a world never
   * saved or since removed, or one compiled meanwhile for another commit. Labels come from the label cache only.
   */
  const ciLanded = (key: string, commit: string): void => {
    const st = state as HostState
    void serial(key, async () => {
      const from = compiledFrom.get(key)
      if (!from || from.head.head.toLowerCase() !== commit) return
      const previous = await st.store.load(key)
      if (!previous) return
      const fromCache = async (): Promise<null> => null
      const out = await compile(
        { snap: from.snap, projectKey: key, head: from.head, previous, changed: [], ...stagedArg(await stagesOf(st, key), []), ...planArg(from.plan) },
        depsFor(st, key, from.snap, from.head, st.labelling ? fromCache : null)
      )
      // Nothing but the status stage ran again: the pane restyles the parts in place, and a tour or a flight under way
      // goes on (fix round 1, M6). The pane's viewer checks the parts really are the same before it does.
      await saveCompiled(st, key, out, from, true)
    }).catch((err: unknown) => console.warn('[world host] the late CI results could not be added:', err))
  }

  /** `llm` is main's model, the label cache only, or none (labelling off). `stopped`: given to the label run's pass only,
   *  which a removal stops (LabelDeps.stopped, checked before a batch reads its excerpts). A cache-only pass is never
   *  stopped, so a world compiled while removed still takes its labels from the cache. `run`: main's id for the call
   *  that asked for this compile, carried on its progress (FX-1). */
  const depsFor = (st: HostState, projectKey: string, snap: GraphSnapshot, head: WorldHead, llm: LabelDeps['llm'], stopped?: () => boolean, owner?: Stop, state?: RunState): CompileDeps => {
    const root = String(snap.root).replace(/\/+$/, '')
    const cloned = isCloneRoot(st.userDataPath, root)
    const rf = cloned ? confinedTo(root, readFile) : readFile
    // A person's run (`owner`, its Stop) owns its source reads in the give-way gate, which a stop drains (FR-2).
    const gr = owner ? gatedRead(owner) : readSource
    const rs = cloned ? confinedTo(root, gr) : gr
    const label: LabelDeps = {
      llm,
      ...(stopped ? { stopped } : {}),
      ...(st.labelling ? { context: askContext(projectKey) } : {}),
      // Read by each batch, not once per run: a switch of agent or model mid-pass applies to the next batch (N1).
      heldBy: () => st.labeller,
      cache: st.store.labelCache,
      excerpt: async (file, line) => {
        const text = await rs(`${root}/${file}`)
        return text === null ? '' : excerptOf(text, line)
      }
    }
    return {
      readFile: rf,
      readSource: rs,
      glob,
      label,
      now,
      // A cloned repository's own transcripts and CI are not this machine's: no runs from main for it.
      ...(cloned ? {} : { transcriptRuns: askTranscripts(projectKey, root), ciRuns: askCi(projectKey, head) }),
      annotations: () => st.annotations.list(projectKey),
      copyAnnotations: async (renames) => st.annotations.copyRenamed(projectKey, renames),
      onProgress: (stage, pct) => postProgress(projectKey, stage, pct, state)
    }
  }

  /**
   * The first map of a world not compiled yet, from its listing alone (WP4a): every file a part, grouped by its path,
   * named by the code (firstMap: nothing read, no lines, no test runs, no model, no label cache). Kept in memory and
   * pushed as `updated`, so the pane draws it while the files are read; the full compile starts from its positions
   * and replaces it. Nothing is drawn when a world is already stored or the run ended first. A failure here leaves
   * only the full compile.
   */
  const drawFirst = (st: HostState, state: RunState, lane: string, paths: GraphSnapshot, head: WorldHead): void => {
    const key = state.key
    const drawn = (async (): Promise<void> => {
      try {
        if (await st.store.load(key)) return
        const doc = firstMap(paths, key, head, now())
        // The run ended first (its compile saved a world, it failed or stopped, or main closed it): nothing to draw.
        if (state.over || runs.get(lane) !== state) return
        state.provisional = doc
        post({ kind: 'updated', projectKey: key, ...runTag(state) })
      } catch (e) {
        console.warn('[world] first map from the listing failed:', e)
      } finally {
        delete state.drawing
      }
    })()
    state.drawing = drawn
  }

  const schedulerFor = (st: HostState, key: string): ReturnType<typeof createRecompileScheduler> => {
    let s = schedulers.get(key)
    if (!s) {
      s = createRecompileScheduler(
        (notified) =>
          serial(key, async () => {
            // A watcher never makes the first world: no stored world, nothing to refresh.
            const previous = await st.store.load(key)
            if (!previous) return
            const cur = latest.get(key) as Latest
            const changed = [...new Set([...(st.carried.get(key) ?? []), ...notified])].sort()
            st.carried.set(key, changed)
            // Once this lifetime has checked the cache, only the changed files are read again and the rest of
            // the scan comes from it; before that, every file is read and hash-checked.
            const cache = await stagesOf(st, key)
            const reread = st.checked.has(key) ? undefined : [...cur.snap.files]
            const input = { snap: cur.snap, projectKey: key, head: cur.head, previous, changed, ...stagedArg(cache, reread), ...planArg(cur.plan) }
            st.checked.delete(key)
            // Labelling on: this pass labels from the label cache only, so the change is saved and drawn
            // at once; when anything missed, the model labels it afterwards, outside this queue.
            const labelled = st.labelling
            let missed = false
            const cacheOnly = async (): Promise<null> => {
              missed = true
              return null
            }
            // It takes no run's scans: those are that run's, and a file edited since would be scanned from its old text
            // (fix round 1, M6). A snapshot made for it alone kept none (FR4-2).
            const out = await compile(input, depsFor(st, key, cur.snap, cur.head, labelled ? cacheOnly : null))
            const from = { snap: cur.snap, head: cur.head, ...planArg(cur.plan) }
            await saveCompiled(st, key, out, from)
            st.checked.add(key)
            st.carried.delete(key)
            if (missed) labelLater(st, key, out.doc, from, out.cache, changed)
          }),
        deps.debounceMs ?? WATCH_RECOMPILE_MS
      )
      schedulers.set(key, s)
    }
    return s
  }

  type Handler = (...args: never[]) => Promise<unknown>
  const handlers = (st: HostState): Record<string, Handler> => ({
    compile: (projectKey: unknown, snap: GraphSnapshot, head: WorldHead, opts?: { relayout?: boolean; plan?: unknown; run?: unknown }) => {
      const key = needKey(projectKey)
      const run = runOf(opts?.run)
      const plan = planArg(opts?.plan)
      // Labelling on: the model's questions can outlast the RPC's timeout while the user sees nothing. So
      // this pass labels from the label cache only (a miss keeps the code-derived label and asks no model);
      // it is saved, pushed and returned at once. When anything missed, labelLater asks the model outside
      // the queue, building on the world just saved so its positions carry, then saves and pushes again.
      const labelled = st.labelling
      let missed = false
      const cacheOnly = async (): Promise<null> => {
        missed = true
        return null
      }
      const stop = stopFor(key)
      return serial(key, async () => {
        // Stopped while it waited in the queue: it starts nothing.
        if (stop.stopped()) throw stoppedError()
        // Its run's state: the scans its snapshot made, if it made them, and then its progress only rises from where the
        // snapshot got to; otherwise the run starts from 0. Another run's scans are never taken (FR4-2).
        const { lane, state } = runFor(key, run)
        const scans = state.prescan
        delete state.prescan
        state.pct = scans ? state.pct ?? 0 : 0
        state.compiling = true
        try {
          // A first map still being drawn (this run's, or else another run's of the project) is waited for (bounded), so
          // this run starts from where its parts are drawn.
          // The wait is inside this project's queue on purpose: whatever is queued behind the compile (another
          // compile, a watcher's run, an annotation) waits with it, up to firstMapWait (FIRST_MAP_WAIT_MS, 10 s), so
          // the project's calls keep their order. Only this project's queue waits; other projects' runs go on (fix
          // round 2, m4).
          let pending = state.drawing
          for (const s of runs.values()) if (!pending && s.key === key) pending = s.drawing
          if (pending) {
            let timer: ReturnType<typeof setTimeout> | undefined
            await Promise.race([pending, new Promise<void>((r) => (timer = setTimeout(r, firstMapWait)))])
            clearTimeout(timer)
          }
          // A re-layout is a compile whose previous world has no positions (so it lays out afresh with
          // the same seed) and the next layout round (so the window knows the parts moved on purpose);
          // everything else compile carries from previous still carries.
          const stored = await st.store.load(key)
          const previous =
            stored && opts?.relayout === true
              ? { ...stored, layout: { seed: stored.layout.seed, positions: {}, round: (stored.layout.round ?? 0) + 1 } }
              : stored
          // A first map drawn from the listing: the full world starts from where its parts were drawn.
          const drawn = previous === null ? (state.provisional ?? firstShown(key))?.layout : undefined
          // With a stored stage cache every file is read but only one whose text changed is scanned again; a file the
          // snapshot just read is scanned from that text, never read twice.
          const cache = await stagesOf(st, key)
          st.checked.delete(key)
          const input = { snap, projectKey: key, head, previous, ...stagedArg(cache), ...plan, ...(drawn ? { layoutFrom: drawn } : {}) }
          const out = await compile(input, stoppable(withPrescan(depsFor(st, key, snap, head, labelled ? cacheOnly : null, undefined, stop, state), scans), stop))
          // Stopped while it ran: what it built from the reads it got is never saved.
          if (stop.stopped()) throw stoppedError()
          // The run's own progress is over: a label run after it reports from its own start.
          delete state.pct
          state.over = true
          await saveCompiled(st, key, out, { snap, head, ...plan }, false, state)
          // Saved and pushed: every first map of the project has been replaced, and none is drawn for it any more.
          for (const s of runs.values())
            if (s.key === key) {
              delete s.provisional
              s.over = true
            }
          // Every file was read and checked, and the stages saved: watcher runs may trust them now.
          st.checked.add(key)
          if (missed) labelLater(st, key, out.doc, { snap, head, ...plan }, out.cache)
          return out.doc
        } catch (e) {
          // A stopped run says it stopped, whatever its cut reads made of it.
          const why = stop.stopped() ? stoppedError() : e
          state.over = true
          dropFirst(state, why)
          throw why
        } finally {
          state.compiling = false
          delete state.pct
          // A call alone ends with it; main's run ends when main says so, or now if main said so while it ran.
          if (run === undefined || state.ended) closeRun(lane)
        }
      }).finally(stop.release)
    },
    /** Stops the person's mapping of this project that is under way (WP4b F-R6): its snapshot's reads and the compiles
     *  asked for before this, waiting or running. They answer COMPILE_STOPPED_MESSAGE and save nothing. True when one ran. */
    cancelCompile: async (projectKey: unknown) => {
      const key = needKey(projectKey)
      // A run stopped between its snapshot and its compile (nothing of it runs, so no line holds it) drew its first map
      // and has no compile to drop it: it goes now, and the panes on it are told (Codex R4 Medium worldHost.ts:1136).
      // Main ends the run itself (endRun).
      let dropped = false
      for (const s of runs.values())
        if (s.key === key && !s.compiling) {
          s.over = true
          dropped ||= s.provisional !== undefined
          dropFirst(s, stoppedError())
        }
      const line = stopLines.get(key)
      if (!line) return dropped
      stopLines.delete(key)
      line.cut = true
      line.fire()
      // Its reads still waiting their turn settle now, and none of them starts (FLAKES R1, FR-2).
      giveWay.drain()
      return true
    },
    /** Main's run is over (FR4-2): the client's one finally over a run (success, a throw, a stop, or a cancel between
     *  its snapshot and its compile) says so, and its state goes. One whose compile still runs goes when that ends. */
    endRun: async (run: unknown) => {
      const lane = `r${runOf(run) ?? ''}`
      const state = runs.get(lane)
      if (!state) return false
      if (state.compiling) state.ended = true
      else closeRun(lane)
      return true
    },
    // The stored world; before the first one is saved, and only for the pane (`provisional`), the first map drawn
    // from the listing (drawFirst), if any. Export and Ask never see a first map (fix round 1, I1).
    get: async (projectKey: unknown, opts?: { provisional?: unknown }) => {
      const key = needKey(projectKey)
      const stored = await st.store.load(key)
      if (stored) return stored
      if (opts?.provisional !== true) return null
      // A first map whose run ended with no compile went with its run (closeRun), and the panes on it were told.
      return firstShown(key) ?? null
    },
    // A person's confirmation: stored apart from the world (a recompile keeps it) and merged into the saved
    // doc, which is returned so the pane shows it at once. Works on design worlds as well (their files sit in
    // the same store).
    annotate: (projectKey: unknown, itemId: unknown, claim: unknown) => {
      const key = needKey(projectKey)
      return serial(key, async () => {
        const doc = await st.store.load(key)
        if (!doc || !isStr(itemId) || !hasPart(doc, itemId)) throw new Error(NO_PART)
        // A newer version's world is shown, not changed: an add would rewrite its notes file in this version's shape.
        if (doc.savedByNewer) throw new WorldSavedByNewerError()
        await st.annotations.add(key, itemId, claim as Claim)
        // A new generation, so a pane holding the old one reloads (it skips a doc whose generatedAt it already shows).
        const merged = { ...mergeAnnotations(doc, await st.annotations.list(key)), generatedAt: Math.max(now(), doc.generatedAt + 1) }
        await st.store.save(merged)
        bump(key)
        return merged
      })
    },
    notifyChanged: async (projectKey: unknown, snap: GraphSnapshot, head: WorldHead, files: unknown, plan?: unknown) => {
      const key = needKey(projectKey)
      latest.set(key, { snap, head, ...planArg(plan) })
      schedulerFor(st, key).notify(Array.isArray(files) ? files.filter(isStr) : [])
      return true
    },
    read: async (projectKey: unknown, query: WorldQuery) => filterWorld(await st.store.load(needKey(projectKey)), query),
    cloneSource: async (url: unknown, ref?: unknown, access?: unknown, run?: unknown): Promise<CloneSourceResult> => {
      const asked = accessRun(access)
      if ('error' in asked) return { ok: false, error: asked.error }
      // Its run's state carries its attachment to the clone (FR4-2), from this call's start to its end.
      const own = runFor(`clone:${cloneKey(isStr(url) ? url : '', refOf(ref))}`, runOf(run))
      try {
        const res = await runClone(st, url, ref, asked.run, own.state)
        return res.ok ? { ok: true, root: res.root } : res
      } finally {
        closeRun(own.lane)
      }
    },
    // Brings a repository Lumopolis already opened up to date. With no access it runs the way the entry
    // was opened: no login, or this computer's login without a prompt. A token entry runs only with a token
    // access: anything else (none, machine, an unknown shape) is refused here before git runs.
    updateSource: async (url: unknown, ref?: unknown, login?: unknown, access?: unknown): Promise<UpdateSourceResult> => {
      if (login === 'token' && !isTokenAccess(access)) throw new Error('token update needs a token')
      const asked = access === undefined ? { run: backgroundRun(login) } : accessRun(access)
      if ('error' in asked) return { ok: false, error: asked.error }
      const res = await runClone(st, url, ref, asked.run, null)
      return res.ok ? { ok: true, changed: res.changed } : res
    },
    // The structure of a folder main has not indexed yet, read and parsed here rather than on main's
    // thread. A clone's reads never follow a link out of it.
    // Each text read is scanned for the compile that follows (its run state's prescan), so it reads no file again. For
    // a compile in flight (`opts.projectKey`, with its commit) the reads report progress, and for main's run (`opts.run`)
    // a big listing is drawn as a first map before they finish (drawFirst).
    snapshotFromFiles: async (root: unknown, opts?: { projectKey?: unknown; head?: unknown; run?: unknown }) => {
      if (!isStr(root) || root === '') throw new Error('worldHost: root required')
      const early = opts && isStr(opts.projectKey) && opts.projectKey !== '' ? opts.projectKey : null
      const run = runOf(opts?.run)
      const head = isHead(opts?.head) ? opts.head : { head: '', dirty: false }
      const scans = new Map<string, StageFile | null>()
      // The reads' progress, with a beat while a read is stuck (fix round 4, M1): for a person's run only. Its timer
      // starts inside the try, so the finally stops it whatever throws first (minor sweep, R4-2).
      let reads: ReturnType<typeof readProgress> | null = null
      // A person's run can be stopped (WP4b F-R6): it answers at once, and no file is read after.
      const stop = early !== null ? stopFor(early) : null
      // The snapshot's reads are its own in the give-way gate (FLAKES R1, FR-2): a stop drains those still waiting. A
      // snapshot ends one way (FLAKES R2, FX-2): success, a reader's throw (rest or none) and a stop all end it in the
      // finally below, which drains its reads still waiting before its result goes, so no read of an ended snapshot
      // ever starts.
      let ended = false
      const gated = gatedRead({ stopped: () => ended || (stop?.stopped() ?? false) })
      const read = isCloneRoot(st.userDataPath, root) ? confinedTo(root, gated) : gated
      // Its run's state (FR4-2): a snapshot of a run already going keeps its percentage, a second one never takes it back
      // (M1); another run of the project, compiling or not, starts its own at 0 (FR3-1). One with no id is this call's.
      const own = early !== null ? runFor(early, run) : null
      if (own) {
        own.state.pct = own.state.pct ?? 0
        postProgress(own.state.key, 'structure', 0, own.state)
      }
      try {
        if (own) reads = readProgress((pct) => postProgress(own.state.key, 'boundaries', pct, own.state), 0)
        const beat = reads
        const work = snapshotFromFiles(root, {
          read: stop ? (p: string) => cutBy(stop, () => read(p), null) : read,
          ...(deps.listFiles ? { listFiles: deps.listFiles } : {}),
          onText: (rel, text) => void scans.set(rel, scanFile(rel, text)),
          ...(own && stop && beat
            ? {
                onListed: (paths: GraphSnapshot) => {
                  // One first map per project: none while one is drawn, shown or a compile of it runs (M1), or once it
                  // stopped. Only main's run draws one: a call alone has no compile to come for it (FR4-2).
                  if (run === undefined || stop.stopped() || paths.files.length < provisionalMin || firstBusy(own.state.key)) return
                  drawFirst(st, own.state, own.lane, paths, head)
                },
                onRead: (...a: Parameters<typeof beat.read>) => (stop.stopped() ? undefined : beat.read(...a))
              }
            : {})
        })
        const snap = await (stop ? Promise.race([work, stop.when.then((): never => { throw stoppedError() })]) : work)
        // Kept in its run's state for the compile that follows, which takes them (FR4-2). Main's run alone comes back.
        if (own && run !== undefined) own.state.prescan = scans
        return snap
      } catch (e) {
        // Its run draws nothing more unless its compile runs; a first map it drew goes, never from under its compile.
        if (own && !own.state.compiling) {
          own.state.over = true
          dropFirst(own.state, e)
        }
        throw e
      } finally {
        ended = true
        giveWay.drain()
        reads?.stop()
        stop?.release()
        // A call alone ends here; main's run ends when main says so (endRun).
        if (own && run === undefined) closeRun(own.lane)
      }
    },
    // Cancels the running clone or update and every call waiting behind it (a waiting one never starts git).
    cancelClone: async (url: unknown, ref?: unknown) => {
      const hash = cloneKey(isStr(url) ? url : '', refOf(ref))
      const waiting = queued.has(hash)
      if (waiting) cancels.set(hash, (cancels.get(hash) ?? 0) + 1)
      const running = clones.get(hash)
      running?.ctl.abort()
      return running !== undefined || waiting
    }
  })

  /**
   * A token run needs the askpass Termpolis ships to exist: without it git would ask a terminal nobody
   * sees, so the run is refused before git starts and one plain line (never the value) is logged. It is
   * checked inside the registered run, so a cancel that lands while it is looked for still finds the run.
   */
  const askpassReady = async (st: HostState, run: LoginRun): Promise<boolean> => {
    if (run.mode !== 'token') return true
    const p = deps.cloneDeps?.askpassPath ?? st.askpassPath
    const there = p ? await fsp.stat(p).then((s) => s.isFile(), () => false) : false
    if (!there) console.warn('[world host] a token run was refused: the askpass Termpolis ships was not found')
    return there
  }

  /**
   * One clone or update of a url and branch at a time. A repeat call joins the running one only when it
   * asks for the same run (an open joining a silent run turns its progress on); a different run waits for
   * the running one to settle, then starts its own, unless cancelClone came meanwhile or the wait alone
   * used up a run's whole time (then it answers that copy and git never sees it).
   *
   * `since` is when the caller first asked and `cancelsAtQueue` the cancel count when it first queued; a call
   * that waits behind one run and then another keeps both, so every wait counts against one CLONE_TIMEOUT_MS
   * and a cancel during any of its waits still stops it.
   */
  /** Another call of the same run (none: a call no id came with) is already told of this clone, so this one says nothing. */
  const told = (progress: NonNullable<CloneProgress>, hash: string): boolean => {
    for (const w of runs.values()) if (w !== progress && w.clone === hash && w.run === progress.run) return true
    return false
  }
  const runClone = (
    st: HostState,
    url: unknown,
    ref: unknown,
    run: LoginRun,
    progress: CloneProgress,
    since: number = now(),
    cancelsAtQueue?: number
  ): Promise<CloneResult> => {
    const u = isStr(url) ? url : ''
    const r = refOf(ref)
    const hash = cloneKey(u, r)
    const projectKey = `clone:${hash}`
    // What is left of this caller's time: nothing left means no git, and no more waiting, for a caller whose
    // client may already have given up.
    const left = CLONE_TIMEOUT_MS - (now() - since)
    if (left <= 0) return Promise.resolve({ ok: false, error: TIMEOUT_MESSAGE })
    const running = clones.get(hash)
    if (running) {
      if (!sameRun(running.run, run)) {
        const snapshot = cancelsAtQueue ?? cancels.get(hash) ?? 0
        queued.set(hash, (queued.get(hash) ?? 0) + 1)
        return running.done
          .catch(() => undefined)
          .then((): Promise<CloneResult> => {
            const cancelled = (cancels.get(hash) ?? 0) !== snapshot
            // Queue again (or start) before this wait is let go, so the cancel count this call holds a snapshot
            // of is not cleared between its two waits.
            const next: Promise<CloneResult> = cancelled
              ? Promise.resolve({ ok: false, error: CANCELLED_MESSAGE })
              : runClone(st, url, ref, run, progress, since, snapshot)
            const waiting = (queued.get(hash) as number) - 1
            if (waiting > 0) queued.set(hash, waiting)
            else {
              queued.delete(hash)
              cancels.delete(hash)
            }
            return next
          })
      }
      // Each call joining with progress is told under its own id, from its 0 to the clone's 100 (FR3-1, Opus L3, Codex
      // R3 M): main's pacer shows each id only to its own caller, so one caller's id never stands for another's. Its run
      // state carries the attachment (FR4-2), so the same run joining again is told nothing twice.
      if (progress && progress.clone !== hash && !told(progress, hash)) {
        progress.clone = hash
        post(cloneProgress(projectKey, 0, progress))
      }
      return running.done
    }
    const ctl = new AbortController()
    if (progress) {
      progress.clone = hash
      post(cloneProgress(projectKey, 0, progress))
    }
    const entry = { ctl, run } as { ctl: AbortController; done: Promise<CloneResult>; run: LoginRun }
    // The askpass check runs inside the registered entry: a cancel during it aborts ctl, and the run answers
    // Cancelled, whether the askpass was found (the clone stops before it looks for git) or not.
    const done = askpassReady(st, run)
      .then(
        (ready): Promise<CloneResult> =>
          ready
            ? clone(
                u,
                r,
                {
                  execFile: nodeExecFile,
                  gitBin: resolveGitBin,
                  baseDir: st.userDataPath,
                  dirSize: dirSizeOf,
                  rm: removeDir,
                  isWindows: process.platform === 'win32',
                  ...(st.askpassPath ? { askpassPath: st.askpassPath } : {}),
                  ...deps.cloneDeps,
                  timeoutMs: left,
                  signal: ctl.signal
                },
                run
              )
            : Promise.resolve({ ok: false, error: ctl.signal.aborted ? CANCELLED_MESSAGE : TOKEN_REJECTED_MESSAGE })
      )
      .then((res) => {
        if (res.ok) for (const w of runs.values()) if (w.clone === hash) post(cloneProgress(projectKey, 100, w))
        return res
      })
      .finally(() => clones.delete(hash))
    entry.done = done
    clones.set(hash, entry)
    return done
  }

  const fail = (id: number, message: string): void => post({ kind: 'result', id, ok: false, error: { name: 'Error', message } })

  return {
    openRuns: () => runs.size,
    async handle(msg) {
      if (!msg || typeof msg !== 'object') return
      if (msg.kind === 'init') {
        try {
          if (!isStr(msg.userDataPath) || msg.userDataPath === '') throw new Error('worldHost: userDataPath required')
          for (const s of schedulers.values()) s.dispose()
          schedulers.clear()
          const annotations = createAnnotations(msg.userDataPath)
          state = {
            store: withAnnotations(createStore(msg.userDataPath), annotations),
            annotations,
            userDataPath: msg.userDataPath,
            labelling: msg.labelling !== false,
            ...labellerIn(msg),
            ...(isStr(msg.askpassPath) && msg.askpassPath !== '' ? { askpassPath: msg.askpassPath } : {}),
            checked: new Set(),
            carried: new Map()
          }
          post({ kind: 'ready', pid: process.pid })
        } catch (err) {
          post({ kind: 'init-error', error: outwardError(err) })
        }
        return
      }
      if (msg.kind === 'typing') {
        giveWay.typed()
        return
      }
      if (msg.kind === 'labelling-stopped') {
        removed = new Set(Array.isArray(msg.keys) ? msg.keys.filter(isStr) : [])
        return
      }
      if (msg.kind === 'settings') {
        // Before init there is nothing to switch: init carries the setting itself.
        if (state) {
          state.labelling = msg.labelling !== false
          const { labeller } = labellerIn(msg)
          state.labeller = labeller
        }
        return
      }
      if (msg.kind === 'context-result') {
        contextWaiting.get(msg.id)?.(cleanEvidence(msg.evidence))
        return
      }
      if (msg.kind === 'runs-result') {
        runsWaiting.get(msg.id)?.({ runs: msg.runs, files: msg.files, head: msg.head, age: msg.age })
        return
      }
      if (msg.kind === 'llm-result') {
        llmWaiting.get(msg.id)?.(isStr(msg.text) ? msg.text : null)
        return
      }
      if (msg.kind === 'llm-started') {
        llmStarting.get(msg.id)?.()
        return
      }
      if (msg.kind !== 'call') return
      if (!state) return fail(msg.id, `worldHost: not initialised (fn "${String(msg.fn)}")`)
      const table = handlers(state)
      const handler = Object.hasOwn(table, msg.fn) ? table[msg.fn] : undefined
      if (!handler) return fail(msg.id, `worldHost: unknown fn "${String(msg.fn)}"`)
      try {
        const args = Array.isArray(msg.args) ? msg.args : []
        const result = await (handler as (...a: unknown[]) => Promise<unknown>)(...args)
        post({ kind: 'result', id: msg.id, ok: true, result })
      } catch (err) {
        post({ kind: 'result', id: msg.id, ok: false, error: outwardError(err) })
      }
    }
  }
}

// ── Child-process bootstrap ──────────────────────────────────────────────────────────────────────
// GOTCHA (asymmetric): in the CHILD the listener gets an Electron MessageEvent and the payload is
// `e.data`; in the PARENT, `child.on('message', m => …)` gets the payload directly.

export interface ParentPortLike {
  on(channel: 'message', cb: (e: { data: WorldHostRequest } | undefined) => void): void
  postMessage(msg: WorldHostResponse): void
  start?: () => void
}

/** What the forked child does first: lower its own priority, exit on a stray rejection, serve the port. */
export function startWorldHost(port: ParentPortLike, deps?: WorldHostDeps): WorldHost {
  // Its OWN priority only (never another process's). Kill switch TERMPOLIS_NO_HOST_PRIORITY=1 or a list naming `world`.
  lowerHostPriority({ host: 'world' })
  // Electron 37+ only warns on an unhandled rejection in a utility process; a child in an unknown
  // state should go away, and the client starts a fresh one on the next call.
  process.on('unhandledRejection', (reason) => {
    console.error('[world host] unhandled rejection:', reason)
    process.exit(1)
  })
  const host = createWorldHost((m) => port.postMessage(m), deps)
  port.on('message', (e) => void host.handle(e?.data))
  port.start?.()
  return host
}

// `process.parentPort` exists only inside a forked utilityProcess, so importing this module from
// main or from the unit suite starts nothing.
const parentPort = (process as NodeJS.Process & { parentPort?: ParentPortLike }).parentPort
if (parentPort) startWorldHost(parentPort)
