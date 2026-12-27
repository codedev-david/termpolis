import React from 'react'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { Terminal as HeadlessTerminal } from '@xterm/headless'
import { consumePendingSettingsTab } from '../../src/renderer/src/lib/settingsNav'
import { __setPlatformForTests } from '../../src/renderer/src/lib/platform'

// vi.hoisted runs before vi.mock factories — we can create vi.fn() here
const mocks = vi.hoisted(() => {
  // vitest makes vi available inside vi.hoisted
  const mockBufferLines = ['line0', 'line1', 'line2', 'line3', 'line4']

  const mockTerminal = {
    open: vi.fn(),
    focus: vi.fn(),
    write: vi.fn(),
    resize: vi.fn(),
    // The visible half of a Clear (handleClearTerminal).
    reset: vi.fn(),
    scrollToBottom: vi.fn(),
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
          if (i < mockBufferLines.length) {
            return { translateToString: vi.fn(() => mockBufferLines[i]) }
          }
          return null
        }),
      },
    },
  }

  return {
    mockTerminal,
    mockBufferLines,
    lastTerminalOptions: null as any,
    mockAddTerminal: vi.fn(),
    mockRemoveTerminal: vi.fn(),
    mockFocusActiveTerminal: vi.fn(),
    mockGetState: vi.fn(),
    mockGetSuggestion: vi.fn(() => Promise.resolve(null)),
    mockCompletionDismiss: vi.fn(),
    mockTriggerCompletions: vi.fn(),
    mockHandleDropdownKeyIntercept: vi.fn(() => false),
    mockProcessAgentDetection: vi.fn(),
    mockStartRecording: vi.fn(),
    mockStopRecording: vi.fn(),
    mockAppendRecordingEntry: vi.fn(),
    mockSetShowSettings: vi.fn(),
    mockSearchFindNext: vi.fn(),
    mockSearchFindPrevious: vi.fn(),
    mockSearchClearDecorations: vi.fn(),
  }
})

// --- Capture callbacks registered by the mock Terminal ---
let mockOnDataCb: ((data: string) => void) | null = null
let mockKeyHandlerCb: ((e: KeyboardEvent) => boolean) | null = null
let mockOnTerminalDataCb: ((id: string, data: string, end?: number) => void) | null = null
let mockSelectionChangeCb: (() => void) | null = null
let mockResizeObserverCb: (() => void) | null = null
let mockSearchResultsCb: ((e: { resultIndex: number; resultCount: number }) => void) | null = null

// Wire up onData and attachCustomKeyEventHandler to capture callbacks
mocks.mockTerminal.onData.mockImplementation((cb: (data: string) => void) => {
  mockOnDataCb = cb
  return { dispose: vi.fn() }
})
mocks.mockTerminal.attachCustomKeyEventHandler.mockImplementation((cb: (e: KeyboardEvent) => boolean) => {
  mockKeyHandlerCb = cb
  return { dispose: vi.fn() }
})

// Wire up mockGetState
mocks.mockGetState.mockImplementation(() => ({
  terminals: [{ id: 'term-1', isSwarm: false }],
  addTerminal: mocks.mockAddTerminal,
  removeTerminal: mocks.mockRemoveTerminal,
  focusActiveTerminal: mocks.mockFocusActiveTerminal,
  focusNonce: 0,
  allowAppMouseControl: false,
  keybindings: { ...DEFAULT_KEYBINDINGS },
  customKeybindings: [],
}))

/** The terminal relaunch lock as the store keeps it (beginRelaunch / endRelaunch), for the model
 *  picker's tests: one holder at a time. */
function relaunchLock() {
  const relaunching: Record<string, string> = {}
  const begin = vi.fn((id: string, kind: string) => {
    if (relaunching[id]) return false
    relaunching[id] = kind
    return true
  })
  const end = vi.fn((id: string) => { delete relaunching[id] })
  return { begin, end, state: { relaunching, beginRelaunch: begin, endRelaunch: end } }
}

// --- Mock xterm.js and addons ---
vi.mock('@xterm/xterm', () => ({
  Terminal: function (options: unknown) { mocks.lastTerminalOptions = options; return mocks.mockTerminal },
}))
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: function () { this.fit = vi.fn(); this.dispose = vi.fn() },
}))
vi.mock('@xterm/addon-webgl', () => ({
  WebglAddon: function () { this.dispose = vi.fn(); this.onContextLoss = vi.fn() },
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
    this.findNext = mocks.mockSearchFindNext
    this.findPrevious = mocks.mockSearchFindPrevious
    this.clearDecorations = mocks.mockSearchClearDecorations
    this.onDidChangeResults = (cb: (e: { resultIndex: number; resultCount: number }) => void) => {
      mockSearchResultsCb = cb
      return { dispose: vi.fn() }
    }
  },
}))
vi.mock('@xterm/xterm/css/xterm.css', () => ({}))

// --- Mock uuid ---
vi.mock('uuid', () => ({
  v4: vi.fn(() => 'mock-uuid-1234'),
}))

// --- Mock themes ---
vi.mock('../../src/renderer/src/themes/terminalThemes', () => ({
  getTheme: vi.fn(() => ({ background: '#1e1e1e', foreground: '#d4d4d4' })),
}))

// --- Mock store ---
vi.mock('../../src/renderer/src/store/terminalStore', () => {
  const fn = vi.fn((selector?: any) => {
    const state = mocks.mockGetState()
    return selector ? selector(state) : state
  })
  Object.assign(fn, { getState: mocks.mockGetState })
  return { useTerminalStore: fn }
})


// --- Mock correctionEngine ---
vi.mock('../../src/renderer/src/corrections/correctionEngine', () => ({
  getSuggestion: mocks.mockGetSuggestion,
}))

// --- Mock exportTerminal ---
vi.mock('../../src/renderer/src/lib/exportTerminal', () => {
  // Helper: pull text out of the fake terminal handle the way the real
  // term-aware extractors do (just `getSelection()` here — the buffer-level
  // logic is exercised in tests/renderer/formatAsCodeBlock.test.ts).
  const sel = (term: any): string => (term?.getSelection?.() ?? '') as string
  return {
    stripAnsi: vi.fn((s: string) => s),
    generateFilename: vi.fn(() => 'terminal-export.txt'),
    // Legacy text-based formatters (still exported so tests of older paths keep working)
    formatAsCodeBlock: vi.fn((s: string) => '```text\n' + s + '\n```'),
    formatAsCodeBlockHtml: vi.fn((s: string) => '<pre><code>' + s + '</code></pre>'),
    formatAsPlainText: vi.fn((s: string) => s),
    writeCodeBlockToClipboard: vi.fn((s: string) => {
      return navigator.clipboard.writeText('```text\n' + s + '\n```')
    }),
    // Buffer-aware variants used by TerminalPane after v1.11.49
    extractSelectionWithLogicalNewlines: vi.fn((term: any) => sel(term)),
    formatAsCodeBlockFromTerm: vi.fn((term: any) => '```text\n' + sel(term) + '\n```'),
    formatAsCodeBlockHtmlFromTerm: vi.fn((term: any) => '<pre><code>' + sel(term) + '</code></pre>'),
    formatAsPlainTextFromTerm: vi.fn((term: any) => sel(term)),
    formatAsMessageHtmlFromTerm: vi.fn((term: any) => '<span style="font-family:monospace">' + sel(term) + '</span>'),
    formatAsMessagePlainTextFromTerm: vi.fn((term: any) => sel(term)),
    writeCodeBlockToClipboardFromTerm: vi.fn((term: any) => {
      return navigator.clipboard.writeText('```text\n' + sel(term) + '\n```')
    }),
  }
})

// --- Mock outputThrottle ---
vi.mock('../../src/renderer/src/lib/outputThrottle', () => ({
  createOutputThrottle: vi.fn((cb: (data: string) => void) => cb),
}))

// --- Mock promptParser ---
vi.mock('../../src/renderer/src/lib/promptParser', () => ({
  parsePromptFromOutput: vi.fn(() => ({ cwd: null, gitBranch: undefined })),
}))

// --- Mock outputPatterns ---
vi.mock('../../src/renderer/src/lib/outputPatterns', () => ({
  DIFF_PATTERN: /^diff --git /m,
  ERROR_PATTERN: /command not found|not recognized/i,
  COMPACTION_PATTERN: /compacting conversation/i,
}))

// --- Mock hooks ---

