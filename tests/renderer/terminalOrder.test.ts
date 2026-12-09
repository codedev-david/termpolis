import { describe, it, expect } from 'vitest'
import {
  moveInVisibleOrder, swapInOrder, dropTargetIndex, visibleTerminalAt, stepVisibleTerminal,
  swapInTree, reflowTreeToOrder, moveInTree, paneOrder, isTerminalDrag, TERMINAL_DRAG_TYPE,
} from '../../src/renderer/src/lib/terminalOrder'
import type { PaneNode } from '../../src/renderer/src/types'

const t = (id: string, hidden = false) => ({ id, hidden })
const ids = (l: { id: string }[]) => l.map(x => x.id)
const leaf = (id: string): PaneNode => ({ type: 'terminal', terminalId: id })
const split = (a: PaneNode, b: PaneNode, direction: 'horizontal' | 'vertical' = 'vertical', ratio = 0.5): PaneNode =>
  ({ type: 'split', direction, ratio, children: [a, b] })
const leaves = (n: PaneNode | null): string[] =>
  !n ? [] : n.type === 'terminal' ? [n.terminalId] : [...leaves(n.children[0]), ...leaves(n.children[1])]

describe('moveInVisibleOrder', () => {
  const list = [t('a'), t('b'), t('c'), t('d')]

  it('moves a terminal to the top, the bottom and between', () => {
    expect(ids(moveInVisibleOrder(list, 'c', 0))).toEqual(['c', 'a', 'b', 'd'])
    expect(ids(moveInVisibleOrder(list, 'a', 3))).toEqual(['b', 'c', 'd', 'a'])
    expect(ids(moveInVisibleOrder(list, 'a', 2))).toEqual(['b', 'c', 'a', 'd'])
  })

  it('clamps a position off either end, and truncates a fraction', () => {
    expect(ids(moveInVisibleOrder(list, 'b', -5))).toEqual(['b', 'a', 'c', 'd'])
    expect(ids(moveInVisibleOrder(list, 'b', 99))).toEqual(['a', 'c', 'd', 'b'])
    expect(ids(moveInVisibleOrder(list, 'd', 1.9))).toEqual(['a', 'd', 'b', 'c'])
  })

  it('returns the same list when nothing moves', () => {
    expect(moveInVisibleOrder(list, 'b', 1)).toBe(list)
    expect(moveInVisibleOrder(list, 'zz', 0)).toBe(list)
    expect(moveInVisibleOrder(list, 'a', NaN)).toBe(list)
    expect(moveInVisibleOrder(list, 'a', Infinity)).toBe(list)
  })

  it('counts visible terminals only, and hidden ones keep their slots', () => {
    const mixed = [t('a'), t('h1', true), t('b'), t('c'), t('h2', true)]
    // visible order a b c -> c a b; hidden stay at array positions 1 and 4
    expect(ids(moveInVisibleOrder(mixed, 'c', 0))).toEqual(['c', 'h1', 'a', 'b', 'h2'])
    expect(moveInVisibleOrder(mixed, 'h1', 0)).toBe(mixed)
  })
})

describe('swapInOrder', () => {
  const list = [t('a'), t('b'), t('c')]
  it('swaps two terminals', () => {
    expect(ids(swapInOrder(list, 'a', 'c'))).toEqual(['c', 'b', 'a'])
  })
  it('returns the same list for the same id or an unknown one', () => {
    expect(swapInOrder(list, 'a', 'a')).toBe(list)
    expect(swapInOrder(list, 'a', 'zz')).toBe(list)
    expect(swapInOrder(list, 'zz', 'a')).toBe(list)
  })
})

