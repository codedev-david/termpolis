// threeRenderer, the colour key (stall 3): the renderer draws linear with no tone mapping at every tier, so a material's
// program is the same in the composer's target (High, Low) as on the canvas (Flat), and a step to Flat builds none.
// The output pass draws with ACES and sRGB, as before. At Flat the materials apply ACES then sRGB themselves, behind
// one shared uniform; a material three leaves untoned (toneMapped false: the GridHelper's lines) gets sRGB only, as
// three's own chunks give it (ACES on it darkened the grid: the Flat parity failure, ubuntu run 46645439512). The
// clear and fog colours are given sRGB-encoded for a Flat frame and put back after it.
import { readdirSync, readFileSync, statSync } from 'fs'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { createThreeRenderer } from '../../../src/renderer/src/world/engine/threeRenderer'
import { DEFAULT_OPTS, gpu, installFrames, makeHost, rendererOf, sceneOf, type Frames } from './threeHarness'

vi.mock('three', async (orig) => ({ ...(await orig<typeof import('three')>()), WebGLRenderer: (await import('./threeHarness')).FakeWebGLRenderer }))
vi.mock('three/examples/jsm/postprocessing/EffectComposer.js', async () => ({ EffectComposer: (await import('./threeHarness')).FakeEffectComposer }))
vi.mock('three/examples/jsm/postprocessing/RenderPass.js', async () => ({ RenderPass: (await import('./threeHarness')).FakeRenderPass }))
vi.mock('three/examples/jsm/postprocessing/UnrealBloomPass.js', async () => ({ UnrealBloomPass: (await import('./threeHarness')).FakeUnrealBloomPass }))
vi.mock('three/examples/jsm/postprocessing/OutputPass.js', async () => ({ OutputPass: (await import('./threeHarness')).FakeOutputPass }))

type Shader = { uniforms: Record<string, { value: unknown }>; fragmentShader: string }
const ACES = 'gl_FragColor.rgb = ckACES( gl_FragColor.rgb );'
const OETF = 'gl_FragColor = sRGBTransferOETF( gl_FragColor );'

/** The Flat conversion a material's program is given, as three would compile it. */
function compiled(m: THREE.Material): Shader {
  const sh: Shader = { uniforms: {}, fragmentShader: 'void main() {\n\t#include <colorspace_fragment>\n\t#include <fog_fragment>\n}' }
  ;(m.onBeforeCompile as unknown as (s: Shader, r: unknown) => void).call(m, sh, null)
  return sh
}

