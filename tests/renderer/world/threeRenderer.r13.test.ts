// threeRenderer: the look plan A2.1 Round 13 ruling (LR13-1 to LR13-6) and Codex's Round 13 probes, each a named test.
// LR13-1: a line search's steps are bounded by work units (buildings, floors, rays), the world's measure taken once per
// pose and tier and shared. LR13-2: the pose version is derived (movePose), never bumped by hand. LR13-3: a camera moved
// where neither the rig nor the search put it is the hand's; a card closed stops the glide. LR13-4: a framing is a
// request, asked again against a new world. LR13-5: a resize never starts a search, it pauses one. LR13-6: every timer
// in an owned slot, none left after dispose.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { GCProfiler } from 'node:v8'
import { getHeapStatistics as r13memHeap } from 'node:v8'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { createThreeRenderer, type ThreeRenderer } from '../../../src/renderer/src/world/engine/threeRenderer'
import { BUFFER_SETTLE_MS, LOOK_UNITS } from '../../../src/renderer/src/world/engine/bufferFit'
import type { SceneModel } from '../../../src/renderer/src/world/engine/sceneModel'
import {
  bldg, boxCanvas, cameraOf, conduit, DEFAULT_OPTS, district, floorsOf, measureHook, resizeHost, sceneOf, searchesBegun, smallText, withData, withHarness, worldOf,
} from './threeHarness'

vi.mock('three', async (orig) => ({ ...(await orig<typeof import('three')>()), WebGLRenderer: (await import('./threeHarness')).FakeWebGLRenderer }))
vi.mock('three/examples/jsm/postprocessing/EffectComposer.js', async () => ({ EffectComposer: (await import('./threeHarness')).FakeEffectComposer }))
vi.mock('three/examples/jsm/postprocessing/RenderPass.js', async () => ({ RenderPass: (await import('./threeHarness')).FakeRenderPass }))
vi.mock('three/examples/jsm/postprocessing/UnrealBloomPass.js', async () => ({ UnrealBloomPass: (await import('./threeHarness')).FakeUnrealBloomPass }))
vi.mock('three/examples/jsm/postprocessing/OutputPass.js', async () => ({ OutputPass: (await import('./threeHarness')).FakeOutputPass }))

const h = withHarness()

// R13MEM (R13WORKER demo arm F, test-only, side branch, never merges). After each test: the heap, its limit, and the
// calls still recorded by every performance.now spy this file's tests made (vitest keeps every spy it ever made).
type R13MemSpy = { mock: { calls: unknown[] } }
const r13memSpies = new Set<R13MemSpy>()
const r13memCalls = (): number => { let n = 0; for (const s of r13memSpies) n += s.mock.calls.length; return n }
const r13memMb = (b: number): number => Math.round(b / 1048576 * 10) / 10
let r13memI = 0
const r13memNote = (): void => { if (vi.isMockFunction(performance.now)) r13memSpies.add(performance.now as unknown as R13MemSpy) }
beforeEach(r13memNote)
afterEach((ctx) => {
  r13memNote()
  const nowCalls = r13memCalls()
  const mem = process.memoryUsage()
  const heap = r13memHeap()
  vi.clearAllMocks() // arm F: the fix, every registered mock's recorded calls dropped
  console.log(`R13MEM ${JSON.stringify({
    arm: 'F', i: r13memI++, test: ctx.task.name.slice(0, 70), heapUsed: r13memMb(mem.heapUsed), limit: r13memMb(heap.heap_size_limit),
    total: r13memMb(heap.total_heap_size), rss: r13memMb(mem.rss), maxRss: Math.round(process.resourceUsage().maxRSS / 1024),
    nowCalls, nowCallsAfter: r13memCalls(), spies: r13memSpies.size,
  })}`)
})
type Opts = typeof DEFAULT_OPTS
type Cam = ReturnType<ThreeRenderer['getCamera']>

/** Codex's world: a line 80 long from p to q, centred on `x`. */
const model = (x = 0): SceneModel => ({
  districts: [district('d1', [x, 0, 0], 70)],
  buildings: [bldg('p', [x - 40, 0, 0]), bldg('q', [x + 40, 0, 0])],
  conduits: [conduit('e', [x - 40, 0, 0], [x + 40, 0, 0])],
  orbs: [],
})

/**
 * Codex's set-up: the line selected, the camera across it, the host's ResizeObserver called by hand (`resize(w)`: the
 * host that wide), the framing's own task and its slices given `lookShotMs` and `lookSliceMs`.
 */
function setup(lookShotMs = 0, lookSliceMs = 0, over: Partial<Opts> = {}): { r: ThreeRenderer; resize: (w: number) => void } {
  let observed: (() => void) | undefined
  vi.stubGlobal('ResizeObserver', class {
    constructor(cb: () => void) { observed = cb }
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  })
  const r = createThreeRenderer(h.host, { ...DEFAULT_OPTS, lookShotMs, lookSliceMs, ...over })
  boxCanvas(r.canvas, 800, 600)
  r.draw(model(), smallText(), false)
  r.setSelected('e')
  h.frames.step()
  void r.flyTo({ pos: [0, 40, 120], target: [0, 0, 0] }, true)
  h.frames.step()
  return {
    r,
    resize: (w) => {
      resizeHost(h.host, w, 600)
      boxCanvas(r.canvas, w, 600)
      observed?.()
    },
  }
}

/** `n` frames, each with the task it queued (a slice runs in a 0 ms timer its frame set; timers faked). */
function cycle(n = 1): void {
  for (let i = 0; i < n; i++) {
    h.frames.step()
    vi.advanceTimersByTime(1)
  }
}

const fakeTimers = (): void => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) }

/**
 * Frames, and the tasks they queue, until two frames in a row leave no timer (no slice, no settle: the search ended; the
 * frame loop itself may go on), or `most` frames.
 */
function settleAll(most = 3000): void {
  let idle = 0
  for (let i = 0; i < most && idle < 2; i++) {
    h.frames.step()
    idle = vi.getTimerCount() === 0 ? idle + 1 : 0
    vi.advanceTimersByTime(1)
  }
}

/** The 1002-building fixture: p and q with line e, and 1000 towers of `floors` floors off to the side (Codex's taskCost). */
const big = (floors: number): SceneModel => ({
  districts: [district('d1', [0, 0, 0], 650)],
  buildings: [
    bldg('p', [-40, 0, 0]), bldg('q', [40, 0, 0]),
    ...Array.from({ length: 1000 }, (_, i) => bldg('x' + i, [350 + (i % 40) * 15, 0, -150 + Math.floor(i / 40) * 15], { floors, height: floors * 5 })),
  ],
  conduits: [conduit('e', [-40, 0, 0], [40, 0, 0])],
  orbs: [],
})

/** Every probe ray cast as usual but reported a miss: no end ever shows, so a search tries every look it has (undone by the result). */
function allMiss(): () => void {
  const cast = THREE.Raycaster.prototype.intersectObjects
  const spy = vi.spyOn(THREE.Raycaster.prototype, 'intersectObjects').mockImplementation(function (this: THREE.Raycaster, ...a: Parameters<typeof cast>) {
    cast.apply(this, a)
    return []
  } as typeof cast)
  return () => spy.mockRestore()
}

/** A renderer over the 1002-building world with `floors` floors, the line selected under a short card. */
function bigWorld(floors: number, over: Partial<Opts>): ThreeRenderer {
  const r = createThreeRenderer(h.host, { ...DEFAULT_OPTS, ...over })
  boxCanvas(r.canvas, 800, 600)
  r.draw(big(floors), smallText(), false)
  h.frames.step()
  void r.flyTo({ pos: [0, 40, 120], target: [0, 0, 0] }, true)
  r.setCardReserve(380, 100)
  r.setSelected('e')
  h.frames.step()
  return r
}

/**
 * R13CPU instrumentation (test-only, never a gate; branch wip/r13cpu-instr, never merged): one timed task of the framing
 * taken apart. i: the task's index (0 = the framing's own task, then each slice). cpu: the thread's CPU time in the task
 * (the reading the bar is on). wall: its wall time. gc: main-thread GC pause time inside it (v8.GCProfiler, ms) and gcs
 * the number of GCs. units: the work units its steps spent (lookStep), steps how many. stepCpu, stepWall: the most CPU
 * and wall time any one step took (the first counted from the task's start). pre: CPU before the first step ended.
 * post: CPU after the last step ended. ics: the process's involuntary context switches during the task.
 */
