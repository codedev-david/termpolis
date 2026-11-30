// The Lumopolis pane's chrome (look spec §3.7): the card's and the legend's panel look and their mono overlines, and
// the focus ring every control in the pane shows (look spec §7). One stylesheet for the pane, in its theme's colours,
// so the card, the legend and the toolbar never each carry a ring or a panel of their own.
import { focusRing, focusRingInset, MONO_FONT, PALETTES, type ThemeName } from '../../world/engine/themes'
import { SOLID_PANEL } from './worldPane'

/** A panel over the map: a dark gradient the map shows through, blurred (only at High on a GPU; ASKFLAKE). */
export const PANEL_FILL = 'linear-gradient(180deg,rgba(6,26,42,.72),rgba(2,10,18,.6))'
/** A panel's 1px edge, in the holo cyan. */
export const PANEL_BORDER = 'rgba(80,200,255,.25)'
export const PANEL_BLUR = 'blur(10px)'

/**
 * The pane's chrome stylesheet. `.world-panel` is a panel over the map (the card, the legend), `[data-solid]` on one
 * makes it opaque with no backdrop filter (software, Low and Flat); the card adds an amber 2px left rule; headings in a
 * panel are mono overlines in amber. Every control under `[data-world-pane]` the keyboard reaches shows the 2px amber
 * ring with the theme background either side of it (focusRing), so it reads on the brightest slab as on the background:
 * not a box only focused from code (tabindex -1, a dialog), and `data-world-ring` changes where it is drawn:
 * - `inset`: inside the edge, over the content (the map's host, whose outside the stage clips);
 * - `within`: round the element while anything in it has the focus, and not round that (the Ask row and its field).
 */
export function chromeCss(theme: ThemeName): string {
  const p = PALETTES[theme]
  return `
[data-world-pane] :focus-visible:not([tabindex="-1"]){${focusRing(p)}}
[data-world-pane] [data-world-ring=inset]:focus-visible{outline:none;box-shadow:none}
[data-world-pane] [data-world-ring=inset]:focus-visible::after{content:'';position:absolute;inset:0;z-index:2147483647;pointer-events:none;${focusRingInset(p)}}
[data-world-pane] [data-world-ring=within]:focus-within{${focusRing(p)}}
[data-world-pane] [data-world-ring=within] :focus-visible{outline:none;box-shadow:none}
.world-panel{background:${PANEL_FILL};border:1px solid ${PANEL_BORDER};backdrop-filter:${PANEL_BLUR};-webkit-backdrop-filter:${PANEL_BLUR}}
.world-panel[data-solid]{background:${SOLID_PANEL};backdrop-filter:none;-webkit-backdrop-filter:none}
.world-card.world-panel{border-left:2px solid ${p.attention}}
.world-panel h4,.world-overline{margin:12px 0 4px;font:500 12px/1.4 ${MONO_FONT};letter-spacing:.16em;text-transform:uppercase;color:${p.attention}}
@media (forced-colors:active){.world-panel,.world-panel[data-solid]{background:Canvas;border-color:CanvasText}[data-world-pane] :focus-visible{outline-color:Highlight}}
`
}

/** The pane's chrome stylesheet (chromeCss), rendered once at the top of the pane. */
export function WorldChromeStyle({ theme }: { theme: ThemeName }): JSX.Element {
  return <style data-testid="world-chrome-style">{chromeCss(theme)}</style>
}
