// Lumopolis labelling: asks a cheap model to name districts, buildings and edges and to explain
// how and why they work, one call per district. Every claim cites excerpts (E1..En) that are mapped
// back to Evidence. Replies are validated by hand and cached; with no model, or on any failure,
// names come from the code (paths, boundaries), so the world always renders.
import { createHash } from 'node:crypto'
import { makeHeadlessDistiller, type ExecFn } from '../mnemeDistiller'
import type { ExecAgent, ExecRequest, ExecResult } from '../headlessExec'
import type { ModelCatalog } from '../modelCatalog'
import { estimateTokens } from '../../shared/world/tokens'
import type { Claim, Evidence, EvidenceKind, Floor } from '../../shared/world/types'
import type { BoundaryKind } from './detectors/common'
import { LUMOPOLIS_RUN, lumopolisClaudeExec } from './agentProfile'
import { cargoOf } from './cargoTypes'
import { KIND_WORD } from './kindWords'
import { scanText } from '../secretScan'
import { edgeId, type GroupBuilding, type GroupEdge, type Grouping } from './group'
import {
  buildLabelPrompt,
  FULL_FIT,
  LABEL_PROMPT_VERSION,
  MAX_PROMPT_CHARS,
  promptCommandChars,
  SHORT_FIT,
  type BatchEnd,
  type BatchExcerpt,
  type LabelBatch,
  type PromptFit
} from './labelPrompt'

export interface BuildingLabel {
  name: string
  /** True when the model's cited name replaced the code-derived one. */
  nameInferred: boolean
  techLabel: string
  how: Claim[]
  why: Claim[]
  stack: string[]
  floors: Floor[]
}
export interface EdgeLabel {
  label: string
  cargo: string
  how: Claim[]
  why: Claim[]
  tech: string[]
  rate: string
}
export interface Labels {
  districts: Record<string, { name: string; subtitle: string }>
  buildings: Record<string, BuildingLabel>
  /** Keyed by edgeId(). */
  edges: Record<string, EdgeLabel>
  glossary: Record<string, string>
  /** Estimated tokens (prompt plus reply) of the model calls that missed the cache. */
  tokens: number
}

export interface LabelDeps {
  /** One model call. `started`, when the runner calls it, marks the moment the call really began: a call that waits for
   *  a slot behind other worlds' calls (main's llmGate) is timed from then, never through its wait. A runner that never
   *  calls it is timed from the ask. */
  llm: ((prompt: string, started?: () => void) => Promise<string | null>) | null
  cache: { get(h: string): Promise<string | null>; set(h: string, v: string): Promise<void> }
  excerpt: (file: string, line?: number) => Promise<string>
  /** Extra evidence for a building (commit subjects, docs lines, memory decisions), from main. Optional; a throw is ignored. */
  context?: (members: string[]) => Promise<Evidence[]>
  /** Per-excerpt cap, default 1200. */
  maxExcerptChars?: number
  /** The most command chars one prompt may take, default MAX_PROMPT_CHARS. */
  maxPromptChars?: number
  /** A part outside the grouping being labelled (an incremental re-label's untouched end of a line): its name and
   *  files, so a line-only batch can say what that end is. Optional; without it the end is named by its id. */
  part?: (id: string) => BatchEnd | undefined
  /** The clock a model call is timed with, in ms (default performance.now: monotonic, so a laptop that
   *  sleeps or a clock that is set mid-call does not make a quick failure look like a timeout). */
  now?: () => number
  /** The date, in ms since the epoch (default Date.now): how long ago a held reply was given (NOTHING_HOLD_MS). */
  wallNow?: () => number
  /** Who `llm` asks: the agent and model, from main. A held reply is one model's answer, so it is held under this
   *  name and never stops another agent or model from being asked. Read by each batch as it starts, so a switch made
   *  during a pass holds and serves its later batches under the new name (re-review N1). Optional, or answering
   *  undefined: unnamed, a labeller of its own. */
  heldBy?: () => string | undefined
  /** True once the world was removed: the pass asks nothing more, and a call cut short by the removal is neither a
   *  quick failure nor asked again. Optional (never stopped). */
  stopped?: () => boolean
  /** A scoped re-label's district names: only these districts' first batches are asked, built from the whole
   *  grouping exactly as a full pass builds them (same buildings, lines and prompt, so the same cached reply). No
   *  other batch is asked, and of the second chances only the one that can still name the district. Optional
   *  (every batch is asked). */
  firstBatchOf?: ReadonlySet<string>
  /** A building's floors as the world last saved them, by its id (FLOORSTAB): the files that stay keep their floors, and
   *  a model's reply only renames them (heldFloors). Optional, or answering undefined: the floors are built from scratch. */
  previousFloors?: (id: string) => PreviousFloors | undefined
}

/** A building's floors as the world last saved them, and the files it held then. */
export interface PreviousFloors {
  floors: readonly Floor[]
  members: readonly string[]
}

export const DEFAULT_MAX_EXCERPT_CHARS = 1200
/** Excerpt chars one batch may carry; each building of the batch gets an equal share of it. */
export const BATCH_EXCERPT_BUDGET = 24_000
/** Buildings per model call. A whole district in one call left most buildings undescribed: a big
 *  district's prompt did not fit at all, and a model asked about seven parts answered for two. */
export const BUILDINGS_PER_BATCH = 3
/** Lines described per building: its boundary lines first, then lines to other districts, then by id. */
export const EDGES_PER_BUILDING = 4
/** Lines per line-only batch: every line no building batch carried. Ten lines through two boundaries each, with
 *  real code excerpts in full (LINE_BATCH_EXCERPT_BUDGET), measure 19,145 command chars (worldLabel.test.ts),
 *  well under MAX_PROMPT_CHARS. Quote-heavy excerpts or long names drop second excerpts first; a batch that does
 *  not fit with each line's first excerpt is asked in halves. */
export const LINES_PER_BATCH = 10
/** Excerpts per line of a line-only batch: its boundaries, or for an import the importing file and the imported part's first file. */
const MAX_EXCERPTS_PER_LINE = 2
/** Excerpt chars a full line-only batch carries at most: every line's excerpts at LINE_EXCERPT_CHARS. */
export const LINE_BATCH_EXCERPT_BUDGET = 14_000
/** Per-excerpt cap in a line-only batch (the lines around a boundary, or the head of a file with its imports): an
 *  equal share of LINE_BATCH_EXCERPT_BUDGET per excerpt of a full batch. */
export const LINE_EXCERPT_CHARS = LINE_BATCH_EXCERPT_BUDGET / (LINES_PER_BATCH * MAX_EXCERPTS_PER_LINE)
/** Model calls in flight at once. */
export const LABEL_CONCURRENCY = 4
/** One model call's limit. A batch reply takes 30 to 60 s through the Claude Code CLI. */
export const LABEL_CALL_TIMEOUT_MS = 120_000
/** What main may spend on a labelling call before its CLI starts (the saved settings, the launch environment, the
 *  token proxy), on top of the CLI's own LABEL_CALL_TIMEOUT_MS. */
export const LABEL_PREP_ALLOWANCE_MS = 30_000
/** How long main's gate and the host each wait for one labelling call, both counted from the moment main starts it
 *  (llm-started): one figure, so a reply the CLI gives within its own limit is dropped by neither. */
export const LABEL_ANSWER_LIMIT_MS = LABEL_CALL_TIMEOUT_MS + LABEL_PREP_ALLOWANCE_MS
/** A call that brought nothing back after this long ran until it timed out (main's limit, or the host's):
 *  the model is slow or overloaded, so it is not asked again at once. A failure that came back sooner is. */
export const LABEL_SLOW_FAIL_MS = 30_000
/** A call that brought nothing back within this long reached no model (no agent, consent off, a refusal before
 *  any spawn): it costs no tokens. One that took longer reached a model process, and its prompt counts. Starting
 *  an agent CLI takes seconds, while a refusal is one IPC round trip to main: a second leaves room for a busy main
 *  (typing lag, a slow CI runner) without counting a refusal as spend. */
export const LABEL_NO_MODEL_MS = 1000
/** Calls that reached no model, with none reaching one, after which a pass stops asking: no agent is installed or
 *  consent is off, and every further call would be one more spawn or refusal for nothing. */
export const NO_MODEL_STRIKES = 2
/** How long a reply that described none of the parts it was asked about stands for its prompt (ASK #67 N3). It is
 *  kept in the cache beside the replies, as held, and a compile within this time takes it as the answer and asks
 *  nothing: a model that answers '{}' for a part would otherwise be asked about it on every compile. Its accepted
 *  fields (a district name, a glossary term) come back with it, so the world is the same as when it was given.
 *  Once this time has passed the prompt is asked again, so a part a model once left out is not left out for good. */
export const NOTHING_HOLD_MS = 24 * 60 * 60 * 1000
const MAX_EXCERPTS_PER_BUILDING = 3
/** Files of a line's from part read to find the one that imports its to part. */
const MAX_IMPORTER_SCAN = 12
const MAX_FILE_EXCERPTS = 2
const MAX_FLOORS = 12
const MAX_CLAIMS = 6
const MAX_NAME = 60
const MAX_LABEL = 120
const MAX_CLAIM_TEXT = 400
const MAX_GLOSSARY = 20
const MAX_GLOSSARY_DEF = 240
const MAX_LIST = 8
const MAX_ITEM = 40
const MAX_EVIDENCE = 5
const MAX_CARGO = 40

// ---------- model selection ----------

