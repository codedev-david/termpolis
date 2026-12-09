// 1.65.1: when the native launch splash (launchSplash.ts) covers the window while a held launch keeps the page from
// painting.
//
// On a managed Windows computer whose security software holds Termpolis's process starts, the window appears at
// once but stays an empty dark box for 30 s or more: nothing Chromium draws (the page, its splash, even a native
// ImageView) can reach the screen until the GPU process is through its own hold. Measured on David's laptop with
// the installed 1.64.8 runtime: window at 0.2 s, page script ready at 22 s, GPU up and first paint at 37 s, with
// software rendering and an in-process GPU no better. The native splash is drawn by Windows itself, so it shows at
// once; it goes by itself the moment the page paints.
//
// It shows straight away when the last launch was held (that computer holds every launch), and otherwise only once
// the page has failed to paint for NOTICE_AFTER_MS, so a normal launch never sees it. Windows only: the hold it
// covers is a Windows endpoint-security behaviour.

/** Not painted this long after the window was created: the splash shows even without a held launch before it. */
export const NOTICE_AFTER_MS = 4000
/** A launch whose page painted this long after its window was created was held. */
export const HELD_AFTER_MS = 8000
/** Whatever happens, the splash is gone this long after it showed. */
export const MAX_SHOWN_MS = 120_000
/** File in userData whose presence means the last launch was held. */
export const HELD_FLAG_FILE = 'launch-held'

export interface LaunchNoticeDeps {
  platform: string
  /** The last launch was held (its flag file is there). */
  lastHeld: () => boolean
  /** Record whether this launch was held, for the next one. */
  setHeld: (held: boolean) => void
  /** Put the splash up. False: it could not show (no native module, a window already gone). */
  show: () => boolean
  /** Take it down. */
  hide: () => void
  now: () => number
  setTimer: (fn: () => void, ms: number) => unknown
  clearTimer: (timer: unknown) => void
  log?: (line: string) => void
}

export interface LaunchNotice {
  /** The page painted its first frame: the splash goes and the launch is recorded as held or not. */
  painted(): void
  /** The window went, or its page failed to load or its process went, before it painted: the splash goes and
   *  nothing is recorded. */
  closed(): void
  /** It has shown this launch. */
  readonly shown: boolean
  /** It is on screen now. */
  readonly up: boolean
}

export function startLaunchNotice(deps: LaunchNoticeDeps): LaunchNotice {
  let shown = false
  let up = false
  let done = false
  if (deps.platform !== 'win32') {
    return { painted() {}, closed() {}, get shown() { return false }, get up() { return false } }
  }
  const startedAt = deps.now()
  let held = false
  try { held = deps.lastHeld() } catch { held = false }

  const show = (): void => {
    timer = null
    if (done) return
    let ok = false
    try { ok = deps.show() } catch { ok = false /* a splash that could not show is not worth a failed launch */ }
    deps.log?.(`[startup] launch splash ${ok ? 'shown' : 'could not show'} ${deps.now() - startedAt}ms after the window (last launch held: ${held})`)
    if (!ok) return
    shown = true
    up = true
    timer = deps.setTimer(() => { timer = null; hide('its time limit') }, MAX_SHOWN_MS)
  }
  const hide = (why: string): void => {
    if (!up) return
    up = false
    try { deps.hide() } catch { /* gone with the window */ }
    // The end-to-end test reads this to know the splash went at the first paint (the 2.0 line has no page splash
    // that could tell it).
    deps.log?.(`[startup] launch splash gone at ${why} ${deps.now() - startedAt}ms after the window`)
  }
  let timer: unknown = deps.setTimer(show, held ? 0 : NOTICE_AFTER_MS)

  const finish = (why: string): void => {
    done = true
    if (timer !== null) { deps.clearTimer(timer); timer = null }
    hide(why)
  }

  return {
    painted() {
      if (done) return
      finish('the first paint')
      try { deps.setHeld(deps.now() - startedAt >= HELD_AFTER_MS) } catch { /* the next launch just waits NOTICE_AFTER_MS */ }
    },
    closed() {
      if (done) return
      finish('a close')
    },
    get shown() { return shown },
    get up() { return up },
  }
}
