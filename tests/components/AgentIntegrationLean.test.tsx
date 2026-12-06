// LEANMODE (1.64.0; on by default since 1.64.1): the lean-mode checkbox in Settings ▸ Agent Integration, and its rows in "what is written".
import React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, afterEach } from 'vitest'
import type { AgentIntegrationChange, AgentIntegrationStatus } from '../../src/shared/agentIntegration'
import { AgentIntegrationSettings } from '../../src/renderer/src/components/SettingsPane/AgentIntegrationSettings'
import { AgentWritesList } from '../../src/renderer/src/components/AgentIntegration/AgentWritesList'
import {
  LEAN_CODEX_DESCRIPTION, LEAN_CODEX_USER_SET, LEAN_FILES_DESCRIPTION, LEAN_MODE_HELP, LEAN_MODE_LABEL, LEAN_NEEDS_CONNECT,
  LEAN_NEEDS_HOOK, LEAN_RULE_DESCRIPTION,
} from '../../src/shared/leanText'

const HOME = '/home/me'

function status(over: Partial<AgentIntegrationStatus> & Record<string, unknown> = {}): AgentIntegrationStatus {
  return {
    consent: 'granted',
    legacyDetected: false,
    connected: true,
    primerHook: true,
    promptHook: false,
    agents: {
      claude: { installed: true, configPath: `${HOME}/.claude/settings.json`, registered: true },
      codex: { installed: true, configPath: `${HOME}/.codex/config.toml`, registered: true },
      gemini: { installed: false, configPath: `${HOME}/.gemini/settings.json`, registered: false },
    },
    autoAllowedTools: ['memory_search'],
    trustedFolders: [],
    codexHomeTrusted: false,
    leanMode: false,
    leanFiles: [],
    ...over,
  } as AgentIntegrationStatus
}

function bridge(initial: AgentIntegrationStatus) {
  const api = {
    agentIntegrationStatus: vi.fn(async () => ({ success: true, data: initial })),
    agentIntegrationSet: vi.fn(async (req: { connect: boolean; leanMode?: boolean }) => ({
      success: true,
      data: { status: status({ leanMode: req.leanMode === true }), changes: [] as AgentIntegrationChange[] },
    })),
    agentRemoveCodexHomeTrust: vi.fn(async () => ({ success: true, data: { changed: false } })),
  }
  ;(window as any).termpolis = api
  return api
}

async function renderLoaded() {
  render(<AgentIntegrationSettings />)
  await screen.findByTestId('agent-integration-status')
}

const leanBox = () => screen.getByTestId('agent-integration-lean-mode') as HTMLInputElement

afterEach(() => {
  vi.restoreAllMocks()
  delete (window as any).termpolis
  localStorage.clear()
})

describe('the copy', () => {
  it('is the reviewed text, and says when a change takes effect (C3)', () => {
    expect(LEAN_MODE_LABEL).toBe('Lean mode (on by default; turn it off here)')
    expect(LEAN_MODE_HELP.startsWith('On by default once your agents are connected.')).toBe(true)
    expect(LEAN_MODE_LABEL + LEAN_MODE_HELP).not.toMatch(/opt-in|off unless|off by default/i)
    expect(LEAN_MODE_HELP.endsWith(' It applies to sessions started after you change it.')).toBe(true)
    for (const part of ['/termpolis-lean-review', '/termpolis-lean-audit', 'Turning it off here removes all of it and keeps it off.', 'leaves yours alone']) {
      expect(LEAN_MODE_HELP, part).toContain(part)
    }
    expect(LEAN_NEEDS_CONNECT).toBe('Connect your agents first (above).')
    expect(LEAN_NEEDS_HOOK).toBe("Needs 'Also load project memory when any Claude Code session starts' turned on.")
    expect(LEAN_CODEX_DESCRIPTION).toContain("With lean mode on, this replaces Codex's default answer-style note.")
  })
})

