// TYPEP95-2 keep-alive: a terminal's pane lives from the terminal's first show to its close. Switching tabs -> split ->
// tabs, and opening and closing Settings, moves the pane; it does not rebuild it. Before, every switch built a new xterm
// Terminal, asked main for the replay again and took a new WebGL lease (REMOUNT-D1, the :154 slow-key window).
//
// Against the REAL App, TabView, SplitView, TerminalPane, terminal store and WebGL budget, with a real xterm. Counters,
// not wall-clock: Terminal instances built, replay requests, budget registrations and unregistrations, GPU renderers
// made, and pty resizes while a pane is parked. The lead's conditions are checked here too: (b) a parked pane keeps the
// context it holds and a never-shown pane holds nothing, (c) a parked pane never resizes its pty, (d) the parking place
// is aria-hidden and inert, focus comes back to the active pane, and a shortcut does not reach a parked pane.
import React from 'react'
import { render, act, cleanup } from '@testing-library/react'
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import type { Terminal } from '@xterm/xterm'

const h = vi.hoisted(() => ({
  terms: [] as Array<Terminal>,
  webgl: { created: 0, disposed: 0 },
  reg: [] as string[],
  unreg: [] as string[],
  replays: [] as string[],
  resizes: [] as Array<{ id: string; cols: number; rows: number; parked: boolean }>,
  cleared: [] as string[],
  parkedPhase: false,
}))

vi.mock('@xterm/xterm', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@xterm/xterm')>()
  class CountedTerminal extends actual.Terminal {
    constructor(opts?: ConstructorParameters<typeof actual.Terminal>[0]) {
      super(opts)
      h.terms.push(this)
    }
    open(parent: HTMLElement): void {
      super.open(parent)
      const core = (this as unknown as { _core: { _renderService: object } })._core
      Object.defineProperty(core._renderService, 'dimensions', {
        configurable: true,
        get: () => ({
          css: { canvas: { width: 0, height: 0 }, cell: { width: 9, height: 17 } },
          device: { canvas: { width: 0, height: 0 }, cell: { width: 9, height: 17 }, char: { width: 9, height: 17, left: 0, top: 0 } },
        }),
      })
    }
  }
  return { ...actual, Terminal: CountedTerminal }
})
vi.mock('@xterm/addon-webgl', () => ({
  WebglAddon: function (this: Record<string, unknown>) {
    h.webgl.created++
    this.activate = vi.fn()
    this.dispose = vi.fn(() => { h.webgl.disposed++ })
    this.onContextLoss = vi.fn()
  },
}))
vi.mock('../../src/renderer/src/lib/webglSupport', () => ({
  hardwareWebglNow: () => true,
  askHardwareWebgl: async () => true,
  watchHardwareWebgl: () => () => undefined,
}))
// The real budget, with its pane registrations counted.
vi.mock('../../src/renderer/src/lib/webglBudget', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/src/lib/webglBudget')>()
  return {
    ...actual,
    registerWebglPane: (id: string, pane: Parameters<typeof actual.registerWebglPane>[1]) => {
      h.reg.push(id)
      const off = actual.registerWebglPane(id, pane)
      return () => { h.unreg.push(id); off() }
    },
  }
})
vi.mock('@xterm/xterm/css/xterm.css', () => ({}))

// App's furniture, as in AppWebglProbe.test.tsx; the views and the panes are real.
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
import { resetWebglBudget } from '../../src/renderer/src/lib/webglBudget'
import { resetWriteScheduler } from '../../src/renderer/src/lib/writeScheduler'

const observers: Array<{ cb: () => void; el: Element }> = []
const realGetComputedStyle = window.getComputedStyle.bind(window)
const realMatchMedia = (window as { matchMedia?: unknown }).matchMedia

