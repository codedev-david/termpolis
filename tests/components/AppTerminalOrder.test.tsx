// 1.65.0: App's own terminal keys follow the sidebar list. Ctrl+Tab / Ctrl+Shift+Tab step through the
// rows it shows and Alt+1..9 picks the row with that number; a hidden terminal (a swarm worker, the
// scratch shell) is never a stop. Same harness as AppAccountSwitch.test.tsx.
import React from 'react'
import { render, act, fireEvent, cleanup, screen } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('@sentry/react', () => ({
  ErrorBoundary: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  init: vi.fn(),
  captureException: vi.fn(),
  setTag: vi.fn(),
  addBreadcrumb: vi.fn(),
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
import { _resetLimitWatchForTest } from '../../src/renderer/src/lib/limitWatch'

function bridge() {
  const api: Record<string, any> = {
    loadSession: vi.fn(async () => ({ success: true, data: { terminals: [], workspaces: [] } })),
    saveSession: vi.fn(),
    readTerminalBuffer: vi.fn(async () => ({ success: true, data: { output: '' } })),
    writeToTerminal: vi.fn(),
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
  ;(window as any).mcpEvents = { onTerminalCreated: vi.fn(() => () => {}), onTerminalClosed: vi.fn(() => () => {}) }
}

const term = (id: string, hidden = false) => ({
  id, name: id, color: '', shellType: 'gitbash' as const, cwd: '/', fontSize: 13, theme: 'dark', fontFamily: 'mono',
  ...(hidden ? { hidden: true } : {}),
})
const settle = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 0)) })
const active = () => useTerminalStore.getState().activeTerminalId
const reset = { terminals: [], swarmAgents: [], activeTerminalId: null, accountSwitch: null, relaunching: {}, accountsView: null, limitBanners: [], accountMenu: null, switchRuns: {}, queuedSwitches: {} }

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  localStorage.clear()
  localStorage.setItem('termpolis.onboarding.seen.v1', '1')
  _resetLimitWatchForTest()
  useTerminalStore.setState(reset)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  delete (window as any).termpolis
  delete (window as any).mcpEvents
  useTerminalStore.setState(reset)
})

async function mount(activeId: string | null) {
  bridge()
  render(<App />)
  await settle()
  // Hidden terminals at the front, in the middle and at the end: none of them is ever a stop.
  act(() => { useTerminalStore.setState({ terminals: [term('h0', true), term('a'), term('h1', true), term('b'), term('c'), term('h2', true)], activeTerminalId: activeId }) })
}

describe('App: terminal keys follow the sidebar list (1.65.0)', () => {
  it('Ctrl+Tab steps through the shown rows, wrapping past the end and skipping hidden terminals', async () => {
    await mount('a')
    const seen: (string | null)[] = []
    for (let i = 0; i < 4; i++) { fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true }); seen.push(active()) }
    expect(seen).toEqual(['b', 'c', 'a', 'b'])
  })

  it('Ctrl+Shift+Tab steps back, wrapping past the start', async () => {
    await mount('a')
    fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true, shiftKey: true })
    expect(active()).toBe('c')
    fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true, shiftKey: true })
    expect(active()).toBe('b')
  })

  it('from a hidden or no active terminal, Ctrl+Tab goes to the first row', async () => {
    await mount('h1')
    fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true })
    expect(active()).toBe('a')
  })

  it('with every terminal hidden, Ctrl+Tab changes nothing', async () => {
    bridge()
    render(<App />)
    await settle()
    act(() => { useTerminalStore.setState({ terminals: [term('h0', true)], activeTerminalId: 'h0' }) })
    fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true })
    fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true, shiftKey: true })
    expect(active()).toBe('h0')
  })

  it('Alt+n picks the row numbered n, and a number past the last row does nothing', async () => {
    await mount('a')
    fireEvent.keyDown(window, { key: '3', altKey: true })
    expect(active()).toBe('c')
    fireEvent.keyDown(window, { key: '2', altKey: true })
    expect(active()).toBe('b')
    fireEvent.keyDown(window, { key: '4', altKey: true })
    expect(active()).toBe('b')
  })

  it('after a reorder the keys follow the new order', async () => {
    await mount('a')
    act(() => { useTerminalStore.getState().moveTerminal('c', 0) })
    fireEvent.keyDown(window, { key: '1', altKey: true })
    expect(active()).toBe('c')
    fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true })
    expect(active()).toBe('a')
  })
})
