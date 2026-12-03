// threeRenderer: the ground grid at the overview (OPENDIFF). Its width follows the overview's last fit, capped so the
// picture's top rows see none of its lines (a tall, narrow view looks down steeply, and a grid four overview distances
// wide reached its top corners), never wider than eight reference overview distances, never inside a cell of the city,
// and left as it is while the view has no room. A flight, a framing or a refit never changes it.
// The GPU boundary is faked (threeHarness.ts); the scene graph, geometries and materials are real.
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

type Renderer = ReturnType<typeof createThreeRenderer>

/** Two districts 200 apart: a small world (the reference overview about 157 out). */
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

const CITIES = [['wide', wideCity], ['repo', repoCity]] as const

/** The view sizes the e2e audits (the pane's canvas at each window and pane width), and world-visual's windows. */
const AUDITED: Array<[number, number]> = [
  [1280, 800], [480, 2008], [480, 2712], [640, 2008], [640, 2712], [1440, 2008], [3840, 2160], [5120, 2880],
  [768, 1024], [1366, 768], [1920, 1080], [1440, 900], [1000, 700], [768, 872], [1366, 616], [1920, 928], [900, 600],
]
/** Views barely open (a pane dragged nearly shut): never hidden, so the grid is fitted to them. */
const THIN: Array<[number, number]> = [[800, 2], [800, 4], [800, 8], [800, 16], [800, 50], [800, 600]]

/** c7915055's grid: four times the overview's distance, in hundreds, never under 700. */
const sizeFor = (dist: number): number => Math.max(700, Math.ceil((dist * 4) / 100) * 100)

const gridOf = (): THREE.GridHelper => sceneOf().children.find((c) => c instanceof THREE.GridHelper) as THREE.GridHelper
const gridLines = (): number[] => Array.from(gridOf().geometry.getAttribute('position').array)
const camDist = (r: Renderer): number => {
  const c = r.getCamera()
  return Math.hypot(c.pos[0] - c.target[0], c.pos[1] - c.target[1], c.pos[2] - c.target[2])
}

/**
 * How many of the grid's lines cross a top-corner patch of the picture (columns x0 to x0 + 8, rows 0 to 8, a pixel more
 * each way for a line's own width), seen by the renderer's camera as it is: each line is cut at the near plane and
 * projected, and a straight screen segment is tested against the patch exactly.
 */
function cornerLines(W: number, H: number, x0: number): number {
  const cam = cameraOf()
  cam.updateMatrixWorld()
  const pv = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)
  const grid = gridOf()
  grid.updateMatrixWorld()
  const pos = grid.geometry.getAttribute('position')
  const near = cam.near * 1.01
  const px0 = x0 - 1
  const px1 = x0 + Math.min(8, W) + 1
  const py0 = -1
  const py1 = Math.min(8, H) + 1
  const viewZ = (p: THREE.Vector3): number => p.clone().applyMatrix4(cam.matrixWorldInverse).z
  const toPx = (p: THREE.Vector3): [number, number] => {
    const c = p.clone().applyMatrix4(pv)
    return [((c.x + 1) / 2) * W, ((1 - c.y) / 2) * H]
  }
  let lines = 0
  for (let i = 0; i < pos.count; i += 2) {
    let a = new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(grid.matrixWorld)
    let b = new THREE.Vector3().fromBufferAttribute(pos, i + 1).applyMatrix4(grid.matrixWorld)
    const za = viewZ(a)
    const zb = viewZ(b)
    if (za > -near && zb > -near) continue
    if (za > -near) a = a.clone().lerp(b, (-near - za) / (zb - za))
    else if (zb > -near) b = b.clone().lerp(a, (-near - zb) / (za - zb))
    const [ax, ay] = toPx(a)
    const [bx, by] = toPx(b)
    // Liang-Barsky: the part of the screen segment inside the patch, if any.
    let t0 = 0
    let t1 = 1
    const dx = bx - ax
    const dy = by - ay
    let inside = true
    for (const [p, q] of [[-dx, ax - px0], [dx, px1 - ax], [-dy, ay - py0], [dy, py1 - ay]]) {
      if (p === 0) { if (q < 0) inside = false; continue }
      const t = q / p
      if (p < 0) t0 = Math.max(t0, t)
      else t1 = Math.min(t1, t)
    }
    if (inside && t0 <= t1) lines++
  }
  return lines
}

