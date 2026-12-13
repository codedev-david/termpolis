// OF25 (DSN, 12-12): App loads the emoji fallback font once, in an idle moment after the first mount. The call lives in App's
// mount effect, so this test fails if it is removed from there. Against the real App, with no terminal open.
import React from 'react'
import { render, act, cleanup } from '@testing-library/react'
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'

vi.mock('@xterm/xterm/css/xterm.css', () => ({}))
// The real prewarm, with its schedule call counted.
vi.mock('../../src/renderer/src/lib/emojiPrewarm', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/src/lib/emojiPrewarm')>()
  return { ...actual, scheduleEmojiPrewarm: vi.fn(actual.scheduleEmojiPrewarm) }
})

vi.mock('@sentry/react', () => ({
  ErrorBoundary: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  init: vi.fn(), captureException: vi.fn(), setTag: vi.fn(), addBreadcrumb: vi.fn(),
}))
vi.mock('../../src/renderer/src/components/TitleBar/TitleBar', () => ({ TitleBar: () => null }))
vi.mock('../../src/renderer/src/components/Sidebar/Sidebar', () => ({ Sidebar: () => null }))
vi.mock('../../src/renderer/src/components/StatusBar/StatusBar', () => ({ StatusBar: () => null }))
vi.mock('../../src/renderer/src/components/UpdateBanner/UpdateBanner', () => ({ UpdateBanner: () => null }))
vi.mock('../../src/renderer/src/components/SecretSentBanner/SecretSentBanner', () => ({ SecretSentBanner: () => null }))
vi.mock('../../src/renderer/src/components/ShieldScanFailedBanner/ShieldScanFailedBanner', () => ({ ShieldScanFailedBanner: () => null }))
vi.mock('../../src/renderer/src/components/Welcome/Welcome', () => ({ Welcome: () => null }))
vi.mock('../../src/renderer/src/lib/monaco-bootstrap', () => ({}))
vi.mock('../../src/renderer/src/components/SettingsPane/SettingsPane', () => ({ SettingsPane: () => <div data-testid="settings-pane" /> }))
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
vi.mock('../../src/renderer/src/hooks/useAutoCodeIndex', () => ({ startRepoResweep: () => () => {}, useAutoCodeIndex: () => {} }))

// What a pane feeds its output to, made inert (TerminalPaneHidden.test.tsx does the same).
vi.mock('../../src/renderer/src/corrections/correctionEngine', () => ({ getSuggestion: vi.fn(() => Promise.resolve(null)) }))
vi.mock('../../src/renderer/src/hooks/useAgentDetection', () => ({
  useAgentDetection: vi.fn(() => ({ detectedAgent: null, processAgentDetection: vi.fn(), agentDetectedRef: { current: false } })),
}))
vi.mock('../../src/renderer/src/hooks/useAutoPrimer', () => ({
  useAutoPrimer: vi.fn(),
  useCompactionReprimer: () => vi.fn(),
  useSessionReflection: () => vi.fn(),
}))
vi.mock('../../src/renderer/src/hooks/useSessionRecording', () => ({
  useSessionRecording: vi.fn(() => ({
    isRecording: false, startRecording: vi.fn(), stopRecording: vi.fn(), appendRecordingEntry: vi.fn(), isRecordingRef: { current: false },
  })),
}))
vi.mock('../../src/renderer/src/lib/voice/voiceEngines', () => ({
  createVoiceEngine: () => ({ transcribe: vi.fn(), warm: vi.fn(async () => {}), dispose: vi.fn() }),
}))
vi.mock('../../src/renderer/src/components/CommandFix/CommandFixBanner', () => ({ CommandFixBanner: () => <div /> }))
vi.mock('../../src/renderer/src/components/StatusBar/TerminalStatusBar', () => ({ TerminalStatusBar: () => <div /> }))
vi.mock('../../src/renderer/src/components/DiffViewer/DiffViewer', () => ({ DiffViewer: () => <div /> }))
vi.mock('../../src/renderer/src/components/PinnedOutput/PinnedOutput', () => ({ PinnedOutput: () => <div /> }))

