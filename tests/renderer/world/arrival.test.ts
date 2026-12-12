// The arrival (look spec §3.8, plan Task 17): the pure timeline of the world's first open. It lives in themes.ts with the
// shaders that draw it (LB-1: the holo modules are themes.ts's), so the renderer cluster gains no module (GROUPCAP).
import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import {
  ARRIVAL, ARRIVE_LINES, arrivalAt, arrivingLines, arrivalEase, arriveGrow, districtArrive, DISC_FRAG, discUniforms, glf, ORB_FRAG, orbUniforms,
  RIBBON_FRAG, ribbonUniforms, SLAB_FRAG, SLAB_VERT, slabUniforms, type StageMark,
} from '../../../src/renderer/src/world/engine/themes'

const LAYERS = ['disc', 'buildings', 'conduits', 'orbs'] as const
const DONE = { disc: 1, buildings: 1, conduits: 1, orbs: 1 }
const disc: Extract<StageMark, { kind: 'disc' }> = { kind: 'disc', center: [0, 0], radius: 40, color: '#3fd0ff', arcColor: '#ffae42', moving: true }
/** A fine walk over the timeline and a little past it, in seconds. */
const TIMES = Array.from({ length: 401 }, (_, k) => (k / 400) * (ARRIVAL.end + 0.4))