let frames: Frames
let host: HTMLDivElement
beforeEach(() => {
  gpu.reset()
  frames = installFrames()
  host = makeHost(800, 600)
})
afterEach(() => {
  host.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('threeRenderer colour key: the materials', () => {
  it('a toned material is given ACES, then sRGB, behind the Flat uniform, before the fog', () => {
    const sh = compiled(new THREE.LineBasicMaterial({ vertexColors: true }))
    expect(sh.fragmentShader).toContain('uniform float ckFlat;')
    expect(sh.fragmentShader).toContain(`if ( ckFlat > 0.5 ) { ${ACES} ${OETF} }`)
    expect(sh.fragmentShader.indexOf(ACES)).toBeLessThan(sh.fragmentShader.indexOf('#include <fog_fragment>'))
    expect(Object.keys(sh.uniforms).sort()).toEqual(['ckExposure', 'ckFlat'])
  })

  it('an untoned material (the GridHelper\'s lines) is given sRGB only, no ACES', () => {
    const m = new THREE.GridHelper(10, 2).material as THREE.Material
    expect(m.toneMapped).toBe(false)
    const f = compiled(m).fragmentShader
    expect(f).toContain(`if ( ckFlat > 0.5 ) { ${OETF} }`)
    expect(f).not.toContain(ACES)
  })

  it('a toned and an untoned material of one kind never share a cached program', () => {
    const toned = new THREE.LineBasicMaterial({ vertexColors: true })
    const untoned = new THREE.LineBasicMaterial({ vertexColors: true, toneMapped: false })
    expect(toned.customProgramCacheKey()).not.toBe(untoned.customProgramCacheKey())
    expect(compiled(toned).fragmentShader).not.toBe(compiled(untoned).fragmentShader)
  })

  it('pin: a shader without three\'s colour-space chunk is left alone', () => {
    const sh: Shader = { uniforms: {}, fragmentShader: 'void main() {\n\tgl_FragColor = vec4( 1.0 );\n}' }
    const m = new THREE.MeshBasicMaterial()
    ;(m.onBeforeCompile as unknown as (s: Shader, r: unknown) => void).call(m, sh, null)
    expect(sh).toEqual({ uniforms: {}, fragmentShader: 'void main() {\n\tgl_FragColor = vec4( 1.0 );\n}' })
  })
})

describe('threeRenderer colour key: the frame', () => {
  it('the renderer is linear and untoned at every tier, and the output pass draws with ACES and sRGB', () => {
    const r = createThreeRenderer(host, DEFAULT_OPTS)
    const gl = rendererOf()
    expect([gl.toneMapping, gl.outputColorSpace]).toEqual([THREE.NoToneMapping, THREE.LinearSRGBColorSpace])
    frames.step()
    const [op] = gpu.outputPasses
    expect(op.drawnWith).toEqual([{ toneMapping: THREE.ACESFilmicToneMapping, outputColorSpace: THREE.SRGBColorSpace }])
    expect([gl.toneMapping, gl.outputColorSpace]).toEqual([THREE.NoToneMapping, THREE.LinearSRGBColorSpace]) // put back after the pass
    r.dispose()
  })

  it('at Flat a frame is drawn with the clear and fog colours sRGB-encoded, and both are put back after it', () => {
    const r = createThreeRenderer(host, { quality: 'flat', reducedMotion: false })
    const gl = rendererOf()
    const scene = sceneOf()
    const bg = (scene.background as THREE.Color).clone()
    const fog = (scene.fog as THREE.FogExp2).color.clone()
    const seen: Array<{ bg: THREE.Color; fog: THREE.Color }> = []
    const draw = gl.render.bind(gl)
    vi.spyOn(gl, 'render').mockImplementation((s, c) => {
      seen.push({ bg: ((s as THREE.Scene).background as THREE.Color).clone(), fog: ((s as THREE.Scene).fog as THREE.FogExp2).color.clone() })
      draw(s, c)
    })
    frames.step()
    expect(seen).toHaveLength(1)
    const enc = (c: THREE.Color): number[] => { const v = { r: 0, g: 0, b: 0 }; c.getRGB(v, THREE.SRGBColorSpace); return [v.r, v.g, v.b] }
    expect(seen[0].bg.toArray()).toEqual(enc(bg))
    expect(seen[0].fog.toArray()).toEqual(enc(fog))
    expect(seen[0].bg.toArray()).not.toEqual(bg.toArray()) // the theme's background is not a fixed point of the encoding
    expect((scene.background as THREE.Color).toArray()).toEqual(bg.toArray())
    expect((scene.fog as THREE.FogExp2).color.toArray()).toEqual(fog.toArray())
    r.dispose()
  })

  it('pin: with a composer, the clear and fog colours are drawn as they are', () => {
    const r = createThreeRenderer(host, DEFAULT_OPTS)
    const gl = rendererOf()
    const scene = sceneOf()
    const bg = (scene.background as THREE.Color).clone()
    const seen: THREE.Color[] = []
    const draw = gl.render.bind(gl)
    vi.spyOn(gl, 'render').mockImplementation((s, c) => { seen.push(((s as THREE.Scene).background as THREE.Color).clone()); draw(s, c) })
    frames.step()
    expect(seen.map((c) => c.toArray())).toEqual([bg.toArray()])
    r.dispose()
  })
})

describe('threeRenderer colour key: no diag code ships', () => {
  /** Every source file under src/renderer. */
  const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
    const p = join(dir, n)
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx|js|jsx)$/.test(n) ? [p] : []
  })

  it('pin: no window.__dg* hook (the colour-key diag\'s switches) is left in the renderer', () => {
    const hits = files(join(__dirname, '../../../src/renderer')).filter((p) => readFileSync(p, 'utf8').includes('__dg'))
    expect(hits).toEqual([])
  })
})
