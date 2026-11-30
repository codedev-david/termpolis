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
}
export interface ExploreResult {
  symbol: SymbolHit
  source: string
  callers: SymbolHit[]
  callees: SymbolHit[]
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
  callEdges: CodeGraphEdge[]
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
    callEdges: [],
    fileKeys: new Map(),
    stale: false,
  }
}

let dir: string | null = null
const graphs = new Map<string, GraphState>()
/** Full builds under way, by project key (buildCodeGraph), with how many: two may overlap. */
const sweeping = new Map<string, number>()
/** The new graphs full builds are filling, by project key (WP6 R3-2), each swapped in once complete. */
const filling = new Map<string, Set<GraphState>>()
/** Per project, per path: how many watcher re-indexes were applied while a full build was filling (WP6 W4-2), so the
 *  fill drops what it read of a path the watcher changed since. Kept only while a build is filling. */
const revisions = new Map<string, Map<string, number>>()
/** Graphs saved before this format, by project key, being confined to their projects before any query reads them
 *  (WP6 W4-1). Each job belongs to one initCodeGraph (loadGen): a later one discards it. */
const loading = new Map<string, Promise<void>>()
let loadGen = 0
/** The folder each project was built from (a build's deps.root, or the root saved with its graph): the bound of every
 *  read Explore makes (WP6 W4-3). Never derived from a graph path. */
const roots = new Map<string, string>()
let activeKey = ''
/** What a query reads for a project with no graph: queries never register one. */
const EMPTY: GraphState = newState()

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
  st.symbolsById.set(s.id, s)
  pushInto(st.idsByFile, s.file, s.id)
  st.fileKeys.set(normFileKey(s.file), s.file)
  pushInto(st.idsByName, s.name, s.id)
  pushInto(st.idsByBasename, path.basename(s.file), s.id)
}

