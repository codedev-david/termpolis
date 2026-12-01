import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { batchable, batchCapacity, batchRank, buildingNamesShown, districtAt, districtsOf, endHeight, fillKey, floorLabelsShown, focusHolds, groupBatches, heldTier, LINE_ORDER, ownTier, packetKey, partDrawn, BACKDROP_ORDER, PLATFORM_ORDER, poolChanges, programOf, SLAB_INSET, SLAB_MIN_HEIGHT, slabSeams, slabsFor, tierPick, transparentOrder, writesDepth, type SortItem } from '../../../src/renderer/src/world/engine/batching'
import { batchable, batchCapacity, batchRank, buildingNamesShown, districtAt, districtsOf, endHeight, fillKey, floorLabelsShown, focusHolds, groupBatches, heldTier, LINE_ORDER, ownTier, packetKey, partDrawn, slabKey, BACKDROP_ORDER, PLATFORM_ORDER, poolChanges, SLAB_INSET, SLAB_MIN_HEIGHT, slabSeams, slabsFor, tierPick, transparentOrder, writesDepth, type SortItem } from '../../../src/renderer/src/world/engine/batching'
import { batchable, batchCapacity, batchRank, buildingNamesShown, districtAt, districtsOf, endHeight, fillKey, floorLabelsShown, focusHolds, groupBatches, heldTier, LINE_ORDER, ownTier, packetKey, partDrawn, slabKey, BACKDROP_ORDER, PLATFORM_ORDER, poolChanges, SLAB_INSET, SLAB_MIN_HEIGHT, slabSeams, slabsFor, tierPick, transparentOrder, writesDepth, type SortItem, bezierPoint, bezierTangent, buildRibbons, RIBBON_PX, RIBBON_REFERENCE_WIDTH, RIBBON_SEGMENTS, RIBBON_STATE, ribbonPx, writeRibbonState, type RibbonLine } from '../../../src/renderer/src/world/engine/batching'
import * as THREE from 'three'

describe('partDrawn', () => {
  it('draws floors from the floors tier in, and one block further out', () => {
    expect(partDrawn('floor', 'floors', false)).toBe(true)
    expect(partDrawn('block', 'floors', false)).toBe(false)
    expect(partDrawn('floor', 'buildings', false)).toBe(false)
    expect(partDrawn('block', 'buildings', false)).toBe(true)
  })
  it('draws an exploded building as its floors nearer in', () => {
    expect(partDrawn('floor', 'buildings', true)).toBe(true)
    expect(partDrawn('block', 'buildings', true)).toBe(false)
  })
  it('draws no building part at the districts tier: the district slabs stand for them', () => {
    for (const exploded of [false, true]) {
      expect(partDrawn('floor', 'districts', exploded)).toBe(false)
      expect(partDrawn('block', 'districts', exploded)).toBe(false)
    }
  })
})

describe('ownTier', () => {
  it('a building on no district keeps the buildings tier from far away: no slab stands for it (round 3 A)', () => {
    const of = new Map([['in', 'd']])
    expect(ownTier('in', 'districts', of)).toBe('districts')
    expect(ownTier('lone', 'districts', of)).toBe('buildings')
    expect(ownTier('lone', 'floors', of)).toBe('floors')
    expect(ownTier('in', 'buildings', of)).toBe('buildings')
  })
})

const districts = [
  { id: 'd:a', pos: [0, 0, 0], radius: 10 },
  { id: 'd:b', pos: [15, 0, 0], radius: 10 },
  { id: 'd:empty', pos: [100, 0, 100], radius: 6 },
]
const buildings = [
  { id: 'b1', pos: [2, 0, 0], height: 6 },
  { id: 'b2', pos: [-3, 0, 1], height: 12 },
  { id: 'b3', pos: [9, 0, 0], height: 4 }, // inside both a and b: b is nearer
  { id: 'b4', pos: [50, 0, 50], height: 9 }, // outside every district
]

