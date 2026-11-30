// Look spec §7: the palette tokens of all three palettes meet WCAG contrast. The ratio is WCAG 2's
// (L1 + 0.05) / (L2 + 0.05) on sRGB relative luminance, worked out here, apart from the engine.
//
// The halo model (look spec §3.6: the halo is what keeps 4.5:1 against a lit slab). Every map label carries the
// renderer's --lw-halo text shadow, `0 0 1px #000, 0 0 2px <the theme's background>`: the 2px shadow in the
// background colour lies right under every glyph's edge, so the colour the ink is read against is that shadow's,
// whatever is drawn further back. The test reads the halo off the renderer's real label layer and stylesheet, takes
// its backdrop colour from that halo, and checks ink on it. It also finds the brightest slab the map can draw (the
// brightest plate colour over every district hue, folded, at full gain, or the holo edge colour, whichever is
// brighter) and checks ink on that bare slab is under 4.5:1: without the halo the labels would not hold the ratio.
import { describe, expect, it, vi } from 'vitest'
import type * as THREE from 'three'
import { labelHalo, PALETTES, plateColor, THEMES, type ThemeName } from '../../../src/renderer/src/world/engine/themes'
import { createThreeRenderer } from '../../../src/renderer/src/world/engine/threeRenderer'
import { createElement } from 'react'
import { render } from '@testing-library/react'
import { WorldChromeStyle } from '../../../src/renderer/src/components/World/worldChrome'
import { boxCanvas, DEFAULT_OPTS, sceneOf, smallCity, smallText, withHarness } from './threeHarness'

vi.mock('three', async (orig) => ({ ...(await orig<typeof import('three')>()), WebGLRenderer: (await import('./threeHarness')).FakeWebGLRenderer }))
vi.mock('three/examples/jsm/postprocessing/EffectComposer.js', async () => ({ EffectComposer: (await import('./threeHarness')).FakeEffectComposer }))
vi.mock('three/examples/jsm/postprocessing/RenderPass.js', async () => ({ RenderPass: (await import('./threeHarness')).FakeRenderPass }))
vi.mock('three/examples/jsm/postprocessing/UnrealBloomPass.js', async () => ({ UnrealBloomPass: (await import('./threeHarness')).FakeUnrealBloomPass }))
vi.mock('three/examples/jsm/postprocessing/OutputPass.js', async () => ({ OutputPass: (await import('./threeHarness')).FakeOutputPass }))

