// codeGraph.ts — the native code-graph store: symbols + caller/callee edges over a repo,
// persisted, incrementally re-indexed, and queryable (explore / callers / callees / impact /
// search). Built on the pure codeGraphExtract heuristics + web-tree-sitter — no TS compiler,
// no external CodeGraph dependency.
//
// PER-REPO (v1.23): state is keyed by projectKey (projectKeyOf the repo root) so multiple repos
// coexist instead of clobbering one global store. Queries default to the ACTIVE repo (the last
// built), accept an explicit projectKey, or ALL_REPOS to union across every indexed repo — the
// last is what the cross-repo connection-miner and the memory<->code bridge read.
//
// Reference resolution is name-based (heuristic): a symbol's body is scanned for callable
// names, each resolved to a target symbol — same-file target preferred, else all same-named
// symbols. It over-approximates rather than misses, which is the right bias for blast-radius.

import * as fs from 'fs'
import * as fsp from 'fs/promises'
import * as path from 'path'
import { extractFile, extractReferences, languageForFile, type CodeSymbol, type SymbolKind, type FileExtract } from './codeGraphExtract'
import { extractFileTS } from './codeGraphTreeSitter'
import { isIndexableCodeFile, discoverRepoFiles, readProjectCode, repoListingNotes } from './codeIngest'
import { projectKeyOf } from './projectKey'
import { MAP_FILE_CAP } from './repoFileList'
import { confinedReader, insideReal } from './world/folderSafety'
import { sweepPause } from './sweepPause'
// A code-graph JSON is one object (not line-streamable), but reading a file past the V8 string limit
// as 'utf8' fatals uncatchably (see fileLines.ts). Guard the whole-file reads below with this cliff.
import { MAX_SINGLE_STRING_BYTES } from './fileLines'
import { saveGraphFile, removeOrphanGraphTemps, type SaveOutcome } from './graphSave'
export { _savesUnderWay } from './graphSave' // the number of graph files with a save under way (tests)

export interface CodeGraphEdge {
  from: string // caller symbol id
  to: string // callee symbol id
}
export interface SymbolRec extends CodeSymbol {
  id: string
  refs: string[] // callable names referenced in this symbol's body
}
export interface SymbolHit {
  id: string
  name: string
  kind: SymbolKind
  file: string
  startLine: number
  endLine: number
  lang: string
}
export interface CodeGraphStats {
  files: number
  symbols: number
  edges: number
  /** Set when a build was refused because another folder whose name differs only in letter case owns the project
   *  (W5-3): that folder's name (not its path). The counts are then the owner's graph, not this folder's. */
  caseVariantOf?: string
  /** A build whose graph could not be saved: the error code (1.63.5). Queries use the graph in memory; the next update
   *  saves it. */
  saveError?: string
}
export interface ExploreResult {
  symbol: SymbolHit
  source: string
  callers: SymbolHit[]
  callees: SymbolHit[]
  /** The project is still being indexed (W5-2): no folder is known yet to read `source` from, so it is empty. */
  indexing?: true
}
/** A code location a token resolves to (for the memory<->code bridge, C2). */
export interface ResolvedCode {
  symbols: SymbolHit[]
  files: string[]
}
/** A structured code anchor stamped onto a memory entry — the join key of the bridge (C2).
 *  Structured (not free text) so recall crosses memory<->code without traversing disjoint id
 *  spaces: a memory carries where it lives, and symbolHistory maps a symbol back to its memories. */
export interface CodeRef {
  file: string
  symbol?: string
  symbolId?: string
  projectKey?: string
}

/** Query sentinel: union across every indexed repo (cross-repo miner + bridge). */
export const ALL_REPOS = '*'

const GRAPH_FILE = 'code-graph.json' // the default (unkeyed) graph
const graphFileFor = (key: string): string => (key ? `code-graph-${key}.json` : GRAPH_FILE)
const GRAPH_FILE_RE = /^code-graph(?:-([0-9a-f]{16}))?\.json$/
/**
 * The saved graph's format. BUMP THIS whenever what a full build keeps changes, so every graph saved before is built
 * again. 2 (WP6, P19 and F09): an oversized file is kept as a path with no symbols, and a file whose real path leaves
 * its folder is never read. A graph saved before (no version) left the one out and could hold the other, and the world
 * compiles from it.
 */
export const CODE_GRAPH_VERSION = 2

interface GraphState {
  symbolsById: Map<string, SymbolRec>
  idsByFile: Map<string, string[]>
  idsByName: Map<string, string[]>
  idsByBasename: Map<string, string[]> // basename(file) -> symbol ids in that file (C2 bridge)
  fileImports: Map<string, string[]>
  /** Who calls whom, or null since a symbol came or went: built when something asks (edgesIn), never by an edit. */
  callEdges: CodeGraphEdge[] | null
  /** normFileKey(file) -> the file key in idsByFile: an O(1) lookup for paths spelled another way. */
  fileKeys: Map<string, string>
  /** Loaded from a graph saved in another format (CODE_GRAPH_VERSION): kept for the code tools until a full build
   *  replaces it, but never the project's whole graph. */
  stale: boolean
}
function newState(): GraphState {
  return {
    symbolsById: new Map(),
    idsByFile: new Map(),
    idsByName: new Map(),
    idsByBasename: new Map(),
    fileImports: new Map(),
    callEdges: null,
    fileKeys: new Map(),
    stale: false,
  }
}

let dir: string | null = null
const graphs = new Map<string, GraphState>()
/** Full builds under way, by project key (buildCodeGraph), with how many: two may overlap. */
const sweeping = new Map<string, number>()
/** A project's full builds under way (WP6 R3-2): the new graphs they fill, each swapped in once complete, and per path
 *  how many watcher re-indexes were applied meanwhile (W4-2), so a fill drops what it read of a path the watcher changed
 *  since. Registered before the listing (W5-4), so an edit made while it lists is in the graph it swaps in. */
interface Fill { states: Set<GraphState>; revisions: Map<string, number>; edits: number }
const filling = new Map<string, Fill>()
/** Per project, the last time its graph was set aside (W5-3: the pane opened another folder of its key): a build, a
 *  confinement or a rebuild that began before it installs nothing. */
const asides = new Map<string, number>()
/** Builds of a project in the order they were asked for (sweepfollow R-5), and the newest one installed: a build installs
 *  only when no build asked for after it has installed already, so of two builds of one project run side by side (a
 *  rebuild asked for while one is listing) the later request's graph is the one left, whichever listing comes back first. */
let buildSeq = 0
const installedSeq = new Map<string, number>()
let asideSeq = 0
/** Projects whose saved graph is waiting for, or under, the full build a load scheduled (W5-2). */
const rebuilding = new Set<string>()
/** Projects whose saved legacy graph was set aside because which folder it is cannot be told (W5-5): nothing builds them
 *  until a pane opens one, and Explore says they are not indexed yet, rather than find nothing. */
const unplaced = new Set<string>()
/** Runs the full build of a folder (index.ts: the world's paused background build), given at load; none in tests. */
let rebuildFn: ((root: string) => Promise<unknown> | void) | null = null
/** Rebuilds scheduled at load run one after another, never all at once. */
let rebuildChain: Promise<void> = Promise.resolve()
/** Graphs saved before this format, by project key, being confined to their projects before any query reads them
 *  (WP6 W4-1). Each job belongs to one initCodeGraph (loadGen): a later one discards it. */
const loading = new Map<string, Promise<void>>()
/** The last load's removal of temp files saves left (removeOrphanGraphTemps); codeGraphReady waits for it. */
let tempSweep: Promise<unknown> = Promise.resolve()
let loadGen = 0
/** The folder each project was built from (a build's deps.root, or the root saved with its graph): the bound of every
 *  read Explore makes (WP6 W4-3). Never derived from a graph path. */
const roots = new Map<string, string>()
/** The device of each project's folder (W7-4), the decimal of its stat's `dev`: saved with its graph and read back at
 *  load. A saved graph is removed only when its folder is gone and the nearest folder above it is on this device. */
const devs = new Map<string, string>()
/** How long a saved graph with no device recorded (saved before W7-4) is kept once its folder is gone (W7-5): the set
 *  of such files never grows (every save records one), and one removed too soon costs a build once its folder is back. */
export const NO_RECORD_KEEP_MS = 30 * 24 * 3_600_000
let activeKey = ''
/** How many times the user's work made a project the active one: a build the user started, or a folder the user opened
 *  joining a background build of it (activateAfter). A join activates only if nothing of the user's came after it. */
let userSeq = 0
/** What a query reads for a project with no graph: queries never register one. */
const EMPTY: GraphState = newState()
/** Persisted graph files a launch's initCodeGraph listed and has not read yet (1.64.5: they load after the first paint). */
let pendingFiles: Array<{ key: string; file: string }> = []

/** Every use of the graph goes through here first (each export that reads or changes it): whatever initCodeGraph listed
 *  and the background load has not read yet is read now, so no query, build, claim or save sees a half-loaded graph, and
 *  a build never has an old file loaded over the graph it just made. */
function finishLoad(key: string = activeKey): void {
  for (const p of pendingFiles) if (key === ALL_REPOS || p.key === key) loadGraphFile(p)
}

/** The repo key for a root path (stable, full-path derived). Empty string = the default graph. */
export function graphKeyForRoot(root: string): string {
  return projectKeyOf(root) ?? ''
}

function stateFor(key?: string): GraphState {
  const k = key ?? activeKey
  let s = graphs.get(k)
  if (!s) {
    s = newState()
    graphs.set(k, s)
  }
  return s
}
/** The graph a query reads (active/explicit), or EMPTY: unlike stateFor, it never registers one (WP6 W4-1: a graph
 *  being confined at load is not there yet, and a query must not put an empty one in its place). */
function readState(key?: string): GraphState {
  return graphs.get(key ?? activeKey) ?? EMPTY
}
/** States to READ for a query: ALL_REPOS → every graph; else the one (active/explicit). */
function readStates(key?: string): GraphState[] {
  if (key === ALL_REPOS) return [...graphs.values()]
  return [readState(key)]
}

