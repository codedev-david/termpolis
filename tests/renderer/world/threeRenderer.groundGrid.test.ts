// threeRenderer: the ground grid at the overview (OPENDIFF, design B). Its width is c7915055's, a pure function of the
// overview's last fit (four overview distances, in hundreds, never under 700), with two guards: a view with no room
// (1 pixel or less either way) keeps the grid it had, and no grid has more than GRID_MAX_DIVISIONS cells across. A
// flight, a framing or a refit never changes it, and a resize ends at the grid a fresh open has there.
// The GPU boundary is faked (threeHarness.ts); the scene graph, geometries and materials are real.
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { BUFFER_SETTLE_MS, createThreeRenderer } from '../../../src/renderer/src/world/engine/threeRenderer'
import { GRID_CELL, GRID_MAX_DIVISIONS } from '../../../src/renderer/src/world/engine/viewMath'
import type { SceneModel } from '../../../src/renderer/src/world/engine/sceneModel'
import { bldg, cameraOf, DEFAULT_OPTS, district, orb, resizeHost, sceneOf, smallText, withHarness } from './threeHarness'

vi.mock('three', async (orig) => ({ ...(await orig<typeof import('three')>()), WebGLRenderer: (await import('./threeHarness')).FakeWebGLRenderer }))
vi.mock('three/examples/jsm/postprocessing/EffectComposer.js', async () => ({ EffectComposer: (await import('./threeHarness')).FakeEffectComposer }))
vi.mock('three/examples/jsm/postprocessing/RenderPass.js', async () => ({ RenderPass: (await import('./threeHarness')).FakeRenderPass }))
vi.mock('three/examples/jsm/postprocessing/UnrealBloomPass.js', async () => ({ UnrealBloomPass: (await import('./threeHarness')).FakeUnrealBloomPass }))
vi.mock('three/examples/jsm/postprocessing/OutputPass.js', async () => ({ OutputPass: (await import('./threeHarness')).FakeOutputPass }))

const h = withHarness()
afterEach(() => { vi.useRealTimers() }) // a test on the fake clock (a resize's settle) never leaves it to the next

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

interface Open { size: number; dist: number; lines: number[] }

/**
 * Opens `model` in a view W by H (`before` runs before the draw), at the overview, and reads its grid: its lines only
 * when `full` (a grid that came out millions of lines wide is not read line by line).
 */
