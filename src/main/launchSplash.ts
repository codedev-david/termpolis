// 1.65.1: the native launch splash. On a held launch (launchNotice.ts) the window is up at once but Chromium can draw
// nothing in it until its GPU process is through the hold, 30 s or more. This puts the page's own boot splash
// (src/renderer/src/lib/bootSplash.ts) over the window without Chromium: a borderless Windows window owned by the main
// window, drawn by GDI from a picture composed on the CPU (launchSplashFrame.ts), with the two text lines set by
// Windows in Segoe UI. It shows the splash in its settled state (the name card, "Termpolis loading…" pulsing, the
// note that says why), and the page's splash starts in that same state when this was up (bootSplash's `settled`),
// so when the page paints underneath and this goes, nothing on screen changes.
//
// The window never takes focus or a click (clicks fall through to the main window), never shows on the taskbar, and
// goes with its owner: minimised, it hides with it; closed, Windows destroys it. The module is
// native/launchsplash/launchsplash.c, a Node-API addon with no Node headers or libraries, built by build.cmd and
// shipped in resources/launch-splash (package.json build.win.extraResources).
import {
  composeSplash, splashLayout, LOADING_COLOR_HI, LOADING_COLOR_LO, NOTE_COLOR, PULSE_MS, type Bitmap,
} from './launchSplashFrame'

/** The page splash's lines, word for word (bootSplash.ts LOADING_TEXT, NOTE_TEXT; a test holds them equal). */
export const LOADING_TEXT = 'Termpolis loading…'
export const NOTE_TEXT = 'Taking longer than usual: this computer’s security software checks Termpolis each time it starts.'
/** A resize is drawn again once the window has kept its new size this long (composing takes 0.1 to 0.5 s). */
export const RESIZE_SETTLE_MS = 120

/** native/launchsplash/launchsplash.c */
export interface SplashNative {
  /** Creates the window (or moves it and takes the new picture): physical px, BGRA top-down, opaque. */
  show(owner: Buffer, x: number, y: number, width: number, height: number, bgra: Buffer): boolean
  /** Text slot 0 or 1 in a box: wrap 0 one centred line, 2 wrapped and anchored at the box's bottom. Colours are
   *  0xRRGGBB; with pulseMs > 0 it eases from colorA to colorB and back every pulseMs. */
  text(slot: number, text: string, left: number, top: number, right: number, bottom: number, fontPx: number,
    spacingPx: number, colorA: number, colorB: number, pulseMs: number, wrap: number): boolean
  /** Takes it down; true if it was up. */
  close(): boolean
}

export interface SplashWindow {
  getNativeWindowHandle(): Buffer
  isDestroyed(): boolean
  on(event: 'move' | 'resize', fn: () => void): unknown
  removeListener(event: 'move' | 'resize', fn: () => void): unknown
}

export interface PhysicalBounds { x: number; y: number; width: number; height: number }

export interface LaunchSplashDeps {
  /** The loaded module, or null where there is none (not Windows, a dev tree that never built it). */
  native: () => SplashNative | null
  window: SplashWindow
  /** The window's bounds in physical px (screen.dipToScreenRect). */
  bounds: () => PhysicalBounds
  /** Physical px per CSS px on the window's display. */
  scaleFactor: () => number
  /** The name mark or tag line image at this size, premultiplied BGRA; null if it can't be read. */
  image: (which: 'mark' | 'tag', width: number, height: number) => Bitmap | null
  /** The person asked for less motion: the loading line holds still. */
  reducedMotion: () => boolean
  now: () => number
  setTimer: (fn: () => void, ms: number) => unknown
  clearTimer: (timer: unknown) => void
  log?: (line: string) => void
}

export interface LaunchSplash {
  /** Takes it down (and stops following the window). Safe to call again. */
  close(): void
  /** Date.now() when the loading line's pulse started, for the page splash to pick up in step. */
  readonly pulseStartedAt: number
}