/** Cheapest sensible model: haiku for claude; the first catalog id with mini (codex) or flash (gemini). */
export function cheapModelFor(agent: ExecAgent, catalog: ModelCatalog | null): string | undefined {
  if (agent === 'claude') return 'haiku'
  const needle = agent === 'codex' ? 'mini' : 'flash'
  return catalog?.[agent].models.find((m) => m.id.toLowerCase().includes(needle))?.id
}

/**
 * The labelling model call. OBLIGATION for the wiring task: the caller must pass a `claudeExec`
 * and a `run` that route through the token proxy environment exactly as headless runs do today.
 * This module neither imports index.ts nor spawns anything itself; with no `run`, codex and gemini
 * resolve null. Never throws.
 */
export function makeWorldLlm(
  agent: ExecAgent,
  model: string | undefined,
  deps: { claudeExec?: ExecFn; run?: (req: ExecRequest) => Promise<ExecResult> } = {}
): (prompt: string) => Promise<string | null> {
  if (agent === 'claude') {
    // The prompt carries repository excerpts, so it goes on stdin, never on the command line
    // (endpoint scanners read command lines; source trips their credential-signature rules).
    return makeHeadlessDistiller({ model: model ?? 'haiku', exec: lumopolisClaudeExec(deps.claudeExec), timeoutMs: LABEL_CALL_TIMEOUT_MS, promptVia: 'stdin' })
  }
  const run = deps.run
  if (!run) return async () => null
  return async (prompt) => {
    try {
      const res = await run({ task: prompt, agent, model, ...LUMOPOLIS_RUN, timeoutMs: LABEL_CALL_TIMEOUT_MS, noPrimer: true })
      const out = res.ok ? res.output.trim() : ''
      return out === '' ? null : out
    } catch {
      return null
    }
  }
}

// ---------- code-derived fallback ----------

function basename(file: string): string {
  return file.slice(file.lastIndexOf('/') + 1)
}

function kindWords(kinds: BoundaryKind[]): string[] {
  return [...new Set(kinds.map((k) => KIND_WORD[k]))]
}

function fallbackTechLabel(b: GroupBuilding): string {
  if (b.boundaries.length > 0) return kindWords(b.boundaries.map((x) => x.kind)).slice(0, 3).join(' · ')
  const counts = new Map<string, number>()
  for (const f of b.members) {
    const base = basename(f)
    const i = base.lastIndexOf('.')
    if (i > 0) counts.set(base.slice(i + 1).toUpperCase(), (counts.get(base.slice(i + 1).toUpperCase()) ?? 0) + 1)
  }
  let best = ''
  let n = 0
  for (const [e, c] of [...counts].sort((a, z) => a[0].localeCompare(z[0]))) {
    if (c > n) {
      best = e
      n = c
    }
  }
  return best
}

function floorOf(file: string): Floor {
  const base = basename(file)
  const i = base.lastIndexOf('.')
  return { name: i > 0 ? base.slice(0, i) : base, tech: [], members: [file] }
}

/** A shared start of file names that groups them: four characters or more (look spec §9.3). */
const MIN_STEM_PREFIX = 4

/** One step of a member's path in the floor tree: a folder, a start of its name, or the file itself. */
interface FloorNode {
  /** What the floor is called: `sync/pull/` for a folder, `memory/cache*` for a name start (its folder first). */
  name: string
  kind: 'dir' | 'stem' | 'file'
  children: Map<string, FloorNode>
  /** Its files, in the building's order. */
  members: string[]
}

/** The starts of a file name at its word breaks (`memoryClient.test` gives `memory`, `memoryClient` and itself), the
 *  short ones left out. A break is a `-`, `_` or `.`, or a capital after a small letter or a digit. */
function stemPrefixes(stem: string): string[] {
  const out: string[] = []
  for (let i = MIN_STEM_PREFIX; i < stem.length; i++) {
    const c = stem[i]
    if (c === '-' || c === '_' || c === '.' || (/[A-Z]/.test(c) && /[a-z0-9]/.test(stem[i - 1]))) out.push(stem.slice(0, i))
  }
  if (stem.length >= MIN_STEM_PREFIX) out.push(stem)
  return out
}

function floorNode(name: string, kind: FloorNode['kind']): FloorNode {
  return { name, kind, children: new Map(), members: [] }
}

/** The tree of a building's files under its own folder: sub-folders, then shared name starts, then the files. */
function floorTree(members: string[]): FloorNode {
  const split = members.map((m) => m.split('/'))
  let common = split[0].length - 1
  for (const parts of split) {
    let i = 0
    while (i < common && i < parts.length - 1 && parts[i] === split[0][i]) i++
    common = i
  }
  const root = floorNode('', 'dir')
  members.forEach((m, n) => {
    const parts = split[n].slice(common)
    const base = parts[parts.length - 1]
    const stem = floorOf(base).name
    const dirs = parts.slice(0, -1)
    const steps: [string, FloorNode['kind'], string][] = [
      ...dirs.map((d, i): [string, FloorNode['kind'], string] => [`d:${d}`, 'dir', `${dirs.slice(0, i + 1).join('/')}/`]),
      ...stemPrefixes(stem).map((p): [string, FloorNode['kind'], string] => [`s:${p}`, 'stem', `${dirs.map((d) => `${d}/`).join('')}${p}*`]),
      [`f:${base}`, 'file', stem]
    ]
    let at = root
    at.members.push(m)
    for (const [key, kind, name] of steps) {
      let next = at.children.get(key)
      if (!next) {
        next = floorNode(name, kind)
        at.children.set(key, next)
      }
      next.members.push(m)
      at = next
    }
  })
  return root
}

/** A floor's name: a single file's own stem; a folder named down to the deepest folder holding all of it; a name start
 *  down to the longest one its files share. */
function floorName(node: FloorNode): string {
  if (node.members.length === 1) return floorOf(node.members[0]).name
  let at = node
  for (;;) {
    const only = at.children.size === 1 ? (at.children.values().next().value as FloorNode) : null
    if (!only || only.kind === 'file' || (at.kind === 'stem') !== (only.kind === 'stem')) return at.name
    at = only
  }
}

/** What a group of two or more files splits into: the parts below its single-child chain. Members are distinct paths,
 *  so the chain always ends at a node of two or more children before it reaches a file. */
function splitFloor(node: FloorNode): FloorNode[] {
  let at = node
  while (at.children.size === 1) at = at.children.values().next().value as FloorNode
  return [...at.children.values()]
}

/**
 * The floors the code alone gives a building (look spec §9.3). Up to MAX_FLOORS files, one floor each, named by its stem.
 * More, and the files are grouped by sub-folder, then by a shared start of their names (four characters or more); a group
 * bigger than `ceil(n / 12) * 2` files is split by its own folders and names, down to single files when nothing else
 * divides it; then the two neighbouring groups with the fewest files between them are merged, again and again, until
 * MAX_FLOORS are left. The files are taken in natural order (y2 before y10), so a range of numbered files is a true one.
 * A merged floor is named by its two groups (`index, keys`), by the first and last of three or more (`a – c`) when no
 * other floor's name sorts between them, or else by its first group and a count (`a + 2 more`); a file name two floors
 * share is told apart by its folders (`m03/index`). No floor is called "other",
 * and none holds more than the cap: each merge takes the smallest pair, and while more than 12 floors are left some
 * neighbouring pair fits the cap. With `previous`, the floors the building had are held instead (heldFloors).
 */
export function fallbackFloors(members: string[], previous?: PreviousFloors): Floor[] {
  return previous && previous.floors.length > 0 ? heldFloors(members, previous, null) : scratchFloors(members)
}

function scratchFloors(members: string[]): Floor[] {
  if (members.length <= MAX_FLOORS) return distinctNames(members.map(floorOf))
  const cap = Math.ceil(members.length / MAX_FLOORS) * 2
  const units: FloorNode[] = []
  const todo = splitFloor(floorTree([...members].sort(natural))).reverse()
  while (todo.length > 0) {
    const u = todo.pop() as FloorNode
    if (u.members.length > cap) todo.push(...splitFloor(u).reverse())
    else units.push(u)
  }
  return mergeFloors(distinctNames(units.map((u) => ({ name: floorName(u), tech: [], members: u.members }))))
}

/** A file's stem with its last `depth` folders (`m03/index`), or its whole path once it has no more folders to give. */
function pathName(file: string, depth: number): string {
  const dirs = file.split('/').slice(0, -1)
  return depth > dirs.length ? file : `${dirs.slice(-depth).join('/')}/${floorOf(file).name}`
}

/**
 * Floors with no name twice (review M-4). Only a single file's floor can repeat another's name (a folder's and a name
 * start's are named by their path, and end in "/" or "*"), so each repeated one takes as many of its folders as it needs
 * to be told apart, and its whole path when even that is not enough (index.ts and index.css side by side).
 */
function distinctNames(floors: Floor[]): Floor[] {
  const count = (names: readonly string[]): Map<string, number> => {
    const c = new Map<string, number>()
    for (const n of names) c.set(n, (c.get(n) ?? 0) + 1)
    return c
  }
  const first = count(floors.map((f) => f.name))
  let open = floors.flatMap((f, i) => ((first.get(f.name) as number) > 1 ? [i] : []))
  if (open.length === 0) return floors
  const out = floors.slice()
  for (let depth = 1; open.length > 0; depth++) {
    const names = open.map((i) => pathName(floors[i].members[0], depth))
    const now = count(names)
    open = open.filter((i, k) => {
      if ((now.get(names[k]) as number) > 1) return true
      out[i] = { ...floors[i], name: names[k] }
      return false
    })
  }
  return out
}