interface Open { size: number; floored: boolean; dist: number; lines: number[]; tl: number; tr: number }

/**
 * Opens `model` in a view W by H (`before` runs before the draw), at the overview, and reads its grid: its lines and
 * the lines in the top corners only when `full` (a grid that came out millions of lines wide is not read line by line).
 */
function openAt(model: () => SceneModel, W: number, H: number, before: (r: Renderer) => void = () => {}, full = true): Open {
  resizeHost(h.host, W, H)
  const r = createThreeRenderer(h.host, DEFAULT_OPTS)
  before(r)
  r.draw(model(), smallText(), false)
  void r.overview(true)
  h.frames.run(240)
  const out: Open = {
    size: gridOf().userData.size as number,
    floored: gridOf().userData.floored === true,
    dist: camDist(r),
    lines: full ? gridLines() : [],
    tl: full ? cornerLines(W, H, 0) : -1,
    tr: full ? cornerLines(W, H, Math.max(0, W - 8)) : -1,
  }
  r.dispose()
  return out
}

/** Every line of the grid stands on a multiple of the cell (5) across, and runs edge to edge. */
function onCells(lines: number[], size: number): boolean {
  for (let i = 0; i < lines.length; i += 3) {
    const x = lines[i]
    const z = lines[i + 2]
    if (Math.abs(x / 5 - Math.round(x / 5)) > 1e-6 || Math.abs(z / 5 - Math.round(z / 5)) > 1e-6) return false
    if (Math.abs(x) > size / 2 + 1e-6 || Math.abs(z) > size / 2 + 1e-6) return false
  }
  return true
}

/** A ResizeObserver the test calls itself: the renderer's resize, at once. */
function observedResize(): (W: number, H: number) => void {
  let observed: ((entries?: Array<{ target: Element }>) => void) | null = null
  vi.stubGlobal('ResizeObserver', class {
    constructor(cb: (entries?: Array<{ target: Element }>) => void) { observed = cb }
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  })
  return (W, H) => {
    resizeHost(h.host, W, H)
    ;(observed as unknown as (entries?: Array<{ target: Element }>) => void)([{ target: h.host }])
    h.frames.run(240)
  }
}

