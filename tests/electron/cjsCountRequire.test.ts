// FLAKES R12 item 4 ruling 2a, case A (wip, never lands): probe-a.cjs loaded ONLY by createRequire, hit() called 7 times.
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
const require_ = createRequire(import.meta.url)
describe('cjs count probe A: createRequire only', () => {
  it('calls hit 7 times through createRequire', () => {
    const m = require_('../../src/cjs-count-probe/probe-a.cjs') as { hit: (n: number) => number }
    let sum = 0
    for (let i = 0; i < 7; i++) sum += m.hit(i)
    expect(sum).toBe(42)
  })
})
