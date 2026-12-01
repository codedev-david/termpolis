// threeRenderer: the same world draws the same picture on every open (OPENDIFF). Nothing a previous open, or the page
// around the map, did beforehand moves the stars, the dust, a part's fog or a line's packets, and the ground grid is sized
// by the overview the view comes to rest at, not by the fit done before the names were measured or a panel's room came.
// The GPU boundary is faked (threeHarness.ts); the scene graph, geometries and materials are real.
import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { createThreeRenderer } from '../../../src/renderer/src/world/engine/threeRenderer'
import { seededRandom, seedOf } from '../../../src/renderer/src/world/engine/seededRandom'
import type { SceneModel } from '../../../src/renderer/src/world/engine/sceneModel'
import { bldg, cameraOf, conduit, DEFAULT_OPTS, district, labelsOf, orb, resizeHost, sceneOf, smallText, withHarness, worldOf } from './threeHarness'

vi.mock('three', async (orig) => ({ ...(await orig<typeof import('three')>()), WebGLRenderer: (await import('./threeHarness')).FakeWebGLRenderer }))
vi.mock('three/examples/jsm/postprocessing/EffectComposer.js', async () => ({ EffectComposer: (await import('./threeHarness')).FakeEffectComposer }))
vi.mock('three/examples/jsm/postprocessing/RenderPass.js', async () => ({ RenderPass: (await import('./threeHarness')).FakeRenderPass }))
vi.mock('three/examples/jsm/postprocessing/UnrealBloomPass.js', async () => ({ UnrealBloomPass: (await import('./threeHarness')).FakeUnrealBloomPass }))
vi.mock('three/examples/jsm/postprocessing/OutputPass.js', async () => ({ OutputPass: (await import('./threeHarness')).FakeOutputPass }))

const h = withHarness()

/** Math.random as the page left it: a different sequence for each open (another seed, another number of calls made). */
const pageRandom = (seed: number): void => { vi.spyOn(Math, 'random').mockImplementation(seededRandom(seed)) }

/** The point clouds in the scene (the stars and the dust), each as its positions. */
const pointClouds = (scene: THREE.Object3D): number[][] => {
  const out: number[][] = []
  scene.traverse((o) => { if ((o as THREE.Points).isPoints) out.push(Array.from((o as THREE.Points).geometry.getAttribute('position').array)) })
  return out
}

/** Every fog puff and packet in the drawn world: where it is, its size and (a puff's) pace. */
const decoration = (scene: THREE.Object3D): unknown[] => {
  const out: unknown[] = []
  worldOf(scene).traverse((o) => {
    if ((o as THREE.Sprite).isSprite) out.push(['puff', o.position.toArray(), o.scale.toArray(), o.userData.sp])
    else if ((o as THREE.Mesh).isMesh && !o.userData.nodeId && !o.userData.edgeId) out.push(['mesh', o.position.toArray(), o.scale.toArray()])
  })
  return out
}

/** A world with fog on a building and an orb, and lines carrying packets. */
function foggyCity(): SceneModel {
  return {
    districts: [district('d1', [0, 0, 0], 20)],
    buildings: [bldg('a', [-6, 0, 0], { floors: 3, height: 9 }), bldg('f', [6, 0, 4], { floors: 2, height: 6, look: 'fog' })],
    conduits: [conduit('e1', [-6, 9, 0], [6, 6, 4]), conduit('e2', [6, 6, 4], [30, 2.2, 40], { dashed: true })],
    orbs: [orb('x', [30, 0, 40], true)],
  }
}

/**
 * A city wide enough that its ground grid is sized by the overview (800 across in the 800 by 600 view, 900 with the
 * legend's room, 1000 at 360 by 900), and its lines a little wider than at scale 1 but not at their widest (the overview
 * between PROTO_OVERVIEW and MAX_LINE_SCALE's): the view's shape and the panels' room change its grid, and changed its
 * line widths.
 */
