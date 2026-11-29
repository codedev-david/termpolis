/**
 * TerminalPane — error paths, fallbacks and disposal races.
 *
 * TerminalPane.test.tsx covers the happy paths. This file deliberately targets the
 * arms that only run when something GOES WRONG or a value is missing:
 *
 *   • the WebGL renderer probe (hardware vs software GL, a throwing addon)
 *   • every rejected clipboard/IPC promise (a `.catch` that never ran is an
 *     unhandled rejection in production)
 *   • the `disposed` guards — a stale callback from a torn-down terminal must not
 *     write state into the terminal that replaced it
 *   • keyboard copy-mode word motions over an absent buffer line
 *   • the voice hotkey permutations (already-listening, key auto-repeat, blank sendKey)
 *   • the v1.25.3 rule: a LAUNCH-PRIMED terminal is NEVER typed into on compaction
 *
 * Every test asserts on observable behaviour (a call with specific args, rendered
 * output, a state transition, or a call that must NOT happen).
 */
import React from 'react'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { MAX_WEBGL_CONTEXTS, resetWebglBudget, setWebglPaneVisible } from '../../src/renderer/src/lib/webglBudget'
import { askHardwareWebgl, forgetHardwareWebgl, resetHardwareWebglForTests, warmHardwareWebgl } from '../../src/renderer/src/lib/webglSupport'
import { __setHomedirForTests } from '../../src/renderer/src/lib/platform'

// ---------------------------------------------------------------------------
// Hoisted mock state. Callbacks are collected into ARRAYS (not a single "last"
// slot) so a stale callback registered by a torn-down terminal effect survives a
// re-render and can be fired on purpose — that is how the `disposed` guards are
// tested for real instead of with a vacuous "does not throw".
// ---------------------------------------------------------------------------
const H = vi.hoisted(() => {
  const bufferLines = ['echo hello world', 'line-1', 'line-2', 'line-3', 'line-4']
  const term = {
    open: vi.fn(),
    focus: vi.fn(),
    write: vi.fn(),
    paste: vi.fn(),
    dispose: vi.fn(),
    onData: vi.fn(),
    attachCustomKeyEventHandler: vi.fn(),
    attachCustomWheelEventHandler: vi.fn(),
    getSelection: vi.fn(() => '' as any),
    hasSelection: vi.fn(() => false),
    onSelectionChange: vi.fn(() => ({ dispose: vi.fn() })),
    clearSelection: vi.fn(),
    selectAll: vi.fn(),
    select: vi.fn(),
    reset: vi.fn(),
    scrollToBottom: vi.fn(),
    loadAddon: vi.fn(),
    parser: { registerCsiHandler: vi.fn(), registerOscHandler: vi.fn() },
    unicode: { activeVersion: '11', register: vi.fn() },
    options: {} as Record<string, any>,
    cols: 80,
    rows: 24,
    buffer: {
      active: {
        type: 'normal',
        length: bufferLines.length,
        viewportY: 0,
        cursorX: 0,
        cursorY: 0,
        baseY: 0,
        getLine: vi.fn((i: number) => null as any),
      },
    },
  }

  return {
    term,
    bufferLines,
    lastTerminalOptions: null as any,
    // captured callbacks — index 0 is the FIRST terminal effect, and stays valid
    // after that effect has been disposed.
    dataCbs: [] as ((d: string) => void)[],
    keyCbs: [] as ((e: KeyboardEvent) => boolean)[],
    wheelCbs: [] as ((e: WheelEvent) => boolean)[],
    ptyCbs: [] as ((id: string, d: string) => void)[],
    roCbs: [] as (() => void)[],
    searchResultCbs: [] as ((r: { resultIndex: number; resultCount: number }) => void)[],
    rafCbs: [] as (() => void)[],
    deferRaf: { on: false },
    fitAddons: [] as any[],
    webglAddons: [] as any[],
    webglThrows: { on: false },
    findNext: vi.fn(),
    findPrevious: vi.fn(),
    clearDecorations: vi.fn(),
    // store
    state: { current: null as any },
    updateTerminal: vi.fn(),
    setShowSettings: vi.fn(),
    setMemoryNotice: vi.fn(),
    focusActiveTerminal: vi.fn(),
    // hooks
    agent: { current: null as any },
    voice: { current: null as any },
    recording: { current: null as any },
    processAgentDetection: vi.fn(),
    startRecording: vi.fn(),
    stopRecording: vi.fn(),
    appendRecordingEntry: vi.fn(),
    voiceToggle: vi.fn(),
    voiceStart: vi.fn(),
    voiceStop: vi.fn(),
    voiceConfirmRun: vi.fn(),
    voiceCancelConfirm: vi.fn(),
    voiceClearError: vi.fn(),
    // libs
    getSuggestion: vi.fn(),
    parsePrompt: vi.fn(),
  }
})

// --- xterm + addons --------------------------------------------------------
vi.mock('@xterm/xterm', () => ({
  Terminal: function (options: unknown) {
    H.lastTerminalOptions = options
    return H.term
  },
}))
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: function (this: any) {
    this.fit = vi.fn()
    this.dispose = vi.fn()
    H.fitAddons.push(this)
  },
}))
vi.mock('@xterm/addon-webgl', () => ({
  WebglAddon: function (this: any) {
    if (H.webglThrows.on) throw new Error('WebGL context creation failed')
    this.dispose = vi.fn()
    this.contextLossCb = null
    this.onContextLoss = vi.fn((cb: () => void) => {
      this.contextLossCb = cb
    })
    H.webglAddons.push(this)
  },
}))
vi.mock('@xterm/addon-unicode11', () => ({
  Unicode11Addon: function (this: any) {
    this.dispose = vi.fn()
  },
}))
vi.mock('@xterm/addon-web-links', () => ({
  WebLinksAddon: function (this: any) {
    this.dispose = vi.fn()
  },
}))
vi.mock('@xterm/addon-search', () => ({
  SearchAddon: function (this: any) {
    this.dispose = vi.fn()
    this.findNext = H.findNext
    this.findPrevious = H.findPrevious
    this.clearDecorations = H.clearDecorations
    this.onDidChangeResults = (cb: (r: { resultIndex: number; resultCount: number }) => void) => {
      H.searchResultCbs.push(cb)
      return { dispose: vi.fn() }
    }
  },
}))
vi.mock('@xterm/xterm/css/xterm.css', () => ({}))

vi.mock('uuid', () => ({ v4: vi.fn(() => 'pin-uuid-1') }))

vi.mock('../../src/renderer/src/themes/terminalThemes', () => ({
  getTheme: vi.fn(() => ({ background: '#1e1e1e', foreground: '#d4d4d4' })),
}))

// --- store -----------------------------------------------------------------
vi.mock('../../src/renderer/src/store/terminalStore', () => {
  const fn: any = vi.fn((selector?: any) => (selector ? selector(H.state.current) : H.state.current))
  fn.getState = () => H.state.current
  return { useTerminalStore: fn }
})

// --- libs ------------------------------------------------------------------
vi.mock('../../src/renderer/src/corrections/correctionEngine', () => ({
  getSuggestion: H.getSuggestion,
}))
vi.mock('../../src/renderer/src/lib/promptParser', () => ({
  parsePromptFromOutput: H.parsePrompt,
}))
vi.mock('../../src/renderer/src/lib/outputThrottle', () => ({
  createOutputThrottle: vi.fn((cb: (d: string) => void) => cb),
}))
vi.mock('../../src/renderer/src/lib/exportTerminal', () => {
  const sel = (t: any): string => (t?.getSelection?.() ?? '') as string
  return {
    stripAnsi: vi.fn((s: string) => s),
    generateFilename: vi.fn(() => 'terminal-export.txt'),
    formatAsCodeBlockFromTerm: vi.fn((t: any) => '```text\n' + sel(t) + '\n```'),
    formatAsCodeBlockHtmlFromTerm: vi.fn((t: any) => '<pre><code>' + sel(t) + '</code></pre>'),
    formatAsPlainTextFromTerm: vi.fn((t: any) => 'PLAIN:' + sel(t)),
    formatAsMessageHtmlFromTerm: vi.fn((t: any) => '<span>' + sel(t) + '</span>'),
    formatAsMessagePlainTextFromTerm: vi.fn((t: any) => 'MSG:' + sel(t)),
  }
})

// --- hooks -----------------------------------------------------------------
// useAutoPrimer (and its useCompactionReprimer / useSessionReflection siblings) is
// left REAL — the compaction-reprime suite below exercises the component's wiring
// into it end to end.
vi.mock('../../src/renderer/src/hooks/useAgentDetection', () => ({
  useAgentDetection: () => H.agent.current,
}))
vi.mock('../../src/renderer/src/hooks/useSessionRecording', () => ({
  useSessionRecording: () => H.recording.current,
}))
vi.mock('../../src/renderer/src/hooks/useVoiceInput', () => ({
  useVoiceInput: () => H.voice.current,
}))
vi.mock('../../src/renderer/src/hooks/useTranscriptWatcher', () => ({
  useTranscriptWatcher: vi.fn(),
}))
vi.mock('../../src/renderer/src/hooks/useAutoCodeIndex', () => ({
  useAutoCodeIndex: vi.fn(),
}))

// --- child components ------------------------------------------------------
vi.mock('../../src/renderer/src/components/CommandFix/CommandFixBanner', () => ({
  CommandFixBanner: ({ suggestion, onAccept, onDismiss }: any) => (
    <div data-testid="command-fix-banner">
      <span data-testid="fix-text">{suggestion}</span>
      <button data-testid="fix-accept" onClick={onAccept}>Accept</button>
      <button data-testid="fix-dismiss" onClick={onDismiss}>Dismiss</button>
    </div>
  ),
}))
vi.mock('../../src/renderer/src/components/StatusBar/TerminalStatusBar', () => ({
  TerminalStatusBar: ({ cwd, parsedBranch, agent, isRecording }: any) => (
    <div data-testid="terminal-status-bar">
      <span data-testid="sb-cwd">{cwd}</span>
      <span data-testid="sb-branch">{parsedBranch ?? ''}</span>
      <span data-testid="sb-agent">{agent?.name ?? ''}</span>
      <span data-testid="sb-rec">{isRecording ? 'rec' : ''}</span>
    </div>
  ),
}))
vi.mock('../../src/renderer/src/components/DiffViewer/DiffViewer', () => ({
  DiffViewer: ({ onClose }: any) => (
    <div data-testid="diff-viewer">
      <button data-testid="diff-close" onClick={onClose}>Close</button>
    </div>
  ),
}))
vi.mock('../../src/renderer/src/components/PinnedOutput/PinnedOutput', () => ({
  PinnedOutput: ({ pins }: any) => (
    <div data-testid="pinned-output">{pins.map((p: any) => <span key={p.id}>{p.text}</span>)}</div>
  ),
}))
vi.mock('../../src/renderer/src/components/PastAISessions/PastAISessions', () => ({
  PastAISessions: ({ open, onClose }: any) =>
    open ? (
      <div data-testid="past-ai-sessions-overlay">
        <button data-testid="past-ai-close" onClick={onClose}>Close</button>
      </div>
    ) : null,
}))

// --- window bridges --------------------------------------------------------
const mockWriteToTerminal = vi.fn()
// A person's keys and paste go through typeToTerminal (FLAKES R2, FX-3); it lands where every write does.
const mockTypeToTerminal = vi.fn((...a: unknown[]) => mockWriteToTerminal(...a))
const mockReadTerminalBuffer = vi.fn()
const mockOnTerminalData = vi.fn()
const mockAppendHistory = vi.fn()
const mockExportTerminal = vi.fn()
const mockResizeTerminal = vi.fn()
const mockClipboardWriteText = vi.fn()
const mockClipboardReadText = vi.fn()
const mockClipboardWriteRich = vi.fn()
const mockDetectAgents = vi.fn()
const mockSecondOpinion = vi.fn()
const mockGroqGetKeyStatus = vi.fn()
const mockMemoryBuildPrimer = vi.fn()
const mockMemoryReflectSession = vi.fn()
const mockInputPending = vi.fn()

beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(cb: () => void) { H.roCbs.push(cb) }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  // rAF runs synchronously by default (matching the rest of the suite); the
  // disposal test flips `deferRaf` so it can fire the callback after teardown.
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => {
    if (H.deferRaf.on) { H.rafCbs.push(cb); return H.rafCbs.length }
    cb()
    return 0
  })
})

// Imported after the mocks are registered.
import { TerminalPane } from '../../src/renderer/src/components/TerminalPane/TerminalPane'
import { DEFAULT_KEYBINDINGS } from '../../src/renderer/src/lib/keybindings'
import { computeDisplayLevel, RELIABLE_SPEECH_RMS } from '../../src/renderer/src/lib/voice/voicePipeline'
import { CLAUDE_MODEL_OPTIONS } from '../../src/renderer/src/lib/modelBroker'

const CLAUDE = { name: 'Claude Code', icon: 'fa-solid fa-robot', color: '#D97706' }

const defaultProps = {
  terminalId: 'term-1',
  terminalName: 'Terminal 1',
  shellType: 'bash' as const,
  cwd: '/home/user',
  isVisible: true,
  fontSize: 14,
  theme: 'dark',
  fontFamily: 'monospace',
}

// --- per-test wiring -------------------------------------------------------
function setStore(over: Record<string, any> = {}): void {
  H.state.current = {
    terminals: [{ id: 'term-1', isSwarm: false }],
    activeTerminalId: null,
    focusNonce: 0,
    allowAppMouseControl: false,
    autocompleteEnabled: true,
    keybindings: { ...DEFAULT_KEYBINDINGS },
    customKeybindings: [],
    voiceSettings: {
      enabled: false,
      consentAccepted: true,
      groqModel: 'whisper-large-v3-turbo',
      pushToTalkKey: 'Ctrl+Shift+L',
      pushToTalkMode: 'tapOrHold',
      sendKey: 'Space',
      autoSubmitInAgent: false,
      correctionEnabled: true,
      confirmBeforeRunInShell: true,
    },
    updateTerminal: H.updateTerminal,
    setShowSettings: H.setShowSettings,
    setMemoryNotice: H.setMemoryNotice,
    focusActiveTerminal: H.focusActiveTerminal,
    addTerminal: vi.fn(),
    removeTerminal: vi.fn(),
    ...over,
  }
}

function setVoice(over: Record<string, any> = {}): void {
  H.voice.current = {
    status: 'idle',
    listening: false,
    level: 0,
    lastCapture: null,
    confirm: null,
    errorMsg: null,
    toggle: H.voiceToggle,
    start: H.voiceStart,
    stop: H.voiceStop,
    confirmRun: H.voiceConfirmRun,
    cancelConfirm: H.voiceCancelConfirm,
    clearError: H.voiceClearError,
    dispose: vi.fn(),
    ...over,
  }
}

function setAgent(detectedAgent: any = null): void {
  H.agent.current = {
    detectedAgent,
    processAgentDetection: H.processAgentDetection,
    agentDetectedRef: { current: !!detectedAgent },
  }
}

