// WP6 fix round 5. Each behaviour is tested through the calls production makes (the watcher's reindexWatchedChange, the
// world's build and the pane's openedInPane), on real folders:
// - W5-1: an edit to a project with no graph starts the full build of its folder; it never makes a graph of its own.
// - W5-2: a legacy graph schedules its folder's full build at load, and Explore says the project is being indexed until
//   it lands, never an empty source as if that were the answer.
// - W5-3: only the folder that claimed a key's root (or the one the pane opened) sets it; the pane's folder outranks a
//   claim made first by a case-variant sibling, whose watcher and builds are then refused.
// - W5-4: a file made and re-indexed while a build lists the folder is in the graph the build swaps in, and saves.
// - W5-5: a legacy graph that names more than one folder of its key, or one with a case-variant sibling, is set aside.
// - and the cheap items: a temp name per save, this format's paths confined at load, a build's finally clearing only
//   its own fill, duplicate import keys refused, and the bounded waits (graphLoaded, openedInPane).
// The case-variant tests run only on Linux: there `Repo` and `repo` are two folders, and the key folds case only where
// the platform says names do (darwin is faked); on Windows and macOS the two spellings are one folder. The tests "on
// every OS" stand a mocked stat or access in for the second folder there: one denied (hang.fail) or gone (hang.gone).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { execFileSync } from 'child_process'

/** A real path (or a stat) that never comes back, under `hang.on`: a hung mount. */
const hang = vi.hoisted(() => ({
  on: null as string | null,
  fail: null as string | null,
  gone: null as string | null,
  goneBut: null as string | null,
  holdAccess: null as { hit: () => void; release: Promise<void> } | null,
  holdReal: null as { hit: () => void; release: Promise<void> } | null,
  holdDir: null as { at: string; hit: () => void; release: Promise<void> } | null,
  holdStat: null as { at: string; hit: () => void; release: Promise<void> } | null,
  throwReal: false,
  asIs: null as string | null,
  noDir: null as string | null,
}))
vi.mock('fs/promises', async (importOriginal) => {
  const m = await importOriginal<typeof import('fs/promises')>()
  const hung = (p: unknown): boolean => hang.on !== null && String(p).startsWith(hang.on)
  // `hang.holdReal` holds every real path (a confinement under way) until it is released. Under `hang.throwReal` the
  // call throws before it returns a promise; under `hang.asIs` a path is its own real path (a folder of its own, as a
  // case spelling is on Linux).
  const realpath = ((p: string, ...r: unknown[]) => {
    if (hang.throwReal) throw Object.assign(new Error('EIO'), { code: 'EIO' })
    return (async () => {
      if (hung(p)) return new Promise(() => {})
      const hold = hang.holdReal
      if (hold !== null) { hold.hit(); await hold.release }
      if (hang.asIs !== null && String(p).startsWith(hang.asIs)) return String(p)
      return (m.realpath as any)(p, ...r)
    })()
  }) as typeof m.realpath
  // Under `hang.fail`, a folder that is there but whose stat is denied: a spelling not known to be the same folder.
  // Under `hang.gone`, a folder that is not there (on Windows and macOS a case spelling of a folder always is); a stat
  // under `hang.goneBut` is let through (the saved graphs' folder, on a drive taken out: W7-5).
  const under = (at: string | null, p: unknown): boolean => at !== null && String(p).startsWith(at)
  const fail = (code: string): Promise<never> => Promise.reject(Object.assign(new Error(code), { code }))
  // `hang.holdStat` holds the stat of each path under its `at` (a claim's check of a spelling) until it is released.
  const stat = (async (p: string, ...r: unknown[]) => {
    const hold = hang.holdStat
    if (hold !== null && under(hold.at, p)) { hold.hit(); await hold.release }
    return hung(p) ? new Promise(() => {}) : under(hang.gone, p) && !under(hang.goneBut, p) ? fail('ENOENT')
      : under(hang.fail, p) ? fail('EACCES') : (m.stat as any)(p, ...r)
  }) as typeof m.stat
  // `hang.holdAccess` holds the check that a folder is gone until it is released.
  const access = (async (p: string, ...r: unknown[]) => {
    const hold = hang.holdAccess
    if (hold !== null) { hold.hit(); await hold.release }
    return under(hang.gone, p) ? fail('ENOENT') : under(hang.fail, p) ? fail('EACCES') : (m.access as any)(p, ...r)
  }) as typeof m.access
  // Under `hang.noDir`, a folder whose listing is denied. `hang.holdDir` holds the listing of the folders under its
  // `at` (the check for a folder beside a legacy graph's: nothing else in codeGraph lists a folder) until released.
  const readdir = (async (p: string, ...r: unknown[]) => {
    const hold = hang.holdDir
    if (hold !== null && under(hold.at, p)) { hold.hit(); await hold.release }
    return under(hang.noDir, p) ? fail('EACCES') : (m.readdir as any)(p, ...r)
  }) as typeof m.readdir
  return { ...m, default: { ...m, realpath, stat, access, readdir }, realpath, stat, access, readdir }
})
/** codeIngest's listing of a folder (a full build from the watcher or the load), counted: `listing.calls` holds each
 *  folder listed, and under `listing.empty` it lists nothing (a folder git cannot list). */
const listing = vi.hoisted(() => ({ empty: false, calls: [] as string[] }))
vi.mock('../../src/main/codeIngest', async (importOriginal) => {
  const m = await importOriginal<typeof import('../../src/main/codeIngest')>()
  const discoverRepoFiles = async (root: string): Promise<string[]> => {
    listing.calls.push(root)
    return listing.empty ? [] : m.discoverRepoFiles(root)
  }
  return { ...m, discoverRepoFiles }
})

import {
  initCodeGraph,
  buildCodeGraph,
  reindexPaths,
  reindexRepoGraph,
  reindexWatchedChange,
  persistCodeGraph,
  openedInPane,
  graphLoaded,
  codeGraphReady,
  codeExplore,
  exploreOrWaiting,
  graphWaiting,
  codeSymbols,
  codeGraphStats,
  graphKeyForRoot,
  graphStale,
  graphSweeping,
  activeProjectKey,
  activateAfter,
  oneFolder,
  _savesUnderWay,
  CODE_GRAPH_VERSION,
  _resetCodeGraphForTests,
} from '../../src/main/codeGraph'
import { RENAME_TRIES } from '../../src/main/graphSave'

let base = ''
let gdir = ''
const platform = process.platform
/** What a test holds that its own `finally` would let go: a timed-out test never runs its `finally`, afterEach does. */
const onTeardown: Array<() => void> = []
beforeEach(() => {
  _resetCodeGraphForTests()
  base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cg-w5-')))
  gdir = path.join(base, 'graphs')
  fs.mkdirSync(gdir)
})
afterEach(async () => {
  // A test that timed out while it held a save's write lets it go here, and its save settles before the next test, so
  // no save of it is still under way there (_savesUnderWay) or writes into its folder; its spies are put back too, so
  // the next test's spyOn makes a spy of its own instead of taking up this one, calls counted and all.
  const held = onTeardown.splice(0)
  for (const letGo of held) letGo()
  if (held.length > 0) await vi.waitFor(() => expect(_savesUnderWay()).toBe(0), { timeout: 10_000 })
  vi.restoreAllMocks()
  _resetCodeGraphForTests()
  hang.on = null
  hang.fail = null
  hang.gone = null
  hang.goneBut = null
  hang.holdAccess = null
  hang.holdReal = null
  hang.holdDir = null
  hang.holdStat = null
  hang.throwReal = false
  hang.asIs = null
  hang.noDir = null
  listing.empty = false
  listing.calls.length = 0
  vi.useRealTimers()
  Object.defineProperty(process, 'platform', { value: platform })
  fs.rmSync(base, { recursive: true, force: true })
})

const read = async (f: string): Promise<string> => fs.readFileSync(f, 'utf8')
/** A folder `name` under the test's folder holding `files` (name to text), checked in to git when `git` is set. */
function folder(name: string, files: Record<string, string>, git = true): string {
  const root = path.join(base, name)
  fs.mkdirSync(root, { recursive: true })
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true })
    fs.writeFileSync(path.join(root, f), text)
  }
  if (git) {
    execFileSync('git', ['init', '-q'], { cwd: root })
    execFileSync('git', ['add', '-A'], { cwd: root })
  }
  return root
}
const fn = (name: string): string => `export function ${name}() { return 1 }\n`
const names = (key: string): string[] => codeSymbols('', 50, key).map((s) => s.name).sort()
const savedPath = (key: string): string => path.join(gdir, `code-graph-${key}.json`)
const saved = (key: string): { version?: number; root?: string; symbols: Array<{ name: string }>; imports: Array<[string, string[]]> } =>
  JSON.parse(fs.readFileSync(savedPath(key), 'utf8'))
/** The device of `at`, as a saved graph records it (W7-4). */
const devOf = (at: string): string => String(fs.statSync(at, { bigint: true }).dev)
/** A saved symbol record as a build writes one. */
const rec = (file: string, name: string, line = 1) =>
  ({ id: `${file}#${name}@${line}`, name, kind: 'function', file, startLine: line, endLine: line, lang: 'typescript', refs: [] })
/** A gate: `reached` resolves once the held step starts, `open()` lets it go on. */
function gate(): { reached: Promise<void>; hit: () => void; open: () => void; release: Promise<void> } {
  let hit!: () => void
  let open!: () => void
  const reached = new Promise<void>((r) => { hit = r })
  const release = new Promise<void>((r) => { open = r })
  return { reached, hit, open, release }
}
/** Names fold case here as on macOS (projectKeyOf), while the folders stay two on the Linux disk. */
const foldCase = (): void => { Object.defineProperty(process, 'platform', { value: 'darwin' }) }

// foldCase's stub never outlives its test: afterEach puts the real platform back (these two run in order).
describe('foldCase is undone after each test', () => {
  it('a test that folds case reads as darwin', () => { foldCase(); expect(process.platform).toBe('darwin') })
  it('pin: platform-restored: the next test reads the real platform again', () => { expect(process.platform).toBe(platform) })
})

describe('W5-1: an edit never makes a graph of its own', () => {
  it('an edit to a project with no graph builds the whole folder, current and saved', async () => {
    const root = folder('proj', { 'a.ts': fn('alpha'), 'b.ts': fn('beta') })
    const key = graphKeyForRoot(root)
    initCodeGraph(gdir)
    await reindexWatchedChange(root, ['a.ts'], read)
    expect({ names: names(key), files: codeGraphStats(key).files, stale: graphStale(key) }).toEqual({ names: ['alpha', 'beta'], files: 2, stale: false })
    const s = saved(key)
    expect({ version: s.version, root: s.root, files: s.imports.map(([f]) => path.basename(f)).sort() })
      .toEqual({ version: CODE_GRAPH_VERSION, root, files: ['a.ts', 'b.ts'] })
  })
})

