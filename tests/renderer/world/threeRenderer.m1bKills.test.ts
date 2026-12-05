// threeRenderer: A2.1 M1b's bounded kills. Five mutants of the look plan ended their runs without a named failure (a
// worker that exited, a suite that timed out); each test here fails at a named assertion against its mutant, in a
// small world and a bounded number of frames, and passes on the code as it stands:
// - measure-unfinished (measured() hands back a measure whose run never ran): the first step of a framing's search
//   takes the world's measure.
// - pick-node-scan-no-break (a ray's nearest building no longer wins the scan): a click on a building in front of a
//   taller one picks the one in front.
// - movepose-always (every frame's floors ease counted as a new pose): a card opened over a kept look whose check
//   fails goes on to search within a bounded number of frames.
// - owner-no-poseset-frame (the frame loop's own controls update no longer marks where it put the camera): a flight to
//   a pose flies its frames and lands there.
// - restart-reaim-fit (a check's kept look re-aimed with another margin than its shot): a held look clamped to the
//   farthest the camera goes lands back where the framing put it when the card shortens.
import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { createThreeRenderer, type ThreeRenderer } from '../../../src/renderer/src/world/engine/threeRenderer'
import { LOOK_CHECK_MEASURE } from '../../../src/renderer/src/world/engine/bufferFit'
import type { SceneModel } from '../../../src/renderer/src/world/engine/sceneModel'
import { bldg, boxCanvas, cameraOf, conduit, DEFAULT_OPTS, district, floorsOf, resizeHost, sceneOf, searchesBegun, smallText, withHarness, worldOf } from './threeHarness'

vi.mock('three', async (orig) => ({ ...(await orig<typeof import('three')>()), WebGLRenderer: (await import('./threeHarness')).FakeWebGLRenderer }))
vi.mock('three/examples/jsm/postprocessing/EffectComposer.js', async () => ({ EffectComposer: (await import('./threeHarness')).FakeEffectComposer }))
vi.mock('three/examples/jsm/postprocessing/RenderPass.js', async () => ({ RenderPass: (await import('./threeHarness')).FakeRenderPass }))
vi.mock('three/examples/jsm/postprocessing/UnrealBloomPass.js', async () => ({ UnrealBloomPass: (await import('./threeHarness')).FakeUnrealBloomPass }))
vi.mock('three/examples/jsm/postprocessing/OutputPass.js', async () => ({ OutputPass: (await import('./threeHarness')).FakeOutputPass }))

const h = withHarness()
type Opts = typeof DEFAULT_OPTS
type Cam = ReturnType<ThreeRenderer['getCamera']>
type V = [number, number, number]

/** r14's world: a line 80 long from p to q. */
const model = (): SceneModel => ({
  districts: [district('d1', [0, 0, 0], 70)],
  buildings: [bldg('p', [-40, 0, 0]), bldg('q', [40, 0, 0])],
  conduits: [conduit('e', [-40, 0, 0], [40, 0, 0])],
  orbs: [],
})

/**
 * r14's set-up at a width: the line selected, the camera across it, the host's ResizeObserver called by hand, the
 * framing's own task and its slices given `lookShotMs` and `lookSliceMs`.
 */
function setup(w: number, lookShotMs: number, lookSliceMs: number, over: Partial<Opts> = {}): { r: ThreeRenderer } {
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  })
  resizeHost(h.host, w, 600)
  const r = createThreeRenderer(h.host, { ...DEFAULT_OPTS, lookShotMs, lookSliceMs, ...over })
  boxCanvas(r.canvas, w, 600)
  r.draw(model(), smallText(), false)
  r.setSelected('e')
  h.frames.step()
  void r.flyTo({ pos: [0, 40, 120], target: [0, 0, 0] }, true)
  h.frames.step()
  return { r }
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

const framed = (r: ThreeRenderer): boolean => r.motionState().framedAt !== null
const held = (r: ThreeRenderer): string | null => r.motionState().restHeld
const dist3 = (a: readonly number[], b: readonly number[]): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])