describe('district slabs', () => {
  it('finds the nearest district whose platform holds a point', () => {
    expect(districtAt([2, 0, 0], districts)).toBe('d:a')
    expect(districtAt([9, 0, 0], districts)).toBe('d:b')
    expect(districtAt([10, 0, 0], districts)).toBe('d:b')
    expect(districtAt([50, 0, 50], districts)).toBeNull()
    expect(districtAt([0, 0, 0], [])).toBeNull()
  })
  it('maps each building in a district to it, and leaves out the ones outside', () => {
    expect([...districtsOf(buildings, districts)]).toEqual([['b1', 'd:a'], ['b2', 'd:a'], ['b3', 'd:b']])
  })
  it('draws one slab per district footprint, as tall as its buildings on average', () => {
    const slabs = slabsFor(districts, buildings)
    expect(slabs.map((s) => s.id)).toEqual(['d:a', 'd:b', 'd:empty'])
    expect(slabs[0]).toEqual({ id: 'd:a', x: 0, y: 0, z: 0, radius: 10 * SLAB_INSET, height: 9 })
    expect(slabs[1]).toMatchObject({ x: 15, z: 0, height: 4 })
    expect(slabs[2]).toEqual({ id: 'd:empty', x: 100, y: 0, z: 100, radius: 6 * SLAB_INSET, height: SLAB_MIN_HEIGHT })
    expect(slabsFor([], buildings)).toEqual([])
  })
  // A pin, not a new behaviour: it holds slabsFor to the invariant threeRenderer's districtBoxes reads every plate's
  // height by after a whole draw, so a change that breaks it fails here before it shows as a missing box.
  it('pin: gives every district a slab, in order: a one-file one, an empty one, and every one when there are no buildings (districtBoxes reads each plate height from them)', () => {
    const ids = districts.map((d) => d.id)
    // d:b holds one building (b3), d:empty none.
    expect([...districtsOf(buildings, districts)].filter(([, d]) => d === 'd:b')).toHaveLength(1)
    expect(slabsFor(districts, buildings).map((s) => s.id)).toEqual(ids)
    expect(slabsFor(districts, []).map((s) => [s.id, s.height])).toEqual(ids.map((id) => [id, SLAB_MIN_HEIGHT]))
    for (const sl of slabsFor(districts, buildings)) expect(Number.isFinite(sl.height) && sl.height >= SLAB_MIN_HEIGHT).toBe(true)
  })
  it('keeps a slab at least one floor tall', () => {
    expect(slabsFor([districts[0]], [{ id: 'low', pos: [0, 0, 0], height: 1 }])[0].height).toBe(SLAB_MIN_HEIGHT)
  })
  it('draws a seam round a slab at every floor between its foot and its top', () => {
    expect(slabSeams(SLAB_MIN_HEIGHT)).toEqual([])
    expect(slabSeams(10)).toEqual([3, 6, 9])
    expect(slabSeams(9.2)).toEqual([3, 6]) // not one just under the top
  })
  it('ends a conduit on its district slab top at the districts tier, on the roof nearer in', () => {
    const of = new Map([['b1', 'd:a'], ['b9', 'd:gone']])
    const h = new Map([['d:a', 9]])
    expect(endHeight('b1', 6, 'districts', of, h)).toBe(9)
    expect(endHeight('b1', 6, 'buildings', of, h)).toBe(6)
    expect(endHeight('b1', 6, 'floors', of, h)).toBe(6)
    expect(endHeight('ext', 2, 'districts', of, h)).toBe(2) // an external: in no district
    expect(endHeight('b9', 5, 'districts', of, h)).toBe(5) // a district with no slab
    expect(endHeight(undefined, 3, 'districts', of, h)).toBe(3) // an end at no part
  })
})

describe('tierPick', () => {
  const of = new Map([['b1', 'd:a']])
  it('resolves a building to its district at the districts tier', () => {
    expect(tierPick({ kind: 'node', id: 'b1' }, 'districts', of)).toEqual({ kind: 'district', id: 'd:a' })
  })
  it('leaves lines, externals, misses and every nearer tier as they are', () => {
    expect(tierPick({ kind: 'edge', id: 'e1' }, 'districts', of)).toEqual({ kind: 'edge', id: 'e1' })
    expect(tierPick({ kind: 'node', id: 'ext' }, 'districts', of)).toEqual({ kind: 'node', id: 'ext' })
    expect(tierPick({ kind: 'district', id: 'd:a' }, 'districts', of)).toEqual({ kind: 'district', id: 'd:a' })
    expect(tierPick(null, 'districts', of)).toBeNull()
    expect(tierPick({ kind: 'node', id: 'b1' }, 'buildings', of)).toEqual({ kind: 'node', id: 'b1' })
    expect(tierPick({ kind: 'node', id: 'b1' }, 'floors', of)).toEqual({ kind: 'node', id: 'b1' })
  })
})