/** Natural order, numbers by value (y2 before y10), the same on every machine; names it calls equal ("y01", "y1") keep
 *  their code-point order. */
const NATURAL = new Intl.Collator('en', { numeric: true })
function natural(a: string, z: string): number {
  return NATURAL.compare(a, z) || Number(a > z) - Number(a < z)
}

/**
 * A merged floor's name: its two parts ("a, b"); the first and last of three or more ("a – c") when the run is a range,
 * every floor whose name sorts between its ends in it (`ranks` are the floors' places in natural name order); or else its
 * first part and how many more it holds ("a + 2 more"). Never a range it is not (review R2-3).
 */
function runName(names: readonly string[], ranks: readonly number[]): string {
  if (names.length === 1) return names[0]
  if (names.length === 2) return `${names[0]}, ${names[1]}`
  return ranks.every((r, i) => r === ranks[0] + i) ? `${names[0]} – ${names[names.length - 1]}` : `${names[0]} + ${names.length - 1} more`
}

/**
 * Merges neighbouring floors, the pair with the fewest files first (the leftmost of equals), until MAX_FLOORS are left.
 * A heap of neighbouring pairs keeps it O(n log n) on a building of thousands of files; a pair whose side changed since
 * it was pushed is skipped when it comes up.
 */
function mergeFloors(floors: Floor[]): Floor[] {
  const n = floors.length
  const size = floors.map((f) => f.members.length)
  const next = floors.map((_, i) => i + 1)
  const prev = floors.map((_, i) => i - 1)
  const last = floors.map((_, i) => i)
  const ver = floors.map(() => 0)
  const heap: [number, number, number, number, number][] = []
  const less = (a: [number, number, number, number, number], z: [number, number, number, number, number]): boolean => a[0] < z[0] || (a[0] === z[0] && a[1] < z[1])
  const push = (i: number): void => {
    const j = next[i]
    if (i < 0 || j >= n) return
    heap.push([size[i] + size[j], i, j, ver[i], ver[j]])
    for (let k = heap.length - 1; k > 0; ) {
      const up = (k - 1) >> 1
      if (!less(heap[k], heap[up])) break
      ;[heap[k], heap[up]] = [heap[up], heap[k]]
      k = up
    }
  }
  const pop = (): [number, number, number, number, number] => {
    const top = heap[0]
    heap[0] = heap[heap.length - 1]
    heap.pop()
    for (let k = 0; ; ) {
      const a = 2 * k + 1
      const z = a + 1
      let m = k
      if (a < heap.length && less(heap[a], heap[m])) m = a
      if (z < heap.length && less(heap[z], heap[m])) m = z
      if (m === k) break
      ;[heap[k], heap[m]] = [heap[m], heap[k]]
      k = m
    }
    return top
  }
  for (let i = 0; i < n - 1; i++) push(i)
  for (let left = n; left > MAX_FLOORS; ) {
    const [, i, j, vi, vj] = pop()
    if (next[i] !== j || ver[i] !== vi || ver[j] !== vj) continue
    // j joins i: i keeps its place, takes j's files and reaches j's next; every pair still holding either is stale.
    size[i] += size[j]
    last[i] = last[j]
    next[i] = next[j]
    if (next[j] < n) prev[next[j]] = i
    ver[i]++
    ver[j]++
    left--
    push(prev[i])
    push(i)
  }
  // The first floor is never merged into another; each run of merged floors is contiguous, from its first to its last.
  const rank = new Map([...floors.map((f) => f.name)].sort(natural).map((name, r) => [name, r]))
  const out: Floor[] = []
  for (let k = 0; k < n; k = next[k]) {
    const run = floors.slice(k, last[k] + 1)
    const names = run.map((f) => f.name)
    out.push({ name: runName(names, names.map((name) => rank.get(name) as number)), tech: [], members: run.flatMap((f) => f.members) })
  }
  return out
}

/**
 * The code's name for each group of a building's files (FLOORSTAB), as fallbackFloors names a merged floor: by the parts
 * of the building's file tree the group holds whole (a folder, a name start, a file), two of them side by side, a range
 * when no other part's name sorts between its ends, or the first and a count. A file on no group holds no part.
 */
function codeNames(groups: readonly (readonly string[])[], members: readonly string[]): string[] {
  const at = new Map<string, number>()
  groups.forEach((g, i) => g.forEach((m) => at.set(m, i)))
  const parts: string[][] = groups.map(() => [])
  const whole = (n: FloorNode): number | undefined => {
    const i = at.get(n.members[0])
    return i !== undefined && n.members.every((m) => at.get(m) === i) ? i : undefined
  }
  const walk = (n: FloorNode): void => {
    const i = whole(n)
    if (i !== undefined) parts[i].push(floorName(n))
    else for (const c of n.children.values()) walk(c)
  }
  const sorted = [...members].sort(natural)
  // Never empty: heldFloors calls this only for floors holding files (pinned by "FLOORSTAB property" in worldLabel.test.ts).
  if (sorted.length === 1) walk(floorTree(sorted))
  else for (const n of splitFloor(floorTree(sorted))) walk(n)
  const rank = new Map(parts.flat().sort(natural).map((name, r) => [name, r]))
  return parts.map((names) => (names.length === 0 ? '' : runName(names, names.map((name) => rank.get(name) as number))))
}

/**
 * A building's floors when it had floors before (FLOORSTAB), so that a file that stays keeps its floor.
 * KEEP: the previous floors in order, less the files the building no longer holds; a floor left with none is dropped,
 * the only way a floor changes storey. A file the previous floors left on no floor stays on none.
 * PLACE: each new file, in natural order, joins the floor holding most of its reference floor's files (its floor in the
 * model's `reply`, else the floor the code gives it from scratch), counted as files are placed, the lowest storey of
 * equals. A floor already holding the cap (`ceil(n / 12) * 2`) gives way to the next. With none left, the file starts a
 * new top floor while there are fewer than 12, or else joins the smallest floor, the lowest of equals.
 * RELABEL: each floor of the reply maps to the floor sharing most of its files (the lowest storey of equals), and a
 * floor takes the name and tech of the reply's floor mapped to it that shares most (the first of equals). A reply only
 * renames: it never moves a file. A floor no reply floor maps to keeps its name, unless the code named it and its files
 * changed: then the code names it again. No name is given twice: a reply's name first, then a kept one, and a floor
 * that loses its name to another is named by the code, and by its first file's folders when that is taken too.
 */
function heldFloors(members: readonly string[], previous: PreviousFloors, reply: readonly Floor[] | null): Floor[] {
  const now = new Set(members)
  const on = new Map<string, number>()
  const floors: { name: string; tech: string[]; members: string[]; was: Floor | null; changed: boolean }[] = []
  for (const f of previous.floors) {
    const left: string[] = []
    for (const m of f.members) {
      if (!now.has(m) || on.has(m)) continue
      on.set(m, floors.length)
      left.push(m)
    }
    if (left.length > 0) floors.push({ name: f.name, tech: f.tech, members: left, was: f, changed: left.length !== f.members.length })
  }
  const was = new Set([...previous.members, ...previous.floors.flatMap((f) => f.members)])
  const fresh = members.filter((m) => !was.has(m)).sort(natural)
  if (fresh.length > 0) {
    const cap = Math.ceil(members.length / MAX_FLOORS) * 2
    const ref = new Map<string, readonly string[]>()
    for (const f of [...(reply ?? [])].reverse()) for (const m of f.members) ref.set(m, f.members)
    let scratch: Map<string, readonly string[]> | null = null
    for (const m of fresh) {
      if (!ref.has(m)) {
        scratch ??= new Map(scratchFloors([...members]).flatMap((f) => f.members.map((x): [string, readonly string[]] => [x, f.members])))
        // scratchFloors puts every member on exactly one floor (pinned by "FLOORSTAB property" in worldLabel.test.ts).
        ref.set(m, scratch.get(m) as readonly string[])
      }
      const count = new Map<number, number>()
      for (const r of new Set(ref.get(m))) {
        const i = on.get(r)
        if (i !== undefined) count.set(i, (count.get(i) ?? 0) + 1)
      }
      const ranked = [...count].sort((a, z) => z[1] - a[1] || a[0] - z[0])
      let i = ranked.find(([k]) => floors[k].members.length < cap)?.[0]
      if (i === undefined && floors.length < MAX_FLOORS) {
        i = floors.length
        floors.push({ name: '', tech: [], members: [], was: null, changed: true })
      }
      if (i === undefined) {
        i = 0
        for (let k = 1; k < floors.length; k++) if (floors[k].members.length < floors[i].members.length) i = k
      }
      floors[i].members.push(m)
      floors[i].changed = true
      on.set(m, i)
    }
  }
  // The reply's name for each floor it maps to, and how many files that reply floor shares with it.
  const claim: (Floor | undefined)[] = floors.map(() => undefined)
  const shared = floors.map(() => 0)
  for (const f of reply ?? []) {
    let best = -1
    let most = 0
    const count = new Map<number, number>()
    for (const m of new Set(f.members)) {
      const i = on.get(m)
      if (i === undefined) continue
      const c = (count.get(i) ?? 0) + 1
      count.set(i, c)
      if (c > most || (c === most && i < best)) [best, most] = [i, c]
    }
    if (best >= 0 && most > shared[best]) [claim[best], shared[best]] = [f, most]
  }
  // A floor the code named before keeps that name only while its files are the same.
  let before: string[] | null = null
  let scratchBefore: Floor[] | null = null
  const codeNamed = (f: Floor): boolean => {
    if (f.tech.length > 0) return false
    const code = (before ??= codeNames(previous.floors.map((x) => x.members), [...was]))
    if (code[previous.floors.indexOf(f)] === f.name) return true
    const scratch = (scratchBefore ??= scratchFloors([...was]))
    return scratch.some((x) => x.name === f.name && JSON.stringify(x.members) === JSON.stringify(f.members))
  }
  const named: ({ name: string; tech: string[] } | null)[] = floors.map((f, i) => {
    const c = claim[i]
    if (c) return { name: c.name, tech: c.tech }
    return f.was && (!f.changed || !codeNamed(f.was)) ? { name: f.name, tech: f.tech } : null
  })
  const taken = new Set<string>()
  for (const pass of [(i: number) => claim[i] !== undefined, (i: number) => claim[i] === undefined]) {
    floors.forEach((_, i) => {
      const n = named[i]
      if (!pass(i) || !n) return
      if (taken.has(n.name)) named[i] = null
      else taken.add(n.name)
    })
  }
  const code = named.some((n) => n === null) ? codeNames(floors.map((f) => f.members), members) : []
  return floors.map((f, i) => {
    const n = named[i]
    if (n) return { name: n.name, tech: n.tech, members: f.members }
    let name = code[i]
    const dirs = f.members[0].split('/').length - 1
    for (let depth = 1; name === '' || taken.has(name); depth++) name = depth <= dirs + 1 ? pathName(f.members[0], depth) : `${f.members[0]} (${depth - dirs})`
    taken.add(name)
    return { name, tech: [], members: f.members }
  })
}

