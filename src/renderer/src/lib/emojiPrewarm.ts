// Loads the emoji fallback font once, at startup, so the first notice (or the first emoji an agent prints) does not pay for it
// while the user types. OF25 (DSN, 12-12): on Windows the first emoji Blink shapes asks DirectWrite for "Segoe UI Emoji" and maps
// a 12 MB font file inside the layout that adds it, 60 to 75 ms of font match inside a 100 to 117 ms main-thread task. The
// code-graph banner ("🧭 Code graph: ...") is the first emoji on the page, and it lands whenever the code index finishes, so
// that task hit the typing window in 2 of 8 CI copies (p95 76 and 102 ms against the 50 ms bar). Shaping the glyphs once, in an
// idle moment after the first mount, moves that cost off the typing path. Windows only (LEAD ruling R1, 12-12): the cost is the
// cold DirectWrite load, nothing on macOS or Linux was measured, and the fix head had 3 world-view typing reds on macOS against 0
// on baseline, so there it does nothing and adds no element.
import { FACTORY_TERMINAL_DEFAULTS } from './terminalDefaults'
import { hostPlatform } from './platform'

/** The glyphs the app's own notices start with (code graph, memory, warning, info). */
export const PREWARM_GLYPHS = '🧭🧠⚠️ℹ️'
/** Without requestIdleCallback, run this long after the first mount. */
export const PREWARM_FALLBACK_MS = 250
/** With it, run by this time even if the page never goes idle. */
export const PREWARM_IDLE_TIMEOUT_MS = 2000

let done = false

/** The prewarm applies on Windows only: the host platform comes from the main process over the preload bridge (lib/platform). */
export function emojiPrewarmApplies(): boolean {
  return hostPlatform() === 'win32'
}

/** Whether the prewarm has already run in this page. */
export function emojiPrewarmDone(): boolean {
  return done
}

/** Test hook: forget that the prewarm ran. */
export function resetEmojiPrewarm(): void {
  done = false
}

/**
 * Shape the glyphs once, in the body's font and in the terminal's default font, then remove the elements. Reading offsetWidth
 * is what forces the style and layout, and so the font load, here and now. Runs once per page; never throws.
 */
export function prewarmEmojiFont(doc: Document | undefined = typeof document === 'undefined' ? undefined : document): boolean {
  if (done || !doc?.body || !emojiPrewarmApplies()) return false
  done = true
  const holder = doc.createElement('div')
  try {
    holder.setAttribute('aria-hidden', 'true')
    holder.style.cssText = 'position:absolute;left:-9999px;top:0;visibility:hidden;pointer-events:none;white-space:nowrap'
    const inBody = doc.createElement('span')
    inBody.textContent = PREWARM_GLYPHS
    const inTerminal = doc.createElement('span')
    inTerminal.style.fontFamily = FACTORY_TERMINAL_DEFAULTS.fontFamily
    inTerminal.textContent = PREWARM_GLYPHS
    holder.append(inBody, inTerminal)
    doc.body.appendChild(holder)
    void holder.offsetWidth
  } catch {
    /* a missing layout engine just means nothing is warmed */
  } finally {
    try { holder.remove() } catch { /* already gone */ }
  }
  return true
}

/** Run the prewarm in an idle callback after the first mount (a timer where there is none). Returns a function that cancels it. */
export function scheduleEmojiPrewarm(win: Window | undefined = typeof window === 'undefined' ? undefined : window): () => void {
  if (done || !win || !emojiPrewarmApplies()) return () => {}
  const ric = (win as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback
  const cic = (win as { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback
  if (typeof ric === 'function') {
    const id = ric.call(win, () => { prewarmEmojiFont(win.document) }, { timeout: PREWARM_IDLE_TIMEOUT_MS })
    return () => { if (typeof cic === 'function') cic.call(win, id) }
  }
  const timer = setTimeout(() => { prewarmEmojiFont(win.document) }, PREWARM_FALLBACK_MS)
  return () => clearTimeout(timer)
}