describe('batchable', () => {
  it('batches only parts that are not exploded and whose look stays put', () => {
    expect(batchable(false, false)).toBe(true)
    expect(batchable(true, false)).toBe(false)
    expect(batchable(false, true)).toBe(false)
  })
})

describe('labels by tier', () => {
  it('shows floor labels for an exploded building, or a hovered or selected one up close', () => {
    expect(floorLabelsShown('districts', true, false)).toBe(true)
    expect(floorLabelsShown('floors', false, true)).toBe(true)
    expect(floorLabelsShown('floors', false, false)).toBe(false)
    expect(floorLabelsShown('buildings', false, true)).toBe(false)
  })
  it('shows only district names at the districts tier', () => {
    const districtOf = new Map([['a', 'd1']])
    expect(buildingNamesShown('a', 'districts', districtOf)).toBe(false)
    expect(buildingNamesShown('a', 'buildings', districtOf)).toBe(true)
    expect(buildingNamesShown('a', 'floors', districtOf)).toBe(true)
    // A part on no district is drawn from far away, so its name may show there (round 5 M5)
    expect(buildingNamesShown('ring', 'districts', districtOf)).toBe(true)
  })
  it('keeps the buildings up while a building or line is selected, however far out', () => {
    expect(heldTier('districts', true)).toBe('buildings')
    expect(heldTier('districts', false)).toBe('districts')
    expect(heldTier('buildings', true)).toBe('buildings')
    expect(heldTier('floors', true)).toBe('floors')
  })
})

describe('focusHolds', () => {
  const ids = new Set(['b1'])
  it('holds for a focus on parts, not for none or an empty one', () => {
    expect(focusHolds(null)).toBe(false)
    expect(focusHolds({ ids: new Set() })).toBe(false)
    expect(focusHolds({ ids })).toBe(true)
  })
  it('holds for a hover only over a focus that held, and lets go when that focus goes (Esc on a building)', () => {
    expect(focusHolds({ ids, hover: true })).toBe(false)
    expect(focusHolds({ ids, hover: true, held: false })).toBe(false)
    expect(focusHolds({ ids, hover: true, held: true })).toBe(true)
  })
})

describe('writesDepth', () => {
  it('writes depth for a lit, settled building that ever did', () => {
    expect(writesDepth(true, 1, false)).toBe(true)
  })
  it('writes none while dimmed, fading, or for a wireframe: a lit line behind it must show', () => {
    expect(writesDepth(true, 0.12, false)).toBe(false)
    expect(writesDepth(true, 0, false)).toBe(false)
    expect(writesDepth(true, 1, true)).toBe(false)
    expect(writesDepth(false, 1, false)).toBe(false)
  })
})

describe('batch keys', () => {
  const fill = { color: 1, metalness: 0.5, roughness: 0.3, opacity: 0.88, lineOpacity: 1, depthWrite: true, fog: true }
  it('puts parts with the same look in one batch, and parts with another look in another', () => {
    expect(fillKey(fill)).toBe(fillKey({ ...fill }))
    expect(fillKey(fill)).not.toBe(fillKey({ ...fill, opacity: 0.1056 }))
    expect(fillKey(fill)).not.toBe(fillKey({ ...fill, depthWrite: false }))
    expect(fillKey(fill)).not.toBe(fillKey({ ...fill, lineOpacity: 0.12 }))
    expect(packetKey('a', 1, true)).not.toBe(packetKey('b', 1, true))
    expect(packetKey('a', 1, true)).toBe('packet|a|1|true')
  })
  it('each Look keys its own slab pool, apart from every packet pool', () => {
    const looks = ['solid', 'wire', 'amber', 'fog', 'fading'] as const
    const keys = looks.map(slabKey)
    expect(new Set(keys).size).toBe(looks.length)
    expect(keys).toEqual(['slab|solid', 'slab|wire', 'slab|amber', 'slab|fog', 'slab|fading'])
    for (const k of keys) expect(k.startsWith('packet|')).toBe(false)
  })
})

