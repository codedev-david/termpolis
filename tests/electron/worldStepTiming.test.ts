import { afterEach, describe, expect, it, vi } from 'vitest'
import { stepTimer } from '../../src/main/world/stepTiming'

const ON = { NODE_ENV: 'test', TERMPOLIS_TEST_TIMING: '1' }

describe('stepTimer (e2e step timing, inert outside a timed test run)', () => {
  afterEach(() => vi.restoreAllMocks())

  it('writes one line with each step and the total, from a timer that reads the clock at every mark', () => {
    const clock = [100, 112, 150, 151]
    const lines: string[] = []
    const t = stepTimer('world:build-it', ON, () => clock.shift() as number, (l) => lines.push(l))
    t.mark('isEmpty')
    t.mark('upsert')
    t.mark('watch')
    t.done()
    expect(lines).toEqual(['[timing] world:build-it isEmpty=12ms upsert=38ms watch=1ms total=51ms'])
  })

  it('writes nothing outside a test run, or without TERMPOLIS_TEST_TIMING, or when no step was marked', () => {
    const lines: string[] = []
    const write = (l: string): void => void lines.push(l)
    for (const env of [{ TERMPOLIS_TEST_TIMING: '1' }, { NODE_ENV: 'test' }, { NODE_ENV: 'production', TERMPOLIS_TEST_TIMING: '1' }, {}]) {
      const t = stepTimer('x', env, () => 0, write)
      t.mark('a')
      t.done()
    }
    stepTimer('x', ON, () => 0, write).done()
    expect(lines).toEqual([])
  })

  it('by default reads performance.now and writes with console.log', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const t = stepTimer('world:build-it', ON)
    t.mark('only')
    t.done()
    expect(log).toHaveBeenCalledTimes(1)
    expect(log.mock.calls[0][0]).toMatch(/^\[timing\] world:build-it only=\d+ms total=\d+ms$/)
  })
})
