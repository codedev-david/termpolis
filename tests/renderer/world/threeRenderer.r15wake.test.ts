// threeRenderer: the look plan A2.1 Round 15, the lead's surviving mutants each killed by a named test.
// The wake table in r14 runs with reduced motion, where a flight lands at once and the controls' own update wakes the
// loop: the wake after the flight's start went unseen. Here the flight starts from a camera at rest with the loop asleep,
// nothing looping and reduced motion off (frame-, overview- and flyto-no-wake). A settle's check runs in a task of its
// own after the fit's: with the loop asleep between them, the check's task wakes it (settle-inner-no-wake). And a rest
// is counted only from a frame that finds the framing quiet: a search's frames before a hand ends it are not a rest
// (rest-no-quiet).
import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { createThreeRenderer, type ThreeRenderer } from '../../../src/renderer/src/world/engine/threeRenderer'
import type { SceneModel } from '../../../src/renderer/src/world/engine/sceneModel'
import { bldg, boxCanvas, cameraOf, conduit, DEFAULT_OPTS, district, resizeHost, smallText, withHarness } from './threeHarness'

vi.mock('three', async (orig) => ({ ...(await orig<typeof import('three')>()), WebGLRenderer: (await import('./threeHarness')).FakeWebGLRenderer }))
vi.mock('three/examples/jsm/postprocessing/EffectComposer.js', async () => ({ EffectComposer: (await import('./threeHarness')).FakeEffectComposer }))
vi.mock('three/examples/jsm/postprocessing/RenderPass.js', async () => ({ RenderPass: (await import('./threeHarness')).FakeRenderPass }))
vi.mock('three/examples/jsm/postprocessing/UnrealBloomPass.js', async () => ({ UnrealBloomPass: (await import('./threeHarness')).FakeUnrealBloomPass }))
vi.mock('three/examples/jsm/postprocessing/OutputPass.js', async () => ({ OutputPass: (await import('./threeHarness')).FakeOutputPass }))

const h = withHarness()
type Opts = typeof DEFAULT_OPTS
type Cam = ReturnType<ThreeRenderer['getCamera']>

/** A city with no lines, rings, fog, wireframes or fading parts: nothing in it loops (demand.test's). */
const still = (): SceneModel => ({ districts: [district('d', [0, 0, 0], 20)], buildings: [bldg('p', [-4, 0, 0]), bldg('q', [6, 0, 4])], conduits: [], orbs: [] })
/** Codex's world: a line 80 long from p to q (r14's). */
const line = (): SceneModel => ({
  districts: [district('d1', [0, 0, 0], 70)],
  buildings: [bldg('p', [-40, 0, 0]), bldg('q', [40, 0, 0])],
  conduits: [conduit('e', [-40, 0, 0], [40, 0, 0])],
  orbs: [],
})
/**
 * The line with no district: no name is pinned into the view (candidate's pin, clampIntoView), so every name's place is
 * a whole nudge (placeLabels) and a camera moved under a pixel moves none of them (sameLayout).
 */
const bareLine = (): SceneModel => ({ ...line(), districts: [] })

const framed = (r: ThreeRenderer): boolean => r.motionState().framedAt !== null
const held = (r: ThreeRenderer): string | null => r.motionState().restHeld
const drawn = (r: ThreeRenderer): number => r.drawnCounts().frames
const gap = (a: Cam, b: Cam): number => Math.max(...[...a.pos, ...a.target].map((v, k) => Math.abs(v - [...b.pos, ...b.target][k])))

const fakeTimers = (): void => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) }

/** `n` frames, each with the task it queued (a slice runs in a 0 ms timer its frame set; timers faked). */
function cycle(n = 1): void {
  for (let i = 0; i < n; i++) {
    h.frames.step()
    vi.advanceTimersByTime(1)
  }
}

/** Frames, and the tasks they queue, until two frames in a row leave no timer, or `most` frames. */
function settleAll(most = 3000): void {
  let idle = 0
  for (let i = 0; i < most && idle < 2; i++) {
    h.frames.step()
    idle = vi.getTimerCount() === 0 ? idle + 1 : 0
    vi.advanceTimersByTime(1)
  }
}

