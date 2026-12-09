// WP6 fix round 4, W4-2: a full build fills a new graph while the watcher keeps re-indexing edits into it (R3-2). The
// fill reads a file, then awaits its parse; an edit or a delete the watcher applies inside that window is newer than
// what the fill read, so the fill drops its own result for that path and the watcher's stands. A file deleted then is
// never put back, and a file the fill finds too big keeps no symbols the watcher gave it earlier.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

/** Parses held until released, by file (one parse each). Every parse here takes the line rules (null from the AST). */
const held = new Map<string, { reached: () => void; release: Promise<void> }>()
vi.mock('../../src/main/codeGraphTreeSitter', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/main/codeGraphTreeSitter')>()),
  extractFileTS: vi.fn(async (file: string) => {
    const h = held.get(file)
    if (h) {
      held.delete(file)
      h.reached()
      await h.release
    }
    return null
  }),
}))

import {
  buildCodeGraph,
  reindexPaths,
  codeSymbols,
  graphSnapshot,
  graphSweeping,
  graphStale,
  graphKeyForRoot,
  initCodeGraph,
  codeGraphReady,
  _resetCodeGraphForTests,
} from '../../src/main/codeGraph'

const KEY = 'swap'
const A = '/repo/a.ts'
const BIG = '/repo/big.ts'
const names = (): string[] => codeSymbols('', 50, KEY).map((s) => s.name).sort()
const files = (): string[] => graphSnapshot(KEY, '/repo', { structureOnly: true }).files

/** A gate: `reached` resolves once the held step starts, `open()` lets it go on. */
function gate(): { reached: Promise<void>; hit: () => void; open: () => void; release: Promise<void> } {
  let hit!: () => void
  let open!: () => void
  const reached = new Promise<void>((r) => { hit = r })
  const release = new Promise<void>((r) => { open = r })
  return { reached, hit, open, release }
}
/** Holds the parse of `file`, as the fill's own (the first parse of it). */
function holdParse(file: string): ReturnType<typeof gate> {
  const g = gate()
  held.set(file, { reached: g.hit, release: g.release })
  return g
}

let savedCap: string | undefined
beforeEach(() => {
  _resetCodeGraphForTests()
  held.clear()
  savedCap = process.env.TERMPOLIS_CODE_GRAPH_FILE_CAP
  delete process.env.TERMPOLIS_CODE_GRAPH_FILE_CAP
})
afterEach(() => {
  _resetCodeGraphForTests()
  if (savedCap === undefined) delete process.env.TERMPOLIS_CODE_GRAPH_FILE_CAP
  else process.env.TERMPOLIS_CODE_GRAPH_FILE_CAP = savedCap
})

describe('W4-2: the swap never takes in what the fill read of a path the watcher changed after', () => {
  it('an edit applied while the fill parses a file it has already read stands, and the older read is dropped', async () => {
    const g = holdParse(A)
    const build = buildCodeGraph({ listFiles: async () => [A], readFile: async () => 'export function oldA() { return 1 }\n' }, KEY)
    await g.reached // the fill has read a.ts and is parsing it
    expect(await reindexPaths([A], async () => 'export function newA() { return 2 }\n', KEY)).toBe(1)
    g.open()
    await build
    expect(graphSweeping(KEY)).toBe(false)
    expect(names()).toEqual(['newA'])
    // The next full build reads the file afresh, with no revision left over from the last.
    await buildCodeGraph({ listFiles: async () => [A], readFile: async () => 'export function thirdA() { return 3 }\n' }, KEY)
    expect(names()).toEqual(['thirdA'])
  })

  it('a file deleted while the fill parses it is not put back', async () => {
    const g = holdParse(A)
    const build = buildCodeGraph({ listFiles: async () => [A], readFile: async () => 'export function oldA() { return 1 }\n' }, KEY)
    await g.reached
    await reindexPaths([A], async () => { throw new Error('ENOENT') }, KEY)
    g.open()
    await build
    expect({ names: names(), files: files() }).toEqual({ names: [], files: [] })
  })

  // A regression pin (R4 NIT): it passed before R3-2 too, where the fill also overwrote the edit.
  it('an edit made before the fill reads a file is overwritten by the fill, which read it later', async () => {
    const g = holdParse('/repo/first.ts')
    const build = buildCodeGraph({
      listFiles: async () => ['/repo/first.ts', A],
      readFile: async (f) => (f === A ? 'export function diskA() { return 1 }\n' : 'export function first() { return 0 }\n'),
    }, KEY)
    await g.reached // the fill is on first.ts and has not read a.ts yet
    await reindexPaths([A], async () => 'export function watchedA() { return 2 }\n', KEY)
    g.open()
    await build
    expect(names()).toEqual(['diskA', 'first'])
  })
})