describe('groupBatches', () => {
  it('groups by key, far first within each batch', () => {
    const g = groupBatches([
      { key: 'a', depth: 1 }, { key: 'b', depth: 5 }, { key: 'a', depth: 9 }, { key: 'a', depth: 4 },
    ])
    expect([...g.keys()]).toEqual(['a', 'b'])
    expect(g.get('a')).toEqual([2, 3, 0])
    expect(g.get('b')).toEqual([1])
  })
  it('makes no batch from nothing', () => {
    expect(groupBatches([]).size).toBe(0)
  })
})

describe('programOf', () => {
  it('keys a material by what three.js builds into its program, not by its uniforms', () => {
    const box = (extra: object = {}): THREE.Material => Object.assign(new THREE.MeshStandardMaterial({ fog: true, transparent: true }), { customProgramCacheKey: () => 'lw-box-batch' }, extra)
    const k = programOf(box())
    const lit = new THREE.MeshStandardMaterial({ fog: true, transparent: true, color: 0xff0000, opacity: 0.3, metalness: 0.9, roughness: 0.1 })
    lit.customProgramCacheKey = () => 'lw-box-batch'
    expect(programOf(lit)).toBe(k) // colour, opacity, metalness and roughness are uniforms
    expect(programOf(box({ transparent: false }))).not.toBe(k)
    expect(programOf(box({ blending: THREE.AdditiveBlending }))).not.toBe(k)
    expect(programOf(box({ side: THREE.DoubleSide }))).not.toBe(k)
    expect(programOf(box({ vertexColors: true }))).not.toBe(k)
    expect(programOf(box({ fog: false }))).not.toBe(k)
    expect(programOf(box({ customProgramCacheKey: () => 'other' }))).not.toBe(k)
    const basic = new THREE.MeshBasicMaterial({ fog: true, transparent: true })
    basic.customProgramCacheKey = () => 'lw-box-batch'
    expect(programOf(basic)).not.toBe(k)
    expect(programOf(Object.assign(new THREE.LineBasicMaterial(), { fog: undefined }))).toBe(programOf(Object.assign(new THREE.LineBasicMaterial(), { fog: false })))
  })
})

describe('poolChanges', () => {
  it('adds the keys it lacks and drops the ones no longer wanted', () => {
    expect(poolChanges(['a', 'b'], ['b', 'c'])).toEqual({ add: ['c'], drop: ['a'] })
    expect(poolChanges([], [])).toEqual({ add: [], drop: [] })
  })
})

describe('batchCapacity', () => {
  it('keeps the room it has while it is enough, else grows in powers of two from 16', () => {
    expect(batchCapacity(10, 32)).toBe(32)
    expect(batchCapacity(1, 0)).toBe(16)
    expect(batchCapacity(17, 0)).toBe(32)
    expect(batchCapacity(100, 32)).toBe(128)
  })
})