function openAt(model: () => SceneModel, W: number, H: number, before: (r: Renderer) => void = () => {}, full = true): Open {
  resizeHost(h.host, W, H)
  const r = createThreeRenderer(h.host, DEFAULT_OPTS)
  before(r)
  r.draw(model(), smallText(), false)
  void r.overview(true)
  h.frames.run(240)
  const out: Open = { size: gridOf().userData.size as number, dist: camDist(r), lines: full ? gridLines() : [] }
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

/** The most a grid can be across: GRID_MAX_DIVISIONS cells. */
const MAX_SIZE = GRID_MAX_DIVISIONS * GRID_CELL
/** A GridHelper of `size` has size / 5 + 1 lines each way, two points of three numbers each. */
const numbersFor = (size: number): number => (size / GRID_CELL + 1) * 2 * 2 * 3

describe('the ground grid at the overview', () => {
  it("has c7915055's grid at every audited size and every landscape one with the legend's and the ask bar's room", () => {
    // The whole table is printed before anything is checked.
    const rows: string[] = []
    const seen: Array<{ at: string; o: Open }> = []
    for (const [name, model] of CITIES) {
      for (const [W, H] of AUDITED) {
        const o = openAt(model, W, H)
        rows.push(`${name} ${W}x${H} dist ${o.dist.toFixed(1)} c7915055 ${sizeFor(o.dist)} now ${o.size}`)
        seen.push({ at: `${name} ${W}x${H}`, o })
      }
      for (const [W, H] of AUDITED.filter(([w, hh]) => w >= hh)) {
        const o = openAt(model, W, H, (r) => { r.setRightReserve(Math.min(320, W / 4), 640); r.setBottomReserve(Math.min(160, H / 4)) })
        rows.push(`${name} ${W}x${H} panels dist ${o.dist.toFixed(1)} c7915055 ${sizeFor(o.dist)} now ${o.size}`)
        seen.push({ at: `${name} ${W}x${H} panels`, o })
      }
    }
    console.log(rows.map((r) => `[ODGRID] ${r}`).join('\n'))
    for (const { at, o } of seen) {
      expect(o.size, `${at}: c7915055's grid`).toBe(sizeFor(o.dist))
      expect(o.size, `${at}: under the bound`).toBeLessThanOrEqual(MAX_SIZE)
      expect(o.lines.length, `${at}: size / 5 cells`).toBe(numbersFor(o.size))
      expect(onCells(o.lines, o.size), `${at}: the lines stand on the cells`).toBe(true)
    }
  }, 900_000)

  it("a view barely open has c7915055's grid too (prints its sizes)", () => {
    const rows: string[] = []
    for (const [name, model] of CITIES) {
      for (const [W, H] of THIN) {
        const o = openAt(model, W, H)
        rows.push(`${name} ${W}x${H} thin dist ${o.dist.toFixed(1)} c7915055 ${sizeFor(o.dist)} now ${o.size}`)
        expect(o.size, `${name} ${W}x${H}`).toBe(Math.min(sizeFor(o.dist), MAX_SIZE))
        expect(o.lines.length).toBe(numbersFor(o.size))
      }
    }
    console.log(rows.map((r) => `[ODGRID] ${r}`).join('\n'))
  }, 900_000)

  it('a resize portrait, landscape, portrait ends at the grid a fresh open has at each size', () => {
    const fresh = [[480, 2008], [1280, 800], [480, 2712]].map(([W, H]) => openAt(repoCity, W, H))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const resize = observedResize()
    resizeHost(h.host, 480, 2008)
    const r = createThreeRenderer(h.host, DEFAULT_OPTS)
    r.draw(repoCity(), smallText(), false)
    void r.overview(true)
    h.frames.run(240)
    expect(gridLines()).toEqual(fresh[0].lines)
    resize(1280, 800)
    vi.advanceTimersByTime(BUFFER_SETTLE_MS) // the size held
    expect(gridLines()).toEqual(fresh[1].lines)
    resize(480, 2712)
    vi.advanceTimersByTime(BUFFER_SETTLE_MS)
    expect(gridLines()).toEqual(fresh[2].lines)
    expect(fresh[0].size).not.toBe(fresh[1].size)
    r.dispose()
  })

  it('a drag keeps the grid it has until the size holds, then has the grid a fresh open has there; a pause in the drag sizes it, and the drag goes on from it', () => {
    // RZDIAG 47286000651: sized again by every resize, the grid was built again on 29 of a drag's 40 resizes, up to
    // 9.8 ms each, in the resize's own time. A drawn view's resize keeps it; the settle (the size held for
    // BUFFER_SETTLE_MS) sizes it once, for the size the view came to rest at.
    const [tall, wide] = [[480, 2008], [1280, 800]].map(([W, H]) => openAt(repoCity, W, H))
    expect(tall.size).not.toBe(wide.size)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const resize = observedResize()
    resizeHost(h.host, 480, 2008)
    const r = createThreeRenderer(h.host, DEFAULT_OPTS)
    expect(r.groundGrid(), 'no grid before the first draw').toBeNull()
    r.draw(repoCity(), smallText(), false)
    void r.overview(true)
    h.frames.run(240)
    expect(r.drawnCounts().presented, 'the view has drawn: a resize now stretches it until the size holds').toBeGreaterThan(0)
    expect(gridLines()).toEqual(tall.lines)
    expect(r.groundGrid()).toEqual({ size: tall.size, fitted: tall.size, settles: 0 })
    let geo = gridOf().geometry
    resize(1280, 800) // a divider dragged: the size has yet to hold
    expect(gridOf().geometry, 'a resize on the way keeps the grid').toBe(geo)
    expect(r.groundGrid()).toEqual({ size: tall.size, fitted: wide.size, settles: 0 })
    vi.advanceTimersByTime(BUFFER_SETTLE_MS - 1)
    expect(gridOf().geometry).toBe(geo)
    vi.advanceTimersByTime(1) // the hand held still (a pause in the drag): the grid is the one a fresh open has here
    expect(gridLines()).toEqual(wide.lines)
    expect(r.groundGrid()).toEqual({ size: wide.size, fitted: wide.size, settles: 1 })
    geo = gridOf().geometry
    resize(480, 2008) // the drag goes on
    expect(gridOf().geometry, 'the next resize on the way keeps the grid the pause sized').toBe(geo)
    expect(r.groundGrid()).toEqual({ size: wide.size, fitted: tall.size, settles: 1 })
    vi.advanceTimersByTime(BUFFER_SETTLE_MS)
    expect(gridLines()).toEqual(tall.lines)
    expect(r.groundGrid()).toEqual({ size: tall.size, fitted: tall.size, settles: 2 })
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

describe('the ground grid in a view with little or no room', () => {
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
    for (const [W, H] of [[1, 1], [0, 0], [1, 600], [800, 1]]) {
      resize(W, H)
      expect(gridOf().userData.size, `the grid while hidden at ${W}x${H}`).toBe(size)
      expect(gridLines()).toEqual(lines)
    }
    r.draw(wideCity(), smallText(), false)
    h.frames.run(240)
    expect(gridOf().userData.size, 'the grid of a draw while hidden').toBe(size)
    resize(640, 2008)
    expect(gridOf().userData.size).toBe(shown.size)
    expect(gridLines()).toEqual(shown.lines)
    r.dispose()
  })

  it('a world first drawn while hidden has the smallest grid until it has room', () => {
    for (const [name, model] of CITIES) {
      const o = openAt(model, 1, 1, () => {}, false)
      expect(o.size, `${name} drawn at 1x1`).toBe(700)
    }
  })

  it('a view open but tiny has no more than GRID_MAX_DIVISIONS cells across (prints its sizes)', () => {
    const TINY: Array<[number, number]> = [[2, 2], [3, 3], [4, 4], [6, 6], [2, 2712], [2712, 2], [3, 800]]
    const rows: string[] = []
    const seen: Array<{ at: string; o: Open }> = []
    for (const [name, model] of CITIES) {
      for (const [W, H] of TINY) {
        const o = openAt(model, W, H, () => {}, false)
        rows.push(`${name} ${W}x${H} tiny dist ${o.dist.toFixed(1)} c7915055 ${sizeFor(o.dist)} now ${o.size}`)
        seen.push({ at: `${name} ${W}x${H}`, o })
      }
    }
    console.log(rows.map((r) => `[ODGRID] ${r}`).join('\n'))
    for (const { at, o } of seen) expect(o.size, `${at}: bounded`).toBeLessThanOrEqual(MAX_SIZE)
  }, 900_000)
})
