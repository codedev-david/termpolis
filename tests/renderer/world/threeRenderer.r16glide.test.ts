// threeRenderer: the look plan A2.1 Round 16, the glide counted from the frame loop's own update alone (stillWatch's
// `from`). OrbitControls' damping spends a share f of what is left of a glide on each update, so the loop's own step
// counted (1 - f) / f times over is what is left of it: the camera is moving while that is past POSE_STILL. A move made
// anywhere else has no glide after it: a wheel's dolly (applied whole, in the wheel's own update), the wheel below a
// ratio of 1 (a position written outright). Counted so, a dolly of 1/20 of POSE_STILL kept a camera already at rest
// moving for a frame, drawn for nothing (the reds). The pins hold the other side: a glide is never cut short, by a wheel
// or by a step of its own under POSE_STILL, and a frame with both kinds of move is judged by both counts.
import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { createThreeRenderer, type ThreeRenderer } from '../../../src/renderer/src/world/engine/threeRenderer'
import { POSE_STILL, poseMoved, type CameraPose } from '../../../src/renderer/src/world/engine/viewMath'
import type { SceneModel } from '../../../src/renderer/src/world/engine/sceneModel'
import { bldg, boxCanvas, conduit, DEFAULT_OPTS, makeHost, resizeHost, smallText, withHarness } from './threeHarness'

vi.mock('three', async (orig) => ({ ...(await orig<typeof import('three')>()), WebGLRenderer: (await import('./threeHarness')).FakeWebGLRenderer }))
vi.mock('three/examples/jsm/postprocessing/EffectComposer.js', async () => ({ EffectComposer: (await import('./threeHarness')).FakeEffectComposer }))
vi.mock('three/examples/jsm/postprocessing/RenderPass.js', async () => ({ RenderPass: (await import('./threeHarness')).FakeRenderPass }))
vi.mock('three/examples/jsm/postprocessing/UnrealBloomPass.js', async () => ({ UnrealBloomPass: (await import('./threeHarness')).FakeUnrealBloomPass }))
vi.mock('three/examples/jsm/postprocessing/OutputPass.js', async () => ({ OutputPass: (await import('./threeHarness')).FakeOutputPass }))

const h = withHarness()

/**
 * r15wake's line with no district: no name is pinned into the view, so a camera moved under a pixel moves none of them,
 * and under reduced motion nothing in it loops: the loop sleeps at rest.
 */
const bareLine = (): SceneModel => ({
  districts: [],
  buildings: [bldg('p', [-40, 0, 0]), bldg('q', [40, 0, 0])],
  conduits: [conduit('e', [-40, 0, 0], [40, 0, 0])],
  orbs: [],
})

const framed = (r: ThreeRenderer): boolean => r.motionState().framedAt !== null
const held = (r: ThreeRenderer): string | null => r.motionState().restHeld
const drawn = (r: ThreeRenderer): number => r.drawnCounts().frames
const state = (g: { r: ThreeRenderer }): ReturnType<ThreeRenderer['motionState']> => g.r.motionState()

/** Frames, and the tasks they queue, until two frames in a row leave no timer (r15wake's; timers faked). */
function settleAll(most = 3000): void {
  let idle = 0
  for (let i = 0; i < most && idle < 2; i++) {
    h.frames.step()
    idle = vi.getTimerCount() === 0 ? idle + 1 : 0
    vi.advanceTimersByTime(1)
  }
}

/** Frames alone until the loop asks for none: it sleeps. */
function asleep(): void {
  for (let i = 0; i < 2000 && h.frames.pending() > 0; i++) h.frames.step()
  expect(h.frames.pending(), 'the loop slept').toBe(0)
}

interface Rig { r: ThreeRenderer; controls: OrbitControls; camera: THREE.PerspectiveCamera }

/**
 * A renderer at 800 by 600 under reduced motion, drawn with bareLine, its OrbitControls caught as they are made (r15wake's
 * made), the canvas boxed for a drag and a wheel, and every frame and task run until the loop sleeps at rest.
 */