/** Frames alone, no task run, until the loop asks for none: it sleeps. */
function asleep(): void {
  for (let i = 0; i < 2000 && h.frames.pending() > 0; i++) h.frames.step()
  expect(h.frames.pending(), 'the loop slept').toBe(0)
}

/**
 * A renderer at 800 by 600 drawn with `world`, the host's ResizeObserver called by hand (`resize(w)`: the host that
 * wide), and its OrbitControls caught as they are made (the one whose listeners were added then; the spy calls through).
 */
function made(over: Partial<Opts>, world: SceneModel): { r: ThreeRenderer; controls: OrbitControls; resize: (w: number) => void } {
  let observed: (() => void) | undefined
  vi.stubGlobal('ResizeObserver', class {
    constructor(cb: () => void) { observed = cb }
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  })
  resizeHost(h.host, 800, 600)
  const listen = vi.spyOn(THREE.EventDispatcher.prototype, 'addEventListener')
  const r = createThreeRenderer(h.host, { ...DEFAULT_OPTS, ...over })
  const controls = (listen.mock.contexts as unknown[]).find((x): x is OrbitControls => x instanceof OrbitControls)
  listen.mockRestore()
  expect(controls, 'the renderer made its OrbitControls').toBeDefined()
  boxCanvas(r.canvas, 800, 600)
  r.draw(world, smallText(), false)
  return {
    r,
    controls: controls as OrbitControls,
    resize: (to) => {
      resizeHost(h.host, to, 600)
      boxCanvas(r.canvas, to, 600)
      observed?.()
    },
  }
}

describe('Round 15, the lead\'s survivors frame-, overview- and flyto-no-wake: a flight from a camera at rest, the loop asleep, nothing looping, reduced motion off', () => {
  const AWAY: Cam = { pos: [0, 80, 200], target: [0, 0, 0] }
  const TO: Cam = { pos: [60, 40, 120], target: [0, 0, 0] }

  /**
   * Flat quality (no dust) and a city with nothing that loops; the opening turn ended by a flight (the overview), then
   * the camera put at AWAY (target at the origin, where the controls' clamp of the target does not round, so their
   * update answers no change while the pose stands still: unlike the overview's, r14's cause pin), and the loop asleep.
   */
  const calm = (): { r: ThreeRenderer; changes: () => number } => {
    fakeTimers()
    const { r, controls } = made({ quality: 'flat', reducedMotion: false }, still())
    let changes = 0
    controls.addEventListener('change', () => { changes++ })
    void r.overview(true) // a flight ends the idle turn
    settleAll()
    void r.flyTo(AWAY, true)
    settleAll()
    asleep()
    expect(gap(r.getCamera(), AWAY)).toBeLessThan(1e-6)
    expect(held(r)).toBeNull()
    expect(framed(r)).toBe(true)
    return { r, changes: () => changes }
  }

  it.each<[string, (r: ThreeRenderer) => void, Cam | null]>([
    ['frame: a building framed (frame-no-wake)', (r) => { void r.frame(['p'], false) }, null],
    ['overview (overview-no-wake)', (r) => { void r.overview(false) }, null],
    ['flyTo (flyto-no-wake)', (r) => { void r.flyTo(TO, false) }, TO],
  ])('%s: the flight asks for its first frame in its own task, though the controls saw no change, and is drawn to its end', (_, act, to) => {
    const c = calm()
    try {
      const from = c.r.getCamera()
      const seen = c.changes()
      const at = drawn(c.r)
      act(c.r)
      // halt's update (damping off for it) found the camera where it stood: no 'change', so the controls woke nothing
      expect(c.changes(), "the controls' change, the wake under reduced motion").toBe(seen)
      expect(drawn(c.r), 'nothing drawn in the act').toBe(at)
      expect(held(c.r)).not.toBeNull()
      expect(framed(c.r)).toBe(false)
      h.frames.step()
      expect(drawn(c.r), "the flight's first frame was asked for in the act's own task").toBe(at + 1)
      settleAll()
      asleep()
      expect(held(c.r)).toBeNull()
      expect(framed(c.r)).toBe(true)
      expect(drawn(c.r) - at, 'the flight was drawn frame by frame').toBeGreaterThan(5)
      expect(gap(c.r.getCamera(), from), 'the camera flew').toBeGreaterThan(1)
      if (to) expect(gap(c.r.getCamera(), to)).toBeLessThan(1e-6)
    } finally {
      c.r.dispose()
      vi.useRealTimers()
    }
  })

  /**
   * The lead's ruling on the equivalent mutants (framed-no-recheck, quiet-no-changes, quiet-no-flying), test 2: from the
   * rest (restAt set, nothing holding it off, the loop asleep), a flight's start ends the rest in the act's own task,
   * before any frame runs. Here the controls' update answers no change, so the start site's own wake is the only one
   * (start-no-wake drops flyTo's). r13's table of start sites names these rows.
   */
  // A2.1 FROM-REST ROWS
  it.each<[string, (r: ThreeRenderer) => void]>([
    ['frame', (r) => { void r.frame(['p'], false) }],
    ['overview', (r) => { void r.overview(false) }],
    ['flyTo', (r) => { void r.flyTo(TO, false) }],
  ])("A2.1 start sites, %s from the rest: restAt null in the act's own task, before any frame (start-no-wake)", (_, act) => {
    const c = calm()
    try {
      expect(c.r.motionState().restAt, 'at rest before the act').not.toBeNull()
      const seen = c.changes()
      const at = drawn(c.r)
      act(c.r)
      expect(c.changes(), "the controls' change, a wake of its own").toBe(seen)
      expect(drawn(c.r), 'nothing drawn in the act').toBe(at)
      expect(c.r.motionState().restAt, "the rest ended in the act's own task").toBeNull()
      expect(held(c.r)).toBe('flight')
    } finally {
      c.r.dispose()
      vi.useRealTimers()
    }
  })
  // A2.1 END OF ROWS
})