import App from '../../src/renderer/src/App'
import { useTerminalStore } from '../../src/renderer/src/store/terminalStore'
import * as prewarm from '../../src/renderer/src/lib/emojiPrewarm'

const realMatchMedia = (window as { matchMedia?: unknown }).matchMedia
const realIdle = (window as { requestIdleCallback?: unknown }).requestIdleCallback

function bridge(platform = 'win32'): void {
  const api: Record<string, unknown> = {
    loadSession: vi.fn(async () => ({ success: true, data: { terminals: [], workspaces: [] } })),
    saveSession: vi.fn(),
    platformInfo: { platform, windowsPty: { backend: 'conpty', buildNumber: 22631 } },
  }
  ;(window as unknown as { termpolis: unknown }).termpolis = new Proxy(api, {
    get(target, prop) {
      if (typeof prop !== 'string' || prop === 'then') return undefined
      if (!(prop in target)) target[prop] = prop.startsWith('on') ? vi.fn(() => () => {}) : vi.fn(async () => ({ success: false, error: 'not part of this test' }))
      return target[prop]
    },
  })
  ;(window as unknown as { mcpEvents: unknown }).mcpEvents = { onTerminalCreated: vi.fn(() => () => {}), onTerminalClosed: vi.fn(() => () => {}) }
}

const settle = async (ms: number): Promise<void> => {
  await act(async () => { await new Promise((r) => setTimeout(r, ms)) })
}

beforeAll(() => {
  ;(window as unknown as { matchMedia: unknown }).matchMedia = (q: string) => ({
    matches: false, media: q, onchange: null,
    addEventListener: () => undefined, removeEventListener: () => undefined,
    addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false,
  })
  vi.stubGlobal('ResizeObserver', class { observe(): void {} unobserve(): void {} disconnect(): void {} })
})
afterAll(() => {
  ;(window as unknown as { matchMedia: unknown }).matchMedia = realMatchMedia
  vi.unstubAllGlobals()
})

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('termpolis.onboarding.seen.v1', '1')
  prewarm.resetEmojiPrewarm()
  vi.mocked(prewarm.scheduleEmojiPrewarm).mockClear()
  // jsdom has no requestIdleCallback: the timer path runs. (A page that has one takes the idle path, covered in emojiPrewarm.test.ts.)
  delete (window as unknown as { requestIdleCallback?: unknown }).requestIdleCallback
  bridge()
})
afterEach(() => {
  cleanup()
  if (realIdle) (window as unknown as { requestIdleCallback?: unknown }).requestIdleCallback = realIdle
  useTerminalStore.setState({ terminals: [], activeTerminalId: null, viewMode: 'tabs', paneTree: null, showSettings: false })
  delete (window as unknown as { termpolis?: unknown }).termpolis
  delete (window as unknown as { mcpEvents?: unknown }).mcpEvents
})

describe('App loads the emoji fallback font once after the first mount (OF25)', () => {
  it('schedules the prewarm from its mount effect, and it runs', async () => {
    render(<App />)
    expect(prewarm.scheduleEmojiPrewarm).toHaveBeenCalledTimes(1)
    expect(prewarm.emojiPrewarmDone()).toBe(false) // not at mount: first paint is not delayed
    await settle(prewarm.PREWARM_FALLBACK_MS + 200)
    expect(prewarm.emojiPrewarmDone()).toBe(true)
    expect(document.body.textContent ?? '').not.toContain(prewarm.PREWARM_GLYPHS) // nothing of it is left on the page
  })

  it('cancels the prewarm when App unmounts before it runs', async () => {
    render(<App />)
    cleanup()
    await settle(prewarm.PREWARM_FALLBACK_MS + 200)
    expect(prewarm.emojiPrewarmDone()).toBe(false)
  })
})

describe('App does nothing about the emoji font off Windows (OF25, LEAD ruling R1)', () => {
  it.each(['darwin', 'linux'])('on %j the mount effect runs but loads nothing and leaves no element', async (platform) => {
    bridge(platform)
    render(<App />)
    expect(prewarm.scheduleEmojiPrewarm).toHaveBeenCalledTimes(1)
    await settle(prewarm.PREWARM_FALLBACK_MS + 200)
    expect(prewarm.emojiPrewarmDone()).toBe(false)
  })
})
