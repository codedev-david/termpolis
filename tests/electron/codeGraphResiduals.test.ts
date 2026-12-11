// sweepfollow-r2: what batch/sweepfollow (4ccefc27a, 11-27) fixed that WP6 (R3-R7, on main since 12-01) did not, each
// stated as behaviour on main's design. Red on main 462fef740 is the reason to port the item; green there drops it.
//   R-1 (3bfb9ef27 N1): the watcher's batch asks sweepPause at its yield boundaries, as every full sweep does.
//   R-3 (d8794c4c3 retry): a batch read that fails with the file still there (EBUSY while an editor saves) does not make
//       the build's swap leave the file out.
//   R-4 (d8794c4c3 bounded): a build read that never comes back ends at a time limit; the build still installs.
//   R-5 (06419179 #2, b8ecec16 queue): of two builds of one project asked for one after the other, the later request's
//       graph is the one left installed, whichever listing comes back first.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { execFileSync } from 'child_process'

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
const pauses = vi.hoisted(() => ({ n: 0 }))
vi.mock('../../src/main/sweepPause', () => ({ sweepPause: vi.fn(async () => { pauses.n++ }) }))

import { buildCodeGraph, initCodeGraph, reindexPaths, reindexWatchedChange, graphKeyForRoot, codeSymbols, graphSnapshot, graphSweeping, _resetCodeGraphForTests, _setCodeGraphReadLimitForTests, _codeGraphMapGapsForTests } from '../../src/main/codeGraph'

const KEY = 'residual'
const A = '/repo/a.ts'
const B = '/repo/b.ts'
const fn = (name: string): string => `export function ${name}() { return 1 }\n`
const names = (): string[] => codeSymbols('', 100, KEY).map((s) => s.name).sort()
const files = (): string[] => graphSnapshot(KEY, '/repo', { structureOnly: true }).files

function gate(): { reached: Promise<void>; hit: () => void; open: () => void; release: Promise<void> } {
  let hit!: () => void
  let open!: () => void
  const reached = new Promise<void>((r) => { hit = r })
  const release = new Promise<void>((r) => { open = r })
  return { reached, hit, open, release }
}
function holdParse(file: string): ReturnType<typeof gate> {
  const g = gate()
  held.set(file, { reached: g.hit, release: g.release })
  return g
}

beforeEach(() => {
  _resetCodeGraphForTests()
  held.clear()
  pauses.n = 0
})
afterEach(() => {
  _setCodeGraphReadLimitForTests()
  _resetCodeGraphForTests()
})

describe('R-1: a watcher batch pauses like a sweep', () => {
  it('a 40-file watched change asks sweepPause at its yield boundaries (every 16 files): twice', async () => {
    const root = path.resolve('/repo40')
    const key = graphKeyForRoot(root)
    const rel = Array.from({ length: 40 }, (_, i) => `f${i}.ts`)
    const abs = rel.map((f) => path.join(root, f))
    await buildCodeGraph({ listFiles: async () => abs, readFile: async (f) => fn(`v1_${abs.indexOf(f)}`), root }, key)
    expect(pauses.n).toBe(0) // the build was given no pause; only the watcher's asks are counted
    await reindexWatchedChange(root, rel, async (f) => fn(`v2_${abs.indexOf(f)}`))
    expect(pauses.n).toBe(2)
    expect(codeSymbols('v2_', 100, key)).toHaveLength(40) // the batch applied, not a full re-sweep
  })

  it('a pause that fails is passed over: the batch goes on (fail open, as a sweep does)', async () => {
    const { sweepPause } = await import('../../src/main/sweepPause')
    vi.mocked(sweepPause).mockRejectedValueOnce(new Error('governor gone'))
    const root = path.resolve('/repo20')
    const key = graphKeyForRoot(root)
    const rel = Array.from({ length: 20 }, (_, i) => `g${i}.ts`)
    const abs = rel.map((f) => path.join(root, f))
    await buildCodeGraph({ listFiles: async () => abs, readFile: async (f) => fn(`w1_${abs.indexOf(f)}`), root }, key)
    await reindexWatchedChange(root, rel, async (f) => fn(`w2_${abs.indexOf(f)}`))
    expect(codeSymbols('w2_', 100, key)).toHaveLength(20)
  })

  it('a batch outside the watcher (reindexPaths) does not pause', async () => {
    const list = Array.from({ length: 40 }, (_, i) => `/repo/h${i}.ts`)
    await buildCodeGraph({ listFiles: async () => list, readFile: async (f) => fn(`x1_${list.indexOf(f)}`) }, KEY)
    await reindexPaths(list, async (f) => fn(`x2_${list.indexOf(f)}`), KEY)
    expect(pauses.n).toBe(0)
  })
})

