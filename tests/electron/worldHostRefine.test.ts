// ls11: the building-cap post-pass in the world host. A saved world whose grouping is not refined yet asks for the full
// solve (refine.ts refineSteps), run in slices with a turn between them, one pass at a time in the whole host. Its moves
// are applied by compiling the newest stored world again with them (compile.ts capMoves), saved and pushed as
// `regrouped`; moves equal to the first map's only mark the grouping refined. A newer structure, a removed world or the
// person opening another world stops a pass at its next slice. The compile and the solver are stand-ins here: the
// compile returns a chosen stage cache, the solver yields a few slices and returns chosen moves, and every slice waits
// for the test to let it go.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GraphSnapshot } from '../../src/main/codeGraph'
import { createAnnotationStore } from '../../src/main/world/annotations'
import type { StagedInput } from '../../src/main/world/compile'
import type { CapInput, CapMove, CapResult } from '../../src/main/world/refine'
import { STAGE_CACHE_VERSION, type StageCache } from '../../src/main/world/stageCache'
import { createWorldHost, REFINE_TOTAL_STEPS, regroupedFiles, testHostDeps, type WorldHostDeps, type WorldHostRequest, type WorldHostResponse } from '../../src/main/world/worldHost'
import type { WorldStore } from '../../src/main/world/worldStore'
import type { Building, WorldDoc } from '../../src/shared/world/types'

const building = (id: string, members: string[]): Building => ({
  id, districtId: 'd1', name: id, techLabel: 'Node', process: 'main', floors: [], stack: [], how: [], why: [], status: 'built', members, claims: [], nameState: 'observed',
})

function doc(projectKey: string, generatedAt = 1): WorldDoc {
  return {
    version: 1,
    projectKey,
    generatedAt,
    sourceRevision: { head: 'abc', dirty: false },
    districts: [{ id: 'd1', name: 'Core', subtitle: '', hue: 1, members: ['b1', 'b2'], nameState: 'observed' }],
    buildings: [building('b1', ['src/a.ts']), building('b2', ['src/b.ts'])],
    edges: [],
    externals: [],
    glossary: {},
    cargo: {},
    processes: {},
    tours: [],
    layout: { seed: 1, positions: {} },
    runtimeNames: {},
    layers: { plan: [] },
  }
}

const snap = (): GraphSnapshot => ({ root: '/repo', files: ['src/a.ts', 'src/b.ts'], symbols: [], callEdges: [], fileImports: {} })
const HEAD = { head: 'h1', dirty: false }
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

/** An in-memory store with a stage cache per project. `read` reads a stage cache: a test swaps it to fail or change one. */
type StagedStore = WorldStore & { docs: Map<string, WorldDoc>; saves: WorldDoc[]; stages: Map<string, StageCache>; read: (k: string) => Promise<StageCache | null> }
function stagedStore(): StagedStore {
  const docs = new Map<string, WorldDoc>()
  const saves: WorldDoc[] = []
  const stages = new Map<string, StageCache>()
  const store: StagedStore = {
    docs,
    saves,
    stages,
    read: async (k) => stages.get(k) ?? null,
    load: async (k) => docs.get(k) ?? null,
    save: async (d) => {
      saves.push(d)
      docs.set(d.projectKey, d)
    },
    labelCache: { get: async () => null, set: async () => undefined },
    // Through `read`, looked up at each call: the host copies the store's methods at init.
    loadStages: (k: string) => store.read(k),
    saveStages: async (k: string, c: StageCache) => void stages.set(k, c),
  }
  return store
}

/** The solver's input for a project: two files, named after it so a slice can tell whose pass it is. */
const capInput = (key: string): CapInput => ({ fixed: [false, false], kin: [0, 0], dist: [0, 0], bMin: [0, 1], adj: [[], []], owner: [0, 1], root: [0, 1], files: [`${key}/a.ts`, `${key}/b.ts`] })

const stages = (key: string, hash: string, moves: CapMove[], refined: boolean): StageCache => ({
  version: STAGE_CACHE_VERSION,
  files: {},
  structureHash: hash,
  grouping: { districts: [], buildings: [], edges: [], cap: { input: capInput(key), moves, refined } },
})

/** Every slice of every pass waits here until the test lets it go. */
function gate() {
  const waiting: (() => void)[] = []
  const settle = async (): Promise<void> => {
    let idle = 0
    for (let i = 0; i < 2000 && idle < 10; i++) {
      const w = waiting.shift()
      if (w) {
        idle = 0
        w()
      } else idle++
      await tick()
    }
  }
  return {
    yieldSlice: (): Promise<void> => new Promise<void>((r) => { waiting.push(r) }),
    pending: (): number => waiting.length,
    /** Lets one slice go, and the turns after it. */
    step: async (): Promise<void> => {
      waiting.shift()?.()
      for (let j = 0; j < 5; j++) await tick()
    },
    /** Lets every slice go until no pass is left. */
    settle,
  }
}

/**
 * A host over the stand-ins. `world.hash` is the structure the next compile finds; `world.first` the first map's moves;
 * `world.solved` what the solver returns after `world.slices` slices, and `world.yields` the slices solvers ran. `events`
 * records each compile (with ` moves` for one given capMoves) and each solve's first slice, in order.
 */
const notesDirs: string[] = []