describe('W5-2: a legacy graph is rebuilt at once, and Explore says so meanwhile', () => {
  it('legacy load, then Explore reports indexing, then the build lands and the source is served', async () => {
    const root = folder('proj', { 'a.ts': fn('alpha') }, false)
    const a = path.join(root, 'a.ts')
    const key = graphKeyForRoot(root)
    fs.writeFileSync(savedPath(key), JSON.stringify({ symbols: [rec(a, 'alpha')], imports: [[a, []]] }))
    const g = gate()
    const rebuild = vi.fn(async (r: string) => {
      await g.release
      await buildCodeGraph({ listFiles: async () => [a], readFile: read, root: r }, graphKeyForRoot(r))
    })
    initCodeGraph(gdir, { rebuild })
    await codeGraphReady()
    await vi.waitFor(() => expect(rebuild).toHaveBeenCalledWith(root))
    const before = await codeExplore('alpha', undefined, key)
    expect({ name: before?.symbol.name, source: before?.source, indexing: before?.indexing }).toEqual({ name: 'alpha', source: '', indexing: true })
    g.open()
    await vi.waitFor(() => expect(graphStale(key)).toBe(false))
    const after = await codeExplore('alpha', undefined, key)
    expect({ source: after?.source, indexing: after?.indexing }).toEqual({ source: fn('alpha').trimEnd(), indexing: undefined })
  })
})

describe('W5-2/W5-5: Explore says why a project without a graph has no answer, never nothing', () => {
  it.runIf(process.platform === 'linux')('a legacy graph of Repo and repo is set aside: Explore says not indexed yet', async () => {
    const lower = folder('repo', { 'a.ts': fn('lowerFn') }, false)
    const upper = folder('Repo', { 'a.ts': fn('upperFn') }, false)
    foldCase()
    const key = graphKeyForRoot(lower)
    const la = path.join(lower, 'a.ts')
    const ua = path.join(upper, 'a.ts')
    fs.writeFileSync(savedPath(key), JSON.stringify({ symbols: [rec(la, 'lowerFn'), rec(ua, 'upperFn')], imports: [[la, []], [ua, []]] }))
    initCodeGraph(gdir, { rebuild: async () => {} })
    await codeGraphReady()
    expect({ waiting: graphWaiting(key), explore: await codeExplore('lowerFn', undefined, key) }).toEqual({ waiting: 'not-indexed', explore: null })
    // Once the pane opens repo and its build lands, the graph answers.
    await openedInPane(lower)
    await buildCodeGraph({ listFiles: async () => [la], readFile: read, root: lower }, key)
    expect({ waiting: graphWaiting(key), name: (await codeExplore('lowerFn', undefined, key))?.symbol.name }).toEqual({ waiting: null, name: 'lowerFn' })
  })

  it.runIf(process.platform === 'linux')('a legacy graph of repo with Repo beside it: indexing while repo is rebuilt, not indexed if that build fails', async () => {
    const lower = folder('repo', { 'a.ts': fn('lowerFn') }, false)
    folder('Repo', { 'a.ts': fn('upperFn') }, false)
    foldCase()
    const key = graphKeyForRoot(lower)
    const la = path.join(lower, 'a.ts')
    fs.writeFileSync(savedPath(key), JSON.stringify({ symbols: [rec(la, 'lowerFn')], imports: [[la, []]] }))
    const g = gate()
    const rebuild = vi.fn(async (_root: string) => { g.hit(); await g.release; throw new Error('mount gone') })
    initCodeGraph(gdir, { rebuild })
    await g.reached
    expect(graphWaiting(key)).toBe('indexing')
    g.open()
    await vi.waitFor(() => expect(graphWaiting(key)).toBe('not-indexed'))
  })

  it('exploreOrWaiting: the answer when there is one, why when the active project has no graph, null otherwise', async () => {
    const root = folder('proj', { 'a.ts': fn('alpha') }, false)
    const a = path.join(root, 'a.ts')
    const key = graphKeyForRoot(root)
    initCodeGraph(gdir)
    // No graph and nothing pending: nothing to say (a project never opened).
    expect(await exploreOrWaiting('alpha')).toBeNull()
    // A build under way and no graph yet: being indexed.
    const g = gate()
    const build = buildCodeGraph({ listFiles: async () => { g.hit(); await g.release; return [a] }, readFile: read, root }, key)
    await g.reached
    expect(await exploreOrWaiting('alpha')).toEqual({ waiting: 'indexing' })
    expect(await exploreOrWaiting('  ')).toBeNull() // an empty question is not asked
    g.open()
    await build
    expect((await exploreOrWaiting('alpha')) as unknown).toMatchObject({ symbol: { name: 'alpha' }, source: fn('alpha').trimEnd() })
    expect(await exploreOrWaiting('nothingLikeIt')).toBeNull() // a graph that has no such symbol: no match, as before
  })
})

describe.runIf(process.platform === 'linux')('W5-3: a case-variant folder never repoints a root (Linux: two folders)', () => {
  it('the first folder to claim the key keeps it: the sibling\'s watcher and build are refused', async () => {
    const lower = folder('repo', { 'a.ts': fn('lowerFn') })
    const upper = folder('Repo', { 'a.ts': fn('upperFn') })
    foldCase()
    const key = graphKeyForRoot(lower)
    expect(graphKeyForRoot(upper)).toBe(key)
    initCodeGraph(gdir)
    await reindexWatchedChange(lower, ['a.ts'], read) // claims the key, and builds the folder (W5-1)
    expect(names(key)).toEqual(['lowerFn'])
    await reindexWatchedChange(upper, ['a.ts'], read)
    await reindexRepoGraph(upper)
    expect(names(key)).toEqual(['lowerFn'])
    // A Rebuild of the sibling (the panel's build) is refused, and says by which folder: its name only, never its path.
    const refused = await buildCodeGraph({ listFiles: async () => [path.join(upper, 'a.ts')], readFile: read, root: upper }, key)
    expect(refused).toEqual({ files: 1, symbols: 1, edges: 0, caseVariantOf: 'repo' })
    const built = await buildCodeGraph({ listFiles: async () => [path.join(lower, 'a.ts')], readFile: read, root: lower }, key)
    expect(built).toEqual({ files: 1, symbols: 1, edges: 0 })
    expect(names(key)).toEqual(['lowerFn'])
    expect((await codeExplore('lowerFn', undefined, key))?.source).toBe(fn('lowerFn').trimEnd())
    expect(saved(key).root).toBe(lower)
  })

  it('the pane\'s folder outranks a sibling that claimed first: its graph is set aside, rebuilt from the pane\'s, and the sibling is ignored after', async () => {
    const lower = folder('repo', { 'a.ts': fn('lowerFn') })
    const upper = folder('Repo', { 'a.ts': fn('upperFn') })
    foldCase()
    const key = graphKeyForRoot(lower)
    initCodeGraph(gdir)
    await reindexWatchedChange(upper, ['a.ts'], read) // the watcher claims first
    expect(names(key)).toEqual(['upperFn'])
    await openedInPane(lower) // then the pane opens the variant
    expect(codeGraphStats(key)).toEqual({ files: 0, symbols: 0, edges: 0 })
    await reindexRepoGraph(lower) // the world's build of the pane's folder
    expect(names(key)).toEqual(['lowerFn'])
    await reindexWatchedChange(upper, ['a.ts'], read)
    await reindexRepoGraph(upper)
    expect(names(key)).toEqual(['lowerFn'])
    expect(saved(key).root).toBe(lower)
    expect((await codeExplore('lowerFn', undefined, key))?.source).toBe(fn('lowerFn').trimEnd())
  })

  it('a sibling\'s build under way when the pane opens the variant installs nothing', async () => {
    const lower = folder('repo', { 'a.ts': fn('lowerFn') })
    const upper = folder('Repo', { 'a.ts': fn('upperFn') })
    foldCase()
    const key = graphKeyForRoot(lower)
    initCodeGraph(gdir)
    const g = gate()
    const build = buildCodeGraph({ root: upper, listFiles: async () => { await g.release; return [path.join(upper, 'a.ts')] }, readFile: read }, key)
    await openedInPane(lower)
    g.open()
    await build
    expect(codeGraphStats(key)).toEqual({ files: 0, symbols: 0, edges: 0 })
    expect(fs.existsSync(savedPath(key))).toBe(false)
  })
})

describe('W5-4: the fill is registered before the listing', () => {
  it('a file made and watcher-indexed while the folder is listed is in the swapped graph and the saved one', async () => {
    const root = folder('proj', { 'a.ts': fn('alpha') }, false)
    const key = graphKeyForRoot(root)
    initCodeGraph(gdir)
    const g = gate()
    const build = buildCodeGraph({ root, listFiles: async () => { g.hit(); await g.release; return [path.join(root, 'a.ts')] }, readFile: read }, key)
    await g.reached // the listing is pending
    fs.writeFileSync(path.join(root, 'made.ts'), fn('made'))
    await reindexWatchedChange(root, ['made.ts'], read)
    g.open()
    await build
    expect(names(key)).toEqual(['alpha', 'made'])
    expect(saved(key).symbols.map((s) => s.name).sort()).toEqual(['alpha', 'made'])
  })
})

describe('W5-5: a legacy graph whose key names more than one folder is set aside', () => {
  it.runIf(process.platform === 'linux')('paths in both Repo and repo: nothing is installed and no rebuild runs', async () => {
    const lower = folder('repo', { 'a.ts': fn('lowerFn') }, false)
    const upper = folder('Repo', { 'a.ts': fn('upperFn') }, false)
    foldCase()
    const key = graphKeyForRoot(lower)
    const la = path.join(lower, 'a.ts')
    const ua = path.join(upper, 'a.ts')
    fs.writeFileSync(savedPath(key), JSON.stringify({ symbols: [rec(la, 'lowerFn'), rec(ua, 'upperFn')], imports: [[la, []], [ua, []]] }))
    const rebuild = vi.fn(async (_root: string) => {})
    initCodeGraph(gdir, { rebuild })
    await codeGraphReady()
    await new Promise((r) => setTimeout(r, 20))
    expect({ stats: codeGraphStats(key), stale: graphStale(key), rebuilt: rebuild.mock.calls.length })
      .toEqual({ stats: { files: 0, symbols: 0, edges: 0 }, stale: false, rebuilt: 0 })
  })

  it.runIf(process.platform === 'linux')('paths in repo alone, with Repo beside it: not installed, and repo is rebuilt', async () => {
    const lower = folder('repo', { 'a.ts': fn('lowerFn') }, false)
    folder('Repo', { 'a.ts': fn('upperFn') }, false)
    foldCase()
    const key = graphKeyForRoot(lower)
    const la = path.join(lower, 'a.ts')
    fs.writeFileSync(savedPath(key), JSON.stringify({ symbols: [rec(la, 'lowerFn')], imports: [[la, []]] }))
    const rebuild = vi.fn(async (_root: string) => {})
    initCodeGraph(gdir, { rebuild })
    await codeGraphReady()
    await vi.waitFor(() => expect(rebuild).toHaveBeenCalledWith(lower))
    expect(codeGraphStats(key)).toEqual({ files: 0, symbols: 0, edges: 0 })
  })

  // Where the disk folds case, `proj` and `PROJ` are one folder: a legacy graph spelling it both ways names one folder.
  it.runIf(process.platform !== 'linux')('paths in one folder spelled two ways: installed as stale, and rebuilt once', async () => {
    const root = folder('proj', { 'a.ts': fn('alpha'), 'b.ts': fn('beta') }, false)
    const key = graphKeyForRoot(root)
    const a = path.join(root, 'a.ts')
    const b = path.join(base, 'PROJ', 'b.ts')
    fs.writeFileSync(savedPath(key), JSON.stringify({ symbols: [rec(a, 'alpha'), rec(b, 'beta')], imports: [[a, []], [b, []]] }))
    const rebuild = vi.fn(async (_root: string) => {})
    initCodeGraph(gdir, { rebuild })
    await codeGraphReady()
    await vi.waitFor(() => expect(rebuild).toHaveBeenCalledWith(root))
    expect({ names: names(key), stale: graphStale(key), rebuilt: rebuild.mock.calls.length, waiting: graphWaiting(key) })
      .toEqual({ names: ['alpha', 'beta'], stale: true, rebuilt: 1, waiting: null })
  })

  it('paths in one folder with no sibling: installed as stale, and that folder is rebuilt', async () => {
    const root = folder('proj', { 'a.ts': fn('alpha') }, false)
    const key = graphKeyForRoot(root)
    const a = path.join(root, 'a.ts')
    fs.writeFileSync(savedPath(key), JSON.stringify({ symbols: [rec(a, 'alpha')], imports: [[a, []]] }))
    const rebuild = vi.fn(async (_root: string) => {})
    initCodeGraph(gdir, { rebuild })
    await codeGraphReady()
    await vi.waitFor(() => expect(rebuild).toHaveBeenCalledWith(root))
    expect({ names: names(key), stale: graphStale(key) }).toEqual({ names: ['alpha'], stale: true })
  })
})

