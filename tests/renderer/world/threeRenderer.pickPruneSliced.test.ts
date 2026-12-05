// threeRenderer: a line close-up's test of its ends leaves out each pick tube its ray passes wide of (SETTLEFREEZE L7,
// pickCapsules) inside A2.1's sliced search, not round it. With a step's units cut small, so that each framing's search
// runs over many steps, no tube a probe ray passes wide of is ever handed to the raycast, the test did rule tubes out,
// and it ruled some out in later steps of a search, not only in its first. And the search so sliced, with a click picked
// between each two of its steps (which aims the shared ray at the canvas's corner), tests each object with the very ray
// the search in one piece tests it with, and frames each line the same, bit for bit. A tube whose capsules can't be taken (capsulesOf
// null) is never left out: it is raycast, and each line frames as it does with the capsules taken.
import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { createThreeRenderer, type ThreeRenderer } from '../../../src/renderer/src/world/engine/threeRenderer'
import type { SceneModel } from '../../../src/renderer/src/world/engine/sceneModel'
import * as capsules from '../../../src/renderer/src/world/engine/pickCapsules'
import { bldg, boxCanvas, conduit, DEFAULT_OPTS, district, orb, smallCity, smallText, withHarness } from './threeHarness'

vi.mock('three', async (orig) => ({ ...(await orig<typeof import('three')>()), WebGLRenderer: (await import('./threeHarness')).FakeWebGLRenderer }))
vi.mock('three/examples/jsm/postprocessing/EffectComposer.js', async () => ({ EffectComposer: (await import('./threeHarness')).FakeEffectComposer }))
vi.mock('three/examples/jsm/postprocessing/RenderPass.js', async () => ({ RenderPass: (await import('./threeHarness')).FakeRenderPass }))
vi.mock('three/examples/jsm/postprocessing/UnrealBloomPass.js', async () => ({ UnrealBloomPass: (await import('./threeHarness')).FakeUnrealBloomPass }))
vi.mock('three/examples/jsm/postprocessing/OutputPass.js', async () => ({ OutputPass: (await import('./threeHarness')).FakeOutputPass }))
vi.mock('../../../src/renderer/src/world/engine/pickCapsules', async (orig) => {
  const real = await orig<typeof import('../../../src/renderer/src/world/engine/pickCapsules')>()
  return { ...real, capsulesMayMeet: vi.fn(real.capsulesMayMeet), capsulesOf: vi.fn(real.capsulesOf) }
})

const h = withHarness()

type V = [number, number, number]

/** A seeded city (as threeRenderer.pickPrune's): `n` buildings on a jittered grid, `lines` lines between them, two to an orb. */
function city(seed: number, n: number, lines: number): SceneModel {
  let s = seed >>> 0
  const R = (a: number, b: number): number => {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0
    return a + (b - a) * (s / 4294967296)
  }
  const at: V[] = []
  const buildings = Array.from({ length: n }, (_, k) => {
    const p: V = [(k % 6) * 14 - 35 + R(-3, 3), 0, Math.floor(k / 6) * 14 - 28 + R(-3, 3)]
    at.push(p)
    const floors = 1 + Math.floor(R(0, 12))
    return bldg(`b${k}`, p, { floors, height: floors * 4 })
  })
  const conduits = Array.from({ length: lines }, (_, k) => {
    const i = Math.floor(R(0, n))
    const j = (i + 1 + Math.floor(R(0, n - 1))) % n
    return conduit(`l${k}`, at[i], at[j], { dashed: k % 5 === 4 })
  })
  conduits.push(conduit('o0', at[0], [70, 0, 60]), conduit('o1', at[n - 1], [70, 0, 60]))
  return {
    districts: [district('d1', [-14, 0, -10], 40), district('d2', [14, 0, 20], 40), district('d3', [70, 0, 60], 10)],
    buildings,
    conduits,
    orbs: [orb('x', [70, 0, 60])],
  }
}

const worlds: Array<() => SceneModel> = [
  smallCity,
  () => ({
    districts: [district('d1', [0, 0, 0], 300)],
    buildings: [bldg('p', [-12, 0, 0]), bldg('q', [12, 0, 0]), ...[-5, 0, 5].map((x, k) => bldg(`t${k}`, [x, 0, 0], { floors: 10, height: 40 }))],
    conduits: [conduit('e', [-12, 0, 0], [12, 0, 0], { ctrl: [0, 0, 0] }), conduit('k', [0, 0, 40], [0, 0, -40], { ctrl: [0, 60, 0] })],
    orbs: [],
  }),
  () => city(5, 24, 8),
  () => city(9, 36, 16),
]

