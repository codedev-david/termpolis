// OF25 (DSN, 12-12): the emoji fallback font is loaded once, in an idle moment after the first mount, so the first notice
// that carries an emoji does not load "Segoe UI Emoji" inside the layout that adds it while the user types.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  prewarmEmojiFont, scheduleEmojiPrewarm, emojiPrewarmDone, resetEmojiPrewarm,
  PREWARM_GLYPHS, PREWARM_FALLBACK_MS, PREWARM_IDLE_TIMEOUT_MS,
} from '../../src/renderer/src/lib/emojiPrewarm'

type Read = { connected: boolean; text: string | null; holderHidden: string | null }
const reads: Read[] = []
const realWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')

function watchLayoutReads(mode: 'zero' | 'throw' = 'zero'): void {
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get(this: HTMLElement) {
      reads.push({ connected: this.isConnected, text: this.textContent, holderHidden: this.getAttribute('aria-hidden') })
      if (mode === 'throw') throw new Error('no layout')
      return 0
    },
  })
}

beforeEach(() => {
  resetEmojiPrewarm()
  reads.length = 0
  document.body.innerHTML = ''
})
afterEach(() => {
  vi.useRealTimers()
  if (realWidth) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', realWidth)
  else delete (HTMLElement.prototype as unknown as Record<string, unknown>).offsetWidth
})

describe('prewarmEmojiFont', () => {
  it('shapes the glyphs while attached and aria-hidden, in the body font and the terminal font, then removes them', () => {
    watchLayoutReads()
    expect(prewarmEmojiFont()).toBe(true)
    expect(reads).toHaveLength(1)
    expect(reads[0]).toEqual({ connected: true, text: PREWARM_GLYPHS + PREWARM_GLYPHS, holderHidden: 'true' })
    expect(PREWARM_GLYPHS).toContain('🧭') // the code-graph banner's glyph
    expect(document.body.children).toHaveLength(0)
    expect(emojiPrewarmDone()).toBe(true)
  })

  it('puts the second copy in the terminal default font', () => {
    let seen = ''
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get(this: HTMLElement) {
        seen = Array.from(this.querySelectorAll('span')).map((s) => s.style.fontFamily).join('|')
        return 0
      },
    })
    prewarmEmojiFont()
    expect(seen).toMatch(/^\|.*Consolas/)
  })

  it('runs once per page', () => {
    watchLayoutReads()
    expect(prewarmEmojiFont()).toBe(true)
    expect(prewarmEmojiFont()).toBe(false)
    expect(reads).toHaveLength(1)
  })

  it('does nothing, and does not throw, when there is no document', () => {
    expect(prewarmEmojiFont({} as Document)).toBe(false)
    expect(emojiPrewarmDone()).toBe(false)
  })

  it('cleans up, and does not throw, when layout throws', () => {
    watchLayoutReads('throw')
    expect(() => prewarmEmojiFont()).not.toThrow()
    expect(reads).toHaveLength(1)
    expect(document.body.children).toHaveLength(0)
  })
})

describe('scheduleEmojiPrewarm', () => {
  it('waits for the idle callback (with a timeout) and then runs once', () => {
    watchLayoutReads()
    const cbs: Array<() => void> = []
    const ric = vi.fn((cb: () => void, _opts?: { timeout: number }) => { cbs.push(cb); return 7 })
    const win = { document, requestIdleCallback: ric, cancelIdleCallback: vi.fn() } as unknown as Window
    scheduleEmojiPrewarm(win)
    expect(ric).toHaveBeenCalledTimes(1)
    expect(ric.mock.calls[0][1]).toEqual({ timeout: PREWARM_IDLE_TIMEOUT_MS })
    expect(reads).toHaveLength(0) // nothing at mount: first paint is not delayed
    cbs[0]()
    expect(reads).toHaveLength(1)
    expect(emojiPrewarmDone()).toBe(true)
  })

  it('cancels the idle callback when the app unmounts first', () => {
    const cic = vi.fn()
    const win = { document, requestIdleCallback: vi.fn(() => 7), cancelIdleCallback: cic } as unknown as Window
    scheduleEmojiPrewarm(win)()
    expect(cic).toHaveBeenCalledWith(7)
  })

  it('falls back to a timer without requestIdleCallback', () => {
    vi.useFakeTimers()
    watchLayoutReads()
    scheduleEmojiPrewarm({ document } as unknown as Window)
    vi.advanceTimersByTime(PREWARM_FALLBACK_MS - 1)
    expect(reads).toHaveLength(0)
    vi.advanceTimersByTime(1)
    expect(reads).toHaveLength(1)
  })

  it('does not run when the timer is cancelled first', () => {
    vi.useFakeTimers()
    watchLayoutReads()
    const cancel = scheduleEmojiPrewarm({ document } as unknown as Window)
    cancel()
    vi.advanceTimersByTime(PREWARM_FALLBACK_MS * 4)
    expect(reads).toHaveLength(0)
    expect(emojiPrewarmDone()).toBe(false)
  })

  it('does not throw with no window, and schedules nothing once it has run', () => {
    expect(() => scheduleEmojiPrewarm(null as unknown as Window)()).not.toThrow()
    watchLayoutReads()
    prewarmEmojiFont()
    const ric = vi.fn(() => 1)
    scheduleEmojiPrewarm({ document, requestIdleCallback: ric } as unknown as Window)
    expect(ric).not.toHaveBeenCalled()
  })
})
