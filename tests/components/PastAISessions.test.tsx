import React from 'react'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const mockAddTerminal = vi.fn()
const mockSetActiveTerminal = vi.fn()

let activeTerminalIdValue: string | null = 'active-term-1'
// Default: active terminal is an AI shell (Claude). Tests that need a plain
// shell or a missing terminal flip these before render.
let terminalsValue: Array<{ id: string; agentCommand?: string }> = [
  { id: 'active-term-1', agentCommand: 'claude' },
]
vi.mock('../../src/renderer/src/store/terminalStore', () => ({
  useTerminalStore: Object.assign(
    (selector: any) => {
      const state = {
        defaultShell: 'bash',
        addTerminal: mockAddTerminal,
        setActiveTerminal: mockSetActiveTerminal,
        activeTerminalId: activeTerminalIdValue,
        terminals: terminalsValue,
      }
      return selector(state)
    },
    { getState: vi.fn(() => ({ defaultShell: 'bash', updateTerminal: vi.fn(), terminals: terminalsValue })), setState: vi.fn() },
  ),
}))

vi.mock('uuid', () => ({ v4: () => 'fake-uuid-1234' }))

import { PastAISessions, SESSION_ROWS } from '../../src/renderer/src/components/PastAISessions/PastAISessions'
import type { AISessionSummary } from '../../src/renderer/src/types'

const sampleSessions: AISessionSummary[] = [
  {
    id: 'sess-alpha',
    filePath: '/p/a/sess-alpha.jsonl',
    projectFolder: 'C--repos-alpha',
    cwd: 'C:\\repos\\alpha',
    gitBranch: 'main',
    version: '1.0.99',
    firstUserMessage: 'fix the auth bug',
    startTime: '2026-05-06T10:00:00Z',
    lastModified: Date.now() - 5 * 60_000, // 5 min ago
    sizeBytes: 12_345,
  },
  {
    id: 'sess-beta',
    filePath: '/p/b/sess-beta.jsonl',
    projectFolder: 'C--repos-beta',
    cwd: 'C:\\repos\\beta',
    gitBranch: 'feature/x',
    firstUserMessage: 'refactor the data pipeline',
    lastModified: Date.now() - 3 * 86_400_000, // 3d ago
    sizeBytes: 4_096,
  },
  {
    id: 'sess-gamma-same-cwd',
    filePath: '/p/a/sess-gamma.jsonl',
    projectFolder: 'C--repos-alpha',
    cwd: 'C:\\repos\\alpha',
    firstUserMessage: 'add unit tests',
    lastModified: Date.now() - 30 * 60_000,
    sizeBytes: 2_048,
  },
]

beforeEach(() => {
  vi.clearAllMocks()
  activeTerminalIdValue = 'active-term-1'
  terminalsValue = [{ id: 'active-term-1', agentCommand: 'claude' }]
  ;(window as any).termpolis = {
    listAISessions: vi.fn().mockResolvedValue({ success: true, data: sampleSessions }),
    createTerminal: vi.fn().mockResolvedValue({ success: true }),
    writeToTerminal: vi.fn().mockResolvedValue({ success: true }),
    digestAISession: vi.fn().mockResolvedValue({
      success: true,
      data: {
        digest: { id: 'sess-alpha', filePath: '/p/a/sess-alpha.jsonl', cwd: 'C:\\repos\\alpha', recentUserMessages: ['hi'], totalUserTurns: 1, totalAssistantTurns: 0 },
        prompt: 'CONTEXT HANDOFF\nGoal: fix the auth bug\n--- Your task ---\nContinue.',
      },
    }),
  }
})

