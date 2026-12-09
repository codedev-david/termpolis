import { describe, it, expect, vi } from 'vitest'
import { startLaunchNotice, NOTICE_AFTER_MS, HELD_AFTER_MS, MAX_SHOWN_MS, type LaunchNoticeDeps } from '../../src/main/launchNotice'

function harness(over: Partial<LaunchNoticeDeps> = {}) {
  let now = 1000
  const timers: { fn: () => void; at: number; id: number }[] = []
  let nextId = 1
  const setHeld = vi.fn()
  const show = vi.fn(() => true)
  const hide = vi.fn()
  const log = vi.fn()
  const deps: LaunchNoticeDeps = {
    platform: 'win32',
    lastHeld: () => false,
    setHeld,
    show,
    hide,
    now: () => now,
    setTimer: (fn, ms) => { const id = nextId++; timers.push({ fn, at: now + ms, id }); return id },
    clearTimer: (id) => { const i = timers.findIndex((t) => t.id === id); if (i >= 0) timers.splice(i, 1) },
    log,
    ...over,
  }
  const advance = (ms: number) => {
    const end = now + ms
    for (;;) {
      timers.sort((a, b) => a.at - b.at)
      const t = timers[0]
      if (!t || t.at > end) break
      timers.shift()
      now = t.at
      t.fn()
    }
    now = end
  }
  return { deps, advance, setHeld, show, hide, log, pending: () => timers.length }
}

