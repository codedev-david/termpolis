// threeRenderer: a line close-up's test of its ends (endsHidden) leaves out each pick tube its ray passes wide of
// (pickCapsules, L7), and its pick balls are worked out in place (D1). Neither moves a close-up: each line of each world
// below is framed the same, bit for bit, with every tube tested as without the shortcut, and after a bigger world.
import { describe, expect, it, vi } from 'vitest'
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
  return { ...real, capsulesMayMeet: vi.fn(real.capsulesMayMeet) }
})

const h = withHarness()

type V = [number, number, number]

/** The test as the renderer runs it, counting the tubes it rules out; or every tube kept (the raycast as before L7). */
async function arm(prune: boolean): Promise<{ ruled: () => number }> {
  const real = (await vi.importActual<typeof capsules>('../../../src/renderer/src/world/engine/pickCapsules')).capsulesMayMeet
  let ruled = 0
  vi.mocked(capsules.capsulesMayMeet).mockImplementation((caps, ray) => {
    if (!prune) return true
    const may = real(caps, ray)
    if (!may) ruled++
    return may
  })
  return { ruled: () => ruled }
}

/** A seeded city: `n` buildings on a jittered grid in three districts, `lines` lines between them, two to an orb. */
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

/** The gap ring round p (threeRenderer.pickFocus): only a look turned through the gap shows p. */
function gapRing(): SceneModel {
  const walls = Array.from({ length: 16 }, (_, k) => k).filter((k) => k < 5 || k > 7)
    .map((k) => bldg(`w${k}`, [8 * Math.cos((k * Math.PI) / 8), 0, 8 * Math.sin((k * Math.PI) / 8)], { floors: 10, height: 200 }))
  return {
    districts: [district('d1', [0, 0, 0], 40)],
    buildings: [bldg('p', [0, 0, 0]), bldg('q', [30, 0, 0]), ...walls],
    conduits: [conduit('e', [0, 0, 0], [30, 0, 0]), conduit('k', [0, 0, 0], [-20, 0, 25], { ctrl: [-10, 0, 30] })],
    orbs: [],
  }
}

const worlds: Array<[string, () => SceneModel]> = [
  ['the small city', smallCity],
  ['a wall', () => ({
    districts: [district('d1', [0, 0, 0], 30)],
    buildings: [bldg('p', [-20, 0, 0], { floors: 3, height: 9 }), bldg('q', [20, 0, 0], { floors: 3, height: 9 }), bldg('z', [0, 0, -15], { floors: 10, height: 30 })],
    conduits: [conduit('e', [-20, 0, 0], [20, 0, 0], { ctrl: [0, 0, 0] }), conduit('g', [20, 0, 0], [40, 0, -30], { ctrl: [30, 0, -15] })],
    orbs: [],
  })],
  ['a line through towers', () => ({
    districts: [district('d1', [0, 0, 0], 300)],
    buildings: [bldg('p', [-12, 0, 0]), bldg('q', [12, 0, 0]), ...[-5, 0, 5].map((x, k) => bldg(`t${k}`, [x, 0, 0], { floors: 10, height: 40 }))],
    conduits: [conduit('e', [-12, 0, 0], [12, 0, 0], { ctrl: [0, 0, 0] }), conduit('k', [0, 0, 40], [0, 0, -40], { ctrl: [0, 60, 0] })],
    orbs: [],
  })],
  ['a gap ring', gapRing],
  ['a seeded city', () => city(5, 24, 8)],
]

/** Each line's close-up from the same look, with the whole view and with a free strip 120 px wide: every number. */
async function shots(r: ThreeRenderer, model: SceneModel): Promise<number[]> {
  const out: number[] = []
  for (const free of [800, 120]) {
    r.setRightReserve(800 - free, 0)
    h.frames.step()
    for (const c of model.conduits) {
      void r.flyTo({ pos: [40, 60, 90], target: [0, 0, 0] }, true)
      h.frames.step()
      r.setSelected(c.id)
      await r.frame([c.id], true)
      h.frames.step()
      const cam = r.getCamera()
      out.push(...cam.pos, ...cam.target)
    }
  }
  return out
}

function drawn(model: SceneModel): ThreeRenderer {
  const r = createThreeRenderer(h.host, DEFAULT_OPTS)
  boxCanvas(r.canvas, 800, 600)
  r.draw(model, smallText(), false)
  h.frames.step()
  return r
}

/** Every number the same, bit for bit (Object.is). */
function firstDiff(a: number[], b: number[]): number {
  if (a.length !== b.length) return -2
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return i
  return -1
}

describe('threeRenderer pick pruning (SETTLEFREEZE)', () => {
  let ruledOut = 0
  it.each(worlds)('frames each line of %s the same, bit for bit, with the tubes its rays pass wide of left out (L7)', async (_name, world) => {
    await arm(false)
    const kept = drawn(world())
    const want = await shots(kept, world())
    kept.dispose()
    const pruned = await arm(true)
    const r = drawn(world())
    const got = await shots(r, world())
    r.dispose()
    expect(firstDiff(got, want)).toBe(-1)
    expect(got.every(Number.isFinite)).toBe(true)
    ruledOut += pruned.ruled()
  })

  it('left tubes out in those worlds: the shortcut was taken, not only allowed', () => {
    expect(ruledOut).toBeGreaterThan(0)
  })

  it('frames a world the same after a bigger one was framed: nothing is read from the bigger one\'s balls or groups (D1)', async () => {
    await arm(true)
    const fresh = drawn(smallCity())
    const want = await shots(fresh, smallCity())
    fresh.dispose()
    // A close-up in a city with far more pick objects and owners fills the buffers and the group pool past the small city's.
    const r = drawn(city(9, 36, 16))
    r.setSelected('l0')
    await r.frame(['l0'], true)
    h.frames.step()
    r.draw(smallCity(), smallText(), false)
    h.frames.step()
    const got = await shots(r, smallCity())
    r.dispose()
    expect(firstDiff(got, want)).toBe(-1)
  })
})