function removeFile(st: GraphState, file: string): void {
  const ids = st.idsByFile.get(file)
  if (ids) {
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
 *  list, a record of the wrong shape, or a symbol id seen before. Such a graph was not written by this code, so none of
 *  it is trusted: no record is picked out of it. */
function savedRecords(data: { symbols?: unknown; imports?: unknown }): { symbols: SymbolRec[]; imports: Array<[string, string[]]> } | null {
  // Without the imports check the outcome is the same, but only by accident: no JSON value but an array has a callable
  // .every, so the call throws into initCodeGraph's catch, which, like this refusal, logs nothing and builds nothing.
  if (!Array.isArray(data.symbols) || !Array.isArray(data.imports)) return null
  const ids = new Set<string>()
  for (const s of data.symbols) {
    if (!savedSymbol(s) || ids.has(s.id)) return null
    ids.add(s.id)
  }
  if (!data.imports.every(savedImport)) return null
  return { symbols: data.symbols as SymbolRec[], imports: data.imports as Array<[string, string[]]> }
}

/** Load persisted graphs from `d`: the default `code-graph.json` plus every `code-graph-<key>.json`.
 *  What a saved graph is decided before any record of it is taken in or any edge built (WP6 W4-4):
 *  - another version (unknown or newer), or any record a build never writes (savedRecords): nothing is built from it,
 *    and the project has no graph until a build (the world lists the folder);
 *  - this format (CODE_GRAPH_VERSION): the project's graph, current;
 *  - no version (saved before this format): confined to the project (confineSaved) before any query reads it, and
 *    stale: the code tools answer from it, and no reader that needs the whole project (the world's map) takes it until
 *    a full build replaces it. */
export function initCodeGraph(d: string): void {
  dir = d
  graphs.clear()
  loading.clear()
  roots.clear()
  const gen = ++loadGen
  activeKey = ''
  let names: string[] = []
  try {
    names = fs.readdirSync(d)
  } catch {
    return // no dir yet
  }
  for (const name of names) {
    const m = GRAPH_FILE_RE.exec(name)
    if (!m) continue
    const key = m[1] ?? ''
    const file = path.join(d, name)
    try {
      // A code-graph JSON past the V8 string limit would fatal the process on read (uncatchably —
      // this try/catch could NOT save it); skip it as if corrupt, and a later re-index rebuilds it.
      if (fs.statSync(file).size > MAX_SINGLE_STRING_BYTES) continue
      const data = JSON.parse(fs.readFileSync(file, 'utf8')) as { version?: unknown; root?: unknown; symbols?: unknown; imports?: unknown } | null
      if (typeof data !== 'object' || data === null) continue // not a graph at all: skipped as corrupt
      const legacy = data.version === undefined
      if (!legacy && data.version !== CODE_GRAPH_VERSION) continue // another format: nothing is built from it
      const recs = savedRecords(data)
      if (recs === null) continue // it holds a record no build writes: nothing is built from it (W4-4)
      const st = newState()
      for (const s of recs.symbols) addSymbolRec(st, s)
      for (const [f, imps] of recs.imports) st.fileImports.set(f, imps)
      if (!legacy) {
        edgesOf(st)
        graphs.set(key, st)
        // The folder it was built from bounds Explore's reads, when it is a folder of this project.
        if (isText(data.root) && graphKeyForRoot(data.root) === key) roots.set(key, data.root)
        continue
      }
      st.stale = true
      confineSaved(key, st, gen)
    } catch {
      /* skip a corrupt graph file */
    }
  }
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
function confineSaved(key: string, st: GraphState, gen: number): void {
  const job: Promise<void> = (async () => {
    const folders = new Map<string, Promise<string>>()
    for (const file of indexedFiles(st)) {
      const at = projectFolderOf(file, key)
      let inside = false
      if (at !== null) {
        let real = folders.get(at)
        if (real === undefined) folders.set(at, (real = fsp.realpath(at)))
        try {
          inside = insideReal(await real, await fsp.realpath(file))
        } catch {
          /* gone, or the folder is: dropped */
        }
      }
      if (!inside) removeFile(st, file)
    }
    edgesOf(st)
    if (gen === loadGen && !graphs.has(key) && (st.symbolsById.size > 0 || st.fileImports.size > 0)) graphs.set(key, st)
  })().finally(() => {
    if (loading.get(key) === job) loading.delete(key)
  })
  loading.set(key, job)
}

/** Resolves once every saved graph being confined at load (confineSaved) is done. */
export function codeGraphReady(): Promise<void> {
  return Promise.all([...loading.values()]).then(() => undefined)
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
export function rebuildEdges(projectKey?: string): void {
  edgesOf(stateFor(projectKey))
}
function edgesOf(st: GraphState): void {
  st.callEdges = []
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
      for (const t of (sameFile.length ? sameFile : other)) st.callEdges.push({ from: s.id, to: t })
    }
  }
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
 *  Synchronous — used by the incremental single-file path and tests. Does NOT rebuild edges. */
export function indexFileContent(file: string, content: string, projectKey?: string): number {
  const st = stateFor(projectKey)
  removeFile(st, file)
  const ex = extractFile(file, content)
  return ex ? indexExtract(st, ex, content) : 0
}

/** Incremental single-file re-index: index + rebuild edges + persist (one repo). */
export async function reindexFile(file: string, content: string, projectKey?: string): Promise<number> {
  const key = projectKey ?? activeKey
  const n = indexFileContent(file, content, key)
  rebuildEdges(key)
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

/** What the full sweeps did since start-up: files parsed, files left out for size, governor asks. */
export interface CodeGraphSweepCounters { parsed: number; skippedLarge: number; pauses: number }
const sweepCounters: CodeGraphSweepCounters = { parsed: 0, skippedLarge: 0, pauses: 0 }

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

/** Files handled between yields. Low enough that the worst stall stays far under the 400 ms that
 *  reads as a freeze; high enough that the yield overhead is noise. */
const YIELD_EVERY = 16

/** Re-index a repo's code graph from disk — used by the file-watch freshness path (codeWatch). A full sweep, so it
 *  pauses as every sweep does (WP6 W4-5: sweepPause, the governor then typing quiet). */
export async function reindexRepoGraph(root: string): Promise<CodeGraphStats> {
  return buildCodeGraph(
    { listFiles: () => discoverRepoFiles(root), readFile: readProjectCode(root), pause: () => sweepPause(), root },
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
  return loading.has(projectKey) || graphs.get(projectKey)?.stale === true
}

async function buildCodeGraphImpl(deps: CodeGraphDeps, projectKey: string): Promise<CodeGraphStats> {
  activeKey = projectKey
  if (deps.root !== undefined) roots.set(projectKey, deps.root)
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
  // The new graph is filled beside the one the code tools read, and swapped in only once complete (WP6 R3-2): until then
  // every query answers from the old graph, never from the files read so far. An edit re-indexed meanwhile goes to both
  // (reindexPathsImpl), so the swap keeps it. Both graphs are held until the swap.
  const next = newState()
  const fills = filling.get(projectKey) ?? new Set<GraphState>()
  filling.set(projectKey, fills)
  fills.add(next)
  try {
    await fillGraph(next, files, deps, projectKey)
  } finally {
    fills.delete(next)
    if (fills.size === 0) {
      filling.delete(projectKey)
      revisions.delete(projectKey)
    }
  }
  graphs.set(projectKey, next) // next.stale is false: every file listed was read again, so the graph is this format's
  rebuildEdges(projectKey)
  await persistCodeGraph(projectKey)
  return statsOf(next)
}

/** Fills `st` (a new graph, not yet read by any query) from `files`, yielding to the event loop as it goes.
 *  A path the watcher re-indexed (an edit or a delete) after the fill read it keeps the watcher's result (WP6 W4-2): the
 *  fill's read is older, so what it read is dropped, and a file deleted meanwhile is never put back. */
async function fillGraph(st: GraphState, files: string[], deps: CodeGraphDeps, projectKey: string): Promise<void> {
  const cap = maxGraphFileChars()
  const revision = (file: string): number => revisions.get(projectKey)?.get(file) ?? 0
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
      content = await deps.readFile(file)
    } catch {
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
  return reindexPathsImpl(files, readFile, projectKey)
}

async function reindexPathsImpl(
  files: string[],
  readFile: (file: string) => Promise<string>,
  projectKey?: string,
): Promise<number> {
  const key = projectKey ?? activeKey
  await loading.get(key) // a saved graph is confined first (W4-1), and the edit applies to what is left
  const cap = maxGraphFileChars()
  let n = 0
  let sinceYield = 0
  for (const file of files) {
    if (++sinceYield >= YIELD_EVERY) {
      sinceYield = 0
      await yieldToEventLoop() // same starvation trap as buildCodeGraph — see yieldToEventLoop
    }
    // Read and parse first, then apply in one step: the graph read now, and every new graph a full build is filling,
    // so the build's swap keeps the edit (WP6 R3-2). A file gone, unreadable or no longer indexable stays removed.
    let got: { ex: FileExtract | null; content: string } | 'large' | null = null
    if (isIndexableCodeFile(file) && languageForFile(file)) {
      let content: string | null
      try {
        content = await readFile(file)
      } catch {
        content = null
      }
      if (content !== null) got = content.length > cap ? 'large' : { ex: (await extractFileTS(file, content)) ?? extractFile(file, content), content }
    }
    const live = stateFor(key)
    const fills = filling.get(key)
    if (fills) {
      // A build is filling: the fill drops what it read of this path before now (fillGraph, W4-2).
      const moved = revisions.get(key) ?? new Map<string, number>()
      revisions.set(key, moved)
      moved.set(file, (moved.get(file) ?? 0) + 1)
    }
    for (const st of [live, ...(fills ?? [])]) {
      removeFile(st, file) // prune old symbols first — this alone handles a delete/rename
      if (got === 'large') st.fileImports.set(file, [])
      else if (got?.ex) {
        const added = indexExtract(st, got.ex, got.content)
        if (st === live) n += added
      }
    }
  }
  rebuildEdges(key)
  await persistCodeGraph(key)
  return n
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
  try {
    if (files.length === 0) {
      await reindexRepoGraph(root)
      return
    }
    const abs = files.map((f) => path.join(root, f)) // graph file keys are absolute (discoverRepoFiles)
    roots.set(graphKeyForRoot(root), root) // the watched folder is the project's: Explore reads inside it (W4-3)
    await reindexPaths(abs, readFile, graphKeyForRoot(root))
  } catch {
    try {
      await reindexRepoGraph(root)
    } catch {
      /* keep the last good graph */
    }
  }
}

export async function persistCodeGraph(projectKey?: string): Promise<void> {
  if (!dir) return
  const key = projectKey ?? activeKey
  const st = stateFor(key)
  // The write and the rename are async. This was the last synchronous tail in a file whose sweep had
  // already been moved onto setImmediate yields (see yieldToEventLoop: 645 files went from 2,777 ms
  // of unbroken starvation to a 68 ms worst-case stall) — and it runs on the 2-second-debounced
  // file-watch reindex, so an edit storm paid a full blocking writeFileSync per save on the thread
  // that pumps every PTY. Atomicity is unchanged: still temp-file + rename, just without blocking.
  // JSON.stringify is still synchronous, but it is bounded by graph size rather than by disk.
  try {
    // A stale graph is saved without the version, so an edit's re-index never makes an old graph pass for current.
    const symbols = [...st.symbolsById.values()]
    const imports = [...st.fileImports.entries()]
    const root = roots.get(key)
    const data = { ...(st.stale ? {} : { version: CODE_GRAPH_VERSION }), ...(root === undefined ? {} : { root }), symbols, imports }
    const target = path.join(dir!, graphFileFor(key))
    const tmp = `${target}.tmp`
    await fs.promises.writeFile(tmp, JSON.stringify(data))
    await fs.promises.rename(tmp, target) // atomic replace
  } catch {
    /* best effort — the graph rebuilds from source on next full index */
  }
}

// ---- Queries ---------------------------------------------------------------

function statsOf(st: GraphState): CodeGraphStats {
  return { files: st.idsByFile.size, symbols: st.symbolsById.size, edges: st.callEdges.length }
}

/** Symbols whose name contains `query` (case-insensitive); all symbols if no query. */
export function codeSymbols(query?: string, limit = 50, projectKey?: string): SymbolHit[] {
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
  const callerIds = new Set(st.callEdges.filter((e) => targetIds.has(e.to)).map((e) => e.from))
  return [...callerIds].map((id) => st.symbolsById.get(id)).filter((s): s is SymbolRec => !!s).map(toHit)
}
function calleesIn(st: GraphState, name: string): SymbolHit[] {
  const srcIds = new Set(st.idsByName.get(name) ?? [])
  if (srcIds.size === 0) return []
  const calleeIds = new Set(st.callEdges.filter((e) => srcIds.has(e.from)).map((e) => e.to))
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
    for (const e of st.callEdges) {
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
  return readStates(projectKey).flatMap((st) => callersIn(st, name))
}
/** Symbols called by any symbol named `name`. */
export function codeCallees(name: string, projectKey?: string): SymbolHit[] {
  return readStates(projectKey).flatMap((st) => calleesIn(st, name))
}
/** Blast radius: transitive callers of `name` — what could break if you change it. */
export function codeImpact(name: string, maxDepth = 6, projectKey?: string): SymbolHit[] {
  return readStates(projectKey).flatMap((st) => impactIn(st, name, maxDepth))
}

/** One-call structural answer: the best-matching symbol, its source, and direct callers/callees. */
export async function codeExplore(
  query: string,
  readSource?: (file: string) => string | Promise<string>,
  projectKey?: string
): Promise<ExploreResult | null> {
  if (!query || !query.trim()) return null
  const q = query.toLowerCase()
  const keyed: Array<[string, GraphState]> =
    projectKey === ALL_REPOS ? [...graphs.entries()] : [[projectKey ?? activeKey, readState(projectKey)]]
  for (const [key, st] of keyed) {
    const exact = st.idsByName.get(query)
    let sym: SymbolRec | undefined
    if (exact && exact.length) sym = st.symbolsById.get(exact[0])
    else sym = [...st.symbolsById.values()].find((s) => s.name.toLowerCase().includes(q))
    if (!sym) continue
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

export function codeGraphStats(projectKey?: string): CodeGraphStats {
  if (projectKey === ALL_REPOS) {
    let files = 0, symbols = 0, edges = 0
    for (const st of graphs.values()) {
      files += st.idsByFile.size
      symbols += st.symbolsById.size
      edges += st.callEdges.length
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
 *  paths (the graph does not store the root it was built from). */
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
  for (const e of st.callEdges) {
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

export function _resetCodeGraphForTests(): void {
  dir = null
  graphs.clear()
  sweeping.clear()
  filling.clear()
  revisions.clear()
  loading.clear()
  roots.clear()
  loadGen++
  activeKey = ''
  sweepCounters.parsed = sweepCounters.skippedLarge = sweepCounters.pauses = 0
}
