// FLAKES R3 (FR3-3): a pane's data is a person's input by where it came from, never by its bytes. src/renderer/src/lib/
// inputOrigin.ts says yes while the event being handled is a real keyboard, input, paste, composition or drop event in
// the pane, while the pane replays one (`during`), and, after an IME commits, for the one emission equal to the text it
// committed (R4, FR4-4: by content, never a time window). These tests drive it with the browser's own `window.event`
// (jsdom sets it during a dispatch, as Chromium does), so a negative control beside each case shows the same check
// saying no.

import { describe, it, expect, afterEach, vi } from 'vitest'
import { Terminal } from '@xterm/xterm'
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

/** What `tag()` says for some plain data from inside a listener on `target` for `event`. */
const askDuring = (origin: InputOrigin, target: EventTarget, event: Event): boolean => {
  let seen: boolean | null = null
  const listen = (): void => { seen = origin.tag('a') }
  target.addEventListener(event.type, listen)
  target.dispatchEvent(event)
  target.removeEventListener(event.type, listen)
  if (seen === null) throw new Error('the listener never ran')
  return seen
}

describe('watchInputOrigin', () => {
  it('says yes while a trusted key, input, paste, composition or drop event in the pane is handled, and no outside one', () => {
    const { host, textarea } = pane()
    const origin = watchInputOrigin(host, { trusted: () => true })
    made.push(origin)
    for (const type of ['keydown', 'keypress', 'beforeinput', 'input', 'paste', 'compositionend', 'drop']) {
      expect(askDuring(origin, textarea, new Event(type, { bubbles: true })), type).toBe(true)
    }
    expect(origin.tag('a')).toBe(false) // no event being handled: an answer parsed from the program's output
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
    host.addEventListener('keydown', () => { origin.tag('a') })
    host.dispatchEvent(e)
    expect(seen).toContain(e)
  })

  it("`during` makes what runs in it a person's, and ends when it returns or throws", () => {
    const { host } = pane()
    const origin = watchInputOrigin(host)
    made.push(origin)
    expect(origin.during(() => origin.tag('pasted'))).toBe(true)
    expect(origin.tag('pasted')).toBe(false)
    expect(() => origin.during(() => { throw new Error('paste failed') })).toThrow('paste failed')
    expect(origin.tag('pasted')).toBe(false)
    expect(origin.during(() => origin.during(() => 7))).toBe(7)
    expect(origin.tag('pasted')).toBe(false)
  })

  /** A composition's end in the pane, as the browser fires it, carrying the text it committed. */
  const commit = (target: EventTarget, data: string): void => {
    target.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data }))
  }

  it("tags an IME's committed text by its content once, whenever xterm sends it, and nothing else", () => {
    const { host, textarea } = pane()
    const origin = watchInputOrigin(host, { trusted: () => true })
    made.push(origin)
    commit(textarea, '你好')
    expect(origin.tag('x')).toBe(false) // other data, however soon after: not the commit
    expect(origin.tag('你好')).toBe(true) // xterm's commit, in its own later turn: a person's
    expect(origin.tag('你好')).toBe(false) // used up: the same text again is not
  })

  it('a composition that commits no text, or is cancelled with no data sent, leaves nothing armed (FR4-4)', () => {
    const { host, textarea } = pane()
    const origin = watchInputOrigin(host, { trusted: () => true })
    made.push(origin)
    commit(textarea, '日本')
    commit(textarea, '') // cancelled: no text committed, and the earlier one is replaced
    expect(origin.tag('日本')).toBe(false)
    expect(origin.tag('')).toBe(false)
    // A commit xterm never sends is dropped at the next key: xterm sends a pending one inside that key's own handling.
    commit(textarea, 'かな')
    textarea.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, keyCode: 65 }))
    expect(origin.tag('かな')).toBe(false)
    // A compositionend with no data field at all keeps nothing either.
    textarea.dispatchEvent(new Event('compositionend', { bubbles: true }))
    expect(origin.tag('undefined')).toBe(false)
  })

  it("keeps a commit across the IME's own key and modifier keys, which xterm lets the composition go on through", () => {
    const { host, textarea } = pane()
    const origin = watchInputOrigin(host, { trusted: () => true })
    made.push(origin)
    commit(textarea, '漢字')
    for (const keyCode of [229, 16, 17, 18]) textarea.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, keyCode }))
    expect(origin.tag('漢字')).toBe(true)
  })

  it('an IME event a script made, or one after dispose, changes nothing', () => {
    const { host, textarea } = pane()
    const origin = watchInputOrigin(host)
    commit(textarea, '中文')
    expect(origin.tag('中文')).toBe(false)
    trustScriptEventsForTests(true)
    commit(textarea, '中文')
    origin.dispose()
    expect(origin.tag('中文')).toBe(false) // a dispose drops what was kept
    commit(textarea, '中文')
    expect(origin.tag('中文')).toBe(false)
  })

  // FLAKES R5 (mutant origin#12): a disposed watcher leaves nothing on the pane, its key listener included.
  it('a dispose takes off every listener it put on the pane', () => {
    const { host } = pane()
    const added = vi.spyOn(host, 'addEventListener')
    const removed = vi.spyOn(host, 'removeEventListener')
    const origin = watchInputOrigin(host)
    expect(added.mock.calls.map((c) => c[0]).sort()).toEqual(['compositionend', 'compositionstart', 'keydown'])
    origin.dispose()
    expect(removed.mock.calls).toEqual(expect.arrayContaining(added.mock.calls))
    expect(removed.mock.calls).toHaveLength(added.mock.calls.length)
  })

  it("a script's keydown never drops a kept commit", () => {
    const { host, textarea } = pane()
    const origin = watchInputOrigin(host, { trusted: (e) => e.type !== 'keydown' })
    made.push(origin)
    commit(textarea, '한국')
    textarea.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, keyCode: 65 }))
    expect(origin.tag('한국')).toBe(true)
  })
})

