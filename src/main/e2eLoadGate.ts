/**
 * Test-only: an e2e launch can hold the window's page until the spec has put its init scripts on it.
 *
 * A spec that records what the launch intro does needs its scripts in the window's first document.
 * Playwright's `context().addInitScript` cannot promise that: it puts a script only on pages that
 * have finished initializing, and the window is made at `ready`, the moment electron.launch returns,
 * so a window still attaching missed the script for good (launch-intro.spec, now and then on a Linux
 * runner). The spec instead waits for the initialized page, adds the scripts to it, and only then
 * lets it load (e2e/helpers/launch.ts firstWindowWithInitScripts).
 *
 * The held window shows about:blank meanwhile. Playwright finishes a page only once its window has a
 * document: a window that has loaded nothing never reaches the spec (firstWindow waited for the
 * fallback below), and its scripts then came too late again.
 *
 * So under NODE_ENV=test with TERMPOLIS_E2E_HOLD_LOAD=1, and only then, the window's page loads once
 * the spec calls `globalThis.__termpolisE2eLoad()` in the main process (`app.evaluate`), or
 * E2E_HOLD_FALLBACK_MS after the latch is installed, so a spec that never releases it fails on what
 * it checks instead of hanging. Nothing changes anywhere else.
 */

export const E2E_HOLD_LOAD_ENV = 'TERMPOLIS_E2E_HOLD_LOAD'
export const E2E_LOAD_GLOBAL = '__termpolisE2eLoad'
export const E2E_HOLD_FALLBACK_MS = 30_000

type Host = Record<string, unknown>
type Timer = (fn: () => void, ms: number) => unknown
interface Loadable { isDestroyed?: () => boolean; loadURL?: (url: string) => Promise<unknown> }

let gate: Promise<void> | null = null

/**
 * Installs the latch when the switch is on. Called at startup, before `ready`, so a release the spec
 * sends as soon as launch returns always finds it. The latch returns true, so the spec can tell that
 * it reached it.
 */
export function installE2eLoadGate(env: NodeJS.ProcessEnv = process.env, host: Host = globalThis as unknown as Host, setTimer: Timer = setTimeout): void {
  if (gate || env.NODE_ENV !== 'test' || env[E2E_HOLD_LOAD_ENV] !== '1') return
  gate = new Promise<void>((resolve) => {
    host[E2E_LOAD_GLOBAL] = (): boolean => { resolve(); return true }
    const timer = setTimer(resolve, E2E_HOLD_FALLBACK_MS) as { unref?: () => void } | undefined
    timer?.unref?.()
  })
}

/**
 * Loads the page at once, or, while the latch is installed, about:blank now and the page once it is
 * released (never into a closed window).
 */
export function loadWhenE2eReleased(win: Loadable, load: () => void): void {
  if (!gate) { load(); return }
  // The page's own load replaces it, so a blank load cut short is expected.
  win.loadURL?.('about:blank')?.catch?.(() => { /* replaced by the page */ })
  void gate.then(() => { if (!win.isDestroyed?.()) load() })
}

/** Unit tests only: forget the latch. */
export function resetE2eLoadGate(): void {
  gate = null
}
