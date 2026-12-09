import React from 'react'
import { render, fireEvent, createEvent, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { PaneNode } from '../../../src/renderer/src/types'
import { TERMINAL_DRAG_TYPE } from '../../../src/renderer/src/lib/terminalOrder'

// The terminal stands in for xterm, and like the real one it takes every drop as files to paste and
// stops it there: the pane swap must still see a pane dragged onto it (capture phase).
const terminalDrops = vi.fn()
vi.mock('../../../src/renderer/src/components/TerminalPane/TerminalPane', () => ({
  TerminalPane: (props: any) => (
    <div
      data-testid={`terminal-pane-${props.terminalId}`}
      onDragOver={e => { e.preventDefault(); e.stopPropagation() }}
      onDrop={e => { e.preventDefault(); e.stopPropagation(); terminalDrops(props.terminalId) }}
    />
  ),
}))
vi.mock('../../../src/renderer/src/lib/exportTerminal', () => ({
  extractBuffer: vi.fn(() => ''),
  generateFilename: vi.fn(() => 'export.txt'),
}))

const mockSwapPanes = vi.fn()
const terminals = ['t1', 't2', 't3'].map(id => ({
  id, name: `Terminal ${id}`, color: '#22D3EE', shellType: 'bash', cwd: '/', fontSize: 14, theme: 'dark', fontFamily: 'monospace',
}))
vi.mock('../../../src/renderer/src/store/terminalStore', () => ({
  useTerminalStore: Object.assign(
    (selector: (s: any) => any) => selector({
      terminals, activeTerminalId: 't1',
      setActiveTerminal: vi.fn(), removeTerminal: vi.fn(), splitTerminal: vi.fn(), swapPanes: mockSwapPanes,
    }),
    { getState: vi.fn(() => ({ terminals, activeTerminalId: 't1' })), setState: vi.fn() },
  ),
}))

import { PaneRenderer } from '../../../src/renderer/src/components/SplitView/PaneRenderer'
// Since keep-alive (TYPEP95-2) the terminal is not a child of the pane: TerminalHosts renders it into a host
// that the pane's slot holds, so a drop on the terminal reaches the pane through the DOM, not through React.
import { TerminalHosts } from '../../../src/renderer/src/components/TerminalHosts/TerminalHosts'
const renderPanes = () => render(<><PaneRenderer node={tree} /><TerminalHosts /></>)

function dragData(id: string | null, kind: 'terminal' | 'files' = 'terminal') {
  const store: Record<string, string> = id ? { [TERMINAL_DRAG_TYPE]: id } : {}
  return {
    types: kind === 'terminal' ? [TERMINAL_DRAG_TYPE] : ['Files'],
    getData: (t: string) => store[t] ?? '',
    setData: (t: string, v: string) => { store[t] = v },
    dropEffect: 'none', effectAllowed: 'all',
  }
}
// jsdom has no DragEvent: relatedTarget in an init dict never reaches the event.
function fire(kind: 'drop' | 'dragOver' | 'dragLeave' | 'dragStart' | 'dragEnd', el: Element, dataTransfer?: unknown, relatedTarget?: unknown) {
  const ev = createEvent[kind](el, dataTransfer ? { dataTransfer } : {})
  if (relatedTarget !== undefined) Object.defineProperty(ev, 'relatedTarget', { value: relatedTarget })
  fireEvent(el, ev)
}

const tree: PaneNode = {
  type: 'split', direction: 'vertical', ratio: 0.5,
  children: [
    { type: 'terminal', terminalId: 't1' },
    { type: 'split', direction: 'horizontal', ratio: 0.5, children: [
      { type: 'terminal', terminalId: 't2' }, { type: 'terminal', terminalId: 't3' },
    ] },
  ],
}
const header = (id: string) => document.querySelector(`[data-pane-header="${id}"]`) as HTMLElement
const pane = (id: string) => document.querySelector(`[data-pane="${id}"]`) as HTMLElement
const term = (id: string) => document.querySelector(`[data-testid="terminal-pane-${id}"]`) as HTMLElement
const overlay = (id: string) => pane(id).querySelector('[data-pane-drop]')

beforeEach(() => {
  vi.clearAllMocks()
  ;(window as any).termpolis = { killTerminal: vi.fn(), createTerminal: vi.fn(), exportTerminal: vi.fn() }
})

describe('split view pane swap (1.65.0)', () => {
  it("each pane's header is a drag handle carrying its terminal id", () => {
    renderPanes()
    expect(header('t2').getAttribute('draggable')).toBe('true')
    expect(header('t2').title).toMatch(/swap/i)
    const dt = dragData(null)
    fire('dragStart', header('t2'), dt)
    expect(dt.getData(TERMINAL_DRAG_TYPE)).toBe('t2')
    expect(dt.effectAllowed).toBe('move')
  })

  it('dropping a header onto another pane swaps the two, even over the terminal itself', () => {
    renderPanes()
    fire('dragOver', term('t3'), dragData('t1'))
    expect(overlay('t3')).not.toBeNull()
    fire('drop', term('t3'), dragData('t1'))
    expect(mockSwapPanes).toHaveBeenCalledWith('t1', 't3')
    expect(terminalDrops).not.toHaveBeenCalled()
    expect(overlay('t3')).toBeNull()
  })

  it('dropping a pane on itself, or a drag with no id, swaps nothing', () => {
    renderPanes()
    fire('drop', pane('t2'), dragData('t2'))
    fire('drop', pane('t2'), dragData(''))
    expect(mockSwapPanes).not.toHaveBeenCalled()
  })

  it('a file dropped on a pane still reaches the terminal to be pasted', () => {
    renderPanes()
    fire('dragOver', term('t2'), dragData(null, 'files'))
    expect(overlay('t2')).toBeNull()
    fire('drop', term('t2'), dragData(null, 'files'))
    expect(terminalDrops).toHaveBeenCalledWith('t2')
    expect(mockSwapPanes).not.toHaveBeenCalled()
  })

  it('a highlight on another pane goes when the drag ends anywhere (dropped elsewhere or Esc)', () => {
    renderPanes()
    fire('dragOver', pane('t3'), dragData('t1'))
    expect(overlay('t3')).not.toBeNull()
    act(() => { window.dispatchEvent(new Event('dragend')) })
    expect(overlay('t3')).toBeNull()
    fire('dragOver', pane('t3'), dragData('t1'))
    act(() => { window.dispatchEvent(new Event('drop')) })
    expect(overlay('t3')).toBeNull()
  })

  it('a drag starting on something inside the header is not a pane drag', () => {
    renderPanes()
    const dt = dragData(null)
    fire('dragStart', header('t2').querySelector('span') as HTMLElement, dt)
    expect(dt.getData(TERMINAL_DRAG_TYPE)).toBe('')
  })

  it('the highlight goes when the drag leaves the pane or ends, not when it moves inside', () => {
    renderPanes()
    fire('dragOver', pane('t2'), dragData('t1'))
    fire('dragOver', pane('t2'), dragData('t1')) // already showing: stays one overlay
    expect(pane('t2').querySelectorAll('[data-pane-drop]')).toHaveLength(1)
    fire('dragLeave', pane('t2'), undefined, term('t2'))
    expect(overlay('t2')).not.toBeNull()
    fire('dragLeave', pane('t2'), undefined, document.body)
    expect(overlay('t2')).toBeNull()
    fire('dragOver', pane('t2'), dragData('t2'))
    fire('dragEnd', header('t2'))
    expect(overlay('t2')).toBeNull()
  })
})