/** Puts the splash over the window, or returns null if it can't (no module, no size, a window already gone). */
export function showLaunchSplash(deps: LaunchSplashDeps): LaunchSplash | null {
  const native = deps.native()
  if (!native || deps.window.isDestroyed()) return null
  const handle = deps.window.getNativeWindowHandle()
  /** The picture last composed, and the size (physical px and scale) it was composed for. */
  let drawn: { size: string; frame: Buffer } | null = null
  let settle: unknown = null
  let closed = false
  let pulseStartedAt = 0
  const sizeOf = (b: PhysicalBounds, dpi: number): string => `${Math.round(b.width)}x${Math.round(b.height)}@${dpi}`

  /** Composes the picture for the window's size now (unless it is the size last composed) and shows it there. */
  const draw = (): boolean => {
    const b = deps.bounds()
    const W = Math.round(b.width)
    const H = Math.round(b.height)
    if (W <= 0 || H <= 0) return false
    const dpi = deps.scaleFactor() || 1
    const size = sizeOf(b, dpi)
    if (drawn?.size !== size) {
      const at = splashLayout(W, H, dpi)
      const { frame: f, layout: L } = composeSplash(W, H, dpi,
        deps.image('mark', Math.round(at.mark.w), Math.round(at.mark.h)),
        deps.image('tag', Math.round(at.tag.w), Math.round(at.tag.h)))
      const R = Math.round
      const pulse = deps.reducedMotion() ? 0 : PULSE_MS
      native.text(0, LOADING_TEXT, 0, R(L.loading.y), W, R(L.loading.y + L.loading.h), L.loadingFontPx,
        L.loadingSpacingPx, LOADING_COLOR_HI, LOADING_COLOR_LO, pulse, 0)
      native.text(1, NOTE_TEXT, R(L.noteSide), 0, W - R(L.noteSide), R(L.noteBottom), L.noteFontPx, 0,
        NOTE_COLOR, NOTE_COLOR, 0, 2)
      drawn = { size, frame: Buffer.from(f.data.buffer, f.data.byteOffset, f.data.byteLength) }
    }
    return native.show(handle, Math.round(b.x), Math.round(b.y), W, H, drawn.frame)
  }

  // Registered only once the first draw succeeded, so there is always a picture.
  const follow = (): void => {
    if (closed) return
    try {
      const b = deps.bounds()
      const last = drawn as unknown as { size: string; frame: Buffer }
      if (sizeOf(b, deps.scaleFactor() || 1) === last.size) {
        native.show(handle, Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height), last.frame)
        return
      }
      // A new size: draw it once the window stops changing, not on every step of a drag.
      if (settle !== null) deps.clearTimer(settle)
      settle = deps.setTimer(() => {
        settle = null
        if (closed) return
        try { draw() } catch { /* the page's own splash takes over when it paints */ }
      }, RESIZE_SETTLE_MS)
    } catch { /* a window going away mid-move */ }
  }

  const startedAt = deps.now()
  let ok = false
  try { ok = draw() } catch (err) { deps.log?.(`[startup] launch splash failed: ${(err as Error)?.message ?? err}`) }
  if (!ok) {
    try { native.close() } catch { /* never up */ }
    return null
  }
  pulseStartedAt = Date.now()
  deps.log?.(`[startup] launch splash drawn in ${deps.now() - startedAt}ms (${(drawn as unknown as { size: string }).size})`)
  deps.window.on('move', follow)
  deps.window.on('resize', follow)

  return {
    close() {
      if (closed) return
      closed = true
      if (settle !== null) { deps.clearTimer(settle); settle = null }
      try {
        deps.window.removeListener('move', follow)
        deps.window.removeListener('resize', follow)
      } catch { /* the window is gone */ }
      try { native.close() } catch { /* already gone with its owner */ }
    },
    get pulseStartedAt() { return pulseStartedAt },
  }
}
