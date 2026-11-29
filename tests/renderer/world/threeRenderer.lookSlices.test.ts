// threeRenderer: a look check and its search spread over frames (look plan A2.1, Round 11b, B2). Over seeded worlds and
// view sizes, a line close-up's kept look is checked after a grown card, and searched again where it fails, twice: in
// one go (the frozen test clock never reaches LOOK_SLICE_MS) and a step a slice (lookSliceMs 0, the check and the search
// stepped frame by frame, a step one look's cheap tests or one probe ray). Both must run exactly the same probe rays in
// the same order with the same hits (the same looks tried, the same one accepted) and land on the same camera.
import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { createThreeRenderer, type ThreeRenderer } from '../../../src/renderer/src/world/engine/threeRenderer'
import { LOOK_CHECK_MEASURE } from '../../../src/renderer/src/world/engine/bufferFit'
import { bldg, boxCanvas, conduit, DEFAULT_OPTS, district, smallText, withHarness } from './threeHarness'

vi.mock('three', async (orig) => ({ ...(await orig<typeof import('three')>()), WebGLRenderer: (await import('./threeHarness')).FakeWebGLRenderer }))
vi.mock('three/examples/jsm/postprocessing/EffectComposer.js', async () => ({ EffectComposer: (await import('./threeHarness')).FakeEffectComposer }))
vi.mock('three/examples/jsm/postprocessing/RenderPass.js', async () => ({ RenderPass: (await import('./threeHarness')).FakeRenderPass }))
vi.mock('three/examples/jsm/postprocessing/UnrealBloomPass.js', async () => ({ UnrealBloomPass: (await import('./threeHarness')).FakeUnrealBloomPass }))
vi.mock('three/examples/jsm/postprocessing/OutputPass.js', async () => ({ OutputPass: (await import('./threeHarness')).FakeOutputPass }))

const h = withHarness()

/** A seeded generator in [0, 1) (an LCG): the same seed, the same world. */
const rng = (seed: number): (() => number) => {
  let s = (seed * 2654435761) >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 2 ** 32
  }
}

interface World {
  model: Parameters<ThreeRenderer['draw']>[0]
  view: [number, number]
  card: [number, number]
}

/**
 * World `seed`: a line from p to q 50 to 110 long, its ends 2 to 8 floors high, two to ten towers 20 to 160 high round
 * it, most between it and the camera (on +z, where the grown card backs the camera out to), a view 320 to 900 by 420
 * to 700 and the tall card 220 to 480 high.
 */
function world(seed: number): World {
  const r = rng(seed)
  const half = 25 + r() * 30
  const end = (): { floors: number; height: number } => {
    const floors = 2 + Math.floor(r() * 7)
    return { floors, height: floors * 3 }
  }
  const towers = Array.from({ length: 2 + Math.floor(r() * 9) }, (_, i) => {
    const height = 20 + r() * 140
    return bldg(`t${i}`, [(r() * 2 - 1) * half * 1.3, 0, -40 + r() * 170], { floors: Math.max(2, Math.round(height / 8)), height })
  })
  return {
    model: {
      districts: [district('d1', [0, 0, 0], 140)],
      buildings: [bldg('p', [-half, 0, 0], end()), bldg('q', [half, 0, 0], end()), ...towers],
      conduits: [conduit('e', [-half, 0, 0], [half, 0, 0])],
      orbs: [],
    },
    view: [320 + Math.floor(r() * 580), 420 + Math.floor(r() * 280)],
    card: [380, 220 + Math.floor(r() * 260)],
  }
}

/** Frames until none is queued (reduced motion: a still world sleeps). */
const settle = (): void => { for (let i = 0; i < 400 && h.frames.pending() > 0; i++) h.frames.step() }

interface Grown {
  camera: ReturnType<ThreeRenderer['getCamera']>
  /** Slices after the check's own task (0: the check, and any search, ended in it). */
  slices: number
  /** Every probe ray after the card grew, in order: its origin and direction, exactly, and what it met first. */
  rays: string[]
  /** Whether the kept look failed its check and was searched again (the search measures each line's ball). */
  searched: boolean
}

/**
 * World `w` framed on its line under a short card, then the card grown: the camera where the renderer leaves it once
 * every slice has run, the slices, the probe rays, and whether a search ran.
 */