describe('the ground grid at the overview', () => {
  it('reaches no line into either top corner at any audited size; a landscape view keeps the grid it had (4x the overview distance)', () => {
    // The whole table is printed before anything is checked, so every size where the city's floor binds is listed.
    const rows: string[] = []
    const seen: Array<{ at: string; W: number; H: number; o: Open; was: number }> = []
    for (const [name, model] of CITIES) {
      for (const [W, H] of AUDITED) {
        const o = openAt(model, W, H)
        const was = sizeFor(o.dist)
        rows.push(`${name} ${W}x${H} dist ${o.dist.toFixed(1)} was ${was} now ${o.size} floored ${o.floored} tl ${o.tl} tr ${o.tr}`)
        seen.push({ at: `${name} ${W}x${H}`, W, H, o, was })
      }
    }
    console.log(rows.map((r) => `[ODGRID] ${r}`).join('\n'))
    for (const { at } of seen.filter((v) => v.o.floored)) console.log(`[ODGRID] FLOOR-BINDS ${at}`)
    console.log(`[ODGRID] FLOOR-BINDS audited count ${seen.filter((v) => v.o.floored).length}`)
    for (const { at, W, H, o, was } of seen) {
      expect(o.tl, `${at}: grid lines in the top left corner`).toBe(0)
      expect(o.tr, `${at}: grid lines in the top right corner`).toBe(0)
      expect(o.floored, `${at}: the city's floor won over the top rows' reach`).toBe(false)
      expect(onCells(o.lines, o.size), `${at}: the lines stand on the cells`).toBe(true)
      expect(o.size % 100).toBe(0)
      if (W >= H) expect(o.size, `${at}: a landscape view's grid is c7915055's`).toBe(was)
      else expect(o.size, `${at}: a portrait view's grid is never wider than c7915055's`).toBeLessThanOrEqual(was)
    }
  }, 900_000)

  it("a landscape view with the legend's room and the ask bar's keeps c7915055's grid", () => {
    const rows: string[] = []
    const seen: Array<{ at: string; o: Open }> = []
    for (const [name, model] of CITIES) {
      for (const [W, H] of AUDITED.filter(([w, hh]) => w >= hh)) {
        const o = openAt(model, W, H, (r) => { r.setRightReserve(Math.min(320, W / 4), 640); r.setBottomReserve(Math.min(160, H / 4)) })
        rows.push(`${name} ${W}x${H} panels dist ${o.dist.toFixed(1)} was ${sizeFor(o.dist)} now ${o.size} floored ${o.floored} tl ${o.tl} tr ${o.tr}`)
        seen.push({ at: `${name} ${W}x${H} panels`, o })
      }
    }
    console.log(rows.map((r) => `[ODGRID] ${r}`).join('\n'))
    for (const { at } of seen.filter((v) => v.o.floored)) console.log(`[ODGRID] FLOOR-BINDS ${at}`)
    for (const { at, o } of seen) {
      expect(o.size, `${at}: with the panels' room`).toBe(sizeFor(o.dist))
      expect(o.floored, `${at}: the city's floor won`).toBe(false)
      expect(o.tl + o.tr, `${at}: corner lines`).toBe(0)
    }
  }, 900_000)

  it('a view barely open is fitted too, its grid bounded (prints its sizes)', () => {
    const rows: string[] = []
    const seen: Array<{ at: string; o: Open; bound: number }> = []
    for (const [name, model] of CITIES) {
      const ref = openAt(model, 1280, 800, () => {}, false)
      for (const [W, H] of THIN) {
        const o = openAt(model, W, H)
        rows.push(`${name} ${W}x${H} thin dist ${o.dist.toFixed(1)} was ${sizeFor(o.dist)} now ${o.size} floored ${o.floored} tl ${o.tl} tr ${o.tr}`)
        seen.push({ at: `${name} ${W}x${H} thin`, o, bound: sizeFor(8 * ref.dist) + 100 })
      }
    }
    console.log(rows.map((r) => `[ODGRID] ${r}`).join('\n'))
    for (const { at } of seen.filter((v) => v.o.floored)) console.log(`[ODGRID] FLOOR-BINDS (not audited, report only) ${at}`)
    for (const { at, o, bound } of seen) {
      expect(o.size, `${at}: bounded`).toBeLessThanOrEqual(bound)
      expect(o.size, `${at}: the city and a cell around it, at the least`).toBeGreaterThanOrEqual(300)
    }
  }, 900_000)

  it('a resize portrait, landscape, portrait ends at the grid a fresh open has at each size', () => {
    const fresh = [[480, 2008], [1280, 800], [480, 2712]].map(([W, H]) => openAt(repoCity, W, H))
    const resize = observedResize()
    resizeHost(h.host, 480, 2008)
    const r = createThreeRenderer(h.host, DEFAULT_OPTS)
    r.draw(repoCity(), smallText(), false)
    void r.overview(true)
    h.frames.run(240)
    expect(gridLines()).toEqual(fresh[0].lines)
    resize(1280, 800)
    expect(gridLines()).toEqual(fresh[1].lines)
    resize(480, 2712)
    expect(gridLines()).toEqual(fresh[2].lines)
    expect(fresh[0].size).not.toBe(fresh[1].size)
    r.dispose()
  })

  it('a framing, a label size and a flight back leave the grid as the overview sized it', async () => {
    resizeHost(h.host, 480, 2008)
    const r = createThreeRenderer(h.host, DEFAULT_OPTS)
    r.draw(repoCity(), smallText(), false)
    void r.overview(true)
    h.frames.run(240)
    const lines = gridLines()
    await r.frame(['b3_1'], true)
    h.frames.run(240)
    expect(gridLines()).toEqual(lines)
    r.setLabelScale(1.5)
    h.frames.run(240)
    expect(gridLines()).toEqual(lines)
    r.setLabelScale(1)
    await r.overview(true)
    h.frames.run(240)
    expect(gridLines()).toEqual(lines)
    r.dispose()
  })
})

