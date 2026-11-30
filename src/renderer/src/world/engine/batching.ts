/**
 * Semantic zoom and batched drawing, the parts of it that need no WebGL: which of a building's
 * parts draw at a tier, which may share one draw call, how parts group into batches, and how the
 * pool of batches changes from one frame to the next.
 *
 * A building is drawn either as its floors (each a box with its seam outline) or as one block
 * (a single box with one outline). Every such part keeps its own three.js objects, which stay the
 * pick target and the holder of its look (focus dimming, heat, change pulses write to them); when
 * it may be batched, the objects themselves are not drawn and a shared batch draws them instead:
 * one InstancedMesh per look, which draws each box with its outline (the outline drawn on the
 * box's own faces, so a box and its edges keep the order they had as separate objects). The lines are batched
 * whole: all of them draw in two merged ribbons (buildRibbons, at the end of this file).
 */
import type { Look } from './sceneModel'
import type { ZoomTier } from './viewMath'

export type PartKind = 'floor' | 'block'

/**
 * Whether a building's part draws at `tier`. At the 'districts' tier no building draws: each
 * district is one slab (slabsFor). Nearer in, an exploded building always shows its floors; others
 * show their floors from the 'floors' tier in and one block at the 'buildings' tier.
 */
export function partDrawn(kind: PartKind, tier: ZoomTier, exploded: boolean): boolean {
  if (tier === 'districts') return false
  const floors = exploded || tier === 'floors'
  return kind === 'floor' ? floors : !floors
}

/**
 * The tier a building is drawn at. From far away its district's slab stands for it, so one standing
 * in no district (a planned part on the ring outside every district, as a linked build world has)
 * keeps the buildings tier, as an external's orb does: otherwise nothing would show it there.
 */
export function ownTier(id: string, tier: ZoomTier, districtOf: ReadonlyMap<string, string>): ZoomTier {
  return tier === 'districts' && !districtOf.has(id) ? 'buildings' : tier
}

/** A district as the slabs need it: its centre (x, y, z) and its platform's radius. */
export interface SlabDistrict { id: string; pos: readonly number[]; radius: number }
/** A building as the slabs need it: where it stands and how tall it is. */
export interface SlabBuilding { id: string; pos: readonly number[]; height: number }
/** One district drawn from far away: a hexagonal slab on its platform, `height` tall. */
export interface Slab { id: string; x: number; y: number; z: number; radius: number; height: number }

/** A slab covers this share of its platform's radius, so the platform's rim still shows round it. */
export const SLAB_INSET = 0.85
/** The lowest a slab stands (an empty district's, or one of low buildings): one floor. */
export const SLAB_MIN_HEIGHT = 3

/**
 * The district a point stands in: the nearest one whose platform contains it (the same rule that
 * gives a building its district's hue), or null outside every platform.
 */
export function districtAt(p: readonly number[], districts: readonly SlabDistrict[]): string | null {
  let best: string | null = null
  let bestD = Infinity
  for (const d of districts) {
    const dist = Math.hypot(p[0] - d.pos[0], p[2] - d.pos[2])
    if (dist <= d.radius && dist < bestD) { best = d.id; bestD = dist }
  }
  return best
}

/** Each building's district (districtAt), for the buildings that stand in one. */
export function districtsOf(buildings: readonly SlabBuilding[], districts: readonly SlabDistrict[]): Map<string, string> {
  const out = new Map<string, string>()
  for (const b of buildings) {
    const d = districtAt(b.pos, districts)
    if (d !== null) out.set(b.id, d)
  }
  return out
}

/**
 * One slab per district, in the districts' order: on the district's platform, SLAB_INSET of its
 * radius, as tall as its buildings are on average (at least SLAB_MIN_HEIGHT).
 */
export function slabsFor(districts: readonly SlabDistrict[], buildings: readonly SlabBuilding[]): Slab[] {
  const of = districtsOf(buildings, districts)
  const sum = new Map<string, { h: number; n: number }>()
  for (const b of buildings) {
    const d = of.get(b.id)
    if (d === undefined) continue
    const s = sum.get(d) ?? { h: 0, n: 0 }
    s.h += b.height
    s.n++
    sum.set(d, s)
  }
  return districts.map((d) => {
    const s = sum.get(d.id)
    const height = Math.max(SLAB_MIN_HEIGHT, s ? s.h / s.n : 0)
    return { id: d.id, x: d.pos[0], y: d.pos[1], z: d.pos[2], radius: d.radius * SLAB_INSET, height }
  })
}