describe('launchNotice (1.65.1): when the native launch splash covers a held launch', () => {
  it('a normal launch that paints quickly never shows the splash and is recorded as not held', () => {
    const h = harness()
    const n = startLaunchNotice(h.deps)
    h.advance(900)
    n.painted()
    h.advance(NOTICE_AFTER_MS * 2)
    expect(h.show).not.toHaveBeenCalled()
    expect(h.hide).not.toHaveBeenCalled()
    expect(n.shown).toBe(false)
    expect(n.up).toBe(false)
    expect(h.setHeld).toHaveBeenCalledWith(false)
    expect(h.pending()).toBe(0)
  })

  it('no paint for NOTICE_AFTER_MS: the splash shows, and goes the moment the page paints', () => {
    const h = harness()
    const n = startLaunchNotice(h.deps)
    h.advance(NOTICE_AFTER_MS - 1)
    expect(h.show).not.toHaveBeenCalled()
    h.advance(1)
    expect(n.shown).toBe(true)
    expect(n.up).toBe(true)
    expect(h.show).toHaveBeenCalledTimes(1)
    h.advance(30_000)
    expect(h.hide).not.toHaveBeenCalled()
    n.painted()
    expect(h.hide).toHaveBeenCalledTimes(1)
    expect(n.up).toBe(false)
    expect(n.shown).toBe(true)
    expect(h.setHeld).toHaveBeenCalledWith(true)
    expect(h.pending()).toBe(0)
    expect(h.log.mock.calls[0][0]).toContain('launch splash shown 4000ms')
    expect(h.log.mock.calls[1][0]).toContain('launch splash gone at the first paint 34000ms after the window')
  })

  it('after a held launch the splash shows at once', () => {
    const h = harness({ lastHeld: () => true })
    const n = startLaunchNotice(h.deps)
    h.advance(0)
    expect(n.up).toBe(true)
    h.advance(500)
    n.painted()
    expect(h.hide).toHaveBeenCalledTimes(1)
    // It painted fast this time: the next launch waits again.
    expect(h.setHeld).toHaveBeenCalledWith(false)
  })

  it('a paint at exactly HELD_AFTER_MS counts as held; just under does not', () => {
    const a = harness(); const na = startLaunchNotice(a.deps); a.advance(HELD_AFTER_MS); na.painted()
    expect(a.setHeld).toHaveBeenCalledWith(true)
    const b = harness(); const nb = startLaunchNotice(b.deps); b.advance(HELD_AFTER_MS - 1); nb.painted()
    expect(b.setHeld).toHaveBeenCalledWith(false)
  })

  it('the splash goes MAX_SHOWN_MS after it showed even with no paint, and a late paint is still recorded', () => {
    const h = harness({ lastHeld: () => true })
    const n = startLaunchNotice(h.deps)
    h.advance(MAX_SHOWN_MS - 1)
    expect(h.hide).not.toHaveBeenCalled()
    h.advance(1)
    expect(h.hide).toHaveBeenCalledTimes(1)
    expect(n.up).toBe(false)
    expect(h.log.mock.calls.at(-1)![0]).toContain('launch splash gone at its time limit')
    n.painted()
    expect(h.hide).toHaveBeenCalledTimes(1)
    expect(h.setHeld).toHaveBeenCalledWith(true)
  })

  it('the window going (or its page failing) takes it down and records nothing; a later paint is ignored', () => {
    const h = harness()
    const n = startLaunchNotice(h.deps)
    h.advance(NOTICE_AFTER_MS)
    n.closed()
    expect(h.hide).toHaveBeenCalledTimes(1)
    expect(h.log.mock.calls[1][0]).toContain('launch splash gone at a close')
    n.painted()
    n.closed()
    expect(h.hide).toHaveBeenCalledTimes(1)
    expect(h.setHeld).not.toHaveBeenCalled()
    expect(h.pending()).toBe(0)
  })

  it('closed before it showed: it never shows', () => {
    const h = harness()
    const n = startLaunchNotice(h.deps)
    n.closed()
    h.advance(NOTICE_AFTER_MS * 2)
    expect(h.show).not.toHaveBeenCalled()
    expect(h.hide).not.toHaveBeenCalled()
  })

  it('only one paint counts', () => {
    const h = harness()
    const n = startLaunchNotice(h.deps)
    h.advance(10_000)
    n.painted()
    h.advance(10)
    n.painted()
    expect(h.setHeld).toHaveBeenCalledTimes(1)
  })

  it('not on macOS or Linux: the hold it covers is a Windows one', () => {
    for (const platform of ['darwin', 'linux']) {
      const h = harness({ platform, lastHeld: () => true })
      const n = startLaunchNotice(h.deps)
      h.advance(MAX_SHOWN_MS)
      n.painted()
      expect(h.show).not.toHaveBeenCalled()
      expect(h.setHeld).not.toHaveBeenCalled()
      expect(n.shown).toBe(false)
      expect(n.up).toBe(false)
      expect(h.pending()).toBe(0)
      n.closed()
    }
  })

  it('a splash that could not show is logged, never counts as up, and is never taken down', () => {
    const h = harness({ show: vi.fn(() => false) })
    const n = startLaunchNotice(h.deps)
    h.advance(NOTICE_AFTER_MS)
    expect(n.shown).toBe(false)
    expect(n.up).toBe(false)
    expect(h.log.mock.calls[0][0]).toContain('launch splash could not show')
    expect(h.pending()).toBe(0)
    n.painted()
    expect(h.hide).not.toHaveBeenCalled()
    // Painted at NOTICE_AFTER_MS, under the held mark: recorded as not held.
    expect(h.setHeld).toHaveBeenCalledWith(false)
  })

  it('a failing flag read, flag write, show or hide never breaks the launch', () => {
    const h = harness({
      lastHeld: () => { throw new Error('EACCES') },
      setHeld: () => { throw new Error('EACCES') },
      show: () => { throw new Error('no module') },
    })
    const n = startLaunchNotice(h.deps)
    expect(() => h.advance(NOTICE_AFTER_MS)).not.toThrow()
    expect(n.shown).toBe(false)
    expect(() => n.painted()).not.toThrow()

    const k = harness({ hide: () => { throw new Error('window gone') } })
    const m = startLaunchNotice(k.deps)
    k.advance(NOTICE_AFTER_MS)
    expect(() => m.closed()).not.toThrow()
    expect(m.up).toBe(false)
  })

  it('a show timer that fires after the launch ended (a clear the host missed) shows nothing', () => {
    let due: (() => void) | null = null
    const h = harness({ setTimer: (fn) => { due = fn; return 1 }, clearTimer: () => { /* missed */ } })
    const n = startLaunchNotice(h.deps)
    n.closed()
    due!()
    expect(h.show).not.toHaveBeenCalled()
    expect(n.up).toBe(false)
  })
})