function setup(extra: Partial<WorldHostDeps> = {}) {
  const store = stagedStore()
  const g = gate()
  const world = { hash: 'h1', first: [[0, 1]] as CapMove[], solved: [[1, 0]] as CapMove[], slices: 2, capless: false, yields: 0, askOnRegroup: false, hold: null as Promise<void> | null }
  const events: string[] = []
  const compiles: StagedInput[] = []
  const compileStaged = async (input: StagedInput, d?: { label?: { llm?: ((p: string) => Promise<string | null>) | null } }): Promise<{ doc: WorldDoc; cache: StageCache }> => {
    compiles.push(input)
    events.push(`compile ${input.projectKey}${input.capMoves ? ' moves' : ''}`)
    // A compile still under way: the project's queue waits behind it.
    if (world.hold) await world.hold
    // A regroup's new building the label cache lacks: the compile asks the model it was given.
    if (world.askOnRegroup && input.capMoves) events.push(`asked ${await d?.label?.llm?.('name this building')}`)
    // compile.ts applies capMoves only to the structure they were solved for.
    const applied = input.capMoves !== undefined && input.cache?.structureHash === world.hash
    const base = input.previous ?? doc(input.projectKey)
    const cache = stages(input.projectKey, world.hash, applied && input.capMoves ? [...input.capMoves] : world.first, applied)
    // A grouping with no building past the cap carries no cap data.
    if (world.capless) cache.grouping = { districts: [], buildings: [], edges: [] }
    return { doc: { ...base, generatedAt: base.generatedAt + 1 }, cache }
  }
  const refineSteps = vi.fn(function* (input: CapInput, _opts?: unknown): Generator<void, CapResult, unknown> {
    events.push(`solve ${input.files[0].split('/')[0]}`)
    for (let i = 0; i < world.slices; i++) {
      world.yields++
      yield
    }
    return { moves: world.solved } as unknown as CapResult
  })
  const out: WorldHostResponse[] = []
  const notesDir = mkdtempSync(join(tmpdir(), 'tp-refine-notes-'))
  notesDirs.push(notesDir)
  const deps: WorldHostDeps = {
    createStore: () => store,
    // A host asks main for its notes (DSN D6-1a); with no main here, it keeps them itself.
    createAnnotations: () => createAnnotationStore(notesDir),
    runsTimeoutMs: 5,
    compileStaged: compileStaged as unknown as WorldHostDeps['compileStaged'],
    refineSteps: refineSteps as unknown as WorldHostDeps['refineSteps'],
    yieldSlice: g.yieldSlice,
    ...extra,
  }
  const host = createWorldHost((m) => out.push(m), deps)
  const send = (m: WorldHostRequest): Promise<void> => host.handle(m)
  let id = 0
  const call = (fn: string, args: unknown[]): Promise<void> => send({ kind: 'call', id: ++id, fn, args } as WorldHostRequest)
  const compile = (key: string): Promise<void> => call('compile', [key, snap(), HEAD])
  const updated = (key?: string) => out.filter((m) => m.kind === 'updated' && (key === undefined || m.projectKey === key))
  return { store, g, world, events, compiles, refineSteps, out, send, call, compile, updated }
}