async function grown(w: World, lookSliceMs?: number): Promise<Grown> {
  const measure = vi.spyOn(performance, 'measure')
  const cast = THREE.Raycaster.prototype.intersectObjects
  const rays: string[] = []
  let on = false
  const ray = vi.spyOn(THREE.Raycaster.prototype, 'intersectObjects').mockImplementation(function (this: THREE.Raycaster, ...a: Parameters<typeof cast>) {
    const hits = cast.apply(this, a)
    if (on) {
      const h = hits[0]
      rays.push([...this.ray.origin.toArray(), ...this.ray.direction.toArray()].join(',') + (h ? ` ${String(h.object.userData.nodeId ?? h.object.userData.edgeId)}@${h.distance}` : ' -'))
    }
    return hits
  })
  const ball = vi.spyOn(THREE.Sphere.prototype, 'setFromPoints')
  const r = createThreeRenderer(h.host, { ...DEFAULT_OPTS, reducedMotion: true, lookSliceMs })
  try {
    boxCanvas(r.canvas, w.view[0], w.view[1])
    r.draw(w.model, smallText(), false)
    h.frames.step()
    void r.flyTo({ pos: [0, 40, 120], target: [0, 0, 0] }, true)
    h.frames.step()
    r.setCardReserve(380, 100)
    r.setSelected('e')
    await r.frame(['e'], true)
    settle()
    const from = measure.mock.calls.length
    const balls = ball.mock.calls.length
    on = true
    r.setCardReserve(w.card[0], w.card[1])
    // A slice a frame, each in the 0 ms task its frame queued.
    for (let k = 0; k < 3000; k++) {
      const n = measure.mock.calls.length
      h.frames.step()
      vi.advanceTimersByTime(1)
      if (measure.mock.calls.length === n) break
    }
    on = false
    const searched = ball.mock.calls.length > balls
    settle()
    return { camera: r.getCamera(), slices: measure.mock.calls.slice(from).filter((c) => c[0] === LOOK_CHECK_MEASURE).length, rays, searched }
  } finally {
    r.dispose()
    measure.mockRestore()
    ray.mockRestore()
    ball.mockRestore()
  }
}

/**
 * The camera to a part in 1e12: once the same look is landed on (the same rays, above), the views differ at most in the
 * last bit, by how many frames the orbit controls redrew it after (each takes the camera's offset round its sphere).
 */
const sameCamera = (a: Grown['camera'], b: Grown['camera'], seed: number): void => {
  ;[...a.pos, ...a.target].forEach((v, i) => expect(v, `seed ${seed}`).toBeCloseTo([...b.pos, ...b.target][i], 9))
}

describe('threeRenderer look check and search: a step a slice runs exactly the rays, and lands where, the check in one go does', () => {
  const PARTS = 8
  const PER_PART = 30 // worlds whose search was spread, per part: 240 in all
  for (let part = 0; part < PARTS; part++) {
    it(`seeded worlds and sizes, part ${part + 1} of ${PARTS}: the same rays and camera, sliced or not`, async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        let spread = 0
        let held = 0
        let heldSpread = 0
        let most = 0
        let rays = 0
        for (let seed = part * 10_000; spread < PER_PART && seed < part * 10_000 + 400; seed++) {
          const w = world(seed)
          const once = await grown(w)
          const sliced = await grown(w, 0)
          expect(once.slices, `seed ${seed}`).toBe(0) // in one go: no slice after the check
          expect(sliced.searched, `seed ${seed}`).toBe(once.searched)
          expect(sliced.rays, `seed ${seed}`).toEqual(once.rays)
          sameCamera(sliced.camera, once.camera, seed)
          if (once.searched) {
            spread++
            expect(sliced.slices, `seed ${seed}`).toBeGreaterThan(0)
          } else {
            held++
            heldSpread = Math.max(heldSpread, sliced.slices)
          }
          most = Math.max(most, sliced.slices)
          rays = Math.max(rays, once.rays.length)
        }
        expect(spread).toBe(PER_PART)
        expect(held).toBeGreaterThan(0) // and kept looks that held, with no search, the same either way
        expect(heldSpread).toBeGreaterThan(0) // a held look's check spread too, a probe ray a slice
        // Some searches went on past the near looks into the wide pass, a step a slice (each part's most is 31 to 72 slices).
        expect(most).toBeGreaterThan(30)
        expect(rays).toBeGreaterThan(9) // and probe rays: each part's most 10 to 42
      } finally {
        vi.useRealTimers()
      }
    }, 240_000)
  }
})