function bridge(): void {
  const api: Record<string, unknown> = {
    loadSession: vi.fn(async () => ({ success: true, data: { terminals: [], workspaces: [] } })),
    saveSession: vi.fn(),
    readTerminalBuffer: (id: string) => { h.replays.push(id); return Promise.resolve({ success: true, data: { output: '' } }) },
    resizeTerminal: (id: string, cols: number, rows: number) => { h.resizes.push({ id, cols, rows, parked: h.parkedPhase }) },
    clearTerminalBuffer: (id: string) => { h.cleared.push(id); return Promise.resolve({ success: true, data: {} }) },
    writeToTerminal: vi.fn(),
    platformInfo: { platform: 'win32', windowsPty: { backend: 'conpty', buildNumber: 22631 } },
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

const terminal = (id: string) => ({
  id, name: `Terminal ${id}`, shellType: 'bash', cwd: '/home/user', fontSize: 14, theme: 'dark', fontFamily: 'monospace', color: '#22d3ee',
})
const settle = async (ms = 150): Promise<void> => {
  await act(async () => { await new Promise((r) => setTimeout(r, ms)) })
}
const paneOf = (id: string): HTMLElement | null => document.querySelector(`[data-terminal-id="${id}"]`)

beforeAll(() => {
  ;(window as unknown as { matchMedia: unknown }).matchMedia = (q: string) => ({
    matches: false, media: q, onchange: null,
    addEventListener: () => undefined, removeEventListener: () => undefined,
    addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false,
  })
  vi.stubGlobal('ResizeObserver', class {
    private cb: () => void
    constructor(cb: () => void) { this.cb = cb }
    observe(el: Element): void { observers.push({ cb: this.cb, el }) }
    unobserve(): void {}
    disconnect(): void {
      for (let i = observers.length - 1; i >= 0; i--) if (observers[i].cb === this.cb) observers.splice(i, 1)
    }
  })
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => setTimeout(() => cb(), 16))
  vi.stubGlobal('cancelAnimationFrame', (id: ReturnType<typeof setTimeout>) => clearTimeout(id))
  // Every container measures 1000 x 600, parked or not: what keeps a parked pane from resizing its pty is the pane, not
  // a zero-size measurement.
  window.getComputedStyle = ((el: Element, pseudo?: string | null) => {
    const real = realGetComputedStyle(el, pseudo)
    const isXterm = el.classList?.contains('xterm') === true
    const isContainer = Array.from(el.children ?? []).some((c) => c.classList.contains('xterm'))
    if (!isXterm && !isContainer) return real
    return new Proxy(real, {
      get(target, prop) {
        if (prop === 'getPropertyValue') {
          return (name: string): string => {
            if (isContainer && name === 'width') return '1000px'
            if (isContainer && name === 'height') return '600px'
            if (isXterm && name.startsWith('padding-')) return '4px'
            return target.getPropertyValue(name)
          }
        }
        const v = Reflect.get(target, prop)
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v
      },
    }) as CSSStyleDeclaration
  }) as typeof window.getComputedStyle
})

afterAll(() => {
  window.getComputedStyle = realGetComputedStyle
  ;(window as unknown as { matchMedia: unknown }).matchMedia = realMatchMedia
  vi.unstubAllGlobals()
})

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('termpolis.onboarding.seen.v1', '1')
  localStorage.setItem('termpolis.echoTrace', '0')
  resetWebglBudget()
  resetWriteScheduler()
  h.terms.length = 0
  h.webgl.created = 0
  h.webgl.disposed = 0
  h.reg.length = 0
  h.unreg.length = 0
  h.replays.length = 0
  h.resizes.length = 0
  h.cleared.length = 0
  h.parkedPhase = false
  observers.length = 0
  bridge()
})
afterEach(async () => {
  cleanup()
  await new Promise((r) => setTimeout(r, 80)) // the panes' deferred disposes
  resetWebglBudget()
  resetWriteScheduler()
  useTerminalStore.setState({ terminals: [], activeTerminalId: null, viewMode: 'tabs', paneTree: null, showSettings: false })
  delete (window as unknown as { termpolis?: unknown }).termpolis
  delete (window as unknown as { mcpEvents?: unknown }).mcpEvents
})