// Codex R4 probes (FR4-4), on a real xterm: its answers to the program are never a person's, an IME's commit is, and
// the time between them decides nothing.
describe('watchInputOrigin with xterm (Codex R4 probes)', () => {
  const xterm = (): { term: Terminal; input: HTMLTextAreaElement; writes: Array<[string, boolean]> } => {
    const { host, textarea } = pane()
    const term = new Terminal({ allowProposedApi: true })
    const origin = watchInputOrigin(host, { trusted: () => true })
    made.push(origin)
    const writes: Array<[string, boolean]> = []
    term.onData((data) => { writes.push([data, origin.tag(data)]) })
    return { term, input: textarea, writes }
  }
  /** xterm's own commit, as its compositionend timer sends it (the textarea holds the text by then). */
  const xtermCommits = (term: Terminal, text: string): void => {
    (term as unknown as { _core: { coreService: { triggerDataEvent(d: string, u: boolean): void } } })._core.coreService.triggerDataEvent(text, true)
  }
  const composition = (input: EventTarget, type: string, data?: string): void => {
    input.dispatchEvent(new CompositionEvent(type, { bubbles: true, ...(data === undefined ? {} : { data }) }))
  }

  it('imeProgramReply: a CPR and DA reply parsed right after a composition ends are untagged', async () => {
    vi.useFakeTimers()
    const { term, input, writes } = xterm()
    try {
      term.write('\x1b[6n\x1b[c')
      input.dispatchEvent(new Event('compositionend', { bubbles: true }))
      await vi.runAllTimersAsync()
      expect(writes).toEqual([['\x1b[1;1R', false], ['\x1b[?1;2c', false]])
    } finally {
      term.dispose()
    }
  })

  for (const [ime, text] of [['Chinese', '你好世界'], ['Japanese', '日本語']] as const) {
    it(`a ${ime} IME's commit is tagged and a CPR reply that lands between its end and its text is not`, async () => {
      vi.useFakeTimers()
      const { term, input, writes } = xterm()
      try {
        composition(input, 'compositionstart')
        composition(input, 'compositionupdate', text)
        composition(input, 'compositionend', text)
        term.write('\x1b[6n') // the program asks where the cursor is; xterm answers while parsing it
        await vi.runAllTimersAsync()
        xtermCommits(term, text)
        expect(writes).toEqual([['\x1b[1;1R', false], [text, true]])
      } finally {
        term.dispose()
      }
    })
  }

  it('a composition cancelled with nothing sent leaves the next program reply, even one of the same text, untagged', async () => {
    vi.useFakeTimers()
    const { term, input, writes } = xterm()
    try {
      composition(input, 'compositionstart')
      composition(input, 'compositionupdate', 'か')
      composition(input, 'compositionend', '')
      await vi.runAllTimersAsync()
      term.write('\x1b[6n')
      await vi.runAllTimersAsync()
      xtermCommits(term, 'か')
      expect(writes).toEqual([['\x1b[1;1R', false], ['か', false]])
    } finally {
      term.dispose()
    }
  })
})