/**
 * True for the floors the code gave a building of more than MAX_FLOORS files before look spec §9.3: one floor per file
 * for the first 11, named by its stem, and every other file on one floor called "other". A saved world keeps them until
 * its next compile, which gives that building the new floors (compile.ts labelAll); floors a model wrote are never these.
 */
export function isLegacyOtherFloors(floors: readonly Floor[], members: readonly string[]): boolean {
  if (floors.length !== MAX_FLOORS || members.length <= MAX_FLOORS) return false
  const rest = floors[MAX_FLOORS - 1]
  const firsts = floors.slice(0, MAX_FLOORS - 1)
  return (
    rest.name === 'other' &&
    rest.tech.length === 0 &&
    JSON.stringify(rest.members) === JSON.stringify(members.slice(MAX_FLOORS - 1)) &&
    firsts.every((f, i) => JSON.stringify(f) === JSON.stringify(floorOf(members[i])))
  )
}

function fallbackBuilding(b: GroupBuilding, previous?: PreviousFloors): BuildingLabel {
  return { name: b.name, nameInferred: false, techLabel: fallbackTechLabel(b), how: [], why: [], stack: [], floors: fallbackFloors(b.members, previous) }
}

function fallbackEdge(e: GroupEdge): EdgeLabel {
  // Every identifier, in full: the line shows a short summary of them (shared/world/edgeText.ts)
  // and its card lists them all.
  const label = e.via.length === 0 ? 'imports' : [...new Set(e.via.map((v) => `${v.kind} ${v.key}`.slice(0, MAX_LABEL)))].join(', ')
  return {
    label,
    cargo: cargoOf(e.via.map((v) => v.kind)),
    how: [],
    why: [],
    tech: kindWords(e.via.map((v) => v.kind)),
    rate: ''
  }
}

// ---------- validation ----------

type Json = Record<string, unknown>
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const isStr = (v: unknown): v is string => typeof v === 'string'
const isArr = (v: unknown): v is unknown[] => Array.isArray(v)
const isStrArr = (v: unknown): v is string[] => Array.isArray(v) && v.every(isStr)
const cap = (s: string, n: number): string => s.trim().slice(0, n)

/** CJK stops end a sentence wherever they stand; the others only before a space or the end, past any closers. */
const CJK_STOPS = '。！？'
const STOPS = '.!?…'
const CLOSERS = `"')]}”’»」』`
/** Abbreviations whose full stop ends nothing: Latin ones in any case, titles only as written. */
const LATIN_ABBREVIATIONS = new Set(['vs', 'etc', 'approx'])
const TITLES = new Set(['Mr', 'Mrs', 'Ms', 'Dr', 'Prof', 'St', 'No', 'Inc', 'Ltd', 'Co', 'Jr', 'Sr'])
/** For prose: abbreviations that always have something after them, and ones that may end a sentence. */
const PREFIX_TITLES = new Set(['Mr', 'Mrs', 'Ms', 'Dr', 'Prof', 'St'])
const SUFFIX_TITLES = new Set(['Inc', 'Ltd', 'Co', 'Jr', 'Sr'])
const isLetter = (c: string): boolean => /\p{L}/u.test(c)

/** Whether the full stop at `dot` closes an abbreviation: the last dot of a dotted chain (U.S., e.g., a.k.a.) or a listed word. */
function abbreviation(s: string, dot: number): boolean {
  if (dot >= 2 && s[dot - 2] === '.' && isLetter(s[dot - 1])) return true
  let w = dot
  while (w > 0 && isLetter(s[w - 1])) w--
  const word = s.slice(w, dot)
  return TITLES.has(word) || LATIN_ABBREVIATIONS.has(word.toLowerCase())
}

/**
 * For prose, where an uncited second sentence must never get through: whether the single full stop at `dot`
 * leaves the sentence open, given the first character after it and its following spaces (`next`, '' at the end).
 * Only after an abbreviation: Mr., Dr., St., vs., e.g. and i.e. always; No. before a digit; and etc., approx.,
 * Inc., Ltd., Co., Jr., Sr. or a chain of single letters (U.S., a.k.a.) before a lowercase letter or a digit.
 * The look-back covers the dotted word before the stop only, so the scan stays linear.
 */
function continuesProse(s: string, dot: number, next: string): boolean {
  let w = dot
  while (w > 0 && (isLetter(s[w - 1]) || s[w - 1] === '.')) w--
  const word = s.slice(w, dot)
  const chain = /^(?:\p{L}\.)+\p{L}$/u.test(word)
  const lower = word.toLowerCase()
  if (PREFIX_TITLES.has(word) || lower === 'vs' || (chain && (lower === 'e.g' || lower === 'i.e'))) return true
  const digit = /\d/.test(next)
  if (word === 'No') return digit
  const suffix = chain || SUFFIX_TITLES.has(word) || lower === 'etc' || lower === 'approx'
  return suffix && (digit || /\p{Ll}/u.test(next))
}

/**
 * The index just past the first sentence's end (its stops and closers), or -1 when none starts at or before
 * `limit`. One pass, so a long run of stops costs linear time. A stop glued to the next character (a file name, a
 * version) ends nothing, and "!" and "?" always end one before a space. Leniently (names), a single "." does not
 * after an abbreviation, and a "." or "…" does not when a lowercase letter follows. Strictly (prose), every other
 * stop ends one unless `continuesProse` says the single "." closes an abbreviation the sentence goes on after.
 */
function sentenceEnd(s: string, limit = s.length, strict = false): number {
  for (let i = 0; i < s.length && i <= limit; i++) {
    if (CJK_STOPS.includes(s[i])) {
      let k = i + 1
      while (k < s.length && (CJK_STOPS.includes(s[k]) || CLOSERS.includes(s[k]))) k++
      return k
    }
    if (!STOPS.includes(s[i])) continue
    let j = i + 1
    while (j < s.length && STOPS.includes(s[j])) j++
    let k = j
    while (k < s.length && CLOSERS.includes(s[k])) k++
    let n = k
    while (n < s.length && /\s/.test(s[n])) n++
    const glued = n === k && n < s.length
    const single = j === i + 1 && s[i] === '.'
    // Only a stop that is not glued looks back, so each word is looked back over once at most.
    const open = (): boolean =>
      strict ? single && continuesProse(s, i, s.slice(n, n + 1)) : (single && abbreviation(s, i)) || (n < s.length && /\p{Ll}/u.test(s[n]))
    const ends = !glued && (/[!?]/.test(s.slice(i, j)) || !open())
    if (ends) return k
    i = j - 1
  }
  return -1
}

/** Prose keeps its first sentence, split strictly; one that ends past `limit` is cut by the cap anyway, so the scan stops there. */
function firstSentence(s: string, limit: number): string {
  const t = s.trim()
  const end = sentenceEnd(t, limit, true)
  return end < 0 ? t : t.slice(0, end)
}

/**
 * Names, labels and chips are not sentences, so they are never cut: one holding a sentence break is refused
 * (undefined, the code-derived value stays), and one lone closing full stop is taken off.
 */
function asName(s: string): string | undefined {
  const t = s.trim()
  const end = sentenceEnd(t)
  if (end === -1) return t
  if (end < t.length) return undefined
  return /(?:^|[^.!?…])\.$/.test(t) ? t.slice(0, -1).trimEnd() : t
}

/** How a cited value is fitted to its field: undefined or '' refuses it. */
type Fit = (s: string, n: number) => string | undefined
const prose = (s: string, n: number): string => cap(firstSentence(s, n), n)
const proseWords: Fit = (s, n) => capWords(firstSentence(s, n), n)
const named: Fit = (s, n) => {
  const t = asName(s)
  return t === undefined ? undefined : cap(t, n)
}

/**
 * At most `n` characters, cut at the last word boundary with an ellipsis, so a legend line never ends
 * mid-word; one word longer than the limit is cut at it. Text that fits is kept whole.
 */