function symbolId(file: string, name: string, startLine: number): string {
  return `${file}#${name}@${startLine}`
}
const toHit = (s: SymbolRec): SymbolHit => ({
  id: s.id, name: s.name, kind: s.kind, file: s.file, startLine: s.startLine, endLine: s.endLine, lang: s.lang,
})

const normFileKey = (p: string): string => p.replace(/\\/g, '/').toLowerCase()

function pushInto(map: Map<string, string[]>, key: string, id: string): void {
  const list = map.get(key) ?? []
  list.push(id)
  map.set(key, list)
}
function removeFrom(map: Map<string, string[]>, key: string, id: string): void {
  const list = map.get(key)
  if (!list) return
  const i = list.indexOf(id)
  if (i >= 0) list.splice(i, 1)
  if (list.length === 0) map.delete(key)
}

function addSymbolRec(st: GraphState, s: SymbolRec): void {
  st.callEdges = null
  st.symbolsById.set(s.id, s)
  pushInto(st.idsByFile, s.file, s.id)
  st.fileKeys.set(normFileKey(s.file), s.file)
  pushInto(st.idsByName, s.name, s.id)
  pushInto(st.idsByBasename, path.basename(s.file), s.id)
}

function removeFile(st: GraphState, file: string): void {
  const ids = st.idsByFile.get(file)
  if (ids) {
    st.callEdges = null
    for (const id of ids) {
      const s = st.symbolsById.get(id)
      st.symbolsById.delete(id)
      if (s) {
        removeFrom(st.idsByName, s.name, id)
        removeFrom(st.idsByBasename, path.basename(s.file), id)
      }
    }
    st.idsByFile.delete(file)
    if (st.fileKeys.get(normFileKey(file)) === file) st.fileKeys.delete(normFileKey(file))
  }
  st.fileImports.delete(file)
}

const isText = (v: unknown): v is string => typeof v === 'string'
/** A 1-based line number, as every extractor gives one. */
const isLine = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 1
/** Every kind a build gives a symbol (codeGraphExtract SymbolKind). A Record, so a kind added there fails to compile
 *  here until it is listed. */
const SYMBOL_KINDS: Record<SymbolKind, true> = {
  function: true, class: true, interface: true, type: true, const: true, enum: true, struct: true, trait: true,
  module: true, resource: true, variable: true, method: true,
}
const isKind = (v: unknown): v is SymbolKind => isText(v) && Object.prototype.hasOwnProperty.call(SYMBOL_KINDS, v)

/** Whether a saved symbol is one a build gives (WP6 R3-1, W4-4): each field of its type, a known kind, a line range
 *  that starts at line 1 or later and ends no earlier, and the id a build makes from its file, name and first line. */
function savedSymbol(v: unknown): v is SymbolRec {
  if (typeof v !== 'object' || v === null) return false
  const s = v as Record<string, unknown>
  if (!isText(s.file) || !isText(s.name) || !isKind(s.kind) || !isText(s.lang) || !isLine(s.startLine)) return false
  return isLine(s.endLine) && s.endLine >= s.startLine && s.id === symbolId(s.file, s.name, s.startLine) &&
    Array.isArray(s.refs) && s.refs.every(isText)
}

/** Whether a saved import entry is `[file, specifiers]`, as a build saves it (WP6 R3-1). */
function savedImport(v: unknown): v is [string, string[]] {
  return Array.isArray(v) && v.length === 2 && isText(v[0]) && Array.isArray(v[1]) && v[1].every(isText)
}

/** A saved graph's records, or null when it holds one a build never writes (WP6 R3-1, W4-4): a list that is not a
 *  list, a record of the wrong shape, a symbol id seen before, or a second import entry for one file (W5). Such a graph was not written by this code, so none of
 *  it is trusted: no record is picked out of it. */
function* savedRecords(data: { symbols?: unknown; imports?: unknown }): Generator<void, { symbols: SymbolRec[]; imports: Array<[string, string[]]> } | null> {
  // Without the imports check the outcome is the same, but only by accident: no JSON value but an array has a callable
  // .every, so the call throws into initCodeGraph's catch, which, like this refusal, logs nothing and builds nothing.
  if (!Array.isArray(data.symbols) || !Array.isArray(data.imports)) return null
  const ids = new Set<string>()
  for (const s of data.symbols) {
    if (!savedSymbol(s) || ids.has(s.id)) return null
    ids.add(s.id)
    if (ids.size % LOAD_SLICE === 0) yield
  }
  const files = new Set<string>()
  for (const i of data.imports) {
    if (!savedImport(i) || files.has(i[0])) return null // a build saves each file's imports once
    files.add(i[0])
  }
  return { symbols: data.symbols as SymbolRec[], imports: data.imports as Array<[string, string[]]> }
}

/** Load persisted graphs from `d`: the default `code-graph.json` plus every `code-graph-<key>.json`.
 *  What a saved graph is decided before any record of it is taken in or any edge built (WP6 W4-4):
 *  - another version (unknown or newer), or any record a build never writes (savedRecords): nothing is built from it,
 *    and the project has no graph until a build (the world lists the folder);
 *  - this format (CODE_GRAPH_VERSION): confined to the folder saved with it (confineSaved, W5), then the project's
 *    graph, current;
 *  - no version (saved before this format): confined to the project (confineSaved) before any query reads it, and
 *    stale: the code tools answer from it, and no reader that needs the whole project (the world's map) takes it until
 *    a full build replaces it, which the load schedules at once (`rebuild`, W5-2).
 *  `opts.rebuild` runs the full build of a folder; without it (tests) a load schedules none.
 *
 *  `opts.defer` (the launch only) lists the saved graphs without reading them. Reading them was the biggest single block
 *  between creating the window and its page loading (David's 20 graphs, 26 MB: ~960 ms), so at launch they load after the
 *  first paint (loadCodeGraphInBackground), or at once on the first use of the graph if that comes sooner (finishLoad).
 *  A reload (a Memory import) reads them at once, as before: a save from before the reload may still be under way, and a
 *  graph read later could be the file that save wrote rather than the one the import put there. At launch no save can be
 *  under way: every save loads the graphs first. */
export function initCodeGraph(d: string, opts: { rebuild?: (root: string) => Promise<unknown> | void; defer?: boolean } = {}): void {
  dir = d
  rebuildFn = opts.rebuild ?? null
  graphs.clear()
  loading.clear()
  roots.clear()
  devs.clear()
  rebuilding.clear()
  unplaced.clear()
  installedSeq.clear() // R-5's order holds within one load: a build asked for before a reload installs after it, as before
  ++loadGen
  dropWaitingSaves()
  pendingFiles = []
  activeKey = ''
  let names: string[] = []
  try {
    names = fs.readdirSync(d)
  } catch {
    return // no dir yet
  }
  tempSweep = removeOrphanGraphTemps(d, names)
  for (const name of names) {
    const m = GRAPH_FILE_RE.exec(name)
    if (m) pendingFiles.push({ key: m[1] ?? '', file: path.join(d, name) })
  }
  if (!opts.defer) finishLoad(ALL_REPOS)
}

/** Read one saved graph listed by initCodeGraph (as its load decides, above); a corrupt, missing or oversized file, or
 *  one no build wrote, is skipped. Only ever for the latest load: a later initCodeGraph drops what is still listed. */
function loadGraphFile(saved: { key: string; file: string }): void {
  const steps = loadSteps(saved)
  while (!steps.next().done) { /* all of it now */ }
}
/** The records of a saved graph taken in between two stops of loadSteps: 70,000 took half a second in one go. */
const LOAD_SLICE = 2000
/** loadGraphFile's work, stopping now and then for a caller that gives the event loop a turn there. Nothing of the graph
 *  is seen before the last step, which registers it and takes it off the list. */
function* loadSteps(saved: { key: string; file: string }): Generator<void, void> {
  const { key, file } = saved
  try {
    // A code-graph JSON past the V8 string limit would fatal the process on read (uncatchably —
    // this try/catch could NOT save it); skip it as if corrupt, and a later re-index rebuilds it.
    if (fs.statSync(file).size > MAX_SINGLE_STRING_BYTES) return
    const data = JSON.parse(fs.readFileSync(file, 'utf8')) as { version?: unknown; root?: unknown; dev?: unknown; symbols?: unknown; imports?: unknown } | null
    if (typeof data !== 'object' || data === null) return // not a graph at all: skipped as corrupt
    const legacy = data.version === undefined
    if (!legacy && data.version !== CODE_GRAPH_VERSION) return // another format: nothing is built from it
    yield
    const recs = yield* savedRecords(data)
    if (recs === null) return // it holds a record no build writes: nothing is built from it (W4-4)
    const st = newState()
    for (const s of recs.symbols) {
      addSymbolRec(st, s)
      if (st.symbolsById.size % LOAD_SLICE === 0) yield
    }
    for (const [f, imps] of recs.imports) st.fileImports.set(f, imps)
    // This format's graph names the folder it was built from, when that is a folder of this project: its paths are
    // confined to that folder, which then bounds Explore's reads (W4-3). Without one, as a legacy graph is.
    const root = !legacy && isText(data.root) && key !== '' && graphKeyForRoot(data.root) === key ? data.root : undefined
    st.stale = legacy
    if (root !== undefined) roots.set(key, root) // claimed at once: a pane that opens another folder outranks it (W5-3)
    if (isText(data.dev)) devs.set(key, data.dev) // the device its folder was on when it was saved (W7-4)
    confineSaved(key, st, loadGen, root)
  } catch {
    /* skip a corrupt graph file */
  } finally {
    pendingFiles = pendingFiles.filter((p) => p !== saved)
  }
}

/** Read the graphs initCodeGraph listed, a file at a time and each in slices, so the main thread (which pumps every terminal) is
 *  given back between them. Called once the window has painted; returns at once, before reading anything. A reload
 *  (initCodeGraph) stops it, and any use of the graph meanwhile reads the rest itself (finishLoad). */
export async function loadCodeGraphInBackground(): Promise<void> {
  const gen = loadGen
  while (pendingFiles.length) {
    const next = pendingFiles[0]
    const steps = loadSteps(next)
    do {
      await yieldToEventLoop()
      if (gen !== loadGen) return
    } while (pendingFiles.includes(next) && !steps.next().done) // a use of the graph meanwhile read it whole
  }
}