describe('the ground grid in a view with no room', () => {
  it('a view hidden after the draw keeps its grid, and shown again at another size has the grid of a fresh open there', () => {
    const shown = openAt(wideCity, 640, 2008)
    const resize = observedResize()
    resizeHost(h.host, 800, 600)
    const r = createThreeRenderer(h.host, DEFAULT_OPTS)
    r.draw(wideCity(), smallText(), false)
    void r.overview(true)
    h.frames.run(240)
    const size = gridOf().userData.size as number
    const lines = gridLines()
    resize(1, 1)
    expect(gridOf().userData.size, 'the grid while hidden').toBe(size)
    expect(gridLines()).toEqual(lines)
    resize(640, 2008)
    expect(gridOf().userData.size).toBe(shown.size)
    expect(gridLines()).toEqual(shown.lines)
    r.dispose()
  })

  it('a world drawn while hidden has a grid no wider than eight reference overview distances', () => {
    for (const [name, model] of CITIES) {
      const ref = openAt(model, 1280, 800, () => {}, false)
      const o = openAt(model, 1, 1, () => {}, false)
      expect(o.size, `${name} drawn at 1x1`).toBeLessThanOrEqual(sizeFor(8 * ref.dist) + 100)
    }
  })
})

describe('ODDIAG the opening turn (never lands)', () => {
  it('prints the top-corner lines with the camera turned about the overview target, every 15 degrees', () => {
    const SIZES = AUDITED
    const reached: string[] = []
    for (const [name, model] of CITIES) {
      for (const [W, H] of SIZES) {
        resizeHost(h.host, W, H)
        const r = createThreeRenderer(h.host, DEFAULT_OPTS)
        r.draw(model(), smallText(), false)
        void r.overview(true)
        h.frames.run(240)
        const c = r.getCamera()
        const cam = cameraOf()
        const t = new THREE.Vector3(...c.target)
        const rel = new THREE.Vector3(...c.pos).sub(t)
        const hits: string[] = []
        let worst = 0
        for (let deg = 0; deg < 360; deg += 15) {
          const p = rel.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), (deg * Math.PI) / 180).add(t)
          cam.position.copy(p)
          cam.lookAt(t)
          cam.updateMatrixWorld(true)
          const n = cornerLines(W, H, 0) + cornerLines(W, H, Math.max(0, W - 8))
          worst = Math.max(worst, n)
          if (n > 0) hits.push(`${deg}:${n}`)
        }
        console.log(`[ODTURN] ${name} ${W}x${H} grid ${gridOf().userData.size} target ${c.target.map((v) => v.toFixed(1)).join(',')} dist ${camDist(r).toFixed(1)} worst ${worst} hits ${hits.join(' ') || 'none'}`)
        if (worst > 0) reached.push(`${name} ${W}x${H}`)
        r.dispose()
      }
    }
    console.log(`[ODTURN] AUDITED-REACHED ${reached.length}: ${reached.join(', ') || 'none'}`)
    expect(true).toBe(true)
  }, 900_000)
})