// Soft assertions: a red run on main lists every condition the old remount breaks, not only the first.
describe('App keep-alive: a pane is moved between views, never rebuilt (TYPEP95-2)', () => {
  it('tabs -> split -> tabs and Settings open/close keep the same Terminal, replay and WebGL lease', async () => {
    render(<App />)
    await settle(50) // the session restore ends
    await act(async () => {
      useTerminalStore.setState({
        terminals: [terminal('t1'), terminal('t2')] as never,
        activeTerminalId: 't1', viewMode: 'tabs', paneTree: null, showSettings: false,
      })
    })
    await settle()

    // Tabs: both panes are built once and replayed once; only t1 is on screen.
    const t1 = h.terms.find((t) => paneOf('t1')?.contains(t.element ?? null))
    expect.soft(h.terms).toHaveLength(2)
    expect.soft([...h.replays].sort()).toEqual(['t1', 't2'])
    expect.soft(h.reg).toEqual(['t1']) // (b) a pane registers its lease on its first show: t2 has never been on screen
    expect.soft(h.webgl.created).toBe(1)

    // Split: both on screen. t2 is shown for the first time and takes its lease; nothing is rebuilt.
    await act(async () => { useTerminalStore.getState().toggleViewMode() })
    await settle()
    expect.soft(useTerminalStore.getState().viewMode).toBe('split')
    expect.soft(h.reg).toEqual(['t1', 't2'])
    // Back to tabs: t2 is hidden and keeps the context it holds (CTXEVICT's hidden-warm rule).
    await act(async () => { useTerminalStore.getState().toggleViewMode() })
    await settle()
    expect.soft(paneOf('t1')?.contains(document.activeElement) ?? false).toBe(true) // (d) focus comes back

    // Settings: both panes are parked, attached to the document, hidden from assistive tech and inert.
    await act(async () => { useTerminalStore.getState().setShowSettings(true) })
    await settle()
    const parking = document.querySelector('[data-terminal-parking]') as HTMLElement | null
    expect.soft(parking).not.toBeNull()
    expect.soft(parking?.isConnected).toBe(true)
    expect.soft(parking?.getAttribute('aria-hidden')).toBe('true')
    expect.soft(parking?.hasAttribute('inert')).toBe(true)
    expect.soft(parking?.contains(paneOf('t1'))).toBe(true)
    expect.soft(parking?.contains(paneOf('t2'))).toBe(true)
    // (c) A window resize, a font change and a shortcut while parked reach no pty and no pane.
    h.parkedPhase = true
    await act(async () => {
      for (const o of observers.slice()) o.cb()
      useTerminalStore.setState((s) => ({ terminals: s.terminals.map((t) => ({ ...t, fontSize: 15 })) }))
      window.dispatchEvent(new CustomEvent('termpolis:clear-terminal', { detail: 't1' }))
    })
    await settle(300)
    h.parkedPhase = false
    expect.soft(h.resizes.filter((r) => r.parked)).toEqual([])
    expect.soft(h.cleared).toEqual([])

    await act(async () => { useTerminalStore.getState().setShowSettings(false) })
    await settle()

    // The same two Terminals, never rebuilt; no second replay; no lease given up and taken again; no new context.
    expect.soft(h.terms).toHaveLength(2)
    expect.soft(paneOf('t1')?.contains(t1?.element ?? null)).toBe(true)
    expect.soft([...h.replays].sort()).toEqual(['t1', 't2'])
    expect.soft(h.unreg).toEqual([])
    expect.soft(h.reg).toEqual(['t1', 't2'])
    expect.soft(h.webgl.created).toBe(2)
    expect.soft(h.webgl.disposed).toBe(0)
    // Shown again, the pane fits once and tells its pty.
    expect.soft(h.resizes.some((r) => r.id === 't1' && r.cols > 2)).toBe(true)
  })

  it('a pane parked again before its show-fit runs does not fit or resize its pty', async () => {
    render(<App />)
    await settle(50)
    await act(async () => {
      useTerminalStore.setState({
        terminals: [terminal('t1')] as never,
        activeTerminalId: 't1', viewMode: 'tabs', paneTree: null, showSettings: false,
      })
    })
    await settle()
    await act(async () => { useTerminalStore.getState().setShowSettings(true) })
    await settle()
    // Shown (the visibility effect queues its fit) and parked again in the same task, before that fit runs.
    act(() => { useTerminalStore.getState().setShowSettings(false) })
    act(() => { useTerminalStore.getState().setShowSettings(true) })
    h.parkedPhase = true
    await settle(300)
    h.parkedPhase = false
    expect(document.querySelector('[data-terminal-parking]')?.contains(paneOf('t1'))).toBe(true)
    expect(h.resizes.filter((r) => r.parked)).toEqual([])
  })

  // KEEPSCROLL: moving the pane resets its scroll element's offset in a browser (not in jsdom), so the pane makes xterm
  // write it again on every new placement, once it is on screen; the e2e terminal-keepalive-scroll shows the wheel jump.
  it('a pane shown in a new place has xterm put its scroll offset back, at the line it showed', async () => {
    render(<App />)
    await settle(50)
    await act(async () => {
      useTerminalStore.setState({
        terminals: [terminal('t1'), terminal('t2')] as never,
        activeTerminalId: 't1', viewMode: 'tabs', paneTree: null, showSettings: false,
      })
    })
    await settle()
    const t1 = h.terms.find((t) => paneOf('t1')?.contains(t.element ?? null))!
    const t2 = h.terms.find((t) => paneOf('t2')?.contains(t.element ?? null))!
    await new Promise<void>((resolve) => t1.write(Array.from({ length: 120 }, (_, i) => `line ${i}`).join('\r\n'), resolve))
    await new Promise<void>((resolve) => t2.write(Array.from({ length: 120 }, (_, i) => `line ${i}`).join('\r\n'), resolve))
    const scrolled: Record<string, number[]> = { t1: [], t2: [] }
    for (const [id, t] of [['t1', t1], ['t2', t2]] as const) {
      const orig = t.scrollLines.bind(t)
      t.scrollLines = (n: number) => { scrolled[id].push(n); orig(n) }
    }
    const bottom = t1.buffer.active.baseY
    expect(bottom).toBeGreaterThan(0)

    await act(async () => { useTerminalStore.getState().setShowSettings(true) })
    await settle()
    expect.soft(scrolled).toEqual({ t1: [], t2: [] }) // parked: nothing on screen to put back
    await act(async () => { useTerminalStore.getState().setShowSettings(false) })
    await settle()
    // t1 is on screen in its new slot: one line up and back, still at the bottom. t2 is hidden behind it: not yet.
    expect.soft(scrolled).toEqual({ t1: [-1, 1], t2: [] })
    expect.soft(t1.buffer.active.viewportY).toBe(bottom)

    // t2 shown in the slot it took while hidden: put back then, once; t1 hidden again does nothing.
    await act(async () => { useTerminalStore.getState().setActiveTerminal('t2') })
    await settle()
    expect.soft(scrolled).toEqual({ t1: [-1, 1], t2: [-1, 1] })
    expect.soft(t2.buffer.active.viewportY).toBe(t2.buffer.active.baseY)
    // Shown again in the same place: no move, nothing to put back.
    await act(async () => { useTerminalStore.getState().setActiveTerminal('t1') })
    await settle()
    expect.soft(scrolled).toEqual({ t1: [-1, 1], t2: [-1, 1] })
  })

  it('closing a terminal unmounts its pane, gives up its lease and removes its host', async () => {
    render(<App />)
    await settle(50)
    await act(async () => {
      useTerminalStore.setState({
        terminals: [terminal('t1'), terminal('t2')] as never,
        activeTerminalId: 't1', viewMode: 'tabs', paneTree: null, showSettings: false,
      })
    })
    await settle()
    await act(async () => { useTerminalStore.getState().removeTerminal('t1') })
    await settle()
    expect.soft(paneOf('t1')).toBeNull()
    expect.soft(h.unreg).toEqual(['t1'])
    expect.soft(document.querySelector('[data-terminal-host="t1"]')).toBeNull()
    expect.soft(paneOf('t2')).not.toBeNull()
  })
})
