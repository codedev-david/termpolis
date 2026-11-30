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
 *
 * A key an IME gives keyCode 229 outside a composition (a digit or a mark typed with the IME on) is read the same late
 * way (FLAKES R6, FR5-3): xterm's CompositionHelper notes the textarea's value at the key and, in a 0 ms timer, sends
 * what the browser changed in it, with no event around it. So each such key keeps the textarea and its value before
 * the key, and data equal to what xterm makes of the change (the text added, DEL for one removed, or the new value) is a
 * person's and uses that key up, with every key kept before it. A composition that starts, or a key that is not the
 * IME's or a modifier, drops them: xterm sends nothing for a key a composition took over, and has sent the rest by then.
 *
 * Limits accepted as they are (FLAKES R7, the R6 reviews):
 * - The match is on bytes. A program's reply equal to exactly what the IME just added to the textarea would count as
 *   typing; an IME puts no ESC in the textarea and every reply starts with one, so only a script writing the textarea
 *   can make that happen, and it costs one false typing signal, which only defers the world compile.
 * - Two fast-typing races lose one key's signal. An ordinary key (Enter, say) that comes before xterm's 0 ms timer drops
 *   the IME key still kept, so the character xterm then sends is untagged; and a 229 key typed inside a commit's timer
 *   makes xterm send the commit and the key as one string, which matches neither. The person is typing either way, and
 *   the keys around it keep the compile backed off.
 * - A composition whose compositionend never comes (a browser bug) leaves it going here, so IME keys are not kept until
 *   a composition ends again (post-2.0-followups.md).
 */

/** The events whose handling makes the data xterm emits a person's. */
const PERSON_EVENTS = new Set(['keydown', 'keypress', 'beforeinput', 'input', 'paste', 'compositionend', 'drop'])

/** Keys that leave an IME's composition going: the IME's own key (229) and Shift, Control and Alt (as xterm's keydown). */
const KEEPS_COMPOSING = new Set([229, 16, 17, 18])
/** The IME's own key. */
const IME_KEY = 229
/** At most this many IME keys are kept: a key whose change xterm sent nothing for is never matched. */
const KEYS_KEPT = 16

/** A key xterm reads off its textarea after the event: the textarea, and its value before the key. */
interface LateKey { area: HTMLTextAreaElement; before: string }
/** What xterm's CompositionHelper sends for the change a late key made, or null when it sends nothing. */
const lateData = (k: LateKey): string | null => {
  const now = k.area.value
  if (now.length > k.before.length) return now.replace(k.before, '')
  if (now.length < k.before.length) return '\x7f'
  return now !== k.before ? now : null
}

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
  /** A composition is going (xterm reads no IME key outside one then), and the IME keys xterm has yet to read. */
  let composing = false
  let late: LateKey[] = []
  const inHost = (e: Event): boolean => e.target instanceof Node && host.contains(e.target)
  // Captured on the host, so each runs before xterm's own handler on its textarea.
  const onStart = (e: Event): void => {
    if (!trusted(e)) return
    composing = true
    late = []
  }
  const onCommit = (e: Event): void => {
    if (!trusted(e)) return
    composing = false
    const text = (e as CompositionEvent).data
    committed = typeof text === 'string' && text !== '' ? text : null
  }
  const onKey = (e: Event): void => {
    if (!trusted(e)) return
    const code = (e as KeyboardEvent).keyCode
    if (!KEEPS_COMPOSING.has(code)) {
      committed = null
      late = []
    }
    // The listener is the host's, so the key's textarea is in the pane.
    if (code === IME_KEY && !composing && e.target instanceof HTMLTextAreaElement) {
      late.push({ area: e.target, before: e.target.value })
      if (late.length > KEYS_KEPT) late.shift()
    }
  }
  host.addEventListener('compositionstart', onStart, true)
  host.addEventListener('compositionend', onCommit, true)
  host.addEventListener('keydown', onKey, true)
  return {
    tag: (data) => {
      if (committed !== null && data === committed) {
        committed = null
        return true
      }
      const k = late.findIndex((key) => lateData(key) === data)
      if (k >= 0) {
        late = late.slice(k + 1)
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
      late = []
      host.removeEventListener('compositionstart', onStart, true)
      host.removeEventListener('compositionend', onCommit, true)
      host.removeEventListener('keydown', onKey, true)
    },
  }
}