describe('AgentIntegrationSettings: the lean-mode checkbox', () => {
  it('shows off when the status says off (the user turned it off), with its label and help', async () => {
    bridge(status({ leanMode: false, leanTurnedOff: true }))
    await renderLoaded()
    expect(leanBox().checked).toBe(false)
    expect(leanBox().disabled).toBe(false)
    expect(screen.getByText(LEAN_MODE_LABEL)).toBeInTheDocument()
    expect(screen.getByTestId('agent-integration-lean-help')).toHaveTextContent(LEAN_MODE_HELP)
    expect(screen.queryByTestId('agent-integration-lean-note')).toBeNull()
  })

  it('turning it on and off sends connect with leanMode, and shows the answer', async () => {
    const api = bridge(status())
    await renderLoaded()
    fireEvent.click(leanBox())
    await waitFor(() => expect(api.agentIntegrationSet).toHaveBeenCalledWith({ connect: true, leanMode: true }))
    await waitFor(() => expect(leanBox().checked).toBe(true))
    fireEvent.click(leanBox())
    await waitFor(() => expect(api.agentIntegrationSet).toHaveBeenLastCalledWith({ connect: true, leanMode: false }))
    await waitFor(() => expect(leanBox().checked).toBe(false))
  })

  it('reads its state from the status: on by default for a connected user who never touched it', async () => {
    bridge(status({ leanMode: true }))
    await renderLoaded()
    expect(leanBox().checked).toBe(true)
    expect(leanBox().disabled).toBe(false)
    expect(screen.getByText(LEAN_MODE_LABEL)).toBeInTheDocument()
  })

  it('not connected: disabled, and says to connect first', async () => {
    bridge(status({ consent: 'declined', connected: false }))
    await renderLoaded()
    expect(leanBox().disabled).toBe(true)
    expect(screen.getByTestId('agent-integration-lean-note')).toHaveTextContent(LEAN_NEEDS_CONNECT)
  })

  it('the memory hook off: disabled, and names the checkbox it needs', async () => {
    bridge(status({ primerHook: false }))
    await renderLoaded()
    expect(leanBox().disabled).toBe(true)
    expect(screen.getByTestId('agent-integration-lean-note')).toHaveTextContent(LEAN_NEEDS_HOOK)
  })

  it("on, with the user's own Codex developer_instructions: says lean mode is not added there", async () => {
    bridge(status({ leanMode: true, leanCodexUserSet: true }))
    await renderLoaded()
    expect(screen.getByTestId('agent-integration-lean-codex')).toHaveTextContent(LEAN_CODEX_USER_SET)
  })

  it('no Codex note when lean mode is off or Codex has no instructions of its own', async () => {
    bridge(status({ leanMode: true }))
    await renderLoaded()
    expect(screen.queryByTestId('agent-integration-lean-codex')).toBeNull()
  })
})

describe('AgentWritesList: the lean rows', () => {
  it('lists the lean rows while lean mode is on, and hides them when it was turned off or the hook is off', () => {
    const { unmount } = render(<AgentWritesList status={status({ leanTurnedOff: true })} />)
    expect(screen.queryByText(LEAN_RULE_DESCRIPTION)).toBeNull()
    expect(screen.queryByText(LEAN_FILES_DESCRIPTION)).toBeNull()
    unmount()
    const hookOff = render(<AgentWritesList status={status({ primerHook: false, consent: null, connected: false })} />)
    expect(screen.queryByText(LEAN_RULE_DESCRIPTION)).toBeNull()
    hookOff.unmount()
    render(<AgentWritesList status={status({ leanMode: true })} />)
    expect(screen.getByText(LEAN_RULE_DESCRIPTION)).toBeInTheDocument()
    expect(screen.getByText(LEAN_FILES_DESCRIPTION)).toBeInTheDocument()
    expect(screen.getByText(LEAN_CODEX_DESCRIPTION)).toBeInTheDocument()
  })

  it("leaves the Codex lean row out when the user's own developer_instructions are in use", () => {
    render(<AgentWritesList status={status({ leanMode: true, leanCodexUserSet: true })} />)
    expect(screen.getByText(LEAN_FILES_DESCRIPTION)).toBeInTheDocument()
    expect(screen.queryByText(LEAN_CODEX_DESCRIPTION)).toBeNull()
  })
})

describe('AgentWritesList: the disclosure before the user agrees says lean mode will be on', () => {
  it('onboarding (no status yet) lists the lean rows, worded as on by default', () => {
    render(<AgentWritesList />)
    expect(screen.getByText(LEAN_RULE_DESCRIPTION)).toBeInTheDocument()
    expect(screen.getByText(LEAN_FILES_DESCRIPTION)).toBeInTheDocument()
    expect(screen.getByText(LEAN_CODEX_DESCRIPTION)).toBeInTheDocument()
    expect(LEAN_RULE_DESCRIPTION).toContain('on by default')
  })

  it('the one-time review (consent not yet given) and a disconnected Settings list them, unless the user turned it off', () => {
    const review = render(<AgentWritesList status={status({ consent: null, legacyDetected: true, leanMode: false })} />)
    expect(screen.getByText(LEAN_FILES_DESCRIPTION)).toBeInTheDocument()
    review.unmount()
    const declined = render(<AgentWritesList status={status({ consent: 'declined', connected: false, leanMode: false })} />)
    expect(screen.getByText(LEAN_RULE_DESCRIPTION)).toBeInTheDocument()
    declined.unmount()
    render(<AgentWritesList status={status({ consent: 'declined', connected: false, leanMode: false, leanTurnedOff: true })} />)
    expect(screen.queryByText(LEAN_RULE_DESCRIPTION)).toBeNull()
  })
})