/** How many saved graph files are listed and not read yet. */
export function codeGraphFilesPending(): number {
  return pendingFiles.length
}

/** The folder of `file` keyed `key` (a graph path is the project's folder joined to the file's path in it), or null. */
function projectFolderOf(file: string, key: string): string | null {
  for (let at = path.dirname(file); ; ) {
    if (projectKeyOf(at) === key) return at
    const up = path.dirname(at)
    if (up === at) return null
    at = up
  }
}

/**
 * Confines a graph saved before this format to its project before any query reads it (WP6 W4-1). An older build
 * followed links, so its graph may hold a path that leads out of the project: every path whose real path is not inside
 * the real path of the project's folder is dropped (its symbols, imports and so its calls), and so is a path in none of
 * the project's folders (the unkeyed graph, `code-graph.json`, names no project: nothing of it is kept). Off the main
 * thread. Until it is done the project has no graph and reads as stale (graphStale); a build or a re-index waits for it.
 * Only what is left is installed, and only if the load it belongs to is still the latest and nothing has been built
 * for the project meanwhile.
 */
function confineSaved(key: string, st: GraphState, gen: number, savedRoot?: string): void {
  const epoch = asides.get(key)
  const job: Promise<void> = (async () => {
    const files = indexedFiles(st)
    const folders = new Map<string, Promise<string | null>>()
    const realFolder = (at: string): Promise<string | null> => {
      let real = folders.get(at)
      if (real === undefined) folders.set(at, (real = fsp.realpath(at).catch(() => null)))
      return real
    }
    // Each path's folder: the one saved with the graph, else the folder of its own path keyed `key`.
    const kept = await mapLimit(files, CONFINE_PARALLEL, async (file) => {
      const at = savedRoot ?? projectFolderOf(file, key)
      if (at === null) return null
      const [top, real] = await Promise.all([realFolder(at), fsp.realpath(file).catch(() => null)])
      return top !== null && real !== null && insideReal(top, real) ? at : null // gone, or out of its folder: dropped
    })
    files.forEach((file, i) => { if (kept[i] === null) removeFile(st, file) })
    const current = (): boolean => gen === loadGen && asides.get(key) === epoch && !graphs.has(key)
    const empty = st.symbolsById.size === 0 && st.fileImports.size === 0
    if (!current()) return
    if (!st.stale) {
      if (!empty) graphs.set(key, st)
      // Nothing of it is left (its files gone, or out of its folder): the folder saved with it, which claimed the key,
      // is built again (W5-2), so Explore says it is being indexed, never an empty answer with no build to come.
      else if (savedRoot !== undefined) scheduleRebuild(key, savedRoot, gen, epoch)
      return
    }
    if (empty) {
      // Nothing of a legacy graph is left (W7-5): when every folder its paths name was removed (removedFolder: with no
      // device recorded, once its file is NO_RECORD_KEEP_MS old), its saved file is removed too, as one of this format is
      // (W6-4), so no launch confines it again. Kept while a folder is there, or may be on a volume not mounted.
      const named = [...new Set(files.map((file) => projectFolderOf(file, key)).filter((at): at is string => at !== null))]
      if (named.length > 0 && (await everyRemoved(named, key)) && current()) {
        await fsp.unlink(path.join(dir as string, graphFileFor(key)))
      }
      return
    }
    // A legacy graph names no folder. Its paths name one (W5-5): more than one, or one beside another folder of the
    // same key (`repo` and `Repo` where names fold case), and which is the project is not known, so it is set aside.
    // Spellings of one folder (`Repo` and `repo` where the disk folds case) are one folder: grouped by real path (a
    // kept path's folder has one, so the null key never fills).
    const byReal = new Map<string | null, string>()
    for (const at of kept) {
      if (at === null) continue
      const real = await realFolder(at)
      if (!byReal.has(real)) byReal.set(real, at)
    }
    const named = [...byReal.values()]
    const alone = named.length === 1 && !(await hasSibling(named[0], key))
    if (current()) {
      if (alone) graphs.set(key, st)
      else unplaced.add(key)
    }
    // The full build of the one folder it names replaces it (W5-2): Explore reports the project as being indexed meanwhile.
    if (named.length === 1) scheduleRebuild(key, named[0], gen, epoch)
  })().catch(() => { /* a graph that cannot be confined is not installed */ }).finally(() => {
    if (loading.get(key) === job) loading.delete(key)
  })
  loading.set(key, job)
}

/** Whether every folder of `folders` of `key`'s saved graph was removed (removedFolder), each checked in turn. */
async function everyRemoved(folders: string[], key: string): Promise<boolean> {
  for (const at of folders) if (!(await removedFolder(at, key))) return false
  return true
}

/** Paths whose real path confineSaved checks at once: enough to keep libuv's pool busy, few enough not to flood it. */
const CONFINE_PARALLEL = 16

/** `fn` over `items`, at most `limit` at a time, in order. */
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i])
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return out
}

/** Whether `a` and `b` are one folder (one device and inode), whatever their spelling. False when either is gone. */
async function sameFolder(a: string, b: string): Promise<boolean> {
  try {
    const [x, y] = await Promise.all([fsp.stat(a, { bigint: true }), fsp.stat(b, { bigint: true })])
    return x.dev === y.dev && x.ino === y.ino
  } catch {
    return false
  }
}

/** Whether a folder beside `folder` that is not `folder` shares its key `key` (on a volume that tells case apart, where
 *  names fold case). */
async function hasSibling(folder: string, key: string): Promise<boolean> {
  const parent = path.dirname(folder)
  let names: string[]
  try {
    names = await fsp.readdir(parent)
  } catch {
    return false
  }
  for (const name of names) {
    const at = path.join(parent, name)
    if (graphKeyForRoot(at) === key && !(await sameFolder(at, folder))) return true
  }
  return false
}

/** Runs the full build of `root` a load scheduled for `key` (W5-2), after every one scheduled before it, unless a later
 *  load, a set-aside or a build of the project came first. */
function scheduleRebuild(key: string, root: string, gen: number, epoch: number | undefined): void {
  const run = rebuildFn
  if (run === null) return
  rebuilding.add(key)
  // Nothing has replaced the saved graph since the load: no later load, set-aside or build of the project.
  const pending = (): boolean => gen === loadGen && asides.get(key) === epoch && graphs.get(key)?.stale !== false
  rebuildChain = rebuildChain.then(async () => {
    try {
      if (!pending()) return
      // The folder the pane opened meanwhile is the one built (W5-3: it outranks the folder the graph's paths name).
      const at = roots.get(key) ?? root
      await run(at)
      // A folder that was removed (not one that cannot be read, W6-4) built nothing: its saved graph is removed, so the
      // next launch does not build it again, and again. One on a volume that is not mounted is kept (W7-4).
      if (pending() && (await removedFolder(at, key)) && pending()) await fsp.unlink(path.join(dir as string, graphFileFor(key)))
    } catch {
      /* the stale graph stays; the world builds it again when it opens */
    } finally {
      if (gen === loadGen) rebuilding.delete(key)
    }
  })
}

/** Whether `key`'s root is claimed by `root` (W5-3): the first folder to name it claims it, and only that folder (or
 *  the same folder spelled otherwise) is let through after; the pane's folder outranks every claim (openedInPane).
 *  Synchronous unless a different spelling must be checked on disk, so a build lists with no extra turn of the loop. */
function claimRoot(key: string, root: string): boolean | Promise<boolean> {
  const cur = roots.get(key)
  if (cur === undefined) {
    roots.set(key, root)
    return true
  }
  return cur === root || claimFrom(key, cur, root)
}

/** Whether `root`, spelled otherwise than `cur` (the folder that claimed `key`), may build it (W5-3): when it is `cur`'s
 *  folder, or when `cur` is gone (renamed in case, or deleted), and the claim then passes to `root` unless another
 *  folder took it meanwhile. A folder that is there but cannot be checked keeps its claim (it fails closed). */
async function claimFrom(key: string, cur: string, root: string): Promise<boolean> {
  if (await sameFolder(cur, root)) return true
  if (!(await isGone(cur)) || roots.get(key) !== cur) return false
  roots.set(key, root)
  return true
}

/** Whether nothing is at `p`: a folder that cannot be read is there. */
function isGone(p: string): Promise<boolean> {
  return fsp.access(p).then(() => false, (e: NodeJS.ErrnoException) => e.code === 'ENOENT')
}

/**
 * Whether the folder `p` of `key`'s saved graph was removed (W7-4), not just out of reach: it is gone, and the nearest
 * folder above it that is there is on the device recorded for `key` (devs). Volumes are compared, not paths: an
 * unmounted volume's mount point (/media/usb, /mnt/data) is usually still there, empty, on another device, and
 * /Volumes/Ext is not there at all; a drive taken out or a share that cannot be reached leaves nothing above the folder
 * (the walk ends at its root). In each the graph is kept. With no device recorded (saved before W7-4) the graph is kept
 * until its saved file is NO_RECORD_KEEP_MS old (W7-5): which volume its folder was on is not known, so it is not guessed.
 */
async function removedFolder(p: string, key: string): Promise<boolean> {
  if (!(await isGone(p))) return false
  const near = await nearestDevice(path.dirname(path.resolve(p)))
  if (near === null) return false
  const dev = devs.get(key)
  if (dev !== undefined) return near === dev
  return (await savedAge(key)) > NO_RECORD_KEEP_MS
}

/** The device of `at`, or of the nearest folder above it that is there (W7-4); null when none is (a drive or share
 *  root that is not there) or one cannot be checked. */
async function nearestDevice(at: string): Promise<string | null> {
  for (;;) {
    const dev = await fsp.stat(at, { bigint: true }).then(
      (s) => String(s.dev),
      (e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? undefined : null),
    )
    if (dev !== undefined) return dev
    const up = path.dirname(at)
    if (up === at) return null
    at = up
  }
}

/** How long ago `key`'s saved graph was written; 0 when its file cannot be checked (W7-5). */
function savedAge(key: string): Promise<number> {
  return fsp.stat(path.join(dir as string, graphFileFor(key))).then((s) => Date.now() - s.mtimeMs, () => 0)
}

/** The device of the folder `root` (W7-4), recorded for `key`; the one recorded before when its stat fails, or does not
 *  answer within GRAPH_LOAD_WAIT_MS (a hung mount). */
