// threeRenderer, the colour-key diag (stall 3, never merged): at Flat the materials apply three's output conversion
// themselves. A material three leaves untoned (toneMapped false: the GridHelper's lines) must get the sRGB encoding only,
// as three's own chunks give it on a canvas in sRGB; ACES on it darkened the grid (the Flat parity failure, ubuntu run
// 46645439512). A toned material keeps ACES then sRGB, and the two never share a cached program.
import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import '../../../src/renderer/src/world/engine/threeRenderer'

vi.mock('three', async (orig) => ({ ...(await orig<typeof import('three')>()), WebGLRenderer: (await import('./threeHarness')).FakeWebGLRenderer }))
vi.mock('three/examples/jsm/postprocessing/EffectComposer.js', async () => ({ EffectComposer: (await import('./threeHarness')).FakeEffectComposer }))
vi.mock('three/examples/jsm/postprocessing/RenderPass.js', async () => ({ RenderPass: (await import('./threeHarness')).FakeRenderPass }))
vi.mock('three/examples/jsm/postprocessing/UnrealBloomPass.js', async () => ({ UnrealBloomPass: (await import('./threeHarness')).FakeUnrealBloomPass }))
vi.mock('three/examples/jsm/postprocessing/OutputPass.js', async () => ({ OutputPass: (await import('./threeHarness')).FakeOutputPass }))

type Shader = { uniforms: Record<string, { value: unknown }>; fragmentShader: string }
const ACES = 'gl_FragColor.rgb = ckACES( gl_FragColor.rgb );'
const OETF = 'gl_FragColor = sRGBTransferOETF( gl_FragColor );'

/** The Flat conversion a material's program is given, as three would compile it. */
function compiled(m: THREE.Material): string {
  const sh: Shader = { uniforms: {}, fragmentShader: 'void main() {\n\t#include <colorspace_fragment>\n\t#include <fog_fragment>\n}' }
  ;(m.onBeforeCompile as unknown as (s: Shader, r: unknown) => void).call(m, sh, null)
  return sh.fragmentShader
}

describe('threeRenderer colour key (diag): untoned materials stay untoned at Flat', () => {
  it('pin: a toned material is given ACES, then sRGB, behind the Flat uniform', () => {
    const f = compiled(new THREE.LineBasicMaterial({ vertexColors: true }))
    expect(f).toContain('uniform float ckFlat;')
    expect(f).toContain(`if ( ckFlat > 0.5 ) { ${ACES} ${OETF} }`)
    expect(f.indexOf(ACES)).toBeLessThan(f.indexOf('#include <fog_fragment>'))
  })

  it('an untoned material (the GridHelper\'s lines) is given sRGB only, no ACES', () => {
    const grid = new THREE.GridHelper(10, 2)
    const m = grid.material as THREE.Material
    expect(m.toneMapped).toBe(false)
    const f = compiled(m)
    expect(f).toContain(`if ( ckFlat > 0.5 ) { ${OETF} }`)
    expect(f).not.toContain(ACES)
  })

  it('a toned and an untoned material of one kind never share a cached program', () => {
    const toned = new THREE.LineBasicMaterial({ vertexColors: true })
    const untoned = new THREE.LineBasicMaterial({ vertexColors: true, toneMapped: false })
    expect(toned.customProgramCacheKey()).not.toBe(untoned.customProgramCacheKey())
    expect(compiled(toned)).not.toBe(compiled(untoned))
  })
})