/**
 * The heights of the seams drawn round a slab, one per SLAB_MIN_HEIGHT (a floor) between its foot
 * and its top: from far away a district reads as stacked floors, as its buildings do nearer in.
 */
export function slabSeams(height: number): number[] {
  const out: number[] = []
  for (let y = SLAB_MIN_HEIGHT; y < height - 0.5; y += SLAB_MIN_HEIGHT) out.push(y)
  return out
}

/**
 * How high above its ground a conduit's end sits: on a building's roof, or, at the 'districts'
 * tier, on the top of its district's slab (an end outside every district keeps `own`).
 */
export function endHeight(id: string | undefined, own: number, tier: ZoomTier, districtOf: ReadonlyMap<string, string>, slabHeight: ReadonlyMap<string, number>): number {
  if (tier !== 'districts' || id === undefined) return own
  const d = districtOf.get(id)
  const h = d === undefined ? undefined : slabHeight.get(d)
  return h === undefined ? own : h
}

/** What a click or hover picks. */
export type TierPick = { kind: 'node' | 'edge' | 'district'; id: string }

/**
 * What a pick means at `tier`: at the 'districts' tier a building stands for its district (the slab
 * drawn over it), so the pick resolves to the district; lines, externals and every pick nearer in
 * are left as they are.
 */
export function tierPick(hit: TierPick | null, tier: ZoomTier, districtOf: ReadonlyMap<string, string>): TierPick | null {
  if (!hit || tier !== 'districts' || hit.kind !== 'node') return hit
  const d = districtOf.get(hit.id)
  return d === undefined ? hit : { kind: 'district', id: d }
}

/**
 * Whether a drawn part may go into a shared batch. An exploded building swaps back to its own
 * meshes (its floors move apart and turn), and so does a part whose look moves every frame (the
 * wireframe pulse, the fading pulse): a batch holds looks that stay put.
 */
export function batchable(exploded: boolean, moving: boolean): boolean {
  return !exploded && !moving
}

/** Whether a building's floor labels may show: exploded, or hovered or selected from the 'floors' tier in. */
export function floorLabelsShown(tier: ZoomTier, exploded: boolean, target: boolean): boolean {
  return exploded || (tier === 'floors' && target)
}

/**
 * The tier drawn, given the camera's: a selected building or line, or a focus on parts (search, the
 * tree, a tour step; not a hover), keeps the buildings up. Those are the parts asked for, and a
 * small world frames them from about as far out as its overview, where slabs would stand in for them.
 */
export function heldTier(tier: ZoomTier, holding: boolean): ZoomTier {
  return holding && tier === 'districts' ? 'buildings' : tier
}

/**
 * Whether a focus holds the buildings tier (heldTier): a focus on parts does; a hover does not, but
 * a hover shown over a focus that does keeps that hold (`held`), and loses it the moment that focus
 * goes (Esc with the pointer still on a building).
 */
export function focusHolds(f: { ids: ReadonlySet<string>; hover?: boolean; held?: boolean } | null): boolean {
  if (!f) return false
  return f.hover ? f.held === true : f.ids.size > 0
}

/**
 * Whether a building's material writes depth: never while dimmed by a focus (`focus` below 1) or
 * fading out, nor where it never did (a wireframe). A nearly see-through box that wrote depth would
 * cut every line drawn after it (LINE_ORDER) in its shape, the lit ones of the focus among them.
 */
export function writesDepth(base: boolean, focus: number, fading: boolean): boolean {
  return base && focus >= 1 && !fading
}

/**
 * Whether a building's name may show among the ranked ones (nameBudget's): at the 'districts' tier only
 * district names do, and the names of parts on no district, which are drawn from far away (ownTier).
 */
export function buildingNamesShown(id: string, tier: ZoomTier, districtOf: ReadonlyMap<string, string>): boolean {
  return ownTier(id, tier, districtOf) !== 'districts'
}