function wideCity(): SceneModel {
  return {
    districts: [district('w', [-100, 0, 0], 20), district('e', [100, 0, 0], 20)],
    buildings: [bldg('a', [-100, 0, 0], { floors: 4, height: 12 }), bldg('b', [100, 0, 0], { floors: 2, height: 6 })],
    conduits: [],
    orbs: [],
  }
}
/** The legend's room as the app gives it: 320 wide, kept clear from a view 640 wide (the 800 by 600 view is). */
const legend = (r: ReturnType<typeof createThreeRenderer>): void => r.setRightReserve(320, 640)
/** Every tube's radius (the lines and their pick tubes), every packet's size and the pulse's balls, in the drawn world. */
const lineWidths = (scene: THREE.Object3D): number[][] => {
  const tubes: number[] = []
  const packets: number[] = []
  const pulses: number[] = []
  worldOf(scene).traverse((o) => {
    const g = (o as THREE.Mesh).geometry
    if (g instanceof THREE.TubeGeometry) tubes.push(g.parameters.radius)
    else if (g instanceof THREE.SphereGeometry && !o.visible) pulses.push(g.parameters.radius)
    else if ((o as THREE.Mesh).isMesh && !o.userData.nodeId && !o.userData.edgeId && o.visible) packets.push(o.scale.x)
  })
  return [tubes.sort((a, b) => a - b), packets, pulses]
}

const gridOf = (scene: THREE.Object3D): THREE.GridHelper => scene.children.find((c) => c instanceof THREE.GridHelper) as THREE.GridHelper
/** The grid's width, read from its lines. */
const gridSize = (scene: THREE.Object3D): number => {
  const g = gridOf(scene).geometry
  g.computeBoundingBox()
  return Math.round((g.boundingBox as THREE.Box3).max.x * 2)
}
const gridLines = (scene: THREE.Object3D): number[] => Array.from(gridOf(scene).geometry.getAttribute('position').array)
/** Where the district names stand in the drawn world (on the overview camera's side, turned with a turned city). */
const districtNames = (scene: THREE.Object3D): number[][] => labelsOf(worldOf(scene), 'district').map((o) => o.position.toArray().map((v) => Math.round(v * 1e4) / 1e4))

/** Draws the wide city in a new renderer: `before` runs before the draw, `after` once it is drawn. */
function wideOpen(before: (r: ReturnType<typeof createThreeRenderer>) => void, after: (r: ReturnType<typeof createThreeRenderer>) => void): { size: number; lines: number[] } {
  const r = createThreeRenderer(h.host, DEFAULT_OPTS)
  before(r)
  r.draw(wideCity(), smallText(), false)
  after(r)
  const scene = sceneOf()
  const out = { size: gridSize(scene), lines: gridLines(scene) }
  r.dispose()
  return out
}