const rgb = (hex: string): [number, number, number] => {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex) as RegExpExecArray
  return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)]
}
const luminance = (hex: string): number => {
  const [r, g, b] = rgb(hex).map((v) => {
    const c = v / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const ratio = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

/** The brightest colour a slab or plate can be drawn in: every district hue (0..359, folded), and the holo edge colour. */
const brightestSlab = (holo: string): string => {
  let best = holo
  for (let h = 0; h < 360; h++) if (luminance(plateColor(h)) > luminance(best)) best = plateColor(h)
  return best
}

const h = withHarness()

/** The halo the renderer puts on its label layer in `theme`, and the stylesheet it draws the labels with. */
function rendererHalo(theme: ThemeName): { halo: string; css: string } {
  const host = h.host
  const r = createThreeRenderer(host, DEFAULT_OPTS)
  r.setTheme(theme, THEMES[theme])
  const layer = host.querySelector('.lw-labels') as HTMLElement
  const halo = layer.style.getPropertyValue('--lw-halo')
  const css = (document.getElementById('lumopolis-world-style') as HTMLStyleElement).textContent ?? ''
  r.dispose()
  return { halo, css }
}

/**
 * The focus ring as the pane's rendered chrome stylesheet draws it in `theme`: round a control (its outline and the box
 * shadow under it) and inside the map's host (the inset shadows on the layer over it), colours as `#rrggbb`.
 */
function rendererRing(theme: ThemeName): {
  outline: { width: number; color: string; offset: number }
  shadow: { spread: number; color: string }
  inset: Array<{ spread: number; color: string }>
} {
  const view = render(createElement(WorldChromeStyle, { theme }))
  const css = (view.getByTestId('world-chrome-style') as HTMLStyleElement).textContent ?? ''
  view.unmount()
  const block = (sel: string): string => {
    const at = css.indexOf(`
${sel}{`)
    expect(at, sel).toBeGreaterThanOrEqual(0)
    return css.slice(at + sel.length + 2, css.indexOf('}', at))
  }
  const decl = (b: string, prop: string): string => (new RegExp(`(?:^|;)${prop}:([^;]+)`).exec(b) as RegExpExecArray)[1]
  const around = block('[data-world-pane] :focus-visible:not([tabindex="-1"])')
  const [ow, oc] = /^(\d+)px solid (#[0-9a-f]{6})$/i.exec(decl(around, 'outline'))?.slice(1) as string[]
  const [ss, sc] = /^0 0 0 (\d+)px (#[0-9a-f]{6})$/i.exec(decl(around, 'box-shadow'))?.slice(1) as string[]
  const inset = decl(block('[data-world-pane] [data-world-ring=inset]:focus-visible::after'), 'box-shadow').split(',').map((x) => {
    const [sp, c] = /^inset 0 0 0 (\d+)px (#[0-9a-f]{6})$/i.exec(x.trim())?.slice(1) as string[]
    return { spread: Number(sp), color: c }
  })
  return {
    outline: { width: Number(ow), color: oc, offset: Number(/^(\d+)px$/.exec(decl(around, 'outline-offset'))?.[1]) },
    shadow: { spread: Number(ss), color: sc },
    inset,
  }
}

/**
 * The selection mark as the renderer draws it in `theme`, building a selected: the colour of each part (`#rrggbb`),
 * whether it is tone mapped, its tube, and its render order.
 */
function rendererMark(theme: ThemeName): Array<{ role: string; color: string; toneMapped: boolean; tube: number; order: number }> {
  const r = createThreeRenderer(h.host, DEFAULT_OPTS)
  r.setTheme(theme, THEMES[theme])
  boxCanvas(r.canvas, 800, 600)
  r.draw(smallCity(), smallText(), false)
  r.setSelected('a')
  h.frames.step()
  const parts: Array<{ role: string; color: string; toneMapped: boolean; tube: number; order: number }> = []
  sceneOf().traverse((o) => {
    const role = o.userData.select as string | undefined
    if (role === undefined || role === 'column') return
    const m = o as THREE.Mesh<THREE.TorusGeometry, THREE.MeshBasicMaterial>
    parts.push({ role, color: '#' + m.material.color.getHexString(), toneMapped: m.material.toneMapped, tube: m.geometry.parameters.tube, order: m.renderOrder })
  })
  r.dispose()
  return parts
}

/** The backdrop colour a halo draws under the glyphs: its 2px shadow's colour. */
const haloBackdrop = (halo: string): string => (/0 0 2px (#[0-9a-f]{6})/i.exec(halo) as RegExpExecArray)[1]

describe('palette contrast (look spec §7)', () => {
  for (const [name, p] of Object.entries(PALETTES) as Array<[ThemeName, typeof PALETTES.holotable]>) describe(name, () => {
    it('every map label carries the halo, built from the theme background', () => {
      const { halo, css } = rendererHalo(name)
      expect(halo).toBe(labelHalo(p))
      expect(halo).toBe(`0 0 1px #000, 0 0 2px ${p.background}`)
      // Every label class draws its text shadow with the halo first.
      for (const cls of ['.lw-district', '.lw-district span', '.lw-district.lw-on-solid', '.lw-bldg', '.lw-floor', '.lw-edge', '.lw-proc']) {
        const at = css.indexOf(`\n${cls}{`)
        expect(at, cls).toBeGreaterThanOrEqual(0)
        expect(css.slice(at, css.indexOf('}', at)), cls).toContain('text-shadow:var(--lw-halo)')
      }
    })

    it('ink on background, and ink on the brightest slab with the halo, are 4.5:1 or more in every palette', () => {
      expect(ratio(p.ink, p.background)).toBeGreaterThanOrEqual(4.5)
      const slab = brightestSlab(p.holo)
      const backdrop = haloBackdrop(rendererHalo(name).halo) // what the halo draws right behind the glyphs on that slab
      expect(backdrop).not.toBe(slab)
      expect(luminance(slab)).toBeGreaterThan(luminance(p.holo) - 1e-12)
      expect(ratio(p.ink, slab)).toBeLessThan(4.5) // the bare slab: the halo is load-bearing
      expect(ratio(p.ink, backdrop)).toBeGreaterThanOrEqual(4.5)
    })

    it('the focus ring and selection colour are 3:1 or more against the background in every palette', () => {
      expect(ratio(p.attention, p.background)).toBeGreaterThanOrEqual(3)
      expect(ratio(p.select, p.background)).toBeGreaterThanOrEqual(3)
    })

    // Look spec §7: "the focus ring and the selection mark are 3:1 or better against both", that is against the
    // background AND against the brightest lit slab. No colour token can meet the slab half alone (#eafaff on the
    // brightest slab is about 1.7:1, attention amber about 1.03:1), so each mark carries a separator stroke in the
    // theme's background. The selection mark's is read off the renderer here: its outer colour (the stroke round each
    // ring, drawn over whatever slab is behind it) is 3:1 on that slab, and the ice-white core 3:1 on its stroke.
    it('the selection mark is 3:1 or more against the brightest lit slab (look spec §7; plan Task 14)', () => {
      const slab = brightestSlab(p.holo)
      const mark = rendererMark(name)
      const strokes = mark.filter((m) => m.role === 'separator')
      const cores = mark.filter((m) => m.role === 'core')
      expect(strokes).toHaveLength(2) // the base ring's and the hex ring's
      expect(cores).toHaveLength(2)
      expect(ratio(p.select, slab)).toBeLessThan(3) // the bare core on the slab: the stroke is load-bearing
      for (const s of strokes) {
        expect(s.color).toBe(p.background)
        expect(s.toneMapped).toBe(false) // drawn as it is, so the stroke is the background on screen
        expect(ratio(s.color, slab)).toBeGreaterThanOrEqual(3)
      }
      for (const c of cores) {
        expect(c.color).toBe(p.select)
        for (const s of strokes) expect(ratio(c.color, s.color)).toBeGreaterThanOrEqual(3)
        expect(strokes.some((s) => s.tube > c.tube && s.order < c.order)).toBe(true) // a wider stroke under it, all round
      }
    })
    // The focus ring's separator, read off the pane's rendered chrome stylesheet (worldChrome): round a control, the
    // amber outline and outside it the box shadow in the background; inside the map's host, three inset shadows. Each
    // has a band of the background outside the amber (its outer colour, over whatever slab is behind it) that is 3:1 on
    // that slab, and amber is 3:1 on that band; amber on the bare slab is not, so the band is load-bearing.
    it('the focus ring is 3:1 or more against the brightest lit slab (look spec §7; plan Task 15)', () => {
      const slab = brightestSlab(p.holo)
      expect(ratio(p.attention, slab)).toBeLessThan(3)
      const ring = rendererRing(name)
      // Outside an element: the outline 2px wide from 1px out, the shadow filling 0-4px out, under the outline.
      expect(ring.outline).toEqual({ width: 2, color: p.attention, offset: 1 })
      expect(ring.shadow.spread).toBeGreaterThan(ring.outline.offset + ring.outline.width) // a band outside the amber
      expect(ring.outline.offset).toBeGreaterThan(0) // and one inside it
      expect(ring.shadow.color).toBe(p.background)
      expect(ratio(ring.shadow.color, slab)).toBeGreaterThanOrEqual(3) // the ring's outer colour on the slab
      expect(ratio(ring.outline.color, ring.shadow.color)).toBeGreaterThanOrEqual(3)
      // Inside the map's host: background 0-1px in, amber 1-3px, background 3-4px; the first shadow listed is on top.
      expect(ring.inset.map((x) => x.spread)).toEqual([1, 3, 4])
      expect(ring.inset.map((x) => x.color)).toEqual([p.background, p.attention, p.background])
      expect(ratio(ring.inset[0].color, slab)).toBeGreaterThanOrEqual(3) // its outer colour, at the host's edge
      expect(ratio(ring.inset[1].color, ring.inset[0].color)).toBeGreaterThanOrEqual(3)
      expect(ratio(ring.inset[1].color, ring.inset[2].color)).toBeGreaterThanOrEqual(3)
    })
  })

  it('the brightest slab is a plate colour, brighter than holo', () => {
    const slab = brightestSlab(PALETTES.holotable.holo)
    expect(slab).not.toBe(PALETTES.holotable.holo)
    expect(luminance(slab)).toBeGreaterThan(luminance(PALETTES.holotable.holo))
  })

  it('checks every palette', () => {
    expect(Object.keys(PALETTES)).toEqual(['holotable', 'blueprint', 'glass'])
  })
})