/** What a box with its outline looks like, apart from its glow and its outline's colour (those go per instance). */
export interface FillLook { color: number; metalness: number; roughness: number; opacity: number; lineOpacity: number; depthWrite: boolean; fog: boolean }

/** The batch a box joins: parts with the same look share one draw call. */
export function fillKey(l: FillLook): string {
  return `fill|${l.color}|${l.metalness}|${l.roughness}|${l.opacity}|${l.lineOpacity}|${l.depthWrite}|${l.fog}`
}

/**
 * The hologram slab batch a floor or block joins (look spec §3.2): one per Look, so each look is one draw call. Its
 * state, heat, stack and glow go per instance, and the look's own motion (the wire's pulse, the fading pulse) is a
 * uniform of its shader, so a part whose look moves still shares its batch.
 */
export const slabKey = (look: Look): string => `slab|${look}`

/** The batch a conduit's moving packet joins: one per shape (`geometry`) and opacity; the colour goes per instance. */
export function packetKey(geometry: string, opacity: number, fog: boolean): string {
  return `packet|${geometry}|${opacity}|${fog}`
}

export interface BatchItem { key: string; depth: number }

/**
 * Groups items into batches by key. Within a batch the items run far first (`depth`, the squared
 * distance from the camera, falling): see-through boxes are then painted back to front, as three.js
 * sorts separate transparent objects. The result is each batch's instance index map: the i-th
 * instance of batch `key` draws item `groups.get(key)[i]`.
 */
export function groupBatches(items: readonly BatchItem[]): Map<string, number[]> {
  const groups = new Map<string, number[]>()
  items.forEach((it, i) => {
    const g = groups.get(it.key)
    if (g) g.push(i)
    else groups.set(it.key, [i])
  })
  for (const g of groups.values()) g.sort((a, b) => items[b].depth - items[a].depth)
  return groups
}

/** The batches to make and to free between the pool this frame starts with and the keys it needs. */
export function poolChanges(have: Iterable<string>, want: Iterable<string>): { add: string[]; drop: string[] } {
  const h = new Set(have)
  const w = new Set(want)
  return { add: [...w].filter((k) => !h.has(k)), drop: [...h].filter((k) => !w.has(k)) }
}

/** What of a material's own three.js builds into its shader program; its colour, opacity and the like are uniforms, set per draw. */
export interface ProgramLook {
  type: string
  transparent: boolean
  blending: number
  side: number
  vertexColors: boolean
  fog?: boolean
  customProgramCacheKey(): string
}

/**
 * The program a batch material is drawn with, as far as the material decides it: two batch materials with one key
 * share one program while the rest of three.js 0.160's WebGLPrograms key is the same. That key also holds the scene's
 * lights, fog and environment, the render target drawn to, the renderer's state, and the instancing, morph and skinning
 * the object asks for (every batch is instanced, none morphed or skinned). It is not that key: two materials with one
 * key here can still be drawn with two programs (another lighting, another target), and then the one kept is rebuilt
 * when it is next used, as any material is. A wrong key costs a program built again, never a wrong draw.
 */
export function programOf(m: ProgramLook): string {
  return [m.type, m.transparent, m.blending, m.side, m.vertexColors, m.fog === true, m.customProgramCacheKey()].join('|')
}

/**
 * Where a batch draws among the other batches (lower first): the packets, then the boxes from the
 * most opaque to the faintest. A focused part's batch so draws before the dimmed parts' batch, whose
 * boxes in front then fade over it, as the separate objects did; drawn the other way round, a faint
 * box in front would hide the focused one behind it (it writes depth).
 */
export function batchRank(kind: 'packet' | 'fill', opacity: number): number {
  return kind === 'packet' ? 0 : 2 - opacity
}

/**
 * The render order of the conduits' lines and their packets: after every batch of boxes. The
 * batches all sort at one point (transparentOrder), so a line or packet sorted among them could
 * draw before a building behind it and, writing depth, cut a dark slot through it. Drawn after
 * them, it blends over whatever stands behind it.
 */
export const LINE_ORDER = 1

