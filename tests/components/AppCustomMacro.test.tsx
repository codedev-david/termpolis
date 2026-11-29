import React from 'react'
import { render, act, fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// App-level wiring of a custom macro (a user-defined shortcut) pressed outside any terminal. The harness is
// AppMcpTerminals.test.tsx's: App with its panes stubbed and a bridge that answers every call.

vi.mock('@sentry/react', () => ({
  init: vi.fn(),
  close: vi.fn(() => Promise.resolve(true)),
  getClient: vi.fn(() => undefined),
  addBreadcrumb: vi.fn(),
  captureException: vi.fn(),
}))

vi.mock('../../src/renderer/src/components/TitleBar/TitleBar', () => ({ TitleBar: () => null }))
vi.mock('../../src/renderer/src/components/Sidebar/Sidebar', () => ({ Sidebar: () => null }))
vi.mock('../../src/renderer/src/components/TabView/TabView', () => ({ TabView: () => null }))
vi.mock('../../src/renderer/src/components/SplitView/SplitView', () => ({ SplitView: () => null }))
vi.mock('../../src/renderer/src/components/StatusBar/StatusBar', () => ({ StatusBar: () => null }))
vi.mock('../../src/renderer/src/components/UpdateBanner/UpdateBanner', () => ({ UpdateBanner: () => null }))
vi.mock('../../src/renderer/src/components/SecretSentBanner/SecretSentBanner', () => ({ SecretSentBanner: () => null }))
vi.mock('../../src/renderer/src/components/ShieldScanFailedBanner/ShieldScanFailedBanner', () => ({ ShieldScanFailedBanner: () => null }))
vi.mock('../../src/renderer/src/components/Welcome/Welcome', () => ({ Welcome: () => null }))
vi.mock('../../src/renderer/src/components/Onboarding/OnboardingModal', async importOriginal => ({
  ...(await importOriginal<typeof import('../../src/renderer/src/components/Onboarding/OnboardingModal')>()),
  OnboardingModal: () => null,
}))
vi.mock('../../src/renderer/src/components/AgentIntegration/AgentReviewModal', async importOriginal => ({
  ...(await importOriginal<typeof import('../../src/renderer/src/components/AgentIntegration/AgentReviewModal')>()),
  agentReviewNeeded: () => false,
}))
vi.mock('../../src/renderer/src/components/ConsentReview/ConsentReviewModal', () => ({
  consentNeedsReview: async () => false,
  ConsentReviewModal: () => null,
}))
vi.mock('../../src/renderer/src/hooks/useAutoCodeIndex', () => ({ startRepoResweep: () => () => {} }))

import App from '../../src/renderer/src/App'
import { useTerminalStore } from '../../src/renderer/src/store/terminalStore'

type Created = { id: string; name: string; shell: string; cwd: string; remote?: boolean; agentCommand?: string }

let emitCreated: ((data: Created) => void) | null = null

/** Every bridge call App makes: a harmless answer for each, the session load and save named. */
function bridge() {
  const api: Record<string, any> = {
    loadSession: vi.fn(async () => ({ success: true, data: { terminals: [], workspaces: [] } })),
    saveSession: vi.fn(),
  }
  ;(window as any).termpolis = new Proxy(api, {
    get(target, prop) {
      if (typeof prop !== 'string' || prop === 'then') return undefined
      if (!(prop in target)) {
        target[prop] = prop.startsWith('on')
          ? vi.fn(() => () => {})
          : vi.fn(async () => ({ success: false, error: 'not part of this test' }))
      }
      return target[prop]
    },
  })
  ;(window as any).mcpEvents = {
    onTerminalCreated: vi.fn((cb: (data: Created) => void) => { emitCreated = cb; return () => { emitCreated = null } }),
    onTerminalClosed: vi.fn(() => () => {}),
  }
  return api
}

const settle = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 0)) })

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('termpolis.onboarding.seen.v1', '1')
  emitCreated = null
  useTerminalStore.setState({ terminals: [], swarmAgents: [], activeTerminalId: null })
})

afterEach(() => {
  delete (window as any).termpolis
  delete (window as any).mcpEvents
  useTerminalStore.setState({ terminals: [], swarmAgents: [], activeTerminalId: null })
  localStorage.clear()
})

// FLAKES R3 (FR3-4): a macro is a person's key combo wherever it is pressed. The global handler sends it to the active
// terminal tagged as typing, as the same macro pressed inside a terminal is, so the world compile gives way to it.
describe("App: a custom macro pressed outside a terminal", () => {
  it("is sent to the active terminal as a person's typing, never as an untagged write", async () => {
    const api = bridge()
    render(<App />)
    await settle()
    act(() => {
      useTerminalStore.setState({
        activeTerminalId: 't-macro',
        customKeybindings: [{ id: 'm', label: 'GS', combo: 'Ctrl+Alt+G', text: 'git status', runOnSend: true }],
      })
    })
    fireEvent.keyDown(document.body, { key: 'g', code: 'KeyG', ctrlKey: true, altKey: true })
    expect(api.typeToTerminal).toHaveBeenCalledWith('t-macro', 'git status\r')
    expect(api.writeToTerminal?.mock.calls.some((c: unknown[]) => c[1] === 'git status\r') ?? false).toBe(false)
  })
})

// FLAKES R3 (FR3-4): "run <command>" in the command palette types the person's own command, so it is tagged too.
describe('App: a command typed into the command palette', () => {
  it("is sent to the active terminal as a person's typing", async () => {
    const api = bridge()
    render(<App />)
    await settle()
    act(() => { useTerminalStore.setState({ activeTerminalId: 't-run' }) })
    fireEvent.keyDown(document.body, { key: 'k', code: 'KeyK', ctrlKey: true, metaKey: navigator.platform.startsWith('Mac') })
    const input = await screen.findByPlaceholderText('Type a command...')
    fireEvent.change(input, { target: { value: 'run npm test' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(api.typeToTerminal).toHaveBeenCalledWith('t-run', 'npm test\r'))
    expect(api.writeToTerminal?.mock.calls.some((c: unknown[]) => c[1] === 'npm test\r') ?? false).toBe(false)
  })
})