describe('W4-2: a file the fill finds too big keeps no symbols', () => {
  const big = 'export function bigOne() { return 1 }\n// ' + 'x'.repeat(2000) + '\n'
  const small = 'export function smallNow() { return 1 }\n'

  it('symbols the watcher gave it before the fill read it are dropped with its imports, and its path stays', async () => {
    process.env.TERMPOLIS_CODE_GRAPH_FILE_CAP = '1' // 1 KB
    const g = gate()
    const build = buildCodeGraph({
      listFiles: async () => [A, BIG],
      readFile: async (f) => {
        if (f === A) {
          g.hit()
          await g.release
          return 'export function a() { return 1 }\n'
        }
        return big
      },
    }, KEY)
    await g.reached // the fill is reading a.ts and has not reached big.ts
    await reindexPaths([BIG], async () => "import { a } from './a'\n" + small, KEY) // the watcher saw it small
    g.open()
    await build
    expect({ names: names(), files: files() }).toEqual({ names: ['a'], files: ['a.ts', 'big.ts'] })
    expect(graphSnapshot(KEY, '/repo', { structureOnly: true }).fileImports['big.ts']).toEqual([])
  })

  it('an edit applied while the fill reads it, too big, stands', async () => {
    process.env.TERMPOLIS_CODE_GRAPH_FILE_CAP = '1'
    const g = gate()
    const build = buildCodeGraph({
      listFiles: async () => [BIG],
      readFile: async () => {
        g.hit()
        await g.release
        return big
      },
    }, KEY)
    await g.reached // the fill is reading big.ts
    await reindexPaths([BIG], async () => small, KEY) // the watcher's read, later: small now
    g.open()
    await build
    expect({ names: names(), files: files() }).toEqual({ names: ['smallNow'], files: ['big.ts'] })
  })
})

describe('an edit that makes a file too big', () => {
  it('pin: the watcher re-index keeps its path, with no symbols and no imports', async () => {
    process.env.TERMPOLIS_CODE_GRAPH_FILE_CAP = '1' // 1 KB
    const big = "import { a } from './a'\nexport function bigOne() { return 1 }\n// " + 'x'.repeat(2000) + '\n'
    await buildCodeGraph({
      listFiles: async () => [A, BIG],
      readFile: async (f) => (f === A ? 'export function a() { return 1 }\n' : "import { a } from './a'\nexport function smallNow() { return 1 }\n"),
    }, KEY)
    expect(names()).toEqual(['a', 'smallNow'])
    expect(graphSnapshot(KEY, '/repo', { structureOnly: true }).fileImports['big.ts']).not.toEqual([])
    await reindexPaths([BIG], async () => big, KEY)
    expect({ names: names(), files: files() }).toEqual({ names: ['a'], files: ['a.ts', 'big.ts'] })
    expect(graphSnapshot(KEY, '/repo', { structureOnly: true }).fileImports['big.ts']).toEqual([])
  })
})

describe('W4-2: full builds of one project can overlap, and share the revisions until the last of them ends', () => {
  it('a build that ends first leaves the revisions a build still filling needs', async () => {
    const Y = '/repo/y.ts'
    // The build asked for first ends first: the later request is the one installed (sweepfollow R-5), so it is the one
    // whose fill must still hold the revisions when the first ends.
    const g = holdParse(Y)
    const early = buildCodeGraph({ listFiles: async () => [Y], readFile: async () => 'export function why() { return 0 }\n' }, KEY)
    await g.reached
    const asked = gate()
    let readA!: (text: string) => void
    const late = buildCodeGraph({ listFiles: async () => [A], readFile: () => { asked.hit(); return new Promise<string>((r) => { readA = r }) } }, KEY)
    await asked.reached // both are filling; the late build is reading a.ts, before the watcher's edit
    await reindexPaths([A], async () => 'export function newA() { return 2 }\n', KEY)
    g.open()
    await early // the first to end, while the other still fills
    expect(graphSweeping(KEY)).toBe(true)
    readA('export function oldA() { return 1 }\n') // what it read before the edit
    await late
    expect({ sweeping: graphSweeping(KEY), names: names() }).toEqual({ sweeping: false, names: ['newA'] })
  })
})

// A regression pin (R4 NIT): the build won before W4-1 too; at ffbce543 it is red only because codeGraphReady is new.
describe('W4-1: a build that installs its graph while a saved one is still being confined keeps it', () => {
  it('the confined graph is thrown away, and the graph stays the build\'s', async () => {
    const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cg-race-')))
    try {
      const dir = path.join(base, 'graphs')
      const proj = path.join(base, 'proj')
      fs.mkdirSync(dir)
      fs.mkdirSync(proj)
      const file = path.join(proj, 'in.ts')
      fs.writeFileSync(file, 'export function legacyFn() { return 1 }\n')
      const key = graphKeyForRoot(proj)
      // Saved before this format, and wholly inside the project: confined, it would all be kept.
      const legacyRec = { id: `${file}#legacyFn@1`, name: 'legacyFn', kind: 'function', file, startLine: 1, endLine: 1, lang: 'typescript', refs: [] }
      fs.writeFileSync(path.join(dir, `code-graph-${key}.json`), JSON.stringify({ symbols: [legacyRec], imports: [[file, []]] }))
      const g = holdParse(file)
      const build = buildCodeGraph({ listFiles: async () => [file], readFile: async () => 'export function built() { return 2 }\n' }, key)
      await g.reached // the build is filling
      initCodeGraph(dir) // the saved graph loads, and its confinement starts on the file system
      expect(graphStale(key)).toBe(true)
      // The fill ends and the build installs its graph in this same turn (no file call in between), so before the
      // confinement's first real-path check can come back.
      g.open()
      await build
      await codeGraphReady()
      expect({ names: codeSymbols('', 50, key).map((s) => s.name), stale: graphStale(key) }).toEqual({ names: ['built'], stale: false })
    } finally {
      _resetCodeGraphForTests()
      fs.rmSync(base, { recursive: true, force: true })
    }
  })
})
