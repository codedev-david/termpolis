// WP4a: the first map of a big project. The host draws a first map from the listing while the snapshot reads the
// files, the compile after it reads no file again, its progress only rises, and a first map nobody finished is dropped.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GraphSnapshot } from '../../src/main/codeGraph'
import { firstMap, STATUS_BEAT_MS } from '../../src/main/world/compile'
import { NO_GIT_MESSAGE } from '../../src/main/world/gitSource'
import type { StageCache } from '../../src/main/world/stageCache'
import { createWorldHost, type WorldHostDeps, type WorldHostRequest, type WorldHostResponse } from '../../src/main/world/worldHost'
import { COMPILE_STOPPED_MESSAGE, type WorldDoc } from '../../src/shared/world/types'

const HEAD = { head: 'h1', dirty: false }
const TEXTS: Record<string, string> = {
  'src/app/main.ts': "import { util } from '../lib/util'\nexport const main = util\n",
  'src/app/view.ts': "import { main } from './main'\nexport const view = main\n",
  'src/lib/util.ts': 'export const util = 1\n',
  'src/lib/more.ts': "import { util } from './util'\nexport const more = util\n"
}
const FILES = Object.keys(TEXTS).sort()
const relOf = (p: string): string => p.replace(/\\/g, '/').replace(/^\/r\d*\//, '')

type Progress = Extract<WorldHostResponse, { kind: 'progress' }>

let dir = ''
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'world-first-'))
})
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(dir, { recursive: true, force: true })
})

/** A deferred: a promise and the function that settles it. */
function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void
  const wait = new Promise<void>((r) => (open = r))
  return { wait, open }
}

function setup(over: WorldHostDeps = {}) {
  const out: WorldHostResponse[] = []
  const docs = new Map<string, WorldDoc>()
  const stages = new Map<string, StageCache>()
  const state = { clock: 1000, readGate: null as Promise<void> | null, loadHook: null as null | ((k: string) => Promise<void> | void), saveFails: false, loads: 0, saveGate: null as Promise<void> | null, saving: 0 }
  const store = {
    // The world is looked up first, then the hook may hold the answer back (a store read that is slow to return).
    load: async (k: string) => {
      const found = docs.get(k) ?? null
      await state.loadHook?.(k)
      // Counted once answered: a first map's draw has its answer, so what it does next is promise turns (drained).
      state.loads++
      return found
    },
    save: async (d: WorldDoc) => {
      state.saving++
      if (state.saveGate) await state.saveGate
      if (state.saveFails) throw new Error('disk full')
      docs.set(d.projectKey, d)
    },
    labelCache: { get: async () => null, set: async () => undefined },
    loadStages: async (k: string) => stages.get(k) ?? null,
    saveStages: async (k: string, c: StageCache) => void stages.set(k, c)
  }
  const readSource = vi.fn(async (p: string) => {
    if (state.readGate) await state.readGate
    return Object.hasOwn(TEXTS, relOf(p)) ? TEXTS[relOf(p)] : null
  })
  const host = createWorldHost((m) => out.push(m), {
    createStore: () => store,
    runsTimeoutMs: 5,
    readSource,
    glob: async () => [],
    listFiles: async () => FILES,
    provisionalMinFiles: 3,
    now: () => state.clock,
    ...over
  })
  let id = 0
  const call = async <T,>(fn: string, ...args: unknown[]): Promise<T> => {
    const me = ++id
    await host.handle({ kind: 'call', id: me, fn, args } as WorldHostRequest)
    const r = out.find((m) => m.kind === 'result' && m.id === me) as { ok: boolean; result?: T; error?: { message: string } }
    if (!r.ok) throw new Error(r.error?.message)
    return r.result as T
  }
  const progress = (key = 'k1'): Progress[] => out.filter((m): m is Progress => m.kind === 'progress' && m.projectKey === key)
  const updated = (key = 'k1'): number => out.filter((m) => m.kind === 'updated' && m.projectKey === key).length
  const init = () => host.handle({ kind: 'init', userDataPath: join(dir, 'ud'), labelling: false })
  /** The pane's get, which may be answered with a first map (fix round 1, I1: no other get is). */
  const pane = (key = 'k1'): Promise<WorldDoc> => call<WorldDoc>('get', key, { provisional: true })
  /** The errors pushed with `updated` for `key` (a run that ended with no world while its first map was up). */
  const failures = (key = 'k1'): string[] =>
    out.flatMap((m) => (m.kind === 'updated' && m.projectKey === key && typeof m.error === 'string' ? [m.error] : []))
  /** Main ends its run (the client's one finally over it, FR4-2). */
  const end = (run = 1): Promise<boolean> => call<boolean>('endRun', run)
  return { out, docs, state, readSource, host, call, progress, updated, init, pane, failures, end }
}

/** Waits for `ok`, and fails the test when it never comes, within the first map's own 15 s budget (fix round 1, M11). */
const until = async (ok: () => boolean, ms = 15_000): Promise<void> => {
  const end = Date.now() + ms
  while (!ok()) {
    if (Date.now() > end) throw new Error(`until: still not true after ${ms} ms`)
    await new Promise((r) => setTimeout(r, 5))
  }
}

/** A snapshot for main's run `run` (1 unless said): its compile, with R or `{ run }`, takes its scans and first map. */
const early = (head: unknown = HEAD, projectKey: unknown = 'k1', run: unknown = 1) => ({ projectKey, head, run })
/** The compile of main's run 1. */
const R = { run: 1 }
/** Every promise settled so far has run its handlers: an in-memory store's reads and the first map they lead to are
 *  all promise turns, so a change that has not come by now is not coming (FR4-6: no fixed sleeps). */
const drained = (): Promise<void> => new Promise((r) => setImmediate(r))
/** What a pane on a first map is told when the run that drew it never compiled (fix round 2, m3). */
const UNFINISHED = 'The map was not finished.'

