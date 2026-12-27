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
import { createHostLane, LANE_LINGER_MS, type HostLane } from '../hostLane'
import { lowerHostPriority, setLanePriority } from '../hostPriority'
import { cardText } from './cardText'
import { COMPILE_STOPPED_MESSAGE, type Claim, type Evidence, type Proposal, type WorldDoc, type WorldQuery, type WorldReadResult } from '../../shared/world/types'
import { addClaim, annotationClient, cleanClaim, hasPart, mergeAnnotations, NO_PART, withAnnotations, type AnnotationAnswer, type AnnotationIntent, type AnnotationList, type AnnotationStore } from './annotations'
import { compileWorld, compileWorldStaged, createRecompileScheduler, firstMap, readProgress, scanFile, type CompileDeps, type CompileStage, type StagedInput } from './compile'
import { gitRenamedSince, snapshotFromFiles, type FileListing } from './fileSnapshot'
import type { StageCache, StageFile } from './stageCache'
import { BUILDING_FILES_MAX } from './group'
import { refineSteps as solveSteps, type CapInput, type CapMove } from './refine'
import { RUNS_WAIT_MS, type TestRun } from './testStatus'
import { cleanTranscriptFiles, readTranscriptRuns, TRANSCRIPT_CACHE_MS } from './transcriptRuns'
import { MAX_DETECT_FILE_CHARS } from './detectors'
import { SOURCE_TOO_LARGE } from './readCap'
import { FORBIDDEN_FOLDER, confinedReader, isClonedAlias, isCloneRoot } from './folderSafety'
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
import { createWorldStore, WORLD_READ_FAILED, WORLD_SAVE_FAILED, WorldReadError, WorldSavedByNewerError, worldFileName, type WorldStore } from './worldStore'
import { retryLocked, sleepMs } from './storeFiles'
import { createTypingGate, type TypingGate } from './typingGate'
import { redactKeepingLines } from '../secretScan'
import { isNewerWorld, migrateWorld, validateWorld } from '../../shared/world/validate'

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
/** DSN R6 (D6-1a): main's answer to an `annotations` intent, once its one queue made the write (or found it could not). */
export interface WorldAnnotationsResultMsg {
  kind: 'annotations-result'
  id: number
  answer: AnnotationAnswer
}
/**
 * OF-24: keys are arriving in a terminal (main sends at most one per TYPING_PULSE_MS, typingGate.ts, and never says what
 * was typed). The host's loops rest between short slices while they come. Nothing is answered.
 */
export interface WorldTypingMsg { kind: 'typing' }
export type WorldHostRequest =
  | WorldTypingMsg
  | WorldAnnotationsResultMsg
  | WorldInitMsg
  | WorldCallMsg
  | WorldLlmResultMsg
  | WorldLlmStartedMsg
  | WorldContextResultMsg
  | WorldRunsResultMsg
  | WorldSettingsMsg
  | WorldLabellingStoppedMsg

export interface WorldReadyMsg { kind: 'ready'; pid: number }
export interface WorldInitErrorMsg { kind: 'init-error'; error: SerializedError }
export interface WorldOkMsg { kind: 'result'; id: number; ok: true; result: unknown }
export interface WorldErrMsg { kind: 'result'; id: number; ok: false; error: SerializedError }
export interface WorldProgressMsg { kind: 'progress'; projectKey: string; stage: string; pct: number }
/** A world was saved (or, with `error`, the run that drew a first map ended without one: the pane drops that map and
 *  shows the error, fix round 1 I2). */
export interface WorldUpdatedMsg {
  kind: 'updated'; projectKey: string; error?: string
  /** Only test status changed (the late CI recompile, WP4b fix round 1, M6): the pane restyles the parts in place. */
  statusOnly?: true
  /**
   * The building-cap post-pass (ls11) regrouped the same structure: a few files moved between buildings. The pane loads
   * it in place, held like any newer world while an answer, a tour or speech runs, and never moves the camera.
   */
  regrouped?: true
  /** DSN R12 (Opus R12 nit 1): words for the pane's status line (a save refused to keep a world's notes from before:
   *  NOTES_NOT_MOVED_MESSAGE); the map shown stays as it is. */
  notice?: string
}
export interface WorldLlmMsg { kind: 'llm'; id: number; projectKey: string; prompt: string }
/** The host stopped waiting for a labelling request (its limit passed): main drops it, and never starts it if it still waits. */
export interface WorldLlmCancelMsg { kind: 'llm-cancel'; id: number }
/** The host asks main for commit, docs and memory evidence about a building's files. */
export interface WorldContextMsg { kind: 'context'; id: number; projectKey: string; members: string[] }
/** The host asks main for test runs: the agent transcripts' (`transcript`) or the newest CI conclusion's (`ci`). */
export interface WorldRunsMsg { kind: 'runs'; id: number; projectKey: string; source: 'transcript' | 'ci' }
/** DSN R6 (D6-1a): the host asks main to make a write on a project world's notes; main is their only writer. */
export interface WorldAnnotationsMsg { kind: 'annotations'; id: number; intent: AnnotationIntent }
export type WorldHostResponse =
  | WorldAnnotationsMsg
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
 * Reads a UTF-8 file, or null when it is missing, not a file, or unreadable. Files bigger than `max` return the supplied size marker or null.
 * A bounded read: one buffer of the file's size + 1 bytes, never more, so a file that grows past what
 * stat said (one being written) reads as absent instead of being read without limit.
 */