describe('A2.1 M1b bounded kills', () => {
  it("measure-unfinished: the first step of a framing's search takes the world's measure", () => {
    fakeTimers()
    let steps = 0
    let measures = 0
    let searched = 0
    const { r } = setup(800, 0, 0, { lookStep: () => { steps++ }, lookMeasure: () => { measures++ }, lookSearch: () => { searched++ } })
    try {
      settleAll()
      steps = 0
      measures = 0
      searched = 0
      void r.frame(['e'], true) // a shot of 0 ms: the framing's own task takes no step (sliceOf, least 0)
      // Frames until the search's first slice has run (a step at most each): its first step measures the world first.
      for (let i = 0; i < 50 && steps === 0; i++) cycle(1)
      expect(steps).toBeGreaterThan(0)
      expect(searched).toBe(1)
      expect(measures, "the search's first step took the world's measure").toBe(1)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it('pick-node-scan-no-break: a click on a building in front of a taller one picks the one in front', () => {
    const r = createThreeRenderer(h.host, DEFAULT_OPTS)
    try {
      boxCanvas(r.canvas, 800, 600)
      // a at the front, b straight behind it and taller: their floors the same height (3 each), so a level ray through
      // a's top floor goes on through b's third.
      r.draw({
        districts: [district('d1', [0, 0, 0], 40)],
        buildings: [bldg('a', [0, 0, 0], { floors: 3, height: 9 }), bldg('b', [0, 0, -20], { floors: 10, height: 30 })],
        conduits: [],
        orbs: [],
      }, smallText(), false)
      h.frames.step()
      const fl = floorsOf(worldOf(sceneOf()), 'a')
      const top = fl[fl.length - 1].getWorldPosition(new THREE.Vector3())
      const eye: V = [top.x, top.y, top.z + 30]
      void r.flyTo({ pos: eye, target: [top.x, top.y, top.z] }, true)
      h.frames.step()
      expect(r.drawnCounts().tier).not.toBe('districts') // close up: the floors are what the ray sees
      // The ray from the camera through a's top floor meets b's floors behind it: a scan that kept going would end on b.
      sceneOf().updateMatrixWorld(true)
      const behind = new THREE.Raycaster(new THREE.Vector3(...eye), new THREE.Vector3(0, 0, -1)).intersectObjects(floorsOf(worldOf(sceneOf()), 'b'), false)
      expect(behind.length).toBeGreaterThan(0)
      // Where a's top floor shows on the 800x600 canvas, as the renderer's camera projects it (pickFocus's client).
      const cam = cameraOf()
      cam.updateMatrixWorld()
      const v = top.clone().project(cam)
      expect(r.pick(((v.x + 1) / 2) * 800, ((1 - v.y) / 2) * 600)).toEqual({ kind: 'node', id: 'a' })
    } finally {
      r.dispose()
    }
  })

  /**
   * r14's base and searching: the line framed at 800 by 600 and at rest, a step a slice, then a card opened: the kept
   * look's check fails (every probe ray meets a building that is no end first, until the search begins) and a search
   * begins, within 3000 frames.
   */
  it('movepose-always: a card opened over a kept look whose check fails goes on to search within a bounded number of frames', () => {
    fakeTimers()
    vi.stubGlobal('matchMedia', (media: string) => ({ media, matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }))
    let searched = 0
    let blocking = false
    const block = new THREE.Object3D()
    block.userData.nodeId = 'nowhere'
    const cast = THREE.Raycaster.prototype.intersectObjects
    vi.spyOn(THREE.Raycaster.prototype, 'intersectObjects').mockImplementation(function (this: THREE.Raycaster, ...a: Parameters<typeof cast>) {
      const real = cast.apply(this, a)
      return blocking ? [{ distance: 1e-6, point: new THREE.Vector3(), object: block } as THREE.Intersection, ...real] : real
    } as typeof cast)
    const { r } = setup(800, Infinity, 0, { reducedMotion: false, lookUnits: 1, lookSearch: () => { searched++; blocking = false } })
    try {
      void r.frame(['e'], true)
      settleAll()
      h.frames.run(400)
      expect(framed(r)).toBe(true)
      searched = 0
      blocking = true
      r.setCardReserve(380, 100)
      let k = 0
      for (; k < 3000 && searched === 0; k++) cycle(1)
      expect(searched, `the check's search began (after ${k} frames)`).toBe(1)
      expect(held(r)).toBe('looking')
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it('owner-no-poseset-frame: a flight to a pose flies its frames and lands there', () => {
    fakeTimers()
    const { r } = setup(1200, Infinity, 5)
    try {
      settleAll()
      h.frames.run(400)
      void r.flyTo({ pos: [30, 60, 90], target: [5, 0, 0] }, false)
      expect(framed(r)).toBe(false)
      expect(held(r)).toBe('flight')
      // r14's watch: frame by frame until two frames in a row leave no timer and say framed (a flight runs on frames),
      // 3000 at most; then 400 frames, the timers, and 400 more: where the camera ends.
      let flying = 0
      let idle = 0
      for (let i = 0; i < 3000 && idle < 2; i++) {
        h.frames.step()
        idle = vi.getTimerCount() === 0 && framed(r) ? idle + 1 : 0
        vi.advanceTimersByTime(1)
        if (!framed(r)) flying++
      }
      h.frames.run(400)
      vi.advanceTimersByTime(1000)
      h.frames.run(400)
      expect(flying, 'frames the flight held the rest off').toBeGreaterThan(10)
      const c: Cam = r.getCamera()
      const want: { pos: V; target: V } = { pos: [30, 60, 90], target: [5, 0, 0] }
      for (let j = 0; j < 3; j++) {
        expect(c.pos[j], 'the flight landed where it was sent').toBeCloseTo(want.pos[j], 4)
        expect(c.target[j]).toBeCloseTo(want.target[j], 4)
      }
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it.each([Infinity, 0])('restart-reaim-fit %s: a held look clamped to the farthest the camera goes, the card shortened after it, lands back where the framing put it', async (lookSliceMs) => {
    // pickFocus's review clamp: 800x600, a 73-unit line; the line card 680x595 re-aims the kept look out to the clamp
    // (420), and the card shortened again re-aims it back to where the framing put it.
    const span = 73
    const r = createThreeRenderer(h.host, { ...DEFAULT_OPTS, lookSliceMs })
    boxCanvas(r.canvas, 800, 600)
    const settle = (): void => { for (let i = 0; i < 400 && h.frames.pending() > 0; i++) h.frames.step() }
    r.draw({
      districts: [district('d1', [0, 0, 0], span / 2 + 10)],
      buildings: [bldg('p', [-span / 2, 0, 0]), bldg('q', [span / 2, 0, 0])],
      conduits: [conduit('e', [-span / 2, 0, 0], [span / 2, 0, 0])],
      orbs: [],
    }, smallText(), false)
    h.frames.step()
    void r.flyTo({ pos: [0, 40, 120], target: [0, 0, 0] }, true)
    h.frames.step()
    r.setCardReserve(380, 100)
    await r.frame(['e'], true)
    settle()
    const before = r.getCamera()
    fakeTimers()
    try {
      searchesBegun()
      // pickFocus's slices and drain: the spans named LOOK_CHECK_MEASURE (the check's own, and each slice after it), and
      // frames, each with the task it queued, until a frame runs no slice (3000 at most).
      const spy = vi.spyOn(performance, 'measure')
      const from = spy.mock.calls.length
      const count = (): number => spy.mock.calls.slice(from).filter((c) => c[0] === LOOK_CHECK_MEASURE).length
      const drain = (): void => {
        let n = count()
        for (let k = 0; k < 3000; k++) {
          h.frames.step()
          vi.advanceTimersByTime(1)
          if (count() === n) break
          n = count()
        }
      }
      r.setCardReserve(680, 595)
      drain()
      settle()
      const narrow = r.getCamera()
      expect(dist3(narrow.pos, narrow.target)).toBeCloseTo(420, 5)
      r.setCardReserve(380, 100)
      drain()
      settle()
      expect(searchesBegun()).toBe(0) // each check held: nothing searched
      expect(dist3(r.getCamera().pos, r.getCamera().target), 'the distance the framing put the camera at').toBeCloseTo(dist3(before.pos, before.target), 5)
      expect(r.getCamera()).toEqual(before)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })
})