async function deviceOf(root: string, key: string): Promise<string | undefined> {
  const dev = await within(fsp.stat(root, { bigint: true }).then((s) => String(s.dev), () => undefined), GRAPH_LOAD_WAIT_MS, undefined)
  if (dev !== undefined) devs.set(key, dev)
  return devs.get(key)
}

/**
 * The pane opened `root` (W5-3): its folder is the project's, whatever claimed the key before. When another folder of
 * the same key had claimed it (`Repo` before `repo`), that folder's graph is set aside (nothing of it is read, saved or
 * installed by a build or a load under way), and the world's build of `root` replaces it; that folder's watcher events
 * and builds are refused from then on (claimRoot).
 */
export async function openedInPane(root: string, ms: number = GRAPH_LOAD_WAIT_MS): Promise<void> {
  finishLoad(graphKeyForRoot(root))
  const key = graphKeyForRoot(root)
  if (key === '') return
  const cur = roots.get(key)
  roots.set(key, root)
  // A spelling not known to be the same folder within `ms` (a hung mount) is taken as another: the graph is built
  // again from the pane's folder, which is never wrong, only slower.
  if (cur === undefined || cur === root || (await within(sameFolder(cur, root), ms, false))) return
  graphs.delete(key)
  loading.delete(key)
  filling.delete(key)
  rebuilding.delete(key)
  asides.set(key, ++asideSeq)
}

/**
 * Resolves true once `projectKey`'s saved graph is confined (confineSaved), or false after `ms` if it is not done (a
 * realpath on a hung mount): a reader then goes on as for a stale graph (graphStale stays true until it is done).
 */
export function graphLoaded(projectKey: string, ms: number): Promise<boolean> {
  finishLoad(projectKey)
  const job = loading.get(projectKey)
  return job === undefined ? Promise.resolve(true) : within(job.then(() => true), ms, false)
}

/** What `p` gives, or `late` once `ms` pass first. `p` never rejects. */
function within<T>(p: Promise<T>, ms: number, late: T): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(late), ms)
    void p.then((v) => {
      clearTimeout(timer)
      resolve(v)
    })
  })
}

/** How long the world waits for a saved graph's confinement before it lists the folder itself (graphLoaded). */
export const GRAPH_LOAD_WAIT_MS = 3000

/** Whether `a` and `b` are one folder on disk (sameFolder), or false once GRAPH_LOAD_WAIT_MS pass first: index.ts asks
 *  it of two spellings of one key (`C:\App` and `c:\app`), which build once when they are one folder (W7-3). */
export function oneFolder(a: string, b: string): Promise<boolean> {
  return within(sameFolder(a, b), GRAPH_LOAD_WAIT_MS, false)
}

/** Whether Explore should say `key` is being indexed: no folder is known yet to read its source from, and a load, a
 *  scheduled rebuild or a full build of it is under way (W5-2). */
function indexingNow(key: string): boolean {
  return roots.get(key) === undefined && (loading.has(key) || rebuilding.has(key) || sweeping.has(key))
}

/** Explore's answer when a project has no graph to answer from yet: one is being loaded or built (`indexing`), or its
 *  saved graph was set aside until a pane opens the project (`not-indexed`, W5-5). */
export interface ExploreWaiting {
  waiting: 'indexing' | 'not-indexed'
}

/** Why `projectKey` has no graph to answer from, or null when it has one or nothing is pending for it. */
export function graphWaiting(projectKey: string = activeKey): ExploreWaiting['waiting'] | null {
  finishLoad(projectKey)
  if (graphs.has(projectKey)) return null
  if (loading.has(projectKey) || rebuilding.has(projectKey) || sweeping.has(projectKey)) return 'indexing'
  return unplaced.has(projectKey) ? 'not-indexed' : null
}

/** Explore as the panel and agents get it: its answer, else why the active project has none yet (W5-2, W5-5), so a
 *  project without a graph is never answered with nothing as if it had been searched. */
export async function exploreOrWaiting(query: string): Promise<ExploreResult | ExploreWaiting | null> {
  const found = await codeExplore(query)
  const waiting = found === null && query.trim() !== '' ? graphWaiting() : null
  return waiting === null ? found : { waiting }
}

/** Resolves once every saved graph being confined at load (confineSaved) is done. A test seam: production waits per
 *  project, bounded (graphLoaded). */
export function codeGraphReady(): Promise<void> {
  finishLoad(ALL_REPOS)
  return Promise.all([...loading.values(), tempSweep]).then(() => undefined)
}

// Kinds you don't CALL — an interface/type/IaC name followed by `(` is a type annotation, a
// generic, or a cast, not a call, so resolving a reference to one is a false edge. (Classes and
// structs stay: `new Foo()` is a real construction edge.)
const NON_CALLABLE: ReadonlySet<string> = new Set(['interface', 'type', 'variable', 'resource', 'module'])

/** Re-resolve every symbol's reference names into caller→callee edges for one repo.
 *
 *  This was 1,951 ms of BLOCKED MAIN THREAD on David's real graph (61,696 symbols → 634,881 edges),
 *  and it runs at launch AND on every file save. Nearly all of it went into one global
 *  `Set<`${s.id}\0${t}`>`: 2,088,218 adds of ~300-char keys, hashing ~600 MB of transient string and
 *  retaining ~140 MB at peak.
 *
 *  That Set was global to answer a question that is purely LOCAL. The outer loop visits each source
 *  symbol exactly once, so `s.id` can never collide across iterations; and `idsByName` is keyed by
 *  symbol NAME (see pushInto below), so two DIFFERENT ref names can never resolve to the same target
 *  id. The only duplicate a symbol can produce is the same ref name repeated in its own `s.refs` —
 *  and real code does that constantly (`['ArgumentNullException','nameof','ArgumentNullException',
 *  'nameof']` is a verbatim record from the store). So: dedup the refs locally, drop the global Set,
 *  and fuse the three .filter() passes into one loop over reused scratch arrays.
 *
 *  MEASURED on the real 42 MB graph, old vs new: 1,951 ms -> 176 ms (11.1x), 634,881 edges both
 *  ways, IDENTICAL AS A LIST — same edges, same order. Order matters: the graph is persisted. */
function edgesIn(st: GraphState): CodeGraphEdge[] {
  if (st.callEdges !== null) return st.callEdges
  sweepCounters.edgeBuilds++
  const edges: CodeGraphEdge[] = (st.callEdges = [])
  const sameFile: string[] = []   // scratch, reused across every (symbol, ref) pair
  const other: string[] = []
  for (const s of st.symbolsById.values()) {
    // A Set only when there's something to dedup — most symbols have 0-1 refs and shouldn't pay.
    const refs = s.refs.length > 1 ? new Set(s.refs) : s.refs
    for (const ref of refs) {
      const named = st.idsByName.get(ref)
      if (!named) continue
      sameFile.length = 0
      other.length = 0
      for (const id of named) {
        if (id === s.id) continue                          // never an edge to yourself
        const c = st.symbolsById.get(id)!
        if (NON_CALLABLE.has(c.kind)) continue             // a type name before `(` is not a call
        if (c.file === s.file) sameFile.push(id)
        else other.push(id)
      }
      // Same-file definitions win outright; only when there are none do cross-file ones count.
      for (const t of (sameFile.length ? sameFile : other)) edges.push({ from: s.id, to: t })
    }
  }
  return edges
}

/** Store a FileExtract's symbols + imports. Per-symbol refs come from the AST extractor
 *  (sym.refs) when present, else are derived from the sliced body text (heuristic path). */
function indexExtract(st: GraphState, ex: FileExtract, content: string): number {
  const lines = content.split('\n')
  for (const sym of ex.symbols) {
    const refs = sym.refs ?? extractReferences(lines.slice(sym.startLine - 1, sym.endLine).join('\n'))
    addSymbolRec(st, { ...sym, id: symbolId(sym.file, sym.name, sym.startLine), refs })
  }
  // Every indexed file is recorded, even with no imports, so a snapshot lists symbol-less files too.
  st.fileImports.set(ex.file, ex.imports)
  return ex.symbols.length
}

/** Index (or re-index) one file's content via the heuristic extractor, pruning its prior symbols.
 *  Synchronous — used by the incremental single-file path and tests. */
export function indexFileContent(file: string, content: string, projectKey?: string): number {
  finishLoad(projectKey)
  const st = stateFor(projectKey)
  removeFile(st, file)
  const ex = extractFile(file, content)
  return ex ? indexExtract(st, ex, content) : 0
}

/** Incremental single-file re-index: index + persist (one repo). */
export async function reindexFile(file: string, content: string, projectKey?: string): Promise<number> {
  finishLoad(projectKey)
  const key = projectKey ?? activeKey
  const n = indexFileContent(file, content, key)
  await persistCodeGraph(key)
  return n
}

export interface CodeGraphDeps {
  listFiles: () => Promise<string[]>
  readFile: (file: string) => Promise<string>
  /** Asked at each yield boundary of a sweep (HP-3): the loop governor's whenNotShed, which holds the sweep while
   *  the main thread is starved (capped, fails open). A throw is ignored: the sweep goes on. */
  pause?: () => Promise<unknown>
  /** The project's folder: the bound of Explore's reads of this graph (WP6 W4-3), saved with it. */
  root?: string
  /** A build nobody asked for (the rebuild a load schedules, W6-1; the watcher's full re-sweep, W7-1): it never makes
   *  its project the active one. */
  background?: boolean
}

/** HP-3: a file longer than this is left out of the graph. Its tree-sitter parse is one unbroken block on the main
 *  thread (the sweep yields between files, never inside one), and a generated or vendored file this size is not code
 *  anyone navigates. 512 KB of source. Override in KB with TERMPOLIS_CODE_GRAPH_FILE_CAP; 0 turns the cap off. */
export const MAX_GRAPH_FILE_CHARS = 512 * 1024

export function maxGraphFileChars(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.TERMPOLIS_CODE_GRAPH_FILE_CAP
  if (raw === undefined || raw.trim() === '') return MAX_GRAPH_FILE_CHARS
  const kb = Number(raw)
  if (!Number.isFinite(kb) || kb < 0) return MAX_GRAPH_FILE_CHARS
  return kb === 0 ? Infinity : kb * 1024
}