describe('the first map of a big project (WP4a)', () => {
  it('a big listing is drawn before any file is read; the full world replaces it from the same positions, each file read once', async () => {
    const h = setup()
    await h.init()
    const reads = gate()
    h.state.readGate = reads.wait
    const snapshot = h.call<GraphSnapshot>('snapshotFromFiles', '/r', early())
    await until(() => h.updated() === 1)
    // Drawn while every read still waits: a first map from the paths alone.
    expect(h.updated()).toBe(1)
    const first = await h.pane()
    expect(first.provisional).toBe(true)
    expect(first.sourceRevision).toEqual(HEAD)
    // Only the pane is shown a first map: Export's and Ask's get find no world yet (fix round 1, I1).
    expect(await h.call('get', 'k1')).toBeNull()
    expect(await h.call('get', 'k1', { provisional: 'yes' })).toBeNull()
    expect(first.buildings.flatMap((b) => b.members).sort()).toEqual(FILES)
    expect(first.edges).toEqual([])
    reads.open()
    const snap = await snapshot
    expect(snap.fileImports['src/app/view.ts']).toEqual(['./main'])
    expect(h.readSource).toHaveBeenCalledTimes(FILES.length)
    // The compile after it scans the text the snapshot read: no file is read a second time.
    const doc = await h.call<WorldDoc>('compile', 'k1', snap, HEAD, R)
    expect(h.readSource).toHaveBeenCalledTimes(FILES.length)
    expect(doc).not.toHaveProperty('provisional')
    expect(doc.edges.length).toBeGreaterThan(0)
    // Every district the first map drew stays where it was drawn (its buildings may regroup once imports are known),
    // and a building of the same id keeps its place too.
    expect(doc.districts.map((d) => d.id)).toEqual(first.districts.map((d) => d.id))
    for (const d of first.districts) expect(doc.layout.positions[d.id]).toEqual(first.layout.positions[d.id])
    for (const b of first.buildings) if (Object.hasOwn(doc.layout.positions, b.id)) expect(doc.layout.positions[b.id]).toEqual(first.layout.positions[b.id])
    expect(await h.call<WorldDoc>('get', 'k1')).toEqual(doc)
    // Progress across the snapshot and the compile only rises, from the listing to the end.
    const pcts = h.progress().map((p) => p.pct)
    expect(h.progress()[0]).toMatchObject({ stage: 'structure', pct: 0 })
    expect(pcts).toContain(40)
    for (let i = 1; i < pcts.length; i++) expect(pcts[i]).toBeGreaterThanOrEqual(pcts[i - 1])
    // Every post carries main's id for the run (FX-1), its first map and its world too (FR4-1); its end leaves nothing.
    for (const p of h.progress()) expect(p.run).toBe(1)
    expect(h.out.filter((m) => m.kind === 'updated')).toEqual([{ kind: 'updated', projectKey: 'k1', run: 1 }, { kind: 'updated', projectKey: 'k1', run: 1 }])
    expect(await h.end()).toBe(true)
    expect(h.host.openRuns()).toBe(0)
    expect(await h.end()).toBe(false)
  })

  // FLAKES R2 (FX-1): main's id for the call carries from the source of its progress, the snapshot's posts and the
  // compile's, so main's pacer routes by it alone; a junk id is none.
  it("a person's run carries main's run id on every progress post of its snapshot and its compile", async () => {
    const h = setup()
    await h.init()
    const snap = await h.call<GraphSnapshot>('snapshotFromFiles', '/r', { ...early(), run: 7 })
    const fromSnap = h.progress().length
    expect(fromSnap).toBeGreaterThan(1)
    expect(h.progress().map((p) => p.stage)).toContain('boundaries')
    await h.call<WorldDoc>('compile', 'k1', snap, HEAD, { run: 7 })
    expect(h.progress().length).toBeGreaterThan(fromSnap)
    for (const p of h.progress()) expect(p.run).toBe(7)
    const g = setup()
    await g.init()
    const junk = await g.call<GraphSnapshot>('snapshotFromFiles', '/r', { ...early(), run: '7' })
    await g.call<WorldDoc>('compile', 'k1', junk, HEAD, { run: 1.5 })
    expect(g.progress().length).toBeGreaterThan(0)
    for (const p of g.progress()) expect(p).not.toHaveProperty('run')
  })

  // FLAKES R3 (FR3-1): progress is per run, the first map one per project. A run that ends (main ends it, or its
  // snapshot failed) drops the first map only if it drew it, and never from under another run's compile (FR4-2: the
  // run's state is its own, and main's endRun is the only end of it).
  describe('runs of one project (FR3-1)', () => {
    it("a run ended while another run's snapshot still reads leaves that run's first map up", async () => {
      const held = gate()
      const h = setup({
        readSource: async (p: string) => {
          if (p.replace(/\\/g, '/').startsWith('/r/')) await held.wait
          return Object.hasOwn(TEXTS, relOf(p)) ? TEXTS[relOf(p)] : null
        }
      })
      await h.init()
      // Run 31 lists /r and draws the first map; its reads are held.
      const reading = h.call('snapshotFromFiles', '/r', { ...early(), run: 31 })
      await until(() => h.updated() === 1)
      // Run 32 snapshots /r2 for the same project: no second map, and it ends at once.
      await h.call('snapshotFromFiles', '/r2', { ...early(), run: 32 })
      expect(await h.end(32)).toBe(true)
      // Run 32 ended; the map is run 31's, still reading: it stays, and nobody is told anything.
      expect((await h.pane()).provisional).toBe(true)
      expect(h.failures()).toEqual([])
      held.open()
      await reading
      expect((await h.pane()).provisional).toBe(true)
      // Run 31's end takes its map, and the pane on it is told.
      await h.end(31)
      expect(await h.pane()).toBeNull()
      expect(h.failures()).toEqual([UNFINISHED])
      expect(h.host.openRuns()).toBe(0)
    })

    it("a run's snapshot that fails leaves another run's first map up", async () => {
      let lists = 0
      const h = setup({
        listFiles: async () => {
          if (++lists === 2) throw new Error(NO_GIT_MESSAGE)
          return FILES
        }
      })
      await h.init()
      await h.call('snapshotFromFiles', '/r', { ...early(), run: 51 })
      await until(() => h.updated() === 1)
      await expect(h.call('snapshotFromFiles', '/r', { ...early(), run: 52 })).rejects.toThrow()
      expect(h.failures()).toEqual([])
      expect((await h.pane()).provisional).toBe(true)
      // The run that drew it, failing, drops it and tells the pane.
      lists = 0
      await h.call('snapshotFromFiles', '/r', { ...early(), run: 53 })
      await expect(h.call('snapshotFromFiles', '/r', { ...early(), run: 51 })).rejects.toThrow()
      expect(h.failures()).toEqual([NO_GIT_MESSAGE])
    })

    it("a run ended while another run's compile starts from its first map leaves the map to that compile", async () => {
      const h = setup()
      await h.init()
      const snap = await h.call<GraphSnapshot>('snapshotFromFiles', '/r', { ...early(), run: 41 })
      await until(() => h.updated() === 1)
      // Run 42's compile is held at its first store read; meanwhile run 41 ends.
      const held = gate()
      let holding = true
      h.state.loadHook = () => (holding ? ((holding = false), held.wait) : undefined)
      const compiling = h.call<WorldDoc>('compile', 'k1', snap, HEAD, { run: 42 })
      await until(() => !holding)
      await h.end(41)
      expect((await h.pane()).provisional).toBe(true)
      expect(h.failures()).toEqual([])
      held.open()
      const doc = await compiling
      expect(doc).not.toHaveProperty('provisional')
      expect(h.failures()).toEqual([])
      expect(h.updated()).toBe(2)
    })

    // FLAKES R10 (lead note 1): the pane drops a first map whose run it heard end, so every first map the pane's get answers
    // names the run that holds it now, a map handed to another run's compile included.
    it("mapRun: every first map the pane's get answers names the run that holds it, and a map handed to another run's compile names that run (FLAKES R10)", async () => {
      const h = setup()
      await h.init()
      const snap = await h.call<GraphSnapshot>('snapshotFromFiles', '/r', { ...early(), run: 41 })
      await until(() => h.updated() === 1)
      expect(await h.pane()).toMatchObject({ provisional: true, mapRun: 41 })
      const held = gate()
      let holding = true
      h.state.loadHook = () => (holding ? ((holding = false), held.wait) : undefined)
      const compiling = h.call<WorldDoc>('compile', 'k1', snap, HEAD, { run: 42 })
      await until(() => !holding)
      expect(await h.pane()).toMatchObject({ provisional: true, mapRun: 41 })
      await h.end(41) // run 41 hands its map to run 42's compile
      expect(await h.pane()).toMatchObject({ provisional: true, mapRun: 42 })
      expect(h.failures()).toEqual([])
      held.open()
      const doc = await compiling
      expect(doc).not.toHaveProperty('mapRun')
      expect(await h.pane()).not.toHaveProperty('mapRun')
    })

    // FLAKES R10 (lead, mapRun has no sentinel): a compile with no run id never takes a first map over, so no map the pane
    // is shown lacks its run. Run 41's map, with only a run-less compile going, goes with run 41, and the pane is told so.
    it("mapRun: a first map is never handed to a compile with no run id: it goes with its run, and the pane is told (FLAKES R10)", async () => {
      const h = setup()
      await h.init()
      const snap = await h.call<GraphSnapshot>('snapshotFromFiles', '/r', { ...early(), run: 41 })
      await until(() => h.updated() === 1)
      expect(await h.pane()).toMatchObject({ provisional: true, mapRun: 41 })
      const held = gate()
      let holding = true
      h.state.loadHook = () => (holding ? ((holding = false), held.wait) : undefined)
      const compiling = h.call<WorldDoc>('compile', 'k1', snap, HEAD, {})
      await until(() => !holding)
      await h.end(41)
      expect(await h.pane()).toBeNull()
      expect(h.failures()).toEqual([UNFINISHED])
      held.open()
      await compiling
    })

    // FLAKES R11 (Opus R10 N-1): a call the client runs with no page's id gets a quiet id below 0 (worldClient.ts), never 0
    // and never one of main's (1 and up). Its first map names that id, and the push that drops it carries the same id, so a
    // pane that hears it end drops its map like any other run's: run ids are only ever compared for equality.
    it('pin: mapRun: a quiet run (an id below 0) names its first map by that id, and its end tells the pane under the same id (FLAKES R11, N-1)', async () => {
      const h = setup()
      await h.init()
      await h.call<GraphSnapshot>('snapshotFromFiles', '/r', { ...early(), run: -1 })
      await until(() => h.updated() === 1)
      expect(await h.pane()).toMatchObject({ provisional: true, mapRun: -1 })
      await h.end(-1)
      expect(await h.pane()).toBeNull()
      expect(h.out.filter((m) => m.kind === 'updated' && 'error' in m)).toEqual([{ kind: 'updated', projectKey: 'k1', error: UNFINISHED, run: -1 }])
    })

    /** Run `run`'s progress as the pane saw it rises and never falls. */
    const rising = (h: ReturnType<typeof setup>, run: number): number[] => {
      const pcts = h.progress().filter((p) => p.run === run).map((p) => p.pct)
      for (let i = 1; i < pcts.length; i++) expect(pcts[i]).toBeGreaterThanOrEqual(pcts[i - 1])
      return pcts
    }

    /** Snapshots run `run`, then holds its compile at the first store read; `open` lets it go. */
    const compileHeld = async (h: ReturnType<typeof setup>, run: number) => {
      const snap = await h.call<GraphSnapshot>('snapshotFromFiles', '/r', { ...early(), run })
      await until(() => h.updated() === 1)
      const held = gate()
      let holding = true
      h.state.loadHook = () => (holding ? ((holding = false), held.wait) : undefined)
      const done = h.call<WorldDoc>('compile', 'k1', snap, HEAD, { run })
      await until(() => !holding)
      return { done, open: held.open, top: Math.max(...h.progress().filter((p) => p.run === run).map((p) => p.pct)) }
    }

    it("a run's snapshot that fails while that run's compile goes leaves the run's progress and first map to the compile", async () => {
      let lists = 0
      const h = setup({
        listFiles: async () => {
          if (++lists === 2) throw new Error(NO_GIT_MESSAGE)
          return FILES
        }
      })
      await h.init()
      const c = await compileHeld(h, 61)
      expect(c.top).toBeGreaterThan(0)
      // Another snapshot on the same run fails meanwhile: the map stays up and nobody is told.
      await expect(h.call('snapshotFromFiles', '/r', { ...early(), run: 61 })).rejects.toThrow()
      expect(h.failures()).toEqual([])
      expect((await h.pane()).provisional).toBe(true)
      c.open()
      expect(await c.done).not.toHaveProperty('provisional')
      expect(h.failures()).toEqual([])
      // The compile's progress went on from where the run got to.
      expect(rising(h, 61).slice(-1)[0]).toBeGreaterThanOrEqual(c.top)
    })

    it("a run's snapshot that ends while that run's compile goes is never ended from under it", async () => {
      const h = setup()
      await h.init()
      const c = await compileHeld(h, 62)
      await h.call('snapshotFromFiles', '/r', { ...early(), run: 62 })
      // Main ends the run while its compile still runs: the compile's own end closes it.
      expect(await h.end(62)).toBe(true)
      expect((await h.pane()).provisional).toBe(true)
      expect(h.host.openRuns()).toBe(1)
      c.open()
      expect(await c.done).not.toHaveProperty('provisional')
      expect(h.failures()).toEqual([])
      expect(h.host.openRuns()).toBe(0)
      rising(h, 62)
    })

    it('a run ended by main leaves nothing to the next: it starts from 0; a call alone starts from 0 and keeps nothing', async () => {
      const h = setup()
      await h.init()
      const snap = await h.call<GraphSnapshot>('snapshotFromFiles', '/r', early())
      await h.call<WorldDoc>('compile', 'k1', snap, HEAD, R)
      await h.end()
      // The next run's snapshot starts again from 0.
      const next = h.progress().length
      await h.call('snapshotFromFiles', '/r', early(HEAD, 'k1', 2))
      expect(h.progress()[next]).toMatchObject({ pct: 0, run: 2 })
      await h.end(2)
      // A snapshot with no run reports from 0 each time and its state goes with the call.
      for (let i = 0; i < 2; i++) {
        const at = h.progress().length
        await h.call('snapshotFromFiles', '/r', { projectKey: 'k1', head: HEAD })
        expect(h.progress()[at].pct).toBe(0)
        expect(h.progress()[at]).not.toHaveProperty('run')
        expect(h.host.openRuns()).toBe(0)
      }
    })
  })

  it('a read however long keeps its first map up, says nothing, and the world grows from it (N1)', async () => {
    const h = setup()
    await h.init()
    const reads = gate()
    h.state.readGate = reads.wait
    const snapshot = h.call<GraphSnapshot>('snapshotFromFiles', '/r', early())
    await until(() => h.updated() === 1)
    const first = await h.pane()
    // The reads are still going long after the first map was drawn: every look still gets it, and no error is posted.
    // No clock ends a run (FR4-2): only main's end, or the run's own failure, does.
    h.state.clock += 1_000_000
    expect((await h.pane()).provisional).toBe(true)
    expect((await h.pane()).provisional).toBe(true)
    expect(h.failures()).toEqual([])
    reads.open()
    const snap = await snapshot
    // The read has just ended: the map is still up, and the compile that follows keeps its places (layoutFrom).
    expect((await h.pane()).provisional).toBe(true)
    const doc = await h.call<WorldDoc>('compile', 'k1', snap, HEAD, R)
    for (const d of first.districts) expect(doc.layout.positions[d.id]).toEqual(first.layout.positions[d.id])
    expect(h.failures()).toEqual([])
    // A run that ended with no compile takes its own map only: another project's map stays until its run ends.
    const other = setup()
    await other.init()
    await other.call('snapshotFromFiles', '/r', early())
    await other.call('snapshotFromFiles', '/r2', early(HEAD, 'k2', 2))
    await until(() => other.updated() === 1 && other.updated('k2') === 1)
    await other.end(2)
    expect(await other.pane('k2')).toBeNull()
    expect(other.failures('k2')).toEqual([UNFINISHED])
    expect(other.failures()).toEqual([])
    expect((await other.pane()).provisional).toBe(true)
    await other.end(1)
    expect(await other.pane()).toBeNull()
    expect(other.failures()).toEqual([UNFINISHED])
    expect(other.host.openRuns()).toBe(0)
  })

  it('nothing is drawn for a small listing, a world already stored, or a snapshot made for no project (which reports nothing)', async () => {
    const small = setup({ provisionalMinFiles: undefined })
    await small.init()
    await small.call('snapshotFromFiles', '/r', early())
    expect(small.updated()).toBe(0)
    expect(small.progress().length).toBeGreaterThan(0)

    const stored = setup()
    await stored.init()
    const snap = await stored.call<GraphSnapshot>('snapshotFromFiles', '/r')
    const doc = await stored.call<WorldDoc>('compile', 'k1', snap, HEAD)
    const before = stored.updated()
    const loads = stored.state.loads
    await stored.call('snapshotFromFiles', '/r', early())
    // The draw looked the world up (its one store read), found it, and drew nothing.
    await until(() => stored.state.loads > loads)
    await drained()
    expect(stored.updated()).toBe(before)
    expect(await stored.call('get', 'k1')).toEqual(doc)

    const none = setup()
    await none.init()
    await none.call('snapshotFromFiles', '/r')
    await none.call('snapshotFromFiles', '/r', early(HEAD, ''))
    await none.call('snapshotFromFiles', '/r', early(HEAD, 7))
    await drained()
    // No draw ever started (no store read), and nothing was posted.
    expect(none.state.loads).toBe(0)
    expect(none.out.filter((m) => m.kind === 'progress' || m.kind === 'updated')).toEqual([])
    expect(none.host.openRuns()).toBe(0)
  })

  it('a first map without a usable commit says none; one made after its run ended is never drawn; a failure only warns', async () => {
    const h = setup()
    await h.init()
    await h.call('snapshotFromFiles', '/r', early('junk'))
    await until(() => h.updated() === 1)
    expect((await h.pane()).sourceRevision).toEqual({ head: '', dirty: false })

    // The first map's own store read waits while the run's compile (which stops waiting for it) saves a world: then
    // nothing is drawn.
    const late = setup({ firstMapWaitMs: 5 })
    await late.init()
    const held = gate()
    let holding = true
    late.state.loadHook = () => (holding ? ((holding = false), held.wait) : undefined)
    const snap = await late.call<GraphSnapshot>('snapshotFromFiles', '/r', early())
    const doc = await late.call<WorldDoc>('compile', 'k1', snap, HEAD, R)
    const saved = late.updated()
    const loads = late.state.loads
    held.open()
    // The held read answers, and the draw it led to ends with nothing drawn.
    await until(() => late.state.loads > loads)
    await drained()
    expect(late.updated()).toBe(saved)
    expect(await late.call('get', 'k1')).toEqual(doc)

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const broken = setup()
    await broken.init()
    let failing = true
    broken.state.loadHook = () => {
      if (failing) {
        failing = false
        throw new Error('store gone')
      }
    }
    await broken.call('snapshotFromFiles', '/r', early())
    await until(() => warn.mock.calls.length > 0)
    expect(warn).toHaveBeenCalledWith('[world] first map from the listing failed:', expect.any(Error))
    expect(broken.updated()).toBe(0)
  })

  it('a failed snapshot ends its run; a compile with no fresh snapshot starts its progress from 0 and reads the files itself', async () => {
    const h = setup({ listFiles: async () => Promise.reject(new Error(NO_GIT_MESSAGE)) })
    await h.init()
    await expect(h.call('snapshotFromFiles', '/r', early())).rejects.toThrow()
    await expect(h.call('snapshotFromFiles', '/r')).rejects.toThrow()
    expect(h.progress().map((p) => p.pct)).toEqual([0])

    const g = setup()
    await g.init()
    const snap = await g.call<GraphSnapshot>('snapshotFromFiles', '/r', early())
    expect(Math.max(...g.progress().map((p) => p.pct))).toBe(40)
    // Main ended the run before its compile: its scans went with it, so the compile reads every file, and its progress
    // starts again.
    await g.end()
    const at = g.progress().length
    await g.call('compile', 'k1', snap, HEAD, R)
    expect(g.readSource).toHaveBeenCalledTimes(FILES.length * 2)
    expect(g.progress()[at].pct).toBeLessThan(40)
    await g.end()
    expect(g.host.openRuns()).toBe(0)
  })

  it('a big listing moves the bar only when a read moves the percentage, in twentieths of a point (fix round 3)', async () => {
    const many = Array.from({ length: 200 }, (_, i) => `src/f${String(i).padStart(3, '0')}.ts`)
    const h = setup({ listFiles: async () => many, provisionalMinFiles: 1000 })
    await h.init()
    await h.call('snapshotFromFiles', '/r', early())
    const boundaries = h.progress().filter((p) => p.stage === 'boundaries').map((p) => p.pct)
    // 200 reads: every read moves it (0.175 of a point, so a twentieth step or more), and it ends at 40.
    expect(boundaries).toHaveLength(200)
    expect(boundaries[0]).toBe(5.15)
    expect(boundaries[boundaries.length - 1]).toBe(40)
    for (let i = 1; i < boundaries.length; i++) expect(boundaries[i]).toBeGreaterThan(boundaries[i - 1])
    expect(h.updated()).toBe(0)
    // 20,000 reads post 5 at the first read, then 700 times: one every 28 or 29 reads, not one a whole point (571 reads).
    const huge = Array.from({ length: 20_000 }, (_, i) => `src/d${i % 50}/f${i}.ts`)
    const big = setup({ listFiles: async () => huge, provisionalMinFiles: 100_000 })
    await big.init()
    await big.call('snapshotFromFiles', '/big', early())
    const steps = big.progress().filter((p) => p.stage === 'boundaries').map((p) => p.pct)
    expect(steps).toHaveLength(701)
    expect(steps.slice(0, 3)).toEqual([5, 5.05, 5.1])
    expect(steps[steps.length - 1]).toBe(40)
  }, 60_000)

  it('a read stuck in the snapshot: the bar beats a hundredth every STATUS_BEAT_MS below the next twentieth, never before the first read, and stops with the snapshot (fix round 4, M1)', async () => {
    vi.useFakeTimers()
    try {
      const listed = gate()
      const stuck = gate()
      const h = setup({
        listFiles: async () => {
          await listed.wait
          return FILES
        },
        provisionalMinFiles: 1000,
        readSource: async (p: string) => {
          if (relOf(p) === 'src/lib/more.ts') await stuck.wait
          return Object.hasOwn(TEXTS, relOf(p)) ? TEXTS[relOf(p)] : null
        }
      })
      await h.init()
      const boundaries = (): number[] => h.progress().filter((p) => p.stage === 'boundaries').map((p) => p.pct)
      const snapshot = h.call('snapshotFromFiles', '/r', early())
      // Still listing: no read has posted, so no beat does.
      await vi.advanceTimersByTimeAsync(STATUS_BEAT_MS * 2)
      expect(boundaries()).toEqual([])
      listed.open()
      await vi.advanceTimersByTimeAsync(1)
      expect(boundaries()).toEqual([13.75, 22.5, 31.25])
      // The first beat finds the reads moved; then a hundredth a beat, holding below 31.3.
      await vi.advanceTimersByTimeAsync(STATUS_BEAT_MS * 7)
      expect(boundaries().slice(3)).toEqual([31.26, 31.27, 31.28, 31.29])
      stuck.open()
      await vi.advanceTimersByTimeAsync(1)
      await snapshot
      expect(boundaries().slice(-1)).toEqual([40])
      const n = boundaries().length
      await vi.advanceTimersByTimeAsync(STATUS_BEAT_MS * 3)
      expect(boundaries()).toHaveLength(n)
      // A snapshot outside a person's run posts no progress, and has no beat to stop.
      await h.call('snapshotFromFiles', '/r2')
      await vi.advanceTimersByTimeAsync(STATUS_BEAT_MS * 3)
      expect(boundaries()).toHaveLength(n)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a snapshot that throws before its reads leaves no beat running: the beat starts inside the try (minor sweep, R4-2)', async () => {
    vi.useFakeTimers()
    try {
      const out: WorldHostResponse[] = []
      // Posting the run's first progress throws, before any read: the snapshot fails, and no timer is left behind.
      const host = createWorldHost(
        (m) => {
          if (m.kind === 'progress' && m.stage === 'structure') throw new Error('port closed')
          out.push(m)
        },
        { createStore: () => ({ load: async () => null, save: async () => undefined }) as never, readSource: async () => null, glob: async () => [], listFiles: async () => FILES }
      )
      await host.handle({ kind: 'init', userDataPath: join(dir, 'ud'), labelling: false } as WorldHostRequest)
      const before = vi.getTimerCount()
      await host.handle({ kind: 'call', id: 1, fn: 'snapshotFromFiles', args: ['/r', early()] } as WorldHostRequest)
      expect(out.find((m) => m.kind === 'result' && m.id === 1)).toMatchObject({ ok: false, error: { message: 'port closed' } })
      expect(vi.getTimerCount()).toBe(before)
      await vi.advanceTimersByTimeAsync(STATUS_BEAT_MS * 3)
      expect(out.filter((m) => m.kind === 'progress')).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it("a snapshot no run asked for keeps no scans; a run's scans are its own, kept for its compile until main ends it (FR4-2)", async () => {
    const h = setup()
    await h.init()
    // A call alone keeps nothing: the compile after it reads every file.
    const plain = await h.call<GraphSnapshot>('snapshotFromFiles', '/r0')
    h.readSource.mockClear()
    await h.call('compile', 'k0', plain, HEAD)
    expect(h.readSource).toHaveBeenCalledTimes(FILES.length)
    expect(h.host.openRuns()).toBe(0)
    // Six runs at once, each on its own folder: no run's scans make room for another's, however many.
    const snaps: GraphSnapshot[] = []
    for (let r = 1; r <= 6; r++) snaps.push(await h.call<GraphSnapshot>('snapshotFromFiles', `/r${r}`, early(HEAD, `k${r}`, r)))
    expect(h.host.openRuns()).toBe(6)
    // Run 2 is ended before its compile: its scans went with it.
    await h.end(2)
    h.readSource.mockClear()
    await h.call('compile', 'k2', snaps[1], HEAD, { run: 2 })
    expect(h.readSource).toHaveBeenCalledTimes(FILES.length)
    // The first run and the last still find theirs.
    for (const r of [1, 6]) {
      h.readSource.mockClear()
      await h.call('compile', `k${r}`, snaps[r - 1], HEAD, { run: r })
      expect(h.readSource).not.toHaveBeenCalled()
    }
    for (let r = 1; r <= 6; r++) await h.end(r)
    expect(h.host.openRuns()).toBe(0)
  })

  it('a first map is served while its compile runs, however long; one whose compile never came is dropped; a failed compile drops it', async () => {
    const globs = gate()
    let holdGlob = false
    let globbing = false
    const h = setup({ glob: async () => (holdGlob ? ((globbing = true), await globs.wait, []) : []) })
    await h.init()
    const snap = await h.call<GraphSnapshot>('snapshotFromFiles', '/r', early())
    await until(() => h.updated() === 1)
    holdGlob = true
    const compiling = h.call<WorldDoc>('compile', 'k1', snap, HEAD, R)
    await until(() => globbing)
    h.state.clock += 1_000_000
    expect((await h.pane()).provisional).toBe(true)
    globs.open()
    expect(await compiling).not.toHaveProperty('provisional')

    const lost = setup()
    await lost.init()
    await lost.call('snapshotFromFiles', '/r', early())
    await until(() => lost.updated() === 1)
    expect((await lost.pane()).provisional).toBe(true)
    // Main ends the run with no compile.
    await lost.end()
    expect(await lost.pane()).toBeNull()
    expect(await lost.pane()).toBeNull()
    // Every pane still on that map is told it is gone, once (fix round 2, m3).
    expect(lost.failures()).toEqual([UNFINISHED])

    const failed = setup()
    await failed.init()
    const s = await failed.call<GraphSnapshot>('snapshotFromFiles', '/r', early())
    await until(() => failed.updated() === 1)
    failed.state.saveFails = true
    await expect(failed.call('compile', 'k1', s, HEAD, R)).rejects.toThrow('disk full')
    expect(await failed.pane()).toBeNull()
    // The pane is told the run ended with no world, and why, so it shows the error and Try again (fix round 1, I2).
    expect(failed.failures()).toEqual(['disk full'])
    // A run that fails with no first map up says nothing more than its own rejection.
    const again = await failed.call<GraphSnapshot>('snapshotFromFiles', '/r')
    await expect(failed.call('compile', 'k1', again, HEAD)).rejects.toThrow('disk full')
    expect(failed.failures()).toEqual(['disk full'])
    // A thrown value that is not an Error is said as text.
    const odd = setup()
    await odd.init()
    const o = await odd.call<GraphSnapshot>('snapshotFromFiles', '/r', early())
    await until(() => odd.updated() === 1)
    odd.state.loadHook = () => {
      throw 'store said no'
    }
    await expect(odd.call('compile', 'k1', o, HEAD, R)).rejects.toThrow()
    expect(odd.failures()).toEqual(['store said no'])
  })

  it('a snapshot that fails after its first map is drawn drops that map and tells the pane why (fix round 1, M2)', async () => {
    const many = Array.from({ length: 100 }, (_, i) => `src/f${String(i).padStart(3, '0')}.ts`)
    const reads = gate()
    let throwNow = false
    // The first reads wait; once the first map is up the next read throws outright (a read that rejects only reads
    // as absent), which ends the snapshot. Only that one throws: every read after it would succeed, so a pass that
    // did not stop would read the whole listing.
    const order: Array<'read' | 'threw'> = []
    const readSource = vi.fn((p: string): Promise<string | null> => {
      if (throwNow) {
        throwNow = false
        order.push('threw')
        throw new Error('disk gone')
      }
      order.push('read')
      return reads.wait.then(() => (p.endsWith('.ts') ? 'export const x = 1\n' : null))
    })
    const h = setup({ listFiles: async () => many, readSource })
    await h.init()
    const snapshot = h.call('snapshotFromFiles', '/r', early())
    const failed = expect(snapshot).rejects.toThrow('disk gone')
    await until(() => h.updated() === 1)
    expect((await h.pane()).provisional).toBe(true)
    throwNow = true
    reads.open()
    await failed
    expect(await h.pane()).toBeNull()
    expect(h.failures()).toEqual(['disk gone'])
    // No read starts after the first that threw (eachLimit stops, fix round 1 M9; fix round 2, m7): the 32 that waited,
    // the one that threw, and only the other workers' reads already started in the same turn (one each, at most 31).
    // Nothing starts once the pass has stopped, however long it is given.
    const threw = order.indexOf('threw')
    expect(threw).toBeGreaterThanOrEqual(32)
    expect(order.filter((o) => o === 'threw')).toHaveLength(1)
    expect(order.length - threw - 1).toBeLessThanOrEqual(31)
    const stoppedAt = order.length
    await drained()
    expect(order).toHaveLength(stoppedAt)
    expect(readSource.mock.calls.length).toBeLessThan(many.length)
  })

  it('a second snapshot for a run already going neither lowers its progress nor draws a second first map (fix round 1, M1)', async () => {
    const globs = gate()
    let holdGlob = false
    let globbing = false
    const h = setup({ glob: async () => (holdGlob ? ((globbing = true), await globs.wait, []) : []) })
    await h.init()
    const snap = await h.call<GraphSnapshot>('snapshotFromFiles', '/r', early())
    await until(() => h.updated() === 1)
    // Shown and not yet compiled: another snapshot draws nothing new (no draw even starts: no store read).
    const loads = h.state.loads
    await h.call('snapshotFromFiles', '/r', early())
    await drained()
    expect(h.state.loads).toBe(loads)
    expect(h.updated()).toBe(1)
    holdGlob = true
    const compiling = h.call<WorldDoc>('compile', 'k1', snap, HEAD, R)
    await until(() => globbing)
    const before = Math.max(...h.progress().map((p) => p.pct))
    const at = h.progress().length
    // While the compile runs: the snapshot's own percentages never go below where the run got to.
    await h.call('snapshotFromFiles', '/r', early())
    expect(h.progress().length).toBeGreaterThan(at)
    for (const p of h.progress().slice(at)) expect(p.pct).toBeGreaterThanOrEqual(before)
    globs.open()
    await compiling
    expect(h.updated()).toBe(2)
  })

  it('a compile waits for the first map still being drawn and starts from its positions; one that waits too long starts without it (fix round 1, M4)', async () => {
    const h = setup()
    await h.init()
    // The first map's store read is held, so the snapshot (and the compile's call) finish before the map is drawn.
    const held = gate()
    let holding = true
    h.state.loadHook = () => (holding ? ((holding = false), held.wait) : undefined)
    const snap = await h.call<GraphSnapshot>('snapshotFromFiles', '/r', early())
    const compiling = h.call<WorldDoc>('compile', 'k1', snap, HEAD, R)
    // The draw is held at its store read, so nothing can be drawn yet, however long the compile waits.
    await drained()
    expect(h.updated()).toBe(0)
    held.open()
    const doc = await compiling
    // The first map was drawn while the compile waited, then replaced.
    expect(h.updated()).toBe(2)
    expect(h.out.find((m) => m.kind === 'updated')).toEqual({ kind: 'updated', projectKey: 'k1', run: 1 })
    expect(doc).not.toHaveProperty('provisional')

    const slow = setup({ firstMapWaitMs: 5 })
    await slow.init()
    const stuck = gate()
    let hold = true
    slow.state.loadHook = () => (hold ? ((hold = false), stuck.wait) : undefined)
    const s = await slow.call<GraphSnapshot>('snapshotFromFiles', '/r', early())
    // The compile gives up waiting and makes the world; the first map, drawn after the run ended, is never shown.
    const got = await slow.call<WorldDoc>('compile', 'k1', s, HEAD, R)
    expect(got).not.toHaveProperty('provisional')
    const loads = slow.state.loads
    stuck.open()
    await until(() => slow.state.loads > loads)
    await drained()
    expect(slow.updated()).toBe(1)
    expect(await slow.pane()).toEqual(got)
  })

  it('a run whose compile never came stops counting once main ends it: its progress and first map go then (fix round 1, M5; FR4-2)', async () => {
    const h = setup()
    await h.init()
    await h.call('snapshotFromFiles', '/r', early())
    await until(() => h.updated() === 1)
    // No later call and no clock ends it: only main's end does.
    await h.call('snapshotFromFiles', '/other')
    h.state.clock += 1_000_000
    await h.call('snapshotFromFiles', '/other')
    expect((await h.pane()).provisional).toBe(true)
    expect(h.failures()).toEqual([])
    await h.end()
    // A pane still on that map is told, so it shows Try again rather than "Still reading" for good (fix round 2, m3).
    expect(h.failures()).toEqual([UNFINISHED])
    expect(h.updated()).toBe(2)
    expect(await h.pane()).toBeNull()
    // The next run starts its progress from 0, and a fresh first map is drawn for it.
    const at = h.progress().length
    await h.call('snapshotFromFiles', '/r', early(HEAD, 'k1', 2))
    expect(h.progress()[at]).toMatchObject({ stage: 'structure', pct: 0, run: 2 })
    await until(() => h.updated() === 3)
    expect((await h.pane()).provisional).toBe(true)
    // An ended run that drew no first map (its listing too small for one) says nothing.
    const quiet = setup({ provisionalMinFiles: 1000 })
    await quiet.init()
    await quiet.call('snapshotFromFiles', '/r', early())
    await quiet.end()
    expect(quiet.updated()).toBe(0)
    expect(quiet.host.openRuns()).toBe(0)
  })

  it("a watcher's compile never takes the scans a snapshot made for a person's run (fix round 1, M6)", async () => {
    const h = setup({ debounceMs: 1 })
    await h.init()
    const snap0 = await h.call<GraphSnapshot>('snapshotFromFiles', '/r')
    await h.call('compile', 'k1', snap0, HEAD)
    // A person's run snapshots the folder; before its compile, a watched change recompiles.
    const snap = await h.call<GraphSnapshot>('snapshotFromFiles', '/r', early())
    h.readSource.mockClear()
    const saved = h.updated()
    await h.call('notifyChanged', 'k1', snap, HEAD, ['src/lib/util.ts'])
    await until(() => h.updated() > saved)
    // The watcher read for itself...
    expect(h.readSource).toHaveBeenCalled()
    h.readSource.mockClear()
    // ...and the person's compile still finds its own scans, in its run's state: no file read again.
    await h.call('compile', 'k1', snap, HEAD, R)
    expect(h.readSource).not.toHaveBeenCalled()
    // A snapshot made for no run keeps no scans at all: the compile after it reads for itself.
    const plain = await h.call<GraphSnapshot>('snapshotFromFiles', '/r')
    h.readSource.mockClear()
    await h.call('compile', 'k1', plain, HEAD)
    expect(h.readSource).toHaveBeenCalled()
  })

  it('firstMap: the listing grouped and laid out, named by the code, with the processes its folders run in and nothing read', () => {
    const files = ['src/main/index.ts', 'src/main/ipc.ts', 'src/renderer/app.tsx', 'src/renderer/view.tsx', 'docs/notes.ts']
    const doc = firstMap({ root: '/r', files, fileImports: {}, symbols: [], callEdges: [] } as unknown as GraphSnapshot, 'k1', { head: 'h', dirty: true }, 7)
    expect(doc).toMatchObject({ projectKey: 'k1', generatedAt: 7, sourceRevision: { head: 'h', dirty: true }, provisional: true, edges: [], tours: [] })
    expect(doc.buildings.flatMap((b) => b.members).sort()).toEqual([...files].sort())
    expect(Object.keys(doc.processes).sort()).toEqual(['main', 'renderer'])
    expect(doc.buildings.every((b) => b.status === 'gap' && b.nameState === 'observed')).toBe(true)
    for (const b of doc.buildings) expect(doc.layout.positions[b.id]).toHaveLength(3)
  })

  it('integration: a 3,000-file folder on disk is drawn before its files are read, and well inside the budgets', async () => {
    const root = join(dir, 'mid')
    const FOLDERS = 30
    const PER = 100
    for (let d = 0; d < FOLDERS; d++) {
      await mkdir(join(root, 'src', `d${d}`), { recursive: true })
      await Promise.all(
        Array.from({ length: PER }, (_, i) =>
          writeFile(join(root, 'src', `d${d}`, `f${i}.ts`), `import { v } from '../d${(d + 1) % FOLDERS}/f${i}'
export const v = ${i}
`)
        )
      )
    }
    // The host's own readers and folder walk: nothing stubbed but the store and the test-report glob.
    const h = setup({ readSource: undefined, listFiles: undefined, provisionalMinFiles: undefined })
    await h.init()
    const t0 = Date.now()
    let firstAt = 0
    let snapAt = 0
    void until(() => h.updated() > 0).then(() => (firstAt = Date.now() - t0))
    const snap = await h.call<GraphSnapshot>('snapshotFromFiles', root, early())
    snapAt = Date.now() - t0
    await until(() => firstAt > 0)
    const first = await h.pane()
    expect(first.provisional).toBe(true)
    expect(first.buildings.flatMap((b) => b.members)).toHaveLength(FOLDERS * PER)
    const doc = await h.call<WorldDoc>('compile', 'k1', snap, HEAD, R)
    const doneAt = Date.now() - t0
    expect(doc).not.toHaveProperty('provisional')
    expect(doc.edges.length).toBeGreaterThan(0)
    // Generous CI budgets (the huge e2e rows hold the real targets): a first map inside 15 s, the whole world inside 60.
    expect(firstAt).toBeLessThan(15_000)
    expect(doneAt).toBeLessThan(60_000)
    expect(firstAt).toBeLessThanOrEqual(doneAt)
    console.log(`[wp4a] 3,000 files: first map ${firstAt} ms, files read ${snapAt} ms, full world ${doneAt} ms`)
  }, 120_000)
})

// FLAKES R4 (FR4-2): a run's state lives in one RunState, deleted in one place, so a run stopped or ended at any stage
// leaves no entry and no first map behind (Codex R4 High worldHost.ts:689, Medium :1136, Opus R4 L6).
describe('one RunState per run, gone when the run ends (FR4-2)', () => {
  it('cleans up a stopped tagged run between snapshot completion and compile dispatch (Codex R4 probe worldSnapshotAbandon)', async () => {
    const h = setup()
    await h.init()
    await h.call('snapshotFromFiles', '/r', { ...early(), run: 41 })
    await until(() => h.updated() === 1)
    expect((await h.pane()).provisional).toBe(true)
    await h.call('cancelCompile', 'k1')
    expect(await h.pane()).toBeNull()
  })

  it("a stop at any stage of a run, and main's end after it, leaves no run state and no first map (Opus R4 L6)", async () => {
    for (const stage of ['reading', 'snapshotted', 'queued', 'compiling', 'saved'] as const) {
      const reads = gate()
      const globs = gate()
      let globbing = false
      const holdGlob = stage === 'queued' || stage === 'compiling'
      const h = setup({ glob: async () => (holdGlob ? ((globbing = true), await globs.wait, []) : []) })
      await h.init()
      if (stage === 'reading') h.state.readGate = reads.wait
      const settled: Array<Promise<unknown>> = []
      const snapshot = h.call<GraphSnapshot>('snapshotFromFiles', '/r', early())
      await until(() => h.updated() === 1)
      if (stage === 'reading') settled.push(expect(snapshot).rejects.toThrow(COMPILE_STOPPED_MESSAGE))
      else {
        const snap = await snapshot
        if (holdGlob) {
          settled.push(expect(h.call('compile', 'k1', snap, HEAD, R)).rejects.toThrow(COMPILE_STOPPED_MESSAGE))
          await until(() => globbing)
          // Run 2's compile waits in the project's queue behind run 1's.
          if (stage === 'queued') settled.push(expect(h.call('compile', 'k1', snap, HEAD, { run: 2 })).rejects.toThrow(COMPILE_STOPPED_MESSAGE))
          await drained()
        }
        if (stage === 'saved') await h.call('compile', 'k1', snap, HEAD, R)
      }
      // The stop: true while something of the run was going or a first map was up; a saved run has nothing to stop.
      expect(await h.call<boolean>('cancelCompile', 'k1'), stage).toBe(stage !== 'saved')
      await Promise.all(settled)
      // Main's one end over each run it opened.
      await h.end(1)
      await h.end(2)
      expect(h.host.openRuns(), stage).toBe(0)
      const pane = await h.pane()
      if (stage === 'saved') {
        expect(pane).not.toBeNull()
        expect(pane).not.toHaveProperty('provisional')
        expect(h.failures()).toEqual([])
      } else {
        expect(pane, stage).toBeNull()
        // The pane on the first map is told once, that the run stopped.
        expect(h.failures(), stage).toEqual([COMPILE_STOPPED_MESSAGE])
      }
      reads.open()
      globs.open()
    }
  })

  // FLAKES R5 (mutant host#10): a stop drops at once only the first maps of runs with no compile running. A compile
  // past its last stop check (saving its world) replaces its first map with that world, and no pane is told it stopped.
  it("a stop while a run's compile saves its world leaves the first map to that compile: no pane is told it stopped", async () => {
    const h = setup()
    await h.init()
    const snap = await h.call<GraphSnapshot>('snapshotFromFiles', '/r', early())
    await until(() => h.updated() === 1)
    const saves = gate()
    h.state.saveGate = saves.wait
    const compiling = h.call<WorldDoc>('compile', 'k1', snap, HEAD, R)
    await until(() => h.state.saving === 1)
    expect(await h.call<boolean>('cancelCompile', 'k1')).toBe(true)
    // The compile still holds its first map: the pane is shown it, and told nothing.
    expect((await h.pane()).provisional).toBe(true)
    expect(h.failures()).toEqual([])
    saves.open()
    const doc = await compiling
    expect(doc).not.toHaveProperty('provisional')
    expect(await h.pane()).toEqual(doc)
    expect(h.failures()).toEqual([])
    await h.end()
    expect(h.host.openRuns()).toBe(0)
  })

  // FLAKES R5 (mutant host#17): only main's run draws a first map. A snapshot with a project but no run (or a junk one)
  // is a call alone, with no compile to come for it, so it draws none, even while a run of another project draws one.
  it('a snapshot with a project but no run draws no first map, while a run beside it draws one (FR4-2)', async () => {
    const h = setup()
    await h.init()
    const reads = gate()
    h.state.readGate = reads.wait
    const going = [
      h.call<GraphSnapshot>('snapshotFromFiles', '/r1', early(HEAD, 'k1', 1)),
      h.call<GraphSnapshot>('snapshotFromFiles', '/r2', { projectKey: 'k2', head: HEAD }),
      h.call<GraphSnapshot>('snapshotFromFiles', '/r3', { projectKey: 'k3', head: HEAD, run: '3' })
    ]
    await until(() => h.updated('k1') === 1)
    await drained()
    expect(h.updated('k2')).toBe(0)
    expect(h.updated('k3')).toBe(0)
    reads.open()
    await Promise.all(going)
    await drained()
    expect([h.updated('k2'), h.updated('k3')]).toEqual([0, 0])
    expect([h.failures('k2'), h.failures('k3')]).toEqual([[], []])
    expect(await h.pane('k2')).toBeNull()
    await h.end()
    expect(h.host.openRuns()).toBe(0)
  })
})
