/**
 * Where a pane's input came from (FLAKES R3, FR3-3). Main counts a write as a person's typing, which makes the world
 * compile give way, only when the page tags it 'user', and it reads no bytes to decide: a tag is the whole answer. So
 * the tag has to follow where the data came from, never what it looks like. Shift+F3 is `CSI 1;2R`, the same bytes as
 * a cursor-position reply, and a focus report `CSI I` is no key at all.
 *
 * xterm emits everything through one onData: a person's keys, a paste, an IME's text, and also its own focus reports,
 * mouse reports and answers to the program's queries (DA, CPR, colours). The keys, paste and composition are emitted
 * while xterm handles the browser's event for them, in the same turn, and the rest never is: a focus report comes from
 * a focus event, a mouse report from a mouse event, an answer from parsing the program's output. So the pane's data is
 * a person's while the event being handled (`window.event`) is a real keyboard, input, paste, composition or drop
 * event in that pane, or while the pane itself replays one (a paste made after the clipboard answered, `during`).
 *
 * xterm hands an IME's committed text over in a 0 ms timer of its own, started by its compositionend handler (and by a
 * keydown the IME holds, keyCode 229), not in the event's turn. Those two events keep the origin a person's until a
 * timer started after xterm's has run, so that text is tagged and nothing later is.
 */

/** The events whose handling makes the data xterm emits a person's. */
const PERSON_EVENTS = new Set(['keydown', 'keypress', 'beforeinput', 'input', 'paste', 'compositionend', 'drop'])

export interface InputOrigin {
  /** True while the data xterm emits now is a person's input in this pane. */
  active(): boolean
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
  /** Runs `fn` in a later turn (a 0 ms timer). */
  later?: (fn: () => void) => void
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
  const later = deps.later ?? ((fn: () => void): void => { setTimeout(fn, 0) })
  let replaying = 0
  let composing = 0
  const inHost = (e: Event): boolean => e.target instanceof Node && host.contains(e.target)
  // Captured on the host, so it runs before xterm's own handler on its textarea starts the timer that commits the text;
  // a timer started from a timer started now runs after that one.
  const onCommit = (e: Event): void => {
    if (!trusted(e)) return
    if (e.type === 'keydown' && (e as KeyboardEvent).keyCode !== 229) return
    composing++
    later(() => later(() => { composing-- }))
  }
  host.addEventListener('compositionend', onCommit, true)
  host.addEventListener('keydown', onCommit, true)
  return {
    active: () => {
      if (replaying > 0 || composing > 0) return true
      const e = currentEvent()
      return e !== undefined && PERSON_EVENTS.has(e.type) && trusted(e) && inHost(e)
    },
    during: <T>(fn: () => T): T => {
      replaying++
      try { return fn() } finally { replaying-- }
    },
    dispose: () => {
      host.removeEventListener('compositionend', onCommit, true)
      host.removeEventListener('keydown', onCommit, true)
    },
  }
}
