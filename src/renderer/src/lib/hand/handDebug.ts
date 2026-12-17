// Hand control: the hidden flag for the tuning overlay.

/** The hidden flag: localStorage `termpolis.handDebug` = '1' (or window.__handDebug = true) shows the landmarks and thresholds. */
export function handDebugOn(): boolean {
  try {
    return window.localStorage.getItem('termpolis.handDebug') === '1' || (window as unknown as { __handDebug?: boolean }).__handDebug === true
  } catch {
    return (window as unknown as { __handDebug?: boolean }).__handDebug === true
  }
}
