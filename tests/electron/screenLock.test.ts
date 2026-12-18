import { describe, it, expect, vi } from 'vitest'
import { watchScreenLock } from '../../src/main/screenLock'

function rig() {
  const h: Record<string, () => void> = {}
  const away = vi.fn(); const back = vi.fn()
  const isAway = watchScreenLock({ on: (e, l) => { h[e] = l } }, away, back)
  return { h, away, back, isAway }
}
describe('watchScreenLock', () => {
  it('lock goes away, unlock comes back', () => {
    const r = rig()
    r.h['lock-screen'](); expect(r.away).toHaveBeenCalledTimes(1); expect(r.isAway()).toBe(true)
    r.h['unlock-screen'](); expect(r.back).toHaveBeenCalledTimes(1); expect(r.isAway()).toBe(false)
  })
  it('suspend and resume the same way', () => {
    const r = rig()
    r.h.suspend(); expect(r.isAway()).toBe(true)
    r.h.resume(); expect(r.isAway()).toBe(false)
  })
  it('waking to the lock screen is still away', () => {
    const r = rig()
    r.h['lock-screen'](); r.h.suspend(); r.h.resume()
    expect(r.isAway()).toBe(true)
    expect(r.back).not.toHaveBeenCalled()
    r.h['unlock-screen']()
    expect(r.back).toHaveBeenCalledTimes(1)
  })
})
