import React from 'react'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import type { SoMenu } from '../../src/renderer/src/lib/secondOpinion'

// The echo nudge's wiring inside TerminalPane (MACTYPE). src/renderer/src/lib/echoNudge.ts has its own unit tests
// (tests/renderer/echoNudge.test.ts, with the real xterm); this file pins where the pane calls it: one nudge per
// mount, on this pane's xterm; keyDown only from the key handler's last line (a key handed to xterm as typing), never
// from a paste chord, a relaunch hold, a find chord or a keyup; data for what xterm sends, before it is forwarded;
// beforeWrite for live output just before xterm gets it, with xterm's own arguments unchanged; and never for a
// history replay. The nudge is a recording fake here. The harness is TerminalPaneEchoTrace.test.tsx's.

// vi.hoisted runs before the vi.mock factories below, so the fakes they hand out are
// the same objects these tests assert against.
const mocks = vi.hoisted(() => {
  const mockBufferLines = ['line0', 'line1', 'line2', 'line3', 'line4']

  const mockTerminal = {
    open: vi.fn(),
    focus: vi.fn(),
    write: vi.fn(),
    paste: vi.fn(),
    dispose: vi.fn(),
    onData: vi.fn(),
    attachCustomKeyEventHandler: vi.fn(),
    attachCustomWheelEventHandler: vi.fn(),
    getSelection: vi.fn(() => ''),
    hasSelection: vi.fn(() => false),
    onSelectionChange: vi.fn(() => ({ dispose: vi.fn() })),
    onResize: vi.fn(() => ({ dispose: vi.fn() })),
    clearSelection: vi.fn(),
    selectAll: vi.fn(),
    select: vi.fn(),
    loadAddon: vi.fn(),
    parser: { registerCsiHandler: vi.fn(), registerOscHandler: vi.fn(), registerDcsHandler: vi.fn() },
    unicode: { activeVersion: '11', register: vi.fn() },
    options: {} as Record<string, any>,
    cols: 80,
    rows: 24,
    buffer: {
      active: {
        type: 'normal',
        length: mockBufferLines.length,
        viewportY: 0,
        cursorX: 0,
        cursorY: 0,
        baseY: 0,
        getLine: vi.fn((i: number) => {
          if (i < mockBufferLines.length) return { translateToString: vi.fn(() => mockBufferLines[i]) }
          return null
        }),
      },
    },
  }

  return {
    mockTerminal,
    mockBufferLines,
    // Counts WebglAddon constructions so the hardware-GL gate is observable.
    mockWebglCtor: vi.fn(),
    // The echo trace, as a recording fake: what TerminalPane asks of it is what these tests assert.
    mockEchoAttach: vi.fn(),
    // The echo nudge, as a recording fake.
    mockNudgeCreate: vi.fn(),
    mockNudge: { keyDown: vi.fn(), data: vi.fn(), beforeWrite: vi.fn(), calls: 0, missing: 0, failed: 0 },
    mockEchoPane: {
      write: vi.fn(),
      tap: vi.fn((fn: (data: string) => void) => fn),
      received: vi.fn(),
      resize: vi.fn(),
      detach: vi.fn(),
    },
    // buildCopySnapshot() walks the buffer through the formatters; counting one of
    // them is how "did the snapshot get rebuilt?" becomes observable from outside.
    mockFormatCodeBlock: vi.fn((term: any) => '```text\n' + ((term?.getSelection?.() ?? '') as string) + '\n```'),
    mockBuildSecondOpinionMenu: vi.fn(),
    realBuildSecondOpinionMenu: null as unknown as (
      installed: Record<string, boolean> | null | undefined,
      claudeModels: Array<{ alias: string; label: string }>,
    ) => SoMenu,
    mockGetState: vi.fn(),
    mockAddTerminal: vi.fn(),
    mockRemoveTerminal: vi.fn(),
    mockFocusActiveTerminal: vi.fn(),
    mockSetShowSettings: vi.fn(),
    mockCompletionDismiss: vi.fn(),
    mockTriggerCompletions: vi.fn(),
    mockHandleDropdownKeyIntercept: vi.fn(() => false),
    mockProcessAgentDetection: vi.fn(),
    mockStartRecording: vi.fn(),
    mockStopRecording: vi.fn(),
    mockAppendRecordingEntry: vi.fn(),
  }
})

