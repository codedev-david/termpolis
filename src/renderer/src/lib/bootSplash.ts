// The launch splash (1.64.7): the first card of the 2.0 intro, "Termpolis" over "City of Terminals",
// from the film's own pre-rendered lettering. It covers the window from the first frame the page can draw
// until the app has its session, so a slow launch shows a name and not a blank window.
//
// On a managed computer whose security software holds every start of Termpolis.exe, the page's own
// first frame can come a minute after the window: nothing a page draws can show before then. When the
// launch was held like that (or the app is still not ready a few seconds after the splash appeared), a
// line says why, so nobody takes the wait for a broken app.
//
// 1.65.0: once the name card has played, a "Termpolis loading…" line sits under it until the app is ready, so a
// launch that is still starting its helper processes in the background (main starts them after the window) reads
// as loading, not stuck.
//
// 1.65.1: every time above counts from the first frame the splash is actually drawn in, not from when the script
// put it up. A held launch can run the script a minute in and draw its first frame twenty seconds after that; by
// then the app was ready and the splash had faded unseen (David's 1.64.8 launch: script 66.7 s, first frame
// 85.6 s, no splash). A first frame that comes this late also counts as a held launch.
//
// 1.65.1: on a held Windows launch the main process draws this same splash natively over the window until the page
// paints (src/main/launchSplash.ts). When that native splash is up as this script starts, this one starts settled:
// no intro, the loading line and the note already on, its pulse in step with the native one. When the page's first
// frame is in and the native splash goes, the screen does not change.
//
// It never takes focus and never stops or alters an event, and any key or click ends it at once. A click
// lands on the splash itself, not on a button it hides. A backstop removes it whatever happens, and an
// error the app shows ends it.
import markUrl1x from '../assets/intro/termpolis-mark@1x.png'
import markUrl2x from '../assets/intro/termpolis-mark@2x.png'
import tagUrl1x from '../assets/intro/termpolis-tag@1x.png'
import tagUrl2x from '../assets/intro/termpolis-tag@2x.png'

/** A launch whose entry script ran this long after navigation start was held before the page could run. */
export const HELD_MS = 8000
/** The splash is up at least this long, so it reads as a splash and not a flash. */
export const MIN_SHOWN_MS = 900
/** After a held launch the splash stays at least this long, so its line can be read. */
export const HELD_MIN_SHOWN_MS = 2500
/** Still not ready this long after the splash appeared: the line shows anyway. */
export const NOTE_AFTER_MS = 5000
/** Whatever happens, the splash is gone this long after it appeared. */
export const HARD_CAP_MS = 30_000
export const FADE_MS = 350
/** A splash whose first frame never comes (a window minimised from launch on) is taken down this long after it
 *  was put up, so it can never cover the app later. */
export const PREPAINT_CAP_MS = 120_000
/** The "loading" line shows this long after the splash appeared (the name card's own animation is over by then),
 *  unless the app was ready first. */
export const LOADING_AFTER_MS = 1200
export const LOADING_TEXT = 'Termpolis loading…'
export const SPLASH_ID = 'boot-splash'
export const NOTE_TEXT = 'Taking longer than usual: this computer’s security software checks Termpolis each time it starts.'
/** The loading line's pulse (bs-pulse), the same as the native splash's (launchSplashFrame.ts PULSE_MS). */
export const PULSE_MS = 1800

// The film's stage is 1920 x 1080 and every image has its glyphs `pad` px in from each edge.
const STAGE_W = 1920
const STAGE_H = 1080
const PAD = 160
const MARK = { w: 1369, h: 520 }
const TAG = { w: 695, h: 375 }
const RULE_W = 900
const RULE_GAP_ABOVE = 34
const RULE_GAP_BELOW = 30
const BG = '#03050b'

