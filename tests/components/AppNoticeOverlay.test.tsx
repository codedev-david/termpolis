import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// OF-25 (LEAD ruling 12-10): a notice that comes or goes over the terminals must not reflow them. On Windows CI the
// "🧭 Code graph" banner came in above the terminal mid-typing; the terminal area shrank by one banner, xterm fit
// again and laid out, and a keystroke's echo waited 60-130 ms on that layout. The notices now lie over the top of the
// main column (an overlay, not a slot): whatever shows, the terminal area is the main column's only child in the flow,
// so its size and place never change. jsdom has no layout, so the test reads the flow itself: every other child of
// <main> is taken out of it (absolute).

const SEEN_KEY = 'termpolis.onboarding.seen.v1'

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
vi.mock('../../src/renderer/src/hooks/useAutoCodeIndex', () => ({ startRepoResweep: () => () => {} }))
vi.mock('../../src/renderer/src/components/AgentIntegration/AgentReviewModal', async importOriginal => ({
  ...(await importOriginal<typeof import('../../src/renderer/src/components/AgentIntegration/AgentReviewModal')>()),
  agentReviewNeeded: vi.fn(async () => false),
}))
vi.mock('../../src/renderer/src/components/ConsentReview/ConsentReviewModal', () => ({
  consentNeedsReview: vi.fn(async () => false),
  ConsentReviewModal: () => null,
}))

vi.mock('../../src/renderer/src/components/Accounts/LimitBanners', () => ({ LimitBanners: () => <div data-testid="limit-banners-stub">limit</div> }))

import App from '../../src/renderer/src/App'
import { useTerminalStore } from '../../src/renderer/src/store/terminalStore'

function bridge() {
  ;(window as any).termpolis = new Proxy({} as Record<string, any>, {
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
}

const settle = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 0)) })

/** <main>'s children that take room in its column: those not taken out of the flow. */
function inFlow(): Element[] {
  const main = screen.getByRole('main')
  return [...main.children].filter((c) => !c.classList.contains('absolute') && !c.classList.contains('fixed'))
}

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem(SEEN_KEY, '1')
  bridge()
})

afterEach(() => {
  act(() => {
    useTerminalStore.getState().setMemoryNotice(null)
    useTerminalStore.getState().setSwarmNotification(null)
  })
  delete (window as any).termpolis
  localStorage.clear()
})

describe('App notices lie over the terminal area and never reflow it', () => {
  it('a memory notice coming and going leaves the terminal area the only child of the main column in the flow', async () => {
    render(<App />)
    await settle()
    const before = inFlow()
    expect(before).toHaveLength(1)
    act(() => { useTerminalStore.getState().setMemoryNotice('Memory recall unavailable') })
    expect(screen.getByText('Memory recall unavailable')).toBeInTheDocument()
    expect(inFlow()).toEqual(before)
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss memory notice' }))
    expect(screen.queryByText('Memory recall unavailable')).toBeNull()
    expect(inFlow()).toEqual(before)
  })

  it('a swarm notification coming and going leaves the terminal area as it was', async () => {
    render(<App />)
    await settle()
    const before = inFlow()
    act(() => { useTerminalStore.getState().setSwarmNotification({ type: 'success', message: 'Swarm finished' }) })
    expect(screen.getByText('Swarm finished')).toBeInTheDocument()
    expect(inFlow()).toEqual(before)
  })

  it('the usage-limit banners lie over the terminal area too', async () => {
    render(<App />)
    await settle()
    expect(screen.getByTestId('limit-banners-stub')).toBeInTheDocument()
    expect(inFlow()).toHaveLength(1)
    expect(inFlow()[0].contains(screen.getByTestId('limit-banners-stub'))).toBe(false)
  })

  it('the notices sit above the agent launch overlay and below the dialogs', async () => {
    render(<App />)
    await settle()
    act(() => { useTerminalStore.getState().setMemoryNotice('Memory recall unavailable') })
    const stack = screen.getByTestId('notice-stack')
    expect(stack.contains(screen.getByText('Memory recall unavailable'))).toBe(true)
    expect(stack).toHaveClass('absolute', 'top-0', 'inset-x-0', 'z-[45]')
  })
})