// --- Callbacks the mock Terminal / preload hand back to us ---
let mockOnTerminalDataCb: ((id: string, data: string) => void) | null = null
let resizeObserverCb: (() => void) | null = null
const frames: Array<() => void> = []
let mockSelectionChangeCb: (() => void) | null = null
// The badge the pane shows is `agentFromCommand(agentCommand) ?? detectedAgent`; driving
// the hook lets a terminal look like Claude Code WITHOUT Termpolis having launched it.
let detectedAgentValue: { name: string; icon: string; color: string } | null = null

// --- The echo trace ---
vi.mock('../../src/renderer/src/lib/echoTrace', () => ({
  echoTraceAttach: (...args: unknown[]) => { mocks.mockEchoAttach(...args); return mocks.mockEchoPane },
}))

// --- The echo nudge ---
vi.mock('../../src/renderer/src/lib/echoNudge', () => ({
  createEchoNudge: (...args: unknown[]) => { mocks.mockNudgeCreate(...args); return mocks.mockNudge },
}))

// --- Mock xterm.js and addons ---
vi.mock('@xterm/xterm', () => ({
  Terminal: function () { return mocks.mockTerminal },
}))
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: function () { this.fit = vi.fn(); this.dispose = vi.fn() },
}))
vi.mock('@xterm/addon-webgl', () => ({
  WebglAddon: function () { mocks.mockWebglCtor(); this.dispose = vi.fn(); this.onContextLoss = vi.fn() },
}))
vi.mock('@xterm/addon-unicode11', () => ({
  Unicode11Addon: function () { this.dispose = vi.fn() },
}))
vi.mock('@xterm/addon-web-links', () => ({
  WebLinksAddon: function () { this.dispose = vi.fn() },
}))
vi.mock('@xterm/addon-search', () => ({
  SearchAddon: function () {
    this.dispose = vi.fn()
    this.findNext = vi.fn()
    this.findPrevious = vi.fn()
    this.clearDecorations = vi.fn()
    this.onDidChangeResults = () => ({ dispose: vi.fn() })
  },
}))
vi.mock('@xterm/xterm/css/xterm.css', () => ({}))

vi.mock('uuid', () => ({ v4: vi.fn(() => 'mock-uuid-1234') }))

vi.mock('../../src/renderer/src/themes/terminalThemes', () => ({
  getTheme: vi.fn(() => ({ background: '#1e1e1e', foreground: '#d4d4d4' })),
}))

vi.mock('../../src/renderer/src/store/terminalStore', () => {
  const fn = vi.fn((selector?: any) => {
    const state = mocks.mockGetState()
    return selector ? selector(state) : state
  })
  Object.assign(fn, { getState: mocks.mockGetState })
  return { useTerminalStore: fn }
})

// Only the menu BUILDER is swappable — parseSecondOpinion stays real so the value the
// pane parses is parsed by production code.
vi.mock('../../src/renderer/src/lib/secondOpinion', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/src/lib/secondOpinion')>()
  mocks.realBuildSecondOpinionMenu = actual.buildSecondOpinionMenu
  return { ...actual, buildSecondOpinionMenu: mocks.mockBuildSecondOpinionMenu }
})

vi.mock('../../src/renderer/src/corrections/correctionEngine', () => ({
  getSuggestion: vi.fn(() => Promise.resolve(null)),
}))