describe('R-3: a batch read that fails with the file still there does not drop the file from the build', () => {
  it('EBUSY on the batch while the fill parses the file: the installed graph still holds it', async () => {
    const g = holdParse(A)
    let reads = 0
    const build = buildCodeGraph({ listFiles: async () => [A, B], readFile: async (f) => (f === A ? fn(`a${++reads}`) : fn('b')) }, KEY)
    await g.reached // the fill has read a.ts and is parsing it
    const busy = Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
    await reindexPaths([A], async () => { throw busy }, KEY)
    g.open()
    await build
    expect(graphSweeping(KEY)).toBe(false)
    expect(files()).toEqual(['a.ts', 'b.ts'])
    expect(names().filter((n) => n.startsWith('a'))).toHaveLength(1)
  })

  it('with no build, a busy or timed-out batch read keeps the file as it was; a file gone is removed', async () => {
    await buildCodeGraph({ listFiles: async () => [A, B], readFile: async (f) => (f === A ? fn('a_old') : fn('b_old')) }, KEY)
    const busy = Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
    await reindexPaths([A], async () => { throw busy }, KEY)
    expect(names()).toEqual(['a_old', 'b_old'])
    _setCodeGraphReadLimitForTests(100)
    await reindexPaths([A], () => new Promise<string>(() => {}), KEY)
    expect(names()).toEqual(['a_old', 'b_old'])
    const gone = Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' })
    await reindexPaths([A], async () => { throw gone }, KEY)
    expect(names()).toEqual(['b_old'])
    expect(files()).toEqual(['b.ts'])
  })

  describe('a busy watched read never loses the edit (review 5)', () => {
    let root = ''
    let key = ''
    const busy = Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
    beforeEach(() => {
      root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r3-busy-')))
      fs.writeFileSync(path.join(root, 'a.ts'), fn('alpha'))
      fs.writeFileSync(path.join(root, 'b.ts'), fn('beta'))
      execFileSync('git', ['init', '-q'], { cwd: root })
      execFileSync('git', ['add', '-A'], { cwd: root })
      key = graphKeyForRoot(root)
    })
    afterEach(() => {
      fs.rmSync(root, { recursive: true, force: true })
    })
    const built = (): string[] => codeSymbols('', 100, key).map((s) => s.name).sort()

    it('the build filling ends with nothing installed during the read: the edit starts the full build (W7-2)', async () => {
      const g = gate()
      const build = buildCodeGraph({ root, listFiles: async () => { await g.release; return [] }, readFile: async () => '' }, key)
      await reindexWatchedChange(root, ['a.ts'], async () => {
        g.open()
        await build // the build ends, having installed nothing, while this read is out
        throw busy
      })
      expect(built()).toEqual(['alpha', 'beta'])
    })

    it('the build is still filling: it replays the edit if it installs nothing (W6-3)', async () => {
      const g = gate()
      const build = buildCodeGraph({ root, listFiles: async () => { await g.release; return [] }, readFile: async () => '' }, key)
      await reindexWatchedChange(root, ['a.ts'], async () => { throw busy })
      g.open()
      await build
      await vi.waitFor(() => expect(built()).toEqual(['alpha', 'beta']), { timeout: 5_000 })
    })
  })

  it('a read refused for another reason (outside the folder, no code) is an answer: the file is removed', async () => {
    await buildCodeGraph({ listFiles: async () => [A, B], readFile: async (f) => (f === A ? fn('a_old') : fn('b_old')) }, KEY)
    await reindexPaths([A], async () => { throw new Error('outside the folder') }, KEY)
    expect(names()).toEqual(['b_old'])
  })
})

describe('R-4: a read that never comes back does not hold a build forever', () => {
  it('the build ends at its read time limit, installs the files it read, and is no longer sweeping', async () => {
    _setCodeGraphReadLimitForTests(200)
    const stats = await buildCodeGraph({ listFiles: async () => [A, B], readFile: (f) => (f === A ? new Promise<string>(() => {}) : Promise.resolve(fn('b'))) }, KEY)
    expect(stats.files).toBe(1)
    expect(graphSweeping(KEY)).toBe(false)
    expect(files()).toEqual(['b.ts'])
  }, 10_000)

  it('a rebuild whose read of a file times out keeps that file\'s entry from the previous graph (LEAD ruling 12-09)', async () => {
    await buildCodeGraph({ listFiles: async () => [A, B], readFile: async (f) => (f === A ? fn('a_old') : fn('b_old')) }, KEY)
    _setCodeGraphReadLimitForTests(200)
    const stats = await buildCodeGraph({ listFiles: async () => [A, B], readFile: (f) => (f === A ? new Promise<string>(() => {}) : Promise.resolve(fn('b_new'))) }, KEY)
    expect(graphSweeping(KEY)).toBe(false)
    expect(stats.files).toBe(2)
    expect(files()).toEqual(['a.ts', 'b.ts'])
    expect(names()).toEqual(['a_old', 'b_new'])
  }, 10_000)

  it('a read that throws at once (not a rejected promise) is handled as a failed read: busy keeps the old entry, no timer is left', async () => {
    await buildCodeGraph({ listFiles: async () => [A, B], readFile: async (f) => (f === A ? fn('a_old') : fn('b_old')) }, KEY)
    _setCodeGraphReadLimitForTests(60_000)
    const busy = Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await buildCodeGraph({ listFiles: async () => [A, B], readFile: (f) => { if (f === A) throw busy; return Promise.resolve(fn('b_new')) } }, KEY)
      expect(vi.getTimerCount()).toBe(0) // the at-once throw cleared its 60 s read timer
    } finally {
      vi.useRealTimers()
    }
    expect(graphSweeping(KEY)).toBe(false)
    expect(names()).toEqual(['a_old', 'b_new'])
  })

  it('a rebuild whose read of a file is busy keeps it the same way; a file the previous graph lacked is left out', async () => {
    const C = '/repo/c.ts'
    await buildCodeGraph({ listFiles: async () => [A, B], readFile: async (f) => (f === A ? fn('a_old') : fn('b_old')) }, KEY)
    const busy = Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
    await buildCodeGraph({ listFiles: async () => [A, B, C], readFile: async (f) => { if (f === B) return fn('b_new'); throw busy } }, KEY)
    expect(files()).toEqual(['a.ts', 'b.ts'])
    expect(names()).toEqual(['a_old', 'b_new'])
  })
})

