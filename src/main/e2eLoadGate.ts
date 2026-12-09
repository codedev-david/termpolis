/**
 * Test-only: an e2e launch can hold the window's page until the spec has added its init scripts.
 *
 * Playwright's electron.launch returns as it fires the app's `ready` (its loader holds `ready` until
 * then), so the window is made while the spec's `context().addInitScript` is still on its way to the
 * browser. An init script runs only in documents that start after it is added: when the page's first
 * document starts before, the script never runs in it, and a spec that waits on what the script
 * records waits out its timeout (launch-intro.spec's warm-up did, now and then, on a Linux runner).
 * The sooner the window is made after `ready`, the likelier that is.
 *
 * So under NODE_ENV=test with TERMPOLIS_E2E_HOLD_LOAD=1, and only then, the window's page loads once
 * the spec calls `globalThis.__termpolisE2eLoad()` in the main process (`app.evaluate`, after its
 * addInitScript calls), or E2E_HOLD_FALLBACK_MS after the latch is installed, so a spec that never
 * releases it fails on what it checks instead of hanging. Nothing changes anywhere else.
 */

export const E2E_HOLD_LOAD_ENV = 'TERMPOLIS_E2E_HOLD_LOAD'
export const E2E_LOAD_GLOBAL = '__termpolisE2eLoad'
export const E2E_HOLD_FALLBACK_MS = 30_000

type Host = Record<string, unknown>
type Timer = (fn: () => void, ms: number) => unknown
interface Loadable { isDestroyed?: () => boolean }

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

/** Loads the page at once, or, while the latch is installed, once it is released (never into a closed window). */
export function loadWhenE2eReleased(win: Loadable, load: () => void): void {
  if (!gate) { load(); return }
  void gate.then(() => { if (!win.isDestroyed?.()) load() })
}

/** Unit tests only: forget the latch. */
export function resetE2eLoadGate(): void {
  gate = null
}