vi.mock('../../src/renderer/src/lib/exportTerminal', () => {
  const sel = (term: any): string => (term?.getSelection?.() ?? '') as string
  return {
    stripAnsi: vi.fn((s: string) => s),
    generateFilename: vi.fn(() => 'terminal-export.txt'),
    formatAsCodeBlock: vi.fn((s: string) => '```text\n' + s + '\n```'),
    formatAsCodeBlockHtml: vi.fn((s: string) => '<pre><code>' + s + '</code></pre>'),
    formatAsPlainText: vi.fn((s: string) => s),
    extractSelectionWithLogicalNewlines: vi.fn((term: any) => sel(term)),
    formatAsCodeBlockFromTerm: mocks.mockFormatCodeBlock,
    formatAsCodeBlockHtmlFromTerm: vi.fn((term: any) => '<pre><code>' + sel(term) + '</code></pre>'),
    formatAsPlainTextFromTerm: vi.fn((term: any) => sel(term)),
    formatAsMessageHtmlFromTerm: vi.fn((term: any) => '<span style="font-family:monospace">' + sel(term) + '</span>'),
    formatAsMessagePlainTextFromTerm: vi.fn((term: any) => sel(term)),
    writeCodeBlockToClipboard: vi.fn(() => Promise.resolve()),
    writeCodeBlockToClipboardFromTerm: vi.fn(() => Promise.resolve()),
  }
})

// The REAL output throttle (the other TerminalPane files swap in an identity one): the throttle probe
// reads its pending(), and its ordering is part of what is pinned here.
vi.mock('../../src/renderer/src/lib/promptParser', () => ({
  parsePromptFromOutput: vi.fn(() => ({ cwd: null, gitBranch: undefined })),
}))
vi.mock('../../src/renderer/src/lib/outputPatterns', () => ({
  DIFF_PATTERN: /^diff --git /m,
  ERROR_PATTERN: /command not found|not recognized/i,
  COMPACTION_PATTERN: /compacting conversation/i,
}))

vi.mock('../../src/renderer/src/hooks/useAgentDetection', () => ({
  useAgentDetection: vi.fn(() => ({
    detectedAgent: detectedAgentValue,
    processAgentDetection: mocks.mockProcessAgentDetection,
    agentDetectedRef: { current: false },
  })),
}))
vi.mock('../../src/renderer/src/hooks/useSessionRecording', () => ({
  useSessionRecording: vi.fn(() => ({
    isRecording: false,
    startRecording: mocks.mockStartRecording,
    stopRecording: mocks.mockStopRecording,
    appendRecordingEntry: mocks.mockAppendRecordingEntry,
    isRecordingRef: { current: false },
  })),
}))
vi.mock('../../src/renderer/src/lib/voice/voiceEngines', () => ({
  createVoiceEngine: () => ({ transcribe: vi.fn(), warm: vi.fn(async () => {}), dispose: vi.fn() }),
}))

// --- Child components ---
vi.mock('../../src/renderer/src/components/CommandFix/CommandFixBanner', () => ({
  CommandFixBanner: () => <div data-testid="command-fix-banner" />,
}))
vi.mock('../../src/renderer/src/components/StatusBar/TerminalStatusBar', () => ({
  TerminalStatusBar: () => <div data-testid="terminal-status-bar" />,
}))
vi.mock('../../src/renderer/src/components/DiffViewer/DiffViewer', () => ({
  DiffViewer: () => <div data-testid="diff-viewer" />,
}))
vi.mock('../../src/renderer/src/components/PinnedOutput/PinnedOutput', () => ({
  PinnedOutput: ({ pins }: any) => (
    <div data-testid="pinned-output">
      {pins.map((p: any) => (<div key={p.id} data-testid={`pin-${p.id}`}>{p.text}</div>))}
    </div>
  ),
}))

// --- window.termpolis ---
const mockWriteToTerminal = vi.fn()
const mockReadTerminalBuffer = vi.fn(() => Promise.resolve({ success: true, data: { output: '' } }))
const mockOnTerminalData = vi.fn((cb: (id: string, data: string) => void) => {
  mockOnTerminalDataCb = cb
  return vi.fn()
})
const mockClipboardWriteText = vi.fn(() => Promise.resolve({ success: true }))
const mockSecondOpinion = vi.fn(() => Promise.resolve({ success: true, data: { feedback: 'looks fine' } }))
const mockDetectAgents = vi.fn(async () => ({ success: true, data: { claude: true, codex: true, agy: true } }))

