// OPENDIFF diagnostic (never lands): the overview distance, the ground grid's size and divisions, and whether a grid
// line reaches the e2e top-corner 8x8 patches, at the hidden, small and audited view sizes; and the label-scale red
// (setLabelScale during a live focus shot). Prints [ODDIAG] lines for the run log.
import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { createThreeRenderer } from '../../../src/renderer/src/world/engine/threeRenderer'
import type { SceneModel } from '../../../src/renderer/src/world/engine/sceneModel'
import { bldg, cameraOf, DEFAULT_OPTS, district, orb, resizeHost, sceneOf, smallText, withHarness } from './threeHarness'

vi.mock('three', async (orig) => ({ ...(await orig<typeof import('three')>()), WebGLRenderer: (await import('./threeHarness')).FakeWebGLRenderer }))
vi.mock('three/examples/jsm/postprocessing/EffectComposer.js', async () => ({ EffectComposer: (await import('./threeHarness')).FakeEffectComposer }))
vi.mock('three/examples/jsm/postprocessing/RenderPass.js', async () => ({ RenderPass: (await import('./threeHarness')).FakeRenderPass }))
vi.mock('three/examples/jsm/postprocessing/UnrealBloomPass.js', async () => ({ UnrealBloomPass: (await import('./threeHarness')).FakeUnrealBloomPass }))
vi.mock('three/examples/jsm/postprocessing/OutputPass.js', async () => ({ OutputPass: (await import('./threeHarness')).FakeOutputPass }))

const h = withHarness()

function wideCity(): SceneModel {
  return {
    districts: [district('w', [-100, 0, 0], 20), district('e', [100, 0, 0], 20)],
    buildings: [bldg('a', [-100, 0, 0], { floors: 4, height: 12 }), bldg('b', [100, 0, 0], { floors: 2, height: 6 })],
    conduits: [],
    orbs: [],
  }
}

/** A city about the repository world's shape: ten districts over about 360 by 240, towers up to 40 high, two orbs. */
function repoCity(): SceneModel {
  const districts = []
  const buildings = []
  for (let i = 0; i < 10; i++) {
    const x = -180 + (i % 5) * 90
    const z = i < 5 ? -60 : 60
    districts.push(district(`d${i}`, [x, 0, z], 24))
    for (let k = 0; k < 4; k++) buildings.push(bldg(`b${i}_${k}`, [x - 8 + (k % 2) * 16, 0, z - 8 + (k >> 1) * 16], { floors: 2 + ((i + k) % 6), height: 6 + ((i * 7 + k * 5) % 35) }))
  }
  return { districts, buildings, conduits: [], orbs: [orb('o1', [0, 0, 160]), orb('o2', [-150, 0, -170])] }
}

const gridOf = (): THREE.GridHelper => sceneOf().children.find((c) => c instanceof THREE.GridHelper) as THREE.GridHelper

/**
 * The grid lines crossing a top-corner patch (x0..x1 by 0..8 px, as cornerPatches samples): how many, and the most a
 * crossing point shows through the fog (1 - FogExp2's factor at its view depth), with that depth.
 */
function cornerReach(W: number, H: number, x0: number, density: number): { lines: number; maxShow: number; depth: number } {
  const cam = cameraOf()
  cam.updateMatrixWorld()
  cam.updateProjectionMatrix()
  const pv = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)
  const grid = gridOf()
  grid.updateMatrixWorld()
  const pos = grid.geometry.getAttribute('position')
  const a = new THREE.Vector3()
  const b = new THREE.Vector3()
  const view = (p: THREE.Vector3): THREE.Vector3 => p.clone().applyMatrix4(cam.matrixWorldInverse)
  const toPx = (p: THREE.Vector3): [number, number] => {
    const c = p.clone().applyMatrix4(pv)
    return [((c.x + 1) / 2) * W, ((1 - c.y) / 2) * H]
  }
  const x1 = x0 + 8
  const inPatch = ([x, y]: [number, number]): boolean => x >= x0 && x <= x1 && y >= 0 && y <= 8
  let lines = 0
  let maxShow = 0
  let depth = 0
  const near = cam.near * 1.01
  for (let i = 0; i < pos.count; i += 2) {
    a.fromBufferAttribute(pos, i).applyMatrix4(grid.matrixWorld)
    b.fromBufferAttribute(pos, i + 1).applyMatrix4(grid.matrixWorld)
    // Clip to the near plane in view space (in front: z < -near).
    let va = view(a)
    let vb = view(b)
    if (va.z > -near && vb.z > -near) continue
    let wa = a.clone()
    let wb = b.clone()
    if (va.z > -near || vb.z > -near) {
      const t = (-near - va.z) / (vb.z - va.z)
      const cut = wa.clone().lerp(wb, t)
      if (va.z > -near) { wa = cut; va = view(wa) } else { wb = cut; vb = view(wb) }
    }
    // Sample along the line densely enough that consecutive samples are under 1 px apart on screen.
    const pa = toPx(wa)
    const pb = toPx(wb)
    const span = Math.hypot(pb[0] - pa[0], pb[1] - pa[1])
    // Quick reject: both ends on the same outside side of the patch, and the segment's screen box misses it.
    if (Math.max(pa[0], pb[0]) < x0 - 1 || Math.min(pa[0], pb[0]) > x1 + 1 || Math.min(pa[1], pb[1]) > 9 || Math.max(pa[1], pb[1]) < -1) {
      // a projected segment is straight: its box missing the patch means it misses
      continue
    }
    const n = Math.min(200_000, Math.max(2, Math.ceil(span * 2)))
    let hit = false
    for (let k = 0; k <= n; k++) {
      // Screen-linear parameter s maps to the 3D parameter t through the clip w (perspective-correct).
      const s = k / n
      const wA = -va.z
      const wB = -vb.z
      const t = (s * wA) / ((1 - s) * wB + s * wA)
      const p = wa.clone().lerp(wb, t)
      const px = toPx(p)
      if (!inPatch(px)) continue
      hit = true
      const d = -view(p).z
      const show = Math.exp(-density * density * d * d)
      if (show > maxShow) { maxShow = show; depth = d }
    }
    if (hit) lines++
  }
  return { lines, maxShow, depth }
}