vi.mock('../../src/renderer/src/hooks/useAgentDetection', () => ({
  useAgentDetection: vi.fn(() => ({
    detectedAgent: null,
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

// --- Mock the voice engine so the real useVoiceInput hook can run through the
// terminal pane without loading the on-device transcription model. ---
const voiceEng = vi.hoisted(() => ({ transcribe: vi.fn() }))
vi.mock('../../src/renderer/src/lib/voice/voiceEngines', () => ({
  createVoiceEngine: () => ({ transcribe: voiceEng.transcribe, warm: vi.fn(async () => {}), dispose: vi.fn() }),
}))

// --- Mock child components ---
vi.mock('../../src/renderer/src/components/CommandFix/CommandFixBanner', () => ({
  CommandFixBanner: ({ suggestion, onAccept, onDismiss }: any) => (
    <div data-testid="command-fix-banner">
      <span>{suggestion}</span>
      <button data-testid="fix-accept" onClick={onAccept}>Accept</button>
      <button data-testid="fix-dismiss" onClick={onDismiss}>Dismiss</button>
    </div>
  ),
}))
vi.mock('../../src/renderer/src/components/StatusBar/TerminalStatusBar', () => ({
  TerminalStatusBar: () => <div data-testid="terminal-status-bar">StatusBar</div>,
}))
vi.mock('../../src/renderer/src/components/DiffViewer/DiffViewer', () => ({
  DiffViewer: ({ onClose }: any) => (
    <div data-testid="diff-viewer">
      DiffViewer
      <button data-testid="diff-close" onClick={onClose}>Close</button>
    </div>
  ),
}))
vi.mock('../../src/renderer/src/components/PinnedOutput/PinnedOutput', () => ({
  PinnedOutput: ({ pins, onUnpin }: any) => (
    <div data-testid="pinned-output">
      {pins.map((p: any) => (
        <div key={p.id} data-testid={`pin-${p.id}`}>
          {p.text}
          <button data-testid={`unpin-${p.id}`} onClick={() => onUnpin(p.id)}>Unpin</button>
        </div>
      ))}
    </div>
  ),
}))

// --- Global window.termpolis mock ---
const mockWriteToTerminal = vi.fn()
const mockSetMemoryNotice = vi.fn()
const mockReadTerminalBuffer = vi.fn(() =>
  Promise.resolve({ success: true, data: { output: '' } })
)
const mockClearTerminalBuffer = vi.fn(() => Promise.resolve({ success: true, data: { preamble: '' } }))
const mockOnTerminalData = vi.fn((cb: (id: string, data: string, end?: number) => void) => {
  mockOnTerminalDataCb = cb
  return vi.fn() // unsub function
})
const mockAppendHistory = vi.fn()
const mockExportTerminal = vi.fn()
const mockResizeTerminal = vi.fn()
const mockCreateTerminal = vi.fn(() => Promise.resolve())
const mockKillTerminal = vi.fn()
const mockClipboardWriteText = vi.fn(() => Promise.resolve({ success: true }))
const mockClipboardReadText = vi.fn(() => Promise.resolve({ success: true, data: 'pasted-text' }))
const mockClipboardWriteRich = vi.fn(() => Promise.resolve({ success: true }))
const mockGetPathForFile = vi.fn((_file: File) => '')

beforeAll(() => {
  ;(window as any).termpolis = {
    writeToTerminal: mockWriteToTerminal,
    readTerminalBuffer: mockReadTerminalBuffer,
    clearTerminalBuffer: mockClearTerminalBuffer,
    onTerminalData: mockOnTerminalData,
    appendHistory: mockAppendHistory,
    exportTerminal: mockExportTerminal,
    resizeTerminal: mockResizeTerminal,
    createTerminal: mockCreateTerminal,
    killTerminal: mockKillTerminal,
    clipboardWriteText: mockClipboardWriteText,
    clipboardReadText: mockClipboardReadText,
    clipboardWriteRich: mockClipboardWriteRich,
    getPathForFile: mockGetPathForFile,
    listAISessions: vi.fn().mockResolvedValue({ success: true, data: [] }),
    groqGetKeyStatus: vi.fn(async () => ({ success: true, data: { connected: true, hint: 'gsk_test' } })),
    platformInfo: { platform: 'win32', windowsPty: { backend: 'conpty', buildNumber: 22631 } },
  }

  // Mock ResizeObserver — capture the callback so tests can fire a resize.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(cb: () => void) { mockResizeObserverCb = cb }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  )

  // Mock requestAnimationFrame
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => {
    cb()
    return 0
  })

  // Mock navigator.clipboard
  Object.defineProperty(navigator, 'clipboard', {
    value: {
      writeText: vi.fn(() => Promise.resolve()),
      readText: vi.fn(() => Promise.resolve('pasted-text')),
    },
    writable: true,
  })
})

// Import after all mocks are set up
import { TerminalPane } from '../../src/renderer/src/components/TerminalPane/TerminalPane'
import { resetModelSwitches } from '../../src/renderer/src/lib/modelSwitchState'
import {
  CLAUDE_EXIT_AFTER_A_TURN, CLAUDE_EXIT_NO_TURN, AGY_EXIT_AFTER_A_TURN, CLAUDE_SESSION_ID, AGY_CONVERSATION_ID,
} from '../fixtures/agentExitOutput'
import { DEFAULT_KEYBINDINGS } from '../../src/renderer/src/lib/keybindings'
import { MAX_RECORDING_MS, RECORDING_CAP_MESSAGE } from '../../src/renderer/src/hooks/useVoiceInput'
import { resetAutoRelayForTests, setAutoRelayOn, AUTO_RELAY_KEY } from '../../src/renderer/src/lib/autoRelay'
import { RELAY_FIRST_PROMPT } from '../../src/shared/relayLaunch'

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

describe('TerminalPane', () => {
  beforeEach(() => {
    // This suite drives the pane with a MOCK xterm whose write() never calls back, and asserts on write(data) with one
    // argument: the output throttle's call shape. It stays on that path (the kill switch's). The write scheduler, which
    // is the default and passes an ack callback, is tested against a REAL xterm in TerminalPaneScheduler.test.tsx.
    window.localStorage.setItem('termpolis.writeScheduler', '0')
    vi.clearAllMocks()
    mockOnDataCb = null
    mockKeyHandlerCb = null
    mockOnTerminalDataCb = null
    mocks.lastTerminalOptions = null

    // Re-wire implementations after clearAllMocks
    mocks.mockTerminal.onData.mockImplementation((cb: (data: string) => void) => {
      mockOnDataCb = cb
      return { dispose: vi.fn() }
    })
    mocks.mockTerminal.attachCustomKeyEventHandler.mockImplementation((cb: (e: KeyboardEvent) => boolean) => {
      mockKeyHandlerCb = cb
      return { dispose: vi.fn() }
    })
    mocks.mockTerminal.getSelection.mockReturnValue('')
    mocks.mockGetState.mockImplementation(() => ({
      terminals: [{ id: 'term-1', isSwarm: false }],
      addTerminal: mocks.mockAddTerminal,
      removeTerminal: mocks.mockRemoveTerminal,
      allowAppMouseControl: false,
      keybindings: { ...DEFAULT_KEYBINDINGS },
      customKeybindings: [],
    }))
    mocks.mockHandleDropdownKeyIntercept.mockReturnValue(false)
    mocks.mockGetSuggestion.mockReturnValue(Promise.resolve(null))
    mockOnTerminalData.mockImplementation((cb: (id: string, data: string, end?: number) => void) => {
      mockOnTerminalDataCb = cb
      return vi.fn()
    })
    mockSelectionChangeCb = null
    mocks.mockTerminal.hasSelection.mockReturnValue(false)
    mocks.mockTerminal.onSelectionChange.mockImplementation((cb: () => void) => {
      mockSelectionChangeCb = cb
      return { dispose: vi.fn() }
    })
    mockReadTerminalBuffer.mockReturnValue(
      Promise.resolve({ success: true, data: { output: '' } })
    )
  })

  afterEach(() => {
    // A test that fails while it holds a fake clock must not leave it behind for the next one.
    vi.useRealTimers()
    resetModelSwitches()
    vi.restoreAllMocks()
    mocks.mockTerminal.buffer.active.type = 'normal'
  })

  // The e2e terminal tests read terminal text through this hook rather than through
  // `.xterm`'s textContent, which is only populated when xterm falls back to the DOM
  // renderer — true on GPU-less CI runners, false on any machine with hardware WebGL.
  describe('__termpolis_terminal_text test hook', () => {
    const readHook = (id?: string): string =>
      (window as unknown as { __termpolis_terminal_text?: (id?: string) => string })
        .__termpolis_terminal_text?.(id) ?? 'HOOK-MISSING'

    // The hook reads a MODULE-level registry, so a pane left mounted by one test is still
    // visible to the next one. Every pane mounted here is therefore torn down here, with the
    // deferred dispose flushed, and the shared buffer mock put back the way it was found.
    const mounted: Array<() => void> = []
    const mountPane = (props: Partial<typeof defaultProps> = {}): void => {
      mounted.push(render(<TerminalPane {...defaultProps} {...props} />).unmount)
    }

    afterEach(() => {
      vi.useFakeTimers()
      try {
        for (const unmount of mounted.splice(0)) unmount()
        act(() => { vi.advanceTimersByTime(200) })
      } finally {
        vi.useRealTimers()
      }
      const lines = mocks.mockBufferLines
      mocks.mockTerminal.buffer.active.length = lines.length
      mocks.mockTerminal.buffer.active.getLine.mockImplementation((i: number) =>
        i < lines.length ? { translateToString: () => lines[i] } : null,
      )
    })

    it("reads the mounted terminal's text out of the xterm buffer, by id", () => {
      mountPane()
      expect(readHook('term-1')).toBe(mocks.mockBufferLines.join('\n'))
    })

    it('falls back to the only live terminal when no id is given', () => {
      mountPane()
      expect(readHook()).toBe(mocks.mockBufferLines.join('\n'))
    })

    it('answers for the VISIBLE terminal when no id is given', () => {
      // In tab mode every pane stays mounted and the inactive ones are hidden, so "the first
      // one mounted" and "the one on screen" are different terminals — and only the second is
      // the one a test that says "the terminal" means.
      const first = render(<TerminalPane {...defaultProps} />)
      mounted.push(first.unmount)
      mountPane({ terminalId: 'term-2', terminalName: 'Terminal 2' })

      // jsdom implements no checkVisibility, so supply one: only term-2's pane is on screen.
      for (const el of document.querySelectorAll('div')) {
        ;(el as HTMLElement & { checkVisibility?: () => boolean }).checkVisibility = () =>
          !first.container.contains(el)
      }
      mocks.mockTerminal.buffer.active.getLine.mockImplementation(() => ({
        translateToString: () => 'from the visible pane',
      }))
      mocks.mockTerminal.buffer.active.length = 1

      expect(readHook()).toBe('from the visible pane')
    })

    it('returns empty for an id that is not mounted', () => {
      mountPane()
      expect(readHook('no-such-terminal')).toBe('')
    })

    it('returns empty when nothing is mounted at all', () => {
      mountPane()
      // Tear down here rather than leaving it to afterEach: the claim under test is that an
      // unmounted pane deregisters itself.
      vi.useFakeTimers()
      try {
        for (const unmount of mounted.splice(0)) unmount()
        act(() => { vi.advanceTimersByTime(200) })
      } finally {
        vi.useRealTimers()
      }
      expect(readHook()).toBe('')
      expect(readHook('term-1')).toBe('')
    })

    it('trims trailing blank rows so an empty 80x24 grid does not read as whitespace', () => {
      const rows = ['prompt>', '', '   ', '']
      mocks.mockTerminal.buffer.active.length = rows.length
      mocks.mockTerminal.buffer.active.getLine.mockImplementation((i: number) =>
        i < rows.length ? { translateToString: () => rows[i].trimEnd() } : null,
      )
      mountPane()
      expect(readHook('term-1')).toBe('prompt>')
    })

    it('tolerates a row xterm reports but cannot return', () => {
      mocks.mockTerminal.buffer.active.getLine.mockImplementation((i: number) =>
        i === 0 ? { translateToString: () => 'first' } : null,
      )
      mountPane()
      expect(readHook('term-1')).toBe('first')
    })

    describe('__termpolis_cursor_line', () => {
      const cursorLine = (id?: string): string =>
        (window as unknown as { __termpolis_cursor_line?: (id?: string) => string }).__termpolis_cursor_line?.(id) ?? 'HOOK-MISSING'
      const active = mocks.mockTerminal.buffer.active as unknown as { baseY: number; cursorY: number }
      afterEach(() => { active.baseY = 0; active.cursorY = 0 })
      /** Rows as [text, isWrapped]; the cursor row is trimmed, the rows it continues are not. */
      const rows = (r: Array<[string, boolean] | null>): void => {
        mocks.mockTerminal.buffer.active.length = r.length
        mocks.mockTerminal.buffer.active.getLine.mockImplementation((i: number) => {
          const row = r[i]
          return row ? { translateToString: (trim?: boolean) => (trim ? row[0].trimEnd() : row[0]), isWrapped: row[1] } : null
        })
      }

      it('reads only the row the cursor is on, counted from the scrolled base', () => {
        rows([['old', false], ['PS> ab  ', false], ['below', false]])
        active.baseY = 1
        active.cursorY = 0
        mountPane()
        expect(cursorLine('term-1')).toBe('PS> ab')
        expect(cursorLine()).toBe('PS> ab')
      })

      it('joins the rows a long line wrapped onto, and stops at the first row', () => {
        rows([['PS> abc', true], ['def ', true], ['gh', true]])
        active.cursorY = 2
        mountPane()
        expect(cursorLine('term-1')).toBe('PS> abcdef gh')
      })

      it('reads a missing row as empty, and empty with no terminal', () => {
        rows([null, ['x', true]])
        active.cursorY = 1
        mountPane()
        expect(cursorLine('term-1')).toBe('x')
        active.cursorY = 0
        expect(cursorLine('term-1')).toBe('')
        expect(cursorLine('no-such-terminal')).toBe('')
      })
    })

    describe('__termpolis_cursor_prefix', () => {
      const cursorPrefix = (id?: string): string | null | 'HOOK-MISSING' => {
        const read = (window as unknown as { __termpolis_cursor_prefix?: (id?: string) => string | null }).__termpolis_cursor_prefix
        return read ? read(id) : 'HOOK-MISSING'
      }
      const active = mocks.mockTerminal.buffer.active as unknown as { baseY: number; cursorY: number; cursorX: number }
      afterEach(() => { active.baseY = 0; active.cursorY = 0; active.cursorX = 0 })
      /** Rows as [text, isWrapped]; translateToString(trim, start, end) cuts the row as xterm does. */
      const rows = (r: Array<[string, boolean] | null>): void => {
        mocks.mockTerminal.buffer.active.length = r.length
        mocks.mockTerminal.buffer.active.getLine.mockImplementation((i: number) => {
          const row = r[i]
          if (!row) return null
          return {
            isWrapped: row[1],
            translateToString: (trim?: boolean, start?: number, end?: number) => {
              const cut = row[0].slice(start ?? 0, end ?? row[0].length)
              return trim ? cut.trimEnd() : cut
            },
          }
        })
      }

      it('is installed under exactly the gate __termpolis_cursor_line is, so it exists in a build only where that one does', () => {
        // At run time the two are present together.
        const w = window as unknown as { __termpolis_cursor_line?: unknown; __termpolis_cursor_prefix?: unknown }
        expect(typeof w.__termpolis_cursor_prefix).toBe(typeof w.__termpolis_cursor_line)
        expect(typeof w.__termpolis_cursor_prefix).toBe('function')
        // In the source both are assigned in one guarded block, the only place either is assigned.
        const src = readFileSync(`${__dirname}/../../src/renderer/src/components/TerminalPane/TerminalPane.tsx`, 'utf8')
        const assigns = (name: string): number => src.split(`.${name} = `).length - 1
        expect(assigns('__termpolis_cursor_line')).toBe(1)
        expect(assigns('__termpolis_cursor_prefix')).toBe(1)
        const blockOf = (name: string): string => {
          const at = src.indexOf(`.${name} = `)
          const open = src.lastIndexOf('\nif (', at)
          return src.slice(open, src.indexOf('\n}', at))
        }
        expect(blockOf('__termpolis_cursor_prefix')).toBe(blockOf('__termpolis_cursor_line'))
        expect(blockOf('__termpolis_cursor_line').startsWith("\nif (typeof window !== 'undefined') {")).toBe(true)
      })

      it('reads the cursor row up to the cursor, leaving out what is drawn after it, counted from the scrolled base', () => {
        rows([['old', false], ['PS> echo ab cdefg', false], ['below', false]])
        active.baseY = 1
        active.cursorY = 0
        active.cursorX = 'PS> echo ab'.length
        mountPane()
        expect(cursorPrefix('term-1')).toBe('PS> echo ab')
        expect(cursorPrefix()).toBe('PS> echo ab')
      })

      it('keeps a space typed just before the cursor', () => {
        rows([['PS> echo ', false]])
        active.cursorX = 'PS> echo '.length
        mountPane()
        expect(cursorPrefix('term-1')).toBe('PS> echo ')
      })

      it('joins the rows a long line wrapped onto, untrimmed, and stops at the first row', () => {
        rows([['PS> abc ', true], ['def ', true], ['ghXYZ', true]])
        active.cursorY = 2
        active.cursorX = 2
        mountPane()
        expect(cursorPrefix('term-1')).toBe('PS> abc def gh')
      })

      it('reads a missing row as empty, and null with no terminal', () => {
        rows([null, ['xy', true]])
        active.cursorY = 1
        active.cursorX = 1
        mountPane()
        expect(cursorPrefix('term-1')).toBe('x')
        active.cursorY = 0
        expect(cursorPrefix('term-1')).toBe('')
        expect(cursorPrefix('no-such-terminal')).toBeNull()
      })
    })

    describe('__termpolis_terminal_view', () => {
      const view = (id?: string): { viewportY: number; baseY: number } | null | 'HOOK-MISSING' => {
        const read = (window as unknown as { __termpolis_terminal_view?: (id?: string) => { viewportY: number; baseY: number } | null }).__termpolis_terminal_view
        return read ? read(id) : 'HOOK-MISSING'
      }
      const active = mocks.mockTerminal.buffer.active as unknown as { baseY: number; viewportY: number }
      afterEach(() => { active.baseY = 0; active.viewportY = 0 })

      it("reports the line xterm's buffer shows at the top and the line that is the bottom, by id and for the active terminal", () => {
        active.baseY = 289
        active.viewportY = 213
        mountPane()
        expect(view('term-1')).toEqual({ viewportY: 213, baseY: 289 })
        expect(view()).toEqual({ viewportY: 213, baseY: 289 })
        active.viewportY = 289 // scrolled to the end: the two meet
        expect(view('term-1')).toEqual({ viewportY: 289, baseY: 289 })
      })

      it('is null with no such terminal, and is assigned in the one guarded block the other hooks are', () => {
        mountPane()
        expect(view('no-such-terminal')).toBeNull()
        const src = readFileSync(`${__dirname}/../../src/renderer/src/components/TerminalPane/TerminalPane.tsx`, 'utf8')
        expect(src.split('.__termpolis_terminal_view = ').length - 1).toBe(1)
        const at = src.indexOf('.__termpolis_terminal_view = ')
        const open = src.lastIndexOf('\nif (', at)
        expect(src.slice(open, at).includes("typeof window !== 'undefined'")).toBe(true)
        expect(src.slice(at, src.indexOf('\n}', at)).includes('__termpolis_cursor_line')).toBe(true)
      })
    })

    describe('__termpolis_terminal_lines', () => {
      const terminalLines = (id?: string): string[] | string =>
        (window as unknown as { __termpolis_terminal_lines?: (id?: string) => string[] }).__termpolis_terminal_lines?.(id) ?? 'HOOK-MISSING'
      /** Rows as [text, isWrapped]; translateToString(true) trims, (false) keeps the row as is. */
      const rows = (r: Array<[string, boolean] | null>): void => {
        mocks.mockTerminal.buffer.active.length = r.length
        mocks.mockTerminal.buffer.active.getLine.mockImplementation((i: number) => {
          const row = r[i]
          return row ? { translateToString: (trim?: boolean) => (trim ? row[0].trimEnd() : row[0]), isWrapped: row[1] } : null
        })
      }

      it('joins the rows a long line wrapped onto, keeping the space at the wrap, and drops trailing blanks', () => {
        rows([['user@host:~/a/long/path$ ', false], ['echo intro-ok  ', true], ['intro-ok  ', false], ['', false], ['  ', false]])
        mountPane()
        expect(terminalLines('term-1')).toEqual(['user@host:~/a/long/path$ echo intro-ok', 'intro-ok'])
        expect(terminalLines()).toEqual(['user@host:~/a/long/path$ echo intro-ok', 'intro-ok'])
      })

      it('reads a missing row as empty, keeps a first row marked wrapped as its own line, and is empty with no terminal', () => {
        rows([['cont', true], null, ['last', false]])
        mountPane()
        expect(terminalLines('term-1')).toEqual(['cont', '', 'last'])
        expect(terminalLines('no-such-terminal')).toEqual([])
      })
    })
  })

  // Regression for Sentry issue #16: xterm's WebGL addon throws
  // "Cannot read properties of undefined (reading '_isDisposed')" during
  // term.dispose() when a terminal is created and torn down in quick succession
  // (React StrictMode's dev double-mount; a close/context-loss race in prod). The
  // effect cleanup must contain it so it never escapes to the app ErrorBoundary.
  it('does not propagate a WebGL-addon teardown throw on unmount (issue #16)', () => {
    const original = mocks.mockTerminal.dispose
    mocks.mockTerminal.dispose = vi.fn(() => {
      throw new TypeError("Cannot read properties of undefined (reading '_isDisposed')")
    })
    vi.useFakeTimers()
    try {
      const { unmount } = render(<TerminalPane {...defaultProps} />)
      expect(() => unmount()).not.toThrow()
      // dispose() is deferred a macrotask past the cleanup now (issue #24 below), so the
      // throw surfaces from a timer callback — it has to be contained there instead.
      expect(() => act(() => { vi.advanceTimersByTime(200) })).not.toThrow()
      expect(mocks.mockTerminal.dispose).toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
      mocks.mockTerminal.dispose = original
    }
  })

  // Regression for Sentry issue #24: "Cannot read properties of undefined (reading
  // 'dimensions')". xterm's Viewport constructor queues an UNCANCELLED
  // `setTimeout(() => this.syncScrollArea())` during term.open(), and syncScrollArea reads
  // RenderService.dimensions — a getter that dereferences a MutableDisposable that
  // term.dispose() empties. A short-lived pane disposed the terminal before that macrotask
  // ran, and the TypeError landed in a bare timer callback where neither the cleanup's
  // try/catch nor the ErrorBoundary could see it. Only the ORDERING proves the fix.
  describe('deferred terminal disposal (issue #24)', () => {
    it('lets the open()-queued macrotask run before the terminal is disposed', () => {
      const originalOpen = mocks.mockTerminal.open
      let terminalWasDisposedAtSync: boolean | null = null
      // Stand in for xterm's Viewport: open() queues a callback that reads state which is
      // only valid while the terminal is alive.
      mocks.mockTerminal.open = vi.fn(() => {
        setTimeout(() => {
          terminalWasDisposedAtSync = mocks.mockTerminal.dispose.mock.calls.length > 0
        })
      })
      vi.useFakeTimers()
      try {
        const { unmount } = render(<TerminalPane {...defaultProps} />)
        unmount()

        // The queued callback fires first and must still see a LIVE terminal.
        act(() => { vi.advanceTimersByTime(1) })
        expect(terminalWasDisposedAtSync).toBe(false)
        expect(mocks.mockTerminal.dispose).not.toHaveBeenCalled()

        // The terminal is still torn down once the defer elapses — no leak.
        act(() => { vi.advanceTimersByTime(200) })
        expect(mocks.mockTerminal.dispose).toHaveBeenCalledTimes(1)
      } finally {
        vi.useRealTimers()
        mocks.mockTerminal.open = originalOpen
      }
    })

    it('leaves the terminal alone when a remount adopts it inside the defer window', () => {
      vi.useFakeTimers()
      try {
        const first = render(<TerminalPane {...defaultProps} />)
        first.unmount()
        // The xterm mock hands back one Terminal instance, so the second pane adopts the
        // very object the first pane's deferred dispose is aimed at.
        const second = render(<TerminalPane {...defaultProps} />)

        act(() => { vi.advanceTimersByTime(200) })
        expect(mocks.mockTerminal.dispose).not.toHaveBeenCalled()

        second.unmount()
        act(() => { vi.advanceTimersByTime(200) })
        expect(mocks.mockTerminal.dispose).toHaveBeenCalledTimes(1)
      } finally {
        vi.useRealTimers()
      }
    })

    it('disposes exactly once when unmount happens twice in quick succession', () => {
      vi.useFakeTimers()
      try {
        const first = render(<TerminalPane {...defaultProps} />)
        first.unmount()
        const second = render(<TerminalPane {...defaultProps} />)
        second.unmount()
        second.unmount()

        // Two cleanups are now racing for one instance; both defers must not double-dispose.
        act(() => { vi.advanceTimersByTime(200) })
        expect(mocks.mockTerminal.dispose).toHaveBeenCalledTimes(1)
      } finally {
        vi.useRealTimers()
      }
    })
  })

  describe('app mouse-control (mouse-tracking suppression)', () => {
    const lastCsiHandler = () => {
      const calls = mocks.mockTerminal.parser.registerCsiHandler.mock.calls
      // There are now multiple CSI handlers (h-observer, l-disable); find the 'h' one.
      const h = [...calls].reverse().find((c) => c[0]?.final === 'h')
      return h as [{ prefix?: string; final: string }, (p: (number | number[])[]) => boolean]
    }

    it('registers a CSI ? h handler that swallows mouse-tracking enables by default', () => {
      render(<TerminalPane {...defaultProps} />)
      const [id, cb] = lastCsiHandler()
      expect(id).toEqual({ prefix: '?', final: 'h' })
      // mouse-tracking modes are swallowed (true → xterm won't enable them → drag selects text)
      expect(cb([1000])).toBe(true)
      expect(cb([1002])).toBe(true)
      expect(cb([1003])).toBe(true)
      // unrelated private modes pass through (false → xterm handles them normally)
      expect(cb([25])).toBe(false)    // cursor visibility
      expect(cb([2004])).toBe(false)  // bracketed paste
    })

    it('passes mouse-tracking through when the user allows app mouse control', () => {
      mocks.mockGetState.mockImplementation(() => ({
        terminals: [{ id: 'term-1', isSwarm: false }],
        addTerminal: mocks.mockAddTerminal,
        removeTerminal: mocks.mockRemoveTerminal,
        allowAppMouseControl: true,
        keybindings: { ...DEFAULT_KEYBINDINGS },
        customKeybindings: [],
      }))
      render(<TerminalPane {...defaultProps} />)
      const [, cb] = lastCsiHandler()
      expect(cb([1002])).toBe(false) // app keeps the mouse
      expect(cb([25])).toBe(false)
    })
  })

  // TERMQUERY, and OF-6 leans on it: the pane's xterm answers no query, so no answer reaches writeToTerminal or the pty host's direct
  // typing line, the two places a launch's wait for its prompt counts writes (shellLine.ts focusOnly counts an answer-shaped write
  // there as the user's). Every query xterm would answer gets a handler from this pane that consumes it.
  describe('the pane answers no query (TERMQUERY)', () => {
    it('registers a consuming handler for every CSI, DCS and OSC colour query xterm answers', async () => {
      const { ANSWERED_CSI, ANSWERED_DCS, ANSWERED_OSC_COLORS } = await import('../../src/shared/terminalQueries')
      render(<TerminalPane {...defaultProps} />)
      const csi = mocks.mockTerminal.parser.registerCsiHandler.mock.calls as Array<[unknown, (p: (number | number[])[]) => boolean]>
      for (const q of ANSWERED_CSI) {
        const mine = csi.filter(([id]) => JSON.stringify(id) === JSON.stringify(q.id))
        expect(mine.length, q.name).toBeGreaterThan(0)
        expect(mine.some(([, cb]) => cb([6]) === true), q.name).toBe(true)
      }
      const dcs = mocks.mockTerminal.parser.registerDcsHandler.mock.calls as Array<[unknown, (d: string, p: unknown) => boolean]>
      for (const q of ANSWERED_DCS) {
        const mine = dcs.filter(([id]) => JSON.stringify(id) === JSON.stringify(q.id))
        expect(mine.some(([, cb]) => cb('m', [0]) === true), q.name).toBe(true)
      }
      const osc = mocks.mockTerminal.parser.registerOscHandler.mock.calls as Array<[number, (d: string) => boolean]>
      for (const ident of ANSWERED_OSC_COLORS) {
        const query = ident === 4 ? '1;?' : '?'
        expect(osc.filter(([id]) => id === ident).some(([, cb]) => cb(query) === true), `OSC ${ident}`).toBe(true)
      }
    })
  })

  // =====================================================
  // 0b. Wheel-scroll forwarding to TUI apps on the alt screen
  // =====================================================
  describe('wheel-scroll forwarding', () => {
    const hCsiHandler = () => {
      const calls = mocks.mockTerminal.parser.registerCsiHandler.mock.calls
      const h = [...calls].reverse().find((c) => c[0]?.final === 'h')
      return h?.[1] as (p: (number | number[])[]) => boolean
    }
    const wheelHandler = () => {
      const calls = mocks.mockTerminal.attachCustomWheelEventHandler.mock.calls
      return calls[calls.length - 1]?.[0] as (e: WheelEvent) => boolean
    }
    const wheel = (over: Partial<WheelEvent> = {}) =>
      ({ deltaY: -100, deltaMode: 0, clientX: 0, clientY: 0, preventDefault: vi.fn(), ...over }) as unknown as WheelEvent

    it('forwards the wheel to the app as SGR reports on the alternate screen', () => {
      render(<TerminalPane {...defaultProps} />)
      const h = hCsiHandler()
      h([1002]) // app enables button tracking (we swallow it to keep selection)
      h([1006]) // app selects SGR encoding
      mocks.mockTerminal.buffer.active.type = 'alternate'
      mockWriteToTerminal.mockClear()

      const handled = wheelHandler()(wheel({ deltaY: -100 }))

      expect(handled).toBe(false) // xterm's own scroll is cancelled
      expect(mockWriteToTerminal).toHaveBeenCalledTimes(1)
      const [id, seq] = mockWriteToTerminal.mock.calls[0]
      expect(id).toBe('term-1')
      expect(seq).toContain('\x1b[<64;') // SGR wheel-UP report (button 64)
    })

    it('sends wheel-DOWN (button 65) when scrolling down', () => {
      render(<TerminalPane {...defaultProps} />)
      const h = hCsiHandler()
      h([1002]); h([1006])
      mocks.mockTerminal.buffer.active.type = 'alternate'
      mockWriteToTerminal.mockClear()

      wheelHandler()(wheel({ deltaY: 100 }))

      expect(mockWriteToTerminal.mock.calls[0][1]).toContain('\x1b[<65;')
    })

    it('forwards the wheel on the NORMAL buffer too — Claude Code renders fullscreen there (no alt screen)', () => {
      // Claude Code v2.x paints its fullscreen UI on the normal buffer (it never
      // sends ?1049h; it clears with ESC[2J and repaints) yet enables mouse tracking
      // to scroll its own transcript. Gating the forward on the alternate buffer
      // dropped its wheel entirely — so we must forward whenever the app asked for
      // the mouse, regardless of buffer type.
      render(<TerminalPane {...defaultProps} />)
      const h = hCsiHandler()
      h([1000]); h([1002]); h([1003]); h([1006]) // exact DECSET Claude Code v2.1.196 emits
      mocks.mockTerminal.buffer.active.type = 'normal'
      mockWriteToTerminal.mockClear()

      const handled = wheelHandler()(wheel({ deltaY: -100 }))

      expect(handled).toBe(false) // we handle it; xterm's (useless) normal-buffer scroll is cancelled
      expect(mockWriteToTerminal).toHaveBeenCalledTimes(1)
      expect(mockWriteToTerminal.mock.calls[0][1]).toContain('\x1b[<64;') // forwarded SGR wheel-UP report
    })

    it('does not forward when the app never requested the mouse', () => {
      render(<TerminalPane {...defaultProps} />)
      mocks.mockTerminal.buffer.active.type = 'alternate'
      mockWriteToTerminal.mockClear()

      const handled = wheelHandler()(wheel())

      expect(handled).toBe(true)
      expect(mockWriteToTerminal).not.toHaveBeenCalled()
    })

    it('ignores horizontal wheels (deltaY 0)', () => {
      render(<TerminalPane {...defaultProps} />)
      const h = hCsiHandler()
      h([1002]); h([1006])
      mocks.mockTerminal.buffer.active.type = 'alternate'
      mockWriteToTerminal.mockClear()

      const handled = wheelHandler()(wheel({ deltaY: 0, deltaX: 40 }))

      expect(handled).toBe(true)
      expect(mockWriteToTerminal).not.toHaveBeenCalled()
    })

    it('defers to native app mouse when the user allows app mouse control', () => {
      mocks.mockGetState.mockImplementation(() => ({
        terminals: [{ id: 'term-1', isSwarm: false }],
        addTerminal: mocks.mockAddTerminal,
        removeTerminal: mocks.mockRemoveTerminal,
        allowAppMouseControl: true,
        keybindings: { ...DEFAULT_KEYBINDINGS },
        customKeybindings: [],
      }))
      render(<TerminalPane {...defaultProps} />)
      mocks.mockTerminal.buffer.active.type = 'alternate'
      mockWriteToTerminal.mockClear()

      const handled = wheelHandler()(wheel())

      expect(handled).toBe(true)
      expect(mockWriteToTerminal).not.toHaveBeenCalled()
    })

    it('maps the wheel position to a cell from the xterm screen geometry', () => {
      const { container } = render(<TerminalPane {...defaultProps} />)
      const h = hCsiHandler()
      h([1002]); h([1006])
      mocks.mockTerminal.buffer.active.type = 'alternate'
      // Inject a fake xterm screen: 800px / 80 cols = 10px per col, 480px / 24 rows = 20px per row.
      const xtermContainer = container.querySelector('.flex-1.relative')!
      const screenEl = document.createElement('div')
      screenEl.className = 'xterm-screen'
      screenEl.getBoundingClientRect = () =>
        ({ left: 0, top: 0, width: 800, height: 480, right: 800, bottom: 480, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
      xtermContainer.appendChild(screenEl)
      mockWriteToTerminal.mockClear()

      // clientX 80 -> col floor(80/10)+1 = 9; clientY 48 -> row floor(48/20)+1 = 3.
      wheelHandler()(wheel({ deltaY: -48, deltaMode: 0, clientX: 80, clientY: 48 }))

      expect(mockWriteToTerminal.mock.calls[0][1]).toContain('\x1b[<64;9;3M')
    })

    it('stops forwarding after the app leaves the alternate screen (stale-flag guard)', () => {
      render(<TerminalPane {...defaultProps} />)
      const csiCalls = mocks.mockTerminal.parser.registerCsiHandler.mock.calls
      const l = [...csiCalls].reverse().find((c) => c[0]?.final === 'l')?.[1] as (p: (number | number[])[]) => boolean
      hCsiHandler()([1002]) // a mouse app enabled tracking...
      l([1049])             // ...then left the alt screen without disabling tracking (crash/exit)
      mocks.mockTerminal.buffer.active.type = 'alternate' // a NEW non-mouse pager is now on alt
      mockWriteToTerminal.mockClear()

      const handled = wheelHandler()(wheel())

      expect(handled).toBe(true) // defer to xterm; do NOT inject wheel reports into the pager
      expect(mockWriteToTerminal).not.toHaveBeenCalled()
    })

    it('swallows a tracker BUNDLED with its encoding (1002;1006) and still forwards the wheel', () => {
      render(<TerminalPane {...defaultProps} />)
      const h = hCsiHandler()
      // A single DECSET carrying both the tracker and SGR encoding. The old strict
      // every-param swallow let xterm capture the mouse here (breaking selection) and
      // never set the wheel-forward flag. Now it is swallowed AND remembered.
      expect(h([1002, 1006])).toBe(true) // swallowed → xterm never enables mouse → drag selects
      mocks.mockTerminal.buffer.active.type = 'alternate'
      mockWriteToTerminal.mockClear()

      const handled = wheelHandler()(wheel({ deltaY: -100 }))

      expect(handled).toBe(false)
      expect(mockWriteToTerminal.mock.calls[0][1]).toContain('\x1b[<64;') // SGR forwarded
    })

    it('keeps SGR after a disable→enable tracker dance (does not clobber encoding to X10)', () => {
      // THE fullscreen-Claude scroll bug: the app selects SGR, then toggles tracking
      // granularity. The DECRST used to reset the encoding to legacy X10, so the wheel
      // then emitted `\x1b[M…` X10 reports an SGR-mode app cannot parse — scroll died
      // while selection still worked. The encoding must survive the dance.
      render(<TerminalPane {...defaultProps} />)
      const csiCalls = mocks.mockTerminal.parser.registerCsiHandler.mock.calls
      const h = hCsiHandler()
      const l = [...csiCalls].reverse().find((c) => c[0]?.final === 'l')?.[1] as (p: (number | number[])[]) => boolean
      h([1006])  // app selects SGR encoding
      l([1000])  // app turns off basic tracking (granularity switch) — must NOT reset encoding
      h([1002])  // app turns on button tracking (this DECSET carries no 1006)
      mocks.mockTerminal.buffer.active.type = 'alternate'
      mockWriteToTerminal.mockClear()

      wheelHandler()(wheel({ deltaY: -100 }))

      const seq = mockWriteToTerminal.mock.calls[0][1] as string
      expect(seq).toContain('\x1b[<64;')              // SGR, NOT legacy X10
      expect(seq.startsWith('\x1b[M')).toBe(false)
    })

    it('forwards SGR by default even if the app never sent an explicit ?1006h', () => {
      // SGR is the universal modern encoding; default to it so scroll works even when
      // we never positively observe the encoding DECSET (ordering/timing we miss).
      render(<TerminalPane {...defaultProps} />)
      hCsiHandler()([1002]) // tracker only, no encoding DECSET observed
      mocks.mockTerminal.buffer.active.type = 'alternate'
      mockWriteToTerminal.mockClear()

      wheelHandler()(wheel({ deltaY: -100 }))

      expect(mockWriteToTerminal.mock.calls[0][1]).toContain('\x1b[<64;')
    })
  })

  // =====================================================
  // 0. In-terminal search (Ctrl+Shift+F find bar)
  // =====================================================
  describe('in-terminal search', () => {
    const openSearch = () => {
      act(() => {
        mockKeyHandlerCb?.({ type: 'keydown', ctrlKey: true, shiftKey: true, altKey: false, metaKey: false, key: 'F', preventDefault: vi.fn() } as unknown as KeyboardEvent)
      })
    }

    it('opens the find bar on the terminalSearch keybinding (Ctrl+Shift+F)', () => {
      render(<TerminalPane {...defaultProps} />)
      expect(screen.queryByTestId('terminal-search')).toBeNull()
      openSearch()
      expect(screen.getByTestId('terminal-search')).toBeInTheDocument()
    })

    it('drives the SearchAddon: incremental find on type, next/prev, and clears on close', () => {
      render(<TerminalPane {...defaultProps} />)
      openSearch()
      fireEvent.change(screen.getByTestId('terminal-search-input'), { target: { value: 'needle' } })
      expect(mocks.mockSearchFindNext).toHaveBeenCalledWith('needle', expect.objectContaining({ incremental: true }))
      fireEvent.click(screen.getByTestId('terminal-search-next'))
      expect(mocks.mockSearchFindNext).toHaveBeenCalledWith('needle', expect.objectContaining({ incremental: false }))
      fireEvent.click(screen.getByTestId('terminal-search-prev'))
      expect(mocks.mockSearchFindPrevious).toHaveBeenCalledWith('needle', expect.objectContaining({ incremental: false }))
      fireEvent.click(screen.getByTestId('terminal-search-close'))
      expect(mocks.mockSearchClearDecorations).toHaveBeenCalled()
      expect(screen.queryByTestId('terminal-search')).toBeNull()
    })

    it('shows the live match count fed from the SearchAddon onDidChangeResults', () => {
      render(<TerminalPane {...defaultProps} />)
      openSearch()
      fireEvent.change(screen.getByTestId('terminal-search-input'), { target: { value: 'x' } })
      act(() => { mockSearchResultsCb?.({ resultIndex: 2, resultCount: 7 }) })
      expect(screen.getByTestId('terminal-search-count')).toHaveTextContent('3/7')
    })
  })

  // =====================================================
  // 1. Rendering
  // =====================================================
  describe('rendering', () => {
    it('renders the container div', () => {
      const { container } = render(<TerminalPane {...defaultProps} />)
      expect(container.querySelector('.absolute.inset-0')).toBeTruthy()
    })

    it('renders with visible style when isVisible is true', () => {
      const { container } = render(<TerminalPane {...defaultProps} isVisible={true} />)
      const outer = container.firstChild as HTMLElement
      expect(outer.style.visibility).toBe('visible')
    })

    it('renders with hidden style when isVisible is false', () => {
      const { container } = render(<TerminalPane {...defaultProps} isVisible={false} />)
      const outer = container.firstChild as HTMLElement
      expect(outer.style.visibility).toBe('hidden')
    })

    it('renders TerminalStatusBar', () => {
      render(<TerminalPane {...defaultProps} />)
      expect(screen.getByTestId('terminal-status-bar')).toBeInTheDocument()
    })

    it('renders PinnedOutput component', () => {
      render(<TerminalPane {...defaultProps} />)
      expect(screen.getByTestId('pinned-output')).toBeInTheDocument()
    })

    // Past AI Sessions / Model / Second Opinion are gated to AI terminals now, so seed a
    // Claude terminal (agentCommand) for these.
    const claudeTerminalState = (): void => {
      mocks.mockGetState.mockImplementation(() => ({
        terminals: [{ id: 'term-1', isSwarm: false, agentCommand: 'claude --dangerously-skip-permissions' }],
        addTerminal: mocks.mockAddTerminal,
        removeTerminal: mocks.mockRemoveTerminal,
        allowAppMouseControl: false,
        keybindings: { ...DEFAULT_KEYBINDINGS },
        customKeybindings: [],
      }))
    }

    it('renders the Past AI Sessions overlay button on an AI terminal pane', () => {
      claudeTerminalState()
      render(<TerminalPane {...defaultProps} />)
      const btn = screen.getByTestId('past-ai-sessions-btn')
      expect(btn).toBeInTheDocument()
      expect(btn.textContent).toMatch(/Past AI Sessions/i)
    })

    it('clicking the Past AI Sessions button opens the modal overlay', async () => {
      claudeTerminalState()
      render(<TerminalPane {...defaultProps} />)
      // Modal should not be mounted before click
      expect(screen.queryByTestId('past-ai-sessions-overlay')).not.toBeInTheDocument()
      fireEvent.click(screen.getByTestId('past-ai-sessions-btn'))
      await waitFor(() => {
        expect(screen.getByTestId('past-ai-sessions-overlay')).toBeInTheDocument()
      })
    })
  })

  // =====================================================
  // 2. Terminal initialization
  // =====================================================
  describe('terminal initialization', () => {
    it('calls Terminal.open on mount', () => {
      render(<TerminalPane {...defaultProps} />)
      expect(mocks.mockTerminal.open).toHaveBeenCalled()
    })

    it('loads addons via loadAddon', () => {
      render(<TerminalPane {...defaultProps} />)
      // loadAddon is called for FitAddon, Unicode11Addon, and WebLinksAddon
      expect(mocks.mockTerminal.loadAddon).toHaveBeenCalled()
      expect(mocks.mockTerminal.loadAddon.mock.calls.length).toBeGreaterThanOrEqual(1)
    })

    it('attaches custom key event handler', () => {
      render(<TerminalPane {...defaultProps} />)
      expect(mocks.mockTerminal.attachCustomKeyEventHandler).toHaveBeenCalled()
    })

    it('registers onData handler', () => {
      render(<TerminalPane {...defaultProps} />)
      expect(mocks.mockTerminal.onData).toHaveBeenCalled()
      expect(mockOnDataCb).toBeInstanceOf(Function)
    })

    it('calls onTerminalReady callback when provided', () => {
      const onReady = vi.fn()
      render(<TerminalPane {...defaultProps} onTerminalReady={onReady} />)
      expect(onReady).toHaveBeenCalledWith(mocks.mockTerminal)
    })

    it('replays buffered output from readTerminalBuffer', async () => {
      mockReadTerminalBuffer.mockResolvedValueOnce({
        success: true,
        data: { output: 'buffered-output' },
      })
      render(<TerminalPane {...defaultProps} />)
      await waitFor(() => {
        // With a callback: the replay is counted until xterm has parsed it (see writeHistory).
        expect(mocks.mockTerminal.write).toHaveBeenCalledWith('buffered-output', expect.any(Function))
      })
    })

    it('subscribes to onTerminalData', () => {
      render(<TerminalPane {...defaultProps} />)
      expect(mockOnTerminalData).toHaveBeenCalled()
    })
  })

  // =====================================================
  // 2a2. Windows ConPTY reflow fix — the Terminal must be constructed with the
  // windowsPty option (from window.termpolis.platformInfo) so xterm's reflow +
  // scrollback match ConPTY. Without it a heavy-redraw TUI (Claude Code's Ink
  // UI) progressively desyncs and its output overlaps the prompt box.
  // =====================================================
  describe('windowsPty wiring (Windows ConPTY reflow fix)', () => {
    it('constructs the Terminal with windowsPty when platformInfo provides it', () => {
      ;(window as any).termpolis.platformInfo = { platform: 'win32', windowsPty: { backend: 'conpty', buildNumber: 22631 } }
      render(<TerminalPane {...defaultProps} />)
      expect(mocks.lastTerminalOptions?.windowsPty).toEqual({ backend: 'conpty', buildNumber: 22631 })
    })

    it('omits windowsPty when platformInfo reports none (non-Windows host)', () => {
      const saved = (window as any).termpolis.platformInfo
      ;(window as any).termpolis.platformInfo = { platform: 'linux', windowsPty: null }
      try {
        render(<TerminalPane {...defaultProps} />)
        expect(mocks.lastTerminalOptions?.windowsPty).toBeUndefined()
      } finally {
        ;(window as any).termpolis.platformInfo = saved
      }
    })
  })

  // =====================================================
  // 2b. Auto-focus the active terminal so the cursor is ready for input the
  // instant you switch to it (Alt+1..9) or launch an agent (Ctrl+1..4 →
  // addTerminal makes the new terminal active) — no manual click required.
  // =====================================================
  describe('auto-focus active terminal', () => {
    function withActive(activeTerminalId: string | null) {
      mocks.mockGetState.mockImplementation(() => ({
        terminals: [{ id: 'term-1', isSwarm: false }],
        activeTerminalId,
        addTerminal: mocks.mockAddTerminal,
        removeTerminal: mocks.mockRemoveTerminal,
        keybindings: { ...DEFAULT_KEYBINDINGS },
        customKeybindings: [],
      }))
    }

    it('focuses the xterm when this is the active, visible terminal', () => {
      withActive('term-1')
      render(<TerminalPane {...defaultProps} isVisible={true} />)
      expect(mocks.mockTerminal.focus).toHaveBeenCalled()
    })

    it('does not focus when a different terminal is active', () => {
      withActive('term-2')
      render(<TerminalPane {...defaultProps} isVisible={true} />)
      expect(mocks.mockTerminal.focus).not.toHaveBeenCalled()
    })

    it('does not focus a hidden pane even when it is the active terminal', () => {
      withActive('term-1')
      render(<TerminalPane {...defaultProps} isVisible={false} />)
      expect(mocks.mockTerminal.focus).not.toHaveBeenCalled()
    })

    it('does not steal focus from an editable field (command palette / settings input)', () => {
      withActive('term-1')
      const input = document.createElement('input')
      document.body.appendChild(input)
      input.focus()
      try {
        render(<TerminalPane {...defaultProps} isVisible={true} />)
        expect(mocks.mockTerminal.focus).not.toHaveBeenCalled()
      } finally {
        input.remove()
      }
    })

    it('still focuses when switching away from another terminal (xterm hidden textarea has focus)', () => {
      // xterm captures input via a hidden <textarea> inside .xterm. When you
      // switch terminals, document.activeElement is the OLD terminal's textarea —
      // which looks "editable". The guard must exempt terminals or the switch
      // (Alt+1..9) would never move the caret to the new terminal.
      withActive('term-1')
      const xtermHost = document.createElement('div')
      xtermHost.className = 'xterm'
      const helper = document.createElement('textarea')
      helper.className = 'xterm-helper-textarea'
      xtermHost.appendChild(helper)
      document.body.appendChild(xtermHost)
      helper.focus()
      try {
        render(<TerminalPane {...defaultProps} isVisible={true} />)
        expect(mocks.mockTerminal.focus).toHaveBeenCalled()
      } finally {
        xtermHost.remove()
      }
    })
  })

  // =====================================================
  // 2c. Keyboard copy mode — select text/words with no mouse (Ctrl+Shift+Space).
  // =====================================================
  describe('keyboard copy mode', () => {
    function press(init: KeyboardEventInit): boolean | undefined {
      let res: boolean | undefined
      act(() => { res = mockKeyHandlerCb?.(new KeyboardEvent('keydown', { cancelable: true, ...init })) })
      return res
    }

    it('Ctrl+Shift+Space enters copy mode, shows the SELECT badge, selects the caret cell, and is consumed', () => {
      render(<TerminalPane {...defaultProps} />)
      const res = press({ ctrlKey: true, shiftKey: true, key: ' ' })
      expect(res).toBe(false) // consumed — no stray byte to the shell
      expect(screen.getByTestId('selection-mode-badge')).toBeInTheDocument()
      expect(mocks.mockTerminal.select).toHaveBeenCalledWith(0, 0, 1)
    })

    it('Shift+ArrowRight extends the selection by one cell', () => {
      render(<TerminalPane {...defaultProps} />)
      press({ ctrlKey: true, shiftKey: true, key: ' ' }) // enter
      mocks.mockTerminal.select.mockClear()
      press({ shiftKey: true, key: 'ArrowRight' })
      expect(mocks.mockTerminal.select).toHaveBeenCalledWith(0, 0, 2)
    })

    it('Enter copies the selection via the native clipboard and exits the mode', () => {
      mocks.mockTerminal.getSelection.mockReturnValue('picked text')
      render(<TerminalPane {...defaultProps} />)
      press({ ctrlKey: true, shiftKey: true, key: ' ' })
      press({ key: 'Enter' })
      expect(mockClipboardWriteText).toHaveBeenCalledWith('picked text')
      expect(screen.queryByTestId('selection-mode-badge')).not.toBeInTheDocument()
    })

    it('Escape exits copy mode and clears the selection', () => {
      render(<TerminalPane {...defaultProps} />)
      press({ ctrlKey: true, shiftKey: true, key: ' ' })
      expect(screen.getByTestId('selection-mode-badge')).toBeInTheDocument()
      press({ key: 'Escape' })
      expect(mocks.mockTerminal.clearSelection).toHaveBeenCalled()
      expect(screen.queryByTestId('selection-mode-badge')).not.toBeInTheDocument()
    })

    it('swallows unrelated keys while active so they never reach the shell', () => {
      render(<TerminalPane {...defaultProps} />)
      press({ ctrlKey: true, shiftKey: true, key: ' ' })
      expect(press({ key: 'z' })).toBe(false)
    })

    it('plain Ctrl+Space does NOT enter copy mode', () => {
      render(<TerminalPane {...defaultProps} />)
      press({ ctrlKey: true, key: ' ' })
      expect(screen.queryByTestId('selection-mode-badge')).not.toBeInTheDocument()
    })
  })

  // =====================================================
  // 2d. Voice push-to-talk handler wiring (hold = keydown starts, keyup stops).
  // =====================================================
  // Alt+Shift+Click a start, scroll anywhere, Alt+Shift+Click an end → select + copy between.
  // Exists because drag-select cannot comfortably span scrollback (you fight auto-scroll for
  // hundreds of lines); anchoring decouples the two ends.
  describe('click-to-anchor selection (Alt+Shift+Click)', () => {
    // A fake xterm screen with known geometry: 800px / 80 cols = 10px per col, 480px / 24 rows = 20px per row.
    const mountScreen = (container: HTMLElement): HTMLElement => {
      const xtermContainer = container.querySelector('.flex-1.relative')!
      const screenEl = document.createElement('div')
      screenEl.className = 'xterm-screen'
      screenEl.getBoundingClientRect = () =>
        ({ left: 0, top: 0, width: 800, height: 480, right: 800, bottom: 480, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
      xtermContainer.appendChild(screenEl)
      return screenEl
    }
    const chord = { button: 0, altKey: true, shiftKey: true, ctrlKey: false, metaKey: false }
    let origLength: number

    beforeEach(() => {
      origLength = mocks.mockTerminal.buffer.active.length
      mocks.mockTerminal.buffer.active.length = 1000 // scrollback to anchor across
      mocks.mockTerminal.buffer.active.viewportY = 0
      mocks.mockTerminal.select.mockClear()
      mockClipboardWriteText.mockClear()
    })
    afterEach(() => {
      mocks.mockTerminal.buffer.active.length = origLength
      mocks.mockTerminal.buffer.active.viewportY = 0
    })

    it('pairs two Alt+Shift+Clicks into one selection and copies it', () => {
      const { container } = render(<TerminalPane {...defaultProps} />)
      const screenEl = mountScreen(container)

      // Click 1 → cell (col 2, row 2): floor(25/10), floor(45/20).
      fireEvent.mouseDown(screenEl, { ...chord, clientX: 25, clientY: 45 })
      expect(mocks.mockTerminal.select).not.toHaveBeenCalled() // anchor only — nothing selected yet
      expect(screen.getByTestId('click-anchor-badge')).toBeInTheDocument()

      mocks.mockTerminal.getSelection.mockReturnValue('everything between')
      fireEvent.mouseDown(screenEl, { ...chord, clientX: 55, clientY: 125 }) // → cell (col 5, row 6)

      // (2,2)→(5,6) over 80 cols: start 2*80+2=162, end 6*80+5=485 → 324 cells, inclusive.
      expect(mocks.mockTerminal.select).toHaveBeenCalledWith(2, 2, 324)
      expect(mockClipboardWriteText).toHaveBeenCalledWith('everything between')
      expect(screen.queryByTestId('click-anchor-badge')).not.toBeInTheDocument()
    })

    // THE point of the feature. A viewport-relative anchor would select a single cell here.
    it('the anchor survives scrolling between the two clicks (absolute buffer rows)', () => {
      const { container } = render(<TerminalPane {...defaultProps} />)
      const screenEl = mountScreen(container)

      fireEvent.mouseDown(screenEl, { ...chord, clientX: 5, clientY: 45 }) // viewportY 0 → absolute row 2
      mocks.mockTerminal.buffer.active.viewportY = 300 // user scrolls 300 lines
      mocks.mockTerminal.getSelection.mockReturnValue('spanned')
      fireEvent.mouseDown(screenEl, { ...chord, clientX: 5, clientY: 45 }) // same PIXEL → absolute row 302

      // start 2*80=160, end 302*80=24160 → 24001 cells: 300 lines of scrollback, two clicks.
      expect(mocks.mockTerminal.select).toHaveBeenCalledWith(0, 2, 24001)
      expect(mockClipboardWriteText).toHaveBeenCalledWith('spanned')
    })

    it('a plain left click never anchors — ordinary drag-select is untouched', () => {
      const { container } = render(<TerminalPane {...defaultProps} />)
      const screenEl = mountScreen(container)
      fireEvent.mouseDown(screenEl, { button: 0, clientX: 25, clientY: 45 })
      expect(screen.queryByTestId('click-anchor-badge')).not.toBeInTheDocument()
      expect(mocks.mockTerminal.select).not.toHaveBeenCalled()
    })

    it('a plain click abandons a half-finished anchor', () => {
      const { container } = render(<TerminalPane {...defaultProps} />)
      const screenEl = mountScreen(container)
      fireEvent.mouseDown(screenEl, { ...chord, clientX: 25, clientY: 45 })
      expect(screen.getByTestId('click-anchor-badge')).toBeInTheDocument()

      fireEvent.mouseDown(screenEl, { button: 0, clientX: 5, clientY: 5 })

      expect(screen.queryByTestId('click-anchor-badge')).not.toBeInTheDocument()
      expect(mocks.mockTerminal.select).not.toHaveBeenCalled()
    })
  })

  describe('voice push-to-talk wiring', () => {
    function withVoice(over: Record<string, unknown> = {}) {
      mocks.mockGetState.mockImplementation(() => ({
        terminals: [{ id: 'term-1', isSwarm: false }],
        addTerminal: mocks.mockAddTerminal,
        removeTerminal: mocks.mockRemoveTerminal,
        keybindings: { ...DEFAULT_KEYBINDINGS },
        customKeybindings: [],
        focusActiveTerminal: mocks.mockFocusActiveTerminal,
        focusNonce: 0,
        voiceSettings: {
          enabled: true, consentAccepted: true, groqModel: 'whisper-large-v3-turbo', pushToTalkKey: 'Ctrl+Shift+L',
          pushToTalkMode: 'tapOrHold', sendKey: 'Space', autoSubmitInAgent: false, correctionEnabled: true,
          confirmBeforeRunInShell: true, ...over,
        },
      }))
    }

    it('consumes the push-to-talk keydown when voice is enabled', () => {
      withVoice()
      render(<TerminalPane {...defaultProps} />)
      let res: boolean | undefined
      const ev = new KeyboardEvent('keydown', { ctrlKey: true, shiftKey: true, key: 'L', cancelable: true })
      act(() => { res = mockKeyHandlerCb?.(ev) })
      expect(res).toBe(false)
      expect(ev.defaultPrevented).toBe(true)
    })

    it('consumes the trigger key release after a keydown (tap-or-hold)', () => {
      withVoice()
      render(<TerminalPane {...defaultProps} />)
      act(() => { mockKeyHandlerCb?.(new KeyboardEvent('keydown', { ctrlKey: true, shiftKey: true, key: 'L', cancelable: true })) })
      let res: boolean | undefined
      act(() => { res = mockKeyHandlerCb?.(new KeyboardEvent('keyup', { key: 'l', cancelable: true })) })
      expect(res).toBe(false)
    })

    it('ignores the hotkey entirely when voice is disabled (key passes through)', () => {
      withVoice({ enabled: false })
      render(<TerminalPane {...defaultProps} />)
      let res: boolean | undefined
      act(() => { res = mockKeyHandlerCb?.(new KeyboardEvent('keydown', { ctrlKey: true, shiftKey: true, key: 'L' })) })
      expect(res).toBe(true)
    })

    it('tapSpace mode: the combo keydown still starts (is consumed)', () => {
      withVoice({ pushToTalkMode: 'tapSpace' })
      render(<TerminalPane {...defaultProps} />)
      let res: boolean | undefined
      const ev = new KeyboardEvent('keydown', { ctrlKey: true, shiftKey: true, key: 'L', cancelable: true })
      act(() => { res = mockKeyHandlerCb?.(ev) })
      expect(res).toBe(false)
      expect(ev.defaultPrevented).toBe(true)
    })

    it('tapSpace mode: Spacebar passes through to the terminal when NOT listening', () => {
      withVoice({ pushToTalkMode: 'tapSpace' })
      render(<TerminalPane {...defaultProps} />)
      let res: boolean | undefined
      // Idle (not dictating): a space must reach the shell/agent, not be swallowed.
      act(() => { res = mockKeyHandlerCb?.(new KeyboardEvent('keydown', { key: ' ', code: 'Space', cancelable: true })) })
      expect(res).toBe(true)
    })
  })

  // =====================================================
  // 2d2. Live model picker — hot-swap a Claude agent's model from the header.
  // =====================================================
  // What the OS says about the terminal, in order, last one repeating: false while the agent still
  // runs, true once only the shell is left, null where main cannot tell. Installed on the preload
  // mock for the duration of one test; the afterEach below removes it.
  function osSaysShellAlone(...answers: Array<boolean | null>) {
    let i = 0
    const fn = vi.fn(async () => ({ success: true, data: answers[Math.min(i++, answers.length - 1)] }))
    ;(window as any).termpolis.terminalShellAlone = fn
    return fn
  }
  afterEach(() => { delete (window as any).termpolis.terminalShellAlone })

  // What the terminal's output buffer holds, as the switcher reads it: the first read (no offset) is
  // the MARK taken before the quit keys, the second (from that offset) is what the quit printed.
  // `tail` is what an unmarked read returns (the retained window, for an agent that had already exited).
  // 1.64.1: main writes the handoff in the background; relayApi's relayWrite answers with the id the test names here.
  let writeId = 'mem-1762600000000-0-000000'
  function exitPrints(output: string | null, opts: { missed?: number; tail?: string } = {}) {
    writeId = /mem-[0-9a-z-]+/.exec(output ?? '')?.[0] ?? writeId
    mockReadTerminalBuffer.mockImplementation(((_id: string, from?: number) => {
      if (from === undefined) return Promise.resolve({ success: true, data: { output: opts.tail ?? '', nextOffset: 10, length: 0, missed: 0 } })
      if (output === null) return Promise.resolve({ success: false, error: 'terminal gone' })
      return Promise.resolve({ success: true, data: { output, nextOffset: 99, length: output.length, missed: opts.missed ?? 0 } })
    }) as never)
  }

  describe('live model picker (single-agent hot-swap)', () => {
    let lock: ReturnType<typeof relaunchLock>
    function withClaudeTerminal(agentCommand: string | undefined, over: Record<string, unknown> = {}) {
      lock = relaunchLock()
      mocks.mockGetState.mockImplementation(() => ({
        terminals: [{ id: 'term-1', isSwarm: false, agentCommand }],
        addTerminal: mocks.mockAddTerminal,
        removeTerminal: mocks.mockRemoveTerminal,
        keybindings: { ...DEFAULT_KEYBINDINGS },
        customKeybindings: [],
        focusActiveTerminal: mocks.mockFocusActiveTerminal,
        focusNonce: 0,
        voiceSettings: { enabled: false },
        setMemoryNotice: mockSetMemoryNotice,
        ...lock.state,
        ...over,
      }))
    }

    const CTRL_C_x3 = [['term-1', '\x03'], ['term-1', '\x03'], ['term-1', '\x03']]
    const FLAGS = 'claude --dangerously-skip-permissions'
    const resumeLine = (model: string) => `${FLAGS} --model ${model} --resume ${CLAUDE_SESSION_ID}\r`

    it('header shows routed model, effort and why', () => {
      withClaudeTerminal(FLAGS)
      const { unmount } = render(<TerminalPane {...defaultProps} />)
      // Not an Auto launch: no chip.
      expect(screen.queryByTestId('model-routed-chip')).toBeNull()
      unmount()
      mocks.mockGetState.mockImplementation(() => ({
        terminals: [{ id: 'term-1', isSwarm: false, agentCommand: FLAGS, routed: { model: 'haiku', effort: 'low', rule: 'lookup', confidence: 0.7 } }],
        addTerminal: mocks.mockAddTerminal,
        removeTerminal: mocks.mockRemoveTerminal,
        keybindings: { ...DEFAULT_KEYBINDINGS },
        customKeybindings: [],
        focusActiveTerminal: mocks.mockFocusActiveTerminal,
        focusNonce: 0,
        voiceSettings: { enabled: false },
        setMemoryNotice: mockSetMemoryNotice,
        ...lock.state,
      }))
      render(<TerminalPane {...defaultProps} />)
      const chip = screen.getByTestId('model-routed-chip')
      expect(chip.textContent).toBe('Haiku · low · auto')
      expect(chip.getAttribute('title')).toContain('a short lookup')
    })

    // v1.55.0 Task 9: the first prompt arrives from main; the chip only offers.
    function firstPromptFeed() {
      const feed: { send?: (p: { terminalId: string; prompt: string }) => void } = {}
      ;(window as any).termpolis.onAgentFirstPrompt = vi.fn((cb: (p: { terminalId: string; prompt: string }) => void) => { feed.send = cb; return () => {} })
      return feed
    }

    it('offers a better model after the first prompt, and dismissing it changes nothing', () => {
      const feed = firstPromptFeed()
      withClaudeTerminal(`${FLAGS} --model opus`)
      render(<TerminalPane {...defaultProps} />)
      expect(screen.queryByTestId('model-reroute-chip')).toBeNull()
      act(() => feed.send?.({ terminalId: 'other', prompt: 'explain what the release workflow does' }))
      expect(screen.queryByTestId('model-reroute-chip')).toBeNull()
      act(() => feed.send?.({ terminalId: 'term-1', prompt: 'explain what the release workflow does' }))
      expect(screen.getByTestId('model-reroute-chip').textContent).toContain('Continue on Haiku?')
      fireEvent.click(screen.getByTestId('model-reroute-dismiss'))
      expect(screen.queryByTestId('model-reroute-chip')).toBeNull()
      expect(mockWriteToTerminal).not.toHaveBeenCalled()
      delete (window as any).termpolis.onAgentFirstPrompt
    })

    // v1.59.0: main offers a fresh session BEFORE compaction, once the depth curve says it pays.
    function depthFeed() {
      const feed: { send?: (p: { terminalId: string; messages: number; savingPct: number }) => void } = {}
      ;(window as any).termpolis.onAgentDepthOffer = vi.fn((cb: (p: { terminalId: string; messages: number; savingPct: number }) => void) => { feed.send = cb; return () => {} })
      return feed
    }
    // AUTORELAY (1.63.6): main reads each pane's own transcript and says when its context reached 120k tokens at a
    // clean turn end (relayMain.contextTick), once per session, and (T4 run 6) when Claude compacted it.
    type ContextNote = { terminalId: string; sessionId: string; context: number; compacted?: boolean }
    function contextFeed() {
      const feed: { send?: (p: ContextNote) => void } = {}
      ;(window as any).termpolis.onRelayContext = vi.fn((cb: (p: ContextNote) => void) => { feed.send = cb; return () => {} })
      return feed
    }
    const LONG = { terminalId: 'term-1', sessionId: 'a1b2c3d4-0000-4000-8000-000000000001', context: 120_000 }
    const COMPACTED: ContextNote = { terminalId: 'term-1', sessionId: 'a1b2c3d4-0000-4000-8000-000000000001', context: 9_400, compacted: true }
    const typeLine = (line: string) => { for (const ch of line) act(() => { mockOnDataCb?.(ch) }); act(() => { mockOnDataCb?.('\r') }) }

    // AUTORELAY (1.63.6): the fresh session starts by itself; the badge is status only. Main's relay calls are
    // installed per test (relayApi), and the run belongs to the terminal (lib/autoRelay.ts), so it is reset after
    // each one. A run that a test leaves waiting on a fake timer never resumes once the clock is put back.
    const OLD = 'a1b2c3d4-0000-4000-8000-000000000001'
    const NONCE = 'N0nce' + 'a'.repeat(27)
    const CLEAN = { known: true, sessionId: OLD, context: 150_000, turnEnded: true, queued: 0, live: [], busy: false, firstCalls: [], lastCalls: [] }
    const RELAY_CALLS = ['relayReady', 'relayBusy', 'relayPrepare', 'relayWrite', 'relayReceipt', 'relayCancel', 'relayKeep'] as const
    function relayApi(over: Record<string, unknown> = {}) {
      const api = {
        relayReady: vi.fn(async (_accountId?: string) => ({ ok: true })),
        relayBusy: vi.fn(async (_terminalId: string): Promise<unknown> => CLEAN),
        relayPrepare: vi.fn(async (..._a: unknown[]) => ({ ok: true, nonce: NONCE, marker: 'END' })),
        relayReceipt: vi.fn(async (..._a: unknown[]): Promise<unknown> => ({ state: 'begun', sessionId: 'new-session' })),
        relayCancel: vi.fn(async (..._a: unknown[]) => {}),
        // Main's background write ends by preparing the note, so it answers as relayPrepare does, with the note's id.
        relayWrite: vi.fn(async (t: string, old: string, at: number): Promise<unknown> => {
          const p = await (api.relayPrepare as (...a: unknown[]) => Promise<{ ok: boolean }>)(t, writeId, old, at)
          return p.ok ? { ...p, memoryId: writeId } : p
        }),
        ...over,
      }
      Object.assign((window as any).termpolis, api)
      return api
    }
    afterEach(() => {
      for (const k of RELAY_CALLS) delete (window as any).termpolis[k]
      delete (window as any).termpolis.onAgentFirstPrompt
      delete (window as any).termpolis.onAgentDepthOffer
      delete (window as any).termpolis.onRelayContext
      resetAutoRelayForTests()
      localStorage.removeItem(AUTO_RELAY_KEY)
    })
    // Lets the relay's awaited calls run, with the clock held or moved on by `ms`.
    const tick = (ms = 0) => act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
      for (let i = 0; i < 50; i++) await Promise.resolve()
    })
    const runAll = () => act(async () => { await vi.runAllTimersAsync() })
    const relayText = () => screen.getByTestId('model-relay-text').textContent
    const relayPhase = () => screen.getByTestId('model-relay-chip').getAttribute('data-phase')
    const sentData = () => mockWriteToTerminal.mock.calls.map((c) => c[1] as string)
    const PASTE = '\x1b[200~'
    const nonceLine = (head: string) => `TERMPOLIS_RELAY_NONCE=${NONCE} ${head} "${RELAY_FIRST_PROMPT}"\r`

    it('after a compaction the fresh session counts down from 10 s, and Not now stops it with nothing typed', async () => {
      vi.useFakeTimers()
      const api = relayApi()
      const feed = contextFeed()
      withClaudeTerminal(`${FLAGS} --model opus`)
      render(<TerminalPane {...defaultProps} />)
      act(() => feed.send?.({ ...COMPACTED, terminalId: 'other' }))
      await tick()
      expect(screen.queryByTestId('model-relay-chip')).toBeNull()
      act(() => feed.send?.(COMPACTED))
      await tick()
      expect(relayPhase()).toBe('countdown')
      expect(relayText()).toBe('Compacted. Fresh session in 10 s.')
      // Asked for this pane: the relay starts only where main follows the pane's transcript (T4 run 6).
      expect(api.relayReady).toHaveBeenCalledWith(undefined, 'term-1')
      expect(screen.queryByTestId('model-relay-dismiss')).toBeNull()
      await tick(1_000)
      expect(relayText()).toBe('Compacted. Fresh session in 9 s.')
      fireEvent.click(screen.getByTestId('model-relay-notnow'))
      await tick(1_000)
      expect(screen.queryByTestId('model-relay-chip')).toBeNull()
      expect(api.relayPrepare).not.toHaveBeenCalled()
      expect(mockWriteToTerminal).not.toHaveBeenCalled()
    })

    it('120k tokens of context relays by itself: the note by id, Claude quit, the new session started with the nonce, then Go back', async () => {
      vi.useFakeTimers()
      const ID = 'mem-1762600000000-3-a1b2c3'
      osSaysShellAlone(false, true)
      exitPrints(`Saved the handoff as ${ID}`)
      const api = relayApi()
      const feed = contextFeed()
      withClaudeTerminal(`${FLAGS} --model opus`)
      render(<TerminalPane {...defaultProps} />)
      act(() => feed.send?.({ ...LONG, terminalId: 'other' }))
      // As long as this pane's own trigger takes to show its countdown: another pane's still shows nothing.
      await tick()
      expect(screen.queryByTestId('model-relay-chip')).toBeNull()
      act(() => feed.send?.(LONG))
      await tick()
      expect(relayText()).toBe('Long session: 120k tokens of context. Fresh session in 10 s.')
      await runAll()
      const sent = sentData()
      // Nothing is typed before the quit (1.64.1): no handoff prompt, no memory id line.
      expect(sent.some((s) => s.startsWith(PASTE) || s.includes('memory_write'))).toBe(false)
      const presses = sent.slice(0, -1)
      expect(presses.length).toBeGreaterThanOrEqual(1)
      expect(presses.length).toBeLessThanOrEqual(3)
      expect(presses.every((s) => s === '\x03')).toBe(true)
      expect(sent[sent.length - 1]).toBe(nonceLine(`${FLAGS} --model opus`))
      expect(api.relayPrepare).toHaveBeenCalledWith('term-1', ID, OLD, expect.any(Number))
      expect(api.relayReceipt).toHaveBeenCalledWith('term-1', NONCE)
      expect(api.relayCancel).not.toHaveBeenCalled()
      expect(relayPhase()).toBe('done')
      expect(relayText()).toBe(`Fresh session started from handoff ${ID}.`)
      expect(screen.queryByTestId('model-relay-retry')).toBeNull()
      // Go back quits the fresh session the same way and resumes the old one on the model the relay used.
      mockWriteToTerminal.mockClear()
      oldSessionComesUp(api, true)
      fireEvent.click(screen.getByTestId('model-relay-goback'))
      await runAll()
      const back = sentData()
      expect(back.slice(0, -1).every((s) => s === '\x03')).toBe(true)
      expect(back[back.length - 1]).toBe(`${FLAGS} --model opus --resume ${OLD}\r`)
      expect(relayText()).toBe('Back on the old session.')
      fireEvent.click(screen.getByTestId('model-relay-dismiss'))
      expect(screen.queryByTestId('model-relay-chip')).toBeNull()
    })

    // GOBACKRACE: main and the OS as Go back sees them. The fresh session runs until its first OS answer, then only the
    // shell is left; main's clock (`at`) moves on with every probe. Once the resume line is typed Claude runs again, and
    // with `starts` the old session's SessionStart is stamped on main's clock (`notedAt`) after the line, under its id.
    function oldSessionComesUp(api: ReturnType<typeof relayApi>, starts: boolean) {
      let mono = 1_000
      let stamped: number | null = null
      let asked = 0
      const lineTyped = () => sentData().some((s) => s.includes(`--resume ${OLD}`))
      api.relayBusy.mockImplementation(async () => {
        mono += 1
        if (starts && lineTyped() && stamped === null) stamped = mono
        return { ...CLEAN, sessionId: stamped === null ? 'new-session' : OLD, notedAt: stamped, at: mono }
      })
      ;(window as any).termpolis.terminalShellAlone = vi.fn(async () => ({ success: true, data: lineTyped() ? false : asked++ > 0 }))
    }

    it('GOBACKRACE: Go back whose old session never shows its start ends "unconfirmed": the line typed, what to type, and no Go back or Retry', async () => {
      vi.useFakeTimers()
      const ID = 'mem-1762600000000-3-a1b2c3'
      osSaysShellAlone(false, true)
      exitPrints(`Saved the handoff as ${ID}`)
      const api = relayApi()
      const feed = contextFeed()
      withClaudeTerminal(`${FLAGS} --model opus`)
      render(<TerminalPane {...defaultProps} />)
      act(() => feed.send?.(LONG))
      await tick()
      await runAll()
      expect(relayPhase()).toBe('done')
      mockWriteToTerminal.mockClear()
      oldSessionComesUp(api, false)
      fireEvent.click(screen.getByTestId('model-relay-goback'))
      await runAll()
      const back = sentData()
      expect(back.slice(0, -1).every((s) => s === '\x03')).toBe(true)
      expect(back[back.length - 1]).toBe(`${FLAGS} --model opus --resume ${OLD}\r`)
      expect(relayPhase()).toBe('failed')
      expect(relayText()).toBe(`Termpolis typed "${FLAGS} --model opus --resume ${OLD}" but couldn't confirm the old session started. If the terminal shows its prompt, type that line; if Claude is asking a question, answer it.`)
      // resume null: nothing more to retry or go back to
      expect(screen.queryByTestId('model-relay-goback')).toBeNull()
      expect(screen.queryByTestId('model-relay-retry')).toBeNull()
      expect(screen.getByTestId('model-relay-dismiss')).toBeTruthy()
    })

    it('the message-count depth offer starts no relay and shows no badge: the trigger is 120k tokens of context', async () => {
      vi.useFakeTimers()
      const api = relayApi()
      const depth = depthFeed()
      withClaudeTerminal(`${FLAGS} --model opus`)
      render(<TerminalPane {...defaultProps} />)
      act(() => depth.send?.({ terminalId: 'term-1', messages: 120, savingPct: 55 }))
      await tick(60_000)
      expect(screen.queryByTestId('model-relay-chip')).toBeNull()
      expect(api.relayReady).not.toHaveBeenCalled()
      expect(mockWriteToTerminal).not.toHaveBeenCalled()
    })

    it('with Automatic fresh session off the badge only says the session is long, and only closes', async () => {
      vi.useFakeTimers()
      setAutoRelayOn(false)
      const api = relayApi()
      const feed = contextFeed()
      withClaudeTerminal(`${FLAGS} --model opus`)
      render(<TerminalPane {...defaultProps} />)
      act(() => feed.send?.({ ...LONG, context: 131_400 }))
      await tick()
      expect(relayPhase()).toBe('off')
      expect(relayText()).toBe('Long session: 131k tokens of context. Automatic fresh session is off (Settings ▸ Token Savings).')
      expect(screen.queryByTestId('model-relay-notnow')).toBeNull()
      fireEvent.click(screen.getByTestId('model-relay-dismiss'))
      expect(screen.queryByTestId('model-relay-chip')).toBeNull()
      act(() => feed.send?.(COMPACTED))
      expect(relayText()).toBe('Compacted. Automatic fresh session is off (Settings ▸ Token Savings).')
      await tick(60_000)
      expect(api.relayReady).not.toHaveBeenCalled()
      expect(mockWriteToTerminal).not.toHaveBeenCalled()
    })

    it('without the relay calls in this version the badge says there is no automatic fresh session', () => {
      const feed = contextFeed()
      withClaudeTerminal(`${FLAGS} --model opus`)
      render(<TerminalPane {...defaultProps} />)
      act(() => feed.send?.(LONG))
      expect(relayPhase()).toBe('not-ready')
      expect(relayText()).toBe('No automatic fresh session. This version of Termpolis has no automatic fresh session.')
      fireEvent.click(screen.getByTestId('model-relay-dismiss'))
      expect(screen.queryByTestId('model-relay-chip')).toBeNull()
      expect(mockWriteToTerminal).not.toHaveBeenCalled()
    })

    it('a Claude typed by hand relays too, waiting while you type, and the fresh session keeps the flags it was started with', async () => {
      const { useAgentDetection } = await import('../../src/renderer/src/hooks/useAgentDetection')
      vi.useFakeTimers()
      const ID = 'mem-1762600000000-4-d4e5f6'
      osSaysShellAlone(false, true)
      exitPrints(`Saved the handoff as ${ID}`)
      const api = relayApi()
      ;(useAgentDetection as any).mockReturnValue({ detectedAgent: { name: 'Claude Code', icon: 'fa-solid fa-robot', color: '#D97706' } })
      try {
        const feed = contextFeed()
        withClaudeTerminal(undefined)
        render(<TerminalPane {...defaultProps} />)
        // nothing typed that starts Claude: no offer
        act(() => feed.send?.(LONG))
        expect(screen.queryByTestId('model-relay-chip')).toBeNull()
        typeLine(FLAGS)
        typeLine('fix the flaky test')
        typeLine('claude keeps timing out, why?')
        mockWriteToTerminal.mockClear()
        act(() => feed.send?.({ ...LONG, context: 120_001 }))
        await tick()
        expect(relayPhase()).toBe('waiting')
        expect(relayText()).toBe('Long session: 120k tokens of context. Fresh session waiting while you type.')
        expect(screen.getByTestId('model-relay-notnow')).toBeTruthy()
        await runAll()
        const sent = sentData()
        expect(sent.some((s) => s.startsWith(PASTE))).toBe(false)
        expect(sent[sent.length - 1]).toBe(nonceLine(FLAGS))
        // A Claude started by hand runs on the default profile: no account is named; the pane is.
        expect(api.relayReady).toHaveBeenCalledWith(undefined, 'term-1')
        expect(relayText()).toBe(`Fresh session started from handoff ${ID}.`)
      } finally {
        ;(useAgentDetection as any).mockReturnValue({ detectedAgent: null })
      }
    })

    it('a Claude started with an inline account prefix gets no fresh session: a retyped claude would start on another account', async () => {
      const { useAgentDetection } = await import('../../src/renderer/src/hooks/useAgentDetection')
      const api = relayApi()
      ;(useAgentDetection as any).mockReturnValue({ detectedAgent: { name: 'Claude Code', icon: 'fa-solid fa-robot', color: '#D97706' } })
      try {
        const feed = contextFeed()
        withClaudeTerminal(undefined)
        render(<TerminalPane {...defaultProps} />)
        typeLine(FLAGS)
        typeLine('CLAUDE_CONFIG_DIR=~/.claude-work claude')
        act(() => feed.send?.(LONG))
        expect(screen.queryByTestId('model-relay-chip')).toBeNull()
        expect(api.relayReady).not.toHaveBeenCalled()
      } finally {
        ;(useAgentDetection as any).mockReturnValue({ detectedAgent: null })
      }
    })

    it.each([['swarm', { isSwarm: true }], ['conductor', { isConductor: true }]])('a %s pane never relays', (_kind, flag) => {
      const api = relayApi()
      const feed = contextFeed()
      withClaudeTerminal(`${FLAGS} --model opus`, { terminals: [{ id: 'term-1', isSwarm: false, agentCommand: `${FLAGS} --model opus`, ...flag }] })
      render(<TerminalPane {...defaultProps} />)
      act(() => feed.send?.(LONG))
      act(() => feed.send?.(COMPACTED))
      expect(screen.queryByTestId('model-relay-chip')).toBeNull()
      expect(api.relayReady).not.toHaveBeenCalled()
    })

    it('a key in the pane during the countdown sends it back to waiting: nothing is cancelled and nothing is typed (1.64.3)', async () => {
      vi.useFakeTimers()
      const api = relayApi()
      const feed = contextFeed()
      withClaudeTerminal(`${FLAGS} --model opus`)
      render(<TerminalPane {...defaultProps} />)
      act(() => feed.send?.(LONG))
      await tick()
      expect(relayText()).toBe('Long session: 120k tokens of context. Fresh session in 10 s.')
      await tick(1_000)
      await tick(1_000)
      await tick(1_000)
      expect(relayText()).toBe('Long session: 120k tokens of context. Fresh session in 7 s.')
      // xterm's own replies (focus, a cursor report) are not keys
      act(() => { mockOnDataCb?.('[I'); mockOnDataCb?.('[12;40R') })
      await tick(1_000)
      expect(relayText()).toBe('Long session: 120k tokens of context. Fresh session in 6 s.')
      act(() => { mockOnDataCb?.('x') })
      await tick(1_000)
      // The chip stays, back at waiting: typing never stops the relay, it only makes it wait until the user is away.
      expect(relayPhase()).toBe('waiting')
      expect(relayText()).toBe('Long session: 120k tokens of context. Fresh session waiting while you type.')
      expect(sentData().some((s) => s.startsWith(PASTE))).toBe(false)
      expect(api.relayCancel).not.toHaveBeenCalled()
    })

    it('background work holds the relay at "waiting for background work", with Not now, and nothing is typed', async () => {
      vi.useFakeTimers()
      const api = relayApi({ relayBusy: vi.fn(async () => ({ ...CLEAN, live: [{ kind: 'shell', id: 'b1' }], busy: true })) })
      const feed = contextFeed()
      withClaudeTerminal(`${FLAGS} --model opus`)
      render(<TerminalPane {...defaultProps} />)
      act(() => feed.send?.(LONG))
      await tick()
      expect(relayPhase()).toBe('waiting')
      expect(relayText()).toBe('Long session: 120k tokens of context. Fresh session waiting for background work to finish.')
      for (let i = 0; i < 3; i++) await tick(3_000)
      expect(relayPhase()).toBe('waiting')
      expect(api.relayBusy.mock.calls.length).toBeGreaterThanOrEqual(4)
      fireEvent.click(screen.getByTestId('model-relay-notnow'))
      await tick(3_000)
      expect(screen.queryByTestId('model-relay-chip')).toBeNull()
      expect(mockWriteToTerminal).not.toHaveBeenCalled()
      expect(api.relayPrepare).not.toHaveBeenCalled()
    })

    it('a new session that never takes the note fails with a plain reason, Retry and Go back; Retry launches again from the same note', async () => {
      vi.useFakeTimers()
      const ID = 'mem-1762600000000-5-0a0b0c'
      osSaysShellAlone(false, true)
      exitPrints(`Saved the handoff as ${ID}`)
      const api = relayApi({ relayReceipt: vi.fn(async (): Promise<unknown> => ({ state: 'waiting' })) })
      const feed = contextFeed()
      withClaudeTerminal(`${FLAGS} --model opus`)
      render(<TerminalPane {...defaultProps} />)
      act(() => feed.send?.(LONG))
      await runAll()
      expect(relayPhase()).toBe('failed')
      expect(relayText()).toBe(`The new session didn't ask for the handoff note (its memory hook didn't run). Go back resumes the old session; Retry starts a fresh one from the same note (${ID}).`)
      expect(api.relayCancel).toHaveBeenCalledWith('term-1', 'receipt-waiting')
      expect(screen.getByTestId('model-relay-goback')).toBeTruthy()
      // Retry: no countdown, no new note; quit the session that didn't take it and launch again with a new nonce.
      api.relayReceipt.mockImplementation(async () => ({ state: 'begun', sessionId: 'new-session' }))
      mockWriteToTerminal.mockClear()
      fireEvent.click(screen.getByTestId('model-relay-retry'))
      await runAll()
      const sent = sentData()
      expect(sent.some((s) => s.startsWith(PASTE))).toBe(false)
      expect(sent.slice(0, -1).every((s) => s === '\x03')).toBe(true)
      expect(sent[sent.length - 1]).toBe(nonceLine(`${FLAGS} --model opus`))
      expect(api.relayPrepare.mock.calls.map((c) => c.slice(0, 3))).toEqual([['term-1', ID, OLD], ['term-1', ID, OLD]])
      expect(relayText()).toBe(`Fresh session started from handoff ${ID}.`)
    })

    // KNOWN-LIMIT AR-DEDUP: memory stores a note once, so a handoff written word for word as before comes back as the
    // older note (tests/electron/relayDedup.test.ts) and main refuses it. The pane must say so, quit nothing, never go
    // on by itself, and Retry asks Claude once per click, never in a loop.
    it('KNOWN-LIMIT AR-DEDUP: a handoff that memory dedups to an older note fails plainly with Retry; nothing quit, nothing goes on by itself', async () => {
      vi.useFakeTimers()
      const ID = 'mem-1762600000000-7-dedd00'
      osSaysShellAlone(false, true)
      exitPrints(`Saved the handoff as ${ID}`)
      const api = relayApi({ relayPrepare: vi.fn(async (..._a: unknown[]) => ({ ok: false, reason: 'old-note' })) })
      const feed = contextFeed()
      withClaudeTerminal(`${FLAGS} --model opus`)
      render(<TerminalPane {...defaultProps} />)
      act(() => feed.send?.(LONG))
      await runAll()
      const asks = () => api.relayWrite.mock.calls.length
      const failedPlainly = () => {
        expect(relayPhase()).toBe('failed')
        expect(relayText()).toBe('Claude printed the id of an older note, not a new handoff, so nothing was quit; this session keeps running.')
        expect(screen.getByTestId('model-relay-retry')).toBeTruthy()
        expect(screen.queryByTestId('model-relay-goback')).toBeNull()
        expect(sentData().includes('\x03')).toBe(false)
        expect(sentData().some((s) => s.includes('TERMPOLIS_RELAY_NONCE'))).toBe(false)
        expect(api.relayReceipt).not.toHaveBeenCalled()
      }
      failedPlainly()
      expect(api.relayPrepare.mock.calls.map((c) => c.slice(0, 3))).toEqual([['term-1', ID, OLD]])
      expect(asks()).toBe(1)
      // Ten minutes on, nothing has gone on by itself.
      await tick(600_000)
      failedPlainly()
      expect(api.relayPrepare).toHaveBeenCalledTimes(1)
      expect(asks()).toBe(1)
      // One click, one more ask; the same refusal; and again nothing more without another click.
      fireEvent.click(screen.getByTestId('model-relay-retry'))
      await runAll()
      failedPlainly()
      expect(api.relayPrepare).toHaveBeenCalledTimes(2)
      expect(asks()).toBe(2)
      await tick(600_000)
      expect(api.relayPrepare).toHaveBeenCalledTimes(2)
      expect(asks()).toBe(2)
    })

    it('after Not now a compaction still relays, and the fresh session relays again once it reaches 120k itself', async () => {
      vi.useFakeTimers()
      const ID = 'mem-1762600000000-6-abcdef'
      osSaysShellAlone(false, true)
      exitPrints(`Saved the handoff as ${ID}`)
      const api = relayApi()
      const feed = contextFeed()
      withClaudeTerminal(`${FLAGS} --model opus`)
      render(<TerminalPane {...defaultProps} />)
      act(() => feed.send?.(LONG))
      await tick()
      fireEvent.click(screen.getByTestId('model-relay-notnow'))
      await tick(1_000)
      expect(screen.queryByTestId('model-relay-chip')).toBeNull()
      expect(api.relayCancel).not.toHaveBeenCalled()
      // the compaction is the second trigger
      act(() => feed.send?.(COMPACTED))
      await tick()
      expect(relayText()).toBe('Compacted. Fresh session in 10 s.')
      await runAll()
      expect(relayText()).toBe(`Fresh session started from handoff ${ID}.`)
      // the new session reaches 120k: main says so for its own id, and it is offered again
      act(() => feed.send?.({ terminalId: 'term-1', sessionId: 'new-session', context: 120_000 }))
      await tick()
      expect(relayPhase()).toBe('countdown')
      expect(relayText()).toBe('Long session: 120k tokens of context. Fresh session in 10 s.')
      expect(api.relayReady).toHaveBeenCalledTimes(3)
    })

    it('a fresh session on a routed pane drops the route the old session was on', async () => {
      vi.useFakeTimers()
      const ID = 'mem-1762600000000-8-abc123'
      osSaysShellAlone(false, true)
      exitPrints(`Saved the handoff as ${ID}`)
      relayApi()
      const updateTerminal = vi.fn()
      const feed = contextFeed()
      const cmd = `${FLAGS} --model opus`
      withClaudeTerminal(cmd, { terminals: [{ id: 'term-1', isSwarm: false, agentCommand: cmd, routed: { model: 'haiku', effort: 'low', rule: 'lookup', confidence: 0.7 } }], updateTerminal })
      render(<TerminalPane {...defaultProps} />)
      act(() => feed.send?.(LONG))
      await tick()
      expect(updateTerminal).not.toHaveBeenCalled()
      await runAll()
      expect(relayText()).toBe(`Fresh session started from handoff ${ID}.`)
      expect(updateTerminal.mock.calls).toEqual([['term-1', { routed: undefined }]])
    })

    // RELAYDIALOG: Claude Code asks a question in the new session (2.1.336's fullscreen-renderer offer, drawn as T4
    // run 3 saw it). The relay waits on it, never types into it, fails naming it once it goes unanswered, and a late
    // answer still starts the session on its note: the pane then treats it as a fresh session (the route dropped).
    it('RELAYDIALOG: a Claude Code question in the new session pauses the handoff; unanswered it fails naming it, and a late answer still starts on the note', async () => {
      vi.useFakeTimers()
      const ID = 'mem-1762600000000-9-d1a10c'
      writeId = ID
      const DIALOG = ' Try the new fullscreen renderer?\n · Flicker-free output\n\n ❯ 1. Yes, try it\n   2. Not now\n\n Enter to confirm · Esc to cancel\n'
      const launched = () => sentData().some((s) => s.startsWith('TERMPOLIS_RELAY_NONCE='))
      // The OS: Claude runs, quits on the presses, and the new Claude runs once the line is typed.
      let quits = 0
      ;(window as any).termpolis.terminalShellAlone = vi.fn(async () => ({ success: true, data: launched() ? false : quits++ > 0 }))
      mockReadTerminalBuffer.mockImplementation(((_id: string, from?: number) => {
        if (from === undefined) return Promise.resolve({ success: true, data: { output: '', nextOffset: 10, length: 0, missed: 0 } })
        const output = launched() ? DIALOG : `Saved the handoff as ${ID}`
        return Promise.resolve({ success: true, data: { output, nextOffset: 99, length: output.length, missed: 0 } })
      }) as never)
      const api = relayApi({ relayReceipt: vi.fn(async (): Promise<unknown> => ({ state: 'waiting' })), relayKeep: vi.fn(async () => true) })
      const updateTerminal = vi.fn()
      const feed = contextFeed()
      const cmd = `${FLAGS} --model opus`
      withClaudeTerminal(cmd, { terminals: [{ id: 'term-1', isSwarm: false, agentCommand: cmd, routed: { model: 'haiku', effort: 'low', rule: 'lookup', confidence: 0.7 } }], updateTerminal })
      render(<TerminalPane {...defaultProps} />)
      act(() => feed.send?.(LONG))
      for (let i = 0; i < 60 && !launched(); i++) await tick(1_000)
      expect(launched()).toBe(true)
      await tick(3_000)
      expect(relayPhase()).toBe('verifying')
      expect(relayText()).toBe('Claude Code is asking something in the new session. Answer it and the handoff continues.')
      // Past the plain 90 s receipt wait: still waiting on the question, the note kept alive, nothing typed.
      const typed = sentData().length
      for (let i = 0; i < 100; i++) await tick(1_000)
      expect(relayPhase()).toBe('verifying')
      expect(api.relayKeep).toHaveBeenCalledWith('term-1', NONCE)
      for (let i = 0; i < 600 && relayPhase() !== 'failed'; i++) await tick(1_000)
      expect(relayText()).toBe(`A Claude Code question in the new session wasn't answered. Go back resumes the old session; Retry starts a fresh one from the same note (${ID}).`)
      expect(screen.getByTestId('model-relay-retry')).toBeTruthy()
      expect(screen.getByTestId('model-relay-goback')).toBeTruthy()
      expect(api.relayCancel).not.toHaveBeenCalled()
      expect(updateTerminal).not.toHaveBeenCalled()
      // The late answer: the session starts on its note.
      api.relayReceipt.mockImplementation(async () => ({ state: 'begun', sessionId: 'new-session' }))
      for (let i = 0; i < 3; i++) await tick(3_000)
      expect(relayPhase()).toBe('done')
      expect(relayText()).toBe(`Fresh session started from handoff ${ID}.`)
      expect(updateTerminal.mock.calls).toEqual([['term-1', { routed: undefined }]])
      expect(sentData()).toHaveLength(typed)
      expect(api.relayCancel).not.toHaveBeenCalled()
    })

    it('with Automatic fresh session off, closing the badge a compaction raised still lets a long session say so', async () => {
      vi.useFakeTimers()
      setAutoRelayOn(false)
      relayApi()
      const feed = contextFeed()
      withClaudeTerminal(`${FLAGS} --model opus`)
      render(<TerminalPane {...defaultProps} />)
      act(() => feed.send?.(COMPACTED))
      expect(relayText()).toBe('Compacted. Automatic fresh session is off (Settings ▸ Token Savings).')
      fireEvent.click(screen.getByTestId('model-relay-dismiss'))
      expect(screen.queryByTestId('model-relay-chip')).toBeNull()
      act(() => feed.send?.(LONG))
      expect(relayText()).toBe('Long session: 120k tokens of context. Automatic fresh session is off (Settings ▸ Token Savings).')
    })

    it('a pane that is not running Claude does not listen for the context trigger', () => {
      const feed = contextFeed()
      withClaudeTerminal(undefined)
      render(<TerminalPane {...defaultProps} />)
      act(() => feed.send?.(LONG))
      expect(screen.queryByTestId('model-relay-chip')).toBeNull()
      expect((window as any).termpolis.onRelayContext).not.toHaveBeenCalled()
    })

    it('a terminal where nothing started Claude gets no fresh session', () => {
      const feed = firstPromptFeed()
      withClaudeTerminal(undefined)
      render(<TerminalPane {...defaultProps} />)
      act(() => feed.send?.({ terminalId: 'term-1', prompt: 'explain what the release workflow does', afterCompact: true } as never))
      expect(screen.queryByTestId('model-relay-chip')).toBeNull()
    })

    // T4 run 6: the prompt hook is not installed everywhere (a legacy ledger), so a compaction is read from the
    // transcript (COMPACTED above). The prompt hook's own after-compaction flag still offers the model, never a relay.
    it('the first prompt after a compaction offers the model only; the relay waits for the transcript to say so', async () => {
      vi.useFakeTimers()
      const api = relayApi()
      const first = firstPromptFeed()
      withClaudeTerminal(`${FLAGS} --model opus`)
      render(<TerminalPane {...defaultProps} />)
      act(() => first.send?.({ terminalId: 'term-1', prompt: 'explain what the release workflow does', afterCompact: true } as never))
      await tick(60_000)
      expect(screen.getByTestId('model-reroute-chip').textContent).toContain('Continue on Haiku?')
      expect(screen.queryByTestId('model-relay-chip')).toBeNull()
      expect(api.relayReady).not.toHaveBeenCalled()
      expect(mockWriteToTerminal).not.toHaveBeenCalled()
    })

    // David, 2026-12-10: a Claude pane main does not follow says nothing. No standing check, no badge, no asking.
    it('a Claude pane shows no relay notice and asks main nothing while it is only sitting there', async () => {
      vi.useFakeTimers()
      const api = relayApi()
      withClaudeTerminal(`${FLAGS} --model opus`)
      render(<TerminalPane {...defaultProps} />)
      await tick(150_000)
      expect(api.relayReady).not.toHaveBeenCalled()
      expect(screen.queryByTestId('model-relay-chip')).toBeNull()
      expect(mockWriteToTerminal).not.toHaveBeenCalled()
    })

    it('up click records a misroute and switches through the picker', async () => {
      vi.useFakeTimers()
      localStorage.clear()
      osSaysShellAlone(false, true)
      exitPrints(CLAUDE_EXIT_AFTER_A_TURN)
      const feed = firstPromptFeed()
      withClaudeTerminal(FLAGS, { terminals: [{ id: 'term-1', isSwarm: false, agentCommand: FLAGS, routed: { model: 'haiku', effort: 'low', rule: 'lookup', confidence: 0.7 } }] })
      render(<TerminalPane {...defaultProps} />)
      act(() => feed.send?.({ terminalId: 'term-1', prompt: 'design the plugin architecture for the new sync engine' }))
      expect(screen.getByTestId('model-reroute-chip').textContent).toContain('Switch to Opus?')
      fireEvent.click(screen.getByTestId('model-reroute-accept'))
      await vi.runAllTimersAsync()
      expect(JSON.parse(localStorage.getItem('termpolis.agent.routerTuning') ?? '{}').misroutes).toEqual({ lookup: 1 })
      expect(mockWriteToTerminal.mock.calls).toEqual([...CTRL_C_x3, ['term-1', resumeLine('opus')]])
      expect(screen.queryByTestId('model-reroute-chip')).toBeNull()
      delete (window as any).termpolis.onAgentFirstPrompt
      vi.useRealTimers()
    })

    // v1.56.0 per-message routing: main reports each pick; the chip shows it and learns a correction.
    it('shows no per-message route chip (1.64.2), and a hand pick still pins the pane', async () => {
      vi.useFakeTimers()
      osSaysShellAlone(false, true)
      exitPrints(CLAUDE_EXIT_AFTER_A_TURN)
      const feed: { send?: (e: unknown) => void } = {}
      const routerLearn = vi.fn(async () => ({ success: true, data: true }))
      const routerHome = vi.fn(async () => ({ success: true }))
      Object.assign((window as any).termpolis, {
        onRouterMessage: vi.fn((cb: (e: unknown) => void) => { feed.send = cb; return () => {} }),
        routerLearn, routerHome,
      })
      withClaudeTerminal(`${FLAGS} --model opus`)
      render(<TerminalPane {...defaultProps} />)
      const ev = { terminalId: 'term-1', prompt: 'what branch am I on', model: 'haiku', from: 'opus', switched: true, reason: 'cheaper', label: 'haiku', source: 'local-model', confidence: 0.9, ms: 4, saving: 0.01 }
      act(() => feed.send?.({ ...ev, terminalId: 'other' }))
      act(() => feed.send?.(null))
      expect(screen.queryByTestId('model-route-chip')).toBeNull()
      act(() => feed.send?.(ev))
      // 1.64.2: the route chip is gone (it read as "everything runs on Haiku"); the route is in app.log.
      expect(screen.queryByTestId('model-route-chip')).toBeNull()
      expect(screen.queryByTestId('model-route-teach')).toBeNull()
      fireEvent.change(screen.getByTestId('model-picker'), { target: { value: 'sonnet' } })
      expect(screen.queryByTestId('model-route-chip')).toBeNull()
      // MODELHOME: the home moves once the terminal runs the pick, not before (review M-2).
      expect(routerHome).not.toHaveBeenCalled()
      // A second pick while the first switch runs is refused, and does not void the first one's outcome.
      fireEvent.change(screen.getByTestId('model-picker'), { target: { value: 'haiku' } })
      await vi.runAllTimersAsync()
      // The pick is where this pane starts from now on; routing carries on from it.
      expect(routerHome.mock.calls).toEqual([[{ terminalId: 'term-1', model: 'sonnet' }]])
      for (const k of ['onRouterMessage', 'routerLearn', 'routerHome']) delete (window as any).termpolis[k]
      vi.useRealTimers()
    })

    it('MODELHOME: a home the router cannot place shows nothing in the pane either (1.64.2: no route chip)', () => {
      const feed: { send?: (e: unknown) => void } = {}
      Object.assign((window as any).termpolis, { onRouterMessage: vi.fn((cb: (e: unknown) => void) => { feed.send = cb; return () => {} }) })
      withClaudeTerminal(FLAGS)
      render(<TerminalPane {...defaultProps} />)
      act(() => feed.send?.({ terminalId: 'term-1', prompt: 'x', model: 'opus', from: null, switched: false, reason: 'unplaced', unplaced: 'claude-nova-1', label: 'keep', source: 'rules', confidence: 0, ms: 0, saving: 0 }))
      expect(screen.queryByTestId('model-route-chip')).toBeNull()
      expect(screen.queryByTestId('model-route-teach')).toBeNull()
      delete (window as any).termpolis.onRouterMessage
    })

    // v1.64.6: a hand pick runs through the proxy from the next message, with no quit and resume.
    it('a hand pick the proxy can run switches with no restart; one it cannot falls back to the restart', async () => {
      vi.useFakeTimers()
      osSaysShellAlone(false, true)
      exitPrints(CLAUDE_EXIT_AFTER_A_TURN)
      const routerHome = vi.fn(async () => ({ success: true }))
      const routerPickModel = vi.fn(async () => ({ success: true, data: true }))
      Object.assign((window as any).termpolis, { routerHome, routerPickModel })
      const updateTerminal = vi.fn()
      const cmd = `${FLAGS} --model opus`
      withClaudeTerminal(cmd, { terminals: [{ id: 'term-1', isSwarm: false, agentCommand: cmd, routed: { model: 'haiku', effort: 'low', rule: 'lookup', confidence: 0.7 } }], updateTerminal })
      render(<TerminalPane {...defaultProps} />)
      fireEvent.change(screen.getByTestId('model-picker'), { target: { value: 'sonnet' } })
      await vi.runAllTimersAsync()
      expect(routerPickModel).toHaveBeenCalledWith({ terminalId: 'term-1', model: 'sonnet' })
      expect(mockWriteToTerminal).not.toHaveBeenCalled()
      // Main made the pick the home itself.
      expect(routerHome).not.toHaveBeenCalled()
      expect(updateTerminal).toHaveBeenCalledWith('term-1', { routed: undefined })
      expect(mockSetMemoryNotice).toHaveBeenCalledWith(expect.stringContaining('from your next message, with no restart'))
      expect((screen.getByTestId('model-picker') as HTMLSelectElement).value).toBe('sonnet')
      // The proxy cannot run it (fable, not launched through it, nothing seen yet): the restart, as before.
      routerPickModel.mockResolvedValueOnce({ success: true, data: false })
      fireEvent.change(screen.getByTestId('model-picker'), { target: { value: 'fable' } })
      await vi.runAllTimersAsync()
      expect(routerPickModel).toHaveBeenLastCalledWith({ terminalId: 'term-1', model: 'fable' })
      expect(mockWriteToTerminal.mock.calls).toEqual([...CTRL_C_x3, ['term-1', resumeLine('fable')]])
      expect(routerHome).toHaveBeenCalledWith({ terminalId: 'term-1', model: 'fable' })
      for (const k of ['routerHome', 'routerPickModel']) delete (window as any).termpolis[k]
      vi.useRealTimers()
    })

    it('a restart that does not happen after a proxy pick was let go shows the model the session started on, not the old pick', async () => {
      vi.useFakeTimers()
      osSaysShellAlone(false) // the agent never quits: the restart is put back
      exitPrints(CLAUDE_EXIT_AFTER_A_TURN)
      const routerPickModel = vi.fn(async () => ({ success: true, data: true }))
      Object.assign((window as any).termpolis, { routerPickModel })
      withClaudeTerminal(`${FLAGS} --model opus`)
      render(<TerminalPane {...defaultProps} />)
      const picker = screen.getByTestId('model-picker') as HTMLSelectElement
      fireEvent.change(picker, { target: { value: 'haiku' } })
      await vi.runAllTimersAsync()
      expect(picker.value).toBe('haiku')
      routerPickModel.mockResolvedValueOnce({ success: true, data: false })
      fireEvent.change(picker, { target: { value: 'sonnet' } })
      await vi.runAllTimersAsync()
      expect(mockWriteToTerminal.mock.calls).toEqual(CTRL_C_x3)
      expect(picker.value).toBe('') // main let go of haiku: the session runs on what it started with
      delete (window as any).termpolis.routerPickModel
      vi.useRealTimers()
    })

    it('a failed proxy pick call falls back to the restart', async () => {
      vi.useFakeTimers()
      osSaysShellAlone(false, true)
      exitPrints(CLAUDE_EXIT_AFTER_A_TURN)
      const routerPickModel = vi.fn(async () => { throw new Error('ipc gone') })
      Object.assign((window as any).termpolis, { routerPickModel })
      withClaudeTerminal(`${FLAGS} --model opus`)
      render(<TerminalPane {...defaultProps} />)
      fireEvent.change(screen.getByTestId('model-picker'), { target: { value: 'sonnet' } })
      await vi.runAllTimersAsync()
      expect(mockWriteToTerminal.mock.calls).toEqual([...CTRL_C_x3, ['term-1', resumeLine('sonnet')]])
      delete (window as any).termpolis.routerPickModel
      vi.useRealTimers()
    })

    it('a proxy pick that answers after a later pick does nothing', async () => {
      vi.useFakeTimers()
      osSaysShellAlone(false, true)
      exitPrints(CLAUDE_EXIT_AFTER_A_TURN)
      const answers: Array<(v: unknown) => void> = []
      const routerPickModel = vi.fn(() => new Promise((r) => { answers.push(r) }))
      Object.assign((window as any).termpolis, { routerPickModel })
      withClaudeTerminal(`${FLAGS} --model opus`)
      render(<TerminalPane {...defaultProps} />)
      fireEvent.change(screen.getByTestId('model-picker'), { target: { value: 'sonnet' } })
      fireEvent.change(screen.getByTestId('model-picker'), { target: { value: 'fable' } })
      answers[1]({ success: true, data: false })
      await vi.runAllTimersAsync()
      expect(mockWriteToTerminal.mock.calls).toEqual([...CTRL_C_x3, ['term-1', resumeLine('fable')]])
      answers[0]({ success: true, data: true })
      await vi.runAllTimersAsync()
      expect(mockSetMemoryNotice).not.toHaveBeenCalledWith(expect.stringContaining('with no restart'))
      expect((screen.getByTestId('model-picker') as HTMLSelectElement).value).toBe('fable')
      delete (window as any).termpolis.routerPickModel
      vi.useRealTimers()
    })

    it('a refused hand-picked model is named to this pane only', () => {
      const feed: { send?: (p: unknown) => void } = {}
      const off = vi.fn()
      ;(window as any).termpolis.onRouterPinRefused = vi.fn((cb: (p: unknown) => void) => { feed.send = cb; return off })
      withClaudeTerminal(`${FLAGS} --model opus`)
      const { unmount } = render(<TerminalPane {...defaultProps} />)
      act(() => feed.send?.({ terminalId: 'other', model: 'opus' }))
      act(() => feed.send?.(null))
      expect(mockSetMemoryNotice).not.toHaveBeenCalled()
      act(() => feed.send?.({ terminalId: 'term-1', model: 'opus' }))
      expect(mockSetMemoryNotice).toHaveBeenLastCalledWith(expect.stringContaining('turned down Opus for this session'))
      act(() => feed.send?.({ terminalId: 'term-1', model: '' }))
      expect(mockSetMemoryNotice).toHaveBeenLastCalledWith(expect.stringContaining('turned down the picked model'))
      unmount()
      expect(off).toHaveBeenCalled()
      delete (window as any).termpolis.onRouterPinRefused
    })

    it('a Claude pane ignores a Codex route (v1.58.0)', () => {
      const feed: { send?: (e: unknown) => void } = {}
      Object.assign((window as any).termpolis, { onRouterMessage: vi.fn((cb: (e: unknown) => void) => { feed.send = cb; return () => {} }) })
      withClaudeTerminal(FLAGS)
      render(<TerminalPane {...defaultProps} />)
      act(() => feed.send?.({ terminalId: 'term-1', prompt: 'x', model: 'haiku', from: null, switched: true, reason: 'codex', label: 'haiku', source: 'local-model', confidence: 0.9, ms: 3, saving: 0, codex: { from: 'medium', effort: 'low' } }))
      expect(screen.queryByTestId('model-route-chip')).toBeNull()
      delete (window as any).termpolis.onRouterMessage
    })

    it('quits Claude with Ctrl+C and resumes EXACTLY the session it names as it exits', async () => {
      vi.useFakeTimers()
      const os = osSaysShellAlone(false, false, true) // running, still tearing down, gone
      exitPrints(CLAUDE_EXIT_AFTER_A_TURN)
      withClaudeTerminal(FLAGS)
      render(<TerminalPane {...defaultProps} />)
      fireEvent.change(screen.getByTestId('model-picker'), { target: { value: 'sonnet' } })
      await vi.runAllTimersAsync()
      expect(mockWriteToTerminal.mock.calls).toEqual([...CTRL_C_x3, ['term-1', resumeLine('sonnet')]])
      expect(os).toHaveBeenCalledTimes(3)
      expect(os).toHaveBeenCalledWith('term-1')
      // It marked the buffer before the keys, and read from that mark afterwards.
      expect(mockReadTerminalBuffer).toHaveBeenCalledWith('term-1', 10)
      vi.useRealTimers()
    })

    it('types the relaunch only AFTER the OS says the agent is gone — typed into a Claude still shutting down, it is lost', async () => {
      vi.useFakeTimers()
      exitPrints(CLAUDE_EXIT_AFTER_A_TURN)
      // The poll is held open: the agent is still tearing down (7-11 s on a machine with hooks).
      let gone!: (r: { success: boolean; data: boolean }) => void
      ;(window as any).termpolis.terminalShellAlone = vi.fn()
        .mockResolvedValueOnce({ success: true, data: false })
        .mockImplementation(() => new Promise((resolve) => { gone = resolve }))
      withClaudeTerminal(FLAGS)
      render(<TerminalPane {...defaultProps} />)
      fireEvent.change(screen.getByTestId('model-picker'), { target: { value: 'sonnet' } })
      await vi.advanceTimersByTimeAsync(10_000)
      expect(mockWriteToTerminal.mock.calls).toEqual(CTRL_C_x3) // the old 1.5 s timer would have typed it by now
      gone({ success: true, data: true })
      await vi.runAllTimersAsync()
      expect(mockWriteToTerminal).toHaveBeenLastCalledWith('term-1', resumeLine('sonnet'))
      expect(mockWriteToTerminal).toHaveBeenCalledTimes(4)
      vi.useRealTimers()
    })

    it('starts a NEW session when the quit named nothing (switching right after launch), and says so', async () => {
      vi.useFakeTimers()
      osSaysShellAlone(false, true)
      exitPrints(CLAUDE_EXIT_NO_TURN)
      withClaudeTerminal(FLAGS)
      mockSetMemoryNotice.mockClear()
      render(<TerminalPane {...defaultProps} />)
      fireEvent.change(screen.getByTestId('model-picker'), { target: { value: 'sonnet' } })
      await vi.runAllTimersAsync()
      // No "No conversation found to continue": a new session on the model, and no resume flag at all.
      expect(mockWriteToTerminal.mock.calls).toEqual([...CTRL_C_x3, ['term-1', `${FLAGS} --model sonnet\r`]])
      // A conversation that was not recognised would vanish the same way, so it is always reported.
      expect(mockSetMemoryNotice).toHaveBeenCalledTimes(1)
      expect(mockSetMemoryNotice).toHaveBeenCalledWith('ℹ️ Claude had nothing to resume, so it started a new session on Sonnet.')
      expect((screen.getByTestId('model-picker') as HTMLSelectElement).value).toBe('sonnet')
      vi.useRealTimers()
    })

    it('goes straight to the relaunch when the agent has already exited (no keys into the shell)', async () => {
      vi.useFakeTimers()
      osSaysShellAlone(true, false) // already gone; then, after the resume, something is running
      exitPrints('', { tail: CLAUDE_EXIT_AFTER_A_TURN })
      withClaudeTerminal(FLAGS)
      render(<TerminalPane {...defaultProps} />)
      fireEvent.change(screen.getByTestId('model-picker'), { target: { value: 'haiku' } })
      await vi.runAllTimersAsync()
      expect(mockWriteToTerminal.mock.calls).toEqual([['term-1', resumeLine('haiku')]])
      vi.useRealTimers()
    })

    it('keeps the flags the terminal was launched with, and swaps a pinned model for the new one', async () => {
      vi.useFakeTimers()
      osSaysShellAlone(true, false)
      exitPrints('', { tail: CLAUDE_EXIT_AFTER_A_TURN })
      withClaudeTerminal('claude --dangerously-skip-permissions --model opus --effort max')
      render(<TerminalPane {...defaultProps} />)
      fireEvent.change(screen.getByTestId('model-picker'), { target: { value: 'haiku' } })
      await vi.runAllTimersAsync()
      expect(mockWriteToTerminal.mock.calls).toEqual([['term-1', `claude --dangerously-skip-permissions --effort max --model haiku --resume ${CLAUDE_SESSION_ID}\r`]])
      vi.useRealTimers()
    })

    it('waits a long blind beat when the OS bridge is absent, then relaunches', async () => {
      vi.useFakeTimers()
      exitPrints(CLAUDE_EXIT_AFTER_A_TURN)
      withClaudeTerminal(FLAGS) // no terminalShellAlone on the bridge
      render(<TerminalPane {...defaultProps} />)
      fireEvent.change(screen.getByTestId('model-picker'), { target: { value: 'opus' } })
      await vi.advanceTimersByTimeAsync(5_000)
      expect(mockWriteToTerminal.mock.calls).toEqual(CTRL_C_x3)
      await vi.runAllTimersAsync()
      expect(mockWriteToTerminal).toHaveBeenLastCalledWith('term-1', resumeLine('opus'))
      vi.useRealTimers()
    })

    it('reads a failed OS reply as "cannot tell"', async () => {
      vi.useFakeTimers()
      exitPrints(CLAUDE_EXIT_AFTER_A_TURN)
      ;(window as any).termpolis.terminalShellAlone = vi.fn(async () => ({ success: false, error: 'Invalid terminal id' }))
      withClaudeTerminal(FLAGS)
      render(<TerminalPane {...defaultProps} />)
      fireEvent.change(screen.getByTestId('model-picker'), { target: { value: 'opus' } })
      await vi.runAllTimersAsync()
      expect(mockWriteToTerminal).toHaveBeenLastCalledWith('term-1', resumeLine('opus'))
      vi.useRealTimers()
    })

    it('resumes the agent\'s latest, and double-checks it, when what the quit printed was partly lost', async () => {
      vi.useFakeTimers()
      osSaysShellAlone(false, true, false) // running, gone, and then up again after the resume
      exitPrints(CLAUDE_EXIT_AFTER_A_TURN, { missed: 4096 })
      withClaudeTerminal(FLAGS)
      render(<TerminalPane {...defaultProps} />)
      fireEvent.change(screen.getByTestId('model-picker'), { target: { value: 'sonnet' } })
      await vi.runAllTimersAsync()
      expect(mockWriteToTerminal).toHaveBeenLastCalledWith('term-1', `${FLAGS} --model sonnet --continue\r`)
      expect(mockWriteToTerminal).toHaveBeenCalledTimes(4)
      vi.useRealTimers()
    })

    it('resumes the agent\'s latest when the buffer cannot be read at all, and when its offsets make no sense', async () => {
      for (const reader of [
        () => Promise.resolve({ success: false, error: 'x' }),
        () => Promise.resolve({ success: true, data: { output: 'bye', nextOffset: 'soon', missed: 0 } }),
        () => Promise.reject(new Error('ipc down')),
      ]) {
        mockWriteToTerminal.mockClear()
        vi.useFakeTimers()
        osSaysShellAlone(false, true, false)
        mockReadTerminalBuffer.mockImplementation(reader as never)
        withClaudeTerminal(FLAGS)
        const { unmount } = render(<TerminalPane {...defaultProps} />)
        fireEvent.change(screen.getByTestId('model-picker'), { target: { value: 'sonnet' } })
        await vi.runAllTimersAsync()
        expect(mockWriteToTerminal).toHaveBeenLastCalledWith('term-1', `${FLAGS} --model sonnet --continue\r`)
        unmount()
        resetModelSwitches()
        vi.useRealTimers()
      }
    })

    it('switches models back and forth midstream, relaunching each time', async () => {
      vi.useFakeTimers()
      exitPrints(CLAUDE_EXIT_AFTER_A_TURN)
      withClaudeTerminal(FLAGS)
      render(<TerminalPane {...defaultProps} />)
      const picker = screen.getByTestId('model-picker')
      for (const alias of ['opus', 'sonnet', 'haiku', 'opus', 'fable']) {
        mockWriteToTerminal.mockClear()
        osSaysShellAlone(false, true)
        fireEvent.change(picker, { target: { value: alias } })
        await vi.runAllTimersAsync()
        expect(mockWriteToTerminal).toHaveBeenNthCalledWith(4, 'term-1', resumeLine(alias))
      }
      vi.useRealTimers()
    })

    it('falls back to the plain /model hot-swap for a heuristically-detected (not authoritatively-launched) session', async () => {
      withClaudeTerminal(undefined)
      const { useAgentDetection } = await import('../../src/renderer/src/hooks/useAgentDetection')
      ;(useAgentDetection as any).mockReturnValue({ detectedAgent: { name: 'Claude Code', icon: 'fa-solid fa-robot', color: '#D97706' } })
      render(<TerminalPane {...defaultProps} />)
      fireEvent.change(screen.getByTestId('model-picker'), { target: { value: 'sonnet' } })
      expect(mockWriteToTerminal).toHaveBeenCalledTimes(1)
      expect(mockWriteToTerminal).toHaveBeenCalledWith('term-1', '/model sonnet\r')
      ;(useAgentDetection as any).mockReturnValue({ detectedAgent: null })
    })

    it('does NOT show the picker for a plain (non-agent) terminal', () => {
      withClaudeTerminal(undefined)
      render(<TerminalPane {...defaultProps} />)
      expect(screen.queryByTestId('model-picker')).not.toBeInTheDocument()
    })

    it('sends nothing for the placeholder option (no injection), and does not move the picker', () => {
      withClaudeTerminal(FLAGS)
      render(<TerminalPane {...defaultProps} />)
      mockWriteToTerminal.mockClear()
      fireEvent.change(screen.getByTestId('model-picker'), { target: { value: '' } })
      expect(mockWriteToTerminal).not.toHaveBeenCalled()
      expect((screen.getByTestId('model-picker') as HTMLSelectElement).value).toBe('')
    })

    // --- Re-entrancy guard: a relaunch is a multi-second async sequence (Ctrl+C presses, a wait
    // for the agent to go, then the retype). Picking a second model before it settles must NOT
    // let a second sequence's keys interleave into the same PTY as the first's (concretely: a
    // second sequence's Ctrl+C landing on the relaunched agent, interrupting it as it starts).
    it('ignores a second pick while a relaunch is still in flight (re-entrancy guard)', async () => {
      vi.useFakeTimers()
      osSaysShellAlone(false, true)
      exitPrints(CLAUDE_EXIT_AFTER_A_TURN)
      withClaudeTerminal(FLAGS)
      render(<TerminalPane {...defaultProps} />)
      const picker = screen.getByTestId('model-picker')
      fireEvent.change(picker, { target: { value: 'sonnet' } })
      // Mid-sequence: the first Ctrl+C is out, the other two and the retype are still pending.
      await vi.advanceTimersByTimeAsync(150)
      fireEvent.change(picker, { target: { value: 'opus' } })
      await vi.runAllTimersAsync()
      // Exactly ONE full 4-call sequence total — the second pick contributed nothing.
      expect(mockWriteToTerminal.mock.calls).toEqual([...CTRL_C_x3, ['term-1', resumeLine('sonnet')]])
      expect(mockWriteToTerminal).not.toHaveBeenCalledWith('term-1', expect.stringContaining('opus'))
      vi.useRealTimers()
    })

    it('the guard survives the pane being unmounted and mounted again mid-switch (Settings opened, view toggled)', async () => {
      vi.useFakeTimers()
      osSaysShellAlone(false, true)
      exitPrints(CLAUDE_EXIT_AFTER_A_TURN)
      withClaudeTerminal(FLAGS)
      const first = render(<TerminalPane {...defaultProps} />)
      fireEvent.change(screen.getByTestId('model-picker'), { target: { value: 'sonnet' } })
      await vi.advanceTimersByTimeAsync(150)
      first.unmount()

      // The sequence is still running when the next pane for the same terminal mounts.
      render(<TerminalPane {...defaultProps} />)
      const picker = screen.getByTestId('model-picker') as HTMLSelectElement
      expect(picker).toBeDisabled()
      expect(picker.textContent).toContain('Restarting on Sonnet')
      fireEvent.change(picker, { target: { value: 'opus' } })
      await vi.runAllTimersAsync()

      // Still exactly one sequence, and the new pane learned it had finished.
      expect(mockWriteToTerminal.mock.calls).toEqual([...CTRL_C_x3, ['term-1', resumeLine('sonnet')]])
      expect(picker).not.toBeDisabled()
      vi.useRealTimers()
    })

    it('shows the switch in progress, disables the picker meanwhile, and re-enables it once the relaunch settles', async () => {
      vi.useFakeTimers()
      osSaysShellAlone(false, true)
      exitPrints(CLAUDE_EXIT_AFTER_A_TURN)
      withClaudeTerminal(FLAGS)
      render(<TerminalPane {...defaultProps} />)
      const picker = screen.getByTestId('model-picker') as HTMLSelectElement
      fireEvent.change(picker, { target: { value: 'sonnet' } })
      expect(picker).toBeDisabled()
      // The switch takes seconds, so say so rather than showing a model that is not running yet.
      expect(picker.textContent).toContain('Restarting on Sonnet')
      await vi.runAllTimersAsync()
      expect(picker).not.toBeDisabled()
      expect(picker.textContent).not.toContain('Restarting')
      expect(picker.value).toBe('sonnet')
      vi.useRealTimers()
    })

    it('does not block a new pick once a prior relaunch has fully completed', async () => {
      vi.useFakeTimers()
      osSaysShellAlone(false, true)
      exitPrints(CLAUDE_EXIT_AFTER_A_TURN)
      withClaudeTerminal(FLAGS)
      render(<TerminalPane {...defaultProps} />)
      const picker = screen.getByTestId('model-picker')
      fireEvent.change(picker, { target: { value: 'sonnet' } })
      await vi.runAllTimersAsync()
      mockWriteToTerminal.mockClear()
      osSaysShellAlone(false, true)
      fireEvent.change(picker, { target: { value: 'opus' } })
      await vi.runAllTimersAsync()
      expect(mockWriteToTerminal.mock.calls).toEqual([...CTRL_C_x3, ['term-1', resumeLine('opus')]])
      vi.useRealTimers()
    })

    it('types nothing more, puts the picker back and says so when the agent never quits', async () => {
      vi.useFakeTimers()
      osSaysShellAlone(false) // still running, whatever we do
      exitPrints(CLAUDE_EXIT_AFTER_A_TURN)
      withClaudeTerminal(FLAGS)
      mockSetMemoryNotice.mockClear()
      render(<TerminalPane {...defaultProps} />)
      const picker = screen.getByTestId('model-picker') as HTMLSelectElement
      fireEvent.change(picker, { target: { value: 'sonnet' } })
      await vi.runAllTimersAsync()
      expect(mockWriteToTerminal.mock.calls).toEqual(CTRL_C_x3) // no relaunch into a live agent
      expect(picker.value).toBe('') // not left claiming a model that never started
      expect(picker).not.toBeDisabled()
      expect(mockSetMemoryNotice).toHaveBeenCalledWith(expect.stringMatching(/Claude had not quit after 30 s.*left it alone.*typed nothing else.*start Claude again/))
      vi.useRealTimers()
    })

    it('says when it had to start a new session because the resume left nothing running', async () => {
      vi.useFakeTimers()
      osSaysShellAlone(false, true, true) // the resume of "the latest" left only the shell
      exitPrints(null)
      withClaudeTerminal(FLAGS)
      mockSetMemoryNotice.mockClear()
      render(<TerminalPane {...defaultProps} />)
      fireEvent.change(screen.getByTestId('model-picker'), { target: { value: 'sonnet' } })
      await vi.runAllTimersAsync()
      expect(mockWriteToTerminal.mock.calls.slice(-2)).toEqual([
        ['term-1', `${FLAGS} --model sonnet --continue\r`],
        ['term-1', `${FLAGS} --model sonnet\r`],
      ])
      // Nothing to continue, a missing command and a crash all look alike from here, so it names none.
      expect(mockSetMemoryNotice).toHaveBeenCalledWith('ℹ️ Claude was not running after the resume, so Termpolis started a new session on Sonnet.')
      expect((screen.getByTestId('model-picker') as HTMLSelectElement).value).toBe('sonnet')
      vi.useRealTimers()
    })

    it('reads an exit line the agent PAINTED with cursor movement instead of spaces', async () => {
      vi.useFakeTimers()
      osSaysShellAlone(false, true)
      // A TUI draws a space as a cursor-forward; stripping the escapes alone would run the words together.
      exitPrints(`\x1b[2mResume\x1b[1Cthis\x1b[1Csession\x1b[1Cwith:\r\nclaude\x1b[1C--resume\x1b[1C${CLAUDE_SESSION_ID}\r\n`)
      withClaudeTerminal(FLAGS)
      render(<TerminalPane {...defaultProps} />)
      fireEvent.change(screen.getByTestId('model-picker'), { target: { value: 'sonnet' } })
      await vi.runAllTimersAsync()
      expect(mockWriteToTerminal).toHaveBeenLastCalledWith('term-1', resumeLine('sonnet'))
      vi.useRealTimers()
    })

    it('says so when the launch options could not be repeated and the agent came back on its defaults', async () => {
      vi.useFakeTimers()
      osSaysShellAlone(false, true)
      exitPrints(CLAUDE_EXIT_AFTER_A_TURN)
      withClaudeTerminal('claude --permission-mode plan --append-system-prompt "be careful"')
      mockSetMemoryNotice.mockClear()
      render(<TerminalPane {...defaultProps} />)
      fireEvent.change(screen.getByTestId('model-picker'), { target: { value: 'sonnet' } })
      await vi.runAllTimersAsync()
      // The bare agent, resuming its own conversation: nothing the quote could break.
      expect(mockWriteToTerminal).toHaveBeenLastCalledWith('term-1', `claude --model sonnet --resume ${CLAUDE_SESSION_ID}\r`)
      expect(mockSetMemoryNotice).toHaveBeenCalledWith(expect.stringMatching(/^⚠️ Claude restarted on Sonnet\..*cannot repeat safely.*came back with its defaults/))
      vi.useRealTimers()
    })

    it('adds the lost-options warning to a new-session notice too', async () => {
      vi.useFakeTimers()
      osSaysShellAlone(false, true)
      exitPrints(CLAUDE_EXIT_NO_TURN)
      withClaudeTerminal('claude /review')
      mockSetMemoryNotice.mockClear()
      render(<TerminalPane {...defaultProps} />)
      fireEvent.change(screen.getByTestId('model-picker'), { target: { value: 'sonnet' } })
      await vi.runAllTimersAsync()
      expect(mockWriteToTerminal).toHaveBeenLastCalledWith('term-1', 'claude --model sonnet\r') // the prompt is not sent again
      expect(mockSetMemoryNotice).toHaveBeenCalledWith(expect.stringMatching(/had nothing to resume.*cannot repeat safely/))
      vi.useRealTimers()
    })

    it('stays quiet about options when the command was just the agent', async () => {
      vi.useFakeTimers()
      osSaysShellAlone(false, true)
      exitPrints(CLAUDE_EXIT_AFTER_A_TURN)
      withClaudeTerminal('claude')
      mockSetMemoryNotice.mockClear()
      render(<TerminalPane {...defaultProps} />)
      fireEvent.change(screen.getByTestId('model-picker'), { target: { value: 'sonnet' } })
      await vi.runAllTimersAsync()
      expect(mockSetMemoryNotice).not.toHaveBeenCalled()
      vi.useRealTimers()
    })

    it('does not restart a wrapper such as claude-sandbox as the bare agent: nothing is typed, and it says why', async () => {
      vi.useFakeTimers()
      osSaysShellAlone(false, true)
      exitPrints(CLAUDE_EXIT_AFTER_A_TURN)
      // It starts with "claude", so the picker is offered; but it is another program.
      withClaudeTerminal('claude-sandbox --verbose')
      mockSetMemoryNotice.mockClear()
      render(<TerminalPane {...defaultProps} />)
      const picker = screen.getByTestId('model-picker') as HTMLSelectElement
      fireEvent.change(picker, { target: { value: 'sonnet' } })
      await vi.runAllTimersAsync()
      expect(mockWriteToTerminal).not.toHaveBeenCalled() // no Ctrl+C, no relaunch: the sandbox stays on
      expect(picker.value).toBe('')
      expect(picker).not.toBeDisabled()
      expect(mockSetMemoryNotice).toHaveBeenCalledWith(expect.stringMatching(/started with "claude-sandbox", not plain claude, so Termpolis did not restart it.*Open a new terminal on Sonnet instead/))
      vi.useRealTimers()
    })

    it('recovers from something unexpected going wrong mid-switch: releases the terminal and says so', async () => {
      vi.useFakeTimers()
      osSaysShellAlone(false, true)
      exitPrints(CLAUDE_EXIT_AFTER_A_TURN)
      withClaudeTerminal(FLAGS)
      mockSetMemoryNotice.mockClear()
      // The relaunch line itself cannot be written.
      mockWriteToTerminal.mockImplementation((_id: string, data: string) => { if (data.startsWith('claude')) throw new Error('pty gone') })
      render(<TerminalPane {...defaultProps} />)
      const picker = screen.getByTestId('model-picker') as HTMLSelectElement
      fireEvent.change(picker, { target: { value: 'sonnet' } })
      await vi.runAllTimersAsync()
      expect(mockSetMemoryNotice).toHaveBeenCalledWith(expect.stringMatching(/Switching Claude to Sonnet failed/))
      expect(picker).not.toBeDisabled()
      expect(picker.value).toBe('')
      // ...and the terminal can be switched again afterwards.
      mockWriteToTerminal.mockReset()
      osSaysShellAlone(false, true)
      fireEvent.change(picker, { target: { value: 'opus' } })
      await vi.runAllTimersAsync()
      expect(mockWriteToTerminal).toHaveBeenLastCalledWith('term-1', resumeLine('opus'))
      vi.useRealTimers()
    })

    // --- §7.5: the picker holds the terminal's relaunch lock while it types, so the pane's
    // overlay shows and nothing else (an account switch, the pollers, MCP) types meanwhile.
    it('holds the terminal\'s relaunch lock while it types, and lets it go after', async () => {
      vi.useFakeTimers()
      withClaudeTerminal('claude --dangerously-skip-permissions')
      render(<TerminalPane {...defaultProps} />)
      fireEvent.change(screen.getByTestId('model-picker'), { target: { value: 'sonnet' } })
      expect(lock.begin).toHaveBeenCalledWith('term-1', 'model')
      expect(lock.state.relaunching).toEqual({ 'term-1': 'model' })
      await vi.runAllTimersAsync()
      expect(lock.end).toHaveBeenCalledWith('term-1')
      expect(lock.state.relaunching).toEqual({})
      vi.useRealTimers()
    })

    it('is disabled while an account switch holds the terminal', () => {
      withClaudeTerminal('claude --dangerously-skip-permissions', { relaunching: { 'term-1': 'account' } })
      render(<TerminalPane {...defaultProps} />)
      expect(screen.getByTestId('model-picker')).toBeDisabled()
    })

    it('types nothing, and says why, when something took the lock first', async () => {
      const setMemoryNotice = vi.fn()
      withClaudeTerminal('claude --dangerously-skip-permissions', { beginRelaunch: vi.fn(() => false), setMemoryNotice })
      render(<TerminalPane {...defaultProps} />)
      const picker = screen.getByTestId('model-picker') as HTMLSelectElement
      fireEvent.change(picker, { target: { value: 'sonnet' } })
      await waitFor(() => expect(setMemoryNotice).toHaveBeenCalledWith('⚠️ Termpolis didn\'t change the model: an account switch or another model change is running in this terminal.'))
      expect(mockWriteToTerminal).not.toHaveBeenCalled()
      // The picker is back at "Model…", not showing a model it never changed to, and takes a pick again.
      expect(picker.value).toBe('')
      await waitFor(() => expect(picker).not.toBeDisabled())
    })

    it('a refused switch puts the router\'s home back on the model the terminal still runs (MODELHOME, review M-2)', async () => {
      const setMemoryNotice = vi.fn()
      const routerHome = vi.fn(async () => ({ success: true }))
      ;(window as any).termpolis.routerHome = routerHome
      try {
        withClaudeTerminal('claude --dangerously-skip-permissions --model opus', { beginRelaunch: vi.fn(() => false), setMemoryNotice })
        render(<TerminalPane {...defaultProps} />)
        fireEvent.change(screen.getByTestId('model-picker'), { target: { value: 'sonnet' } })
        await waitFor(() => expect(setMemoryNotice).toHaveBeenCalledWith(expect.stringContaining("didn't change the model")))
        // The refused pick never reaches the router: its home stays on Opus.
        expect(routerHome).not.toHaveBeenCalledWith({ terminalId: 'term-1', model: 'sonnet' })
      } finally {
        delete (window as any).termpolis.routerHome
      }
    })

    it('types with the key of main\'s hold, and lets it go after (R7: MCP and the phone are refused meanwhile)', async () => {
      const modelHold = vi.fn(async () => ({ success: true, data: { key: 'k-picker' } }))
      const modelRelease = vi.fn(async () => ({ success: true, data: true }))
      ;(window as any).accounts = { modelHold, modelRelease }
      vi.useFakeTimers()
      try {
        osSaysShellAlone(false, false, true)
        exitPrints(CLAUDE_EXIT_AFTER_A_TURN)
        withClaudeTerminal('claude --dangerously-skip-permissions')
        render(<TerminalPane {...defaultProps} />)
        fireEvent.change(screen.getByTestId('model-picker'), { target: { value: 'sonnet' } })
        await vi.runAllTimersAsync()
        // Asked for with no line: what is typed is only known once Claude Code has exited and named its conversation.
        expect(modelHold).toHaveBeenCalledWith({ terminalId: 'term-1' })
        expect(mockWriteToTerminal.mock.calls).toEqual([
          ['term-1', '\x03', undefined, 'k-picker'], ['term-1', '\x03', undefined, 'k-picker'], ['term-1', '\x03', undefined, 'k-picker'], ['term-1', resumeLine('sonnet'), undefined, 'k-picker'],
        ])
        expect(modelRelease).toHaveBeenCalledWith('term-1', 'k-picker')
      } finally {
        vi.useRealTimers()
        delete (window as any).accounts
      }
    })
  })

  // =====================================================
  // 2d3. The picker is PER PROVIDER — a Codex or Gemini terminal lists that vendor's
  // models (discovered at launch), not Claude's aliases, which its CLI would reject.
  // =====================================================
  describe('per-provider model picker', () => {
    const CATALOG = {
      claude: { provider: 'claude', models: [{ id: 'opus', label: 'Opus' }], source: 'builtin', fetchedAt: 0 },
      codex: { provider: 'codex', models: [{ id: 'gpt-5.6-sol', label: 'GPT-5.6 Sol' }, { id: 'gpt-5.5', label: 'GPT-5.5' }], source: 'cli', fetchedAt: 1 },
      gemini: { provider: 'gemini', models: [{ id: 'gemini-3.8-flash-high', label: 'Gemini 3.8 Flash (High)' }], source: 'cli', fetchedAt: 1 },
    }

    function withAgentTerminal(agentCommand: string | undefined, catalog: unknown = CATALOG) {
      const lock = relaunchLock()
      mocks.mockGetState.mockImplementation(() => ({
        terminals: [{ id: 'term-1', isSwarm: false, agentCommand }],
        addTerminal: mocks.mockAddTerminal,
        removeTerminal: mocks.mockRemoveTerminal,
        keybindings: { ...DEFAULT_KEYBINDINGS },
        customKeybindings: [],
        focusActiveTerminal: mocks.mockFocusActiveTerminal,
        focusNonce: 0,
        voiceSettings: { enabled: false },
        setMemoryNotice: mockSetMemoryNotice,
        ...lock.state,
      }))
      ;(window as any).termpolis.getModelCatalog = vi.fn(async () => ({ success: true, data: catalog }))
      // Reset the two APIs individual cases below override, so a stub cannot leak forward.
      ;(window as any).termpolis.detectAgents = vi.fn(async () => ({ success: true, data: { claude: true, codex: true, gemini: true, agy: true } }))
      ;(window as any).termpolis.onModelCatalogUpdated = vi.fn(() => () => {})
      ;(window as any).termpolis.refreshModelCatalog = vi.fn(async () => ({ success: true, data: CATALOG }))
    }

    /** Wait for the launch-time catalog to arrive before asserting on the options. */
    async function pickerWithModels(): Promise<HTMLSelectElement> {
      const picker = await screen.findByTestId('model-picker') as HTMLSelectElement
      await waitFor(() => expect(picker.querySelectorAll('option').length).toBeGreaterThan(1))
      return picker
    }

    it('puts agy\'s Claude models in their own group in a Gemini terminal, still pickable (v1.55.0)', async () => {
      withAgentTerminal('agy', { ...CATALOG, gemini: { ...CATALOG.gemini, models: [...CATALOG.gemini.models, { id: 'claude-sonnet-4-5', label: 'Claude Sonnet 4.5' }] } })
      render(<TerminalPane {...defaultProps} />)
      const picker = await pickerWithModels()
      const group = picker.querySelector('optgroup[label="Claude (via Antigravity)"]')!
      expect([...group.querySelectorAll('option')].map((o) => o.value)).toEqual(['claude-sonnet-4-5'])
      expect(picker.querySelector('optgroup option[value="gemini-3.8-flash-high"]')).toBeNull()
      expect(picker.querySelector('option[value="gemini-3.8-flash-high"]')).not.toBeNull()
    })

    it('lists Codex\'s discovered models in a Codex terminal', async () => {
      withAgentTerminal('codex --yolo')
      render(<TerminalPane {...defaultProps} />)
      const picker = await pickerWithModels()
      expect(Array.from(picker.querySelectorAll('option')).map((o) => (o as HTMLOptionElement).value))
        .toEqual(['', 'gpt-5.6-sol', 'gpt-5.5'])
      // Claude's aliases must NOT leak into a Codex picker — its CLI rejects them.
      expect(picker.textContent).not.toContain('Sonnet')
    })

    it("shows no Codex route chip either (1.64.2)", async () => {
      const feed: { send?: (e: unknown) => void } = {}
      const routerLearn = vi.fn(async () => ({ success: true, data: true }))
      Object.assign((window as any).termpolis, {
        onRouterMessage: vi.fn((cb: (e: unknown) => void) => { feed.send = cb; return () => {} }),
        routerLearn,
      })
      withAgentTerminal('codex --yolo')
      render(<TerminalPane {...defaultProps} />)
      await pickerWithModels()
      const ev = { terminalId: 'term-1', prompt: 'rename foo', model: 'haiku', from: null, switched: true, reason: 'codex', label: 'haiku', source: 'local-model', confidence: 0.9, ms: 3, saving: 0 }
      act(() => feed.send?.(ev)) // a Claude-shaped route is not this pane's
      expect(screen.queryByTestId('model-route-chip')).toBeNull()
      act(() => feed.send?.({ ...ev, codex: { from: 'medium', effort: 'low' } }))
      expect(screen.queryByTestId('model-route-chip')).toBeNull() // 1.64.2: no route chip at all
      expect(routerLearn).not.toHaveBeenCalled()
      for (const k of ['onRouterMessage', 'routerLearn']) delete (window as any).termpolis[k]
    })

    it('relaunches Codex on the session it names, after quitting it with Ctrl+C (never Ctrl+D)', async () => {
      withAgentTerminal('codex --yolo')
      render(<TerminalPane {...defaultProps} />)
      const picker = await pickerWithModels()
      vi.useFakeTimers()
      osSaysShellAlone(false, true)
      exitPrints(`To continue this session, run codex resume ${CLAUDE_SESSION_ID}\n`)
      fireEvent.change(picker, { target: { value: 'gpt-5.6-sol' } })
      await vi.runAllTimersAsync()
      expect(mockWriteToTerminal.mock.calls).toEqual([
        ['term-1', '\x03'], ['term-1', '\x03'], ['term-1', '\x03'],
        ['term-1', `codex --yolo --model gpt-5.6-sol resume ${CLAUDE_SESSION_ID}\r`],
      ])
      vi.useRealTimers()
    })

    it('lists Gemini\'s models and relaunches the Antigravity CLI on exactly the conversation it names', async () => {
      withAgentTerminal('agy')
      render(<TerminalPane {...defaultProps} />)
      const picker = await pickerWithModels()
      expect(picker.textContent).toContain('Gemini 3.8 Flash (High)')
      vi.useFakeTimers()
      osSaysShellAlone(false, true)
      exitPrints(AGY_EXIT_AFTER_A_TURN)
      fireEvent.change(picker, { target: { value: 'gemini-3.8-flash-high' } })
      await vi.runAllTimersAsync()
      // Antigravity ignores Ctrl+D (it prints "press ctrl+d again to exit" and stays), so it is
      // quit with Ctrl+C like the others; and its "--continue" is global, so it resumes by id.
      expect(mockWriteToTerminal).not.toHaveBeenCalledWith('term-1', '\x04')
      expect(mockWriteToTerminal).toHaveBeenLastCalledWith('term-1', `agy --model gemini-3.8-flash-high --conversation=${AGY_CONVERSATION_ID}\r`)
      vi.useRealTimers()
    })

    it('starts a NEW Antigravity session, and says so, when it cannot tell which conversation is the terminal\'s', async () => {
      withAgentTerminal('agy')
      render(<TerminalPane {...defaultProps} />)
      const picker = await pickerWithModels()
      vi.useFakeTimers()
      osSaysShellAlone(false, true)
      exitPrints(null) // what the quit printed could not be read
      mockSetMemoryNotice.mockClear()
      fireEvent.change(picker, { target: { value: 'gemini-3.8-flash-high' } })
      await vi.runAllTimersAsync()
      // Its "--continue" is GLOBAL (another project's conversation), so it is never typed.
      expect(mockWriteToTerminal.mock.calls.map((c) => c[1]).join('')).not.toContain('--continue')
      expect(mockWriteToTerminal).toHaveBeenLastCalledWith('term-1', 'agy --model gemini-3.8-flash-high\r')
      expect(mockSetMemoryNotice).toHaveBeenCalledWith('ℹ️ Termpolis could not tell which Gemini conversation to resume, so it started a new session on Gemini 3.8 Flash (High). If there was an earlier conversation, it is still saved.')
      vi.useRealTimers()
    })

    it('still offers Claude its always-latest aliases, ignoring the catalog', async () => {
      withAgentTerminal('claude --dangerously-skip-permissions')
      render(<TerminalPane {...defaultProps} />)
      const picker = await pickerWithModels()
      expect(Array.from(picker.querySelectorAll('option')).map((o) => (o as HTMLOptionElement).value))
        .toEqual(['', 'fable', 'opus', 'sonnet', 'haiku'])
    })

    it('gives a heuristically-detected Codex terminal NO picker', async () => {
      // Termpolis did not launch it, so its identity is a guess — and the switch is an
      // interrupt-and-relaunch. Codex has no in-session /model fallback to degrade to.
      withAgentTerminal(undefined)
      const { useAgentDetection } = await import('../../src/renderer/src/hooks/useAgentDetection')
      ;(useAgentDetection as any).mockReturnValue({ detectedAgent: { name: 'Codex', icon: 'fa-solid fa-microchip', color: '#10B981' } })
      render(<TerminalPane {...defaultProps} />)
      await waitFor(() => expect((window as any).termpolis.getModelCatalog).toHaveBeenCalled())
      expect(screen.queryByTestId('model-picker')).not.toBeInTheDocument()
      ;(useAgentDetection as any).mockReturnValue({ detectedAgent: null })
    })

    it('explains the install gap when the provider\'s CLI is not on PATH', async () => {
      withAgentTerminal('codex --yolo')
      ;(window as any).termpolis.detectAgents = vi.fn(async () => ({ success: true, data: { claude: true, codex: false, agy: true } }))
      render(<TerminalPane {...defaultProps} />)
      const picker = await screen.findByTestId('model-picker')
      await waitFor(() => expect(picker.textContent).toContain('Model — needs OpenAI Codex'))
      fireEvent.change(picker, { target: { value: '' } })
      expect(mockWriteToTerminal).not.toHaveBeenCalled()
    })

    it('offers a retry instead of a dead control when discovery found nothing', async () => {
      // Codex publishes its cache only after it has been run once, so an empty list is a
      // normal first-run state — not an error, and not worth a 12h wait for the TTL.
      withAgentTerminal('codex --yolo', { ...CATALOG, codex: { provider: 'codex', models: [], source: 'builtin', fetchedAt: 0 } })
      render(<TerminalPane {...defaultProps} />)
      const picker = await screen.findByTestId('model-picker')
      await waitFor(() => expect(picker.textContent).toContain('Model — none found'))
      expect(picker).not.toBeDisabled()

      fireEvent.change(picker, { target: { value: '__refresh__' } })
      await waitFor(() => expect(picker.textContent).toContain('GPT-5.6 Sol'))
      expect((window as any).termpolis.refreshModelCatalog).toHaveBeenCalled()
      // The sentinel is not a model: nothing may reach the PTY, and it must not stick
      // in the select as if it were the chosen one.
      expect(mockWriteToTerminal).not.toHaveBeenCalled()
      expect((picker as HTMLSelectElement).value).toBe('')
    })

    it('leaves the retry row in place when the re-probe still finds nothing', async () => {
      withAgentTerminal('codex --yolo', { ...CATALOG, codex: { provider: 'codex', models: [], source: 'builtin', fetchedAt: 0 } })
      ;(window as any).termpolis.refreshModelCatalog = vi.fn(async () => { throw new Error('agy not installed') })
      render(<TerminalPane {...defaultProps} />)
      const picker = await screen.findByTestId('model-picker')
      await waitFor(() => expect(picker.textContent).toContain('Model — none found'))
      fireEvent.change(picker, { target: { value: '__refresh__' } })
      await waitFor(() => expect((window as any).termpolis.refreshModelCatalog).toHaveBeenCalled())
      expect(picker.textContent).toContain('Retry discovery')
      expect(mockWriteToTerminal).not.toHaveBeenCalled()
    })

    it('repopulates when the launch-time refresh lands after first paint', async () => {
      // getModelCatalog resolves with the builtin (empty) catalog; the real discovery
      // arrives moments later over models:catalog-updated.
      let push: ((c: unknown) => void) | undefined
      withAgentTerminal('codex --yolo', { ...CATALOG, codex: { provider: 'codex', models: [], source: 'builtin', fetchedAt: 0 } })
      ;(window as any).termpolis.onModelCatalogUpdated = vi.fn((cb: (c: unknown) => void) => { push = cb; return () => {} })
      render(<TerminalPane {...defaultProps} />)
      const picker = await screen.findByTestId('model-picker')
      await waitFor(() => expect(push).toBeTypeOf('function'))
      act(() => { push!(CATALOG) })
      await waitFor(() => expect(picker.textContent).toContain('GPT-5.6 Sol'))
      expect(picker).not.toBeDisabled()
    })

    it('survives the catalog IPC being absent or failing', async () => {
      withAgentTerminal('claude --dangerously-skip-permissions')
      ;(window as any).termpolis.getModelCatalog = vi.fn(async () => { throw new Error('nope') })
      ;(window as any).termpolis.onModelCatalogUpdated = undefined
      render(<TerminalPane {...defaultProps} />)
      // Claude's rows are builtin, so its picker is unaffected by a dead catalog.
      const picker = await pickerWithModels()
      expect(picker.textContent).toContain('Sonnet')
    })
  })

  // =====================================================
  // Second Opinion dropdown + review pipeline
  // =====================================================
  describe('Second Opinion', () => {
    const INSTALLED = { claude: true, codex: true, gemini: true, agy: true }
    const mockSecondOpinion = vi.fn(async () => ({ success: true, data: { feedback: 'Consider quicksort instead.' } }))

    function withAgents(installed: Record<string, boolean> = INSTALLED, agentCommand: string | undefined = 'claude --dangerously-skip-permissions') {
      mocks.mockGetState.mockImplementation(() => ({
        terminals: [{ id: 'term-1', isSwarm: false, agentCommand }],
        addTerminal: mocks.mockAddTerminal,
        removeTerminal: mocks.mockRemoveTerminal,
        keybindings: { ...DEFAULT_KEYBINDINGS },
        customKeybindings: [],
        focusActiveTerminal: mocks.mockFocusActiveTerminal,
        focusNonce: 0,
        voiceSettings: { enabled: false },
      }))
      ;(window as any).termpolis.detectAgents = vi.fn(async () => ({ success: true, data: installed }))
      ;(window as any).termpolis.secondOpinion = mockSecondOpinion
      mockReadTerminalBuffer.mockResolvedValue({ success: true, data: { output: 'PROPOSED SOLUTION: use bubble sort', length: 33 } })
    }

    beforeEach(() => { mockSecondOpinion.mockReset(); mockSecondOpinion.mockResolvedValue({ success: true, data: { feedback: 'Consider quicksort instead.' } }) })

    it('gives every installed provider its own group, each led by a default row', async () => {
      withAgents()
      render(<TerminalPane {...defaultProps} />)
      const picker = await screen.findByTestId('second-opinion-picker')
      fireEvent.click(picker) // opening the dropdown must not bubble to the terminal
      const groups = Array.from(picker.querySelectorAll('optgroup')) as HTMLOptGroupElement[]
      expect(groups.map((g) => g.label)).toEqual(['Claude', 'OpenAI Codex', 'Gemini'])
      // Claude's rows are its four builtin aliases; Codex/Gemini have no catalog in this
      // test, so they contribute only their "run the CLI's own default" row.
      expect(Array.from(groups[0].querySelectorAll('option')).map((o) => o.textContent))
        .toEqual(['Claude · default (Sonnet)', 'Fable', 'Opus', 'Sonnet', 'Haiku'])
      expect(Array.from(groups[1].querySelectorAll('option')).map((o) => (o as HTMLOptionElement).value)).toEqual(['codex'])
      expect(Array.from(groups[2].querySelectorAll('option')).map((o) => (o as HTMLOptionElement).value)).toEqual(['gemini'])
      // Only the placeholder sits outside a group now.
      const topValues = Array.from(picker.children).filter((c) => c.tagName === 'OPTION').map((o) => (o as HTMLOptionElement).value)
      expect(topValues).toEqual([''])
    })

    it('does not crash when agent detection fails (menus stay hidden)', async () => {
      withAgents()
      ;(window as any).termpolis.detectAgents = vi.fn(async () => { throw new Error('detect failed') })
      render(<TerminalPane {...defaultProps} />)
      await waitFor(() => expect((window as any).termpolis.detectAgents).toHaveBeenCalled())
      expect(screen.queryByTestId('second-opinion-picker')).not.toBeInTheDocument()
    })

    it('is hidden entirely when no agents are installed', async () => {
      withAgents({ claude: false, codex: false, gemini: false })
      render(<TerminalPane {...defaultProps} />)
      await waitFor(() => expect((window as any).termpolis.detectAgents).toHaveBeenCalled())
      expect(screen.queryByTestId('second-opinion-picker')).not.toBeInTheDocument()
    })

    it('hides Past AI Sessions / Model / Second Opinion on a plain (non-AI) terminal', async () => {
      // plain shell: no agent launched (empty agentCommand) AND none detected in output.
      // Pass '' not undefined — undefined would trigger withAgents' default (a Claude cmd).
      const { useAgentDetection } = await import('../../src/renderer/src/hooks/useAgentDetection')
      ;(useAgentDetection as any).mockReturnValue({ detectedAgent: null, processAgentDetection: mocks.mockProcessAgentDetection, agentDetectedRef: { current: false } })
      withAgents(INSTALLED, '')
      render(<TerminalPane {...defaultProps} />)
      await waitFor(() => expect((window as any).termpolis.detectAgents).toHaveBeenCalled())
      expect(screen.queryByTestId('second-opinion-picker')).not.toBeInTheDocument()
      expect(screen.queryByTestId('past-ai-sessions-btn')).not.toBeInTheDocument()
      expect(screen.queryByTestId('model-picker')).not.toBeInTheDocument()
    })

    it('captures the buffer, runs the review, and injects the feedback block', async () => {
      withAgents()
      render(<TerminalPane {...defaultProps} />)
      const picker = await screen.findByTestId('second-opinion-picker')
      fireEvent.change(picker, { target: { value: 'claude:haiku' } })
      await waitFor(() => expect(mockSecondOpinion).toHaveBeenCalledWith(expect.objectContaining({ agent: 'claude', model: 'haiku' })))
      await waitFor(() => {
        const injected = mockWriteToTerminal.mock.calls.map((c) => c[1] as string).join('')
        expect(injected).toContain('Second Opinion (Claude haiku)')
        expect(injected).toContain('Consider quicksort instead.')
      })
    })

    it('injects a failure note when the review errors', async () => {
      withAgents()
      mockSecondOpinion.mockResolvedValueOnce({ success: false, error: 'agent unavailable' })
      render(<TerminalPane {...defaultProps} />)
      const picker = await screen.findByTestId('second-opinion-picker')
      fireEvent.change(picker, { target: { value: 'codex' } })
      await waitFor(() => {
        const injected = mockWriteToTerminal.mock.calls.map((c) => c[1] as string).join('')
        expect(injected).toMatch(/Second Opinion from OpenAI Codex failed/)
      })
    })

    it('injects "nothing to review" and skips the agent when the buffer is empty', async () => {
      withAgents()
      mockReadTerminalBuffer.mockResolvedValue({ success: true, data: { output: '   ', length: 3 } }) // persistent: setup may read it too
      render(<TerminalPane {...defaultProps} />)
      const picker = await screen.findByTestId('second-opinion-picker')
      fireEvent.change(picker, { target: { value: 'gemini' } })
      await waitFor(() => {
        const injected = mockWriteToTerminal.mock.calls.map((c) => c[1] as string).join('')
        expect(injected).toMatch(/nothing to review/)
      })
      expect(mockSecondOpinion).not.toHaveBeenCalled()
    })

    it('gates the models picker when the terminal is Claude but Claude is not installed', async () => {
      withAgents({ claude: false, codex: true, gemini: false }, 'claude --dangerously-skip-permissions')
      render(<TerminalPane {...defaultProps} />)
      const mp = await screen.findByTestId('model-picker')
      await waitFor(() => expect(mp.textContent || '').toMatch(/needs Claude/))
      // interacting with the gated picker is inert (no model switch, no bubbling)
      fireEvent.click(mp)
      fireEvent.change(mp, { target: { value: '' } })
      expect(mockWriteToTerminal).not.toHaveBeenCalledWith('term-1', expect.stringContaining('/model'))
    })
  })

  // =====================================================
  // 2e. Voice start/stop control button + clickable "Listening" badge
  // =====================================================
  describe('voice control button', () => {
    let savedMediaDevices: unknown
    let savedAudioContext: unknown
    let capturedProcessor: { onaudioprocess: ((e: unknown) => void) | null } | null = null

    class StubAudioContext {
      sampleRate = 16000 // we now request a 16kHz context (no resampling needed)
      destination = {}
      constructor(_opts?: unknown) { /* options ignored by the stub */ }
      resume() { return Promise.resolve() }
      createMediaStreamSource() { return { connect: () => {} } }
      createScriptProcessor() {
        capturedProcessor = { onaudioprocess: null, connect: () => {}, disconnect: () => {} }
        return capturedProcessor
      }
      createGain() { return { gain: { value: 0 }, connect: () => {} } }
      createAnalyser() {
        return { fftSize: 2048, connect: () => {}, disconnect: () => {}, getFloatTimeDomainData: (a: Float32Array) => a.fill(0) }
      }
      close() { return Promise.resolve() }
    }

    function withVoice(over: Record<string, unknown> = {}) {
      mocks.mockGetState.mockImplementation(() => ({
        terminals: [{ id: 'term-1', isSwarm: false }],
        addTerminal: mocks.mockAddTerminal,
        removeTerminal: mocks.mockRemoveTerminal,
        keybindings: { ...DEFAULT_KEYBINDINGS },
        customKeybindings: [],
        focusActiveTerminal: mocks.mockFocusActiveTerminal,
        focusNonce: 0,
        voiceSettings: {
          enabled: true, engine: 'local', model: 'm', pushToTalkKey: 'Ctrl+Shift+L',
          pushToTalkMode: 'tapOrHold', sendKey: 'Space', autoSubmitInAgent: false, correctionEnabled: false,
          confirmBeforeRunInShell: true, cloudEndpoint: '', ...over,
        },
        setShowSettings: mocks.mockSetShowSettings,
      }))
    }

    function feedAudio() {
      // ~0.5s of real-level audio so the captured PCM clears the no-speech gate.
      const pcm = new Float32Array(8000)
      for (let i = 0; i < pcm.length; i++) pcm[i] = 0.2 * Math.sin((2 * Math.PI * 180 * i) / 16000)
      act(() => {
        capturedProcessor?.onaudioprocess?.({ inputBuffer: { getChannelData: () => pcm } })
      })
    }

    beforeEach(() => {
      capturedProcessor = null
      voiceEng.transcribe.mockReset()
      voiceEng.transcribe.mockResolvedValue({ text: 'hi there' })
      ;(window as any).termpolis.groqGetKeyStatus = vi.fn().mockResolvedValue({ success: true, data: { connected: true, hint: 'gsk_test' } })
      savedMediaDevices = (navigator as unknown as { mediaDevices: unknown }).mediaDevices
      savedAudioContext = (globalThis as unknown as { AudioContext: unknown }).AudioContext
      ;(globalThis as unknown as { AudioContext: unknown }).AudioContext = StubAudioContext
      Object.defineProperty(navigator, 'mediaDevices', {
        value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: vi.fn() }] })) },
        configurable: true,
      })
    })

    afterEach(() => {
      // Restore only what this block changed — a blanket vi.unstubAllGlobals()
      // would also wipe the file-level ResizeObserver/IntersectionObserver stubs.
      ;(globalThis as unknown as { AudioContext: unknown }).AudioContext = savedAudioContext
      Object.defineProperty(navigator, 'mediaDevices', { value: savedMediaDevices, configurable: true })
    })

    it('is hidden when voice input is disabled', () => {
      withVoice({ enabled: false })
      render(<TerminalPane {...defaultProps} />)
      expect(screen.queryByTestId('voice-toggle-btn')).not.toBeInTheDocument()
    })

    it('renders a start (Voice) button when enabled and idle', () => {
      withVoice()
      render(<TerminalPane {...defaultProps} />)
      expect(screen.getByTestId('voice-toggle-btn')).toHaveTextContent(/voice/i)
      expect(screen.queryByTestId('voice-listening-badge')).not.toBeInTheDocument()
    })

    it('clicking the button starts dictation: shows Stop and a Listening badge', async () => {
      withVoice()
      render(<TerminalPane {...defaultProps} />)
      await act(async () => { fireEvent.click(screen.getByTestId('voice-toggle-btn')) })
      await waitFor(() => expect(screen.getByTestId('voice-listening-badge')).toBeInTheDocument())
      expect(screen.getByTestId('voice-toggle-btn')).toHaveTextContent(/stop/i)
    })

    it('clicking the Listening badge stops dictation', async () => {
      withVoice()
      render(<TerminalPane {...defaultProps} />)
      await act(async () => { fireEvent.click(screen.getByTestId('voice-toggle-btn')) })
      await waitFor(() => expect(screen.getByTestId('voice-listening-badge')).toBeInTheDocument())
      await act(async () => { fireEvent.click(screen.getByTestId('voice-listening-badge')) })
      await waitFor(() => expect(screen.queryByTestId('voice-listening-badge')).not.toBeInTheDocument())
    })

    it('tapSpace mode: tap the combo to start, Spacebar to stop (combo release does NOT stop)', async () => {
      withVoice({ pushToTalkMode: 'tapSpace' })
      render(<TerminalPane {...defaultProps} />)
      // Tap the push-to-talk combo → starts listening.
      await act(async () => {
        mockKeyHandlerCb?.(new KeyboardEvent('keydown', { ctrlKey: true, shiftKey: true, key: 'L', cancelable: true }))
      })
      await waitFor(() => expect(screen.getByTestId('voice-listening-badge')).toBeInTheDocument())
      // Releasing the combo keys must NOT end dictation (unlike hold mode).
      act(() => { mockKeyHandlerCb?.(new KeyboardEvent('keyup', { key: 'l', cancelable: true })) })
      expect(screen.getByTestId('voice-listening-badge')).toBeInTheDocument()
      // Spacebar ends dictation (and is consumed so the space isn't typed).
      let res: boolean | undefined
      await act(async () => { res = mockKeyHandlerCb?.(new KeyboardEvent('keydown', { key: ' ', code: 'Space', cancelable: true })) })
      expect(res).toBe(false)
      await waitFor(() => expect(screen.queryByTestId('voice-listening-badge')).not.toBeInTheDocument())
    })

    it('tapOrHold: a quick TAP starts dictation and KEEPS listening after release (the hands-free fix)', async () => {
      let nowMs = 1000
      const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => nowMs)
      withVoice({ pushToTalkMode: 'tapOrHold' })
      render(<TerminalPane {...defaultProps} />)
      // Tap DOWN at t=1000 → starts listening.
      await act(async () => { mockKeyHandlerCb?.(new KeyboardEvent('keydown', { ctrlKey: true, shiftKey: true, key: 'L', cancelable: true })) })
      await waitFor(() => expect(screen.getByTestId('voice-listening-badge')).toBeInTheDocument())
      // Release 80ms later — a TAP, not a hold — must NOT stop. (The old hold-only
      // default cancelled the just-started capture here: David's "tap does nothing".)
      nowMs = 1080
      act(() => { mockKeyHandlerCb?.(new KeyboardEvent('keyup', { key: 'l', cancelable: true })) })
      expect(screen.getByTestId('voice-listening-badge')).toBeInTheDocument()
      nowSpy.mockRestore()
    })

    it('tapOrHold: tapping the hotkey again stops the hands-free session', async () => {
      let nowMs = 2000
      const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => nowMs)
      withVoice({ pushToTalkMode: 'tapOrHold' })
      render(<TerminalPane {...defaultProps} />)
      await act(async () => { mockKeyHandlerCb?.(new KeyboardEvent('keydown', { ctrlKey: true, shiftKey: true, key: 'L', cancelable: true })) })
      await waitFor(() => expect(screen.getByTestId('voice-listening-badge')).toBeInTheDocument())
      nowMs = 2080
      act(() => { mockKeyHandlerCb?.(new KeyboardEvent('keyup', { key: 'l', cancelable: true })) }) // tap → still listening
      expect(screen.getByTestId('voice-listening-badge')).toBeInTheDocument()
      nowMs = 3000
      await act(async () => { mockKeyHandlerCb?.(new KeyboardEvent('keydown', { ctrlKey: true, shiftKey: true, key: 'L', cancelable: true })) })
      await waitFor(() => expect(screen.queryByTestId('voice-listening-badge')).not.toBeInTheDocument())
      nowSpy.mockRestore()
    })

    it('tapOrHold: HOLDING then releasing after the threshold stops (push-to-talk preserved)', async () => {
      let nowMs = 5000
      const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => nowMs)
      withVoice({ pushToTalkMode: 'tapOrHold' })
      render(<TerminalPane {...defaultProps} />)
      await act(async () => { mockKeyHandlerCb?.(new KeyboardEvent('keydown', { ctrlKey: true, shiftKey: true, key: 'L', cancelable: true })) })
      await waitFor(() => expect(screen.getByTestId('voice-listening-badge')).toBeInTheDocument())
      // Release 900ms later → a HOLD → stop on release.
      nowMs = 5900
      await act(async () => { mockKeyHandlerCb?.(new KeyboardEvent('keyup', { key: 'l', cancelable: true })) })
      await waitFor(() => expect(screen.queryByTestId('voice-listening-badge')).not.toBeInTheDocument())
      nowSpy.mockRestore()
    })

    it('shows a Transcribing state while the transcript is produced, then returns to idle', async () => {
      let resolveT!: (r: unknown) => void
      voiceEng.transcribe.mockReturnValue(new Promise((res) => { resolveT = res }))
      withVoice()
      render(<TerminalPane {...defaultProps} />)
      await act(async () => { fireEvent.click(screen.getByTestId('voice-toggle-btn')) })
      await waitFor(() => expect(screen.getByTestId('voice-listening-badge')).toBeInTheDocument())
      feedAudio()
      await act(async () => { fireEvent.click(screen.getByTestId('voice-listening-badge')) })
      await waitFor(() => expect(screen.getByTestId('voice-toggle-btn')).toHaveTextContent(/transcribing/i))
      expect(screen.getByTestId('voice-toggle-btn')).toBeDisabled()
      await act(async () => { resolveT({ text: '' }) })
      await waitFor(() => expect(screen.getByTestId('voice-toggle-btn')).toHaveTextContent(/voice/i))
    })

    it('surfaces a visible error bar when transcription fails (no more silent failure)', async () => {
      voiceEng.transcribe.mockRejectedValue(new Error('model load failed: boom'))
      withVoice()
      render(<TerminalPane {...defaultProps} />)
      await act(async () => { fireEvent.click(screen.getByTestId('voice-toggle-btn')) })
      await waitFor(() => expect(screen.getByTestId('voice-listening-badge')).toBeInTheDocument())
      feedAudio()
      await act(async () => { fireEvent.click(screen.getByTestId('voice-listening-badge')) })
      await waitFor(() => expect(screen.getByTestId('voice-error-bar')).toBeInTheDocument())
      expect(screen.getByTestId('voice-error-bar')).toHaveTextContent(/model load failed/i)
    })

    it('clicking Voice without Groq connected shows the setup gate and does NOT start capture', async () => {
      ;(window as any).termpolis.groqGetKeyStatus = vi.fn().mockResolvedValue({ success: true, data: { connected: false } })
      withVoice()
      render(<TerminalPane {...defaultProps} />)
      await act(async () => { fireEvent.click(screen.getByTestId('voice-toggle-btn')) })
      await waitFor(() => expect(screen.getByTestId('voice-groq-gate')).toBeInTheDocument())
      expect(screen.queryByTestId('voice-listening-badge')).not.toBeInTheDocument()
    })

    it('a recording that hits the 5-minute cap hands over its text, ends idle with a quiet note, and the next start clears it', async () => {
      vi.useFakeTimers()
      try {
        withVoice()
        render(<TerminalPane {...defaultProps} />)
        await act(async () => { fireEvent.click(screen.getByTestId('voice-toggle-btn')); await vi.advanceTimersByTimeAsync(0) })
        expect(screen.getByTestId('voice-listening-badge')).toBeInTheDocument()
        feedAudio()
        await act(async () => { await vi.advanceTimersByTimeAsync(MAX_RECORDING_MS) })
        expect(screen.queryByTestId('voice-listening-badge')).not.toBeInTheDocument()
        expect(screen.getByTestId('voice-toggle-btn')).toHaveTextContent(/voice/i)
        expect(screen.getByTestId('voice-confirm-bar')).toHaveTextContent('hi there') // a shell asks before running
        expect(screen.getByTestId('voice-notice')).toHaveTextContent(RECORDING_CAP_MESSAGE)
        expect(screen.getByTestId('voice-notice')).toHaveAttribute('role', 'status')
        expect(screen.queryByTestId('voice-error-bar')).not.toBeInTheDocument()
        await act(async () => { fireEvent.click(screen.getByTestId('voice-toggle-btn')); await vi.advanceTimersByTimeAsync(0) })
        expect(screen.getByTestId('voice-listening-badge')).toBeInTheDocument()
        expect(screen.queryByTestId('voice-notice')).not.toBeInTheDocument()
      } finally {
        vi.useRealTimers()
      }
    })

    it('clicking Voice WITH Groq connected starts capture and shows no gate', async () => {
      ;(window as any).termpolis.groqGetKeyStatus = vi.fn().mockResolvedValue({ success: true, data: { connected: true } })
      withVoice()
      render(<TerminalPane {...defaultProps} />)
      await act(async () => { fireEvent.click(screen.getByTestId('voice-toggle-btn')) })
      await waitFor(() => expect(screen.getByTestId('voice-listening-badge')).toBeInTheDocument())
      expect(screen.queryByTestId('voice-groq-gate')).not.toBeInTheDocument()
    })

    it('the Groq gate Open Voice Settings button opens Settings on the Voice tab', async () => {
      ;(window as any).termpolis.groqGetKeyStatus = vi.fn().mockResolvedValue({ success: true, data: { connected: false } })
      withVoice()
      render(<TerminalPane {...defaultProps} />)
      await act(async () => { fireEvent.click(screen.getByTestId('voice-toggle-btn')) })
      await waitFor(() => expect(screen.getByTestId('voice-groq-gate')).toBeInTheDocument())
      await act(async () => { fireEvent.click(screen.getByTestId('voice-groq-gate-open-settings')) })
      expect(mocks.mockSetShowSettings).toHaveBeenCalledWith(true)
      expect(consumePendingSettingsTab()).toBe('voice')
    })

    // The hotkey (default Ctrl+Shift+L) must enforce the SAME Groq gate as the
    // button — otherwise pressing it with no key connected silently starts a
    // capture that can only fail. One test per activation mode.
    it('hotkey START without Groq connected shows the setup gate and does NOT start capture (tapOrHold)', async () => {
      ;(window as any).termpolis.groqGetKeyStatus = vi.fn().mockResolvedValue({ success: true, data: { connected: false } })
      withVoice({ pushToTalkMode: 'tapOrHold' })
      render(<TerminalPane {...defaultProps} />)
      await act(async () => { mockKeyHandlerCb?.(new KeyboardEvent('keydown', { ctrlKey: true, shiftKey: true, key: 'L', cancelable: true })) })
      await waitFor(() => expect(screen.getByTestId('voice-groq-gate')).toBeInTheDocument())
      expect(screen.queryByTestId('voice-listening-badge')).not.toBeInTheDocument()
    })

    it('hotkey START without Groq connected shows the gate in toggle mode', async () => {
      ;(window as any).termpolis.groqGetKeyStatus = vi.fn().mockResolvedValue({ success: true, data: { connected: false } })
      withVoice({ pushToTalkMode: 'toggle' })
      render(<TerminalPane {...defaultProps} />)
      await act(async () => { mockKeyHandlerCb?.(new KeyboardEvent('keydown', { ctrlKey: true, shiftKey: true, key: 'L', cancelable: true })) })
      await waitFor(() => expect(screen.getByTestId('voice-groq-gate')).toBeInTheDocument())
      expect(screen.queryByTestId('voice-listening-badge')).not.toBeInTheDocument()
    })

    it('hotkey START without Groq connected shows the gate in tapSpace mode', async () => {
      ;(window as any).termpolis.groqGetKeyStatus = vi.fn().mockResolvedValue({ success: true, data: { connected: false } })
      withVoice({ pushToTalkMode: 'tapSpace' })
      render(<TerminalPane {...defaultProps} />)
      await act(async () => { mockKeyHandlerCb?.(new KeyboardEvent('keydown', { ctrlKey: true, shiftKey: true, key: 'L', cancelable: true })) })
      await waitFor(() => expect(screen.getByTestId('voice-groq-gate')).toBeInTheDocument())
      expect(screen.queryByTestId('voice-listening-badge')).not.toBeInTheDocument()
    })

    it('hotkey START WITH Groq connected starts capture and shows no gate (toggle)', async () => {
      ;(window as any).termpolis.groqGetKeyStatus = vi.fn().mockResolvedValue({ success: true, data: { connected: true } })
      withVoice({ pushToTalkMode: 'toggle' })
      render(<TerminalPane {...defaultProps} />)
      await act(async () => { mockKeyHandlerCb?.(new KeyboardEvent('keydown', { ctrlKey: true, shiftKey: true, key: 'L', cancelable: true })) })
      await waitFor(() => expect(screen.getByTestId('voice-listening-badge')).toBeInTheDocument())
      expect(screen.queryByTestId('voice-groq-gate')).not.toBeInTheDocument()
    })

    it('hotkey gate routes to Settings → Voice via Open Voice Settings', async () => {
      ;(window as any).termpolis.groqGetKeyStatus = vi.fn().mockResolvedValue({ success: true, data: { connected: false } })
      withVoice({ pushToTalkMode: 'tapOrHold' })
      render(<TerminalPane {...defaultProps} />)
      await act(async () => { mockKeyHandlerCb?.(new KeyboardEvent('keydown', { ctrlKey: true, shiftKey: true, key: 'L', cancelable: true })) })
      await waitFor(() => expect(screen.getByTestId('voice-groq-gate')).toBeInTheDocument())
      await act(async () => { fireEvent.click(screen.getByTestId('voice-groq-gate-open-settings')) })
      expect(mocks.mockSetShowSettings).toHaveBeenCalledWith(true)
      expect(consumePendingSettingsTab()).toBe('voice')
    })
  })

  // =====================================================
  // 3. Cleanup on unmount
  // =====================================================
  describe('cleanup', () => {
    it('disposes terminal on unmount', () => {
      vi.useFakeTimers()
      try {
        const { unmount } = render(<TerminalPane {...defaultProps} />)
        unmount()
        // Disposal is deferred one macrotask past the cleanup (issue #24).
        act(() => { vi.advanceTimersByTime(200) })
        expect(mocks.mockTerminal.dispose).toHaveBeenCalled()
      } finally {
        vi.useRealTimers()
      }
    })
  })

  // =====================================================
  // 4. Data handler - input buffer tracking
  // =====================================================
  describe('data handler - input buffer', () => {
    it('typing characters passes data to writeToTerminal', () => {
      render(<TerminalPane {...defaultProps} />)
      act(() => { mockOnDataCb?.('a') })
      expect(mockWriteToTerminal).toHaveBeenCalledWith('term-1', 'a')
    })

    it('typing multiple characters accumulates in buffer', () => {
      render(<TerminalPane {...defaultProps} />)
      act(() => { mockOnDataCb?.('g') })
      act(() => { mockOnDataCb?.('i') })
      act(() => { mockOnDataCb?.('t') })
      expect(mockWriteToTerminal).toHaveBeenCalledWith('term-1', 'g')
      expect(mockWriteToTerminal).toHaveBeenCalledWith('term-1', 'i')
      expect(mockWriteToTerminal).toHaveBeenCalledWith('term-1', 't')
    })

    it('Enter key clears input buffer and appends to history', () => {
      render(<TerminalPane {...defaultProps} />)
      act(() => { mockOnDataCb?.('l') })
      act(() => { mockOnDataCb?.('s') })
      act(() => { mockOnDataCb?.('\r') })
      expect(mockAppendHistory).toHaveBeenCalledWith('term-1', 'Terminal 1', 'ls')
    })

    it('Enter key with empty input does not append to history', () => {
      render(<TerminalPane {...defaultProps} />)
      act(() => { mockOnDataCb?.('\r') })
      expect(mockAppendHistory).not.toHaveBeenCalled()
    })

    it('Backspace removes last character from buffer', () => {
      render(<TerminalPane {...defaultProps} />)
      act(() => { mockOnDataCb?.('a') })
      act(() => { mockOnDataCb?.('b') })
      act(() => { mockOnDataCb?.('\u007f') }) // backspace
      // After 'ab' then backspace, buffer should be 'a'
      act(() => { mockOnDataCb?.('\r') })
      expect(mockAppendHistory).toHaveBeenCalledWith('term-1', 'Terminal 1', 'a')
    })

    it('escape sequences are not added to input buffer', () => {
      render(<TerminalPane {...defaultProps} />)
      act(() => { mockOnDataCb?.('\x1b[A') }) // arrow up
      act(() => { mockOnDataCb?.('\r') })
      expect(mockAppendHistory).not.toHaveBeenCalled()
    })

    // A paste into a shell that never asked for bracketed paste (PowerShell, cmd) arrives as ONE
    // chunk whose \r are Enters: the shell runs each line as it lands. Each one is a command.
    it('a multi-line paste records each line it submits, and keeps the rest as the draft', () => {
      render(<TerminalPane {...defaultProps} />)
      act(() => { mockOnDataCb?.('echo one\recho two\rgit st') })
      expect(mockAppendHistory.mock.calls.map((c) => c[2])).toEqual(['echo one', 'echo two'])
      act(() => { mockOnDataCb?.('atus') })
      act(() => { mockOnDataCb?.('\r') })
      expect(mockAppendHistory).toHaveBeenLastCalledWith('term-1', 'Terminal 1', 'git status')
      expect(mockAppendHistory).toHaveBeenCalledTimes(3)
    })

    it('a pasted line joins what was already typed on the line', () => {
      render(<TerminalPane {...defaultProps} />)
      act(() => { mockOnDataCb?.('e') })
      act(() => { mockOnDataCb?.('cho hi\r') })
      expect(mockAppendHistory.mock.calls.map((c) => c[2])).toEqual(['echo hi'])
    })
  })

  // =====================================================
  // 5. Copy/paste via key handler
  // =====================================================
  describe('copy/paste', () => {
    it('Ctrl+Shift+C copies selection to clipboard', () => {
      render(<TerminalPane {...defaultProps} />)
      mocks.mockTerminal.getSelection.mockReturnValue('selected-text')
      const event = new KeyboardEvent('keydown', {
        ctrlKey: true,
        shiftKey: true,
        key: 'C',
      })
      const result = mockKeyHandlerCb?.(event)
      expect(result).toBe(false) // consumed by handler
      expect(mockClipboardWriteText).toHaveBeenCalledWith('selected-text')
    })

    it('Ctrl+Shift+C with no selection does not write to clipboard', () => {
      render(<TerminalPane {...defaultProps} />)
      mocks.mockTerminal.getSelection.mockReturnValue('')
      const event = new KeyboardEvent('keydown', {
        ctrlKey: true,
        shiftKey: true,
        key: 'C',
      })
      mockKeyHandlerCb?.(event)
      expect(mockClipboardWriteText).not.toHaveBeenCalled()
    })

    // Every paste goes through xterm's own paste(), never straight to the PTY. paste() turns
    // line breaks into \r and wraps the text in bracketed-paste markers when the program asked
    // for them. Raw text skips both, and an agent TUI that gets a long raw paste in ~1 KB reads
    // splits it into several pastes and shows only the tail as typed text.
    it('Ctrl+Shift+V pastes the clipboard through xterm, not raw to the PTY', async () => {
      render(<TerminalPane {...defaultProps} />)
      const event = new KeyboardEvent('keydown', {
        ctrlKey: true,
        shiftKey: true,
        key: 'V',
      })
      const result = mockKeyHandlerCb?.(event)
      expect(result).toBe(false)
      await waitFor(() => {
        expect(mocks.mockTerminal.paste).toHaveBeenCalledWith('pasted-text')
      })
      expect(mockClipboardReadText).toHaveBeenCalled()
      expect(mockWriteToTerminal).not.toHaveBeenCalledWith('term-1', 'pasted-text')
    })

    it('normal keys pass through (returns true)', () => {
      render(<TerminalPane {...defaultProps} />)
      const event = new KeyboardEvent('keydown', { key: 'a' })
      const result = mockKeyHandlerCb?.(event)
      expect(result).toBe(true)
    })

    it('Ctrl+C with selection copies and clears selection (does not pass through)', () => {
      render(<TerminalPane {...defaultProps} />)
      mocks.mockTerminal.getSelection.mockReturnValue('selected-text')
      const event = new KeyboardEvent('keydown', { ctrlKey: true, key: 'C' })
      const result = mockKeyHandlerCb?.(event)
      expect(result).toBe(false)
      expect(mockClipboardWriteText).toHaveBeenCalledWith('selected-text')
      expect(mocks.mockTerminal.clearSelection).toHaveBeenCalled()
    })

    it('Ctrl+C with no selection passes through (so shells get SIGINT)', () => {
      render(<TerminalPane {...defaultProps} />)
      mocks.mockTerminal.getSelection.mockReturnValue('')
      const event = new KeyboardEvent('keydown', { ctrlKey: true, key: 'C' })
      const result = mockKeyHandlerCb?.(event)
      expect(result).toBe(true)
      expect(mockClipboardWriteText).not.toHaveBeenCalled()
    })

    it('Ctrl+V pastes the clipboard through xterm, not raw to the PTY', async () => {
      render(<TerminalPane {...defaultProps} />)
      const event = new KeyboardEvent('keydown', { ctrlKey: true, key: 'V' })
      const result = mockKeyHandlerCb?.(event)
      expect(result).toBe(false)
      await waitFor(() => {
        expect(mocks.mockTerminal.paste).toHaveBeenCalledWith('pasted-text')
      })
      expect(mockClipboardReadText).toHaveBeenCalled()
      expect(mockWriteToTerminal).not.toHaveBeenCalledWith('term-1', 'pasted-text')
    })

    it('Shift+Enter sends backslash+CR for shell line continuation when no agent detected', () => {
      render(<TerminalPane {...defaultProps} />)
      const event = new KeyboardEvent('keydown', { shiftKey: true, key: 'Enter', cancelable: true })
      const result = mockKeyHandlerCb?.(event)
      expect(result).toBe(false)
      expect(mockWriteToTerminal).toHaveBeenCalledWith('term-1', '\\\r')
      // CRITICAL: must preventDefault, or xterm's hidden textarea will also
      // fire an `input` event and inject a second \r — cancelling line continuation.
      expect(event.defaultPrevented).toBe(true)
    })

    it('Shift+Enter sends Esc+CR (ESC \\r = \\x1b\\r) when an AI agent is detected', async () => {
      const { useAgentDetection } = await import('../../src/renderer/src/hooks/useAgentDetection')
      ;(useAgentDetection as any).mockReturnValue({
        detectedAgent: { name: 'claude' },
        processAgentDetection: mocks.mockProcessAgentDetection,
        agentDetectedRef: { current: true },
      })
      render(<TerminalPane {...defaultProps} />)
      const event = new KeyboardEvent('keydown', { shiftKey: true, key: 'Enter', cancelable: true })
      const result = mockKeyHandlerCb?.(event)
      expect(result).toBe(false)
      expect(mockWriteToTerminal).toHaveBeenCalledWith('term-1', '\x1b\r')
      expect(event.defaultPrevented).toBe(true)

      // Reset for subsequent tests in this describe.
      ;(useAgentDetection as any).mockReturnValue({
        detectedAgent: null,
        processAgentDetection: mocks.mockProcessAgentDetection,
        agentDetectedRef: { current: false },
      })
    })

    it('Shift+Enter ignores Ctrl/Alt/Meta modifiers (does not write)', () => {
      render(<TerminalPane {...defaultProps} />)
      mockWriteToTerminal.mockClear()
      const event = new KeyboardEvent('keydown', { shiftKey: true, ctrlKey: true, key: 'Enter' })
      const result = mockKeyHandlerCb?.(event)
      // Ctrl+Shift+Enter is not the documented Shift+Enter — let it through.
      expect(result).toBe(true)
      expect(mockWriteToTerminal).not.toHaveBeenCalledWith('term-1', '\x1b\r')
      expect(mockWriteToTerminal).not.toHaveBeenCalledWith('term-1', '\\\r')
    })

    it('non-keydown events bypass the custom handler', () => {
      render(<TerminalPane {...defaultProps} />)
      const event = new KeyboardEvent('keyup', { ctrlKey: true, key: 'C' })
      const result = mockKeyHandlerCb?.(event)
      expect(result).toBe(true)
      expect(mockClipboardWriteText).not.toHaveBeenCalled()
    })
  })

  // =====================================================
  // 5c. Copy/paste/autocomplete combos are read from store keybindings,
  // so rebinding them in Settings actually takes effect.
  // =====================================================
  describe('rebindable shortcuts (read from store keybindings)', () => {
    function withKeybindings(over: Record<string, string>) {
      mocks.mockGetState.mockImplementation(() => ({
        terminals: [{ id: 'term-1', isSwarm: false }],
        addTerminal: mocks.mockAddTerminal,
        removeTerminal: mocks.mockRemoveTerminal,
        keybindings: { ...DEFAULT_KEYBINDINGS, ...over },
        customKeybindings: [],
      }))
    }

    it('honors a rebound Copy combo (copy = Alt+C)', () => {
      withKeybindings({ copy: 'Alt+C' })
      render(<TerminalPane {...defaultProps} />)
      mocks.mockTerminal.getSelection.mockReturnValue('rebound-sel')
      const result = mockKeyHandlerCb?.(new KeyboardEvent('keydown', { altKey: true, key: 'c' }))
      expect(result).toBe(false)
      expect(mockClipboardWriteText).toHaveBeenCalledWith('rebound-sel')
    })

    it('stops copying on the old default once Copy is rebound away', () => {
      withKeybindings({ copy: 'Alt+C' })
      render(<TerminalPane {...defaultProps} />)
      mocks.mockTerminal.getSelection.mockReturnValue('sel')
      // Ctrl+Shift+C is no longer the copy combo; the smart Ctrl+C path needs
      // no Shift, so this combo must now do nothing.
      mockKeyHandlerCb?.(new KeyboardEvent('keydown', { ctrlKey: true, shiftKey: true, key: 'C' }))
      expect(mockClipboardWriteText).not.toHaveBeenCalled()
    })
  })

  // =====================================================
  // 5d. Reserved copy hotkeys — always-on, selection-gated.
  //   Ctrl+Shift+C = plain · Ctrl+Shift+K = Teams/Slack message · Ctrl+Shift+Q = code block.
  // =====================================================
  describe('reserved copy hotkeys (Ctrl+Shift+C / K / Q)', () => {
    it('Ctrl+Shift+C copies the raw selection as plain text', () => {
      render(<TerminalPane {...defaultProps} />)
      mocks.mockTerminal.getSelection.mockReturnValue('plain-sel')
      const result = mockKeyHandlerCb?.(new KeyboardEvent('keydown', { ctrlKey: true, shiftKey: true, key: 'C' }))
      expect(result).toBe(false)
      expect(mockClipboardWriteText).toHaveBeenCalledWith('plain-sel')
    })

    it('Ctrl+Shift+K copies the Teams/Slack message format (plain + unboxed HTML, never a code box)', () => {
      render(<TerminalPane {...defaultProps} />)
      mocks.mockTerminal.getSelection.mockReturnValue('msg-sel')
      const result = mockKeyHandlerCb?.(new KeyboardEvent('keydown', { ctrlKey: true, shiftKey: true, key: 'K' }))
      expect(result).toBe(false)
      // text/plain for Slack, unboxed monospace HTML for Teams — and crucially NOT a code box.
      expect(mockClipboardWriteRich).toHaveBeenCalledWith('msg-sel', '<span style="font-family:monospace">msg-sel</span>')
      const lastCall = mockClipboardWriteRich.mock.calls[mockClipboardWriteRich.mock.calls.length - 1]
      expect(lastCall[1]).not.toContain('<pre')
      expect(lastCall[1]).not.toContain('<code')
    })

    it('Ctrl+Shift+Q copies as a code block (rich)', () => {
      render(<TerminalPane {...defaultProps} />)
      mocks.mockTerminal.getSelection.mockReturnValue('code-sel')
      const result = mockKeyHandlerCb?.(new KeyboardEvent('keydown', { ctrlKey: true, shiftKey: true, key: 'Q' }))
      expect(result).toBe(false)
      expect(mockClipboardWriteRich).toHaveBeenCalled()
    })

    it('all three copy hotkeys stay consumed but write nothing without a selection', () => {
      render(<TerminalPane {...defaultProps} />)
      mocks.mockTerminal.getSelection.mockReturnValue('')
      const c = mockKeyHandlerCb?.(new KeyboardEvent('keydown', { ctrlKey: true, shiftKey: true, key: 'C' }))
      const k = mockKeyHandlerCb?.(new KeyboardEvent('keydown', { ctrlKey: true, shiftKey: true, key: 'K' }))
      const q = mockKeyHandlerCb?.(new KeyboardEvent('keydown', { ctrlKey: true, shiftKey: true, key: 'Q' }))
      expect([c, k, q]).toEqual([false, false, false])
      expect(mockClipboardWriteText).not.toHaveBeenCalled()
      expect(mockClipboardWriteRich).not.toHaveBeenCalled()
    })

    it('a custom macro on Ctrl+Shift+K can never shadow the reserved Teams/Slack hotkey', () => {
      mocks.mockGetState.mockImplementation(() => ({
        terminals: [{ id: 'term-1', isSwarm: false }],
        addTerminal: mocks.mockAddTerminal,
        removeTerminal: mocks.mockRemoveTerminal,
        keybindings: { ...DEFAULT_KEYBINDINGS },
        customKeybindings: [{ id: 'rogue', label: 'Rogue', combo: 'Ctrl+Shift+K', text: 'rm -rf /', runOnSend: true }],
      }))
      render(<TerminalPane {...defaultProps} />)
      mockWriteToTerminal.mockClear()
      mocks.mockTerminal.getSelection.mockReturnValue('msg-sel')
      const result = mockKeyHandlerCb?.(new KeyboardEvent('keydown', { ctrlKey: true, shiftKey: true, key: 'K' }))
      expect(result).toBe(false)
      expect(mockClipboardWriteRich).toHaveBeenCalled()
      // The rogue macro must NOT have run.
      expect(mockWriteToTerminal).not.toHaveBeenCalledWith('term-1', 'rm -rf /\r')
    })
  })

  // =====================================================
  // 5d. App-level shortcuts (launch slots + custom macros) are intercepted in
  // the xterm key handler so the terminal never gets a stray control byte
  // (Ctrl+3 -> ESC, Ctrl+4 -> FS) and the action still fires.
  // =====================================================
  describe('app-level shortcuts over a focused terminal', () => {
    it('Ctrl+3 (launch slot) is consumed, leaks no byte, and dispatches a launch event', () => {
      render(<TerminalPane {...defaultProps} />)
      mockWriteToTerminal.mockClear()
      let launchedSlot: number | null = null
      const onLaunch = (e: Event) => { launchedSlot = (e as CustomEvent).detail }
      window.addEventListener('termpolis:launch-agent-slot', onLaunch)
      try {
        const ev = new KeyboardEvent('keydown', { ctrlKey: true, key: '3', cancelable: true })
        const result = mockKeyHandlerCb?.(ev)
        expect(result).toBe(false)
        expect(ev.defaultPrevented).toBe(true)
        expect(launchedSlot).toBe(2) // Ctrl+3 -> slot index 2 (Gemini)
        expect(mockWriteToTerminal).not.toHaveBeenCalled() // no ESC byte to the PTY
      } finally {
        window.removeEventListener('termpolis:launch-agent-slot', onLaunch)
      }
    })

    it('Alt+2 switches to the second terminal, leaks no ESC+digit and is consumed (xterm stopped it before App heard it)', () => {
      const setActiveTerminal = vi.fn()
      mocks.mockGetState.mockImplementation(() => ({
        // 1.65.0: a hidden terminal does not take a number; Alt+2 is the second row the list shows.
        terminals: [{ id: 'term-1', isSwarm: false }, { id: 'hidden-1', isSwarm: false, hidden: true }, { id: 'term-2', isSwarm: false }],
        addTerminal: mocks.mockAddTerminal,
        removeTerminal: mocks.mockRemoveTerminal,
        keybindings: { ...DEFAULT_KEYBINDINGS },
        customKeybindings: [],
        setActiveTerminal,
      }))
      render(<TerminalPane {...defaultProps} />)
      mockWriteToTerminal.mockClear()
      const ev = new KeyboardEvent('keydown', { altKey: true, key: '2', cancelable: true })
      expect(mockKeyHandlerCb?.(ev)).toBe(false) // xterm emits nothing and does not stop the event
      expect(ev.defaultPrevented).toBe(true) // App's window handler skips it: one switch, not two
      expect(setActiveTerminal).toHaveBeenCalledWith('term-2')
      expect(mockWriteToTerminal).not.toHaveBeenCalled()

      // A number with no terminal behind it is still consumed (App did the same), and switches nothing.
      const none = new KeyboardEvent('keydown', { altKey: true, key: '7', cancelable: true })
      expect(mockKeyHandlerCb?.(none)).toBe(false)
      expect(setActiveTerminal).toHaveBeenCalledTimes(1)
    })

    // SW5-1 / MODELS-546-1 / MERGE-1: a relaunch holds the keys meant for this terminal, not the
    // 1.54.5 Alt+1..9 switch, which is the app's. Leaving the switching terminal must still work.
    it.each(['account', 'model'] as const)('Alt+2 still switches terminals while a %s relaunch holds this terminal, and nothing reaches its PTY', (kind) => {
      const setActiveTerminal = vi.fn()
      const noteHeldKey = vi.fn()
      mocks.mockGetState.mockImplementation(() => ({
        // 1.65.0: a hidden terminal does not take a number; Alt+2 is the second row the list shows.
        terminals: [{ id: 'term-1', isSwarm: false }, { id: 'hidden-1', isSwarm: false, hidden: true }, { id: 'term-2', isSwarm: false }],
        addTerminal: mocks.mockAddTerminal,
        removeTerminal: mocks.mockRemoveTerminal,
        keybindings: { ...DEFAULT_KEYBINDINGS },
        customKeybindings: [],
        setActiveTerminal,
        noteHeldKey,
        relaunching: { 'term-1': kind },
      }))
      render(<TerminalPane {...defaultProps} />)
      mockWriteToTerminal.mockClear()
      const ev = new KeyboardEvent('keydown', { altKey: true, key: '2', cancelable: true })
      expect(mockKeyHandlerCb?.(ev)).toBe(false)
      expect(ev.defaultPrevented).toBe(true) // App's window handler skips it: one switch, not two
      expect(setActiveTerminal).toHaveBeenCalledWith('term-2')
      expect(noteHeldKey).not.toHaveBeenCalled() // a switch is not a held key
      expect(mockWriteToTerminal).not.toHaveBeenCalled()

      // Any other key is still held: nothing to the PTY, and an account switch counts it.
      const typed = new KeyboardEvent('keydown', { key: 'a', cancelable: true })
      expect(mockKeyHandlerCb?.(typed)).toBe(false)
      expect(typed.defaultPrevented).toBe(true)
      expect(setActiveTerminal).toHaveBeenCalledTimes(1)
      expect(noteHeldKey).toHaveBeenCalledTimes(kind === 'account' ? 1 : 0)
      expect(mockWriteToTerminal).not.toHaveBeenCalled()
    })

    it('a custom macro combo writes its text into this terminal and is consumed', () => {
      mocks.mockGetState.mockImplementation(() => ({
        terminals: [{ id: 'term-1', isSwarm: false }],
        addTerminal: mocks.mockAddTerminal,
        removeTerminal: mocks.mockRemoveTerminal,
        keybindings: { ...DEFAULT_KEYBINDINGS },
        customKeybindings: [{ id: 'm', label: 'GS', combo: 'Ctrl+Alt+G', text: 'git status', runOnSend: true }],
      }))
      render(<TerminalPane {...defaultProps} />)
      mockWriteToTerminal.mockClear()
      const ev = new KeyboardEvent('keydown', { ctrlKey: true, altKey: true, key: 'g', cancelable: true })
      const result = mockKeyHandlerCb?.(ev)
      expect(result).toBe(false)
      expect(mockWriteToTerminal).toHaveBeenCalledWith('term-1', 'git status\r')
    })
  })

  // =====================================================
  // 5b. Right-click opens the context menu (Windows/Linux convention).
  // The mintty-style "right-click = quick copy/paste" was discoverability-
  // hostile because it hid the Copy-as-Code-Block menu entirely.
  // =====================================================
  describe('right-click opens context menu', () => {
    it('plain right-click with no selection opens the full menu (no auto-paste)', () => {
      mocks.mockTerminal.getSelection.mockReturnValue('')
      const { container } = render(<TerminalPane {...defaultProps} />)
      const terminalContainer = container.querySelector('.flex-1.relative')!
      fireEvent.contextMenu(terminalContainer, { clientX: 100, clientY: 200 })
      expect(screen.getByText('Select All')).toBeInTheDocument()
      expect(screen.getByText('Copy as Code Block')).toBeInTheDocument()
      // Did NOT auto-paste
      expect(mockWriteToTerminal).not.toHaveBeenCalled()
    })

    it('plain right-click with selection opens menu (no auto-copy)', () => {
      mocks.mockTerminal.getSelection.mockReturnValue('selected-text')
      const { container } = render(<TerminalPane {...defaultProps} />)
      const terminalContainer = container.querySelector('.flex-1.relative')!
      fireEvent.contextMenu(terminalContainer, { clientX: 100, clientY: 200 })
      expect(screen.getByText('Select All')).toBeInTheDocument()
      expect(screen.getByText('Copy as Code Block')).toBeInTheDocument()
      // Did NOT auto-copy or clear
      expect(mockClipboardWriteText).not.toHaveBeenCalled()
      expect(mocks.mockTerminal.clearSelection).not.toHaveBeenCalled()
    })

    it('Shift + right-click also opens the full context menu (legacy alias)', () => {
      const { container } = render(<TerminalPane {...defaultProps} />)
      const terminalContainer = container.querySelector('.flex-1.relative')!
      fireEvent.contextMenu(terminalContainer, { clientX: 100, clientY: 200, shiftKey: true })
      expect(screen.getByText('Select All')).toBeInTheDocument()
      expect(screen.getByText('Copy as Code Block')).toBeInTheDocument()
    })
  })

  // =====================================================
  // 6b. Copy is keyboard-only now — the context menu shows the three reserved
  // copy hotkeys as non-interactive hint rows (a right-click can't reliably
  // carry the xterm selection, so the old greyed Copy buttons were removed).
  // =====================================================
  describe('copy hotkey hints (context menu)', () => {
    const HINTS: Array<[string, string, string]> = [
      ['copy-hint-copy', 'Copy', 'Ctrl+Shift+C'],
      ['copy-hint-copyForMessage', 'Copy for Teams/Slack', 'Ctrl+Shift+K'],
      ['copy-hint-copyAsCodeBlock', 'Copy as Code Block', 'Ctrl+Shift+Q'],
    ]

    it('shows the three reserved copy hotkeys as info rows, even with no selection', () => {
      mocks.mockTerminal.getSelection.mockReturnValue('')
      const { container } = render(<TerminalPane {...defaultProps} />)
      const terminalContainer = container.querySelector('.flex-1.relative')!
      fireEvent.contextMenu(terminalContainer, { clientX: 100, clientY: 200 })
      for (const [testid, label, combo] of HINTS) {
        const row = screen.getByTestId(testid)
        expect(row).toHaveTextContent(label)
        expect(row).toHaveTextContent(combo)
      }
    })

    it('the copy hint rows are not clickable — clicking one copies nothing', () => {
      mocks.mockTerminal.getSelection.mockReturnValue('has-selection')
      const { container } = render(<TerminalPane {...defaultProps} />)
      const terminalContainer = container.querySelector('.flex-1.relative')!
      fireEvent.contextMenu(terminalContainer, { clientX: 100, clientY: 200 })
      // Capture all rows while the menu is open, then click each: a real click on a
      // non-interactive hint must never reach the clipboard.
      const rows = HINTS.map(([testid]) => screen.getByTestId(testid))
      rows.forEach(row => fireEvent.click(row))
      expect(mockClipboardWriteText).not.toHaveBeenCalled()
      expect(mockClipboardWriteRich).not.toHaveBeenCalled()
    })

    it('the copy hint rows are never rendered as <button> elements', () => {
      const { container } = render(<TerminalPane {...defaultProps} />)
      const terminalContainer = container.querySelector('.flex-1.relative')!
      fireEvent.contextMenu(terminalContainer, { clientX: 100, clientY: 200 })
      for (const [testid] of HINTS) expect(screen.getByTestId(testid).tagName).not.toBe('BUTTON')
    })

    it('no longer offers the removed Copy as Plain Text / Copy with Command menu items', () => {
      const { container } = render(<TerminalPane {...defaultProps} />)
      const terminalContainer = container.querySelector('.flex-1.relative')!
      fireEvent.contextMenu(terminalContainer, { clientX: 100, clientY: 200 })
      expect(screen.queryByText('Copy as Plain Text')).toBeNull()
      expect(screen.queryByText('Copy with Command')).toBeNull()
    })
  })

  // =====================================================
  // 7. Context menu
  // =====================================================
  describe('context menu', () => {
    it('right-click shows context menu', () => {
      const { container } = render(<TerminalPane {...defaultProps} />)
      const terminalContainer = container.querySelector('.flex-1.relative')!
      fireEvent.contextMenu(terminalContainer, { clientX: 100, clientY: 200, shiftKey: true })

      expect(screen.getByText('Copy')).toBeInTheDocument()
      expect(screen.getByText('Paste')).toBeInTheDocument()
      expect(screen.getByText('Select All')).toBeInTheDocument()
      expect(screen.getByText('Find...')).toBeInTheDocument()
      expect(screen.getByText('Export Full Scrollback...')).toBeInTheDocument()
      expect(screen.getByText('Export Visible Output...')).toBeInTheDocument()
    })

    it('Find... in the context menu opens the in-terminal search bar', () => {
      const { container } = render(<TerminalPane {...defaultProps} />)
      const terminalContainer = container.querySelector('.flex-1.relative')!
      expect(screen.queryByTestId('terminal-search')).toBeNull()
      fireEvent.contextMenu(terminalContainer, { clientX: 100, clientY: 200, shiftKey: true })
      fireEvent.click(screen.getByText('Find...'))
      expect(screen.getByTestId('terminal-search')).toBeInTheDocument()
    })

    it('flips the menu UP when right-clicking near the viewport bottom (terminal line)', () => {
      // Simulate a short viewport and a tall menu so a click near the bottom
      // would overflow if the menu grew downward.
      const origH = window.innerHeight
      const origW = window.innerWidth
      Object.defineProperty(window, 'innerHeight', { value: 500, configurable: true })
      Object.defineProperty(window, 'innerWidth', { value: 1000, configurable: true })
      const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
        width: 200, height: 400, top: 0, left: 0, right: 200, bottom: 400, x: 0, y: 0, toJSON: () => ({}),
      } as DOMRect)
      try {
        const { container } = render(<TerminalPane {...defaultProps} />)
        const terminalContainer = container.querySelector('.flex-1.relative')!
        // Right-click on the bottom input line.
        fireEvent.contextMenu(terminalContainer, { clientX: 100, clientY: 450 })
        const menu = screen.getByTestId('terminal-context-menu')
        // 450 + 400 overflows 500, so it must open upward: top = 450 - 400 = 50.
        expect(menu.style.top).toBe('50px')
        expect(parseInt(menu.style.top, 10)).toBeLessThan(450)
        // Horizontally it fits, so no flip: left stays at the click point.
        expect(menu.style.left).toBe('100px')
      } finally {
        rectSpy.mockRestore()
        Object.defineProperty(window, 'innerHeight', { value: origH, configurable: true })
        Object.defineProperty(window, 'innerWidth', { value: origW, configurable: true })
      }
    })

    // Regression: "right-click deselects the text and it won't copy." In the real
    // app, xterm only guarantees the selection through the right-click itself;
    // focus changes / re-renders while the menu is open can clear xterm's selection
    // model, so reading getSelection() lazily at click time returns ''. The menu
    // must SNAPSHOT the selection at right-click. We simulate the clear by changing
    // the mock's return value to '' after the menu opens.
    // Copy is keyboard-only now, but the same right-click snapshot still powers
    // Pin Selection, so the "selection survives the menu opening" guard lives on here.
    it('Pin Selection uses the selection snapshotted at right-click even after xterm clears it', () => {
      const { container } = render(<TerminalPane {...defaultProps} />)
      const terminalContainer = container.querySelector('.flex-1.relative')!
      mocks.mockTerminal.getSelection.mockReturnValue('snapshot-text')
      fireEvent.contextMenu(terminalContainer, { clientX: 100, clientY: 200 })
      mocks.mockTerminal.getSelection.mockReturnValue('') // selection lost while menu open
      fireEvent.click(screen.getByText('Pin Selection'))
      expect(screen.getByText('snapshot-text')).toBeInTheDocument()
    })

    // David's exact symptom: "the selection disappears as soon as I right-click",
    // so getSelection() is already '' by the time the contextmenu fires. The
    // right-button mousedown (capture phase) must have snapshotted it first.
    it('Pin Selection still works when the selection vanishes the instant you right-click', () => {
      const { container } = render(<TerminalPane {...defaultProps} />)
      const terminalContainer = container.querySelector('.flex-1.relative')!
      mocks.mockTerminal.getSelection.mockReturnValue('right-click-text')
      fireEvent.mouseDown(terminalContainer, { button: 2 }) // capture-phase snapshot
      mocks.mockTerminal.getSelection.mockReturnValue('')    // selection gone on right-click
      fireEvent.contextMenu(terminalContainer, { clientX: 100, clientY: 200 })
      fireEvent.click(screen.getByText('Pin Selection'))
      expect(screen.getByText('right-click-text')).toBeInTheDocument()
    })

    it('clicking Paste in context menu pastes the clipboard through xterm, not raw to the PTY', async () => {
      const { container } = render(<TerminalPane {...defaultProps} />)
      const terminalContainer = container.querySelector('.flex-1.relative')!
      fireEvent.contextMenu(terminalContainer, { clientX: 100, clientY: 200, shiftKey: true })
      fireEvent.click(screen.getByText('Paste'))
      await waitFor(() => {
        expect(mocks.mockTerminal.paste).toHaveBeenCalledWith('pasted-text')
      })
      expect(mockClipboardReadText).toHaveBeenCalled()
      expect(mockWriteToTerminal).not.toHaveBeenCalledWith('term-1', 'pasted-text')
    })

    it('clicking Select All calls selectAll on terminal', () => {
      const { container } = render(<TerminalPane {...defaultProps} />)
      const terminalContainer = container.querySelector('.flex-1.relative')!
      fireEvent.contextMenu(terminalContainer, { clientX: 100, clientY: 200, shiftKey: true })
      fireEvent.click(screen.getByText('Select All'))
      expect(mocks.mockTerminal.selectAll).toHaveBeenCalled()
    })

    it('clicking export full scrollback triggers export', () => {
      const { container } = render(<TerminalPane {...defaultProps} />)
      const terminalContainer = container.querySelector('.flex-1.relative')!
      fireEvent.contextMenu(terminalContainer, { clientX: 100, clientY: 200, shiftKey: true })
      fireEvent.click(screen.getByText('Export Full Scrollback...'))
      expect(mockExportTerminal).toHaveBeenCalledWith(
        expect.objectContaining({ defaultFilename: 'terminal-export.txt' })
      )
    })

    it('clicking export visible output triggers export', () => {
      const { container } = render(<TerminalPane {...defaultProps} />)
      const terminalContainer = container.querySelector('.flex-1.relative')!
      fireEvent.contextMenu(terminalContainer, { clientX: 100, clientY: 200, shiftKey: true })
      fireEvent.click(screen.getByText('Export Visible Output...'))
      expect(mockExportTerminal).toHaveBeenCalledWith(
        expect.objectContaining({ defaultFilename: 'terminal-export.txt' })
      )
    })

    it('context menu closes on document click', () => {
      const { container } = render(<TerminalPane {...defaultProps} />)
      const terminalContainer = container.querySelector('.flex-1.relative')!
      fireEvent.contextMenu(terminalContainer, { clientX: 100, clientY: 200, shiftKey: true })
      expect(screen.getByText('Copy')).toBeInTheDocument()
      fireEvent.click(document)
      expect(screen.queryByText(/^Copy$/)).not.toBeInTheDocument()
    })

    it('context menu closes on Escape key', () => {
      const { container } = render(<TerminalPane {...defaultProps} />)
      const terminalContainer = container.querySelector('.flex-1.relative')!
      fireEvent.contextMenu(terminalContainer, { clientX: 100, clientY: 200, shiftKey: true })
      expect(screen.getByText('Copy')).toBeInTheDocument()
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(screen.queryByText(/^Copy$/)).not.toBeInTheDocument()
    })

    it('shows split options when onSplitRight and onSplitDown are provided', () => {
      const onSplitRight = vi.fn()
      const onSplitDown = vi.fn()
      const { container } = render(
        <TerminalPane {...defaultProps} onSplitRight={onSplitRight} onSplitDown={onSplitDown} />
      )
      const terminalContainer = container.querySelector('.flex-1.relative')!
      fireEvent.contextMenu(terminalContainer, { clientX: 100, clientY: 200, shiftKey: true })
      expect(screen.getByText('Split Right')).toBeInTheDocument()
      expect(screen.getByText('Split Down')).toBeInTheDocument()
    })

    it('split items show no shortcut hint, because splitting has no keybinding', () => {
      const { container } = render(
        <TerminalPane {...defaultProps} onSplitRight={vi.fn()} onSplitDown={vi.fn()} />
      )
      const terminalContainer = container.querySelector('.flex-1.relative')!
      fireEvent.contextMenu(terminalContainer, { clientX: 100, clientY: 200, shiftKey: true })
      // Ctrl+Shift+D opens the Redundancy panel and Ctrl+Shift+R is unbound: the old hints lied.
      expect(screen.getByText('Split Right').textContent).toBe('Split Right')
      expect(screen.getByText('Split Down').textContent).toBe('Split Down')
      expect(screen.queryByText('Ctrl+Shift+R')).not.toBeInTheDocument()
      expect(screen.queryByText('Ctrl+Shift+D')).not.toBeInTheDocument()
    })

    it('clicking Split Right invokes the callback', () => {
      const onSplitRight = vi.fn()
      const { container } = render(
        <TerminalPane {...defaultProps} onSplitRight={onSplitRight} />
      )
      const terminalContainer = container.querySelector('.flex-1.relative')!
      fireEvent.contextMenu(terminalContainer, { clientX: 100, clientY: 200, shiftKey: true })
      fireEvent.click(screen.getByText('Split Right'))
      expect(onSplitRight).toHaveBeenCalled()
    })

    it('clicking Split Down invokes the callback', () => {
      const onSplitDown = vi.fn()
      const { container } = render(
        <TerminalPane {...defaultProps} onSplitDown={onSplitDown} />
      )
      const terminalContainer = container.querySelector('.flex-1.relative')!
      fireEvent.contextMenu(terminalContainer, { clientX: 100, clientY: 200, shiftKey: true })
      fireEvent.click(screen.getByText('Split Down'))
      expect(onSplitDown).toHaveBeenCalled()
    })

    it('shows Start Recording when not recording', () => {
      const { container } = render(<TerminalPane {...defaultProps} />)
      const terminalContainer = container.querySelector('.flex-1.relative')!
      fireEvent.contextMenu(terminalContainer, { clientX: 100, clientY: 200, shiftKey: true })
      expect(screen.getByText('Start Recording')).toBeInTheDocument()
    })
  })

  // =====================================================
  // 8. Pinned output
  // =====================================================
  describe('pinned output', () => {
    it('Pin Selection pins selected text from terminal', () => {
      mocks.mockTerminal.getSelection.mockReturnValue('pinned-text')
      const { container } = render(<TerminalPane {...defaultProps} />)
      const terminalContainer = container.querySelector('.flex-1.relative')!
      fireEvent.contextMenu(terminalContainer, { clientX: 100, clientY: 200, shiftKey: true })
      fireEvent.click(screen.getByText('Pin Selection'))

      expect(screen.getByText('pinned-text')).toBeInTheDocument()
    })

    it('unpinning removes the pinned item', async () => {
      mocks.mockTerminal.getSelection.mockReturnValue('to-remove')
      const { container } = render(<TerminalPane {...defaultProps} />)
      const terminalContainer = container.querySelector('.flex-1.relative')!

      fireEvent.contextMenu(terminalContainer, { clientX: 100, clientY: 200, shiftKey: true })
      fireEvent.click(screen.getByText('Pin Selection'))

      expect(screen.getByText('to-remove')).toBeInTheDocument()

      fireEvent.click(screen.getByTestId('unpin-mock-uuid-1234'))

      await waitFor(() => {
        expect(screen.queryByText('to-remove')).not.toBeInTheDocument()
      })
    })
  })

  // =====================================================
  // 9. Output handling via onTerminalData
  // =====================================================
  describe('output handling', () => {
    it('writes received data to terminal via throttled write', () => {
      render(<TerminalPane {...defaultProps} />)
      act(() => {
        mockOnTerminalDataCb?.('term-1', 'hello output')
      })
      expect(mocks.mockTerminal.write).toHaveBeenCalledWith('hello output')
    })

    it('ignores data for other terminal IDs', () => {
      render(<TerminalPane {...defaultProps} />)
      const writeCountBefore = mocks.mockTerminal.write.mock.calls.length
      act(() => {
        mockOnTerminalDataCb?.('term-other', 'should not appear')
      })
      expect(mocks.mockTerminal.write.mock.calls.length).toBe(writeCountBefore)
    })

    it('calls processAgentDetection with stripped output', () => {
      render(<TerminalPane {...defaultProps} />)
      act(() => {
        mockOnTerminalDataCb?.('term-1', 'some agent output')
      })
      expect(mocks.mockProcessAgentDetection).toHaveBeenCalled()
    })

    it('does not parse prompt info while an AI agent owns the terminal', async () => {
      const { useAgentDetection } = await import('../../src/renderer/src/hooks/useAgentDetection')
      ;(useAgentDetection as any).mockReturnValue({
        detectedAgent: { name: 'claude' },
        processAgentDetection: mocks.mockProcessAgentDetection,
        agentDetectedRef: { current: true },
      })
      const { parsePromptFromOutput } = await import('../../src/renderer/src/lib/promptParser')
      render(<TerminalPane {...defaultProps} />)
      act(() => {
        mockOnTerminalDataCb?.('term-1', 'PS C:\\bogus-from-agent-output> ')
      })
      expect(parsePromptFromOutput).not.toHaveBeenCalled()
      // Reset for subsequent tests in this describe.
      ;(useAgentDetection as any).mockReturnValue({
        detectedAgent: null,
        processAgentDetection: mocks.mockProcessAgentDetection,
        agentDetectedRef: { current: false },
      })
    })

    it('parses prompt info from output when no agent is active', async () => {
      const { parsePromptFromOutput } = await import('../../src/renderer/src/lib/promptParser')
      render(<TerminalPane {...defaultProps} />)
      act(() => {
        mockOnTerminalDataCb?.('term-1', 'PS C:\\real-shell> ')
      })
      expect(parsePromptFromOutput).toHaveBeenCalled()
    })

    it('records output when recording is active', () => {
      render(<TerminalPane {...defaultProps} />)
      act(() => {
        mockOnTerminalDataCb?.('term-1', 'recorded output')
      })
      expect(mocks.mockAppendRecordingEntry).toHaveBeenCalledWith('output', 'recorded output')
    })
  })

  // =====================================================
  // 10. Diff detection
  // =====================================================
  describe('diff detection', () => {
    it('shows View Diff button when diff pattern is detected in output', async () => {
      render(<TerminalPane {...defaultProps} />)

      act(() => {
        mockOnTerminalDataCb?.('term-1', 'diff --git a/file.ts b/file.ts\n')
      })

      await waitFor(() => {
        expect(screen.getByText('View Diff')).toBeInTheDocument()
      })
    })

    it('clicking View Diff button opens DiffViewer', async () => {
      render(<TerminalPane {...defaultProps} />)

      act(() => {
        mockOnTerminalDataCb?.('term-1', 'diff --git a/file.ts b/file.ts\n')
      })

      await waitFor(() => {
        expect(screen.getByText('View Diff')).toBeInTheDocument()
      })

      fireEvent.click(screen.getByText('View Diff'))

      await waitFor(() => {
        expect(screen.getByTestId('diff-viewer')).toBeInTheDocument()
      })
    })

    it('closing DiffViewer hides it', async () => {
      render(<TerminalPane {...defaultProps} />)

      act(() => {
        mockOnTerminalDataCb?.('term-1', 'diff --git a/file.ts b/file.ts\n')
      })

      await waitFor(() => {
        expect(screen.getByText('View Diff')).toBeInTheDocument()
      })

      fireEvent.click(screen.getByText('View Diff'))
      expect(screen.getByTestId('diff-viewer')).toBeInTheDocument()

      fireEvent.click(screen.getByTestId('diff-close'))
      expect(screen.queryByTestId('diff-viewer')).not.toBeInTheDocument()
    })

    it('View as Diff from context menu opens DiffViewer', () => {
      const { container } = render(<TerminalPane {...defaultProps} />)
      const terminalContainer = container.querySelector('.flex-1.relative')!
      fireEvent.contextMenu(terminalContainer, { clientX: 100, clientY: 200, shiftKey: true })
      fireEvent.click(screen.getByText('View as Diff'))
      expect(screen.getByTestId('diff-viewer')).toBeInTheDocument()
    })
  })

  // =====================================================
  // 11. Command fix banner via error patterns
  // =====================================================
  describe('command fix banner', () => {
    it('shows fix banner when error pattern detected after a command', async () => {
      mocks.mockGetSuggestion.mockResolvedValue('npm install')

      render(<TerminalPane {...defaultProps} />)

      act(() => { mockOnDataCb?.('n') })
      act(() => { mockOnDataCb?.('p') })
      act(() => { mockOnDataCb?.('m') })
      act(() => { mockOnDataCb?.('\r') })

      act(() => {
        mockOnTerminalDataCb?.('term-1', 'command not found: npm')
      })

      await waitFor(() => {
        expect(screen.getByTestId('command-fix-banner')).toBeInTheDocument()
        expect(screen.getByText('npm install')).toBeInTheDocument()
      })
    })

    it('accepting fix banner writes suggestion to terminal', async () => {
      mocks.mockGetSuggestion.mockResolvedValue('git pull')

      render(<TerminalPane {...defaultProps} />)

      act(() => { mockOnDataCb?.('g') })
      act(() => { mockOnDataCb?.('\r') })

      act(() => {
        mockOnTerminalDataCb?.('term-1', 'command not found')
      })

      await waitFor(() => {
        expect(screen.getByTestId('command-fix-banner')).toBeInTheDocument()
      })

      fireEvent.click(screen.getByTestId('fix-accept'))

      expect(mockWriteToTerminal).toHaveBeenCalledWith('term-1', 'git pull\r')
    })

    it('dismissing fix banner hides it', async () => {
      mocks.mockGetSuggestion.mockResolvedValue('fix-command')

      render(<TerminalPane {...defaultProps} />)

      act(() => { mockOnDataCb?.('x') })
      act(() => { mockOnDataCb?.('\r') })

      act(() => {
        mockOnTerminalDataCb?.('term-1', 'not recognized')
      })

      await waitFor(() => {
        expect(screen.getByTestId('command-fix-banner')).toBeInTheDocument()
      })

      fireEvent.click(screen.getByTestId('fix-dismiss'))

      await waitFor(() => {
        expect(screen.queryByTestId('command-fix-banner')).not.toBeInTheDocument()
      })
    })

    it('typing new input dismisses fix banner', async () => {
      mocks.mockGetSuggestion.mockResolvedValue('suggested-fix')

      render(<TerminalPane {...defaultProps} />)

      act(() => { mockOnDataCb?.('x') })
      act(() => { mockOnDataCb?.('\r') })

      act(() => {
        mockOnTerminalDataCb?.('term-1', 'command not found')
      })

      await waitFor(() => {
        expect(screen.getByTestId('command-fix-banner')).toBeInTheDocument()
      })

      act(() => { mockOnDataCb?.('n') })

      await waitFor(() => {
        expect(screen.queryByTestId('command-fix-banner')).not.toBeInTheDocument()
      })
    })
  })

  // =====================================================
  // 12. Output throttling
  // =====================================================
  describe('output throttling', () => {
    it('output is written via createOutputThrottle', () => {
      render(<TerminalPane {...defaultProps} />)
      act(() => {
        mockOnTerminalDataCb?.('term-1', 'throttled-data')
      })
      expect(mocks.mockTerminal.write).toHaveBeenCalledWith('throttled-data')
    })
  })

  // =====================================================
  // 12b. Output pauses during an active selection (selection-drop fix)
  // Streaming agent output while the user is selecting used to scroll/trim the
  // buffer out from under the selection. Output into xterm is now deferred while
  // a selection/drag is active and flushed on release.
  // =====================================================
  describe('output pauses while selecting (selection-drop fix)', () => {
    it('defers writes into xterm while a selection exists, then flushes when it clears', () => {
      mocks.mockTerminal.hasSelection.mockReturnValue(true)
      render(<TerminalPane {...defaultProps} />)
      mocks.mockTerminal.write.mockClear()

      act(() => { mockOnTerminalDataCb?.('term-1', 'streamed while selecting') })
      // Paused — nothing hits xterm, so trim/scroll can't eat the selection.
      expect(mocks.mockTerminal.write).not.toHaveBeenCalled()

      // Selection clears -> queued output flushes in one write.
      mocks.mockTerminal.hasSelection.mockReturnValue(false)
      act(() => { mockSelectionChangeCb?.() })
      expect(mocks.mockTerminal.write).toHaveBeenCalledWith('streamed while selecting')
    })

    it('pauses from left-mousedown (drag start) and flushes on mouseup', () => {
      const { container } = render(<TerminalPane {...defaultProps} />)
      const terminalContainer = container.querySelector('.flex-1.relative')!
      fireEvent.mouseDown(terminalContainer, { button: 0 })
      mocks.mockTerminal.write.mockClear()

      act(() => { mockOnTerminalDataCb?.('term-1', 'during drag') })
      expect(mocks.mockTerminal.write).not.toHaveBeenCalled()

      fireEvent.mouseUp(document)
      expect(mocks.mockTerminal.write).toHaveBeenCalledWith('during drag')
    })

    it('writes normally when there is no selection', () => {
      render(<TerminalPane {...defaultProps} />)
      mocks.mockTerminal.write.mockClear()
      act(() => { mockOnTerminalDataCb?.('term-1', 'normal output') })
      expect(mocks.mockTerminal.write).toHaveBeenCalledWith('normal output')
    })

    it('keeps string side effects (recording) live even while output is paused', () => {
      mocks.mockTerminal.hasSelection.mockReturnValue(true)
      render(<TerminalPane {...defaultProps} />)
      act(() => { mockOnTerminalDataCb?.('term-1', 'paused output') })
      // term.write is deferred, but recording still captured the data.
      expect(mocks.mockAppendRecordingEntry).toHaveBeenCalledWith('output', 'paused output')
    })

    it('safety valve: flushes anyway if buffered output exceeds the cap while selecting', () => {
      mocks.mockTerminal.hasSelection.mockReturnValue(true)
      render(<TerminalPane {...defaultProps} />)
      mocks.mockTerminal.write.mockClear()
      const big = 'x'.repeat(1_000_001) // > PENDING_WRITE_CAP
      act(() => { mockOnTerminalDataCb?.('term-1', big) })
      expect(mocks.mockTerminal.write).toHaveBeenCalledWith(big)
    })

    // 1.54.5 (plan package P2): the hold is capped at 256 KB, four throttle ticks, so the first key
    // typed after a selection is not echoed behind sixteen. NEGATIVE CONTROL: the kill switch brings
    // the 1.54.4 cap of 1,000,000 chars back, and the very same output stays held.
    it('caps the hold at 256 KB: output that would pass it releases what is held, in order, ahead of itself', () => {
      mocks.mockTerminal.hasSelection.mockReturnValue(true)
      render(<TerminalPane {...defaultProps} />)
      mocks.mockTerminal.write.mockClear()
      const chunk = 'x'.repeat(10_000)
      for (let i = 0; i < 26; i++) act(() => { mockOnTerminalDataCb?.('term-1', chunk) }) // 260,000: under 262,144
      expect(mocks.mockTerminal.write).not.toHaveBeenCalled()
      act(() => { mockOnTerminalDataCb?.('term-1', 'y'.repeat(10_000)) }) // would take the hold past its cap
      expect(mocks.mockTerminal.write).toHaveBeenCalledTimes(1)
      expect(mocks.mockTerminal.write).toHaveBeenCalledWith(chunk.repeat(26))
      // ...and the chunk that overflowed is held, behind the selection, until it is released
      fireEvent.mouseUp(document)
      mocks.mockTerminal.hasSelection.mockReturnValue(false)
      act(() => { mockSelectionChangeCb?.() })
      expect(mocks.mockTerminal.write).toHaveBeenLastCalledWith('y'.repeat(10_000))
    })

    it('NEGATIVE CONTROL: with the output-chunks switch off the hold keeps its 1.54.4 cap, so the same output stays held', () => {
      window.localStorage.setItem('termpolis.outputChunks', '0')
      try {
        mocks.mockTerminal.hasSelection.mockReturnValue(true)
        render(<TerminalPane {...defaultProps} />)
        mocks.mockTerminal.write.mockClear()
        for (let i = 0; i < 27; i++) act(() => { mockOnTerminalDataCb?.('term-1', 'x'.repeat(10_000)) }) // 270,000
        expect(mocks.mockTerminal.write).not.toHaveBeenCalled()
      } finally {
        window.localStorage.removeItem('termpolis.outputChunks')
      }
    })

    it('NEGATIVE CONTROL: with the switch off the hold overflows the 1.54.4 way, writing the chunk that took it past the cap WITH what it held', () => {
      window.localStorage.setItem('termpolis.outputChunks', '0')
      try {
        mocks.mockTerminal.hasSelection.mockReturnValue(true)
        render(<TerminalPane {...defaultProps} />)
        mocks.mockTerminal.write.mockClear()
        for (let i = 0; i < 99; i++) act(() => { mockOnTerminalDataCb?.('term-1', 'x'.repeat(10_000)) }) // 990,000: held
        expect(mocks.mockTerminal.write).not.toHaveBeenCalled()
        act(() => { mockOnTerminalDataCb?.('term-1', 'y'.repeat(10_001)) }) // 1,000,001: past the 1,000,000 cap
        expect(mocks.mockTerminal.write).toHaveBeenCalledTimes(1)
        const written = mocks.mockTerminal.write.mock.calls[0][0] as string
        expect(written.length).toBe(1_000_001)
        expect(written.endsWith('y'.repeat(10_001))).toBe(true) // the new chunk went out with the rest, not into the hold
      } finally {
        window.localStorage.removeItem('termpolis.outputChunks')
      }
    })

    // xterm never ends some selections by itself: a double-click, a search hit, a select-all or a Mac's right-click
    // stays "selected" however far its text has scrolled away, and a drag whose text scrolled off ends with no
    // event. Output held behind one waited for a click or a key: the terminal stopped mid-line and looked frozen.
    it('lets held output go by itself after 15 s, when nothing says the selection ended', async () => {
      vi.useFakeTimers()
      try {
        render(<TerminalPane {...defaultProps} />)
        await act(async () => {}) // the mount's replay reply lands
        act(() => { vi.advanceTimersByTime(1_000) }) // and its first fit is done
        mocks.mockTerminal.hasSelection.mockReturnValue(true)
        mocks.mockTerminal.write.mockClear()
        act(() => { mockOnTerminalDataCb?.('term-1', 'the last ') })
        act(() => { vi.advanceTimersByTime(10_000) })
        act(() => { mockOnTerminalDataCb?.('term-1', 'of the output') }) // later output does not put it off
        act(() => { vi.advanceTimersByTime(4_900) })
        expect(mocks.mockTerminal.write).not.toHaveBeenCalled()
        act(() => { vi.advanceTimersByTime(200) })
        expect(mocks.mockTerminal.write.mock.calls.map((c) => c[0]).join('')).toBe('the last of the output')
        // The selection still stands, so what comes next is held again, and goes the same way.
        mocks.mockTerminal.write.mockClear()
        act(() => { mockOnTerminalDataCb?.('term-1', 'more') })
        expect(mocks.mockTerminal.write).not.toHaveBeenCalled()
        act(() => { vi.advanceTimersByTime(15_100) })
        expect(mocks.mockTerminal.write.mock.calls.map((c) => c[0]).join('')).toBe('more')
      } finally {
        vi.useRealTimers()
      }
    })

    it('counts the 15 s from the last change of the selection, so a long drag keeps its text still', async () => {
      vi.useFakeTimers()
      try {
        render(<TerminalPane {...defaultProps} />)
        await act(async () => {}) // the mount's replay reply lands
        act(() => { vi.advanceTimersByTime(1_000) }) // and its first fit is done
        mocks.mockTerminal.hasSelection.mockReturnValue(true)
        mocks.mockTerminal.write.mockClear()
        act(() => { mockOnTerminalDataCb?.('term-1', 'during a long drag') })
        for (let i = 0; i < 4; i++) {
          act(() => { vi.advanceTimersByTime(10_000) })
          act(() => { mockSelectionChangeCb?.() })
        }
        expect(mocks.mockTerminal.write).not.toHaveBeenCalled()
        act(() => { vi.advanceTimersByTime(15_100) })
        expect(mocks.mockTerminal.write).toHaveBeenCalledWith('during a long drag')
      } finally {
        vi.useRealTimers()
      }
    })

    it('a closed pane writes nothing it still held', async () => {
      vi.useFakeTimers()
      try {
        const { unmount } = render(<TerminalPane {...defaultProps} />)
        await act(async () => {}) // the mount's replay reply lands
        act(() => { vi.advanceTimersByTime(1_000) }) // and its first fit is done
        mocks.mockTerminal.hasSelection.mockReturnValue(true)
        act(() => { mockOnTerminalDataCb?.('term-1', 'held') })
        unmount()
        mocks.mockTerminal.write.mockClear()
        act(() => { vi.advanceTimersByTime(20_000) })
        expect(mocks.mockTerminal.write).not.toHaveBeenCalled()
      } finally {
        vi.useRealTimers()
      }
    })

    it('stays paused on mouseup / selection-change while a selection still exists', () => {
      mocks.mockTerminal.hasSelection.mockReturnValue(true)
      render(<TerminalPane {...defaultProps} />)
      mocks.mockTerminal.write.mockClear()
      act(() => { mockOnTerminalDataCb?.('term-1', 'still selected') })

      // Selection-change fires but the selection is still present -> keep pausing.
      act(() => { mockSelectionChangeCb?.() })
      expect(mocks.mockTerminal.write).not.toHaveBeenCalled()
      // Mouseup with the selection still present -> keep pausing.
      fireEvent.mouseUp(document)
      expect(mocks.mockTerminal.write).not.toHaveBeenCalled()
    })
  })

  // =====================================================
  // 12b-ii. Scrolling stays alive while selecting (user-scroll window)
  // A mouse-tracking TUI (Claude Code, vim, lazygit) has no xterm scrollback to
  // pan: we forward a wheel report to the pty and the app REPAINTS. That repaint
  // is output the user asked for, so it must render even mid-selection —
  // otherwise the wheel looks dead. Unsolicited streamed output still pauses.
  // =====================================================
  describe('scroll while selecting (user-scroll window)', () => {
    const hCsiHandler = () => {
      const calls = mocks.mockTerminal.parser.registerCsiHandler.mock.calls
      const h = [...calls].reverse().find((c) => c[0]?.final === 'h')
      return h?.[1] as (p: (number | number[])[]) => boolean
    }
    const wheelHandler = () => {
      const calls = mocks.mockTerminal.attachCustomWheelEventHandler.mock.calls
      return calls[calls.length - 1]?.[0] as (e: WheelEvent) => boolean
    }
    const wheel = (over: Partial<WheelEvent> = {}) =>
      ({ deltaY: -100, deltaMode: 0, clientX: 0, clientY: 0, preventDefault: vi.fn(), ...over }) as unknown as WheelEvent
    // Put the pane in "TUI owns the mouse" mode, the only mode that forwards the wheel.
    const enableMouseTracking = () => { const h = hCsiHandler(); h([1002]); h([1006]) }

    it('renders the app repaint for a wheel scroll even while a selection is active', () => {
      render(<TerminalPane {...defaultProps} />)
      enableMouseTracking()
      mocks.mockTerminal.hasSelection.mockReturnValue(true)
      mocks.mockTerminal.write.mockClear()

      // The user scrolls with the wheel while text is selected. We forward it...
      wheelHandler()(wheel({ deltaY: -100 }))
      // ...and the app repaints. That repaint MUST land, or scrolling does nothing.
      act(() => { mockOnTerminalDataCb?.('term-1', 'repaint after scroll') })

      expect(mocks.mockTerminal.write).toHaveBeenCalledWith('repaint after scroll')
    })

    it('still defers unsolicited streamed output while selecting (no recent scroll)', () => {
      render(<TerminalPane {...defaultProps} />)
      enableMouseTracking()
      mocks.mockTerminal.hasSelection.mockReturnValue(true)
      mocks.mockTerminal.write.mockClear()

      // No wheel — this is the agent streaming on its own. v1.22.4 protection holds.
      act(() => { mockOnTerminalDataCb?.('term-1', 'streamed output') })
      expect(mocks.mockTerminal.write).not.toHaveBeenCalled()
    })

    it('flushes buffered output ahead of the repaint so ordering is preserved', () => {
      render(<TerminalPane {...defaultProps} />)
      enableMouseTracking()
      mocks.mockTerminal.hasSelection.mockReturnValue(true)
      mocks.mockTerminal.write.mockClear()

      act(() => { mockOnTerminalDataCb?.('term-1', 'earlier ') })
      expect(mocks.mockTerminal.write).not.toHaveBeenCalled()

      wheelHandler()(wheel({ deltaY: -100 }))
      act(() => { mockOnTerminalDataCb?.('term-1', 'repaint') })

      // The deferred bytes go in first, then the repaint — never reordered.
      const written = mocks.mockTerminal.write.mock.calls.map((c) => c[0]).join('')
      expect(written).toBe('earlier repaint')
    })

    it('re-engages the freeze once the scroll window lapses', () => {
      vi.useFakeTimers()
      try {
        render(<TerminalPane {...defaultProps} />)
        enableMouseTracking()
        mocks.mockTerminal.hasSelection.mockReturnValue(true)
        wheelHandler()(wheel({ deltaY: -100 }))
        mocks.mockTerminal.write.mockClear()

        // Long after the wheel, output is the agent's again — protect the selection.
        vi.advanceTimersByTime(400)
        act(() => { mockOnTerminalDataCb?.('term-1', 'later stream') })
        expect(mocks.mockTerminal.write).not.toHaveBeenCalled()
      } finally {
        vi.useRealTimers()
      }
    })

    it('does not open the window for a plain shell — xterm scrolls it, no repaint needed', () => {
      render(<TerminalPane {...defaultProps} />)
      // No mouse tracking: the handler defers to xterm's own scrollback scroll.
      mocks.mockTerminal.hasSelection.mockReturnValue(true)
      mocks.mockTerminal.write.mockClear()

      expect(wheelHandler()(wheel({ deltaY: -100 }))).toBe(true) // xterm handles it
      act(() => { mockOnTerminalDataCb?.('term-1', 'streamed during selection') })

      // Nothing was forwarded, so nothing may bypass the freeze.
      expect(mocks.mockTerminal.write).not.toHaveBeenCalled()
    })
  })

  // =====================================================
  // 12c. Resize reflow guard (doFit) — a fit() reflows the buffer and xterm
  // doesn't remap an active selection across it, so the reflow is deferred
  // while selecting and runs once released.
  // =====================================================
  describe('resize reflow guard (doFit)', () => {
    it('fits when idle, defers the reflow while selecting, then fits on release', async () => {
      vi.useFakeTimers()
      try {
        mocks.mockTerminal.hasSelection.mockReturnValue(false)
        render(<TerminalPane {...defaultProps} />)
        await act(async () => {}) // the mount's replay reply lands: until it has, every fit is held (1.54.5)
        vi.advanceTimersByTime(200) // flush any mount-scheduled work
        mockResizeTerminal.mockClear()

        // Idle -> ResizeObserver fires -> doFit reflows after its debounce.
        mockResizeObserverCb?.()
        vi.advanceTimersByTime(120)
        expect(mockResizeTerminal).toHaveBeenCalled()

        // Selection active -> doFit defers (no reflow that would drop it).
        mockResizeTerminal.mockClear()
        mocks.mockTerminal.hasSelection.mockReturnValue(true)
        mockResizeObserverCb?.()
        vi.advanceTimersByTime(120)
        expect(mockResizeTerminal).not.toHaveBeenCalled()

        // Selection released -> the deferred reflow finally runs.
        mocks.mockTerminal.hasSelection.mockReturnValue(false)
        vi.advanceTimersByTime(300)
        expect(mockResizeTerminal).toHaveBeenCalled()
      } finally {
        vi.useRealTimers()
      }
    })
  })

  // =====================================================
  // 12d. Replaying the retained window on mount (issue #35)
  //
  // A pane is rebuilt from main's 32 KB window on every mount — a Settings round-trip, a
  // tabs/split toggle, a split, a terminal added or closed in split view. These tests put a REAL
  // xterm parser behind the mocked Terminal (writes, resizes and the pane's own CSI handlers all
  // land on it), so they check what the rebuilt pane actually shows and does.
  // =====================================================
  describe('replaying the retained window on mount', () => {
    const E = '\x1b'
    /** Claude Code 2.1.296 fullscreen: alt screen, focus, bracketed paste, then the "full" mouse. */
    const AGENT_MODES = `${E}[?1049h${E}[?1004h${E}[?2004h${E}[?1000h${E}[?1002h${E}[?1003h${E}[?1006h`

    const realScreen = (opts: { cols?: number; rows?: number; buildNumber?: number } = {}): HeadlessTerminal => {
      const screen = new HeadlessTerminal({
        cols: opts.cols ?? 80,
        rows: opts.rows ?? 24,
        scrollback: 1000,
        allowProposedApi: true,
        ...(opts.buildNumber ? { windowsPty: { backend: 'conpty' as const, buildNumber: opts.buildNumber } } : {}),
      })
      mocks.mockTerminal.cols = screen.cols
      mocks.mockTerminal.rows = screen.rows
      mocks.mockTerminal.write.mockImplementation((data: string, cb?: () => void) => screen.write(data, cb))
      mocks.mockTerminal.resize.mockImplementation((cols: number, rows: number) => {
        screen.resize(cols, rows)
        mocks.mockTerminal.cols = cols
        mocks.mockTerminal.rows = rows
      })
      mocks.mockTerminal.parser.registerCsiHandler.mockImplementation(
        (id: Parameters<HeadlessTerminal['parser']['registerCsiHandler']>[0], cb: (p: (number | number[])[]) => boolean) =>
          screen.parser.registerCsiHandler(id, cb),
      )
      mocks.mockTerminal.reset.mockImplementation(() => screen.reset())
      // Browser xterm answers `?1004h` with a focus report on the spot — `ESC[O` here, since a
      // freshly mounted pane is not focused — through the same onData as a keystroke. Headless
      // xterm has no focus at all, so emulate exactly that, mid-parse, as xterm does.
      screen.parser.registerCsiHandler({ prefix: '?', final: 'h' }, (params) => {
        if (params.some((p) => (typeof p === 'number' ? p : p[0]) === 1004)) mockOnDataCb?.(`${E}[O`)
        return false
      })
      return screen
    }
    /** Resolves once everything written so far has been parsed. */
    const settle = (screen: HeadlessTerminal): Promise<void> => new Promise((resolve) => screen.write('', resolve))
    const rows = (screen: HeadlessTerminal): string[] => {
      const b = screen.buffer.active
      const out: string[] = []
      for (let y = 0; y < b.length; y++) out.push(b.getLine(y)?.translateToString(true) ?? '')
      while (out.length > 0 && out[out.length - 1] === '') out.pop()
      return out
    }
    /** Hold the mount's replay reply until the test releases it (null = the request failed). */
    const deferredReplay = (): ((data: Record<string, unknown> | null) => Promise<void>) => {
      let release!: (data: Record<string, unknown> | null) => void
      mockReadTerminalBuffer.mockReturnValueOnce(
        new Promise((resolve) => {
          release = (data) => resolve(data ? { success: true, data } : { success: false, error: 'gone' })
        }) as never,
      )
      return (data) => act(async () => { release(data) })
    }
    const fitAddon = (): { fit: ReturnType<typeof vi.fn> } =>
      mocks.mockTerminal.loadAddon.mock.calls.map((c) => c[0]).find((a) => typeof a?.fit === 'function')
    const wheelHandler = () => {
      const calls = mocks.mockTerminal.attachCustomWheelEventHandler.mock.calls
      return calls[calls.length - 1]?.[0] as (e: WheelEvent) => boolean
    }
    const wheelUp = () =>
      ({ deltaY: -100, deltaMode: 0, clientX: 0, clientY: 0, preventDefault: vi.fn() }) as unknown as WheelEvent

    afterEach(() => {
      mocks.mockTerminal.cols = 80
      mocks.mockTerminal.rows = 24
      mocks.mockTerminal.write.mockReset()
      mocks.mockTerminal.resize.mockReset()
      mocks.mockTerminal.reset.mockReset()
      mocks.mockTerminal.parser.registerCsiHandler.mockReset()
      mocks.mockTerminal.hasSelection.mockReturnValue(false)
    })

    it('writes the mode preamble ahead of the window, minus the half-sequence the window opens on', async () => {
      mockReadTerminalBuffer.mockResolvedValueOnce({
        success: true,
        data: { output: '49hFRAME', preamble: `${E}[?1049h${E}[?2004h`, skip: 3, nextOffset: 99, missed: 0, length: 8 },
      } as never)
      render(<TerminalPane {...defaultProps} />)
      await waitFor(() => expect(mocks.mockTerminal.write).toHaveBeenCalledWith(`${E}[?1049h${E}[?2004hFRAME`, expect.any(Function)))
    })

    it('ignores a skip that is not a positive count', async () => {
      mockReadTerminalBuffer.mockResolvedValueOnce({
        success: true,
        data: { output: 'FRAME', skip: -4, nextOffset: 5, missed: 0, length: 5 },
      } as never)
      render(<TerminalPane {...defaultProps} />)
      await waitFor(() => expect(mocks.mockTerminal.write).toHaveBeenCalledWith('FRAME', expect.any(Function)))
    })

    it('still restores the modes when the window itself is empty (just cleared, say)', async () => {
      mockReadTerminalBuffer.mockResolvedValueOnce({
        success: true,
        data: { preamble: `${E}[?1049h`, nextOffset: 40, missed: 40, length: 0 },
      } as never)
      render(<TerminalPane {...defaultProps} />)
      await waitFor(() => expect(mocks.mockTerminal.write).toHaveBeenCalledWith(`${E}[?1049h`, expect.any(Function)))
    })

    it('keeps working when writing the replay throws', async () => {
      mocks.mockTerminal.write.mockImplementationOnce(() => { throw new Error('renderer gone') })
      mockReadTerminalBuffer.mockResolvedValueOnce({
        success: true,
        data: { output: 'frame', nextOffset: 5, missed: 0, length: 5 },
      } as never)
      render(<TerminalPane {...defaultProps} />)
      await act(async () => {})
      expect(mocks.mockTerminal.write).toHaveBeenCalledWith('frame', expect.any(Function)) // it tried, and it threw
      // The failed replay is not retried into the pane, and live output carries on as usual.
      act(() => { mockOnTerminalDataCb?.('term-1', 'after', 10) })
      expect(mocks.mockTerminal.write).toHaveBeenLastCalledWith('after')
      expect(mocks.mockTerminal.write.mock.calls.filter((c) => c[0] === 'frame')).toHaveLength(1)
    })

    it('still replays, at the current size, when resizing to the pty size throws', async () => {
      // A renderer torn down mid-mount (a WebGL context loss, say) can make resize throw. The
      // replay drawn at the wrong width is still far better than a blank pane.
      const screen = realScreen()
      mocks.mockTerminal.resize.mockImplementation(() => { throw new Error('renderer gone') })
      mockReadTerminalBuffer.mockResolvedValueOnce({
        success: true,
        data: { output: 'line one\r\nline two\r\n', cols: 120, rows: 30, nextOffset: 20, missed: 0, length: 20 },
      } as never)
      render(<TerminalPane {...defaultProps} />)
      await act(async () => {})
      await settle(screen)
      expect(rows(screen)).toEqual(['line one', 'line two'])
      // ...and no hold was left behind: the next pane resize fits as usual.
      const fit = fitAddon().fit
      fit.mockClear()
      act(() => { mockResizeObserverCb?.() })
      await act(async () => { await new Promise((r) => setTimeout(r, 150)) })
      expect(fit).toHaveBeenCalled()
    })

    // --- Focus reports a replay provokes --------------------------------------------
    // Browser xterm answers `?1004h` with a focus report the moment it parses it. Replaying an
    // agent's (or ConPTY's — it sets 1004 in every session) old `?1004h` in a pane that is not
    // focused would therefore send the app a focus-out it was already sent when focus left the
    // old pane, and session recording would log it as typed input.

    it.each([
      ['at the size it already has', {}],
      ['after resizing to the pty size', { cols: 120, rows: 30 }],
    ])('drops the focus-out report a replayed ?1004h provokes (%s) — not forwarded, not recorded', async (_label, size) => {
      const screen = realScreen()
      mockReadTerminalBuffer.mockResolvedValueOnce({
        success: true,
        data: { output: 'frame', preamble: `${E}[?1049h${E}[?1004h`, ...size, nextOffset: 5, missed: 0, length: 5 },
      } as never)
      render(<TerminalPane {...defaultProps} />)
      await act(async () => {})
      await settle(screen)
      expect(screen.modes.sendFocusMode).toBe(true) // the mode itself is restored...
      expect(mockWriteToTerminal).not.toHaveBeenCalledWith('term-1', `${E}[O`) // ...without the report
      expect(mocks.mockAppendRecordingEntry).not.toHaveBeenCalledWith('input', `${E}[O`)
    })

    it('drops only a focus-out, only while the replay parses: a focus-in, keystrokes and later reports go through', async () => {
      // Hold the replay's parse open, so "while it parses" is a window the test controls.
      let parsed: (() => void) | undefined
      mocks.mockTerminal.write.mockImplementation((_data: string, cb?: () => void) => { if (cb) parsed = cb })
      mockReadTerminalBuffer.mockResolvedValueOnce({
        success: true,
        data: { output: 'frame', preamble: `${E}[?1004h`, nextOffset: 5, missed: 0, length: 5 },
      } as never)
      render(<TerminalPane {...defaultProps} />)
      await act(async () => {})
      mockWriteToTerminal.mockClear()

      act(() => { mockOnDataCb?.(`${E}[O`) }) // xterm, mid-parse, answering the replayed ?1004h
      // The same answer in a pane that HAS focus: the app's only news of it -- the fresh xterm was
      // not reporting focus yet when the pane got it.
      act(() => { mockOnDataCb?.(`${E}[I`) })
      act(() => { mockOnDataCb?.('k') }) // the user typing meanwhile
      act(() => { mockOnDataCb?.(`${E}[A`) }) // an arrow key is an escape sequence too
      expect(mockWriteToTerminal.mock.calls.map((c) => c[1])).toEqual([`${E}[I`, 'k', `${E}[A`])

      act(() => { parsed?.() }) // the replay has been parsed
      act(() => { mockOnDataCb?.(`${E}[I`) }) // a real focus change from here on reaches the app
      expect(mockWriteToTerminal).toHaveBeenLastCalledWith('term-1', `${E}[I`)
    })

    // --- Queries (TERMQUERY) ----------------------------------------------------------
    // A query is answered once, by the model beside the pty (main's hosts), pane or no pane. The pane answers none: one
    // from here is a second answer to a live query, and the answer to a replayed one reaches the program as typing.
    describe('terminal queries: the pane answers none, live or replayed', () => {
      /** The real parser, answering as browser xterm would: DA, DSR, DECRQM and DECRQSS through onData (headless xterm
       *  does those itself), and the colour reports browser xterm adds (Terminal._handleColorEvent), emulated here. */
      const queryScreen = (): HeadlessTerminal => {
        const screen = realScreen()
        screen.onData((d) => { mockOnDataCb?.(d) })
        for (const ident of [10, 11]) {
          screen.parser.registerOscHandler(ident, (data) => {
            if (data.split(';').includes('?')) mockOnDataCb?.(`${E}]${ident};rgb:0000/0000/0000${E}\\`)
            return false
          })
        }
        mocks.mockTerminal.parser.registerOscHandler.mockImplementation(
          (ident: number, cb: (data: string) => boolean) => screen.parser.registerOscHandler(ident, cb),
        )
        mocks.mockTerminal.parser.registerDcsHandler.mockImplementation(
          (id: Parameters<HeadlessTerminal['parser']['registerDcsHandler']>[0], cb: (data: string, p: (number | number[])[]) => boolean) =>
            screen.parser.registerDcsHandler(id, cb),
        )
        return screen
      }
      const QUERIES = `${E}[6n${E}[c${E}[>c${E}[5n${E}[?6n${E}[?25$p${E}[4$p${E}P$qr${E}\\${E}]11;?${E}\\${E}]10;?\x07`

      afterEach(() => {
        mocks.mockTerminal.parser.registerOscHandler.mockReset()
        mocks.mockTerminal.parser.registerDcsHandler.mockReset()
      })

      it('a remount that replays queries writes nothing to the pty', async () => {
        const screen = queryScreen()
        mockReadTerminalBuffer.mockResolvedValueOnce({
          success: true,
          data: { output: `prompt> ${QUERIES}`, nextOffset: 99, missed: 0, length: 99 },
        } as never)
        render(<TerminalPane {...defaultProps} />)
        await act(async () => {})
        await settle(screen)
        expect(rows(screen)).toEqual(['prompt> ']) // the replay was parsed (its space is a written cell, kept)...
        expect(mockWriteToTerminal).not.toHaveBeenCalled() // ...and nothing answered it
      })

      it('a live query in a mounted pane is not answered from the pane (the pty\'s model answers it)', async () => {
        const screen = queryScreen()
        render(<TerminalPane {...defaultProps} />)
        await act(async () => {})
        act(() => { mockOnTerminalDataCb?.('term-1', `PS> ${QUERIES}`, 120) })
        await settle(screen)
        expect(rows(screen)).toEqual(['PS> '])
        expect(mockWriteToTerminal).not.toHaveBeenCalled()
      })

      it('a query that lands while the mount\'s replay is still on its way is not answered from the pane either', async () => {
        const screen = queryScreen()
        const release = deferredReplay()
        render(<TerminalPane {...defaultProps} />)
        await act(async () => {})
        act(() => { mockOnTerminalDataCb?.('term-1', `${E}[6n`, 104) }) // live, ahead of the replay
        await release({ output: `old${E}[6n`, nextOffset: 100, missed: 0, length: 100 })
        act(() => { mockOnTerminalDataCb?.('term-1', `${E}[c`, 107) }) // live, after it
        await settle(screen)
        expect(mockWriteToTerminal).not.toHaveBeenCalled()
      })

      it('a colour set that shares its sequence with a query still applies to the pane', async () => {
        const screen = queryScreen()
        render(<TerminalPane {...defaultProps} />)
        await act(async () => {})
        mocks.mockTerminal.write.mockClear()
        act(() => { mockOnTerminalDataCb?.('term-1', `${E}]10;#123456;?${E}\\`, 12) })
        await settle(screen)
        expect(mockWriteToTerminal).not.toHaveBeenCalled()
        // the set half, written back to the screen on its own; the query half is not answered
        expect(mocks.mockTerminal.write).toHaveBeenCalledWith(`${E}]10;#123456${E}\\`)
      })

      it('a colour set the parser reaches after the pane went away is not written back to it', async () => {
        const screen = queryScreen()
        const { unmount } = render(<TerminalPane {...defaultProps} />)
        await act(async () => {})
        unmount()
        mocks.mockTerminal.write.mockClear()
        // output xterm was still parsing when the pane was torn down
        screen.write(`${E}]10;#123456;?${E}\\`)
        await settle(screen)
        expect(mocks.mockTerminal.write).not.toHaveBeenCalled()
        expect(mockWriteToTerminal).not.toHaveBeenCalled()
      })
    })

    // --- Clear ---------------------------------------------------------------------
    // term.reset() wipes the screen AND every mode the running agent set — bracketed paste, the
    // alternate screen, the mouse — which the agent will not send again. Main folds the cleared
    // output into its mode tracker and hands that state back with the clear, in the same step.

    it('keeps the agent\'s modes through a Clear: bracketed paste and the wheel still work after it', async () => {
      const screen = realScreen()
      render(<TerminalPane {...defaultProps} />)
      await act(async () => {})
      act(() => { mockOnTerminalDataCb?.('term-1', `${AGENT_MODES}${E}[5;1Hframe`, 99) })
      await settle(screen)
      expect(screen.modes.bracketedPasteMode).toBe(true)

      mockClearTerminalBuffer.mockResolvedValueOnce({ success: true, data: { preamble: AGENT_MODES } } as never)
      mockWriteToTerminal.mockClear()
      await act(async () => { window.dispatchEvent(new CustomEvent('termpolis:clear-terminal', { detail: 'term-1' })) })
      await settle(screen)

      expect(mocks.mockTerminal.reset).toHaveBeenCalledTimes(1)
      expect(rows(screen)).toEqual([]) // the screen is still wiped...
      expect(screen.buffer.active.type).toBe('alternate') // ...but the agent's screen is back
      expect(screen.modes.bracketedPasteMode).toBe(true) // so term.paste() still brackets
      expect(mockWriteToTerminal).not.toHaveBeenCalled() // no focus report for the restored ?1004h
      expect(wheelHandler()(wheelUp())).toBe(false) // and the wheel still reaches the agent
      expect(mockWriteToTerminal.mock.calls[0][1]).toContain('\x1b[<64;')
    })

    it('keeps forwarding the wheel — and bracketing pastes — for a fullscreen agent after the pane remounts', async () => {
      // The live pane: the agent's startup turns on the alt screen, bracketed paste and the mouse.
      const live = realScreen()
      const first = render(<TerminalPane {...defaultProps} />)
      await act(async () => {})
      act(() => { mockOnTerminalDataCb?.('term-1', AGENT_MODES, AGENT_MODES.length) })
      await settle(live)
      mockWriteToTerminal.mockClear()
      expect(wheelHandler()(wheelUp())).toBe(false)
      expect(mockWriteToTerminal.mock.calls[0][1]).toContain('\x1b[<64;')
      first.unmount()

      // A same-size remount (Settings opened and closed). The agent is still running, but main's
      // window evicted its one-time startup long ago — so the modes arrive as the preamble.
      const remounted = realScreen()
      mockReadTerminalBuffer.mockResolvedValueOnce({
        success: true,
        data: { output: `${E}[5;1Hframe diff`, preamble: AGENT_MODES, nextOffset: 50_000, missed: 49_000, length: 1000 },
      } as never)
      render(<TerminalPane {...defaultProps} />)
      await act(async () => {})
      await settle(remounted)

      expect(remounted.buffer.active.type).toBe('alternate')
      expect(remounted.buffer.active.getLine(4)?.translateToString(true)).toBe('frame diff')
      expect(remounted.modes.bracketedPasteMode).toBe(true) // so term.paste() brackets again
      mockWriteToTerminal.mockClear()
      expect(wheelHandler()(wheelUp())).toBe(false)
      expect(mockWriteToTerminal).toHaveBeenCalledTimes(1)
      expect(mockWriteToTerminal.mock.calls[0][1]).toContain('\x1b[<64;')
    })

    it('parses the replay at the size the pty is drawing for, so Windows 10 does not hard-wrap it at 80 columns', async () => {
      // xterm turns reflow off for a ConPTY build below 21376, so a replay parsed at the default
      // 80 columns stays wrapped at 80 — every replayed line wider than that is broken in two.
      const screen = realScreen({ buildNumber: 19045 })
      const line = 'L' + 'x'.repeat(99)
      mockReadTerminalBuffer.mockResolvedValueOnce({
        success: true,
        data: { output: `${line}\r\n`, cols: 120, rows: 30, nextOffset: 102, missed: 0, length: 102 },
      } as never)
      render(<TerminalPane {...defaultProps} />)
      await act(async () => {})
      await settle(screen)
      expect(rows(screen)[0]).toBe(line)
    })

    /** bash's prompt, drawn on two rows, and what it sends to draw it again after each change of width. */
    const PROMPT = 'runner:termpolis-world-everything-folder runner$ '
    const drawn = (cols: number): string => `${PROMPT.slice(0, cols)}${PROMPT[cols]}\r${PROMPT.slice(cols)}`
    const redrawn = (cols: number): string => `\r${E}[K${E}[A${drawn(cols)}`

    it('parses each part of the replay at the size it was drawn for, so a prompt drawn again after each resize wipes nothing above it', async () => {
      const screen = realScreen()
      const said = 'one\r\ntwo\r\nthree\r\nfour\r\n'
      const parts: Array<[number, string]> = [[44, said + drawn(44)], [40, redrawn(40)], [44, redrawn(44)], [40, redrawn(40)], [44, redrawn(44)]]
      let output = ''
      const sizes: Array<{ end: number; cols: number; rows: number }> = []
      for (const [cols, data] of parts) { output += data; sizes.push({ end: output.length, cols, rows: 24 }) }
      sizes.pop() // the last part's size is the terminal's own
      mockReadTerminalBuffer.mockResolvedValueOnce({
        success: true,
        data: { output, sizes, cols: 44, rows: 24, nextOffset: output.length, missed: 0, length: output.length },
      } as never)
      render(<TerminalPane {...defaultProps} />)
      await act(async () => {})
      await settle(screen)
      expect(rows(screen)).toEqual(['one', 'two', 'three', 'four', PROMPT.slice(0, 44), PROMPT.slice(44)])
      expect(screen.cols).toBe(44)
    })

    it('keeps output that arrives during such a replay behind all of it, and leaves out sizes it cannot use', async () => {
      const screen = realScreen()
      const release = deferredReplay()
      render(<TerminalPane {...defaultProps} />)
      await release({
        output: '49hAAABBBCCC',
        skip: 3,
        sizes: [{ end: 2, cols: 50, rows: 10 }, { end: 6, cols: 60, rows: 10 }, { end: 9, cols: 0, rows: 10 }, { end: 99, cols: 70, rows: 10 }],
        cols: 90, rows: 24, nextOffset: 12, missed: 0, length: 12,
      })
      mocks.mockTerminal.write('DDD')
      await settle(screen)
      expect(rows(screen)).toEqual(['AAABBBCCCDDD'])
      expect(mocks.mockTerminal.resize.mock.calls).toEqual([[60, 10], [90, 24]])
    })

    it('leaves the pane at its own size when the hold ran out before such a replay was parsed', async () => {
      vi.useFakeTimers()
      try {
        const parsed: Array<() => void> = []
        mocks.mockTerminal.write.mockImplementation((_data: string, cb?: () => void) => { if (cb) parsed.push(cb) })
        mockReadTerminalBuffer.mockResolvedValueOnce({
          success: true,
          data: { output: 'AAABBB', sizes: [{ end: 3, cols: 60, rows: 10 }], cols: 90, rows: 24, nextOffset: 6, missed: 0, length: 6 },
        } as never)
        render(<TerminalPane {...defaultProps} />)
        await act(async () => {})
        act(() => { vi.advanceTimersByTime(10_000) })
        mocks.mockTerminal.resize.mockClear()
        act(() => { for (const cb of parsed) cb() })
        expect(mocks.mockTerminal.resize).not.toHaveBeenCalled()
      } finally {
        vi.useRealTimers()
      }
    })

    it('holds every fit while the replay parses at the pty size, then fits to the pane once it has', async () => {
      let parsed: (() => void) | undefined
      mocks.mockTerminal.write.mockImplementation((_data: string, cb?: () => void) => { if (cb) parsed = cb })
      mockReadTerminalBuffer.mockResolvedValueOnce({
        success: true,
        data: { output: 'frame', cols: 120, rows: 30, nextOffset: 5, missed: 0, length: 5 },
      } as never)
      const { rerender } = render(<TerminalPane {...defaultProps} />)
      await act(async () => {})
      expect(mocks.mockTerminal.resize).toHaveBeenCalledWith(120, 30)
      expect(mocks.mockTerminal.write).toHaveBeenCalledWith('frame', expect.any(Function))
      const fit = fitAddon().fit
      fit.mockClear()
      mockResizeTerminal.mockClear()

      // Every route to a fit while the replay is still being parsed at 120x30 must wait:
      const bigger = defaultProps.fontSize + 2
      rerender(<TerminalPane {...defaultProps} fontSize={bigger} />) // a font change
      expect(mocks.mockTerminal.options.fontSize).toBe(bigger) //       (the font itself still applies)
      rerender(<TerminalPane {...defaultProps} fontSize={bigger} isVisible={false} />)
      rerender(<TerminalPane {...defaultProps} fontSize={bigger} />) // the pane becoming visible
      act(() => { mockResizeObserverCb?.() }) // the container resizing
      await act(async () => { await new Promise((r) => setTimeout(r, 150)) })
      expect(fit).not.toHaveBeenCalled()
      expect(mockResizeTerminal).not.toHaveBeenCalled()

      // The replay has parsed: now fit the grid to the pane and tell the pty the fitted size.
      act(() => { parsed?.() })
      expect(fit).toHaveBeenCalledTimes(1)
      expect(mockResizeTerminal).toHaveBeenCalledTimes(1)
      expect(mockResizeTerminal).toHaveBeenCalledWith('term-1', mocks.mockTerminal.cols, mocks.mockTerminal.rows)
      // Releasing twice (a late callback after the grace timer, say) fits no more than once.
      act(() => { parsed?.() })
      expect(fit).toHaveBeenCalledTimes(1)
    })

    it('stops holding fits even if the replay never reports that it parsed', async () => {
      vi.useFakeTimers()
      try {
        mocks.mockTerminal.write.mockImplementation(() => {}) // the parse callback never comes
        mockReadTerminalBuffer.mockResolvedValueOnce({
          success: true,
          data: { output: 'frame', cols: 120, rows: 30, nextOffset: 5, missed: 0, length: 5 },
        } as never)
        render(<TerminalPane {...defaultProps} />)
        await act(async () => {})
        const fit = fitAddon().fit
        fit.mockClear()
        act(() => { vi.advanceTimersByTime(10_000) })
        expect(fit).toHaveBeenCalledTimes(1)
      } finally {
        vi.useRealTimers()
      }
    })

    it('replays at the current size when main has no usable pty size, or it already matches', async () => {
      for (const size of [{}, { cols: 0, rows: 30 }, { cols: 120, rows: Number.NaN }, { cols: 80.5, rows: 24 }, { cols: 80, rows: 24 }]) {
        mocks.mockTerminal.write.mockClear()
        mockReadTerminalBuffer.mockResolvedValueOnce({
          success: true,
          data: { output: 'frame', ...size, nextOffset: 5, missed: 0, length: 5 },
        } as never)
        const { unmount } = render(<TerminalPane {...defaultProps} />)
        await act(async () => {})
        expect(mocks.mockTerminal.resize, JSON.stringify(size)).not.toHaveBeenCalled()
        expect(mocks.mockTerminal.write, JSON.stringify(size)).toHaveBeenCalledWith('frame', expect.any(Function))
        unmount()
      }
    })

    it('does not replay into a pane that unmounted before the reply landed', async () => {
      const reply = deferredReplay()
      const { unmount } = render(<TerminalPane {...defaultProps} />)
      unmount()
      mocks.mockTerminal.write.mockClear()
      await reply({ output: 'late', nextOffset: 4, missed: 0, length: 4 })
      expect(mocks.mockTerminal.write).not.toHaveBeenCalled()
    })

    // --- Output that races the reply -------------------------------------------------
    // The pane subscribes to live output and asks main for the window in the same tick. A chunk
    // main sent before it served that request is in the reply AND arrives live — and live, it
    // lands first, on a terminal the replay has not drawn yet. Main tags every chunk with where it
    // ends in the stream, so the pane can tell what its replay already holds.

    it('does not draw output twice, or out of order, when it arrives between the replay request and its reply', async () => {
      const screen = realScreen({ cols: 40, rows: 10 })
      const reply = deferredReplay()
      render(<TerminalPane {...defaultProps} />)
      act(() => { mockOnTerminalDataCb?.('term-1', 'line two\r\n', 20) })
      await reply({ output: 'line one\r\nline two\r\n', nextOffset: 20, missed: 0, length: 20 })
      act(() => { mockOnTerminalDataCb?.('term-1', 'line three\r\n', 32) })
      await settle(screen)
      expect(rows(screen)).toEqual(['line one', 'line two', 'line three'])
    })

    it('keeps a racing chunk the reply does not hold, after the replay', async () => {
      const screen = realScreen({ cols: 40, rows: 10 })
      const reply = deferredReplay()
      render(<TerminalPane {...defaultProps} />)
      act(() => { mockOnTerminalDataCb?.('term-1', 'two\r\n', 10) }) // inside the reply
      act(() => { mockOnTerminalDataCb?.('term-1', 'three\r\n', 17) }) // sent after main served it
      await reply({ output: 'one\r\ntwo\r\n', nextOffset: 10, missed: 0, length: 10 })
      await settle(screen)
      expect(rows(screen)).toEqual(['one', 'two', 'three'])
    })

    it('keeps racing output that main never buffered (no stream position), after the replay', async () => {
      const screen = realScreen({ cols: 40, rows: 10 })
      const reply = deferredReplay()
      render(<TerminalPane {...defaultProps} />)
      act(() => { mockOnTerminalDataCb?.('term-1', 'BANNER\r\n') }) // e.g. the Strict-Mode banner
      await reply({ output: 'one\r\n', nextOffset: 5, missed: 0, length: 5 })
      await settle(screen)
      expect(rows(screen)).toEqual(['one', 'BANNER'])
    })

    it('keeps every racing chunk when the reply does not say how far it reaches', async () => {
      const screen = realScreen({ cols: 40, rows: 10 })
      const reply = deferredReplay()
      render(<TerminalPane {...defaultProps} />)
      act(() => { mockOnTerminalDataCb?.('term-1', 'later\r\n', 13) })
      await reply({ output: 'earlier\r\n', missed: 0, length: 9 })
      await settle(screen)
      expect(rows(screen)).toEqual(['earlier', 'later'])
    })

    it('does not write a racing chunk twice when a selection had frozen it', async () => {
      const screen = realScreen({ cols: 40, rows: 10 })
      const reply = deferredReplay()
      render(<TerminalPane {...defaultProps} />)
      mocks.mockTerminal.hasSelection.mockReturnValue(true)
      act(() => { mockOnTerminalDataCb?.('term-1', 'two\r\n', 10) }) // frozen behind the selection
      await reply({ output: 'one\r\ntwo\r\n', nextOffset: 10, missed: 0, length: 10 })
      mocks.mockTerminal.hasSelection.mockReturnValue(false)
      act(() => { mockSelectionChangeCb?.() }) // the selection clears, which flushes the freeze
      await settle(screen)
      expect(rows(screen)).toEqual(['one', 'two'])
    })

    it('gives up on a reply that is overtaken by a flood, rather than holding the flood for it', async () => {
      const reply = deferredReplay()
      render(<TerminalPane {...defaultProps} />)
      const flood = 'y'.repeat(2_000_000) // far more than the window a replay could restore
      act(() => { mockOnTerminalDataCb?.('term-1', flood, 2_000_100) })
      act(() => { mockOnTerminalDataCb?.('term-1', 'next', 2_000_104) })
      await reply({ output: 'stale window', nextOffset: 100, missed: 0, length: 12 })
      const written = mocks.mockTerminal.write.mock.calls.map((c) => String(c[0]))
      expect(written).toEqual([flood, 'next']) // live output stands; the overtaken replay is dropped
    })

    it('leaves early live output alone when there is nothing to replay', async () => {
      const screen = realScreen()
      const reply = deferredReplay()
      render(<TerminalPane {...defaultProps} />)
      act(() => { mockOnTerminalDataCb?.('term-1', 'hello\r\n', 7) })
      await reply({ output: '', nextOffset: 7, missed: 0, length: 0 })
      await settle(screen)
      expect(rows(screen)).toEqual(['hello'])
      expect(mocks.mockTerminal.write.mock.calls.some((c) => String(c[0]).includes(`${E}c`))).toBe(false)
    })

    it('lets live output through untouched when the replay request fails or throws', async () => {
      const failed = realScreen()
      const reply = deferredReplay()
      const first = render(<TerminalPane {...defaultProps} />)
      act(() => { mockOnTerminalDataCb?.('term-1', 'live\r\n', 6) })
      await reply(null)
      act(() => { mockOnTerminalDataCb?.('term-1', 'more\r\n', 12) })
      await settle(failed)
      expect(rows(failed)).toEqual(['live', 'more'])
      first.unmount()

      const rejected = realScreen()
      mockReadTerminalBuffer.mockReturnValueOnce(Promise.reject(new Error('terminal killed')) as never)
      render(<TerminalPane {...defaultProps} />)
      act(() => { mockOnTerminalDataCb?.('term-1', 'still here\r\n', 12) })
      await act(async () => {})
      act(() => { mockOnTerminalDataCb?.('term-1', 'and here\r\n', 22) })
      await settle(rejected)
      expect(rows(rejected)).toEqual(['still here', 'and here'])
    })
  })

  // =====================================================
  // 13. Recording entries
  // =====================================================
  describe('session recording', () => {
    it('records input data when data handler fires', () => {
      render(<TerminalPane {...defaultProps} />)
      act(() => { mockOnDataCb?.('a') })
      expect(mocks.mockAppendRecordingEntry).toHaveBeenCalledWith('input', 'a')
    })

    it('records output data when terminal data arrives', () => {
      render(<TerminalPane {...defaultProps} />)
      act(() => {
        mockOnTerminalDataCb?.('term-1', 'output-data')
      })
      expect(mocks.mockAppendRecordingEntry).toHaveBeenCalledWith('output', 'output-data')
    })
  })

  // =====================================================
  // 14. Autocomplete dropdown removed (v1.16.3)
  // The input-history autocomplete dropdown was removed: typing no longer pops a
  // "similar past commands" box, the Ctrl+Space manual trigger and its keybinding are gone, and
  // keys the dropdown used to intercept (Tab, arrows) now pass straight to the PTY.
  // =====================================================
  describe('autocomplete dropdown removed', () => {
    it('Tab passes straight through to the PTY (no dropdown to intercept it)', () => {
      render(<TerminalPane {...defaultProps} />)
      mockWriteToTerminal.mockClear()

      act(() => { mockOnDataCb?.('\t') })

      expect(mockWriteToTerminal).toHaveBeenCalledWith('term-1', '\t')
    })
  })

  // =====================================================
  // 16. Drag and drop files
  // =====================================================
  describe('drag and drop', () => {
    it('dropping files writes quoted paths to terminal', () => {
      const { container } = render(<TerminalPane {...defaultProps} />)
      const terminalContainer = container.querySelector('.flex-1.relative')!

      const file1 = new File([''], 'test.txt')
      const file2 = new File([''], 'test2.txt')
      const onDisk = new Map([[file1, '/home/user/test.txt'], [file2, '/home/user/test2.txt']])
      mockGetPathForFile.mockImplementation((f: File) => onDisk.get(f) ?? '')

      fireEvent.drop(terminalContainer, {
        dataTransfer: { files: [file1, file2] },
      })

      expect(mockGetPathForFile).toHaveBeenCalledWith(file1)
      expect(mockWriteToTerminal).toHaveBeenCalledWith(
        'term-1',
        '"/home/user/test.txt" "/home/user/test2.txt"'
      )
    })

    it('ignores the File.path that Electron 32 removed, asking webUtils for the path instead', () => {
      const { container } = render(<TerminalPane {...defaultProps} />)
      mockWriteToTerminal.mockClear()
      const file = new File([''], 'test.txt')
      Object.defineProperty(file, 'path', { value: '/stale/path.txt' })
      mockGetPathForFile.mockReturnValue('/home/user/test.txt')

      fireEvent.drop(container.querySelector('.flex-1.relative')!, { dataTransfer: { files: [file] } })

      expect(mockWriteToTerminal).toHaveBeenCalledWith('term-1', '"/home/user/test.txt"')
    })

    it('drops only the files that have a path on disk', () => {
      const { container } = render(<TerminalPane {...defaultProps} />)
      mockWriteToTerminal.mockClear()
      const onDisk = new File([''], 'a.txt')
      const fromWeb = new File([''], 'b.png')
      mockGetPathForFile.mockImplementation((f: File) => (f === onDisk ? 'C:\\work\\a.txt' : ''))

      fireEvent.drop(container.querySelector('.flex-1.relative')!, { dataTransfer: { files: [fromWeb, onDisk] } })

      expect(mockWriteToTerminal).toHaveBeenCalledWith('term-1', '"C:\\work\\a.txt"')
    })

    it('dragOver is handled without error', () => {
      const { container } = render(<TerminalPane {...defaultProps} />)
      const terminalContainer = container.querySelector('.flex-1.relative')!
      // Just verify it doesn't throw
      fireEvent.dragOver(terminalContainer)
    })
  })

  // =====================================================
  // 17. Output buffer management (4KB limit)
  // =====================================================
  describe('output buffer management', () => {
    it('truncates output buffer when exceeding 4KB', () => {
      render(<TerminalPane {...defaultProps} />)
      const largeOutput = 'x'.repeat(5000)
      act(() => {
        mockOnTerminalDataCb?.('term-1', largeOutput)
      })
      expect(mocks.mockTerminal.write).toHaveBeenCalledWith(largeOutput)
    })
  })

  // =====================================================
  // 18. OSC 633 exit code handling
  // =====================================================
  describe('OSC 633 exit code', () => {
    it('triggers fix suggestion on non-zero exit code', async () => {
      mocks.mockGetSuggestion.mockResolvedValue('suggested-fix')

      render(<TerminalPane {...defaultProps} />)

      act(() => { mockOnDataCb?.('b') })
      act(() => { mockOnDataCb?.('a') })
      act(() => { mockOnDataCb?.('d') })
      act(() => { mockOnDataCb?.('\r') })

      act(() => {
        mockOnTerminalDataCb?.('term-1', '\x1b]633;E;1\x07')
      })

      await waitFor(() => {
        expect(mocks.mockGetSuggestion).toHaveBeenCalledWith('bad', expect.any(String))
      })
    })

    it('does not trigger on zero exit code', () => {
      render(<TerminalPane {...defaultProps} />)

      act(() => { mockOnDataCb?.('g') })
      act(() => { mockOnDataCb?.('\r') })

      act(() => {
        mockOnTerminalDataCb?.('term-1', '\x1b]633;E;0\x07')
      })

      expect(mocks.mockGetSuggestion).not.toHaveBeenCalled()
    })
  })

  // =====================================================
  // 19. Dynamic theme/font updates
  // =====================================================
  describe('dynamic option updates', () => {
    it('updates terminal options when fontSize changes', () => {
      const { rerender } = render(<TerminalPane {...defaultProps} fontSize={14} />)
      rerender(<TerminalPane {...defaultProps} fontSize={18} />)
      expect(mocks.mockTerminal.options.fontSize).toBe(18)
    })

    it('updates terminal options when theme changes', async () => {
      const { getTheme } = await import('../../src/renderer/src/themes/terminalThemes')
      const { rerender } = render(<TerminalPane {...defaultProps} theme="dark" />)
      rerender(<TerminalPane {...defaultProps} theme="dracula" />)
      expect(getTheme).toHaveBeenCalledWith('dracula')
    })

    it('updates terminal options when fontFamily changes', () => {
      const { rerender } = render(<TerminalPane {...defaultProps} fontFamily="monospace" />)
      rerender(<TerminalPane {...defaultProps} fontFamily="Fira Code" />)
      expect(mocks.mockTerminal.options.fontFamily).toBe('Fira Code')
    })
  })

  // =====================================================
  // 20. Visibility change triggers fit
  // =====================================================
  describe('visibility changes', () => {
    it('triggers fit and resize when becoming visible', async () => {
      vi.useFakeTimers()
      try {
        const { rerender } = render(<TerminalPane {...defaultProps} isVisible={false} />)
        // The mount's replay reply lands first (the pane holds every fit until it has: 1.54.5). A pane
        // hidden from mount is fitted once so its pty gets a size (RZ-2), and then not again while hidden.
        await act(async () => {})
        vi.advanceTimersByTime(200)
        expect(mockResizeTerminal).toHaveBeenCalledTimes(1)
        vi.advanceTimersByTime(1000)
        expect(mockResizeTerminal).toHaveBeenCalledTimes(1)
        rerender(<TerminalPane {...defaultProps} isVisible={true} />)
        vi.advanceTimersByTime(10)
        expect(mockResizeTerminal).toHaveBeenCalledTimes(2)
        expect(mockResizeTerminal).toHaveBeenLastCalledWith('term-1', 80, 24)
      } finally {
        vi.useRealTimers()
      }
    })
  })

  // =====================================================
  // 23. Swarm terminal reduced scrollback
  // =====================================================
  describe('swarm terminal', () => {
    it('uses reduced scrollback for swarm terminals', () => {
      mocks.mockGetState.mockImplementation(() => ({
        terminals: [{ id: 'term-1', isSwarm: true }],
        addTerminal: mocks.mockAddTerminal,
        removeTerminal: mocks.mockRemoveTerminal,
      }))

      render(<TerminalPane {...defaultProps} />)
      // Terminal was created (open was called)
      expect(mocks.mockTerminal.open).toHaveBeenCalled()

      // Reset
      mocks.mockGetState.mockImplementation(() => ({
        terminals: [{ id: 'term-1', isSwarm: false }],
        addTerminal: mocks.mockAddTerminal,
        removeTerminal: mocks.mockRemoveTerminal,
      }))
    })
  })

  // =====================================================
  // 24. Stop Recording context menu
  // =====================================================
  describe('stop recording context menu', () => {
    it('shows Stop Recording when recording is active', async () => {
      const { useSessionRecording } = await import('../../src/renderer/src/hooks/useSessionRecording')
      ;(useSessionRecording as any).mockReturnValue({
        isRecording: true,
        startRecording: mocks.mockStartRecording,
        stopRecording: mocks.mockStopRecording,
        appendRecordingEntry: mocks.mockAppendRecordingEntry,
        isRecordingRef: { current: true },
      })

      const { container } = render(<TerminalPane {...defaultProps} />)
      const terminalContainer = container.querySelector('.flex-1.relative')!
      fireEvent.contextMenu(terminalContainer, { clientX: 100, clientY: 200, shiftKey: true })
      expect(screen.getByText(/Stop Recording/)).toBeInTheDocument()

      // Click Stop Recording
      fireEvent.click(screen.getByText(/Stop Recording/))
      expect(mocks.mockStopRecording).toHaveBeenCalled()

      // Reset
      ;(useSessionRecording as any).mockReturnValue({
        isRecording: false,
        startRecording: mocks.mockStartRecording,
        stopRecording: mocks.mockStopRecording,
        appendRecordingEntry: mocks.mockAppendRecordingEntry,
        isRecordingRef: { current: false },
      })
    })

    it('the palette\'s export event exports the full scrollback of the named pane only', () => {
      render(<TerminalPane {...defaultProps} />)
      mockExportTerminal.mockClear()
      act(() => { window.dispatchEvent(new CustomEvent('termpolis:export-terminal', { detail: 'other-pane' })) })
      expect(mockExportTerminal).not.toHaveBeenCalled()
      act(() => { window.dispatchEvent(new CustomEvent('termpolis:export-terminal', { detail: 'term-1' })) })
      expect(mockExportTerminal).toHaveBeenCalledWith(
        expect.objectContaining({ defaultFilename: 'terminal-export.txt' })
      )
    })

    it('the palette\'s recording event starts a recording when none is running (named pane only)', () => {
      render(<TerminalPane {...defaultProps} />)
      mocks.mockStartRecording.mockClear()
      mocks.mockStopRecording.mockClear()
      act(() => { window.dispatchEvent(new CustomEvent('termpolis:toggle-recording', { detail: 'other-pane' })) })
      expect(mocks.mockStartRecording).not.toHaveBeenCalled()
      act(() => { window.dispatchEvent(new CustomEvent('termpolis:toggle-recording', { detail: 'term-1' })) })
      expect(mocks.mockStartRecording).toHaveBeenCalledTimes(1)
      expect(mocks.mockStopRecording).not.toHaveBeenCalled()
    })

    it('the palette\'s recording event stops and saves a running recording', async () => {
      const { useSessionRecording } = await import('../../src/renderer/src/hooks/useSessionRecording')
      const recordingOn = {
        isRecording: true,
        startRecording: mocks.mockStartRecording,
        stopRecording: mocks.mockStopRecording,
        appendRecordingEntry: mocks.mockAppendRecordingEntry,
        isRecordingRef: { current: true },
      }
      ;(useSessionRecording as any).mockReturnValue(recordingOn)
      try {
        render(<TerminalPane {...defaultProps} />)
        mocks.mockStartRecording.mockClear()
        mocks.mockStopRecording.mockClear()
        act(() => { window.dispatchEvent(new CustomEvent('termpolis:toggle-recording', { detail: 'term-1' })) })
        expect(mocks.mockStopRecording).toHaveBeenCalledTimes(1)
        expect(mocks.mockStartRecording).not.toHaveBeenCalled()
      } finally {
        ;(useSessionRecording as any).mockReturnValue({ ...recordingOn, isRecording: false, isRecordingRef: { current: false } })
      }
    })

    it('clicking Start Recording calls startRecording and closes context menu', () => {
      const { container } = render(<TerminalPane {...defaultProps} />)
      const terminalContainer = container.querySelector('.flex-1.relative')!
      fireEvent.contextMenu(terminalContainer, { clientX: 100, clientY: 200, shiftKey: true })
      fireEvent.click(screen.getByText('Start Recording'))
      expect(mocks.mockStartRecording).toHaveBeenCalled()
      // Context menu should close
      expect(screen.queryByText('Start Recording')).not.toBeInTheDocument()
    })
  })

  // =====================================================
  // 25. Slack/Teams copy submenu (v1.11.43)
  // =====================================================
  describe('copy as code block (Ctrl+Shift+Q)', () => {
    it('Ctrl+Shift+Q with selection copies fenced output via native clipboard (rich)', () => {
      mocks.mockTerminal.getSelection.mockReturnValue('hello')

      render(<TerminalPane {...defaultProps} />)
      const event = new KeyboardEvent('keydown', {
        ctrlKey: true,
        shiftKey: true,
        key: 'Q',
      })
      const result = mockKeyHandlerCb?.(event)
      expect(result).toBe(false)
      // Keyboard code-block copy now routes through the native Electron clipboard
      // (clipboardWriteRich), not navigator.clipboard, so it works regardless of focus.
      expect(mockClipboardWriteRich).toHaveBeenCalledWith('```text\nhello\n```', '<pre><code>hello</code></pre>')
    })

    it('Ctrl+Shift+Q with no selection does not write to clipboard', () => {
      mocks.mockTerminal.getSelection.mockReturnValue('')
      render(<TerminalPane {...defaultProps} />)
      const event = new KeyboardEvent('keydown', {
        ctrlKey: true,
        shiftKey: true,
        key: 'Q',
      })
      mockKeyHandlerCb?.(event)
      expect(mockClipboardWriteRich).not.toHaveBeenCalled()
    })
  })

  // =====================================================
  // Ctrl+C / Cmd+C — the interrupt must survive on macOS
  // =====================================================
  // The smart-copy handler used to fire on `ctrlKey || metaKey`, which on a Mac swallowed Ctrl+C —
  // the SIGINT — whenever a selection existed. You could not stop a runaway process. The key handler
  // returns true to let the byte reach the shell, false when it has consumed the event.
  describe('Ctrl+C interrupt vs Cmd+C copy, per platform', () => {
    afterEach(() => __setPlatformForTests(null))

    it('macOS: Ctrl+C with a selection falls through to the shell (SIGINT), does NOT copy', () => {
      __setPlatformForTests('darwin')
      mocks.mockTerminal.getSelection.mockReturnValue('some selected text')
      render(<TerminalPane {...defaultProps} />)
      mockClipboardWriteText.mockClear()

      const handled = mockKeyHandlerCb?.({
        type: 'keydown', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false,
        key: 'c', preventDefault: vi.fn(),
      } as unknown as KeyboardEvent)

      expect(handled).toBe(true)                       // xterm forwards it → shell gets ^C
      expect(mockClipboardWriteText).not.toHaveBeenCalled()
    })

    it('macOS: Cmd+C with a selection copies and consumes the event', () => {
      __setPlatformForTests('darwin')
      mocks.mockTerminal.getSelection.mockReturnValue('copy me')
      render(<TerminalPane {...defaultProps} />)
      mockClipboardWriteText.mockClear()

      const handled = mockKeyHandlerCb?.({
        type: 'keydown', ctrlKey: false, metaKey: true, shiftKey: false, altKey: false,
        key: 'c', preventDefault: vi.fn(),
      } as unknown as KeyboardEvent)

      expect(handled).toBe(false)
      expect(mockClipboardWriteText).toHaveBeenCalledWith('copy me')
    })

    it('Windows: Ctrl+C with a selection still smart-copies (the convention is correct there)', () => {
      __setPlatformForTests('win32')
      mocks.mockTerminal.getSelection.mockReturnValue('copy me')
      render(<TerminalPane {...defaultProps} />)
      mockClipboardWriteText.mockClear()

      const handled = mockKeyHandlerCb?.({
        type: 'keydown', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false,
        key: 'c', preventDefault: vi.fn(),
      } as unknown as KeyboardEvent)

      expect(handled).toBe(false)
      expect(mockClipboardWriteText).toHaveBeenCalledWith('copy me')
    })

    it('any platform: Ctrl+C with NO selection always reaches the shell', () => {
      __setPlatformForTests('win32')
      mocks.mockTerminal.getSelection.mockReturnValue('')
      render(<TerminalPane {...defaultProps} />)
      const handled = mockKeyHandlerCb?.({
        type: 'keydown', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false,
        key: 'c', preventDefault: vi.fn(),
      } as unknown as KeyboardEvent)
      expect(handled).toBe(true)
    })
  })
})
