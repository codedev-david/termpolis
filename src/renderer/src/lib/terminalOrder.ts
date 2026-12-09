// Terminal order (1.65.0): the sidebar list, Alt+1..9, Ctrl+Tab and the split layout all
// read the store's `terminals` array, so moving a terminal is a reorder of that array. Hidden
// terminals (a swarm's workers, the scratch shell) are not in the list the user sees, so every
// index here counts VISIBLE terminals only, and the hidden ones keep their slots in the array.
import type { PaneNode } from '../types'

interface Ordered { id: string; hidden?: boolean }

/** `list` with terminal `id` moved to position `to` among the visible terminals. Returns `list`
 *  itself (same reference) when nothing moves: an unknown or hidden id, a non-finite `to`, or the
 *  position it already has. `to` is clamped to the list, so "to the top" is 0 and "to the bottom"
 *  is any number past the end. */
export function moveInVisibleOrder<T extends Ordered>(list: T[], id: string, to: number): T[] {
  if (!Number.isFinite(to)) return list
  const visible = list.filter(t => !t.hidden)
  const from = visible.findIndex(t => t.id === id)
  if (from < 0) return list
  const target = Math.max(0, Math.min(visible.length - 1, Math.trunc(to)))
  if (target === from) return list
  const moved = visible.slice()
  const [item] = moved.splice(from, 1)
  moved.splice(target, 0, item)
  let k = 0
  return list.map(t => (t.hidden ? t : moved[k++]))
}

/** `list` with terminals `a` and `b` in each other's place. Returns `list` itself when either is
 *  missing or they are the same. */
export function swapInOrder<T extends Ordered>(list: T[], a: string, b: string): T[] {
  if (a === b) return list
  const ia = list.findIndex(t => t.id === a)
  const ib = list.findIndex(t => t.id === b)
  if (ia < 0 || ib < 0) return list
  const next = list.slice()
  next[ia] = list[ib]
  next[ib] = list[ia]
  return next
}

/** Where a terminal dragged from visible position `from` lands when it is dropped on the row at
 *  `over`: above that row (`after` false) or below it (`after` true). The answer is the position to
 *  pass to moveInVisibleOrder, which counts after the dragged row has left its old place. */
export function dropTargetIndex(from: number, over: number, after: boolean): number {
  const insertAt = after ? over + 1 : over
  return insertAt > from ? insertAt - 1 : insertAt
}

/** The visible terminal at Alt+`index + 1`, the number its sidebar row shows. */
export function visibleTerminalAt<T extends Ordered>(list: T[], index: number): T | undefined {
  return list.filter(t => !t.hidden)[index]
}

/** The next (`step` 1) or previous (`step` -1) visible terminal after `activeId`, wrapping round.
 *  With no active terminal, or a hidden one active, it starts from the first (or last). */
export function stepVisibleTerminal<T extends Ordered>(list: T[], activeId: string | null, step: 1 | -1): T | undefined {
  const visible = list.filter(t => !t.hidden)
  if (visible.length === 0) return undefined
  const at = visible.findIndex(t => t.id === activeId)
  if (at < 0) return step === 1 ? visible[0] : visible[visible.length - 1]
  return visible[(at + step + visible.length) % visible.length]
}

/** The split layout with panes `a` and `b` trading places. Every split, direction and ratio stays
 *  as it was, so a layout the user split by hand keeps its shape. Returns `tree` itself when either
 *  terminal is not in it, or `a` is `b`. */
export function swapInTree(tree: PaneNode | null, a: string, b: string): PaneNode | null {
  if (!tree || a === b || !inTree(tree, a) || !inTree(tree, b)) return tree
  const walk = (n: PaneNode): PaneNode => {
    if (n.type === 'terminal') {
      if (n.terminalId === a) return { type: 'terminal', terminalId: b }
      if (n.terminalId === b) return { type: 'terminal', terminalId: a }
      return n
    }
    return { ...n, children: [walk(n.children[0]), walk(n.children[1])] }
  }
  return walk(tree)
}

/** The split layout with its panes refilled in `order`: the panes, read left to right and top to
 *  bottom, show the terminals in the order the list has them. Every split, direction and ratio stays,
 *  so a pane moved in the list moves on screen without the layout changing shape. A pane whose
 *  terminal is not in `order` keeps its place. Returns `tree` itself when nothing changes. */
export function reflowTreeToOrder(tree: PaneNode | null, order: string[]): PaneNode | null {
  if (!tree) return tree
  const leaves = paneOrder(tree)
  const inTreeSet = new Set(leaves)
  const queue = order.filter(id => inTreeSet.has(id))
  const listed = new Set(queue)
  const fill = leaves.map(id => (listed.has(id) ? queue.shift()! : id))
  if (fill.every((id, i) => id === leaves[i])) return tree
  let k = 0
  const walk = (n: PaneNode): PaneNode => {
    if (n.type === 'terminal') {
      const id = fill[k++]
      return id === n.terminalId ? n : { type: 'terminal', terminalId: id }
    }
    return { ...n, children: [walk(n.children[0]), walk(n.children[1])] }
  }
  return walk(tree)
}

/** The split layout after terminal `id` moved in the list, whose visible order is now `order`. The
 *  pane goes right after the pane of the terminal now above it in the list (first, when it is now
 *  at the top), and only the panes between its old and new place shift by one. Worked out on the
 *  layout's own order, not the list's: a split adds its pane next to the one split, so a session
 *  from before 1.65.0 can hold the two in different orders, and the layout must not then reshuffle
 *  panes the user never moved. Returns `tree` itself when the terminal has no pane. */
export function moveInTree(tree: PaneNode | null, order: string[], id: string): PaneNode | null {
  if (!tree) return tree
  const panes = paneOrder(tree)
  if (!panes.includes(id)) return tree
  const placed = order.filter(x => panes.includes(x))
  const at = placed.indexOf(id)
  if (at < 0) return tree
  const rest = panes.filter(x => x !== id)
  const insertAt = at === 0 ? 0 : rest.indexOf(placed[at - 1]) + 1
  return reflowTreeToOrder(tree, [...rest.slice(0, insertAt), id, ...rest.slice(insertAt)])
}

/** The terminals in the layout's panes, left to right and top to bottom. */
export function paneOrder(tree: PaneNode | null): string[] {
  if (!tree) return []
  return tree.type === 'terminal' ? [tree.terminalId] : [...paneOrder(tree.children[0]), ...paneOrder(tree.children[1])]
}

function inTree(n: PaneNode, id: string): boolean {
  return n.type === 'terminal' ? n.terminalId === id : inTree(n.children[0], id) || inTree(n.children[1], id)
}

/** The drag-and-drop type a terminal row or pane header carries. A drag of anything else (a file
 *  dropped to paste its path, text) does not have it, so it never moves a terminal. */
export const TERMINAL_DRAG_TYPE = 'application/x-termpolis-terminal'

/** Whether a drag carries a terminal. */
export function isTerminalDrag(dt: DataTransfer | null | undefined): boolean {
  return !!dt && Array.from(dt.types ?? []).includes(TERMINAL_DRAG_TYPE)
}
