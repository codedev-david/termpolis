import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { chromeCss, PANEL_BLUR, PANEL_BORDER, PANEL_FILL, WorldChromeStyle } from '../../../src/renderer/src/components/World/worldChrome'
import { SOLID_PANEL } from '../../../src/renderer/src/components/World/worldPane'
import * as themes from '../../../src/renderer/src/world/engine/themes'
import { focusRing, focusRingInset, MONO_FONT, PALETTES, type ThemeName } from '../../../src/renderer/src/world/engine/themes'

// The pane's one chrome stylesheet (look spec 3.7 and 7): the panels over the map, their overlines, and the focus ring
// every control in the pane shows.
const THEMES = Object.keys(PALETTES) as ThemeName[]

describe('the Lumopolis pane chrome (worldChrome)', () => {
  it('draws the amber ring on every control the keyboard reaches in the pane, in its theme, and none on one focused from code', () => {
    for (const t of THEMES) {
      const css = chromeCss(t)
      expect(css).toContain(`[data-world-pane] :focus-visible:not([tabindex="-1"]){${focusRing(PALETTES[t])}}`)
      // the map's host: inside its edge, over the canvas, and no outline (the stage clips it)
      expect(css).toContain('[data-world-pane] [data-world-ring=inset]:focus-visible{outline:none;box-shadow:none}')
      expect(css).toContain(`[data-world-pane] [data-world-ring=inset]:focus-visible::after{content:'';position:absolute;inset:0;z-index:2147483647;pointer-events:none;${focusRingInset(PALETTES[t])}}`)
      // the Ask row: round the row while its field or mic has the focus, not round them as well
      expect(css).toContain(`[data-world-pane] [data-world-ring=within]:focus-within{${focusRing(PALETTES[t])}}`)
      expect(css).toContain('[data-world-pane] [data-world-ring=within] :focus-visible{outline:none;box-shadow:none}')
    }
    expect(chromeCss('holotable')).not.toBe(chromeCss('blueprint'))
  })

  it('a panel over the map is the gradient, the holo edge and the blur; a solid one the opaque gradient, no blur', () => {
    const css = chromeCss('holotable')
    expect(css).toContain(`.world-panel{background:${PANEL_FILL};border:1px solid ${PANEL_BORDER};backdrop-filter:${PANEL_BLUR};-webkit-backdrop-filter:${PANEL_BLUR}}`)
    expect(css).toContain(`.world-panel[data-solid]{background:${SOLID_PANEL};backdrop-filter:none;-webkit-backdrop-filter:none}`)
    expect(PANEL_FILL).toBe('linear-gradient(180deg,rgba(6,26,42,.72),rgba(2,10,18,.6))')
    expect(PANEL_BORDER).toBe('rgba(80,200,255,.25)')
    expect(PANEL_BLUR).toBe('blur(10px)')
    // the solid fill is the same gradient with nothing of the map through it
    expect(SOLID_PANEL).not.toMatch(/rgba/)
    // one panel for the pane and the exported page (Task 16): the engine's themes hold it
    expect([PANEL_FILL, PANEL_BORDER, PANEL_BLUR, SOLID_PANEL]).toEqual([themes.PANEL_FILL, themes.PANEL_BORDER, themes.PANEL_BLUR, themes.PANEL_SOLID])
  })

  it('the card has an amber left rule and every panel head is a mono amber overline', () => {
    for (const t of THEMES) {
      const css = chromeCss(t)
      expect(css).toContain(`.world-card.world-panel{border-left:2px solid ${PALETTES[t].attention}}`)
      expect(css).toContain(`.world-panel h4,.world-overline{margin:12px 0 4px;font:500 12px/1.4 ${MONO_FONT};letter-spacing:.16em;text-transform:uppercase;color:${PALETTES[t].attention}}`)
    }
  })

  it('in forced colours the panels are the system canvas and the ring the system highlight', () => {
    expect(chromeCss('glass')).toContain('@media (forced-colors:active){.world-panel,.world-panel[data-solid]{background:Canvas;border-color:CanvasText}[data-world-pane] :focus-visible{outline-color:Highlight}}')
  })

  it('renders as one style element with the theme\'s sheet', () => {
    const { rerender } = render(<WorldChromeStyle theme="holotable" />)
    const style = screen.getByTestId('world-chrome-style')
    expect(style.tagName).toBe('STYLE')
    expect(style.textContent).toBe(chromeCss('holotable'))
    rerender(<WorldChromeStyle theme="glass" />)
    expect(screen.getByTestId('world-chrome-style').textContent).toBe(chromeCss('glass'))
  })
})