beforeEach(() => {
  // The probe keeps its answer for the page; each test here stubs its own GPU, so each asks afresh.
  resetHardwareWebglForTests()
  // This suite drives the pane with a MOCK xterm whose write() never calls back, and asserts on write(data) with one
  // argument: the output throttle's call shape. It stays on that path (the kill switch's). The write scheduler, which
  // is the default and passes an ack callback, is tested against a REAL xterm in TerminalPaneScheduler.test.tsx.
  window.localStorage.setItem('termpolis.writeScheduler', '0')
  vi.clearAllMocks()
  H.dataCbs.length = 0
  H.keyCbs.length = 0
  H.wheelCbs.length = 0
  H.ptyCbs.length = 0
  H.roCbs.length = 0
  H.searchResultCbs.length = 0
  H.rafCbs.length = 0
  H.fitAddons.length = 0
  H.webglAddons.length = 0
  H.deferRaf.on = false
  H.webglThrows.on = false
  H.lastTerminalOptions = null

  // xterm handle
  H.term.onData.mockImplementation((cb: (d: string) => void) => { H.dataCbs.push(cb); return { dispose: vi.fn() } })
  H.term.attachCustomKeyEventHandler.mockImplementation((cb: (e: KeyboardEvent) => boolean) => { H.keyCbs.push(cb) })
  H.term.attachCustomWheelEventHandler.mockImplementation((cb: (e: WheelEvent) => boolean) => { H.wheelCbs.push(cb) })
  H.term.onSelectionChange.mockImplementation(() => ({ dispose: vi.fn() }))
  H.term.getSelection.mockReturnValue('')
  H.term.hasSelection.mockReturnValue(false)
  H.term.buffer.active.type = 'normal'
  H.term.buffer.active.length = H.bufferLines.length
  H.term.buffer.active.viewportY = 0
  H.term.buffer.active.cursorX = 0
  H.term.buffer.active.cursorY = 0
  H.term.buffer.active.baseY = 0
  H.term.buffer.active.getLine.mockImplementation((i: number) =>
    i < H.bufferLines.length ? { translateToString: vi.fn(() => H.bufferLines[i]) } : null,
  )

  // libs / hooks
  H.getSuggestion.mockResolvedValue(null)
  H.parsePrompt.mockReturnValue({ cwd: null, gitBranch: undefined })
  setStore()
  setVoice()
  setAgent(null)
  H.recording.current = {
    isRecording: false,
    startRecording: H.startRecording,
    stopRecording: H.stopRecording,
    appendRecordingEntry: H.appendRecordingEntry,
    isRecordingRef: { current: false },
  }

  // bridges
  mockReadTerminalBuffer.mockResolvedValue({ success: true, data: { output: '' } })
  mockOnTerminalData.mockImplementation((cb: (id: string, d: string) => void) => { H.ptyCbs.push(cb); return vi.fn() })
  mockClipboardWriteText.mockResolvedValue({ success: true })
  mockClipboardWriteRich.mockResolvedValue({ success: true })
  mockClipboardReadText.mockResolvedValue({ success: true, data: 'pasted-text' })
  mockDetectAgents.mockResolvedValue({ success: true, data: {} })
  mockSecondOpinion.mockResolvedValue({ success: true, data: { feedback: 'ok' } })
  mockGroqGetKeyStatus.mockResolvedValue({ success: true, data: { connected: true } })
  mockMemoryBuildPrimer.mockResolvedValue({ success: true, data: '- [a] a remembered fix\n' })
  mockMemoryReflectSession.mockResolvedValue({ success: true })
  mockInputPending.mockResolvedValue({ success: true, data: false })

  ;(window as any).termpolis = {
    writeToTerminal: mockWriteToTerminal,
    typeToTerminal: mockTypeToTerminal,
    readTerminalBuffer: mockReadTerminalBuffer,
    onTerminalData: mockOnTerminalData,
    appendHistory: mockAppendHistory,
    exportTerminal: mockExportTerminal,
    resizeTerminal: mockResizeTerminal,
    clipboardWriteText: mockClipboardWriteText,
    clipboardReadText: mockClipboardReadText,
    clipboardWriteRich: mockClipboardWriteRich,
    // A constructed File has no path on disk; webUtils answers ''.
    getPathForFile: () => '',
    detectAgents: mockDetectAgents,
    secondOpinion: mockSecondOpinion,
    groqGetKeyStatus: mockGroqGetKeyStatus,
    memoryBuildPrimer: mockMemoryBuildPrimer,
    memoryReflectSession: mockMemoryReflectSession,
    platformInfo: { platform: 'win32', windowsPty: { backend: 'conpty', buildNumber: 22631 } },
  }
  ;(window as any).aiSecurity = { inputPending: mockInputPending }

  // The LAUNCH primer types into agent terminals 1.5s after mount; switch it off so
  // "nothing was written" assertions below are about the code under test, not it.
  localStorage.setItem('termpolis.memory.autoPrimerOnLaunch', '0')
})

afterEach(() => {
  vi.useRealTimers()
  localStorage.clear()
})

// --- helpers ---------------------------------------------------------------
const keyDown = (init: KeyboardEventInit): boolean | undefined => {
  let r: boolean | undefined
  act(() => { r = H.keyCbs[H.keyCbs.length - 1]?.(new KeyboardEvent('keydown', { cancelable: true, ...init })) })
  return r
}
const keyUp = (init: KeyboardEventInit): boolean | undefined => {
  let r: boolean | undefined
  act(() => { r = H.keyCbs[H.keyCbs.length - 1]?.(new KeyboardEvent('keyup', { cancelable: true, ...init })) })
  return r
}
const typeIntoPty = (d: string): void => { act(() => { H.dataCbs[H.dataCbs.length - 1]?.(d) }) }
/** What xterm hands onData for a paste into an agent that asked for bracketed paste: one chunk, markers and all. */
const PASTED = '\x1b[200~fix the failing test\x1b[201~'
const emitPty =(d: string, id = 'term-1', idx = -1): void => {
  const cb = idx < 0 ? H.ptyCbs[H.ptyCbs.length - 1] : H.ptyCbs[idx]
  act(() => { cb?.(id, d) })
}
// Fake ONLY the timer APIs the component uses. vi.useFakeTimers() would also replace
// requestAnimationFrame, clobbering the rAF stub the disposal tests drive by hand.
const useTimers = (): void => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
}
const pane = (c: HTMLElement): HTMLElement => c.querySelector('.flex-1.relative') as HTMLElement
const openMenu = (c: HTMLElement): void => {
  fireEvent.contextMenu(pane(c), { clientX: 100, clientY: 200 })
}
const csi = (final: 'h' | 'l'): ((p: (number | number[])[]) => boolean) => {
  const calls = H.term.parser.registerCsiHandler.mock.calls as any[]
  return [...calls].reverse().find((c) => c[0]?.final === final)?.[1]
}
const wheelEv = (over: Partial<WheelEvent> = {}): WheelEvent =>
  ({ deltaY: -100, deltaMode: 0, clientX: 0, clientY: 0, preventDefault: vi.fn(), ...over }) as unknown as WheelEvent

// Fake WebGL2 context for the hardware-GL probe.
function stubWebgl(opts: { renderer?: string | null; noDebugExt?: boolean; throws?: boolean } = {}) {
  return vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((type: string) => {
    if (opts.throws) throw new Error('getContext blew up')
    if (type !== 'webgl2') return null
    return {
      isContextLost: () => false,
      getExtension: () => (opts.noDebugExt ? null : { UNMASKED_RENDERER_WEBGL: 37446 }),
      getParameter: () => opts.renderer,
    }
  }) as any)
}