/** A stage length in px, scaled the way the film's stage is fitted into the window. */
const fit = (px: number): string => `min(${((px / STAGE_W) * 100).toFixed(4)}vw, ${((px / STAGE_H) * 100).toFixed(4)}vh)`
const pct = (n: number): string => `${(n * 100).toFixed(4)}%`

const CSS = `
#${SPLASH_ID}{position:fixed;inset:0;z-index:2147483000;cursor:default;user-select:none;background:${BG};display:flex;flex-direction:column;align-items:center;justify-content:center;transition:opacity ${FADE_MS}ms ease}
#${SPLASH_ID}::before{content:"";position:absolute;inset:0;pointer-events:none;background:radial-gradient(ellipse at center,transparent 45%,rgba(0,0,0,.65) 100%)}
#${SPLASH_ID} .bs-glyph{position:relative}
#${SPLASH_ID} .bs-glyph img{position:absolute;display:block;max-width:none}
#${SPLASH_ID} .bs-mark{width:${fit(MARK.w - 2 * PAD)};aspect-ratio:${MARK.w - 2 * PAD}/${MARK.h - 2 * PAD};animation:bs-in 400ms ease both}
#${SPLASH_ID} .bs-mark img{left:${pct(-PAD / (MARK.w - 2 * PAD))};top:${pct(-PAD / (MARK.h - 2 * PAD))};width:${pct(MARK.w / (MARK.w - 2 * PAD))}}
#${SPLASH_ID} .bs-rule{position:relative;height:2px;width:${fit(RULE_W)};margin:${fit(RULE_GAP_ABOVE)} 0 ${fit(RULE_GAP_BELOW)};background:linear-gradient(90deg,transparent,#5fe3ff,#fff,#ffb45a,transparent);box-shadow:0 0 18px #5fe3ff;transform-origin:center;animation:bs-rule 400ms 300ms cubic-bezier(.45,0,.55,1) both}
#${SPLASH_ID} .bs-tag{width:${fit(TAG.w - 2 * PAD)};aspect-ratio:${TAG.w - 2 * PAD}/${TAG.h - 2 * PAD};animation:bs-in 300ms 450ms ease both}
#${SPLASH_ID} .bs-tag img{left:${pct(-PAD / (TAG.w - 2 * PAD))};top:${pct(-PAD / (TAG.h - 2 * PAD))};width:${pct(TAG.w / (TAG.w - 2 * PAD))}}
#${SPLASH_ID} .bs-note{position:absolute;left:16px;right:16px;bottom:12%;text-align:center;font:14px/1.5 "Segoe UI",system-ui,sans-serif;color:#9fb0c8;opacity:0;transition:opacity 400ms ease}
#${SPLASH_ID}.bs-noted .bs-note{opacity:1}
#${SPLASH_ID} .bs-loading{position:relative;margin-top:${fit(48)};font:15px/1.5 "Segoe UI",system-ui,sans-serif;letter-spacing:.04em;color:#cfe3ff;opacity:0;transition:opacity 400ms ease}
#${SPLASH_ID}.bs-loading-on .bs-loading{opacity:.85;animation:bs-pulse ${PULSE_MS}ms 400ms ease-in-out infinite}
#${SPLASH_ID}.bs-settled .bs-mark,#${SPLASH_ID}.bs-settled .bs-rule,#${SPLASH_ID}.bs-settled .bs-tag,#${SPLASH_ID}.bs-settled.bs-loading-on .bs-loading{animation:none}
#${SPLASH_ID}.bs-settled .bs-note,#${SPLASH_ID}.bs-settled .bs-loading{transition:none}
#${SPLASH_ID}.bs-settled.bs-pulsing .bs-loading{animation:bs-pulse ${PULSE_MS}ms var(--bs-pulse-delay,0ms) ease-in-out infinite}
@keyframes bs-pulse{0%,100%{opacity:.85}50%{opacity:.45}}
@keyframes bs-in{from{opacity:0}to{opacity:1}}
@keyframes bs-rule{from{opacity:0;transform:scaleX(0)}to{opacity:1;transform:scaleX(1)}}
@media (prefers-reduced-motion: reduce){#${SPLASH_ID},#${SPLASH_ID} *{animation:none!important;transition:none!important}}
`

