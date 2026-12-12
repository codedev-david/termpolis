import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'

// OF-28 / OF-29 / OF-30: the shared e2e helpers stood a fixed sleep in for a state (the app mounted, the New Terminal dialog
// open, the new terminal created). A sleep is too long on a fast machine and too short on a loaded runner, and every spec that
// launches through these helpers inherits it. Each helper waits for the state itself.
const HELPERS = ['termquery.ts', 'relayDialogRig.ts', 'world.ts']
const dir = path.resolve(__dirname, '..', '..', 'e2e', 'helpers')

describe('shared e2e helpers: no fixed sleeps', () => {
  for (const f of HELPERS) {
    it(`${f} has no waitForTimeout`, () => {
      const hits = fs.readFileSync(path.join(dir, f), 'utf8').split('\n').flatMap((l, i) => (/\bwaitForTimeout\(/.test(l) ? [`${f}:${i + 1} ${l.trim()}`] : []))
      expect(hits).toEqual([])
    })
  }

  it('the helpers it checks exist and are not empty', () => {
    for (const f of HELPERS) expect(fs.readFileSync(path.join(dir, f), 'utf8').length).toBeGreaterThan(500)
  })
})