describe('batch draw order', () => {
  const item = (o: Partial<SortItem> & { rank?: number }): SortItem => ({ groupOrder: 0, renderOrder: 0, z: 0, id: 0, ...o, object: { userData: o.rank === undefined ? {} : { batchRank: o.rank } } })
  it('draws packets first, then boxes from the most opaque to the faintest', () => {
    expect(batchRank('packet', 1)).toBeLessThan(batchRank('fill', 0.88))
    expect(batchRank('fill', 0.88)).toBeLessThan(batchRank('fill', 0.1056))
  })
  it('keeps three.js order: group, render order, far first, then creation', () => {
    expect(transparentOrder(item({ groupOrder: 1 }), item({ groupOrder: 2 }))).toBeLessThan(0)
    expect(transparentOrder(item({ renderOrder: 3 }), item({ renderOrder: 1 }))).toBeGreaterThan(0)
    expect(transparentOrder(item({ z: 0.9 }), item({ z: 0.2 }))).toBeLessThan(0)
    expect(transparentOrder(item({ id: 4 }), item({ id: 7 }))).toBeLessThan(0)
  })
  it('orders batches at one point by rank before creation', () => {
    expect(transparentOrder(item({ id: 1, rank: 1.9 }), item({ id: 2, rank: 1.1 }))).toBeGreaterThan(0)
    expect(transparentOrder(item({ id: 1, rank: 1.1 }), item({ id: 2, rank: 1.1 }))).toBeLessThan(0)
    expect(transparentOrder(item({ id: 5, rank: 1 }), item({ id: 2 }))).toBeGreaterThan(0)
  })
  it('draws the platforms before every batch, even a nearer platform, and the lines after them', () => {
    const platform = item({ renderOrder: PLATFORM_ORDER, z: 0.1, id: 9 })
    const batch = item({ z: 0.8, id: 1, rank: 1.88 })
    expect(transparentOrder(platform, batch)).toBeLessThan(0)
    expect(transparentOrder(item({ renderOrder: LINE_ORDER }), batch)).toBeGreaterThan(0)
  })
  it('draws the backdrop before the platforms, even a nearer star', () => {
    expect(BACKDROP_ORDER).toBeLessThan(PLATFORM_ORDER)
    expect(transparentOrder(item({ renderOrder: BACKDROP_ORDER, z: 0.01, id: 1 }), item({ renderOrder: PLATFORM_ORDER, z: 0.9, id: 2 }))).toBeLessThan(0)
  })
})

