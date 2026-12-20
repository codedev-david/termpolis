// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  AUTO_LOCK_CHOICES,
  DEFAULT_AUTO_LOCK_MINUTES,
  IdleLock,
  normaliseAutoLockMinutes,
} from '../../web-remote/src/core/idleLock'
import { delayAfterFailures, MAX_DELAY_MS, UnlockGuard } from '../../web-remote/src/core/rateLimiter'
import { FakeClock, MapStore } from './helpers'

describe('delayAfterFailures', () => {
  it('is nothing before the first failure, then doubles from one second up to five minutes', () => {
    expect(delayAfterFailures(0)).toBe(0)
    expect(delayAfterFailures(-3)).toBe(0)
    expect(delayAfterFailures(1)).toBe(1000)
    expect(delayAfterFailures(2)).toBe(2000)
    expect(delayAfterFailures(3)).toBe(4000)
    expect(delayAfterFailures(8)).toBe(128_000)
    expect(delayAfterFailures(9)).toBe(256_000)
    expect(delayAfterFailures(10)).toBe(MAX_DELAY_MS)
    expect(delayAfterFailures(500)).toBe(MAX_DELAY_MS)
    expect(MAX_DELAY_MS).toBe(300_000)
  })
})

describe('UnlockGuard', () => {
  it('lets a first try through, then makes each wrong one wait longer', async () => {
    const store = new MapStore()
    const clock = new FakeClock()
    const guard = new UnlockGuard(store, clock.now)
    expect(await guard.remaining()).toBe(0)
    expect(await guard.fail()).toBe(1000)
    expect(await guard.remaining()).toBe(1000)
    clock.time += 400
    expect(await guard.remaining()).toBe(600)
    clock.time += 700
    expect(await guard.remaining()).toBe(0)
    expect(await guard.fail()).toBe(2000)
    expect(await guard.fail()).toBe(4000)
  })

  it('keeps the count across page loads, because it lives in the store', async () => {
    const store = new MapStore()
    const clock = new FakeClock()
    await new UnlockGuard(store, clock.now).fail()
    await new UnlockGuard(store, clock.now).fail()
    expect(await new UnlockGuard(store, clock.now).remaining()).toBe(2000)
  })

  it('forgets everything once the right passphrase is entered', async () => {
    const store = new MapStore()
    const clock = new FakeClock()
    const guard = new UnlockGuard(store, clock.now)
    await guard.fail()
    await guard.succeed()
    expect(await guard.remaining()).toBe(0)
    expect(await guard.fail()).toBe(1000)
  })

  it('caps the count so a long run of failures never overflows', async () => {
    const store = new MapStore()
    const clock = new FakeClock()
    store.map.set('unlock-guard', JSON.stringify({ failures: 9999, until: 0 }))
    expect(await new UnlockGuard(store, clock.now).fail()).toBe(MAX_DELAY_MS)
    expect(JSON.parse(store.map.get('unlock-guard') ?? '{}').failures).toBe(30)
  })

  it('starts clean when the stored value is damaged or hand-edited', async () => {
    const clock = new FakeClock()
    const bad = ['not json', 'null', '5', '"x"', '{}', '{"failures":1.5,"until":1}', '{"failures":"3","until":1}', '{"failures":2,"until":"soon"}']
    for (const raw of bad) {
      const store = new MapStore()
      store.map.set('unlock-guard', raw)
      const guard = new UnlockGuard(store, clock.now)
      expect(await guard.remaining()).toBe(0)
      expect(await guard.fail()).toBe(1000)
    }
  })

  it('treats a negative stored count as none', async () => {
    const store = new MapStore()
    const clock = new FakeClock()
    store.map.set('unlock-guard', JSON.stringify({ failures: -5, until: 0 }))
    expect(await new UnlockGuard(store, clock.now).fail()).toBe(1000)
  })
})

describe('normaliseAutoLockMinutes', () => {
  it('keeps the offered choices and falls back to 15 for anything else', () => {
    for (const m of AUTO_LOCK_CHOICES) expect(normaliseAutoLockMinutes(m)).toBe(m)
    expect(DEFAULT_AUTO_LOCK_MINUTES).toBe(15)
    expect(normaliseAutoLockMinutes(7)).toBe(15)
    expect(normaliseAutoLockMinutes('30')).toBe(15)
    expect(normaliseAutoLockMinutes(undefined)).toBe(15)
  })
})

describe('IdleLock', () => {
  function setup(minutes = 15) {
    const clock = new FakeClock()
    let locked = 0
    const lock = new IdleLock({
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      minutes: () => minutes,
      onLock: () => {
        locked++
      },
    })
    return { clock, lock, locked: () => locked, setMinutes: (m: number) => (minutes = m) }
  }

  it('locks once, after the chosen time with no activity', () => {
    const { clock, lock, locked } = setup(15)
    lock.start()
    clock.advance(14 * 60_000)
    expect(locked()).toBe(0)
    clock.advance(2 * 60_000)
    expect(locked()).toBe(1)
    clock.advance(60 * 60_000)
    expect(locked()).toBe(1)
    expect(clock.timers.size).toBe(0)
  })

  it('counts from the last touch', () => {
    const { clock, lock, locked } = setup(5)
    lock.start()
    clock.advance(4 * 60_000)
    lock.touch()
    clock.advance(4 * 60_000)
    expect(locked()).toBe(0)
    clock.advance(2 * 60_000)
    expect(locked()).toBe(1)
  })

  it('reads the setting each time, so a changed choice applies without a restart', () => {
    const { clock, lock, locked, setMinutes } = setup(60)
    lock.start()
    clock.advance(10 * 60_000)
    setMinutes(5)
    clock.advance(5_000)
    expect(locked()).toBe(1)
  })

  it('locks on a manual check when the tab was asleep and no timer ran', () => {
    const { clock, lock, locked } = setup(5)
    lock.start()
    clock.time += 6 * 60_000
    lock.check()
    expect(locked()).toBe(1)
  })

  it('does nothing when stopped, and stop can be called twice', () => {
    const { clock, lock, locked } = setup(5)
    lock.check()
    lock.start()
    lock.stop()
    lock.stop()
    clock.advance(60 * 60_000)
    lock.check()
    expect(locked()).toBe(0)
  })

  it('starting twice leaves one timer, not two', () => {
    const { clock, lock } = setup(5)
    lock.start()
    lock.start()
    expect(clock.timers.size).toBe(1)
  })
})
