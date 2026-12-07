// TerminalHosts (TYPEP95-2 keep-alive): the slot bookkeeping, with the pane itself replaced by a marker.
import React from 'react'
import { render, act, cleanup } from '@testing-library/react'
import { describe, it, expect, vi, afterEach } from 'vitest'

vi.mock('../../src/renderer/src/components/TerminalPane/TerminalPane', () => ({
  TerminalPane: (p: { terminalId: string; isVisible: boolean; parked?: boolean }) => (
    <div data-testid={`pane-${p.terminalId}`} data-visible={String(p.isVisible)} data-parked={String(!!p.parked)} />
  ),
}))
vi.mock('../../src/renderer/src/lib/paneCommands', () => ({ splitPane: vi.fn() }))

import { useTerminalStore } from '../../src/renderer/src/store/terminalStore'
import { TerminalHosts, TerminalSlot } from '../../src/renderer/src/components/TerminalHosts/TerminalHosts'

afterEach(() => {
  cleanup()
  useTerminalStore.setState({ terminals: [] })
})

describe('TerminalHosts: a terminal in two slots at once', () => {
  it('the newer slot keeps the pane when the older one goes: no park, still on screen', () => {
    act(() => { useTerminalStore.setState({ terminals: [{ id: 't1', name: 't1', shellType: 'bash', cwd: '/' }] as never }) })
    const both = (withOld: boolean) => (
      <>
        {withOld && <div data-testid="old"><TerminalSlot terminalId="t1" visible /></div>}
        <div data-testid="new"><TerminalSlot terminalId="t1" visible /></div>
        <TerminalHosts />
      </>
    )
    const view = render(both(true))
    const pane = view.getByTestId('pane-t1')
    expect(view.getByTestId('new').contains(pane)).toBe(true)
    view.rerender(both(false))
    expect(view.getByTestId('new').contains(view.getByTestId('pane-t1'))).toBe(true)
    expect(view.getByTestId('pane-t1').dataset.parked).toBe('false')
    expect(view.getByTestId('pane-t1').dataset.visible).toBe('true')
    expect(document.querySelector('[data-terminal-parking]')?.childElementCount).toBe(0)
  })
})