/**
 * The render order of the selection mark (look spec §3.5): after the lines, so nothing lit adds onto it. Its light
 * column first, then the dark stroke round each ring, then the rings, so the column's light never lifts the stroke
 * that keeps the rings 3:1 against the brightest slab behind them (§7).
 */
export const SELECT_ORDER = { column: LINE_ORDER + 1, separator: LINE_ORDER + 2, core: LINE_ORDER + 3 } as const

/**
 * The render order of the district platforms: before everything else that is see-through but the
 * backdrop (BACKDROP_ORDER). A platform sorted by its centre could draw after a building on it, and
 * over a dimmed one (which writes no depth, writesDepth) it would lay its dark top across the
 * building. Drawn first, every building blends over the platform it stands on.
 */
export const PLATFORM_ORDER = -1

/**
 * The render order of the backdrop (the stars, the dust and the ground grid): before the platforms.
 * A platform writes depth, so a star or grid line drawn after it, behind or under it, would not show
 * through it at all; drawn first, each shows through the see-through platform as it did when the
 * platforms sorted among them.
 */
export const BACKDROP_ORDER = PLATFORM_ORDER - 1

/** A transparent render item as three.js sorts it (WebGLRenderList). */
export interface SortItem { groupOrder: number; renderOrder: number; z: number; id: number; object: { userData: { batchRank?: number } } }

/**
 * three.js's own back-to-front order for transparent objects, with one addition: batches, which all
 * sit at one point (their bounding spheres are pinned there), draw by their batchRank before falling
 * back on creation order.
 */
export function transparentOrder(a: SortItem, b: SortItem): number {
  if (a.groupOrder !== b.groupOrder) return a.groupOrder - b.groupOrder
  if (a.renderOrder !== b.renderOrder) return a.renderOrder - b.renderOrder
  if (a.z !== b.z) return b.z - a.z
  const ra = a.object.userData.batchRank
  const rb = b.object.userData.batchRank
  if (ra !== undefined && rb !== undefined && ra !== rb) return ra - rb
  return a.id - b.id
}

/** The room a batch keeps for `n` instances: grown in powers of two (at least 16), so a batch is rarely remade. */
export function batchCapacity(n: number, have: number): number {
  if (n <= have) return have
  let c = Math.max(16, have)
  while (c < n) c *= 2
  return c
}

// ---------------- the conduit ribbons (look spec §3.2) ----------------
// Every line is drawn by one of two merged meshes, the solid ribbon or the dashed one, so a city of any number of
// lines costs two draw calls. Each line is a strip of RIBBON_SEGMENTS + 1 cross sections along its quadratic curve,
// two vertices each (one per side); the vertex shader pushes them apart across the screen, so a line keeps its width
// in pixels at any distance. The centre of every cross section is the curve's own point: the ribbon runs exactly where
// the CPU curve that picking, linePoints and screenPoint use says the line is.

/** A line's curve and look as the ribbons need it: its ends and control point (heights included), and its colour in linear rgb. */
export interface RibbonLine { from: readonly number[]; to: readonly number[]; ctrl: readonly number[]; dashed: boolean; width: number; rgb: readonly number[] }
/** One merged ribbon's vertex data; `lines[k]` is the input index of its k-th line (its slot). */
export interface RibbonBuffers {
  lines: number[]
  position: Float32Array; tangent: Float32Array; side: Float32Array; t: Float32Array; edge: Float32Array
  width: Float32Array; along: Float32Array; color: Float32Array; index: Uint32Array
}
/** Cross sections per line, less one: a multiple of 20, so every point linePoints samples (k / 20) is one of them. */
export const RIBBON_SEGMENTS = 40
/** A line's width in pixels at rest, at the reference width (rate 1: conduitStyle's 0.06) and a pixel ratio of 1. */
export const RIBBON_PX = 1.5
export const RIBBON_REFERENCE_WIDTH = 0.06
/** A line's `aState`: lit (hovered, selected or in focus), at rest (no focus), dimmed (outside a focus). */
export const RIBBON_STATE = { lit: 1, rest: 0, dimmed: -1 } as const

