// FLAKES R12 item 4 ruling 2a, case B (wip, never lands): probe-b.cjs loaded ONLY by a Vite import(), hit() called 5 times.
import { describe, expect, it } from 'vitest'
describe('cjs count probe B: Vite import only', () => {
  it('calls hit 5 times through a Vite import', async () => {
    const mod = (await import('../../src/cjs-count-probe/probe-b.cjs')) as { default?: { hit: (n: number) => number }; hit?: (n: number) => number }
    const hit = (mod.hit ?? mod.default!.hit)
    let sum = 0
    for (let i = 0; i < 5; i++) sum += hit(i)
    expect(sum).toBe(20)
  })
})
