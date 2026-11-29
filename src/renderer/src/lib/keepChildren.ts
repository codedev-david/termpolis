/**
 * Records an element's children now and returns what puts it back: every child added since is removed (FLAKES R4,
 * FR4-3). A WebGL addon attaches its canvases to xterm's screen element while it activates, and one that throws before
 * it registers their cleanup leaves them there through its own dispose; a pane on the DOM renderer must not keep them.
 * No element: nothing to record, and nothing to put back.
 */
export function keepChildren(el: Element | null): () => void {
  if (!el) return () => undefined
  const kept = new Set(Array.from(el.children))
  return () => {
    for (const child of Array.from(el.children)) if (!kept.has(child)) child.remove()
  }
}