// FLAKES R6 (FR5-3, Codex review of 728c2946): a key an IME gives keyCode 229 outside a composition (a digit or a
// punctuation mark with the IME on) is read by xterm's CompositionHelper off its textarea in a 0 ms timer of its own,
// with no event around it and no compositionend before it. It is a person's, so it must be tagged.
describe('watchInputOrigin with an open xterm (FR5-3)', () => {
  const opened = (): { term: Terminal; input: HTMLTextAreaElement; writes: Array<[string, boolean]> } => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })))
    vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() =>
      ({ createLinearGradient() {}, fillRect() {}, getImageData: () => ({ data: new Uint8Array(4) }) }) as unknown as RenderingContext) as typeof HTMLCanvasElement.prototype.getContext)
    const host = document.createElement('div')
    document.body.appendChild(host)
    const term = new Terminal({ allowProposedApi: true })
    term.open(host)
    const origin = watchInputOrigin(host, { trusted: () => true })
    made.push(origin)
    const writes: Array<[string, boolean]> = []
    term.onData((data) => { writes.push([data, origin.tag(data)]) })
    return { term, input: term.textarea as HTMLTextAreaElement, writes }
  }
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it("imeTimerKey: a key the IME sends as keyCode 229 outside a composition, which xterm's CompositionHelper reads off the textarea in its timer, is tagged; a program reply beside it is not", async () => {
    vi.useFakeTimers()
    const { term, input, writes } = opened()
    try {
      input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, keyCode: 229 }))
      input.value += '1' // the browser puts the IME's character in the textarea after the key
      term.write('\x1b[6n') // the program asks where the cursor is; xterm answers while parsing it
      await vi.runAllTimersAsync()
      expect([...writes].sort()).toEqual([['1', true], ['\x1b[1;1R', false]].sort())
      // The IME's Backspace, read off the textarea the same way, is a person's too; a CPR after it is not.
      input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, keyCode: 229 }))
      input.value = input.value.slice(0, -1)
      await vi.runAllTimersAsync()
      term.write('\x1b[6n')
      await vi.runAllTimersAsync()
      expect(writes.slice(2)).toEqual([['\x7f', true], ['\x1b[1;1R', false]])
    } finally {
      term.dispose()
    }
  })
})

