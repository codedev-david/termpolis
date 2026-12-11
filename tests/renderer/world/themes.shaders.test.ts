// themes.ts, section 4 (Shaders; first holoShaders.ts): the Holotable stage's GLSL and the uniforms each one is made with (look spec §3.2-3.4, §7).
import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import {
  BEAM_FRAG, BEAM_K, BEAM_VERT, beamParts, beamUniforms, DISC_FRAG, DISC_GAIN, DISC_VERT, DISC_Y, discUniforms, glf,
  GRADE_FRAG, GRADE_VERT, gradeUniforms, HOLO_SLAB, linearRgb, MOTION_HZ, PLATE_FOOT, SHAFT_FRAG, SHAFT_VERT,
  shaftParts, shaftUniforms, STAGE_MAX, TRACK_Y, easePlate, HEX_SIDES, LOOK_CODE, PLATE_EASE_RATE, PLATE_FOCUS,
  PLATE_FRAG, PLATE_GAIN, PLATE_REACH, PLATE_VERT, plateFocusTarget, plateTierGain, plateUniforms, SLAB_DIM,
  SLAB_FILL, SLAB_FRAG, SLAB_GAIN, SLAB_STATE, SLAB_VERT, slabGain, slabState, slabTierGain, slabUniforms, stackFill,
  STACK_FALL, gradeOf, type StageMark, RIBBON_FRAG, RIBBON_VERT, ribbonUniforms,
  ORB_FRAG, ORB_VERT, orbUniforms, SELECT_COLUMN_ALPHA, SELECT_COLUMN_FRAG, SELECT_COLUMN_VERT, selectColumnUniforms,
} from '../../../src/renderer/src/world/engine/themes'
import * as themes from '../../../src/renderer/src/world/engine/themes'

const SHADERS = {
  DISC_VERT, DISC_FRAG, SHAFT_VERT, SHAFT_FRAG, BEAM_VERT, BEAM_FRAG, GRADE_VERT, GRADE_FRAG, SLAB_VERT, SLAB_FRAG, PLATE_VERT, PLATE_FRAG,
  RIBBON_VERT, RIBBON_FRAG, ORB_VERT, ORB_FRAG, SELECT_COLUMN_VERT, SELECT_COLUMN_FRAG,
}
/** The fragments that light the world: each tone mapped, in the output's colour space, and clamped below white. */
const LIT = [DISC_FRAG, SHAFT_FRAG, BEAM_FRAG, SLAB_FRAG, PLATE_FRAG, RIBBON_FRAG, ORB_FRAG, SELECT_COLUMN_FRAG]
const disc: Extract<StageMark, { kind: 'disc' }> = { kind: 'disc', center: [1, 2], radius: 40, color: '#3fd0ff', arcColor: '#ffae42', moving: true }

/**
 * The corners of the plate the shader draws: its hexSd's constants read from the GLSL, the zero contour's radius taken
 * round the circle (vP.y is the world's z, where CylinderGeometry puts a corner), and each local peak a corner.
 */
function plateCorners(frag: string): Array<{ deg: number; r: number }> {
  const m = /return max\(p\.x, dot\(p, vec2\(([\d.]+), ([\d.]+)\)\)\) - ([\d.]+);/.exec(frag)
  if (!m) throw new Error('no hexSd in the plate shader')
  const [s, c, k] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const steps = 36000
  const radius = (i: number): number => {
    const a = (i / steps) * Math.PI * 2
    const x = Math.abs(Math.cos(a)); const y = Math.abs(Math.sin(a))
    return k / Math.max(x, s * x + c * y) // hexSd(r * dir) = r * max(..) - k = 0
  }
  const out: Array<{ deg: number; r: number }> = []
  for (let i = 0; i < steps; i++) {
    const r = radius(i)
    if (r > radius((i + steps - 1) % steps) && r >= radius((i + 1) % steps)) out.push({ deg: (i / steps) * 360, r })
  }
  return out.sort((a, b) => ((a.deg - 90 + 360) % 360) - ((b.deg - 90 + 360) % 360))
}

/** The plate's inputs at one pixel: its shape terms (from the distance field), the instance's and the uniforms (one channel). */
interface PlatePixel {
  rim: number; inner: number; grid: number; wall: number; halo: number; wave: number; d: number; aa: number
  vColor: number; vLook: number; vHeat: number; vFocus: number; vOutline: number
  uFar: number; uFade: number; uWire: number; uGain: number; uFogTint: number; uHeatColor: number; uGhost: number
}

/**
 * The plate's colour math run in JS: PLATE_FRAG's own statements from `float far` to its gl_FragColor, read from the
 * GLSL and run one channel at a time (every vec3 operation there is per channel), with lookIs read from the shader too.
 * So a test of what a look does to a plate's pixel fails when any of those lines changes, not only when a pin's text does.
 */