/** What the full sweeps did since start-up: files parsed, files left out for size, governor asks, and
 *  how many times a graph's call edges were built (edgesIn). */
export interface CodeGraphSweepCounters { parsed: number; skippedLarge: number; pauses: number; edgeBuilds: number }
const sweepCounters: CodeGraphSweepCounters = { parsed: 0, skippedLarge: 0, pauses: 0, edgeBuilds: 0 }

export function codeGraphSweepCounters(): CodeGraphSweepCounters {
  return { ...sweepCounters }
}

/**
 * Hand the event loop back mid-sweep.
 *
 * This is NOT belt-and-braces — it is the whole reason the sweep is survivable. `await` on an
 * ALREADY-RESOLVED promise queues a MICROTASK, and Node drains the microtask queue to completion
 * before the event loop advances. So a loop of `await`s over synchronous work never yields at all:
 * the PTY is not pumped, IPC is not served, and Windows paints "(Not Responding)".
 *
 * Both awaits in the sweep resolve synchronously in production — the reader (fs.promises.readFile is
 * genuinely async, but a sync reader has been injected here before and would silently re-freeze the
 * app) and extractFileTS, whose async signature hides a synchronous WASM parse. setImmediate is a
 * MACROTASK, so it actually returns control to the loop. Measured on this repo: 645 files went from
 * 2,777 ms of unbroken starvation to a 68 ms worst-case stall, for the same total work.
 */
const yieldToEventLoop = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve) })

/** How long one read of a sweep may take (sweepfollow R-4). A read still out then is taken as failed for now (the file is
 *  left as a failed read leaves it), so one that never comes back (a hung network share, a FIFO with a writer that sends
 *  nothing) cannot hold the build, and the project's sweeping flag, forever. The read itself may still return later; its
 *  result is dropped. */
const READ_LIMIT_MS = 30_000
let readLimitMs = READ_LIMIT_MS
const READ_TIMED_OUT = Object.assign(new Error('the read took too long'), { code: 'ETIMEDOUT' })
/** `read(file)`, or a rejection with READ_TIMED_OUT once the read limit passes first. */
function boundedRead(read: (file: string) => Promise<string>, file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(READ_TIMED_OUT), readLimitMs)
    let reading: Promise<string>
    try {
      reading = read(file)
    } catch (e) {
      clearTimeout(timer) // a read that throws at once leaves no timer behind
      reject(e)
      return
    }
    reading.then(
      (v) => { clearTimeout(timer); resolve(v) },
      (e: unknown) => { clearTimeout(timer); reject(e) },
    )
  })
}
/** Tests only: a shorter read limit (ms), or the default with none. */
export function _setCodeGraphReadLimitForTests(ms?: number): void {
  readLimitMs = ms ?? READ_LIMIT_MS
}
/** A read that failed while the file is still there (sweepfollow R-3): an editor's save holding it (EBUSY, a sharing
 *  violation), no handle left (EMFILE/ENFILE), a read still out at the limit. Says nothing about the file's text, so an
 *  edit read so changes nothing, and a build's own read of it stands. Any other failure (gone, refused, outside the
 *  folder) is an answer: the file is left out. */
function readNotNow(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code
  return code === 'EBUSY' || code === 'EAGAIN' || code === 'EMFILE' || code === 'ENFILE' || code === 'ETIMEDOUT'
}

/** Files handled between yields. Low enough that the worst stall stays far under the 400 ms that
 *  reads as a freeze; high enough that the yield overhead is noise. */
const YIELD_EVERY = 16

/** Re-index a repo's code graph from disk — used by the file-watch freshness path (codeWatch). A full sweep, so it
 *  pauses as every sweep does (WP6 W4-5: sweepPause, the governor then typing quiet). A background build (W7-1): a
 *  watched folder's re-sweep (a checkout of thousands of files, a clone into it) never moves the user's searches to it. */
export async function reindexRepoGraph(root: string): Promise<CodeGraphStats> {
  finishLoad(graphKeyForRoot(root))
  return buildCodeGraph(
    { listFiles: () => discoverRepoFiles(root), readFile: readProjectCode(root), pause: () => sweepPause(), root, background: true },
    graphKeyForRoot(root),
  )
}

/** Full (re)build over a set of files into `projectKey` (default = the unkeyed graph), and mark it
 *  active. Non-indexable / unsupported-language files are skipped (isIndexableCodeFile reuses the
 *  read-watcher's secret denylist, so .env/keys are never graphed).
 *
 *  Wipe guard: a discovery that yields NO files builds nothing and saves nothing (WP6 W4-1), so the graph the repo has
 *  (symbols, or only imports) is preserved — a transient git-off-PATH / non-git cwd can no longer erase a good index,
 *  and trying again costs the listing alone. */
export async function buildCodeGraph(deps: CodeGraphDeps, projectKey = ''): Promise<CodeGraphStats> {
  finishLoad(projectKey)
  // Name the work, so a stall during a repo sweep is reported as `code-graph:sweep` rather than as an
  // anonymous `sync-work` the user has to guess at. (Guessing is precisely what this cost us.)
  sweeping.set(projectKey, (sweeping.get(projectKey) ?? 0) + 1)
  try {
    return await buildCodeGraphImpl(deps, projectKey)
  } finally {
    const left = (sweeping.get(projectKey) as number) - 1
    if (left > 0) sweeping.set(projectKey, left)
    else sweeping.delete(projectKey)
  }
}

/**
 * Whether a full build of `projectKey` is under way. The code tools go on reading the graph the build will replace
 * (WP6 R3-2), which may no longer be the project's (the build is the reason it runs): a reader that needs the whole
 * project as it is now (the world's first map) must not take it for the project.
 */
export function graphSweeping(projectKey: string): boolean {
  return sweeping.has(projectKey)
}

/**
 * Whether `projectKey`'s graph was loaded from one saved in another format (CODE_GRAPH_VERSION) and no full build has
 * replaced it yet: a reader that needs the whole project (the world's map) must not take it for the project, and should
 * build it again. A project with no graph saved is not stale (it has no graph to take).
 */
export function graphStale(projectKey: string): boolean {
  finishLoad(projectKey)
  return loading.has(projectKey) || graphs.get(projectKey)?.stale === true
}

/** A build refused because another folder of the key owns the project (W5-3): the owner's counts, and its name (never
 *  its path) for the panel to say why nothing was built. */
function refusedBy(projectKey: string): CodeGraphStats {
  return { ...statsOf(readState(projectKey)), caseVariantOf: path.basename(roots.get(projectKey) as string) }
}

async function buildCodeGraphImpl(deps: CodeGraphDeps, projectKey: string): Promise<CodeGraphStats> {
  // The new graph is filled beside the one the code tools read, and swapped in only once complete (WP6 R3-2): until then
  // every query answers from the old graph, never from the files read so far. An edit re-indexed meanwhile goes to both
  // (reindexPathsImpl), so the swap keeps it. It is registered before the listing (W5-4): a file made and re-indexed
  // while the folder is listed is in the graph swapped in, though the listing missed it. Both graphs are held until the swap.
  const next = newState()
  const fill = filling.get(projectKey) ?? { states: new Set<GraphState>(), revisions: new Map<string, number>(), edits: 0 }
  filling.set(projectKey, fill)
  fill.states.add(next)
  const edits = fill.edits
  const epoch = asides.get(projectKey)
  const seq = ++buildSeq
  try {
    return await fillAndSwap(deps, projectKey, next, fill, epoch, seq)
  } finally {
    if (graphs.get(projectKey) !== next) replayEdits(projectKey, fill, edits, epoch)
  }
}

/**
 * A build that installed nothing (refused, a listing that failed or was empty, set aside) threw its fill away, and with
 * it every edit the watcher applied only there (W6-3): such an edit starts the full build it would have started with no
 * build under way (reindexWatchedChange), of the folder that owns the project. Only an edit does: a build that ends so
 * with none starts nothing, so a folder that lists nothing is built once, never in a loop.
 */
function replayEdits(key: string, fill: Fill, before: number, epoch: number | undefined): void {
  const root = roots.get(key)
  if (fill.edits === before || root === undefined || graphs.has(key) || filling.has(key) || asides.get(key) !== epoch) return
  // As the watcher's own edit with no graph would (W5-1): through reindexWatchedChange, so the claim and the sweep's
  // pause are those of every watched change, and a failure waits for the next edit.
  void reindexWatchedChange(root, [], readProjectCode(root))
}

async function fillAndSwap(deps: CodeGraphDeps, projectKey: string, next: GraphState, fill: Fill, epoch: number | undefined, seq: number): Promise<CodeGraphStats> {
  const gen = loadGen
  try {
    // Only the folder that claimed the project's root builds it (W5-3): a case-variant sibling's build is refused.
    if (deps.root !== undefined) {
      const claim = claimRoot(projectKey, deps.root)
      if (claim !== true && !(await claim)) return refusedBy(projectKey)
    }
    // A build the user started makes its project the active one once its claim passes (W6-1); a background build (the
    // rebuild a load schedules) never does, so it cannot move the user's searches to another project. Nor does a claim
    // that passed after a reload (W7-6): the reload left no project active, and may have given the key to another
    // folder, whose graph this key then reads; the build's claim is checked again below, before it installs.
    if (deps.background !== true && gen === loadGen) activate(projectKey)
    // A saved graph is confined first (W4-1): the guard below keeps only what is left. With none being confined the
    // listing starts at once, as before, with no turn of the event loop between (a reset in that turn forgets the build).
    const confining = loading.get(projectKey)
    if (confining) await confining
    let files: string[]
    try {
      files = await deps.listFiles()
    } catch {
      return statsOf(readState(projectKey))
    }
    if (files.length === 0) {
      return statsOf(readState(projectKey)) // preserve the last good graph — don't wipe, or write, on empty discovery
    }
    await fillGraph(next, files, deps, fill, () => graphs.get(projectKey))
  } finally {
    // Only this build's own bookkeeping (W5 :560): a reset or a set-aside meanwhile left another fill in its place.
    fill.states.delete(next)
    if (fill.states.size === 0 && filling.get(projectKey) === fill) filling.delete(projectKey)
  }
  // The pane opened another folder of the key meanwhile (W5-3): what this build read is not the project's.
  if (asides.get(projectKey) !== epoch) return statsOf(readState(projectKey))
  // A reload meanwhile (Import Memory) forgot the claim (R4 NIT): the folder built claims the key again, so its graph is
  // saved with its root and Explore reads its source. A folder the reload gave the key to keeps it: this build is refused.
  if (deps.root !== undefined) {
    const again = claimRoot(projectKey, deps.root)
    if (again !== true && !(await again)) return refusedBy(projectKey)
  }
  // A build asked for after this one has installed its graph meanwhile (R-5): that graph is the newer, and stays. Every
  // edit the watcher applied went to both fills, so nothing of this one is missing from it.
  if ((installedSeq.get(projectKey) ?? 0) > seq) return statsOf(readState(projectKey))
  installedSeq.set(projectKey, seq)
  graphs.set(projectKey, next) // next.stale is false: every file listed was read again, so the graph is this format's
  const saved = await persistCodeGraph(projectKey)
  return saved.ok ? statsOf(next) : { ...statsOf(next), saveError: saved.code }
}