beforeEach(() => {
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
})
afterEach(() => {
  vi.restoreAllMocks()
  for (const d of notesDirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('the building-cap post-pass (ls11)', () => {
  it('a save with an unrefined grouping starts the full solve; moves equal to the first map\'s only mark it refined', async () => {
    const s = setup()
    s.world.solved = s.world.first
    await s.send({ kind: 'init', userDataPath: '/ud', labelling: false })
    await s.compile('k1')
    expect(s.updated()).toEqual([{ kind: 'updated', projectKey: 'k1' }])
    // The pass waits for its first turn: the compile answered before any slice ran.
    expect(s.events).toEqual(['compile k1'])
    await s.g.settle()
    expect(s.refineSteps).toHaveBeenCalledTimes(1)
    expect(s.refineSteps.mock.calls[0][1]).toEqual({ cap: 32, rmin: 1, total: REFINE_TOTAL_STEPS })
    expect(s.events).toEqual(['compile k1', 'solve k1'])
    expect(s.store.stages.get('k1')?.grouping?.cap?.refined).toBe(true)
    expect(s.store.saves).toHaveLength(1)
    expect(s.updated()).toHaveLength(1)
  })

  it('other moves compile the stored world again with them, no file read again, and push one updated marked regrouped', async () => {
    const s = setup()
    await s.send({ kind: 'init', userDataPath: '/ud', labelling: false })
    await s.compile('k1')
    await s.g.settle()
    expect(s.events).toEqual(['compile k1', 'solve k1', 'compile k1 moves'])
    const again = s.compiles[1]
    expect(again.capMoves).toEqual(s.world.solved)
    expect(again.changed).toEqual([])
    expect(again.reread).toEqual([])
    expect(again.snap).toEqual(snap())
    expect(again.previous).toBe(s.store.saves[0])
    expect(s.updated()).toEqual([{ kind: 'updated', projectKey: 'k1' }, { kind: 'updated', projectKey: 'k1', regrouped: true }])
    expect(s.store.saves).toHaveLength(2)
    // Saved refined: the regrouped world asks for no pass of its own.
    expect(s.store.stages.get('k1')?.grouping?.cap).toMatchObject({ refined: true, moves: s.world.solved })
    expect(s.refineSteps).toHaveBeenCalledTimes(1)
  })

  it('a world saved for the same structure while the pass runs (labels arriving) is what the regroup builds on', async () => {
    const s = setup()
    s.world.slices = 4
    await s.send({ kind: 'init', userDataPath: '/ud', labelling: false })
    await s.compile('k1')
    await s.g.step()
    await s.g.step()
    // The same structure saved again mid-pass: the pass under way goes on, none starts beside it.
    await s.compile('k1')
    await s.g.settle()
    expect(s.events).toEqual(['compile k1', 'solve k1', 'compile k1', 'compile k1 moves'])
    expect(s.compiles[2].previous).toBe(s.store.saves[1])
    expect(s.refineSteps).toHaveBeenCalledTimes(1)
  })

  it('a world of another structure saved mid-pass stops it; the new structure gets its own pass', async () => {
    const s = setup()
    s.world.slices = 4
    await s.send({ kind: 'init', userDataPath: '/ud', labelling: false })
    await s.compile('k1')
    await s.g.step()
    s.world.hash = 'h2'
    await s.compile('k1')
    await s.g.settle()
    expect(s.events).toEqual(['compile k1', 'solve k1', 'compile k1', 'solve k1', 'compile k1 moves'])
    expect(s.compiles[2].cache?.structureHash).toBe('h2')
    expect(s.updated().filter((m) => m.kind === 'updated' && m.regrouped === true)).toHaveLength(1)
  })

  it('a regroup compile that finds another structure (its moves not applied) saves and pushes nothing', async () => {
    const s = setup()
    await s.send({ kind: 'init', userDataPath: '/ud', labelling: false })
    await s.compile('k1')
    await s.g.step()
    // The files changed and nothing was saved yet: the regroup's compile sees the new structure.
    s.world.hash = 'h2'
    await s.g.settle()
    expect(s.events).toEqual(['compile k1', 'solve k1', 'compile k1 moves'])
    expect(s.store.saves).toHaveLength(1)
    expect(s.updated()).toHaveLength(1)
    expect(s.store.stages.get('k1')?.grouping?.cap?.refined).toBe(false)
  })

  it('one pass at a time in the whole host: a second world saved meanwhile waits its turn', async () => {
    const s = setup()
    await s.send({ kind: 'init', userDataPath: '/ud', labelling: false })
    await s.compile('k1')
    await s.compile('k2')
    await s.g.settle()
    expect(s.events).toEqual(['compile k1', 'compile k2', 'solve k1', 'compile k1 moves', 'solve k2', 'compile k2 moves'])
    expect(s.updated('k2')).toEqual([{ kind: 'updated', projectKey: 'k2' }, { kind: 'updated', projectKey: 'k2', regrouped: true }])
  })

  it('opening another world stops the pass under way for it; the stopped world starts over on its next save', async () => {
    const s = setup()
    s.world.slices = 4
    await s.send({ kind: 'init', userDataPath: '/ud', labelling: false })
    await s.compile('k1')
    await s.compile('k2')
    await s.g.step()
    await s.g.step()
    expect(s.events).toEqual(['compile k1', 'compile k2', 'solve k1'])
    await s.call('get', ['k2', { provisional: true }])
    await s.g.settle()
    expect(s.events).toEqual(['compile k1', 'compile k2', 'solve k1', 'solve k2', 'compile k2 moves'])
    expect(s.store.stages.get('k1')?.grouping?.cap?.refined).toBe(false)
    // An open with no pass to run (k2 is refined now) starts nothing.
    await s.call('get', ['k2', { provisional: true }])
    await s.g.settle()
    expect(s.refineSteps).toHaveBeenCalledTimes(2)
    await s.compile('k1')
    await s.g.settle()
    expect(s.events.slice(5)).toEqual(['compile k1', 'solve k1', 'compile k1 moves'])
  })

  it('a world removed (labelling-stopped) mid-pass stops it and saves nothing', async () => {
    const s = setup()
    s.world.slices = 4
    await s.send({ kind: 'init', userDataPath: '/ud', labelling: false })
    await s.compile('k1')
    await s.g.step()
    await s.send({ kind: 'labelling-stopped', keys: ['k1'] })
    await s.g.settle()
    expect(s.events).toEqual(['compile k1', 'solve k1'])
    expect(s.store.saves).toHaveLength(1)
    expect(s.updated()).toHaveLength(1)
    // It stops at its next slice: the solver ran one slice of four.
    expect(s.world.yields).toBe(1)
  })

  it('a world of another structure with nothing to repair, saved mid-pass, stops it at its next slice', async () => {
    // That save asks for no pass of its own, so nothing cancels the run: the pass sees the saved structure is not its own.
    const s = setup()
    s.world.slices = 4
    await s.send({ kind: 'init', userDataPath: '/ud', labelling: false })
    await s.compile('k1')
    await s.g.step()
    s.world.hash = 'h2'
    s.world.capless = true
    await s.compile('k1')
    await s.g.settle()
    expect(s.events).toEqual(['compile k1', 'solve k1', 'compile k1'])
    expect(s.world.yields).toBe(1)
    expect(s.store.saves).toHaveLength(2)
    expect(s.updated().filter((m) => m.kind === 'updated' && m.regrouped === true)).toHaveLength(0)
  })

  it('a regroup under labelling asks no model: it is saved at once, then a labelled run follows it', async () => {
    const s = setup()
    s.world.askOnRegroup = true
    await s.send({ kind: 'init', userDataPath: '/ud', labelling: true })
    await s.compile('k1')
    await s.g.settle()
    expect(s.events.slice(0, 4)).toEqual(['compile k1', 'solve k1', 'compile k1 moves', 'asked null'])
    expect(s.updated('k1')[1]).toEqual({ kind: 'updated', projectKey: 'k1', regrouped: true })
    // The labelled run compiles the regrouped world again, after it was saved. A project world is saved as a copy with its
    // compiled claims only (DSN R10, D10-2), so the run's previous world is the one saved, not the same object.
    expect(s.events[4]).toBe('compile k1')
    expect(s.compiles[2].previous).toStrictEqual(s.store.saves[1])
  })

  it('a world opened whose stage cache cannot be read answers all the same, and starts no pass', async () => {
    const s = setup()
    await s.send({ kind: 'init', userDataPath: '/ud', labelling: false })
    s.store.docs.set('k4', doc('k4'))
    s.store.read = async () => { throw new Error('disk said no') }
    await s.call('get', ['k4', { provisional: true }])
    await s.g.settle()
    expect(s.out.find((m) => m.kind === 'result')).toMatchObject({ ok: true, result: s.store.docs.get('k4') })
    expect(s.refineSteps).not.toHaveBeenCalled()
  })

  it('a world with nothing to repair asks for no pass, on its save or on open', async () => {
    const s = setup()
    s.world.capless = true
    await s.send({ kind: 'init', userDataPath: '/ud', labelling: false })
    await s.compile('k1')
    await s.call('get', ['k1', { provisional: true }])
    await s.g.settle()
    expect(s.refineSteps).not.toHaveBeenCalled()
    expect(s.events).toEqual(['compile k1'])
  })

  it('a world opened but never compiled in this lifetime waits for its next compile (nothing to compile it again from)', async () => {
    const s = setup()
    await s.send({ kind: 'init', userDataPath: '/ud', labelling: false })
    s.store.stages.set('k3', stages('k3', 'h1', s.world.first, false))
    s.store.docs.set('k3', doc('k3'))
    await s.call('get', ['k3', { provisional: true }])
    await s.g.settle()
    expect(s.refineSteps).not.toHaveBeenCalled()
    await s.compile('k3')
    await s.g.settle()
    expect(s.events).toEqual(['compile k3', 'solve k3', 'compile k3 moves'])
  })

  // The recovery paths: a failure or a change met along the way stops or skips the pass, and the host goes on.
  it('a pass that fails is logged, and the waiting worlds get their turn; one whose stage cache cannot be read is skipped', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const s = setup()
    await s.send({ kind: 'init', userDataPath: '/ud', labelling: false })
    // A solver whose first step throws (an object, not a generator: lint refuses a generator with no yield).
    s.refineSteps.mockImplementationOnce(() => ({
      next: () => { throw new Error('solver broke') },
    }) as unknown as Generator<void, CapResult, unknown>)
    await s.compile('k1')
    await s.compile('k2')
    await s.compile('k3')
    // k2's stage cache cannot be read when its turn comes: it is skipped, and k3 goes next.
    const read = s.store.read
    s.store.read = async (k) => {
      if (k === 'k2') throw new Error('disk said no')
      return read(k)
    }
    await s.g.settle()
    expect(warn).toHaveBeenCalledWith('[world host] the building-cap post-pass failed:', expect.objectContaining({ message: 'solver broke' }))
    expect(s.events).toEqual(['compile k1', 'compile k2', 'compile k3', 'solve k3', 'compile k3 moves'])
    expect(s.updated('k1')).toHaveLength(1)
    expect(s.updated('k2')).toHaveLength(1)
    expect(s.updated('k3')).toEqual([{ kind: 'updated', projectKey: 'k3' }, { kind: 'updated', projectKey: 'k3', regrouped: true }])
  })

  it('init sent again mid-pass stops the pass at its next slice and drops the worlds waiting', async () => {
    const s = setup()
    s.world.slices = 4
    await s.send({ kind: 'init', userDataPath: '/ud', labelling: false })
    await s.compile('k1')
    await s.compile('k2')
    await s.g.step()
    await s.send({ kind: 'init', userDataPath: '/ud', labelling: false })
    await s.g.settle()
    expect(s.events).toEqual(['compile k1', 'compile k2', 'solve k1'])
    expect(s.world.yields).toBe(1)
    expect(s.refineSteps).toHaveBeenCalledTimes(1)
    expect(s.store.saves).toHaveLength(2)
  })

  it('a world removed after its pass finished, while the regroup waits in the queue behind a compile, gets no regroup', async () => {
    const s = setup()
    await s.send({ kind: 'init', userDataPath: '/ud', labelling: false })
    await s.compile('k1')
    await s.g.step()
    await s.g.step()
    // The same structure compiles again, held: the finished pass's regroup waits in the project's queue behind it.
    let release: () => void = () => undefined
    s.world.hold = new Promise<void>((r) => { release = r })
    const again = s.compile('k1')
    // The last slice: the solver is done and its regroup queued.
    await s.g.step()
    expect(s.world.yields).toBe(2)
    await s.send({ kind: 'labelling-stopped', keys: ['k1'] })
    s.world.hold = null
    release()
    await again
    await s.g.settle()
    expect(s.events).toEqual(['compile k1', 'solve k1', 'compile k1'])
    expect(s.updated().filter((m) => m.kind === 'updated' && m.regrouped === true)).toHaveLength(0)
    expect(s.store.stages.get('k1')?.grouping?.cap?.refined).toBe(false)
  })

  it('a pass whose stored stage cache is another structure by the time it finishes applies nothing', async () => {
    const s = setup()
    await s.send({ kind: 'init', userDataPath: '/ud', labelling: false })
    await s.compile('k1')
    await s.g.step()
    s.store.read = async () => stages('k1', 'h9', s.world.first, false)
    await s.g.settle()
    expect(s.events).toEqual(['compile k1', 'solve k1'])
    expect(s.store.saves).toHaveLength(1)
    expect(s.updated()).toHaveLength(1)
  })

  it('a stored world gone by the time its pass finishes is not compiled again', async () => {
    const s = setup()
    await s.send({ kind: 'init', userDataPath: '/ud', labelling: false })
    await s.compile('k1')
    await s.g.step()
    s.store.docs.delete('k1')
    await s.g.settle()
    expect(s.events).toEqual(['compile k1', 'solve k1'])
    expect(s.store.saves).toHaveLength(1)
    expect(s.updated()).toHaveLength(1)
    expect(s.store.stages.get('k1')?.grouping?.cap?.refined).toBe(false)
  })
})

describe('the e2e post-pass delay (testHostDeps)', () => {
  it('holds a pass before its first slice only under NODE_ENV=test with a positive TERMPOLIS_TEST_REFINE_DELAY_MS', () => {
    expect(testHostDeps({ NODE_ENV: 'test', TERMPOLIS_TEST_REFINE_DELAY_MS: '8000' }).refineDelay).toBeTypeOf('function')
    expect(testHostDeps({ NODE_ENV: 'production', TERMPOLIS_TEST_REFINE_DELAY_MS: '8000' })).toEqual({})
    expect(testHostDeps({ TERMPOLIS_TEST_REFINE_DELAY_MS: '8000' })).toEqual({})
    expect(testHostDeps({ NODE_ENV: 'test' })).toEqual({})
    expect(testHostDeps({ NODE_ENV: 'test', TERMPOLIS_TEST_REFINE_DELAY_MS: '0' })).toEqual({})
    expect(testHostDeps({ NODE_ENV: 'test', TERMPOLIS_TEST_REFINE_DELAY_MS: 'soon' })).toEqual({})
  })

  it('the delay resolves after the given time, and the pass waits for it before its first slice', async () => {
    const d = testHostDeps({ NODE_ENV: 'test', TERMPOLIS_TEST_REFINE_DELAY_MS: '30' }).refineDelay as () => Promise<void>
    const t0 = Date.now()
    await d()
    expect(Date.now() - t0).toBeGreaterThanOrEqual(25)
    let open: () => void = () => undefined
    const held = new Promise<void>((r) => { open = r })
    const s = setup({ refineDelay: () => held })
    await s.send({ kind: 'init', userDataPath: '/ud', labelling: false })
    await s.compile('k1')
    for (let i = 0; i < 10; i++) await tick()
    // Held: no slice is waiting and the solver has not started.
    expect(s.g.pending()).toBe(0)
    expect(s.refineSteps).not.toHaveBeenCalled()
    open()
    await s.g.settle()
    expect(s.events).toEqual(['compile k1', 'solve k1', 'compile k1 moves'])
    expect(s.updated('k1')).toHaveLength(2)
  })
})

describe('the e2e post-pass trace (testHostDeps)', () => {
  it('writes each turn between slices to TERMPOLIS_TEST_REFINE_TRACE only under NODE_ENV=test, as wall-clock start and end', async () => {
    const { mkdtempSync, readFileSync, rmSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const dir = mkdtempSync(join(tmpdir(), 'tp-trace-'))
    try {
      const file = join(dir, 'slices.txt')
      expect(testHostDeps({ NODE_ENV: 'production', TERMPOLIS_TEST_REFINE_TRACE: file })).toEqual({})
      expect(testHostDeps({ NODE_ENV: 'test', TERMPOLIS_TEST_REFINE_TRACE: '' })).toEqual({})
      const both = testHostDeps({ NODE_ENV: 'test', TERMPOLIS_TEST_REFINE_TRACE: file, TERMPOLIS_TEST_REFINE_DELAY_MS: '5' })
      expect(both.refineDelay).toBeTypeOf('function')
      const turn = both.yieldSlice as () => Promise<void>
      const t0 = performance.timeOrigin + performance.now()
      await turn()
      await turn()
      await new Promise((r) => setTimeout(r, 250))
      await turn()
      await new Promise((r) => setTimeout(r, 250))
      const rows = readFileSync(file, 'utf8').trim().split('\n').map((l) => l.split(' ').map(Number))
      expect(rows).toHaveLength(3)
      for (const [a, b] of rows) {
        expect(a).toBeGreaterThanOrEqual(t0 - 1)
        expect(b).toBeGreaterThanOrEqual(a)
      }
      expect(rows[1][0]).toBeGreaterThanOrEqual(rows[0][1])
      // A trace that cannot be written (here a folder) loses its lines and never fails the pass.
      const lost = testHostDeps({ NODE_ENV: 'test', TERMPOLIS_TEST_REFINE_TRACE: dir }).yieldSlice as () => Promise<void>
      await expect(lost()).resolves.toBeUndefined()
      await new Promise((r) => setTimeout(r, 250))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('the e2e typing stats (testHostDeps)', () => {
  it('writes the real gate\'s counters to TERMPOLIS_TEST_TYPING_STATS only under NODE_ENV=test, after a pulse and after a turn', async () => {
    const { mkdtempSync, readFileSync, rmSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const dir = mkdtempSync(join(tmpdir(), 'tp-tstats-'))
    try {
      const file = join(dir, 'typing.json')
      expect(testHostDeps({ NODE_ENV: 'production', TERMPOLIS_TEST_TYPING_STATS: file })).toEqual({})
      expect(testHostDeps({ NODE_ENV: 'test', TERMPOLIS_TEST_TYPING_STATS: '' })).toEqual({})
      const deps = testHostDeps({ NODE_ENV: 'test', TERMPOLIS_TEST_TYPING_STATS: file })
      const gate = deps.typingGate!
      expect(gate.stats()).toEqual({ pulses: 0, waits: 0, waitedMs: 0, workedMs: 0 })
      gate.pulse()
      gate.pulse()
      await gate.turn() // the first turn of a spell starts its slice and returns at once
      expect(gate.stats().pulses).toBe(2)
      await deps.statsWritten!() // the save about 100 ms after the turn, on disk (a guessed wait read it early under load)
      const first = JSON.parse(readFileSync(file, 'utf8')) as { samples: number[][] }
      expect(first).toMatchObject({ pulses: 2, waits: 0, waitedMs: 0, workedMs: 0 })
      // OF-24 bar (b'): one sample per turn as it is called, [wall clock ms, work booked so far, time rested so far], so a
      // compile's own work can be read off its window. A turn that books nothing still leaves a sample.
      expect(first.samples).toHaveLength(1)
      expect(first.samples[0].slice(1)).toEqual([0, 0])
      expect(first.samples[0][0]).toBeGreaterThan(performance.timeOrigin)
      // The gate's clock is the real one: 250 ms or more (a timer never fires early; load only makes it later) go by since the
      // last turn, an idle gap (TYPING_IDLE_GAP_MS), so the next turn starts a new slice. The one after it, after a slice of
      // real work, books it: its sample, taken as it is called, carries the work (and the rest it owes is not yet taken).
      await new Promise((r) => setTimeout(r, 250))
      gate.pulse()
      await gate.turn()
      const spin = performance.now() + 40
      while (performance.now() < spin) { /* a slice of work the gate must book */ }
      const calledAt = performance.timeOrigin + performance.now()
      await gate.turn()
      await deps.statsWritten!()
      const second = JSON.parse(readFileSync(file, 'utf8')) as { workedMs: number; waitedMs: number; samples: number[][] }
      expect(second.workedMs).toBeGreaterThanOrEqual(40)
      expect(second.samples).toHaveLength(3)
      expect(second.samples[2][1]).toBe(second.workedMs) // booked when the turn is called, not when its rest ends
      expect(second.samples[2][2]).toBe(0) // the rest it owes is not yet taken at that moment
      expect(Math.abs(second.samples[2][0] - calledAt)).toBeLessThan(250)
      expect(second.samples[2][0]).toBeGreaterThanOrEqual(second.samples[1][0])
      expect(second.waitedMs).toBeGreaterThan(0) // and the rest was taken by the time the file was written
      // The log is bounded: a test that turns more often than the cap keeps the first 20 000 samples and the totals go on counting.
      const manyDeps = testHostDeps({ NODE_ENV: 'test', TERMPOLIS_TEST_TYPING_STATS: join(dir, 'many.json') })
      const many = manyDeps.typingGate!
      many.pulse()
      for (let i = 0; i < 20_050; i++) await many.turn()
      await manyDeps.statsWritten!()
      expect((JSON.parse(readFileSync(join(dir, 'many.json'), 'utf8')) as { samples: number[][] }).samples).toHaveLength(20_000)
      // OF-24 diagnostic: the same file lists the calls the host served, [wall clock ms, 'in', id, fn] and [wall clock ms, 'out', id],
      // bounded like the samples. Only a stats file turns it on.
      expect(testHostDeps({ NODE_ENV: 'test', TERMPOLIS_TEST_REFINE_DELAY_MS: '5' }).hostTrace).toBeUndefined()
      const tracedDeps = testHostDeps({ NODE_ENV: 'test', TERMPOLIS_TEST_TYPING_STATS: join(dir, 'events.json') })
      const traced = tracedDeps.hostTrace!
      traced('in', 4, 'relayout')
      traced('out', 4)
      traced('in', 5) // no fn named
      await tracedDeps.statsWritten!()
      const ev = (JSON.parse(readFileSync(join(dir, 'events.json'), 'utf8')) as { events: [number, string, number, string?][] }).events
      expect(ev.map((e) => e.slice(1))).toEqual([['in', 4, 'relayout'], ['out', 4], ['in', 5, '']])
      expect(ev[0][0]).toBeGreaterThan(performance.timeOrigin)
      expect(ev[1][0]).toBeGreaterThanOrEqual(ev[0][0])
      for (let i = 0; i < 2100; i++) traced('in', i, 'x')
      await tracedDeps.statsWritten!()
      expect((JSON.parse(readFileSync(join(dir, 'events.json'), 'utf8')) as { events: unknown[] }).events).toHaveLength(2000)
      // A file that cannot be written (here a folder) loses its counters and never fails the gate.
      const lostDeps = testHostDeps({ NODE_ENV: 'test', TERMPOLIS_TEST_TYPING_STATS: dir })
      const lost = lostDeps.typingGate!
      lost.pulse()
      await expect(lost.turn()).resolves.toBeUndefined()
      await expect(lostDeps.statsWritten!()).resolves.toBeUndefined() // the failed write settles too
      await expect(lostDeps.statsWritten!()).resolves.toBeUndefined() // nothing scheduled: it settles on the last write
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

// LOOK-B: the pane's get says whether a post-pass is still owed for the world it shows (`refinePending`, set only on a
// pane get, never stored), so the e2e that reads the map's labels can wait for the in-place regroup (ls11) instead of
// meeting it mid-read. Owed = running, queued, being loaded for its turn, or stopped by another world's open and not
// started over yet; anything else is idle at once, a failed or stopped pass included.
describe('the post-pass is still owed (refinePending on the pane get)', () => {
  /** What a pane get of `key` answers now: whether it carries refinePending, and the world it carries it on. */
  const paneGet = async (s: ReturnType<typeof setup>, key: string): Promise<{ pending: boolean; doc: WorldDoc & { refinePending?: true } }> => {
    const before = s.out.length
    await s.call('get', [key, { provisional: true }])
    const res = s.out.slice(before).find((m) => m.kind === 'result') as { ok: boolean; result: WorldDoc & { refinePending?: true } }
    expect(res.ok).toBe(true)
    return { pending: res.result.refinePending === true, doc: res.result }
  }

  it('owed, then running, then idle: pending from the save until the regroup is pushed, and the stored world never carries it', async () => {
    const s = setup()
    s.world.slices = 3
    await s.send({ kind: 'init', userDataPath: '/ud', labelling: false })
    await s.compile('k1')
    expect((await paneGet(s, 'k1')).pending).toBe(true)
    await s.g.step()
    expect((await paneGet(s, 'k1')).pending).toBe(true)
    await s.g.settle()
    expect(s.updated('k1')).toEqual([{ kind: 'updated', projectKey: 'k1' }, { kind: 'updated', projectKey: 'k1', regrouped: true }])
    const idle = await paneGet(s, 'k1')
    expect(idle.pending).toBe(false)
    expect('refinePending' in idle.doc).toBe(false)
    expect(s.store.saves.every((d) => !('refinePending' in d))).toBe(true)
    expect('refinePending' in (s.store.docs.get('k1') as object)).toBe(false)
  })

  it('a read that is not the pane\'s never carries it', async () => {
    const s = setup()
    await s.send({ kind: 'init', userDataPath: '/ud', labelling: false })
    await s.compile('k1')
    const before = s.out.length
    await s.call('get', ['k1'])
    const res = s.out.slice(before).find((m) => m.kind === 'result') as { result: object }
    expect('refinePending' in res.result).toBe(false)
    await s.g.settle()
  })

  it('no pass owed (a grouping with no building past the cap): idle at once', async () => {
    const s = setup()
    s.world.capless = true
    await s.send({ kind: 'init', userDataPath: '/ud', labelling: false })
    await s.compile('k1')
    expect((await paneGet(s, 'k1')).pending).toBe(false)
    expect(s.refineSteps).not.toHaveBeenCalled()
  })

  it('a world stored but not compiled in this host\'s lifetime has no pass to wait for: idle at once, never a hang', async () => {
    const s = setup()
    await s.send({ kind: 'init', userDataPath: '/ud', labelling: false })
    s.store.docs.set('k9', doc('k9'))
    s.store.stages.set('k9', stages('k9', 'h1', [[0, 1]], false))
    expect((await paneGet(s, 'k9')).pending).toBe(false)
    await s.g.settle()
    expect(s.refineSteps).not.toHaveBeenCalled()
  })

  it('moves equal to the first map\'s push nothing, and the world still goes idle', async () => {
    const s = setup()
    s.world.solved = s.world.first
    await s.send({ kind: 'init', userDataPath: '/ud', labelling: false })
    await s.compile('k1')
    expect((await paneGet(s, 'k1')).pending).toBe(true)
    await s.g.settle()
    expect(s.updated('k1')).toEqual([{ kind: 'updated', projectKey: 'k1' }])
    expect(s.store.stages.get('k1')?.grouping?.cap?.refined).toBe(true)
    expect((await paneGet(s, 'k1')).pending).toBe(false)
  })

  it('a pass that fails counts as idle, and is not waited for', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const s = setup()
    await s.send({ kind: 'init', userDataPath: '/ud', labelling: false })
    s.refineSteps.mockImplementationOnce(() => ({
      next: () => { throw new Error('solver broke') },
    }) as unknown as Generator<void, CapResult, unknown>)
    await s.compile('k1')
    expect((await paneGet(s, 'k1')).pending).toBe(true)
    await s.g.settle()
    expect(s.updated('k1')).toHaveLength(1)
    // Idle now, and a later open does not start the same structure again (it would fail the same way: never a loop).
    expect((await paneGet(s, 'k1')).pending).toBe(false)
    await s.g.settle()
    expect((await paneGet(s, 'k1')).pending).toBe(false)
    expect(s.refineSteps).toHaveBeenCalledTimes(1)
  })

  it('a world removed mid-pass is idle, not waited for', async () => {
    const s = setup()
    s.world.slices = 4
    await s.send({ kind: 'init', userDataPath: '/ud', labelling: false })
    await s.compile('k1')
    await s.g.step()
    await s.send({ kind: 'labelling-stopped', keys: ['k1'] })
    await s.g.settle()
    expect((await paneGet(s, 'k1')).pending).toBe(false)
  })

  it('files changed mid-pass: pending all the way through the new structure\'s own pass', async () => {
    const s = setup()
    s.world.slices = 4
    await s.send({ kind: 'init', userDataPath: '/ud', labelling: false })
    await s.compile('k1')
    await s.g.step()
    s.world.hash = 'h2'
    await s.compile('k1')
    // The stopped pass has not reached its next slice, the new one has not started: still owed.
    expect((await paneGet(s, 'k1')).pending).toBe(true)
    await s.g.step()
    expect((await paneGet(s, 'k1')).pending).toBe(true)
    await s.g.settle()
    expect(s.updated('k1').filter((m) => m.kind === 'updated' && m.regrouped === true)).toHaveLength(1)
    expect((await paneGet(s, 'k1')).pending).toBe(false)
  })

  it('a world queued behind another world\'s pass and loaded for its turn is owed until its pass ends', async () => {
    const s = setup()
    await s.send({ kind: 'init', userDataPath: '/ud', labelling: false })
    await s.compile('k1')
    await s.compile('k2')
    // k2 queues behind k1's pass (a pane get of it would open it, and stop k1's pass for it: not asked here).
    // Its stage cache is slow to read when its turn comes: the world is neither queued nor running then.
    let release: () => void = () => undefined
    const held = new Promise<void>((r) => { release = r })
    const read = s.store.read
    s.store.read = async (k) => {
      if (k === 'k2') await held
      return read(k)
    }
    // Let k1's pass finish; k2 is then loaded for its turn.
    while (s.updated('k1').length < 2) await s.g.step()
    for (let i = 0; i < 5; i++) await tick()
    expect(s.refineSteps).toHaveBeenCalledTimes(1)
    expect((await paneGet(s, 'k2')).pending).toBe(true)
    release()
    await s.g.settle()
    expect(s.updated('k2')).toEqual([{ kind: 'updated', projectKey: 'k2' }, { kind: 'updated', projectKey: 'k2', regrouped: true }])
    expect((await paneGet(s, 'k2')).pending).toBe(false)
  })

  it('re-open: a world another world\'s open stopped is owed until its own open starts it over, then idle', async () => {
    const s = setup()
    s.world.slices = 4
    await s.send({ kind: 'init', userDataPath: '/ud', labelling: false })
    await s.compile('k1')
    await s.compile('k2')
    await s.g.step()
    // k2 is opened: k1's pass stops at its next slice and is not queued again.
    await paneGet(s, 'k2')
    await s.g.settle()
    expect(s.store.stages.get('k1')?.grouping?.cap?.refined).toBe(false)
    expect((await paneGet(s, 'k2')).pending).toBe(false)
    // k1 is opened again: owed from that get on, until the pass it starts is done.
    expect((await paneGet(s, 'k1')).pending).toBe(true)
    await s.g.settle()
    expect(s.store.stages.get('k1')?.grouping?.cap?.refined).toBe(true)
    expect((await paneGet(s, 'k1')).pending).toBe(false)
  })

  it('re-open of a world whose pass was stopped and is no longer owed (already refined meanwhile): idle, never a hang', async () => {
    const s = setup()
    s.world.slices = 4
    await s.send({ kind: 'init', userDataPath: '/ud', labelling: false })
    await s.compile('k1')
    await s.compile('k2')
    await s.g.step()
    await paneGet(s, 'k2')
    await s.g.settle()
    // k1 was stopped (owed), then its stage cache was refined by other means: the next get clears it.
    const cache = s.store.stages.get('k1') as StageCache
    s.store.stages.set('k1', { ...cache, grouping: { ...(cache.grouping as NonNullable<StageCache['grouping']>), cap: { ...(cache.grouping?.cap as NonNullable<NonNullable<StageCache['grouping']>['cap']>), refined: true } } })
    expect((await paneGet(s, 'k1')).pending).toBe(true)
    await s.g.settle()
    expect((await paneGet(s, 'k1')).pending).toBe(false)
    expect(s.refineSteps).toHaveBeenCalledTimes(2)
  })
})

describe('regroupedFiles', () => {
  it('names every file of a building whose files changed or that is new, those buildings, and the new ids', () => {
    const before = doc('k1')
    const after = { ...before, buildings: [building('b1', ['src/a.ts', 'src/b.ts']), building('b9', [])] }
    // b1 changed (it took b.ts), b9 is new; b2 is gone and has nothing to label.
    expect(regroupedFiles(before, after)).toEqual({ files: ['src/a.ts', 'src/b.ts'], buildings: 2, newIds: 1 })
    expect(regroupedFiles(before, doc('k1'))).toEqual({ files: [], buildings: 0, newIds: 0 })
  })
})

describe('the post-pass yields to typing (OF-24)', () => {
  it('each slice takes the typing gate\'s turn before it runs', async () => {
    const order: string[] = []
    const s = setup({
      typingGate: { pulse: () => undefined, turn: async () => void order.push('turn'), stats: () => ({ pulses: 0, waits: 0, waitedMs: 0, workedMs: 0 }) },
    })
    const yieldSlice = s.g.yieldSlice
    s.world.slices = 3
    await s.send({ kind: 'init', userDataPath: '/ud', labelling: false })
    await s.compile('k1')
    await s.g.settle()
    expect(s.world.yields).toBe(3)
    // One turn per slice the pass ran (and the one that found it done).
    expect(order.length).toBeGreaterThanOrEqual(s.world.yields + 1)
    void yieldSlice
  })
})