function calm(): Rig {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  })
  resizeHost(h.host, 800, 600)
  const listen = vi.spyOn(THREE.EventDispatcher.prototype, 'addEventListener')
  const r = createThreeRenderer(h.host, { ...DEFAULT_OPTS, quality: 'flat', reducedMotion: true })
  const controls = (listen.mock.contexts as unknown[]).find((x): x is OrbitControls => x instanceof OrbitControls)
  listen.mockRestore()
  expect(controls, 'the renderer made its OrbitControls').toBeDefined()
  const canvas = r.canvas
  boxCanvas(canvas, 800, 600)
  Object.defineProperty(canvas, 'clientWidth', { configurable: true, value: 800 })
  Object.defineProperty(canvas, 'clientHeight', { configurable: true, value: 600 })
  canvas.setPointerCapture = (): void => {}
  canvas.releasePointerCapture = (): void => {}
  r.draw(bareLine(), smallText(), false)
  settleAll()
  asleep()
  expect(held(r)).toBeNull()
  expect(framed(r)).toBe(true)
  return { r, controls: controls as OrbitControls, camera: (controls as OrbitControls).object as THREE.PerspectiveCamera }
}

function done(r: ThreeRenderer): void {
  r.dispose()
  vi.useRealTimers()
}

/** The camera's pose now, copied (the cameraMoved pose: position, target, turn, zoom). */
const poseOf = (g: Rig): CameraPose => ({
  pos: { x: g.camera.position.x, y: g.camera.position.y, z: g.camera.position.z },
  target: { x: g.controls.target.x, y: g.controls.target.y, z: g.controls.target.z },
  turn: { x: g.camera.quaternion.x, y: g.camera.quaternion.y, z: g.camera.quaternion.z, w: g.camera.quaternion.w },
  zoom: g.camera.zoom,
})
const azimuth = (g: Rig): number => Math.atan2(g.camera.position.x - g.controls.target.x, g.camera.position.z - g.controls.target.z)
const distance = (g: Rig): number => g.camera.position.distanceTo(g.controls.target)

/** A drag of 40 pixels across the canvas and the hand let go, no time between the moves: all of it is the glide's. */
function drag(g: Rig): void {
  const c = g.r.canvas
  const at = (type: string, x: number): PointerEvent => new PointerEvent(type, { pointerId: 1, button: 0, clientX: x, clientY: 100, pointerType: 'mouse', bubbles: true })
  c.dispatchEvent(at('pointerdown', 100))
  for (let x = 110; x <= 140; x += 10) {
    c.ownerDocument.dispatchEvent(at('pointermove', x))
    c.dispatchEvent(at('pointermove', x))
  }
  c.dispatchEvent(at('pointerup', 140))
}

/**
 * A wheel notch on the canvas that dollies the camera `d` closer to its target: OrbitControls' scale 0.95 ** (zoomSpeed
 * |deltaY| / 100) at a ratio of 1, and the renderer's own wheel below a ratio of 1 (threeRenderer's onWheel) the same.
 */
function dolly(g: Rig, d: number): void {
  const s = 1 - d / distance(g)
  const deltaY = -(100 * Math.log(s)) / (g.controls.zoomSpeed * Math.log(0.95))
  g.r.canvas.dispatchEvent(new WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true, clientX: 400, clientY: 300 }))
}

/** One frame of 16 ms, and how it counted against POSE_STILL: its step once, and its step the glide's tail times over. */
interface Frame { held: string | null; once: boolean; tail: boolean }
function frame(g: Rig, ms = 16): Frame {
  const before = poseOf(g)
  h.frames.step(ms)
  const f = g.controls.dampingFactor // the share the loop's own update just spent
  const now = poseOf(g)
  return { held: held(g.r), once: poseMoved(before, now), tail: poseMoved(before, now, (1 - f) / f) }
}