describe('W7 saves: a key\'s saves run one at a time, and a failed one leaves nothing behind', () => {
  /** `proj` built and saved once; the spies are restored by the caller. */
  async function savedProj(): Promise<string> {
    const root = folder('proj', { 'a.ts': fn('alpha') }, false)
    const key = graphKeyForRoot(root)
    initCodeGraph(gdir)
    await buildCodeGraph({ root, listFiles: async () => [path.join(root, 'a.ts')], readFile: read }, key)
    await vi.waitFor(() => expect(fs.existsSync(savedPath(key))).toBe(true))
    return key
  }
  const eperm = (): Promise<never> => Promise.reject(Object.assign(new Error('EPERM'), { code: 'EPERM' }))
  const temps = (): string[] => fs.readdirSync(gdir).filter((n) => n.endsWith('.tmp'))
  /** fs.promises.rename failing with EPERM on its first `n` calls: since 1.63.5 a save tries a rename that fails
   *  with EPERM RENAME_TRIES times, so n = RENAME_TRIES fails one save. */
  function epermFirst(n: number): { mockRestore: () => void } {
    const realRename = fs.promises.rename
    let calls = 0
    return vi.spyOn(fs.promises, 'rename').mockImplementation(((...a: Parameters<typeof realRename>) =>
      ++calls <= n ? eperm() : realRename(...a)) as typeof realRename)
  }

  it('two saves of one key asked for at once run one after the other: write, rename, write, rename', async () => {
    const key = await savedProj()
    const write = vi.spyOn(fs.promises, 'writeFile')
    const rename = vi.spyOn(fs.promises, 'rename')
    try {
      await Promise.all([persistCodeGraph(key), persistCodeGraph(key)])
      const order = [
        ...write.mock.invocationCallOrder.map((n) => [n, 'write'] as const),
        ...rename.mock.invocationCallOrder.map((n) => [n, 'rename'] as const),
      ].sort((a, b) => a[0] - b[0]).map(([, what]) => what)
      expect(order).toEqual(['write', 'rename', 'write', 'rename'])
    } finally {
      write.mockRestore()
      rename.mockRestore()
    }
    expect(temps()).toEqual([])
  })

  it('a save whose rename fails (EPERM) leaves no temp file, and the graph saved before it stays', async () => {
    const key = await savedProj()
    const before = fs.readFileSync(savedPath(key), 'utf8')
    const rename = epermFirst(RENAME_TRIES)
    try {
      expect(await persistCodeGraph(key)).toEqual({ ok: false, code: 'EPERM' })
    } finally {
      rename.mockRestore()
    }
    expect({ temps: temps(), file: fs.readFileSync(savedPath(key), 'utf8') }).toEqual({ temps: [], file: before })
  })

  it('pin: a save that fails does not stop the next save of its key: that one lands', async () => {
    const key = await savedProj()
    fs.rmSync(savedPath(key))
    const rename = epermFirst(RENAME_TRIES)
    try {
      // One of the two fails (which one is the first to take its turn), and the other lands.
      const outcomes = await Promise.all([persistCodeGraph(key), persistCodeGraph(key)])
      expect(outcomes.map((o) => (o.ok ? 'ok' : o.code)).sort()).toEqual(['EPERM', 'ok'])
    } finally {
      rename.mockRestore()
    }
    expect(saved(key).symbols.map((s) => s.name)).toEqual(['alpha'])
  })

  it('a save asked for while an earlier save of its key is under way waits for it, after a save before both has settled', async () => {
    const key = await savedProj()
    const realWrite = fs.promises.writeFile
    let release: (() => void) | undefined
    let n = 0
    const write = vi.spyOn(fs.promises, 'writeFile').mockImplementation(((...a: Parameters<typeof realWrite>) =>
      ++n === 2 ? new Promise<void>((r) => {
        release = () => { release = undefined; r(realWrite(...a)) }
        onTeardown.push(() => release?.())
      }) : realWrite(...a)) as typeof realWrite)
    // A save looks up its folder's device before it joins its file's queue (persistCodeGraph), so two saves asked for
    // in one order can join in the other (OF-19). The first save's lookup is held here, and the second save is asked
    // for only once the first has started its write, so the held write is the second's on every run.
    const held = gate()
    hang.holdStat = { at: path.join(base, 'proj'), hit: held.hit, release: held.release }
    try {
      const first = persistCodeGraph(key)
      await held.reached // the first save's device lookup is under way, held
      hang.holdStat = null
      held.open()
      await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1)) // the first save is writing: it has its turn
      const second = persistCodeGraph(key) // its write is held
      await first
      await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(2))
      const third = persistCodeGraph(key)
      await new Promise((r) => setTimeout(r, 50))
      expect(write).toHaveBeenCalledTimes(2) // the third waits for the second
      release!()
      await Promise.all([second, third])
      expect({ writes: write.mock.calls.length, temps: temps() }).toEqual({ writes: 3, temps: [] })
    } finally {
      release?.() // only when the test stopped before it let the held write go: a second write would land after the test
      write.mockRestore()
    }
  })

  it('once its saves have settled, a key keeps no entry in the saves under way', async () => {
    const key = await savedProj()
    const rename = epermFirst(RENAME_TRIES)
    try {
      await Promise.all([persistCodeGraph(key), persistCodeGraph(key), persistCodeGraph(key)])
    } finally {
      rename.mockRestore()
    }
    expect(_savesUnderWay()).toBe(0)
  })
})

describe('W5 cheap items', () => {
  it(':717 each save writes a temp file of its own (pid and a counter), then renames it', async () => {
    const root = folder('proj', { 'a.ts': fn('alpha') }, false)
    const key = graphKeyForRoot(root)
    initCodeGraph(gdir)
    await buildCodeGraph({ root, listFiles: async () => [path.join(root, 'a.ts')], readFile: read }, key)
    const write = vi.spyOn(fs.promises, 'writeFile')
    try {
      await Promise.all([persistCodeGraph(key), persistCodeGraph(key)])
      const temps = write.mock.calls.map((c) => String(c[0]))
      expect(temps).toHaveLength(2)
      expect(new Set(temps).size).toBe(2)
      for (const t of temps) expect(t.startsWith(`${savedPath(key)}.${process.pid}.`) && t.endsWith('.tmp')).toBe(true)
    } finally {
      write.mockRestore()
    }
    expect(saved(key).symbols.map((s) => s.name)).toEqual(['alpha'])
    expect(fs.readdirSync(gdir).filter((n) => n.endsWith('.tmp'))).toEqual([])
  })

  it(':285 this format\'s paths are confined at load: a path through a link out of the folder is dropped', async () => {
    const outside = folder('outside', { 'x.ts': fn('outsideFn') }, false)
    const root = folder('proj', { 'in.ts': fn('inside') }, false)
    fs.symlinkSync(outside, path.join(root, 'out'), 'junction')
    const key = graphKeyForRoot(root)
    const inside = path.join(root, 'in.ts')
    const linked = path.join(root, 'out', 'x.ts')
    fs.writeFileSync(savedPath(key), JSON.stringify({
      version: CODE_GRAPH_VERSION, root, symbols: [rec(inside, 'inside'), rec(linked, 'outsideFn')], imports: [[inside, []], [linked, []]],
    }))
    initCodeGraph(gdir)
    await codeGraphReady()
    expect({ names: names(key), files: codeGraphStats(key).files, stale: graphStale(key) }).toEqual({ names: ['inside'], files: 1, stale: false })
  })

  it(':560 a build\'s finally clears only its own fill: a reset and a new build meanwhile keep theirs', async () => {
    const KEY = 'fin'
    const A = '/w5/a.ts'
    const ga = gate()
    const gb = gate()
    const first = buildCodeGraph({ listFiles: async () => [A], readFile: async () => { ga.hit(); await ga.release; return fn('fromA') } }, KEY)
    await ga.reached // the first build is filling
    _resetCodeGraphForTests()
    const second = buildCodeGraph({ listFiles: async () => [A], readFile: async () => { gb.hit(); await gb.release; return fn('fromB') } }, KEY)
    await gb.reached // the second is filling
    ga.open()
    await first // its finally runs while the second still fills
    await reindexPaths(['/w5/edited.ts'], async () => fn('edited'), KEY)
    gb.open()
    await second
    expect(names(KEY)).toEqual(['edited', 'fromB'])
  })

  it(':242 a graph listing one file\'s imports twice is refused', async () => {
    const root = folder('proj', { 'a.ts': fn('alpha') }, false)
    const key = graphKeyForRoot(root)
    const a = path.join(root, 'a.ts')
    const graph = (imports: Array<[string, string[]]>) => JSON.stringify({ version: CODE_GRAPH_VERSION, root, symbols: [rec(a, 'alpha')], imports })
    fs.writeFileSync(savedPath(key), graph([[a, []]]))
    initCodeGraph(gdir)
    await codeGraphReady()
    expect(codeGraphStats(key).files).toBe(1) // the same graph with each file once loads
    fs.writeFileSync(savedPath(key), graph([[a, []], [a, ['./x']]]))
    initCodeGraph(gdir)
    await codeGraphReady()
    expect(codeGraphStats(key)).toEqual({ files: 0, symbols: 0, edges: 0 })
  })
})