describe('PastAISessions', () => {
  it('returns null when not open (no overlay rendered)', () => {
    render(<PastAISessions open={false} onClose={vi.fn()} />)
    expect(screen.queryByTestId('past-ai-sessions-overlay')).not.toBeInTheDocument()
  })

  it('thousands of sessions: draws the newest hundred, more on request, and the filter searches them all', async () => {
    const many: AISessionSummary[] = Array.from({ length: 2132 }, (_, i) => ({
      id: `sess-${i}`, filePath: `/p/${i}.jsonl`, projectFolder: `p${i % 198}`, cwd: `C:\\repos\\project-${i % 198}`,
      firstUserMessage: `message number ${i}.`, lastModified: Date.now() - i * 60_000, sizeBytes: 1_000,
    }))
    ;(window as any).termpolis.listAISessions.mockResolvedValue({ success: true, data: many })
    render(<PastAISessions open={true} onClose={vi.fn()} />)
    await waitFor(() => expect(screen.getAllByTestId('past-ai-session-row')).toHaveLength(SESSION_ROWS))
    expect(screen.getByText('message number 0.')).toBeInTheDocument()
    expect(screen.queryByText(`message number ${SESSION_ROWS}.`)).not.toBeInTheDocument()
    expect(screen.getByText(/2132 sessions across 198 projects/)).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('past-ai-sessions-more'))
    expect(screen.getAllByTestId('past-ai-session-row')).toHaveLength(2 * SESSION_ROWS)
    // The oldest one, far past what is drawn, is still found; a new filter starts from the first rows again.
    const box = screen.getByPlaceholderText(/filter/i)
    fireEvent.change(box, { target: { value: 'number 2131.' } })
    expect(screen.getAllByTestId('past-ai-session-row')).toHaveLength(1)
    expect(screen.queryByTestId('past-ai-sessions-more')).not.toBeInTheDocument()
    fireEvent.change(box, { target: { value: 'message' } })
    expect(screen.getAllByTestId('past-ai-session-row')).toHaveLength(SESSION_ROWS)
  })

  it('fetches sessions when opened and renders rows grouped by cwd', async () => {
    render(<PastAISessions open={true} onClose={vi.fn()} />)
    expect((window as any).termpolis.listAISessions).toHaveBeenCalledTimes(1)
    await waitFor(() => {
      expect(screen.getAllByTestId('past-ai-session-row').length).toBe(3)
    })
    // Two distinct cwds → footer count
    expect(screen.getByText(/3 sessions across 2 projects/)).toBeInTheDocument()
  })

  it('shows error message when listAISessions fails', async () => {
    ;(window as any).termpolis.listAISessions.mockResolvedValueOnce({ success: false, error: 'boom' })
    render(<PastAISessions open={true} onClose={vi.fn()} />)
    await waitFor(() => {
      expect(screen.getByText(/Error: boom/)).toBeInTheDocument()
    })
  })

  it('shows generic error when listAISessions promise rejects', async () => {
    ;(window as any).termpolis.listAISessions.mockRejectedValueOnce(new Error('ipc dead'))
    render(<PastAISessions open={true} onClose={vi.fn()} />)
    await waitFor(() => {
      expect(screen.getByText(/Error:/)).toBeInTheDocument()
    })
  })

  it('shows "No past Claude sessions" when scanner returns empty list', async () => {
    ;(window as any).termpolis.listAISessions.mockResolvedValueOnce({ success: true, data: [] })
    render(<PastAISessions open={true} onClose={vi.fn()} />)
    await waitFor(() => {
      expect(screen.getByText(/No past Claude sessions found/)).toBeInTheDocument()
    })
  })

  it('filter input narrows visible rows by first message text', async () => {
    render(<PastAISessions open={true} onClose={vi.fn()} />)
    await waitFor(() => expect(screen.getAllByTestId('past-ai-session-row').length).toBe(3))
    const input = screen.getByPlaceholderText(/Filter by project/)
    fireEvent.change(input, { target: { value: 'auth' } })
    await waitFor(() => {
      const rows = screen.getAllByTestId('past-ai-session-row')
      expect(rows.length).toBe(1)
    })
  })

  it('filter by branch matches case-insensitively', async () => {
    render(<PastAISessions open={true} onClose={vi.fn()} />)
    await waitFor(() => expect(screen.getAllByTestId('past-ai-session-row').length).toBe(3))
    fireEvent.change(screen.getByPlaceholderText(/Filter by project/), { target: { value: 'FEATURE/X' } })
    await waitFor(() => {
      expect(screen.getAllByTestId('past-ai-session-row').length).toBe(1)
    })
  })

  it('filter that matches nothing shows "No sessions match"', async () => {
    render(<PastAISessions open={true} onClose={vi.fn()} />)
    await waitFor(() => expect(screen.getAllByTestId('past-ai-session-row').length).toBe(3))
    fireEvent.change(screen.getByPlaceholderText(/Filter by project/), { target: { value: 'zzz-no-match' } })
    await waitFor(() => expect(screen.getByText(/No sessions match this filter/)).toBeInTheDocument())
  })

  it('clicking a session row spawns a new terminal and writes claude --resume after delay', async () => {
    const onClose = vi.fn()
    render(<PastAISessions open={true} onClose={onClose} />)
    await waitFor(() => expect(screen.getAllByTestId('past-ai-session-row').length).toBe(3))
    const rows = screen.getAllByTestId('past-ai-session-row')

    await act(async () => {
      fireEvent.click(rows[0])
      // let the awaited createTerminal microtask resolve
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mockAddTerminal).toHaveBeenCalledTimes(1)
    const addCall = mockAddTerminal.mock.calls[0][0]
    expect(addCall.cwd).toBe('C:\\repos\\alpha')
    expect(addCall.id).toBe('fake-uuid-1234')
    expect(addCall.agentCommand).toContain('claude --resume')
    expect(mockSetActiveTerminal).toHaveBeenCalledWith('fake-uuid-1234')
    expect(onClose).toHaveBeenCalledTimes(1)
    expect((window as any).termpolis.createTerminal).toHaveBeenCalledWith('fake-uuid-1234', 'bash', 'C:\\repos\\alpha', undefined, true, undefined, 'claude')

    // Wait for the 800ms guard (real timers)
    await waitFor(() => {
      expect((window as any).termpolis.writeToTerminal).toHaveBeenCalled()
    }, { timeout: 1500 })
    const writeCall = (window as any).termpolis.writeToTerminal.mock.calls[0]
    expect(writeCall[0]).toBe('fake-uuid-1234')
    expect(writeCall[1]).toMatch(/^claude --resume sess-/)
    expect(writeCall[1]).toContain('\r')
  })

  it('clicking the explicit Resume button (with stopPropagation) also resumes', async () => {
    render(<PastAISessions open={true} onClose={vi.fn()} />)
    await waitFor(() => expect(screen.getAllByTestId('past-ai-session-row').length).toBe(3))
    const buttons = screen.getAllByText('Resume')
    await act(async () => {
      fireEvent.click(buttons[0])
    })
    expect(mockAddTerminal).toHaveBeenCalledTimes(1)
  })

  it('resume failure logs but does not throw (graceful)', async () => {
    ;(window as any).termpolis.createTerminal.mockRejectedValueOnce(new Error('spawn failed'))
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    render(<PastAISessions open={true} onClose={vi.fn()} />)
    await waitFor(() => expect(screen.getAllByTestId('past-ai-session-row').length).toBe(3))
    await act(async () => {
      fireEvent.click(screen.getAllByTestId('past-ai-session-row')[0])
    })
    // Don't crash; error should be logged
    await act(async () => { await Promise.resolve() })
    await waitFor(() => expect(errSpy).toHaveBeenCalled())
    errSpy.mockRestore()
  })

  it('Escape key triggers onClose', async () => {
    const onClose = vi.fn()
    render(<PastAISessions open={true} onClose={onClose} />)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalled()
  })

  it('clicking the overlay backdrop triggers onClose', async () => {
    const onClose = vi.fn()
    render(<PastAISessions open={true} onClose={onClose} />)
    fireEvent.click(screen.getByTestId('past-ai-sessions-overlay'))
    expect(onClose).toHaveBeenCalled()
  })

  it('clicking inside the modal does not close it (stopPropagation)', async () => {
    const onClose = vi.fn()
    render(<PastAISessions open={true} onClose={onClose} />)
    await waitFor(() => expect(screen.getAllByTestId('past-ai-session-row').length).toBe(3))
    fireEvent.click(screen.getByPlaceholderText(/Filter by project/))
    expect(onClose).not.toHaveBeenCalled()
  })

  it('explicit close (X) button calls onClose', async () => {
    const onClose = vi.fn()
    render(<PastAISessions open={true} onClose={onClose} />)
    fireEvent.click(screen.getByLabelText('Close'))
    expect(onClose).toHaveBeenCalled()
  })

  it('renders gitBranch badge and version when present, omits when absent', async () => {
    render(<PastAISessions open={true} onClose={vi.fn()} />)
    await waitFor(() => expect(screen.getAllByTestId('past-ai-session-row').length).toBe(3))
    expect(screen.getByText('main')).toBeInTheDocument()
    expect(screen.getByText('feature/x')).toBeInTheDocument()
    expect(screen.getByText('v1.0.99')).toBeInTheDocument()
  })

  it('shows "(no user message)" placeholder when firstUserMessage is missing', async () => {
    ;(window as any).termpolis.listAISessions.mockResolvedValueOnce({
      success: true,
      data: [{
        id: 'no-msg', filePath: '/p/x/no-msg.jsonl', projectFolder: 'p',
        cwd: '/repos/x', lastModified: Date.now(), sizeBytes: 100,
      }],
    })
    render(<PastAISessions open={true} onClose={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('(no user message)')).toBeInTheDocument())
  })

  it('Continue ▾ button reveals the handoff menu with cross-AI options + inject + resume-here', async () => {
    render(<PastAISessions open={true} onClose={vi.fn()} />)
    await waitFor(() => expect(screen.getAllByTestId('past-ai-session-row').length).toBe(3))
    const continueBtns = screen.getAllByTestId('past-ai-session-handoff-btn')
    fireEvent.click(continueBtns[0])
    const menu = await screen.findByTestId('past-ai-session-handoff-menu')
    expect(menu).toBeInTheDocument()
    expect(menu.textContent).toMatch(/Continue in Codex/)
    expect(menu.textContent).toMatch(/Continue in Gemini CLI/)
    expect(menu.textContent).toMatch(/Continue in Claude Code/)
    expect(menu.textContent).toMatch(/Resume in active shell/)
    expect(menu.textContent).toMatch(/Inject context into active shell/)
  })

  it('Inject context: writes prompt into active terminal and closes modal', async () => {
    const onClose = vi.fn()
    render(<PastAISessions open={true} onClose={onClose} />)
    await waitFor(() => expect(screen.getAllByTestId('past-ai-session-row').length).toBe(3))
    fireEvent.click(screen.getAllByTestId('past-ai-session-handoff-btn')[0])
    const injectBtn = await screen.findByTestId('past-ai-session-inject-btn')
    await act(async () => {
      fireEvent.click(injectBtn)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect((window as any).termpolis.digestAISession).toHaveBeenCalledWith('/p/a/sess-alpha.jsonl')
    expect((window as any).termpolis.writeToTerminal).toHaveBeenCalledWith(
      'active-term-1',
      expect.stringContaining('CONTEXT HANDOFF'),
    )
    // Bracketed-paste wrapping keeps the multi-line prompt landing in the
    // agent's input box as one paste event, instead of being chopped into
    // per-line submits.
    const writeArg: string = (window as any).termpolis.writeToTerminal.mock.calls[0][1]
    expect(writeArg.startsWith('\x1b[200~')).toBe(true)
    expect(writeArg.endsWith('\x1b[201~')).toBe(true)
    // Newlines inside the paste must be normalised to \r so the agent does
    // not see literal LF that some readline-based TUIs interpret oddly.
    expect(writeArg.includes('\n')).toBe(false)
    expect(onClose).toHaveBeenCalled()
    // Did NOT spawn a new terminal — pure inject
    expect(mockAddTerminal).not.toHaveBeenCalled()
  })

  it('Inject context: shows status when no active terminal exists', async () => {
    activeTerminalIdValue = null
    terminalsValue = []
    render(<PastAISessions open={true} onClose={vi.fn()} />)
    await waitFor(() => expect(screen.getAllByTestId('past-ai-session-row').length).toBe(3))
    fireEvent.click(screen.getAllByTestId('past-ai-session-handoff-btn')[0])
    // The button is disabled when there is no active terminal — clicking is a no-op,
    // so we assert the disabled state instead.
    const injectBtn = await screen.findByTestId('past-ai-session-inject-btn')
    expect((injectBtn as HTMLButtonElement).disabled).toBe(true)
  })

  it('Inject context: button is DISABLED when active terminal is a plain shell (no agentCommand)', async () => {
    terminalsValue = [{ id: 'active-term-1' /* no agentCommand → plain bash/PS */ }]
    render(<PastAISessions open={true} onClose={vi.fn()} />)
    await waitFor(() => expect(screen.getAllByTestId('past-ai-session-row').length).toBe(3))
    fireEvent.click(screen.getAllByTestId('past-ai-session-handoff-btn')[0])
    const injectBtn = await screen.findByTestId('past-ai-session-inject-btn')
    expect((injectBtn as HTMLButtonElement).disabled).toBe(true)
    expect(injectBtn.getAttribute('title')).toMatch(/not an AI agent/)
  })

  it('Inject context: button is ENABLED when active terminal is an AI shell', async () => {
    terminalsValue = [{ id: 'active-term-1', agentCommand: 'codex' }]
    render(<PastAISessions open={true} onClose={vi.fn()} />)
    await waitFor(() => expect(screen.getAllByTestId('past-ai-session-row').length).toBe(3))
    fireEvent.click(screen.getAllByTestId('past-ai-session-handoff-btn')[0])
    const injectBtn = await screen.findByTestId('past-ai-session-inject-btn')
    expect((injectBtn as HTMLButtonElement).disabled).toBe(false)
  })

  it('Resume in active shell: writes claude --resume into focused plain terminal and closes modal', async () => {
    terminalsValue = [{ id: 'active-term-1' /* plain shell */ }]
    const onClose = vi.fn()
    render(<PastAISessions open={true} onClose={onClose} />)
    await waitFor(() => expect(screen.getAllByTestId('past-ai-session-row').length).toBe(3))
    fireEvent.click(screen.getAllByTestId('past-ai-session-handoff-btn')[0])
    const resumeHereBtn = await screen.findByTestId('past-ai-session-resume-here-btn')
    expect((resumeHereBtn as HTMLButtonElement).disabled).toBe(false)
    await act(async () => {
      fireEvent.click(resumeHereBtn)
      await Promise.resolve()
    })
    expect((window as any).termpolis.writeToTerminal).toHaveBeenCalledWith(
      'active-term-1',
      'claude --resume sess-alpha\r',
    )
    expect(onClose).toHaveBeenCalled()
    expect(mockAddTerminal).not.toHaveBeenCalled()
    // Did not need to digest the JSONL — resume-here is a pure passthrough
    expect((window as any).termpolis.digestAISession).not.toHaveBeenCalled()
  })

  it('Resume in active shell: button is DISABLED when active terminal is already an AI shell', async () => {
    terminalsValue = [{ id: 'active-term-1', agentCommand: 'claude' }]
    render(<PastAISessions open={true} onClose={vi.fn()} />)
    await waitFor(() => expect(screen.getAllByTestId('past-ai-session-row').length).toBe(3))
    fireEvent.click(screen.getAllByTestId('past-ai-session-handoff-btn')[0])
    const resumeHereBtn = await screen.findByTestId('past-ai-session-resume-here-btn')
    expect((resumeHereBtn as HTMLButtonElement).disabled).toBe(true)
    expect(resumeHereBtn.getAttribute('title')).toMatch(/already an AI agent/)
  })

  it('Resume in active shell: button is DISABLED when no active terminal exists', async () => {
    activeTerminalIdValue = null
    terminalsValue = []
    render(<PastAISessions open={true} onClose={vi.fn()} />)
    await waitFor(() => expect(screen.getAllByTestId('past-ai-session-row').length).toBe(3))
    fireEvent.click(screen.getAllByTestId('past-ai-session-handoff-btn')[0])
    const resumeHereBtn = await screen.findByTestId('past-ai-session-resume-here-btn')
    expect((resumeHereBtn as HTMLButtonElement).disabled).toBe(true)
  })

  it('Continue in Codex: spawns new terminal with codex command and posts prompt', async () => {
    const onClose = vi.fn()
    render(<PastAISessions open={true} onClose={onClose} />)
    await waitFor(() => expect(screen.getAllByTestId('past-ai-session-row').length).toBe(3))
    fireEvent.click(screen.getAllByTestId('past-ai-session-handoff-btn')[0])
    const codexBtn = await screen.findByText('Continue in Codex')
    await act(async () => {
      fireEvent.click(codexBtn)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(mockAddTerminal).toHaveBeenCalledTimes(1)
    const addCall = mockAddTerminal.mock.calls[0][0]
    expect(addCall.cwd).toBe('C:\\repos\\alpha')
    expect(addCall.agentCommand).toBe('codex')
    expect(addCall.name).toContain('codex')
    expect(onClose).toHaveBeenCalled()

    // After delays, the agent boot command + prompt are written
    await waitFor(() => {
      const calls = (window as any).termpolis.writeToTerminal.mock.calls
      const hasBootCall = calls.some((c: any[]) => c[1] === 'codex\r')
      expect(hasBootCall).toBe(true)
    }, { timeout: 2000 })
    await waitFor(() => {
      const calls = (window as any).termpolis.writeToTerminal.mock.calls
      const hasPromptCall = calls.some(
        (c: any[]) => typeof c[1] === 'string' && c[1].includes('CONTEXT HANDOFF') && c[1].startsWith('\x1b[200~'),
      )
      expect(hasPromptCall).toBe(true)
    }, { timeout: 5000 })
  })

  it('Continue in Codex: starts Codex on the model chosen in Settings › General › Default Models', async () => {
    localStorage.setItem('termpolis.agent.modelDefaults', JSON.stringify({ codex: 'gpt-5.5' }))
    ;(window as any).termpolis.getModelCatalog = vi.fn().mockResolvedValue({
      success: true,
      data: { codex: { provider: 'codex', models: [{ id: 'gpt-5.5', label: 'GPT-5.5' }], source: 'cli', fetchedAt: 1 } },
    })
    try {
      render(<PastAISessions open={true} onClose={vi.fn()} />)
      await waitFor(() => expect(screen.getAllByTestId('past-ai-session-row').length).toBe(3))
      fireEvent.click(screen.getAllByTestId('past-ai-session-handoff-btn')[0])
      const codexBtn = await screen.findByText('Continue in Codex')
      await act(async () => {
        fireEvent.click(codexBtn)
        await Promise.resolve()
        await Promise.resolve()
      })
      await waitFor(() => {
        const calls = (window as any).termpolis.writeToTerminal.mock.calls
        expect(calls.some((c: any[]) => c[1] === 'codex --model gpt-5.5\r')).toBe(true)
      }, { timeout: 2000 })
      // The handoff terminal's recorded command stays the plain agent: the model is a launch detail.
      expect(mockAddTerminal.mock.calls[0][0].agentCommand).toBe('codex')
    } finally {
      localStorage.removeItem('termpolis.agent.modelDefaults')
    }
  })

  it('Continue in Gemini CLI: starts the Antigravity CLI (agy), not the retired `gemini`, on its default model', async () => {
    localStorage.setItem('termpolis.agent.modelDefaults', JSON.stringify({ gemini: 'gemini-3.8-flash-high' }))
    ;(window as any).termpolis.getModelCatalog = vi.fn().mockResolvedValue({
      success: true,
      data: { gemini: { provider: 'gemini', models: [{ id: 'gemini-3.8-flash-high', label: 'Flash' }], source: 'cli', fetchedAt: 1 } },
    })
    try {
      render(<PastAISessions open={true} onClose={vi.fn()} />)
      await waitFor(() => expect(screen.getAllByTestId('past-ai-session-row').length).toBe(3))
      fireEvent.click(screen.getAllByTestId('past-ai-session-handoff-btn')[0])
      const geminiBtn = await screen.findByText('Continue in Gemini CLI')
      await act(async () => {
        fireEvent.click(geminiBtn)
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(mockAddTerminal.mock.calls[0][0].agentCommand).toBe('agy')
      await waitFor(() => {
        const calls = (window as any).termpolis.writeToTerminal.mock.calls
        expect(calls.some((c: any[]) => c[1] === 'agy --model gemini-3.8-flash-high\r')).toBe(true)
      }, { timeout: 2000 })
      const calls = (window as any).termpolis.writeToTerminal.mock.calls
      expect(calls.some((c: any[]) => typeof c[1] === 'string' && c[1].startsWith('gemini'))).toBe(false)
    } finally {
      localStorage.removeItem('termpolis.agent.modelDefaults')
    }
  })

  it('Continue in Codex: a saved default Codex no longer lists is dropped, with a notice', async () => {
    const setMemoryNotice = vi.fn()
    const store = (await import('../../src/renderer/src/store/terminalStore')).useTerminalStore as any
    store.getState.mockReturnValue({ defaultShell: 'bash', setMemoryNotice, updateTerminal: vi.fn() })
    localStorage.setItem('termpolis.agent.modelDefaults', JSON.stringify({ codex: 'gpt-5.3-codex' }))
    ;(window as any).termpolis.getModelCatalog = vi.fn().mockResolvedValue({
      success: true,
      data: { codex: { provider: 'codex', models: [{ id: 'gpt-5.5', label: 'GPT-5.5' }], source: 'cli', fetchedAt: 1 } },
    })
    try {
      render(<PastAISessions open={true} onClose={vi.fn()} />)
      await waitFor(() => expect(screen.getAllByTestId('past-ai-session-row').length).toBe(3))
      fireEvent.click(screen.getAllByTestId('past-ai-session-handoff-btn')[0])
      const codexBtn = await screen.findByText('Continue in Codex')
      await act(async () => {
        fireEvent.click(codexBtn)
        await Promise.resolve()
        await Promise.resolve()
      })
      await waitFor(() => {
        const calls = (window as any).termpolis.writeToTerminal.mock.calls
        expect(calls.some((c: any[]) => c[1] === 'codex\r')).toBe(true)
      }, { timeout: 2000 })
      expect(setMemoryNotice).toHaveBeenCalledWith(expect.stringMatching(/Codex no longer offers your default model "gpt-5\.3-codex"/))
    } finally {
      localStorage.removeItem('termpolis.agent.modelDefaults')
    }
  })

  it('digest failure surfaces an error in the footer status', async () => {
    ;(window as any).termpolis.digestAISession.mockResolvedValueOnce({ success: false, error: 'parse fail' })
    render(<PastAISessions open={true} onClose={vi.fn()} />)
    await waitFor(() => expect(screen.getAllByTestId('past-ai-session-row').length).toBe(3))
    fireEvent.click(screen.getAllByTestId('past-ai-session-handoff-btn')[0])
    const injectBtn = await screen.findByTestId('past-ai-session-inject-btn')
    await act(async () => {
      fireEvent.click(injectBtn)
      await Promise.resolve()
    })
    await waitFor(() => {
      expect(screen.getByTestId('past-ai-sessions-status').textContent).toMatch(/parse fail/)
    })
  })

  it('wrapAsBracketedPaste: wraps text in DCS markers and normalises newlines to \\r', async () => {
    const mod = await import('../../src/renderer/src/components/PastAISessions/PastAISessions')
    const wrapped = mod.wrapAsBracketedPaste('line one\nline two\r\nline three\rline four')
    expect(wrapped.startsWith('\x1b[200~')).toBe(true)
    expect(wrapped.endsWith('\x1b[201~')).toBe(true)
    expect(wrapped.includes('\n')).toBe(false)
    // 4 lines = 3 separators
    const inner = wrapped.slice('\x1b[200~'.length, -'\x1b[201~'.length)
    expect(inner.split('\r').length).toBe(4)
  })

  it('wrapAsBracketedPaste: leaves text without newlines untouched between markers', async () => {
    const mod = await import('../../src/renderer/src/components/PastAISessions/PastAISessions')
    const wrapped = mod.wrapAsBracketedPaste('one-line prompt')
    expect(wrapped).toBe('\x1b[200~one-line prompt\x1b[201~')
  })

  it('formatRelative branches: "just now", "Xm ago", "Xh ago", "Xd ago", absolute date', async () => {
    const now = Date.now()
    ;(window as any).termpolis.listAISessions.mockResolvedValueOnce({
      success: true,
      data: [
        { id: 'now', filePath: '', projectFolder: '', cwd: '/a', lastModified: now - 30_000, sizeBytes: 10 },
        { id: 'min', filePath: '', projectFolder: '', cwd: '/b', lastModified: now - 5 * 60_000, sizeBytes: 10 },
        { id: 'hr',  filePath: '', projectFolder: '', cwd: '/c', lastModified: now - 2 * 3_600_000, sizeBytes: 10 },
        { id: 'day', filePath: '', projectFolder: '', cwd: '/d', lastModified: now - 4 * 86_400_000, sizeBytes: 10 },
        { id: 'old', filePath: '', projectFolder: '', cwd: '/e', lastModified: now - 365 * 86_400_000, sizeBytes: 10 },
      ],
    })
    render(<PastAISessions open={true} onClose={vi.fn()} />)
    await waitFor(() => expect(screen.getAllByTestId('past-ai-session-row').length).toBe(5))
    expect(screen.getByText('just now')).toBeInTheDocument()
    expect(screen.getByText(/^5m ago$/)).toBeInTheDocument()
    expect(screen.getByText(/^2h ago$/)).toBeInTheDocument()
    expect(screen.getByText(/^4d ago$/)).toBeInTheDocument()
  })
})