describe('the symbol maps stay in step (the invariant behind keepPrevious\'s v8-ignored arm, LEAD ruling 12-10)', () => {
  it('after a build, an edit, a removal, a rebuild that keeps a busy file, and a duplicate name, every listed id has a record and every record is listed', async () => {
    const C = '/repo/c.ts'
    const gaps = (): { unrecorded: string[]; unlisted: string[] } => _codeGraphMapGapsForTests(KEY)
    const none = { unrecorded: [], unlisted: [] }
    expect(gaps()).toEqual(none) // no graph yet
    await buildCodeGraph({ listFiles: async () => [A, B, C], readFile: async (f) => (f === A ? fn('a1') + fn('shared') : f === B ? fn('b1') + fn('shared') : fn('c1')) }, KEY)
    expect(names()).toEqual(['a1', 'b1', 'c1', 'shared', 'shared'])
    expect(gaps()).toEqual(none)
    await reindexPaths([A], async () => fn('a2'), KEY) // an edit: removeFile then addSymbolRec
    expect(gaps()).toEqual(none)
    const gone = Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' })
    await reindexPaths([C], async () => { throw gone }, KEY) // a removal
    expect(gaps()).toEqual(none)
    const busy = Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
    await buildCodeGraph({ listFiles: async () => [A, B], readFile: async (f) => { if (f === A) throw busy; return fn('b2') } }, KEY) // keepPrevious copies a.ts
    expect(names()).toEqual(['a2', 'b2'])
    expect(gaps()).toEqual(none)
  })
})

describe('R-5: of two builds of one project, the later request is the one left installed', () => {
  it('the first build\'s listing comes back after the second build has installed: the second\'s graph stays', async () => {
    const g = gate()
    const first = buildCodeGraph({ listFiles: async () => { await g.release; return [A] }, readFile: async () => fn('first') }, KEY)
    const second = buildCodeGraph({ listFiles: async () => [B], readFile: async () => fn('second') }, KEY)
    await second // the second build has installed
    g.open()
    await first
    expect(files()).toEqual(['b.ts'])
    expect(names()).toEqual(['second'])
  })

  it('in order, the later build installs over the earlier one; a newer build that lists nothing leaves the older one\'s', async () => {
    await buildCodeGraph({ listFiles: async () => [A], readFile: async () => fn('first') }, KEY)
    await buildCodeGraph({ listFiles: async () => [B], readFile: async () => fn('second') }, KEY)
    expect(names()).toEqual(['second'])
    const g = gate()
    const older = buildCodeGraph({ listFiles: async () => { await g.release; return [A] }, readFile: async () => fn('third') }, KEY)
    await buildCodeGraph({ listFiles: async () => [], readFile: async () => '' }, KEY) // newer, lists nothing: installs nothing
    g.open()
    await older
    expect(names()).toEqual(['third'])
  })

  it('the order holds within one load: a build asked for before a reload installs after it, as on main (review 1)', async () => {
    const gdir = fs.mkdtempSync(path.join(os.tmpdir(), 'r5-reload-'))
    try {
      initCodeGraph(gdir)
      const g = gate()
      const older = buildCodeGraph({ listFiles: async () => { await g.release; return [A] }, readFile: async () => fn('before_reload') }, KEY)
      await buildCodeGraph({ listFiles: async () => [B], readFile: async () => fn('newer') }, KEY)
      initCodeGraph(path.join(gdir, 'imported')) // a reload (Import Memory) forgets every graph held
      g.open()
      await older
      expect(names()).toEqual(['before_reload'])
    } finally {
      fs.rmSync(gdir, { recursive: true, force: true })
    }
  })
})
