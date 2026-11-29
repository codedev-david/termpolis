/**
 * Where a pane's input came from (FLAKES R3, FR3-3; R4, FR4-4). Main counts a write as a person's typing, which makes
 * the world compile give way, only when the page tags it 'user', and it reads no bytes to decide: a tag is the whole
 * answer. So the tag has to follow where the data came from, never what it looks like. Shift+F3 is `CSI 1;2R`, the same
 * bytes as a cursor-position reply, and a focus report `CSI I` is no key at all.
 *
 * xterm emits everything through one onData: a person's keys, a paste, an IME's text, and also its own focus reports,
 * mouse reports and answers to the program's queries (DA, CPR, colours). The keys and paste are emitted while xterm
 * handles the browser's event for them, in the same turn, and the rest never is: a focus report comes from a focus
 * event, a mouse report from a mouse event, an answer from parsing the program's output. So the pane's data is a
 * person's while the event being handled (`window.event`) is a real keyboard, input, paste, composition or drop event in
 * that pane, or while the pane itself replays one (a paste made after the clipboard answered, `during`).
 *
 * xterm hands an IME's committed text over later, in a 0 ms timer of its own that its compositionend handler starts.
 * No time window decides that text (FR4-4): compositionend keeps the text it committed, once, and the next data equal
 * to it is a person's and uses it up. Anything else, a program's CPR or DA reply included, is not, however soon it
 * comes. A commit with no text keeps nothing, and a commit xterm never sends is dropped at the next key: xterm sends a
 * pending commit in that key's own handling, which the key's event already tags.
 */

/** The events whose handling makes the data xterm emits a person's. */
const PERSON_EVENTS = new Set(['keydown', 'keypress', 'beforeinput', 'input', 'paste', 'compositionend', 'drop'])

/** Keys that leave an IME's composition going: the IME's own key (229) and Shift, Control and Alt (as xterm's keydown). */
const KEEPS_COMPOSING = new Set([229, 16, 17, 18])

export interface InputOrigin {
  /** Whether `data`, which xterm emits now, is a person's input in this pane. Ask it once for each emission: an IME's
   *  commit it matches is used up. */
  tag(data: string): boolean
  /** Runs `fn` as a person's input: a paste the pane makes after the clipboard answers it. */
  during<T>(fn: () => T): T
  /** Stops watching the pane. */
  dispose(): void
}

export interface InputOriginDeps {
  /** The event being handled now (the browser's `window.event`). */
  currentEvent?: () => Event | undefined
  /** Whether an event is the browser's own, not one a script made. */
  trusted?: (e: Event) => boolean
}

const browserEvent = (): Event | undefined => (globalThis as { event?: Event }).event

/** Tests: a page (jsdom) can make no event the browser's own, so its own events are taken as such while this is on. */
let trustScriptEvents = false
export function trustScriptEventsForTests(on: boolean): void {
  trustScriptEvents = on
}

/** Watches the pane's host element for the events that make its input a person's. */
export function watchInputOrigin(host: HTMLElement, deps: InputOriginDeps = {}): InputOrigin {
  const currentEvent = deps.currentEvent ?? browserEvent
  const trusted = deps.trusted ?? ((e: Event): boolean => e.isTrusted || trustScriptEvents)
  let replaying = 0
  /** The text the last composition committed, until xterm sends it (or a key drops it). */
  let committed: string | null = null
  const inHost = (e: Event): boolean => e.target instanceof Node && host.contains(e.target)
  // Captured on the host, so each runs before xterm's own handler on its textarea.
  const onCommit = (e: Event): void => {
    if (!trusted(e)) return
    const text = (e as CompositionEvent).data
    committed = typeof text === 'string' && text !== '' ? text : null
  }
  const onKey = (e: Event): void => {
    if (trusted(e) && !KEEPS_COMPOSING.has((e as KeyboardEvent).keyCode)) committed = null
  }
  host.addEventListener('compositionend', onCommit, true)
  host.addEventListener('keydown', onKey, true)
  return {
    tag: (data) => {
      if (committed !== null && data === committed) {
        committed = null
        return true
      }
      if (replaying > 0) return true
      const e = currentEvent()
      return e !== undefined && PERSON_EVENTS.has(e.type) && trusted(e) && inHost(e)
    },
    during: <T>(fn: () => T): T => {
      replaying++
      try { return fn() } finally { replaying-- }
    },
    dispose: () => {
      committed = null
      host.removeEventListener('compositionend', onCommit, true)
      host.removeEventListener('keydown', onKey, true)
    },
  }
}
