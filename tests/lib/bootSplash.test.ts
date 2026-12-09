// The 1.64.7 launch splash: "Termpolis" over "City of Terminals" from the first frame until the app has
// its session, with a line that says why when the launch was held by the computer's security software.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  showBootSplash, bootSplash, SPLASH_ID, HELD_MS, MIN_SHOWN_MS, HELD_MIN_SHOWN_MS, NOTE_AFTER_MS, HARD_CAP_MS, FADE_MS, NOTE_TEXT,
  LOADING_AFTER_MS, LOADING_TEXT, PREPAINT_CAP_MS, PULSE_MS, nativeSplashUp,
  type SplashClock,
} from '../../src/renderer/src/lib/bootSplash'

/** A hand-driven clock: `advance` runs every timer that falls due, in time order. */
function fakeClock() {
  let t = 1000
  let seq = 0
  const timers = new Map<number, { at: number; fn: () => void }>()
  const clock: SplashClock & { advance(ms: number): void; pending(): number } = {
    now: () => t,
    setTimeout: (fn, ms) => { const id = ++seq; timers.set(id, { at: t + ms, fn }); return id },
    clearTimeout: (h) => { timers.delete(h as number) },
    advance(ms) {
      const end = t + ms
      for (;;) {
        const due = [...timers.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
        if (!due) break
        timers.delete(due[0])
        t = due[1].at
        due[1].fn()
      }
      t = end
    },
    pending: () => timers.size,
  }
  return clock
}

/** A clock whose frames are drawn by hand: `draw` runs what waited for the first frame. */
function framedClock(startAt = 1000) {
  const clock = fakeClock()
  clock.advance(startAt - 1000)
  const waiting: Array<() => void> = []
  return Object.assign(clock, {
    afterFirstFrame: (fn: () => void) => { waiting.push(fn) },
    draw: () => { for (const fn of waiting.splice(0)) fn() },
  })
}

const el = () => document.getElementById(SPLASH_ID)
const noted = () => el()?.classList.contains('bs-noted') ?? false
const opacity = () => el()?.style.opacity ?? null
const loadingOn = () => el()?.classList.contains('bs-loading-on') ?? false

beforeEach(() => { bootSplash()?.dismiss() })
afterEach(() => { bootSplash()?.dismiss(); document.head.innerHTML = ''; document.body.innerHTML = '' })

describe('showBootSplash', () => {
  it('puts the lettering up over the window, with no Lumopolis', () => {
    showBootSplash(200, document, fakeClock())
    const root = el()!
    expect(root).not.toBeNull()
    expect(root.getAttribute('aria-hidden')).toBe('true')
    const imgs = [...root.querySelectorAll('img')]
    expect(imgs).toHaveLength(2)
    expect(imgs[0].getAttribute('srcset')).toMatch(/termpolis-mark@1x\.png 1x, .*termpolis-mark@2x\.png 2x/)
    expect(imgs[1].getAttribute('srcset')).toMatch(/termpolis-tag@1x\.png 1x, .*termpolis-tag@2x\.png 2x/)
    expect(imgs.every((i) => i.alt === '' && i.draggable === false)).toBe(true)
    expect(root.querySelector('.bs-rule')).not.toBeNull()
    expect(root.querySelector('.bs-loading')!.textContent).toBe(LOADING_TEXT)
    expect(root.querySelector('.bs-note')!.textContent).toBe(NOTE_TEXT)
    expect(root.textContent).toBe(LOADING_TEXT + NOTE_TEXT)
    expect(root.innerHTML.toLowerCase()).not.toContain('lumopolis')
    const css = document.head.querySelector('style')!.textContent!
    // A click lands on the splash (which then goes), not on a button it hides.
    expect(css).not.toMatch(/#boot-splash\{[^}]*pointer-events:none/)
    expect(css).toContain('prefers-reduced-motion')
  })

  it('a fast launch: no line, and the splash fades once the app is ready and it has been up long enough', () => {
    const clock = fakeClock()
    const s = showBootSplash(300, document, clock)
    expect(s.held).toBe(false)
    expect(noted()).toBe(false)
    clock.advance(100)
    s.ready()
    clock.advance(MIN_SHOWN_MS - 100 - 1)
    expect(opacity()).toBe('')
    clock.advance(1)
    expect(opacity()).toBe('0')
    expect(el()).not.toBeNull()
    clock.advance(FADE_MS)
    expect(el()).toBeNull()
    expect(document.head.querySelector('style')).toBeNull()
    expect(bootSplash()).toBeNull()
    expect(clock.pending()).toBe(0)
  })

  it('an app ready later than the minimum fades at once', () => {
    const clock = fakeClock()
    const s = showBootSplash(300, document, clock)
    clock.advance(MIN_SHOWN_MS + 500)
    s.ready()
    clock.advance(0)
    expect(opacity()).toBe('0')
  })

  it('a held launch: the line shows from the first frame and the splash stays long enough to read it', () => {
    const clock = fakeClock()
    const s = showBootSplash(HELD_MS, document, clock)
    expect(s.held).toBe(true)
    expect(noted()).toBe(true)
    s.ready()
    clock.advance(HELD_MIN_SHOWN_MS - 1)
    expect(opacity()).toBe('')
    clock.advance(1)
    expect(opacity()).toBe('0')
  })

  it('a launch just under the held mark is not held', () => {
    expect(showBootSplash(HELD_MS - 1, document, fakeClock()).held).toBe(false)
  })

  it('an unknown start time is not taken for a held launch', () => {
    expect(showBootSplash(Number.NaN, document, fakeClock()).held).toBe(false)
  })

  it('an app still not ready a few seconds on shows the line anyway', () => {
    const clock = fakeClock()
    showBootSplash(300, document, clock)
    clock.advance(NOTE_AFTER_MS - 1)
    expect(noted()).toBe(false)
    clock.advance(1)
    expect(noted()).toBe(true)
  })

  it('1.65.0: after the name card, "Termpolis loading…" shows until the app is ready, and goes with the splash', () => {
    const clock = fakeClock()
    const s = showBootSplash(300, document, clock)
    // In the layout from the first frame, so the card never moves; only its class shows it.
    expect(el()!.querySelector('.bs-loading')).not.toBeNull()
    expect(loadingOn()).toBe(false)
    clock.advance(LOADING_AFTER_MS - 1)
    expect(loadingOn()).toBe(false)
    clock.advance(1)
    expect(loadingOn()).toBe(true)
    // Stays through the wait, past the "taking longer" line.
    clock.advance(NOTE_AFTER_MS)
    expect(loadingOn()).toBe(true)
    expect(noted()).toBe(true)
    s.ready()
    expect(loadingOn()).toBe(true)
    clock.advance(0)
    expect(opacity()).toBe('0')
    clock.advance(FADE_MS)
    expect(el()).toBeNull()
    expect(clock.pending()).toBe(0)
  })

  it('an app ready before the name card has played never shows the loading line', () => {
    const clock = fakeClock()
    const s = showBootSplash(300, document, clock)
    clock.advance(LOADING_AFTER_MS - 200)
    s.ready()
    clock.advance(200)
    expect(loadingOn()).toBe(false)
    clock.advance(MIN_SHOWN_MS)
    expect(el()).toBeNull()
  })

  it('a held launch shows the loading line too, under the note', () => {
    const clock = fakeClock()
    showBootSplash(HELD_MS, document, clock)
    expect(noted()).toBe(true)
    expect(loadingOn()).toBe(false)
    clock.advance(LOADING_AFTER_MS)
    expect(loadingOn()).toBe(true)
  })

  it('the loading line is in the stylesheet, faded in, still under reduced motion', () => {
    showBootSplash(300, document, fakeClock())
    const css = document.head.querySelector('style')!.textContent!
    expect(css).toMatch(/\.bs-loading-on \.bs-loading\{opacity:\.85/)
    expect(css).toMatch(/\.bs-loading\{[^}]*opacity:0/)
  })

  it('an app that is never ready: the backstop takes the splash away', () => {
    const clock = fakeClock()
    showBootSplash(300, document, clock)
    clock.advance(HARD_CAP_MS - 1)
    expect(opacity()).toBe('')
    clock.advance(1 + FADE_MS)
    expect(el()).toBeNull()
  })

  it('a ready after the backstop already started the fade changes nothing', () => {
    const clock = fakeClock()
    const s = showBootSplash(300, document, clock)
    clock.advance(HARD_CAP_MS)
    expect(opacity()).toBe('0')
    s.ready()
    clock.advance(FADE_MS)
    expect(el()).toBeNull()
    expect(clock.pending()).toBe(0)
  })

  it('a second ready is ignored, and a ready after the splash went does nothing', () => {
    const clock = fakeClock()
    const s = showBootSplash(300, document, clock)
    s.ready()
    s.ready()
    expect(clock.pending()).toBe(4) // the line, the loading line, the backstop, one fade
    s.dismiss()
    expect(clock.pending()).toBe(0)
    s.ready()
    expect(clock.pending()).toBe(0)
  })

  it('any key or click ends it at once, and stops listening', () => {
    for (const type of ['keydown', 'click']) {
      const clock = fakeClock()
      showBootSplash(300, document, clock)
      const ev = new Event(type, { cancelable: true, bubbles: true })
      el()!.dispatchEvent(ev)
      expect(ev.defaultPrevented).toBe(false)
      expect(el()).toBeNull()
      expect(clock.pending()).toBe(0)
      // A splash shown later is not ended by the listener of the one before.
      const next = showBootSplash(300, document, fakeClock())
      expect(bootSplash()).toBe(next)
      next.dismiss()
    }
  })

  it('dismiss takes it away with no fade, and twice is harmless', () => {
    const clock = fakeClock()
    const s = showBootSplash(300, document, clock)
    s.dismiss()
    s.dismiss()
    expect(el()).toBeNull()
    expect(bootSplash()).toBeNull()
  })

  it('shown twice: the splash already up is returned and nothing is added', () => {
    const clock = fakeClock()
    const a = showBootSplash(300, document, clock)
    const b = showBootSplash(HELD_MS, document, clock)
    expect(b).toBe(a)
    expect(document.querySelectorAll(`#${SPLASH_ID}`)).toHaveLength(1)
    expect(document.head.querySelectorAll('style')).toHaveLength(1)
  })

  describe('1.65.1: timed from the first frame it is drawn in', () => {
    it("David's 1.64.8 launch: ready long before the first frame, and the splash is still seen for the full time", () => {
      // Script at 66.7 s, session ready soon after, first frame at 85.6 s: the splash used to be gone by then.
      const clock = framedClock(66_700)
      const s = showBootSplash(66_700, document, clock)
      clock.advance(500)
      s.ready()
      clock.advance(18_400)
      expect(el()).not.toBeNull()
      expect(opacity()).toBe('')
      clock.draw()
      expect(noted()).toBe(true)
      clock.advance(HELD_MIN_SHOWN_MS - 1)
      expect(opacity()).toBe('')
      clock.advance(1)
      expect(opacity()).toBe('0')
      clock.advance(FADE_MS)
      expect(el()).toBeNull()
      expect(clock.pending()).toBe(0)
    })

    it('nothing is timed before the first frame: no line, no loading line, no backstop', () => {
      const clock = framedClock()
      showBootSplash(300, document, clock)
      clock.advance(HARD_CAP_MS + NOTE_AFTER_MS)
      expect(noted()).toBe(false)
      expect(loadingOn()).toBe(false)
      expect(opacity()).toBe('')
      expect(clock.pending()).toBe(1) // only the cap for a frame that never comes
    })

    it('times count from the frame: the line, the loading line and the backstop', () => {
      const clock = framedClock()
      showBootSplash(300, document, clock)
      clock.advance(3000)
      clock.draw()
      clock.advance(LOADING_AFTER_MS - 1)
      expect(loadingOn()).toBe(false)
      clock.advance(1)
      expect(loadingOn()).toBe(true)
      clock.advance(NOTE_AFTER_MS - LOADING_AFTER_MS - 1)
      expect(noted()).toBe(false)
      clock.advance(1)
      expect(noted()).toBe(true)
      clock.advance(HARD_CAP_MS - NOTE_AFTER_MS - 1)
      expect(opacity()).toBe('')
      clock.advance(1)
      expect(opacity()).toBe('0')
    })

    it('a script on time whose first frame comes HELD_MS or more after navigation counts as held', () => {
      const clock = framedClock(500)
      const s = showBootSplash(500, document, clock)
      expect(s.held).toBe(false)
      clock.advance(HELD_MS - 500)
      clock.draw()
      expect(s.held).toBe(true)
      expect(noted()).toBe(true)
      s.ready()
      clock.advance(HELD_MIN_SHOWN_MS - 1)
      expect(opacity()).toBe('')
      clock.advance(1)
      expect(opacity()).toBe('0')
    })

    it('a first frame just under the held mark is not held', () => {
      const clock = framedClock(500)
      const s = showBootSplash(500, document, clock)
      clock.advance(HELD_MS - 501)
      clock.draw()
      expect(s.held).toBe(false)
      expect(noted()).toBe(false)
    })

    it('a ready after the frame fades once the splash has been up long enough from that frame', () => {
      const clock = framedClock()
      const s = showBootSplash(300, document, clock)
      clock.advance(5000)
      clock.draw()
      clock.advance(200)
      s.ready()
      clock.advance(MIN_SHOWN_MS - 201)
      expect(opacity()).toBe('')
      clock.advance(1)
      expect(opacity()).toBe('0')
    })

    it('a first frame that never comes: the splash is taken down so it never covers the app later', () => {
      const clock = framedClock()
      showBootSplash(300, document, clock)
      clock.advance(PREPAINT_CAP_MS - 1)
      expect(el()).not.toBeNull()
      clock.advance(1)
      expect(el()).toBeNull()
      expect(bootSplash()).toBeNull()
      expect(clock.pending()).toBe(0)
      // The frame that finally comes finds nothing to time.
      clock.draw()
      expect(clock.pending()).toBe(0)
    })

    it('a key before the first frame ends it, and the frame after starts nothing', () => {
      const clock = framedClock()
      showBootSplash(300, document, clock)
      el()!.dispatchEvent(new Event('keydown', { bubbles: true }))
      expect(el()).toBeNull()
      expect(clock.pending()).toBe(0)
      clock.draw()
      expect(clock.pending()).toBe(0)
    })

    it('a second frame changes nothing', () => {
      const clock = framedClock()
      showBootSplash(300, document, clock)
      clock.draw()
      const n = clock.pending()
      clock.afterFirstFrame(() => undefined)
      clock.draw()
      expect(clock.pending()).toBe(n)
    })

    it('the real clock waits two animation frames', () => {
      const frames: FrameRequestCallback[] = []
      const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { frames.push(cb); return frames.length })
      try {
        showBootSplash(300)
        expect(noted()).toBe(false)
        expect(frames).toHaveLength(1)
        frames.shift()!(0)
        expect(frames).toHaveLength(1)
        frames.shift()!(16)
        // Drawn: the timers now run on the real clock (the backstop is pending, the line is not shown yet).
        expect(el()).not.toBeNull()
      } finally {
        raf.mockRestore()
      }
    })

    it('with no animation frames at all, the real clock counts it drawn on the next turn', async () => {
      vi.useFakeTimers()
      const saved = window.requestAnimationFrame
      // @ts-expect-error simulating a window with no animation frames
      window.requestAnimationFrame = undefined
      try {
        showBootSplash(HELD_MS)
        expect(noted()).toBe(false)
        vi.advanceTimersByTime(0)
        expect(noted()).toBe(true)
      } finally {
        window.requestAnimationFrame = saved
        vi.useRealTimers()
      }
    })
  })

  it('uses the real clock by default', async () => {
    const s = showBootSplash(300)
    expect(el()).not.toBeNull()
    s.dismiss()
    expect(el()).toBeNull()
  })

  it('a document with no window still gets the splash, and it still goes', () => {
    const doc = document.implementation.createHTMLDocument('x')
    const clock = fakeClock()
    const s = showBootSplash(300, doc, clock)
    expect(doc.getElementById(SPLASH_ID)).not.toBeNull()
    s.dismiss()
    expect(doc.getElementById(SPLASH_ID)).toBeNull()
  })
})

describe('1.65.1: settled under the native splash', () => {
  const settledClock = (wall: number) => Object.assign(framedClock(), { wallNow: () => wall })
  const has = (c: string) => el()?.classList.contains(c) ?? false

  it('starts with no intro: the loading line and the note on, held, before any frame', () => {
    const clock = settledClock(10_000)
    const s = showBootSplash(300, document, clock, { pulseStartedAt: 9_000 })
    expect(has('bs-settled')).toBe(true)
    expect(noted()).toBe(true)
    expect(loadingOn()).toBe(true)
    expect(has('bs-pulsing')).toBe(false)
    expect(s.held).toBe(true)
    const css = document.head.querySelector('style')!.textContent!
    expect(css).toContain('.bs-settled .bs-mark')
    expect(css).toContain(`.bs-settled.bs-pulsing .bs-loading{animation:bs-pulse ${PULSE_MS}ms var(--bs-pulse-delay,0ms)`)
  })

  it("its pulse picks up at the native one's phase at the first frame", () => {
    const clock = settledClock(10_000 + 2 * PULSE_MS + 700)
    showBootSplash(300, document, clock, { pulseStartedAt: 10_000 })
    clock.draw()
    expect(has('bs-pulsing')).toBe(true)
    expect(el()!.style.getPropertyValue('--bs-pulse-delay')).toBe('-700ms')
  })

  it('a native start a little in the future (clock skew) still gives a phase inside one period', () => {
    const clock = settledClock(10_000)
    showBootSplash(300, document, clock, { pulseStartedAt: 10_300 })
    clock.draw()
    expect(el()!.style.getPropertyValue('--bs-pulse-delay')).toBe(`-${PULSE_MS - 300}ms`)
  })

  it('without a wall clock it reads Date.now', () => {
    const clock = framedClock()
    showBootSplash(300, document, clock, { pulseStartedAt: Date.now() - 100 })
    clock.draw()
    const d = Number(el()!.style.getPropertyValue('--bs-pulse-delay').replace('ms', ''))
    expect(d).toBeLessThanOrEqual(-100)
    expect(d).toBeGreaterThan(-PULSE_MS)
  })

  it('needs no time of its own: a ready fades it at the first frame', () => {
    const clock = settledClock(0)
    const s = showBootSplash(300, document, clock, { pulseStartedAt: 0 })
    s.ready()
    clock.advance(5000)
    expect(opacity()).toBe('')
    clock.draw()
    clock.advance(0)
    expect(opacity()).toBe('0')
    clock.advance(FADE_MS)
    expect(el()).toBeNull()
  })

  it('on the real clock, the phase is read from Date.now at the first frame', () => {
    const frames: FrameRequestCallback[] = []
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { frames.push(cb); return frames.length })
    try {
      showBootSplash(300, document, undefined, { pulseStartedAt: Date.now() - 250 })
      frames.shift()!(0)
      frames.shift()!(16)
      const d = Number(el()!.style.getPropertyValue('--bs-pulse-delay').replace('ms', ''))
      expect(d).toBeLessThanOrEqual(-250)
      expect(d).toBeGreaterThan(-PULSE_MS)
    } finally {
      raf.mockRestore()
    }
  })

  it('a ready after the frame fades it at once', () => {
    const clock = settledClock(0)
    const s = showBootSplash(300, document, clock, { pulseStartedAt: 0 })
    clock.draw()
    clock.advance(10)
    s.ready()
    clock.advance(0)
    expect(opacity()).toBe('0')
  })

  it('with no native splash it is the usual splash', () => {
    showBootSplash(300, document, framedClock(), null)
    expect(has('bs-settled')).toBe(false)
    expect(loadingOn()).toBe(false)
  })
})

describe('nativeSplashUp', () => {
  const win = (bridge: unknown) => ({ termpolisLaunch: bridge }) as unknown as Window

  it("reads main's answer through the preload bridge", () => {
    expect(nativeSplashUp(win({ nativeSplash: () => ({ pulseStartedAt: 123 }) }))).toEqual({ pulseStartedAt: 123 })
  })

  it('null when there is no bridge, no splash, a bad answer, or the bridge throws', () => {
    expect(nativeSplashUp(win(undefined))).toBeNull()
    expect(nativeSplashUp(win({}))).toBeNull()
    expect(nativeSplashUp(win({ nativeSplash: () => null }))).toBeNull()
    expect(nativeSplashUp(win({ nativeSplash: () => ({ pulseStartedAt: 'x' }) }))).toBeNull()
    expect(nativeSplashUp(win({ nativeSplash: () => ({ pulseStartedAt: Infinity }) }))).toBeNull()
    expect(nativeSplashUp(win({ nativeSplash: () => { throw new Error('no ipc') } }))).toBeNull()
  })

  it("uses the page's own window by default", () => {
    expect(nativeSplashUp()).toBeNull()
  })
})