describe('the arrival', () => {
  it('the arrival ends by 1.6 s and every layer reaches 1', () => {
    expect(ARRIVAL.end).toBeLessThanOrEqual(1.6)
    for (const count of [1, 2, 5, 12]) {
      for (let i = 0; i < count; i++) {
        expect(arrivalAt(0, i, count)).toEqual({ disc: 0, buildings: 0, conduits: 0, orbs: 0 })
        // Exactly 1 at the end and after it (the shaders' done values), never a hair under.
        for (const t of [ARRIVAL.end, ARRIVAL.end + 0.01, 60]) expect(arrivalAt(t, i, count)).toEqual(DONE)
      }
    }
    // Each layer's own span ends by the end.
    expect(ARRIVAL.disc[1]).toBeLessThanOrEqual(ARRIVAL.end)
    expect(ARRIVAL.conduits[1]).toBeLessThanOrEqual(ARRIVAL.end)
    expect(ARRIVAL.orbs[1]).toBeLessThanOrEqual(ARRIVAL.end)
    expect(districtArrive(11, 12) + ARRIVAL.build).toBeLessThanOrEqual(ARRIVAL.end)
  })

  it('the layers come in order: the disc, the buildings district by district, the conduits, the orbs', () => {
    const count = 5
    const starts = (layer: (typeof LAYERS)[number], i = 0): number => TIMES.find((t) => arrivalAt(t, i, count)[layer] > 0) as number
    const ends = (layer: (typeof LAYERS)[number], i = 0): number => TIMES.find((t) => arrivalAt(t, i, count)[layer] === 1) as number
    expect(starts('disc')).toBeLessThan(starts('buildings'))
    expect(starts('buildings')).toBeLessThan(starts('conduits'))
    expect(starts('conduits')).toBeLessThan(starts('orbs'))
    expect(ends('disc')).toBeLessThanOrEqual(ends('buildings'))
    expect(ends('buildings', count - 1)).toBeLessThanOrEqual(ends('conduits'))
    expect(ends('conduits')).toBeLessThanOrEqual(ends('orbs'))
    // District by district: each starts after the one before it, the first at buildFrom, the last buildSpread later.
    for (let i = 1; i < count; i++) expect(starts('buildings', i)).toBeGreaterThan(starts('buildings', i - 1))
    expect(districtArrive(0, count)).toBe(ARRIVAL.buildFrom)
    expect(districtArrive(count - 1, count)).toBeCloseTo(ARRIVAL.buildFrom + ARRIVAL.buildSpread, 12)
    // One district (or none): it starts at buildFrom; one out of range is held to the range.
    expect([districtArrive(0, 1), districtArrive(0, 0), districtArrive(-3, 4), districtArrive(9, 4)]).toEqual(
      [ARRIVAL.buildFrom, ARRIVAL.buildFrom, ARRIVAL.buildFrom, ARRIVAL.buildFrom + ARRIVAL.buildSpread])
  })

  it('each layer only rises, from 0 to 1, eased at both ends', () => {
    for (const i of [0, 3]) {
      let was = arrivalAt(0, i, 4)
      for (const t of TIMES) {
        const now = arrivalAt(t, i, 4)
        for (const l of LAYERS) {
          expect(now[l]).toBeGreaterThanOrEqual(was[l])
          expect(now[l]).toBeGreaterThanOrEqual(0)
          expect(now[l]).toBeLessThanOrEqual(1)
        }
        was = now
      }
    }
    // The smoothstep cubic: 0, a half at the middle, 1, flat at both ends.
    expect([arrivalEase(-1), arrivalEase(0), arrivalEase(0.5), arrivalEase(1), arrivalEase(2)]).toEqual([0, 0, 0.5, 1, 1])
    expect(arrivalEase(0.01)).toBeLessThan(0.01)
    expect(arrivalEase(0.99)).toBeGreaterThan(0.99)
    // A district's buildings grow over ARRIVAL.build from its delay, as the slab shader grows them.
    expect([arriveGrow(0.2, 0.25), arriveGrow(0.25 + ARRIVAL.build / 2, 0.25), arriveGrow(0.25 + ARRIVAL.build, 0.25)]).toEqual([0, 0.5, 1])
    expect(arrivalAt(1, 2, 5).buildings).toBe(arriveGrow(1, districtArrive(2, 5)))
  })

  it('the shaders draw the same timeline, and every one rests done until the arrival runs', () => {
    // The slabs (and the districts' outlines and seams) grow toward the ground by holoGrow: the same ease over ARRIVAL.build.
    for (const src of [SLAB_VERT, ARRIVE_LINES]) {
      expect(src).toContain(`clamp((now - delay) / ${glf(ARRIVAL.build)}, 0.0, 1.0)`)
      expect(src).toContain('g * g * (3.0 - 2.0 * g)')
      expect(src).toMatch(/attribute float aArrive;/)
      expect(src).toMatch(/uniform float uArrive;/)
    }
    // A slab grown to nothing adds no light (its fill and edges fade with it).
    expect(SLAB_VERT).toMatch(/vGrow = holoGrow\(uArrive, aArrive\);/)
    expect(SLAB_FRAG).toMatch(/\* vGrow/)
    expect(RIBBON_FRAG).toMatch(/if \(vT > uDraw\) discard;/)
    expect(ORB_FRAG).toMatch(/\* uShow/)
    expect(DISC_FRAG).toMatch(/if \(a > uDraw\) discard;/)
    // At rest each stands done: a world drawn with no arrival is drawn as it always was.
    expect(slabUniforms('high', '#ff8a3d', true).uArrive.value).toBe(ARRIVAL.end)
    expect(ribbonUniforms(false, 1, '#ffae42').uDraw.value).toBe(1)
    expect(orbUniforms('agent', 'high', { orb: '#7dd3fc', heat: '#ff8a3d', fogTint: '#cbd5e1' }).uShow.value).toBe(1)
    expect(discUniforms(disc, 'high').uDraw.value).toBe(1)
    // Unwritten, a slab's delay is 0: at the done time it has grown in full.
    expect(arriveGrow(ARRIVAL.end, 0)).toBe(1)
  })

  it('a time past the end draws what the end draws: the last district is whole by the end, and every grow clamps to 1', () => {
    // The renderer clamps its clock to ARRIVAL.end when it shows the arrival (showArrival). That clamp changes nothing seen
    // only while no district starts later than ARRIVAL.end - ARRIVAL.build, and while every grow clamps to 1: pinned here, so
    // a later change to a constant cannot break it unseen (LEAD ruling 12-12, MUT-E clock-unclamped).
    const latest = ARRIVAL.buildFrom + ARRIVAL.buildSpread
    expect(latest + ARRIVAL.build).toBeLessThanOrEqual(ARRIVAL.end)
    for (const count of [2, 5, 12, 100]) expect(districtArrive(count - 1, count) + ARRIVAL.build).toBeLessThanOrEqual(ARRIVAL.end)
    for (const t of [ARRIVAL.end, ARRIVAL.end + 0.5, 3, 60]) {
      expect(arriveGrow(t, latest), `t ${t}`).toBe(1)
      expect(arrivalAt(t, 3, 4)).toEqual(DONE)
    }
    // Both shaders' grows clamp to 1 (the slabs', and the lines' that grow with them).
    for (const src of [SLAB_VERT, ARRIVE_LINES]) expect(src).toContain('clamp((now - delay) /')
  })

  it('a line material grown by the arrival: the grow follows the vertex start, on the arrival clock, in every shader it is built into', () => {
    const clock = { value: 0.7 }
    const m = arrivingLines(new THREE.LineBasicMaterial(), clock)
    const shader = { uniforms: {} as Record<string, { value: number }>, vertexShader: 'a\n#include <common>\nb\n#include <begin_vertex>\nc' }
    ;(m.onBeforeCompile as (s: typeof shader) => void)(shader)
    expect(shader.uniforms.uArrive).toBe(clock) // the very uniform the renderer moves
    expect(shader.vertexShader).toContain(`#include <common>\n${ARRIVE_LINES}`)
    expect(shader.vertexShader).toContain('#include <begin_vertex>\n  transformed.y *= holoGrow(uArrive, aArrive);')
    expect(shader.vertexShader.indexOf('holoGrow(uArrive')).toBeGreaterThan(shader.vertexShader.indexOf('#include <begin_vertex>'))
    expect(m.customProgramCacheKey()).toBe('lw-arrive-lines')
  })
})