describe('W5-3 on every OS: a refused build says which folder owns the project, and a reload never drops the claim', () => {
  /** `proj`, and `PROJ` spelled beside it: a second folder on Linux (names fold case as on macOS), the same one elsewhere. */
  function spellings(): { lower: string; other: string; key: string } {
    const lower = folder('proj', { 'a.ts': fn('alpha') }, false)
    const other = path.join(base, 'PROJ')
    if (process.platform === 'linux') {
      fs.mkdirSync(other)
      fs.writeFileSync(path.join(other, 'a.ts'), fn('upper'))
      foldCase()
    }
    const key = graphKeyForRoot(lower)
    expect(graphKeyForRoot(other)).toBe(key)
    return { lower, other, key }
  }

  it("a build of a spelling not known to be the owner's folder is refused, with the owner's name and no count of its own", async () => {
    const { lower, other, key } = spellings()
    initCodeGraph(gdir)
    await openedInPane(other) // the pane's folder owns the key
    hang.fail = other // and it cannot be checked to be `proj`
    const got = await buildCodeGraph({ root: lower, listFiles: async () => [path.join(lower, 'a.ts')], readFile: read }, key)
    expect(got).toEqual({ files: 0, symbols: 0, edges: 0, caseVariantOf: 'PROJ' })
    expect(names(key)).toEqual([])
  })

  it('a reload during a build forgets the claim: the build claims it again, saves its root, and Explore reads its source', async () => {
    const { lower, key } = spellings()
    initCodeGraph(gdir)
    const g = gate()
    const build = buildCodeGraph({ root: lower, listFiles: async () => { g.hit(); await g.release; return [path.join(lower, 'a.ts')] }, readFile: read }, key)
    await g.reached // claimed, and listing
    initCodeGraph(gdir) // Import Memory reloads the graphs
    g.open()
    expect(await build).toEqual({ files: 1, symbols: 1, edges: 0 })
    expect(saved(key).root).toBe(lower)
    expect((await codeExplore('alpha', undefined, key))?.source).toBe(fn('alpha').trimEnd())
  })

  it('a reload during a build that gives the key to another spelling refuses the build, which installs nothing', async () => {
    const { lower, other, key } = spellings()
    initCodeGraph(gdir)
    const g = gate()
    const build = buildCodeGraph({ root: lower, listFiles: async () => { g.hit(); await g.release; return [path.join(lower, 'a.ts')] }, readFile: read }, key)
    await g.reached
    const a = path.join(other, 'a.ts')
    fs.writeFileSync(savedPath(key), JSON.stringify({ version: CODE_GRAPH_VERSION, root: other, symbols: [rec(a, 'upper')], imports: [[a, []]] }))
    initCodeGraph(gdir) // the reloaded graph names `PROJ`
    await codeGraphReady()
    hang.fail = other
    g.open()
    expect(await build).toEqual({ files: 1, symbols: 1, edges: 0, caseVariantOf: 'PROJ' })
    expect(names(key)).toEqual(['upper'])
    // PROJ's graph is this format's: confined and served as current, so Explore answers from it (never 'not-indexed').
    expect({ waiting: graphWaiting(key), stale: graphStale(key) }).toEqual({ waiting: null, stale: false })
    expect((await codeExplore('upper', undefined, key))?.symbol.name).toBe('upper')
  })

  it("a build of the owner's folder spelled otherwise is let through", async () => {
    const lower = folder('proj', { 'a.ts': fn('alpha') }, false)
    const other = path.join(base, 'PROJ')
    if (process.platform === 'linux') {
      fs.symlinkSync(lower, other) // one folder under two spellings, as on a disk that folds case
      foldCase()
    }
    const key = graphKeyForRoot(lower)
    initCodeGraph(gdir)
    await openedInPane(other)
    expect(await buildCodeGraph({ root: lower, listFiles: async () => [path.join(lower, 'a.ts')], readFile: read }, key))
      .toEqual({ files: 1, symbols: 1, edges: 0 })
    expect(names(key)).toEqual(['alpha'])
  })

  it('a saved graph of this format that confinement empties is built again from its folder: indexing meanwhile', async () => {
    const lower = folder('proj', { 'a.ts': fn('alpha') }, false)
    const other = path.join(base, 'PROJ')
    if (process.platform === 'linux') {
      fs.mkdirSync(other)
      foldCase()
    }
    const key = graphKeyForRoot(lower)
    const b = path.join(other, 'b.ts') // not there: nothing of the graph is left
    fs.writeFileSync(savedPath(key), JSON.stringify({ version: CODE_GRAPH_VERSION, root: other, symbols: [rec(b, 'gone')], imports: [[b, []]] }))
    const g = gate()
    const rebuild = vi.fn(async (_root: string) => { g.hit(); await g.release })
    initCodeGraph(gdir, { rebuild })
    await g.reached
    expect({ built: rebuild.mock.calls, waiting: graphWaiting(key), explore: await codeExplore('gone', undefined, key) })
      .toEqual({ built: [[other]], waiting: 'indexing', explore: null })
    g.open()
    await vi.waitFor(() => expect(graphWaiting(key)).toBeNull())
  })

  it('a saved graph whose folder is gone (renamed in case) gives way: the folder there now claims the key, and is served', async () => {
    const lower = folder('proj', { 'a.ts': fn('alpha') }, false)
    const other = path.join(base, 'PROJ') // never made: on Linux it was renamed to proj
    // Read before foldCase, which makes the platform read as darwin from here on.
    const linux = process.platform === 'linux'
    if (linux) foldCase()
    const key = graphKeyForRoot(lower)
    const a = path.join(other, 'a.ts')
    fs.writeFileSync(savedPath(key), JSON.stringify({ version: CODE_GRAPH_VERSION, root: other, symbols: [rec(a, 'upper')], imports: [[a, []]] }))
    hang.gone = other // elsewhere PROJ is proj's spelling, so it is made to read as gone
    initCodeGraph(gdir)
    await codeGraphReady()
    expect(await buildCodeGraph({ root: lower, listFiles: async () => [path.join(lower, 'a.ts')], readFile: read }, key))
      .toEqual({ files: 1, symbols: 1, edges: 0 })
    expect(names(key)).toEqual(['alpha'])
    expect(saved(key).root).toBe(lower)
    expect((await codeExplore('alpha', undefined, key))?.source).toBe(fn('alpha').trimEnd())
    // PROJ's graph is replaced, never merged (on Windows and macOS it was installed first): no path, symbol or edge of
    // it is left, in the graph or in the saved file.
    expect(await codeExplore('upper', undefined, key)).toBeNull()
    expect(saved(key).imports.map(([f]) => f)).toEqual([path.join(lower, 'a.ts')])
    expect(JSON.stringify(saved(key))).not.toMatch(/PROJ|upper/)
    // PROJ comes back, a folder of its own (stood in for by a denied stat where the disk folds case): its watcher and
    // its build are refused, naming proj...
    hang.gone = null
    hang.fail = other
    if (linux) {
      fs.mkdirSync(other)
      fs.writeFileSync(path.join(other, 'a.ts'), fn('upper'))
    }
    const buildOther = (): Promise<unknown> =>
      buildCodeGraph({ root: other, listFiles: async () => [path.join(other, 'a.ts')], readFile: read }, key)
    await reindexWatchedChange(other, ['a.ts'], read)
    expect(await buildOther()).toEqual({ files: 1, symbols: 1, edges: 0, caseVariantOf: 'proj' })
    expect({ names: names(key), root: saved(key).root }).toEqual({ names: ['alpha'], root: lower })
    // ...unless the pane opens PROJ, which outranks proj's claim: proj's graph is set aside, and PROJ's is built.
    await openedInPane(other)
    hang.fail = null
    expect(await buildOther()).toEqual({ files: 1, symbols: 1, edges: 0 })
    expect({ names: names(key), root: saved(key).root }).toEqual({ names: [linux ? 'upper' : 'alpha'], root: other })
  })

  it("a gone folder's claim passes to a build only if no other folder took it meanwhile", async () => {
    const lower = folder('proj', { 'a.ts': fn('alpha') }, false)
    const other = path.join(base, 'PROJ')
    const pane = path.join(base, 'Proj')
    if (process.platform === 'linux') foldCase()
    const key = graphKeyForRoot(lower)
    initCodeGraph(gdir)
    await openedInPane(other) // PROJ claims the key, and is gone
    hang.gone = other
    const g = gate()
    hang.holdAccess = { hit: g.hit, release: g.release }
    const build = buildCodeGraph({ root: lower, listFiles: async () => [path.join(lower, 'a.ts')], readFile: read }, key)
    await g.reached // the build is checking that PROJ is gone
    hang.holdAccess = null
    await openedInPane(pane) // and the pane opens Proj meanwhile: Proj owns the key
    g.open()
    expect(await build).toEqual({ files: 0, symbols: 0, edges: 0, caseVariantOf: 'Proj' })
    expect(names(key)).toEqual([])
  })
})

