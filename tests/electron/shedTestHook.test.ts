// The forced-SHED e2e hook (SRCSTALL): an e2e can put the governor's registry into SHED and take it out again, so a
// spec can type and change files while SHED is on without stalling the loop it measures. Like every TERMPOLIS_TEST_*
// hook it is inert outside a test run, and also in a packaged build: these pin that nothing is installed (and the
// registry is never touched) unless NODE_ENV=test, TERMPOLIS_TEST_FORCE_SHED=1 and an unpackaged app all hold.
import { describe, it, expect, vi } from 'vitest'
import { installForceShed, installForceShedHook, FORCE_SHED_ENV, FORCE_SHED_GLOBAL } from '../../src/main/shedTestHook'
import { shedRegistry } from '../../src/main/loopGovernor'

describe('installForceShedHook', () => {
  it('names the env var and the global it installs', () => {
    expect(FORCE_SHED_ENV).toBe('TERMPOLIS_TEST_FORCE_SHED')
    expect(FORCE_SHED_GLOBAL).toBe('__termpolisTestForceShed')
  })

  it('is inert without the env var, outside a test run, with any other value, and in a packaged build', () => {
    const cases: Array<[Record<string, string | undefined>, boolean]> = [
      [{}, false],
      [{ NODE_ENV: 'test' }, false],
      [{ [FORCE_SHED_ENV]: '1' }, false],
      [{ NODE_ENV: 'production', [FORCE_SHED_ENV]: '1' }, false],
      [{ NODE_ENV: 'test', [FORCE_SHED_ENV]: 'true' }, false],
      [{ NODE_ENV: 'test', [FORCE_SHED_ENV]: '0' }, false],
      [{ NODE_ENV: 'test', [FORCE_SHED_ENV]: '1' }, true], // packaged
    ]
    for (const [env, packaged] of cases) {
      const target: Record<string, unknown> = {}
      const setShed = vi.fn(() => true)
      expect(installForceShedHook(env, packaged, target, setShed)).toBe(false)
      expect(Object.keys(target)).toEqual([])
      expect(setShed).not.toHaveBeenCalled()
    }
  })

  it('in an unpackaged test run with the env var, installs one function that turns SHED on (true only) and off', () => {
    const target: Record<string, unknown> = {}
    const calls: boolean[] = []
    expect(installForceShedHook({ NODE_ENV: 'test', [FORCE_SHED_ENV]: '1' }, false, target, (on) => { calls.push(on); return true })).toBe(true)
    expect(Object.keys(target)).toEqual([FORCE_SHED_GLOBAL])
    const force = target[FORCE_SHED_GLOBAL] as (on: unknown) => boolean
    expect(force(true)).toBe(true)
    force('yes')
    force(false)
    expect(calls).toEqual([true, false, false])
  })
})

// index.ts installs the hook through installForceShed, which binds it to the governor's own registry here, so index.ts
// imports from ./loopGovernor only the installer and the SHED wait (governorWiring's footprint pin).
describe('installForceShed (the hook on the process registry)', () => {
  it('is inert in a packaged build: nothing installed, the registry untouched', () => {
    const target: Record<string, unknown> = {}
    expect(installForceShed({ NODE_ENV: 'test', [FORCE_SHED_ENV]: '1' }, true, target)).toBe(false)
    expect(Object.keys(target)).toEqual([])
    expect(shedRegistry.isShed()).toBe(false)
  })

  it('in an unpackaged test run, drives the governor\'s registry into SHED and out of it', () => {
    const target: Record<string, unknown> = {}
    expect(installForceShed({ NODE_ENV: 'test', [FORCE_SHED_ENV]: '1' }, false, target)).toBe(true)
    const force = target[FORCE_SHED_GLOBAL] as (on: unknown) => boolean
    try {
      expect(force(true)).toBe(true)
      expect(shedRegistry.isShed()).toBe(true)
      expect(force(false)).toBe(true)
      expect(shedRegistry.isShed()).toBe(false)
    } finally {
      shedRegistry.setShed(false)
    }
  })
})