/** The glide's frames after a drag, until the first that finds the rest (`rest`, counted from 1) or the loop sleeps. */
function glideToRest(g: Rig): { frames: Frame[]; rest: number } {
  const frames: Frame[] = []
  for (let i = 0; i < 3000 && h.frames.pending() > 0; i++) {
    const f = frame(g)
    frames.push(f)
    if (f.held === null) return { frames, rest: frames.length }
  }
  return { frames, rest: -1 }
}

// The band: a step at 60 fps is counted (1 - f) / f = 19.8 times over (f = 1 - 0.95 ** 0.96 = 0.048), so one between
// POSE_STILL / 19.8 = 5.05e-5 and POSE_STILL is under POSE_STILL once and past it so counted. A dolly of 2e-4 is in it.
const IN_BAND = 2e-4

describe('Round 16: a move made outside the frame loop\'s own update has no glide after it, counted once', () => {
  it('a wheel notch dollying a camera at rest by 2e-4 (in the band): the frame it wakes finds the rest', () => {
    const g = calm()
    try {
      const at = drawn(g.r)
      const before = distance(g)
      dolly(g, IN_BAND)
      const d = before - distance(g)
      expect(d, 'the dolly, applied whole in the wheel\'s own update').toBeGreaterThan(1e-4)
      expect(d).toBeLessThan(3e-4)
      expect(h.frames.pending(), 'the wheel woke the loop').toBe(1)
      h.frames.step()
      expect(drawn(g.r)).toBe(at + 1)
      // Counted 19.8 times over, the dolly kept the camera moving for this frame (restHeld 'frame'), drawn for nothing.
      expect(held(g.r), 'no glide after a dolly: under POSE_STILL from the pose last found moving, it is no motion').toBeNull()
      expect(state(g).framedAt).toBeGreaterThan(at)
    } finally {
      done(g.r)
    }
  })

  it('a wheel notch below a device pixel ratio of 1 (the camera\'s position written outright) dollying it by 2e-4: the frame it wakes finds the rest', () => {
    const g = calm()
    try {
      const at = drawn(g.r)
      const before = distance(g)
      vi.stubGlobal('devicePixelRatio', 0.5)
      dolly(g, IN_BAND)
      vi.stubGlobal('devicePixelRatio', 1)
      // OrbitControls' own wheel divides by 100 * (0.5 | 0) = 0 there and slams the camera to its nearest: a dolly in
      // the band is the renderer's (onWheel), which writes the position outright.
      const d = before - distance(g)
      expect(d).toBeGreaterThan(1e-4)
      expect(d).toBeLessThan(3e-4)
      expect(h.frames.pending(), 'the wheel woke the loop').toBe(1)
      h.frames.step()
      expect(drawn(g.r)).toBe(at + 1)
      expect(held(g.r), 'no glide after a position written outright').toBeNull()
      expect(state(g).framedAt).toBeGreaterThan(at)
    } finally {
      done(g.r)
    }
  })

  it('pin: a dolly past POSE_STILL (2e-3) is motion: its frame holds the rest off, and the next, with no move, finds it', () => {
    const g = calm()
    try {
      const at = drawn(g.r)
      dolly(g, 2e-3)
      h.frames.step()
      expect(held(g.r)).toBe('frame')
      expect(framed(g.r)).toBe(false)
      h.frames.step()
      expect(held(g.r)).toBeNull()
      expect(state(g).framedAt).toBeGreaterThan(at + 1)
    } finally {
      done(g.r)
    }
  })
})