describe('W5 edges: what a save, a load, a pane and a build leave behind', () => {
  it('pin: W51-persist-makes: a save with no graph writes nothing: the saved file stays as it was', async () => {
    const root = folder('proj', { 'a.ts': fn('alpha') }, false)
    const key = graphKeyForRoot(root)
    const later = JSON.stringify({ version: CODE_GRAPH_VERSION + 1, symbols: [], imports: [] }) // a later format: not loaded
    fs.writeFileSync(savedPath(key), later)
    initCodeGraph(gdir)
    await codeGraphReady()
    await persistCodeGraph(key)
    expect({ saved: fs.readFileSync(savedPath(key), 'utf8'), files: codeGraphStats(key).files }).toEqual({ saved: later, files: 0 })
  })

  it("pin: W52-indexing-roots: a full build over a graph whose folder is known: Explore goes on reading its source, never 'indexing'", async () => {
    const root = folder('proj', { 'a.ts': fn('alpha') }, false)
    const a = path.join(root, 'a.ts')
    const key = graphKeyForRoot(root)
    initCodeGraph(gdir)
    await buildCodeGraph({ root, listFiles: async () => [a], readFile: read }, key)
    const g = gate()
    const build = buildCodeGraph({ root, listFiles: async () => { g.hit(); await g.release; return [a] }, readFile: read }, key)
    await g.reached
    const hit = await codeExplore('alpha', undefined, key)
    expect({ source: hit?.source, indexing: hit?.indexing }).toEqual({ source: fn('alpha').trimEnd(), indexing: undefined })
    g.open()
    await build
  })

  it('pin: EMPTY-legacy-goes-on: a legacy graph with nothing left is as if none were saved: no answer pending, and a build of the folder is served', async () => {
    const root = folder('proj', { 'a.ts': fn('alpha') }, false)
    const key = graphKeyForRoot(root)
    const gone = path.join(root, 'gone.ts')
    fs.writeFileSync(savedPath(key), JSON.stringify({ symbols: [rec(gone, 'gone')], imports: [[gone, []]] }))
    const rebuild = vi.fn(async (_root: string) => {})
    initCodeGraph(gdir, { rebuild })
    await codeGraphReady()
    expect({ waiting: graphWaiting(key), rebuilt: rebuild.mock.calls.length, files: codeGraphStats(key).files })
      .toEqual({ waiting: null, rebuilt: 0, files: 0 })
    expect(await buildCodeGraph({ root, listFiles: async () => [path.join(root, 'a.ts')], readFile: read }, key))
      .toEqual({ files: 1, symbols: 1, edges: 0 })
  })

  it('pin: C285-root-any-key: a saved graph whose root is a folder of another project is not loaded, and claims nothing', async () => {
    const root = folder('proj', { 'a.ts': fn('alpha') }, false)
    const elsewhere = folder('elsewhere', { 'b.ts': fn('foreign') }, false)
    const key = graphKeyForRoot(root)
    const b = path.join(elsewhere, 'b.ts')
    fs.writeFileSync(savedPath(key), JSON.stringify({ version: CODE_GRAPH_VERSION, root: elsewhere, symbols: [rec(b, 'foreign')], imports: [[b, []]] }))
    initCodeGraph(gdir)
    await codeGraphReady()
    expect(names(key)).toEqual([])
    expect(await buildCodeGraph({ root, listFiles: async () => [path.join(root, 'a.ts')], readFile: read }, key))
      .toEqual({ files: 1, symbols: 1, edges: 0 })
    expect(names(key)).toEqual(['alpha'])
  })

  it('pin: W53-no-aside: the pane opening another folder while a saved graph is confined: that graph is never installed', async () => {
    const lower = folder('proj', { 'a.ts': fn('alpha') }, false)
    const other = path.join(base, 'PROJ')
    if (process.platform === 'linux') foldCase()
    const key = graphKeyForRoot(lower)
    const a = path.join(lower, 'a.ts')
    fs.writeFileSync(savedPath(key), JSON.stringify({ version: CODE_GRAPH_VERSION, root: lower, symbols: [rec(a, 'alpha')], imports: [[a, []]] }))
    const g = gate()
    hang.holdReal = { hit: g.hit, release: g.release }
    initCodeGraph(gdir)
    const confined = codeGraphReady() // the confinement itself, though the pane forgets it
    await g.reached // proj's graph is being confined
    hang.holdReal = null
    hang.fail = other // PROJ is another folder (where the disk folds case, its stat is denied)
    await openedInPane(other)
    g.open()
    await confined
    expect(names(key)).toEqual([])
  })

  it("pin: W53-rebuild-root: the pane opening a folder while a legacy graph is confined: the rebuild is of the pane's folder", async () => {
    const lower = folder('proj', { 'a.ts': fn('alpha') }, false)
    const other = path.join(base, 'PROJ') // on Linux the pane's spelling is not on disk
    if (process.platform === 'linux') foldCase()
    const key = graphKeyForRoot(lower)
    const a = path.join(lower, 'a.ts')
    fs.writeFileSync(savedPath(key), JSON.stringify({ symbols: [rec(a, 'alpha')], imports: [[a, []]] }))
    const g = gate()
    hang.holdReal = { hit: g.hit, release: g.release }
    const rebuild = vi.fn(async (_root: string) => {})
    initCodeGraph(gdir, { rebuild })
    await g.reached
    hang.holdReal = null
    await openedInPane(other) // no folder had claimed the key: the pane's takes it
    g.open()
    await codeGraphReady()
    await vi.waitFor(() => expect(rebuild).toHaveBeenCalled())
    expect(rebuild.mock.calls).toEqual([[other]])
  })

  it('pin: W53-build-epoch: a build that names no folder, under way when the pane opens another: installs nothing', async () => {
    const lower = folder('proj', { 'a.ts': fn('alpha') }, false)
    const other = path.join(base, 'PROJ')
    if (process.platform === 'linux') foldCase()
    const key = graphKeyForRoot(lower)
    initCodeGraph(gdir)
    await openedInPane(lower)
    const g = gate()
    const build = buildCodeGraph({ listFiles: async () => { g.hit(); await g.release; return [path.join(lower, 'a.ts')] }, readFile: read }, key)
    await g.reached
    hang.fail = other
    await openedInPane(other)
    g.open()
    await build
    expect(names(key)).toEqual([])
  })
})

describe.runIf(process.platform === 'linux')('W5-5 on Linux: folders of one key under parents spelled apart', () => {
  it('pin: W55-no-length: a legacy graph naming base/Sub/repo and base/sub/repo is set aside, though neither has a sibling beside it', async () => {
    const one = folder('Sub/repo', { 'a.ts': fn('oneFn') }, false)
    const two = folder('sub/repo', { 'a.ts': fn('twoFn') }, false)
    foldCase()
    const key = graphKeyForRoot(one)
    expect(graphKeyForRoot(two)).toBe(key)
    const oa = path.join(one, 'a.ts')
    const ta = path.join(two, 'a.ts')
    fs.writeFileSync(savedPath(key), JSON.stringify({ symbols: [rec(oa, 'oneFn'), rec(ta, 'twoFn')], imports: [[oa, []], [ta, []]] }))
    const rebuild = vi.fn(async (_root: string) => {})
    initCodeGraph(gdir, { rebuild })
    await codeGraphReady()
    expect({ waiting: graphWaiting(key), names: names(key), rebuilt: rebuild.mock.calls.length })
      .toEqual({ waiting: 'not-indexed', names: [], rebuilt: 0 })
  })
})

// Every branch a load, a set-aside and a rebuild take, on every OS: where the disk folds case, a stat or a real path
// stands in for the second folder of a key (hang.fail, hang.asIs), as Linux has it on disk.
describe('W5 loads on every OS: a folder gone, a confinement that throws, a sibling, two folders, a reload', () => {
  it('a saved graph of this format whose folder is not there: nothing of it is installed, and that folder is built', async () => {
    const gone = path.join(base, 'gone')
    const key = graphKeyForRoot(gone)
    const a = path.join(gone, 'a.ts')
    fs.writeFileSync(savedPath(key), JSON.stringify({ version: CODE_GRAPH_VERSION, root: gone, symbols: [rec(a, 'alpha')], imports: [[a, []]] }))
    const rebuild = vi.fn(async (_root: string) => {})
    initCodeGraph(gdir, { rebuild })
    await codeGraphReady()
    await vi.waitFor(() => expect(rebuild).toHaveBeenCalled())
    expect({ built: rebuild.mock.calls, names: names(key) }).toEqual({ built: [[gone]], names: [] })
  })

  it('a saved graph whose confinement throws is not installed, and its load is over: nothing pending, nothing built', async () => {
    const root = folder('proj', { 'a.ts': fn('alpha') }, false)
    const key = graphKeyForRoot(root)
    const a = path.join(root, 'a.ts')
    fs.writeFileSync(savedPath(key), JSON.stringify({ version: CODE_GRAPH_VERSION, root, symbols: [rec(a, 'alpha')], imports: [[a, []]] }))
    const rebuild = vi.fn(async (_root: string) => {})
    hang.throwReal = true
    initCodeGraph(gdir, { rebuild })
    expect(await graphLoaded(key, 2000)).toBe(true)
    hang.throwReal = false
    expect({ names: names(key), waiting: graphWaiting(key), built: rebuild.mock.calls.length }).toEqual({ names: [], waiting: null, built: 0 })
  })

  it('a reload while a legacy graph is checked for a sibling: the first load installs nothing and builds nothing, the reload does both once', async () => {
    const root = folder('proj', { 'a.ts': fn('alpha') }, false)
    const key = graphKeyForRoot(root)
    const a = path.join(root, 'a.ts')
    fs.writeFileSync(savedPath(key), JSON.stringify({ symbols: [rec(a, 'alpha')], imports: [[a, []]] }))
    const rebuild = vi.fn(async (_root: string) => {})
    const g = gate()
    hang.holdDir = { at: base, hit: g.hit, release: g.release }
    initCodeGraph(gdir, { rebuild })
    await g.reached
    initCodeGraph(gdir, { rebuild })
    g.open()
    await codeGraphReady()
    await vi.waitFor(() => expect(rebuild).toHaveBeenCalled())
    await new Promise((r) => setTimeout(r, 20))
    expect({ built: rebuild.mock.calls, names: names(key), stale: graphStale(key) }).toEqual({ built: [[root]], names: ['alpha'], stale: true })
  })

  it('a legacy graph whose folder sits in a folder that cannot be listed: no sibling is known, so it is installed and built', async () => {
    const root = folder('proj', { 'a.ts': fn('alpha') }, false)
    const key = graphKeyForRoot(root)
    const a = path.join(root, 'a.ts')
    fs.writeFileSync(savedPath(key), JSON.stringify({ symbols: [rec(a, 'alpha')], imports: [[a, []]] }))
    const rebuild = vi.fn(async (_root: string) => {})
    hang.noDir = base
    initCodeGraph(gdir, { rebuild })
    await codeGraphReady()
    await vi.waitFor(() => expect(rebuild).toHaveBeenCalled())
    expect({ built: rebuild.mock.calls, names: names(key), stale: graphStale(key) }).toEqual({ built: [[root]], names: ['alpha'], stale: true })
  })

  it('the pane opening another spelling while a legacy graph is checked for a sibling: that graph is set aside, not installed, not built', async () => {
    if (process.platform === 'linux') foldCase()
    const root = folder('proj', { 'a.ts': fn('alpha') }, false)
    const other = path.join(base, 'PROJ')
    const key = graphKeyForRoot(root)
    expect(graphKeyForRoot(other)).toBe(key)
    const a = path.join(root, 'a.ts')
    fs.writeFileSync(savedPath(key), JSON.stringify({ symbols: [rec(a, 'alpha')], imports: [[a, []]] }))
    const rebuild = vi.fn(async (_root: string) => {})
    const g = gate()
    hang.holdDir = { at: base, hit: g.hit, release: g.release }
    initCodeGraph(gdir, { rebuild })
    await g.reached
    hang.holdDir = null
    await openedInPane(root)
    hang.fail = other // PROJ is there but its stat is denied: not known to be proj, so it is another folder
    await openedInPane(other)
    g.open()
    await new Promise((r) => setTimeout(r, 20))
    await codeGraphReady()
    expect({ built: rebuild.mock.calls.length, names: names(key) }).toEqual({ built: 0, names: [] })
  })

  it('a legacy graph of Repo with repo beside it, another folder of the key: not installed, Repo is built, and not indexed when that build fails', async () => {
    const linux = process.platform === 'linux'
    const lower = folder('repo', { 'a.ts': fn('lowerFn') }, false)
    const upper = path.join(base, 'Repo')
    if (linux) {
      folder('Repo', { 'a.ts': fn('upperFn') }, false)
      foldCase()
    }
    const key = graphKeyForRoot(lower)
    const ua = path.join(upper, 'a.ts')
    fs.writeFileSync(savedPath(key), JSON.stringify({ symbols: [rec(ua, 'upperFn')], imports: [[ua, []]] }))
    hang.fail = lower // where the disk folds case, repo is Repo: a denied stat stands in for a folder of its own
    const rebuild = vi.fn(async (_root: string) => { throw new Error('build failed') })
    initCodeGraph(gdir, { rebuild })
    await codeGraphReady()
    await vi.waitFor(() => expect(graphWaiting(key)).toBe('not-indexed'))
    expect({ built: rebuild.mock.calls, names: names(key) }).toEqual({ built: [[upper]], names: [] })
  })

  it('a legacy graph naming repo and Repo, two folders: nothing installed, nothing built, and not indexed', async () => {
    const linux = process.platform === 'linux'
    const lower = folder('repo', { 'a.ts': fn('lowerFn'), 'b.ts': fn('upperFn') }, false)
    const upper = path.join(base, 'Repo')
    if (linux) {
      folder('Repo', { 'b.ts': fn('upperFn') }, false)
      foldCase()
    }
    const key = graphKeyForRoot(lower)
    const la = path.join(lower, 'a.ts')
    const ub = path.join(upper, 'b.ts')
    fs.writeFileSync(savedPath(key), JSON.stringify({ symbols: [rec(la, 'lowerFn'), rec(ub, 'upperFn')], imports: [[la, []], [ub, []]] }))
    hang.asIs = upper // where the disk folds case, Repo is its own real path: a folder of its own, as on Linux
    const rebuild = vi.fn(async (_root: string) => {})
    initCodeGraph(gdir, { rebuild })
    await codeGraphReady()
    await new Promise((r) => setTimeout(r, 20))
    expect({ built: rebuild.mock.calls.length, names: names(key), waiting: graphWaiting(key) }).toEqual({ built: 0, names: [], waiting: 'not-indexed' })
  })

  it('the pane opening a path of no project (no folder yet) changes nothing: the graph there stays', async () => {
    const root = folder('proj', { 'a.ts': fn('alpha') }, false)
    const key = graphKeyForRoot(root)
    initCodeGraph(gdir)
    expect(await buildCodeGraph({ root, listFiles: async () => [path.join(root, 'a.ts')], readFile: read }, key)).toEqual({ files: 1, symbols: 1, edges: 0 })
    expect(graphKeyForRoot('')).toBe('')
    await openedInPane('')
    expect({ names: names(key), waiting: graphWaiting(key) }).toEqual({ names: ['alpha'], waiting: null })
  })
})

