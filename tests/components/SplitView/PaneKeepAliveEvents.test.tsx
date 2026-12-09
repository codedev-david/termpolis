import React from 'react'
import { render, fireEvent, createEvent, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { PaneNode } from '../../../src/renderer/src/types'
import { TERMINAL_DRAG_TYPE } from '../../../src/renderer/src/lib/terminalOrder'

// TYPEP95-2: with keep-alive a pane's terminal is rendered by TerminalHosts and only placed in the pane's DOM,
// so React sends its events up the React tree (TerminalHosts, App), never through the pane. Everything the
// pane did by listening for events from the terminal has to be a DOM listener. This is the audit's test list:
// the terminal here is the real portal, with a stand-in that stops drops like the real one does.
const h = vi.hoisted(() => ({
  state: {
    terminals: [] as any[],
    activeTerminalId: 't1',
  },
  setActiveTerminal: vi.fn(),
  swapPanes: vi.fn(),
  removeTerminal: vi.fn(),
  terminalDrops: vi.fn(),
  terminalClicks: vi.fn(),
}))

vi.mock('../../../src/renderer/src/components/TerminalPane/TerminalPane', () => ({
  TerminalPane: (props: any) => (
    <div
      data-testid={`terminal-pane-${props.terminalId}`}
      onClick={() => h.terminalClicks(props.terminalId)}
      onDragOver={e => { e.preventDefault(); e.stopPropagation() }}
      onDrop={e => { e.preventDefault(); e.stopPropagation(); h.terminalDrops(props.terminalId) }}
    >
      <button data-testid={`terminal-button-${props.terminalId}`} onClick={e => e.stopPropagation()} />
    </div>
  ),
}))
vi.mock('../../../src/renderer/src/lib/exportTerminal', () => ({
  extractBuffer: vi.fn(() => ''),
  generateFilename: vi.fn(() => 'export.txt'),
}))
vi.mock('../../../src/renderer/src/store/terminalStore', () => ({
  useTerminalStore: Object.assign(
    (selector: (s: any) => any) => selector({
      ...h.state, setActiveTerminal: h.setActiveTerminal, removeTerminal: h.removeTerminal,
      splitTerminal: vi.fn(), swapPanes: h.swapPanes,
    }),
    { getState: vi.fn(() => h.state), setState: vi.fn() },
  ),
}))

import { PaneRenderer } from '../../../src/renderer/src/components/SplitView/PaneRenderer'
import { TerminalHosts } from '../../../src/renderer/src/components/TerminalHosts/TerminalHosts'

const mk = (id: string) => ({ id, name: `Terminal ${id}`, color: '#22D3EE', shellType: 'bash', cwd: '/', fontSize: 14, theme: 'dark', fontFamily: 'monospace' })
const tree: PaneNode = {
  type: 'split', direction: 'vertical', ratio: 0.5,
  children: [{ type: 'terminal', terminalId: 't1' }, { type: 'terminal', terminalId: 't2' }],
}
const single = (id: string): PaneNode => ({ type: 'terminal', terminalId: id })
const ui = (node: PaneNode) => <><PaneRenderer node={node} /><TerminalHosts /></>
const pane = (id: string) => document.querySelector(`[data-pane="${id}"]`) as HTMLElement
const term = (id: string) => document.querySelector(`[data-testid="terminal-pane-${id}"]`) as HTMLElement
const overlay = (id: string) => pane(id)?.querySelector('[data-pane-drop]')
const dragData = (id: string | null, kind: 'terminal' | 'files' = 'terminal') => {
  const store: Record<string, string> = id ? { [TERMINAL_DRAG_TYPE]: id } : {}
  return {
    types: kind === 'terminal' ? [TERMINAL_DRAG_TYPE] : ['Files'],
    getData: (t: string) => store[t] ?? '', setData: (t: string, v: string) => { store[t] = v },
    dropEffect: 'none', effectAllowed: 'all',
  }
}
const fire = (kind: 'drop' | 'dragOver' | 'dragLeave', el: Element, dataTransfer?: unknown) =>
  fireEvent(el, createEvent[kind](el, dataTransfer ? { dataTransfer } : {}))

beforeEach(() => {
  vi.clearAllMocks()
  h.state.terminals = [mk('t1'), mk('t2'), mk('t3')]
  h.state.activeTerminalId = 't1'
  ;(window as any).termpolis = { killTerminal: vi.fn(), createTerminal: vi.fn(), exportTerminal: vi.fn() }
})

describe('pane events from a kept-alive terminal (TYPEP95-2 audit)', () => {
  it('clicking inside the terminal makes that pane the active one', () => {
    render(ui(tree))
    fireEvent.click(term('t2'))
    expect(h.setActiveTerminal).toHaveBeenCalledWith('t2')
    expect(h.terminalClicks).toHaveBeenCalledWith('t2') // the terminal still gets its own click
  })

  it('a click the terminal stops (its own buttons) does not activate the pane, and nor do the header buttons: as before', () => {
    render(ui(tree))
    // React listens on the portal's host too, so a stopPropagation inside the terminal ends the click there.
    fireEvent.click(document.querySelector('[data-testid="terminal-button-t2"]') as HTMLElement)
    expect(h.setActiveTerminal).not.toHaveBeenCalled()
    fireEvent.click(pane('t2').querySelector('button[aria-label^="Close"]') as HTMLElement)
    expect(h.setActiveTerminal).not.toHaveBeenCalled() // the header buttons stop their click
  })

  it('clicking the pane header still activates the pane', () => {
    render(ui(tree))
    fireEvent.click(document.querySelector('[data-pane-header="t2"]') as HTMLElement)
    expect(h.setActiveTerminal).toHaveBeenCalledWith('t2')
  })

  it('a click after the pane is gone (unmounted) activates nothing: the listener is removed', () => {
    const { unmount } = render(ui(tree))
    const body = term('t2').parentElement as HTMLElement
    const area = body.closest('[data-pane="t2"]')!.lastElementChild as HTMLElement
    unmount()
    h.setActiveTerminal.mockClear()
    fireEvent.click(area)
    expect(h.setActiveTerminal).not.toHaveBeenCalled()
  })

  it('a drop after the pane is gone (unmounted) swaps nothing: the listeners are removed', () => {
    const { unmount } = render(ui(tree))
    const el = pane('t2')
    unmount()
    fire('drop', el, dragData('t1'))
    fire('dragOver', el, dragData('t1'))
    expect(h.swapPanes).not.toHaveBeenCalled()
    expect(el.querySelector('[data-pane-drop]')).toBeNull()
  })

  it('each listener is added once and removed with the same capture flag on unmount', () => {
    const add = vi.spyOn(Element.prototype, 'addEventListener')
    const remove = vi.spyOn(Element.prototype, 'removeEventListener')
    const { unmount } = render(ui(single('t1')))
    const el = pane('t1')
    const mine = (calls: any[][], inst: any[]) =>
      calls.filter((c, i) => inst[i] === el && /^(dragover|dragleave|drop|click)$/.test(c[0])).map(c => `${c[0]}:${c[2] === true}`).sort()
    const added = mine(add.mock.calls, add.mock.contexts)
    unmount()
    const removed = mine(remove.mock.calls, remove.mock.contexts)
    expect(added).toEqual(['dragleave:false', 'dragover:true', 'drop:true'])
    expect(removed).toEqual(added)
    add.mockRestore(); remove.mockRestore()
  })

  it('a pane that goes and comes back is a new element and is listened to again', () => {
    const { rerender } = render(ui(tree))
    const old = pane('t2')
    h.state.terminals = h.state.terminals.filter(t => t.id !== 't2')
    rerender(ui(tree)) // the terminal is gone: the pane renders nothing
    expect(pane('t2')).toBeNull()
    h.state.terminals = [mk('t1'), mk('t2'), mk('t3')]
    rerender(ui(tree))
    expect(pane('t2')).not.toBe(old)
    fire('dragOver', term('t2'), dragData('t1'))
    expect(overlay('t2')).not.toBeNull()
    fire('drop', term('t2'), dragData('t1'))
    expect(h.swapPanes).toHaveBeenCalledWith('t1', 't2')
    fireEvent.click(term('t2'))
    expect(h.setActiveTerminal).toHaveBeenCalledWith('t2')
  })

  it('the same pane shown for another terminal swaps with that terminal', () => {
    const { rerender } = render(ui(single('t2')))
    rerender(ui(single('t3')))
    fire('drop', term('t3'), dragData('t1'))
    expect(h.swapPanes).toHaveBeenCalledWith('t1', 't3')
    expect(h.swapPanes).not.toHaveBeenCalledWith('t1', 't2')
    h.setActiveTerminal.mockClear()
    fireEvent.click(term('t3'))
    expect(h.setActiveTerminal).toHaveBeenCalledWith('t3')
    expect(h.setActiveTerminal).not.toHaveBeenCalledWith('t2')
  })

  it('shows the drop highlight over the terminal body, and a swap drop is stopped there', () => {
    render(ui(tree))
    const over = createEvent.dragOver(term('t2'), { dataTransfer: dragData('t1') })
    fireEvent(term('t2'), over)
    expect(overlay('t2')).not.toBeNull()
    expect(over.defaultPrevented).toBe(true)
    const drop = createEvent.drop(term('t2'), { dataTransfer: dragData('t1') })
    fireEvent(term('t2'), drop)
    expect(drop.defaultPrevented).toBe(true)
    expect(h.terminalDrops).not.toHaveBeenCalled() // never pasted as a file
  })

  it('a file or text drag over the terminal is left alone: no highlight, not prevented by the pane, and the terminal gets it', () => {
    render(ui(tree))
    const over = createEvent.dragOver(term('t2'), { dataTransfer: dragData(null, 'files') })
    fireEvent(term('t2'), over)
    expect(overlay('t2')).toBeNull()
    const drop = createEvent.drop(term('t2'), { dataTransfer: dragData(null, 'files') })
    fireEvent(term('t2'), drop)
    expect(h.terminalDrops).toHaveBeenCalledWith('t2') // pasted as before
    expect(h.swapPanes).not.toHaveBeenCalled()
    const bare = createEvent.drop(term('t2'), {})
    fireEvent(term('t2'), bare) // no dataTransfer at all
    expect(h.swapPanes).not.toHaveBeenCalled()
  })

  it('a drag leaving the pane for outside takes the highlight away, even when over the terminal', () => {
    render(ui(tree))
    fire('dragOver', term('t2'), dragData('t1'))
    const leave = createEvent.dragLeave(term('t2'), {})
    Object.defineProperty(leave, 'relatedTarget', { value: term('t2') })
    fireEvent(pane('t2'), leave)
    expect(overlay('t2')).not.toBeNull()
    const out = createEvent.dragLeave(pane('t2'), {})
    Object.defineProperty(out, 'relatedTarget', { value: document.body })
    fireEvent(pane('t2'), out)
    expect(overlay('t2')).toBeNull()
  })
})