describe('threeRenderer pick pruning inside the sliced search (A2.1 on SETTLEFREEZE #125)', () => {
  it('no tube a probe ray passes wide of reaches the raycast while a search runs over many steps, and tubes are ruled out in later steps', async () => {
    const real = (await vi.importActual<typeof capsules>('../../../src/renderer/src/world/engine/pickCapsules')).capsulesMayMeet
    let on = false
    let step = 0 // steps of the framing's search so far (lookStep)
    let ruled = 0
    let ruledLater = 0
    vi.mocked(capsules.capsulesMayMeet).mockImplementation((caps, ray) => {
      const may = real(caps, ray)
      if (on && !may) {
        ruled++
        if (step > 0) ruledLater++
      }
      return may
    })
    // Every line tube handed to a raycast during a framing, and those of them its ray passes wide of (in the tube's space).
    let tubes = 0
    let wide = 0
    const inverse = new THREE.Matrix4()
    const local = new THREE.Ray()
    const cast = THREE.Raycaster.prototype.intersectObjects
    const spy = vi.spyOn(THREE.Raycaster.prototype, 'intersectObjects').mockImplementation(function (this: THREE.Raycaster, ...a: Parameters<typeof cast>) {
      if (on) {
        for (const o of a[0]) {
          if (typeof o.userData.edgeId !== 'string') continue
          tubes++
          inverse.copy(o.matrixWorld).invert()
          local.copy(this.ray).applyMatrix4(inverse)
          if (!real(capsules.capsulesOf((o as THREE.Mesh).geometry), local)) wide++
        }
      }
      return cast.apply(this, a)
    } as typeof cast)
    let most = 0
    try {
      for (const world of worlds) {
        const model = world()
        // The whole search in the framing's own task, a step at most 64 units: many steps to a search.
        const r = createThreeRenderer(h.host, { ...DEFAULT_OPTS, lookShotMs: Infinity, lookSliceMs: Infinity, lookUnits: 64, lookStep: () => { step++ } })
        try {
          boxCanvas(r.canvas, 800, 600)
          r.draw(model, smallText(), false)
          h.frames.step()
          for (const c of model.conduits) {
            void r.flyTo({ pos: [40, 60, 90], target: [0, 0, 0] }, true)
            h.frames.step()
            r.setSelected(c.id)
            step = 0
            on = true
            await r.frame([c.id], true)
            on = false
            most = Math.max(most, step)
            h.frames.step()
          }
        } finally {
          on = false
          r.dispose()
        }
      }
    } finally {
      spy.mockRestore()
    }
    expect(most).toBeGreaterThan(1) // the searches were sliced
    expect(tubes).toBeGreaterThan(0) // line tubes were raycast
    expect(wide).toBe(0) // none of them one its ray passes wide of
    expect(ruled).toBeGreaterThan(0) // the prefilter left tubes out
    expect(ruledLater).toBeGreaterThan(0) // in later steps of a search too
  })

  it('sliced, with a click picked between each two steps, tests each object with the ray the search in one piece does and frames each line the same, bit for bit', async () => {
    vi.mocked(capsules.capsulesMayMeet).mockImplementation((await vi.importActual<typeof capsules>('../../../src/renderer/src/world/engine/pickCapsules')).capsulesMayMeet)
    // Each object a framing's search hands to a raycast, with the ray it is tested with (a click's own raycast left out).
    let on = false
    let clicking = false
    let trace: Array<string | number> = []
    const cast = THREE.Raycaster.prototype.intersectObjects
    const spy = vi.spyOn(THREE.Raycaster.prototype, 'intersectObjects').mockImplementation(function (this: THREE.Raycaster, ...a: Parameters<typeof cast>) {
      if (on && !clicking) {
        const { origin: o, direction: d } = this.ray
        for (const obj of a[0]) trace.push(String(obj.userData.edgeId ?? obj.userData.nodeId ?? obj.type), o.x, o.y, o.z, d.x, d.y, d.z)
      }
      return cast.apply(this, a)
    } as typeof cast)
    /** Every line of `model` framed from the same look: the rays of its search, then the camera it lands on. */
    const framings = async (model: SceneModel, sliced: boolean): Promise<{ rays: Array<Array<string | number>>; cams: number[]; steps: number; clicks: number }> => {
      let steps = 0
      let clicks = 0
      let clicked: ThreeRenderer | null = null // the renderer clicked between steps (sliced)
      const lookStep = (): void => {
        steps++
        if (!clicked) return
        clicking = true
        try {
          clicked.pick(10, 10) // the pointer over the canvas's corner: the shared ray aimed there
          clicks++
        } finally {
          clicking = false
        }
      }
      const r = createThreeRenderer(h.host, { ...DEFAULT_OPTS, lookShotMs: Infinity, lookSliceMs: Infinity, ...(sliced ? { lookUnits: 64 } : {}), lookStep })
      if (sliced) clicked = r
      const rays: Array<Array<string | number>> = []
      const cams: number[] = []
      try {
        boxCanvas(r.canvas, 800, 600)
        r.draw(model, smallText(), false)
        h.frames.step()
        for (const c of model.conduits) {
          void r.flyTo({ pos: [40, 60, 90], target: [0, 0, 0] }, true)
          h.frames.step()
          r.setSelected(c.id)
          trace = []
          on = true
          await r.frame([c.id], true)
          on = false
          rays.push(trace)
          h.frames.step()
          const cam = r.getCamera()
          cams.push(...cam.pos, ...cam.target)
        }
      } finally {
        on = false
        r.dispose()
      }
      return { rays, cams, steps, clicks }
    }
    /** The first index where `a` and `b` differ, bit for bit (Object.is); -2 for lengths that differ, -1 for none. */
    const firstDiff = (a: Array<string | number>, b: Array<string | number>): number => {
      if (a.length !== b.length) return -2
      for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return i
      return -1
    }
    let stepsWhole = 0
    let stepsSliced = 0
    let clicks = 0
    let rays = 0
    try {
      for (const world of worlds) {
        const whole = await framings(world(), false)
        const sliced = await framings(world(), true)
        stepsWhole += whole.steps
        stepsSliced += sliced.steps
        clicks += sliced.clicks
        expect(sliced.rays.length).toBe(whole.rays.length)
        for (let k = 0; k < whole.rays.length; k++) {
          rays += whole.rays[k].length / 7
          expect(firstDiff(sliced.rays[k], whole.rays[k]), `line ${k}: the object tested and its ray`).toBe(-1)
        }
        expect(firstDiff(sliced.cams, whole.cams), 'the cameras the lines are framed with').toBe(-1)
        expect(sliced.cams.every(Number.isFinite)).toBe(true)
      }
    } finally {
      spy.mockRestore()
    }
    expect(rays).toBeGreaterThan(0) // objects were raycast
    expect(stepsSliced).toBeGreaterThan(stepsWhole) // the sliced searches ran over more steps
    expect(clicks).toBe(stepsSliced) // a click between each two of them
  })

  it("a tube whose capsules can't be taken is never left out of the sliced search, and each line frames as it does with them", async () => {
    const real = await vi.importActual<typeof capsules>('../../../src/renderer/src/world/engine/pickCapsules')
    vi.mocked(capsules.capsulesMayMeet).mockImplementation(real.capsulesMayMeet)
    let on = false
    let tubes = 0 // line tubes handed to a raycast during framings
    const cast = THREE.Raycaster.prototype.intersectObjects
    const spy = vi.spyOn(THREE.Raycaster.prototype, 'intersectObjects').mockImplementation(function (this: THREE.Raycaster, ...a: Parameters<typeof cast>) {
      if (on) for (const o of a[0]) if (typeof o.userData.edgeId === 'string') tubes++
      return cast.apply(this, a)
    } as typeof cast)
    /** Every line of every world framed from the same look, sliced (64 units a step): the cameras landed on, the tubes raycast, and the tubes left out. */
    const framings = async (): Promise<{ cams: number[]; tubes: number; out: number }> => {
      tubes = 0
      let out = 0
      vi.mocked(capsules.capsulesMayMeet).mockImplementation((caps, ray) => {
        const may = real.capsulesMayMeet(caps, ray)
        if (on && !may) out++
        return may
      })
      const cams: number[] = []
      for (const world of worlds) {
        const model = world()
        const r = createThreeRenderer(h.host, { ...DEFAULT_OPTS, lookShotMs: Infinity, lookSliceMs: Infinity, lookUnits: 64 })
        try {
          boxCanvas(r.canvas, 800, 600)
          r.draw(model, smallText(), false)
          h.frames.step()
          for (const c of model.conduits) {
            void r.flyTo({ pos: [40, 60, 90], target: [0, 0, 0] }, true)
            h.frames.step()
            r.setSelected(c.id)
            on = true
            await r.frame([c.id], true)
            on = false
            h.frames.step()
            const cam = r.getCamera()
            cams.push(...cam.pos, ...cam.target)
          }
        } finally {
          on = false
          r.dispose()
        }
      }
      return { cams, tubes, out }
    }
    let none = 0 // capsules asked for and not taken
    try {
      const taken = await framings()
      vi.mocked(capsules.capsulesOf).mockImplementation(() => {
        none++
        return null
      })
      const notTaken = await framings()
      expect(none).toBeGreaterThan(0) // the search asked for the tubes' capsules, and got none
      expect(notTaken.out).toBe(0) // no tube left out without its capsules
      expect(taken.out).toBeGreaterThan(0) // with them, some were
      expect(notTaken.tubes).toBe(taken.tubes + taken.out) // so each tube left out with them is raycast without them
      expect(notTaken.cams.length).toBe(taken.cams.length)
      notTaken.cams.forEach((v, k) => expect(Object.is(v, taken.cams[k]), `camera number ${k}`).toBe(true))
    } finally {
      vi.mocked(capsules.capsulesOf).mockImplementation(real.capsulesOf)
      spy.mockRestore()
    }
  })
})