beforeAll(() => {
  ;(window as any).termpolis = {
    writeToTerminal: mockWriteToTerminal,
    readTerminalBuffer: mockReadTerminalBuffer,
    onTerminalData: mockOnTerminalData,
    appendHistory: vi.fn(),
    exportTerminal: vi.fn(),
    resizeTerminal: vi.fn(),
    createTerminal: vi.fn(() => Promise.resolve()),
    killTerminal: vi.fn(),
    clipboardWriteText: mockClipboardWriteText,
    clipboardReadText: vi.fn(() => Promise.resolve({ success: true, data: 'pasted-text' })),
    clipboardWriteRich: vi.fn(() => Promise.resolve({ success: true })),
    listAISessions: vi.fn().mockResolvedValue({ success: true, data: [] }),
    groqGetKeyStatus: vi.fn(async () => ({ success: true, data: { connected: true, hint: 'gsk_test' } })),
    detectAgents: mockDetectAgents,
    secondOpinion: mockSecondOpinion,
    platformInfo: { platform: 'win32', windowsPty: { backend: 'conpty', buildNumber: 22631 } },
  }

  vi.stubGlobal('ResizeObserver', class {
    constructor(cb: () => void) { resizeObserverCb = cb }
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  })
  // Frames are queued, not run: a burst then stays in the output throttle until a test flushes it.
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => { frames.push(cb); return frames.length })
  vi.stubGlobal('cancelAnimationFrame', () => undefined)
})

// Import after every mock is registered.
import { TerminalPane } from '../../src/renderer/src/components/TerminalPane/TerminalPane'
import { DEFAULT_KEYBINDINGS } from '../../src/renderer/src/lib/keybindings'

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

const CLAUDE_BADGE = { name: 'Claude Code', icon: 'fa-solid fa-robot', color: '#D97706' }
// Alt+Shift+left-click — the click-to-anchor chord.
const ANCHOR_CHORD = { button: 0, altKey: true, shiftKey: true, ctrlKey: false, metaKey: false }

const paneOf = (container: HTMLElement): HTMLElement => container.querySelector('.flex-1.relative') as HTMLElement

// Mount and let the pane's async agent detection settle inside act(), so no state
// update lands after the assertions.
const renderPane = async (): Promise<ReturnType<typeof render>> => {
  let result!: ReturnType<typeof render>
  await act(async () => { result = render(<TerminalPane {...defaultProps} />) })
  return result
}

// A fake xterm screen with real geometry: 800px / 80 cols = 10px per col, 480px / 24 rows = 20px per row.
const mountScreen = (container: HTMLElement, rect?: Partial<DOMRect>): HTMLElement => {
  const screenEl = document.createElement('div')
  screenEl.className = 'xterm-screen'
  if (rect) {
    screenEl.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 800, height: 480, right: 800, bottom: 480, x: 0, y: 0, toJSON: () => ({}), ...rect }) as DOMRect
  }
  paneOf(container).appendChild(screenEl)
  return screenEl
}


const onDataCb = (): ((data: string) => void) => mocks.mockTerminal.onData.mock.calls[mocks.mockTerminal.onData.mock.calls.length - 1][0]
/** The key handler the pane gave xterm. */
const keyHandler = (): ((e: KeyboardEvent) => boolean) =>
  mocks.mockTerminal.attachCustomKeyEventHandler.mock.calls[mocks.mockTerminal.attachCustomKeyEventHandler.mock.calls.length - 1][0]