function capWords(s: string, n: number): string {
  const t = s.trim()
  if (t.length <= n) return t
  // The ellipsis takes one character; a word that ends exactly at the room's end is whole.
  const room = t.slice(0, n - 1)
  const cut = /\s/.test(t[n - 1]) ? n - 1 : room.lastIndexOf(' ')
  const head = cut > 0 ? room.slice(0, cut) : room
  return `${head.replace(/[\s,;:.\-–—]+$/, '') || room}…`
}

/** Thrown inside one entity's validation: that entity's model output is dropped wholesale. */
class Reject extends Error {}

function parseReply(raw: string): Json | null {
  // Linear fence handling (a regex here backtracked badly on long whitespace runs).
  let t = raw.trim()
  if (t.startsWith('```')) {
    t = t.slice(3).replace(/^[a-z]*/i, '')
    const close = t.lastIndexOf('```')
    if (close >= 0) t = t.slice(0, close)
  }
  try {
    const v: unknown = JSON.parse(t.trim())
    return isObj(v) ? v : null
  } catch {
    return null
  }
}

/** A field that may be absent (undefined) but, when present, must have the right type. Model output
 *  is untrusted: only OWN properties count, so nothing is ever read through a prototype. */
function field<T>(o: Json, key: string, ok: (v: unknown) => v is T): T | undefined {
  const v = own(o, key)
  if (v === undefined) return undefined
  if (!ok(v)) throw new Reject()
  return v
}

function claimsFrom(o: Json, key: string, evidenceOf: ReadonlyMap<string, Evidence>): Claim[] | undefined {
  const arr = field(o, key, isArr)
  if (!arr) return undefined
  const out: Claim[] = []
  for (const item of arr) {
    const itemText = own(item, 'text')
    const itemEvidence = own(item, 'evidence')
    if (!isStr(itemText) || !isStrArr(itemEvidence)) throw new Reject()
    const labels = [...new Set(itemEvidence)]
    const text = prose(itemText, MAX_CLAIM_TEXT)
    // A claim citing nothing, or anything outside this batch, is dropped.
    if (labels.length === 0 || text === '' || labels.some((l) => !evidenceOf.has(l))) continue
    out.push({ text, state: 'inferred', evidence: labels.slice(0, MAX_EVIDENCE).map((l) => ({ ...(evidenceOf.get(l) as Evidence) })) })
    if (out.length === MAX_CLAIMS) break
  }
  return out
}

/** The valid evidence labels a `{ value, evidence }` field cites: only labels that were in this batch's prompt count. */
function citations(raw: unknown, evidenceOf: ReadonlyMap<string, Evidence>): string[] {
  const cites = own(raw, 'evidence')
  return isStrArr(cites) ? [...new Set(cites)].filter((l) => evidenceOf.has(l)) : []
}

/** A cited text field: `{ value: string, evidence: ["E1"] }`. A bare string, a wrong type, no valid citation, or a
 *  value its fit refuses: undefined (the caller keeps the code-derived value). */
function citedText(o: Json, key: string, max: number, ev: ReadonlyMap<string, Evidence>, fit: Fit): string | undefined {
  return citedOf(own(o, key), max, ev, fit)
}

function citedOf(raw: unknown, max: number, ev: ReadonlyMap<string, Evidence>, fit: Fit): string | undefined {
  const v = own(raw, 'value')
  if (!isStr(v) || v.trim() === '' || citations(raw, ev).length === 0) return undefined
  return fit(v, max) || undefined
}

function citedList(o: Json, key: string, ev: ReadonlyMap<string, Evidence>): string[] | undefined {
  const raw = own(o, key)
  const v = own(raw, 'value')
  return isStrArr(v) && citations(raw, ev).length > 0 ? shortList(v) : undefined
}

/** Chips kept whole: one too long for a chip (with room for a closing full stop) or holding a sentence break is dropped. */
function shortList(v: string[]): string[] {
  return v
    .map((x) => x.trim())
    .filter((x) => x.length <= MAX_ITEM + 1)
    .map(asName)
    .filter((x): x is string => x !== undefined && x !== '' && x.length <= MAX_ITEM)
    .slice(0, MAX_LIST)
}

function validBuilding(raw: unknown, b: GroupBuilding, ev: ReadonlyMap<string, Evidence>): Partial<BuildingLabel> | null {
  try {
    if (!isObj(raw)) throw new Reject()
    const out: Record<string, unknown> = {}
    const name = citedText(raw, 'name', MAX_NAME, ev, named)
    if (name !== undefined) {
      out.name = name
      out.nameInferred = name !== b.name
    }
    const techLabel = citedText(raw, 'techLabel', MAX_LABEL, ev, named)
    if (techLabel !== undefined) out.techLabel = techLabel
    const stack = citedList(raw, 'stack', ev)
    if (stack) out.stack = stack
    const how = claimsFrom(raw, 'how', ev)
    if (how) out.how = how
    const why = claimsFrom(raw, 'why', ev)
    if (why) out.why = why
    const floors = field(raw, 'floors', isArr)
    if (floors?.length) {
      const buildingMembers = new Set(b.members)
      const namedFloors = floors.slice(0, MAX_FLOORS).map((f): Floor | null => {
        if (!isObj(f)) throw new Reject()
        const members = own(f, 'members')
        if (!isStrArr(members) || members.some((m) => !buildingMembers.has(m))) {
          throw new Reject()
        }
        const name = citedText(f, 'name', MAX_NAME, ev, named)
        return name === undefined ? null : { name, tech: citedList(f, 'tech', ev) ?? [], members }
      })
      // Keep the full file-derived layout if any proposed floor lacks a cited name.
      if (namedFloors.every((f): f is Floor => f !== null)) out.floors = namedFloors
    }
    return out as Partial<BuildingLabel>
  } catch {
    return null
  }
}

function validEdge(raw: unknown, ev: ReadonlyMap<string, Evidence>): Partial<EdgeLabel> | null {
  try {
    if (!isObj(raw)) throw new Reject()
    const out: Record<string, unknown> = {}
    // The line's description and its technology chips cite an excerpt like every other field; uncited, the
    // identifiers the code found stay.
    const label = citedText(raw, 'label', MAX_LABEL, ev, prose)
    if (label !== undefined) out.label = label
    // The cargo names a line in the legend: cut at a word, never mid-word.
    const cargo = citedText(raw, 'cargo', MAX_CARGO, ev, proseWords)
    if (cargo !== undefined) out.cargo = cargo
    const rate = citedText(raw, 'rate', MAX_LABEL, ev, named)
    if (rate !== undefined) out.rate = rate
    const tech = citedList(raw, 'tech', ev)
    if (tech) out.tech = tech
    const how = claimsFrom(raw, 'how', ev)
    if (how) out.how = how
    const why = claimsFrom(raw, 'why', ev)
    if (why) out.why = why
    return out as Partial<EdgeLabel>
  } catch {
    return null
  }
}

function validDistrict(raw: unknown, ev: ReadonlyMap<string, Evidence>): { name?: string; subtitle?: string } | null {
  if (!isObj(raw)) return null
  const out: { name?: string; subtitle?: string } = {}
  const name = citedText(raw, 'name', MAX_NAME, ev, named)
  if (name !== undefined) out.name = name
  const sub = citedText(raw, 'subtitle', MAX_LABEL, ev, prose)
  if (sub !== undefined) out.subtitle = sub
  return out
}

// ---------- batching ----------

function boundaryRef(file: string, line: number): string {
  return `${file}:${line}`
}

/** `text` with every secret the memory write path's scanner finds replaced by `[REDACTED:<rule>]`, then cut to `max`
 *  characters. Redacting comes first: a key the cut would split in half no longer matches a rule. What is returned
 *  is what goes to the model AND what the map keeps as evidence (batch.excerpts become the evidence), so the scan
 *  belongs here, where every excerpt and every context line enters a batch. */
function safeText(text: string, max: number): string {
  return scanText(text).redacted.slice(0, max)
}

/** A file to excerpt: its head, or the lines around `line`. */
interface Candidate {
  file: string
  line?: number
}

/**
 * Reads candidates in order into `excerpts` (E-labelled in order) until `limit` are taken, skipping a read that
 * throws, an empty one, and one past `share` chars in all; returns the chars taken.
 */
async function takeExcerpts(candidates: Candidate[], limit: number, share: number, deps: LabelDeps, excerpts: BatchExcerpt[]): Promise<number> {
  const max = deps.maxExcerptChars ?? DEFAULT_MAX_EXCERPT_CHARS
  let used = 0
  let taken = 0
  for (const c of candidates) {
    if (taken === limit) break
    let text: string
    try {
      text = safeText(c.line === undefined ? await deps.excerpt(c.file) : await deps.excerpt(c.file, c.line), max)
    } catch {
      continue
    }
    if (text.trim() === '' || used + text.length > share) continue
    used += text.length
    taken++
    excerpts.push({ label: `E${excerpts.length + 1}`, ref: c.line === undefined ? c.file : boundaryRef(c.file, c.line), text })
  }
  return used
}