describe('dropTargetIndex', () => {
  it('dropping above or below a row further down', () => {
    // a dragged from 0 onto row 2: above -> lands at 1, below -> lands at 2
    expect(dropTargetIndex(0, 2, false)).toBe(1)
    expect(dropTargetIndex(0, 2, true)).toBe(2)
  })
  it('dropping above or below a row further up', () => {
    expect(dropTargetIndex(3, 1, false)).toBe(1)
    expect(dropTargetIndex(3, 1, true)).toBe(2)
  })
  it('dropping on itself stays put', () => {
    expect(dropTargetIndex(2, 2, false)).toBe(2)
    expect(dropTargetIndex(2, 2, true)).toBe(2)
  })
  it('agrees with moveInVisibleOrder for every drop', () => {
    const list = [t('a'), t('b'), t('c'), t('d')]
    for (let from = 0; from < 4; from++) {
      for (let over = 0; over < 4; over++) {
        for (const after of [false, true]) {
          const moved = ids(moveInVisibleOrder(list, list[from].id, dropTargetIndex(from, over, after)))
          // Expected: remove the dragged id, then insert it before/after the row it was dropped on.
          const rest = ids(list).filter(x => x !== list[from].id)
          const anchor = list[over].id
          let expected: string[]
          if (anchor === list[from].id) expected = ids(list)
          else {
            const at = rest.indexOf(anchor) + (after ? 1 : 0)
            expected = [...rest.slice(0, at), list[from].id, ...rest.slice(at)]
          }
          expect(moved).toEqual(expected)
        }
      }
    }
  })
})

describe('visibleTerminalAt / stepVisibleTerminal', () => {
  const list = [t('h', true), t('a'), t('b'), t('c')]
  it('Alt+n counts the rows the list shows', () => {
    expect(visibleTerminalAt(list, 0)?.id).toBe('a')
    expect(visibleTerminalAt(list, 2)?.id).toBe('c')
    expect(visibleTerminalAt(list, 3)).toBeUndefined()
  })
  it('steps forward and back, wrapping, skipping hidden', () => {
    expect(stepVisibleTerminal(list, 'a', 1)?.id).toBe('b')
    expect(stepVisibleTerminal(list, 'c', 1)?.id).toBe('a')
    expect(stepVisibleTerminal(list, 'a', -1)?.id).toBe('c')
  })
  it('with no active or a hidden active terminal, starts at an end', () => {
    expect(stepVisibleTerminal(list, null, 1)?.id).toBe('a')
    expect(stepVisibleTerminal(list, 'h', -1)?.id).toBe('c')
  })
  it('nothing visible: nothing to step to', () => {
    expect(stepVisibleTerminal([t('h', true)], 'h', 1)).toBeUndefined()
  })
})

describe('swapInTree', () => {
  const tree = split(leaf('a'), split(leaf('b'), leaf('c'), 'horizontal', 0.3), 'vertical', 0.7)
  it('swaps two panes and keeps every split, direction and ratio', () => {
    const out = swapInTree(tree, 'a', 'c')!
    expect(leaves(out)).toEqual(['c', 'b', 'a'])
    expect(out.type === 'split' && out.ratio).toBe(0.7)
    const inner = out.type === 'split' ? out.children[1] : null
    expect(inner?.type === 'split' && [inner.direction, inner.ratio]).toEqual(['horizontal', 0.3])
  })
  it('returns the tree itself when a pane is missing, or both are the same', () => {
    expect(swapInTree(tree, 'a', 'zz')).toBe(tree)
    expect(swapInTree(tree, 'zz', 'a')).toBe(tree)
    expect(swapInTree(tree, 'b', 'b')).toBe(tree)
    expect(swapInTree(null, 'a', 'b')).toBeNull()
  })
  it('swaps in a single-pane tree is a no-op', () => {
    const one = leaf('a')
    expect(swapInTree(one, 'a', 'b')).toBe(one)
  })
})