describe('W5 bounded waits: a hung mount never holds a reader', () => {
  it('graphLoaded gives false after `ms` when the confinement never settles, and the graph reads as stale', async () => {
    const root = folder('proj', { 'a.ts': fn('alpha') }, false)
    const key = graphKeyForRoot(root)
    const a = path.join(root, 'a.ts')
    fs.writeFileSync(savedPath(key), JSON.stringify({ version: CODE_GRAPH_VERSION, root, symbols: [rec(a, 'alpha')], imports: [[a, []]] }))
    hang.on = root
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    initCodeGraph(gdir)
    let got: boolean | undefined
    void graphLoaded(key, 3000).then((v) => { got = v })
    await vi.advanceTimersByTimeAsync(2999)
    expect(got).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect({ got, stale: graphStale(key), loaded: await graphLoaded('0123456789abcdef', 5) }).toEqual({ got: false, stale: true, loaded: true })
  })

  it('openedInPane takes a spelling it cannot check within `ms` as another folder: it resolves, and the claim is set aside', async () => {
    const lower = folder('proj', { 'a.ts': fn('alpha') }, false)
    const other = path.join(base, 'PROJ')
    if (process.platform === 'linux') {
      fs.mkdirSync(other)
      foldCase()
    }
    const key = graphKeyForRoot(lower)
    expect(graphKeyForRoot(other)).toBe(key)
    initCodeGraph(gdir)
    await buildCodeGraph({ root: lower, listFiles: async () => [path.join(lower, 'a.ts')], readFile: read }, key)
    expect(names(key)).toEqual(['alpha'])
    hang.on = other
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let done = false
    void openedInPane(other, 3000).then(() => { done = true })
    await vi.advanceTimersByTimeAsync(2999)
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect({ done, stats: codeGraphStats(key) }).toEqual({ done: true, stats: { files: 0, symbols: 0, edges: 0 } })
  })
})

describe('W5 startup cost: confining a saved graph of about 20k files', () => {
  it('times initCodeGraph to ready for a v2 graph of 20,000 files', async () => {
    const N = 20000
    const root = path.join(base, 'big')
    const symbols: ReturnType<typeof rec>[] = []
    const imports: Array<[string, string[]]> = []
    for (let d = 0; d < N / 100; d++) {
      const sub = path.join(root, `d${d}`)
      fs.mkdirSync(sub, { recursive: true })
      for (let i = 0; i < 100; i++) {
        const f = path.join(sub, `f${i}.ts`)
        fs.writeFileSync(f, '')
        symbols.push(rec(f, `s${d}_${i}`))
        imports.push([f, []])
      }
    }
    const key = graphKeyForRoot(root)
    fs.writeFileSync(savedPath(key), JSON.stringify({ version: CODE_GRAPH_VERSION, root, symbols, imports }))
    const t0 = performance.now()
    initCodeGraph(gdir)
    const sync = performance.now() - t0
    await codeGraphReady()
    const total = performance.now() - t0
    console.log(`[W5 timing] ${process.platform}: ${N} files, initCodeGraph ${sync.toFixed(0)} ms on the thread, confined and ready ${total.toFixed(0)} ms`)
    expect(codeGraphStats(key).files).toBe(N)
  }, 180_000)
})

// WP6 fix round 6.
describe('W6-1: only a build the user started moves the active project, and only once its claim passes', () => {
  /** `p`, and `q`'s legacy graph saved: its load schedules a background rebuild of `q`, held by `g`. */
  async function legacyQ(): Promise<{ p: string; pa: string; keyP: string; keyQ: string; g: ReturnType<typeof gate> }> {
    const p = folder('p', { 'a.ts': fn('pFn') }, false)
    const q = folder('q', { 'b.ts': fn('qFn') }, false)
    const qb = path.join(q, 'b.ts')
    const keyQ = graphKeyForRoot(q)
    fs.writeFileSync(savedPath(keyQ), JSON.stringify({ symbols: [rec(qb, 'qFn')], imports: [[qb, []]] }))
    const g = gate()
    const rebuild = vi.fn(async (r: string) => {
      g.hit()
      await g.release
      // As index.ts runs it: the background index, marked as such.
      await buildCodeGraph({ root: r, listFiles: async () => [qb], readFile: read, background: true }, graphKeyForRoot(r))
    })
    initCodeGraph(gdir, { rebuild })
    await g.reached
    return { p, pa: path.join(p, 'a.ts'), keyP: graphKeyForRoot(p), keyQ, g }
  }

  it('P is built, then a queued legacy rebuild of Q lands: a search with no project still answers from P', async () => {
    const { p, pa, keyP, keyQ, g } = await legacyQ()
    await buildCodeGraph({ root: p, listFiles: async () => [pa], readFile: read }, keyP)
    g.open()
    await vi.waitFor(() => expect(graphStale(keyQ)).toBe(false))
    expect({ active: activeProjectKey(), search: codeSymbols('', 50).map((s) => s.name), waiting: graphWaiting() })
      .toEqual({ active: keyP, search: ['pFn'], waiting: null })
  })

  it("P's build is under way when Q's rebuild lands: with no project named, Explore still says P is being indexed", async () => {
    const { p, pa, keyP, keyQ, g } = await legacyQ()
    const gp = gate()
    const build = buildCodeGraph({ root: p, listFiles: async () => { gp.hit(); await gp.release; return [pa] }, readFile: read }, keyP)
    await gp.reached
    g.open()
    await vi.waitFor(() => expect(graphStale(keyQ)).toBe(false))
    expect({ waiting: graphWaiting(), explore: await exploreOrWaiting('qFn') }).toEqual({ waiting: 'indexing', explore: { waiting: 'indexing' } })
    gp.open()
    await build
    expect(codeSymbols('', 50).map((s) => s.name)).toEqual(['pFn'])
  })

  it('a refused build leaves the active project as it was', async () => {
    const p = folder('p', { 'a.ts': fn('pFn') }, false)
    const lower = folder('proj', { 'a.ts': fn('alpha') }, false)
    const other = path.join(base, 'PROJ')
    if (process.platform === 'linux') {
      fs.mkdirSync(other)
      foldCase()
    }
    const keyP = graphKeyForRoot(p)
    const key = graphKeyForRoot(lower)
    initCodeGraph(gdir)
    await buildCodeGraph({ root: p, listFiles: async () => [path.join(p, 'a.ts')], readFile: read }, keyP)
    await openedInPane(other) // the pane's folder owns the key
    hang.fail = other // and it cannot be checked to be `proj`
    const got = await buildCodeGraph({ root: lower, listFiles: async () => [path.join(lower, 'a.ts')], readFile: read }, key)
    expect({ refused: got.caseVariantOf, active: activeProjectKey(), search: codeSymbols('', 50).map((s) => s.name) })
      .toEqual({ refused: 'PROJ', active: keyP, search: ['pFn'] })
  })
})

describe('W6-1: a user build that joins a background build of its folder (activateAfter)', () => {
  /** `p` built by the user (P is active), then a background build of `a`, held while it lists by `g`. */
  async function joined(): Promise<{ a: string; keyA: string; keyP: string; g: ReturnType<typeof gate>; bg: Promise<unknown> }> {
    const p = folder('p', { 'p.ts': fn('pFn') }, false)
    const a = folder('a', { 'a.ts': fn('aFn') }, false)
    const keyP = graphKeyForRoot(p)
    const keyA = graphKeyForRoot(a)
    initCodeGraph(gdir)
    await buildCodeGraph({ root: p, listFiles: async () => [path.join(p, 'p.ts')], readFile: read }, keyP)
    const g = gate()
    const bg = buildCodeGraph({ root: a, listFiles: async () => { g.hit(); await g.release; return [path.join(a, 'a.ts')] }, readFile: read, background: true }, keyA)
    await g.reached
    return { a, keyA, keyP, g, bg }
  }

  it('the project is the active one once the build it joined ends, and not before', async () => {
    const { a, keyA, keyP, g, bg } = await joined()
    const activate = activateAfter(a)
    expect(activeProjectKey()).toBe(keyP)
    g.open()
    await bg
    await activate()
    expect({ active: activeProjectKey(), search: codeSymbols('', 50).map((s) => s.name) }).toEqual({ active: keyA, search: ['aFn'] })
  })

  it('a project the user builds after the join stays the active one when the joined build ends', async () => {
    const { a, g, bg } = await joined()
    const activate = activateAfter(a)
    const b = folder('b', { 'b.ts': fn('bFn') }, false)
    const keyB = graphKeyForRoot(b)
    await buildCodeGraph({ root: b, listFiles: async () => [path.join(b, 'b.ts')], readFile: read }, keyB)
    g.open()
    await bg
    await activate()
    expect({ active: activeProjectKey(), search: codeSymbols('', 50).map((s) => s.name) }).toEqual({ active: keyB, search: ['bFn'] })
  })

  it('a folder whose claim is refused leaves the active project as it was', async () => {
    const p = folder('p', { 'p.ts': fn('pFn') }, false)
    const lower = folder('proj', { 'a.ts': fn('alpha') }, false)
    const other = path.join(base, 'PROJ')
    if (process.platform === 'linux') {
      fs.mkdirSync(other)
      foldCase()
    }
    const keyP = graphKeyForRoot(p)
    initCodeGraph(gdir)
    await buildCodeGraph({ root: p, listFiles: async () => [path.join(p, 'p.ts')], readFile: read }, keyP)
    await openedInPane(other)
    hang.fail = other
    await activateAfter(lower)()
    expect(activeProjectKey()).toBe(keyP)
  })
})

