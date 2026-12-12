import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'

// The card's bottom fade is CARD_FADE_PX in the card's OWN pixels (WorldCard), and the pane draws its panels CSS-zoomed on a
// big screen (1.5 at 4K). Where Chromium reports a zoomed box's rects in screen pixels (Electron 43 in CI), the fade is
// CARD_FADE_PX * zoom of them: 36 px at 1.5. e2e/world-responsive.spec.ts cardEdgeProblems compared a cut line's depth, in
// those screen pixels, with the bare 24, so a line cut 25 px into it (inside the 36 px fade) failed on windows at 3840x2160
// (run 48917236220, 3 copies of 3). It must take the fade in the units its rects are in: scaled by the body's
// getBoundingClientRect().height / offsetHeight, which is 1 where rects are in own pixels (and at zoom 1).
const SPEC = path.resolve(__dirname, '..', '..', 'e2e', 'world-responsive.spec.ts')

describe('world-responsive.spec: the card-edge check measures the fade in the units of its rects', () => {
  const src = fs.readFileSync(SPEC, 'utf8')
  const start = src.indexOf('async function cardEdgeProblems()')
  const body = src.slice(start, src.indexOf('\n}\n', start))

  it('finds cardEdgeProblems', () => {
    expect(start).toBeGreaterThan(0)
    expect(body.length).toBeGreaterThan(400)
  })

  it('scales the fade by the body zoom (rendered height over offsetHeight) before comparing it with a rect', () => {
    expect(body).toMatch(/offsetHeight/)
    expect(body).toMatch(/getBoundingClientRect\(\)\.height\s*\/\s*body\.offsetHeight|body\.offsetHeight/)
    // the cut-line test must use the scaled fade, not the bare parameter
    expect(body).not.toMatch(/edge - fade - 0\.5/)
    expect(body).toMatch(/edge - reach - 0\.5/)
  })
})
