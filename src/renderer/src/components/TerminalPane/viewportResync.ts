import type { Terminal } from '@xterm/xterm'

/**
 * Puts xterm's scroll element back where its buffer is, after the pane's DOM was moved or undisplayed (keep-alive:
 * parked behind Settings, or moved from one view's slot to another's).
 *
 * A moved or undisplayed element loses its scroll offset without a scroll event, so the element comes back at
 * scrollTop 0 while xterm still shows the same lines. xterm 5.5 only writes the element's offset when the buffer
 * position differs from the one it last recorded, so it never notices; the next wheel turn then scrolls from 0 and the
 * view jumps to the top of the scrollback. One line away and back through the public API makes xterm record and write
 * the offset itself, and leaves the view where it was (and a user scrolled up still scrolled up). With no scrollback
 * (or in the alternate screen) offset 0 is already right.
 */
export function resyncViewportScroll(term: Pick<Terminal, 'buffer' | 'scrollLines'>): void {
  const b = term.buffer.active
  if (b.baseY <= 0) return
  const step = b.viewportY > 0 ? -1 : 1
  term.scrollLines(step)
  term.scrollLines(-step)
}