/** Up to 3 excerpts per building (first 2 files in sorted order, then first boundaries), E-labelled in order. */
async function collectExcerpts(buildings: GroupBuilding[], deps: LabelDeps): Promise<BatchExcerpt[]> {
  const max = deps.maxExcerptChars ?? DEFAULT_MAX_EXCERPT_CHARS
  const excerpts: BatchExcerpt[] = []
  // An equal share per building, so the last building of a batch has evidence to cite too.
  const share = Math.floor(BATCH_EXCERPT_BUDGET / Math.max(1, buildings.length))
  for (const b of buildings) {
    const sorted = [...b.members].sort()
    const candidates: Candidate[] = [
      ...sorted.slice(0, MAX_FILE_EXCERPTS).map((file) => ({ file })),
      ...b.boundaries.map((x) => ({ file: x.file, line: x.line })),
      ...sorted.slice(MAX_FILE_EXCERPTS).map((file) => ({ file }))
    ]
    let used = await takeExcerpts(candidates, MAX_EXCERPTS_PER_BUILDING, share, deps, excerpts)
    // Commits, docs and memory decisions about this building, when main supplies them. A hook that
    // throws costs only this evidence: the building is labelled from its file excerpts alone.
    if (deps.context) {
      try {
        for (const e of await deps.context(b.members)) {
          const text = safeText(e.excerpt ?? '', max)
          if (text.trim() === '' || used + text.length > share) continue
          used += text.length
          excerpts.push({ label: `E${excerpts.length + 1}`, ref: e.ref, text, ...(e.kind === 'file' ? {} : { kind: e.kind }) })
        }
      } catch {
        // file excerpts alone
      }
    }
  }
  return excerpts
}

/** A file's name without its extension; an `index` file is named by its folder ('' at the root). */
function stemOf(file: string): string {
  const parts = file.split('/')
  const base = (parts.pop() as string).replace(/\.[^.]*$/, '')
  return base === 'index' ? (parts.pop() ?? '') : base
}

/**
 * The from part's file that imports the to part: the first (sorted, of the first MAX_IMPORTER_SCAN) whose head
 * names a to file's stem as the last segment of a path. None found: the from part's first file, which an
 * import line's card would cite anyway. Undefined only for an end outside the grouping (no files).
 */
async function importerOf(from: string[], to: string[], read: Read): Promise<string | undefined> {
  const stems = [...new Set(to.map(stemOf))].filter((s) => s !== '')
  if (stems.length > 0) {
    for (const file of from.slice(0, MAX_IMPORTER_SCAN)) {
      let text: string
      try {
        text = await read(file)
      } catch {
        continue
      }
      if (stems.some((s) => ["'", '"', '.', '`'].some((q) => text.includes(`/${s}${q}`)))) return file
    }
  }
  return from[0]
}

/** An excerpt read; a line-only batch reads each file's head once (its lines' importer scans share files). */
type Read = (file: string, line?: number) => Promise<string>

/** What shows a line: the boundaries it runs through; an import line, the file that imports and the to part's first file. */
async function lineCandidates(e: GroupEdge, partOf: (id: string) => BatchEnd | undefined, read: Read): Promise<Candidate[]> {
  if (e.via.length > 0) return e.via.map((v) => ({ file: v.file, line: v.line }))
  const from = [...(partOf(e.from)?.members ?? [])].sort()
  const to = [...(partOf(e.to)?.members ?? [])].sort()
  const importer = await importerOf(from, to, read)
  return [...(importer === undefined ? [] : [{ file: importer }]), ...to.slice(0, 1).map((file) => ({ file }))]
}

/**
 * Up to MAX_EXCERPTS_PER_LINE excerpts per line of a line-only batch, each at most LINE_EXCERPT_CHARS, each ref once,
 * so at most LINE_BATCH_EXCERPT_BUDGET in all. Taken in rounds: every line's first excerpt, then every
 * line's second. The first `core` excerpts are the first round: trimming to fit drops second excerpts only, so every
 * line that has an excerpt keeps one of its own.
 */
async function collectLineExcerpts(
  edges: GroupEdge[],
  partOf: (id: string) => BatchEnd | undefined,
  deps: LabelDeps
): Promise<{ excerpts: BatchExcerpt[]; core: number }> {
  const max = Math.min(deps.maxExcerptChars ?? DEFAULT_MAX_EXCERPT_CHARS, LINE_EXCERPT_CHARS)
  const heads = new Map<string, Promise<string>>()
  const read: Read = (file, line) => {
    if (line !== undefined) return deps.excerpt(file, line)
    const known = heads.get(file)
    if (known) return known
    const text = deps.excerpt(file)
    heads.set(file, text)
    return text
  }
  const queues: Candidate[][] = []
  for (const e of edges) queues.push(await lineCandidates(e, partOf, read))
  const excerpts: BatchExcerpt[] = []
  const seen = new Set<string>()
  const at = edges.map(() => 0)
  let core = 0
  for (let round = 0; round < MAX_EXCERPTS_PER_LINE; round++) {
    for (let i = 0; i < queues.length; i++) {
      while (at[i] < queues[i].length) {
        const c = queues[i][at[i]++]
        const ref = c.line === undefined ? c.file : boundaryRef(c.file, c.line)
        if (seen.has(ref)) continue
        let text: string
        try {
          text = safeText(await read(c.file, c.line), max)
        } catch {
          continue
        }
        if (text.trim() === '') continue
        seen.add(ref)
        excerpts.push({ label: `E${excerpts.length + 1}`, ref, text })
        break
      }
    }
    if (round === 0) core = excerpts.length
  }
  return { excerpts, core }
}

/** One end of a line in a line-only batch; an end nothing knows is named by its id alone. */
function endOf(partOf: (id: string) => BatchEnd | undefined, id: string): BatchEnd {
  const b = partOf(id)
  return b ? { name: b.name, members: b.members } : { name: id, members: [] }
}

function sha(s: string): string {
  return createHash('sha256').update(s).digest('hex')
}

// ---------- labelWorld ----------

/** A map keyed by strings that came (in part) from a model: no prototype, so a key like `__proto__`
 *  or `constructor` is just a key, never a setter or an inherited value. */
const dict = <T>(): Record<string, T> => Object.create(null) as Record<string, T>

/** Glossary terms that would be dangerous or confusing as keys anywhere downstream: skipped. */
const RESERVED_TERMS = new Set(['__proto__', 'constructor', 'prototype'])

const emptyLabels = (): BatchResult => ({ districts: dict(), buildings: dict(), edges: dict(), glossary: dict(), tokens: 0 })

/** One model call: a slice of one district's buildings and the lines they own, or (with `parts`) lines alone. */
interface Planned {
  district: Grouping['districts'][number]
  buildings: GroupBuilding[]
  edges: GroupEdge[]
  /** The district's first batch: the only one whose district name counts. */
  first: boolean
  /** Set for a line-only batch (no buildings): every part of the grouping by id, to say what each line's ends are. */
  parts?: ReadonlyMap<string, GroupBuilding>
}

/**
 * Splits every district into batches of BUILDINGS_PER_BATCH, each with its buildings' EDGES_PER_BUILDING best
 * lines; then the district's other lines go in line-only batches of LINES_PER_BATCH, after every building batch.
 */
function planBatches(g: Grouping): Planned[] {
  const districtOf = new Map(g.buildings.map((b) => [b.id, b.districtId]))
  // A line rides with its from building; when from is outside this grouping (an incremental
  // re-label), with its to building. Both ends outside: not batched, the fallback is kept.
  const owned = new Map<string, GroupEdge[]>()
  for (const e of g.edges) {
    const owner = districtOf.has(e.from) ? e.from : e.to
    if (!districtOf.has(owner)) continue
    owned.set(owner, [...(owned.get(owner) ?? []), e])
  }
  const rank = (e: GroupEdge): number => (e.via.length > 0 ? 0 : districtOf.get(e.from) !== districtOf.get(e.to) ? 1 : 2)
  const ranked = (id: string): GroupEdge[] => [...(owned.get(id) ?? [])].sort((a, z) => rank(a) - rank(z) || edgeId(a).localeCompare(edgeId(z)))
  const parts = new Map(g.buildings.map((b) => [b.id, b]))
  const plan: Planned[] = []
  const lines: Planned[] = []
  for (const d of g.districts) {
    const buildings = g.buildings.filter((b) => b.districtId === d.id)
    const own = buildings.map((b) => ranked(b.id))
    // A district with no buildings is still asked once, for its name.
    for (let i = 0; i === 0 || i < buildings.length; i += BUILDINGS_PER_BATCH) {
      const edges = own.slice(i, i + BUILDINGS_PER_BATCH).flatMap((x) => x.slice(0, EDGES_PER_BUILDING))
      plan.push({ district: d, buildings: buildings.slice(i, i + BUILDINGS_PER_BATCH), edges, first: i === 0 })
    }
    const rest = own.flatMap((x) => x.slice(EDGES_PER_BUILDING))
    for (let i = 0; i < rest.length; i += LINES_PER_BATCH) lines.push({ district: d, buildings: [], edges: rest.slice(i, i + LINES_PER_BATCH), first: false, parts })
  }
  return [...plan, ...lines]
}

/** Runs `fn` over `items` with at most `n` in flight; results keep the items' order. `fn` never rejects. */
async function pool<T, R>(items: T[], n: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = []
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i])
    }
  }
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker))
  return out
}

/** One batch's labels; `failed`: a call brought back no reply it could read. 'retry': it threw or returned
 *  nothing in under LABEL_SLOW_FAIL_MS, or its reply was not JSON, so the batch is worth asking again; 'later': it
 *  ran until it timed out, or no model is reachable this pass (it was not sent), so it is not asked again this pass. */
interface BatchResult extends Labels { failed?: 'retry' | 'later' }