interface Row { W: number; H: number; dist: number; size: number; divisions: number; fog: number; fov: number }

function measure(model: () => SceneModel, W: number, H: number, corners: boolean): Row & { tl?: unknown; tr?: unknown } {
  resizeHost(h.host, W, H)
  const r = createThreeRenderer(h.host, DEFAULT_OPTS)
  r.draw(model(), smallText(), false)
  void r.overview(true)
  h.frames.run(240)
  const cam = r.getCamera()
  const dist = Math.hypot(cam.pos[0] - cam.target[0], cam.pos[1] - cam.target[1], cam.pos[2] - cam.target[2])
  const grid = gridOf()
  const size = grid.userData.size as number
  const fog = (sceneOf().fog as THREE.FogExp2).density
  const row: Row & { tl?: unknown; tr?: unknown } = { W, H, dist: Math.round(dist * 10) / 10, size, divisions: size / 5, fog: Math.round(fog * 1e6) / 1e6, fov: Math.round(cameraOf().fov * 100) / 100 }
  if (corners) {
    row.tl = cornerReach(W, H, 0, fog)
    row.tr = cornerReach(W, H, W - 8, fog)
  }
  r.dispose()
  return row
}

describe('ODDIAG grid', () => {
  it('prints the overview distance, the grid and the top-corner reach at every size', () => {
    const SMALL: Array<[number, number]> = [[1, 1], [800, 1], [800, 2], [800, 4], [800, 8], [800, 16], [800, 50], [800, 600]]
    const AUDITED: Array<[number, number]> = [
      [1280, 800], [480, 2008], [480, 2712], [640, 2008], [640, 2712], [1440, 2008], [3840, 2160], [5120, 2880],
      [768, 1024], [1366, 768], [1920, 1080], [1440, 900], [1000, 700], [768, 872], [1366, 616], [1920, 928],
    ]
    for (const [name, model] of [['wide', wideCity], ['repo', repoCity]] as const) {
      const ref = measure(model, 1280, 800, false)
      console.log(`[ODDIAG] ${name} refDist ${ref.dist} (1280x800)`)
      for (const [W, H] of SMALL) {
        const t0 = performance.now()
        const row = measure(model, W, H, false)
        console.log(`[ODDIAG] ${name} small ${JSON.stringify(row)} ms ${Math.round(performance.now() - t0)}`)
      }
      for (const [W, H] of AUDITED) {
        const row = measure(model, W, H, true)
        console.log(`[ODDIAG] ${name} audited ${JSON.stringify(row)}`)
      }
    }
    expect(true).toBe(true)
  }, 900_000)
})

describe('ODDIAG label scale during a shot', () => {
  it('RED at c7915055: a label-scale change while a focus shot is live leaves the camera where the shot put it', async () => {
    let s = 1
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('lw-district') ? Math.round(150 * s) : this.classList.contains('lw-label') ? Math.round(80 * s) : 0
    })
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('lw-district') ? Math.round(40 * s) : this.classList.contains('lw-label') ? Math.round(20 * s) : 0
    })
    resizeHost(h.host, 800, 600)
    const r = createThreeRenderer(h.host, DEFAULT_OPTS)
    r.draw(repoCity(), smallText(), false)
    h.frames.run(10)
    await r.frame(['b3_1'], true)
    h.frames.run(240)
    const before = r.getCamera()
    s = 1.5
    r.setLabelScale(1.5)
    h.frames.run(240)
    const after = r.getCamera()
    const round = (v: number[]): number[] => v.map((x) => Math.round(x * 1e3) / 1e3)
    console.log(`[ODDIAG] labelscale before ${JSON.stringify(round([...before.pos, ...before.target]))} after ${JSON.stringify(round([...after.pos, ...after.target]))}`)
    expect(round([...after.pos, ...after.target])).toEqual(round([...before.pos, ...before.target]))
    r.dispose()
  })
})
