// 1.65.0: a TerminalTab with no reorder handlers (any caller but the sidebar list) still drags and
// drops without throwing, and shows no Position row in its popover.
import React from 'react'
import { render, fireEvent, screen } from '@testing-library/react'
import { describe, it, expect, vi } from 'vitest'
vi.mock('../../../src/renderer/src/components/Sidebar/TerminalGitDot', () => ({ TerminalGitDot: () => null }))
import { TerminalTab } from '../../../src/renderer/src/components/Sidebar/TerminalTab'
import { TERMINAL_DRAG_TYPE } from '../../../src/renderer/src/lib/terminalOrder'

const t = { id: 't1', name: 'One', color: '#fff', shellType: 'bash' as const, cwd: '/', fontSize: 14, theme: 'dark', fontFamily: 'mono' }
const dt = (id: string) => ({ types: [TERMINAL_DRAG_TYPE], getData: () => id, setData: vi.fn(), dropEffect: 'none', effectAllowed: 'all' })

describe('TerminalTab without reorder handlers', () => {
  it('drag over, drop and drag end are harmless', () => {
    render(<TerminalTab terminal={t as any} index={0} isActive={false} onClick={vi.fn()} onClose={vi.fn()} onUpdate={vi.fn()} />)
    const row = document.querySelector('[data-terminal-row="t1"]') as HTMLElement
    expect(() => {
      fireEvent.dragOver(row, { dataTransfer: dt('t2') })
      fireEvent.drop(row, { dataTransfer: dt('t2') })
      fireEvent.dragEnd(row)
    }).not.toThrow()
    expect(document.querySelector('[data-drop-mark]')).toBeNull()
  })

  it('the popover has no Position row', () => {
    render(<TerminalTab terminal={t as any} index={0} isActive={false} onClick={vi.fn()} onClose={vi.fn()} onUpdate={vi.fn()} />)
    fireEvent.contextMenu(document.querySelector('[data-terminal-row="t1"]') as HTMLElement)
    expect(screen.getByDisplayValue('One')).toBeInTheDocument()
    expect(screen.queryByText('Position in list')).toBeNull()
  })

  it('with a count but no onMove, still no Position row', () => {
    render(<TerminalTab terminal={t as any} index={0} count={3} isActive={false} onClick={vi.fn()} onClose={vi.fn()} onUpdate={vi.fn()} />)
    fireEvent.contextMenu(document.querySelector('[data-terminal-row="t1"]') as HTMLElement)
    expect(screen.queryByText('Position in list')).toBeNull()
  })
})
