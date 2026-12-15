import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { TITLE_BAR_HEIGHT } from '../../src/renderer/src/components/TitleBar/constants'

describe('TitleBar constants', () => {
  it('TITLE_BAR_HEIGHT is 40 px, the height full-window panes start below', () => {
    expect(TITLE_BAR_HEIGHT).toBe(40)
  })

  it('matches the h-10 (2.5rem = 40 px at the 16 px root) of the real window-control buttons', () => {
    // The panes that sit under the title bar offset by this number, so the bar's own controls
    // (Tailwind h-10) and the constant must not drift apart. TitleBar.tsx cannot be rendered in
    // jsdom (its ?url SVG import), so read its source: three buttons, all h-10, and the bar
    // itself sized from the constant rather than a literal.
    const src = readFileSync(
      resolve(__dirname, '../../src/renderer/src/components/TitleBar/TitleBar.tsx'),
      'utf8',
    )
    expect(src).toContain('height: TITLE_BAR_HEIGHT')
    expect((src.match(/w-12 h-10 /g) ?? []).length).toBe(3)
    expect(TITLE_BAR_HEIGHT).toBe(2.5 * 16)
  })
})