/** Copies `file`'s entry (symbols and imports) from `prior`, the installed graph, into `st`, unless `st` holds one
 *  already (the watcher's, which is newer) or `prior` is a graph of another format (it is never carried forward). */
function keepPrevious(st: GraphState, prior: GraphState | undefined, file: string): void {
  if (!prior || prior.stale || st.idsByFile.has(file) || st.fileImports.has(file)) return
  for (const id of prior.idsByFile.get(file) ?? []) {
    const s = prior.symbolsById.get(id)
    /* v8 ignore next -- defensive: addSymbolRec and removeFile update idsByFile and symbolsById together, so a listed id has its record (tested: _codeGraphMapGapsForTests) */
    if (s) addSymbolRec(st, s)
  }
  const imps = prior.fileImports.get(file)
  if (imps !== undefined) st.fileImports.set(file, [...imps])
}

/** Fills `st` (a new graph, not yet read by any query) from `files`, yielding to the event loop as it goes.
 *  A path the watcher re-indexed (an edit or a delete) after the fill read it keeps the watcher's result (WP6 W4-2): the
 *  fill's read is older, so what it read is dropped, and a file deleted meanwhile is never put back. */
async function fillGraph(st: GraphState, files: string[], deps: CodeGraphDeps, fill: Fill, live: () => GraphState | undefined): Promise<void> {
  const cap = maxGraphFileChars()
  const revision = (file: string): number => fill.revisions.get(file) ?? 0
  let sinceYield = 0
  for (const file of files) {
    // Give the main thread back regularly — see yieldToEventLoop. Counted over EVERY file, skips
    // included, so a repo full of unindexable paths cannot starve the loop either.
    if (++sinceYield >= YIELD_EVERY) {
      sinceYield = 0
      await yieldToEventLoop()
      if (deps.pause) {
        sweepCounters.pauses++
        try { await deps.pause() } catch { /* fail open: the sweep goes on */ }
      }
    }
    if (!isIndexableCodeFile(file) || !languageForFile(file)) continue
    const before = revision(file)
    let content: string
    try {
      content = await boundedRead(deps.readFile, file)
    } catch (err) {
      // A file that is there but did not read now (timed out, busy) keeps what the installed graph holds for it, so it
      // is not dropped until its next change (LEAD ruling 12-09, R-4). One the installed graph lacks is left out.
      if (readNotNow(err) && revision(file) === before) keepPrevious(st, live(), file)
      continue
    }
    if (content.length > cap) {
      sweepCounters.skippedLarge++
      if (revision(file) !== before) continue // the watcher's re-index since the read stands
      // Keep the path for Lumopolis without symbols or imports: any a re-index during the build gave it go.
      removeFile(st, file)
      st.fileImports.set(file, [])
      continue
    }
    sweepCounters.parsed++
    // Prefer AST-precise extraction (web-tree-sitter); fall back to the heuristic for languages
    // without a grammar, or if the grammar can't load. The graph degrades, it never breaks.
    const ex = (await extractFileTS(file, content)) ?? extractFile(file, content)
    if (revision(file) !== before) continue // the watcher's re-index since the read stands
    removeFile(st, file) // an edit re-indexed during the build, before the read, may have put it there already
    if (ex) indexExtract(st, ex, content)
  }
}

/** Incremental re-index of just the changed paths of one repo — the file-watch fast path. For each
 *  path: drop its old symbols, then (if it still reads and is indexable) re-extract it AST-first
 *  (web-tree-sitter, heuristic fallback) EXACTLY as buildCodeGraph does — so an edited file KEEPS its
 *  AST precision instead of downgrading to the heuristic. A path that no longer reads (deleted or
 *  renamed away) simply stays removed. Edges are rebuilt and the graph persisted once, at the end.
 *  Far cheaper than a whole-repo re-sweep: only the changed files are re-parsed. No wipe-guard here
 *  (unlike buildCodeGraph) — an explicit change set of deletes SHOULD be able to empty the graph. */
export async function reindexPaths(
  files: string[],
  readFile: (file: string) => Promise<string>,
  projectKey?: string,
): Promise<number> {
  const key = projectKey ?? activeKey
  const { n } = await reindexPathsImpl(files, readFile, key)
  await persistCodeGraph(key)
  return n
}

/** reindexPaths, and whether an edit reached no graph (`missed`, W7-2): none was there when it applied, though the
 *  project had one, or a build was filling one, when the edit was decided. */
async function reindexPathsImpl(
  files: string[],
  readFile: (file: string) => Promise<string>,
  projectKey?: string,
  pause?: () => Promise<void>,
): Promise<{ n: number; missed: boolean }> {
  const key = projectKey ?? activeKey
  await loading.get(key) // a saved graph is confined first (W4-1), and the edit applies to what is left
  const cap = maxGraphFileChars()
  let n = 0
  let missed = false
  let sinceYield = 0
  for (const file of files) {
    if (++sinceYield >= YIELD_EVERY) {
      sinceYield = 0
      await yieldToEventLoop() // same starvation trap as buildCodeGraph — see yieldToEventLoop
      // A watcher's batch pauses as a sweep does (sweepfollow R-1): a checkout of thousands of files is one batch.
      if (pause) {
        try { await pause() } catch { /* fail open: the batch goes on */ }
      }
    }
    // Read and parse first, then apply in one step: the graph read now, and every new graph a full build is filling,
    // so the build's swap keeps the edit (WP6 R3-2). A file gone, unreadable or no longer indexable stays removed.
    let got: { ex: FileExtract | null; content: string } | 'large' | null = null
    if (isIndexableCodeFile(file) && languageForFile(file)) {
      let content: string | null
      try {
        content = await boundedRead(readFile, file)
      } catch (err) {
        // Still there but not readable now (R-3): this edit changes nothing, so a build's read of the file stands and the
        // graph read now keeps the file as it was. The save that held it ends in a change of its own, read then.
        if (readNotNow(err)) {
          // Nor is the edit lost (review 5): a build filling replays it if it installs nothing (W6-3), and with no graph
          // and no build it starts the full build, as any edit then does (W5-1).
          const f = filling.get(key)
          if (f) f.edits++
          else if (!graphs.has(key)) missed = true
          continue
        }
        content = null
      }
      if (content !== null) got = content.length > cap ? 'large' : { ex: (await extractFileTS(file, content)) ?? extractFile(file, content), content }
    }
    // The graph the project has, if any: an edit never makes one of its own (W5-1), whose one file would pass for the
    // project. With none, it goes only to the graphs builds are filling.
    const live = graphs.get(key)
    const fill = filling.get(key)
    // A build is filling: the fill drops what it read of this path before now (fillGraph, W4-2).
    if (fill) {
      fill.revisions.set(file, (fill.revisions.get(file) ?? 0) + 1)
      fill.edits++ // replayed if the build ends with nothing installed (W6-3)
    }
    const targets = [...(live ? [live] : []), ...(fill?.states ?? [])]
    if (targets.length === 0) missed = true
    for (const st of targets) {
      removeFile(st, file) // prune old symbols first — this alone handles a delete/rename
      if (got === 'large') st.fileImports.set(file, [])
      else if (got?.ex) {
        const added = indexExtract(st, got.ex, got.content)
        if (st === targets[0]) n += added // counted once: in the graph read now, else in the first being filled
      }
    }
  }
  return { n, missed }
}

/** The file-watch reindex action: incrementally re-index the paths that changed under `root` (given
 *  relative to root, the way fs.watch reports them), falling back to a full repo re-sweep when the
 *  change set is empty or the incremental pass throws — so a watch event never leaves the graph
 *  stale. `readFile` is injected (index.ts wires real fs; tests inject their own). */
export async function reindexWatchedChange(
  root: string,
  files: string[],
  readFile: (file: string) => Promise<string>,
): Promise<void> {
  finishLoad(graphKeyForRoot(root))
  const key = graphKeyForRoot(root)
  try {
    // The watched folder is the project's if it claimed the root first or is the one the pane opened (W4-3, W5-3); a
    // case-variant sibling's events are ignored.
    const claim = claimRoot(key, root)
    if (claim !== true && !(await claim)) return
    await loading.get(key) // a saved graph is confined first (W4-1)
    // No graph and no build of one under way (W5-1): the edit starts the full build, never a graph of the edited files.
    let full = files.length === 0 || (!graphs.has(key) && !filling.has(key))
    if (!full) {
      const abs = files.map((f) => path.join(root, f)) // graph file keys are absolute (discoverRepoFiles)
      // So does an edit that reached no graph (W7-2): read while a build was filling, it applied after that build ended
      // with nothing installed, too late for the build to replay it (W6-3). It is never left for the next edit.
      full = (await reindexPathsImpl(abs, readFile, key, () => sweepPause())).missed
      saveSoon(key)
    }
    if (full) await reindexRepoGraph(root)
  } catch {
    try {
      await reindexRepoGraph(root)
    } catch {
      /* keep the last good graph */
    }
  }
}

/**
 * Saves a project's graph (graphSave, 1.63.5): after the save of its file under way, if one is, and as the graph is when
 * its turn comes, so the newest graph is the last one written. Never rejects: a save that fails returns its error code,
 * and the graph rebuilds from source on the next full index.
 */
