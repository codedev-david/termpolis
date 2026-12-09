// 1.65.0 review: a reorder in the sidebar must not move tab view's pane nodes. A moved node loses its
// scroll position and xterm doesn't restore it, so the next wheel turn jumped to the top of the
// scrollback. TabView renders in a fixed order instead; only the list's order changes.
import React from 'react'
import { render, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../../src/renderer/src/components/TerminalPane/TerminalPane', () => ({
  TerminalPane: (props: { terminalId: string; isVisible: boolean }) => (
    <div data-pane-id={props.terminalId} data-visible={String(props.isVisible)} />
  ),
}))

import { TabView } from '../../src/renderer/src/components/TabView/TabView'
import { TerminalHosts } from '../../src/renderer/src/components/TerminalHosts/TerminalHosts'
import { useTerminalStore } from '../../src/renderer/src/store/terminalStore'
import type { TerminalSession } from '../../src/renderer/src/types'

const initial = useTerminalStore.getState()
const term = (id: string, hidden = false): TerminalSession => ({
  id, name: id, color: '#fff', shellType: 'bash', cwd: '/', fontSize: 12, theme: 'default', fontFamily: 'monospace',
  ...(hidden ? { hidden: true } : {}),
})
const nodes = (c: HTMLElement) => Array.from(c.querySelectorAll<HTMLElement>('[data-pane-id]'))

beforeEach(() => {
  useTerminalStore.setState(initial, true)
  useTerminalStore.setState({ terminals: [term('c'), term('a'), term('h', true), term('b')], activeTerminalId: 'a', viewMode: 'tabs' })
})

describe('TabView pane order (1.65.0)', () => {
  it('moving terminals in the list leaves every pane node where it was', () => {
    const { container } = render(<><TabView /><TerminalHosts /></>)
    const before = nodes(container)
    expect(before.map(n => n.dataset.paneId)).toEqual(['c', 'a', 'b']) // the list's order when first shown
    act(() => { useTerminalStore.getState().moveTerminal('b', 0) })
    act(() => { useTerminalStore.getState().moveTerminal('c', 2) })
    const after = nodes(container)
    expect(after).toHaveLength(3)
    after.forEach((n, i) => expect(n).toBe(before[i]))
  })

  it('still shows only the active terminal, and a new terminal gets a pane without moving the others', () => {
    const { container } = render(<><TabView /><TerminalHosts /></>)
    const before = nodes(container)
    act(() => { useTerminalStore.getState().addTerminal(term('0')) })
    const after = nodes(container)
    expect(after.map(n => n.dataset.paneId)).toEqual(['c', 'a', 'b', '0']) // creation order: the new one last
    expect(after.slice(0, 3).every((n, i) => n === before[i])).toBe(true)
    expect(after.filter(n => n.dataset.visible === 'true').map(n => n.dataset.paneId)).toEqual(['0'])
  })

  it('a new terminal goes last even after a reorder, a closed one leaves no gap, and a shown-again one goes last', () => {
    const { container } = render(<><TabView /><TerminalHosts /></>)
    act(() => { useTerminalStore.getState().moveTerminal('b', 0) })
    act(() => { useTerminalStore.getState().addTerminal(term('z')) })
    expect(nodes(container).map(n => n.dataset.paneId)).toEqual(['c', 'a', 'b', 'z'])
    act(() => { useTerminalStore.getState().removeTerminal('a') })
    expect(nodes(container).map(n => n.dataset.paneId)).toEqual(['c', 'b', 'z'])
    act(() => { useTerminalStore.setState(s => ({ terminals: s.terminals.map(t => (t.id === 'h' ? { ...t, hidden: false } : t)) })) })
    expect(nodes(container).map(n => n.dataset.paneId)).toEqual(['c', 'b', 'z', 'h'])
  })
})
