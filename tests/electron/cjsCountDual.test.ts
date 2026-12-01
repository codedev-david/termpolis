// FLAKES R12 item 4 ruling 2a, case C (wip, never lands): probe-c.cjs loaded by BOTH a Vite import() (hit x4) and a
// createRequire (hit x3), to show how the two loads count (HOLD-C's two-scripts-one-URL finding).
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
const require_ = createRequire(import.meta.url)
describe('cjs count probe C: Vite import and createRequire of the same file', () => {
  it('calls hit 4 times via the Vite import and 3 times via createRequire', async () => {
    const mod = (await import('../../src/cjs-count-probe/probe-c.cjs')) as { default?: { hit: (n: number) => number }; hit?: (n: number) => number }
    const viteHit = (mod.hit ?? mod.default!.hit)
    const req = require_('../../src/cjs-count-probe/probe-c.cjs') as { hit: (n: number) => number }
    let sum = 0
    for (let i = 0; i < 4; i++) sum += viteHit(i)
    for (let i = 0; i < 3; i++) sum += req.hit(i)
    expect(sum).toBe(12 + 6)
    console.log('[cjs-probe] C same instance:', viteHit === req.hit)
  })
})
