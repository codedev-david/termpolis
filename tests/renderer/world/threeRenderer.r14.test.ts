// threeRenderer: the look plan A2.1 Round 14, each of Codex's Round 14 probes and Opus's Round 13 findings a named test.
// A search is of one view as it is of one pose: a resize that held, or a panel's change, begins it again at the view it
// lands in (Codex R14 High, Opus R13-1), a check queued before its first step included (Codex R14 Medium). The sort of
// a ray's hits is work like any other, a unit a hit spread over steps (Codex R14 Medium, Opus R13-5), and after each of
// its yields the shared ray is aimed again before a hit is judged on it (Codex R14 Medium, Opus R13-2).
// Round 15: a check that failed and went on searching, begun over at a new view, checks the kept look re-aimed to that
// view (Opus R14-1); the pick's scans of a ray's hits are spread over steps as their sort is (Codex R15 Medium, Opus
// R14-3); the merge's order of tied hits is read as the pick reads them (Codex R15 Low, Opus R14-4); and a search waits
// out a divider's drag (Codex R15 Medium and Opus R14-2, as designed by the lead's ruling).
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { createThreeRenderer, SETTLE_FRAMES, type ThreeRenderer } from '../../../src/renderer/src/world/engine/threeRenderer'
import { BUFFER_SETTLE_MS, LOOK_UNITS } from '../../../src/renderer/src/world/engine/bufferFit'
import type { SceneModel } from '../../../src/renderer/src/world/engine/sceneModel'
import { bldg, boxCanvas, cameraOf, conduit, dampingWatch, DEFAULT_OPTS, district, resizeHost, sceneOf, smallText, withData, withHarness } from './threeHarness'

vi.mock('three', async (orig) => ({ ...(await orig<typeof import('three')>()), WebGLRenderer: (await import('./threeHarness')).FakeWebGLRenderer }))
vi.mock('three/examples/jsm/postprocessing/EffectComposer.js', async () => ({ EffectComposer: (await import('./threeHarness')).FakeEffectComposer }))
vi.mock('three/examples/jsm/postprocessing/RenderPass.js', async () => ({ RenderPass: (await import('./threeHarness')).FakeRenderPass }))
vi.mock('three/examples/jsm/postprocessing/UnrealBloomPass.js', async () => ({ UnrealBloomPass: (await import('./threeHarness')).FakeUnrealBloomPass }))
vi.mock('three/examples/jsm/postprocessing/OutputPass.js', async () => ({ OutputPass: (await import('./threeHarness')).FakeOutputPass }))

const h = withHarness()
type Opts = typeof DEFAULT_OPTS
type Cam = ReturnType<ThreeRenderer['getCamera']>

/** Codex's world: a line 80 long from p to q. */
const model = (): SceneModel => ({
  districts: [district('d1', [0, 0, 0], 70)],
  buildings: [bldg('p', [-40, 0, 0]), bldg('q', [40, 0, 0])],
  conduits: [conduit('e', [-40, 0, 0], [40, 0, 0])],
  orbs: [],
})

/** Three lines: e (the one framed), f just beside it, g far off (r13's). */
const lines = (): SceneModel => ({
  districts: [district('d1', [0, 0, -150], 400)],
  buildings: [
    bldg('p', [-40, 0, 0]), bldg('q', [40, 0, 0]), bldg('s', [-40, 0, 14]), bldg('t', [40, 0, 14]),
    bldg('u', [-40, 0, -300]), bldg('v', [40, 0, -300]),
  ],
  conduits: [conduit('e', [-40, 0, 0], [40, 0, 0]), conduit('f', [-40, 0, 14], [40, 0, 14]), conduit('g', [-40, 0, -300], [40, 0, -300])],
  orbs: [],
})

/**
 * r13's set-up at a width: the line selected, the camera across it, the host's ResizeObserver called by hand
 * (`resize(w)`: the host that wide), the framing's own task and its slices given `lookShotMs` and `lookSliceMs`.
 */