type TaskCost = { i: number; cpu: number; wall: number; gc: number; gcs: number; units: number; steps: number; stepCpu: number; stepWall: number; pre: number; post: number; ics: number }

/**
 * The framing in the 1002-building all-miss world at `floors` floors, each task timed on the thread's CPU clock: the
 * harness's performance.now is moved on by the thread's own CPU time inside the task, so the search's deadline reads
 * that clock too. Only the framing's task and each slice's task are timed (the frames between are not).
 */
function framingCost(floors: number): TaskCost[] {
  let cur: TaskCost | null = null
  let cpuAt = (): number => 0
  let wallAt = (): number => 0
  let lastCpu = 0
  let lastWall = 0
  const r = bigWorld(floors, { lookStep: (u) => {
    if (!cur) return
    const c = cpuAt()
    const w = wallAt()
    if (cur.steps === 0) cur.pre = c
    cur.units += u
    cur.steps++
    cur.stepCpu = Math.max(cur.stepCpu, c - lastCpu)
    cur.stepWall = Math.max(cur.stepWall, w - lastWall)
    lastCpu = c
    lastWall = w
  } })
  fakeTimers()
  const hit = allMiss()
  const clock = vi.mocked(performance.now)
  const fake = clock.getMockImplementation() as () => number
  const tasks: TaskCost[] = []
  const timed = (fn: () => void): void => {
    const t: TaskCost = { i: tasks.length, cpu: 0, wall: 0, gc: 0, gcs: 0, units: 0, steps: 0, stepCpu: 0, stepWall: 0, pre: 0, post: 0, ics: 0 }
    const ics = process.resourceUsage().involuntaryContextSwitches
    const gc = new GCProfiler() // one a task: a stopped profiler does not start again
    gc.start()
    const start = process.threadCpuUsage()
    const wall0 = process.hrtime.bigint()
    const since = (): number => {
      const { user, system } = process.threadCpuUsage(start)
      return (user + system) / 1000
    }
    cpuAt = since
    wallAt = () => Number(process.hrtime.bigint() - wall0) / 1e6
    lastCpu = 0
    lastWall = 0
    cur = t
    clock.mockImplementation(() => fake() + since())
    try {
      fn()
      t.cpu = since()
      t.wall = wallAt()
    } finally {
      clock.mockImplementation(fake)
      cur = null
      const stats = gc.stop()?.statistics ?? []
      t.gc = stats.reduce((a, g) => a + g.cost, 0) / 1000
      t.gcs = stats.length
      t.ics = process.resourceUsage().involuntaryContextSwitches - ics
    }
    t.post = t.steps ? t.cpu - lastCpu : 0
    tasks.push(t)
  }
  try {
    timed(() => { void r.frame(['e'], true) })
    for (let i = 0; i < 400; i++) {
      h.frames.step()
      if (!vi.getTimerCount()) break
      timed(() => vi.advanceTimersByTime(1))
    }
    return tasks
  } finally {
    hit()
    r.dispose()
    vi.useRealTimers()
  }
}

/** A task over this much CPU is logged whole (the R13CPU stop rule counts them). */
const R13CPU_OVER_MS = 30

/**
 * Logs a framing's tasks: for the gate, the reading the bar is on (the same line as before); then one "R13CPU" line with the most
 * costly task, the first task and every task over R13CPU_OVER_MS taken apart.
 */
function logCost(what: string, floors: number, tasks: TaskCost[]): void {
  const round = (t: TaskCost): Record<string, number> => Object.fromEntries(Object.entries(t).map(([k, v]) => [k, +v.toFixed(3)]))
  const most = tasks.reduce((a, t) => (t.cpu > a.cpu ? t : a), tasks[0])
  if (what === 'gate') console.info('Round 13 task thread CPU', { floors, most: Math.max(...tasks.map((t) => t.cpu)), tasks: tasks.length })
  console.info('R13CPU ' + JSON.stringify({ what, floors, os: process.platform, tasks: tasks.length, most: round(most), first: round(tasks[0]), unitsMost: Math.max(...tasks.map((t) => t.units)), gcMost: Math.max(...tasks.map((t) => t.gc)), over: tasks.filter((t) => t.cpu > R13CPU_OVER_MS).map(round) }))
}

describe('Round 13, LR13-1: a search step does a bounded number of work units', () => {
  // Deterministic: the units each step of the search spent (lookStep), on the 1002-building fixture whose rays all miss
  // (the search tries every look), at 6 and 30 floors a building, the framing searched a step a slice from its start.
  it.each([6, 30])('1002 buildings with %i floors: no step of the search, the world measure and the pick bounds included, spends more than LOOK_UNITS', (floors) => {
    const steps: number[] = []
    const ms: number[] = []
    let last = 0
    // The search runs whole in the frame (no deadline), its steps counted as they end; a step's units do not depend on
    // where the slices fall. The time between two steps' ends is logged (a diagnostic of the runner, never a gate).
    const r = bigWorld(floors, { lookShotMs: Infinity, lookSliceMs: Infinity, lookStep: (u) => {
      const now = Number(process.hrtime.bigint()) / 1e6
      steps.push(u)
      if (steps.length > 1) ms.push(now - last)
      last = Number(process.hrtime.bigint()) / 1e6
    } })
    fakeTimers()
    const hit = allMiss()
    try {
      last = Number(process.hrtime.bigint()) / 1e6
      void r.frame(['e'], true)
      settleAll(4000)
      expect(vi.getTimerCount()).toBe(0) // the search ended
      expect(steps.length).toBeGreaterThan(50)
      expect(steps.reduce((a, u) => Math.max(a, u), 0)).toBeLessThanOrEqual(LOOK_UNITS)
      // The measure's own pieces were spread too: its units, near the cap, over several steps.
      expect(steps.filter((u) => u > LOOK_UNITS / 4).length).toBeGreaterThan(1)
      const sorted = [...ms].sort((a, b) => b - a)
      console.info('Round 13 step wall ms', { floors, steps: steps.length, most: +sorted[0].toFixed(2), p99: +sorted[Math.floor(sorted.length / 100)].toFixed(2), full: +Math.max(0, ...ms.filter((_, i) => steps[i + 1] > LOOK_UNITS * 0.9)).toFixed(2) })
    } finally {
      hit()
      r.dispose()
      vi.useRealTimers()
    }
  }, 240_000)

  it('a cap of a single unit spreads every piece over steps of its own and lands exactly where the search in one go does', () => {
    const land = (over: Partial<Opts>): { camera: Cam; most: number; steps: number } => {
      const steps: number[] = []
      const { r } = setup(0, 0, { ...over, lookStep: (u) => { steps.push(u) } })
      fakeTimers()
      try {
        r.setCardReserve(380, 100)
        r.stopChanges() // a new pose: the world measured again
        void r.frame(['e'], false)
        settleAll()
        h.frames.run(400) // the glide to the look it landed on, to its end
        return { camera: r.getCamera(), most: Math.max(0, ...steps), steps: steps.length }
      } finally {
        r.dispose()
        vi.useRealTimers()
      }
    }
    const whole = land({ lookShotMs: Infinity, lookSliceMs: Infinity })
    const one = land({ lookUnits: 1 })
    expect(one.camera).toEqual(whole.camera)
    expect(one.steps).toBeGreaterThan(whole.steps)
    // A step over the cap only when its first piece alone is bigger than it (a step always does one piece).
    expect(one.most).toBeGreaterThan(1)
  })

  it('Codex R13 High (taskCost.test.ts:23): a framing in the 1002-building all-miss world at 6 and 30 floors takes under 50 ms of thread CPU in any task', () => {
    // A real thread-CPU measurement: the harness's clock moved on by the thread's own CPU time inside each task.
    // Windows: coarse: catches regressions over about 47 ms, cannot resolve 16 vs 31. Its thread clock (GetThreadTimes)
    // counts in ticks of about 15.6 ms, so every reading there is 31 or 32 and the bar can only fail above 3 ticks; the
    // fine-grained evidence for the bar comes from ubuntu and macOS.
    for (const floors of [6, 30]) {
      const tasks = framingCost(floors)
      logCost('gate', floors, tasks)
      expect(Math.max(...tasks.map((t) => t.cpu)), `${floors} floors`).toBeLessThan(50)
    }
  }, 240_000)

  it('R13CPU diagnostic, never a gate: the same framing twice more at each floor count, every task taken apart and logged', () => {
    // Test-only instrumentation (wip/r13cpu-instr): more framings a run, warm, so a rare slow task is caught taken apart.
    for (let n = 1; n <= 2; n++) {
      for (const floors of [6, 30]) logCost(`repeat ${n}`, floors, framingCost(floors))
    }
  }, 600_000)
})

