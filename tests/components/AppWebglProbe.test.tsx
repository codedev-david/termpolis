// CTXEVICT: under the e2e harness's webglProbe flag, App puts the WebGL context budget's books on the window
// (window.__termpolis_webgl), so e2e/webgl-contexts.spec.ts can check the ledger against the contexts the page holds.
// Off the flag there is nothing there; unmounted, it goes.
import React from 'react'
import { render, cleanup } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('@sentry/react', () => ({
  ErrorBoundary: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  init: vi.fn(), captureException: vi.fn(), setTag: vi.fn(), addBreadcrumb: vi.fn(),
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
vi.mock('../../src/renderer/src/components/Onboarding/OnboardingModal', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/renderer/src/components/Onboarding/OnboardingModal')>()),
  OnboardingModal: () => null,
}))
vi.mock('../../src/renderer/src/components/AgentIntegration/AgentReviewModal', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/renderer/src/components/AgentIntegration/AgentReviewModal')>()),
  agentReviewNeeded: () => false,
}))
vi.mock('../../src/renderer/src/components/ConsentReview/ConsentReviewModal', () => ({
  consentNeedsReview: async () => false,
  ConsentReviewModal: () => null,
}))
vi.mock('../../src/renderer/src/hooks/useAutoCodeIndex', () => ({ startRepoResweep: () => () => {} }))

import App from '../../src/renderer/src/App'
import { registerWebglMember, resetWebglBudget } from '../../src/renderer/src/lib/webglBudget'

type Probe = () => { held: string[] }
const probe = (): Probe | undefined => (window as unknown as { __termpolis_webgl?: Probe }).__termpolis_webgl

function bridge(): void {
  const api: Record<string, any> = {
    loadSession: vi.fn(async () => ({ success: true, data: { terminals: [], workspaces: [] } })),
    saveSession: vi.fn(),
  }
  ;(window as any).termpolis = new Proxy(api, {
    get(target, prop) {
      if (typeof prop !== 'string' || prop === 'then') return undefined
      if (!(prop in target)) target[prop] = prop.startsWith('on') ? vi.fn(() => () => {}) : vi.fn(async () => ({ success: false, error: 'not part of this test' }))
      return target[prop]
    },
  })
  ;(window as any).mcpEvents = { onTerminalCreated: vi.fn(() => () => {}), onTerminalClosed: vi.fn(() => () => {}) }
}

beforeEach(() => {
  localStorage.clear(); localStorage.setItem('termpolis.onboarding.seen.v1', '1')
  resetWebglBudget()
  bridge()
})
afterEach(() => {
  cleanup()
  resetWebglBudget()
  delete (window as any).termpolis; delete (window as any).mcpEvents; delete (window as any).termpolisTestFlags
})

describe('App: the WebGL budget probe (e2e only)', () => {
  it('under the webglProbe flag, reads the ledger live, and goes when App unmounts', () => {
    ;(window as any).termpolisTestFlags = { agents: false, timing: false, promptTrace: false, worldProbe: false, webglProbe: true }
    const { unmount } = render(<App />)
    const read = probe() as Probe
    expect(read).toBeTypeOf('function')
    expect(read()).toEqual({ held: [] })
    const h = registerWebglMember('pane-a', { acquire: () => undefined, release: () => undefined })
    h.setVisible(true)
    expect(read()).toEqual({ held: ['pane-a'] })
    unmount()
    expect(probe()).toBeUndefined()
  })

  it('without the flag, nothing is put on the window', () => {
    ;(window as any).termpolisTestFlags = { agents: false, timing: false, promptTrace: false, worldProbe: true, webglProbe: false }
    render(<App />)
    expect(probe()).toBeUndefined()
  })
})