describe('ribbon geometry (look spec §3.2)', () => {
  const line = (over: Partial<RibbonLine> = {}): RibbonLine =>
    ({ from: [0, 0, 0], to: [10, 0, 0], ctrl: [5, 4, 0], dashed: false, width: RIBBON_REFERENCE_WIDTH, rgb: [0.2, 0.4, 0.8], ...over })

  it('a dashed conduit goes to the dashed ribbon, a solid one to the solid ribbon', () => {
    const { solid, dashed } = buildRibbons([line(), line({ dashed: true }), line(), line({ dashed: true, width: 0.12 })], 4)
    expect(solid.lines).toEqual([0, 2])
    expect(dashed.lines).toEqual([1, 3])
    // five cross sections of two vertices per line, four quads of two triangles
    expect(solid.side).toHaveLength(2 * 10)
    expect(solid.index).toHaveLength(2 * 4 * 6)
    expect(Array.from(solid.index.slice(0, 6))).toEqual([0, 1, 2, 1, 3, 2])
    expect(Array.from(solid.index.slice(24, 30))).toEqual([10, 11, 12, 11, 13, 12]) // the second line starts at its own slot
    expect(Array.from(dashed.edge.slice(0, 10))).toEqual(Array(10).fill(0))
    expect(Array.from(dashed.edge.slice(10))).toEqual(Array(10).fill(1))
    expect(dashed.width[10]).toBeCloseTo(2 * RIBBON_PX) // twice the reference width, twice the pixels
    expect(Array.from(solid.side.slice(0, 4))).toEqual([-1, 1, -1, 1])
    expect(Array.from(solid.t.slice(0, 10))).toEqual([0, 0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1, 1])
  })

  it('no ribbon is dashed unless conduitStyle says dashed', () => {
    const { solid, dashed } = buildRibbons([line(), line(), line()])
    expect(dashed.lines).toEqual([])
    expect(dashed.position).toHaveLength(0)
    expect(dashed.index).toHaveLength(0)
    expect(solid.lines).toEqual([0, 1, 2])
    const none = buildRibbons([])
    expect(none.solid.lines).toEqual([])
    expect(none.dashed.lines).toEqual([])
  })

  it('the centre of every cross section is the curve point THREE.QuadraticBezierCurve3 gives, and its tangent the curve direction', () => {
    const l = line({ from: [1, 2, 3], to: [-7, 5, 11], ctrl: [4, 9, -2] })
    const { solid } = buildRibbons([l], RIBBON_SEGMENTS)
    const c = new THREE.QuadraticBezierCurve3(new THREE.Vector3(1, 2, 3), new THREE.Vector3(4, 9, -2), new THREE.Vector3(-7, 5, 11))
    for (let s = 0; s <= RIBBON_SEGMENTS; s++) {
      const p = c.getPoint(s / RIBBON_SEGMENTS)
      const d = c.getTangent(s / RIBBON_SEGMENTS)
      for (const v of [s * 2, s * 2 + 1]) {
        expect(solid.position[v * 3]).toBeCloseTo(p.x, 4)
        expect(solid.position[v * 3 + 1]).toBeCloseTo(p.y, 4)
        expect(solid.position[v * 3 + 2]).toBeCloseTo(p.z, 4)
        expect(solid.tangent[v * 3]).toBeCloseTo(d.x, 4)
        expect(solid.tangent[v * 3 + 1]).toBeCloseTo(d.y, 4)
        expect(solid.tangent[v * 3 + 2]).toBeCloseTo(d.z, 4)
        expect(Array.from(solid.color.slice(v * 3, v * 3 + 3)).map((x) => +x.toFixed(4))).toEqual([0.2, 0.4, 0.8])
      }
    }
    // the distance along runs from 0 to the polyline's length, rising
    expect(solid.along[0]).toBe(0)
    expect(solid.along[1]).toBe(0)
    for (let s = 1; s <= RIBBON_SEGMENTS; s++) expect(solid.along[s * 2]).toBeGreaterThan(solid.along[s * 2 - 2])
    const pts = c.getPoints(RIBBON_SEGMENTS)
    expect(solid.along[RIBBON_SEGMENTS * 2]).toBeCloseTo(pts.reduce((n, q, i) => (i ? n + q.distanceTo(pts[i - 1]) : 0), 0), 3)
    expect(bezierPoint([0, 0, 0], [1, 2, 0], [2, 0, 0], 0.5)).toEqual([1, 1, 0])
    expect(bezierTangent([0, 0, 0], [1, 0, 0], [2, 0, 0], 0.3)).toEqual([1, 0, 0])
    expect(bezierTangent([0, 0, 0], [0, 0, 0], [0, 0, 0], 0.3)).toEqual([1, 0, 0]) // a line from a point to itself
    expect(bezierTangent([0, 0, 0], [0, 0, 0], [0, 0, 3], 1)).toEqual([0, 0, 1])
    expect(ribbonPx(RIBBON_REFERENCE_WIDTH)).toBe(RIBBON_PX)
    expect(ribbonPx(RIBBON_REFERENCE_WIDTH / 2)).toBeCloseTo(RIBBON_PX / 2)
  })

  it('writes a line state only where it changed, and says whether anything did', () => {
    const { solid } = buildRibbons([line(), line(), line()], 2)
    const per = 6
    const out = new Float32Array(solid.side.length)
    const state = [RIBBON_STATE.rest, RIBBON_STATE.rest, RIBBON_STATE.rest]
    expect(writeRibbonState(solid.lines, (i) => state[i], out, 2)).toBe(false)
    state[1] = RIBBON_STATE.lit
    state[2] = RIBBON_STATE.dimmed
    expect(writeRibbonState(solid.lines, (i) => state[i], out, 2)).toBe(true)
    expect(Array.from(out)).toEqual([...Array(per).fill(0), ...Array(per).fill(1), ...Array(per).fill(-1)])
    expect(writeRibbonState(solid.lines, (i) => state[i], out, 2)).toBe(false)
    // a ribbon's k-th line is its input line lines[k]
    const out2 = new Float32Array(per * 2)
    expect(writeRibbonState([2, 0], (i) => state[i], out2, 2)).toBe(true)
    expect(Array.from(out2)).toEqual([...Array(per).fill(-1), ...Array(per).fill(0)])
    expect(RIBBON_SEGMENTS % 20).toBe(0) // linePoints samples k / 20: every one of them is a cross section
    const big = new Float32Array((RIBBON_SEGMENTS + 1) * 2)
    expect(writeRibbonState([0], () => RIBBON_STATE.lit, big)).toBe(true)
    expect(big.every((x) => x === 1)).toBe(true)
  })
})
