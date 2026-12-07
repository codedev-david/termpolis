// A drag that resizes the map's host is under way (the pane divider, DRAG-RESID). The viewer holds a regrouped
// world back until it ends, as it does while a button is down on the map: drawing one rebuilds every conduit,
// about 900 ms, which would stall the drag. Shared by the divider (entry chunk) and the viewer (World chunk).

let drags = 0
const ends = new Set<() => void>()

/** True while any layout drag is under way. */
export function layoutDragging(): boolean {
  return drags > 0
}

/** Calls `cb` each time the last layout drag under way ends; returns the function that stops it. */
export function onLayoutDragEnd(cb: () => void): () => void {
  ends.add(cb)
  return () => { ends.delete(cb) }
}

/** Starts a layout drag; returns the function that ends it. Ending it again does nothing. */
export function beginLayoutDrag(): () => void {
  let live = true
  drags += 1
  return () => {
    if (!live) return
    live = false
    drags -= 1
    if (drags === 0) for (const cb of [...ends]) cb()
  }
}