describe('W6-3: a build that installs nothing never swallows a watcher edit', () => {
  /** A git folder `proj` with a.ts, and a user build of it whose listing is held by `g`, then gives what `list` gives. */
  async function heldBuild(list: () => Promise<string[]>): Promise<{ root: string; key: string; g: ReturnType<typeof gate>; build: Promise<unknown> }> {
    const root = folder('proj', { 'a.ts': fn('alpha') })
    const key = graphKeyForRoot(root)
    initCodeGraph(gdir)
    const g = gate()
    const build = buildCodeGraph({ root, listFiles: async () => { g.hit(); await g.release; return list() }, readFile: read }, key)
    await g.reached
    return { root, key, g, build }
  }
  /** b.ts made in `root` and reported by its watcher. */
  async function addB(root: string): Promise<void> {
    fs.writeFileSync(path.join(root, 'b.ts'), fn('beta'))
    if (fs.existsSync(path.join(root, '.git'))) execFileSync('git', ['add', '-A'], { cwd: root })
    await reindexWatchedChange(root, ['b.ts'], read)
  }

  it('a listing that fails: the edit starts the full build of the folder it would have started with no build under way', async () => {
    const { root, key, g, build } = await heldBuild(async () => { throw Object.assign(new Error('EIO'), { code: 'EIO' }) })
    await addB(root)
    expect(names(key)).toEqual([]) // the edit reached only the graph the build is filling
    g.open()
    await build
    await vi.waitFor(() => expect(names(key)).toEqual(['alpha', 'beta']), { timeout: 15_000 })
    expect(listing.calls).toEqual([root])
  })

  it('an empty listing: the edit starts the full build of the folder', async () => {
    const { root, key, g, build } = await heldBuild(async () => [])
    await addB(root)
    g.open()
    await build
    await vi.waitFor(() => expect(names(key)).toEqual(['alpha', 'beta']), { timeout: 15_000 })
    expect(listing.calls).toEqual([root])
  })

  it("a refused build: the edit of the owner's folder starts the full build of that folder", async () => {
    const lower = folder('proj', { 'a.ts': fn('alpha') })
    const other = path.join(base, 'PROJ')
    const linux = process.platform === 'linux'
    if (linux) {
      folder('PROJ', { 'a.ts': fn('upper') })
      foldCase()
    }
    const key = graphKeyForRoot(lower)
    initCodeGraph(gdir)
    await openedInPane(other) // PROJ owns the key
    hang.fail = other // and it cannot be checked to be `proj`
    const g = gate()
    hang.holdAccess = { hit: g.hit, release: g.release }
    const build = buildCodeGraph({ root: lower, listFiles: async () => [path.join(lower, 'a.ts')], readFile: read }, key)
    await g.reached // the build is checking whether PROJ is gone
    hang.holdAccess = null
    hang.fail = null // PROJ is there: the build is refused
    await addB(other) // PROJ's watcher: its edit reaches only the graph the build is filling
    expect(names(key)).toEqual([])
    g.open()
    expect(((await build) as { caseVariantOf?: string }).caseVariantOf).toBe('PROJ')
    await vi.waitFor(() => expect(names(key)).toContain('beta'), { timeout: 15_000 })
    expect({ listed: listing.calls, names: names(key) }).toEqual({ listed: [other], names: linux ? ['beta', 'upper'] : ['alpha', 'beta'] })
  })

  it('pin: an empty listing with no edit is one build: nothing is listed again', async () => {
    const { key, g, build } = await heldBuild(async () => [])
    g.open()
    await build
    await new Promise((r) => setTimeout(r, 100))
    expect({ listed: listing.calls, names: names(key), sweeping: graphSweeping(key) }).toEqual({ listed: [], names: [], sweeping: false })
  })

  it('an edit that reached an empty build re-runs it once; that build listing nothing again starts no third', async () => {
    const { root, key, g, build } = await heldBuild(async () => [])
    await addB(root)
    listing.empty = true
    g.open()
    await build
    await vi.waitFor(() => expect(listing.calls).toEqual([root]))
    await vi.waitFor(() => expect(graphSweeping(key)).toBe(false))
    await new Promise((r) => setTimeout(r, 100))
    expect({ listed: listing.calls, names: names(key) }).toEqual({ listed: [root], names: [] })
  })
})

describe('W6-4: a saved graph whose folder is gone is forgotten, not rebuilt at every launch', () => {
  it('the first load builds it once and removes the saved file; the next load has nothing to build', async () => {
    const gone = path.join(base, 'gone')
    const key = graphKeyForRoot(gone)
    const a = path.join(gone, 'a.ts')
    // Saved with the device its folder was on (W7-4: a graph with none is kept until its file is old).
    fs.writeFileSync(savedPath(key), JSON.stringify({ version: CODE_GRAPH_VERSION, root: gone, dev: devOf(base), symbols: [rec(a, 'alpha')], imports: [[a, []]] }))
    const first = vi.fn(async (_root: string) => {})
    initCodeGraph(gdir, { rebuild: first })
    await vi.waitFor(() => expect(fs.existsSync(savedPath(key))).toBe(false))
    const second = vi.fn(async (_root: string) => {})
    initCodeGraph(gdir, { rebuild: second })
    await codeGraphReady()
    await new Promise((r) => setTimeout(r, 100))
    expect({ first: first.mock.calls, second: second.mock.calls.length }).toEqual({ first: [[gone]], second: 0 })
  })

  it('pin: a folder that is there but cannot be checked keeps its saved graph', async () => {
    const root = folder('proj', { 'a.ts': fn('alpha') }, false)
    const key = graphKeyForRoot(root)
    const a = path.join(root, 'a.ts')
    fs.writeFileSync(savedPath(key), JSON.stringify({ symbols: [rec(a, 'alpha')], imports: [[a, []]] })) // legacy: rebuilt at load
    const rebuild = vi.fn(async (_root: string) => { hang.fail = root }) // the build installs nothing, and the folder is denied
    initCodeGraph(gdir, { rebuild })
    await vi.waitFor(() => expect(rebuild).toHaveBeenCalledWith(root))
    await new Promise((r) => setTimeout(r, 100))
    expect(fs.existsSync(savedPath(key))).toBe(true)
  })

  it('pin: a folder that is there keeps its saved graph when its rebuild installs nothing', async () => {
    const root = folder('proj', { 'a.ts': fn('alpha') }, false)
    const key = graphKeyForRoot(root)
    const a = path.join(root, 'a.ts')
    fs.writeFileSync(savedPath(key), JSON.stringify({ symbols: [rec(a, 'alpha')], imports: [[a, []]] }))
    const rebuild = vi.fn(async (_root: string) => {})
    initCodeGraph(gdir, { rebuild })
    await vi.waitFor(() => expect(rebuild).toHaveBeenCalledWith(root))
    await new Promise((r) => setTimeout(r, 100))
    expect(fs.existsSync(savedPath(key))).toBe(true)
  })
})

describe('W6-5: temp files an earlier process left are removed at load', () => {
  it("an old temp file of another process is removed; this process's, a fresh one of another and other files stay", async () => {
    const key = 'abcdef0123456789'
    const hourAgo = Date.now() / 1000 - 3600
    const orphan = `${savedPath(key)}.${process.pid + 1}.3.tmp`
    const orphanDefault = path.join(gdir, `code-graph.json.${process.pid + 2}.1.tmp`)
    const live = `${savedPath(key)}.${process.pid}.7.tmp`
    const fresh = `${savedPath(key)}.${process.pid + 3}.1.tmp` // another process may be writing it now
    const other = path.join(gdir, 'notes.json.123.1.tmp')
    for (const f of [orphan, orphanDefault, live, fresh, other]) fs.writeFileSync(f, '{}')
    for (const f of [orphan, orphanDefault, live, other]) fs.utimesSync(f, hourAgo, hourAgo)
    initCodeGraph(gdir)
    await vi.waitFor(() => expect([fs.existsSync(orphan), fs.existsSync(orphanDefault)]).toEqual([false, false]))
    expect(fs.readdirSync(gdir).sort()).toEqual([path.basename(live), path.basename(fresh), path.basename(other)].sort())
  })

  it('an old temp file of another process that cannot be checked is left, and the load goes on', async () => {
    const hourAgo = Date.now() / 1000 - 3600
    const denied = `${savedPath('abcdef0123456789')}.${process.pid + 1}.3.tmp`
    const orphan = `${savedPath('0123456789abcdef')}.${process.pid + 1}.4.tmp`
    for (const f of [denied, orphan]) { fs.writeFileSync(f, '{}'); fs.utimesSync(f, hourAgo, hourAgo) }
    hang.fail = denied // its stat is denied: not known to be old, so not removed (and no rejection escapes)
    initCodeGraph(gdir)
    // The denied stat rejects at once; the other orphan's real stat and unlink finish only after that.
    await vi.waitFor(() => expect(fs.existsSync(orphan)).toBe(false))
    expect(fs.existsSync(denied)).toBe(true)
  })
})

// WP6 fix round 7.
describe("W7-1: a watched folder's full re-sweep never moves the active project", () => {
  /** P built by the user (P is active), and a watched folder C beside it. */
  async function pThenC(): Promise<{ c: string; keyP: string; keyC: string }> {
    const p = folder('p', { 'p.ts': fn('pFn') })
    const c = folder('c', { 'c.ts': fn('cFn') })
    const keyP = graphKeyForRoot(p)
    initCodeGraph(gdir)
    await buildCodeGraph({ root: p, listFiles: async () => [path.join(p, 'p.ts')], readFile: read }, keyP)
    return { c, keyP, keyC: graphKeyForRoot(c) }
  }

  it("C's watcher re-sweeps it (more than 2048 changes, or a clone into its .cache): C is built, and a search with no project answers from P", async () => {
    const { c, keyP, keyC } = await pThenC()
    await reindexWatchedChange(c, [], read)
    expect({ built: names(keyC), active: activeProjectKey(), search: codeSymbols('', 50).map((s) => s.name) })
      .toEqual({ built: ['cFn'], active: keyP, search: ['pFn'] })
  })

  it("an edit to C, which has no graph, builds all of C: a search with no project answers from P", async () => {
    const { c, keyP, keyC } = await pThenC()
    await reindexWatchedChange(c, ['c.ts'], read)
    expect({ built: names(keyC), active: activeProjectKey(), search: codeSymbols('', 50).map((s) => s.name) })
      .toEqual({ built: ['cFn'], active: keyP, search: ['pFn'] })
  })

  it('reindexRepoGraph of C builds it as a background build: the active project stays P', async () => {
    const { c, keyP, keyC } = await pThenC()
    expect(await reindexRepoGraph(c)).toEqual({ files: 1, symbols: 1, edges: 0 })
    expect({ built: names(keyC), active: activeProjectKey() }).toEqual({ built: ['cFn'], active: keyP })
  })
})

