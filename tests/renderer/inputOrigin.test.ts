// FLAKES R3 (FR3-3): a pane's data is a person's input by where it came from, never by its bytes. src/renderer/src/lib/
// inputOrigin.ts says yes while the event being handled is a real keyboard, input, paste, composition or drop event in
// the pane, while the pane replays one (`during`), and, after an IME commits, until a timer started after xterm's own
// has run. These tests drive it with the browser's own `window.event` (jsdom sets it during a dispatch, as Chromium
// does), so a negative control beside each case shows the same check saying no.

import { describe, it, expect, afterEach, vi } from 'vitest'
import { watchInputOrigin, trustScriptEventsForTests, type InputOrigin } from '../../src/renderer/src/lib/inputOrigin'

const made: InputOrigin[] = []
afterEach(() => {
  for (const o of made.splice(0)) o.dispose()
  trustScriptEventsForTests(false)
  document.body.innerHTML = ''
  vi.useRealTimers()
})

const pane = (): { host: HTMLElement; textarea: HTMLTextAreaElement } => {
  const host = document.createElement('div')
  const textarea = document.createElement('textarea')
  host.appendChild(textarea)
  document.body.appendChild(host)
  return { host, textarea }
}

/** What `active()` says from inside a listener on `target` for an event of `type`. */
const askDuring = (origin: InputOrigin, target: EventTarget, event: Event): boolean => {
  let seen: boolean | null = null
  const listen = (): void => { seen = origin.active() }
  target.addEventListener(event.type, listen)
  target.dispatchEvent(event)
  target.removeEventListener(event.type, listen)
  if (seen === null) throw new Error('the listener never ran')
  return seen
}

describe('watchInputOrigin', () => {
  it('says yes while a trusted key, input, paste, composition or drop event in the pane is handled, and no outside one', () => {
    const { host, textarea } = pane()
    // An IME commit's later turns run at once here, so only the event itself is asked about.
    const origin = watchInputOrigin(host, { trusted: () => true, later: (fn) => { fn() } })
    made.push(origin)
    for (const type of ['keydown', 'keypress', 'beforeinput', 'input', 'paste', 'compositionend', 'drop']) {
      expect(askDuring(origin, textarea, new Event(type, { bubbles: true })), type).toBe(true)
    }
    expect(origin.active()).toBe(false) // no event being handled: an answer parsed from the program's output
  })

  it('says no for focus, mouse, wheel and other events, though they are trusted and in the pane', () => {
    const { host, textarea } = pane()
    const origin = watchInputOrigin(host, { trusted: () => true })
    made.push(origin)
    for (const type of ['focus', 'focusin', 'blur', 'focusout', 'mousedown', 'mouseup', 'mousemove', 'wheel', 'keyup', 'compositionstart', 'click']) {
      expect(askDuring(origin, textarea, new Event(type, { bubbles: true })), type).toBe(false)
    }
  })

  it("says no for a person's event that a script made, or one in another pane", () => {
    const { host, textarea } = pane()
    const other = pane()
    const origin = watchInputOrigin(host) // the browser's own trust: jsdom's events are a script's
    made.push(origin)
    expect(askDuring(origin, textarea, new Event('keydown', { bubbles: true }))).toBe(false)
    const trusting = watchInputOrigin(host, { trusted: () => true })
    made.push(trusting)
    expect(askDuring(trusting, other.textarea, new Event('keydown', { bubbles: true }))).toBe(false) // another pane's key
    expect(askDuring(trusting, window, new Event('keydown'))).toBe(false) // not a node
    expect(askDuring(trusting, textarea, new Event('keydown', { bubbles: true }))).toBe(true) // control
  })

  it("takes the page's own events as trusted only while a test says so", () => {
    const { host, textarea } = pane()
    const origin = watchInputOrigin(host)
    made.push(origin)
    trustScriptEventsForTests(true)
    expect(askDuring(origin, textarea, new Event('paste', { bubbles: true }))).toBe(true)
    trustScriptEventsForTests(false)
    expect(askDuring(origin, textarea, new Event('paste', { bubbles: true }))).toBe(false)
  })

  it("reads the browser's current event by default", () => {
    const { host } = pane()
    const seen: Event[] = []
    const origin = watchInputOrigin(host, { trusted: (e) => { seen.push(e); return true }, currentEvent: undefined })
    made.push(origin)
    const e = new Event('keydown', { bubbles: true })
    host.addEventListener('keydown', () => { origin.active() })
    host.dispatchEvent(e)
    expect(seen).toContain(e)
  })

  it("`during` makes what runs in it a person's, and ends when it returns or throws", () => {
    const { host } = pane()
    const origin = watchInputOrigin(host)
    made.push(origin)
    expect(origin.during(() => origin.active())).toBe(true)
    expect(origin.active()).toBe(false)
    expect(() => origin.during(() => { throw new Error('paste failed') })).toThrow('paste failed')
    expect(origin.active()).toBe(false)
    expect(origin.during(() => origin.during(() => 7))).toBe(7)
    expect(origin.active()).toBe(false)
  })

  it("keeps an IME's committed text a person's until a timer started after xterm's has run, then not", () => {
    vi.useFakeTimers()
    const { host, textarea } = pane()
    const origin = watchInputOrigin(host, { trusted: () => true })
    made.push(origin)
    const at: boolean[] = []
    // xterm's own handler on its textarea commits the text in a 0 ms timer it starts while handling the event.
    textarea.addEventListener('compositionend', () => { setTimeout(() => { at.push(origin.active()) }, 0) })
    textarea.dispatchEvent(new Event('compositionend', { bubbles: true }))
    expect(origin.active()).toBe(true) // the event's turn is over, its text is still to come
    vi.runOnlyPendingTimers()
    expect(at).toEqual([true]) // xterm's commit: a person's
    vi.runOnlyPendingTimers()
    expect(origin.active()).toBe(false) // nothing later is
  })

  it('does the same for a key the IME holds (keyCode 229), and nothing for an ordinary key', () => {
    const { host, textarea } = pane()
    const later: Array<() => void> = []
    const origin = watchInputOrigin(host, { trusted: () => true, later: (fn) => { later.push(fn) } })
    made.push(origin)
    textarea.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, keyCode: 65 }))
    expect(later).toHaveLength(0)
    expect(origin.active()).toBe(false)
    textarea.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, keyCode: 229 }))
    expect(origin.active()).toBe(true)
    later.shift()?.()
    expect(origin.active()).toBe(true) // one hop: xterm's timer
    later.shift()?.()
    expect(origin.active()).toBe(false)
  })

  it("an IME event a script made, or one after dispose, changes nothing", () => {
    const { host, textarea } = pane()
    const later: Array<() => void> = []
    const origin = watchInputOrigin(host, { later: (fn) => { later.push(fn) } })
    textarea.dispatchEvent(new Event('compositionend', { bubbles: true }))
    expect(later).toHaveLength(0)
    origin.dispose()
    trustScriptEventsForTests(true)
    textarea.dispatchEvent(new Event('compositionend', { bubbles: true }))
    textarea.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, keyCode: 229 }))
    expect(later).toHaveLength(0)
    expect(origin.active()).toBe(false)
  })
})