// FLAKES R6 (FR5-3): the IME keys xterm reads off its textarea later, without xterm: what each one keeps and drops.
describe('watchInputOrigin and the IME keys xterm reads late (FR5-3)', () => {
  const ime = (target: EventTarget, keyCode = 229): void => { target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, keyCode })) }

  it("tags what xterm makes of the textarea's change once: the text added, DEL for one removed, or the new value", () => {
    const { host, textarea } = pane()
    const origin = watchInputOrigin(host, { trusted: () => true })
    made.push(origin)
    textarea.value = 'ab'
    ime(textarea)
    textarea.value = 'abc'
    expect(origin.tag('abc')).toBe(false) // not what xterm sends for an added character
    expect(origin.tag('c')).toBe(true)
    expect(origin.tag('c')).toBe(false) // used up
    ime(textarea)
    textarea.value = 'ab'
    expect(origin.tag('\x7f')).toBe(true)
    ime(textarea)
    textarea.value = 'aX'
    expect(origin.tag('X')).toBe(false)
    expect(origin.tag('aX')).toBe(true)
    // A key that changed nothing: xterm sends nothing, and nothing equal to the textarea is tagged for it.
    ime(textarea)
    expect(origin.tag('aX')).toBe(false)
    expect(origin.tag('')).toBe(false)
  })

  // FLAKES R7 (Codex R6 MED inputOrigin.ts:118, accepted as documented): the match is on bytes, and what an IME adds to
  // the textarea is text, never ESC. A program's reply that comes before xterm's timer is therefore not the key's.
  it("imeCprPin: a 229 key that adds plain text, then a CPR before xterm's timer: the CPR is untagged and leaves the key for its text", () => {
    const { host, textarea } = pane()
    const origin = watchInputOrigin(host, { trusted: () => true })
    made.push(origin)
    ime(textarea)
    textarea.value = '7'
    expect(origin.tag('\x1b[1;1R')).toBe(false)
    expect(origin.tag('7')).toBe(true)
  })

  it('a match uses up that key and every key kept before it, never a later one', () => {
    const { host, textarea } = pane()
    const origin = watchInputOrigin(host, { trusted: () => true })
    made.push(origin)
    ime(textarea) // before ''
    textarea.value = '1'
    ime(textarea) // before '1'
    textarea.value = '12'
    expect(origin.tag('2')).toBe(true) // the later key
    expect(origin.tag('12')).toBe(false) // the first one went with it
    ime(textarea)
    textarea.value = '123'
    ime(textarea)
    textarea.value = '1234'
    expect(origin.tag('34')).toBe(true) // the earlier key's change: the later one is still kept
    expect(origin.tag('4')).toBe(true)
  })

  it('a composition that starts, or a key that is not the IME\'s or a modifier, drops the kept keys; a modifier keeps them', () => {
    const { host, textarea } = pane()
    const origin = watchInputOrigin(host, { trusted: () => true })
    made.push(origin)
    ime(textarea)
    textarea.value = 'a'
    textarea.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    expect(origin.tag('a')).toBe(false)
    // While it goes, the IME's keys are the composition's: xterm reads none of them off the textarea.
    ime(textarea)
    textarea.value = 'ab'
    expect(origin.tag('b')).toBe(false)
    textarea.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '' }))
    ime(textarea)
    textarea.value = 'abc'
    ime(textarea, 65)
    expect(origin.tag('c')).toBe(false)
    ime(textarea)
    textarea.value = 'abcd'
    for (const keyCode of [16, 17, 18]) ime(textarea, keyCode)
    expect(origin.tag('d')).toBe(true)
    // A key that is not the IME's keeps nothing of its own, a modifier included: xterm sent its data in its own handling.
    ime(textarea, 65)
    ime(textarea, 16)
    textarea.value = 'abcde'
    expect(origin.tag('e')).toBe(false)
  })

  it("keeps no key a script made, none outside the pane or off a textarea, and none after dispose; a script's composition start drops nothing", () => {
    const { host, textarea } = pane()
    const origin = watchInputOrigin(host, { trusted: (e) => e.type !== 'keydown' || (e as KeyboardEvent).key !== 'script' })
    made.push(origin)
    textarea.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, keyCode: 229, key: 'script' }))
    textarea.value = 'a'
    expect(origin.tag('a')).toBe(false)
    const other = pane()
    ime(other.textarea)
    other.textarea.value = 'a'
    expect(origin.tag('a')).toBe(false)
    const span = document.createElement('span')
    host.appendChild(span)
    ime(span)
    expect(origin.tag('a')).toBe(false)
    const scripted = watchInputOrigin(host, { trusted: (e) => e.type !== 'compositionstart' })
    made.push(scripted)
    ime(textarea)
    textarea.value = 'ab'
    textarea.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    ime(textarea) // not composing, as far as it knows: kept too
    textarea.value = 'abc'
    expect(scripted.tag('c')).toBe(true)
    expect(scripted.tag('b')).toBe(false) // went with the later key
    ime(textarea)
    textarea.value = 'abcd'
    scripted.dispose()
    expect(scripted.tag('d')).toBe(false)
  })

  it('keeps the last 16 IME keys, dropping the oldest', () => {
    const { host, textarea } = pane()
    const origin = watchInputOrigin(host, { trusted: () => true })
    made.push(origin)
    for (let i = 0; i < 17; i++) {
      textarea.value = 'x'.repeat(i)
      ime(textarea)
    }
    textarea.value = 'x'.repeat(16) + 'Y'
    expect(origin.tag('x'.repeat(16) + 'Y')).toBe(false) // the first key's change (before ''): dropped
    expect(origin.tag('x'.repeat(15) + 'Y')).toBe(true) // the second key's (before 'x'): the oldest kept
  })
})