export async function persistCodeGraph(projectKey?: string): Promise<SaveOutcome> {
  finishLoad(projectKey)
  const key = projectKey ?? activeKey
  clearTimeout(waitingSaves.get(key))
  waitingSaves.delete(key)
  const root = roots.get(key)
  // The device of its folder (W7-4), looked up before the save waits its turn: the text is made synchronously then.
  if (root !== undefined) await deviceOf(root, key)
  const d = dir // read after the lookup: no folder to save to (none loaded yet, or a reset meanwhile) saves nothing
  if (!d) return { ok: true }
  return saveGraphFile(path.join(d, graphFileFor(key)), async () => {
    const st = graphs.get(key)
    if (st === undefined) return null // no graph: nothing to save (an edit never makes one, W5-1; a reload dropped it)
    // A stale graph is saved without the version, so an edit's re-index never makes an old graph pass for current.
    // The root and the device are an optional field each, so the format is unchanged (CODE_GRAPH_VERSION): a build of
    // this format reads them back, an older one ignores them.
    const r = roots.get(key)
    const dev = r === undefined ? undefined : devs.get(key)
    const data = {
      ...(st.stale ? {} : { version: CODE_GRAPH_VERSION }),
      ...(r === undefined ? {} : { root: r }),
      ...(dev === undefined ? {} : { dev }),
    }
    // Both lists are taken now, so the text is one whole graph however long it takes; records are replaced, never changed.
    const symbols = [...st.symbolsById.values()]
    const imports = [...st.fileImports.entries()]
    const head = JSON.stringify(data).slice(0, -1)
    const lists = `"symbols":${await listText(symbols)},"imports":${await listText(imports)}}`
    if (graphs.get(key) !== st) return null // replaced or dropped meanwhile: what replaced it saves itself
    return head === '{' ? head + lists : `${head},${lists}`
  })
}

/** `list` as JSON, made TEXT_SLICE records at a time: a 46 MB graph in one go held the main thread for 170 ms. */
async function listText(list: readonly unknown[]): Promise<string> {
  const parts: string[] = []
  for (let i = 0; i < list.length; i += TEXT_SLICE) {
    if (i > 0) await yieldToEventLoop()
    parts.push(JSON.stringify(list.slice(i, i + TEXT_SLICE)).slice(1, -1))
  }
  return `[${parts.join(',')}]`
}
const TEXT_SLICE = 1000

/** How long watched edits wait to be saved together, from the first of them. An agent saves files all day, and each save
 *  of a graph writes all of it. A crash meanwhile leaves the saved graph a minute old, as edits made with the app closed do. */
export const CODE_SAVE_MS = 60_000
const waitingSaves = new Map<string, ReturnType<typeof setTimeout>>()

function saveSoon(key: string): void {
  if (waitingSaves.has(key)) return
  waitingSaves.set(key, setTimeout(() => void persistCodeGraph(key), CODE_SAVE_MS))
}
function dropWaitingSaves(): void {
  for (const timer of waitingSaves.values()) clearTimeout(timer)
  waitingSaves.clear()
}

/** Saves every graph whose edits are waiting (the app is quitting, or its graphs are about to be read again), or null when
 *  none is. */
export function flushCodeGraphSaves(): Promise<unknown> | null {
  return waitingSaves.size === 0 ? null : Promise.all([...waitingSaves.keys()].map((key) => persistCodeGraph(key)))
}

// ---- Queries ---------------------------------------------------------------

function statsOf(st: GraphState): CodeGraphStats {
  return { files: st.idsByFile.size, symbols: st.symbolsById.size, edges: edgesIn(st).length }
}

/** Symbols whose name contains `query` (case-insensitive); all symbols if no query. */
export function codeSymbols(query?: string, limit = 50, projectKey?: string): SymbolHit[] {
  finishLoad(projectKey)
  const q = (query ?? '').toLowerCase()
  const out: SymbolHit[] = []
  for (const st of readStates(projectKey)) {
    for (const s of st.symbolsById.values()) {
      if (!q || s.name.toLowerCase().includes(q)) out.push(toHit(s))
    }
  }
  return out.slice(0, Math.max(0, limit))
}

function callersIn(st: GraphState, name: string): SymbolHit[] {
  const targetIds = new Set(st.idsByName.get(name) ?? [])
  if (targetIds.size === 0) return []
  const callerIds = new Set(edgesIn(st).filter((e) => targetIds.has(e.to)).map((e) => e.from))
  return [...callerIds].map((id) => st.symbolsById.get(id)).filter((s): s is SymbolRec => !!s).map(toHit)
}
function calleesIn(st: GraphState, name: string): SymbolHit[] {
  const srcIds = new Set(st.idsByName.get(name) ?? [])
  if (srcIds.size === 0) return []
  const calleeIds = new Set(edgesIn(st).filter((e) => srcIds.has(e.from)).map((e) => e.to))
  return [...calleeIds].map((id) => st.symbolsById.get(id)).filter((s): s is SymbolRec => !!s).map(toHit)
}
function impactIn(st: GraphState, name: string, maxDepth: number): SymbolHit[] {
  const startIds = st.idsByName.get(name)
  if (!startIds || startIds.length === 0) return []
  const visited = new Set<string>(startIds)
  const result = new Set<string>()
  let frontier = new Set<string>(startIds)
  for (let d = 0; d < maxDepth && frontier.size > 0; d++) {
    const next = new Set<string>()
    for (const e of edgesIn(st)) {
      if (frontier.has(e.to) && !visited.has(e.from)) {
        visited.add(e.from)
        next.add(e.from)
        result.add(e.from)
      }
    }
    frontier = next
  }
  return [...result].map((id) => st.symbolsById.get(id)).filter((s): s is SymbolRec => !!s).map(toHit)
}

/** The symbols one indexed file defines (the v1.55.0 outline hint), looked up in every repo's graph by
 *  path, ignoring case and slash direction. Empty when no graph holds the file. */
export function fileSymbols(file: string): SymbolHit[] {
  finishLoad(ALL_REPOS)
  const want = normFileKey(file)
  for (const st of graphs.values()) {
    const key = st.idsByFile.has(file) ? file : st.fileKeys.get(want)
    const ids = key === undefined ? undefined : st.idsByFile.get(key)
    if (ids) return ids.map((id) => st.symbolsById.get(id)).filter((s): s is SymbolRec => !!s).map(toHit)
  }
  return []
}

/** Symbols that call any symbol named `name`. */
export function codeCallers(name: string, projectKey?: string): SymbolHit[] {
  finishLoad(projectKey)
  return readStates(projectKey).flatMap((st) => callersIn(st, name))
}
/** Symbols called by any symbol named `name`. */
export function codeCallees(name: string, projectKey?: string): SymbolHit[] {
  finishLoad(projectKey)
  return readStates(projectKey).flatMap((st) => calleesIn(st, name))
}
/** Blast radius: transitive callers of `name` — what could break if you change it. */
export function codeImpact(name: string, maxDepth = 6, projectKey?: string): SymbolHit[] {
  finishLoad(projectKey)
  return readStates(projectKey).flatMap((st) => impactIn(st, name, maxDepth))
}

/** One-call structural answer: the best-matching symbol, its source, and direct callers/callees. */
export async function codeExplore(
  query: string,
  readSource?: (file: string) => string | Promise<string>,
  projectKey?: string
): Promise<ExploreResult | null> {
  finishLoad(projectKey)
  if (!query || !query.trim()) return null
  // A saved graph being confined is waited for (bounded): its symbols are not read before then (W5-2).
  if (projectKey !== ALL_REPOS) await graphLoaded(projectKey ?? activeKey, GRAPH_LOAD_WAIT_MS)
  const q = query.toLowerCase()
  const keyed: Array<[string, GraphState]> =
    projectKey === ALL_REPOS ? [...graphs.entries()] : [[projectKey ?? activeKey, readState(projectKey)]]
  for (const [key, st] of keyed) {
    const exact = st.idsByName.get(query)
    let sym: SymbolRec | undefined
    if (exact && exact.length) sym = st.symbolsById.get(exact[0])
    else sym = [...st.symbolsById.values()].find((s) => s.name.toLowerCase().includes(q))
    if (!sym) continue
    // No folder is known to read the source from while the project is still being indexed (a legacy graph before its
    // rebuild lands, W5-2): Explore says so, rather than give an empty source as if that were the answer.
    if (readSource === undefined && indexingNow(key)) {
      return { symbol: toHit(sym), source: '', callers: callersIn(st, sym.name), callees: calleesIn(st, sym.name), indexing: true }
    }
    let source = ''
    try {
      const content = await (readSource ?? projectSource(roots.get(key)))(sym.file)
      source = content.split('\n').slice(sym.startLine - 1, sym.endLine).join('\n')
    } catch {
      /* source unavailable (file moved, or outside the project) — structure is still useful */
    }
    return { symbol: toHit(sym), source, callers: callersIn(st, sym.name), callees: calleesIn(st, sym.name) }
  }
  return null
}

/**
 * A reader that reads only files whose real path is inside the project's folder `root` (WP6 R3-3, W4-3), as every build
 * reads them. `root` is the folder the project was built from (roots), never one derived from a graph path: on a volume
 * that tells case apart, `repo` and `Repo` are two folders that share a key, and a path under one is not read as the
 * other's. With no folder known (a graph loaded from one saved before this format, until a build), nothing is read.
 * Off the main thread, and never a file too big to decode as one string (that fatals uncatchably).
 */
function projectSource(root: string | undefined): (file: string) => Promise<string> {
  if (root === undefined) return () => Promise.reject(new Error('no project folder known'))
  return confinedReader(root, async (f) => ((await fsp.stat(f)).size > MAX_SINGLE_STRING_BYTES ? '' : fsp.readFile(f, 'utf8')))
}

/** Resolve a token (a bare filename or a symbol name) to code locations — the join the
 *  memory<->code bridge (C2) uses. Filenames match by basename; symbol names by exact name. */