describe('TerminalPane — error paths, fallbacks and disposal races', () => {
  // =========================================================================
  // 1. Renderer selection (hasHardwareWebgl)
  // =========================================================================
  describe('WebGL renderer probe', () => {
    it('loads the WebGL renderer on a real hardware GL context', () => {
      const spy = stubWebgl({ renderer: 'ANGLE (NVIDIA GeForce RTX 4090 Direct3D11)' })
      try {
        render(<TerminalPane {...defaultProps} />)
        expect(H.webglAddons).toHaveLength(1)
        expect(H.term.loadAddon).toHaveBeenCalledWith(H.webglAddons[0])
      } finally {
        spy.mockRestore()
      }
    })

    // BUILDFLAKE: the probe is a context made on the main thread, and with the GPU busy it froze the page for
    // seconds each time a pane mounted (Build it's agent terminal, right after its dialog closed).
    it('probes the GPU once for the page, not at every pane mount', () => {
      const spy = stubWebgl({ renderer: 'ANGLE (NVIDIA GeForce RTX 4090 Direct3D11)' })
      try {
        const first = render(<TerminalPane {...defaultProps} />)
        first.unmount()
        render(<TerminalPane {...defaultProps} terminalId="term-2" />)
        expect(spy.mock.calls.filter(([type]) => type === 'webgl2')).toHaveLength(1)
        expect(H.webglAddons).toHaveLength(2)
      } finally {
        spy.mockRestore()
      }
    })

    // BUILDFLAKE, part two: the app asks in a worker, so the page never waits on the GPU. A pane mounted before the
    // answer stays on the DOM renderer and takes its lease when the answer comes, and never after it is gone.
    describe('asked in the probe worker', () => {
      class ProbeWorker {
        static made: ProbeWorker[] = []
        onmessage: ((e: MessageEvent) => void) | null = null
        onerror: ((e: Event) => void) | null = null
        terminate = vi.fn()
        constructor() { ProbeWorker.made.push(this) }
        answer(data: unknown): void { this.onmessage?.({ data } as MessageEvent) }
        fail(): void { this.onerror?.(new Event('error')) }
      }
      const answered = (): Promise<void> => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
      beforeEach(() => {
        ProbeWorker.made = []
        warmHardwareWebgl(ProbeWorker as unknown as new () => Worker)
      })

      it('makes no context on the page, and leases WebGL when a hardware answer comes', async () => {
        const spy = stubWebgl({ renderer: 'ANGLE (NVIDIA GeForce RTX 4090 Direct3D11)' })
        try {
          render(<TerminalPane {...defaultProps} />)
          expect(H.webglAddons).toHaveLength(0)
          ProbeWorker.made[0].answer('ANGLE (Apple M2)')
          await answered()
          expect(H.webglAddons).toHaveLength(1)
          expect(spy).not.toHaveBeenCalled()
          render(<TerminalPane {...defaultProps} terminalId="term-2" />) // the kept answer: at once, no second worker
          expect(H.webglAddons).toHaveLength(2)
          expect(ProbeWorker.made).toHaveLength(1)
        } finally {
          spy.mockRestore()
        }
      })

      it('stays on the DOM renderer when the answer is software', async () => {
        render(<TerminalPane {...defaultProps} />)
        ProbeWorker.made[0].answer('Google SwiftShader')
        await answered()
        expect(H.webglAddons).toHaveLength(0)
        render(<TerminalPane {...defaultProps} terminalId="term-2" />)
        expect(H.webglAddons).toHaveLength(0)
      })

      it('takes no lease for a pane closed before the answer', async () => {
        const pane = render(<TerminalPane {...defaultProps} />)
        pane.unmount()
        ProbeWorker.made[0].answer('ANGLE (Apple M2)')
        await answered()
        expect(H.webglAddons).toHaveLength(0)
      })

      it('a hidden pane registers unseen when the answer comes, and leases once shown', async () => {
        const pane = render(<TerminalPane {...defaultProps} isVisible={false} />)
        ProbeWorker.made[0].answer('ANGLE (Apple M2)')
        await answered()
        expect(H.webglAddons).toHaveLength(0)
        pane.rerender(<TerminalPane {...defaultProps} isVisible />)
        expect(H.webglAddons).toHaveLength(1)
      })

      // FLAKES R1 (FR-3, Codex webglSupport.ts:46/:104/:124): every pane still on the DOM renderer when an answer
      // comes is offered it, whether it mounted before the first answer or after a none.
      it('every pane waiting takes its lease when the answer comes', async () => {
        render(<TerminalPane {...defaultProps} />)
        render(<TerminalPane {...defaultProps} terminalId="term-2" />)
        expect(ProbeWorker.made).toHaveLength(1)
        ProbeWorker.made[0].answer('ANGLE (Apple M2)')
        await answered()
        expect(H.webglAddons).toHaveLength(2)
      })

      it('panes left on the DOM by a none take their lease when a context lost in the page brings a hardware answer, once each', async () => {
        render(<TerminalPane {...defaultProps} />)
        ProbeWorker.made[0].fail()
        await answered()
        render(<TerminalPane {...defaultProps} terminalId="term-2" />) // the kept none: on the DOM, no worker of its own
        expect(H.webglAddons).toHaveLength(0)
        expect(ProbeWorker.made).toHaveLength(1)
        act(() => forgetHardwareWebgl())
        expect(ProbeWorker.made).toHaveLength(2) // panes wait: asked again at once
        ProbeWorker.made[1].answer('ANGLE (Apple M2)')
        await answered()
        expect(H.webglAddons).toHaveLength(2)
        // A pane that has its lease watches no more: a later answer leases nothing twice.
        act(() => forgetHardwareWebgl())
        expect(ProbeWorker.made).toHaveLength(2)
      })

      // FX-4: "none" means the DOM. A hidden pane offered a none takes no lease (a lease the budget never asks for
      // would hold it off the page's answers): it keeps watching, so a context lost in the page asks again for it.
      it('a hidden pane offered a none takes no lease and keeps watching', async () => {
        render(<TerminalPane {...defaultProps} isVisible={false} />)
        ProbeWorker.made[0].fail()
        await answered()
        act(() => forgetHardwareWebgl())
        expect(ProbeWorker.made).toHaveLength(2) // still waiting: asked again
      })

      it('a pane closed while it waits watches no more', async () => {
        const pane = render(<TerminalPane {...defaultProps} />)
        ProbeWorker.made[0].fail()
        await answered()
        pane.unmount()
        act(() => forgetHardwareWebgl())
        expect(ProbeWorker.made).toHaveLength(1) // nobody waits, so nothing is asked
      })

      // FLAKES R2 (FX-4): the lease is one state machine per pane. A context loss gives the budget's lease back and
      // the pane waits for the page's next answer; acquire takes WebGL only while that answer is hardware.
      // Codex R2 probe (TerminalPane.tsx:1265): the addon went, the budget still marked the lease held and the pane
      // watched no more, so it stayed on the DOM for good.
      it('a leased pane that loses its context while on screen waits for the next answer and takes WebGL again when it is hardware (Codex R2)', async () => {
        const pane = render(<TerminalPane {...defaultProps} />)
        ProbeWorker.made[0].answer('ANGLE (Apple M2)')
        await answered()
        const first = H.webglAddons[0]
        // The page's capture listener forgets the answer first, then the addon hears its own loss.
        act(() => { forgetHardwareWebgl(); first.contextLossCb() })
        expect(first.dispose).toHaveBeenCalledTimes(1)
        expect(ProbeWorker.made).toHaveLength(2) // the pane waits again: asked at once
        ProbeWorker.made[1].answer('ANGLE (Apple M2)')
        await answered()
        expect(H.webglAddons).toHaveLength(2)
        expect(H.term.loadAddon).toHaveBeenLastCalledWith(H.webglAddons[1])
        // A loss answered by none: the pane stays on the DOM and watches on.
        act(() => { forgetHardwareWebgl(); H.webglAddons[1].contextLossCb() })
        ProbeWorker.made[2].fail()
        await answered()
        expect(H.webglAddons).toHaveLength(2)
        pane.unmount()
        act(() => forgetHardwareWebgl())
        expect(ProbeWorker.made).toHaveLength(3) // closed: nobody waits
      })

      // Two refusals in one turn hand the lease back once: the second finds the pane already watching, so it neither
      // registers nor watches twice (a second watch would outlive the pane and ask for it after it closed).
      it('two refused leases in one turn hand back once, and the pane watches once', async () => {
        const a = render(<TerminalPane {...defaultProps} terminalId="term-a" isVisible={false} />)
        ProbeWorker.made[0].answer('ANGLE (Apple M2)')
        await answered()
        act(() => forgetHardwareWebgl()) // every pane is leased, so nothing is asked yet
        expect(ProbeWorker.made).toHaveLength(1)
        act(() => { setWebglPaneVisible('term-a', true); setWebglPaneVisible('term-a', true) })
        await answered()
        expect(H.webglAddons).toHaveLength(0) // no answer means the DOM
        expect(ProbeWorker.made).toHaveLength(2) // watching again: the page is asked
        ProbeWorker.made[1].answer('ANGLE (Apple M2)')
        await answered()
        a.rerender(<TerminalPane {...defaultProps} terminalId="term-a" />)
        expect(H.webglAddons).toHaveLength(1)
        a.unmount()
        act(() => forgetHardwareWebgl())
        expect(ProbeWorker.made).toHaveLength(2) // closed: nothing watches on
      })

      // Opus R2-2 (TerminalPane.tsx:1262, webglBudget.ts:86): a lease the budget took back and hands out again after
      // the page's answer turned none made a WebGL addon on software GL, the async crash the probe exists for.
      it('a lease handed back after the answer turned none takes no WebGL, and the pane waits for the next answer (Opus R2-2)', async () => {
        const a = render(<TerminalPane {...defaultProps} terminalId="term-a" />)
        ProbeWorker.made[0].answer('ANGLE (Apple M2)')
        await answered()
        expect(H.webglAddons).toHaveLength(1)
        a.rerender(<TerminalPane {...defaultProps} terminalId="term-a" isVisible={false} />)
        // A full budget of panes on screen takes the hidden pane's context.
        const others = Array.from({ length: MAX_WEBGL_CONTEXTS }, (_, i) => render(<TerminalPane {...defaultProps} terminalId={`term-b${i}`} />))
        expect(H.webglAddons).toHaveLength(1 + MAX_WEBGL_CONTEXTS)
        expect(H.webglAddons[0].dispose).toHaveBeenCalledTimes(1)
        // The context the budget took back reports its loss late: the lease is not this addon's any more.
        act(() => H.webglAddons[0].contextLossCb())
        expect(ProbeWorker.made).toHaveLength(1)
        // The GPU restarts in software: a context lost elsewhere in the page, and the new answer is none.
        act(() => forgetHardwareWebgl())
        void askHardwareWebgl() // every pane is leased, so the page asks for it (as the map's own probe would)
        ProbeWorker.made[1].answer('Google SwiftShader')
        await answered()
        for (const [i, o] of others.entries()) o.rerender(<TerminalPane {...defaultProps} terminalId={`term-b${i}`} isVisible={false} />)
        a.rerender(<TerminalPane {...defaultProps} terminalId="term-a" />)
        await answered()
        expect(H.webglAddons).toHaveLength(1 + MAX_WEBGL_CONTEXTS) // none means the DOM
        // It waits: a later hardware answer gives it WebGL again.
        act(() => forgetHardwareWebgl())
        ProbeWorker.made[ProbeWorker.made.length - 1].answer('ANGLE (Apple M2)')
        await answered()
        expect(H.webglAddons).toHaveLength(2 + MAX_WEBGL_CONTEXTS)
        expect(H.term.loadAddon).toHaveBeenLastCalledWith(H.webglAddons[1 + MAX_WEBGL_CONTEXTS])
      })

      // A loss with the page's answer still hardware (the addon heard it before the page did): the lease goes back
      // and the pane on screen reports itself again, so it takes a context at once and asks nothing.
      it('a pane on screen whose context is lost while the page still holds a hardware answer takes WebGL again at once', async () => {
        render(<TerminalPane {...defaultProps} />)
        ProbeWorker.made[0].answer('ANGLE (Apple M2)')
        await answered()
        act(() => H.webglAddons[0].contextLossCb())
        expect(H.webglAddons[0].dispose).toHaveBeenCalledTimes(1)
        expect(H.webglAddons).toHaveLength(2)
        expect(H.term.loadAddon).toHaveBeenLastCalledWith(H.webglAddons[1])
        expect(ProbeWorker.made).toHaveLength(1)
      })

      // The lease a lost context gives back is the budget's to hand on: a pane waiting on the DOM holds no slot, so
      // the budget keeps a context another hidden pane still holds rather than one for the pane that has none.
      it('a pane that lost its context holds no place in the budget while it waits', async () => {
        const b = render(<TerminalPane {...defaultProps} terminalId="term-b" />)
        ProbeWorker.made[0].answer('ANGLE (Apple M2)')
        await answered()
        const c = render(<TerminalPane {...defaultProps} terminalId="term-c" isVisible={false} />) // registered, never seen
        b.rerender(<TerminalPane {...defaultProps} terminalId="term-b" isVisible={false} />) // hidden, keeps its context
        const kept = H.webglAddons[0]
        const others = Array.from({ length: MAX_WEBGL_CONTEXTS - 2 }, (_, i) => render(<TerminalPane {...defaultProps} terminalId={`term-o${i}`} />))
        const a = render(<TerminalPane {...defaultProps} terminalId="term-a" />)
        expect(H.webglAddons).toHaveLength(MAX_WEBGL_CONTEXTS)
        act(() => { forgetHardwareWebgl(); H.webglAddons[MAX_WEBGL_CONTEXTS - 1].contextLossCb() })
        a.rerender(<TerminalPane {...defaultProps} terminalId="term-a" isVisible={false} />)
        // One slot is left for a hidden pane: the one that still holds a context keeps it.
        c.rerender(<TerminalPane {...defaultProps} terminalId="term-c" />)
        await answered()
        expect(kept.dispose).not.toHaveBeenCalled()
        for (const o of others) o.unmount()
      })

      // A late loss from a context the budget took back must not touch the one the pane was given since.
      it('a loss reported late by a context the budget took back leaves the context the pane holds now alone', async () => {
        const a = render(<TerminalPane {...defaultProps} terminalId="term-a" />)
        ProbeWorker.made[0].answer('ANGLE (Apple M2)')
        await answered()
        a.rerender(<TerminalPane {...defaultProps} terminalId="term-a" isVisible={false} />)
        const others = Array.from({ length: MAX_WEBGL_CONTEXTS }, (_, i) => render(<TerminalPane {...defaultProps} terminalId={`term-b${i}`} />))
        expect(H.webglAddons[0].dispose).toHaveBeenCalledTimes(1)
        others[0].unmount() // a slot frees: the hidden pane, seen before, takes a context again
        expect(H.webglAddons).toHaveLength(2 + MAX_WEBGL_CONTEXTS)
        const now = H.webglAddons[1 + MAX_WEBGL_CONTEXTS]
        act(() => H.webglAddons[0].contextLossCb())
        expect(H.webglAddons).toHaveLength(2 + MAX_WEBGL_CONTEXTS)
        expect(now.dispose).not.toHaveBeenCalled()
        a.unmount() // the context it holds now is the one handed back
        expect(now.dispose).toHaveBeenCalledTimes(1)
      })

      // A refusal hands the lease back after the budget's pass; a pane closed before then stays closed.
      it('a pane closed in the turn its lease was refused neither watches nor leases afterwards', async () => {
        const a = render(<TerminalPane {...defaultProps} terminalId="term-a" isVisible={false} />)
        ProbeWorker.made[0].answer('ANGLE (Apple M2)')
        await answered()
        act(() => forgetHardwareWebgl()) // every pane is leased, so nothing is asked
        setWebglPaneVisible('term-a', true) // refused: no answer yet, so the page is asked
        a.unmount()
        await answered()
        expect(ProbeWorker.made).toHaveLength(2)
        ProbeWorker.made[1].answer('ANGLE (Apple M2)')
        await answered()
        act(() => setWebglPaneVisible('term-a', true)) // a closed pane is not under the budget
        expect(H.webglAddons).toHaveLength(0)
      })

      // FLAKES R3 (FR3-2, Codex R3 Medium TerminalPane.tsx:1307, probe webglActivation): xterm registers an addon before
      // its activate runs, so an activation that throws left the failed addon in the terminal and the budget asked the
      // pane again with the same answer. Now the addon is disposed, the lease is handed back once, and the pane stays on
      // the DOM until a new answer comes.
      describe('WebGL activation is all or nothing (FR3-2)', () => {
        const host = (): HTMLElement => H.term.open.mock.calls[H.term.open.mock.calls.length - 1][0] as HTMLElement

        it('an activation that throws disposes the addon, hands the lease back once and leaves the pane on the DOM until a new answer', async () => {
          H.term.loadAddon.mockImplementation((a: unknown) => {
            if (H.webglAddons.includes(a)) throw new Error('activate: no context')
          })
          const a = render(<TerminalPane {...defaultProps} terminalId="term-a" />)
          ProbeWorker.made[0].answer('ANGLE (Apple M2)')
          await answered()
          expect(H.webglAddons).toHaveLength(1)
          expect(H.webglAddons[0].dispose).toHaveBeenCalledTimes(1)
          // Reported again and again with the same answer: no second try, and no place held in the budget.
          act(() => { setWebglPaneVisible('term-a', false); setWebglPaneVisible('term-a', true) })
          a.rerender(<TerminalPane {...defaultProps} terminalId="term-a" isVisible={false} />)
          a.rerender(<TerminalPane {...defaultProps} terminalId="term-a" />)
          await answered()
          expect(H.webglAddons).toHaveLength(1)
          expect(ProbeWorker.made).toHaveLength(1) // watching, not asking: the answer it has is kept
          // A new answer: the pane tries again, once, and takes WebGL when it works.
          H.term.loadAddon.mockImplementation(() => undefined)
          act(() => forgetHardwareWebgl())
          expect(ProbeWorker.made).toHaveLength(2)
          ProbeWorker.made[1].answer('ANGLE (Apple M2)')
          await answered()
          expect(H.webglAddons).toHaveLength(2)
          expect(H.term.loadAddon).toHaveBeenLastCalledWith(H.webglAddons[1])
          expect(H.webglAddons[1].dispose).not.toHaveBeenCalled()
          a.unmount()
          expect(H.webglAddons[1].dispose).toHaveBeenCalledTimes(1)
        })

        it('a pane whose activation failed holds no place in the budget', async () => {
          H.term.loadAddon.mockImplementation((a: unknown) => {
            if (H.webglAddons.length === 1 && H.webglAddons[0] === a) throw new Error('activate: no context')
          })
          render(<TerminalPane {...defaultProps} terminalId="term-a" />)
          ProbeWorker.made[0].answer('ANGLE (Apple M2)')
          await answered()
          const others = Array.from({ length: MAX_WEBGL_CONTEXTS }, (_, i) => render(<TerminalPane {...defaultProps} terminalId={`term-b${i}`} />))
          expect(H.webglAddons).toHaveLength(1 + MAX_WEBGL_CONTEXTS) // every other pane on screen has a context
          for (const o of others) o.unmount()
        })

        it('an addon that cannot be made hands the lease back once and waits for a new answer', async () => {
          H.webglThrows.on = true
          render(<TerminalPane {...defaultProps} terminalId="term-a" />)
          ProbeWorker.made[0].answer('ANGLE (Apple M2)')
          await answered()
          act(() => { setWebglPaneVisible('term-a', false); setWebglPaneVisible('term-a', true) })
          await answered()
          expect(ProbeWorker.made).toHaveLength(1)
          H.webglThrows.on = false
          expect(H.webglAddons).toHaveLength(0)
          act(() => forgetHardwareWebgl())
          expect(ProbeWorker.made).toHaveLength(2) // it waits for the next answer
          ProbeWorker.made[1].answer('ANGLE (Apple M2)')
          await answered()
          expect(H.webglAddons).toHaveLength(1)
        })

        it('a failed addon whose loss is reported after it was disposed changes nothing', async () => {
          H.term.loadAddon.mockImplementation((a: unknown) => {
            if (H.webglAddons.includes(a)) throw new Error('activate: no context')
          })
          render(<TerminalPane {...defaultProps} terminalId="term-a" />)
          ProbeWorker.made[0].answer('ANGLE (Apple M2)')
          await answered()
          act(() => H.webglAddons[0].contextLossCb())
          await answered()
          expect(H.webglAddons).toHaveLength(1)
          expect(ProbeWorker.made).toHaveLength(1)
        })

        it('a failed addon whose dispose throws still hands the lease back', async () => {
          H.term.loadAddon.mockImplementation((a: any) => {
            if (H.webglAddons.includes(a)) {
              a.dispose.mockImplementation(() => { throw new Error('half made') })
              throw new Error('activate: no context')
            }
          })
          render(<TerminalPane {...defaultProps} terminalId="term-a" />)
          ProbeWorker.made[0].answer('ANGLE (Apple M2)')
          await answered()
          H.term.loadAddon.mockImplementation(() => undefined)
          act(() => forgetHardwareWebgl())
          expect(ProbeWorker.made).toHaveLength(2) // watching again
          ProbeWorker.made[1].answer('ANGLE (Apple M2)')
          await answered()
          expect(H.webglAddons).toHaveLength(2)
        })

        // FLAKES R4 (FR4-3, Codex R4 Medium TerminalPane.tsx:1347, probe webglPartialConstruction): an addon attaches its
        // canvases to xterm's screen element while it activates, and one that throws before it registers their cleanup
        // left them there through its dispose. The screen is put back exactly as it was.
        it('an activation that attached two canvases and threw leaves no canvas behind and the screen as it was', async () => {
          let screen: HTMLElement | null = null
          H.term.open.mockImplementation((el: HTMLElement) => {
            screen = document.createElement('div')
            screen.className = 'xterm-screen'
            screen.append(document.createElement('div'), document.createElement('span')) // xterm's own children
            el.appendChild(screen)
          })
          H.term.loadAddon.mockImplementation((a: any) => {
            if (!H.webglAddons.includes(a)) return
            ;(screen as HTMLElement).append(document.createElement('canvas'), document.createElement('canvas'))
            throw new Error('activate: shader failed') // before the canvases' cleanup is registered: dispose leaves them
          })
          try {
            render(<TerminalPane {...defaultProps} terminalId="term-a" />)
            const own = Array.from((screen as unknown as HTMLElement).children)
            ProbeWorker.made[0].answer('ANGLE (Apple M2)')
            await answered()
            expect(H.webglAddons[0].dispose).toHaveBeenCalledTimes(1)
            expect(host().querySelectorAll('canvas')).toHaveLength(0)
            expect(Array.from((screen as unknown as HTMLElement).children)).toEqual(own)
          } finally {
            H.term.open.mockImplementation(() => undefined)
            H.term.loadAddon.mockImplementation(() => undefined)
          }
        })

        it('an addon that cannot be made, with a screen element, leaves the screen as it was', async () => {
          let screen: HTMLElement | null = null
          H.term.open.mockImplementation((el: HTMLElement) => {
            screen = document.createElement('div')
            screen.className = 'xterm-screen'
            screen.append(document.createElement('canvas'))
            el.appendChild(screen)
          })
          H.webglThrows.on = true
          try {
            render(<TerminalPane {...defaultProps} terminalId="term-a" />)
            ProbeWorker.made[0].answer('ANGLE (Apple M2)')
            await answered()
            expect((screen as unknown as HTMLElement).querySelectorAll('canvas')).toHaveLength(1) // xterm's own stays
          } finally {
            H.webglThrows.on = false
            H.term.open.mockImplementation(() => undefined)
          }
        })

        // Opus R3 L2: a context the browser restores after a loss keeps WebGL only while the page's answer is hardware.
        it('a context restored when the page answers none drops to the DOM, and one restored on hardware keeps WebGL', async () => {
          const a = render(<TerminalPane {...defaultProps} terminalId="term-a" />)
          ProbeWorker.made[0].answer('ANGLE (Apple M2)')
          await answered()
          const first = H.webglAddons[0]
          // Restored with the answer still hardware: kept.
          act(() => { host().dispatchEvent(new Event('webglcontextrestored')) })
          await answered()
          expect(first.dispose).not.toHaveBeenCalled()
          // The GPU restarts: the page forgets its answer, the context comes back before the new answer, which is none.
          act(() => forgetHardwareWebgl())
          void askHardwareWebgl()
          act(() => { host().dispatchEvent(new Event('webglcontextrestored')) })
          expect(first.dispose).not.toHaveBeenCalled() // still asking
          ProbeWorker.made[1].answer('Google SwiftShader')
          await answered()
          expect(first.dispose).toHaveBeenCalledTimes(1)
          expect(H.webglAddons).toHaveLength(1)
          // On the DOM, watching: a hardware answer gives it WebGL again.
          act(() => forgetHardwareWebgl())
          ProbeWorker.made[2].answer('ANGLE (Apple M2)')
          await answered()
          expect(H.webglAddons).toHaveLength(2)
          // A restore with the answer known to be none drops at once.
          act(() => forgetHardwareWebgl())
          void askHardwareWebgl()
          ProbeWorker.made[3].fail()
          await answered()
          act(() => { host().dispatchEvent(new Event('webglcontextrestored')) })
          expect(H.webglAddons[1].dispose).toHaveBeenCalledTimes(1)
          // Closed: a restore reaches nothing.
          a.unmount()
          act(() => { host().dispatchEvent(new Event('webglcontextrestored')) })
          expect(ProbeWorker.made).toHaveLength(4)
        })

        it('a restore whose none comes after the context was given back leaves the pane alone', async () => {
          const a = render(<TerminalPane {...defaultProps} terminalId="term-a" />)
          ProbeWorker.made[0].answer('ANGLE (Apple M2)')
          await answered()
          act(() => forgetHardwareWebgl())
          void askHardwareWebgl()
          act(() => { host().dispatchEvent(new Event('webglcontextrestored')) })
          // Lost again before the answer: the addon goes with its loss, and the pane waits on the DOM.
          const taken = H.webglAddons[0]
          act(() => taken.contextLossCb())
          expect(taken.dispose).toHaveBeenCalledTimes(1)
          ProbeWorker.made[1].answer('Google SwiftShader')
          await answered()
          expect(taken.dispose).toHaveBeenCalledTimes(1)
          expect(H.webglAddons).toHaveLength(1)
          a.unmount()
        })

        it('a restore while the pane holds no context does nothing', async () => {
          render(<TerminalPane {...defaultProps} terminalId="term-a" isVisible={false} />)
          ProbeWorker.made[0].answer('ANGLE (Apple M2)')
          await answered()
          act(() => { host().dispatchEvent(new Event('webglcontextrestored')) }) // leased, never seen: no addon
          expect(H.webglAddons).toHaveLength(0)
          expect(ProbeWorker.made).toHaveLength(1)
        })

        it('a restore while the pane holds no context asks nothing, even with no answer to check', async () => {
          const a = render(<TerminalPane {...defaultProps} terminalId="term-a" isVisible={false} />)
          ProbeWorker.made[0].answer('ANGLE (Apple M2)')
          await answered()
          expect(H.webglAddons).toHaveLength(0) // leased, never seen: no addon
          act(() => forgetHardwareWebgl())
          act(() => { host().dispatchEvent(new Event('webglcontextrestored')) })
          await answered()
          expect(ProbeWorker.made).toHaveLength(1) // no context, so nothing to check and no question
          a.unmount()
        })

        it('a context restored before the answer keeps WebGL when the answer comes back hardware', async () => {
          const a = render(<TerminalPane {...defaultProps} terminalId="term-a" />)
          ProbeWorker.made[0].answer('ANGLE (Apple M2)')
          await answered()
          const first = H.webglAddons[0]
          act(() => forgetHardwareWebgl())
          void askHardwareWebgl()
          act(() => { host().dispatchEvent(new Event('webglcontextrestored')) })
          ProbeWorker.made[1].answer('ANGLE (Apple M2)')
          await answered()
          expect(first.dispose).not.toHaveBeenCalled()
          expect(H.webglAddons).toHaveLength(1)
          a.unmount()
          expect(first.dispose).toHaveBeenCalledTimes(1)
        })

        it('a budget pass that asks again before the failed lease is handed back is refused, with no second addon', async () => {
          H.term.loadAddon.mockImplementation((a: unknown) => {
            if (!H.webglAddons.includes(a)) return
            // Queued before the pane's hand-back: a pass runs while the lease that failed is still out.
            queueMicrotask(() => { setWebglPaneVisible('term-a', false); setWebglPaneVisible('term-a', true) })
            throw new Error('activate: no context')
          })
          render(<TerminalPane {...defaultProps} terminalId="term-a" />)
          ProbeWorker.made[0].answer('ANGLE (Apple M2)')
          await answered()
          expect(H.webglAddons).toHaveLength(1)
          expect(H.term.loadAddon.mock.calls.filter(([x]: unknown[]) => H.webglAddons.includes(x))).toHaveLength(1)
          expect(ProbeWorker.made).toHaveLength(1)
          H.term.loadAddon.mockImplementation(() => undefined)
        })

        it('a closed pane takes its restore listener off its host', async () => {
          const a = render(<TerminalPane {...defaultProps} terminalId="term-a" />)
          const off = vi.spyOn(host(), 'removeEventListener')
          a.unmount()
          expect(off).toHaveBeenCalledWith('webglcontextrestored', expect.any(Function), true)
        })
      })
    })

    it('disposes the WebGL addon on context loss so xterm falls back to the DOM renderer', () => {
      const spy = stubWebgl({ renderer: 'AMD Radeon RX 7900' })
      try {
        render(<TerminalPane {...defaultProps} />)
        const addon = H.webglAddons[0]
        expect(addon.onContextLoss).toHaveBeenCalled()
        expect(addon.dispose).not.toHaveBeenCalled()

        act(() => { addon.contextLossCb() }) // GPU process died / driver reset

        expect(addon.dispose).toHaveBeenCalledTimes(1)
      } finally {
        spy.mockRestore()
      }
    })

    it('swallows a second context-loss notification (dispose already ran)', () => {
      const spy = stubWebgl({ renderer: 'Intel Iris Xe' })
      try {
        render(<TerminalPane {...defaultProps} />)
        const addon = H.webglAddons[0]
        addon.dispose.mockImplementation(() => { throw new Error('already disposed') })
        expect(() => addon.contextLossCb()).not.toThrow()
      } finally {
        spy.mockRestore()
      }
    })

    it.each([
      ['Google SwiftShader'],
      ['llvmpipe (LLVM 15.0.7, 256 bits)'],
      ['Microsoft Basic Render Driver'],
      ['ANGLE (Software Adapter)'],
    ])('stays on the DOM renderer under software GL (%s) — the async-crash guard', (renderer) => {
      const spy = stubWebgl({ renderer })
      try {
        render(<TerminalPane {...defaultProps} />)
        expect(H.webglAddons).toHaveLength(0)
        expect(H.term.open).toHaveBeenCalled() // terminal still comes up
      } finally {
        spy.mockRestore()
      }
    })

    it('treats a GL context with no WEBGL_debug_renderer_info as hardware and loads WebGL', () => {
      // No debug extension → renderer string is '' → it can't be matched as a known
      // software rasterizer, so we take the fast path rather than punishing every
      // browser that hides the renderer.
      const spy = stubWebgl({ noDebugExt: true })
      try {
        render(<TerminalPane {...defaultProps} />)
        expect(H.webglAddons).toHaveLength(1)
      } finally {
        spy.mockRestore()
      }
    })

    it('stays on the DOM renderer when the GL probe itself throws', () => {
      const spy = stubWebgl({ throws: true })
      try {
        expect(() => render(<TerminalPane {...defaultProps} />)).not.toThrow()
        expect(H.webglAddons).toHaveLength(0)
      } finally {
        spy.mockRestore()
      }
    })

    it('stays on the DOM renderer when the WebGL addon constructor throws', () => {
      const spy = stubWebgl({ renderer: 'NVIDIA GeForce RTX 3080' })
      H.webglThrows.on = true
      try {
        expect(() => render(<TerminalPane {...defaultProps} />)).not.toThrow()
        expect(H.webglAddons).toHaveLength(0)
        expect(H.term.open).toHaveBeenCalled()
      } finally {
        spy.mockRestore()
      }
    })

    it('does not load WebGL when the host has no WebGL2 at all (headless/jsdom)', () => {
      render(<TerminalPane {...defaultProps} />) // jsdom getContext → null
      expect(H.webglAddons).toHaveLength(0)
    })
  })

  // =========================================================================
  // 1b. GPU context budget
  // =========================================================================
  describe('WebGL context budget', () => {
    beforeEach(() => { resetWebglBudget() })

    it('takes no GPU context for a pane that is not on screen', () => {
      const spy = stubWebgl({ renderer: 'NVIDIA GeForce RTX 4090' })
      try {
        render(<TerminalPane {...defaultProps} isVisible={false} />)
        expect(H.webglAddons).toHaveLength(0)
      } finally {
        spy.mockRestore()
      }
    })

    it('takes one the moment the pane is shown', () => {
      const spy = stubWebgl({ renderer: 'NVIDIA GeForce RTX 4090' })
      try {
        const { rerender } = render(<TerminalPane {...defaultProps} isVisible={false} />)
        expect(H.webglAddons).toHaveLength(0)

        rerender(<TerminalPane {...defaultProps} isVisible={true} />)
        expect(H.webglAddons).toHaveLength(1)
      } finally {
        spy.mockRestore()
      }
    })

    // The bug this budget exists for. TabView mounts EVERY non-hidden terminal at once,
    // and each pane used to hold its GPU context for the terminal's whole life. Chromium
    // allows only ~16 live WebGL contexts per process and past that silently evicts the
    // oldest — no throw, no console warning, nothing to catch. So a terminal opened early
    // simply stopped painting once enough others existed, with no symptom but a pane gone
    // blank for no reason.
    it('keeps live GPU contexts under the budget however many terminals are open', () => {
      const spy = stubWebgl({ renderer: 'NVIDIA GeForce RTX 4090' })
      try {
        for (let i = 0; i < MAX_WEBGL_CONTEXTS + 3; i++) {
          const { rerender } = render(
            <TerminalPane {...defaultProps} terminalId={`budget-${i}`} isVisible={true} />,
          )
          rerender(<TerminalPane {...defaultProps} terminalId={`budget-${i}`} isVisible={false} />)
        }
        const live = H.webglAddons.filter((a: any) => a.dispose.mock.calls.length === 0)
        expect(live.length).toBeLessThanOrEqual(MAX_WEBGL_CONTEXTS)
      } finally {
        spy.mockRestore()
      }
    })
  })

  // =========================================================================
  // 2. Selection snapshot — xterm handing back a non-string selection
  // =========================================================================
  describe('copy snapshot', () => {
    it('treats an undefined getSelection() as "no selection" (Pin disabled, Copy is a no-op)', () => {
      H.term.getSelection.mockReturnValue(undefined)
      const { container } = render(<TerminalPane {...defaultProps} />)
      openMenu(container)

      expect(screen.getByTestId('terminal-context-menu')).toBeInTheDocument()
      expect(screen.getByText('Pin Selection').closest('button')).toBeDisabled()

      fireEvent.click(screen.getByText('Copy'))
      expect(mockClipboardWriteText).not.toHaveBeenCalled()
    })

    it('banks the selection at xterm onSelectionChange, so right-click Pin Selection survives a repaint that empties getSelection()', () => {
      // The reported bug: select text in a repainting TUI, right-click, and every Copy is greyed
      // out. By the right-click getSelection() is already '' (so `live` and the right-mousedown
      // `fresh` are both null), and the only proactive snapshot used to be the single document
      // mouseup sample — which the repaint/commit race can leave null. xterm's onSelectionChange
      // is the authoritative "a selection exists NOW" signal; banking there means the right-click
      // still has something to copy.
      const { container } = render(<TerminalPane {...defaultProps} />)
      const selCb = H.term.onSelectionChange.mock.calls.at(-1)?.[0] as (() => void) | undefined
      expect(typeof selCb).toBe('function')

      // xterm commits a selection and fires onSelectionChange (output is frozen during the drag).
      H.term.getSelection.mockReturnValue('picked-this-line')
      H.term.hasSelection.mockReturnValue(true)
      act(() => { selCb!() })

      // A repaint then scrolls the selected cells away: xterm clears the model, so getSelection()
      // is empty by the time the user right-clicks. This must NOT drop the already-banked snapshot.
      H.term.getSelection.mockReturnValue('')
      H.term.hasSelection.mockReturnValue(false)
      act(() => { selCb!() })

      // Right-click with no live/fresh selection: only the banked snapshot can keep Pin Selection
      // alive (Copy is keyboard-driven now and reads the live selection, so the snapshot's sole
      // consumer is Pin Selection).
      openMenu(container)
      expect(screen.getByTestId('terminal-context-menu')).toBeInTheDocument()

      const pinBtn = screen.getByText('Pin Selection').closest('button')!
      expect(pinBtn).toBeEnabled()

      fireEvent.click(pinBtn)
      expect(screen.getByText('picked-this-line')).toBeInTheDocument()
    })

    it('a document mouseup with a transiently-empty getSelection() must NOT clobber the snapshot banked by onSelectionChange', () => {
      // Regression for the "still greyed after v1.30.1" report. onSelectionChange banks a GOOD
      // snapshot during the drag (guarded by `if (snap)`), but the document mouseup handler
      // re-banks UNCONDITIONALLY whenever hasSelection() is true. If a repaint has shifted the
      // selected cells out from under the range by the time mouseup fires — model still reports
      // hasSelection()===true, but getSelection() transiently returns '' — the mouseup overwrites
      // the good banked snapshot with a null one. Then `remembered` is null at right-click and
      // every Copy is greyed, exactly as before the fix. The mouseup must never downgrade a good
      // snapshot to null; only a LEFT press may retire it.
      const { container } = render(<TerminalPane {...defaultProps} />)
      const selCb = H.term.onSelectionChange.mock.calls.at(-1)?.[0] as (() => void) | undefined
      expect(typeof selCb).toBe('function')

      // Drag commits a selection; onSelectionChange banks the good snapshot.
      H.term.getSelection.mockReturnValue('survives-the-mouseup')
      H.term.hasSelection.mockReturnValue(true)
      act(() => { selCb!() })

      // The drag ends. A repaint during the drag already moved the selected cells, so at the
      // mouseup instant the model still has a selection but getSelection() comes back empty.
      H.term.hasSelection.mockReturnValue(true)
      H.term.getSelection.mockReturnValue('')
      act(() => { fireEvent.mouseUp(document) })

      // Right-click: live + fresh are null (getSelection() still ''); only the banked snapshot
      // can keep Pin Selection alive, and the mouseup must not have destroyed it.
      openMenu(container)
      expect(screen.getByTestId('terminal-context-menu')).toBeInTheDocument()

      const pinBtn = screen.getByText('Pin Selection').closest('button')!
      expect(pinBtn).toBeEnabled()

      fireEvent.click(pinBtn)
      expect(screen.getByText('survives-the-mouseup')).toBeInTheDocument()
    })
  })

  // =========================================================================
  // 3. Context-menu dismissal
  // =========================================================================
  describe('context menu key handling', () => {
    it('leaves the menu open for a non-Escape key, and closes it on Escape', () => {
      const { container } = render(<TerminalPane {...defaultProps} />)
      openMenu(container)
      expect(screen.getByTestId('terminal-context-menu')).toBeInTheDocument()

      fireEvent.keyDown(document, { key: 'a' })
      expect(screen.getByTestId('terminal-context-menu')).toBeInTheDocument()

      fireEvent.keyDown(document, { key: 'Escape' })
      expect(screen.queryByTestId('terminal-context-menu')).not.toBeInTheDocument()
    })
  })

  // =========================================================================
  // 4. Mouse-mode DECRST that is neither a tracking-disable nor an alt-screen exit
  // =========================================================================
  describe('mouse-mode DECRST', () => {
    it('an unrelated DECRST (hide cursor, ?25l) passes through and keeps wheel-forwarding armed', () => {
      render(<TerminalPane {...defaultProps} />)
      csi('h')([1002]) // a TUI takes the mouse; we swallow it but remember
      expect(csi('l')([25])).toBe(false) // cursor-hide is xterm's business, not ours

      mockWriteToTerminal.mockClear()
      const handled = H.wheelCbs[0](wheelEv({ deltaY: -100 }))

      expect(handled).toBe(false) // still forwarding to the app…
      expect(mockWriteToTerminal.mock.calls[0][1]).toContain('\x1b[<64;') // …as an SGR wheel-up
    })
  })

  // =========================================================================
  // 5. Export — buffer lines that come back null
  // =========================================================================
  describe('export', () => {
    it('Export Full Scrollback skips null lines past the populated region of the buffer', () => {
      H.term.buffer.active.length = 8 // xterm claims 8 rows; only 5 are materialized
      const { container } = render(<TerminalPane {...defaultProps} />)
      openMenu(container)
      fireEvent.click(screen.getByText('Export Full Scrollback...'))

      expect(mockExportTerminal).toHaveBeenCalledWith({
        content: H.bufferLines.join('\n'),
        defaultFilename: 'terminal-export.txt',
      })
    })
  })

  // =========================================================================
  // 6. Keyboard copy mode — the motions the happy-path suite doesn't reach
  // =========================================================================
  describe('keyboard copy mode', () => {
    const enterCopyMode = (): void => { keyDown({ ctrlKey: true, shiftKey: true, key: ' ' }) }

    it('"a" selects the whole buffer and stays in copy mode', () => {
      render(<TerminalPane {...defaultProps} />)
      enterCopyMode()
      H.term.selectAll.mockClear()

      expect(keyDown({ key: 'a' })).toBe(false) // swallowed — never reaches the shell
      expect(H.term.selectAll).toHaveBeenCalledTimes(1)
      expect(screen.getByTestId('selection-mode-badge')).toBeInTheDocument()
    })

    it('a plain ArrowRight MOVES the caret (collapses the selection to one cell)', () => {
      render(<TerminalPane {...defaultProps} />)
      enterCopyMode()
      keyDown({ shiftKey: true, key: 'ArrowRight' }) // extend to 2 cells
      expect(H.term.select).toHaveBeenLastCalledWith(0, 0, 2)

      H.term.select.mockClear()
      keyDown({ key: 'ArrowRight' }) // no Shift → move, not extend

      // The anchor jumps to the caret, so the 2-cell selection collapses to 1 cell
      // at column 2 — proving a bare arrow moves rather than extending.
      expect(H.term.select).toHaveBeenCalledWith(2, 0, 1)
    })

    it('Ctrl+ArrowRight jumps to the next word boundary using the real line text', () => {
      render(<TerminalPane {...defaultProps} />)
      enterCopyMode()
      H.term.select.mockClear()

      keyDown({ ctrlKey: true, key: 'ArrowRight' })

      // line 0 is "echo hello world" → past "echo" + its space = column 5
      expect(H.term.select).toHaveBeenCalledWith(5, 0, 1)
    })

    it('a word motion over a line xterm cannot materialize falls back to empty text (no crash)', () => {
      H.term.buffer.active.getLine.mockReturnValue(null) // buffer trimmed under us
      render(<TerminalPane {...defaultProps} />)
      enterCopyMode()
      H.term.select.mockClear()

      expect(() => keyDown({ ctrlKey: true, key: 'ArrowRight' })).not.toThrow()
      expect(H.term.select).toHaveBeenCalledWith(0, 0, 1) // caret stays put
    })

    it('Enter with an empty selection exits copy mode without touching the clipboard', () => {
      H.term.getSelection.mockReturnValue('')
      render(<TerminalPane {...defaultProps} />)
      enterCopyMode()
      expect(screen.getByTestId('selection-mode-badge')).toBeInTheDocument()

      keyDown({ key: 'Enter' })

      expect(mockClipboardWriteText).not.toHaveBeenCalled()
      expect(H.term.clearSelection).toHaveBeenCalled()
      expect(screen.queryByTestId('selection-mode-badge')).not.toBeInTheDocument()
    })

    it('a rejected clipboard write still exits copy mode (and never escapes as an unhandled rejection)', async () => {
      H.term.getSelection.mockReturnValue('grabbed')
      mockClipboardWriteText.mockRejectedValue(new Error('clipboard is busy'))
      render(<TerminalPane {...defaultProps} />)
      enterCopyMode()

      keyDown({ key: 'Enter' })

      expect(mockClipboardWriteText).toHaveBeenCalledWith('grabbed')
      expect(screen.queryByTestId('selection-mode-badge')).not.toBeInTheDocument()
      await act(async () => { await Promise.resolve() })
    })
  })

  // =========================================================================
  // 7. Voice — button + hotkey permutations, meter, confirm bar, Groq gate
  // =========================================================================
  describe('voice', () => {
    const withVoiceOn = (settings: Record<string, unknown> = {}) => {
      setStore({
        voiceSettings: {
          enabled: true,
          consentAccepted: true,
          groqModel: 'whisper-large-v3-turbo',
          pushToTalkKey: 'Ctrl+Shift+L',
          pushToTalkMode: 'tapOrHold',
          sendKey: 'Space',
          autoSubmitInAgent: false,
          correctionEnabled: true,
          confirmBeforeRunInShell: true,
          ...settings,
        },
      })
    }

    it('clicking the Voice button while LISTENING stops immediately — no Groq round-trip', async () => {
      withVoiceOn()
      setVoice({ listening: true, status: 'listening' })
      render(<TerminalPane {...defaultProps} />)

      fireEvent.click(screen.getByTestId('voice-toggle-btn'))
      await act(async () => { await Promise.resolve() })

      expect(H.voiceToggle).toHaveBeenCalledTimes(1)
      expect(mockGroqGetKeyStatus).not.toHaveBeenCalled() // stopping never needs a key
    })

    it('Lumopolis opening (termpolis:stopDictation) stops a listening dictation, and only a listening one', () => {
      withVoiceOn()
      setVoice({ listening: true, status: 'listening' })
      const view = render(<TerminalPane {...defaultProps} />)
      act(() => { window.dispatchEvent(new Event('termpolis:stopDictation')) })
      expect(H.voiceStop).toHaveBeenCalledTimes(1)
      view.unmount()
      H.voiceStop.mockClear()
      // Unmounted: the listener is gone.
      act(() => { window.dispatchEvent(new Event('termpolis:stopDictation')) })
      expect(H.voiceStop).not.toHaveBeenCalled()
    })

    it('termpolis:stopDictation with no dictation running stops nothing', () => {
      withVoiceOn()
      setVoice({ listening: false, status: 'idle' })
      render(<TerminalPane {...defaultProps} />)
      act(() => { window.dispatchEvent(new Event('termpolis:stopDictation')) })
      expect(H.voiceStop).not.toHaveBeenCalled()
    })

    it('toggle mode: the hotkey while listening STOPS and skips the Groq check', () => {
      withVoiceOn({ pushToTalkMode: 'toggle' })
      setVoice({ listening: true, status: 'listening' })
      render(<TerminalPane {...defaultProps} />)

      expect(keyDown({ ctrlKey: true, shiftKey: true, key: 'L' })).toBe(false)

      expect(H.voiceStop).toHaveBeenCalledTimes(1)
      expect(H.voiceStart).not.toHaveBeenCalled()
      expect(mockGroqGetKeyStatus).not.toHaveBeenCalled()
    })

    it('tapSpace mode: pressing the start combo again while listening does NOT restart capture', () => {
      withVoiceOn({ pushToTalkMode: 'tapSpace' })
      setVoice({ listening: true, status: 'listening' })
      render(<TerminalPane {...defaultProps} />)

      expect(keyDown({ ctrlKey: true, shiftKey: true, key: 'L' })).toBe(false) // still swallowed
      expect(H.voiceStart).not.toHaveBeenCalled()
      expect(H.voiceStop).not.toHaveBeenCalled()
    })

    it('tapOrHold: a key AUTO-REPEAT is inert (holding the combo does not restart or stop)', () => {
      withVoiceOn({ pushToTalkMode: 'tapOrHold' })
      setVoice({ listening: false })
      render(<TerminalPane {...defaultProps} />)

      expect(keyDown({ ctrlKey: true, shiftKey: true, key: 'L', repeat: true })).toBe(false)

      expect(H.voiceStart).not.toHaveBeenCalled()
      expect(H.voiceStop).not.toHaveBeenCalled()
    })

    it('tapSpace mode: a blank sendKey falls back to Space', () => {
      withVoiceOn({ pushToTalkMode: 'tapSpace', sendKey: '' })
      setVoice({ listening: true, status: 'listening' })
      render(<TerminalPane {...defaultProps} />)

      expect(keyDown({ key: ' ', code: 'Space' })).toBe(false) // swallowed, not sent to the shell
      expect(H.voiceStop).toHaveBeenCalledTimes(1)
    })

    it('the level meter turns green once the mic is above the reliably-transcribable tick', () => {
      const tick = computeDisplayLevel(RELIABLE_SPEECH_RMS)
      withVoiceOn()
      setVoice({ listening: true, status: 'listening', level: tick + 0.05 })
      const { unmount } = render(<TerminalPane {...defaultProps} />)

      expect(screen.getByTestId('voice-level-fill')).toHaveStyle({ backgroundColor: '#7ee787' })

      // Fresh mount rather than rerender-with-identical-props: TerminalPane is React.memo now, so a
      // parent rerender with unchanged props is (correctly) skipped. In production the voice HOOK's
      // own state change re-renders the pane internally; a remount reads the new mocked level the
      // same way, without depending on the memo boundary.
      unmount()
      setVoice({ listening: true, status: 'listening', level: tick - 0.05 }) // too quiet
      render(<TerminalPane {...defaultProps} />)

      expect(screen.getByTestId('voice-level-fill')).toHaveStyle({ backgroundColor: '#f0b86e' })
    })

    it('the shell confirm bar runs, inserts, or cancels the dictated command', () => {
      withVoiceOn()
      setVoice({ confirm: { text: 'rm -rf ./build' } })
      const { rerender } = render(<TerminalPane {...defaultProps} />)

      expect(screen.getByTestId('voice-confirm-bar')).toHaveTextContent('rm -rf ./build')

      fireEvent.click(screen.getByText('Run'))
      expect(H.voiceConfirmRun).toHaveBeenCalledWith(true) // submit

      fireEvent.click(screen.getByText('Insert'))
      expect(H.voiceConfirmRun).toHaveBeenCalledWith(false) // paste, don't run

      rerender(<TerminalPane {...defaultProps} />)
      fireEvent.click(screen.getByLabelText('Dismiss'))
      expect(H.voiceCancelConfirm).toHaveBeenCalledTimes(1)
    })

    it('dismissing the Groq setup gate closes it and does NOT open Settings', async () => {
      withVoiceOn()
      setVoice({ listening: false })
      mockGroqGetKeyStatus.mockResolvedValue({ success: true, data: { connected: false } })
      render(<TerminalPane {...defaultProps} />)

      fireEvent.click(screen.getByTestId('voice-toggle-btn'))
      await waitFor(() => expect(screen.getByTestId('voice-groq-gate')).toBeInTheDocument())
      expect(H.voiceToggle).not.toHaveBeenCalled() // capture never started

      fireEvent.click(screen.getByTestId('voice-groq-gate-dismiss'))

      expect(screen.queryByTestId('voice-groq-gate')).not.toBeInTheDocument()
      expect(H.setShowSettings).not.toHaveBeenCalled()
    })
  })

  // =========================================================================
  // 8. Overlay buttons
  // =========================================================================
  describe('overlay buttons', () => {
    const claudeStore = () => setStore({ terminals: [{ id: 'term-1', isSwarm: false, agentCommand: 'claude --resume' }] })

    it('closing the Past AI Sessions modal returns to the pane', async () => {
      claudeStore()
      render(<TerminalPane {...defaultProps} />)
      fireEvent.click(screen.getByTestId('past-ai-sessions-btn'))
      expect(screen.getByTestId('past-ai-sessions-overlay')).toBeInTheDocument()

      fireEvent.click(screen.getByTestId('past-ai-close'))

      expect(screen.queryByTestId('past-ai-sessions-overlay')).not.toBeInTheDocument()
    })

    it('clicking the model picker does not bubble out and close the open context menu', () => {
      claudeStore()
      const { container } = render(<TerminalPane {...defaultProps} />)
      openMenu(container)
      expect(screen.getByTestId('terminal-context-menu')).toBeInTheDocument()

      // The picker stops propagation so its click can't reach the document
      // click-to-dismiss listener (or steal focus back into xterm).
      fireEvent.click(screen.getByTestId('model-picker'))

      expect(screen.getByTestId('terminal-context-menu')).toBeInTheDocument()
    })
  })

  // =========================================================================
  // 9. Second Opinion — the failure and label arms
  // =========================================================================
  describe('Second Opinion', () => {
    const INSTALLED = { claude: true, codex: true, agy: true }

    async function renderWithAgents(installed: Record<string, boolean> = INSTALLED) {
      setStore({ terminals: [{ id: 'term-1', isSwarm: false, agentCommand: 'claude --resume' }] })
      mockDetectAgents.mockResolvedValue({ success: true, data: installed })
      const r = render(<TerminalPane {...defaultProps} />)
      await waitFor(() => expect(screen.getByTestId('second-opinion-picker')).toBeInTheDocument())
      mockWriteToTerminal.mockClear()
      mockReadTerminalBuffer.mockClear()
      return r
    }

    it('selecting the placeholder runs nothing at all', async () => {
      await renderWithAgents()
      fireEvent.change(screen.getByTestId('second-opinion-picker'), { target: { value: '' } })
      await act(async () => { await Promise.resolve() })

      expect(mockReadTerminalBuffer).not.toHaveBeenCalled()
      expect(mockSecondOpinion).not.toHaveBeenCalled()
      expect(mockWriteToTerminal).not.toHaveBeenCalled()
    })

    it('labels the pasted block with the reviewing agent (Gemini)', async () => {
      mockReadTerminalBuffer.mockResolvedValue({ success: true, data: { output: 'a failing test' } })
      mockSecondOpinion.mockResolvedValue({ success: true, data: { feedback: 'Check the mock.' } })
      await renderWithAgents()

      fireEvent.change(screen.getByTestId('second-opinion-picker'), { target: { value: 'gemini' } })
      await waitFor(() => expect(mockWriteToTerminal).toHaveBeenCalled())

      expect(mockSecondOpinion).toHaveBeenCalledWith({ agent: 'gemini', model: undefined, content: 'a failing test' })
      expect(mockWriteToTerminal.mock.calls[0][1]).toContain('=== Second Opinion (Gemini) ===')
      expect(mockWriteToTerminal.mock.calls[0][1]).toContain('Check the mock.')
    })

    it('says "nothing to review" and skips the agent when the buffer read FAILS', async () => {
      mockReadTerminalBuffer.mockResolvedValue({ success: false, error: 'terminal gone' })
      await renderWithAgents()

      fireEvent.change(screen.getByTestId('second-opinion-picker'), { target: { value: 'codex' } })
      await waitFor(() => expect(mockWriteToTerminal).toHaveBeenCalled())

      expect(mockSecondOpinion).not.toHaveBeenCalled()
      expect(mockWriteToTerminal.mock.calls[0][1]).toContain('[Second Opinion: nothing to review yet in this terminal]')
    })

    it('falls back to "no response" when the review fails with no error message', async () => {
      mockReadTerminalBuffer.mockResolvedValue({ success: true, data: { output: 'some output' } })
      mockSecondOpinion.mockResolvedValue({ success: false }) // no `error` field
      await renderWithAgents()

      fireEvent.change(screen.getByTestId('second-opinion-picker'), { target: { value: 'gemini' } })
      await waitFor(() => expect(mockWriteToTerminal).toHaveBeenCalled())

      expect(mockWriteToTerminal.mock.calls[0][1]).toContain('[Second Opinion from Gemini failed: no response]')
    })

    it('re-enables the picker after a review finishes', async () => {
      mockReadTerminalBuffer.mockResolvedValue({ success: true, data: { output: 'x' } })
      await renderWithAgents()
      const picker = screen.getByTestId('second-opinion-picker') as HTMLSelectElement

      fireEvent.change(picker, { target: { value: `claude:${CLAUDE_MODEL_OPTIONS[0].alias}` } })
      await waitFor(() => expect(mockWriteToTerminal).toHaveBeenCalled())

      expect(picker).not.toBeDisabled()
    })
  })

  // =========================================================================
  // 10. Clipboard failure paths — keyboard shortcuts
  // =========================================================================
  describe('clipboard shortcuts under failure', () => {
    it('a rejected rich-clipboard write on Ctrl+Shift+Q is swallowed', async () => {
      H.term.getSelection.mockReturnValue('fenced')
      mockClipboardWriteRich.mockRejectedValue(new Error('OLE busy'))
      render(<TerminalPane {...defaultProps} />)

      expect(keyDown({ ctrlKey: true, shiftKey: true, key: 'Q' })).toBe(false)

      expect(mockClipboardWriteRich).toHaveBeenCalledWith('```text\nfenced\n```', '<pre><code>fenced</code></pre>')
      await act(async () => { await Promise.resolve() })
    })

    it('a rejected rich-clipboard write on Ctrl+Shift+K (Teams/Slack) is swallowed', async () => {
      H.term.getSelection.mockReturnValue('msg')
      mockClipboardWriteRich.mockRejectedValue(new Error('OLE busy'))
      render(<TerminalPane {...defaultProps} />)

      expect(keyDown({ ctrlKey: true, shiftKey: true, key: 'K' })).toBe(false)

      expect(mockClipboardWriteRich).toHaveBeenCalledWith('MSG:msg', '<span>msg</span>')
      await act(async () => { await Promise.resolve() })
    })

    it('a rejected clipboard write on Ctrl+Shift+C is swallowed', async () => {
      H.term.getSelection.mockReturnValue('plain')
      mockClipboardWriteText.mockRejectedValue(new Error('OLE busy'))
      render(<TerminalPane {...defaultProps} />)

      expect(keyDown({ ctrlKey: true, shiftKey: true, key: 'C' })).toBe(false)

      expect(mockClipboardWriteText).toHaveBeenCalledWith('plain')
      await act(async () => { await Promise.resolve() })
    })

    it('Ctrl+C still CLEARS the selection even when the clipboard write rejects', async () => {
      H.term.getSelection.mockReturnValue('sigint-or-copy')
      mockClipboardWriteText.mockRejectedValue(new Error('OLE busy'))
      render(<TerminalPane {...defaultProps} />)

      expect(keyDown({ ctrlKey: true, key: 'c' })).toBe(false) // consumed as a copy, not SIGINT

      expect(mockClipboardWriteText).toHaveBeenCalledWith('sigint-or-copy')
      expect(H.term.clearSelection).toHaveBeenCalled()
      await act(async () => { await Promise.resolve() })
    })

    it('a FAILED clipboard read on Ctrl+Shift+V writes nothing to the pty', async () => {
      mockClipboardReadText.mockResolvedValue({ success: false, error: 'empty' })
      render(<TerminalPane {...defaultProps} />)
      mockWriteToTerminal.mockClear()

      keyDown({ ctrlKey: true, shiftKey: true, key: 'V' })
      await act(async () => { await Promise.resolve() })

      expect(mockClipboardReadText).toHaveBeenCalled()
      expect(mockWriteToTerminal).not.toHaveBeenCalled()
      expect(H.term.paste).not.toHaveBeenCalled()
    })

    it('a REJECTED clipboard read on Ctrl+Shift+V writes nothing to the pty', async () => {
      mockClipboardReadText.mockRejectedValue(new Error('no clipboard'))
      render(<TerminalPane {...defaultProps} />)
      mockWriteToTerminal.mockClear()

      keyDown({ ctrlKey: true, shiftKey: true, key: 'V' })
      await act(async () => { await Promise.resolve() })

      expect(mockWriteToTerminal).not.toHaveBeenCalled()
      expect(H.term.paste).not.toHaveBeenCalled()
    })

    it('a FAILED clipboard read on Ctrl+V writes nothing to the pty', async () => {
      mockClipboardReadText.mockResolvedValue({ success: false })
      render(<TerminalPane {...defaultProps} />)
      mockWriteToTerminal.mockClear()

      keyDown({ ctrlKey: true, key: 'v' })
      await act(async () => { await Promise.resolve() })

      expect(mockWriteToTerminal).not.toHaveBeenCalled()
      expect(H.term.paste).not.toHaveBeenCalled()
    })

    it('a REJECTED clipboard read on Ctrl+V writes nothing to the pty', async () => {
      mockClipboardReadText.mockRejectedValue(new Error('no clipboard'))
      render(<TerminalPane {...defaultProps} />)
      mockWriteToTerminal.mockClear()

      keyDown({ ctrlKey: true, key: 'v' })
      await act(async () => { await Promise.resolve() })

      expect(mockWriteToTerminal).not.toHaveBeenCalled()
      expect(H.term.paste).not.toHaveBeenCalled()
    })
  })

  // =========================================================================
  // 11. Custom macro without run-on-send
  // =========================================================================
  describe('custom macros', () => {
    it('a macro with runOnSend=false types the text but does NOT press Enter', () => {
      setStore({ customKeybindings: [{ id: 'm1', combo: 'Ctrl+Alt+G', text: 'git status', runOnSend: false }] })
      render(<TerminalPane {...defaultProps} />)
      mockWriteToTerminal.mockClear()

      expect(keyDown({ ctrlKey: true, altKey: true, key: 'g' })).toBe(false)

      expect(mockWriteToTerminal).toHaveBeenCalledWith('term-1', 'git status')
    })
  })

  // =========================================================================
  // 12. Prompt parsing → status bar + store cwd (the Git Panel's source of truth)
  // =========================================================================
  describe('prompt parsing', () => {
    it('a parsed prompt publishes cwd + branch to the status bar and back into the store', () => {
      // Platform-pinned the way cwdPath's own suite does it (see its "defaults to the
      // host platform" case): the normalizer turns C:/repo/app into a native
      // C:\repo\app on Windows, while off Windows it is not a path at all and falls
      // back to the shell's own text.
      const expected = process.platform === 'win32' ? 'C:\\repo\\app' : 'C:/repo/app'
      H.parsePrompt.mockReturnValue({ cwd: 'C:/repo/app', gitBranch: 'feature/x' })
      render(<TerminalPane {...defaultProps} />)

      emitPty('user@host MINGW64 /c/repo/app (feature/x)\n$ ')

      expect(H.updateTerminal).toHaveBeenCalledWith('term-1', { cwd: expected })
      expect(screen.getByTestId('sb-cwd')).toHaveTextContent(expected)
      expect(screen.getByTestId('sb-branch')).toHaveTextContent('feature/x')
    })

    it('a prompt outside a repo clears the branch but still publishes the cwd', () => {
      H.parsePrompt.mockReturnValue({ cwd: '/tmp', gitBranch: null })
      render(<TerminalPane {...defaultProps} />)

      emitPty('$ ')

      expect(H.updateTerminal).toHaveBeenCalledWith('term-1', { cwd: '/tmp' })
      expect(screen.getByTestId('sb-branch')).toHaveTextContent('')
    })

    // The perf guard (v1.27.0): a live shell re-emits the same prompt ~twice a second, and each
    // updateTerminal replaces the whole terminals array → a store-wide re-render. When the cwd hasn't
    // changed, the write must be skipped entirely.
    it('does NOT write to the store when the parsed cwd equals the current one', () => {
      setStore({ terminals: [{ id: 'term-1', isSwarm: false, cwd: '/home/dev/proj' }] })
      H.parsePrompt.mockReturnValue({ cwd: '/home/dev/proj', gitBranch: 'main' })
      render(<TerminalPane {...defaultProps} />)

      emitPty('dev@host /home/dev/proj (main)\n$ ')

      // The status bar still shows it (local state), but no store write for an unchanged cwd.
      expect(screen.getByTestId('sb-cwd')).toHaveTextContent('/home/dev/proj')
      expect(H.updateTerminal).not.toHaveBeenCalledWith('term-1', { cwd: '/home/dev/proj' })
    })

    // The ConPTY chunk order behind git-dot-tilde. Enter empties the parse buffer, and with the pty
    // idle, main's coalescer sends Enter's echo alone. Then come readline's bracketed-paste toggles
    // and, ~30 ms later, the prompt. A leading-edge-only throttle spent its window parsing the bare
    // echo and dropped the prompt; an idle shell prints nothing more, so it was never parsed.
    describe('the prompt after Enter (ConPTY chunk order)', () => {
      const home = process.platform === 'win32' ? 'C:\\Users\\dev' : '/home/dev'
      const repo = process.platform === 'win32' ? 'C:\\Users\\dev\\repo' : '/home/dev/repo'
      const PROMPT = 'MINGW64 ~/repo\r\n$ '

      beforeEach(() => {
        __setHomedirForTests(home)
        // A real parser's answer to the buffer it was handed: a cwd only once the prompt is in it.
        H.parsePrompt.mockImplementation((text: string) => text.includes('MINGW64 ~/repo')
          ? { cwd: '~/repo', gitBranch: null, fromDialect: true }
          : { cwd: null, gitBranch: null, fromDialect: false })
      })

      afterEach(() => {
        __setHomedirForTests(null)
        delete (globalThis as any).termpolisTestFlags
        delete (window as any).__termpolis_prompt_parses
      })

      /** Enter, then the three messages ConPTY + Git Bash deliver for it, 15 ms apart. */
      const enterThenPrompt = (): void => {
        typeIntoPty('\r')
        emitPty('\r\n')
        act(() => { vi.advanceTimersByTime(15) })
        emitPty('\x1b[?2004l\x1b[?2004h')
        act(() => { vi.advanceTimersByTime(15) })
        emitPty(PROMPT)
      }

      it('is parsed once the window ends, though nothing arrives after it', () => {
        useTimers()
        render(<TerminalPane {...defaultProps} shellType="gitbash" />)

        enterThenPrompt()
        // The leading parse ran on the echo and found nothing; the prompt is not parsed yet...
        expect(H.updateTerminal).not.toHaveBeenCalledWith('term-1', { cwd: repo })

        // ...but it is by the end of the window, with no further output to trigger it.
        act(() => { vi.advanceTimersByTime(500) })
        expect(H.updateTerminal).toHaveBeenCalledWith('term-1', { cwd: repo })
        expect(screen.getByTestId('sb-cwd')).toHaveTextContent(repo)
      })

      it('a pane unmounted before the window ends neither parses nor writes the store', () => {
        useTimers()
        const { unmount } = render(<TerminalPane {...defaultProps} shellType="gitbash" />)
        enterThenPrompt()
        const parses = H.parsePrompt.mock.calls.length

        unmount()
        act(() => { vi.advanceTimersByTime(1_000) })

        expect(H.parsePrompt).toHaveBeenCalledTimes(parses)
        expect(H.updateTerminal).not.toHaveBeenCalledWith('term-1', { cwd: repo })
      })

      it('an agent banner that lands before the window ends stops the parse', () => {
        // Agent output is full of prompt-shaped text; the gate is checked when the parse RUNS.
        useTimers()
        render(<TerminalPane {...defaultProps} shellType="gitbash" />)
        enterThenPrompt()
        const parses = H.parsePrompt.mock.calls.length

        H.agent.current.agentDetectedRef.current = true // what processAgentDetection does on a banner
        act(() => { vi.advanceTimersByTime(500) })

        expect(H.parsePrompt).toHaveBeenCalledTimes(parses)
        expect(H.updateTerminal).not.toHaveBeenCalledWith('term-1', { cwd: repo })
      })

      it('with TERMPOLIS_TEST_PROMPT_TRACE, each parse lands on window.__termpolis_prompt_parses', () => {
        ;(globalThis as any).termpolisTestFlags = { agents: false, timing: false, promptTrace: true }
        useTimers()
        render(<TerminalPane {...defaultProps} shellType="gitbash" />)
        enterThenPrompt()
        act(() => { vi.advanceTimersByTime(500) })

        const trace = (window as any).__termpolis_prompt_parses
        // The leading parse saw only the echo; the trailing one saw the prompt and published it.
        expect(trace).toHaveLength(2)
        expect(trace[0]).toMatchObject({ terminalId: 'term-1', cwd: null, reported: null })
        expect(trace[1]).toMatchObject({ terminalId: 'term-1', cwd: '~/repo', fromDialect: true, reported: repo })
        expect(trace[1].tail).toContain('MINGW64 ~/repo')
      })

      it('the trace keeps only the most recent parses', () => {
        ;(globalThis as any).termpolisTestFlags = { agents: false, timing: false, promptTrace: true }
        useTimers()
        render(<TerminalPane {...defaultProps} shellType="gitbash" />)
        for (let i = 0; i < 45; i++) {
          emitPty(`out-${i}\n`)
          act(() => { vi.advanceTimersByTime(500) })
        }

        const trace = (window as any).__termpolis_prompt_parses
        expect(trace).toHaveLength(40)
        expect(trace[39].tail).toContain('out-44')
      })

      it('without the switch there is no trace at all', () => {
        useTimers()
        render(<TerminalPane {...defaultProps} shellType="gitbash" />)
        enterThenPrompt()
        act(() => { vi.advanceTimersByTime(500) })

        expect((window as any).__termpolis_prompt_parses).toBeUndefined()
      })
    })

    it("a PowerShell prompt's `~\\` is this machine's home: published, and expanded on Windows", () => {
      // The parser reports `PS ~\proj>` as PowerShell's own dialect (a prompt function that
      // abbreviates $HOME), so it is followed like `PS C:\...>`, not withdrawn like an ssh `~`.
      // Platform-pinned like the cases above: only on Windows is `~\` a home-relative path, so
      // elsewhere the normalizer has no native form for it and the shell's own text is published.
      const expected = process.platform === 'win32' ? 'C:\\Users\\dev\\proj' : '~\\proj'
      __setHomedirForTests('C:\\Users\\dev')
      try {
        useTimers()
        H.parsePrompt.mockReturnValue({ cwd: '~\\proj', gitBranch: null, fromDialect: true })
        render(<TerminalPane {...defaultProps} shellType="powershell" />)
        emitPty('PS ~\\proj> ')

        expect(H.updateTerminal).toHaveBeenCalledWith('term-1', { cwd: expected })
        expect(screen.getByTestId('sb-cwd')).toHaveTextContent(expected)
      } finally {
        __setHomedirForTests(null)
      }
    })

    it("a generic prompt's `~` (ssh, WSL) is another machine's home: nothing is published", () => {
      // `dev@box:~/proj$` inside Git Bash is the remote's prompt. Expanded against this machine's
      // home it would aim the mark at an unrelated local folder. The local shell has not moved,
      // so the status bar falls back to the directory the store already has.
      __setHomedirForTests(process.platform === 'win32' ? 'C:\\Users\\dev' : '/home/dev')
      try {
        useTimers()
        H.parsePrompt.mockReturnValue({ cwd: '/srv/local', gitBranch: null, fromDialect: false })
        render(<TerminalPane {...defaultProps} shellType="gitbash" />)
        emitPty('/srv/local $ ')
        expect(screen.getByTestId('sb-cwd')).not.toHaveTextContent('/home/user')
        H.updateTerminal.mockClear()

        H.parsePrompt.mockReturnValue({ cwd: '~/proj', gitBranch: null, fromDialect: false })
        act(() => { vi.advanceTimersByTime(500) })
        emitPty('dev@box:~/proj$ ')

        expect(H.updateTerminal).not.toHaveBeenCalled()
        // The prompt-derived directory is withdrawn rather than left stale: the status bar shows
        // the store's (here the prop's) cwd again.
        expect(screen.getByTestId('sb-cwd')).toHaveTextContent('/home/user')
      } finally {
        __setHomedirForTests(null)
      }
    })
  })

  // =========================================================================
  // 13. Command-fix suggestions that come back empty or fail
  // =========================================================================
  describe('command fix suggestions', () => {
    const runFailingCommand = (): void => {
      typeIntoPty('s'); typeIntoPty('l'); typeIntoPty('\r')
    }

    it('no banner when the OSC 633 failure yields no suggestion', async () => {
      H.getSuggestion.mockResolvedValue(null)
      render(<TerminalPane {...defaultProps} />)
      runFailingCommand()

      emitPty('\x1b]633;E;127\x07')
      await act(async () => { await Promise.resolve() })

      expect(H.getSuggestion).toHaveBeenCalledWith('sl', expect.any(String))
      expect(screen.queryByTestId('command-fix-banner')).not.toBeInTheDocument()
    })

    it('no banner (and no unhandled rejection) when the OSC 633 suggestion lookup THROWS', async () => {
      H.getSuggestion.mockRejectedValue(new Error('corrections index missing'))
      render(<TerminalPane {...defaultProps} />)
      runFailingCommand()

      emitPty('\x1b]633;E;1\x07')
      await act(async () => { await Promise.resolve() })

      expect(screen.queryByTestId('command-fix-banner')).not.toBeInTheDocument()
    })

    it('no banner when the error-pattern lookup yields no suggestion', async () => {
      H.getSuggestion.mockResolvedValue(null)
      render(<TerminalPane {...defaultProps} />)
      runFailingCommand()

      emitPty('bash: sl: command not found\n')
      await act(async () => { await Promise.resolve() })

      expect(H.getSuggestion).toHaveBeenCalled()
      expect(screen.queryByTestId('command-fix-banner')).not.toBeInTheDocument()
    })

    it('no banner (and no unhandled rejection) when the error-pattern lookup THROWS', async () => {
      H.getSuggestion.mockRejectedValue(new Error('boom'))
      render(<TerminalPane {...defaultProps} />)
      runFailingCommand()

      emitPty('bash: sl: command not found\n')
      await act(async () => { await Promise.resolve() })

      expect(screen.queryByTestId('command-fix-banner')).not.toBeInTheDocument()
    })
  })

  // =========================================================================
  // 14. Scrollback replay that never arrives
  // =========================================================================
  describe('scrollback replay', () => {
    it('a terminal killed before the replay lands does not crash the pane', async () => {
      mockReadTerminalBuffer.mockRejectedValue(new Error('terminal not found'))
      render(<TerminalPane {...defaultProps} />)
      await act(async () => { await Promise.resolve() })

      expect(H.term.write).not.toHaveBeenCalled()
      expect(screen.getByTestId('terminal-status-bar')).toBeInTheDocument()
    })
  })

  // =========================================================================
  // 15. Disposal races — a callback from a torn-down terminal must never write
  //     state into the terminal that replaced it.
  // =========================================================================
  describe('disposal races', () => {
    it('the deferred initial fit() is skipped when the pane unmounts before the frame runs', () => {
      H.deferRaf.on = true
      useTimers()
      const { unmount } = render(<TerminalPane {...defaultProps} />)
      expect(H.rafCbs).toHaveLength(1)
      act(() => { vi.advanceTimersByTime(50) }) // drain the become-visible fit while mounted

      unmount()
      H.fitAddons[0].fit.mockClear()

      act(() => { H.rafCbs[0]() }) // the frame lands after teardown

      expect(H.fitAddons[0].fit).not.toHaveBeenCalled() // fitting a disposed xterm throws
    })

    it('a ResizeObserver notification that lands after unmount never resizes the dead pty', () => {
      useTimers()
      const { unmount } = render(<TerminalPane {...defaultProps} />)
      const ro = H.roCbs[0]
      act(() => { vi.advanceTimersByTime(50) }) // drain the become-visible fit while mounted

      unmount()
      mockResizeTerminal.mockClear()
      H.fitAddons[0].fit.mockClear()

      act(() => { ro() })                        // observer fires post-teardown…
      act(() => { vi.advanceTimersByTime(200) }) // …and its 100ms debounce elapses

      expect(H.fitAddons[0].fit).not.toHaveBeenCalled()
      expect(mockResizeTerminal).not.toHaveBeenCalled()
    })

    it('search results from a REPLACED terminal do not hijack the new terminal\'s match count', () => {
      const { rerender } = render(<TerminalPane {...defaultProps} />)
      keyDown({ ctrlKey: true, shiftKey: true, key: 'F' }) // open the find bar
      fireEvent.change(screen.getByTestId('terminal-search-input'), { target: { value: 'needle' } })
      act(() => { H.searchResultCbs[0]({ resultIndex: 2, resultCount: 7 }) })
      expect(screen.getByTestId('terminal-search-count')).toHaveTextContent('3/7')

      rerender(<TerminalPane {...defaultProps} terminalId="term-2" />) // pane adopts a new terminal
      expect(H.searchResultCbs).toHaveLength(2)

      act(() => { H.searchResultCbs[0]({ resultIndex: 8, resultCount: 20 }) }) // stale addon fires

      expect(screen.getByTestId('terminal-search-count')).toHaveTextContent('3/7')
    })

    it('diff output from a REPLACED terminal does not raise the View Diff button', () => {
      const { rerender } = render(<TerminalPane {...defaultProps} />)
      rerender(<TerminalPane {...defaultProps} terminalId="term-2" />)
      expect(H.ptyCbs).toHaveLength(2)
      H.term.write.mockClear()

      emitPty('diff --git a/a.ts b/a.ts\n--- a/a.ts\n', 'term-1', 0) // stale subscription fires

      expect(H.term.write).toHaveBeenCalled() // we did run the disposed handler…
      expect(screen.queryByText('View Diff')).not.toBeInTheDocument() // …but it set no state
    })

    it('a fix suggestion resolved after the terminal is replaced never shows on the new one', async () => {
      let resolveSuggestion: (s: string | null) => void = () => {}
      H.getSuggestion.mockReturnValue(new Promise((r) => { resolveSuggestion = r }))
      const { rerender } = render(<TerminalPane {...defaultProps} />)
      typeIntoPty('s'); typeIntoPty('l'); typeIntoPty('\r')
      emitPty('\x1b]633;E;127\x07') // OSC exit-code marker → suggestion lookup starts
      expect(H.getSuggestion).toHaveBeenCalledTimes(1)

      rerender(<TerminalPane {...defaultProps} terminalId="term-2" />) // user switches the pty

      await act(async () => { resolveSuggestion('ls'); await Promise.resolve() })

      expect(screen.queryByTestId('command-fix-banner')).not.toBeInTheDocument()
    })

    it('an error-pattern suggestion resolved after the terminal is replaced never shows on the new one', async () => {
      let resolveSuggestion: (s: string | null) => void = () => {}
      H.getSuggestion.mockReturnValue(new Promise((r) => { resolveSuggestion = r }))
      const { rerender } = render(<TerminalPane {...defaultProps} />)
      typeIntoPty('s'); typeIntoPty('l'); typeIntoPty('\r')
      emitPty('bash: sl: command not found\n')
      expect(H.getSuggestion).toHaveBeenCalledTimes(1)

      rerender(<TerminalPane {...defaultProps} terminalId="term-2" />)

      await act(async () => { resolveSuggestion('ls'); await Promise.resolve() })

      expect(screen.queryByTestId('command-fix-banner')).not.toBeInTheDocument()
    })
  })

  // =========================================================================
  // 16. Becoming visible with the pty bridge gone
  // =========================================================================
  describe('visibility', () => {
    it('does not fit (or resize) when the pty bridge has gone away by the time the frame runs', () => {
      useTimers()
      const { rerender } = render(<TerminalPane {...defaultProps} isVisible={false} />)
      H.fitAddons[0].fit.mockClear()
      const saved = (window as any).termpolis.resizeTerminal
      delete (window as any).termpolis.resizeTerminal
      try {
        rerender(<TerminalPane {...defaultProps} isVisible={true} />)
        act(() => { vi.advanceTimersByTime(1) })

        // The guard returns BEFORE fit(), so a torn-down window can't reflow a
        // terminal whose backing pty is already gone.
        expect(H.fitAddons[0].fit).not.toHaveBeenCalled()
      } finally {
        ;(window as any).termpolis.resizeTerminal = saved
      }
    })
  })

  // =========================================================================
  // 17. Drag & drop
  // =========================================================================
  describe('drag and drop', () => {
    it('a drop with no files writes nothing', () => {
      const { container } = render(<TerminalPane {...defaultProps} />)
      mockWriteToTerminal.mockClear()

      fireEvent.drop(pane(container), { dataTransfer: { files: [] } })

      expect(mockWriteToTerminal).not.toHaveBeenCalled()
    })

    it('a dropped File with no path on disk writes nothing, not an empty quoted arg', () => {
      const { container } = render(<TerminalPane {...defaultProps} />)
      mockWriteToTerminal.mockClear()
      const f = new File(['x'], 'notes.txt', { type: 'text/plain' }) // browser File — not on disk

      fireEvent.drop(pane(container), { dataTransfer: { files: [f] } })

      expect(mockWriteToTerminal).not.toHaveBeenCalled()
    })
  })

  // =========================================================================
  // 18. Context menu under a failing clipboard
  // =========================================================================
  describe('context menu under a failing clipboard', () => {
    it('menu Paste writes nothing when the clipboard read FAILS', async () => {
      mockClipboardReadText.mockResolvedValue({ success: false })
      const { container } = render(<TerminalPane {...defaultProps} />)
      mockWriteToTerminal.mockClear()
      openMenu(container)

      fireEvent.click(screen.getByText('Paste'))
      await act(async () => { await Promise.resolve() })

      expect(mockClipboardReadText).toHaveBeenCalled()
      expect(mockWriteToTerminal).not.toHaveBeenCalled()
      expect(H.term.paste).not.toHaveBeenCalled()
      expect(screen.queryByTestId('terminal-context-menu')).not.toBeInTheDocument()
    })

    it('menu Paste writes nothing when the clipboard read REJECTS', async () => {
      mockClipboardReadText.mockRejectedValue(new Error('no clipboard'))
      const { container } = render(<TerminalPane {...defaultProps} />)
      mockWriteToTerminal.mockClear()
      openMenu(container)

      fireEvent.click(screen.getByText('Paste'))
      await act(async () => { await Promise.resolve() })

      expect(mockWriteToTerminal).not.toHaveBeenCalled()
      expect(H.term.paste).not.toHaveBeenCalled()
    })
  })

  // =========================================================================
  // 19. Compaction re-primer — the COMPONENT's wiring into useCompactionReprimer.
  //     v1.25.3: a LAUNCH-PRIMED terminal (Claude, seeded via
  //     --append-system-prompt-file) re-primes itself from its system prompt and
  //     must NEVER be typed into. Anything we paste lands at the cursor, on top of
  //     whatever the user is drafting.
  // =========================================================================
  describe('compaction re-primer wiring', () => {
    function claudeAgentPane(launchPrimed: boolean) {
      setAgent(CLAUDE)
      setStore({
        terminals: [{ id: 'term-1', isSwarm: false, agentCommand: 'claude --resume', launchPrimed }],
      })
    }

    const settle = async (ms: number): Promise<void> => {
      await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
      await act(async () => {
        for (let i = 0; i < 8; i++) await Promise.resolve()
      })
    }

    it('never writes into a LAUNCH-PRIMED terminal after a compaction (v1.25.3)', async () => {
      useTimers()
      claudeAgentPane(true)
      render(<TerminalPane {...defaultProps} />)

      emitPty('Compacting conversation… (esc to interrupt · 42s)\n')
      await settle(10_000) // well past the 3s quiet window

      // Claude's system prompt survives compaction and re-calls memory_primer itself.
      expect(mockWriteToTerminal).not.toHaveBeenCalled()
      expect(mockMemoryBuildPrimer).not.toHaveBeenCalled()
    })

    it('re-primes a hand-started agent (no launch seed) once the compaction settles', async () => {
      useTimers()
      claudeAgentPane(false)
      render(<TerminalPane {...defaultProps} />)

      emitPty('Compacting conversation… (esc to interrupt)\n')
      await settle(10_000)

      expect(mockMemoryBuildPrimer).toHaveBeenCalledTimes(1)
      // Paste, then Enter — two writes, because a `\r` fused onto the paste is read
      // as part of the burst and does not submit (Codex). Leaving it unsubmitted is
      // what put the pointer permanently in the composer, where the next compaction
      // pasted a second copy on top of it.
      expect(mockWriteToTerminal).toHaveBeenCalledTimes(2)
      const [id, seq] = mockWriteToTerminal.mock.calls[0]
      expect(id).toBe('term-1')
      expect(seq).toContain('memory_primer')          // routed to the MCP tool…
      expect(seq.startsWith('\x1b[200~')).toBe(true)  // …as ONE bracketed paste
      expect(seq.endsWith('\x1b[201~')).toBe(true)
      expect(seq).not.toContain('\r')                 // …with the Return kept out of it
      expect(mockWriteToTerminal.mock.calls[1]).toEqual(['term-1', '\r'])
    })

    it('does not re-prime over an un-submitted draft in the input line', async () => {
      useTimers()
      claudeAgentPane(false)
      mockInputPending.mockResolvedValue({ success: true, data: true }) // user is mid-sentence
      render(<TerminalPane {...defaultProps} />)

      emitPty('Compacting conversation…\n')
      await settle(10_000)

      expect(mockWriteToTerminal).not.toHaveBeenCalled() // a paste would corrupt the draft
    })

    // The OS question before the paste takes a second or two on Windows, and the person types into
    // the pane meanwhile. The pane's own draft (what onData recorded) is what the re-primer reads.
    describe('a draft that starts while the OS is still answering', () => {
      /** An OS that answers "an agent runs" and, on its nth answer, has the user put `input` into the pane. */
      const userTypesDuring = (nth: number, input = 'fix the'): void => {
        let asks = 0
        ;(window as any).termpolis.terminalShellAlone = vi.fn(async () => {
          if (++asks === nth) H.dataCbs[H.dataCbs.length - 1]?.(input)
          return { success: true, data: false }
        })
      }

      it('is not pasted over', async () => {
        useTimers()
        claudeAgentPane(false)
        userTypesDuring(1)
        render(<TerminalPane {...defaultProps} />)

        emitPty('Compacting conversation… (esc to interrupt)\n')
        await settle(10_000)

        expect(mockMemoryBuildPrimer).toHaveBeenCalledTimes(1) // the re-prime ran…
        expect(mockWriteToTerminal.mock.calls.map((c) => String(c[1]))).toEqual(['fix the']) // …and typed nothing of its own
      })

      it('is not submitted with the pointer', async () => {
        useTimers()
        claudeAgentPane(false)
        userTypesDuring(2)
        render(<TerminalPane {...defaultProps} />)

        emitPty('Compacting conversation… (esc to interrupt)\n')
        await settle(10_000)

        const sent = mockWriteToTerminal.mock.calls.map((c) => String(c[1]))
        expect(sent).toHaveLength(2)
        expect(sent[0]).toContain('memory_primer') // the paste went in…
        expect(sent[1]).toBe('fix the') // …then only the user's keystrokes: the pointer's Enter was held back
      })

      // A PASTE is not keystrokes: xterm hands onData one chunk wrapped in the bracketed-paste
      // markers (the agent asked for them), which the pane's keystroke record skips. It is a draft
      // all the same, and the pointer's Enter would send it along.
      describe('as a paste', () => {
        it('is not pasted over', async () => {
          useTimers()
          claudeAgentPane(false)
          userTypesDuring(1, PASTED)
          render(<TerminalPane {...defaultProps} />)

          emitPty('Compacting conversation… (esc to interrupt)\n')
          await settle(10_000)

          expect(mockMemoryBuildPrimer).toHaveBeenCalledTimes(1) // the re-prime ran…
          expect(mockWriteToTerminal.mock.calls.map((c) => String(c[1]))).toEqual([PASTED]) // …and typed nothing of its own
        })

        it('is not submitted with the pointer', async () => {
          useTimers()
          claudeAgentPane(false)
          userTypesDuring(2, PASTED)
          render(<TerminalPane {...defaultProps} />)

          emitPty('Compacting conversation… (esc to interrupt)\n')
          await settle(10_000)

          const sent = mockWriteToTerminal.mock.calls.map((c) => String(c[1]))
          expect(sent).toHaveLength(2)
          expect(sent[0]).toContain('memory_primer') // the pointer went in…
          expect(sent[1]).toBe(PASTED) // …then only the user's paste: the pointer's Enter was held back
        })

        it('does not hold the re-prime back once the paste has been sent with an Enter', async () => {
          useTimers()
          claudeAgentPane(false)
          render(<TerminalPane {...defaultProps} />)
          typeIntoPty(PASTED)
          typeIntoPty('\r') // the person sends it: the line is empty again

          emitPty('Compacting conversation… (esc to interrupt)\n')
          await settle(10_000)

          const sent = mockWriteToTerminal.mock.calls.map((c) => String(c[1]))
          expect(sent).toHaveLength(4)
          expect(sent.slice(0, 2)).toEqual([PASTED, '\r'])
          expect(sent[2]).toContain('memory_primer')
          expect(sent[3]).toBe('\r')
        })

        it('does not re-prime over a paste that has not been sent', async () => {
          useTimers()
          claudeAgentPane(false)
          render(<TerminalPane {...defaultProps} />)
          typeIntoPty(PASTED) // no Enter: it sits on the agent's input line

          emitPty('Compacting conversation… (esc to interrupt)\n')
          await settle(10_000)

          expect(mockWriteToTerminal.mock.calls.map((c) => String(c[1]))).toEqual([PASTED])
        })
      })
    })

    it('ordinary output never arms the re-primer', async () => {
      useTimers()
      claudeAgentPane(false)
      render(<TerminalPane {...defaultProps} />)

      emitPty('Running tests… 42 passed\n')
      await settle(10_000)

      expect(mockWriteToTerminal).not.toHaveBeenCalled()
      expect(mockMemoryBuildPrimer).not.toHaveBeenCalled()
    })

    it('a compaction in a PLAIN shell (no agent) is ignored', async () => {
      useTimers()
      setAgent(null) // no agent detected → the reprimer's hasAgent gate is closed
      setStore({ terminals: [{ id: 'term-1', isSwarm: false }] })
      render(<TerminalPane {...defaultProps} />)

      emitPty('grep -n "compacting conversation" log.txt\n')
      await settle(10_000)

      expect(mockWriteToTerminal).not.toHaveBeenCalled()
    })
  })

  // =========================================================================
  // 20. LAUNCH primer gate — the COMPONENT's wiring into useAutoPrimer's PrimerGate.
  //     Reported 2026-09-03: opening a plain PowerShell terminal and typing `claude`
  //     produced, at the prompt, one un-runnable line —
  //       PS C:\Users\DavidEngelhart> claudeTermpolis memory: call the termpolis MCP tool …
  //     PSReadLine repaints the whole input line on every keystroke, so the echoed word
  //     reached the output scraper; detectAgent matched /claude/i and the pointer was
  //     pasted at the cursor 1.5s later, on top of a command that was never submitted.
  //     The pane must gate on a SUBMITTED launch command and an EMPTY input line.
  // =========================================================================
  // =========================================================================
  // 12b. OSC shell integration → store cwd (the mechanism that follows a `cd`)
  // =========================================================================
  describe('OSC cwd reporting', () => {
    /** The callback TerminalPane registered for an OSC identifier. */
    const oscHandler = (ident: number): ((payload: string) => boolean) => {
      const calls = H.term.parser.registerOscHandler.mock.calls as Array<[number, (p: string) => boolean]>
      const hit = [...calls].reverse().find((c) => c[0] === ident)
      if (!hit) throw new Error(`no OSC ${ident} handler was registered`)
      return hit[1]
    }

    it('OSC 7 publishes the reported directory and swallows the payload', () => {
      // Pinned per platform: C:/repo/app is a native path on Windows and not a path at
      // all elsewhere, where it falls back to the shell's own text.
      const expected = process.platform === 'win32' ? 'C:\\repo\\app' : '/C:/repo/app'
      render(<TerminalPane {...defaultProps} />)

      expect(oscHandler(7)('file:///C:/repo/app')).toBe(true)

      expect(H.updateTerminal).toHaveBeenCalledWith('term-1', { cwd: expected })
    })

    it('OSC 7 falls back to the raw path when the platform cannot open it', () => {
      // WSL inside a Windows build. decodeOsc7 answers null, but the shell really is
      // there — dropping it would strand the mark on the directory just left.
      render(<TerminalPane {...defaultProps} />)

      expect(oscHandler(7)('file://wsl/home/dev/repo')).toBe(true)

      expect(H.updateTerminal).toHaveBeenCalledWith('term-1', { cwd: '/home/dev/repo' })
    })

    it('OSC 7 ignores a payload that is not a file URI', () => {
      render(<TerminalPane {...defaultProps} />)
      H.updateTerminal.mockClear()

      expect(oscHandler(7)('https://example.com/x')).toBe(true)

      expect(H.updateTerminal).not.toHaveBeenCalled()
    })

    it('OSC 9 claims the "9;<path>" directory form', () => {
      const expected = process.platform === 'win32' ? 'C:\\repo\\app' : 'C:/repo/app'
      render(<TerminalPane {...defaultProps} />)

      expect(oscHandler(9)('9;C:/repo/app')).toBe(true)

      expect(H.updateTerminal).toHaveBeenCalledWith('term-1', { cwd: expected })
    })

    it('OSC 9 hands the progress and notification forms back to xterm', () => {
      // Returning true here would eat ConEmu progress reports and desktop
      // notifications, which share OSC 9 with the directory form.
      render(<TerminalPane {...defaultProps} />)
      H.updateTerminal.mockClear()

      expect(oscHandler(9)('4;50')).toBe(false)
      expect(oscHandler(9)('Build finished')).toBe(false)

      expect(H.updateTerminal).not.toHaveBeenCalled()
    })

    it('OSC 7377 from a terminal that is not the active one takes no screen: a notice offers the open', async () => {
      H.state.current = { ...H.state.current, activeTerminalId: 'term-2', terminals: [{ id: 'term-1', isSwarm: false, cwd: 'C:/repo' }] }
      ;(window as any).termpolis.worldTerminalOpen = vi.fn(async () => ({ success: true, data: 'C:/repo/app' }))
      const opened = vi.fn()
      const noticed = vi.fn()
      window.addEventListener('termpolis:openWorld', opened)
      window.addEventListener('termpolis:lumopolisNotice', noticed)
      try {
        render(<TerminalPane {...defaultProps} />)
        expect(oscHandler(7377)('lumopolis;n;app')).toBe(true)
        await waitFor(() => expect(noticed).toHaveBeenCalledTimes(1))
        expect((noticed.mock.calls[0][0] as CustomEvent).detail).toEqual({ message: 'Another terminal asked to map app in Lumopolis.', folder: 'C:/repo/app' })
        expect(opened).not.toHaveBeenCalled()
      } finally {
        window.removeEventListener('termpolis:openWorld', opened)
        window.removeEventListener('termpolis:lumopolisNotice', noticed)
        delete (window as any).termpolis.worldTerminalOpen
      }
    })

    it('OSC 7377 (the lumopolis command) is always swallowed, asks main with the terminal and its folder, and opens what main answers', async () => {
      H.state.current = { ...H.state.current, activeTerminalId: 'term-1', terminals: [{ id: 'term-1', isSwarm: false, cwd: 'C:/repo' }] }
      const worldTerminalOpen = vi.fn(async () => ({ success: true, data: 'C:/repo/app' }))
      ;(window as any).termpolis.worldTerminalOpen = worldTerminalOpen
      const opened = vi.fn()
      window.addEventListener('termpolis:openWorld', opened)
      try {
        render(<TerminalPane {...defaultProps} />)
        expect(oscHandler(7377)('lumopolis;n;app')).toBe(true)
        expect(worldTerminalOpen).toHaveBeenCalledWith({ terminalId: 'term-1', payload: 'lumopolis;n;app', cwd: 'C:/repo' })
        await waitFor(() => expect(opened).toHaveBeenCalledTimes(1))
        expect((opened.mock.calls[0][0] as CustomEvent).detail).toEqual({ folder: 'C:/repo/app' })
      } finally {
        window.removeEventListener('termpolis:openWorld', opened)
        delete (window as any).termpolis.worldTerminalOpen
      }
    })

    it('OSC 7377 opens nothing once the pane is gone', async () => {
      let answer: (v: unknown) => void = () => undefined
      ;(window as any).termpolis.worldTerminalOpen = vi.fn(() => new Promise((r) => { answer = r }))
      const opened = vi.fn()
      window.addEventListener('termpolis:openWorld', opened)
      try {
        const { unmount } = render(<TerminalPane {...defaultProps} />)
        expect(oscHandler(7377)('lumopolis;n;C:/x')).toBe(true)
        unmount()
        answer({ success: true, data: 'C:/x' })
        await new Promise((r) => setTimeout(r, 0))
        expect(opened).not.toHaveBeenCalled()
      } finally {
        window.removeEventListener('termpolis:openWorld', opened)
        delete (window as any).termpolis.worldTerminalOpen
      }
    })

    it('does NOT write to the store when the reported cwd is the current one', () => {
      // Same perf guard as the prompt path: a shell re-reports its directory on every
      // prompt, and each write replaces the whole terminals array.
      setStore({ terminals: [{ id: 'term-1', isSwarm: false, cwd: '/home/dev/repo' }] })
      render(<TerminalPane {...defaultProps} />)
      H.updateTerminal.mockClear()

      expect(oscHandler(7)('file:///home/dev/repo')).toBe(true)

      expect(H.updateTerminal).not.toHaveBeenCalled()
    })
  })

  describe('launch primer gate wiring', () => {
    const settle = async (ms: number): Promise<void> => {
      await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
      await act(async () => {
        for (let i = 0; i < 8; i++) await Promise.resolve()
      })
    }
    const primerWrites = (): unknown[][] =>
      mockWriteToTerminal.mock.calls.filter((c: unknown[]) => String(c[1]).includes('memory_primer'))

    beforeEach(() => {
      localStorage.setItem('termpolis.memory.autoPrimerOnLaunch', '1')
      setAgent(CLAUDE)                                        // scraper matched the echoed word
      setStore({ terminals: [{ id: 'term-1', isSwarm: false }] }) // plain shell: no agentCommand
    })

    it('does not paste onto a launch command the user has typed but not submitted', async () => {
      useTimers()
      render(<TerminalPane {...defaultProps} />)
      for (const ch of 'claude') typeIntoPty(ch) // no Enter — the draft is still theirs
      await settle(30_000)

      expect(primerWrites()).toHaveLength(0)
      expect(mockMemoryBuildPrimer).not.toHaveBeenCalled()
    })

    it('pastes once the launch command is actually submitted and the line is idle', async () => {
      useTimers()
      render(<TerminalPane {...defaultProps} />)
      for (const ch of 'claude') typeIntoPty(ch)
      await settle(5_000)
      expect(primerWrites()).toHaveLength(0)

      typeIntoPty('\r') // Enter → lastCommandRef = 'claude', draft cleared
      await settle(10_000)

      const writes = primerWrites()
      expect(writes).toHaveLength(1)
      expect(String(writes[0][1]).startsWith('\x1b[200~')).toBe(true)
      expect(String(writes[0][1])).not.toContain('\r') // the Enter is a separate write, after a pause
    })

    it('never pastes when the name only appeared in output (a filename, a grep hit, an MOTD)', async () => {
      useTimers()
      render(<TerminalPane {...defaultProps} />)
      for (const ch of 'cat claude-notes.md') typeIntoPty(ch)
      typeIntoPty('\r')
      await settle(30_000)

      expect(primerWrites()).toHaveLength(0)
    })

    it('still primes a Termpolis-launched agent, which needs no typing at all', async () => {
      useTimers()
      setStore({ terminals: [{ id: 'term-1', isSwarm: false, agentCommand: 'codex' }] })
      render(<TerminalPane {...defaultProps} />)
      await settle(10_000)

      expect(primerWrites()).toHaveLength(1)
    })

    // The OS question before each write takes a second or two on Windows, and the person types
    // into a fresh agent meanwhile; what they put on the line, typed or pasted, is looked at last.
    describe('a draft that starts while the OS is still answering', () => {
      /** An OS that answers "an agent runs" and, on its nth answer, has the user put `input` into the pane. */
      const userInputDuring = (nth: number, input: string): void => {
        let asks = 0
        ;(window as any).termpolis.terminalShellAlone = vi.fn(async () => {
          if (++asks === nth) H.dataCbs[H.dataCbs.length - 1]?.(input)
          return { success: true, data: false }
        })
      }
      const written = (): string[] => mockWriteToTerminal.mock.calls.map((c) => String(c[1]))

      beforeEach(() => {
        setStore({ terminals: [{ id: 'term-1', isSwarm: false, agentCommand: 'codex' }] })
      })

      it.each([
        ['typed', 'fix the'],
        ['pasted', PASTED],
      ])('is not pasted over when it is %s before the first write', async (_how, input) => {
        useTimers()
        userInputDuring(1, input)
        render(<TerminalPane {...defaultProps} />)
        await settle(10_000)

        expect(mockMemoryBuildPrimer).toHaveBeenCalledTimes(1) // the prime ran…
        expect(written()).toEqual([input]) // …and typed nothing of its own
        expect(H.setMemoryNotice).not.toHaveBeenCalled() // and announced no recall
      })

      it.each([
        ['typed', 'fix the'],
        ['pasted', PASTED],
      ])('is not submitted with the pointer when it is %s before the Enter', async (_how, input) => {
        useTimers()
        userInputDuring(2, input)
        render(<TerminalPane {...defaultProps} />)
        await settle(10_000)

        const sent = written()
        expect(sent).toHaveLength(2)
        expect(sent[0]).toContain('memory_primer') // the pointer went in…
        expect(sent[1]).toBe(input) // …then only the person's own input: the pointer's Enter was held back
        expect(H.setMemoryNotice).not.toHaveBeenCalled()
      })
    })

    // A paste is not keystrokes (xterm hands onData one chunk in bracketed-paste markers), and it
    // is a draft all the same: the pointer waits until the line is sent or cleared.
    describe('a paste on the input line', () => {
      /** The person pastes their first prompt before the agent has shown on screen; the prime starts after. */
      const pasteThenDetect = (): void => {
        setStore({ terminals: [{ id: 'term-1', isSwarm: false, agentCommand: 'codex' }] })
        setAgent(null)
        const view = render(<TerminalPane {...defaultProps} />)
        typeIntoPty(PASTED)
        setAgent(CLAUDE)
        // The pane is memoised: a new prop is what makes it read the agent that was just detected.
        view.rerender(<TerminalPane {...defaultProps} terminalName="Terminal 1 (codex)" />)
      }

      it('holds the pointer back until it is sent with an Enter', async () => {
        useTimers()
        pasteThenDetect()
        await settle(20_000)
        expect(primerWrites()).toHaveLength(0) // nothing is typed over it
        expect(mockMemoryBuildPrimer).not.toHaveBeenCalled()

        typeIntoPty('\r')
        await settle(10_000)
        expect(primerWrites()).toHaveLength(1)
        expect(mockWriteToTerminal.mock.calls[mockWriteToTerminal.mock.calls.length - 1]).toEqual(['term-1', '\r'])
      })

      it('is forgotten when the terminal is cleared, as typed text is', async () => {
        useTimers()
        pasteThenDetect()
        await settle(5_000)
        expect(primerWrites()).toHaveLength(0)

        await act(async () => { window.dispatchEvent(new CustomEvent('termpolis:clear-terminal', { detail: 'term-1' })) })
        await settle(10_000)
        expect(H.term.reset).toHaveBeenCalled() // the clear ran…
        expect(primerWrites()).toHaveLength(1) // …and the line counts as empty again
      })

      it('is given up on for a prime that finds it only after its boot delay, as typed text is', async () => {
        useTimers()
        setStore({ terminals: [{ id: 'term-1', isSwarm: false, agentCommand: 'codex' }] })
        render(<TerminalPane {...defaultProps} />)
        await settle(500) // the prime is in its boot delay…
        typeIntoPty(PASTED) // …when the person pastes
        await settle(10_000)

        expect(primerWrites()).toHaveLength(0)
        expect(mockMemoryBuildPrimer).not.toHaveBeenCalled()
      })
    })
  })
})