/** The call order of the write of `data` to xterm. */
const writeOrder = (data: string): number => {
  const i = mocks.mockTerminal.write.mock.calls.findIndex((c: unknown[]) => c[0] === data)
  expect(i, `xterm got ${JSON.stringify(data)}`).toBeGreaterThanOrEqual(0)
  return mocks.mockTerminal.write.mock.invocationCallOrder[i]
}

const baseState = () => ({
  terminals: [{ id: 'term-1', isSwarm: false }],
  addTerminal: mocks.mockAddTerminal,
  removeTerminal: mocks.mockRemoveTerminal,
  focusActiveTerminal: mocks.mockFocusActiveTerminal,
  setShowSettings: mocks.mockSetShowSettings,
  focusNonce: 0,
  allowAppMouseControl: false,
  voiceSettings: { enabled: false },
  keybindings: { ...DEFAULT_KEYBINDINGS },
  customKeybindings: [],
})

describe('TerminalPane: echo nudge wiring', () => {
  beforeEach(() => {
    // The output-throttle path (mock xterm's write never calls back); the scheduler path has its own test below.
    window.localStorage.setItem('termpolis.writeScheduler', '0')
    vi.clearAllMocks()
    mockOnTerminalDataCb = null
    mockSelectionChangeCb = null
    detectedAgentValue = null
    resizeObserverCb = null
    frames.length = 0
    mocks.mockEchoPane.tap.mockImplementation((fn: (data: string) => void) => fn)

    mocks.mockTerminal.onData.mockImplementation(() => ({ dispose: vi.fn() }))
    mocks.mockTerminal.attachCustomKeyEventHandler.mockImplementation(() => ({ dispose: vi.fn() }))
    mocks.mockTerminal.onSelectionChange.mockImplementation((cb: () => void) => {
      mockSelectionChangeCb = cb
      return { dispose: vi.fn() }
    })
    mocks.mockTerminal.getSelection.mockReturnValue('')
    mocks.mockTerminal.hasSelection.mockReturnValue(false)
    mocks.mockGetState.mockImplementation(baseState)
    mocks.mockBuildSecondOpinionMenu.mockImplementation(mocks.realBuildSecondOpinionMenu)
    mockOnTerminalData.mockImplementation((cb: (id: string, data: string) => void) => {
      mockOnTerminalDataCb = cb
      return vi.fn()
    })
    mockReadTerminalBuffer.mockResolvedValue({ success: true, data: { output: '' } })
    mockSecondOpinion.mockResolvedValue({ success: true, data: { feedback: 'looks fine' } })
    mockDetectAgents.mockResolvedValue({ success: true, data: { claude: true, codex: true, agy: true } })
  })

  afterEach(() => {
    window.localStorage.removeItem('termpolis.writeScheduler')
  })

  it('makes one nudge per mount, on this pane\'s xterm', async () => {
    await renderPane()
    expect(mocks.mockNudgeCreate).toHaveBeenCalledTimes(1)
    expect(mocks.mockNudgeCreate.mock.calls[0][0]).toBe(mocks.mockTerminal)
    expect(mocks.mockNudgeCreate.mock.calls[0]).toHaveLength(1) // the defaults: real clock, isTrusted, the switch
  })

  it('a plain key handed to xterm earns its credit: keyDown gets the event, and xterm still gets the key', async () => {
    await renderPane()
    const e = new KeyboardEvent('keydown', { key: 'a' })
    expect(keyHandler()(e)).toBe(true)
    expect(mocks.mockNudge.keyDown).toHaveBeenCalledTimes(1)
    expect(mocks.mockNudge.keyDown).toHaveBeenCalledWith(e)
  })

  it('NEGATIVE CONTROL: a keyup goes to xterm but earns nothing', async () => {
    await renderPane()
    expect(keyHandler()(new KeyboardEvent('keyup', { key: 'a' }))).toBe(true)
    expect(mocks.mockNudge.keyDown).not.toHaveBeenCalled()
  })

  it.each([
    ['the paste chord (Ctrl+Shift+V)', { key: 'V', ctrlKey: true, shiftKey: true }],
    ['Ctrl+V', { key: 'v', ctrlKey: true }],
    ['the find chord (Ctrl+Shift+F)', { key: 'F', ctrlKey: true, shiftKey: true }],
  ])('NEGATIVE CONTROL: %s is the app\'s, not typing: it earns nothing', async (_name, init) => {
    await renderPane()
    let r: boolean | undefined
    await act(async () => { r = keyHandler()(new KeyboardEvent('keydown', init)) })
    expect(r).toBe(false)
    expect(mocks.mockNudge.keyDown).not.toHaveBeenCalled()
  })

  it('NEGATIVE CONTROL: a key held back during a relaunch earns nothing', async () => {
    await renderPane()
    mocks.mockGetState.mockImplementation(() => ({ ...baseState(), relaunching: { 'term-1': 'model' } }))
    expect(keyHandler()(new KeyboardEvent('keydown', { key: 'a' }))).toBe(false)
    expect(mocks.mockNudge.keyDown).not.toHaveBeenCalled()
  })

  it('what xterm sends goes to the nudge first, then to the pty', async () => {
    await renderPane()
    onDataCb()('a')
    expect(mocks.mockNudge.data).toHaveBeenCalledWith('a')
    expect(mocks.mockEchoPane.write).toHaveBeenCalledWith('a')
    expect(mocks.mockNudge.data.mock.invocationCallOrder[0]).toBeLessThan(mocks.mockEchoPane.write.mock.invocationCallOrder[0])
  })

  it('live output: the nudge sees each chunk just before xterm does, and xterm gets the same arguments as before', async () => {
    await renderPane()
    await act(async () => { mockOnTerminalDataCb!('term-1', 'hello') })
    expect(mocks.mockNudge.beforeWrite).toHaveBeenCalledWith('hello')
    expect(mocks.mockNudge.beforeWrite.mock.invocationCallOrder[0]).toBeLessThan(writeOrder('hello'))
    expect(mocks.mockTerminal.write.mock.calls.find((c: unknown[]) => c[0] === 'hello')).toEqual(['hello']) // the throttle passes no callback
  })

  it('live output through the write scheduler (the default): the nudge sees it, and xterm still gets its ack callback', async () => {
    window.localStorage.removeItem('termpolis.writeScheduler')
    await renderPane()
    await act(async () => { mockOnTerminalDataCb!('term-1', 'hello') })
    await act(async () => { frames.splice(0).forEach((f) => f()) })
    await waitFor(() => expect(mocks.mockNudge.beforeWrite).toHaveBeenCalledWith('hello'))
    const call = mocks.mockTerminal.write.mock.calls.find((c: unknown[]) => c[0] === 'hello')
    expect(call).toEqual(['hello', expect.any(Function)])
    expect(mocks.mockNudge.beforeWrite.mock.invocationCallOrder[0]).toBeLessThan(writeOrder('hello'))
  })

  it('NEGATIVE CONTROL: the history a mount replays goes to xterm without the nudge', async () => {
    mockReadTerminalBuffer.mockResolvedValue({ success: true, data: { output: 'old output' } })
    await renderPane()
    await waitFor(() => expect(mocks.mockTerminal.write.mock.calls.some((c: unknown[]) => String(c[0]).includes('old output'))).toBe(true))
    expect(mocks.mockNudge.beforeWrite.mock.calls.some((c: unknown[]) => String(c[0]).includes('old output'))).toBe(false)
  })

  it('NEGATIVE CONTROL: live output that comes before the replay reply goes straight to xterm, without the nudge', async () => {
    mockReadTerminalBuffer.mockImplementation(() => new Promise(() => {})) // the replay reply never comes
    await renderPane()
    await act(async () => { mockOnTerminalDataCb!('term-1', 'early') })
    expect(mocks.mockTerminal.write).toHaveBeenCalledWith('early')
    expect(mocks.mockNudge.beforeWrite).not.toHaveBeenCalled()
  })
})