describe('W7-2: an edit still being read when a build ends with nothing installed is not lost', () => {
  /** A git folder `proj` with a.ts, a user build of it whose listing is held by `g` and then gives `list()`, and b.ts
   *  made there and reported by its watcher, whose read of b.ts is held by `r`. */
  async function editRead(list: () => Promise<string[]>) {
    const root = folder('proj', { 'a.ts': fn('alpha') })
    const key = graphKeyForRoot(root)
    initCodeGraph(gdir)
    const g = gate()
    const build = buildCodeGraph({ root, listFiles: async () => { g.hit(); await g.release; return list() }, readFile: read }, key)
    await g.reached
    fs.writeFileSync(path.join(root, 'b.ts'), fn('beta'))
    execFileSync('git', ['add', '-A'], { cwd: root })
    const r = gate()
    const watched = reindexWatchedChange(root, ['b.ts'], async (f) => { r.hit(); await r.release; return read(f) })
    await r.reached // the edit was decided while the build fills, and is being read
    return { root, key, g, build, r, watched }
  }

  it('the build lists nothing and ends while b.ts is read: the edit then starts the full build of the folder', async () => {
    const { root, key, g, build, r, watched } = await editRead(async () => [])
    g.open()
    await build // nothing installed, and no edit had reached its fill yet: it replays none
    expect(names(key)).toEqual([])
    r.open()
    await watched
    expect({ names: names(key), listed: listing.calls }).toEqual({ names: ['alpha', 'beta'], listed: [root] })
  })

  it('pin: an edit applied while the build still fills reaches its graph: no second build', async () => {
    const { root, key, g, build, r, watched } = await editRead(async () => [path.join(base, 'proj', 'a.ts')])
    r.open()
    await watched
    g.open()
    await build
    await new Promise((res) => setTimeout(res, 50))
    expect({ names: names(key), listed: listing.calls }).toEqual({ names: ['alpha', 'beta'], listed: [] })
  })
})

describe('W7-4: a saved graph is removed only when its folder was removed from a volume that is there', () => {
  /** A saved graph of this format of the folder `at`, which is not there, recording the device `dev` (none if undefined). */
  function savedGone(at: string, dev: string | undefined): string {
    const key = graphKeyForRoot(at)
    const a = path.join(at, 'a.ts')
    fs.writeFileSync(savedPath(key), JSON.stringify({ version: CODE_GRAPH_VERSION, root: at, ...(dev === undefined ? {} : { dev }), symbols: [rec(a, 'alpha')], imports: [[a, []]] }))
    return key
  }
  /** Loads the saved graphs with a rebuild of `at` that builds nothing (and calls `then`), and lets the load decide. */
  async function loadAndSettle(at: string, then: () => void = () => {}): Promise<void> {
    const rebuild = vi.fn(async (_root: string) => { then() })
    initCodeGraph(gdir, { rebuild })
    await vi.waitFor(() => expect(rebuild).toHaveBeenCalledWith(at))
    await new Promise((r) => setTimeout(r, 100))
  }
  /** `proj` built and saved. */
  async function builtProj(): Promise<{ root: string; key: string }> {
    const root = folder('proj', { 'a.ts': fn('alpha') })
    const key = graphKeyForRoot(root)
    initCodeGraph(gdir)
    await buildCodeGraph({ root, listFiles: async () => [path.join(root, 'a.ts')], readFile: read }, key)
    await vi.waitFor(() => expect(fs.existsSync(savedPath(key))).toBe(true))
    return { root, key }
  }

  it('a build saves the device its folder is on with the graph', async () => {
    const { root, key } = await builtProj()
    expect((saved(key) as { dev?: string }).dev).toBe(devOf(root))
  })

  it("its folder is gone and the folder above it is on another device (an unmounted volume's mount point, there and empty): kept", async () => {
    const mount = path.join(base, 'mnt')
    fs.mkdirSync(mount)
    const gone = path.join(mount, 'proj')
    const key = savedGone(gone, String(BigInt(devOf(mount)) + 1n))
    await loadAndSettle(gone)
    expect(fs.existsSync(savedPath(key))).toBe(true)
  })

  it('the drive or share it was on is not there (no folder above it is): kept', async () => {
    const gone = path.join(base, 'gone')
    const key = savedGone(gone, devOf(base))
    await loadAndSettle(gone, () => { hang.gone = path.parse(gone).root })
    expect(fs.existsSync(savedPath(key))).toBe(true)
  })

  it('its folder is gone and the folder above it cannot be read (EACCES): kept, as a root it cannot read is no proof the folder was removed', async () => {
    const locked = path.join(base, 'locked')
    const gone = path.join(locked, 'proj')
    const key = savedGone(gone, devOf(base)) // the device the graph recorded: removed, were the folder above readable
    await loadAndSettle(gone, () => { hang.gone = gone; hang.fail = locked })
    expect(fs.existsSync(savedPath(key))).toBe(true)
  })

  it('a graph with no device recorded (saved before this round) whose folder is gone: kept', async () => {
    const gone = path.join(base, 'gone')
    const key = savedGone(gone, undefined)
    await loadAndSettle(gone)
    expect(fs.existsSync(savedPath(key))).toBe(true)
  })

  it('pin: its folder was removed from the device recorded with it: the saved graph is removed', async () => {
    const gone = path.join(base, 'gone')
    const key = savedGone(gone, devOf(base))
    await loadAndSettle(gone)
    expect(fs.existsSync(savedPath(key))).toBe(false)
  })

  it('pin: a project built and saved, then deleted: the next load removes its saved graph', async () => {
    const { root, key } = await builtProj()
    fs.rmSync(root, { recursive: true, force: true })
    await loadAndSettle(root)
    expect(fs.existsSync(savedPath(key))).toBe(false)
  })

  it('pin: the device is the volume\'s: two folders of one volume record one device', () => {
    const a = folder('a', {}, false)
    expect({ same: devOf(a) === devOf(gdir), zero: devOf(a) === '0' }).toEqual({ same: true, zero: false })
  })
})

describe('W7-3: oneFolder asks the disk whether two spellings are one folder', () => {
  it('two spellings of one folder are one folder; two folders are not', async () => {
    const a = folder('one', {}, false)
    const b = folder('two', {}, false)
    const again = `${a}${path.sep}..${path.sep}${path.basename(a)}`
    expect({ same: await oneFolder(a, again), apart: await oneFolder(a, b) }).toEqual({ same: true, apart: false })
  })
})

describe('W7-5: a legacy graph has no device recorded: kept while its folder is gone, until its file is 30 days old', () => {
  const DAY = 24 * 3_600_000
  /** A legacy graph (no format, no root, no device) of the folder `gone`, which is not there, saved `age` ago. */
  function legacyGone(age: number): { gone: string; key: string } {
    const gone = path.join(base, 'gone')
    const key = graphKeyForRoot(gone)
    const a = path.join(gone, 'a.ts')
    fs.writeFileSync(savedPath(key), JSON.stringify({ symbols: [rec(a, 'alpha')], imports: [[a, []]] }))
    const t = (Date.now() - age) / 1000
    fs.utimesSync(savedPath(key), t, t)
    return { gone, key }
  }

  it('pin: saved a day ago: kept', async () => {
    const { key } = legacyGone(DAY)
    initCodeGraph(gdir)
    await codeGraphReady()
    await new Promise((r) => setTimeout(r, 100))
    expect(fs.existsSync(savedPath(key))).toBe(true)
  })

  it('saved 31 days ago, its folder gone from a volume that is there: removed, and the next load has nothing of it', async () => {
    const { key } = legacyGone(31 * DAY)
    const rebuild = vi.fn(async (_root: string) => {})
    initCodeGraph(gdir, { rebuild })
    await vi.waitFor(() => expect(fs.existsSync(savedPath(key))).toBe(false))
    initCodeGraph(gdir, { rebuild })
    await codeGraphReady()
    expect({ names: names(key), built: rebuild.mock.calls.length }).toEqual({ names: [], built: 0 })
  })

  it('pin: saved 31 days ago, the drive or share it was on not there: kept', async () => {
    const { gone, key } = legacyGone(31 * DAY)
    hang.gone = path.parse(gone).root
    hang.goneBut = gdir // its age can be read: only the drive decides
    initCodeGraph(gdir)
    await codeGraphReady()
    await new Promise((r) => setTimeout(r, 100))
    expect(fs.existsSync(savedPath(key))).toBe(true)
  })

  it("saved 31 days ago, its folder on a volume not mounted whose mount point is there and empty (POSIX): removed, as no device was recorded to tell", async () => {
    const mount = path.join(base, 'mnt')
    fs.mkdirSync(mount)
    const gone = path.join(mount, 'proj')
    const key = graphKeyForRoot(gone)
    const a = path.join(gone, 'a.ts')
    fs.writeFileSync(savedPath(key), JSON.stringify({ symbols: [rec(a, 'alpha')], imports: [[a, []]] }))
    const t = (Date.now() - 31 * DAY) / 1000
    fs.utimesSync(savedPath(key), t, t)
    initCodeGraph(gdir)
    await vi.waitFor(() => expect(fs.existsSync(savedPath(key))).toBe(false)) // one build once the volume is back
  })

  it('pin: saved 29 days ago, its folder gone from a volume that is there: kept', async () => {
    const { key } = legacyGone(29 * DAY)
    initCodeGraph(gdir)
    await codeGraphReady()
    await new Promise((r) => setTimeout(r, 100))
    expect(fs.existsSync(savedPath(key))).toBe(true)
  })
})

describe('W7-6: an Import Memory mid-build never makes a case-variant sibling the active project', () => {
  it("the build's claim passes after a reload gave the key to a sibling: the sibling is never active, and the build is refused", async () => {
    // `proj` is built; `Proj` (the same folder) claimed the key first; `PROJ` (another folder) is named by the reload.
    const lower = folder('proj', { 'a.ts': fn('alpha') }, false)
    const mid = path.join(base, 'Proj')
    const sib = path.join(base, 'PROJ')
    if (process.platform === 'linux') {
      fs.symlinkSync(lower, mid) // one folder under two spellings, as on a disk that folds case
      fs.mkdirSync(sib)
      fs.writeFileSync(path.join(sib, 'a.ts'), fn('upper'))
      foldCase()
    }
    const key = graphKeyForRoot(lower)
    expect([graphKeyForRoot(mid), graphKeyForRoot(sib)]).toEqual([key, key])
    initCodeGraph(gdir)
    await openedInPane(mid) // `Proj` claims the key
    const gs = gate()
    hang.holdStat = { at: mid, hit: gs.hit, release: gs.release } // the claim's check that `Proj` is `proj`, held
    const gl = gate()
    const build = buildCodeGraph({ root: lower, listFiles: async () => { gl.hit(); await gl.release; return [path.join(lower, 'a.ts')] }, readFile: read }, key)
    await gs.reached
    hang.holdStat = null
    const a = path.join(sib, 'a.ts')
    fs.writeFileSync(savedPath(key), JSON.stringify({ version: CODE_GRAPH_VERSION, root: sib, symbols: [rec(a, 'upper')], imports: [[a, []]] }))
    initCodeGraph(gdir) // Import Memory: the reloaded graph names `PROJ`
    await codeGraphReady()
    hang.fail = sib // `PROJ` is there, and not known to be `proj`
    gs.open() // the claim passes: `Proj` is `proj`
    await gl.reached // the build lists its folder
    expect({ active: activeProjectKey(), search: codeSymbols('', 50).map((s) => s.name) }).toEqual({ active: '', search: [] })
    gl.open()
    expect((await build).caseVariantOf).toBe('PROJ')
    expect({ active: activeProjectKey(), names: names(key) }).toEqual({ active: '', names: ['upper'] })
  })
})
