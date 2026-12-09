import React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { StatusBar, DOCS_URL } from '../../src/renderer/src/components/StatusBar/StatusBar'

let mockSwarmActive = false
let mockSwarmAgents: any[] = []
let mockActiveTerminalId: string | null = null

vi.mock('../../src/renderer/src/store/terminalStore', () => ({
  useTerminalStore: (selector: any) => {
    const state = {
      swarmActive: mockSwarmActive,
      swarmAgents: mockSwarmAgents,
      activeTerminalId: mockActiveTerminalId,
    }
    return selector(state)
  },
}))

beforeEach(() => {
  mockSwarmActive = false
  mockSwarmAgents = []
  mockActiveTerminalId = null
  ;(window as any).agentActivity = undefined
  ;(window as any).open = vi.fn()
  ;(window as any).termpolis = {
    getAppVersion: vi.fn().mockResolvedValue({ success: true, data: { version: '9.9.9' } }),
    getMcpPort: vi.fn().mockResolvedValue({ success: true, data: { port: 9315 } }),
  }
})

describe('StatusBar', () => {
  it('renders copyright text with current year', () => {
    render(<StatusBar />)
    const year = new Date().getFullYear().toString()
    expect(screen.getByText(new RegExp(`${year} Termpolis`))).toBeInTheDocument()
  })

  it('renders Apache 2.0 License mention', () => {
    render(<StatusBar />)
    expect(screen.getByText(/Apache 2\.0 License/)).toBeInTheDocument()
  })

  it('renders MCP server status indicator', async () => {
    render(<StatusBar />)
    expect(await screen.findByText('MCP: localhost:9315')).toBeInTheDocument()
  })

  it('shows the port the MCP server actually bound, not a hardcoded 9315', async () => {
    ;(window as any).termpolis.getMcpPort = vi.fn().mockResolvedValue({ success: true, data: { port: 9318 } })
    render(<StatusBar />)
    expect(await screen.findByText('MCP: localhost:9318')).toBeInTheDocument()
    expect(screen.queryByText(/9315/)).not.toBeInTheDocument()
  })

  it('says "starting" while main has not answered yet', () => {
    ;(window as any).termpolis.getMcpPort = vi.fn(() => new Promise(() => {}))
    render(<StatusBar />)
    expect(screen.getByTestId('mcp-status').textContent).toBe('MCP: starting…')
  })

  it('says "not running" when the server never bound (port null)', async () => {
    ;(window as any).termpolis.getMcpPort = vi.fn().mockResolvedValue({ success: true, data: { port: null } })
    render(<StatusBar />)
    expect(await screen.findByText('MCP: not running')).toBeInTheDocument()
    expect(screen.getByTestId('mcp-status')).toHaveAttribute('title', 'MCP server is not running')
  })

  it('says "not running" when main reports an error or no payload', async () => {
    ;(window as any).termpolis.getMcpPort = vi.fn().mockResolvedValue({ success: false, error: 'bind failed' })
    const { unmount } = render(<StatusBar />)
    expect(await screen.findByText('MCP: not running')).toBeInTheDocument()
    unmount()
    ;(window as any).termpolis.getMcpPort = vi.fn().mockResolvedValue(undefined)
    render(<StatusBar />)
    expect(await screen.findByText('MCP: not running')).toBeInTheDocument()
  })

  it('says "not running" when the port query rejects', async () => {
    ;(window as any).termpolis.getMcpPort = vi.fn().mockRejectedValue(new Error('ipc closed'))
    render(<StatusBar />)
    expect(await screen.findByText('MCP: not running')).toBeInTheDocument()
  })

  it('ignores a port answer that lands after unmount', async () => {
    let resolveIt: (v: unknown) => void = () => {}
    let rejectIt: (e: unknown) => void = () => {}
    ;(window as any).termpolis.getMcpPort = vi.fn(() => new Promise((res) => { resolveIt = res }))
    const a = render(<StatusBar />)
    a.unmount()
    resolveIt({ success: true, data: { port: 9320 } })
    ;(window as any).termpolis.getMcpPort = vi.fn(() => new Promise((_res, rej) => { rejectIt = rej }))
    const b = render(<StatusBar />)
    b.unmount()
    rejectIt(new Error('late'))
    await Promise.resolve()
    expect(screen.queryByTestId('mcp-status')).not.toBeInTheDocument()
  })

  it('shows no context-pressure indicator when no terminal is active', () => {
    render(<StatusBar />)
    expect(screen.queryByTestId('context-pressure-indicator')).not.toBeInTheDocument()
  })

  it('shows a live context-pressure indicator for the active agent terminal', async () => {
    mockActiveTerminalId = 't1'
    ;(window as any).agentActivity = {
      query: vi.fn().mockResolvedValue({
        success: true,
        data: [
          {
            kind: 'token_update', terminalId: 't1', agentType: 'claude', taskId: 's1', ts: 1,
            payload: { inputTokens: 130000, outputTokens: 0 }, // 130k / 200k = 65% → warn
          },
        ],
      }),
      onEvent: vi.fn(() => () => {}),
    }
    render(<StatusBar />)
    const el = await screen.findByTestId('context-pressure-indicator')
    expect(el).toHaveAttribute('data-level', 'warn')
    expect(el).toHaveTextContent('ctx 65%')
  })

  it('renders MCP status with title tooltip', async () => {
    render(<StatusBar />)
    const mcpEl = (await screen.findByText('MCP: localhost:9315')).closest('span')
    expect(mcpEl).toHaveAttribute('title', 'MCP server for AI agent integration')
  })

  it('renders Sponsor link', () => {
    render(<StatusBar />)
    expect(screen.getByText('Sponsor')).toBeInTheDocument()
  })

  it('opens sponsor URL in new window on click', () => {
    render(<StatusBar />)
    fireEvent.click(screen.getByText('Sponsor'))
    expect((window as any).open).toHaveBeenCalledWith(
      'https://github.com/sponsors/codedev-david',
      '_blank'
    )
  })

  it('renders Help / Support button', () => {
    render(<StatusBar />)
    expect(screen.getByText('Help / Support')).toBeInTheDocument()
  })

  it('the help documents the lumopolis command next to Ctrl+Shift+R', () => {
    render(<StatusBar />)
    fireEvent.click(screen.getByText('Help / Support'))
    const line = screen.getByTestId('help-lumopolis-command')
    expect(line).toHaveTextContent('lumopolis typed in a terminal maps the folder you are in')
    expect(line).toHaveTextContent('bash, zsh, fish, Git Bash, PowerShell and cmd')
    expect(line.previousElementSibling).toHaveTextContent('Ctrl+Shift+R Lumopolis')
  })

  // -- Swarm indicator --

  it('does not show swarm indicator when swarm is inactive', () => {
    render(<StatusBar />)
    expect(screen.queryByText('Swarm Active')).not.toBeInTheDocument()
  })

  it('shows clickable swarm indicator when swarm is active', () => {
    mockSwarmActive = true
    render(<StatusBar />)
    const button = screen.getByText('Swarm Active').closest('button')
    expect(button).toBeInTheDocument()
    expect(button).toHaveAttribute('title', 'Open Swarm Dashboard')
  })

  it('calls onSwarmClick when swarm indicator is clicked', () => {
    mockSwarmActive = true
    const onSwarmClick = vi.fn()
    render(<StatusBar onSwarmClick={onSwarmClick} />)
    fireEvent.click(screen.getByText('Swarm Active'))
    expect(onSwarmClick).toHaveBeenCalledTimes(1)
  })

  it('shows running/total agent count when swarm agents exist', () => {
    mockSwarmActive = true
    mockSwarmAgents = [
      { terminalId: 't1', agentName: 'Claude', role: 'Build', status: 'working' },
      { terminalId: 't2', agentName: 'Codex', role: 'Tests', status: 'working' },
    ]
    render(<StatusBar />)
    expect(screen.getByText('(2/2)')).toBeInTheDocument()
  })

  it('shows partial running count correctly', () => {
    mockSwarmActive = true
    mockSwarmAgents = [
      { terminalId: 't1', agentName: 'Claude', role: 'Build', status: 'working' },
      { terminalId: 't2', agentName: 'Codex', role: 'Tests', status: 'done' },
      { terminalId: 't3', agentName: 'Gemini', role: 'Docs', status: 'working' },
    ]
    render(<StatusBar />)
    expect(screen.getByText('(2/3)')).toBeInTheDocument()
  })

  it('shows error count when swarm agents have errors', () => {
    mockSwarmActive = true
    mockSwarmAgents = [
      { terminalId: 't1', agentName: 'Claude', role: 'Build', status: 'working' },
      { terminalId: 't2', agentName: 'Codex', role: 'Tests', status: 'errored' },
    ]
    render(<StatusBar />)
    expect(screen.getByText('1 err')).toBeInTheDocument()
  })

  it('shows multiple error count', () => {
    mockSwarmActive = true
    mockSwarmAgents = [
      { terminalId: 't1', agentName: 'Claude', role: 'Build', status: 'errored' },
      { terminalId: 't2', agentName: 'Codex', role: 'Tests', status: 'errored' },
    ]
    render(<StatusBar />)
    expect(screen.getByText('2 err')).toBeInTheDocument()
  })

  it('does not show error count when there are no errors', () => {
    mockSwarmActive = true
    mockSwarmAgents = [
      { terminalId: 't1', agentName: 'Claude', role: 'Build', status: 'working' },
    ]
    render(<StatusBar />)
    expect(screen.queryByText(/err/)).not.toBeInTheDocument()
  })

  it('does not show agent count when no swarm agents', () => {
    mockSwarmActive = true
    mockSwarmAgents = []
    render(<StatusBar />)
    expect(screen.queryByText(/\(\d+\/\d+\)/)).not.toBeInTheDocument()
  })

  // -- Help dialog --

  it('opens help dialog when Help / Support is clicked', () => {
    render(<StatusBar />)
    fireEvent.click(screen.getByText('Help / Support'))
    expect(screen.getByText('Quick Start Guide')).toBeInTheDocument()
  })

  it('closes help dialog when close button in header is clicked', () => {
    render(<StatusBar />)
    fireEvent.click(screen.getByText('Help / Support'))
    expect(screen.getByText('Quick Start Guide')).toBeInTheDocument()
    // Click the x button in the modal header
    const closeBtn = screen.getByText('\u00D7')
    fireEvent.click(closeBtn)
    expect(screen.queryByText('Quick Start Guide')).not.toBeInTheDocument()
  })

  it('closes help dialog when footer Close button is clicked', () => {
    render(<StatusBar />)
    fireEvent.click(screen.getByText('Help / Support'))
    expect(screen.getByText('Quick Start Guide')).toBeInTheDocument()
    // The footer Close button is the one with bg-[#0078d4] class
    const closeBtn = screen.getByRole('button', { name: 'Close' })
    fireEvent.click(closeBtn)
    expect(screen.queryByText('Quick Start Guide')).not.toBeInTheDocument()
  })

  it('help dialog shows key sections', () => {
    render(<StatusBar />)
    fireEvent.click(screen.getByText('Help / Support'))
    expect(screen.getByText('Sidebar Icon Bar')).toBeInTheDocument()
    expect(screen.getByText('Command Palette')).toBeInTheDocument()
    expect(screen.getByText('Prompt Templates')).toBeInTheDocument()
    expect(screen.getByText('Session Recording')).toBeInTheDocument()
    expect(screen.getByText('Output Pinning')).toBeInTheDocument()
  })

  it('help dialog shows GitHub link', () => {
    render(<StatusBar />)
    fireEvent.click(screen.getByText('Help / Support'))
    expect(screen.getByText('GitHub')).toBeInTheDocument()
  })

  it('help dialog shows Sponsor this project link', () => {
    render(<StatusBar />)
    fireEvent.click(screen.getByText('Help / Support'))
    expect(screen.getByText('Sponsor this project')).toBeInTheDocument()
  })

  it('help dialog shows multi-agent swarm section', () => {
    render(<StatusBar />)
    fireEvent.click(screen.getByText('Help / Support'))
    expect(screen.getByText(/Multi-Agent Swarm/)).toBeInTheDocument()
  })

  it('help dialog shows all keyboard shortcuts section', () => {
    render(<StatusBar />)
    fireEvent.click(screen.getByText('Help / Support'))
    expect(screen.getByText('All Keyboard Shortcuts')).toBeInTheDocument()
  })

  it('keyboard-shortcuts list documents the three reserved copy hotkeys', () => {
    render(<StatusBar />)
    fireEvent.click(screen.getByText('Help / Support'))
    // The durable "All Keyboard Shortcuts" list must surface all three reserved
    // copy hotkeys (Ctrl+Shift+C / K / Q) and flag them as non-rebindable.
    expect(screen.getByText(/reserved defaults, never rebindable/i)).toBeInTheDocument()
    expect(screen.getAllByText(/Ctrl\+Shift\+K/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/Ctrl\+Shift\+Q/).length).toBeGreaterThan(0)
  })

  it('ToS drift watcher lists only US providers — no Alibaba after Qwen removal', () => {
    render(<StatusBar />)
    fireEvent.click(screen.getByText('Help / Support'))
    expect(screen.getByText(/ToS drift watcher/i)).toBeInTheDocument()
    // Qwen Code was removed; Alibaba must no longer appear anywhere in the modal.
    expect(screen.queryAllByText(/Alibaba/i)).toHaveLength(0)
  })

  // -- Voice dictation docs --

  it('help dialog documents Voice Dictation', () => {
    render(<StatusBar />)
    fireEvent.click(screen.getByText('Help / Support'))
    expect(screen.getByText('Voice Dictation')).toBeInTheDocument()
    expect(screen.getByText(/sent to Groq/i)).toBeInTheDocument()
  })

  it('voice docs explain how to enable + the push-to-talk hotkey', () => {
    render(<StatusBar />)
    fireEvent.click(screen.getByText('Help / Support'))
    expect(screen.getByText(/Turn it on first/)).toBeInTheDocument()
    // Ctrl+Shift+L also appears in the shortcuts list — both are fine.
    expect(screen.getAllByText(/Ctrl\+Shift\+L/).length).toBeGreaterThan(0)
  })

  it('voice docs explain agent-vs-shell behavior (shell commands never auto-run)', () => {
    render(<StatusBar />)
    fireEvent.click(screen.getByText('Help / Support'))
    expect(screen.getByText(/sent straight to the agent as a prompt/i)).toBeInTheDocument()
    expect(screen.getByText(/inserted but never run automatically/i)).toBeInTheDocument()
  })

  it('help dialog documents how to use the Memory panel (open + key actions)', () => {
    render(<StatusBar />)
    fireEvent.click(screen.getByText('Help / Support'))
    expect(screen.getByText('The Memory Panel')).toBeInTheDocument()
    // The load-bearing actions a user needs to know about.
    expect(screen.getByText('Inject primer')).toBeInTheDocument()
    expect(screen.getByText(/Index this repo's code/i)).toBeInTheDocument()
    expect(screen.getByText(/Moving memory to another computer/i)).toBeInTheDocument()
    // Opens with the keyboard shortcut (appears in the shortcuts list too).
    expect(screen.getAllByText(/Ctrl\+Shift\+M/).length).toBeGreaterThan(0)
  })

  it('voice docs state transcription uses Groq + the Zero-Data-Retention option', () => {
    render(<StatusBar />)
    fireEvent.click(screen.getByText('Help / Support'))
    expect(screen.getByText('Connect Groq')).toBeInTheDocument()
    expect(screen.getByText('Zero Data Retention')).toBeInTheDocument()
  })

  // -- Help dialog link clicks --

  it('help dialog GitHub link opens in new window', () => {
    render(<StatusBar />)
    fireEvent.click(screen.getByText('Help / Support'))
    const githubLink = screen.getByText('GitHub')
    fireEvent.click(githubLink)
    expect((window as any).open).toHaveBeenCalledWith(
      'https://github.com/codedev-david/termpolis',
      '_blank'
    )
  })

  it('help dialog Sponsor link opens in new window', () => {
    render(<StatusBar />)
    fireEvent.click(screen.getByText('Help / Support'))
    const sponsorLink = screen.getByText('Sponsor this project')
    fireEvent.click(sponsorLink)
    expect((window as any).open).toHaveBeenCalledWith(
      'https://github.com/sponsors/codedev-david',
      '_blank'
    )
  })

  it('help dialog shows memory auto-recall section', () => {
    render(<StatusBar />)
    fireEvent.click(screen.getByText('Help / Support'))
    expect(screen.getByText('Memory Auto-Recall')).toBeInTheDocument()
    expect(screen.getByText('memory_primer')).toBeInTheDocument()
  })

  it('help dialog says the current project leads with its saved notes and best lessons, and only then its past conversations', () => {
    render(<StatusBar />)
    fireEvent.click(screen.getByText('Help / Support'))
    // Since 1.55 the project's block of the launch primer leads with its saved notes, then the lessons worth keeping, then the
    // past conversations (contextPrimer.ts; README and DOCUMENTATION say the same). This line used to say the conversations lead.
    const line = screen.getByText('This repo/directory first').parentElement?.textContent ?? ''
    expect(line).toMatch(/saved notes/i)
    expect(line).toMatch(/lessons/i)
    expect(line).toMatch(/past conversations/i)
    expect(line.search(/saved notes/i)).toBeLessThan(line.search(/past conversations/i))
    expect(line.search(/lessons/i)).toBeLessThan(line.search(/past conversations/i))
    expect(line).not.toMatch(/past conversations\s*leading/i)
    // Nothing else in the help says the conversations lead the project's block.
    expect(screen.queryByText(/past conversations\s*leading/i)).not.toBeInTheDocument()
  })

  it('help dialog shows workspaces section', () => {
    render(<StatusBar />)
    fireEvent.click(screen.getByText('Help / Support'))
    expect(screen.getByText('Workspaces')).toBeInTheDocument()
  })

  it('help dialog shows accessibility section', () => {
    render(<StatusBar />)
    fireEvent.click(screen.getByText('Help / Support'))
    expect(screen.getByText('Accessibility')).toBeInTheDocument()
  })

  // -- Docs (replaced "Show tour again" in v1.32.1) --

  it('help dialog shows a Docs link instead of the old tour link', () => {
    render(<StatusBar />)
    fireEvent.click(screen.getByText('Help / Support'))
    expect(screen.getByTestId('help-docs')).toBeInTheDocument()
    // Docs is the last link in the row, so the row must hold itself clear of the
    // Close button on the far right — otherwise the two crowd each other.
    expect(screen.getByTestId('help-docs').parentElement?.className).toContain('mr-10')
    expect(screen.queryByTestId('help-show-tour')).not.toBeInTheDocument()
  })

  it('Docs link opens the published documentation page in a new tab', () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    render(<StatusBar />)
    fireEvent.click(screen.getByText('Help / Support'))
    fireEvent.click(screen.getByTestId('help-docs'))
    expect(open).toHaveBeenCalledWith(DOCS_URL, '_blank')
    expect(DOCS_URL).toBe('https://termpolis.com/docs.html')
    open.mockRestore()
  })

  it('Docs link leaves the help modal open so it is not a dead end', () => {
    vi.spyOn(window, 'open').mockImplementation(() => null)
    render(<StatusBar />)
    fireEvent.click(screen.getByText('Help / Support'))
    fireEvent.click(screen.getByTestId('help-docs'))
    expect(screen.getByText('Quick Start Guide')).toBeInTheDocument()
  })

  it('MCP section reflects the real 33-tool count', () => {
    render(<StatusBar />)
    fireEvent.click(screen.getByText('Help / Support'))
    expect(screen.getByText(/33 tools/)).toBeInTheDocument()
  })

  // -- Observability + security sections --

  it('help dialog documents Past AI Sessions', () => {
    render(<StatusBar />)
    fireEvent.click(screen.getByText('Help / Support'))
    // Documented in both the "Past AI Sessions" feature section and the new
    // "Terminal buttons" section, so there may be more than one mention.
    expect(screen.getAllByText('Past AI Sessions').length).toBeGreaterThan(0)
  })

  it('help dialog documents the Live AI Observability panels', () => {
    render(<StatusBar />)
    fireEvent.click(screen.getByText('Help / Support'))
    expect(screen.getByText('Live AI Observability')).toBeInTheDocument()
    expect(screen.getAllByText(/Activity Feed/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/Redundancy/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/Efficiency/).length).toBeGreaterThan(0)
  })

  it('help dialog documents the AI Security Center', () => {
    render(<StatusBar />)
    fireEvent.click(screen.getByText('Help / Support'))
    expect(screen.getByText('AI Security Center')).toBeInTheDocument()
    expect(screen.getByText(/Prompt watch/)).toBeInTheDocument()
    expect(screen.getByText(/Sensitive-file watcher/)).toBeInTheDocument()
    expect(screen.getByText(/Per-agent egress audit/)).toBeInTheDocument()
    expect(screen.getByText(/Strict Mode/)).toBeInTheDocument()
  })

  it('help dialog describes the prompt path as detection, never as prevention', () => {
    // The Help modal is where a user forms their mental model of what Termpolis protects. It
    // used to say "Secret scanner ... redacts secrets before they reach the AI" — a claim that
    // is not merely stale but actively dangerous, because someone who believes it will paste a
    // key expecting to be saved. Prevention is claimed at the git boundary and in the memory
    // layer, where it is real; on the prompt path we only ever watch.
    render(<StatusBar />)
    fireEvent.click(screen.getByText('Help / Support'))
    const dialog = screen.getByText('AI Security Center').closest('div')!.parentElement!
    const copy = dialog.textContent || ''
    expect(copy).toMatch(/forwarded untouched/i)
    expect(copy).toMatch(/recorded, not blocked/i)
    expect(copy).toMatch(/never stores the value/i)
    // The prompt bullet must not promise a save it cannot make.
    expect(copy).not.toMatch(/redacts? (?:secrets?|it|them|your prompt) before/i)
    expect(copy).not.toMatch(/before (?:it|they) reach(?:es)? the (?:AI|model|provider)/i)
  })

  it('keyboard-shortcuts section lists the four observability shortcuts', () => {
    render(<StatusBar />)
    fireEvent.click(screen.getByText('Help / Support'))
    expect(screen.getByText(/Activity feed/)).toBeInTheDocument()
    expect(screen.getByText(/Context pins/)).toBeInTheDocument()
  })

  // The help modal is where people go looking for a shortcut they half-remember, so
  // a binding that exists but isn't listed here effectively doesn't exist. Both of
  // these are v1.39.1 additions and both are one careless line-delete from vanishing.
  it('keyboard-shortcuts section documents clear-terminal and the app log', () => {
    render(<StatusBar />)
    fireEvent.click(screen.getByText('Help / Support'))
    expect(screen.getByText('Ctrl+Shift+X')).toBeInTheDocument()
    expect(screen.getByText('Ctrl+Shift+O')).toBeInTheDocument()
    // ...and says what each one costs you, not just that it exists.
    expect(screen.getByText(/Clear terminal/)).toBeInTheDocument()
    expect(screen.getByText(/the agent keeps its own context/)).toBeInTheDocument()
    expect(screen.getByText(/App log/)).toBeInTheDocument()
  })

  // -- Version display (auto-update verification) --

  it('renders installed app version in the footer next to the Apache license', async () => {
    render(<StatusBar />)
    await waitFor(() => {
      expect(screen.getByTestId('footer-app-version')).toHaveTextContent('v9.9.9')
    })
  })

  it('shows the version number in bold beside the license (1.64.5)', async () => {
    render(<StatusBar />)
    await waitFor(() => expect(screen.getByTestId('footer-app-version')).toHaveTextContent('v9.9.9'))
    const num = screen.getByText('v9.9.9')
    expect(num.className).toContain('font-bold')
    expect(screen.getByTestId('footer-app-version').className).not.toContain('font-bold')
  })

  it('footer text is one pixel larger in 1.64.5: 14 px for the bar, 12 px for its small items', async () => {
    render(<StatusBar />)
    await waitFor(() => expect(screen.getByTestId('footer-app-version')).toBeInTheDocument())
    const bar = screen.getByTestId('footer-app-version').closest('div')!
    expect(bar.className).toContain('text-[14px]')
    expect(bar.innerHTML).not.toMatch(/text-\[(11|13)px\]/)
  })

  it('renders installed app version in the help dialog header', async () => {
    render(<StatusBar />)
    fireEvent.click(screen.getByText('Help / Support'))
    await waitFor(() => {
      expect(screen.getByTestId('help-app-version')).toHaveTextContent('v9.9.9')
    })
  })

  it('hides version when getAppVersion is unavailable', () => {
    ;(window as any).termpolis = {}
    render(<StatusBar />)
    expect(screen.queryByTestId('footer-app-version')).not.toBeInTheDocument()
  })
})

// -- Help → bug reporter hand-off --
//
// "Report a problem" lives in the help modal footer, so the only way to reach the
// bug reporter is through this swap. If the help modal failed to close first the
// two dialogs would stack on top of each other.

describe('StatusBar — bug reporter hand-off', () => {
  it('swaps the help modal for the bug reporter when Report a problem is clicked', () => {
    render(<StatusBar />)
    fireEvent.click(screen.getByText('Help / Support'))
    expect(screen.getByText('Quick Start Guide')).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('help-report-problem'))

    expect(screen.queryByText('Quick Start Guide')).not.toBeInTheDocument()
    expect(screen.getByTestId('report-problem-modal')).toBeInTheDocument()
  })

  it('closing the bug reporter leaves no modal behind', () => {
    render(<StatusBar />)
    fireEvent.click(screen.getByText('Help / Support'))
    fireEvent.click(screen.getByTestId('help-report-problem'))

    fireEvent.click(screen.getByLabelText('Close report problem'))

    expect(screen.queryByTestId('report-problem-modal')).not.toBeInTheDocument()
    expect(screen.queryByText('Quick Start Guide')).not.toBeInTheDocument()
    // ...and the status bar is still there to re-open either dialog from.
    expect(screen.getByText('Help / Support')).toBeInTheDocument()
  })

  it('re-opening help after the reporter was cancelled starts at the help modal again', () => {
    render(<StatusBar />)
    fireEvent.click(screen.getByText('Help / Support'))
    fireEvent.click(screen.getByTestId('help-report-problem'))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    fireEvent.click(screen.getByText('Help / Support'))

    expect(screen.getByText('Quick Start Guide')).toBeInTheDocument()
    expect(screen.queryByTestId('report-problem-modal')).not.toBeInTheDocument()
  })
})