export function resolveToken(token: string, projectKey?: string): ResolvedCode {
  finishLoad(projectKey)
  const t = (token ?? '').trim()
  const symbols: SymbolHit[] = []
  const files = new Set<string>()
  if (!t) return { symbols: [], files: [] }
  for (const st of readStates(projectKey)) {
    // filename token → the files whose basename matches (+ their symbols as context)
    const byBase = st.idsByBasename.get(t) ?? st.idsByBasename.get(path.basename(t))
    if (byBase) {
      for (const id of byBase) {
        const s = st.symbolsById.get(id)
        if (s) files.add(s.file)
      }
    }
    // symbol-name token → the matching symbols
    for (const id of st.idsByName.get(t) ?? []) {
      const s = st.symbolsById.get(id)
      if (s) symbols.push(toHit(s))
    }
  }
  return { symbols, files: [...files] }
}

/** Resolve entity/token names (a lesson's referenced files/functions/errors) into structured
 *  CodeRefs — the anchors C2 stamps on a memory so it knows where it lives. Deduped; a token that
 *  resolves to nothing contributes nothing (an error code like ENOENT simply has no code anchor). */
export function resolveCodeRefs(names: string[], projectKey?: string): CodeRef[] {
  finishLoad(projectKey)
  const refs: CodeRef[] = []
  const seen = new Set<string>()
  const key = projectKey === ALL_REPOS ? undefined : (projectKey ?? activeKey)
  const add = (r: CodeRef): void => {
    const dedup = `${r.file}\0${r.symbol ?? ''}\0${r.symbolId ?? ''}`
    if (seen.has(dedup)) return
    seen.add(dedup)
    refs.push(r)
  }
  for (const name of names ?? []) {
    const { symbols, files } = resolveToken(name, projectKey)
    for (const s of symbols) add({ file: s.file, symbol: s.name, symbolId: s.id, projectKey: key })
    for (const f of files) add({ file: f, projectKey: key })
  }
  return refs
}

/** codeGraphStats(ALL_REPOS) for the dashboard: the event loop runs between graphs, whose edges may all need building. */
export async function allCodeGraphStats(): Promise<CodeGraphStats> {
  await loadCodeGraphInBackground()
  const all: CodeGraphStats = { files: 0, symbols: 0, edges: 0 }
  for (const st of [...graphs.values()]) {
    await yieldToEventLoop()
    const one = statsOf(st)
    all.files += one.files
    all.symbols += one.symbols
    all.edges += one.edges
  }
  return all
}

export function codeGraphStats(projectKey?: string): CodeGraphStats {
  finishLoad(projectKey)
  if (projectKey === ALL_REPOS) {
    let files = 0, symbols = 0, edges = 0
    for (const st of graphs.values()) {
      files += st.idsByFile.size
      symbols += st.symbolsById.size
      edges += edgesIn(st).length
    }
    return { files, symbols, edges }
  }
  return statsOf(readState(projectKey))
}

/** A postMessage-safe, fully copied view of one repo's graph for the world compiler (utility process).
 *  `fileImports` values are the raw import specifiers as written (e.g. './lib/b'), not resolved paths. */
export interface GraphSnapshot {
  root: string
  /** Repository-relative, `/` separated, sorted. */
  files: string[]
  symbols: SymbolHit[]
  callEdges: CodeGraphEdge[]
  fileImports: Record<string, string[]>
  /** Set when a folder walk stopped at its cap: how many files are mapped. */
  filesCapped?: number
  /** Set when only the nested repositories were cut (the repository itself never is): the cap they shared. */
  nestedCapped?: number
  /** Listed names that are not valid UTF-8, so no read finds them: the world counts the source files among them. */
  unreadable?: string[]
  /** How many top-level dot-folders held source files the world leaves out as tooling (world/group.ts isToolingPath). */
  toolingFolders?: number
  /** Set on a listing with no file to map: why (WP4b F-R9), so the pane says it in its own words. */
  noFiles?: 'empty' | 'unsupported' | 'unreadable'
}

const slashed = (p: string): string => p.replace(/\\/g, '/')
const isAbs = (p: string): boolean => /^([a-zA-Z]:)?\//.test(p)

/** Longest shared directory prefix of absolute, `/`-separated file paths ('' if none). */
function commonDir(files: string[]): string {
  let parts: string[] | null = null
  for (const f of files) {
    if (!isAbs(f)) continue
    const d = f.split('/').slice(0, -1)
    if (parts === null) { parts = d; continue }
    let i = 0
    while (i < parts.length && i < d.length && parts[i].toLowerCase() === d[i].toLowerCase()) i++
    parts = parts.slice(0, i)
  }
  return parts ? parts.join('/') : ''
}

export interface GraphSnapshotOptions {
  /** Copy only the structure (root, files, fileImports): `symbols` and `callEdges` come back empty.
   *  The world compiler (Lumopolis) reads nothing else, and copying every symbol and call edge of a
   *  big repo on the main thread for each compile or watcher batch is wasted work. */
  structureOnly?: boolean
}

/** Every file path the graph knows (indexed, importing, or holding a symbol), raw. */
function indexedFiles(st: GraphState): string[] {
  const all = new Set<string>([...st.idsByFile.keys(), ...st.fileImports.keys()])
  for (const s of st.symbolsById.values()) all.add(s.file)
  return [...all]
}

/** Copy of a repo's graph with paths relative to the repo root. Pure read: an unknown key yields empty arrays
 *  and does NOT register a state (unlike stateFor). With an explicit `root`, paths are made relative to it and
 *  files outside it are excluded; without one the root is the longest common directory of the indexed absolute
 *  paths (the graph does not store the root it was built from). It reads no saved graph still listed at launch
 *  (1.64.5, finishLoad): its one caller, the world's snapshot, has had openedInPane read them first. */
export function graphSnapshot(projectKey: string, root?: string, opts: GraphSnapshotOptions = {}): GraphSnapshot {
  const st = graphs.get(projectKey)
  if (!st) return { root: root ? slashed(root).replace(/\/+$/, '') : '', files: [], symbols: [], callEdges: [], fileImports: {} }
  const base = root ? slashed(root).replace(/\/+$/, '') : commonDir(indexedFiles(st).map(slashed))
  const lowBase = base.toLowerCase() + '/'
  const rel = (p: string): string | null => {
    const n = slashed(p)
    if (!base) return n
    return n.toLowerCase().startsWith(lowBase) ? n.slice(base.length + 1) : root ? null : n
  }
  const files = [...new Set([...st.idsByFile.keys(), ...st.fileImports.keys()].map(rel).filter((f): f is string => f !== null))].sort()
  const fileImports: Record<string, string[]> = {}
  for (const [f, imps] of st.fileImports) {
    const r = rel(f)
    if (r !== null) fileImports[r] = [...imps]
  }
  // What the repository's listing could not show (codeIngest.ts discoverRepoFiles), for the world's pane note.
  const notes = root ? repoListingNotes(base) : null
  const said = {
    ...(notes?.nestedCapped ? { nestedCapped: MAP_FILE_CAP } : {}),
    ...(notes && notes.unreadable.length > 0 ? { unreadable: [...notes.unreadable] } : {})
  }
  if (opts.structureOnly === true) return { root: base, files, symbols: [], callEdges: [], fileImports, ...said }
  const idMap = new Map<string, string>()
  const symbols: SymbolHit[] = []
  for (const s of st.symbolsById.values()) {
    const f = rel(s.file)
    if (f === null) continue
    const h = toHit(s)
    h.file = f
    h.id = symbolId(h.file, s.name, s.startLine)
    idMap.set(s.id, h.id)
    symbols.push(h)
  }
  const callEdges: CodeGraphEdge[] = []
  for (const e of edgesIn(st)) {
    const from = idMap.get(e.from)
    const to = idMap.get(e.to)
    if (from !== undefined && to !== undefined) callEdges.push({ from, to })
  }
  return { root: base, files, symbols, callEdges, fileImports, ...said }
}

/** The projectKey of the graph most recently built/queried (the repo the user is in). */
export function activeProjectKey(): string {
  return activeKey
}

/** Makes `key` the project a query with none named reads (a build the user started, W6-1). */
function activate(key: string): void {
  activeKey = key
  userSeq++
}

/**
 * For a folder the user opened while a background build of it was under way (index.ts joins that build rather than
 * start another): call the function returned once that build ends, and the folder's project becomes the active one,
 * if its claim passes and nothing of the user's (a build, or another such folder) came after this call (W6-1).
 */
export function activateAfter(root: string): () => Promise<void> {
  finishLoad(graphKeyForRoot(root))
  const mine = ++userSeq
  return async () => {
    const key = graphKeyForRoot(root)
    const claim = claimRoot(key, root)
    if (claim !== true && !(await claim)) return
    if (userSeq === mine) activeKey = key
  }
}

/** Tests only: where a project's two symbol maps disagree, the invariant keepPrevious relies on (addSymbolRec and
 *  removeFile update both together): `unrecorded`, ids listed under a file with no record, and `unlisted`, records
 *  (`file | id`) not listed under their file. Both empty for a consistent graph, and for a project with no graph. */
export function _codeGraphMapGapsForTests(projectKey: string): { unrecorded: string[]; unlisted: string[] } {
  const st = graphs.get(projectKey)
  if (!st) return { unrecorded: [], unlisted: [] }
  const unrecorded = [...st.idsByFile.values()].flat().filter((id) => !st.symbolsById.has(id))
  const listed = new Set([...st.idsByFile].flatMap(([file, ids]) => ids.map((id) => `${file} | ${id}`)))
  const unlisted = [...st.symbolsById.values()].map((r) => `${r.file} | ${r.id}`).filter((k) => !listed.has(k))
  return { unrecorded, unlisted }
}

export function _resetCodeGraphForTests(): void {
  dir = null
  graphs.clear()
  sweeping.clear()
  filling.clear()
  asides.clear()
  rebuilding.clear()
  unplaced.clear()
  rebuildFn = null
  rebuildChain = Promise.resolve()
  loading.clear()
  roots.clear()
  devs.clear()
  dropWaitingSaves()
  pendingFiles = []
  loadGen++
  activeKey = ''
  installedSeq.clear()
  readLimitMs = READ_LIMIT_MS
  sweepCounters.parsed = sweepCounters.skippedLarge = sweepCounters.pauses = sweepCounters.edgeBuilds = 0
}