describe('reflowTreeToOrder', () => {
  const tree = split(leaf('a'), split(leaf('b'), leaf('c'), 'horizontal', 0.3), 'vertical', 0.7)
  it('refills the panes in list order, keeping the shape', () => {
    const out = reflowTreeToOrder(tree, ['c', 'a', 'b'])!
    expect(leaves(out)).toEqual(['c', 'a', 'b'])
    expect(out.type === 'split' && out.ratio).toBe(0.7)
  })
  it('returns the tree itself when the order already matches', () => {
    expect(reflowTreeToOrder(tree, ['a', 'b', 'c'])).toBe(tree)
    expect(reflowTreeToOrder(null, ['a'])).toBeNull()
  })
  it('a pane whose terminal is not in the order keeps its place', () => {
    // 'b' is not listed (e.g. hidden): it stays in the middle slot, a and c trade.
    expect(leaves(reflowTreeToOrder(tree, ['c', 'a']))).toEqual(['c', 'b', 'a'])
  })
  it('ignores listed terminals that have no pane', () => {
    expect(leaves(reflowTreeToOrder(tree, ['x', 'b', 'a', 'c']))).toEqual(['b', 'a', 'c'])
  })
})

describe('moveInTree', () => {
  // Panes a | (b / c) / d, read left to right, top to bottom: a b c d.
  const tree = split(leaf('a'), split(split(leaf('b'), leaf('c'), 'horizontal', 0.3), leaf('d'), 'horizontal', 0.6), 'vertical', 0.7)

  it('when list and layout agree, the layout follows the list exactly, shape kept', () => {
    const out = moveInTree(tree, ['d', 'a', 'b', 'c'], 'd')!
    expect(paneOrder(out)).toEqual(['d', 'a', 'b', 'c'])
    expect(out.type === 'split' && out.ratio).toBe(0.7)
    expect(paneOrder(moveInTree(tree, ['a', 'c', 'b', 'd'], 'c'))).toEqual(['a', 'c', 'b', 'd'])
    expect(paneOrder(moveInTree(tree, ['b', 'c', 'd', 'a'], 'a'))).toEqual(['b', 'c', 'd', 'a'])
  })

  it('when they disagree (a pre-1.65 session), only the moved pane changes place relative to the rest', () => {
    // Layout a b c d, list a c d b (an old split left b out of step). Moving d to the top of the
    // list puts d first; a, b and c keep their order among themselves.
    expect(paneOrder(moveInTree(tree, ['d', 'a', 'c', 'b'], 'd'))).toEqual(['d', 'a', 'b', 'c'])
    // Moving a below c: a goes right after c's pane; b keeps its place before c.
    expect(paneOrder(moveInTree(tree, ['c', 'a', 'd', 'b'], 'a'))).toEqual(['b', 'c', 'a', 'd'])
  })

  it('list terminals with no pane are skipped when finding the pane above', () => {
    expect(paneOrder(moveInTree(tree, ['x', 'd', 'a', 'b', 'c'], 'd'))).toEqual(['d', 'a', 'b', 'c'])
  })

  it('returns the tree itself when nothing moves or the terminal has no pane', () => {
    expect(moveInTree(tree, ['a', 'b', 'c', 'd'], 'a')).toBe(tree)
    expect(moveInTree(tree, ['x', 'a', 'b', 'c', 'd'], 'x')).toBe(tree)
    expect(moveInTree(tree, ['b', 'c', 'd'], 'a')).toBe(tree) // in the layout but not the order
    expect(moveInTree(null, ['a'], 'a')).toBeNull()
    expect(paneOrder(null)).toEqual([])
  })
})

describe('isTerminalDrag', () => {
  it('only a drag carrying the terminal type counts', () => {
    expect(isTerminalDrag({ types: [TERMINAL_DRAG_TYPE] } as unknown as DataTransfer)).toBe(true)
    expect(isTerminalDrag({ types: ['Files'] } as unknown as DataTransfer)).toBe(false)
    expect(isTerminalDrag({ types: undefined } as unknown as DataTransfer)).toBe(false)
    expect(isTerminalDrag(null)).toBe(false)
    expect(isTerminalDrag(undefined)).toBe(false)
  })
})
