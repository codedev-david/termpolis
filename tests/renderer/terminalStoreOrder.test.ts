import { describe, it, expect, beforeEach } from 'vitest'
import { useTerminalStore, buildPaneTree } from '../../src/renderer/src/store/terminalStore'
import type { PaneNode, TerminalSession } from '../../src/renderer/src/types'

const initial = useTerminalStore.getState()
const term = (id: string, hidden = false): TerminalSession => ({
  id, name: id, color: '#fff', shellType: 'bash', cwd: '/', fontSize: 12, theme: 'default', fontFamily: 'monospace',
  ...(hidden ? { hidden: true } : {}),
})
const ids = () => useTerminalStore.getState().terminals.map(t => t.id)
const leaves = (n: PaneNode | null): string[] =>
  !n ? [] : n.type === 'terminal' ? [n.terminalId] : [...leaves(n.children[0]), ...leaves(n.children[1])]

beforeEach(() => {
  useTerminalStore.setState(initial, true)
  useTerminalStore.setState({ terminals: [term('a'), term('h', true), term('b'), term('c')], viewMode: 'tabs', paneTree: null })
})

describe('moveTerminal (1.65.0)', () => {
  it('reorders the list by visible position, hidden terminals keep their slots', () => {
    useTerminalStore.getState().moveTerminal('c', 0)
    expect(ids()).toEqual(['c', 'h', 'a', 'b'])
  })

  it('a move that changes nothing leaves the same array (no session save, no re-render)', () => {
    const before = useTerminalStore.getState().terminals
    useTerminalStore.getState().moveTerminal('a', 0)
    useTerminalStore.getState().moveTerminal('nope', 1)
    expect(useTerminalStore.getState().terminals).toBe(before)
  })

  it('in tab view it does not touch the pane tree', () => {
    const tree = buildPaneTree(['a', 'b', 'c'])
    useTerminalStore.setState({ paneTree: tree })
    useTerminalStore.getState().moveTerminal('a', 2)
    expect(useTerminalStore.getState().paneTree).toBe(tree)
  })

  it('in split view the panes refill in the new order and the layout keeps its shape', () => {
    const tree: PaneNode = {
      type: 'split', direction: 'vertical', ratio: 0.65,
      children: [{ type: 'terminal', terminalId: 'a' }, {
        type: 'split', direction: 'horizontal', ratio: 0.25,
        children: [{ type: 'terminal', terminalId: 'b' }, { type: 'terminal', terminalId: 'c' }],
      }],
    }
    useTerminalStore.setState({ viewMode: 'split', paneTree: tree })
    useTerminalStore.getState().moveTerminal('c', 0)
    const out = useTerminalStore.getState().paneTree!
    expect(leaves(out)).toEqual(['c', 'a', 'b'])
    expect(out.type === 'split' && out.ratio).toBe(0.65)
    const inner = out.type === 'split' ? out.children[1] : null
    expect(inner?.type === 'split' && inner.ratio).toBe(0.25)
  })
})

describe('moveTerminal after a split (1.65.0)', () => {
  it('a split pane moves with the list, and a move never reshuffles panes the user left alone', () => {
    useTerminalStore.setState({ viewMode: 'split', paneTree: buildPaneTree(['a', 'b', 'c']) })
    // A pre-1.65 split: the pane went next to a, but the list had it at the end.
    useTerminalStore.setState(s => ({ terminals: [...s.terminals, term('n')] }))
    useTerminalStore.getState().splitTerminal('a', 'vertical', 'n')
    expect(leaves(useTerminalStore.getState().paneTree)).toEqual(['a', 'n', 'b', 'c'])
    useTerminalStore.getState().moveTerminal('c', 0)
    expect(ids()).toEqual(['c', 'h', 'a', 'b', 'n'])
    // c goes first; n stays right after a, where the user put it.
    expect(leaves(useTerminalStore.getState().paneTree)).toEqual(['c', 'a', 'n', 'b'])
  })
})

describe('swapPanes (1.65.0)', () => {
  it('swaps two panes in the layout and their rows in the list', () => {
    useTerminalStore.setState({ viewMode: 'split', paneTree: buildPaneTree(['a', 'b', 'c']) })
    useTerminalStore.getState().swapPanes('a', 'c')
    expect(leaves(useTerminalStore.getState().paneTree)).toEqual(['c', 'b', 'a'])
    expect(ids()).toEqual(['c', 'h', 'b', 'a'])
  })

  it('a swap with a terminal that has no pane changes nothing', () => {
    const tree = buildPaneTree(['a', 'b'])
    useTerminalStore.setState({ viewMode: 'split', paneTree: tree })
    const before = useTerminalStore.getState().terminals
    useTerminalStore.getState().swapPanes('a', 'c')
    expect(useTerminalStore.getState().paneTree).toBe(tree)
    expect(useTerminalStore.getState().terminals).toBe(before)
  })
})

describe('split and close keep every visible terminal on screen (1.65.0 review)', () => {
  it('a split whose source pane closed while the shell started still gives the new terminal a pane', () => {
    useTerminalStore.setState({ viewMode: 'split', paneTree: buildPaneTree(['a', 'b', 'c']) })
    useTerminalStore.getState().removeTerminal('a')
    useTerminalStore.setState(s => ({ terminals: [...s.terminals, term('n')] }))
    useTerminalStore.getState().splitTerminal('a', 'vertical', 'n')
    expect(leaves(useTerminalStore.getState().paneTree)).toEqual(['b', 'c', 'n'])
    expect(useTerminalStore.getState().activeTerminalId).toBe('n')
  })

  it('closing the active terminal hands over to the bottom row of the list, not a hidden one behind it', () => {
    useTerminalStore.setState({ terminals: [term('a'), term('b'), term('w', true)], activeTerminalId: 'a' })
    useTerminalStore.getState().removeTerminal('a')
    expect(useTerminalStore.getState().activeTerminalId).toBe('b')
  })

  it('when only hidden terminals are left, the last of them takes over (as before)', () => {
    useTerminalStore.setState({ terminals: [term('a'), term('w', true)], activeTerminalId: 'a' })
    useTerminalStore.getState().removeTerminal('a')
    expect(useTerminalStore.getState().activeTerminalId).toBe('w')
    useTerminalStore.getState().removeTerminal('w')
    expect(useTerminalStore.getState().activeTerminalId).toBeNull()
  })
})