/** One labelling pass: the model call, and what its calls so far showed. */
interface Pass {
  llm: (prompt: string, started?: () => void) => Promise<string | null>
  /** Cache keys of every prompt sent to the model this pass. The second chance never sends one again: a batch of
   *  one building or one line, or a half already asked twice, cannot get smaller. */
  sent: Set<string>
  /** Calls that came back with nothing within LABEL_NO_MODEL_MS (they reached no model). */
  quick: number
  /** Some call reached a model: it answered, or took longer than LABEL_NO_MODEL_MS. */
  reached: boolean
  /** Second-chance batches not sent because their prompt was already sent this pass. */
  repeats: number
  /** Batches a held reply answered (NOTHING_HOLD_MS): not sent. */
  held: number
  /** Of those, the second-chance batches: not asked a second time. */
  heldAgain: number
  /** The world was removed (LabelDeps.stopped). */
  stopped: () => boolean
}

/** No model is reachable: NO_MODEL_STRIKES calls reached none, and none reached one. The pass stops asking. */
const noModel = (pass: Pass): boolean => !pass.reached && pass.quick >= NO_MODEL_STRIKES
/** The pass asks nothing more: no model is reachable, or the world was removed. */
const halted = (pass: Pass): boolean => pass.stopped() || noModel(pass)

/** One batch's own labels (only what its reply set) and the tokens its call cost. `second`: a second-chance batch,
 *  not sent when the same prompt was already sent this pass. */
async function labelBatch(p: Planned, deps: LabelDeps, pass: Pass, second = false): Promise<BatchResult> {
  const out = emptyLabels()
  // A removed world's pass saves nothing, so a batch it will not ask reads no excerpt either.
  if (pass.stopped()) return { ...out, failed: 'later' }
  const { buildings, parts } = p
  const partOf = (id: string): BatchEnd | undefined => parts?.get(id) ?? deps.part?.(id)
  const { excerpts: all, core } = parts ? await collectLineExcerpts(p.edges, partOf, deps) : { excerpts: await collectExcerpts(buildings, deps), core: 0 }
  const mk = (excerpts: BatchExcerpt[]): LabelBatch => ({
    district: { id: p.district.id, name: p.district.name },
    buildings: buildings.map((b) => ({
      id: b.id,
      name: b.name,
      members: b.members,
      boundaries: b.boundaries.map((x) => `${x.kind} ${x.key} (${x.side})`)
    })),
    edges: p.edges.map((e) => ({
      id: edgeId(e),
      from: e.from,
      to: e.to,
      via: e.via.map((v) => `${v.kind} ${v.key}`),
      ...(parts ? { ends: { from: endOf(partOf, e.from), to: endOf(partOf, e.to) } } : {})
    })),
    excerpts
  })
  const cap = deps.maxPromptChars ?? MAX_PROMPT_CHARS
  // Excerpts are dropped from the end until the prompt fits, down to the first `keep`.
  const fitWith = (fit: PromptFit, keep: number): { batch: LabelBatch; prompt: string; over: boolean } => {
    const excerpts = [...all]
    for (;;) {
      const batch = mk(excerpts)
      const prompt = buildLabelPrompt(batch, fit)
      const over = promptCommandChars(prompt) > cap
      if (!over || excerpts.length <= keep) return { batch, prompt, over }
      excerpts.pop()
    }
  }
  // A line-only batch keeps each line's first excerpt (`core`): a line with none of its own could not be described.
  let fitted = fitWith(FULL_FIT, core)
  // Still too big (long or quote-heavy names, a long file list, or a line batch's first excerpts): its halves are
  // asked instead, down to one building or one line, which is listed short (SHORT_FIT) with its excerpts back. One
  // building or one line fits that way even at the true worst (worldLabel.test.ts, M6); the size is checked again
  // after shortening, and a part still over (a lower maxPromptChars, or a later change) is not sent: the warning
  // names it.
  if (fitted.over) {
    if ((parts ? p.edges.length : buildings.length) > 1) return labelHalves(p, deps, pass, second)
    fitted = fitWith(SHORT_FIT, 0)
    if (fitted.over) {
      console.warn(`[world label] too big to ask even listed short: ${[...buildings.map((b) => b.id), ...p.edges.map(edgeId)].join(', ')}`)
      return out
    }
  }
  const { batch, prompt } = fitted
  const evidence = new Map<string, Evidence>(batch.excerpts.map((x) => [x.label, { kind: (x.kind ?? 'file') as EvidenceKind, ref: x.ref, excerpt: x.text }]))
  const key = sha(`${LABEL_PROMPT_VERSION}\n${prompt}`)
  // A line-only batch lists no buildings, so the district it is filed under is not its to name.
  const named = !parts
  // A reply counts when it described at least one part the batch asked about (a building or a line); a batch that
  // asks about none (a district with no buildings) counts any accepted field. One that described none of its parts
  // is not cached, and a cached one like it is a miss: its parts are asked again rather than hidden by the cache.
  const counts = (into: BatchResult, reply: Json): boolean =>
    applyReply(into, reply, batch, buildings, evidence, named) > 0 &&
    (buildings.length + p.edges.length === 0 || Object.keys(into.buildings).length + Object.keys(into.edges).length > 0)

  // A reply that described nothing is held under its own key, so the cache's replies stay replies, and under the
  // agent and model that gave it: what one model left undescribed another may describe (review I1).
  const by = deps.heldBy?.()
  const heldKey = by === undefined ? sha(`held\n${key}`) : sha(`held\n${by}\n${key}`)
  const wallNow = deps.wallNow ?? Date.now
  try {
    const hit = await deps.cache.get(key)
    const cached = hit === null ? null : parseReply(hit)
    const fromCache = emptyLabels()
    if (cached && counts(fromCache, cached)) return fromCache
    const held = heldReply(await deps.cache.get(heldKey), wallNow())
    if (held) {
      pass.held++
      if (second) pass.heldAgain++
      const fromHeld = emptyLabels()
      counts(fromHeld, held)
      return fromHeld
    }
  } catch {
    // a broken cache is a miss
  }
  if (second && pass.sent.has(key)) {
    pass.repeats++
    return out
  }
  if (halted(pass)) return { ...out, failed: 'later' }
  pass.sent.add(key)
  const clock = deps.now ?? (() => performance.now())
  // Timed from when the call began (LABEL_SLOW_FAIL_MS, LABEL_NO_MODEL_MS), never through a wait for a slot.
  let started = clock()
  let raw: string | null = null
  try {
    raw = await pass.llm(prompt, () => {
      started = clock()
    })
  } catch {
    raw = null
  }
  const took = clock() - started
  const timedOut = raw === null && took >= LABEL_SLOW_FAIL_MS
  // Tokens count for a call that reached a model: one that answered, or one that took longer than
  // LABEL_NO_MODEL_MS (the prompt alone). Nothing back at once (no agent, consent off) reached no model and costs nothing.
  if (raw !== null || took > LABEL_NO_MODEL_MS) {
    pass.reached = true
    out.tokens += estimateTokens(prompt) + estimateTokens(raw ?? '')
  } else if (!pass.stopped()) pass.quick++
  const reply = raw === null ? null : parseReply(raw)
  if (!reply) return { ...out, failed: timedOut || pass.stopped() ? 'later' : 'retry' }
  // A reply that counts is cached even if it left parts out: those get the second chance in smaller batches,
  // whose prompts differ and are cached on their own. The second chance is worked out from the reply whether it
  // came from the model or the cache, so every pass asks a left-out part again until it is described. A reply
  // that described none of its parts is not cached as a reply: it is held (NOTHING_HOLD_MS), and its parts get the
  // second chance too.
  if (!counts(out, reply)) {
    try {
      await deps.cache.set(heldKey, JSON.stringify({ heldAt: wallNow(), reply: raw }))
    } catch {
      // an unwritable cache only costs a repeat call next time
    }
    return out
  }
  try {
    await deps.cache.set(key, raw as string)
  } catch {
    // an unwritable cache only costs a repeat call next time
  }
  return out
}

/** The reply a held entry carries, while it is younger than NOTHING_HOLD_MS; null for a miss: none, the wrong shape, an
 *  unreadable reply, too old, or given after `now` (the clock was set back, so its age is unknown). */
function heldReply(entry: string | null, now: number): Json | null {
  if (entry === null) return null
  let v: unknown
  try {
    v = JSON.parse(entry)
  } catch {
    return null
  }
  if (!isObj(v) || typeof v.heldAt !== 'number' || typeof v.reply !== 'string') return null
  const age = now - v.heldAt
  return age >= 0 && age < NOTHING_HOLD_MS ? parseReply(v.reply) : null
}

/** A batch of `buildings` of `p`, with the lines of `p` they own: a line rides with its from building when that
 *  is in the batch, else with its to building. */
function subPlan(p: Planned, buildings: GroupBuilding[], first: boolean): Planned {
  const all = new Set(p.buildings.map((b) => b.id))
  const ids = new Set(buildings.map((b) => b.id))
  return { district: p.district, buildings, edges: p.edges.filter((e) => ids.has(e.from) || (!all.has(e.from) && ids.has(e.to))), first }
}

/** Labels a batch too big for one prompt as two smaller ones (its buildings, or a line-only batch's lines, cut in
 *  two), one after the other. */
async function labelHalves(p: Planned, deps: LabelDeps, pass: Pass, second: boolean): Promise<BatchResult> {
  const cut = Math.ceil((p.parts ? p.edges : p.buildings).length / 2)
  const [first, last]: Planned[] = p.parts
    ? [{ ...p, edges: p.edges.slice(0, cut) }, { ...p, edges: p.edges.slice(cut) }]
    : [subPlan(p, p.buildings.slice(0, cut), p.first), subPlan(p, p.buildings.slice(cut), false)]
  const out = emptyLabels()
  const a = await labelBatch(first, deps, pass, second)
  merge(out, a, p.district.id)
  // The model is slow, or none is reachable: the second half would only wait as long again, or not be sent. Its
  // buildings wait for the next compile.
  if (a.failed === 'later') return { ...out, failed: 'later' }
  const b = await labelBatch(last, deps, pass, second)
  merge(out, b, null)
  // Asked again whole: the half that worked is in the cache, so only the failed half calls the model.
  // A half that timed out stops the retry: the other half's quick failure is not worth a slow call.
  const failed = b.failed === 'later' ? 'later' : (a.failed ?? b.failed)
  return failed ? { ...out, failed } : out
}