describe("Round 15, the lead's survivor settle-inner-no-wake: a settle's check, in its own task after the fit's, wakes the loop asleep between them", () => {
  it('reduced motion, the overview at rest, resized: the fit runs, the loop sleeps, then the check asks for the frame that finds the rest', () => {
    fakeTimers()
    const { r, resize } = made({ quality: 'flat', reducedMotion: true }, still())
    try {
      void r.overview(true)
      settleAll()
      asleep()
      expect(framed(r)).toBe(true)
      resize(700)
      asleep() // frames alone: the settle waits for its time
      expect(held(r)).toBe('settle')
      expect(vi.getTimerCount(), "the settle's fit, alone").toBe(1)
      vi.advanceTimersToNextTimer() // the fit's task: the check armed in a task of its own, and a wake
      expect(held(r)).toBe('settle')
      expect(vi.getTimerCount(), "the settle's check, alone").toBe(1)
      asleep() // the fit's frames drawn, the check's task still queued (a 0 ms timer is not ordered before a frame)
      expect(framed(r)).toBe(false)
      const at = drawn(r)
      vi.advanceTimersToNextTimer() // the check's task: nothing of the framing left to come but a frame to find it
      expect(held(r)).toBe('frame')
      expect(drawn(r), 'nothing drawn in the task').toBe(at)
      expect(h.frames.pending(), "the check's task asked for a frame").toBe(1)
      h.frames.step()
      expect(drawn(r), "the next frame was asked for in the check's own task").toBe(at + 1)
      expect(framed(r)).toBe(true)
      expect(r.motionState().framedAt).toBeGreaterThan(at)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })
})

describe("Round 15, the lead's survivor rest-no-quiet: the frames of a search that found no look yet are no rest", () => {
  /**
   * A search with every probe ray blocked, the loop running (reduced motion off) and no flight, drawn until one frame
   * after its last task; then the camera stepped `step` along x where neither the rig nor the loop put it (ownerCheck:
   * the hand's) and one frame drawn. `check` reads the renderer with `at`, the last frame of the search.
   */
  function handAfterSearch(step: number, check: (r: ThreeRenderer, at: number) => void): void {
    fakeTimers()
    let searched = 0
    let blocking = false
    const block = new THREE.Object3D()
    block.userData.nodeId = 'nowhere'
    const cast = THREE.Raycaster.prototype.intersectObjects
    vi.spyOn(THREE.Raycaster.prototype, 'intersectObjects').mockImplementation(function (this: THREE.Raycaster, ...a: Parameters<typeof cast>) {
      const real = cast.apply(this, a)
      return blocking ? [{ distance: 1e-6, point: new THREE.Vector3(), object: block } as THREE.Intersection, ...real] : real
    } as typeof cast)
    const { r } = made({ reducedMotion: false, lookShotMs: Infinity, lookSliceMs: 0, lookUnits: 1, lookSearch: () => { searched++ } }, bareLine())
    try {
      r.setSelected('e')
      h.frames.step()
      void r.flyTo({ pos: [0, 40, 120], target: [0, 0, 0] }, true)
      h.frames.step()
      void r.frame(['e'], true)
      settleAll()
      h.frames.run(400)
      expect(framed(r)).toBe(true)
      // The card opened: the kept look's check fails (every probe ray meets a building that is no end first) and a
      // search begins, every ray of it blocked too, so it finds no look and sets off no flight while it goes on.
      searched = 0
      blocking = true
      r.setCardReserve(380, 100)
      for (let i = 0; i < 3000 && searched === 0; i++) cycle(1)
      expect(searched).toBe(1)
      // The free area eased to the card's, and frames of the search after it: the edges' packets loop, nothing moves.
      for (let i = 0; i < 90; i++) {
        cycle(1)
        expect(held(r)).toBe('looking')
        expect(framed(r)).toBe(false)
      }
      h.frames.step() // one more frame of the search, after its last task: nothing has woken the loop since
      expect(held(r)).toBe('looking')
      const at = drawn(r)
      cameraOf().position.x += step
      h.frames.step() // ownerCheck: the hand's camera, the search dropped (taken, onMode, dropLook), the framing quiet
      check(r, at)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  }

  // The hand's step against the frame loop's count of motion: a step written outright has no glide after it, so
  // cameraMoved counts it once, from the pose last found moving (stillWatch: only the loop's own update's step is
  // counted (1 - f) / f = 19.8 times over, Round 16). 1e-5 and 1e-4 are under POSE_STILL (1e-3); 2e-3 is not. All three
  // are under a pixel: no name moves (bareLine). Counted 19.8 times over, as the step since the last frame was before
  // Round 16, 1e-4 was motion (2.0e-3): a frame drawn for nothing after it.
  it('a search with every probe ray blocked, the loop running (reduced motion off) and no flight: a hand step of 1e-5, counted as no motion, ends it, framed only from the frame that found the hand', () => {
    handAfterSearch(1e-5, (r, at) => {
      // The hand's frame moved nothing and found the framing quiet: the rest is from it, not from the search's frames
      // (none `moving`, none quiet), which a rest counted without the quiet (rest-no-quiet) would date it from.
      expect(held(r)).toBeNull()
      expect(framed(r)).toBe(true)
      expect(r.motionState().framedAt).toBeGreaterThan(at)
    })
  })

  it('an outright 1e-4 write (instantaneous, not a hand) after the same search has no glide after it: counted once, under POSE_STILL, its frame finds the rest', () => {
    handAfterSearch(1e-4, (r, at) => {
      expect(held(r)).toBeNull()
      expect(framed(r)).toBe(true)
      expect(r.motionState().framedAt).toBeGreaterThan(at)
    })
  })

  it('pin: a hand step of 2e-3 after the same search is motion: its frame holds the rest off, and the next frame, with no step, finds it', () => {
    handAfterSearch(2e-3, (r, at) => {
      // Past POSE_STILL once: the hand's frame is `moving` (cameraMoved), so no rest yet, and with no search, flight,
      // settle, change or moved name left, what holds it off is the frame (restHeld).
      expect(held(r)).toBe('frame')
      expect(framed(r)).toBe(false)
      const hand = drawn(r)
      expect(hand).toBe(at + 1)
      h.frames.step() // no step since the hand's frame: the pose the one last found moving
      expect(held(r)).toBeNull()
      expect(r.motionState().framedAt).toBeGreaterThan(hand)
    })
  })
})