describe('Round 13, LR13-2: the pose version is derived', () => {
  it('static: every write to pick geometry is a movePose call, or in a helper only movePose calls reach', () => {
    const raw = readFileSync(join(__dirname, '../../../src/renderer/src/world/engine/threeRenderer.ts'), 'utf8')
    // Comments out (block and line), so a name in prose is not a call.
    const src = raw.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' ')).replace(/(^|[^:'"`\\])\/\/[^\n]*/g, (c, pre: string) => pre + ' '.repeat(c.length - pre.length))
    const close = (from: number, open: string, shut: string): number => {
      let depth = 0
      for (let i = from; i < src.length; i++) {
        if (src[i] === open) depth++
        else if (src[i] === shut && --depth === 0) return i
      }
      throw new Error(`unclosed ${open} at ${from}`)
    }
    const spans: Array<[number, number, string]> = []
    const def = src.indexOf('function movePose(')
    expect(def).toBeGreaterThan(0)
    for (const m of src.matchAll(/\bmovePose\(/g)) {
      if (m.index === def + 'function '.length) continue
      const at = m.index + 'movePose'.length
      spans.push([at, close(at, '(', ')'), 'movePose'])
    }
    expect(spans.length).toBeGreaterThan(10)
    // The helpers that write the pose, each reached only from a movePose call or another of them.
    const helpers = ['clearWorld', 'drawWorld', 'tierWorld', 'easeFloors', 'buildBuilding', 'buildOrb', 'buildConduit']
    for (const name of helpers) {
      const at = src.indexOf(`function ${name}(`)
      expect(at, name).toBeGreaterThan(0)
      spans.push([at, close(src.indexOf('{', src.indexOf(')', at)), '{', '}'), name])
    }
    const inside = (i: number, but?: string): string | null => spans.find(([a, b, n]) => n !== but && i >= a && i <= b)?.[2] ?? null
    for (const name of helpers) {
      for (const m of src.matchAll(new RegExp(`\\b${name}\\b`, 'g'))) {
        if (src.slice(m.index - 'function '.length, m.index) === 'function ') continue
        expect(inside(m.index, name), `${name} used at ${raw.slice(0, m.index).split('\n').length} outside movePose`).not.toBeNull()
      }
    }
    // The writes: the version itself, the edit rise's state, an open building, the pick list, a line's shapes, the tier,
    // an open or closing building's floors.
    const writes = [/poseVersion\s*(\+\+|\+=|=(?!=))/g, /\bchanges\.(tick|start|stop|keep)\(/g, /\.exploded\s*=(?!=)/g, /\bpickables\s*=(?!=)/g,
      /\bpickables\.(push|splice|pop|shift|unshift)\(/g, /\.geometry\s*=(?!=)/g, /\bappliedTier\s*=(?!=)/g, /\bfl\.(position|rotation)\.y\s*=(?!=)/g]
    let seen = 0
    for (const w of writes) {
      for (const m of src.matchAll(w)) {
        const line = raw.slice(0, m.index).split('\n').length
        if (m[0].startsWith('poseVersion')) {
          // Only movePose counts it (its declaration, `let poseVersion = 0`, aside).
          if (/let\s+$/.test(src.slice(m.index - 8, m.index))) continue
          expect(m.index > def && m.index < close(src.indexOf('{', def), '{', '}'), `poseVersion written at ${line} outside movePose`).toBe(true)
        } else {
          expect(inside(m.index), `${m[0]} at ${line} outside movePose`).not.toBeNull()
        }
        seen++
      }
    }
    expect(seen).toBeGreaterThan(15)
  })

  it("static: no step of a search calls host code but the test hooks, so a click's pick (drain) is never reached inside one (Round 15)", () => {
    const raw = readFileSync(join(__dirname, '../../../src/renderer/src/world/engine/threeRenderer.ts'), 'utf8').replace(/\r\n/g, '\n') // a Windows checkout's CRLF (autocrlf): the patterns below read '\n'
    const src = raw.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' ')).replace(/(^|[^:'"`\\])\/\/[^\n]*/g, (c, pre: string) => pre + ' '.repeat(c.length - pre.length))
    const close = (from: number, open: string, shut: string): number => {
      let depth = 0
      for (let i = from; i < src.length; i++) {
        if (src[i] === open) depth++
        else if (src[i] === shut && --depth === 0) return i
      }
      throw new Error(`unclosed ${open} at ${from}`)
    }
    const hooks: string[] = []
    let bodies = 0
    for (const m of src.matchAll(/function\*\s*(\w+)\s*(<[^>(]*>)?\(/g)) {
      const params = close(m.index + m[0].length - 1, '(', ')')
      const open = src.indexOf(' {\n', params) + 1
      const body = src.slice(open, close(open, '{', '}') + 1)
      const line = raw.slice(0, m.index).split('\n').length
      bodies++
      for (const o of body.matchAll(/\bopts\.(\w+)/g)) hooks.push(o[1])
      // Nothing a host can answer with a pick: no event dispatched, no focus moved, no rig call (its callbacks are the
      // host's), no pick, ray hit or drain of its own.
      expect(body.match(/\b(dispatchEvent|focus|blur|click|pick|rayHit|drain)\(|\b(document|window|host|rig)\./g), `${m[1]} at ${line}`).toBeNull()
    }
    expect(bodies).toBeGreaterThan(15)
    expect([...new Set(hooks)].sort()).toEqual(['lookMeasure', 'lookSearch'])
  })

  it("static: no product code reads the rest signal (motionState's framedAt and restHeld): it is the tests' window on the renderer, written only where motionState gives it (Round 15, the lead's ruling)", () => {
    const root = join(__dirname, '../../../src')
    const files: string[] = []
    const walk = (dir: string): void => {
      for (const d of readdirSync(dir, { withFileTypes: true })) {
        if (d.isDirectory()) walk(join(dir, d.name))
        else if (/\.(ts|tsx|js|jsx|mts|cts)$/.test(d.name)) files.push(join(dir, d.name))
      }
    }
    walk(root)
    // The only places either name may stand, comments aside: the type's fields, motionState's own two lines and the
    // function it calls, and the 2D viewer's still view (noVisual). The rest's raw record (motionState's restAt, the
    // A2.1 ruling's start-site test reads it) is held the same way outside the renderer, whose own state it is: on
    // noVisual's line only.
    const allowed: Record<string, string[]> = {
      'renderer/src/world/engine/threeRenderer.ts': ['framedAt: number | null', 'restHeld: RestHeld | null', 'framedAt: framingQuiet() ? restAt : null,', 'restHeld: restHeld(),', 'function restHeld(): RestHeld | null {'],
      'renderer/src/world/engine/createWorldViewer.ts': ['lineLabels: 0, framedAt: 0, restHeld: null, restAt: 0,'],
    }
    const found: Record<string, string[]> = {}
    for (const f of files) {
      const raw = readFileSync(f, 'utf8').replace(/\r\n/g, '\n') // a Windows checkout's CRLF (autocrlf)
      const src = raw.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' ')).replace(/(^|[^:'"`\\])\/\/[^\n]*/g, (c, pre: string) => pre + ' '.repeat(c.length - pre.length))
      const rel = f.slice(root.length + 1).split('\\').join('/')
      src.split('\n').forEach((line, i) => {
        const names = rel.endsWith('threeRenderer.ts') ? /\b(framedAt|restHeld)\b/ : /\b(framedAt|restHeld|restAt)\b/
        if (!names.test(line)) return
        // (noVisual's one long line: the three names there, each once, and nowhere else on it)
        const once = (line.match(new RegExp(names.source, 'g')) ?? []).length === 3
        const ok = (allowed[rel] ?? []).some((a) => (rel.endsWith('createWorldViewer.ts') ? line.includes(a) && once : line.trim() === a))
        expect(ok, `${rel}:${i + 1} reads the rest signal: ${line.trim()}`).toBe(true)
        ;(found[rel] ??= []).push(line.trim())
      })
    }
    expect(found['renderer/src/world/engine/threeRenderer.ts']).toHaveLength(5)
    expect(found['renderer/src/world/engine/createWorldViewer.ts']).toHaveLength(1)
    expect(Object.keys(found).sort()).toEqual(Object.keys(allowed).sort())
    expect(files.length).toBeGreaterThan(100)
  })

  it('Codex R13 Medium (a21r13.test.ts:120): floors easing below EASED still change the pose, so the next slice measures the world again', () => {
    fakeTimers()
    const { r } = setup()
    try {
      r.setExploded('p')
      const scene = sceneOf()
      const fls = floorsOf(worldOf(scene), 'p')
      const floor = fls[fls.length - 1].parent as THREE.Object3D
      h.frames.run(150)
      const goal = floor.userData.explodedY as number
      expect(Math.abs(goal - floor.position.y)).toBeLessThan(0.001) // within EASED of its rest
      expect(floor.position.y).not.toBe(goal) // and still easing
      const positions: number[] = []
      let inSlice = false
      measureHook.run = () => { if (inSlice) positions.push(floor.position.y) }
      void r.frame(['e'], true)
      h.frames.step()
      inSlice = true
      vi.advanceTimersByTime(1)
      inSlice = false
      const at = floor.position.y
      h.frames.step()
      expect(floor.position.y).not.toBe(at)
      inSlice = true
      vi.advanceTimersByTime(1)
      inSlice = false
      expect(positions).toHaveLength(2) // measured again for the floor's new place
      expect(positions[1]).not.toBe(positions[0])
    } finally {
      measureHook.run = null
      r.dispose()
      vi.useRealTimers()
    }
  })

  it("an open building drawn again rises from its base while nothing else moves, the fog already as thick as an open building's: the frames run until its floors are within EASED of their rest, and only then sleep", () => {
    const r = createThreeRenderer(h.host, { ...DEFAULT_OPTS, reducedMotion: true })
    const run = (): number => {
      let n = 0
      for (; n < 2000 && h.frames.pending() > 0; n++) h.frames.step()
      return n
    }
    const top = (): THREE.Object3D => {
      const fls = floorsOf(worldOf(sceneOf()), 'p')
      return fls[fls.length - 1].parent as THREE.Object3D
    }
    try {
      boxCanvas(r.canvas, 800, 600)
      const city: SceneModel = { districts: [district('d', [0, 0, 0], 20)], buildings: [bldg('p', [-4, 0, 0]), bldg('q', [6, 0, 4])], conduits: [], orbs: [] }
      r.draw(city, smallText(), false)
      run()
      r.setExploded('p')
      run()
      const goal = top().userData.explodedY as number
      expect(Math.abs(goal - top().position.y)).toBeLessThan(0.001)
      r.draw(city, smallText(), false) // kept open: its new floors start at their base
      expect(top().position.y).toBeLessThan(goal - 5)
      expect(run()).toBeGreaterThan(40)
      expect(h.frames.pending()).toBe(0) // asleep
      expect(Math.abs(goal - top().position.y)).toBeLessThan(0.001) // only once the floor was within EASED of its rest
    } finally {
      r.dispose()
    }
  })
  it("Codex R13 Medium (a21r13.test.ts:168): a held look's check after a tier swap measures the lines' clearance balls on the shapes now drawn, never the last tier's", () => {
    fakeTimers()
    const { r } = setup(Infinity, Infinity)
    const city = model()
    city.conduits.push(conduit('other', [-40, 0, -90], [40, 0, -90], { ctrl: [0, 100, -90] }))
    r.draw(city, smallText(), false)
    r.setSelected('e')
    void r.flyTo({ pos: [0, 300, 900], target: [0, 0, 0] }, true)
    h.frames.step()
    const oldBounds = new Set<THREE.Sphere>()
    const sphere = THREE.Sphere.prototype.setFromPoints
    const capture = vi.spyOn(THREE.Sphere.prototype, 'setFromPoints').mockImplementation(function (this: THREE.Sphere, points) {
      if (points.length === 49) oldBounds.add(this)
      return sphere.call(this, points)
    })
    let reused = false
    let check = false
    const distance = THREE.Sphere.prototype.distanceToPoint
    vi.spyOn(THREE.Sphere.prototype, 'distanceToPoint').mockImplementation(function (this: THREE.Sphere, eye) {
      if (check && oldBounds.has(this)) reused = true
      return distance.call(this, eye)
    })
    try {
      void r.frame(['e'], false)
      expect(oldBounds.size).toBe(2)
      capture.mockRestore()
      const line = withData(sceneOf(), 'edgeId').find((o) => o.userData.edgeId === 'other') as THREE.Mesh
      const near = line.geometry
      r.setSelected(null)
      expect(line.geometry).not.toBe(near)
      check = true
      r.setCardReserve(380, 100)
      expect(reused).toBe(false)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })
})

describe('Round 13, LR13-3: the camera owner is read from the camera', () => {
  it.each([1, 0.75])('Codex R13 Medium (a21r13.test.ts:206): a real wheel zoom below the controls\' change threshold takes the camera at DPR %s', (dpr) => {
    fakeTimers()
    vi.stubGlobal('devicePixelRatio', dpr)
    const { r } = setup()
    try {
      void r.frame(['e'], true)
      const before = r.getCamera()
      r.canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: -0.001, bubbles: true, cancelable: true }))
      const afterZoom = r.getCamera()
      expect(Math.abs(afterZoom.pos[2] - before.pos[2])).toBeGreaterThan(1e-6)
      expect(Math.abs(afterZoom.pos[2] - before.pos[2])).toBeLessThan(0.001)
      cycle(250)
      expect(r.getCamera().pos[2]).toBeCloseTo(afterZoom.pos[2], 8) // the search ended with the hand's camera: no glide over it
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it('Codex R13 Medium (a21r13.test.ts:85): a card closed during a provisional glide stops it where it is', () => {
    fakeTimers()
    const { r } = setup()
    try {
      r.setCardReserve(380, 100)
      void r.frame(['e'], true)
      cycle(8)
      r.setCardReserve(0, 0)
      const before = r.getCamera()
      cycle(120)
      expect(r.getCamera()).toEqual(before)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })
})

describe('Round 13, LR13-4: a framing is a request until it is fulfilled or superseded', () => {
  it('Codex R13 Medium (a21r13.test.ts:73): a world drawn during an unfinished framing asks for it again there: the camera lands on the line where it now stands', () => {
    fakeTimers()
    const { r } = setup()
    try {
      void r.frame(['e'], true)
      cycle(1)
      r.draw(model(300), smallText(), false)
      cycle(500)
      expect(r.getCamera().target[0]).toBeCloseTo(300, 1)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it('a world drawn after the search found its look but before the glide to it lands asks for it again there: the camera lands on the line where it now stands', () => {
    fakeTimers()
    const { r } = setup()
    try {
      void r.frame(['e'], true)
      settleAll() // the search ended: nothing queued
      expect(vi.getTimerCount()).toBe(0)
      const at = r.getCamera()
      h.frames.step()
      expect(r.getCamera().pos).not.toEqual(at.pos) // the glide still under way
      r.draw(model(300), smallText(), false)
      cycle(500)
      expect(r.getCamera().target[0]).toBeCloseTo(300, 1)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it.each(['world swap', 'explode relayout'])('Codex R13 probe (a21r13.test.ts:155, adapted): %s during an unfinished framing never steps the old search: every ray after it is cast by a search begun after it, on the world as it now stands', (change) => {
    // The probe asserted no ray at all: under LR13-4 the request is asked again, so its new search casts rays. What must
    // hold is the old generation's end: every ray cast after the change belongs to a search begun after it, at objects in
    // the scene now drawn. The control run (no change) casts rays, so the probe sees them.
    const run = (act: boolean): { rays: number; stale: number; begun: number } => {
      fakeTimers()
      const { r } = setup()
      let spy: { mockRestore(): void } | null = null
      try {
        let on = false
        let rays = 0
        let stale = 0
        let begun = 0
        const cast = THREE.Raycaster.prototype.intersectObjects
        spy = vi.spyOn(THREE.Raycaster.prototype, 'intersectObjects').mockImplementation(function (this: THREE.Raycaster, ...a: Parameters<typeof cast>) {
          if (on) {
            rays++
            if (begun === 0) stale++
            const scene = sceneOf()
            for (const o of a[0]) {
              let q: THREE.Object3D | null = o
              while (q && q !== scene) q = q.parent
              if (!q) stale++
            }
          }
          return cast.apply(this, a)
        } as typeof cast)
        void r.frame(['e'], true)
        cycle()
        searchesBegun()
        on = true
        if (act && change === 'world swap') r.draw(model(300), smallText(), false)
        else if (act) r.setExploded('p')
        begun = searchesBegun()
        const tick = (): void => { begun += searchesBegun() }
        // An open tower's floors move each frame until they rest (a new pose each: the search starts over, LR13-2), so
        // the frames run past that.
        for (let i = 0; i < 400; i++) {
          tick()
          cycle()
        }
        tick()
        return { rays, stale, begun }
      } finally {
        spy?.mockRestore()
        r.dispose()
        vi.useRealTimers()
      }
    }
    const control = run(false)
    expect(control.rays).toBeGreaterThan(0)
    const changed = run(true)
    expect(changed.begun).toBeGreaterThan(0)
    expect(changed.rays).toBeGreaterThan(0)
    expect(changed.stale).toBe(0)
  })

  it('a framing whose line is gone from the new world ends cleanly where the camera is: nothing searched, no glide, a panel change after it moves nothing', () => {
    fakeTimers()
    const { r } = setup()
    try {
      void r.frame(['e'], true)
      cycle(1)
      searchesBegun()
      r.draw({ ...model(), conduits: [] }, smallText(), false)
      const here = r.getCamera()
      cycle(200)
      expect(searchesBegun()).toBe(0)
      expect(r.getCamera()).toEqual(here)
      r.setCardReserve(380, 300)
      cycle(200)
      expect(r.getCamera()).toEqual(here)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it('an explode during an unfinished framing asks for it again on the new layout; a landed framing is fulfilled: an explode after it searches only at the next check', () => {
    fakeTimers()
    const { r } = setup()
    try {
      void r.frame(['e'], true)
      cycle(1)
      searchesBegun()
      r.setExploded('p')
      cycle(1)
      // Asked again at once on the new layout (its first step in the next slice; with no shot time, lookShotMs 0).
      expect(searchesBegun()).toBeGreaterThan(0)
      settleAll() // the search, begun again at each pose the opening tower's floors take, lands once they rest
      expect(vi.getTimerCount()).toBe(0)
      // The glide to the look it found, to its end: a framing whose flight is still under way is open (framingOpen), and a
      // relayout during it asks for the shot again (as a world drawn during it does).
      h.frames.run(400)
      searchesBegun()
      r.setExploded(null)
      cycle(5)
      expect(searchesBegun()).toBe(0) // fulfilled: nothing asked, nothing queued
      expect(vi.getTimerCount()).toBe(0)
      r.setCardReserve(380, 200) // the next check: no look kept on this layout, so it searches
      settleAll()
      // Begun, and begun again at each pose the closing tower's floors take on their way down (LR13-2).
      expect(searchesBegun()).toBeGreaterThan(0)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })
})

describe('Round 13, LR13-5: a resize never starts a search', () => {
  it('Codex R13 Medium (a21r13.test.ts:99): a drag before the first look is kept spends no shot budget per observer call', () => {
    fakeTimers()
    const { r, resize } = setup(16)
    try {
      let measured = 0
      measureHook.run = () => {
        measured++
        h.frames.advance(17)
      }
      void r.frame(['e'], true)
      expect(measured).toBe(1)
      const costs = [790, 780, 770].map((w) => {
        const t = performance.now()
        resize(w)
        return performance.now() - t
      })
      expect(costs).toEqual([0, 0, 0])
      expect(measured).toBe(1)
    } finally {
      measureHook.run = null
      r.dispose()
      vi.useRealTimers()
    }
  })

  it("a search paused by a resize goes on at the settle: as it was at a size back where it began, begun again at another size (Round 14), from a fresh measure when the world's pose changed meanwhile", () => {
    const run = (how: 'back' | 'resized' | 'moved'): { begun: number; measured: number } => {
      fakeTimers()
      const { r, resize } = setup()
      try {
        void r.frame(['e'], true)
        cycle(2) // under way
        searchesBegun()
        let measured = 0
        measureHook.run = () => { measured++ }
        resize(780)
        cycle(5) // paused while the size has yet to hold
        expect(searchesBegun()).toBe(0)
        expect(measured).toBe(0)
        if (how === 'back') resize(800) // the size it began at, before the settle
        if (how === 'moved') r.stopChanges() // a new pose (nothing moved: the version counts it all the same)
        vi.advanceTimersByTime(BUFFER_SETTLE_MS + 1)
        vi.advanceTimersByTime(BUFFER_SETTLE_MS + 1)
        settleAll()
        return { begun: searchesBegun(), measured }
      } finally {
        measureHook.run = null
        r.dispose()
        vi.useRealTimers()
      }
    }
    expect(run('back')).toEqual({ begun: 0, measured: 0 })
    expect(run('resized')).toEqual({ begun: 1, measured: 0 })
    expect(run('moved')).toEqual({ begun: 1, measured: 1 })
  })
})

describe('Round 13, LR13-5: a search waits for the size to hold, and goes on once it has', () => {
  it('a new framing asked for during a drag searches nothing until the size holds, then lands on the line', () => {
    fakeTimers()
    let steps = 0
    const { r, resize } = setup(0, 0, { lookStep: () => { steps++ } })
    try {
      resize(700) // a divider dragged: the settle pending
      void r.frame(['e'], true)
      const n = steps
      cycle(5)
      expect(steps).toBe(n) // its slices wait for the settle
      settleAll()
      expect(steps).toBeGreaterThan(n)
      expect(vi.getTimerCount()).toBe(0)
      expect(r.getCamera().target[0]).toBeCloseTo(0, 1)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it('a search paused by a drag queues nothing of its own while the size has yet to hold: only the settle', () => {
    fakeTimers()
    const { r, resize } = setup()
    try {
      void r.frame(['e'], true)
      h.frames.step() // the slice's task queued
      for (const w of [760, 720, 680]) {
        resize(w)
        h.frames.step()
        expect(vi.getTimerCount()).toBe(1) // the settle, nothing else
      }
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it('a pane hidden and shown again in one task while a slice is queued: the search goes on only after a frame at the new size', () => {
    fakeTimers()
    let steps = 0
    const { r, resize } = setup(0, 0, { lookStep: () => { steps++ } })
    try {
      void r.frame(['e'], true)
      h.frames.step() // the slice's task queued
      const n = steps
      resize(1) // hidden
      resize(800) // shown again: the buffer fitted at once, the look checked
      vi.advanceTimersByTime(1)
      expect(steps).toBe(n) // the slice queued before the size changed never runs
      cycle(1)
      expect(steps).toBeGreaterThan(n) // after the frame at the new size
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it('a resize before the view has drawn a frame, while a search is under way: the search goes on at once, and lands where it does with no resize', () => {
    fakeTimers()
    let observed: (() => void) | undefined
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: () => void) { observed = cb }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    })
    const land = (resized: boolean): { steps: number; target: [number, number, number] } => {
      let steps = 0
      resizeHost(h.host, 800, 600)
      const r = createThreeRenderer(h.host, { ...DEFAULT_OPTS, lookShotMs: 0, lookSliceMs: 0, lookStep: () => { steps++ } })
      try {
        boxCanvas(r.canvas, 800, 600)
        r.draw(model(), smallText(), false)
        r.setSelected('e')
        void r.frame(['e'], true)
        expect(r.drawnCounts().presented).toBe(0)
        const n = steps
        if (resized) {
          resizeHost(h.host, 800, 500)
          boxCanvas(r.canvas, 800, 500)
          observed?.() // no frame presented: the buffer fitted at once, no settle to wait for
          resizeHost(h.host, 800, 600)
          boxCanvas(r.canvas, 800, 600)
          observed?.()
        }
        settleAll()
        expect(steps).toBeGreaterThan(n) // gone on, never left paused
        expect(vi.getTimerCount()).toBe(0)
        return { steps, target: r.getCamera().target }
      } finally {
        r.dispose()
      }
    }
    try {
      const plain = land(false)
      const resized = land(true)
      for (let k = 0; k < 3; k++) expect(resized.target[k]).toBeCloseTo(plain.target[k], 3)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe("Round 13, LR13-4 and LR13-5: a kept look's check paused by a drag is the framing still open", () => {
  // Under reduced motion too (Opus R13-3): there the flight is instant, so no glide of the rig keeps the framing open.
  it.each([false, true])('a world drawn during the drag asks for the framing again at once: the camera sets off for the line where it now stands before the size holds (reduced motion %s)', (reduced) => {
    resizeHost(h.host, 800, 600)
    fakeTimers()
    let steps = 0
    const { r, resize } = setup(Infinity, 0, { lookUnits: 1, lookStep: () => { steps++ } })
    try {
      r.setReducedMotion(reduced)
      void r.frame(['e'], true)
      settleAll()
      r.setCardReserve(380, 100) // the kept look checked, a step a frame
      cycle(2)
      const n = steps
      cycle(1)
      expect(steps).toBeGreaterThan(n) // still under way
      resize(700) // paused: the settle pending
      const at = r.getCamera()
      r.draw(model(300), smallText(), false)
      h.frames.run(5) // the settle still pending (no timer run)
      expect(vi.getTimerCount()).toBeGreaterThan(0)
      expect(r.getCamera().target[0]).toBeGreaterThan(at.target[0] + 1) // on its way to the line's new place
      settleAll()
      h.frames.run(400)
      expect(r.getCamera().target[0]).toBeCloseTo(300, 0)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })
})

describe('Round 13, LR13-6: timers in owned slots, none after dispose', () => {
  it('Codex R13 Medium (a21r13.test.ts:63): dispose removes the search\'s queued frame and its slice\'s timer', () => {
    fakeTimers()
    const { r } = setup()
    void r.frame(['e'], true)
    h.frames.step()
    expect(vi.getTimerCount()).toBe(1)
    r.dispose()
    expect([h.frames.pending(), vi.getTimerCount()]).toEqual([0, 0])
    vi.useRealTimers()
  })

  it('Codex R13 Medium (a21r13.test.ts:224): a hidden search cannot orphan a settle that re-arms after dispose', () => {
    fakeTimers()
    const { r, resize } = setup(0, 0)
    resize(790)
    expect(vi.getTimerCount()).toBe(1)
    void r.frame(['e'], true)
    h.host.style.visibility = 'hidden'
    cycle()
    const beforeDispose = vi.getTimerCount()
    r.dispose()
    vi.advanceTimersByTime(1000)
    h.host.style.visibility = ''
    expect([beforeDispose, vi.getTimerCount()]).toEqual([1, 0])
    vi.useRealTimers()
  })

  it.each([
    'search queued (its frame)', 'search queued (its slice)', 'search paused by a resize', 'settle pending, nothing searched',
    'hidden, then a settle and a search', 'kept look checked, paused by a resize', 'settle re-armed while hidden',
  ])('dispose with %s: no timer and no frame left, and none comes after', (path) => {
    fakeTimers()
    const { r, resize } = setup()
    if (path === 'search queued (its frame)') {
      void r.frame(['e'], true)
    } else if (path === 'search queued (its slice)') {
      void r.frame(['e'], true)
      h.frames.step()
    } else if (path === 'search paused by a resize') {
      void r.frame(['e'], true)
      cycle(2)
      resize(780)
    } else if (path === 'settle pending, nothing searched') {
      resize(780)
    } else if (path === 'hidden, then a settle and a search') {
      h.host.style.visibility = 'hidden'
      resize(780)
      void r.frame(['e'], true)
      cycle(3)
      vi.advanceTimersByTime(BUFFER_SETTLE_MS + 1)
    } else if (path === 'kept look checked, paused by a resize') {
      void r.frame(['e'], true)
      settleAll()
      r.setCardReserve(380, 300)
      resize(780)
    } else {
      h.host.style.visibility = 'hidden'
      void r.frame(['e'], true)
      cycle(3)
      vi.advanceTimersByTime((BUFFER_SETTLE_MS + 1) * 3)
    }
    r.dispose()
    expect([h.frames.pending(), vi.getTimerCount()], path).toEqual([0, 0])
    h.host.style.visibility = ''
    vi.advanceTimersByTime(5000)
    h.frames.step()
    expect([h.frames.pending(), vi.getTimerCount()], path).toEqual([0, 0])
    vi.useRealTimers()
  })
})

describe('Round 13: every piece of a search, a step of its own, lands where the search in one go does', () => {
  /** Three lines: e (the one framed), f just beside it (near the camera's looks: the clearance walks it), g far off. */
  const lines = (): SceneModel => ({
    districts: [district('d1', [0, 0, -150], 400)],
    buildings: [
      bldg('p', [-40, 0, 0]), bldg('q', [40, 0, 0]), bldg('s', [-40, 0, 14]), bldg('t', [40, 0, 14]),
      bldg('u', [-40, 0, -300]), bldg('v', [40, 0, -300]),
    ],
    conduits: [conduit('e', [-40, 0, 0], [40, 0, 0]), conduit('f', [-40, 0, 14], [40, 0, 14]), conduit('g', [-40, 0, -300], [40, 0, -300])],
    orbs: [],
  })
  /** Line `id`'s pick tube (the hidden one), and the middle of its ring `ring` in the world (its 5 corners' mean). */
  const tubeOf = (id: string): THREE.Mesh => withData(sceneOf(), 'edgeId').filter((m) => m.userData.edgeId === id && !(m.material as THREE.Material).visible)[0]
  const ringAt = (m: THREE.Mesh, ring: number): THREE.Vector3 => {
    sceneOf().updateMatrixWorld()
    const at = m.geometry.getAttribute('position')
    const c = new THREE.Vector3()
    for (let k = 0; k < 5; k++) c.add(new THREE.Vector3().fromBufferAttribute(at, ring * 6 + k))
    return c.divideScalar(5).applyMatrix4(m.matrixWorld)
  }
  /** Every ray cast also hits `tube` at `at`, twice, nearest of all (`only`: and nothing else). Undone by the result. */
  function fakeHits(tube: THREE.Mesh, at: THREE.Vector3, only: boolean): () => void {
    const cast = THREE.Raycaster.prototype.intersectObjects
    const spy = vi.spyOn(THREE.Raycaster.prototype, 'intersectObjects').mockImplementation(function (this: THREE.Raycaster, ...a: Parameters<typeof cast>) {
      const real = cast.apply(this, a)
      const fakes = [1e-4, 2e-4].map((distance) => ({ distance, point: at.clone(), object: tube }) as THREE.Intersection)
      return only ? fakes : [...fakes, ...real]
    } as typeof cast)
    return () => spy.mockRestore()
  }

  it.each(['real', 'a far line in front of every hit', 'only a far line hit'] as const)('three lines, the rays %s: a cap of a single unit lands exactly where the search in one go does', (rays) => {
    const land = (over: Partial<Opts>): { camera: Cam; steps: number } => {
      let steps = 0
      const r = createThreeRenderer(h.host, { ...DEFAULT_OPTS, lookShotMs: Infinity, lookSliceMs: Infinity, ...over, lookStep: () => { steps++ } })
      boxCanvas(r.canvas, 800, 600)
      r.draw(lines(), smallText(), false)
      h.frames.step()
      void r.flyTo({ pos: [0, 40, 120], target: [0, 0, 0] }, true)
      r.setSelected('e')
      h.frames.step()
      fakeTimers()
      const g = tubeOf('g')
      const undo = rays === 'real' ? (): void => {} : fakeHits(g, ringAt(g, 12), rays === 'only a far line hit')
      try {
        r.setCardReserve(380, 100)
        r.stopChanges() // a new pose: the world measured again
        void r.frame(['e'], false)
        settleAll()
        h.frames.run(400)
        return { camera: r.getCamera(), steps }
      } finally {
        undo()
        r.dispose()
        vi.useRealTimers()
      }
    }
    const whole = land({})
    const one = land({ lookUnits: 1 })
    expect(one.camera).toEqual(whole.camera)
    expect(one.steps).toBeGreaterThan(whole.steps * 4)
  })

  it('a cap of a single unit: each step does one piece of work and pays for it (a probe point, a ray at one object, a chain of matrices)', () => {
    // What each step did, from the spies: 'p' a probe point projected, 'r' a ray cast, an object's matrix worked out
    // (the object and its parent then), and the units it spent. Every piece is charged before it is done, so with a cap of one unit no step does
    // a second piece after one that was charged; a piece charged nothing would let the next one in.
    type Did = 'p' | 'r' | readonly [THREE.Object3D, THREE.Object3D | null]
    const steps: Array<{ did: Did[]; units: number }> = []
    let did: Did[] = []
    let on = false
    const r = createThreeRenderer(h.host, { ...DEFAULT_OPTS, lookShotMs: Infinity, lookSliceMs: Infinity, lookUnits: 1, lookStep: (units) => {
      if (on) steps.push({ did, units })
      did = []
    } })
    boxCanvas(r.canvas, 800, 600)
    r.draw(lines(), smallText(), false)
    h.frames.step()
    void r.flyTo({ pos: [0, 40, 120], target: [0, 0, 0] }, true)
    r.setSelected('e')
    h.frames.step()
    fakeTimers()
    const project = THREE.Vector3.prototype.project
    const matrix = THREE.Object3D.prototype.updateMatrix
    const cast = THREE.Raycaster.prototype.intersectObjects
    const spies = [
      vi.spyOn(THREE.Vector3.prototype, 'project').mockImplementation(function (this: THREE.Vector3, c: THREE.Camera) {
        did.push('p')
        return project.call(this, c)
      }),
      vi.spyOn(THREE.Object3D.prototype, 'updateMatrix').mockImplementation(function (this: THREE.Object3D) {
        if (!(this instanceof THREE.Camera)) did.push([this, this.parent] as const) // (the search's own camera is aimed at each look)
        matrix.call(this)
      }),
      vi.spyOn(THREE.Raycaster.prototype, 'intersectObjects').mockImplementation(function (this: THREE.Raycaster, ...a: Parameters<typeof cast>) {
        did.push('r')
        cast.apply(this, a)
        return [] // every ray a miss: the search tries every look it has
      } as typeof cast),
    ]
    try {
      r.setCardReserve(380, 100)
      r.stopChanges() // a new pose: the world measured again
      did = []
      on = true
      void r.frame(['e'], false)
      on = false
    } finally {
      for (const s of spies) s.mockRestore()
      r.dispose()
      vi.useRealTimers()
    }
    const kinds = (k: 'p' | 'r' | 'm'): number[] => steps.map((s) => s.did.filter((x) => (k === 'm' ? typeof x !== 'string' : x === k)).length)
    // The search ran here, every kind of piece in it, a probe and a ray a step at most.
    expect(Math.min(Math.max(...kinds('p')), Math.max(...kinds('r')), Math.max(...kinds('m')))).toBeGreaterThan(0)
    expect(Math.max(...kinds('p'))).toBe(1)
    expect(Math.max(...kinds('r'))).toBe(1)
    for (const s of steps) {
      const objs = s.did.filter((x): x is readonly [THREE.Object3D, THREE.Object3D | null] => typeof x !== 'string')
      // A step's matrices are those of one piece, with nothing else: a chain worked out from the root down, each
      // object's after its parent's (the world's measure: an object's chain; a tower's bounds: each of its floors').
      if (objs.length > 0) expect(objs.length).toBe(s.did.length)
      for (let k = 1; k < objs.length; k++) expect(objs[k][1] === null || objs[k][1] === objs[k - 1][0]).toBe(true)
      // A step with a ray or a probe did one piece only, and paid for it.
      if (objs.length === 0 && s.did.length > 0) expect(s.did.length).toBe(1)
      if (s.did.length > 0) expect(s.units).toBeGreaterThan(0)
    }
  })

  it("a click on a line by its end picks the end's building, the search for that end spread over steps as any other", () => {
    const pickAt = (over: Partial<Opts>): ReturnType<ThreeRenderer['pick']> => {
      const { r } = setup(0, 0, over)
      const e = tubeOf('e')
      const undo = fakeHits(e, ringAt(e, 0), true)
      try {
        return r.pick(400, 300)
      } finally {
        undo()
        r.dispose()
      }
    }
    expect(pickAt({})).toEqual({ kind: 'node', id: 'p' })
    expect(pickAt({ lookUnits: 1 })).toEqual({ kind: 'node', id: 'p' })
  })

  it("Round 13, LR13-3: a hand that moves the camera between a frame and the search's slice ends the search in that slice, nothing searched", () => {
    fakeTimers()
    let steps = 0
    const { r } = setup(0, 0, { lookStep: () => { steps++ } })
    try {
      void r.frame(['e'], true)
      h.frames.step() // the slice's frame: its task queued
      const n = steps
      r.canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: -0.001, bubbles: true, cancelable: true }))
      const hand = r.getCamera()
      vi.advanceTimersByTime(1) // the slice
      expect(steps).toBe(n)
      expect(vi.getTimerCount()).toBe(0) // nothing queued after it
      cycle(250)
      expect(steps).toBe(n)
      expect(r.getCamera().pos[2]).toBeCloseTo(hand.pos[2], 8)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it.each([[0, 1e-4], [1, 1e-4], [2, 1e-4]])("Round 13, LR13-3: a camera found off where it was last put by the smallest step (its coordinate %i moved by %s, no event at all) is the hand's: the search ends in its slice and the camera stays", (k, by) => {
    fakeTimers()
    let steps = 0
    const { r } = setup(0, 0, { lookStep: () => { steps++ } })
    try {
      void r.frame(['e'], true)
      h.frames.step() // the slice's frame: its task queued
      const n = steps
      const cam = cameraOf()
      cam.position.setComponent(k, cam.position.getComponent(k) + by)
      const hand = r.getCamera()
      vi.advanceTimersByTime(1) // the slice
      expect(steps).toBe(n)
      cycle(250)
      expect(steps).toBe(n)
      for (let i = 0; i < 3; i++) expect(r.getCamera().pos[i]).toBeCloseTo(hand.pos[i], 8) // no glide over the hand's camera
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it("Round 13, LR13-5: a kept look's check under way when the view is resized is only re-aimed by the resize, and checked afresh at the size that held", () => {
    const land = (during: boolean): { camera: Cam; went: boolean } => {
      resizeHost(h.host, 800, 600) // each run from the same size
      fakeTimers()
      let steps = 0
      const { r, resize } = setup(Infinity, 0, { lookUnits: 1, lookStep: () => { steps++ } })
      try {
        void r.frame(['e'], true)
        settleAll()
        r.setCardReserve(380, 100) // the kept look checked, a step a frame
        cycle(2)
        const n = steps
        cycle(1)
        const went = steps > n // still under way
        if (!during) settleAll()
        resize(700)
        settleAll()
        h.frames.run(400)
        return { camera: r.getCamera(), went }
      } finally {
        r.dispose()
        vi.useRealTimers()
      }
    }
    const after = land(false)
    const during = land(true)
    expect([after.went, during.went]).toEqual([true, true])
    expect(during.camera).toEqual(after.camera)
  })
})

describe("A2.1, the lead's ruling on the equivalent mutants (framed-no-recheck, quiet-no-changes, quiet-no-flying): the start sites, pinned", () => {
  /**
   * The three mutants are equivalent only while every start of a flight, a search or check, a settle or a change runs
   * with the rest already ended (restAt null) in its own task: framedAt's check of framingQuiet, and its flight and
   * change terms, then add nothing. That rests on this list of start sites. Each is matched by its call and the function
   * it stands in, never by its line, and each names the rows that reach it: the from-rest rows (r14's and r15wake's
   * "restAt null in the act's own task") or, for a site reachable only while the rest is already ended, r14's
   * precondition rows. A site gained or lost fails here, and so asks for that argument to be looked at again.
   */
  const FROM_REST_R14 = "restAt null in the act's own task, before any frame (r14)"
  const FROM_REST_R15 = "restAt null in the act's own task, before any frame (r15wake)"
  const ENDED = 'reached only with the rest already ended (r14)'
  const rows = (where: string, ...labels: string[]): string[] => labels.map((l) => `${where}: ${l}`)
  const SITES: Array<[string, string[]]> = [
    ['threeRenderer.ts draw: if (open) rig.reissue()', rows(ENDED, 'a search under way', 'a flight under way')],
    ['threeRenderer.ts shot: const s = shotFor(f.ids, f.around, f.from)', [...rows(FROM_REST_R15, 'frame'), ...rows(FROM_REST_R14, 'reframe')]],
    ["threeRenderer.ts shotFor: if ('curve' in single) return lineShot(single, from)", rows(FROM_REST_R14, 'reframe')],
    ['threeRenderer.ts frame: const flight = rig.frame({ ids: [...ids], around, from }, instant)', rows(FROM_REST_R15, 'frame')],
    ['threeRenderer.ts reframe: rig.refit()', rows(FROM_REST_R14, 'reframe')],
    ['threeRenderer.ts lookSlice: armSettle()', rows(ENDED, 'a search under way')],
    ['threeRenderer.ts aimAt: rig.refit()', rows(ENDED, 'a search under way')],
    ['threeRenderer.ts lineShot: looking = { e, key, run, best: !recheck && !best.shot ? best : null, paused: false, state }', rows(FROM_REST_R14, 'reframe')],
    ['threeRenderer.ts fitBufferFor: armSettle()', rows(FROM_REST_R14, 'the resize observer')],
    ["threeRenderer.ts armSettle: arm('settle', () => {", rows(FROM_REST_R14, 'the resize observer')],
    ['threeRenderer.ts armSettle: armSettle()', rows(ENDED, 'a settle pending')],
    ["threeRenderer.ts armSettle: arm('settle', () => {", rows(ENDED, 'a settle pending')],
    ['threeRenderer.ts armSettle: armSettle()', rows(ENDED, 'a settle pending')],
    ['threeRenderer.ts settleCheck: rig.refit()', rows(ENDED, 'a settle pending')],
    ['threeRenderer.ts resizeNow: rig.resized()', rows(FROM_REST_R14, 'the resize observer')],
    ['threeRenderer.ts onRatio: if (owed) armSettle()', rows(ENDED, 'a settle pending')],
    ['threeRenderer.ts setExploded: if (open) rig.reissue()', rows(ENDED, 'a search under way', 'a flight under way')],
    ['threeRenderer.ts overview: const flight = rig.overview(instant)', rows(FROM_REST_R15, 'overview')],
    ['threeRenderer.ts flyTo: const flight = rig.to(pose, instant)', rows(FROM_REST_R15, 'flyTo')],
    ['threeRenderer.ts keepGhosts: movePose(() => changes.keep(groups, performance.now()))', rows(FROM_REST_R14, 'keepGhosts')],
    ['threeRenderer.ts animateChanges: movePose(() => changes.start(groups, mats, performance.now()))', rows(FROM_REST_R14, 'animateChanges')],
    ['threeRenderer.ts setTier: if (owed) armSettle()', rows(ENDED, 'a settle pending')],
    ['cameraRig.ts fly: flight = { from: deps.current(), to, start: deps.now(), dur: seconds * 1000, done: resolve }', rows(FROM_REST_R15, 'frame', 'overview', 'flyTo')],
    ['cameraRig.ts glide: void fly(to, false, GLIDE_S)', rows(ENDED, 'a search under way')],
    ["cameraRig.ts goal: return mode === 'framing' && framing !== null ? deps.shot(framing) : null", rows(FROM_REST_R14, 'reframe', 'the resize observer')],
    ['cameraRig.ts overview: return fly(deps.home(), instant, OVERVIEW_FLIGHT_S)', rows(FROM_REST_R15, 'overview')],
    ['cameraRig.ts frame: const to = deps.shot(f)', rows(FROM_REST_R15, 'frame')],
    ['cameraRig.ts frame: return fly(to, instant, FRAME_FLIGHT_S)', rows(FROM_REST_R15, 'frame')],
    ['cameraRig.ts to: return fly({ pos: [...pose.pos], target: [...pose.target] }, instant, FRAME_FLIGHT_S)', rows(FROM_REST_R15, 'flyTo')],
    ['cameraRig.ts refit: const to = goal()', rows(FROM_REST_R14, 'reframe')],
    ['cameraRig.ts refit: if (to) glide(to)', [...rows(FROM_REST_R14, 'reframe'), ...rows(ENDED, 'a search under way')]],
    ['cameraRig.ts resized: const to = goal()', rows(FROM_REST_R14, 'the resize observer')],
    ['cameraRig.ts resized: if (to) glide(to)', rows(FROM_REST_R14, 'the resize observer')],
    ['cameraRig.ts reissue: const to = deps.shot(framing)', rows(ENDED, 'a search under way', 'a flight under way')],
    ['cameraRig.ts reissue: glide(to)', rows(ENDED, 'a search under way', 'a flight under way')],
    ['changeAnimation.ts keep: fades.push({ obj, mats, t0: now })', rows(FROM_REST_R14, 'keepGhosts')],
    ['changeAnimation.ts start: rises.push({ obj, t0: now })', rows(FROM_REST_R14, 'animateChanges')],
    ['changeAnimation.ts start: pulses.push({ m: sm, base: sm.emissiveIntensity, t0: now })', rows(FROM_REST_R14, 'animateChanges')],
  ]

  it("static: every call that starts a flight, a search or check, a settle or a change, by call and the function it stands in, is one of the listed start sites, each with its rows (A2.1 ruling)", () => {
    const engine = join(__dirname, '../../../src/renderer/src/world/engine')
    // Comments blanked (r13's rule for the rest signal); the function a line stands in is the first line above it, less
    // indented, that names one: a function, a const arrow or class-like method, or an object's method or arrow member.
    const NAMED = [/^function (\w+)\(/, /^const (\w+) = (?:\(|typeof )/, /^(\w+)\([^)]*\)(?:: [\w<>| ]+)? \{$/, /^(\w+): \([^)]*\) => \{$/, /^(\w+)\(\{[^}]*\}\) \{$/, /^(\w+): \(/]
    const sites = (file: string, re: RegExp): string[] => {
      const raw = readFileSync(join(engine, file), 'utf8').replace(/\r\n/g, '\n')
      const lines = raw.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' ')).replace(/(^|[^:'"`\\])\/\/[^\n]*/g, (c, pre: string) => pre + ' '.repeat(c.length - pre.length)).split('\n')
      const out: string[] = []
      lines.forEach((l, i) => {
        if (!re.test(l)) return
        let min = l.search(/\S/)
        let name = '?'
        for (let j = i - 1; j >= 0; j--) {
          const s = lines[j]
          if (!s.trim()) continue
          const ind = s.search(/\S/)
          if (ind >= min) continue
          min = ind
          const m = NAMED.map((r) => s.trim().match(r)).find(Boolean)
          if (m) { name = m[1]; break }
        }
        out.push(`${file} ${name}: ${l.trim()}`)
      })
      return out
    }
    const found = [
      // The renderer's: the rig's flights and re-aims, a look's search or check (lineShot, and the shot that reaches it),
      // a settle, a change.
      ...sites('threeRenderer.ts', /\brig\.(overview|frame|to|refit|resized|reissue)\(|\blooking = \{|(?<!function )\b(lineShot|shotFor)\(|\barmSettle\(\)|\barm\('settle'|\bchanges\.(keep|start)\(/),
      // The rig's: every flight is made in fly, and reached through glide, goal or the renderer's shot.
      ...sites('cameraRig.ts', /(^|[^\w.])(fly|glide|goal)\(|deps\.shot\(|\bflight = \{/),
      // The changes': a rise, a pulse or a fade is a change under way (active counts them).
      ...sites('changeAnimation.ts', /\b(rises|pulses|fades)\.push\(/),
    ]
    expect([...found].sort(), 'the start sites changed: look at the A2.1 equivalence argument again, then this table').toEqual(SITES.map(([s]) => s).sort())
    // Each site names rows, and each row is in its file under that name.
    const r14 = readFileSync(join(__dirname, 'threeRenderer.r14.test.ts'), 'utf8')
    const r15 = readFileSync(join(__dirname, 'threeRenderer.r15wake.test.ts'), 'utf8')
    for (const [site, covered] of SITES) {
      expect(covered.length, site).toBeGreaterThan(0)
      for (const c of covered) {
        const [where, label] = [c.slice(0, c.indexOf(': ')), c.slice(c.indexOf(': ') + 2)]
        const src = where === FROM_REST_R15 ? r15 : r14
        const table = where === ENDED ? '// A2.1 ENDED ROWS' : '// A2.1 FROM-REST ROWS'
        const at = src.indexOf(table)
        expect(at, `${site}: ${where} has its table`).toBeGreaterThan(-1)
        expect(src.slice(at, src.indexOf('// A2.1 END OF ROWS', at)), `${site}: the row "${label}" in ${where}`).toContain(`['${label}',`)
      }
    }
  })
})
