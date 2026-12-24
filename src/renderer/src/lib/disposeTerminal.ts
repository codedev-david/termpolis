import type { Terminal } from '@xterm/xterm'

/**
 * Closes an xterm for good. xterm 5.5.0 makes its screen zoom watcher (CoreBrowserService._screenDprMonitor)
 * without registering it for disposal, so each closed terminal left a resize listener on the window and one on
 * a media query for the rest of the session. It has no public API; the test closes the installed xterm.
 */
export function disposeTerminal(term: Terminal): void {
  const zoomWatcher = (term as unknown as { _core?: { _coreBrowserService?: { _screenDprMonitor?: { dispose?: () => void } } } })
    ._core?._coreBrowserService?._screenDprMonitor
  // xterm's WebGL addon can throw during teardown: when a terminal is created
  // and disposed in quick succession its renderer is briefly undefined, so the
  // addon's dispose() reads `_isDisposed` off it and throws. This happens
  // deterministically under React StrictMode's dev double-mount, and
  // intermittently in production on a close/context-loss race (Sentry issue #16:
  // "Cannot read properties of undefined (reading '_isDisposed')"). The terminal
  // is going away regardless, so contain the throw instead of letting it escape
  // into a bare timer callback, where nothing above it can catch it at all.
  try { term.dispose() } catch { /* addon teardown race — nothing to recover */ }
  zoomWatcher?.dispose?.()
}