function setup(w: number, lookShotMs: number, lookSliceMs: number, over: Partial<Opts> = {}, world = model()): { r: ThreeRenderer; resize: (w: number) => void } {
  let observed: (() => void) | undefined
  vi.stubGlobal('ResizeObserver', class {
    constructor(cb: () => void) { observed = cb }
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  })
  resizeHost(h.host, w, 600)
  const r = createThreeRenderer(h.host, { ...DEFAULT_OPTS, lookShotMs, lookSliceMs, ...over })
  boxCanvas(r.canvas, w, 600)
  r.draw(world, smallText(), false)
  r.setSelected('e')
  h.frames.step()
  void r.flyTo({ pos: [0, 40, 120], target: [0, 0, 0] }, true)
  h.frames.step()
  return {
    r,
    resize: (to) => {
      resizeHost(h.host, to, 600)
      boxCanvas(r.canvas, to, 600)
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

/** Frames, and the tasks they queue, until two frames in a row leave no timer, or `most` frames. */
function settleAll(most = 3000): void {
  let idle = 0
  for (let i = 0; i < most && idle < 2; i++) {
    h.frames.step()
    idle = vi.getTimerCount() === 0 ? idle + 1 : 0
    vi.advanceTimersByTime(1)
  }
}

const near = (a: Cam, b: Cam): boolean => [...a.pos, ...a.target].every((v, k) => Math.abs(v - [...b.pos, ...b.target][k]) < 1e-4)

/** Line `id`'s pick tube (the hidden one), and the middle of its ring `ring` in the world. */
const tubeOf = (id: string): THREE.Mesh => withData(sceneOf(), 'edgeId').filter((m) => m.userData.edgeId === id && !(m.material as THREE.Material).visible)[0]
const ringAt = (m: THREE.Mesh, ring: number): THREE.Vector3 => {
  sceneOf().updateMatrixWorld()
  const at = m.geometry.getAttribute('position')
  const c = new THREE.Vector3()
  for (let k = 0; k < 5; k++) c.add(new THREE.Vector3().fromBufferAttribute(at, ring * 6 + k))
  return c.divideScalar(5).applyMatrix4(m.matrixWorld)
}

describe('Round 14, Codex R14 High and Opus R13-1: a search under way when the view is resized lands where a search begun at the size that held does', () => {
  /**
   * The line framed at 1200 by 600, its search paused (`at`) a number of slices into it, or just after its `rays`-th
   * ray (the look's fit at 1200 already taken, its probes under way: Codex's "pause between endpoint rays"), or not
   * at all (null: not yet begun), the view then made 600 wide (`to`) and the size held: where the camera ends, and
   * whether the search was still under way when the view changed.
   */
  const land = (at: { slices: number } | { rays: number } | null, to: number | null = 600): { camera: Cam; went: boolean } => {
    fakeTimers()
    let n = 0
    let rays = 0
    const cast = THREE.Raycaster.prototype.intersectObjects
    const spy = vi.spyOn(THREE.Raycaster.prototype, 'intersectObjects').mockImplementation(function (this: THREE.Raycaster, ...a: Parameters<typeof cast>) {
      rays++
      return cast.apply(this, a)
    } as typeof cast)
    const { r, resize } = setup(1200, 0, 0, { lookUnits: 64, lookStep: () => { n++ } })
    try {
      void r.frame(['e'], true)
      let went = n === 0 // not yet begun: the framing's own task searched nothing
      if (at !== null) {
        if ('slices' in at) cycle(at.slices)
        else for (let i = 0; i < 3000 && rays < at.rays; i++) cycle(1)
        const k = n
        cycle(1)
        went = n > k // still under way
      }
      if (to !== null) resize(to)
      settleAll()
      h.frames.run(400)
      return { camera: r.getCamera(), went }
    } finally {
      spy.mockRestore()
      r.dispose()
      vi.useRealTimers()
    }
  }

  it.each([{ slices: 1 }, { slices: 4 }, { rays: 1 }, { rays: 2 }])('paused at %o: the look fitted to the new size, as a search begun after the resize finds', (at) => {
    const fresh = land(null)
    const kept = land(null, null) // no resize at all
    expect(near(fresh.camera, kept.camera)).toBe(false) // the size matters to the look
    const paused = land(at)
    expect([fresh.went, paused.went]).toEqual([true, true])
    for (let k = 0; k < 3; k++) {
      expect(paused.camera.pos[k]).toBeCloseTo(fresh.camera.pos[k], 4)
      expect(paused.camera.target[k]).toBeCloseTo(fresh.camera.target[k], 4)
    }
  })
})

describe("Round 14, Codex R14 Medium: a kept look's check queued before its first step is a check: resized then, it checks the look re-aimed to the size that held", () => {
  /** The line framed and kept at 800, a card opened (its look's check queued), the view resized to `to`: where the camera ends. */
  const land = (queued: boolean, to: number): Cam => {
    fakeTimers()
    let steps = 0
    const { r, resize } = setup(800, Infinity, 0, { lookUnits: 1, lookStep: () => { steps++ } })
    try {
      void r.frame(['e'], true)
      settleAll()
      const n = steps
      r.setCardReserve(380, 100) // the kept look checked, a step a slice
      h.frames.step() // the check's slice queued
      if (queued) {
        expect(steps).toBe(n) // not one step of it yet
      } else {
        vi.advanceTimersByTime(1)
        cycle(2)
        const k = steps
        cycle(1)
        expect(steps).toBeGreaterThan(k) // under way
      }
      resize(to)
      settleAll()
      h.frames.run(400)
      return r.getCamera()
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  }

  it.each([500, 1200])('resized to %i wide: the same look as a check under way when the view changed (checked afresh at the size that held)', (to) => {
    const queued = land(true, to)
    const during = land(false, to)
    for (let k = 0; k < 3; k++) {
      expect(queued.pos[k]).toBeCloseTo(during.pos[k], 4)
      expect(queued.target[k]).toBeCloseTo(during.target[k], 4)
    }
  })
})

describe("Round 14, Codex R14 Medium and Opus R13-2: a hit is judged on the probe's own ray, whatever a click picked between two steps", () => {
  it("a pointer pick between every two steps: each line the probe click tests against is tested on the ray the probe cast", () => {
    fakeTimers()
    const { r } = setup(800, 0, 0, { lookUnits: 3000 })
    const e = tubeOf('e')
    const at = ringAt(e, 12)
    // Every ray also hits line e first and building p behind it (so the line is tested: touches), and 2900 things far
    // behind all (no building, no line): with the cast's units, the sort that follows the last batch is left to the next
    // step, and that step has room for the line's test (49 units) after the sort's 2900.
    const far = Array.from({ length: 2900 }, (_, i) => ({ distance: 1e6 + i, point: new THREE.Vector3(), object: new THREE.Object3D() }) as THREE.Intersection)
    const node = new THREE.Object3D()
    node.userData.nodeId = 'p'
    const cast = THREE.Raycaster.prototype.intersectObjects
    const seg = THREE.Ray.prototype.distanceSqToSegment
    let picking = false
    let shared: THREE.Ray | null = null
    let last: number[] = []
    let judged = 0
    const wrong: number[][] = []
    const spies = [
      vi.spyOn(THREE.Raycaster.prototype, 'intersectObjects').mockImplementation(function (this: THREE.Raycaster, ...a: Parameters<typeof cast>) {
        const real = cast.apply(this, a)
        if (!picking) {
          shared = this.ray
          last = [...this.ray.origin.toArray(), ...this.ray.direction.toArray()]
        }
        return [{ distance: 1e-4, point: at.clone(), object: e } as THREE.Intersection, ...real, { distance: 5e5, point: new THREE.Vector3(), object: node } as THREE.Intersection, ...far]
      } as typeof cast),
      vi.spyOn(THREE.Ray.prototype, 'distanceSqToSegment').mockImplementation(function (this: THREE.Ray, ...a: Parameters<typeof seg>) {
        if (!picking && this === shared) {
          judged++
          const now = [...this.origin.toArray(), ...this.direction.toArray()]
          if (now.some((v, k) => v !== last[k])) wrong.push(now)
        }
        return seg.apply(this, a)
      } as typeof seg),
    ]
    try {
      void r.frame(['e'], true)
      let idle = 0
      for (let i = 0; i < 3000 && idle < 2; i++) {
        h.frames.step()
        picking = true
        r.pick(10, 10) // the pointer, over the canvas's corner: the shared ray aimed there
        picking = false
        idle = vi.getTimerCount() === 0 ? idle + 1 : 0
        vi.advanceTimersByTime(1)
      }
      expect(judged).toBeGreaterThan(0)
      expect(wrong).toEqual([])
    } finally {
      for (const s of spies) s.mockRestore()
      r.dispose()
      vi.useRealTimers()
    }
  })
})

describe('Round 14, Codex R14 Medium and Opus R13-5: the sort of a crowded ray is bounded by the step cap', () => {
  it('a ray with 20000 hits: no step of the search spends more than LOOK_UNITS, and the search lands', () => {
    const steps: number[] = []
    const { r } = setup(800, Infinity, Infinity, { lookStep: (u) => { steps.push(u) } })
    fakeTimers()
    const crowd = Array.from({ length: 20000 }, (_, i) => ({ distance: 1e6 + i, point: new THREE.Vector3(), object: new THREE.Object3D() }) as THREE.Intersection)
    const cast = THREE.Raycaster.prototype.intersectObjects
    let crowded = 0
    let on = false
    const spy = vi.spyOn(THREE.Raycaster.prototype, 'intersectObjects').mockImplementation(function (this: THREE.Raycaster, ...a: Parameters<typeof cast>) {
      const real = cast.apply(this, a)
      if (!on || crowded >= 3) return real
      crowded++
      return [...real, ...crowd]
    } as typeof cast)
    try {
      steps.length = 0
      on = true
      void r.frame(['e'], true) // the search whole in the framing's own task
      on = false
      expect(crowded).toBeGreaterThan(0) // the crowd served
      expect(Math.max(...steps)).toBeLessThanOrEqual(LOOK_UNITS)
      h.frames.run(400)
      expect(r.getCamera().target[0]).toBeCloseTo(0, 1)
    } finally {
      spy.mockRestore()
      r.dispose()
      vi.useRealTimers()
    }
  })

  it('hits at one distance cast in two batches, [2a, 3] then [1, 2b], the merge paused between its steps: the pick reads them 1, 2a, 2b, 3 (Codex R15 Low)', () => {
    fakeTimers()
    let n = 0
    const { r } = setup(800, Infinity, Infinity, { lookUnits: 1, lookStep: () => { n++ } })
    const order: string[] = []
    const sorted: number[] = [] // the step each of their distances was read in
    const hit = (name: string, d: number): THREE.Intersection => {
      const o = new THREE.Object3D()
      const out = { point: new THREE.Vector3() } as THREE.Intersection
      Object.defineProperty(out, 'distance', { get: () => { sorted.push(n); return d } })
      Object.defineProperty(out, 'object', { get: () => { if (!order.includes(name)) order.push(name); return o } })
      return out
    }
    // The search's first ray (a cap of a unit: a batch an object) is served the two batches, its other batches nothing.
    const batches = [[hit('2a', 2), hit('3', 3)], [hit('1', 1), hit('2b', 2)]]
    const cast = THREE.Raycaster.prototype.intersectObjects
    let first: string | null = null
    let served = 0
    const spy = vi.spyOn(THREE.Raycaster.prototype, 'intersectObjects').mockImplementation(function (this: THREE.Raycaster, ...a: Parameters<typeof cast>) {
      const real = cast.apply(this, a)
      const key = [...this.ray.origin.toArray(), ...this.ray.direction.toArray()].join()
      if (first === null) first = key
      return key === first ? batches[served++] ?? [] : real
    } as typeof cast)
    try {
      void r.frame(['e'], true) // the search whole in the framing's own task
      expect(served).toBeGreaterThanOrEqual(2) // both batches cast
      expect(new Set(sorted).size).toBeGreaterThan(2) // the sort spread over steps (a yield between each two of its units)
      expect(order).toEqual(['1', '2a', '2b', '3'])
    } finally {
      spy.mockRestore()
      r.dispose()
      vi.useRealTimers()
    }
  })
})

describe('Round 15, Opus R14-1: a check that failed and went on searching, begun over at a new view, checks the kept look re-aimed to that view', () => {
  /**
   * The line framed and kept at 800 by 600, then a card opened, its look's check made to fail (every probe ray meets a
   * building that is no end first, until the search the check goes on to begins) and the view, the search under way,
   * resized to 1200 (`first` false); or the view resized to 1200 first and the card opened then, its check not made to
   * fail (`first`): where the camera ends.
   */
  const land = (first: boolean): Cam => {
    fakeTimers()
    let searched = 0
    let blocking = false
    const block = new THREE.Object3D()
    block.userData.nodeId = 'nowhere'
    const cast = THREE.Raycaster.prototype.intersectObjects
    const spy = vi.spyOn(THREE.Raycaster.prototype, 'intersectObjects').mockImplementation(function (this: THREE.Raycaster, ...a: Parameters<typeof cast>) {
      const real = cast.apply(this, a)
      return blocking ? [{ distance: 1e-6, point: new THREE.Vector3(), object: block } as THREE.Intersection, ...real] : real
    } as typeof cast)
    const { r, resize } = setup(800, Infinity, 0, { lookUnits: 1, lookSearch: () => { searched++; blocking = false } })
    try {
      void r.frame(['e'], true)
      settleAll()
      if (first) {
        resize(1200)
        settleAll()
      }
      const n = searched
      blocking = !first
      r.setCardReserve(380, 100)
      if (!first) {
        for (let i = 0; i < 3000 && searched === n; i++) cycle(1)
        expect(searched).toBe(n + 1) // the check failed and its search began
        cycle(2)
        const k = searched
        resize(1200) // the search under way
        expect(searched).toBe(k)
      }
      settleAll()
      h.frames.run(400)
      return r.getCamera()
    } finally {
      spy.mockRestore()
      r.dispose()
      vi.useRealTimers()
    }
  }

  it('the look it lands on is the one the card opened at 1200 lands on, not the 800 look re-aimed', () => {
    const fresh = land(true)
    const resumed = land(false)
    for (let k = 0; k < 3; k++) {
      expect(resumed.pos[k]).toBeCloseTo(fresh.pos[k], 4)
      expect(resumed.target[k]).toBeCloseTo(fresh.target[k], 4)
    }
  })
})

describe("Round 15, Codex R15 Medium and Opus R14-3: the pick's scans of a crowded ray's hits are spread over steps as its sort is", () => {
  it('20000 hits in front of every building a probe ray meets: no step reads a hit it has not spent a unit on, and a step at LOOK_UNITS reads no more', () => {
    const steps: { units: number; read: number }[] = []
    const read = new Set<number>()
    const { r } = setup(800, Infinity, Infinity, { lookStep: (u) => { steps.push({ units: u, read: read.size }); read.clear() } })
    fakeTimers()
    // No building or line: both scans (the nearest building, then a line in front of it) look at every one of them.
    const thing = new THREE.Object3D()
    const crowd = Array.from({ length: 20000 }, (_, i) => {
      const out = { distance: 1e-9 * (i + 1), point: new THREE.Vector3() } as THREE.Intersection
      Object.defineProperty(out, 'object', { get: () => { read.add(i); return thing } })
      return out
    })
    const cast = THREE.Raycaster.prototype.intersectObjects
    let crowded = 0
    let on = false
    const spy = vi.spyOn(THREE.Raycaster.prototype, 'intersectObjects').mockImplementation(function (this: THREE.Raycaster, ...a: Parameters<typeof cast>) {
      const real = cast.apply(this, a)
      if (!on || crowded >= 3) return real
      crowded++
      return [...real, ...crowd]
    } as typeof cast)
    try {
      steps.length = 0
      on = true
      void r.frame(['e'], true) // the search whole in the framing's own task
      on = false
      expect(crowded).toBeGreaterThan(0)
      expect(steps.filter((s) => s.read > s.units)).toEqual([])
      expect(steps.some((s) => s.units === LOOK_UNITS && s.read > 0)).toBe(true) // a step the scans filled to the cap
      expect(Math.max(...steps.map((s) => s.units))).toBeLessThanOrEqual(LOOK_UNITS)
      h.frames.run(400)
      expect(r.getCamera().target[0]).toBeCloseTo(0, 1) // the crowd changed no pick
    } finally {
      spy.mockRestore()
      r.dispose()
      vi.useRealTimers()
    }
  })
})

describe("Round 15, Codex R15 Medium and Opus R14-2 (as designed, the lead's ruling): a search waits out a divider's drag and lands fitted to the size that held", () => {
  /**
   * The line framed at 1200 by 600 and its search under way (just after its first ray), then either dragged down to 600
   * a frame (16 ms) at a time, 20 wide a frame (`drag`), or made 600 wide at once before any step (a search begun at
   * the size that held): where the camera ends. Dragged, no step is taken while the drag goes on, nor until the size
   * has held for BUFFER_SETTLE_MS.
   */
  const land = (drag: boolean): Cam => {
    fakeTimers()
    let n = 0
    let rays = 0
    const cast = THREE.Raycaster.prototype.intersectObjects
    const spy = vi.spyOn(THREE.Raycaster.prototype, 'intersectObjects').mockImplementation(function (this: THREE.Raycaster, ...a: Parameters<typeof cast>) {
      rays++
      return cast.apply(this, a)
    } as typeof cast)
    const { r, resize } = setup(1200, 0, 0, { lookUnits: 64, lookStep: () => { n++ } })
    try {
      void r.frame(['e'], true)
      if (drag) {
        for (let i = 0; i < 3000 && rays < 1; i++) cycle(1)
        const k = n
        cycle(1)
        expect(n).toBeGreaterThan(k) // under way
        const was = n
        for (let w = 1180; w >= 600; w -= 20) {
          resize(w)
          h.frames.step()
          vi.advanceTimersByTime(16)
        }
        expect(n).toBe(was) // 30 frames, 480 ms of drag: not a step, so no landing
        h.frames.step()
        vi.advanceTimersByTime(BUFFER_SETTLE_MS - 17)
        h.frames.step()
        expect(n).toBe(was) // 149 ms held: still waiting
        vi.advanceTimersByTime(1)
        settleAll()
        expect(n).toBeGreaterThan(was) // held for BUFFER_SETTLE_MS: it goes on
      } else {
        resize(600)
      }
      settleAll()
      h.frames.run(400)
      return r.getCamera()
    } finally {
      spy.mockRestore()
      r.dispose()
      vi.useRealTimers()
    }
  }

  it('dragged for 30 frames: no step until the size has held for BUFFER_SETTLE_MS, then the look a search begun at the final size finds', () => {
    const fresh = land(false)
    const dragged = land(true)
    for (let k = 0; k < 3; k++) {
      expect(dragged.pos[k]).toBeCloseTo(fresh.pos[k], 4)
      expect(dragged.target[k]).toBeCloseTo(fresh.target[k], 4)
    }
  })
})

/** `a` and `b` the same camera, to 4 places. */
function expectNear(a: Cam, b: Cam): void {
  for (let k = 0; k < 3; k++) {
    expect(a.pos[k]).toBeCloseTo(b.pos[k], 4)
    expect(a.target[k]).toBeCloseTo(b.target[k], 4)
  }
}

describe("Round 15, the lead's survivors: a kept look's check when the view is resized re-aims the camera to the size, whatever part of the check it is in", () => {
  type Ctl = { steps: () => number; searched: () => number; block: (on: boolean) => void; resize: (w: number) => void; open: () => void }
  /**
   * The line framed and kept at 800 by 600 (a step a slice), `before` run (a card opened, its check taken so far), then
   * the view made 1000 wide and frames drawn, no task run (its size has yet to hold: the settle never comes): where the
   * camera ends, and where it was just before the resize. While `block` is on, every probe ray meets a building that is
   * no end first, until a search begins.
   */
  const atResize = (before: (c: Ctl) => void): { camera: Cam; was: Cam } => {
    fakeTimers()
    let steps = 0
    let searched = 0
    let blocking = false
    const block = new THREE.Object3D()
    block.userData.nodeId = 'nowhere'
    const cast = THREE.Raycaster.prototype.intersectObjects
    const spy = vi.spyOn(THREE.Raycaster.prototype, 'intersectObjects').mockImplementation(function (this: THREE.Raycaster, ...a: Parameters<typeof cast>) {
      const real = cast.apply(this, a)
      return blocking ? [{ distance: 1e-6, point: new THREE.Vector3(), object: block } as THREE.Intersection, ...real] : real
    } as typeof cast)
    const { r, resize } = setup(800, Infinity, 0, { lookUnits: 1, lookStep: () => { steps++ }, lookSearch: () => { searched++; blocking = false } })
    try {
      void r.frame(['e'], true)
      settleAll()
      before({ steps: () => steps, searched: () => searched, block: (on) => { blocking = on }, resize, open: () => r.setCardReserve(380, 100) })
      const was = r.getCamera()
      resize(1000)
      h.frames.run(400)
      return { camera: r.getCamera(), was }
    } finally {
      spy.mockRestore()
      r.dispose()
      vi.useRealTimers()
    }
  }
  /** The card's check done (it holds), then the resize: the kept look re-aimed to 1000 beside the card. */
  const reference = (): { camera: Cam; was: Cam } => atResize((c) => {
    c.open()
    settleAll()
  })

  it('a check queued, not one step of it taken: the camera goes to the kept look re-aimed to the new size (check-state-late)', () => {
    const ref = reference()
    expect(near(ref.camera, ref.was)).toBe(false) // the size moves the kept look
    const queued = atResize((c) => {
      const n = c.steps()
      c.open()
      h.frames.step() // the check's slice queued
      expect(c.steps()).toBe(n)
    })
    expect(near(queued.was, ref.camera)).toBe(false) // left where it was, the camera would show the difference
    expectNear(queued.camera, ref.camera)
  })

  it('a check under way: the camera goes to the kept look re-aimed to the new size (check-restart-state-false)', () => {
    const ref = reference()
    const during = atResize((c) => {
      c.open()
      h.frames.step()
      vi.advanceTimersByTime(1)
      cycle(2)
      const k = c.steps()
      cycle(1)
      expect(c.steps()).toBeGreaterThan(k) // under way
    })
    expect(near(during.was, ref.camera)).toBe(false)
    expectNear(during.camera, ref.camera)
  })

  it('a check that failed, went on searching, and was begun over as a check at a size that held: the camera goes to the kept look re-aimed to the new size (check-restart-state-kept)', () => {
    const ref = reference()
    const again = atResize((c) => {
      const n = c.searched()
      c.block(true)
      c.open()
      for (let i = 0; i < 3000 && c.searched() === n; i++) cycle(1)
      expect(c.searched()).toBe(n + 1) // the check failed and its search began
      cycle(2)
      c.resize(1200) // the search under way
      const k = c.steps()
      for (let i = 0; i < 3000 && c.steps() === k; i++) cycle(1) // the size held: the search goes on, begun over as a check
      expect(c.steps()).toBeGreaterThan(k)
      cycle(2)
      expect(c.searched()).toBe(n + 1) // still the check, not a search again
    })
    expect(near(again.was, ref.camera)).toBe(false)
    expectNear(again.camera, ref.camera)
  })
})

describe("Round 15, the lead's survivors: a settle's check ends the check it replaces (held-never-drop)", () => {
  it('a check paused by a resize, the next size held and its check done in its first slice: nothing of the framing is left to come, so opening a building moves no camera', () => {
    fakeTimers()
    let slow = false
    let rays = 0
    const cast = THREE.Raycaster.prototype.intersectObjects
    // While slow, each ray takes 10 ms: a slice (5 ms) ends after its first ray.
    const spy = vi.spyOn(THREE.Raycaster.prototype, 'intersectObjects').mockImplementation(function (this: THREE.Raycaster, ...a: Parameters<typeof cast>) {
      if (slow) {
        rays++
        h.frames.advance(10)
      }
      return cast.apply(this, a)
    } as typeof cast)
    const { r, resize } = setup(800, Infinity, 5)
    try {
      void r.frame(['e'], true)
      settleAll()
      r.setCardReserve(380, 100)
      settleAll() // the card's check holds
      slow = true
      resize(1200)
      for (let i = 0; i < 3000 && rays === 0; i++) cycle(1) // the size held: its check begun, a ray a slice
      expect(rays).toBeGreaterThan(0)
      slow = false
      resize(1000) // that check paused; once this size holds its check runs whole in its first slice
      settleAll()
      h.frames.run(400)
      const held = r.getCamera()
      r.setExploded('q')
      settleAll()
      h.frames.run(400)
      expectNear(r.getCamera(), held)
      // A framing of the line asked for again there lands elsewhere: a camera that stayed is one nothing asked to move.
      void r.frame(['e'], true)
      settleAll()
      h.frames.run(400)
      expect(near(r.getCamera(), held)).toBe(false)
    } finally {
      spy.mockRestore()
      r.dispose()
      vi.useRealTimers()
    }
  })
})

describe("Round 15, the lead's survivors: a probe's hits are judged on its own ray after every yield, whatever a click picked meanwhile (pick-node-scan-no-aim, pick-edge-scan-no-aim, sort-merge-no-again)", () => {
  type Serve = (real: THREE.Intersection[], e: THREE.Mesh, at: THREE.Vector3) => THREE.Intersection[]
  /**
   * The line framed at 800, a step a slice (a cap of 3000 units), every probe ray served `serve` of its real hits but
   * the lines' (line e is put in by `serve`), and line e touched only by a ray that is not the probe's own (`touch`
   * 'other'), or by every ray (`touch` 'all': each end hidden behind it). With `picks`, a pointer pick between every two
   * steps. Where the camera lands, and how many lines were tested on the probe's ray.
   */
  const landing = (serve: Serve, picks: boolean, touch: 'other' | 'all' = 'other'): { camera: Cam; judged: number } => {
    fakeTimers()
    const { r } = setup(800, 0, 0, { lookUnits: 3000 })
    const e = tubeOf('e')
    const at = ringAt(e, 12)
    const cast = THREE.Raycaster.prototype.intersectObjects
    const seg = THREE.Ray.prototype.distanceSqToSegment
    let picking = false
    let shared: THREE.Ray | null = null
    let last: number[] = []
    let judged = 0
    const spies = [
      vi.spyOn(THREE.Raycaster.prototype, 'intersectObjects').mockImplementation(function (this: THREE.Raycaster, ...a: Parameters<typeof cast>) {
        const real = cast.apply(this, a)
        if (picking) return real
        shared = this.ray
        last = [...this.ray.origin.toArray(), ...this.ray.direction.toArray()]
        return serve(real.filter((h) => typeof h.object.userData.edgeId !== 'string'), e, at)
      } as typeof cast),
      vi.spyOn(THREE.Ray.prototype, 'distanceSqToSegment').mockImplementation(function (this: THREE.Ray, ...a: Parameters<typeof seg>) {
        if (picking || this !== shared) return seg.apply(this, a)
        judged++
        const own = [...this.origin.toArray(), ...this.direction.toArray()].every((v, k) => v === last[k])
        return touch === 'all' || !own ? 0 : 1e12
      } as typeof seg),
    ]
    try {
      void r.frame(['e'], true)
      let idle = 0
      let i = 0
      for (; i < 20000 && idle < 2; i++) {
        h.frames.step()
        if (picks) {
          picking = true
          r.pick(10, 10) // the pointer over the canvas's corner: the shared ray aimed there
          picking = false
        }
        idle = vi.getTimerCount() === 0 ? idle + 1 : 0
        vi.advanceTimersByTime(1)
      }
      expect(i).toBeLessThan(20000) // the search ended
      h.frames.run(400)
      return { camera: r.getCamera(), judged }
    } finally {
      for (const s of spies) s.mockRestore()
      r.dispose()
      vi.useRealTimers()
    }
  }
  const thing = new THREE.Object3D()
  const nowhere = new THREE.Vector3()
  const junk = (n: number, from: number, by: number): THREE.Intersection[] =>
    Array.from({ length: n }, (_, i) => ({ distance: from + by * i, point: nowhere, object: thing }) as THREE.Intersection)
  const lineHit = (e: THREE.Mesh, at: THREE.Vector3): THREE.Intersection => ({ distance: 1e-4, point: at.clone(), object: e }) as THREE.Intersection

  // Line e first, then more hits than a step holds before the buildings: the nearest-building scan yields last.
  const nodeScan = (n: number): Serve => (real, e, at) => [lineHit(e, at), ...junk(n, 2e-4, 1e-9), ...real]
  // More hits than a step holds before line e: the line scan yields last.
  const edgeScan = (n: number): Serve => (real, e, at) => [...junk(n, 1e-9, 1e-9), lineHit(e, at), ...real]
  // Line e and the buildings, then two runs behind them interleaved: the merge yields last.
  const merge = (n: number): Serve => (real, e, at) => [lineHit(e, at), ...real, ...junk(n, 1e6, 2), ...junk(n, 1e6 + 1, 2)]

  it('the line tested on the ray it was cast on decides the look: hidden behind it everywhere, the camera lands elsewhere', () => {
    const plain = landing(nodeScan(3100), false)
    const hidden = landing(nodeScan(3100), false, 'all')
    expect(plain.judged).toBeGreaterThan(0)
    expect(near(plain.camera, hidden.camera)).toBe(false)
  }, 120_000) // two whole searches, each hit served through the spies: 20 to 34 s on the runners

  it.each([
    ['the nearest-building scan', nodeScan, 3100], ['the nearest-building scan', nodeScan, 3700], ['the nearest-building scan', nodeScan, 4300],
    ['the line scan', edgeScan, 3100], ['the line scan', edgeScan, 3700], ['the line scan', edgeScan, 4300],
    ['the merge', merge, 1600], ['the merge', merge, 1900], ['the merge', merge, 2200],
  ] as const)('%s yielding before the line is tested (%i hits): a pick between every two steps changes no landing', (_, serve, n) => {
    const still = landing(serve(n), false)
    const picked = landing(serve(n), true)
    expect(picked.judged).toBeGreaterThan(0)
    expectNear(picked.camera, still.camera)
  }, 120_000)
})

describe("Round 15, the lead's survivors: the sort of a probe's hits", () => {
  it('three runs, the last one odd: no hit is lost in the merge, so the building at its end still shows (sort-odd-run-dropped)', () => {
    const solidOf = (real: THREE.Intersection[]): THREE.Intersection[] =>
      real.filter((h) => typeof h.object.userData.nodeId === 'string' || Array.isArray(h.object.userData.slabIds)).slice(0, 1)
    const land = (serve: (real: THREE.Intersection[]) => THREE.Intersection[]): Cam => {
      fakeTimers()
      const { r } = setup(800, Infinity, Infinity)
      const cast = THREE.Raycaster.prototype.intersectObjects
      const spy = vi.spyOn(THREE.Raycaster.prototype, 'intersectObjects').mockImplementation(function (this: THREE.Raycaster, ...a: Parameters<typeof cast>) {
        return serve(cast.apply(this, a))
      } as typeof cast)
      try {
        void r.frame(['e'], true) // the search whole in the framing's own task
        h.frames.run(400)
        return r.getCamera()
      } finally {
        spy.mockRestore()
        r.dispose()
        vi.useRealTimers()
      }
    }
    const thing = (d: number): THREE.Intersection => ({ distance: d, point: new THREE.Vector3(), object: new THREE.Object3D() }) as THREE.Intersection
    const alone = land((real) => solidOf(real)) // each ray: the building it meets first
    const none = land(() => []) // each ray: nothing (no end shows)
    expect(near(alone, none)).toBe(false) // the building a ray meets decides the look
    // Runs [3], [2], [1, building]: merged two by two, the odd third run carried over and merged next.
    const runs = land((real) => [thing(3e-3), thing(2e-3), thing(1e-3), ...solidOf(real)])
    expectNear(runs, alone)
  })

  /**
   * The line framed, the first two probe rays (the search's look at the line's two ends: the first look shows both, so
   * those are all it casts) crowded with `crowd()` behind their real hits, a step a slice: the frames until the search
   * ends, and where the camera lands.
   */
  const crowded = (crowd: () => THREE.Intersection[]): { frames: number; camera: Cam } => {
    fakeTimers()
    const { r } = setup(800, 0, 0)
    const cast = THREE.Raycaster.prototype.intersectObjects
    let served = 0
    const spy = vi.spyOn(THREE.Raycaster.prototype, 'intersectObjects').mockImplementation(function (this: THREE.Raycaster, ...a: Parameters<typeof cast>) {
      const real = cast.apply(this, a)
      if (served >= 2) return real
      served++
      return [...real, ...crowd()]
    } as typeof cast)
    try {
      void r.frame(['e'], true)
      let frames = 0
      let idle = 0
      for (; frames < 20000 && idle < 2; frames++) {
        h.frames.step()
        idle = vi.getTimerCount() === 0 ? idle + 1 : 0
        vi.advanceTimersByTime(1)
      }
      expect(served).toBe(2) // both crowded
      expect(frames).toBeLessThan(20000) // the search ended
      h.frames.run(400)
      return { frames, camera: r.getCamera() }
    } finally {
      spy.mockRestore()
      r.dispose()
      vi.useRealTimers()
    }
  }

  it('20000 hits at one distance, as three gives them sorted: one run, sorted no slower than 20000 at different distances (sort-run-ties-split)', () => {
    const thing = new THREE.Object3D()
    const tied = crowded(() => Array.from({ length: 20000 }, () => ({ distance: 1e6, point: new THREE.Vector3(), object: thing }) as THREE.Intersection))
    const apart = crowded(() => Array.from({ length: 20000 }, (_, i) => ({ distance: 1e6 + i, point: new THREE.Vector3(), object: thing }) as THREE.Intersection))
    expect(tied.frames).toBe(apart.frames) // the camera lands on the same frame
    expectNear(tied.camera, apart.camera)
  }, 120_000)

  it('20000 hits in falling order (20000 runs): no step of the sort reads more hits than the units it spent, and the search lands where it does without them (sort-scan-free, sort-merge-free)', () => {
    const plain = (): Cam => {
      fakeTimers()
      const { r } = setup(800, Infinity, Infinity)
      try {
        void r.frame(['e'], true)
        h.frames.run(400)
        return r.getCamera()
      } finally {
        r.dispose()
        vi.useRealTimers()
      }
    }
    const still = plain()
    const steps: { units: number; reads: number }[] = []
    let reads = 0
    fakeTimers()
    const { r } = setup(800, Infinity, Infinity, { lookStep: (u) => { steps.push({ units: u, reads }); reads = 0 } })
    const thing = new THREE.Object3D()
    const crowd = Array.from({ length: 20000 }, (_, i) => {
      const out = { point: new THREE.Vector3(), object: thing } as THREE.Intersection
      Object.defineProperty(out, 'distance', { get: () => { reads++; return 1e6 + 20000 - i } })
      return out
    })
    const cast = THREE.Raycaster.prototype.intersectObjects
    let served = 0
    let on = false
    const spy = vi.spyOn(THREE.Raycaster.prototype, 'intersectObjects').mockImplementation(function (this: THREE.Raycaster, ...a: Parameters<typeof cast>) {
      const real = cast.apply(this, a)
      if (!on || served >= 3) return real
      served++
      return [...real, ...crowd]
    } as typeof cast)
    try {
      steps.length = 0
      on = true
      void r.frame(['e'], true) // the search whole in the framing's own task
      on = false
      expect(served).toBeGreaterThan(0)
      // Each unit of the sort, finding the runs or merging them, reads at most the two hits it compares.
      expect(steps.filter((s) => s.reads > 2 * s.units)).toEqual([])
      expect(steps.filter((s) => s.reads > 0).length).toBeGreaterThan(15) // the merge's passes spread over steps
      expect(Math.max(...steps.map((s) => s.units))).toBeLessThanOrEqual(LOOK_UNITS)
      h.frames.run(400)
      expectNear(r.getCamera(), still) // the crowd, behind every building, changed no pick
    } finally {
      spy.mockRestore()
      r.dispose()
      vi.useRealTimers()
    }
  }, 120_000)
})

describe("Round 15, the lead's ruling: the framing is at rest (motionState's framedAt) only once nothing of it is left to come", () => {
  /** What the page shows of the names: each label's object shown or not, and its element's style (place, nudge, opacity). */
  const names = (): string => {
    const out: string[] = []
    sceneOf().traverse((o) => {
      const x = o as THREE.Object3D & { isCSS2DObject?: boolean; element?: HTMLElement }
      if (x.isCSS2DObject && x.element) out.push(`${x.visible ? 1 : 0}${x.element.style.cssText}`)
    })
    return out.join('|')
  }
  const framed = (r: ThreeRenderer): boolean => r.motionState().framedAt !== null
  const held = (r: ThreeRenderer): string | null => r.motionState().restHeld
  /**
   * Frame by frame, each with the task it queued, until two frames in a row leave no timer and say framed (a flight
   * queues no timer: it runs on frames): what framed said after each, the camera and the names then. Then 400 frames
   * more: where they all end.
   */
  const watch = (r: ThreeRenderer): { looks: Array<{ framed: boolean; held: string | null; camera: Cam; names: string }>; camera: Cam; names: string } => {
    const looks: Array<{ framed: boolean; held: string | null; camera: Cam; names: string }> = []
    let idle = 0
    for (let i = 0; i < 3000 && idle < 2; i++) {
      h.frames.step()
      idle = vi.getTimerCount() === 0 && framed(r) ? idle + 1 : 0
      vi.advanceTimersByTime(1)
      looks.push({ framed: framed(r), held: held(r), camera: r.getCamera(), names: names() })
    }
    h.frames.run(400)
    vi.advanceTimersByTime(1000)
    h.frames.run(400)
    return { looks, camera: r.getCamera(), names: names() }
  }
  /**
   * Every look that said framed shows the camera and the names where they end; the last one says framed. Each look not
   * framed names what held it off (restHeld), and none framed names anything.
   */
  const restsOnlyAtTheEnd = (w: ReturnType<typeof watch>, r: ThreeRenderer): void => {
    const early = w.looks.findIndex((l) => l.framed && (!near(l.camera, w.camera) || l.names !== w.names))
    expect(early, 'a frame said framed with the camera or a name still to move').toBe(-1)
    expect(w.looks.filter((l) => l.framed !== (l.held === null)).map((l) => l.held)).toEqual([])
    expect(framed(r)).toBe(true)
    expect(held(r)).toBeNull()
  }
  const heldBy = (w: ReturnType<typeof watch>): string[] => [...new Set(w.looks.map((l) => l.held).filter((x): x is string => x !== null))].sort()

  it("a line's framing searched a slice a frame and flown to: never framed until the flight has landed on the search's look, the names placed", () => {
    fakeTimers()
    let steps = 0
    const { r } = setup(1200, 0, 0, { lookUnits: 64, lookStep: () => { steps++ } })
    try {
      settleAll()
      h.frames.run(400)
      expect(framed(r)).toBe(true)
      const from = r.getCamera()
      void r.frame(['e'], false)
      expect(framed(r)).toBe(false) // asked for: a frame is to come
      expect(['flight', 'looking']).toContain(held(r)) // the search under way (its first slice still to come), or the flight it set off
      const w = watch(r)
      expect(heldBy(w)).toEqual(expect.arrayContaining(['flight', 'looking']))
      expect(steps).toBeGreaterThan(20) // the search was spread over many slices
      expect(w.looks.filter((l) => !l.framed).length).toBeGreaterThan(20)
      expect(near(w.camera, from)).toBe(false) // the camera flew
      restsOnlyAtTheEnd(w, r)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it('a resize: not framed while its size has yet to hold (the settle check to come), framed once that check is done and the camera re-aimed', () => {
    fakeTimers()
    const { r, resize } = setup(1200, Infinity, 5)
    try {
      void r.frame(['e'], true)
      settleAll()
      h.frames.run(400)
      expect(framed(r)).toBe(true)
      resize(800)
      expect(framed(r)).toBe(false)
      h.frames.run(200) // the frames of the resize drawn, the settle's timer not yet run
      expect(vi.getTimerCount()).toBeGreaterThan(0)
      expect(framed(r)).toBe(false)
      expect(held(r)).toBe('settle')
      const w = watch(r)
      restsOnlyAtTheEnd(w, r)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it("a building's rise after an edit: not framed while it rises, framed on a frame after it has ended", () => {
    fakeTimers()
    const { r } = setup(1200, Infinity, 5)
    try {
      settleAll()
      h.frames.run(400)
      expect(framed(r)).toBe(true)
      r.animateChanges({ rise: ['p'], pulse: [] })
      expect(framed(r)).toBe(false)
      let rising = 0
      for (let i = 0; i < 400 && r.drawnCounts().changing > 0; i++) {
        h.frames.step()
        rising++
        if (r.drawnCounts().changing > 0) {
          expect(framed(r)).toBe(false)
          expect(held(r)).toBe('changes')
        }
      }
      expect(rising).toBeGreaterThan(10)
      restsOnlyAtTheEnd(watch(r), r)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it('a frame asked for (a capture, a hover, a panel moved): not framed until a frame drawn after it has found the framing at rest', () => {
    fakeTimers()
    const { r } = setup(1200, Infinity, 5)
    try {
      settleAll()
      h.frames.run(400)
      expect(framed(r)).toBe(true)
      const was = r.motionState().framedAt
      h.frames.run(10)
      expect(r.motionState().framedAt).toBe(was) // no frame asked for: the same rest
      r.requestFrame()
      expect(framed(r)).toBe(false)
      expect(held(r)).toBe('frame') // nothing under way: a frame still to come
      h.frames.step()
      expect(held(r)).toBeNull()
      const at = r.motionState().framedAt
      expect(at).toBe(r.drawnCounts().frames) // the frame drawn after it found the rest: a rest of its own
      expect(at).toBeGreaterThan(was as number)
      h.frames.run(10) // the frames the loop draws on before it sleeps find the same rest
      expect(r.drawnCounts().frames).toBeGreaterThan(at as number)
      expect(r.motionState().framedAt).toBe(at)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it('a flight to a pose: not framed until it has landed there', () => {
    fakeTimers()
    const { r } = setup(1200, Infinity, 5)
    try {
      settleAll()
      h.frames.run(400)
      void r.flyTo({ pos: [30, 60, 90], target: [5, 0, 0] }, false)
      expect(framed(r)).toBe(false)
      expect(held(r)).toBe('flight')
      const w = watch(r)
      expect(w.looks.filter((l) => !l.framed).length).toBeGreaterThan(10)
      expectNear(w.camera, { pos: [30, 60, 90], target: [5, 0, 0] })
      restsOnlyAtTheEnd(w, r)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it('a panel over the names: not framed on the frame that hid them (held off by the names), framed on one after it that moved none', () => {
    fakeTimers()
    const { r } = setup(1200, Infinity, 5)
    try {
      settleAll()
      h.frames.run(400)
      expect(framed(r)).toBe(true)
      const shown = names()
      expect(shown).toContain('1') // some name shows
      const cover = document.createElement('section')
      cover.getBoundingClientRect = () => ({ left: 0, top: 0, right: 5000, bottom: 5000, width: 5000, height: 5000, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
      r.setPanels([cover])
      expect(held(r)).toBe('frame')
      h.frames.step()
      expect(names()).not.toBe(shown) // the names under it went
      expect(held(r)).toBe('names')
      expect(framed(r)).toBe(false)
      restsOnlyAtTheEnd(watch(r), r)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })
})

describe("Round 15, the lead's ruling: every start of a flight, a change, a look or a settle wakes the loop in its own task", () => {
  /**
   * The wake invariant. framingQuiet's flight and change terms and motionState's check of framingQuiet on framedAt add
   * nothing while it holds (each kept as a guard): whatever begins something the rest waits on, or ends what held the
   * rest off, asks for a frame in the same task, so restAt is null and the very next frame is drawn. Reduced motion is
   * on, so nothing loops: the loop is asleep before each act, and a missing wake cannot hide behind a running loop.
   * A NEW ENTRY POINT GETS A ROW IN THIS TABLE. (The viewer's ends of a flight, endTour and cancelActions, reach the
   * renderer only through stopFlight: their rows are in createWorldViewer.test's "cancel stops the camera flight".)
   */
  interface Ctx { r: ThreeRenderer; resize: (w: number) => void; ratio: () => void }
  const framed = (r: ThreeRenderer): boolean => r.motionState().framedAt !== null
  const held = (r: ThreeRenderer): string | null => r.motionState().restHeld
  const drawn = (r: ThreeRenderer): number => r.drawnCounts().frames
  /** Frames alone, no task run (a settle or a slice queued stays queued), until three in a row draw nothing. */
  const sleep = (r: ThreeRenderer): void => {
    let still = 0
    for (let i = 0; i < 300 && still < 3; i++) {
      const n = drawn(r)
      h.frames.step()
      still = drawn(r) === n ? still + 1 : 0
    }
    expect(still, 'the loop slept').toBe(3)
  }
  /**
   * The line framed at 800 by 600 and at rest, the screen's pixel-ratio query answered by hand (`ratio`: the window
   * dragged onto a 2x display).
   */
  const base = (over: Partial<Opts> = {}, reducedMotion = true): Ctx => {
    fakeTimers()
    const heard: Array<() => void> = []
    vi.stubGlobal('matchMedia', (media: string) => ({
      media,
      matches: true,
      addEventListener: (_: string, f: () => void) => { heard.push(f) },
      removeEventListener: () => undefined,
    }))
    const { r, resize } = setup(800, Infinity, 0, { reducedMotion, ...over })
    void r.frame(['e'], true)
    settleAll()
    h.frames.run(400)
    expect(framed(r)).toBe(true)
    return { r, resize, ratio: () => { vi.stubGlobal('devicePixelRatio', 2); heard[heard.length - 1]() } }
  }
  /**
   * As base, a step a slice, then a card opened: the kept look's check fails (every probe ray meets a building that is
   * no end first, until the search begins) and a search is under way.
   */
  const searching = (reducedMotion = true): Ctx => {
    let searched = 0
    let blocking = false
    const block = new THREE.Object3D()
    block.userData.nodeId = 'nowhere'
    const cast = THREE.Raycaster.prototype.intersectObjects
    vi.spyOn(THREE.Raycaster.prototype, 'intersectObjects').mockImplementation(function (this: THREE.Raycaster, ...a: Parameters<typeof cast>) {
      const real = cast.apply(this, a)
      return blocking ? [{ distance: 1e-6, point: new THREE.Vector3(), object: block } as THREE.Intersection, ...real] : real
    } as typeof cast)
    const c = base({ lookUnits: 1, lookSearch: () => { searched++; blocking = false } }, reducedMotion)
    searched = 0
    blocking = true
    c.r.setCardReserve(380, 100)
    for (let i = 0; i < 3000 && searched === 0; i++) cycle(1)
    expect(searched).toBe(1)
    expect(held(c.r)).toBe('looking')
    return c
  }
  const settleTask = (c: Ctx): void => {
    expect(held(c.r)).toBe('settle')
    vi.advanceTimersByTime(BUFFER_SETTLE_MS)
  }

  it.each<[string, () => Ctx, (c: Ctx) => void, ((c: Ctx) => void)?]>([
    ['frame: a building framed', base, (c) => { void c.r.frame(['p'], false) }],
    ['overview', base, (c) => { void c.r.overview(false) }],
    ['flyTo', base, (c) => { void c.r.flyTo({ pos: [0, 80, 200], target: [0, 0, 0] }, false) }],
    ["reframe: the card's box", base, (c) => c.r.setCardReserve(380, 100)],
    ["reframe: the legend's reserve", base, (c) => c.r.setRightReserve(200)],
    ["reframe: the ask bar's reserve", base, (c) => c.r.setBottomReserve(120)],
    ['draw: the world drawn again', base, (c) => c.r.draw(model(), smallText(), false)],
    ['setExploded', base, (c) => c.r.setExploded('p')],
    ["aimAt: a search's last slice lands on its look", () => searching(), (c) => {
      for (let i = 0; i < 20000 && held(c.r) === 'looking'; i++) cycle(1)
      expect(held(c.r)).not.toBe('looking')
    }],
    ['the resize observer', base, (c) => c.resize(700)],
    ["settleCheck: a resize's settle, the size held", base, settleTask, (c) => c.resize(700)],
    ["onRatio: the screen's pixel ratio changed", base, (c) => c.ratio()],
    ['settleCheck: a settle onRatio put off', base, settleTask, (c) => { c.resize(700); sleep(c.r); c.ratio() }],
    ['setTier', base, (c) => c.r.setTier('low')],
    ['settleCheck: a settle setTier put off', base, settleTask, (c) => { c.resize(700); sleep(c.r); c.r.setTier('low') }],
    ['animateChanges', base, (c) => c.r.animateChanges({ rise: ['p'], pulse: [] })],
    ['keepGhosts', base, (c) => c.r.keepGhosts(['p'])],
    ['stopFlight: a search under way, the loop asleep', () => searching(), (c) => c.r.stopFlight()],
  ])('%s, the loop asleep: not framed after it, the next frame drawn, framed again once it is done', (_, arrange, act, before) => {
    const c = arrange()
    try {
      before?.(c)
      sleep(c.r)
      const at = drawn(c.r)
      act(c)
      expect(drawn(c.r), 'nothing drawn in the act').toBe(at)
      expect(framed(c.r)).toBe(false)
      h.frames.step()
      expect(drawn(c.r), "the next frame was asked for in the act's own task").toBe(at + 1)
      settleAll()
      h.frames.run(400)
      vi.advanceTimersByTime(1000)
      settleAll()
      h.frames.run(50)
      expect(held(c.r)).toBeNull()
      expect(c.r.motionState().framedAt).toBeGreaterThan(at)
    } finally {
      c.r.dispose()
      vi.useRealTimers()
    }
  })

  /**
   * The lead's ruling on the equivalent mutants (framed-no-recheck, quiet-no-changes, quiet-no-flying), test 2: from the
   * rest (restAt set, nothing holding it off, the loop asleep), each start site ends the rest in the act's own task,
   * before any frame runs. r13's table of start sites names these rows (and r15wake's, for the flights). A panel's
   * change is shown to reach the look's check (lineShot's search under way: 'looking'), the rest by what holds it off.
   */
  // A2.1 FROM-REST ROWS
  it.each<[string, (c: Ctx) => void, string | null]>([
    ['reframe', (c) => c.r.setCardReserve(380, 100), 'looking'],
    ['the resize observer', (c) => c.resize(700), null],
    ['keepGhosts', (c) => c.r.keepGhosts(['p']), null],
    ['animateChanges', (c) => c.r.animateChanges({ rise: ['p'], pulse: ['q'] }), null],
  ])("A2.1 start sites, %s from the rest: restAt null in the act's own task, before any frame", (_, act, holds) => {
    const c = base()
    try {
      sleep(c.r)
      expect(c.r.motionState().restAt, 'at rest before the act').not.toBeNull()
      expect(held(c.r)).toBeNull()
      const at = drawn(c.r)
      act(c)
      expect(drawn(c.r), 'nothing drawn in the act').toBe(at)
      expect(c.r.motionState().restAt, "the rest ended in the act's own task").toBeNull()
      if (holds) expect(held(c.r)).toBe(holds)
    } finally {
      c.r.dispose()
      vi.useRealTimers()
    }
  })
  // A2.1 END OF ROWS

  /**
   * The same ruling, for the start sites reached only with the rest already ended: a search's (lookSlice's settle,
   * aimAt's refit, the rig's glide), a framing's flight or search (draw's and setExploded's reissue) and a settle's (its
   * own re-arm and check, onRatio's and setTier's settle put off). Through every frame and task of each, and after each
   * act, whatever of a search, a flight, a settle or a change holds the rest off, restAt is null.
   */
  interface Watch { seen: Record<string, number>; check: (what: string) => void; step: (n: number, what: string) => void }
  const watchEnded = (c: Ctx): Watch => {
    const seen: Record<string, number> = {}
    const check = (what: string): void => {
      const m = c.r.motionState()
      if (m.restHeld === 'looking' || m.restHeld === 'flight' || m.restHeld === 'settle' || m.restHeld === 'changes') {
        seen[m.restHeld] = (seen[m.restHeld] ?? 0) + 1
        expect(m.restAt, `${what}: held by ${m.restHeld}`).toBeNull()
      }
    }
    const step = (n: number, what: string): void => {
      for (let i = 0; i < n; i++) {
        h.frames.step()
        check(`${what}, frame ${i}`)
        vi.advanceTimersByTime(1)
        check(`${what}, task ${i}`)
      }
    }
    return { seen, check, step }
  }

  // A2.1 ENDED ROWS
  it.each<[string, () => Ctx, (c: Ctx, w: Watch) => void, string]>([
    ['a search under way', () => searching(), (c, w) => {
      w.check('searching')
      w.step(5, 'the search')
      c.r.draw(model(), smallText(), false) // draw's reissue: the framing searching
      w.check('draw')
      w.step(5, 'after draw')
      c.r.setExploded('p') // setExploded's reissue
      w.check('setExploded')
      for (let i = 0; i < 20000 && held(c.r) === 'looking'; i++) w.step(1, 'to its end')
    }, 'looking'],
    ['a flight under way', () => base({}, false), (c, w) => {
      void c.r.frame(['p'], false)
      w.check('frame')
      w.step(3, 'the flight')
      c.r.draw(model(), smallText(), false) // draw's reissue: the framing flying
      w.check('draw')
      w.step(3, 'after draw')
      c.r.setExploded('p') // setExploded's reissue
      w.check('setExploded')
      for (let i = 0; i < 3000 && held(c.r) !== null; i++) w.step(1, 'to its end')
    }, 'flight'],
    ['a settle pending', () => base(), (c, w) => {
      c.resize(700)
      w.check('resized')
      for (let i = 0; i < 20; i++) {
        h.frames.step() // frames alone: the settle waits for its time
        w.check(`frame alone ${i}`)
      }
      c.ratio() // onRatio, the settle owed: put off
      w.check('onRatio')
      c.r.setTier('low') // setTier, the settle owed: put off
      w.check('setTier')
      vi.advanceTimersByTime(BUFFER_SETTLE_MS) // the fit, and the check armed in a task of its own
      w.check('the fit')
      w.step(400, 'the check and after')
    }, 'settle'],
  ])("A2.1 start sites reached only with the rest ended, %s: restAt null whenever a search, a flight, a settle or a change holds the rest off", (_, arrange, act, holds) => {
    const c = arrange()
    try {
      const w = watchEnded(c)
      act(c, w)
      expect(w.seen[holds] ?? 0, `the row was held by ${holds}`).toBeGreaterThan(0)
    } finally {
      c.r.dispose()
      vi.useRealTimers()
    }
  })
  // A2.1 END OF ROWS

  it('a hand on the camera too small for the controls to see, during a search with the loop running: the search drops, framed on a frame after it, never on one before', () => {
    const c = searching(false)
    try {
      const from = drawn(c.r)
      for (let i = 0; i < 30; i++) {
        cycle(1)
        expect(held(c.r)).toBe('looking') // quiet-no-looking: framed while the search went on
        expect(framed(c.r)).toBe(false)
      }
      const at = drawn(c.r)
      expect(at - from).toBeGreaterThan(20) // frames were drawn during the search (the edges' packets loop)
      cameraOf().position.x += 1e-4 // under POSE_STILL (OrbitControls' change too): the frame that finds it is not `moving`
      const hand = cameraOf().position.clone()
      for (let i = 0; i < 30 && !framed(c.r); i++) h.frames.step()
      expect(held(c.r)).toBeNull()
      // rest-no-quiet: a rest counted from a frame during the search (none of them `moving`) would date from before
      expect(c.r.motionState().framedAt).toBeGreaterThan(at)
      expect(cameraOf().position.distanceTo(hand)).toBeLessThan(1e-9) // the dropped search moved nothing
    } finally {
      c.r.dispose()
      vi.useRealTimers()
    }
  })

  /** The overview landed at once (reduced motion), its tasks run. */
  const atOverview = (): Ctx => {
    const c = base()
    void c.r.overview(false)
    settleAll()
    return c
  }

  // A cause pin, not a guard of the fix: it pins what OrbitControls r160 does (the cause found in Round 15), so a three
  // that stops doing it shows here. The fix's guards are the test below and the glide tests after it.
  it("cause pin: real OrbitControls at the overview's pose: update() answers a change on every call while the pose stands still (its clamp of the target rounds)", () => {
    const c = atOverview()
    try {
      const { pos, target } = c.r.getCamera()
      const eye = new THREE.PerspectiveCamera(55, 800 / 600, 0.1, 5000)
      eye.position.set(pos[0], pos[1], pos[2])
      const controls = new OrbitControls(eye, document.createElement('div'))
      try {
        controls.enableDamping = true
        controls.target.set(target[0], target[1], target[2])
        controls.update() // the first, from no last pose
        const p0 = eye.position.clone()
        const t0 = controls.target.clone()
        const q0 = eye.quaternion.clone()
        const answers: boolean[] = []
        for (let i = 0; i < 10; i++) answers.push(controls.update())
        expect(answers).toEqual(new Array(10).fill(true))
        expect(eye.position.distanceTo(p0)).toBeLessThan(1e-9)
        expect(controls.target.distanceTo(t0)).toBeLessThan(1e-9)
        expect(8 * (1 - Math.abs(eye.quaternion.dot(q0)))).toBeLessThan(1e-12)
      } finally {
        controls.dispose()
      }
    } finally {
      c.r.dispose()
      vi.useRealTimers()
    }
  })

  it('the overview landed, the camera standing still there: framed, and the loop sleeps within SETTLE_FRAMES frames of the frame that found it at rest', () => {
    const c = atOverview()
    try {
      for (let i = 0; i < 300 && !framed(c.r); i++) cycle(1)
      expect(framed(c.r)).toBe(true)
      const restFrame = c.r.motionState().framedAt as number
      sleep(c.r)
      expect(drawn(c.r) - restFrame).toBeLessThanOrEqual(SETTLE_FRAMES)
      expect(held(c.r)).toBeNull()
    } finally {
      c.r.dispose()
      vi.useRealTimers()
    }
  })

  /**
   * The lead's damping ruling: the glide after a drag is not cut off. Real OrbitControls (damping on, its share by the
   * frame's time): a drag released at speed at 6.5 units from the target (near minDistance, 6, where a unit is the most
   * pixels), then frames until the framing is at rest and, with reduced motion on (nothing looping), the loop sleeps.
   * What is left of the glide is then under half a pixel: the pose there (at sleep; with reduced motion off, where the
   * packets loop on and the loop never sleeps, on the frame that found the rest) is within half a pixel of the pose after
   * 600 more updates, and the first frame of a wake 5 s later (an update with a share near 1, which spends all that is
   * left) moves it less than half a pixel. Half a pixel of the tallest view
   * drawn, 2880 px, as viewMath's POSE_STILL counts it. Before the ruling the loop slept with about 2.3e-3 units of a pan
   * left (2 half pixels there), spent in one jump on the next wake. With reduced motion on and off: the renderer's
   * controls (caught as they are made) have damping on and a share past 0 when the hand lets go, either way.
   */
  /** base, with the renderer's OrbitControls caught as it is made (the one whose listeners were added then). */
  const withControls = (reducedMotion: boolean): { c: Ctx; controls: OrbitControls | undefined } => {
    // The spy calls through.
    const made = vi.spyOn(THREE.EventDispatcher.prototype, 'addEventListener')
    try {
      const c = base({}, reducedMotion)
      return { c, controls: (made.mock.contexts as unknown[]).find((x): x is OrbitControls => x instanceof OrbitControls) }
    } finally {
      made.mockRestore()
    }
  }
  const glideAfterDrag = (button: 0 | 2, reducedMotion: boolean): void => {
    const { c, controls } = withControls(reducedMotion)
    try {
      expect(controls, 'the renderer made its OrbitControls').toBeDefined()
      // Frames until the framing is at rest, and with reduced motion on (nothing looping) until the loop sleeps. With it
      // off the packets and the fog loop on and the loop never sleeps: the rest is the frame that found the camera still.
      const rest = (what: string): void => {
        for (let i = 0; i < 600 && !framed(c.r); i++) h.frames.step()
        expect(framed(c.r), what).toBe(true)
        if (reducedMotion) sleep(c.r)
      }
      void c.r.flyTo({ pos: [0, 2.5, 6], target: [0, 0, 0] }, true)
      settleAll()
      rest('at rest before the drag')
      const canvas = c.r.canvas
      Object.defineProperty(canvas, 'clientWidth', { configurable: true, value: 800 })
      Object.defineProperty(canvas, 'clientHeight', { configurable: true, value: 600 })
      canvas.setPointerCapture = (): void => {}
      canvas.releasePointerCapture = (): void => {}
      const move = (type: string, x: number): void => {
        const e = (): PointerEvent => new PointerEvent(type, { pointerId: 1, button, clientX: x, clientY: 300, pointerType: 'mouse', bubbles: true })
        if (type === 'pointermove') canvas.ownerDocument.dispatchEvent(e())
        canvas.dispatchEvent(e())
      }
      const before = c.r.getCamera()
      move('pointerdown', 300)
      for (let k = 1; k <= 8; k++) { move('pointermove', 300 + k * 12); h.frames.step() } // 12 px a frame, then let go
      move('pointerup', 396)
      expect(controls?.enableDamping, 'damping on at release').toBe(true)
      expect(controls?.dampingFactor, 'a share past 0 at release').toBeGreaterThan(0)
      expect(controls?.autoRotate, 'no opening turn').toBe(false)
      expect(framed(c.r), 'the release asked for a frame').toBe(false)
      rest('the glide came to rest') // the pose is taken there: at sleep, or on the frame that found the rest
      const at = c.r.getCamera()
      const d = Math.hypot(at.pos[0] - at.target[0], at.pos[1] - at.target[1], at.pos[2] - at.target[2])
      expect(d).toBeGreaterThan(6)
      expect(d).toBeLessThan(7)
      expect(Math.hypot(...before.pos.map((v, k) => v - at.pos[k])), 'the drag moved the camera').toBeGreaterThan(0.1)
      const halfPx = d * Math.tan(THREE.MathUtils.degToRad(cameraOf().fov / 2)) / 2880
      const away = (b: { pos: number[]; target: number[] }): number =>
        Math.max(Math.hypot(...b.pos.map((v, k) => v - at.pos[k])), Math.hypot(...b.target.map((v, k) => v - at.target[k])))
      if (reducedMotion) {
        h.frames.advance(5000)
        c.r.requestFrame()
        h.frames.step()
        expect(away(c.r.getCamera()), 'the first frame of a later wake').toBeLessThan(halfPx)
      }
      for (let i = 0; i < 600; i++) { c.r.requestFrame(); h.frames.step() }
      expect(away(c.r.getCamera()), 'the pose after 600 more updates').toBeLessThan(halfPx)
      // The harness's watch of the share (each read with damping off fails the test as it ends) saw the loop's reads.
      expect(dampingWatch.reads, "the watch saw the glide's share read").toBeGreaterThan(600)
    } finally {
      c.r.dispose()
      vi.useRealTimers()
    }
  }

  it.each([
    ['pan', 'on', 2, true],
    ['turn', 'on', 0, true],
    ['pan', 'off', 2, false],
    ['turn', 'off', 0, false],
  ] as Array<[string, string, 0 | 2, boolean]>)('a %s released at speed (real OrbitControls, damping on; reduced motion %s): at rest, and asleep when nothing loops, with under half a pixel of its glide left', (_, __, button, reducedMotion) => {
    glideAfterDrag(button, reducedMotion)
  })

  /**
   * The lead's ruling on the damping check: halt (a flight's start spends the drag's glide at once) is the one writer
   * that turns damping off, for its own update. It turns it on again however that update ends: here the update throws
   * (a flight begun from a drag's glide). Damping is on after it, and the frames after read the glide's share with
   * damping on (the harness fails a test whose loop read it with damping off).
   */
  it.each([true, false])("halt's update throws (reduced motion %s): damping is on again, and the loop's frames after read the share with it on", (reducedMotion) => {
    const { c, controls } = withControls(reducedMotion)
    try {
      expect(controls, 'the renderer made its OrbitControls').toBeDefined()
      const oc = controls as OrbitControls
      let during: boolean | undefined
      const update = vi.spyOn(oc, 'update').mockImplementationOnce(() => {
        during = oc.enableDamping
        throw new Error('update failed')
      })
      expect(() => c.r.flyTo({ pos: [0, 2.5, 6], target: [0, 0, 0] }, true), 'the throw reaches the caller').toThrow('update failed')
      expect(update).toHaveBeenCalledTimes(1)
      expect(during, 'halt turned damping off for its update').toBe(false)
      expect(oc.enableDamping, 'and on again as the update threw').toBe(true)
      const reads = dampingWatch.reads
      for (let i = 0; i < 20; i++) { c.r.requestFrame(); h.frames.step() }
      expect(dampingWatch.reads, "the loop's frames after read the share").toBeGreaterThan(reads)
      expect(dampingWatch.off, 'none with damping off').toEqual([])
      void c.r.flyTo({ pos: [0, 2.5, 6], target: [0, 0, 0] }, true) // a flight after it halts as ever
      expect(oc.enableDamping).toBe(true)
    } finally {
      c.r.dispose()
      vi.useRealTimers()
    }
  })
})

describe("M1b, the lead's survivor again-no-aim: the probe camera is aimed by its own probe alone, so a probe's ray aimed again after a yield (castSteps's again) is on that probe's aim", () => {
  // The argument, pinned: again() aims the probe camera (endsHidden's aim) and then the shared ray from it. The shared
  // ray is moved between a probe's steps by a pick (Round 15's tests); the probe camera is not: it is written only by
  // endsHidden's aim (its lens, place, up and look) and fitOverviewFrom's far and near (which aim does not set, and a
  // ray's direction does not depend on); the steps of a search are those of the one run under way (sliceOf, from
  // lineShot or lookSlice), a new run only with the one before dropped or begun over (onePose: a fresh endsHidden aims
  // it first); and lens reads the view's size, which onePose checks before every step. So the aim() in again re-aims a
  // camera nothing else has moved. A change to any of these sites makes the first test fail: look at the argument again.
  const ENGINE = join(__dirname, '../../../src/renderer/src/world/engine')
  /** A file's lines, comments blanked (r13's rule), each with the named functions it stands in, outermost first. */
  const read = (file: string): { line: string; at: string }[] => {
    const raw = readFileSync(join(ENGINE, file), 'utf8').replace(/\r\n/g, '\n')
    const lines = raw.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' ')).replace(/(^|[^:'"`\\])\/\/[^\n]*/g, (c, pre: string) => pre + ' '.repeat(c.length - pre.length)).split('\n')
    const NAMED = /^(?:export )?(?:function\*? (\w+)[<(]|const (\w+) = (?:\(|function))/
    return lines.map((l, i) => {
      const names: string[] = []
      let min = l.search(/\S/)
      for (let j = i - 1; j >= 0 && min > 0; j--) {
        const s = lines[j]
        if (!s.trim()) continue
        const ind = s.search(/\S/)
        if (ind >= min) continue
        min = ind
        const m = s.trim().match(NAMED)
        if (m) names.push(m[1] ?? m[2])
      }
      return { line: l.trim(), at: names.filter((n) => n !== 'createThreeRenderer' && n !== 'buildThreeRenderer').reverse().join('.') || '(the renderer)' }
    })
  }
  const sites = (file: string, re: RegExp): string[] => read(file).filter((l) => re.test(l.line)).map((l) => `${l.at}: ${l.line}`)

  it('static: the probe camera is written only by endsHidden\'s aim and the far/near loop, castSteps only reads its camera, no up is written but the probe\'s, and a search is stepped only from lineShot\'s and lookSlice\'s slices', () => {
    const why = 'the probe camera\'s sites changed: look at the again-no-aim argument (castSteps\'s again) again, then this table'
    expect(sites('threeRenderer.ts', /\bscout\b/).sort(), why).toEqual([
      '(the renderer): const scout = new THREE.PerspectiveCamera(BASE_FOV, 1, camera.near, camera.far)',
      'fitOverviewFrom: for (const cam of [camera, scout]) {',
      'endsHidden.aim: lens(scout, a)',
      'endsHidden.aim: scout.position.copy(eye)',
      'endsHidden.aim: scout.up.copy(camera.up)',
      'endsHidden.aim: scout.lookAt(target)',
      'endsHidden.aim: scout.updateMatrixWorld()',
      'endsHidden: scoutPt.copy(p).project(scout)',
      'endsHidden: const hit = yield* castSteps(scout, x, y, objs, aim)',
    ].sort())
    // The far/near loop writes the planes only.
    const src = read('threeRenderer.ts').map((l) => l.line)
    const loop = src.indexOf('for (const cam of [camera, scout]) {')
    expect(src.slice(loop + 1, loop + 5), why).toEqual(['cam.far = far', 'cam.near = far * NEAR_PER_FAR', 'cam.updateProjectionMatrix()', '}'])
    // castSteps aims the shared ray from its camera and writes nothing of it.
    expect(sites('threeRenderer.ts', /\bcam\b/).filter((s) => s.startsWith('castSteps')).sort(), why).toEqual([
      'castSteps.again: ray.setFromCamera(mouse, cam)',
      'castSteps.cast: ray.setFromCamera(mouse, cam)',
    ])
    // The probe's up is the camera's, and no up in the engine is written but the probe's.
    const ups = readdirSync(ENGINE).filter((f) => f.endsWith('.ts')).flatMap((f) => sites(f, /\.up\.(copy|set|applyQuaternion|applyAxisAngle|applyMatrix4|normalize|negate)\(|\.up\s*=[^=]/).map((s) => `${f} ${s}`))
    expect(ups, why).toEqual(['threeRenderer.ts endsHidden.aim: scout.up.copy(camera.up)'])
    // A search's steps: the run lineShot starts (in its own task) and the run under way (lookSlice), each through
    // sliceOf; onePose steps the run it began, drain only a pick's scans: the ray's (rayHit), and a click's on open
    // ground near a line (lineNear, OF-44 ruling 3), aimed through the click as rayHit's is.
    expect(sites('threeRenderer.ts', /\.next\(\)|(?<!function )\b(sliceOf|drain)[<(]|\blooking = /).sort(), why).toEqual([
      'dropLook: looking = null',
      'drain: const r = run.next()',
      'lineShot: const out = sliceOf(run, t0 + (recheck ? lookSliceMs : lookShotMs), 0)',
      'lineShot: looking = { e, key, run, best: !recheck && !best.shot ? best : null, paused: false, state }',
      'lookSlice: const out = sliceOf(l.run, start + lookSliceMs, 1)',
      'lineNear: return drain(pickOf([{ distance: best.dist, point: best.at, object: best.o } as THREE.Intersection], aim))',
      'lookSlice: looking = null',
      'onePose: const r = run.next()',
      'rayHit: return drain(pickOf(ray.intersectObjects(objs, false), aim))',
      'sliceOf: const r = run.next()',
    ].sort())
    // lineShot drops the search under way before it keeps a new one.
    const at = src.indexOf('looking = { e, key, run, best: !recheck && !best.shot ? best : null, paused: false, state }')
    expect(src[at - 1], why).toMatch(/^dropLook\(\)/)
  })

  it('a search paused inside a crowded probe: no frame or pick between two of its steps moves the probe camera, and once another line is framed no step aims it at the line before', () => {
    fakeTimers()
    let onStep = (): void => {}
    const { r } = setup(800, 0, 0, { lookUnits: 3000, lookStep: () => { onStep() } }, lines())
    const thing = new THREE.Object3D()
    const nowhere = new THREE.Vector3()
    // More hits than a step holds before any real one: a probe's sort and scans run on over steps, each step after the
    // first beginning with again().
    const crowd = Array.from({ length: 3100 }, (_, i) => ({ distance: 1e-9 * (i + 1), point: nowhere, object: thing }) as THREE.Intersection)
    const cast = THREE.Raycaster.prototype.intersectObjects
    const from = THREE.Raycaster.prototype.setFromCamera
    const look = THREE.Object3D.prototype.lookAt
    let picking = false
    let main: THREE.Camera | null = null
    const probeCams = new Set<THREE.Camera>()
    let probed = false
    let phase: 'e' | 'g' = 'e'
    const looks: { o: THREE.Object3D; z: number; phase: 'e' | 'g' }[] = []
    const spies = [
      vi.spyOn(THREE.Raycaster.prototype, 'setFromCamera').mockImplementation(function (this: THREE.Raycaster, ...a: Parameters<typeof from>) {
        if (picking) main = a[1]
        else {
          probeCams.add(a[1])
          probed = true
        }
        return from.apply(this, a)
      } as typeof from),
      vi.spyOn(THREE.Raycaster.prototype, 'intersectObjects').mockImplementation(function (this: THREE.Raycaster, ...a: Parameters<typeof cast>) {
        const real = cast.apply(this, a)
        return picking ? real : [...crowd, ...real]
      } as typeof cast),
      vi.spyOn(THREE.Object3D.prototype, 'lookAt').mockImplementation(function (this: THREE.Object3D, ...a: Parameters<typeof look>) {
        if (main && this !== main && (this as THREE.PerspectiveCamera).isPerspectiveCamera) looks.push({ o: this, z: a[0] instanceof THREE.Vector3 ? a[0].z : (a[2] as number), phase })
        return look.apply(this, a)
      } as typeof look),
    ]
    let probes = 0
    let due = false
    onStep = () => {
      if (phase === 'e' && probed && ++probes >= 2) due = true // the step ended inside a probe's sort or scans
      probed = false
    }
    const probe = (): THREE.PerspectiveCamera | null => (probeCams.size === 1 ? ([...probeCams][0] as THREE.PerspectiveCamera) : null)
    const pose = (): number[] => {
      const s = probe()
      return s ? [...s.matrixWorld.elements, s.fov, s.aspect, s.view?.offsetX ?? 0, s.view?.offsetY ?? 0, s.view?.fullWidth ?? 0, s.view?.fullHeight ?? 0] : []
    }
    try {
      picking = true
      r.pick(10, 10) // the renderer's own camera, learned
      picking = false
      expect(main).not.toBeNull()
      void r.frame(['e'], true)
      let idle = 0
      let i = 0
      let moved = 0
      for (; i < 20000 && idle < 2; i++) {
        const before = pose()
        h.frames.step()
        picking = true
        r.pick(10, 10) // the pointer over the canvas's corner: the shared ray aimed there
        picking = false
        if (pose().some((v, k) => v !== before[k])) moved++
        if (due && phase === 'e') {
          phase = 'g'
          void r.frame(['g'], true) // framed while e's search waits inside a probe
        }
        idle = vi.getTimerCount() === 0 ? idle + 1 : 0
        vi.advanceTimersByTime(1)
      }
      expect(i).toBeLessThan(20000) // the search ended
      expect(phase).toBe('g') // g was framed inside a probe of e's
      expect(probeCams.size).toBe(1) // one probe camera, never the renderer's
      expect([...probeCams][0]).not.toBe(main)
      expect(moved, 'a frame drawn or a pick between two steps of a search moved the probe camera').toBe(0)
      expect(looks.every((l) => l.o === probe())).toBe(true)
      const e = looks.filter((l) => l.phase === 'e')
      const g = looks.filter((l) => l.phase === 'g')
      expect(e.length).toBeGreaterThan(0)
      expect(g.length).toBeGreaterThan(0)
      for (const l of e) expect(l.z).toBeGreaterThan(-150) // e's looks, round z 0
      for (const l of g) expect(l.z, 'a step after g was framed aimed the probe camera at line e: the search before ran on').toBeLessThan(-150)
      h.frames.run(400)
      expect(r.getCamera().target[2]).toBeLessThan(-150) // g's look, e's never landed
    } finally {
      for (const s of spies) s.mockRestore()
      r.dispose()
      vi.useRealTimers()
    }
  }, 120_000) // a whole search, each probe crowded: about Round 15's
})