export interface SplashClock {
  now(): number
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
  /** Runs `fn` once the next frame has been drawn. Without it the splash counts as drawn at once. */
  afterFirstFrame?(fn: () => void): void
  /** Wall-clock ms (Date.now), the clock the native splash's pulse start is in. */
  wallNow?(): number
}

/** The native splash that is up as the page starts (src/main/launchSplash.ts): when its pulse started (Date.now). */
export interface NativeSplash { pulseStartedAt: number }

export interface BootSplash {
  /** The app has what it needs to show: the splash goes once it has been up long enough. */
  ready(): void
  /** Gone now, with no fade (a key, a click, an error the user must see). */
  dismiss(): void
  /** The launch was held: the script ran, or the first frame came, HELD_MS or more after navigation start. */
  readonly held: boolean
}

const realClock: SplashClock = {
  now: () => performance.now(),
  setTimeout: (fn, ms) => window.setTimeout(fn, ms),
  clearTimeout: (h) => window.clearTimeout(h as number),
  // The second callback runs once the frame the first one preceded has been drawn: the splash is on screen.
  afterFirstFrame: (fn) => {
    if (typeof window.requestAnimationFrame !== 'function') { window.setTimeout(fn, 0); return }
    window.requestAnimationFrame(() => window.requestAnimationFrame(fn))
  },
  wallNow: () => Date.now(),
}

/** Asks main whether its native splash is up (preload's termpolisLaunch). Null when it isn't, or can't say. */
export function nativeSplashUp(win: Window = window): NativeSplash | null {
  try {
    const bridge = (win as unknown as { termpolisLaunch?: { nativeSplash?: () => unknown } }).termpolisLaunch
    const state = bridge?.nativeSplash?.() as Partial<NativeSplash> | null | undefined
    return state && typeof state.pulseStartedAt === 'number' && Number.isFinite(state.pulseStartedAt)
      ? { pulseStartedAt: state.pulseStartedAt }
      : null
  } catch {
    return null
  }
}

let current: BootSplash | null = null

function glyph(doc: Document, cls: string, src1x: string, src2x: string): HTMLElement {
  const box = doc.createElement('div')
  box.className = `bs-glyph ${cls}`
  const img = doc.createElement('img')
  img.src = src1x
  img.srcset = `${src1x} 1x, ${src2x} 2x`
  img.alt = ''
  img.draggable = false
  box.appendChild(img)
  return box
}

/**
 * Puts the splash up. `scriptStartedAt` is when the entry script started, in ms from navigation start
 * (performance.now() at its first line): a large value means the launch was held before the page could run.
 * Showing it twice replaces nothing: the splash already up is returned. `native`: the native splash is up over the
 * window (nativeSplashUp), so this one starts settled and takes over from it unseen.
 */
