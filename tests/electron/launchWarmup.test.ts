import { describe, it, expect, beforeEach } from 'vitest'
import {
  runLaunchWarmup, lastLaunchWarmup, _resetLaunchWarmupForTests,
  WARM_SETTLE_MS, WARM_QUIET_MS, WARM_MAX_WAIT_MS, type WarmStep,
} from '../../src/main/launchWarmup'
import { noteTyping, resetTypingQuiet } from '../../src/main/typingQuiet'

// OF-25: the launch warm-up (embedder, router seeds, re-reader) waits for the launch to settle and for a pause in typing.
// A fake clock: sleep advances it, and `keys` lists the times (ms from launch) a key was typed.
function harness(keys: number[] = [], launchedAt = 1_000) {
  let now = launchedAt
  const log: string[] = []
  const events: string[] = []
  const sinceTyping = (): number => {
    const t = now - launchedAt
    const past = keys.filter((k) => k <= t)
    return past.length ? t - Math.max(...past) : Number.POSITIVE_INFINITY
  }
  const step = (name: string, ms = 300, result: unknown = true): WarmStep => ({
    name,
    run: async () => {
      events.push(`${name} start ${now - launchedAt}`)
      now += ms
      events.push(`${name} end ${now - launchedAt}`)
      if (result instanceof Error) throw result
      return result
    },
  })
  const deps = {
    now: () => now,
    sleep: async (ms: number) => { now += ms },
    msSinceTyping: sinceTyping,
    log: (line: string) => { log.push(line) },
  }
  return { deps, step, events, log, launchedAt, at: () => now - launchedAt }
}

describe('runLaunchWarmup (OF-25)', () => {
  beforeEach(() => { _resetLaunchWarmupForTests(); resetTypingQuiet() })

  it('with no typing, starts nothing before the settle period, then runs the steps one at a time, in order', async () => {
    const h = harness()
    const r = await runLaunchWarmup([h.step('embedder'), h.step('router seeds'), h.step('re-reader')], h.launchedAt, h.deps)
    expect(h.events).toEqual([
      `embedder start ${WARM_SETTLE_MS}`, `embedder end ${WARM_SETTLE_MS + 300}`,
      `router seeds start ${WARM_SETTLE_MS + 300}`, `router seeds end ${WARM_SETTLE_MS + 600}`,
      `re-reader start ${WARM_SETTLE_MS + 600}`, `re-reader end ${WARM_SETTLE_MS + 900}`,
    ])
    expect(r).toEqual({
      doneMs: WARM_SETTLE_MS + 900,
      capped: false,
      steps: [
        { name: 'embedder', startMs: WARM_SETTLE_MS, ms: 300, ok: true },
        { name: 'router seeds', startMs: WARM_SETTLE_MS + 300, ms: 300, ok: true },
        { name: 're-reader', startMs: WARM_SETTLE_MS + 600, ms: 300, ok: true },
      ],
    })
    expect(lastLaunchWarmup()).toEqual(r)
    expect(h.log).toEqual([`[termpolis][memory] launch warm-up done ${WARM_SETTLE_MS + 900} ms after launch: `
      + `embedder ok at ${WARM_SETTLE_MS} ms, 300 ms; router seeds ok at ${WARM_SETTLE_MS + 300} ms, 300 ms; re-reader ok at ${WARM_SETTLE_MS + 600} ms, 300 ms`])
  })

  it('typing at the end of the settle period holds the first step until the quiet period after the last key', async () => {
    // A burst of keys every 30 ms from 9.0 s to 10.5 s after launch.
    const keys = Array.from({ length: 51 }, (_, i) => 9_000 + i * 30)
    const h = harness(keys)
    const r = await runLaunchWarmup([h.step('embedder')], h.launchedAt, h.deps)
    expect(r.steps[0].startMs).toBe(10_500 + WARM_QUIET_MS)
    expect(r.capped).toBe(false)
  })

  it('typing that resumes between steps holds back the steps not yet started', async () => {
    // The first step runs 10.0-10.3 s; keys at 10.2 and 10.4 s keep the second waiting until 2 s after the last.
    const h = harness([10_200, 10_400])
    const r = await runLaunchWarmup([h.step('embedder'), h.step('router seeds')], h.launchedAt, h.deps)
    expect(r.steps.map((s) => s.startMs)).toEqual([WARM_SETTLE_MS, 10_400 + WARM_QUIET_MS])
  })

  it('typing that never pauses does not keep the models cold for good: the steps go ahead at the cap', async () => {
    const keys = Array.from({ length: 4_000 }, (_, i) => i * 25) // a key every 25 ms for 100 s
    const h = harness(keys)
    const r = await runLaunchWarmup([h.step('embedder'), h.step('router seeds')], h.launchedAt, h.deps)
    expect(r.steps.map((s) => s.startMs)).toEqual([WARM_MAX_WAIT_MS, WARM_MAX_WAIT_MS + 300])
    expect(r.capped).toBe(true)
    expect(h.log[0]).toContain('(went ahead at the cap)')
  })

  it('a step that fails or throws is recorded and the next one still runs; the warm-up itself never rejects', async () => {
    const h = harness()
    const r = await runLaunchWarmup([h.step('embedder', 100, false), h.step('router seeds', 100, new Error('host gone')), h.step('re-reader', 100)], h.launchedAt, h.deps)
    expect(r.steps.map((s) => [s.name, s.ok])).toEqual([['embedder', false], ['router seeds', false], ['re-reader', true]])
    expect(h.log[0]).toContain('embedder FAILED')
    expect(h.log[0]).toContain('router seeds FAILED')
  })

  it('a log that throws does not fail the warm-up', async () => {
    const h = harness()
    const r = await runLaunchWarmup([h.step('embedder')], h.launchedAt, { ...h.deps, log: () => { throw new Error('log closed') } })
    expect(r.steps[0].ok).toBe(true)
  })

  it('by default reads the keystrokes typingQuiet records (every terminal write notes one)', async () => {
    let now = 50_000
    const launchedAt = now - WARM_SETTLE_MS // the settle period is already over
    noteTyping(now - 500) // a key half a second ago
    const starts: number[] = []
    await runLaunchWarmup([{ name: 'embedder', run: async () => { starts.push(now) } }], launchedAt, {
      now: () => now,
      sleep: async (ms) => { now += ms },
    })
    expect(starts).toEqual([50_000 - 500 + WARM_QUIET_MS])
  })

  it('by default waits on real timers (unref\'d, so a pending warm-up never keeps the app alive)', async () => {
    const launchedAt = Date.now()
    const r = await runLaunchWarmup([{ name: 'embedder', run: async () => true }], launchedAt, { settleMs: 30, quietMs: 0 })
    // Node may fire a timer up to 1 ms before its delay (millisecond rounding), never earlier.
    expect(r.steps[0].startMs).toBeGreaterThanOrEqual(29)
    expect(r.capped).toBe(false)
  })

  it('the constants: no step inside the first 10 s, nor within 2 s of a key, and never later than 60 s', () => {
    expect([WARM_SETTLE_MS, WARM_QUIET_MS, WARM_MAX_WAIT_MS]).toEqual([10_000, 2_000, 60_000])
  })
})
