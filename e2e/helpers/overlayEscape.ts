/**
 * Presses Escape for the dialog `selector` finds, and says whether there was one. Runs in the page, in one go: a real key
 * press goes to whatever has the focus when it arrives, and a dialog that shuts just before that leaves the focus in the
 * terminal behind it. Its shell then took the Escape and the next typed line as one key chord, and never ran the line.
 */
export function escapeOverlay(selector: string): boolean {
  if (!document.querySelector(selector)) return false
  const focused = document.activeElement
  const target = focused && !focused.closest('.xterm') ? focused : document.body
  target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))
  return true
}