export function showBootSplash(scriptStartedAt: number, doc: Document = document, clock: SplashClock = realClock,
  native: NativeSplash | null = null): BootSplash {
  if (current) return current
  const settled = native !== null
  // Settled means held: the native splash only shows on a launch that is (or was last time) held.
  let held = settled || (Number.isFinite(scriptStartedAt) && scriptStartedAt >= HELD_MS)
  const timers = new Set<unknown>()
  let gone = false
  let readyAt: number | null = null
  /** When the splash was first drawn; null until then, and nothing is timed before it. */
  let shownAt: number | null = null

  const style = doc.createElement('style')
  style.textContent = CSS
  const root = doc.createElement('div')
  root.id = SPLASH_ID
  root.setAttribute('aria-hidden', 'true')
  if (settled) root.classList.add('bs-settled', 'bs-noted', 'bs-loading-on')
  const note = doc.createElement('div')
  note.className = 'bs-note'
  note.textContent = NOTE_TEXT
  const rule = doc.createElement('div')
  rule.className = 'bs-rule'
  // In the layout from the start (only its opacity changes), so the name card never moves when it shows.
  const loading = doc.createElement('div')
  loading.className = 'bs-loading'
  loading.textContent = LOADING_TEXT
  root.append(glyph(doc, 'bs-mark', markUrl1x, markUrl2x), rule, glyph(doc, 'bs-tag', tagUrl1x, tagUrl2x), loading, note)
  doc.head.appendChild(style)
  doc.body.appendChild(root)

  const later = (fn: () => void, ms: number): void => {
    const h = clock.setTimeout(() => { timers.delete(h); fn() }, Math.max(0, ms))
    timers.add(h)
  }
  const showNote = (): void => { if (!gone) root.classList.add('bs-noted') }
  // Not once the app is ready: the splash is on its way out by then.
  const showLoading = (): void => { if (!gone && readyAt === null) root.classList.add('bs-loading-on') }
  const opts = { capture: true, passive: true } as const
  const remove = (): void => {
    if (gone) return
    gone = true
    for (const h of timers) clock.clearTimeout(h)
    timers.clear()
    const win = doc.defaultView
    win?.removeEventListener('keydown', onInput, opts)
    win?.removeEventListener('click', onInput, opts)
    root.remove()
    style.remove()
    if (current === splash) current = null
  }
  const onInput = (): void => remove()
  const fadeOut = (): void => {
    if (gone || root.style.opacity === '0') return
    root.style.opacity = '0'
    later(remove, FADE_MS)
  }

  // Up long enough from its first frame (a ready before that frame counts from the frame).
  const fadeWhenShownLongEnough = (): void => {
    if (shownAt === null) return
    // Settled: it has been on screen (natively) all along, so it needs no time of its own.
    const minShown = settled ? 0 : held ? HELD_MIN_SHOWN_MS : MIN_SHOWN_MS
    later(fadeOut, minShown - (clock.now() - shownAt))
  }

  const splash: BootSplash = {
    get held() { return held },
    ready() {
      if (gone || readyAt !== null) return
      readyAt = clock.now()
      fadeWhenShownLongEnough()
    },
    dismiss: remove,
  }
  current = splash

  let prepaintCap: unknown = null
  const drawn = (): void => {
    if (gone || shownAt !== null) return
    shownAt = clock.now()
    if (prepaintCap !== null) { clock.clearTimeout(prepaintCap); timers.delete(prepaintCap); prepaintCap = null }
    if (shownAt >= HELD_MS) held = true
    if (native) {
      // The pulse starts now, at the native one's phase: the frame it would have shown now.
      const wall = clock.wallNow ? clock.wallNow() : Date.now()
      const phase = ((wall - native.pulseStartedAt) % PULSE_MS + PULSE_MS) % PULSE_MS
      root.style.setProperty('--bs-pulse-delay', `-${Math.round(phase)}ms`)
      root.classList.add('bs-pulsing')
    }
    if (held) showNote()
    else later(showNote, NOTE_AFTER_MS)
    later(showLoading, LOADING_AFTER_MS)
    later(fadeOut, HARD_CAP_MS)
    if (readyAt !== null) fadeWhenShownLongEnough()
  }

  const win = doc.defaultView
  win?.addEventListener('keydown', onInput, opts)
  win?.addEventListener('click', onInput, opts)
  if (clock.afterFirstFrame) {
    const h = clock.setTimeout(() => { timers.delete(h); prepaintCap = null; remove() }, PREPAINT_CAP_MS)
    timers.add(h)
    prepaintCap = h
    clock.afterFirstFrame(drawn)
  } else {
    drawn()
  }
  return splash
}

/** The splash on screen, if any (for the app's ready signal and the error boundary). */
export function bootSplash(): BootSplash | null {
  return current
}