describe('the same world draws the same picture on every open', () => {
  it('the stars and the dust are placed alike whatever Math.random returned before the map was built', () => {
    pageRandom(1)
    const a = createThreeRenderer(h.host, DEFAULT_OPTS)
    const first = pointClouds(sceneOf())
    a.dispose()
    pageRandom(0x2545f491)
    Math.random() // the page made one more call this time
    const b = createThreeRenderer(h.host, DEFAULT_OPTS)
    const second = pointClouds(sceneOf())
    b.dispose()
    expect(first).toHaveLength(2) // the stars and the dust
    expect(second).toEqual(first)
  })

  it("a part's fog and a line's packets are placed alike, and move alike, whatever Math.random returns", () => {
    const open = (seed: number): { drawn: unknown[]; moved: unknown[] } => {
      pageRandom(seed)
      h.frames.advance(1000 - h.frames.now) // each open on the same clock: the motion is the same for the same time
      const r = createThreeRenderer(h.host, DEFAULT_OPTS)
      r.draw(foggyCity(), smallText(), false)
      const drawn = decoration(sceneOf())
      h.frames.run(20)
      const moved = decoration(sceneOf())
      r.dispose()
      return { drawn, moved }
    }
    const first = open(7)
    const second = open(99)
    expect(first.drawn.filter((d) => (d as unknown[])[0] === 'puff')).toHaveLength(9) // three round the building, six round the orb
    expect(second.drawn).toEqual(first.drawn)
    expect(second.moved).toEqual(first.moved)
    expect(first.moved).not.toEqual(first.drawn) // the puffs and packets did move
  })

  it("a part's fog is its own: another part added before it leaves its puffs where they were, and two parts' puffs differ", () => {
    const puffsOf = (model: SceneModel, id: string): unknown[] => {
      const r = createThreeRenderer(h.host, DEFAULT_OPTS)
      r.draw(model, smallText(), false)
      const out: unknown[] = []
      worldOf(sceneOf()).traverse((o) => { if ((o as THREE.Sprite).isSprite && o.parent?.position.x === model.buildings.find((b) => b.id === id)?.pos[0]) out.push([o.position.toArray(), o.scale.toArray(), o.userData.sp]) })
      r.dispose()
      return out
    }
    const city = foggyCity()
    const more: SceneModel = { ...city, buildings: [bldg('g', [-14, 0, -4], { floors: 2, height: 6, look: 'fog' }), ...city.buildings] }
    const alone = puffsOf(city, 'f')
    expect(alone).toHaveLength(3)
    expect(puffsOf(more, 'f')).toEqual(alone)
    const other = puffsOf(more, 'g').map((p) => [(p as number[][])[0][1], (p as number[][])[1], (p as number[])[2]])
    expect(other).not.toEqual(alone.map((p) => [(p as number[][])[0][1], (p as number[][])[1], (p as number[])[2]]))
  })

  it("a line's packets are its own: the same line under another id starts its packets elsewhere", () => {
    const packetsOf = (id: string): unknown[] => {
      const r = createThreeRenderer(h.host, DEFAULT_OPTS)
      r.draw({ ...foggyCity(), conduits: [conduit(id, [-6, 9, 0], [6, 6, 4])] }, smallText(), false)
      const out = decoration(sceneOf()).filter((d) => (d as unknown[])[0] === 'mesh')
      r.dispose()
      return out
    }
    expect(packetsOf('e1')).toEqual(packetsOf('e1'))
    expect(packetsOf('e9')).not.toEqual(packetsOf('e1'))
  })

  it("the ground grid follows the legend's room given after the draw, as if it had been given before", () => {
    const before = wideOpen((r) => legend(r), () => {})
    const without = wideOpen(() => {}, () => {})
    expect(before.size).not.toBe(without.size) // the legend's room changes the overview, and with it the grid
    const after = wideOpen(() => {}, (r) => legend(r))
    expect(after.size).toBe(before.size)
    expect(after.lines).toEqual(before.lines)
  })

  it('the ground grid follows a resize after the draw, as if the view had opened at the new size', () => {
    let observed: ((entries?: Array<{ target: Element }>) => void) | null = null
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: (entries?: Array<{ target: Element }>) => void) { observed = cb }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    })
    const wide = wideOpen(() => {}, () => {})
    resizeHost(h.host, 360, 900)
    const tall = wideOpen(() => {}, () => {})
    expect(tall.size).not.toBe(wide.size)
    resizeHost(h.host, 800, 600)
    const resized = wideOpen(() => {}, () => {
      resizeHost(h.host, 360, 900)
      ;(observed as unknown as (entries?: Array<{ target: Element }>) => void)([{ target: h.host }])
    })
    expect(resized.size).toBe(tall.size)
    expect(resized.lines).toEqual(tall.lines)
  })

  it('a second draw in the same open (the first map, then the complete world) ends at the grid and fog of one draw', () => {
    // The wide city with fog on a building and an orb: its grid is sized by the overview, and its fog is drawn by each draw.
    const complete = (): SceneModel => ({
      ...wideCity(),
      buildings: [bldg('a', [-100, 0, 0], { floors: 4, height: 12 }), bldg('b', [100, 0, 0], { floors: 2, height: 6, look: 'fog' })],
      conduits: [conduit('e1', [-100, 12, 0], [100, 6, 0])],
      orbs: [orb('x', [0, 0, 60], true)],
    })
    const puffs = (): unknown[] => decoration(sceneOf()).filter((d) => (d as unknown[])[0] === 'puff')
    // One draw: the legend's room comes after it.
    pageRandom(3)
    const once = createThreeRenderer(h.host, DEFAULT_OPTS)
    once.draw(complete(), smallText(), false)
    legend(once)
    const one = { size: gridSize(sceneOf()), lines: gridLines(sceneOf()), puffs: puffs(), widths: lineWidths(sceneOf()) }
    once.dispose()
    // Two draws: the first map before the legend's room, the complete world after it, the page's randomness used between.
    pageRandom(11)
    const twice = createThreeRenderer(h.host, DEFAULT_OPTS)
    twice.draw({ ...complete(), orbs: [] }, smallText(), false)
    legend(twice)
    for (let i = 0; i < 5; i++) Math.random()
    twice.draw(complete(), smallText(), false)
    const two = { size: gridSize(sceneOf()), lines: gridLines(sceneOf()), puffs: puffs(), widths: lineWidths(sceneOf()) }
    twice.dispose()
    expect(one.puffs).toHaveLength(9) // three round the building, six round the orb
    expect(two.size).toBe(one.size)
    expect(two.lines).toEqual(one.lines)
    expect(two.puffs).toEqual(one.puffs)
    expect(two.widths).toEqual(one.widths)
  })

  it("a line's width is the world's own: the same whether the legend's room came before the draw or after it, and whatever the view", () => {
    const city = (): SceneModel => ({ ...wideCity(), conduits: [conduit('e1', [-100, 12, 0], [100, 6, 0]), conduit('e2', [100, 6, 0], [-100, 12, 0], { width: 0.6 })] })
    const widths = (before: (r: ReturnType<typeof createThreeRenderer>) => void, after: (r: ReturnType<typeof createThreeRenderer>) => void): number[][] => {
      const r = createThreeRenderer(h.host, DEFAULT_OPTS)
      before(r)
      r.draw(city(), smallText(), false)
      after(r)
      const out = lineWidths(sceneOf())
      r.dispose()
      return out
    }
    const after = widths(() => {}, legend)
    // Inside the band where a line's width follows the world (wider than at scale 1, short of MAX_LINE_SCALE).
    const line = Math.max(...after[0].filter((w) => w < 0.8)) // e2's line tube: the pick tubes are 0.8 * scale and over
    expect(line / (0.6 * 0.55)).toBeGreaterThan(1)
    expect(line / (0.6 * 0.55)).toBeLessThan(1.5)
    // The world's scale: its overview in the reference view (1280 by 800, no panels, the names unmeasured) stands
    // 156.57 away, and sqrt(156.57 / PROTO_OVERVIEW 120) is 1.14227.
    const scale = 1.1422717503
    expect(line).toBeCloseTo(0.6 * 0.55 * scale, 6)
    expect(Math.max(...after[0])).toBeCloseTo(0.8 * scale, 6) // the pick tubes
    expect(after[1].filter((s) => Math.abs(s - 0.7 * scale) < 1e-6).length).toBeGreaterThan(0) // the packets
    expect(Math.max(...after[2])).toBeCloseTo(0.75 * scale, 6) // the pulse's biggest ball
    expect(widths(legend, () => {})).toEqual(after)
    expect(widths((r) => r.setBottomReserve(200), () => {})).toEqual(after) // the ask bar's room, which narrows the fit's field
    resizeHost(h.host, 360, 900)
    expect(widths(() => {}, () => {})).toEqual(after)
    // A world smaller than the prototype keeps the prototype's widths: its scale is never under 1.
    const r = createThreeRenderer(h.host, DEFAULT_OPTS)
    r.draw(foggyCity(), smallText(), false)
    expect(lineWidths(sceneOf())[0]).toContain(0.3 * 0.55)
    r.dispose()
  })

  it('keeps the grid it has when a fit leaves its size as it was, and its material through a refit', () => {
    const r = createThreeRenderer(h.host, DEFAULT_OPTS)
    r.draw(wideCity(), smallText(), false)
    const grid = gridOf(sceneOf())
    const geo = grid.geometry
    const mat = grid.material
    r.setBottomReserve(1) // a fit to almost the same room: the same size
    expect(grid.geometry).toBe(geo)
    let freed = false
    geo.addEventListener('dispose', () => { freed = true })
    legend(r)
    expect(gridOf(sceneOf())).toBe(grid)
    expect(grid.geometry).not.toBe(geo)
    expect(freed).toBe(true)
    expect(grid.material).toBe(mat)
    const refit = grid.geometry
    r.setBottomReserve(2) // and again at that size: the refitted grid is kept
    expect(grid.geometry).toBe(refit)
    r.dispose()
  })
  it("a second open in the same view starts from the side a new view would: the portrait hold of the open before does not carry over", () => {
    let observed: ((entries?: Array<{ target: Element }>) => void) | null = null
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: (entries?: Array<{ target: Element }>) => void) { observed = cb }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    })
    const resized = (w: number, ht: number): void => {
      resizeHost(h.host, w, ht)
      ;(observed as unknown as (entries?: Array<{ target: Element }>) => void)([{ target: h.host }])
    }
    /** Where the overview puts the camera, and the district names (on the camera's side, turned with a portrait city). */
    const view = (r: ReturnType<typeof createThreeRenderer>): unknown => {
      void r.overview(true)
      const round = (v: number[]): number[] => v.map((x) => Math.round(x * 1e4) / 1e4)
      return { camera: round([...r.getCamera().pos, ...r.getCamera().target]), names: districtNames(sceneOf()), grid: gridSize(sceneOf()) }
    }
    // 800 by 760 (1.05 wide) is landscape to a new view, and stays portrait for a view that was portrait (PORTRAIT_HOLD).
    resizeHost(h.host, 800, 760)
    const fresh = createThreeRenderer(h.host, DEFAULT_OPTS)
    fresh.draw(wideCity(), smallText(), false)
    const want = view(fresh)
    fresh.dispose()
    resizeHost(h.host, 360, 900)
    const r = createThreeRenderer(h.host, DEFAULT_OPTS)
    r.draw(wideCity(), smallText(), false)
    const tall = (view(r) as { names: number[][] }).names
    expect(tall).not.toEqual((want as { names: number[][] }).names) // a tall view looks from the portrait side, the city turned
    resized(800, 760)
    expect((view(r) as { names: number[][] }).names).toEqual(tall) // within one open the view holds that side (a divider dragged through the band)
    r.draw(wideCity(), smallText(), false) // the next open
    expect(view(r)).toEqual(want)
    r.dispose()
  })

  it('the district names measured again at a new label size are fitted again, as if the size had come before the draw', () => {
    let s = 1
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('lw-district') ? Math.round(150 * s) : 0
    })
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('lw-district') ? Math.round(40 * s) : 0
    })
    const open = (before: (r: ReturnType<typeof createThreeRenderer>) => void, after: (r: ReturnType<typeof createThreeRenderer>) => void): unknown => {
      s = 1
      const r = createThreeRenderer(h.host, DEFAULT_OPTS)
      before(r)
      r.draw(wideCity(), smallText(), false)
      after(r)
      void r.overview(true)
      const round = (v: number[]): number[] => v.map((x) => Math.round(x * 1e4) / 1e4)
      const out = { camera: round([...r.getCamera().pos, ...r.getCamera().target]), lines: gridLines(sceneOf()) }
      r.dispose()
      return out
    }
    const twice = (r: ReturnType<typeof createThreeRenderer>): void => { s = 2; r.setLabelScale(2) }
    const plain = open(() => {}, () => {})
    const before = open(twice, () => {})
    expect(before).not.toEqual(plain) // names twice the size take more room: the overview stands further off
    expect(open(() => {}, twice)).toEqual(before)
  })
  it("pin: the district names, at their measured width, stand whole inside the overview of a view that is not the reference's height", () => {
    // The names' room is reckoned in pixels of this view (perPx from its own height): 300 wide names on an 800 by 600
    // view leave about 15 px to the view's edges; reckoned from the 800 high reference view, the west name ran 13 px off.
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('lw-district') ? 300 : 0
    })
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('lw-district') ? 40 : 0
    })
    const r = createThreeRenderer(h.host, DEFAULT_OPTS)
    r.draw(wideCity(), smallText(), false)
    void r.overview(true)
    h.frames.step()
    const cam = cameraOf()
    cam.updateMatrixWorld()
    const ends = labelsOf(worldOf(sceneOf()), 'district').map((o) => {
      const p = o.getWorldPosition(new THREE.Vector3()).project(cam)
      const x = ((p.x + 1) / 2) * 800
      return [x - 150, x + 150]
    })
    expect(ends).toHaveLength(2)
    for (const [left, right] of ends) {
      expect(left).toBeGreaterThanOrEqual(0)
      expect(right).toBeLessThanOrEqual(800)
    }
    r.dispose()
  })
})

describe('seededRandom and seedOf', () => {
  it('give the same numbers for the same seed, in [0, 1)', () => {
    const r = seededRandom(1)
    expect([r(), r(), r()]).toEqual([0.6270739405881613, 0.002735721180215478, 0.5274470399599522])
    const s = seededRandom(0x2545f491)
    expect([s(), s()]).toEqual([0.8967946809716523, 0.6961508246604353])
    const many = seededRandom(seedOf('stars'))
    for (let i = 0; i < 1000; i++) {
      const x = many()
      expect(x >= 0 && x < 1).toBe(true)
    }
  })

  it('hash a name (32-bit FNV-1a)', () => {
    expect(seedOf('')).toBe(2166136261)
    expect(seedOf('a')).toBe(3826002220)
    expect(seedOf('ab')).toBe(1294271946)
    expect(seedOf('stars')).toBe(1646985254)
    expect(seedOf('dust')).toBe(3389733797)
  })
})
