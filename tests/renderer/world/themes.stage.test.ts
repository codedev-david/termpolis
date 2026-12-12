import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { createHoloStage, stageMarks, type StageMark, PALETTES } from '../../../src/renderer/src/world/engine/themes'
import type { SceneModel } from '../../../src/renderer/src/world/engine/sceneModel'

// The stage alone, with three's own objects (it draws nothing itself): what the renderer's tests reach only through
// the tier table. The tiers' marks never pair a moving disc with no dust, so that pairing is checked here.

const P = PALETTES.holotable
const TABLE: Pick<SceneModel, 'districts' | 'orbs'> = {
  districts: [{ id: 'd', label: 'd', pos: [0, 0, 0], radius: 20, hue: 200, members: 3 }],
  orbs: [],
}
/** The marks at `tier`, with `change` made to the mark of each kind it names. */
const marksWith = (tier: 'high' | 'low' | 'flat', change: Partial<Record<StageMark['kind'], Record<string, unknown>>>): StageMark[] =>
  stageMarks(TABLE, P, tier).map((m) => ({ ...m, ...(change[m.kind] ?? {}) }) as StageMark)
const dot = new THREE.Texture()

describe('themes, section 6: Stage', () => {
  it('a stage whose disc turns keeps frames coming with no dust; the sweep only while working; nothing without a disc', () => {
    const s = createHoloStage(dot, stageMarks(TABLE, P, 'high'))
    // No world built yet: a moving disc mark with no dust has nothing to turn.
    s.fit(marksWith('flat', { disc: { moving: true } }), 'flat', null)
    expect(s.looping(true)).toBe(false)
    s.build(stageMarks(TABLE, P, 'high'), [20], 'high')
    expect(s.looping(false)).toBe(true)
    // Only the sweep moves: it loops while the world works, and not otherwise.
    s.fit(marksWith('flat', { discSweep: { moving: true } }), 'flat', null)
    expect(s.looping(false)).toBe(false)
    expect(s.looping(true)).toBe(true)
    s.tick(0.5, true, false)
    expect(s.motion()).toMatchObject({ discAngle: 0, dustDrift: 0 })
    expect(s.motion().sweep).toBeGreaterThan(0)
    // Nothing moves: it sleeps, working or not, and every clock rests at t = 0.
    s.fit(stageMarks(TABLE, P, 'flat'), 'flat', null)
    expect(s.looping(true)).toBe(false)
    s.tick(0.5, true, false)
    expect(s.motion()).toEqual({ dust: 0, discAngle: 0, sweep: 0, dustDrift: 0 })
    s.dispose()
  })

  it('a stage built again hands the last one\'s materials to `retire` (freed by the renderer after its next frame); free() frees at once', () => {
    const retired: THREE.Material[] = []
    const s = createHoloStage(dot, stageMarks(TABLE, P, 'high'), (m) => retired.push(m))
    const matsOf = (): THREE.Material[] => s.group.children.map((o) => (o as THREE.Mesh).material as THREE.Material)
    s.build(stageMarks(TABLE, P, 'high'), [20], 'high')
    const first = matsOf()
    expect(first.length).toBeGreaterThan(0)
    const freed = new Set<THREE.Material>()
    const watch = (ms: THREE.Material[]): void => { for (const m of ms) m.addEventListener('dispose', () => freed.add(m)) }
    watch(first)
    s.build(stageMarks(TABLE, P, 'high'), [20], 'high')
    expect(retired).toEqual(first)
    expect(freed.size, 'none freed by the stage itself').toBe(0)
    const second = matsOf()
    watch(second)
    s.free()
    expect(second.every((m) => freed.has(m)), 'free() (the view closing) frees at once').toBe(true)
    expect(retired).toHaveLength(first.length)
    s.dispose()
  })

  it('the arrival draws the disc round: asked before the disc is built, the disc is built that far drawn (look spec §3.8)', () => {
    const s = createHoloStage(dot, stageMarks(TABLE, P, 'high'))
    s.arrive(0.25) // no disc yet
    s.build(stageMarks(TABLE, P, 'high'), [20], 'high')
    const disc = (): THREE.ShaderMaterial => (s.group.children.find((c) => c.userData.stage === 'disc') as THREE.Mesh).material as THREE.ShaderMaterial
    expect(disc().uniforms.uDraw.value).toBe(0.25)
    s.arrive(1)
    expect(disc().uniforms.uDraw.value).toBe(1)
    s.dispose()
  })

  it('the arrival draws the disc round: asked after the disc is built, the built disc is drawn that far', () => {
    const s = createHoloStage(dot, stageMarks(TABLE, P, 'high'))
    s.build(stageMarks(TABLE, P, 'high'), [20], 'high')
    const disc = (): THREE.ShaderMaterial => (s.group.children.find((c) => c.userData.stage === 'disc') as THREE.Mesh).material as THREE.ShaderMaterial
    for (const draw of [0.25, 0.6, 0]) {
      s.arrive(draw)
      expect(disc().uniforms.uDraw.value).toBe(draw)
    }
    s.dispose()
  })

  it('the dust rises, wraps at its top, and stands at its first places again when it rests', () => {
    const s = createHoloStage(dot, stageMarks(TABLE, P, 'high'))
    s.build(stageMarks(TABLE, P, 'high'), [20], 'high')
    s.fit(stageMarks(TABLE, P, 'low'), 'low', null)
    const pos = (): number[] => Array.from(s.dust.geometry.getAttribute('position').array)
    const home = pos()
    s.tick(70, false, false) // past the top: every point drawn has started again from the floor
    expect(s.motion().dustDrift).toBeCloseTo(77, 6)
    const ys = pos().filter((_, i) => i % 3 === 1).slice(0, 600)
    for (const y of ys) expect(y).toBeLessThanOrEqual(58)
    expect(pos()).not.toEqual(home)
    // Resting twice changes nothing more.
    s.tick(0.1, false, true)
    expect(pos()).toEqual(home)
    s.tick(0.1, false, true)
    expect(pos()).toEqual(home)
    expect(s.motion().dustDrift).toBe(0)
    s.dispose()
  })
})