/** A batch whose call failed quickly, or whose reply was not the JSON asked for, is asked once more, straight
 *  away, in the same pass: that is usually a one-off, and otherwise its buildings keep the code's names until
 *  the next compile. One that timed out is not: its buildings wait for the next compile; nor is one when no model
 *  is reachable. Both calls' tokens count. */
async function labelWithRetry(p: Planned, deps: LabelDeps, pass: Pass): Promise<BatchResult> {
  const first = await labelBatch(p, deps, pass)
  if (first.failed !== 'retry' || halted(pass)) return first
  console.warn(`[world label] batch retried: ${p.district.name}`)
  const again = await labelBatch(p, deps, pass)
  return { ...again, tokens: again.tokens + first.tokens }
}

/**
 * The second chance, once per pass, for a batch that did not time out: its parts its reply left out (or every
 * part, when it failed twice), in smaller batches. A building batch: one batch per building left out, with the
 * lines it owns that are left out too; the lines of buildings that were described, in one line-only batch. A
 * line-only batch: its lines left out, half the batch at a time. A batch whose prompt was already sent this pass
 * (one building or one line, or a half asked twice) is not sent again (labelBatch's `second`).
 */
function secondChance(p: Planned, r: BatchResult, parts: ReadonlyMap<string, GroupBuilding>): Planned[] {
  if (r.failed === 'later') return []
  const left = p.edges.filter((e) => !Object.hasOwn(r.edges, edgeId(e)))
  const chunks = (edges: GroupEdge[], size: number): Planned[] => {
    const out: Planned[] = []
    for (let i = 0; i < edges.length; i += size) out.push({ district: p.district, buildings: [], edges: edges.slice(i, i + size), first: false, parts })
    return out
  }
  if (p.parts) return chunks(left, Math.ceil(p.edges.length / 2))
  const missing = p.buildings.filter((b) => !Object.hasOwn(r.buildings, b.id))
  const asked = new Set<GroupEdge>()
  const own = missing.map((b) => {
    const s = subPlan(p, [b], p.first && b === p.buildings[0])
    const edges = s.edges.filter((e) => left.includes(e))
    for (const e of edges) asked.add(e)
    return { ...s, edges }
  })
  return [...own, ...chunks(left.filter((e) => !asked.has(e)), LINES_PER_BATCH)]
}

/** Merges one batch's labels into `into`; `district` names the district whose name it may set, if any. The
 *  first batch to define a glossary term wins. */
function merge(into: Labels, r: Labels, district: string | null): void {
  if (district !== null && Object.hasOwn(r.districts, district)) into.districts[district] = { ...into.districts[district], ...r.districts[district] }
  for (const [id, v] of Object.entries(r.buildings)) into.buildings[id] = { ...into.buildings[id], ...v }
  for (const [id, v] of Object.entries(r.edges)) into.edges[id] = { ...into.edges[id], ...v }
  for (const [term, def] of Object.entries(r.glossary)) if (!Object.hasOwn(into.glossary, term)) into.glossary[term] = def
  into.tokens += r.tokens
}

/** A part with no how and no why claim: its card says only what the code says. */
const bare = (x: { how: Claim[]; why: Claim[] }): boolean => x.how.length === 0 && x.why.length === 0

/** The labels the code alone gives: each district's folder name, each part's own name and floors (held from
 *  `previousFloors` where it had floors), each line's kinds. */
export function codeLabels(g: Grouping, previousFloors?: LabelDeps['previousFloors']): Labels {
  const labels: Labels = { districts: dict(), buildings: dict(), edges: dict(), glossary: dict(), tokens: 0 }
  for (const d of g.districts) labels.districts[d.id] = { name: d.name, subtitle: '' }
  for (const b of g.buildings) labels.buildings[b.id] = fallbackBuilding(b, previousFloors?.(b.id))
  for (const e of g.edges) labels.edges[edgeId(e)] = fallbackEdge(e)
  return labels
}

export async function labelWorld(g: Grouping, deps: LabelDeps): Promise<Labels> {
  const labels = codeLabels(g, deps.previousFloors)
  const llm = deps.llm
  if (!llm) return labels
  const codeFloors = new Map(g.buildings.map((b) => [b.id, labels.buildings[b.id].floors]))

  const only = deps.firstBatchOf
  const plan = planBatches(g).filter((p) => !only || (p.first && only.has(p.district.id)))
  const isStopped = deps.stopped
  const pass: Pass = { llm, sent: new Set(), quick: 0, reached: false, repeats: 0, held: 0, heldAgain: 0, stopped: () => isStopped?.() === true }
  const results = await pool(plan, LABEL_CONCURRENCY, (p) => labelWithRetry(p, deps, pass))
  // Merged in batch order whatever order the calls finished in, so the world is the same every run:
  // a district takes its first batch's name, and the first batch to define a glossary term wins.
  results.forEach((r, i) => merge(labels, r, plan[i].first ? plan[i].district.id : null))
  const parts = new Map(g.buildings.map((b) => [b.id, b]))
  // A scoped naming pass asks again only the batch that can still name the district (its first building alone):
  // a full pass names it the same way, and every other second chance would describe parts the caller drops.
  const again = halted(pass) ? [] : plan.flatMap((p, i) => secondChance(p, results[i], parts)).filter((p) => !only || p.first)
  const second = await pool(again, LABEL_CONCURRENCY, (p) => labelBatch(p, deps, pass, true))
  second.forEach((r, i) => merge(labels, r, again[i].first ? again[i].district.id : null))
  // A building that had floors keeps them: the model's floors only rename them, and place its new files (heldFloors).
  for (const b of g.buildings) {
    const l = labels.buildings[b.id]
    const was = l.floors === codeFloors.get(b.id) ? undefined : deps.previousFloors?.(b.id)
    if (was && was.floors.length > 0) labels.buildings[b.id] = { ...l, floors: heldFloors(b.members, was, l.floors) }
  }
  // One line per pass, so a run can show how much of the map is described.
  // A scoped naming pass counts only what its first batches carried.
  const counted = <T>(all: T[], of: (p: Planned) => T[]): T[] => (only ? [...new Set(plan.flatMap(of))] : all)
  const buildings = counted(g.buildings, (p) => p.buildings)
  const edges = counted(g.edges, (p) => p.edges)
  const left = buildings.filter((b) => bare(labels.buildings[b.id])).length
  const leftLines = edges.filter((e) => bare(labels.edges[edgeId(e)])).length
  const stopped = pass.stopped() ? '; the world was removed, the rest was not asked' : noModel(pass) ? '; no model reachable, the rest was not asked' : ''
  const held = pass.held > 0 ? `; ${pass.held} answered by a held reply that described nothing` : ''
  console.info(
    `[world label] left undescribed: ${left} of ${buildings.length} buildings, ${leftLines} of ${edges.length} lines (${again.length - pass.repeats - pass.heldAgain} batches asked a second time${held}${stopped})`
  )
  return labels
}

function own(o: unknown, key: string): unknown {
  return isObj(o) && Object.hasOwn(o, key) ? o[key] : undefined
}

/** Number of non-empty model fields kept (an all-dropped claim list is not a field). */
function countFields(v: object): number {
  return Object.values(v).filter((x) => !(Array.isArray(x) && x.length === 0)).length
}

function applyReply(
  labels: Labels,
  reply: Json,
  batch: LabelBatch,
  buildings: GroupBuilding[],
  evidence: ReadonlyMap<string, Evidence>,
  named: boolean
): number {
  let accepted = 0
  const dist = named ? validDistrict(own(reply, 'district'), evidence) : null
  if (dist) {
    labels.districts[batch.district.id] = { ...labels.districts[batch.district.id], ...dist }
    accepted += countFields(dist)
  }
  for (const b of buildings) {
    const raw = own(reply.buildings, b.id)
    if (raw === undefined) continue
    const v = validBuilding(raw, b, evidence)
    if (v) {
      labels.buildings[b.id] = { ...labels.buildings[b.id], ...v }
      accepted += countFields(v)
    }
  }
  for (const e of batch.edges) {
    const raw = own(reply.edges, e.id)
    if (raw === undefined) continue
    const v = validEdge(raw, evidence)
    if (v) {
      labels.edges[e.id] = { ...labels.edges[e.id], ...v }
      accepted += countFields(v)
    }
  }
  const glossary = own(reply, 'glossary')
  if (isObj(glossary)) {
    let n = 0
    for (const [term, def] of Object.entries(glossary)) {
      if (n === MAX_GLOSSARY) break
      // A definition citing no excerpt of this batch is dropped: there is no code-derived glossary value to keep.
      const text = citedOf(def, MAX_GLOSSARY_DEF, evidence, prose)
      if (text === undefined || term.trim() === '') continue
      const k = cap(term, MAX_NAME)
      if (RESERVED_TERMS.has(k)) continue
      n++
      if (!Object.hasOwn(labels.glossary, k)) {
        labels.glossary[k] = text
        accepted++
      }
    }
  }
  return accepted
}