/** The point at `t` on the quadratic curve from `a` through control `c` to `b`, as THREE.QuadraticBezierCurve3 has it. */
export function bezierPoint(a: readonly number[], c: readonly number[], b: readonly number[], t: number): [number, number, number] {
  const u = 1 - t
  const p = (k: number): number => u * u * a[k] + 2 * u * t * c[k] + t * t * b[k]
  return [p(0), p(1), p(2)]
}

/** The curve's direction at `t`, of length 1 (along x when the curve has none there, as a line from a point to itself). */
export function bezierTangent(a: readonly number[], c: readonly number[], b: readonly number[], t: number): [number, number, number] {
  const d = (k: number): number => 2 * (1 - t) * (c[k] - a[k]) + 2 * t * (b[k] - c[k])
  const v: [number, number, number] = [d(0), d(1), d(2)]
  const l = Math.hypot(v[0], v[1], v[2])
  return l > 1e-9 ? [v[0] / l, v[1] / l, v[2] / l] : [1, 0, 0]
}

/** A line's resting width in pixels at a pixel ratio of 1: RIBBON_PX at the reference width, in proportion to its own. */
export const ribbonPx = (width: number): number => RIBBON_PX * (width / RIBBON_REFERENCE_WIDTH)

function ribbonOf(lines: readonly RibbonLine[], slots: number[], segments: number): RibbonBuffers {
  const per = (segments + 1) * 2
  const n = slots.length * per
  const b: RibbonBuffers = {
    lines: slots,
    position: new Float32Array(n * 3), tangent: new Float32Array(n * 3), side: new Float32Array(n), t: new Float32Array(n),
    edge: new Float32Array(n), width: new Float32Array(n), along: new Float32Array(n), color: new Float32Array(n * 3),
    index: new Uint32Array(slots.length * segments * 6),
  }
  let ii = 0
  slots.forEach((li, k) => {
    const l = lines[li]
    const px = ribbonPx(l.width)
    let along = 0
    let last: [number, number, number] | null = null
    for (let s = 0; s <= segments; s++) {
      const t = s / segments
      const p = bezierPoint(l.from, l.ctrl, l.to, t)
      const d = bezierTangent(l.from, l.ctrl, l.to, t)
      if (last) along += Math.hypot(p[0] - last[0], p[1] - last[1], p[2] - last[2])
      last = p
      for (let side = 0; side < 2; side++) {
        const v = k * per + s * 2 + side
        b.position.set(p, v * 3)
        b.tangent.set(d, v * 3)
        b.color.set([l.rgb[0], l.rgb[1], l.rgb[2]], v * 3)
        b.side[v] = side === 0 ? -1 : 1
        b.t[v] = t
        b.edge[v] = k
        b.width[v] = px
        b.along[v] = along
      }
      if (s < segments) {
        const v = k * per + s * 2
        b.index.set([v, v + 1, v + 2, v + 1, v + 3, v + 2], ii)
        ii += 6
      }
    }
  })
  return b
}

/** The solid and the dashed ribbon of these lines: a dashed line (conduitStyle: planned or guessed) goes to the dashed one, every other to the solid. */
export function buildRibbons(lines: readonly RibbonLine[], segments = RIBBON_SEGMENTS): { solid: RibbonBuffers; dashed: RibbonBuffers } {
  const solid: number[] = []
  const dashed: number[] = []
  lines.forEach((l, i) => (l.dashed ? dashed : solid).push(i))
  return { solid: ribbonOf(lines, solid, segments), dashed: ribbonOf(lines, dashed, segments) }
}

/**
 * Writes each line's state (`stateOf` its input index: RIBBON_STATE) into a ribbon's per-vertex `out`, built with
 * `segments`. True when any vertex changed: the attribute must go to the GPU again. Nothing else is touched, so a
 * hover or focus never builds the ribbon again.
 */
export function writeRibbonState(lines: readonly number[], stateOf: (line: number) => number, out: Float32Array, segments = RIBBON_SEGMENTS): boolean {
  const per = (segments + 1) * 2
  let changed = false
  lines.forEach((li, k) => {
    const s = stateOf(li)
    if (out[k * per] === s) return
    out.fill(s, k * per, (k + 1) * per)
    changed = true
  })
  return changed
}