// -- Version lookup failure modes --
//
// getAppVersion is an IPC round trip. Every failure shape has to degrade to "no
// version chip" rather than throwing inside an effect and blanking the renderer.

describe('StatusBar — app version lookup failures', () => {
  async function renderWithVersionResult(getAppVersion: ReturnType<typeof vi.fn>) {
    ;(window as any).termpolis = { getAppVersion }
    render(<StatusBar />)
    await waitFor(() => expect(getAppVersion).toHaveBeenCalled())
    await waitFor(() => expect(screen.queryByTestId('footer-app-version')).not.toBeInTheDocument())
  }

  it('stays silent when getAppVersion rejects', async () => {
    await renderWithVersionResult(vi.fn().mockRejectedValue(new Error('ipc channel closed')))
    // The whole status bar must survive the rejection, not just the version chip.
    expect(screen.getByTestId('mcp-status')).toBeInTheDocument()
    fireEvent.click(screen.getByText('Help / Support'))
    expect(screen.queryByTestId('help-app-version')).not.toBeInTheDocument()
  })

  it('stays silent when getAppVersion reports failure', async () => {
    // Note the payload IS present — success:false alone must suppress it.
    await renderWithVersionResult(
      vi.fn().mockResolvedValue({ success: false, error: 'not packaged', data: { version: '1.2.3' } })
    )
    expect(screen.queryByText(/v1\.2\.3/)).not.toBeInTheDocument()
  })

  it('stays silent when getAppVersion succeeds with no payload', async () => {
    await renderWithVersionResult(vi.fn().mockResolvedValue({ success: true }))
  })

  it('stays silent when getAppVersion resolves nothing at all', async () => {
    await renderWithVersionResult(vi.fn().mockResolvedValue(undefined))
  })

  it('drops the "in vX" suffix from the What\'s New heading when the version is unknown', () => {
    ;(window as any).termpolis = {}
    render(<StatusBar />)
    fireEvent.click(screen.getByText('Help / Support'))
    expect(screen.queryByTestId('help-app-version')).not.toBeInTheDocument()
    expect(screen.getByText(/^What.s New$/)).toBeInTheDocument()
  })

  it('What\'s New covers v1.56–1.59 and no longer headlines the Qwen removal', () => {
    render(<StatusBar />)
    fireEvent.click(screen.getByText('Help / Support'))
    const list = screen.getByTestId('whats-new-current').closest('ul')!
    const t = list.textContent || ''
    expect(t).toMatch(/Model and effort per message/)
    expect(t).toMatch(/Codex effort per message/)
    expect(t).toMatch(/through the local proxy/)
    expect(t).toMatch(/Fresh session before compaction/)
    expect(t).toMatch(/before Claude compacts/)
    expect(screen.getByTestId('whats-new-current').textContent).toMatch(/v1\.60.*confirm its words.*read-only tools/)
    expect(t).not.toMatch(/Qwen/)
    expect(t).not.toMatch(/Reserved copy hotkeys/)
  })

  it('help copy matches the app: no dead Ctrl+Space, no fixed port, no live egress audit, no sync, no "~17"', () => {
    render(<StatusBar />)
    fireEvent.click(screen.getByText('Help / Support'))
    const body = document.body.textContent || ''
    expect(body).not.toMatch(/Ctrl\+Space/)
    expect(body).not.toMatch(/Autocomplete/)
    expect(screen.getByText('Auto-Fix')).toBeInTheDocument()
    expect(body).toMatch(/tries port 9315 first and moves up if that port is taken/)
    expect(body).not.toMatch(/~17/)
    expect(body).toMatch(/a notice appears at the bottom of the window/)
    expect(body).toMatch(/Per-agent egress audit — off in this version/)
    expect(body).toMatch(/Termpolis does not sync it.*Settings → General → Import \/ Export Memory/)
    expect(body).not.toMatch(/point it at a folder you already sync/)
  })

  it('stamps the version into the What\'s New heading once it is known', async () => {
    render(<StatusBar />)
    fireEvent.click(screen.getByText('Help / Support'))
    expect(await screen.findByText(/^What.s New in v9\.9\.9$/)).toBeInTheDocument()
  })
})

// -- Running-agent tally --

describe('StatusBar — running agent tally', () => {
  it('counts thinking agents as running and ignores idle/done ones', () => {
    mockSwarmActive = true
    mockSwarmAgents = [
      { terminalId: 't1', agentName: 'Claude', role: 'Plan', status: 'thinking' },
      { terminalId: 't2', agentName: 'Codex', role: 'Build', status: 'working' },
      { terminalId: 't3', agentName: 'Gemini', role: 'Docs', status: 'idle' },
      { terminalId: 't4', agentName: 'Claude', role: 'Review', status: 'done' },
    ]
    render(<StatusBar />)
    expect(screen.getByText('(2/4)')).toBeInTheDocument()
    expect(screen.queryByText(/err/)).not.toBeInTheDocument()
  })
})