function plateColour(frag: string): (px: PlatePixel) => number {
  const look = /float lookIs\(float l, float c\) \{ return ([^;]+); \}/.exec(frag)
  const body = /\n {2}(float far = [\s\S]*?)\n {2}if \(d > 8\.0\) discard;\n {2}gl_FragColor = vec4\(([^\n]+), 1\.0\);/.exec(frag)
  if (!look || !body) throw new Error('the plate shader has no lookIs or no colour math where the twin reads it')
  const holoMax = Number(/#define HOLO_MAX ([\d.]+)/.exec(frag)?.[1])
  const js = (glsl: string): string => glsl.replace(/\b(?:float|vec3) (\w+) =/g, 'let $1 =').replace(/\bvec3\(/g, '(').replace(/HOLO_MAX/g, String(holoMax))
  const lib = {
    step: (e: number, x: number): number => (x < e ? 0 : 1),
    mix: (a: number, b: number, t: number): number => a * (1 - t) + b * t,
    clamp: (x: number, a: number, b: number): number => Math.min(Math.max(x, a), b),
    smoothstep: (a: number, b: number, x: number): number => { const t = Math.min(Math.max((x - a) / (b - a), 0), 1); return t * t * (3 - 2 * t) },
    max: Math.max, min: Math.min, abs: Math.abs, exp: Math.exp,
  }
  const names = Object.keys(lib)
  const lookIs = new Function(...names, `return (l, c) => ${look[1]}`)(...Object.values(lib)) as (l: number, c: number) => number
  const inputs = ['rim', 'inner', 'grid', 'wall', 'halo', 'wave', 'd', 'aa', 'vColor', 'vLook', 'vHeat', 'vFocus', 'vOutline', 'uFar', 'uFade', 'uWire', 'uGain', 'uFogTint', 'uHeatColor', 'uGhost']
  const run = new Function(...names, 'lookIs', `return ({ ${inputs.join(', ')} }) => { ${js(body[1])}; return ${js(body[2])} }`)(...Object.values(lib), lookIs) as (px: PlatePixel) => number
  return run
}

/** The uniforms a GLSL string declares, by name. */
const declared = (src: string): string[] => Array.from(src.matchAll(/uniform\s+\w+\s+(\w+)\s*;/g), (m) => m[1]).sort()

describe('themes, section 4: Shaders', () => {
  it('no exported shader raises a base that can be negative to a power: each pow base is in abs, max or clamp', () => {
    // GLSL ES leaves pow(x, y) undefined for x < 0 (NaN on some drivers, which bloom spreads); a square is written out.
    const glsl = Object.values(themes).filter((v): v is string => typeof v === 'string' && v.includes('void main'))
    expect(glsl.length).toBe(Object.keys(SHADERS).length)
    const pows = glsl.flatMap((src) => Array.from(src.matchAll(/\bpow\(\s*(\w*)\(?/g), (m) => m[1]))
    expect(pows.length).toBeGreaterThan(0)
    expect(pows.filter((f) => !['abs', 'max', 'clamp'].includes(f))).toEqual([])
  })

  it('every shader carries the Holotable marker, and none names a GLSL version', () => {
    expect(HOLO_SLAB).toBe('HOLO_SLAB')
    for (const [name, src] of Object.entries(SHADERS)) {
      expect(src, name).toContain(`#define ${HOLO_SLAB} 1`)
      // three.js writes the version line itself (300 es on WebGL 2, none on WebGL 1): one of ours would come second and fail.
      expect(src, name).not.toMatch(/#version/)
    }
  })

  it('every shader is written in the GLSL 1 dialect three.js maps to either context', () => {
    // three.js compiles a ShaderMaterial as GLSL 1 unless told otherwise, and on WebGL 2 it #defines texture2D,
    // gl_FragColor, attribute and varying to their GLSL 3 names. A GLSL 3 word of our own (texture(), an out variable,
    // in/out qualifiers) would compile on WebGL 2 and fail on WebGL 1, which r160 still falls back to.
    for (const [name, src] of Object.entries(SHADERS)) {
      expect(src, name).not.toMatch(/\btexture\s*\(/)
      expect(src, name).not.toMatch(/^\s*(?:out|in)\s+(?:vec|float|mat|highp|mediump|lowp)/m)
      expect(src, name).not.toMatch(/\btexelFetch\b|\btextureSize\b/)
    }
    // Only the grade reads a texture (the frame drawn so far), and only through texture2D.
    expect(GRADE_FRAG).toMatch(/texture2D\(tDiffuse, vUv\)/)
    for (const src of LIT) expect(src).not.toMatch(/texture2D|sampler2D/)
    // The fragments that light the table are tone mapped and put in the output's colour space like three's own materials.
    for (const src of LIT) {
      expect(src).toContain('#include <tonemapping_fragment>')
      expect(src).toContain('#include <colorspace_fragment>')
    }
  })

  it('each fragment declares the uniforms its factory makes, no more and no fewer', () => {
    expect(declared(DISC_FRAG)).toEqual(Object.keys(discUniforms(disc, 'high')).sort())
    expect(declared(SHAFT_FRAG)).toEqual(Object.keys(shaftUniforms('#3fd0ff')).sort())
    expect(declared(BEAM_FRAG)).toEqual(Object.keys(beamUniforms('#3fd0ff')).sort())
    expect(declared(GRADE_FRAG)).toEqual(Object.keys(gradeUniforms('high')).sort())
    // A slab's uniforms are split between its two stages (the arrival's clock is the vertex's): together they are its factory's.
    expect([...new Set([...declared(SLAB_VERT), ...declared(SLAB_FRAG)])].sort()).toEqual(Object.keys(slabUniforms('high', '#ff8a3d', true)).sort())
    expect(declared(SLAB_VERT)).toEqual(['uArrive'])
    expect(declared(PLATE_FRAG)).toEqual(Object.keys(plateUniforms('high', { heat: '#ff8a3d', ghost: '#88a0b8', fogTint: '#203040' })).sort())
    expect(declared(PLATE_VERT)).toEqual([])
    for (const a of ['aState', 'aHeat', 'aStack', 'aLook', 'aArrive']) expect(SLAB_VERT).toMatch(new RegExp(`attribute float ${a};`))
    for (const a of ['aFocus', 'aWave', 'aHeat', 'aLook', 'aOutline']) expect(PLATE_VERT).toMatch(new RegExp(`attribute float ${a};`))
    // three declares instanceMatrix and instanceColor itself, only when the mesh has them: each read stays behind its define.
    for (const src of [SLAB_VERT, PLATE_VERT]) {
      expect(src).toMatch(/#ifdef USE_INSTANCING\n\s*inst = instanceMatrix;/)
      expect(src).toMatch(/#ifdef USE_INSTANCING_COLOR\n\s*\w+ = instanceColor;/)
      expect(src).not.toMatch(/attribute mat4 instanceMatrix|attribute vec3 instanceColor/)
    }
    // The vertex shaders take three's own matrices and attributes, and the shafts' strength as an attribute.
    for (const src of [DISC_VERT, SHAFT_VERT, BEAM_VERT, GRADE_VERT]) expect(declared(src)).toEqual([])
    expect(SHAFT_VERT).toMatch(/attribute float aK;/)
    // A ribbon's uniforms are split between its two stages: together they are its factory's, no more and no fewer.
    const ribbon = [...new Set([...declared(RIBBON_VERT), ...declared(RIBBON_FRAG)])].sort()
    expect(ribbon).toEqual(Object.keys(ribbonUniforms(false, 1, '#ffae42')).sort())
    // An orb pool's uniforms are its factory's, the same for either glyph; its light, heat and fog are per instance.
    for (const glyph of ['agent', 'service'] as const) {
      expect(declared(ORB_FRAG)).toEqual(Object.keys(orbUniforms(glyph, 'high', { orb: '#7dd3fc', heat: '#ff8a3d', fogTint: '#cbd5e1' })).sort())
    }
    expect(declared(ORB_VERT)).toEqual([])
    for (const a of ['aState', 'aHeat', 'aFog']) expect(ORB_VERT).toMatch(new RegExp(`attribute float ${a};`))
    expect(ORB_VERT).toMatch(/#ifdef USE_INSTANCING\n\s*inst = instanceMatrix;/)
    expect(ORB_VERT).not.toMatch(/attribute mat4 instanceMatrix/)
    // The selection column's: its colour and its alpha, which the fragment clamps to SELECT_COLUMN_ALPHA.
    expect(declared(SELECT_COLUMN_VERT)).toEqual([])
    expect(declared(SELECT_COLUMN_FRAG)).toEqual(Object.keys(selectColumnUniforms('#eafaff')).sort())
    expect(SELECT_COLUMN_FRAG).toContain(`min(uAlpha, ${SELECT_COLUMN_ALPHA})`)
    for (const a of ['aTangent', 'aSide', 'aT', 'aEdge', 'aWidth', 'aAlong', 'aState', 'aColor']) expect(RIBBON_VERT).toMatch(new RegExp(`attribute \\w+ ${a};`))
  })

  it('the disc factory takes the radius and colours from the disc mark, with more gain where no bloom adds glow', () => {
    const u = discUniforms(disc, 'high')
    expect(u.uR.value).toBe(40)
    expect(u.uCyan.value).toEqual(linearRgb('#3fd0ff'))
    expect(u.uAmber.value).toEqual(linearRgb('#ffae42'))
    expect([u.uTime.value, u.uSweep.value, u.uSweepOn.value]).toEqual([0, 0, 0])
    expect(u.uGain.value).toBe(DISC_GAIN.bloomed)
    expect(discUniforms(disc, 'low').uGain.value).toBe(DISC_GAIN.bloomed)
    expect(discUniforms(disc, 'flat').uGain.value).toBe(DISC_GAIN.flat)
    expect(DISC_GAIN.flat).toBeGreaterThan(DISC_GAIN.bloomed)
    // Fresh objects each time: two materials never share a uniform by accident.
    expect(discUniforms(disc, 'high').uCyan.value).not.toBe(u.uCyan.value)
  })

  it('the grade factory has the vignette at High and Low, grain only at High, and nothing at Flat', () => {
    for (const tier of ['high', 'low', 'flat'] as const) {
      const u = gradeUniforms(tier)
      expect({ vignette: u.uVignette.value, grain: u.uGrain.value }).toEqual(gradeOf(tier))
      expect(u.tDiffuse.value).toBeNull()
      expect(u.uSeed.value).toBe(0)
    }
    expect(gradeOf('high')).toEqual({ vignette: 0.5, grain: 0.03 })
    expect(gradeOf('low')).toEqual({ vignette: 0.5, grain: 0 })
    expect(gradeOf('flat')).toEqual({ vignette: 0, grain: 0 })
  })

  it('the shaft and beam factories take the colour, and the beams their spike strength', () => {
    expect(shaftUniforms('#ffffff')).toEqual({ uTime: { value: 0 }, uCyan: { value: [1, 1, 1] } })
    expect(beamUniforms('#000000')).toEqual({ uTime: { value: 0 }, uK: { value: BEAM_K }, uColor: { value: [0, 0, 0] } })
  })

  it('converts a colour to linear light as three.js does for its own colours', () => {
    expect(linearRgb('#ffffff')).toEqual([1, 1, 1])
    expect(linearRgb('#000000')).toEqual([0, 0, 0])
    const [r, g, b] = linearRgb('#3fd0ff')
    expect(r).toBeCloseTo(0.0497, 3) // 0x3f: past the sRGB curve's linear toe
    expect(g).toBeCloseTo(0.6308, 3)
    expect(b).toBe(1)
    expect(linearRgb('#0a0a0a')[0]).toBeCloseTo(10 / 255 / 12.92, 6) // inside the toe
  })

  it('the shafts stand on the disc, the second only where the tier has two', () => {
    expect(shaftParts(40, 2)).toEqual([{ radius: 40, height: 22, k: 1 }, { radius: 24.8, height: 12.8, k: 0.6 }])
    expect(shaftParts(40, 1)).toEqual([{ radius: 40, height: 22, k: 1 }])
    expect(shaftParts(40, 0)).toEqual([])
  })

  it('a beam rises from the disc to the underside of each plate, inside its rim', () => {
    expect(beamParts([[3, 4], [-5, 6]], [10, 20])).toEqual([
      { x: 3, z: 4, radius: 8.6, y0: DISC_Y, y1: PLATE_FOOT },
      { x: -5, z: 6, radius: 17.2, y0: DISC_Y, y1: PLATE_FOOT },
    ])
    expect(beamParts([], [])).toEqual([])
    // Under the plates (whose foot is at -1.2) and the grid (at -1.3); the track just above the disc.
    expect(DISC_Y).toBeLessThan(PLATE_FOOT)
    expect(TRACK_Y).toBeGreaterThan(DISC_Y)
    expect(TRACK_Y).toBeLessThan(-1.3)
  })

  it('nothing on the stage moves faster than 3 Hz (look spec §7), and the shaders run at those rates', () => {
    for (const [name, hz] of Object.entries(MOTION_HZ)) {
      expect(hz, name).toBeGreaterThan(0)
      expect(hz, name).toBeLessThanOrEqual(3)
    }
    // The grain changes at a stepped seed (uSeed), never per frame.
    expect(GRADE_FRAG).toMatch(/uSeed/)
    expect(GRADE_FRAG).not.toMatch(/uTime/)
    expect(DISC_FRAG).toContain(String(MOTION_HZ.arcA))
    expect(DISC_FRAG).toContain(String(MOTION_HZ.arcB))
    expect(SHAFT_FRAG).toContain(String(MOTION_HZ.shaftA))
    expect(SHAFT_FRAG).toContain(String(MOTION_HZ.shaftB))
    expect(BEAM_FRAG).toContain(String(MOTION_HZ.beam))
  })

  it('writes every number into GLSL as a float literal', () => {
    // GLSL 1 has no implicit int-to-float conversion: `uTime * 1` fails to compile where `uTime * 1.0` does not.
    expect([glf(1), glf(0), glf(-2), glf(0.012), glf(2.5)]).toEqual(['1.0', '0.0', '-2.0', '0.012', '2.5'])
  })

  it('every light the stage adds is clamped below white', () => {
    // The table never whites out the picture (world-visual's MAX_WHITE_FRACTION): each fragment caps its colour.
    expect(STAGE_MAX).toBeLessThan(1)
    for (const src of LIT) expect(src).toMatch(/min\([^;]*vec3\(HOLO_MAX\)\)/)
    for (const src of LIT) expect(src).toContain(`#define HOLO_MAX ${STAGE_MAX}`)
    // The grade only darkens (the vignette) and adds grain round zero, kept from going below black.
    expect(GRADE_FRAG).toMatch(/max\(c\.rgb, vec3\(0\.0\)\)/)
  })

  it('slabState encodes selected ≥1.5, hovered ≥0.75, related 0.25..0.75, dimmed ≤ -0.5', () => {
    // No focus: every slab rests at 0, apart from the selected and the hovered one.
    expect(slabState(false, false, false, false)).toBe(SLAB_STATE.rest)
    expect(slabState(false, false, false, true)).toBe(SLAB_STATE.rest)
    expect(slabState(true, true, false, false)).toBeGreaterThanOrEqual(1.5)
    expect(slabState(false, true, true, true)).toBeGreaterThanOrEqual(1.5)
    const hov = slabState(true, false, true, true)
    expect(hov).toBeGreaterThanOrEqual(0.75)
    expect(hov).toBeLessThan(1.5)
    expect(slabState(false, false, true, false)).toBe(hov)
    const rel = slabState(true, false, false, true)
    expect(rel).toBeGreaterThanOrEqual(0.25)
    expect(rel).toBeLessThan(0.75)
    expect(slabState(true, false, false, false)).toBeLessThanOrEqual(-0.5)
    const rest = slabState(false, false, false, false)
    expect(rest > -0.5 && rest < 0.25).toBe(true)
    // The gain the shader makes of each: 1 + 0.8 hover + 0.35 related + 0.9 selected, and 0.14 of that when dimmed.
    expect(slabGain(SLAB_STATE.selected)).toBeCloseTo(1.9)
    expect(slabGain(SLAB_STATE.hovered)).toBeCloseTo(1.8)
    expect(slabGain(SLAB_STATE.related)).toBeCloseTo(1.35)
    expect(slabGain(SLAB_STATE.rest)).toBe(1)
    expect(slabGain(SLAB_STATE.dimmed)).toBeCloseTo(SLAB_DIM)
    expect(SLAB_DIM).toBe(0.14)
    // The band edges are the shader's: step(1.5), step(0.75), step(0.25), and 1 - step(-0.5).
    expect([slabGain(1.5), slabGain(1.49), slabGain(0.75), slabGain(0.74), slabGain(0.25), slabGain(0.24), slabGain(-0.5), slabGain(-0.49)].map((g) => +g.toFixed(3)))
      .toEqual([1.9, 1.8, 1.8, 1.35, 1.35, 1, 0.14, 1])
    expect(SLAB_FRAG).toMatch(/step\(1\.5, vState\)/)
    expect(SLAB_FRAG).toMatch(/step\(0\.75, vState\)/)
    expect(SLAB_FRAG).toMatch(/step\(0\.25, vState\)/)
    expect(SLAB_FRAG).toMatch(/step\(-0\.5, vState\)/)
    expect(SLAB_FRAG).toContain('1.0 + 0.8 * hov + 0.35 * rel + 0.9 * sel')
    expect(SLAB_FRAG).toContain(`mix(1.0, ${glf(SLAB_DIM)}`)
  })

  it('fill falls as 1/(1+0.12*stack)', () => {
    expect(STACK_FALL).toBe(0.12)
    for (const stack of [0, 1, 4, 12, 40]) expect(stackFill(stack)).toBeCloseTo(1 / (1 + 0.12 * stack), 12)
    expect(stackFill(0)).toBe(1)
    // The shader divides the fill the same way, by the stack each instance carries.
    expect(SLAB_FRAG).toContain(`/ (1.0 + ${glf(STACK_FALL)} * vStack)`)
    // A tower's summed fill grows ever slower: forty floors light about as much as fifteen.
    let sum = 0
    for (let k = 0; k < 40; k++) sum += stackFill(k)
    expect(sum).toBeLessThan(16)
  })

  it('the slab draws each look by its code: a wire with no fill and a pulsing edge, the fog veiled, the fading pulsed', () => {
    expect(LOOK_CODE).toEqual({ solid: 0, wire: 1, amber: 2, fog: 3, fading: 4 })
    expect(SLAB_FRAG).toContain(`lookIs(vLook, ${glf(LOOK_CODE.wire)})`)
    expect(SLAB_FRAG).toContain('fill *= (1.0 - wire)')
    expect(SLAB_FRAG).toContain('mix(1.0, uWire, wire)')
    expect(SLAB_FRAG).toContain('mix(1.0, uFade, fading)')
    // No per-slab flicker (look spec §7): the scan lines and the sweep run on world height and time alone.
    expect(SLAB_FRAG).toContain(`sin(vY * 6.5 - uTime * HOLO_TAU * ${glf(MOTION_HZ.slabScan)})`)
    expect(SLAB_FRAG).not.toMatch(/fract\(sin|hash|rand/)
  })

  it('the slab and plate factories carry the tier gain, higher at Flat where no bloom adds glow', () => {
    const s = slabUniforms('high', '#ff8a3d', true)
    expect([s.uTime.value, s.uWire.value, s.uFade.value, s.uEdges.value, s.uFill.value]).toEqual([0, 1, 1, 1, SLAB_FILL])
    expect(s.uHeatColor.value).toEqual(linearRgb('#ff8a3d'))
    expect(slabUniforms('flat', '#ff8a3d', false).uEdges.value).toBe(0)
    expect([slabTierGain('high'), slabTierGain('low'), slabTierGain('flat')]).toEqual([SLAB_GAIN.bloomed, SLAB_GAIN.bloomed, SLAB_GAIN.flat])
    expect(SLAB_GAIN.flat).toBeGreaterThan(SLAB_GAIN.bloomed)
    expect(slabUniforms('flat', '#000000', true).uGain.value).toBe(SLAB_GAIN.flat)
    // A context with no MAX blend: the Flat slabs add (slabBlend), on the cut gain; the bloomed tiers are as they were.
    expect([slabTierGain('high', false), slabTierGain('flat', false)]).toEqual([SLAB_GAIN.bloomed, SLAB_GAIN.flatAdded])
    expect(slabUniforms('flat', '#000000', true, false).uGain.value).toBe(SLAB_GAIN.flatAdded)
    const p = plateUniforms('low', { heat: '#ff8a3d', ghost: '#88a0b8', fogTint: '#203040' })
    expect([p.uFar.value, p.uWire.value, p.uFade.value, p.uGain.value]).toEqual([0, 1, 1, PLATE_GAIN.bloomed])
    expect([p.uHeatColor.value, p.uGhost.value, p.uFogTint.value]).toEqual([linearRgb('#ff8a3d'), linearRgb('#88a0b8'), linearRgb('#203040')])
    expect([plateTierGain('high'), plateTierGain('flat')]).toEqual([PLATE_GAIN.bloomed, PLATE_GAIN.flat])
    expect(PLATE_GAIN.flat).toBeGreaterThan(PLATE_GAIN.bloomed)
  })

  it('the slab fill and gains are the levels that hold a selected busy district under the white-out budget', () => {
    // Measured (look spec §3.3): at fill 0.55 and gain 1, the Termpolis close-up with its busiest building selected
    // was 2.6% white at High; at fill 0.3 and gain 0.8 it is under 0.2% in every palette and tier. Flat keeps its
    // raised gain: there the slabs keep their brightest layer (slabBlend), so overlaps never sum to white.
    expect(SLAB_FILL).toBe(0.3)
    expect(SLAB_GAIN).toEqual({ bloomed: 0.8, flat: 1.3, flatAdded: 0.12 })
  })

  it('a plate focus eases by time, not per frame', () => {
    expect(PLATE_FOCUS).toEqual({ rest: 0, lit: 0.5, selected: 0.7, dimmed: -0.5 })
    expect(plateFocusTarget(false, false, false)).toBe(0)
    expect(plateFocusTarget(false, true, false)).toBe(0)
    expect(plateFocusTarget(true, true, false)).toBe(0.5)
    expect(plateFocusTarget(true, false, false)).toBe(-0.5)
    expect(plateFocusTarget(true, true, true)).toBe(0.7)
    expect(plateFocusTarget(false, false, true)).toBe(0.7)
    // One second at 30 fps and at 144 fps lands at the same focus: the ease is in time, not in frames.
    const run = (fps: number): number => {
      let v = 0
      for (let i = 0; i < fps; i++) v = easePlate(v, 0.7, 1 / fps)
      return v
    }
    expect(run(30)).toBeCloseTo(run(144), 9)
    expect(run(30)).toBeCloseTo(0.7 * (1 - Math.exp(-PLATE_EASE_RATE)), 9)
    // At 60 fps a frame moves 0.15 of the way, the spike's step; no time moves nothing, and a long one arrives.
    expect(easePlate(0, 1, 1 / 60)).toBeCloseTo(0.15, 9)
    expect(easePlate(0.3, 1, 0)).toBe(0.3)
    expect(easePlate(0.3, -0.5, 10)).toBeCloseTo(-0.5, 6)
  })

  it('the plate is a hexagon with its corners where CylinderGeometry puts them, its wave only while one runs', () => {
    expect(PLATE_FRAG).toContain('max(p.x, dot(p, vec2(0.5, 0.8660254))) - 0.8660254')
    // The shape the shader draws, from its own constants: its corners counted round the zero contour are HEX_SIDES
    // (the sides the renderer reports, motionState().platformSides), each at radius 1, evenly spaced, one at +z.
    const corners = plateCorners(PLATE_FRAG)
    expect(corners.length).toBe(HEX_SIDES)
    for (const c of corners) expect(c.r).toBeCloseTo(1, 4)
    corners.forEach((c, i) => expect(c.deg).toBeCloseTo((90 + (i * 360) / HEX_SIDES) % 360, 1))
    expect(PLATE_FRAG).toMatch(/vWave > 0\.0 \?/)
    expect(PLATE_FRAG).toMatch(/fract\(vW \/ 5\.0/)
    // The slab signals show on the plate only at the districts tier.
    expect(PLATE_FRAG).toContain('step(0.5, uFar)')
    expect(PLATE_FRAG).toMatch(/vOutline \* far/)
  })

  it("the plate shows a district's look from far away: the fog veils its colour toward the fog tint and drops its grid, the fading look dims it by uFade", () => {
    // The pins: each look's mask, lit only at the districts tier, and what it does to the colour.
    expect(PLATE_FRAG).toContain(`float fog = lookIs(vLook, ${glf(LOOK_CODE.fog)}) * far;`)
    expect(PLATE_FRAG).toContain(`float fading = lookIs(vLook, ${glf(LOOK_CODE.fading)}) * far;`)
    expect(PLATE_FRAG).toContain('vec3 base = mix(vColor, uFogTint, fog * 0.4);')
    expect(PLATE_FRAG).toContain('grid * 0.12 * (1.0 - fog)')
    expect(PLATE_FRAG).toContain('col *= mix(1.0, uFade, fading);')
    // The twin: the shader's own statements, run on one pixel of the rim and one of the grid.
    const plate = plateColour(PLATE_FRAG)
    const none = { rim: 0, inner: 0, grid: 0, wall: 0, halo: 0, wave: 0, d: -2, aa: 0.05, vHeat: 0, vFocus: 0, vOutline: 0, uWire: 1, uHeatColor: 0.9, uGhost: 0.6 }
    const px = (over: Partial<PlatePixel>): PlatePixel => ({ ...none, vColor: 0.5, vLook: LOOK_CODE.solid, uFar: 1, uFade: 2 / 3, uGain: PLATE_GAIN.flat, uFogTint: 0.8, ...over })
    const rim = { rim: 1 }
    const grid = { grid: 1 }
    const lit = plate(px(rim))
    expect(lit).toBeCloseTo(0.5 * 0.9 * PLATE_GAIN.flat, 9)
    expect(plate(px({ ...rim, vLook: LOOK_CODE.fog }))).toBeCloseTo((0.5 + (0.8 - 0.5) * 0.4) * 0.9 * PLATE_GAIN.flat, 9)
    expect(plate(px({ ...rim, vLook: LOOK_CODE.fading }))).toBeCloseTo(lit * (2 / 3), 9)
    expect(plate(px(grid))).toBeCloseTo(0.5 * 0.12 * PLATE_GAIN.flat, 9)
    expect(plate(px({ ...grid, vLook: LOOK_CODE.fog }))).toBe(0)
    // Near (uFar 0) no look shows on the plate: the buildings carry it there.
    for (const vLook of [LOOK_CODE.fog, LOOK_CODE.fading]) {
      expect(plate(px({ ...rim, vLook, uFar: 0 }))).toBeCloseTo(lit, 9)
      expect(plate(px({ ...grid, vLook, uFar: 0 }))).toBeCloseTo(plate(px(grid)), 9)
    }
    // The other looks leave the plate as lit, and the clamp holds a bright one below white.
    for (const vLook of [LOOK_CODE.wire, LOOK_CODE.amber]) expect(plate(px({ ...rim, vLook }))).toBeCloseTo(lit, 9)
    expect(plate(px({ ...rim, vColor: 50 }))).toBe(STAGE_MAX)
  })

  it('a plate halo fades out before the edge of its quad, so no square edge shows', () => {
    expect(PLATE_REACH).toBeGreaterThan(1)
    expect(PLATE_FRAG).toContain(`* (1.0 - smoothstep(1.0, ${PLATE_REACH.toFixed(1)}, length(vP)))`)
    expect(PLATE_FRAG).toMatch(/float halo = [^;]*length\(vP\)/)
  })
})

describe('vertexReach (the painted check backdrop, look spec §5.3 item 4)', () => {
  const geo = (): THREE.BufferGeometry => new THREE.BufferGeometry()
  const shader = (vertexShader: string, uniforms: Record<string, THREE.IUniform> = {}): THREE.ShaderMaterial => new THREE.ShaderMaterial({ vertexShader, fragmentShader: '', uniforms })

  it('places three own shaders with no edit, and the stage shaders that only project their vertex', () => {
    expect(themes.vertexReach(new THREE.MeshBasicMaterial(), geo())).toEqual({ kind: 'placed' })
    expect(themes.vertexReach(new THREE.LineBasicMaterial(), geo())).toEqual({ kind: 'placed' })
    expect(themes.vertexReach(new THREE.PointsMaterial(), geo())).toEqual({ kind: 'placed' })
    for (const v of [DISC_VERT, SHAFT_VERT, BEAM_VERT, ORB_VERT, SELECT_COLUMN_VERT, PLATE_VERT]) {
      expect(themes.vertexReach(shader(v), geo())).toEqual({ kind: 'placed' })
    }
  })

  it('grows the slabs after the instance matrix, and the arriving lines before it', () => {
    expect(themes.vertexReach(shader(SLAB_VERT), geo())).toEqual({ kind: 'grown', at: 'instance' })
    const lines = themes.arrivingLines(new THREE.LineBasicMaterial(), { value: 1 })
    expect(themes.vertexReach(lines, geo())).toEqual({ kind: 'grown', at: 'local' })
  })

  it('does not trust a material whose shader edit is not the one arrivingLines gave it', () => {
    const lines = themes.arrivingLines(new THREE.LineBasicMaterial(), { value: 1 })
    lines.onBeforeCompile = () => {}
    expect(themes.vertexReach(lines, geo())).toEqual({ kind: 'unknown' })
    const edited = new THREE.MeshBasicMaterial()
    edited.onBeforeCompile = () => {}
    expect(themes.vertexReach(edited, geo())).toEqual({ kind: 'unknown' })
    const stage = shader(DISC_VERT)
    stage.onBeforeCompile = () => {}
    expect(themes.vertexReach(stage, geo())).toEqual({ kind: 'unknown' })
  })

  it('widens a ribbon by its widest side, at the lit width under the pulse head, in drawing buffer pixels', () => {
    const g = geo()
    g.setAttribute('aWidth', new THREE.Float32BufferAttribute([1, 3, 2], 1))
    g.setAttribute('aSide', new THREE.Float32BufferAttribute([-1, 1, 0.5], 1))
    // aSide * w / 2 at most, w = aWidth * uRatio * RIBBON_LIT_WIDTH * 2: 1 * 3 * 1.5 * 2 * 2 / 2.
    expect(themes.vertexReach(shader(RIBBON_VERT, { uRatio: { value: 1.5 } }), g)).toEqual({ kind: 'widened', px: 3 * 1.5 * themes.RIBBON_LIT_WIDTH })
    // A side reaching past 1 widens it by as much (the shader takes aSide as it is).
    g.setAttribute('aSide', new THREE.Float32BufferAttribute([-1, 2, 0.5], 1))
    expect(themes.vertexReach(shader(RIBBON_VERT, { uRatio: { value: 1.5 } }), g)).toEqual({ kind: 'widened', px: 2 * 3 * 1.5 * themes.RIBBON_LIT_WIDTH })
    expect(themes.vertexReach(shader(RIBBON_VERT, { uRatio: { value: 1.5 } }), geo())).toEqual({ kind: 'unknown' })
    expect(themes.vertexReach(shader(RIBBON_VERT), g)).toEqual({ kind: 'unknown' })
  })

  it('knows nothing of any other shader, or of a displacement map', () => {
    expect(themes.vertexReach(shader('void main() { gl_Position = vec4(0.0); }'), geo())).toEqual({ kind: 'unknown' })
    expect(themes.vertexReach(new THREE.MeshStandardMaterial({ displacementMap: new THREE.Texture() }), geo())).toEqual({ kind: 'unknown' })
  })
})
