import { describe, it, expect, vi } from 'vitest'
import { createStartupTimer } from '../../src/main/startupTiming'

describe('startupTiming: one app.log line that says where launch time went', () => {
  it('records each phase once, in ms since the process started, and logs one line when the first paint lands', () => {
    let up = 0.4
    const log = vi.fn()
    const t = createStartupTimer(() => up, log)
    t.mark('modules')
    up = 0.9
    t.mark('ready')
    t.mark('ready') // a second ready (macOS activate) is ignored
    up = 1.0
    t.mark('window')
    up = 1.75
    t.painted({ script: 300.4, paint: 512.6 })
    expect(t.marks()).toEqual({ modules: 400, ready: 900, window: 1000, painted: 1750, rendererScript: 300, rendererPaint: 513 })
    expect(log).toHaveBeenCalledTimes(1)
    expect(log.mock.calls[0][0]).toBe(
      '[startup] modules=400ms ready=900ms window=1000ms painted=1750ms (renderer: script=300ms paint=513ms after its navigation start)',
    )
  })

  it('logs once only: a reload of the window (Ctrl+R) paints again but says nothing more', () => {
    const log = vi.fn()
    const t = createStartupTimer(() => 1, log)
    t.painted({ script: 1, paint: 2 })
    t.painted({ script: 1, paint: 2 })
    t.mark('late')
    expect(log).toHaveBeenCalledTimes(1)
    expect(t.marks().late).toBeUndefined()
  })

  it('ignores a renderer report that is not two finite numbers, and still logs the main-side phases', () => {
    const log = vi.fn()
    const t = createStartupTimer(() => 2, log)
    t.mark('ready')
    t.painted({ script: 'x', paint: Number.NaN } as unknown as { script: number; paint: number })
    expect(log.mock.calls[0][0]).toBe('[startup] ready=2000ms painted=2000ms')
    t.painted(undefined)
    expect(log).toHaveBeenCalledTimes(1)
  })

  it('a log that throws never breaks the launch', () => {
    const t = createStartupTimer(() => 1, () => { throw new Error('disk full') })
    expect(() => t.painted({ script: 1, paint: 1 })).not.toThrow()
  })
})