describe("Round 16 pins: the glide is the loop's own step counted over, never cut short", () => {
  it('pin: a glide after a drag stays moving through its frames whose own step is under POSE_STILL but whose tail is past it, and sleeps with under POSE_STILL of it left', () => {
    const g = calm()
    try {
      const a0 = azimuth(g)
      drag(g)
      const { frames, rest } = glideToRest(g)
      expect(rest, 'the glide came to rest').toBeGreaterThan(0)
      expect(Math.abs(azimuth(g) - a0), 'the drag turned the camera').toBeGreaterThan(0.01)
      const band = frames.filter((f) => !f.once && f.tail)
      expect(band.length, 'frames whose own step is under POSE_STILL, counted over past it').toBeGreaterThan(10)
      for (const f of band) expect(f.held, 'what is left of the glide still moves the camera').toBe('frame')
      expect(frames[rest - 1].tail, 'the rest frame: its step counted over is under POSE_STILL').toBe(false)
      asleep()
      // What is left of the glide when the loop sleeps: a wake long after (a share near 1) spends it in one frame.
      const slept = poseOf(g)
      h.frames.advance(10_000)
      g.r.setHovered(null)
      h.frames.step()
      expect(poseMoved(slept, poseOf(g)), 'the wake spent under POSE_STILL: the glide was drawn to its end').toBe(false)
    } finally {
      done(g.r)
    }
  })

  it('pin: a wheel dolly in the band during the glide, where its own steps are under POSE_STILL, cuts nothing short: the same rest frame and the same turn', () => {
    const plain = calm()
    let restAt: number
    let turned: number
    try {
      drag(plain)
      const a0 = azimuth(plain)
      const { frames, rest } = glideToRest(plain)
      expect(rest).toBeGreaterThan(30)
      expect(frames[rest - 16].once, 'the frame before the wheel: its own step under POSE_STILL').toBe(false)
      restAt = rest
      turned = azimuth(plain) - a0
    } finally {
      done(plain.r)
    }
    h.host.remove()
    h.host = makeHost(800, 600)
    const g = calm()
    try {
      drag(g)
      const a0 = azimuth(g)
      for (let i = 0; i < restAt - 15; i++) expect(frame(g).held).not.toBeNull()
      h.frames.advance(8)
      const before = distance(g)
      dolly(g, IN_BAND) // halfway between two frames: the wheel's own update spends 8 ms of the glide's share
      expect(before - distance(g)).toBeGreaterThan(1e-4)
      h.frames.step(8)
      expect(held(g.r), 'the frame after the wheel: the glide still moving').toBe('frame')
      const { rest } = glideToRest(g)
      expect(restAt - 15 + 1 + rest, 'the rest frame, as with no wheel').toBe(restAt)
      expect(Math.abs(azimuth(g) - a0 - turned), 'the same turn').toBeLessThan(1e-9)
    } finally {
      done(g.r)
    }
  })

  it('pin: a frame with a move of 1e-5 written outright and the loop\'s own step under POSE_STILL, together under it once, is moving while that step counted over is past it', () => {
    const g = calm()
    try {
      drag(g)
      let first = -1
      for (let i = 0; i < 3000 && first < 0; i++) {
        const f = frame(g)
        expect(f.held).not.toBeNull()
        if (!f.once && f.tail) first = i
      }
      expect(first, 'a frame in the band').toBeGreaterThan(0)
      const before = poseOf(g)
      g.camera.position.x += 1e-5
      const f = frame(g)
      expect(poseMoved(before, poseOf(g)), 'the frame\'s whole move, once: under POSE_STILL').toBe(false)
      expect(f.held, 'the loop\'s own step counted over: still moving').toBe('frame')
    } finally {
      done(g.r)
    }
  })

  it('pin: a frame with a move of 2e-3 written outright and the loop\'s own step counted over under POSE_STILL is moving: the move counts once, from the pose last found moving', () => {
    const g = calm()
    try {
      drag(g)
      const { rest } = glideToRest(g)
      expect(rest).toBeGreaterThan(0)
      const at = drawn(g.r)
      g.camera.position.x += 2e-3
      const f = frame(g)
      expect(f.held, 'the move, once: past POSE_STILL').toBe('frame')
      expect(framed(g.r)).toBe(false)
      expect(frame(g).held, 'the next frame, with no move: the rest').toBeNull()
      expect(state(g).framedAt).toBeGreaterThan(at + 1)
    } finally {
      done(g.r)
    }
  })
})
