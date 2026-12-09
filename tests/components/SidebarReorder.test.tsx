import React from 'react'
import { render, screen, fireEvent, createEvent, waitFor, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'

const mockSetActiveTerminal = vi.fn()
const mockSetShowSettings = vi.fn()
const mockToggleViewMode = vi.fn()
const mockSetSidebarCollapsed = vi.fn()
const mockAddTerminal = vi.fn()
const mockRemoveTerminal = vi.fn()
const mockUpdateTerminal = vi.fn()
const mockMoveTerminal = vi.fn()
const mockSetWorkflows = vi.fn()

let mockState: Record<string, any> = {}

function getDefaultState() {
  return {
    terminals: [],
    activeTerminalId: null,
    viewMode: 'tabs' as const,
    showSettings: false,
    defaultShell: 'bash',
    sidebarCollapsed: false,
    swarmActive: false,
    swarmAgents: [],
    workspaces: [],
    aiProfiles: [],
    workflows: [],
    activeRuns: {},
    addTerminal: mockAddTerminal,
    removeTerminal: mockRemoveTerminal,
    updateTerminal: mockUpdateTerminal,
    moveTerminal: mockMoveTerminal,
    setActiveTerminal: mockSetActiveTerminal,
    toggleViewMode: mockToggleViewMode,
    setShowSettings: mockSetShowSettings,
    setSidebarCollapsed: mockSetSidebarCollapsed,
    setWorkflows: mockSetWorkflows,
  }
}

beforeAll(() => {
  ;(window as any).termpolis = {
    detectAgents: vi.fn().mockResolvedValue({ success: true, data: {} }),
    getAvailableShells: vi.fn().mockResolvedValue({ success: true, data: [] }),
    getOllamaPath: vi.fn().mockResolvedValue({ success: true, data: null }),
    pickDirectory: vi.fn().mockResolvedValue({ success: true, data: '/tmp/test' }),
    createTerminal: vi.fn().mockResolvedValue({ success: true }),
    writeToTerminal: vi.fn(),
    killTerminal: vi.fn().mockResolvedValue({ success: true }),
    loadSession: vi.fn().mockResolvedValue({ success: true, data: { terminals: [], workspaces: [] } }),
    saveSession: vi.fn(),
    listWorkflows: vi.fn().mockResolvedValue({ success: true, data: [] }),
    readWorkflow: vi.fn().mockResolvedValue({ success: false, error: 'not found' }),
    onWorkflowRunEvent: vi.fn(() => vi.fn()),
  }
  ;(window as any).swarmAPI = {
    getMessages: vi.fn().mockResolvedValue({ success: true, data: [] }),
    getTasks: vi.fn().mockResolvedValue({ success: true, data: [] }),
    sendMessage: vi.fn().mockResolvedValue({ success: true }),
    createTask: vi.fn().mockResolvedValue({ success: true }),
    clear: vi.fn().mockResolvedValue({ success: true }),
  }
})

beforeEach(() => {
  vi.clearAllMocks()
  mockState = getDefaultState()
})

vi.mock('../../src/renderer/src/store/terminalStore', () => ({
  useTerminalStore: Object.assign(
    (selector?: any) => {
      const state = mockState
      return selector ? selector(state) : state
    },
    {
      getState: vi.fn(() => mockState),
      setState: vi.fn(),
    },
  ),
}))

vi.mock('../../src/renderer/src/components/Sidebar/WorkspaceList', () => ({
  WorkspaceList: () => <div data-testid="workspace-list">Workspaces</div>,
}))
vi.mock('../../src/renderer/src/components/Sidebar/AIProfiles', () => ({
  AIProfiles: () => <div data-testid="ai-profiles">AI Agents</div>,
}))
vi.mock('../../src/renderer/src/components/Sidebar/AddTerminalModal', () => ({
  AddTerminalModal: ({ onCreate, onCancel }: any) => (
    <div data-testid="add-terminal-modal">
      <button data-testid="modal-create" onClick={() => onCreate({ name: 'New', shellType: 'bash', color: '#fff' })}>Create</button>
      <button data-testid="modal-cancel" onClick={onCancel}>Cancel</button>
    </div>
  ),
}))
vi.mock('../../src/renderer/src/components/PromptTemplates/PromptTemplates', () => ({
  PromptTemplates: ({ onClose }: any) => <div data-testid="prompt-templates"><button onClick={onClose}>Close Prompts</button></div>,
}))
vi.mock('../../src/renderer/src/components/SwarmDashboard/SwarmDashboard', () => ({
  SwarmDashboard: ({ onClose, initialCwd }: any) => (
    <div data-testid="swarm-dashboard" data-cwd={initialCwd}>
      <button onClick={onClose}>Close Swarm</button>
    </div>
  ),
}))
vi.mock('../../src/renderer/src/components/GitPanel/GitPanel', () => ({
  GitPanel: ({ onClose }: any) => <div data-testid="git-panel"><button onClick={onClose}>Close Git</button></div>,
}))
vi.mock('../../src/renderer/src/lib/homedir', () => ({
  getHomedir: vi.fn().mockResolvedValue('/home/user'),
}))
vi.mock('../../src/renderer/src/lib/terminalDefaults', () => ({
  getTerminalDefaults: () => ({ fontSize: 14, theme: 'dark', fontFamily: 'monospace' }),
}))

vi.mock('../../src/renderer/src/components/Sidebar/TerminalGitDot', () => ({ TerminalGitDot: () => null }))

import { Sidebar } from '../../src/renderer/src/components/Sidebar/Sidebar'
import { TERMINAL_DRAG_TYPE } from '../../src/renderer/src/lib/terminalOrder'

// jsdom has no DataTransfer: a stand-in carrying what a real drag would. `kind: 'files'` is a file
// dragged in from the desktop, which the list must leave alone.
function dragData(id: string | null, kind: 'terminal' | 'files' = 'terminal') {
  const store: Record<string, string> = id ? { [TERMINAL_DRAG_TYPE]: id } : {}
  return {
    types: kind === 'terminal' ? [TERMINAL_DRAG_TYPE] : ['Files'],
    getData: (t: string) => store[t] ?? '',
    setData: (t: string, v: string) => { store[t] = v },
    dropEffect: 'none', effectAllowed: 'all',
  }
}
// jsdom has no DragEvent, so clientY and relatedTarget in an init dict never reach the event: set
// them on the created event directly.
type DragKind = 'drop' | 'dragOver' | 'dragLeave' | 'dragStart'
function fire(kind: DragKind, el: Element, init: { dataTransfer?: unknown; clientY?: number; relatedTarget?: unknown }) {
  const { clientY, relatedTarget, ...rest } = init
  const ev = createEvent[kind](el, rest)
  if (clientY !== undefined) Object.defineProperty(ev, 'clientY', { value: clientY })
  if (relatedTarget !== undefined) Object.defineProperty(ev, 'relatedTarget', { value: relatedTarget })
  fireEvent(el, ev)
  return ev
}
const term = (id: string, hidden = false) => ({
  id, name: `Term ${id}`, color: '#22D3EE', shellType: 'bash', cwd: '/', fontSize: 14, theme: 'dark', fontFamily: 'monospace',
  ...(hidden ? { hidden: true } : {}),
})
const row = (id: string) => document.querySelector(`[data-terminal-row="${id}"]`) as HTMLElement
const mark = () => document.querySelector('[data-drop-mark]')
// jsdom rows measure 0 tall at y=0: clientY 0 is the top half (drop above), anything below is the lower half.
const ABOVE = { clientY: 0 }
const BELOW = { clientY: 10 }

describe('Sidebar terminal reorder (1.65.0)', () => {
  beforeEach(() => {
    mockState = { ...getDefaultState(), terminals: [term('a'), term('h', true), term('b'), term('c'), term('d')] }
  })

  it('every visible row is draggable and starting a drag carries its terminal id', () => {
    render(<Sidebar />)
    expect(row('h')).toBeNull()
    expect(row('a').getAttribute('draggable')).toBe('true')
    const dt = dragData(null)
    fire('dragStart', row('c'), { dataTransfer: dt })
    expect(dt.getData(TERMINAL_DRAG_TYPE)).toBe('c')
    expect(dt.effectAllowed).toBe('move')
  })

  it('dropping a row above or below another moves it to that visible position', () => {
    render(<Sidebar />)
    // d (visible index 3) dropped above a (index 0): goes to the top.
    fire('drop', row('a'), { dataTransfer: dragData('d'), ...ABOVE })
    expect(mockMoveTerminal).toHaveBeenLastCalledWith('d', 0)
    // a (index 0) dropped below c (index 2): lands at index 2.
    fire('drop', row('c'), { dataTransfer: dragData('a'), ...BELOW })
    expect(mockMoveTerminal).toHaveBeenLastCalledWith('a', 2)
    // a dropped above c: lands at index 1.
    fire('drop', row('c'), { dataTransfer: dragData('a'), ...ABOVE })
    expect(mockMoveTerminal).toHaveBeenLastCalledWith('a', 1)
  })

  it('shows a drop line above or below the row under the drag, and clears it when the drag ends', () => {
    render(<Sidebar />)
    fire('dragOver', row('b'), { dataTransfer: dragData('d'), ...ABOVE })
    expect(row('b').querySelector('[data-drop-mark]')?.getAttribute('data-drop-mark')).toBe('before')
    fire('dragOver', row('b'), { dataTransfer: dragData('d'), ...BELOW })
    expect(row('b').querySelector('[data-drop-mark]')?.getAttribute('data-drop-mark')).toBe('after')
    // Same side again: nothing changes.
    fire('dragOver', row('b'), { dataTransfer: dragData('d'), ...BELOW })
    expect(document.querySelectorAll('[data-drop-mark]')).toHaveLength(1)
    fireEvent.dragEnd(row('d'))
    expect(mark()).toBeNull()
  })

  it('a drop below the last row sends the terminal to the bottom', () => {
    render(<Sidebar />)
    const list = document.querySelector('[data-terminal-list]') as HTMLElement
    fire('dragOver', list, { dataTransfer: dragData('a') })
    expect(row('d').querySelector('[data-drop-mark]')?.getAttribute('data-drop-mark')).toBe('after')
    fire('drop', list, { dataTransfer: dragData('a') })
    expect(mockMoveTerminal).toHaveBeenLastCalledWith('a', 3)
    expect(mark()).toBeNull()
  })

  it('a drop in the empty space under the list sends the terminal to the bottom too', () => {
    render(<Sidebar />)
    const end = screen.getByTestId('sidebar-list-end')
    fire('dragOver', end, { dataTransfer: dragData('b') })
    expect(row('d').querySelector('[data-drop-mark]')?.getAttribute('data-drop-mark')).toBe('after')
    fire('drop', end, { dataTransfer: dragData('b') })
    expect(mockMoveTerminal).toHaveBeenLastCalledWith('b', 3)
    expect(mark()).toBeNull()
  })

  it('leaving the list clears the drop line; moving inside it does not', () => {
    render(<Sidebar />)
    const list = document.querySelector('[data-terminal-list]') as HTMLElement
    fire('dragOver', list, { dataTransfer: dragData('a') })
    fire('dragLeave', list, { relatedTarget: row('b') })
    expect(mark()).not.toBeNull()
    fire('dragLeave', list, { relatedTarget: document.body })
    expect(mark()).toBeNull()
  })

  it('the drop line goes when a drag that started elsewhere ends anywhere (dropped or Esc)', () => {
    render(<Sidebar />)
    fire('dragOver', row('b'), { dataTransfer: dragData('d'), ...BELOW })
    expect(mark()).not.toBeNull()
    act(() => { window.dispatchEvent(new Event('dragend')) })
    expect(mark()).toBeNull()
    fire('dragOver', row('b'), { dataTransfer: dragData('d'), ...BELOW })
    act(() => { window.dispatchEvent(new Event('drop')) })
    expect(mark()).toBeNull()
  })

  it('text dragged inside the popover (a portal of the row) is not a terminal drag', () => {
    render(<Sidebar />)
    fireEvent.contextMenu(row('b'))
    const input = screen.getByDisplayValue('Term b')
    const dt = dragData(null)
    fire('dragStart', input, { dataTransfer: dt })
    expect(dt.getData(TERMINAL_DRAG_TYPE)).toBe('')
  })

  it('the open popover is no drop target: no drop line, and a drop on it moves nothing', () => {
    render(<Sidebar />)
    fireEvent.contextMenu(row('b'))
    const input = screen.getByDisplayValue('Term b')
    const over = fire('dragOver', input, { dataTransfer: dragData('d'), ...BELOW })
    expect(over.defaultPrevented).toBe(false)
    expect(mark()).toBeNull()
    fire('drop', input, { dataTransfer: dragData('d'), ...BELOW })
    expect(mockMoveTerminal).not.toHaveBeenCalled()
  })

  it('a file or text dragged over the list is ignored', () => {
    render(<Sidebar />)
    const list = document.querySelector('[data-terminal-list]') as HTMLElement
    fire('dragOver', row('a'), { dataTransfer: dragData(null, 'files') })
    fire('drop', row('a'), { dataTransfer: dragData(null, 'files') })
    fire('dragOver', list, { dataTransfer: dragData(null, 'files') })
    fire('drop', list, { dataTransfer: dragData(null, 'files') })
    expect(mark()).toBeNull()
    expect(mockMoveTerminal).not.toHaveBeenCalled()
  })

  it('a terminal drag with no id, or one from outside this list, moves nothing', () => {
    render(<Sidebar />)
    const list = document.querySelector('[data-terminal-list]') as HTMLElement
    fire('drop', row('a'), { dataTransfer: dragData('') })
    fire('drop', row('a'), { dataTransfer: dragData('h') }) // hidden: not a row here
    fire('drop', list, { dataTransfer: dragData('') })
    expect(mockMoveTerminal).not.toHaveBeenCalled()
  })

  it('an empty list ignores a drag over it', () => {
    mockState = { ...getDefaultState(), terminals: [] }
    render(<Sidebar />)
    const list = document.querySelector('[data-terminal-list]') as HTMLElement
    fire('dragOver', list, { dataTransfer: dragData('a') })
    expect(mark()).toBeNull()
  })

  it("the right-click popover's Move buttons move the row at once", () => {
    render(<Sidebar />)
    fireEvent.contextMenu(row('b'))
    expect(screen.getByText('Position in list')).toBeInTheDocument()
    fireEvent.click(screen.getByLabelText('Move to top'))
    expect(mockMoveTerminal).toHaveBeenLastCalledWith('b', 0)
    fireEvent.click(screen.getByLabelText('Move up'))
    expect(mockMoveTerminal).toHaveBeenLastCalledWith('b', 0)
    fireEvent.click(screen.getByLabelText('Move down'))
    expect(mockMoveTerminal).toHaveBeenLastCalledWith('b', 2)
    fireEvent.click(screen.getByLabelText('Move to bottom'))
    expect(mockMoveTerminal).toHaveBeenLastCalledWith('b', 3)
  })

  it('Move buttons are disabled at the ends of the list', () => {
    render(<Sidebar />)
    fireEvent.contextMenu(row('a'))
    expect(screen.getByLabelText('Move to top')).toBeDisabled()
    expect(screen.getByLabelText('Move up')).toBeDisabled()
    expect(screen.getByLabelText('Move down')).not.toBeDisabled()
  })

  it('with one terminal there is no Position row', () => {
    mockState = { ...getDefaultState(), terminals: [term('a')] }
    render(<Sidebar />)
    fireEvent.contextMenu(row('a'))
    expect(screen.queryByText('Position in list')).toBeNull()
  })
})