export async function readCapped<T = never>(
  p: string,
  max = MAX_READ_BYTES,
  open: (p: string) => Promise<ReadHandle> = openForRead,
  oversized?: T
): Promise<string | null | T> {
  let handle: ReadHandle
  try {
    handle = await open(p)
  } catch {
    return null
  }
  try {
    const st = await handle.stat()
    if (!st.isFile()) return null
    if (st.size > max) return oversized ?? null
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

/** About EXCERPT_LINES lines of `text` around 1-based `line`, or from the top without one. The whole
 *  text is redacted first (lines kept): a window cut first would hand out a key's body whose BEGIN
 *  line is above it, which no rule matches any more (privacy audit B1). */
export function excerptOf(text: string, line?: number): string {
  const lines = redactKeepingLines(text).split(/\r?\n/)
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
  /** The annotation store for a userData folder (default: annotations.ts's, its writes asked of main: DSN R6, D6-1a). */
  createAnnotations?: (dir: string) => AnnotationStore
  /** Reads test reports (default: readCapped up to MAX_READ_BYTES); also source when `readSource` is absent. */
  readFile?: (p: string) => Promise<string | null>
  /** Reads source for the boundary scan and labelling excerpts (default: readCapped up to MAX_SOURCE_READ_BYTES). */
  readSource?: (p: string) => Promise<string | null>
  /** Reads a design's file for its version (default: fs readFile as utf8); retried while another program holds it. */
  readWorldText?: (file: string) => Promise<string>
  glob?: CompileDeps['glob']
  now?: () => number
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
  /** Holds the process at normal priority while a call from main is unanswered (startWorldHost). */
  lane?: HostLane
  /** The staged compile (default compileWorldStaged); tests hand one that returns a chosen stage cache. Unused with `compile`. */
  compileStaged?: typeof compileWorldStaged
  /** The building-cap post-pass solver (default refine.ts refineSteps). */
  refineSteps?: typeof solveSteps
  /** What the post-pass awaits between slices (default: one setImmediate turn, never a timer). */
  yieldSlice?: () => Promise<void>
  /** e2e only (see testHostDeps): awaited once before a post-pass's first slice. */
  refineDelay?: () => Promise<void>
  /** OF-24: the gate main's typing pulses feed (default: createTypingGate()). */
  typingGate?: TypingGate
  /** e2e only (see testHostDeps): told when a call arrives ('in', with its fn) and when its result is posted ('out'). */
  hostTrace?: (ev: 'in' | 'out', id: number, fn?: string) => void
}

/**
 * A listing of at least this many files gets a first map drawn from it (paths only, no lines yet) while the files are
 * read: below it, the whole compile is quick enough that a second drawing would only flicker.
 */
export const PROVISIONAL_MIN_FILES = 2000
/** How long the scans made from a snapshot's reads stay usable by the compile that follows it. */
export const PRESCAN_TTL_MS = 120_000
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
  const { readSource, transcriptRuns, ciRuns, copyAnnotations, onProgress, renamedSince } = d
  return {
    ...d,
    readFile: (p) => cutBy(stop, () => d.readFile(p), null),
    ...(readSource ? { readSource: (p: string) => cutBy(stop, () => readSource(p), null) } : {}),
    glob: (root, patterns, o) => cutBy(stop, () => d.glob(root, patterns, o), []),
    ...(transcriptRuns ? { transcriptRuns: () => cutBy(stop, transcriptRuns, null) } : {}),
    ...(ciRuns ? { ciRuns: () => cutBy(stop, ciRuns, null) } : {}),
    // The git run ends with the stop (its signal kills the process tree), not only the wait for it.
    ...(renamedSince
      ? {
          renamedSince: (head: string) => {
            const run = new AbortController()
            void stop.when.then(() => run.abort())
            return cutBy(stop, () => renamedSince(head, run.signal), null)
          }
        }
      : {}),
    ...(copyAnnotations ? { copyAnnotations: async (renames: Record<string, string>) => (stop.stopped() ? undefined : copyAnnotations(renames)) } : {}),
    ...(onProgress ? { onProgress: (stage: CompileStage, pct: number) => (stop.stopped() ? undefined : onProgress(stage, pct)) } : {})
  }
}
/** The most folders whose snapshot scans are kept at once (each is taken by the compile that follows it). */
const MAX_PRESCANS = 4
/** How long a compile waits for its first map still being drawn before it starts without it (M4). */
export const FIRST_MAP_WAIT_MS = 10_000

/** A call unanswered this long is said once in the log, with what it was last seen doing: a slow one is only told apart from a
 *  hung one while it goes on, and a stage's own line (compile.ts, logSlow) comes only when the compile ends. */
export const CALL_SLOW_MS = 20_000
/**
 * The building-cap post-pass's whole step budget for one world (ls11 design section 3): the same residual as 1M or 2M on
 * the measured draws at half the time of 1M. A pass restarted from a new map starts a fresh budget.
 */
export const REFINE_TOTAL_STEPS = 500_000

/** One building-cap post-pass in flight: its world, the structure it solves, and whether it was told to stop. */
interface RefineRun { key: string; hash: string; cancelled: boolean }

/** Two move lists are the same moves, in the same order (the solver's order is deterministic). */
const sameMoves = (a: readonly CapMove[], b: readonly CapMove[]): boolean =>
  a.length === b.length && a.every(([atom, root], i) => b[i][0] === atom && b[i][1] === root)

/** A building's files as one comparable string (code-unit order). */
const memberKey = (members: readonly string[]): string => [...members].sort().join('\n')

/** The files of every building of `doc` that is new, or whose files differ from the building of the same id in `before`. */
export function regroupedFiles(before: WorldDoc, doc: WorldDoc): { files: string[]; buildings: number; newIds: number } {
  const was = new Map(before.buildings.map((b) => [b.id, memberKey(b.members)]))
  const files = new Set<string>()
  let buildings = 0
  let newIds = 0
  for (const b of doc.buildings) {
    const old = was.get(b.id)
    if (old === undefined) newIds++
    if (old === memberKey(b.members)) continue
    buildings++
    for (const f of b.members) files.add(f)
  }
  return { files: [...files].sort(), buildings, newIds }
}

const slashRoot = (root: string): string => root.replace(/\\/g, '/').replace(/\/+$/, '')

function isHead(v: unknown): v is WorldHead {
  return typeof v === 'object' && v !== null && isStr((v as WorldHead).head) && typeof (v as WorldHead).dirty === 'boolean'
}

export interface WorldHost {
  /** Routes one inbound message; every answer and push goes out through `post`. Never rejects. */
  handle(msg: WorldHostRequest | null | undefined): Promise<void>
  /** DSN R7 (D7-5): the port to main closed. Every annotation write still waiting for main's answer is answered
   *  WORLD_SAVE_FAILED, as is every one asked after it, so the per-project chain behind it moves on; main's client learns
   *  each op's fate from main by id. */
  close(): void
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

/**
 * The key of a world the host compiles and saves. A design (`design:<id>`) is refused: main's designer writes it under
 * its lock, after its own checks (DSN Round 1, item 5), so no compile or watcher recompile here saves over one.
 */
function compiledKey(projectKey: unknown): string {
  const key = needKey(projectKey)
  if (key.startsWith('design:')) throw new Error('worldHost: a design is written by its designer')
  return key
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

export function createWorldHost(send: (msg: WorldHostResponse) => void, deps: WorldHostDeps = {}): WorldHost {
  const trace = deps.hostTrace
  const post = trace
    ? (m: WorldHostResponse): void => {
        if (m.kind === 'result') trace('out', m.id)
        send(m)
      }
    : send
  const plain = deps.compile
  /**
   * A root read as a clone is one spelled as one (isCloneRoot). A root spelled otherwise whose real path is in a clone is
   * refused with the folder pick's own refusal (FORBIDDEN_FOLDER) and read by no reader (sweepfollow R-8, fail closed).
   * Every compile request, every watcher recompile (its snapshot is main's newest) and every snapshot from files asks,
   * with the real paths as they are then. A label follow-up or a late-CI recompile reuses a snapshot a compile already
   * asked about, so a link re-pointed into a clone between that ask and such a recompile is read as the folder it was:
   * a concurrent local writer, outside the threat model like the other time-of-check residuals.
   */
  const refuseClonedAlias = async (st: HostState, root: string): Promise<void> => {
    if (await isClonedAlias(st.userDataPath, root)) throw Object.assign(new Error(FORBIDDEN_FOLDER), { code: 'FORBIDDEN_FOLDER' })
  }
  const staged = deps.compileStaged ?? compileWorldStaged
  const compile = async (input: StagedInput, d: CompileDeps): Promise<{ doc: WorldDoc; cache: StageCache | null }> =>
    plain ? { doc: await plain(input, d), cache: null } : staged(input, d)
  const solve = deps.refineSteps ?? solveSteps
  const yieldSlice = deps.yieldSlice ?? ((): Promise<void> => new Promise<void>((res) => setImmediate(res)))
  // OF-24: every loop of the host's takes this gate's turn, so it rests between short slices while keys arrive.
  const typing = deps.typingGate ?? createTypingGate()
  const typingTurn = async (): Promise<void> => {
    try {
      await typing.turn()
    } catch {
      // the gate only ever delays
    }
  }
  const createStore = deps.createStore ?? createWorldStore
  // DSN R9 (D9-4): every read of a host's notes, like every write, is main's, in main's queue.
  const createAnnotations = deps.createAnnotations ?? (() => annotationClient(askAnnotations))
  const readFile = deps.readFile ?? ((p: string) => readCapped(p))
  const readSource = deps.readSource ?? deps.readFile ?? ((p: string) => readCapped(p, MAX_SOURCE_READ_BYTES, openForRead, SOURCE_TOO_LARGE))
  const readWorldText = deps.readWorldText ?? ((file: string) => fsp.readFile(file, 'utf8'))
  const glob = deps.glob ?? ((root: string, patterns: string[], opts: { signal: AbortSignal }) => globFiles(root, patterns, undefined, opts.signal))
  const now = deps.now ?? Date.now
  const provisionalMin = deps.provisionalMinFiles ?? PROVISIONAL_MIN_FILES
  const firstMapWait = deps.firstMapWaitMs ?? FIRST_MAP_WAIT_MS
  /**
   * Per folder (the snapshot's root): the scans made from the text the snapshot read, so the compile after it reads
   * no file a second time (WP4a). Taken by that compile; one older than PRESCAN_TTL_MS is not used.
   */
  const prescans = new Map<string, { at: number; scans: Map<string, StageFile | null>; forRun: boolean }>()
  /** A watcher's compile (`run` false) never takes the scans a snapshot made for a person's run: those are that
   *  run's, and a file edited since would be scanned from its old text (fix round 1, M6). */
  const takePrescan = (root: string, run = true): Map<string, StageFile | null> | undefined => {
    const k = slashRoot(root)
    const p = prescans.get(k)
    if (p && p.forRun && !run) return undefined
    prescans.delete(k)
    return p && now() - p.at <= PRESCAN_TTL_MS ? p.scans : undefined
  }
  const withPrescan = (d: CompileDeps, scans: Map<string, StageFile | null> | undefined): CompileDeps =>
    scans ? { ...d, scanned: (f) => scans.get(f) } : d
  /**
   * Per project: the first map drawn from the listing while its files are read. Served by get while the files are
   * read and the compile after them runs (or, once the read ends with no compile, for PRESCAN_TTL_MS); never stored.
   */
  const provisional = new Map<string, { doc: WorldDoc }>()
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
  /** Projects whose compile call is running in the host. */
  const running = new Set<string>()
  /** Per project: the first map being drawn now, which its compile waits for (bounded) before it starts (M4). */
  const drawing = new Map<string, Promise<void>>()
  /** Per project: when a person's run's snapshot ended, so a run whose compile never came stops counting (M5). */
  const snapAt = new Map<string, number>()
  /**
   * Per project: the highest progress posted in the run a person started (its snapshot, then its compile), so the
   * pane's percentage only ever rises while that run goes on.
   */
  const runPct = new Map<string, number>()
  /** The stage last posted, whichever project's: for the line a slow call logs. */
  let lastStage: CompileStage | 'none' = 'none'
  const postProgress = (projectKey: string, stage: CompileStage, pct: number): void => {
    lastStage = stage
    const top = runPct.get(projectKey)
    const shown = top === undefined ? pct : Math.max(top, pct)
    if (top !== undefined) runPct.set(projectKey, shown)
    post({ kind: 'progress', projectKey, stage, pct: shown })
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
  const annotationsWaiting = new Map<number, (answer: AnnotationAnswer) => void>()
  let portClosed = false
  /** cloneKey → the running clone and its abort controller: a repeat call joins it, cancel aborts it. */
  const clones = new Map<string, { ctl: AbortController; done: Promise<CloneResult>; run: LoginRun; progress: boolean }>()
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

  /**
   * DSN R6 (D6-1a): asks main to make a write on a project world's notes and waits for its answer, with no limit, as a
   * write main has started must be heard out (its queue may be behind a design's save). A post that fails, main gone,
   * is WORLD_SAVE_FAILED and nothing is written; a host whose main is gone is stopped with it. DSN R9 (D9-4): a read is
   * asked the same way, and with main gone it is a read that failed (ANNOTATIONS_READ_FAILED).
   */
  const askAnnotations = (intent: AnnotationIntent): Promise<AnnotationAnswer> =>
    new Promise((resolve) => {
      const failed = (): AnnotationAnswer => (intent.op === 'list'
        ? { ok: false, error: { message: WORLD_READ_FAILED, name: 'WorldReadError', code: 'ANNOTATIONS_READ_FAILED' } }
        : { ok: false, error: { message: WORLD_SAVE_FAILED, name: 'WorldSaveError', code: 'WORLD_SAVE_FAILED' } })
      // D7-5: the port to main is closed, so no answer can come: the call fails at once, never waits.
      if (portClosed) {
        resolve(failed())
        return
      }
      const id = ++llmSeq
      annotationsWaiting.set(id, (answer) => {
        annotationsWaiting.delete(id)
        resolve(answer)
      })
      try {
        post({ kind: 'annotations', id, intent })
      } catch {
        annotationsWaiting.delete(id)
        resolve(failed())
      }
    })

  /**
   * DSN R9 (D9-6): a project world as loaded, with the notes main's store holds merged over the snapshot, so a note
   * committed shows though the world's save after it failed. A design's load merges its own (withAnnotations). Notes that
   * cannot be read leave the snapshot as saved (logged): never a world with its notes dropped.
   */
  const withNotes = async (st: HostState, key: string, doc: WorldDoc | null): Promise<WorldDoc | null> => {
    if (doc === null || key.startsWith('design:')) return doc
    try {
      return mergeAnnotations(doc, (await st.annotations.listStrict(key)).byItem)
    } catch (err) {
      console.warn(`[world host] the world's notes could not be read; it shows as saved: ${String(err)}`)
      return doc
    }
  }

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

  /** Project reads never follow a link outside the folder. Injected readers can serve virtual local files. */
  const confinedTo = <T,>(root: string, read: (p: string) => Promise<T>): ((p: string) => Promise<T | null>) => {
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
   *  world changed test status only; `regrouped`: the building-cap post-pass regrouped it). A saved world whose grouping
   *  is not refined yet asks for its post-pass (refineFor). */
  const saveCompiled = async (
    st: HostState,
    key: string,
    out: { doc: WorldDoc; cache: StageCache | null },
    from: Latest,
    mark?: 'statusOnly' | 'regrouped'
  ): Promise<void> => {
    // A compile's world: over a newer version's file it is kept in memory, so the world is compiled once per run (#16).
    try {
      await st.store.save(out.doc, { compiled: true })
    } catch (e) {
      // DSN R12 (Opus R12 nit 1): a save refused to keep a world's notes from before is said in the pane, not only logged.
      if ((e as { code?: unknown } | null)?.code === 'NOTES_NOT_MOVED' && e instanceof Error) post({ kind: 'updated', projectKey: key, notice: e.message })
      throw e
    }
    await keepStages(st, key, out.cache)
    bump(key)
    compiledFrom.set(key, from)
    // A save with no stage cache (a plain compile) has no structure to solve: '' stops a pass on the old one.
    savedHash.set(key, out.cache?.structureHash ?? '')
    post({
      kind: 'updated',
      projectKey: key,
      ...(mark === 'statusOnly' ? { statusOnly: true as const } : {}),
      ...(mark === 'regrouped' ? { regrouped: true as const } : {})
    })
    refineFor(st, key, out.cache, false)
  }

  // -- The building-cap post-pass (ls11) --
  // The first map's cap repair (group.ts, refine.ts firstRepair) is a short greedy pass. The full solve (refineSteps:
  // kicks, exact search, soft phase, chain; up to REFINE_TOTAL_STEPS) runs here afterwards, in slices of about 1,000
  // steps with a setImmediate turn between them, so this process keeps serving its port (an open, a compile, an ask,
  // label replies) while it runs. At most one pass runs in the whole host. A pass is cancelled at its next slice when
  // a world of another structure is saved for its project (savedHash), when the world is removed, or when the person
  // opens another world (that world's pass then starts at once; the cancelled world is not queued again, and its pass
  // starts over on its next save or open: the solve is deterministic, so a restart finds the same moves). A save of
  // another world while a pass runs queues that world's pass behind it.
  //
  // When the pass ends, in the project's queue, the stored stage cache must still be the structure it solved. Moves
  // equal to the first map's only mark the grouping refined and push nothing (the map is already the solved one).
  // Other moves compile the newest stored world again (so labels saved meanwhile are kept) from what it was compiled
  // from, with no file read again, and with the moves (compile.ts capMoves): ids the moves change are carried over
  // there (idMigration.ts idRenames with regrouped, absorbedIds). It is saved and pushed as `regrouped`, and the
  // buildings whose files changed are labelled again through labelLater, as after any edit.
  //
  // Known gap: a world opened but not compiled in this host's lifetime has no `compiledFrom` (the snapshot it was
  // compiled from), so its pass waits for its next compile, whose save starts it.
  let refining: RefineRun | null = null
  /** Worlds whose pass waits for the running one, oldest first. */
  const refineWaiting: string[] = []
  /** Per project: the structureHash of the world last saved in this lifetime ('' for a save with no stage cache). */
  const savedHash = new Map<string, string>()
  /**
   * The projects whose post-pass is still owed: running, queued, being loaded for its turn, or stopped by another
   * world's open and not started over yet. The pane's get reports it (`refinePending`) so a reader of the map can wait
   * for the in-place regroup. A project leaves it as soon as nothing is owed: its pass ended (pushed or not, failed or
   * stopped), or its stage cache shows nothing to repair, a removed world, or no way to compile it again.
   */
  const owed = new Set<string>()
  /** Per project: the structureHash whose pass threw. It is not run again for that structure (the solve is deterministic). */
  const failed = new Map<string, string>()

  /**
   * Asks for a project's post-pass with the stage cache just saved or loaded. `open`: the person opened this world, so a
   * pass running for another world is cancelled for it; otherwise it waits its turn. Nothing to do when the grouping is
   * already refined or has no cap data, the world was removed, or it has no `compiledFrom` to compile it again from.
   */
  const refineFor = (st: HostState, key: string, cache: StageCache | null, open: boolean): void => {
    const at = refineWaiting.indexOf(key)
    if (at >= 0) refineWaiting.splice(at, 1)
    const cap = cache?.grouping?.cap
    if (!cache || !cap || cap.refined || removed.has(key) || !compiledFrom.has(key) || failed.get(key) === cache.structureHash) {
      owed.delete(key)
      return
    }
    owed.add(key)
    const run = refining
    if (run !== null && !run.cancelled) {
      // The same pass already runs for this structure.
      if (run.key === key && run.hash === cache.structureHash) return
      if (run.key !== key && !open) {
        refineWaiting.push(key)
        return
      }
      // A new structure for the same world, or another world opened: the running pass stops at its next slice.
      run.cancelled = true
    }
    startRefine(st, key, cache.structureHash, cap.input)
  }

  /** Starts the next waiting world's pass from its stored stage cache, skipping any that has nothing to do. */
  const nextRefine = (st: HostState): void => {
    const key = refineWaiting.shift()
    if (key === undefined) return
    void stagesOf(st, key)
      .then(
        (c) => refineFor(st, key, c, false),
        () => { owed.delete(key) }
      )
      .finally(() => {
        if (refining === null) nextRefine(st)
      })
  }

  const startRefine = (st: HostState, key: string, hash: string, input: CapInput): void => {
    const run: RefineRun = { key, hash, cancelled: false }
    refining = run
    const stale = (): boolean => {
      const saved = savedHash.get(key)
      return run.cancelled || removed.has(key) || (saved !== undefined && saved !== hash)
    }
    const pass = async (): Promise<void> => {
      if (deps.refineDelay) await deps.refineDelay()
      const gen = solve(input, { cap: BUILDING_FILES_MAX, rmin: Math.ceil(input.files.length / 180), total: REFINE_TOTAL_STEPS })
      for (;;) {
        // A turn first, so the save that asked for the pass returns before the first slice runs.
        await yieldSlice()
        await typingTurn()
        if (stale()) return
        const r = gen.next()
        if (r.done === true) return applyRefine(st, run, r.value.moves)
      }
    }
    void pass()
      .catch((err: unknown) => {
        failed.set(key, hash)
        console.warn('[world host] the building-cap post-pass failed:', err)
      })
      .finally(() => {
        // Another run took over (a new structure, or another world opened): it, or the world's next open, decides.
        if (refining !== run) return
        owed.delete(key)
        refining = null
        nextRefine(st)
      })
  }

  /** Applies a finished pass's moves (see above), in the project's queue. */
  const applyRefine = (st: HostState, run: RefineRun, moves: CapMove[]): Promise<void> =>
    serial(run.key, async () => {
      const key = run.key
      if (removed.has(key)) return
      const cache = await stagesOf(st, key)
      const grouping = cache?.grouping
      const cap = grouping?.cap
      if (!cache || !grouping || !cap || cap.refined || cache.structureHash !== run.hash) return
      if (sameMoves(moves, cap.moves)) {
        await keepStages(st, key, { ...cache, grouping: { ...grouping, cap: { ...cap, refined: true } } })
        // A label run that loaded the unmarked cache before this must not save it back over the mark: the bump makes
        // it compile once more from the stored (marked) one, as after any newer save.
        bump(key)
        return
      }
      const from = compiledFrom.get(key)
      const previous = await st.store.load(key)
      if (!from || !previous) return
      let missed = false
      const cacheOnly = async (): Promise<null> => {
        missed = true
        return null
      }
      const out = await compile(
        { snap: from.snap, projectKey: key, head: from.head, previous, changed: [], capMoves: moves, ...stagedArg(cache, []), ...planArg(from.plan) },
        depsFor(st, key, from.snap, from.head, st.labelling ? cacheOnly : null)
      )
      // The compile saw another structure (its snapshot no longer matches the cache, so the moves were not applied):
      // nothing is saved, and the next save asks for a pass on the new structure.
      if (out.cache?.grouping?.cap?.refined !== true || removed.has(key)) return
      await saveCompiled(st, key, out, from, 'regrouped')
      const moved = regroupedFiles(previous, out.doc)
      console.info(`[world host] ${key}: the building-cap post-pass regrouped ${moved.buildings} buildings (${moved.newIds} new ids)`)
      if (missed) labelLater(st, key, out.doc, from, out.cache, moved.files)
    })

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
      await saveCompiled(st, key, out, from, 'statusOnly')
    }).catch((err: unknown) => console.warn('[world host] the late CI results could not be added:', err))
  }

  /** `llm` is main's model, the label cache only, or none (labelling off). `stopped`: given to the label run's pass only,
   *  which a removal stops (LabelDeps.stopped, checked before a batch reads its excerpts). A cache-only pass is never
   *  stopped, so a world compiled while removed still takes its labels from the cache. */
  const depsFor = (st: HostState, projectKey: string, snap: GraphSnapshot, head: WorldHead, llm: LabelDeps['llm'], stopped?: () => boolean): CompileDeps => {
    const root = String(snap.root).replace(/\/+$/, '')
    const cloned = isCloneRoot(st.userDataPath, root)
    const rf = cloned || !deps.readFile ? confinedTo(root, readFile) : readFile
    const rs = cloned || !(deps.readSource ?? deps.readFile) ? confinedTo(root, readSource) : readSource
    const label: LabelDeps = {
      llm,
      ...(stopped ? { stopped } : {}),
      ...(st.labelling ? { context: askContext(projectKey) } : {}),
      // Read by each batch, not once per run: a switch of agent or model mid-pass applies to the next batch (N1).
      heldBy: () => st.labeller,
      cache: st.store.labelCache,
      excerpt: async (file, line) => {
        const text = await rs(`${root}/${file}`)
        return typeof text === 'string' ? excerptOf(text, line) : ''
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
      // Git's own rename list, for a single-file building whose file was renamed (NOTESRENAME); null where git cannot say.
      renamedSince: (since, signal) => gitRenamedSince(root, since, undefined, undefined, undefined, undefined, signal),
      annotations: () => st.annotations.list(projectKey),
      copyAnnotations: async (renames) => st.annotations.copyRenamed(projectKey, renames),
      onProgress: (stage, pct) => postProgress(projectKey, stage, pct),
      turn: typingTurn
    }
  }

  /**
   * The first map of a world not compiled yet, from its listing alone (WP4a): every file a part, grouped by its path,
   * named by the code (firstMap: nothing read, no lines, no test runs, no model, no label cache). Kept in memory and
   * pushed as `updated`, so the pane draws it while the files are read; the full compile starts from its positions
   * and replaces it. Nothing is drawn when a world is already stored or the run ended first. A failure here leaves
   * only the full compile.
   */
  const drawFirst = (st: HostState, key: string, paths: GraphSnapshot, head: WorldHead): void => {
    const run = (async (): Promise<void> => {
      try {
        if (await st.store.load(key)) return
        const doc = firstMap(paths, key, head, now())
        // The run ended first (its compile saved a world, or the snapshot failed): nothing to draw.
        if (!runPct.has(key)) return
        provisional.set(key, { doc })
        post({ kind: 'updated', projectKey: key })
      } catch (e) {
        console.warn('[world] first map from the listing failed:', e)
      } finally {
        drawing.delete(key)
      }
    })()
    drawing.set(key, run)
  }

  /**
   * The run ended without a world while its first map was up: the map goes, and the pane is told why, so it shows the
   * error and its Try again rather than the first map for good (fix round 1, I2).
   */
  const dropFirst = (key: string, e: unknown): void => {
    if (!provisional.delete(key)) return
    post({ kind: 'updated', projectKey: key, error: e instanceof Error ? e.message : String(e) })
  }

  /** What a pane on a first map is told when the run that drew it never compiled (fix round 2, m3). */
  const UNFINISHED = 'The map was not finished.'

  /** Drops what a run whose compile never came left behind: its progress and its first map, after PRESCAN_TTL_MS (M5).
   *  A pane still on that map is told, as dropFirst tells it (fix round 2, m3). */
  const sweepRuns = (only?: string): void => {
    const at = now()
    for (const [k, t] of snapAt) {
      // A compile that came took its key out (and a snapshot made while one runs never puts it in). The clock starts
      // when the read ENDED: a read still going has no entry, so its first map stays however long the read takes (N1).
      if ((only !== undefined && k !== only) || at - t <= PRESCAN_TTL_MS) continue
      snapAt.delete(k)
      runPct.delete(k)
      dropFirst(k, new Error(UNFINISHED))
    }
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
            await refuseClonedAlias(st, cur.snap.root)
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
            const out = await compile(input, withPrescan(depsFor(st, key, cur.snap, cur.head, labelled ? cacheOnly : null), takePrescan(cur.snap.root, false)))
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
  /**
   * Why the host refuses a design's annotate (a design is main's designer's): the error naming what its file holds (DSN
   * R2, F5). Only its version is read: nothing here loads it through the store, which could back it up or move it aside.
   * A file another program holds for a moment (Defender, the indexer, a sync client) is read again, as the store reads it
   * (DSN R3-5). Only a missing file says there is no such world (DSN R4, D4-8): one still held after the retries, that
   * cannot be read or does not parse says it could not be read (WorldReadError, the store's words), the raw error going
   * to the log, and so does valid JSON that is not a world (DSN R5, T5); a newer Termpolis's says so.
   */
  const designRefusal = async (userDataPath: string, key: string): Promise<Error> => {
    const file = join(userDataPath, 'world', worldFileName(key))
    let parsed: unknown
    try {
      parsed = JSON.parse(await retryLocked(() => readWorldText(file), sleepMs))
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return new Error('No world with that key.')
      console.warn(`[world host] a design's world could not be read: ${String(err)}`)
      return new WorldReadError()
    }
    if (isNewerWorld(parsed)) return new WorldSavedByNewerError()
    if (!validateWorld(migrateWorld(parsed), { dropBadItems: true }).ok) {
      console.warn("[world host] a design's world is not a world")
      return new WorldReadError()
    }
    return new Error('No world with that key.')
  }

  const handlers = (st: HostState): Record<string, Handler> => ({
    compile: (projectKey: unknown, snap: GraphSnapshot, head: WorldHead, opts?: { relayout?: boolean; plan?: unknown }) => {
      const key = compiledKey(projectKey)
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
        // The scans the snapshot just made for this folder, if it made them: then its progress is this run's too, and
        // only rises from where it got to; otherwise the run starts from 0.
        const scans = takePrescan(snap.root)
        runPct.set(key, scans ? runPct.get(key) ?? 0 : 0)
        running.add(key)
        snapAt.delete(key)
        try {
          // A first map still being drawn is waited for (bounded), so this run starts from where its parts are drawn.
          // The wait is inside this project's queue on purpose: whatever is queued behind the compile (another
          // compile, a watcher's run, an annotation) waits with it, up to firstMapWait (FIRST_MAP_WAIT_MS, 10 s), so
          // the project's calls keep their order. Only this project's queue waits; other projects' runs go on (fix
          // round 2, m4).
          const pending = drawing.get(key)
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
          const drawn = previous === null ? provisional.get(key)?.doc.layout : undefined
          // With a stored stage cache every file is read but only one whose text changed is scanned again; a file the
          // snapshot just read is scanned from that text, never read twice.
          const cache = await stagesOf(st, key)
          await refuseClonedAlias(st, snap.root)
          st.checked.delete(key)
          // A Re-layout moves the buildings; their words stay. Every file is still read and checked, but only the parts of
          // one whose text changed are labelled again: the reads for all of them held a Re-layout 102 s on a busy PC.
          const keepLabels = labelled && opts?.relayout === true && stored !== null && cache !== null
          const scope = keepLabels ? { changed: [], ...stagedArg(cache, [...snap.files]) } : stagedArg(cache)
          const input = { snap, projectKey: key, head, previous, ...scope, ...plan, ...(drawn ? { layoutFrom: drawn } : {}) }
          const out = await compile(input, stoppable(withPrescan(depsFor(st, key, snap, head, labelled ? cacheOnly : null), scans), stop))
          // Stopped while it ran: what it built from the reads it got is never saved.
          if (stop.stopped()) throw stoppedError()
          // The run's own progress is over: a label run after it reports from its own start.
          runPct.delete(key)
          await saveCompiled(st, key, out, { snap, head, ...plan })
          // Saved and pushed: the first map has been replaced.
          provisional.delete(key)
          // Every file was read and checked, and the stages saved: watcher runs may trust them now.
          st.checked.add(key)
          // The words it kept: a part still with none is asked about afterwards, as any compile does.
          const bare = (x: { how: unknown[]; why: unknown[] }): boolean => x.how.length === 0 && x.why.length === 0
          if (missed || (keepLabels && (out.doc.buildings.some(bare) || out.doc.edges.some(bare)))) labelLater(st, key, out.doc, { snap, head, ...plan }, out.cache)
          return out.doc
        } catch (e) {
          // A stopped run says it stopped, whatever its cut reads made of it.
          const why = stop.stopped() ? stoppedError() : e
          dropFirst(key, why)
          throw why
        } finally {
          running.delete(key)
          runPct.delete(key)
        }
      }).finally(stop.release)
    },
    /** Stops the person's mapping of this project that is under way (WP4b F-R6): its snapshot's reads and the compiles
     *  asked for before this, waiting or running. They answer COMPILE_STOPPED_MESSAGE and save nothing. True when one ran. */
    cancelCompile: async (projectKey: unknown) => {
      const key = needKey(projectKey)
      const line = stopLines.get(key)
      if (!line) return false
      stopLines.delete(key)
      line.cut = true
      line.fire()
      return true
    },
    // The stored world; before the first one is saved, and only for the pane (`provisional`), the first map drawn
    // from the listing (drawFirst), if any. Export and Ask never see a first map (fix round 1, I1).
    get: async (projectKey: unknown, opts?: { provisional?: unknown }) => {
      const key = needKey(projectKey)
      const stored = await withNotes(st, key, await st.store.load(key))
      if (stored) {
        // The pane asks for the world it shows (provisional): its building-cap post-pass goes first (ls11), cancelling
        // one running for another world. Not awaited: the answer never waits for it.
        if (opts?.provisional === true) {
          const pending = owed.has(key)
          void stagesOf(st, key).then(
            (c) => refineFor(st, key, c, true),
            () => { owed.delete(key) }
          )
          // Whether the pass is still owed, as of this answer: derived, never stored (nor sent for any other read).
          if (pending) return { ...stored, refinePending: true }
        }
        return stored
      }
      if (opts?.provisional !== true) return null
      // A first map whose compile never came (the call that asked for it failed before it) is dropped, and the
      // panes still on it are told (fix round 2, m3). Timed from the end of the read, as sweepRuns times it (N1).
      sweepRuns(key)
      return provisional.get(key)?.doc ?? null
    },
    // A person's confirmation: stored apart from the world (a recompile keeps it) and merged into the saved
    // doc, which is returned so the pane shows it at once. A design world is main's designer's to write, under its
    // lock, so a refine's save there never drops a confirmation made here (DSN D1): its key is refused.
    // DSN R7 (D7-5): `op` is the op id main's client chose for the add, so a call that timed out can ask main about it by id.
    annotate: (projectKey: unknown, itemId: unknown, claim: unknown, op?: unknown) => {
      const key = needKey(projectKey)
      if (key.startsWith('design:')) {
        // A design a newer Termpolis saved says so, as the designer would (DSN Round 1, item 10), not that it is missing.
        return designRefusal(st.userDataPath, key).then((refusal) => {
          throw refusal
        })
      }
      return serial(key, async () => {
        const doc = await st.store.load(key)
        if (!doc || !isStr(itemId) || !hasPart(doc, itemId)) throw new Error(NO_PART)
        // A newer version's world is shown, not changed: an add would rewrite its notes file in this version's shape.
        if (doc.savedByNewer) throw new WorldSavedByNewerError()
        await (isStr(op) && op !== '' ? st.annotations.add(key, itemId, claim as Claim, { op }) : st.annotations.add(key, itemId, claim as Claim))
        // DSN R8 (D8-2): the note is stored now, and the caller is told only that: neither a read of the notes after it nor
        // the world's save turns it into a failure (each is logged). Notes that cannot be listed again show the one added.
        let byItem: Record<string, Claim[]> | null = null
        try {
          byItem = (await st.annotations.listStrict(key)).byItem
        } catch (err) {
          console.warn(`[world host] a note was stored but the notes could not be read again; it is shown on its own: ${String(err)}`)
        }
        // A new generation, so a pane holding the old one reloads (it skips a doc whose generatedAt it already shows).
        const shown = byItem ? mergeAnnotations(doc, byItem) : addClaim(doc, itemId, cleanClaim(claim) as Claim)
        const merged = { ...shown, generatedAt: Math.max(now(), doc.generatedAt + 1) }
        try {
          await st.store.save(merged)
        } catch (err) {
          console.warn(`[world host] a note was stored but the world could not be saved with it; the next load merges it: ${String(err)}`)
        }
        bump(key)
        return merged
      })
    },
    notifyChanged: async (projectKey: unknown, snap: GraphSnapshot, head: WorldHead, files: unknown, plan?: unknown) => {
      const key = compiledKey(projectKey)
      latest.set(key, { snap, head, ...planArg(plan) })
      schedulerFor(st, key).notify(Array.isArray(files) ? files.filter(isStr) : [])
      return true
    },
    read: async (projectKey: unknown, query: WorldQuery) => {
      const key = needKey(projectKey)
      return filterWorld(await withNotes(st, key, await st.store.load(key)), query)
    },
    cloneSource: async (url: unknown, ref?: unknown, access?: unknown): Promise<CloneSourceResult> => {
      const asked = accessRun(access)
      if ('error' in asked) return { ok: false, error: asked.error }
      const res = await runClone(st, url, ref, asked.run, true)
      return res.ok ? { ok: true, root: res.root } : res
    },
    // Brings a repository Lumopolis already opened up to date. With no access it runs the way the entry
    // was opened: no login, or this computer's login without a prompt. A token entry runs only with a token
    // access: anything else (none, machine, an unknown shape) is refused here before git runs.
    updateSource: async (url: unknown, ref?: unknown, login?: unknown, access?: unknown): Promise<UpdateSourceResult> => {
      if (login === 'token' && !isTokenAccess(access)) throw new Error('token update needs a token')
      const asked = access === undefined ? { run: backgroundRun(login) } : accessRun(access)
      if ('error' in asked) return { ok: false, error: asked.error }
      const res = await runClone(st, url, ref, asked.run, false)
      return res.ok ? { ok: true, changed: res.changed } : res
    },
    // The structure of a folder main has not indexed yet, read and parsed here rather than on main's
    // thread. Project reads never follow a link outside the folder.
    // Each text read is scanned for the compile that follows (prescans), so it reads no file again. For a compile in
    // flight (`opts.projectKey`, with its commit) the reads report progress, and a big listing is drawn as a first
    // map before they finish (drawFirst).
    snapshotFromFiles: async (root: unknown, opts?: { projectKey?: unknown; head?: unknown }) => {
      if (!isStr(root) || root === '') throw new Error('worldHost: root required')
      await refuseClonedAlias(st, root)
      const read = isCloneRoot(st.userDataPath, root) || !(deps.readSource ?? deps.readFile) ? confinedTo(root, readSource) : readSource
      const early = opts && isStr(opts.projectKey) && opts.projectKey !== '' ? opts.projectKey : null
      const head = isHead(opts?.head) ? opts.head : { head: '', dirty: false }
      const scans = new Map<string, StageFile | null>()
      // The reads' progress, with a beat while a read is stuck (fix round 4, M1): for a person's run only. Its timer
      // starts inside the try, so the finally stops it whatever throws first (minor sweep, R4-2).
      let reads: ReturnType<typeof readProgress> | null = null
      // A person's run can be stopped (WP4b F-R6): it answers at once, and no file is read after.
      const stop = early !== null ? stopFor(early) : null
      sweepRuns()
      if (early !== null) {
        // A run already going for this project keeps its percentage: a second snapshot never takes it back (M1).
        runPct.set(early, runPct.get(early) ?? 0)
        postProgress(early, 'structure', 0)
      }
      try {
        if (early !== null) reads = readProgress((pct) => postProgress(early, 'boundaries', pct), 0)
        const beat = reads
        const work = snapshotFromFiles(root, {
          read: stop ? (p: string) => cutBy(stop, () => read(p), null) : read,
          turn: typingTurn, // OF-24: the reads rest while keys arrive
          ...(deps.listFiles ? { listFiles: deps.listFiles } : {}),
          onText: (rel, text) => void scans.set(rel, scanFile(rel, text)),
          ...(early !== null && stop && beat
            ? {
                onListed: (paths: GraphSnapshot) => {
                  // One first map per run: none while one is drawn, shown or its compile runs (M1), or once it stopped.
                  if (stop.stopped() || paths.files.length < provisionalMin || drawing.has(early) || provisional.has(early) || running.has(early)) return
                  drawFirst(st, early, paths, head)
                },
                onRead: (...a: Parameters<typeof beat.read>) => (stop.stopped() ? undefined : beat.read(...a))
              }
            : {})
        })
        const snap = await (stop ? Promise.race([work, stop.when.then((): never => { throw stoppedError() })]) : work)
        // Kept for the compile that follows; scans no compile took in time, and the oldest past MAX_PRESCANS, go.
        const at = now()
        for (const [k, p] of prescans) if (at - p.at > PRESCAN_TTL_MS) prescans.delete(k)
        prescans.delete(slashRoot(root))
        prescans.set(slashRoot(root), { at, scans, forRun: early !== null })
        if (early !== null && !running.has(early)) snapAt.set(early, at)
        while (prescans.size > MAX_PRESCANS) prescans.delete(prescans.keys().next().value as string)
        return snap
      } catch (e) {
        if (early !== null && !running.has(early)) {
          runPct.delete(early)
          dropFirst(early, e)
        }
        throw e
      } finally {
        reads?.stop()
        stop?.release()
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
  const runClone = (
    st: HostState,
    url: unknown,
    ref: unknown,
    run: LoginRun,
    progress: boolean,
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
      if (progress && !running.progress) {
        running.progress = true
        post({ kind: 'progress', projectKey, stage: 'cloning', pct: 0 })
      }
      return running.done
    }
    const ctl = new AbortController()
    if (progress) post({ kind: 'progress', projectKey, stage: 'cloning', pct: 0 })
    const entry = { ctl, run, progress } as { ctl: AbortController; done: Promise<CloneResult>; run: LoginRun; progress: boolean }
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
        if (res.ok && entry.progress) post({ kind: 'progress', projectKey, stage: 'cloning', pct: 100 })
        return res
      })
      .finally(() => clones.delete(hash))
    entry.done = done
    clones.set(hash, entry)
    return done
  }

  const fail = (id: number, message: string): void => post({ kind: 'result', id, ok: false, error: { name: 'Error', message } })

  return {
    close() {
      portClosed = true
      for (const answer of [...annotationsWaiting.values()]) {
        answer({ ok: false, error: { message: WORLD_SAVE_FAILED, name: 'WorldSaveError', code: 'WORLD_SAVE_FAILED' } })
      }
    },
    async handle(msg) {
      if (!msg || typeof msg !== 'object') return
      if (msg.kind === 'typing') {
        typing.pulse()
        return
      }
      if (msg.kind === 'init') {
        try {
          if (!isStr(msg.userDataPath) || msg.userDataPath === '') throw new Error('worldHost: userDataPath required')
          for (const s of schedulers.values()) s.dispose()
          schedulers.clear()
          // A building-cap post-pass of the old state stops at its next slice; waiting ones are dropped.
          if (refining) refining.cancelled = true
          refineWaiting.length = 0
          owed.clear()
          failed.clear()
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
      if (msg.kind === 'annotations-result') {
        // Anything but a plain yes is a no: the client rebuilds the error, WORLD_SAVE_FAILED when it carries none. DSN R9
        // (D9-4): a yes to a read carries what main read (`value`), handed on as it came; the client reads a missing or
        // malformed one as no notes.
        const answer = msg.answer as Partial<{ ok: boolean; value: AnnotationList; error: { message: string; name: string; code?: string } }> | undefined
        annotationsWaiting.get(msg.id)?.(answer?.ok === true
          ? { ok: true, ...(answer.value !== null && typeof answer.value === 'object' ? { value: answer.value } : {}) }
          : { ok: false, error: answer?.error as { message: string; name: string } })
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
      trace?.('in', msg.id, String(msg.fn))
      if (!state) return fail(msg.id, `worldHost: not initialised (fn "${String(msg.fn)}")`)
      const table = handlers(state)
      const handler = Object.hasOwn(table, msg.fn) ? table[msg.fn] : undefined
      if (!handler) return fail(msg.id, `worldHost: unknown fn "${String(msg.fn)}"`)
      const began = Date.now()
      const cpu = process.cpuUsage()
      const slow = setTimeout(() => {
        const used = process.cpuUsage(cpu)
        const waited = Date.now() - began
        console.warn(`[world host] ${msg.fn} still unanswered after ${waited} ms (last stage: ${lastStage}, processor time ${Math.round((used.user + used.system) / 1000)} ms, ${Math.max(0, waited - CALL_SLOW_MS)} ms late to say so)`)
      }, CALL_SLOW_MS)
      slow.unref?.()
      // Not awaited: the calls keep the order they came in.
      const held = deps.lane?.enter('interactive')
      try {
        const args = Array.isArray(msg.args) ? msg.args : []
        const result = await (handler as (...a: unknown[]) => Promise<unknown>)(...args)
        post({ kind: 'result', id: msg.id, ok: true, result })
      } catch (err) {
        post({ kind: 'result', id: msg.id, ok: false, error: outwardError(err) })
      } finally {
        clearTimeout(slow)
        void held?.then((release) => release())
      }
    }
  }
}

// ── Child-process bootstrap ──────────────────────────────────────────────────────────────────────
// GOTCHA (asymmetric): in the CHILD the listener gets an Electron MessageEvent and the payload is
// `e.data`; in the PARENT, `child.on('message', m => …)` gets the payload directly.

export interface ParentPortLike {
  on(channel: 'message', cb: (e: { data: WorldHostRequest } | undefined) => void): void
  on(channel: 'close', cb: () => void): void
  postMessage(msg: WorldHostResponse): void
  start?: () => void
}

/** What the forked child does first: lower its own priority, exit on a stray rejection, serve the port. */
export function startWorldHost(port: ParentPortLike, deps?: WorldHostDeps): WorldHost {
  // Its OWN priority only (never another process's). Kill switch TERMPOLIS_NO_HOST_PRIORITY=1 or a list naming `world`.
  // While main waits for an answer it is back at normal: below normal, a PC whose processor is full (the voice and hand
  // models, a build) hardly runs it, and a re-layout someone asked for held its button for over a minute.
  const lowered = lowerHostPriority({ host: 'world' }) === 'lowered'
  const lane = createHostLane((on) => { if (lowered) setLanePriority(on, { host: 'world' }) }, { lingerMs: LANE_LINGER_MS })
  // Electron 37+ only warns on an unhandled rejection in a utility process; a child in an unknown
  // state should go away, and the client starts a fresh one on the next call.
  process.on('unhandledRejection', (reason) => {
    console.error('[world host] unhandled rejection:', reason)
    process.exit(1)
  })
  const host = createWorldHost((m) => port.postMessage(m), { lane, ...deps })
  port.on('message', (e) => void host.handle(e?.data))
  port.on('close', () => host.close())
  port.start?.()
  return host
}

// `process.parentPort` exists only inside a forked utilityProcess, so importing this module from
// main or from the unit suite starts nothing.
const parentPort = (process as NodeJS.Process & { parentPort?: ParentPortLike }).parentPort
/** The most gate turns the test stats file logs (a test runs far fewer). */
const TYPING_SAMPLES_MAX = 20_000
/** The most call arrivals and result posts the test stats file logs. */
const HOST_EVENTS_MAX = 2000

/** testHostDeps' deps; the host never reads `statsWritten`. */
export interface TestHostDeps extends WorldHostDeps {
  /** With a stats file: settles once every save asked for so far (each about 100 ms after its pulse, turn or call) is
   *  written, or its write has failed, so a test reads the file after the write rather than after a guessed wait. */
  statsWritten?: () => Promise<void>
}

/**
 * e2e only: with NODE_ENV=test, TERMPOLIS_TEST_REFINE_DELAY_MS holds each post-pass that long before its first slice, so
 * a spec can start an answer or a tour before the regrouped world arrives (e2e/world-regroup.spec.ts). The real solver
 * still runs; outside a test the variable is ignored.
 *
 * TERMPOLIS_TEST_REFINE_TRACE names a file the post-pass appends its turns to, one line per turn between slices:
 * "<ms the turn began> <ms it ended>" on the wall clock (performance.timeOrigin + now, as the page and main stamp keys),
 * so a slice is the time from one line's end to the next line's start. The typing spec reads it to tell, for each slow key,
 * whether a slice was running. The turn itself is the default one (setImmediate); lines are written about every 100 ms.
 *
 * TERMPOLIS_TEST_TYPING_STATS names a file the typing gate's counters (typingGate.ts stats(): pulses, rests, time rested,
 * work booked) are written to as one JSON object, about 100 ms after each pulse or turn, so the typing spec can hold the
 * gate's duty, workedMs / (workedMs + waitedMs), to its bound (OF-24 bar c'). The gate is the real one. The object also
 * carries `samples`, one [wall clock ms (timeOrigin + now, the clock the page stamps with), work booked so far, time rested
 * so far] per turn, taken as the turn is called (the gate books the slice's work then), so the spec can read the work booked
 * inside each recompile's own window (OF-24 bar b'). At most TYPING_SAMPLES_MAX samples are kept; later turns are not logged.
 * It also carries `events`, [wall clock ms, 'in', call id, fn] as each call reaches the host and [wall clock ms, 'out',
 * call id] as its result is posted (at most HOST_EVENTS_MAX), so the spec can split each recompile's time into what the
 * page waited on outside the host (main, the IPC hops), what the host did before its first and after its last gate turn,
 * and what lies between turns (OF-24 diagnostic: where the time the gate does not book goes).
 */
export function testHostDeps(env: NodeJS.ProcessEnv): TestHostDeps {
  if (env.NODE_ENV !== 'test') return {}
  const deps: TestHostDeps = {}
  const ms = Number(env.TERMPOLIS_TEST_REFINE_DELAY_MS)
  if (Number.isFinite(ms) && ms > 0) deps.refineDelay = () => new Promise<void>((res) => setTimeout(res, ms))
  const file = env.TERMPOLIS_TEST_REFINE_TRACE
  if (file) {
    const wall = (): number => performance.timeOrigin + performance.now()
    let lines: string[] = []
    let flushing: ReturnType<typeof setTimeout> | null = null
    const flush = (): void => {
      flushing = null
      const text = lines.join('')
      lines = []
      void fsp.appendFile(file, text).catch(() => undefined)
    }
    deps.yieldSlice = async () => {
      const began = wall()
      await new Promise<void>((res) => setImmediate(res))
      lines.push(`${began.toFixed(1)} ${wall().toFixed(1)}\n`)
      flushing ??= setTimeout(flush, 100)
    }
  }
  const statsFile = env.TERMPOLIS_TEST_TYPING_STATS
  if (statsFile) {
    const gate = createTypingGate()
    const samples: [number, number, number][] = []
    const events: ([number, 'in', number, string] | [number, 'out', number])[] = []
    // Writes go one at a time: two writeFile calls on one file at once can leave a mix of both (each truncates, then writes
    // from 0 on its own handle), and a reader would parse that. `next` is the save scheduled and not yet written; it
    // settles once its write (and every write before it) is done or has failed.
    let written: Promise<void> = Promise.resolve()
    let next: Promise<void> | null = null
    const save = (): void => {
      next ??= new Promise<void>((settled) => {
        setTimeout(() => {
          next = null
          const text = JSON.stringify({ ...gate.stats(), samples, events })
          written = written.then(() => fsp.writeFile(statsFile, text)).catch(() => undefined)
          void written.then(settled)
        }, 100)
      })
    }
    deps.statsWritten = () => next ?? written
    deps.typingGate = {
      pulse: () => {
        gate.pulse()
        save()
      },
      turn: () => {
        const turn = gate.turn() // books the slice's work now, before it rests
        if (samples.length < TYPING_SAMPLES_MAX) {
          const s = gate.stats()
          samples.push([performance.timeOrigin + performance.now(), s.workedMs, s.waitedMs])
        }
        return turn.finally(save)
      },
      stats: () => gate.stats(),
    }
    deps.hostTrace = (ev, id, fn) => {
      if (events.length < HOST_EVENTS_MAX) {
        const t = performance.timeOrigin + performance.now()
        events.push(ev === 'in' ? [t, 'in', id, fn ?? ''] : [t, 'out', id])
      }
      save()
    }
  }
  return deps
}

if (parentPort) startWorldHost(parentPort, testHostDeps(process.env))
