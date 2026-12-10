import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'

// A11Y Y6 and look spec 7: where the keyboard is in the Lumopolis pane can be seen. The pane's one stylesheet
// (worldChrome) draws the amber ring on every control under [data-world-pane]; the map's host takes it inside its edge
// and the Ask row round itself. jsdom applies no stylesheet, so the markup is what is checked here; the e2e checks the
// drawn ring.

const read = (f: string): string => fs.readFileSync(path.resolve(__dirname, '../../../src/renderer/src', f), 'utf8')

describe('Lumopolis focus rings (A11Y Y6)', () => {
  it('the map host, the Ask row and the Export menu items show the keyboard where it is', () => {
    const view = read('components/World/WorldView.tsx')
    expect(view).toMatch(/data-testid="world-view"\s+data-world-pane=""/)
    expect(view).toMatch(/data-testid="world-canvas-host"[\s\S]{0,200}data-world-ring="inset"/)
    expect(read('components/World/WorldAsk.tsx')).toMatch(/data-world-ring="within" data-testid="world-ask-row"/)
    // the Export menu's items take the pane's ring: they draw none of their own and turn none off
    expect(read('components/World/ExportMenu.tsx')).toMatch(/const itemCls = '[^']*'/)
    expect(read('components/World/ExportMenu.tsx')).not.toMatch(/const itemCls = '[^']*(outline-none|focus-visible:outline)/)
  })
  it('no control in the pane draws a focus ring of its own', () => {
    // One ring for the pane (worldChrome): a control with its own would show two, or a blue one beside the amber.
    for (const f of fs.readdirSync(path.resolve(__dirname, '../../../src/renderer/src/components/World'))) {
      if (f === 'worldChrome.tsx' || !/\.tsx?$/.test(f)) continue
      expect([f, read(`components/World/${f}`).match(/focus-visible:outline|:focus-visible\{|focus-within:border/g)]).toEqual([f, null])
    }
  })
  it('the viewer leaves its host\'s ring alone', () => {
    expect(read('world/engine/createWorldViewer.ts')).not.toMatch(/style\.outline\s*=/)
  })
})
