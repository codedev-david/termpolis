// threeRenderer: the look plan A2.1 Round 14, each of Codex's Round 14 probes and Opus's Round 13 findings a named test.
// A search is of one view as it is of one pose: a resize that held, or a panel's change, begins it again at the view it
// lands in (Codex R14 High, Opus R13-1), a check queued before its first step included (Codex R14 Medium). The sort of
// a ray's hits is work like any other, a unit a hit spread over steps (Codex R14 Medium, Opus R13-5), and after each of
// its yields the shared ray is aimed again before a hit is judged on it (Codex R14 Medium, Opus R13-2).
// Round 15: a check that failed and went on searching, begun over at a new view, checks the kept look re-aimed to that
// view (Opus R14-1); the pick's scans of a ray's hits are spread over steps as their sort is (Codex R15 Medium, Opus
// R14-3); the merge's order of tied hits is read as the pick reads them (Codex R15 Low, Opus R14-4); and a search waits
// out a divider's drag (Codex R15 Medium and Opus R14-2, as designed by the lead's ruling).
import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { createThreeRenderer, type ThreeRenderer } from '../../../src/renderer/src/world/engine/threeRenderer'
import { BUFFER_SETTLE_MS, LOOK_UNITS } from '../../../src/renderer/src/world/engine/bufferFit'
import type { SceneModel } from '../../../src/renderer/src/world/engine/sceneModel'
import { bldg, boxCanvas, conduit, DEFAULT_OPTS, district, resizeHost, sceneOf, smallText, withData, withHarness } from './threeHarness'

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
