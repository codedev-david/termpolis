import React, { useEffect, useLayoutEffect, useRef, useState, useCallback, useSyncExternalStore } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { WebglAddon } from '@xterm/addon-webgl'
import { SearchAddon } from '@xterm/addon-search'
import { getTheme } from '../../themes/terminalThemes'
import { createPaneOutput, type PaneOutput } from '../../lib/paneOutput'
import { createChunkQueue } from '../../lib/chunkQueue'
import { holdOutput, holdOutputLegacy, HOLD_CAP_CHARS, HOLD_CAP_LEGACY_CHARS } from '../../lib/selectionHold'
import { switchEnabled, SWITCH_OUTPUT_CHUNKS, SWITCH_RESIZE_ORDER, SWITCH_FIT_FLOOR, SWITCH_RESIZE_TELL_FIRST, SWITCH_HIDDEN_PANES, SWITCH_PANE_EFFECTS } from '../../lib/paneSwitches'
import { paneRootStyle } from '../../lib/paneHiding'
import { holdHiddenSelectionRepaints, type HiddenSelectionHold } from '../../lib/hiddenSelectionHold'
import { createPaneEffects, trackPaneEffects, paneEffectsSnapshot, type PaneEffects } from '../../lib/paneSideEffects'
import { subscribeTerminalOutput } from '../../lib/paneRouting'
import { createPaneFitter, type PaneFitter } from '../../lib/paneFitter'
import { echoTraceAttach } from '../../lib/echoTrace'
import { createEchoNudge } from '../../lib/echoNudge'
import { loseOnRestore, registerWebglPane, setWebglFocus, setWebglPaneVisible, touchWebglPane, webglPaneLost } from '../../lib/webglBudget'
import { stripAnsi, generateFilename, formatAsCodeBlockFromTerm, formatAsCodeBlockHtmlFromTerm, formatAsPlainTextFromTerm, formatAsMessageHtmlFromTerm, formatAsMessagePlainTextFromTerm } from '../../lib/exportTerminal'
import { computeMenuPosition, type MenuPosition } from '../../lib/contextMenuPosition'
import { buildTerminalOptions } from '../../lib/terminalOptions'
import { primaryModifier } from '../../lib/platform'
import { requestsMouseTracking, requestsSgrMouseEncoding, disablesMouseTracking, exitsAltScreen, wheelNotchLines, buildWheelSequence, isTapGesture, cellFromPoint, buildClickSequence, type MouseEncoding } from '../../lib/mouseMode'
import { PinnedOutput, type PinnedItem } from '../PinnedOutput/PinnedOutput'
import { TerminalSearch, type TerminalSearchOptions } from '../TerminalSearch/TerminalSearch'
import { v4 as uuid } from 'uuid'
import { getSuggestion } from '../../corrections/correctionEngine'
import { CommandFixBanner } from '../CommandFix/CommandFixBanner'
import { TerminalStatusBar } from '../StatusBar/TerminalStatusBar'
import { parsePromptFromOutput } from '../../lib/promptParser'
import { createTrailingThrottle } from '../../lib/trailingThrottle'
import { tracesPromptParses } from '../../lib/testAgents'
import { decodeOsc7, normalizeShellPath, osc7PathPart, samePath } from '../../../../shared/cwdPath'
import { hostHomedir } from '../../lib/platform'
import { lumopolisOscHandler } from '../../lib/lumopolisOsc'
import { LUMOPOLIS_OSC } from '../../../../shared/world/lumopolisCommand'
import { swallowQueries } from '../../../../shared/terminalQueries'
import { openLumopolis } from '../World/worldOpen'
import { DiffViewer } from '../DiffViewer/DiffViewer'
import { PastAISessions } from '../PastAISessions/PastAISessions'
import { AccountChip } from '../Accounts/AccountChip'
import { SwitchOverlay } from '../Accounts/SwitchOverlay'
import { LimitCard } from '../Accounts/LimitCard'
import { SwarmRestartPaneCard } from '../Accounts/SwarmRestartOffers'
import { LaunchStallCard } from './LaunchStallCard'
import { agentOfCommand, canSwitchAccount, hasAccounts } from '../../lib/accountsView'
import { VoiceGroqGate } from './VoiceGroqGate'
import { useTerminalStore } from '../../store/terminalStore'
import { setPendingSettingsTab } from '../../lib/settingsNav'
import { visibleTerminalAt } from '../../lib/terminalOrder'
import { matchesKeybinding, matchLaunchAgentSlot, matchCustomKeybinding, matchTerminalSwitch, isEditableTarget, RESERVED_COPY_ACTIONS, KEYBINDING_LABELS, DEFAULT_KEYBINDINGS } from '../../lib/keybindings'
import { moveCaret, toLinearSelection, selectionKeyAction, isAnchorSelectClick, cellFromOffsets, type GridCtx, type GridPos, type SelectionAction } from '../../lib/terminalSelection'
import { useVoiceInput } from '../../hooks/useVoiceInput'
import { tapOrHoldKeydownAction, tapOrHoldKeyupAction, pushToTalkMainKey, computeDisplayLevel, RELIABLE_SPEECH_RMS } from '../../lib/voice/voicePipeline'
import { modelSwitchCommand } from '../../lib/modelBroker'
import { relaunchHeld, holdTerminal, modelHoldBridge, terminalRelaunchIo } from '../../lib/modelRelaunch'
import { claudeLaunchIn } from '../../lib/relay'
import { autoRelayOn, startAutoRelay, startGoBack, cancelAutoRelay, clearRelayView, noteRelayKey, isUserKey, relayRunning, relayViewOf, subscribeRelayViews, type RelayResume } from '../../lib/autoRelay'
import { familyOf } from '../../../../shared/agentAccounts'
import { RelayBadge } from './RelayBadge'
import { relaunchNotice } from '../../lib/modelRelaunchNotice'
import { beginModelSwitch, endModelSwitch, useModelSwitch } from '../../lib/modelSwitchState'

// Sentinel <option> shown while a model switch is under way (never a model id: it fails
// isSafeModelId, so it cannot reach an argv).
const SWITCHING_VALUE = '__switching__'
import { modelFamily, modelOptionsFor, providerForAgent, PROVIDER_INSTALL_KEY, PROVIDER_LABEL, REFRESH_MODELS_VALUE, type ModelCatalog } from '../../lib/modelCatalog'
import { buildSecondOpinionMenu, parseSecondOpinion } from '../../lib/secondOpinion'
import { DIFF_PATTERN, ERROR_PATTERN } from '../../lib/outputPatterns'
import { useAgentDetection } from '../../hooks/useAgentDetection'
import { agentFromCommand } from '../../lib/agentDetector'
import { useTranscriptWatcher } from '../../hooks/useTranscriptWatcher'
import { useAutoPrimer, useCompactionReprimer, useSessionReflection } from '../../hooks/useAutoPrimer'
import { useAutoCodeIndex } from '../../hooks/useAutoCodeIndex'
import { useSessionRecording } from '../../hooks/useSessionRecording'
import type { ShellType } from '../../types'
import '@xterm/xterm/css/xterm.css'

import { hardwareWebglNow, watchHardwareWebgl } from '../../lib/webglSupport'
import { noteMisroute, routedChipText, routedChipTitle, routerTuning } from '../../lib/autoModel'
import { rerouteOffer, runningClaudeModel, type RerouteOffer } from '../../lib/earlyReroute'
import { setRouteHome, pickRouteModel, modelName, PROXY_PICKABLE, type RouteModel } from '../../lib/messageRoute'
import { resyncViewportScroll } from './viewportResync'

interface Props {
  terminalId: string
  terminalName: string
  shellType: ShellType
  cwd: string
  isVisible: boolean
  fontSize: number
  theme: string
  fontFamily: string
  onTerminalReady?: (term: any) => void
  onSplitRight?: () => void
  onSplitDown?: () => void
  /** Kept alive but in no view (TerminalHosts' parking div, e.g. while Settings is open): no fit, no pty resize, no shortcut. */
  parked?: boolean
  /** Bumped each time TerminalHosts puts the pane into a view, so the active pane takes focus again after a switch. */
  placement?: number
}

interface ContextMenuState {
  visible: boolean
  x: number
  y: number
}

type CopySnapshot = {
  selection: string
  codeBlockMd: string
  codeBlockHtml: string
  plainText: string
  messagePlain: string
  messageHtml: string
}

// Build the copy payloads from the terminal's CURRENT selection (null if none).
// Captured at the earliest instant of a right-click so the menu never depends on
// the live selection surviving — some environments clear xterm's selection the
// moment you right-click ("the selection disappears as soon as I right-click").
// How long a completed drag-selection stays copyable after agent output has repainted over it.
// Long enough to cover "select, read it, then reach for the menu"; short enough that a selection
// made minutes ago in a scrolled-away buffer is not what Copy hands you. A LEFT click retires it
// immediately regardless, so this only ever bounds the case where the user has touched nothing.
const LAST_SELECTION_TTL_MS = 60_000
// onSelectionChange fires on every mousemove of a drag. Banking the snapshot is a getSelection()
// plus five buffer walks, so bound it to at most once per this many ms — the selection only grows
// during a drag, so each throttled sample refines the banked one, and the drag's mouseup still
// captures the exact final selection. This is a safety net for when that mouseup sample misses.
const SELECTION_SNAP_THROTTLE_MS = 100

/**
 * The canvas and context of a loaded WebGL addon. xterm keeps them private (WebglAddon._renderer, a WebglRenderer with
 * _canvas and _gl, in @xterm/addon-webgl 0.18.0; tests/electron/webglAddonInternals.test.ts pins the version): the
 * pane needs the canvas to hear a loss at once and the context to free it on release. Undefined if they move.
 */
function webglInternals(a: WebglAddon): { _canvas?: HTMLCanvasElement; _gl?: WebGL2RenderingContext } | undefined {
  return (a as unknown as { _renderer?: { _canvas?: HTMLCanvasElement; _gl?: WebGL2RenderingContext } })._renderer
}

function buildCopySnapshot(term: Terminal | null): CopySnapshot | null {
  const selection = term?.getSelection() ?? ''
  if (!term || !selection) return null
  // The five formatters below walk the terminal buffer. If ANY of them throws — a malformed
  // wide char, a decoration, a buffer that shifted under us mid-repaint — the old code lost the
  // WHOLE snapshot, including the plain selection, and right-click Copy then silently did
  // nothing. `selection` is the only thing plain Copy actually needs, so it must survive a
  // formatter blowing up. Degrade the rich forms to the raw text rather than losing everything.
  const safe = (f: () => string): string => { try { return f() } catch { return selection } }
  return {
    selection,
    codeBlockMd: safe(() => formatAsCodeBlockFromTerm(term)),
    codeBlockHtml: safe(() => formatAsCodeBlockHtmlFromTerm(term)),
    plainText: safe(() => formatAsPlainTextFromTerm(term)),
    messagePlain: safe(() => formatAsMessagePlainTextFromTerm(term)),
    messageHtml: safe(() => formatAsMessageHtmlFromTerm(term)),
  }
}

// Highlight colors for the in-terminal find: a dim amber wash on every match and
// a bright amber box on the active one, plus overview-ruler ticks so off-screen
// matches are visible in the scrollbar gutter.
const SEARCH_DECORATIONS = {
  matchBackground: '#5a4a1e',
  matchBorder: '#8a6d1f',
  matchOverviewRuler: '#d9a441',
  activeMatchBackground: '#d9a441',
  activeMatchBorder: '#ffffff',
  activeMatchColorOverviewRuler: '#ffd479',
}

// Map the find bar's options to xterm SearchAddon's ISearchOptions.
function toXtermSearchOptions(o: TerminalSearchOptions, incremental: boolean) {
  return {
    caseSensitive: o.caseSensitive,
    wholeWord: o.wholeWord,
    regex: o.regex,
    incremental,
    decorations: SEARCH_DECORATIONS,
  }
}

// How long a Terminal outlives the pane that owned it. xterm's Viewport constructor queues
// `setTimeout(() => this.syncScrollArea())` during term.open() and never cancels it, and
// syncScrollArea reads RenderService.dimensions — a getter that dereferences the renderer's
// MutableDisposable, which dispose() empties. A pane that mounted and unmounted inside that
// window destroyed the terminal out from under a timer we do not own, and the TypeError ran
// with no app frame on the stack: past the cleanup's try/catch AND past the ErrorBoundary,
// straight to the global handler (Sentry issue #24, "Cannot read properties of undefined
// (reading 'dimensions')"). Deferring OUR dispose lets xterm's callback run first.
// Deliberately not 0: open() often runs at a timer nesting depth where the browser clamps a
// 0 ms timeout to 4 ms, so a 0 ms defer scheduled afterwards can still win the race.
const TERMINAL_DISPOSE_DELAY_MS = 50
// Which mount is allowed to destroy a given Terminal. Ownership has to outlive the component
// because the dispose above is deferred: a remount inside the delay re-claims the instance,
// and the earlier mount's timer must then bow out rather than tear down a live pane. Keyed
// weakly so a forgotten entry can never pin a Terminal (and its DOM) in memory.
const terminalOwners = new WeakMap<Terminal, object>()

// How long a mount holds fits waiting for its replay to report that it has been parsed (see
// landReplay). A 32 KB replay parses in milliseconds; this only bounds one that never reports
// back, so a pane can never be left unable to resize.
const REPLAY_PARSE_GRACE_MS = 2000

// How much live output a mount holds on to while its replay reply is on the way (see landReplay).
// The reply normally lands within one IPC round trip, behind a few chunks at most. Past this,
// the replay is abandoned — live output has long overtaken a 32 KB window — and the pane simply
// carries on as a live terminal, rather than holding a flood in memory for a reply that may
// never come.
const EARLY_LIVE_CAP = 1_000_000

/** What a mount's replay is built from: terminal:read-buffer's reply (see its typing). */
interface ReplayReply {
  output: string
  nextOffset?: number
  preamble?: string
  skip?: number
  cols?: number
  rows?: number
}

/** A geometry xterm can actually be resized to: whole, positive cell counts. */
function isCellCount(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n > 0
}

/** term.resize, reporting a throw (a renderer torn down mid-mount — a WebGL context loss,
 *  say) as false rather than propagating it, so the caller can carry on at the current size. */
function tryResize(term: Terminal, cols: number, rows: number): boolean {
  try {
    term.resize(cols, rows)
    return true
  } catch {
    return false
  }
}

// The focus-out report xterm sends for an app that set `?1004h` (focus in is `ESC [ I`).
const FOCUS_OUT = '\x1b[O'

/** Writes that REPLAY terminal history — a mount's replay, the modes a Clear restores — in
 *  flight, by mount. Read by onData (see writeHistory). */
interface HistoryParses {
  count: number
}

/** Write terminal history into xterm, counted in `parses` until xterm has parsed it.
 *
 *  Replaying history re-runs DECSETs an app sent long ago, and browser xterm answers `?1004h`
 *  with a focus report the moment it parses it — through onData, like a keystroke. For a pane
 *  that is not focused that report is a focus-OUT the app was already sent when focus left the
 *  old pane (ConPTY sets 1004 in every Windows session, so every remount of a background pane
 *  would repeat one), and session recording logged it as typed input. While `parses.count` is
 *  non-zero, onData drops exactly that report. A focus-IN goes through: xterm only sends it
 *  when the pane really has focus, and it is the app's only news of it — the fresh xterm was
 *  not reporting focus yet when the pane got it. Keystrokes, and every report after the parse,
 *  go through too. */
function writeHistory(term: Terminal, parses: HistoryParses, data: string, onParsed?: () => void): void {
  parses.count++
  try {
    term.write(data, () => {
      parses.count--
      onParsed?.()
    })
  } catch (e) {
    parses.count-- // a write that never queued will never call back
    throw e
  }
}

// Live terminals by id, plus a read-only window hook that reads their text out of xterm's
// own buffer.
//
// WHY THIS EXISTS: e2e tests used to assert on `.xterm`'s textContent, which only works when
// xterm falls back to the DOM renderer — i.e. only on GPU-less CI runners. On any machine
// with hardware WebGL the addon paints to a canvas and that element has no text at all, so
// those assertions passed in CI and failed on every developer's desktop. The buffer is the
// same on both renderers, so ask it instead of asking the DOM.
interface LiveTerminal {
  term: Terminal
  container: HTMLElement | null
}
const liveTerminals = new Map<string, LiveTerminal>()

/** With no id, answer for the terminal the user is actually looking at. In tab mode the
 *  inactive panes stay mounted with `visibility: hidden` (and `content-visibility: hidden`,
 *  paneHiding.ts), so "the first one" and "the one on screen" are different terminals and only
 *  the second is the one a test means. */
function activeTerminal(): LiveTerminal | undefined {
  const live = [...liveTerminals.values()]
  const visible = live.find(({ container }) =>
    typeof container?.checkVisibility === 'function'
      ? container.checkVisibility({ visibilityProperty: true })
      : false,
  )
  return visible ?? live[0]
}

/** Read a terminal's visible text from xterm's buffer, independent of which renderer is
 *  painting it. Trailing whitespace is trimmed per line and trailing blank lines dropped, so
 *  a mostly-empty 80x24 grid does not read as thousands of spaces. */
function readTerminalText(terminalId?: string): string {
  const entry = terminalId ? liveTerminals.get(terminalId) : activeTerminal()
  const term = entry?.term
  if (!term) return ''
  const buf = term.buffer.active
  const lines: string[] = []
  for (let i = 0; i < buf.length; i++) {
    lines.push(buf.getLine(i)?.translateToString(true) ?? '')
  }
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  return lines.join('\n')
}

/** A terminal's grid as xterm has it, for an e2e spec to compare with the size the shell child
 *  reports (the two disagreeing is the persistent garble a resize must never leave). */
function readTerminalSize(terminalId?: string): { cols: number; rows: number } | null {
  const term = (terminalId ? liveTerminals.get(terminalId) : activeTerminal())?.term
  return term ? { cols: term.cols, rows: term.rows } : null
}

/** The logical line the cursor is on (its wrapped rows joined), from xterm's buffer: what an e2e
 *  spec polls for a keystroke's echo, a few rows instead of the whole buffer. */
function readCursorLine(terminalId?: string): string {
  const term = (terminalId ? liveTerminals.get(terminalId) : activeTerminal())?.term
  if (!term) return ''
  const buf = term.buffer.active
  let y = buf.baseY + buf.cursorY
  let text = buf.getLine(y)?.translateToString(true) ?? ''
  while (y > 0 && buf.getLine(y)?.isWrapped) {
    y--
    text = (buf.getLine(y)?.translateToString(false) ?? '') + text
  }
  return text
}

/** The logical line the cursor is on, up to the cursor (its wrapped rows joined, nothing trimmed):
 *  the text typed so far, without what a shell draws after the cursor, such as PSReadLine's inline
 *  prediction. null when there is no terminal to read, so a spec can tell "no cursor" from "no text". */
function readCursorPrefix(terminalId?: string): string | null {
  const term = (terminalId ? liveTerminals.get(terminalId) : activeTerminal())?.term
  if (!term) return null
  const buf = term.buffer.active
  let y = buf.baseY + buf.cursorY
  let text = buf.getLine(y)?.translateToString(false, 0, buf.cursorX) ?? ''
  while (y > 0 && buf.getLine(y)?.isWrapped) {
    y--
    text = (buf.getLine(y)?.translateToString(false) ?? '') + text
  }
  return text
}

/** Calls `cb` each time xterm has drawn rows of a terminal (its onRender: the frame's rows are written, by the DOM or
 *  the WebGL renderer alike), with the terminal's id, the rows drawn, the cursor's row then (viewport rows) and whether
 *  the terminal is laid out on the page then (`shown`: not in a hidden parking slot). What an e2e spec times a key's
 *  echo as drawn by, not only parsed. Returns the unsubscribe, or null with no terminal. */
function onTerminalRender(cb: (drawn: { id: string; start: number; end: number; cursorY: number; shown: boolean }) => void, terminalId?: string): (() => void) | null {
  const entry = terminalId ? liveTerminals.get(terminalId) : activeTerminal()
  const id = [...liveTerminals].find(([, e]) => e === entry)?.[0]
  if (!entry || id === undefined) return null
  const term = entry.term
  const sub = term.onRender(({ start, end }) => cb({ id, start, end, cursorY: term.buffer.active.cursorY, shown: (term.element?.getClientRects().length ?? 0) > 0 }))
  return () => sub.dispose()
}

/** OF41-NR2 (probe only, never lands): while set, no pane fits (resizes) its terminal, so a spec can hold the grid
 *  across a layout switch and tell a remount's cost apart from a resize's. */
let fitHeldForTest = false
function holdFitForTest(on: boolean): void {
  fitHeldForTest = on
}

/** OF41-INSTR (diag only): calls `cb` each time xterm has parsed a write (onWriteParsed fires synchronously at the end of
 *  the parse), so a spec can time a key's echo in the buffer by the event, not by a timer poll. */
function onTerminalWriteParsed(cb: () => void, terminalId?: string): (() => void) | null {
  const term = (terminalId ? liveTerminals.get(terminalId) : activeTerminal())?.term
  if (!term) return null
  const sub = term.onWriteParsed(cb)
  return () => sub.dispose()
}

/** A terminal's logical lines from xterm's buffer: each row a long line wrapped onto is joined to the
 *  row it continues (that row kept untrimmed, so a space at the wrap survives), trailing blank lines
 *  dropped. What an e2e spec reads when a long prompt plus command may span rows. */
function readTerminalLines(terminalId?: string): string[] {
  const term = (terminalId ? liveTerminals.get(terminalId) : activeTerminal())?.term
  if (!term) return []
  const buf = term.buffer.active
  const lines: string[] = []
  for (let i = 0; i < buf.length; i++) {
    const row = buf.getLine(i)
    const text = row?.translateToString(!buf.getLine(i + 1)?.isWrapped) ?? ''
    if (row?.isWrapped && lines.length > 0) lines[lines.length - 1] += text
    else lines.push(text)
  }
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  return lines
}

if (typeof window !== 'undefined') {
  ;(window as unknown as { __termpolis_terminal_lines?: typeof readTerminalLines }).__termpolis_terminal_lines = readTerminalLines
  ;(window as unknown as { __termpolis_terminal_size?: typeof readTerminalSize }).__termpolis_terminal_size = readTerminalSize
  ;(window as unknown as { __termpolis_cursor_line?: typeof readCursorLine }).__termpolis_cursor_line = readCursorLine
  ;(window as unknown as { __termpolis_cursor_prefix?: typeof readCursorPrefix }).__termpolis_cursor_prefix = readCursorPrefix
  ;(window as unknown as { __termpolis_on_render?: typeof onTerminalRender }).__termpolis_on_render = onTerminalRender
  ;(window as unknown as { __termpolis_on_write_parsed?: typeof onTerminalWriteParsed }).__termpolis_on_write_parsed = onTerminalWriteParsed
  ;(window as unknown as { __termpolis_hold_fit?: typeof holdFitForTest }).__termpolis_hold_fit = holdFitForTest
  // Read-only test inspection hook — used by e2e terminal tests.
  ;(window as unknown as { __termpolis_terminal_text?: typeof readTerminalText }).__termpolis_terminal_text =
    readTerminalText
  // Counters of the per-pass side effects, by terminal id (numbers only): what an e2e spec reads to see how often a pane
  // really ran them.
  ;(window as unknown as { __termpolis_pane_effects?: typeof paneEffectsSnapshot }).__termpolis_pane_effects = paneEffectsSnapshot
}

/** The CSI and OSC sequences in a chunk of pty output, removed: what the prompt parser and the
 *  agent detector read. */
function stripEscapes(output: string): string {
  return output.replace(/\x1b\[[?]?[0-9;]*[a-zA-Z]/g, '').replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
}

interface PromptParseTrace {
  at: number
  terminalId: string
  /** The end of the text the parser was given — where a prompt, if any, would be. */
  tail: string
  /** What the parser read as the directory, in the shell's own dialect. */
  cwd: string | null
  fromDialect: boolean
  /** What the pane published from it: the native path, or null when it published nothing. */
  reported: string | null
}

const PROMPT_TRACE_MAX = 40
const PROMPT_TRACE_TAIL = 160

/**
 * E2E only (TERMPOLIS_TEST_PROMPT_TRACE): the last PROMPT_TRACE_MAX prompt parses, on
 * window.__termpolis_prompt_parses. A spec that waits for the status bar to reach a directory
 * dumps this when it times out, so the failure says what the parser actually saw — the text
 * of a missed prompt, or that it never ran at all — instead of only that the wait ran out.
 */
function tracePromptParse(entry: PromptParseTrace): void {
  if (!tracesPromptParses()) return
  const w = window as unknown as { __termpolis_prompt_parses?: PromptParseTrace[] }
  const ring = w.__termpolis_prompt_parses ?? (w.__termpolis_prompt_parses = [])
  ring.push(entry)
  if (ring.length > PROMPT_TRACE_MAX) ring.splice(0, ring.length - PROMPT_TRACE_MAX)
}

function TerminalPaneInner({ terminalId, terminalName, shellType, cwd, isVisible, fontSize, theme, fontFamily, onTerminalReady, onSplitRight, onSplitDown, parked = false, placement = 0 }: Props) {
  const containerRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const searchAddonRef = useRef<SearchAddon | null>(null)
  const inputBufferRef = useRef('')
  // A PASTE into an agent reaches onData as one chunk wrapped in bracketed-paste markers, which the
  // keystroke record above skips (it ignores whatever starts with Escape). It is un-submitted text on
  // the input line all the same, so it is noted here, out of inputBufferRef (command history and the
  // completion dropdown read that), until the next Enter.
  const pastedDraftRef = useRef(false)
  // The un-submitted input line as the memory primer reads it: typed, or pasted.
  const unsubmittedLine = (): string => inputBufferRef.current + (pastedDraftRef.current ? '[pasted text]' : '')
  // Selection-drop fix: pause streamed output into xterm while the user is
  // selecting (a drag is in progress, or a selection exists), so agent output
  // can't scroll/trim the buffer out from under the selection. selectingRef
  // flips true on left-mousedown and false on a document mouseup; pendingWriteRef
  // holds the deferred output until the selection is released/cleared.
  const selectingRef = useRef(false)
  // A chunk list, made once (useRef(createChunkQueue()) would build and drop one every render).
  const [pendingWrite] = useState(createChunkQueue)
  const pendingWriteRef = useRef(pendingWrite)
  // When the user scrolls a mouse-tracking TUI we forward a wheel report to the
  // pty and the app answers by repainting. That repaint is output the user ASKED
  // for, unlike the streamed agent output the pause above guards against — so it
  // has to render even mid-selection, or the wheel looks dead. Stamped by the
  // wheel handler, read by writeOutput.
  const lastUserScrollRef = useRef(0)
  // Set while a mount's replay is being parsed at the pty's size (landReplay). Fits wait for
  // it: a fit resizes at once but xterm parses writes later, so a fit in between would parse
  // the replay at the pane's size after all. It points at the CURRENT mount's hold, so a late
  // callback from an earlier mount can never release a later one's.
  const replaySizeHoldRef = useRef<{ active: boolean } | null>(null)
  // The mount's fitter (paneFitter.ts: fits in stream order, only while visible, never to a collapsed
  // grid). Null with the resize kill switch off: the effects below then fit as 1.54.4 did.
  const fitterRef = useRef<PaneFitter | null>(null)
  // The fitter reads visibility live: the mount effect only ever sees the value it was created with.
  const isVisibleRef = useRef(isVisible)
  isVisibleRef.current = isVisible
  // Parked (TYPEP95-2): the pane's host sits in TerminalHosts' display:none parking div. Read live by the fit paths, which
  // must not size the pty from a box that is not on screen; the pane is fitted once when it is shown again.
  const parkedRef = useRef(parked)
  parkedRef.current = parked
  // Takes the pane's WebGL lease the first time it is shown (set by the mount effect, null until hardware WebGL is known).
  const leaseOnShowRef = useRef<(() => void) | null>(null)
  // This mount's per-pass side effects (paneSideEffects.ts), so the visibility effect can run the pending pass the moment
  // the pane is shown; and whether an inactive pane also skips its rendering (read once, when the pane mounts).
  const paneEffectsRef = useRef<PaneEffects | null>(null)
  // This mount's output path, so a Clear can drop what is still queued for the screen it just cleared.
  const paneOutputRef = useRef<PaneOutput | null>(null)
  // This mount's hold on xterm's selection repaints while the pane is hidden (hiddenSelectionHold.ts); null with the
  // hidden-pane kill switch off, or on an xterm without the internals it wraps.
  const hiddenSelectionHoldRef = useRef<HiddenSelectionHold | null>(null)
  const [skipHiddenRender] = useState(() => switchEnabled(SWITCH_HIDDEN_PANES))
  // The current mount's count of history writes still being parsed (see writeHistory) — so a
  // Clear's mode restore, made outside the mount effect, is counted where onData looks.
  const historyParsesRef = useRef<HistoryParses>({ count: 0 })
  const [contextMenu, setContextMenu] = useState<ContextMenuState>({ visible: false, x: 0, y: 0 })
  const menuRef = useRef<HTMLDivElement>(null)
  const [menuPos, setMenuPos] = useState<MenuPosition | null>(null)
  const [pastSessionsOpen, setPastSessionsOpen] = useState(false)
  const [groqGateOpen, setGroqGateOpen] = useState(false)
  // Which agents are installed on this machine (green-check source) — gates the models
  // dropdown and the Second Opinion menu to only what's actually available.
  const [installedAgents, setInstalledAgents] = useState<Record<string, boolean> | null>(null)
  // Per-provider model catalog, refreshed by the main process at launch. Null until the
  // first IPC resolves; every consumer treats null as "Claude's builtin aliases only".
  const [modelCatalog, setModelCatalog] = useState<ModelCatalog | null>(null)
  const [secondOpinionBusy, setSecondOpinionBusy] = useState(false)
  // In-terminal find bar (Ctrl+Shift+F). `searchResults` is fed from the
  // SearchAddon's onDidChangeResults so the bar can show "3/17".
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchResults, setSearchResults] = useState<{ index: number; count: number }>({ index: -1, count: 0 })
  const handleSearchIncremental = useCallback((term: string, o: TerminalSearchOptions) => {
    try { searchAddonRef.current?.findNext(term, toXtermSearchOptions(o, true)) } catch { /* addon not ready */ }
  }, [])
  const handleSearchNext = useCallback((term: string, o: TerminalSearchOptions) => {
    try { searchAddonRef.current?.findNext(term, toXtermSearchOptions(o, false)) } catch { /* addon not ready */ }
  }, [])
  const handleSearchPrev = useCallback((term: string, o: TerminalSearchOptions) => {
    try { searchAddonRef.current?.findPrevious(term, toXtermSearchOptions(o, false)) } catch { /* addon not ready */ }
  }, [])
  const handleSearchClose = useCallback(() => {
    setSearchOpen(false)
    setSearchResults({ index: -1, count: 0 })
    try { searchAddonRef.current?.clearDecorations() } catch { /* nothing to clear */ }
    try { termRef.current?.focus() } catch { /* terminal disposed */ }
  }, [])
  // Keyboard copy mode — select text/words with no mouse (Ctrl+Shift+Space).
  const selectionModeRef = useRef(false)
  const anchorRef = useRef<GridPos>({ x: 0, y: 0 })
  const caretRef = useRef<GridPos>({ x: 0, y: 0 })
  const [selectionMode, setSelectionMode] = useState(false)

  // Click-to-anchor selection: Alt+Shift+Click a start, scroll anywhere, Alt+Shift+Click the end →
  // everything between is selected and copied. Deliberately SEPARATE state from the keyboard copy
  // mode above: this pairs two clicks and must never swallow keystrokes. The anchor is an ABSOLUTE
  // buffer position, which is what lets you scroll between the two clicks (drag-select can't).
  const clickAnchorRef = useRef<GridPos | null>(null)
  const [clickAnchorSet, setClickAnchorSet] = useState(false)

  // Command fix banner state
  const [fixSuggestion, setFixSuggestion] = useState<string | null>(null)
  const fixSuggestionRef = useRef<string | null>(null)
  const outputBufferRef = useRef('')
  const [parsedCwd, setParsedCwd] = useState<string | null>(null)
  const [parsedBranch, setParsedBranch] = useState<string | null>(null)
  const lastCommandRef = useRef('')
  // The last line typed here that starts Claude. lastCommandRef moves on to every prompt typed INTO Claude, so the
  // fresh-session relay reads the launch line from here for a Claude the user started by hand.
  const claudeLaunchRef = useRef<string | null>(null)
  // Snapshot of the selection + every derived copy payload, captured at
  // right-click time (handleContextMenu). The menu reads from this instead of
  // calling term.getSelection() lazily on click — xterm only guarantees the
  // selection through the right-click itself, and a focus change or re-render
  // while the menu is open can clear it, which silently no-op'd every copy.
  const copySnapshotRef = useRef<CopySnapshot | null>(null)
  // Snapshot taken at the right-button mousedown (capture phase) — the earliest
  // instant of a right-click, before anything (re-render, focus change, native
  // selection handling) can clear xterm's selection. handleContextMenu prefers
  // the live selection but falls back to this when the selection is already gone.
  const mouseDownSnapRef = useRef<{ snap: CopySnapshot | null; t: number } | null>(null)
  // The LAST COMPLETED drag-selection, taken on mouseup — and deliberately NOT cleared when
  // xterm's selection is.
  //
  // Why this exists: Claude Code (and any TUI that repaints in place — it clears with ESC[2J
  // rather than using the alt screen) rewrites the screen continuously. A write over the
  // selected region makes xterm drop the selection. When that lands between the user's mouseup
  // and their right-click, BOTH of the menu's sources are already empty — the live selection and
  // the right-mousedown snapshot — so Copy silently did nothing. Ctrl+Shift+C kept working only
  // because it reads the live selection and can win the race.
  //
  // A context menu must never be less capable than the keyboard shortcut behind it. So remember
  // the selection at the last instant we know the buffer still matched what the user highlighted,
  // and let Copy fall back to it. Invalidated on the next LEFT click (a deliberate deselect or a
  // new selection) — never by agent output, which is the whole point.
  const lastGoodSnapRef = useRef<{ snap: CopySnapshot | null; t: number } | null>(null)

  // Whether TUI apps may capture the mouse. Held in a ref so the parser handler
  // (registered once per terminal) always reads the live value — toggling the setting
  // takes effect on the next mouse-mode request without recreating the terminal.
  const allowAppMouseControl = useTerminalStore(s => s.allowAppMouseControl)
  const allowAppMouseControlRef = useRef(allowAppMouseControl)
  allowAppMouseControlRef.current = allowAppMouseControl
  // Remembers that a TUI app asked for the mouse (we swallowed it for selection)
  // and which encoding it wants, so the wheel handler can forward scroll back to it.
  const appWantedMouseRef = useRef(false)
  // Default the synthesized wheel encoding to SGR (1006). Every modern full-screen
  // mouse app — Claude Code, vim, tmux, lazygit, htop — selects SGR; legacy X10
  // wheel reports are effectively extinct. Defaulting to SGR (instead of X10) means
  // scroll-forwarding works even if we never positively observe the app's `?1006h`
  // (e.g. it was sent in an order/timing we don't capture). We still upgrade to SGR
  // explicitly when we DO see it, and — crucially — never clobber it back to X10.
  const mouseEncodingRef = useRef<MouseEncoding>('sgr')
  // Where and when the current left press started, so the matching release can be
  // classified as a click (forward it to the app) or a drag (leave it as a text
  // selection). Null whenever no plain left press is in flight — a modified press
  // never records one, which is how Alt+Shift anchor / Shift-select / Ctrl-click
  // keep their existing meanings for free.
  const clickStartRef = useRef<{ x: number; y: number; t: number } | null>(null)
  // Set from the useCallback below. The xterm key handler is installed once, inside
  // the mount effect, so it cannot close over a callback that changes -- it reads the
  // current one through this ref (same pattern as voiceStopRef).
  const clearTerminalRef = useRef<() => void>(() => {})

  // Pinned output state
  const [pinnedItems, setPinnedItems] = useState<PinnedItem[]>([])

  // Diff viewer state
  const [diffDetected, setDiffDetected] = useState(false)
  const [showDiffViewer, setShowDiffViewer] = useState(false)
  const diffDetectedRef = useRef(false)

  // Keep fixSuggestionRef in sync
  fixSuggestionRef.current = fixSuggestion

  // --- Custom hooks ---
  const agent = useAgentDetection()
  // The status-bar badge uses the LAUNCHED agent identity (the authoritative
  // `agentCommand` Termpolis records), NOT output keyword scraping — which
  // mislabels e.g. a Claude session that merely discusses "OpenAI" as "Codex".
  // Falls back to output detection for an agent started by hand in a plain shell.
  const agentCommand = useTerminalStore((s) => s.terminals.find((t) => t.id === terminalId)?.agentCommand)
  // What Auto picked at launch (v1.55.0), for the header chip. Cleared when the model is switched.
  const routed = useTerminalStore((s) => s.terminals.find((t) => t.id === terminalId)?.routed)
  const badgeAgent = agentFromCommand(agentCommand) ?? agent.detectedAgent
  // Which vendor's models this terminal's picker should list. Derived from the badge, so a
  // Codex or Gemini session gets ITS OWN models rather than Claude's aliases (which its CLI
  // would reject).
  const badgeProvider = providerForAgent(badgeAgent?.name)
  // The stricter form: non-null only for a session Termpolis itself launched, which is the
  // precondition for the interrupt-and-relaunch switch — see modelRelaunch.ts's file
  // comment. A heuristically output-detected "Claude-like" terminal might be a different
  // program that would just exit on the first Ctrl+D (plain bash does, at an empty prompt)
  // instead of consuming it, so that case keeps Claude's old /model hot-swap and gets no
  // picker at all for the other providers, which have no equivalent in-session command.
  const authoritativeProvider = providerForAgent(agentFromCommand(agentCommand)?.name)
  // An agent Termpolis launched, whose agent has accounts: the context menu offers a switch.
  // Never the conductor's terminal (it runs `claude -p` behind its script).
  const isConductor = useTerminalStore((s) => s.terminals.find((t) => t.id === terminalId)?.isConductor)
  const switchableAgent = useTerminalStore((s) => {
    const agent = isConductor ? null : agentOfCommand(agentCommand)
    return !!agent && !!s.accountsView?.accounts.some((r) => r.agent === agent)
  })
  // A relaunch typing into this terminal: the pane says so and takes no keys.
  const relaunching = useTerminalStore((s) => s.relaunching?.[terminalId])
  // The model change's overlay is drawn only for a user who has accounts: its keys are held for everyone (the picker's lock),
  // but one who added none sees no change from this feature (D13), and the picker's own "Restarting on …" is what they had.
  const anyAccount = useTerminalStore((s) => !!s.accountsView && hasAccounts(s.accountsView.accounts))
  useTranscriptWatcher(terminalId, cwd, agent.detectedAgent)
  // Seed a launched agent with recalled context (opt-out in Settings). The gate is what keeps
  // the pointer out of a line the user is still typing: output detection fires on the ECHO of
  // a half-typed `claude` (PSReadLine repaints the whole line per keystroke), so the trigger
  // alone is not evidence an agent is running. `launchedAgent` demands a launch command that
  // was actually submitted — by Termpolis (agentCommand) or by hand (lastCommandRef) — and
  // `draft` is the un-submitted input line, which must be empty before we append at the cursor.
  useAutoPrimer(terminalId, agent.detectedAgent, cwd, {
    launchedAgent: () => agentFromCommand(agentCommand) ?? agentFromCommand(lastCommandRef.current),
    draft: unsubmittedLine,
    launchCommand: () => (agentFromCommand(agentCommand) ? agentCommand : lastCommandRef.current),
  })
  // Re-seed it after Claude compacts its conversation, restoring the detail it
  // summarized away from the durable memory brain (opt-out in Settings). The draft is the same
  // un-submitted input line the launch gate reads: the pointer is held back while it is not empty.
  const onCompactionOutput = useCompactionReprimer(terminalId, agent.detectedAgent, parsedCwd || cwd, unsubmittedLine)
  // Learn from this solo agent session: reflect the transcript delta into the brain on a
  // task pause / terminal close. Uses the authoritative launched-agent identity so Codex/
  // Gemini/Claude are all covered (opt-out in Settings).
  const onSessionOutput = useSessionReflection(terminalId, badgeAgent, parsedCwd || cwd)
  // Auto-index this terminal's repo code into the shared memory brain when its
  // cwd resolves to a Git repo — once per repo per session (opt-out in Settings).
  useAutoCodeIndex(parsedCwd || cwd)
  const recording = useSessionRecording(terminalName, shellType)
  // Voice dictation (push-to-talk). Agent terminals take it as a prompt; plain
  // shells get a confirm-before-run bar. Opt-in via Settings → Voice.
  const voice = useVoiceInput(terminalId, !!agent.detectedAgent)
  // Reactive so the on-pane mic button appears/disappears as voice is toggled in Settings.
  const voiceEnabled = useTerminalStore((s) => s.voiceSettings?.enabled ?? false)
  const setShowSettings = useTerminalStore((s) => s.setShowSettings)
  const setMemoryNotice = useTerminalStore((s) => s.setMemoryNotice)
  // Local hot-swap model for this terminal's agent — relaunches with the provider's own
  // --model + resume flags for an authoritatively-launched session (see
  // authoritativeProvider above); falls back to a plain /model hot-swap for a
  // heuristically-detected Claude session we can't safely interrupt.
  const [liveModel, setLiveModel] = useState('')
  // v1.55.0 early re-route: a better-fitting model offered after the session's first prompt.
  const [reroute, setReroute] = useState<RerouteOffer | null>(null)
  // v1.55.0 relay: after a compaction, offer a fresh session started from a handoff note. AUTORELAY (1.63.6): also
  // once main reads RELAY_CONTEXT_TOKENS of context at a clean turn end in this pane's session (main/relayMain.ts,
  // once per session). The offer starts the automatic fresh session (lib/autoRelay.ts) unless Settings turned it off;
  // the badge shows the run's state from the terminal's store, which outlives a remount of this pane.
  const [relayOffer, setRelayOffer] = useState<{ context?: number } | null>(null)
  const relayView = useSyncExternalStore(subscribeRelayViews, () => relayViewOf(terminalId))
  // The latest render's offer handler: the IPC listeners below are bound once per agent, and the relay must start on
  // the model, flags and account the pane has now. It starts as this render's own handler (a hoisted declaration).
  const offerRelayRef = useRef(offerRelay)
  // Re-entrancy guard for the authoritative relaunch path only: relaunchAgentWithModel is an
  // async multi-step PTY sequence that runs for seconds (Ctrl+C x3, a wait for the OS to say the
  // agent has exited, the retype). A second pick landing before the first settles would interleave
  // its writes into the same PTY — e.g. sequence B's Ctrl+C arriving at the agent sequence A has
  // just relaunched, interrupting it while it starts. The guard is NOT component state: the sequence
  // outlives this pane (opening Settings, or toggling split or tab view, unmounts it mid-switch), so
  // it is kept per terminal in modelSwitchState and the next pane to mount sees it. The heuristic
  // /model hot-swap branch is a single synchronous write with no overlap window, so it needs none.
  // This pane's own picks; the terminal's relaunch lock (relaunchHeld) keeps out everything else
  // that types into it, an account switch too.
  const switchingTo = useModelSwitch(terminalId)
  const relaunchInFlight = switchingTo !== undefined
  // v1.64.6: the latest Model menu pick sent to main (pickRouteModel); an earlier pick's late answer is dropped.
  const pickSeq = useRef(0)
  // The model the menu shows is a proxy pick: main lets go of it on a pick it cannot run (review of 1.64.6, #2).
  const proxyPicked = useRef(false)
  // v1.64.6: the API refused the model picked for this pane: its session runs on the model it started with again.
  useEffect(() => {
    let off: (() => void) | undefined
    try {
      off = window.termpolis.onRouterPinRefused?.((p) => {
        if (p?.terminalId !== terminalId) return
        proxyPicked.current = false
        setLiveModel('')
        const name = PROXY_PICKABLE.has(p.model) ? modelName(p.model as RouteModel) : 'the picked model'
        setMemoryNotice?.(`⚠️ The API turned down ${name} for this session, so Claude stays on the model it started with.`)
      })
    } catch { /* API unavailable (e.g. in tests) */ }
    return () => off?.()
  }, [terminalId, setMemoryNotice])
  const voiceToggleRef = useRef<() => void>(() => {})
  const voiceStartRef = useRef<() => void>(() => {})
  const voiceStopRef = useRef<() => void>(() => {})
  // Hotkey START path, gated on a live Groq key check (parity with the button).
  const voiceStartGatedRef = useRef<() => void>(() => {})
  const voiceListeningRef = useRef(false)
  // A physical activation-key press is currently down (tap-or-hold mode), plus the
  // performance.now() it began at — together they tell a quick TAP (toggles
  // hands-free) from a HOLD (push-to-talk: sends on release).
  const pttPressActiveRef = useRef(false)
  const pttPressStartRef = useRef(0)
  voiceToggleRef.current = voice.toggle
  voiceStartRef.current = voice.start
  voiceStopRef.current = voice.stop
  voiceListeningRef.current = voice.listening
  // Lumopolis opening stops this terminal's dictation: left running behind the pane, it would type the
  // words meant for the Ask mic into this terminal, with two microphones open at once.
  useEffect(() => {
    const stop = (): void => { if (voiceListeningRef.current) voiceStopRef.current() }
    window.addEventListener('termpolis:stopDictation', stop)
    return () => window.removeEventListener('termpolis:stopDictation', stop)
  }, [])

  // Voice dictation is Groq-cloud-only (local Whisper was removed in v1.13.0), so
  // starting a capture with no Groq key connected can only fail. BOTH entry points
  // — the on-pane Voice button AND the push-to-talk hotkey — must check for a
  // connected key first and, when it's missing, show the same setup gate that
  // routes to Settings → Voice instead of starting a doomed (silent) capture.
  // Returns true when capture may proceed. Stopping never needs the check.
  const ensureGroqOrGate = useCallback(async (): Promise<boolean> => {
    try {
      const status = await window.termpolis?.groqGetKeyStatus?.()
      if (status?.success && status.data?.connected) return true
    } catch {
      // An errored status check is treated as "not connected" — show the gate.
    }
    setGroqGateOpen(true)
    return false
  }, [])
  // Hotkey START (keydown) is gated too. The xterm key handler is synchronous, so
  // we fire-and-forget the async check: either capture starts or the gate opens.
  voiceStartGatedRef.current = () => {
    void (async () => { if (await ensureGroqOrGate()) voiceStartRef.current() })()
  }

  const handleVoiceButtonClick = useCallback(async () => {
    if (voiceListeningRef.current) { voice.toggle(); return }
    if (await ensureGroqOrGate()) voice.toggle()
  }, [voice, ensureGroqOrGate])

  // Detect installed agents once so the model + Second Opinion menus only offer what's
  // actually available on this machine (same source as the sidebar green check).
  useEffect(() => {
    let alive = true
    try {
      window.termpolis.detectAgents?.()
        ?.then((res) => { if (alive && res?.success && res.data) setInstalledAgents(res.data) })
        ?.catch(() => { /* leave null — menus stay conservative */ })
    } catch { /* API unavailable (e.g. in tests) — menus stay conservative */ }
    return () => { alive = false }
  }, [])

  // Model catalog: take the current one immediately (main seeds a builtin catalog on its
  // first tick, so this never waits on discovery), then subscribe for the launch-time
  // refresh. Discovery runs once per app launch in main — this is a read, not a fetch, so
  // every pane getting one costs nothing.
  useEffect(() => {
    let alive = true
    let off: (() => void) | undefined
    try {
      window.termpolis.getModelCatalog?.()
        ?.then((res) => { if (alive && res?.success && res.data) setModelCatalog(res.data) })
        ?.catch(() => { /* leave null — pickers fall back to Claude's builtin aliases */ })
      off = window.termpolis.onModelCatalogUpdated?.((catalog) => { if (alive) setModelCatalog(catalog) })
    } catch { /* API unavailable (e.g. in tests) */ }
    return () => { alive = false; off?.() }
  }, [])

  // Second Opinion: capture this terminal's recent output, have the chosen agent/model
  // review it headless, and paste the feedback back here as an unsent block (bracketed
  // paste, no CR) so the user can read it and choose to send it to the primary agent.
  const handleSecondOpinion = useCallback(async (value: string) => {
    const parsed = parseSecondOpinion(value)
    if (!parsed) return
    const label = parsed.model ? `${PROVIDER_LABEL[parsed.agent]} ${parsed.model}` : PROVIDER_LABEL[parsed.agent]
    const bp = (t: string): string => `\x1b[200~${t.replace(/\r?\n/g, '\r')}\x1b[201~`
    setSecondOpinionBusy(true)
    try {
      const buf = await window.termpolis.readTerminalBuffer(terminalId)
      const raw = buf?.success && buf.data ? buf.data.output : ''
      const content = stripAnsi(raw).split('\n').slice(-160).join('\n').trim()
      if (!content) {
        window.termpolis.writeToTerminal(terminalId, bp('\n[Second Opinion: nothing to review yet in this terminal]\n'))
        return
      }
      const res = await window.termpolis.secondOpinion({ agent: parsed.agent, model: parsed.model, content })
      if (res?.success && res.data?.feedback) {
        window.termpolis.writeToTerminal(terminalId, bp(`\n=== Second Opinion (${label}) ===\n${res.data.feedback}\n=== end second opinion — review, then send or clear ===\n`))
      } else {
        window.termpolis.writeToTerminal(terminalId, bp(`\n[Second Opinion from ${label} failed: ${res?.error || 'no response'}]\n`))
      }
    } finally {
      setSecondOpinionBusy(false)
    }
  }, [terminalId])

  const handleExport = useCallback((mode: 'full' | 'visible') => {
    const term = termRef.current
    if (!term) return

    let text: string
    if (mode === 'full') {
      const buf = term.buffer.active
      const lines: string[] = []
      for (let i = 0; i < buf.length; i++) {
        const line = buf.getLine(i)
        if (line) lines.push(line.translateToString(true))
      }
      text = stripAnsi(lines.join('\n'))
    } else {
      const buf = term.buffer.active
      const startRow = buf.viewportY
      const lines: string[] = []
      for (let i = startRow; i < startRow + term.rows; i++) {
        const line = buf.getLine(i)
        if (line) lines.push(line.translateToString(true))
      }
      text = stripAnsi(lines.join('\n'))
    }

    const defaultFilename = generateFilename(terminalName)
    window.termpolis.exportTerminal({ content: text, defaultFilename })
    setContextMenu({ visible: false, x: 0, y: 0 })
  }, [terminalName])

  const handleStartRecording = useCallback(() => {
    recording.startRecording()
    setContextMenu({ visible: false, x: 0, y: 0 })
  }, [recording])

  const handleStopRecording = useCallback(() => {
    recording.stopRecording()
    setContextMenu({ visible: false, x: 0, y: 0 })
  }, [recording])

  const handlePinSelection = useCallback(() => {
    const selection = copySnapshotRef.current?.selection
    if (selection) {
      const pin: PinnedItem = {
        id: uuid(),
        text: selection,
        timestamp: Date.now(),
        terminalName,
      }
      setPinnedItems(prev => [...prev, pin])
    }
    setContextMenu({ visible: false, x: 0, y: 0 })
  }, [terminalName])

  const handleUnpin = useCallback((id: string) => {
    setPinnedItems(prev => prev.filter(p => p.id !== id))
  }, [])

  // The ABSOLUTE buffer cell under a click. Measured from the rendered .xterm-screen rect rather than
  // xterm internals (_core._mouseService), so an xterm upgrade can't silently break it; viewportY is
  // what makes the result absolute rather than a viewport row.
  const posFromMouse = useCallback((e: React.MouseEvent): GridPos | null => {
    const term = termRef.current
    // containerRef, like the wheel handler above — the DOM this component owns, not term.element.
    const screen = containerRef.current?.querySelector('.xterm-screen') as HTMLElement | null
    if (!term || !screen) return null
    const rect = screen.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return null // hidden pane — cellFromOffsets would divide by 0
    const b = term.buffer.active
    return cellFromOffsets(
      e.clientX - rect.left,
      e.clientY - rect.top,
      { cellWidth: rect.width / term.cols, cellHeight: rect.height / term.rows, viewportY: b.viewportY },
      { cols: term.cols, lineCount: b.length, getLineText: (y) => b.getLine(y)?.translateToString(true) ?? '' },
    )
  }, [])

  // Capture the selection at the EARLIEST instant of a right-click — the
  // mousedown, capture phase — before xterm or a React re-render can clear it.
  const handleMouseDownCapture = useCallback((e: React.MouseEvent) => {
    // Alt+Shift+Click — drop an anchor, then select+copy everything between it and the next one.
    // Handled in the CAPTURE phase and stopped here so xterm never starts a drag-select from the
    // same press (which would clear the selection we are about to make).
    if (isAnchorSelectClick(e)) {
      e.preventDefault()
      e.stopPropagation()
      const term = termRef.current
      const pos = posFromMouse(e)
      if (!term || !pos) return
      const anchor = clickAnchorRef.current
      if (!anchor) {
        clickAnchorRef.current = pos
        setClickAnchorSet(true)
        term.clearSelection() // the old selection is not what this anchor refers to
        return
      }
      const { column, row, length } = toLinearSelection(anchor, pos, term.cols)
      term.select(column, row, Math.max(1, length))
      const sel = term.getSelection()
      if (sel) window.termpolis.clipboardWriteText(sel).catch(() => {})
      clickAnchorRef.current = null
      setClickAnchorSet(false)
      return
    }
    // A left-button press begins a potential drag-select — start pausing output
    // into xterm from this instant, before the selection is even non-empty, so
    // the very start of the drag is protected. Released on a document mouseup.
    if (e.button === 0) {
      // ...and it abandons a half-finished click-anchor: the user moved on.
      if (clickAnchorRef.current) {
        clickAnchorRef.current = null
        setClickAnchorSet(false)
      }
      selectingRef.current = true
      // A left press means the user is starting a new selection or deselecting. Either way the
      // remembered one is stale — retire it, so Copy can never paste something they visibly
      // dismissed. Agent output repainting does NOT retire it; only the user does.
      lastGoodSnapRef.current = null
      // Remember a PLAIN press so its release can be forwarded to a mouse-tracking
      // app as a click. Modified presses record nothing, so Shift/Ctrl/Alt clicks
      // stay purely local (selection override, link open, copy anchor).
      clickStartRef.current = (e.altKey || e.shiftKey || e.ctrlKey || e.metaKey)
        ? null
        : { x: e.clientX, y: e.clientY, t: Date.now() }
    }
    if (e.button !== 2) return
    mouseDownSnapRef.current = { snap: buildCopySnapshot(termRef.current), t: Date.now() }
  }, [posFromMouse])

  // Forward a plain left CLICK to a mouse-tracking app.
  //
  // Termpolis swallows the app's mouse-tracking enable so a click-drag keeps
  // selecting text (see the CSI handler below) — which also swallows the click,
  // leaving a TUI's own clickable UI inert. Claude Code's diff panel is the case
  // that surfaced it: its ✕ is a mouse target with no keyboard equivalent, so the
  // panel could not be closed at all. The wheel is already synthesized back the
  // same way; this completes the pair.
  //
  // Only a plain, stationary, short left press qualifies (isTapGesture + the
  // modifier check at mousedown), so no gesture that used to select text changes:
  // a drag still selects, Shift still overrides, Alt+Shift is still the copy
  // anchor. And a live selection vetoes the forward outright — if the user has
  // text highlighted, this release ended a selection, not a button press.
  const handleTerminalMouseUp = useCallback((e: React.MouseEvent) => {
    const start = clickStartRef.current
    clickStartRef.current = null
    if (e.button !== 0 || !start) return
    if (allowAppMouseControlRef.current) return // xterm delivers the click natively
    if (!appWantedMouseRef.current) return      // plain shell — nothing wants a click report
    if (!isTapGesture(e.clientX - start.x, e.clientY - start.y, Date.now() - start.t)) return
    const term = termRef.current
    if (!term || term.hasSelection()) return
    const screenEl = containerRef.current?.querySelector('.xterm-screen') as HTMLElement | null
    if (!screenEl) return
    const rect = screenEl.getBoundingClientRect()
    const { col, row } = cellFromPoint(e.clientX, e.clientY, rect, term.cols, term.rows)
    const seq = buildClickSequence({ encoding: mouseEncodingRef.current, col, row })
    if (seq) window.termpolis.writeToTerminal(terminalId, seq)
  }, [terminalId])

  // A real `clear` for an AI terminal.
  //
  // Typing `clear` works in a shell and does nothing useful in a running agent: the
  // agent owns the screen, and its next repaint puts everything back. This wipes the
  // pane outright -- viewport AND scrollback -- for the case a user explicitly asks
  // for: "start this terminal fresh".
  //
  // Two halves, and BOTH are required. term.reset() clears what is on screen, but
  // TerminalPane replays window.termpolis.readTerminalBuffer() into a fresh xterm on
  // every mount, so a renderer-only clear is undone by the next tab switch -- the
  // transcript reappears and the feature looks broken. clearTerminalBuffer() empties
  // the main-process window that replay reads from. Order matters: clear the source
  // first, so nothing that arrives mid-clear is left stranded on screen.
  //
  // This is deliberately NOT sent to the pty. The agent's own context is untouched --
  // it still remembers the conversation, and this only forgets what was DRAWN. That
  // asymmetry is the honest one: the app can throw away its own scrollback, but it has
  // no business rewriting an agent's history behind its back.
  //
  // What was drawn, but not how the agent set the terminal up. term.reset() also turns off
  // every mode the running agent set -- bracketed paste, the alternate screen, the mouse --
  // and the agent will not send them again, so a paste after a Clear went in raw (the long-
  // paste bug v1.51.3 fixed). Main hands back the modes the cleared output left, from the
  // same step as the clear, and they go straight back on after the reset.
  const handleClearTerminal = useCallback(async () => {
    // What is still queued for this screen when Clear is pressed is output from before the Clear: with the write
    // scheduler a busy pane can hold a lot of it, and it used to be drawn onto the cleared screen. Dropped first,
    // before the round trip to main, so output that arrives after main's clear is not lost with it.
    paneOutputRef.current?.discard()
    let preamble = ''
    try {
      const res = await window.termpolis.clearTerminalBuffer(terminalId)
      if (res?.success && typeof res.data?.preamble === 'string') preamble = res.data.preamble
    } catch {
      // A failed buffer clear still leaves a clear screen; replay would restore the
      // old text on the next mount, which is worse than nothing but not worth
      // refusing the visible half of the action over.
    }
    const term = termRef.current
    if (term) {
      term.reset()
      if (preamble) writeHistory(term, historyParsesRef.current, preamble)
      term.scrollToBottom()
    }
    // Everything derived from the text that just went away. Leaving these set is how
    // you get a diff badge on an empty terminal, or a stale copy snapshot the context
    // menu will happily paste.
    outputBufferRef.current = ''
    paneEffectsRef.current?.cancel() // the output that has not been looked at yet went away with the rest
    pendingWriteRef.current.clear()
    inputBufferRef.current = ''
    pastedDraftRef.current = false
    copySnapshotRef.current = null
    mouseDownSnapRef.current = null
    lastGoodSnapRef.current = null
    diffDetectedRef.current = false
    setDiffDetected(false)
    setShowDiffViewer(false)
    setFixSuggestion(null)
  }, [terminalId])

  clearTerminalRef.current = () => { void handleClearTerminal() }

  // The window-level hotkey path (App.tsx) fires when no terminal has focus; it names
  // the active terminal and every pane checks whether it is the one.
  useEffect(() => {
    const onClear = (e: Event) => {
      if ((e as CustomEvent).detail === terminalId && !parkedRef.current) void handleClearTerminal()
    }
    window.addEventListener('termpolis:clear-terminal', onClear)
    return () => window.removeEventListener('termpolis:clear-terminal', onClear)
  }, [terminalId, handleClearTerminal])

  // The command palette's "Export Terminal Output" and "Start/Stop Recording" use the same path:
  // App names the active terminal and only that pane acts, through the context menu's own handlers.
  useEffect(() => {
    const onExport = (e: Event) => {
      if ((e as CustomEvent).detail === terminalId && !parkedRef.current) handleExport('full')
    }
    const onToggleRecording = (e: Event) => {
      if ((e as CustomEvent).detail !== terminalId || parkedRef.current) return
      if (recording.isRecording) handleStopRecording()
      else handleStartRecording()
    }
    window.addEventListener('termpolis:export-terminal', onExport)
    window.addEventListener('termpolis:toggle-recording', onToggleRecording)
    return () => {
      window.removeEventListener('termpolis:export-terminal', onExport)
      window.removeEventListener('termpolis:toggle-recording', onToggleRecording)
    }
  }, [terminalId, handleExport, recording.isRecording, handleStartRecording, handleStopRecording])

  const handleContextMenu = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    // Decide which selection the menu's Copy actions will use. Prefer the live
    // selection (keyboard-invoked menu, or the selection survived the click);
    // fall back to the right-mousedown snapshot when the selection was already
    // cleared by the time the menu opens ("right-click deselects, won't copy").
    // Reading the selection lazily at menu-item-click time is what failed.
    const live = buildCopySnapshot(termRef.current)
    const md = mouseDownSnapRef.current
    const fresh = md && Date.now() - md.t < 1000 ? md.snap : null
    // Third source, and the one that fixes the TUI case: the last completed drag. `live` and
    // `fresh` are BOTH empty when a repaint cleared the selection before the right-click ever
    // happened, which is the normal state of affairs in a terminal running Claude Code.
    const lg = lastGoodSnapRef.current
    const remembered = lg && Date.now() - lg.t < LAST_SELECTION_TTL_MS ? lg.snap : null
    copySnapshotRef.current = live ?? fresh ?? remembered ?? null
    mouseDownSnapRef.current = null
    // Right-click always opens the context menu (Windows/Linux convention).
    // The Copy-as-Code-Block / Paste / Plain Text options are the whole point
    // of having the menu — hiding it behind a Shift+right-click modifier (the
    // old mintty-style fast-copy behavior) made the Teams/Slack workflow
    // invisible to users who weren't power users. Ctrl+C / Ctrl+V still
    // provide the keyboard fast path; Ctrl+Shift+M still copies as code block.
    setContextMenu({ visible: true, x: e.clientX, y: e.clientY })
  }, [])

  useEffect(() => {
    if (!contextMenu.visible) return

    const handleClick = () => setContextMenu({ visible: false, x: 0, y: 0 })
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setContextMenu({ visible: false, x: 0, y: 0 })
    }

    document.addEventListener('click', handleClick)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('click', handleClick)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [contextMenu.visible])

  // Once the menu has rendered, measure it and flip it up/left so it never
  // spills past the viewport — the common case is right-clicking the bottom
  // input line, where a downward menu would clip Paste and everything below.
  // Runs before paint (useLayoutEffect), so the corrected spot is what shows.
  useLayoutEffect(() => {
    if (!contextMenu.visible) {
      setMenuPos(null)
      return
    }
    const el = menuRef.current
    if (!el) return
    const r = el.getBoundingClientRect()
    setMenuPos(computeMenuPosition(contextMenu.x, contextMenu.y, r.width, r.height, window.innerWidth, window.innerHeight))
  }, [contextMenu.visible, contextMenu.x, contextMenu.y])

  useEffect(() => {
    if (!containerRef.current) return
    let disposed = false
    // This mount's hold on fits while its replay parses at the pty's size (landReplay). Published
    // through the ref so the font and visibility effects respect it too. Declared first: the
    // mount's own fit below may run synchronously.
    // Armed from the start (1.54.5): the mount-time font effect used to resize the pty BEFORE the
    // replay reply, so conhost's new-size repaint was parsed at the replay's old size. It is released
    // on every exit of landReplay (the replay's parse, a missing reply, an error), with a timer only
    // as the bound. Off with the resize kill switch: the hold is then armed inside landReplay, as before.
    const ordered = switchEnabled(SWITCH_RESIZE_ORDER)
    const sizeHold = { active: ordered }
    replaySizeHoldRef.current = sizeHold
    // This mount's history writes still being parsed (writeHistory); onData reads it. Per mount,
    // so a parse that never reports back from a torn-down pane cannot mute a later mount's.
    const historyParses: HistoryParses = { count: 0 }
    historyParsesRef.current = historyParses
    // Identity for THIS mount, so the deferred dispose in the cleanup can tell whether it
    // still owns the Terminal it was scheduled for.
    const mountToken = {}

    // 1. Create Terminal instance
    // Swarm agent terminals use reduced scrollback to save memory
    const termInfo = useTerminalStore.getState().terminals.find(t => t.id === terminalId)
    const scrollback = termInfo?.isSwarm ? 3000 : 10000

    const term = new Terminal(buildTerminalOptions({
      theme: getTheme(theme),
      fontFamily,
      fontSize,
      scrollback,
      // On Windows, hand xterm the ConPTY backend + OS build (resolved in main)
      // so its line-reflow + scrollback heuristics match the pty. Without this a
      // heavy-redraw TUI like Claude Code's Ink UI progressively desyncs and its
      // output overlaps the prompt box. null off Windows (native reflow is fine).
      windowsPty: window.termpolis?.platformInfo?.windowsPty ?? null,
    }))

    // TERMQUERY: the pane answers no query. A model beside the pty answers each one once, whether or not a pane shows
    // the terminal (terminalAnswerer.ts); an answer from here would be a second one, and an answer to a query replayed
    // from history would reach the program as typing. So xterm never sees them: a cursor, device, mode, status or
    // colour query is consumed here. A colour SET sent with a query (`OSC 10;#fff;?`) still applies to this screen.
    swallowQueries(term.parser, (seq) => { if (!disposed) term.write(seq) })

    // Keep the mouse free for text selection unless the user opted into app mouse
    // control: swallow mouse-tracking DECSET (CSI ? 1000-1003 h) so a click-drag
    // selects text — making right-click Copy work — instead of being captured by the
    // TUI app (Claude Code, vim, lazygit). Other private modes pass through untouched.
    // We still REMEMBER that the app wanted the mouse + its encoding so the wheel
    // handler below can forward scroll to it — otherwise swallowing tracking leaves
    // the wheel dead on the alternate screen (which has no scrollback to fall back on).
    term.parser.registerCsiHandler({ prefix: '?', final: 'h' }, (params) => {
      if (requestsSgrMouseEncoding(params)) mouseEncodingRef.current = 'sgr'
      if (allowAppMouseControlRef.current) return false
      // Swallow ANY mouse-tracking enable — including one bundled with its encoding,
      // e.g. `CSI ? 1002 ; 1006 h` — so xterm never captures the mouse and a click-drag
      // keeps selecting text. Remember that the app wanted the mouse so the wheel
      // handler below can forward scroll to it.
      if (requestsMouseTracking(params)) {
        appWantedMouseRef.current = true
        return true
      }
      return false
    })
    // Clear the wheel-forwarding FLAG when the app disables mouse tracking OR leaves the
    // alternate screen (its session is ending). The alt-screen reset matters when a
    // mouse app exits WITHOUT a tracking-disable (crash / no DECRST): otherwise the
    // stale flag would make the next non-mouse pager (less, man, git) on the alt screen
    // receive synthesized wheel reports as garbage instead of scrolling. We deliberately
    // do NOT reset the ENCODING here: apps routinely toggle tracking granularity mid-
    // session (e.g. select SGR with `?1006h`, then `?1000l`/`?1002h` to switch trackers),
    // and clobbering the captured SGR back to X10 made us emit legacy X10 wheel reports
    // to an SGR-mode app — which it can't parse, so scroll silently died while selection
    // kept working. The encoding stays at its SGR default. Never swallow these — return
    // false so xterm still processes them.
    term.parser.registerCsiHandler({ prefix: '?', final: 'l' }, (params) => {
      if (disablesMouseTracking(params) || exitsAltScreen(params)) {
        appWantedMouseRef.current = false
      }
      return false
    })

    // --- Shell integration: the shell announces its directory on every prompt ---
    //
    // Registered on the PARSER, not matched against a `data` chunk. The PTY splits its
    // output at arbitrary byte boundaries, so a sequence straddling two chunks is
    // invisible to a regex over either half — the OSC 633 matcher further down in this
    // same handler has exactly that flaw. xterm's parser reassembles across chunks, so
    // this is the only form that cannot silently miss a report.
    //
    // Deliberately runs for AI terminals too. Prompt-TEXT parsing is skipped while an
    // agent owns the terminal, because agent output is full of path-shaped text that is
    // not a live prompt — but an OSC payload is unambiguous, so there is nothing here to
    // be fooled by, and an agent that cd's is exactly when you want the mark to follow.
    const reportCwd = (resolved: string | null): void => {
      if (!resolved || disposed) return
      setParsedCwd(resolved)
      const store = useTerminalStore.getState()
      const current = store.terminals.find((t) => t.id === terminalId)?.cwd
      // Guarded by samePath, not !==: updateTerminal replaces the whole terminals array
      // and re-renders every subscriber, this fires on every prompt, and the same shell
      // will report C:\Repo and C:/repo across two prompts.
      if (!samePath(current, resolved)) store.updateTerminal(terminalId, { cwd: resolved })
    }
    term.parser.registerOscHandler(7, (payload) => {
      // Falls back to the undecoded path on purpose. decodeOsc7 answers null both for a
      // payload that was never a URI and for a real directory this platform cannot open
      // — WSL inside a Windows build reports file://host/home/dev exactly so. Dropping
      // the second would leave the mark on the directory the shell has just LEFT, which
      // reports the old directory's changes as the new one's. The raw path fails git
      // cleanly instead, so the mark blanks honestly rather than lying.
      reportCwd(decodeOsc7(payload) ?? osc7PathPart(payload))
      return true // consumed — the payload must never reach the screen
    })
    term.parser.registerOscHandler(9, (payload) => {
      // OSC 9 is shared ground: ConEmu/Windows Terminal use "9;<path>" for the working
      // directory, "4;<state>" for a progress bar, and a bare string for a desktop
      // notification. Claim only the directory form; hand the rest back to xterm.
      if (!payload.startsWith('9;')) return false
      const raw = payload.slice(2)
      reportCwd(normalizeShellPath(raw, { homedir: hostHomedir() }) ?? raw)
      return true
    })
    // The `lumopolis` command: always stripped, never acted on while history replays; main checks it.
    term.parser.registerOscHandler(LUMOPOLIS_OSC, lumopolisOscHandler({
      terminalId,
      replaying: () => historyParses.count > 0,
      active: () => useTerminalStore.getState().activeTerminalId === terminalId,
      cwd: () => useTerminalStore.getState().terminals.find((t) => t.id === terminalId)?.cwd,
      open: (folder) => { if (!disposed) openLumopolis(folder) },
    }))
    // Wheel forwarding. When we swallowed the app's mouse tracking, xterm no longer
    // delivers wheel events to the app — so synthesize wheel reports to the pty here so
    // the app can scroll its own content (Claude Code's transcript, vim, lazygit, htop).
    //
    // Forward whenever the app ASKED for the mouse (appWantedMouse) — NOT only on the
    // alternate buffer. Claude Code v2.x renders its fullscreen UI on the NORMAL buffer:
    // it never sends the alt-screen DECSET (?1049h), it clears with ESC[2J and repaints
    // in place, yet it enables mouse tracking (?1000/1002/1003h + SGR ?1006h) to scroll
    // its own transcript. Gating the forward on `buffer.type === 'alternate'` therefore
    // dropped Claude's wheel entirely, and xterm's normal-buffer scrollback holds none of
    // Claude's repainted content — so scroll-back was dead. If the app enabled mouse
    // tracking it owns the wheel; a plain shell (no tracking → appWantedMouse false) keeps
    // xterm's own scrollback via the early return above. This matches how a real terminal
    // forwards the wheel to any app in mouse-tracking mode.
    // Returning false cancels xterm's own wheel handling for the forwarded case.
    term.attachCustomWheelEventHandler((ev: WheelEvent) => {
      if (allowAppMouseControlRef.current) return true   // app already gets the mouse natively
      if (!appWantedMouseRef.current) return true        // plain shell → xterm scrolls scrollback
      if (ev.deltaY === 0) return true                   // ignore horizontal wheels
      const screenEl = containerRef.current?.querySelector('.xterm-screen') as HTMLElement | null
      const rect = screenEl?.getBoundingClientRect()
      const cellH = rect && term.rows > 0 ? rect.height / term.rows : 0
      const cellW = rect && term.cols > 0 ? rect.width / term.cols : 0
      const col = rect && cellW > 0 ? Math.floor((ev.clientX - rect.left) / cellW) + 1 : 1
      const row = rect && cellH > 0 ? Math.floor((ev.clientY - rect.top) / cellH) + 1 : 1
      const seq = buildWheelSequence({
        direction: ev.deltaY < 0 ? 'up' : 'down',
        lines: wheelNotchLines(ev.deltaY, ev.deltaMode, cellH, term.rows),
        encoding: mouseEncodingRef.current,
        col: Math.min(term.cols, Math.max(1, col)),
        row: Math.min(term.rows, Math.max(1, row)),
      })
      if (seq) {
        window.termpolis.writeToTerminal(terminalId, seq)
        lastUserScrollRef.current = Date.now()
      }
      try { ev.preventDefault() } catch { /* passive listener — ignore */ }
      return false
    })

    // 2. Load FitAddon
    const fitAddon = new FitAddon()
    term.loadAddon(fitAddon)

    // 3. Open terminal (attach to DOM) — must come before WebGL
    term.open(containerRef.current)
    // A hidden pane's renderer is paused, but xterm still repaints its whole viewport on every scroll through the
    // selection path; hold that while the pane is hidden (the kill switch off = 1.54.4's behaviour).
    const hiddenSelectionHold = skipHiddenRender ? holdHiddenSelectionRepaints(term) : null
    hiddenSelectionHold?.setHidden(!isVisibleRef.current)
    hiddenSelectionHoldRef.current = hiddenSelectionHold

    // 4. Renderer. xterm's default DOM renderer is the slowest and is the source
    // of typing/paint latency. The GPU WebGL renderer is far faster — BUT under a
    // SOFTWARE GL stack (headless CI, VMs, old/blocked drivers) it initializes and
    // then throws ASYNCHRONOUSLY inside the addon (undefined render dimensions /
    // `_isDisposed` on teardown), and that throw escapes the synchronous try/catch
    // around loadAddon. That async crash is exactly what broke the e2e smoke
    // ("toggle split view") in the earlier renderer-ladder attempts. So we probe
    // for a real HARDWARE WebGL2 context up front and only load WebGL then;
    // otherwise we stay on the DOM renderer (what shipped fine before). A runtime
    // context loss still disposes the addon → DOM fallback.
    //
    // The context is NOT taken at mount. TabView mounts every non-hidden terminal at
    // once, and holding one context per pane for the terminal's whole life walked
    // straight into Chromium's ~16-context cap, past which it silently evicts the oldest
    // — no throw, no warning — so a terminal opened early just stopped painting. The
    // budget hands contexts to the panes actually on screen and takes them back from the
    // ones you looked at longest ago. Writes still reach xterm either way: only the GPU
    // renderer is leased, so a background agent's buffer, search and export stay live.
    //
    // The probe's answer is kept for the page and asked off this thread (lib/webglSupport.ts): a pane that mounts
    // before it comes stays on the DOM renderer and takes its lease when it does (BUILDFLAKE).
    //
    // A lost context (Chromium evicting one past its limit, a GPU reset) drops the pane to the DOM renderer in the
    // same task: xterm's own handler waits 3 s for a restore with the pane blank. The budget is told (it stops
    // counting the context and offers a new one after a backoff), and the
    // abandoned canvas is kept from coming back to life off the page. Releasing a context frees it at once
    // (loseContext): xterm's dispose only drops it, and a dropped context holds one of Chromium's slots until
    // garbage collection.
    let releaseWebglPane: (() => void) | null = null
    const leaseWebgl = (): void => {
      try {
        let addon: WebglAddon | null = null
        let unwatch: (() => void) | null = null
        const drop = (a: WebglAddon): void => { try { a.dispose() } catch { /* already disposed */ } }
        const lost = (a: WebglAddon): void => {
          if (addon !== a) return
          unwatch?.()
          unwatch = null
          addon = null
          drop(a)
          webglPaneLost(terminalId)
        }
        releaseWebglPane = registerWebglPane(terminalId, {
          acquire: () => {
            if (addon) return
            const a = new WebglAddon()
            a.onContextLoss(() => lost(a))
            term.loadAddon(a)
            addon = a
            const canvas = webglInternals(a)?._canvas
            if (canvas) {
              const onLost = (): void => {
                loseOnRestore(canvas)
                lost(a)
              }
              canvas.addEventListener('webglcontextlost', onLost)
              unwatch = () => canvas.removeEventListener('webglcontextlost', onLost)
            }
          },
          release: () => {
            const a = addon
            addon = null
            if (!a) return
            unwatch?.()
            unwatch = null
            try { webglInternals(a)?._gl?.getExtension('WEBGL_lose_context')?.loseContext() } catch { /* already lost */ }
            drop(a)
          },
        })
      } catch { /* WebGL load failed late — DOM renderer stays */ }
    }
    // A pane on the DOM renderer is offered each answer that comes after it mounts (the worker's first, or the one asked
    // for after a context lost in the page), until it takes its lease or closes (FLAKES R1, FR-3).
    // The lease is taken on the pane's FIRST SHOW, not at open (TYPEP95-2, lead ruling (b)): a pane never shown (a
    // background tab, a pane kept parked) is no member of the budget and holds nothing. Once shown, it stays a member
    // until it closes; hidden or parked, it is setVisible(false) and the budget decides whether it keeps its context.
    let leased = false
    const leaseOnShow = (): void => {
      if (leased || disposed || !isVisibleRef.current) return
      leased = true
      leaseWebgl()
    }
    let stopWatchingWebgl: (() => void) | null = null
    if (hardwareWebglNow()) leaseOnShowRef.current = leaseOnShow
    else {
      stopWatchingWebgl = watchHardwareWebgl((ok) => {
        if (!ok) return
        stopWatchingWebgl?.()
        stopWatchingWebgl = null
        leaseOnShowRef.current = leaseOnShow
        leaseOnShow()
        // Registered after the visibility effect's first report, so it reports here (a pane registers unseen).
        if (leased) setWebglPaneVisible(terminalId, isVisibleRef.current)
      })
    }

    // 5. Load Unicode11 addon
    try {
      const unicode11 = new Unicode11Addon()
      term.loadAddon(unicode11)
      term.unicode.activeVersion = '11'
    } catch {
      // Unicode11 addon failed — continue with default Unicode handling
    }

    // 6. Load Web Links addon (clickable URLs)
    try {
      const webLinksAddon = new WebLinksAddon()
      term.loadAddon(webLinksAddon)
    } catch {}

    // 6b. Load Search addon — powers the in-terminal find bar (Ctrl+Shift+F). It
    // searches the whole buffer INCLUDING scrollback and scrolls the viewport to
    // each match. onDidChangeResults drives the bar's "n/total" readout.
    try {
      const searchAddon = new SearchAddon()
      term.loadAddon(searchAddon)
      searchAddonRef.current = searchAddon
      searchAddon.onDidChangeResults((res: { resultIndex: number; resultCount: number }) => {
        if (!disposed) setSearchResults({ index: res.resultIndex, count: res.resultCount })
      })
    } catch { /* search addon unavailable — the find bar will simply no-op */ }

    // 7. Fit (deferred to avoid layout thrashing when multiple terminals mount at once) — unless
    // the replay is being parsed at the pty's size by then; it refits when it is done.
    // (With the resize order on, the fit that follows the replay does this, in stream order, and only
    // for a visible pane: a hidden one would otherwise be left with a grid its pty was never told about.)
    requestAnimationFrame(() => {
      if (!disposed && !sizeHold.active && !ordered && !parkedRef.current && !fitHeldForTest) fitAddon.fit()
    })

    termRef.current = term
    fitRef.current = fitAddon
    // Claim the instance so a deferred dispose left over from an earlier mount can see that
    // a live pane has taken it over.
    terminalOwners.set(term, mountToken)
    liveTerminals.set(terminalId, { term, container: containerRef.current })

    onTerminalReady?.(term)

    // Ask main for the output it retained, so view switches don't lose scrollback. Asked now so
    // the reply is already on its way while the rest of the pane wires up; landReplay (further
    // down, once everything it needs exists) writes it. Until it lands, live output is noted
    // with where it ends in the stream, so landReplay can tell what the reply already holds.
    //
    // Listen BEFORE asking (1.54.5): main sends this terminal's output only to a pane that announced it listens, and it
    // reads the announcement ahead of the replay request, so whatever is produced from then on is in the reply or live
    // (or both, which the end offsets sort out), never in neither. `outputHandler` is assigned further down, in this same
    // synchronous effect, so no chunk can reach the stub before it.
    /* v8 ignore next -- the placeholder is replaced before the effect returns, and an IPC message cannot be delivered in between */
    let outputHandler: (id: string, data: string, end?: number) => void = () => undefined
    const unsub = subscribeTerminalOutput(window.termpolis, terminalId, (id, data, end) => outputHandler(id, data, end))
    const replayRequest = window.termpolis.readTerminalBuffer(terminalId)
    let replayPending = true
    const earlyLive: Array<{ data: string; end?: number }> = []
    let earlyLiveChars = 0

    // Copy/paste shortcuts are read from the store keybindings at event time, so
    // rebinding them in Settings takes effect immediately:
    //   copy / copyAsCodeBlock / paste  → rebindable
    // The two plain-terminal conveniences below stay hardcoded because they are
    // terminal semantics rather than configurable rows:
    //   Ctrl+C        → smart: copy selection if any, else passthrough (SIGINT)
    //   Ctrl+V        → paste
    //   Shift+Enter   → backslash/Esc + Enter (line continuation / multi-line)
    // --- Keyboard copy mode helpers (select text/words with no mouse) ---
    const gridCtx = (): GridCtx => ({
      cols: term.cols,
      lineCount: term.buffer.active.length,
      getLineText: (y) => term.buffer.active.getLine(y)?.translateToString(true) ?? '',
    })
    const renderSelection = () => {
      const { column, row, length } = toLinearSelection(anchorRef.current, caretRef.current, term.cols)
      term.select(column, row, Math.max(1, length))
    }
    const enterSelectionMode = () => {
      const b = term.buffer.active
      const pos = { x: b.cursorX, y: b.baseY + b.cursorY }
      anchorRef.current = pos
      caretRef.current = pos
      selectionModeRef.current = true
      setSelectionMode(true)
      renderSelection()
    }
    const exitSelectionMode = () => {
      selectionModeRef.current = false
      setSelectionMode(false)
      term.clearSelection()
    }
    const applySelectionAction = (action: SelectionAction) => {
      if (!action) return
      switch (action.kind) {
        case 'exit':
          exitSelectionMode()
          break
        case 'copy': {
          const sel = term.getSelection()
          if (sel) window.termpolis.clipboardWriteText(sel).catch(() => {})
          exitSelectionMode()
          break
        }
        case 'selectAll':
          anchorRef.current = { x: 0, y: 0 }
          caretRef.current = { x: Math.max(0, term.cols - 1), y: Math.max(0, term.buffer.active.length - 1) }
          term.selectAll()
          break
        case 'move': {
          const next = moveCaret(caretRef.current, action.motion, gridCtx())
          anchorRef.current = next
          caretRef.current = next
          renderSelection()
          break
        }
        case 'extend':
          caretRef.current = moveCaret(caretRef.current, action.motion, gridCtx())
          renderSelection()
          break
      }
    }

    // Each real key's echo gets xterm's one synchronous parse back (MACTYPE, echoNudge.ts): the key handler's last line
    // earns the credit, onData confirms the key went in, and the live-output write spends it.
    const nudge = createEchoNudge(term)
    term.attachCustomKeyEventHandler((e: KeyboardEvent) => {
      // A relaunch (an account switch, a model change) is typing into this terminal: keys typed
      // meanwhile would sit on the shell's line, and its Enter would run them (R7).
      const relaunch = useTerminalStore.getState().relaunching?.[terminalId]
      if (relaunch === 'account' || relaunch === 'model') {
        // Alt+1..9 is the app's, not this terminal's (1.54.5): the user can still leave a terminal
        // that is switching. Nothing reaches its pty, and the relaunch goes on in the background.
        const leaveTo = matchTerminalSwitch(e)
        if (leaveTo !== null) {
          e.preventDefault()
          const st = useTerminalStore.getState()
          const target = visibleTerminalAt(st.terminals, leaveTo)
          if (target) st.setActiveTerminal(target.id)
          return false
        }
        // An account switch's overlay says the keys are held.
        if (relaunch === 'account' && e.type === 'keydown') useTerminalStore.getState().noteHeldKey?.(terminalId)
        e.preventDefault()
        return false
      }

      // The account switch dialog for this terminal (default Ctrl+Shift+N), so its shell gets no
      // stray Ctrl+N.
      // D13: with no account registered, the key is the shell's, as before accounts.
      // And a terminal whose agent has no account is the shell's too: no menu could open, so the key is not taken.
      if (e.type === 'keydown' && matchesKeybinding(e, useTerminalStore.getState().keybindings.switchAccount)) {
        const s = useTerminalStore.getState()
        if (canSwitchAccount(s.terminals.find((t) => t.id === terminalId), s.accountsView)) {
          e.preventDefault()
          s.openAccountSwitch(terminalId)
          return false
        }
      }

      // Open the in-terminal find bar (default Ctrl+Shift+F). Keydown only — steal
      // the combo from the shell and let the find bar's own input take focus.
      if (e.type === 'keydown' && matchesKeybinding(e, useTerminalStore.getState().keybindings.terminalSearch)) {
        e.preventDefault()
        setSearchOpen(true)
        return false
      }

      // Clear the pane (default Ctrl+Shift+X). Handled here rather than letting it
      // reach the shell: the point is to wipe what Termpolis is holding, and a stray
      // control byte in an agent's prompt is exactly what nobody asked for.
      if (e.type === 'keydown' && matchesKeybinding(e, useTerminalStore.getState().keybindings.clearTerminal)) {
        e.preventDefault()
        clearTerminalRef.current()
        return false
      }

      // Voice activation runs first and (in tap-or-hold mode) handles keyup too, so
      // it must sit ahead of the keydown-only guard below. Inert until enabled.
      const vs = useTerminalStore.getState().voiceSettings
      if (vs?.enabled) {
        const mode = vs.pushToTalkMode
        // ── Activation combo (default Ctrl+Shift+L) keydown ───────────────────
        if (e.type === 'keydown' && matchesKeybinding(e, vs.pushToTalkKey)) {
          e.preventDefault()
          if (mode === 'toggle') {
            // Pure toggle: tap to start, tap again to stop (no hold-to-talk).
            // Starting is Groq-gated; stopping never needs the check.
            if (voiceListeningRef.current) voiceStopRef.current()
            else voiceStartGatedRef.current()
          } else if (mode === 'tapSpace') {
            // Tap the combo to START; the send key ends it (handled below). No
            // keyup latch — releasing the combo keys must NOT stop dictation here.
            if (!voiceListeningRef.current) voiceStartGatedRef.current()
          } else {
            // tapOrHold (default; also where legacy 'hold' lands): a TAP toggles
            // hands-free, a HOLD is push-to-talk. keydown begins a press (or stops
            // an already-live session); the keyup below decides tap vs hold.
            const action = tapOrHoldKeydownAction({
              listening: voiceListeningRef.current,
              pressActive: pttPressActiveRef.current,
              repeat: e.repeat,
            })
            if (action === 'start') {
              pttPressActiveRef.current = true
              pttPressStartRef.current = performance.now()
              voiceStartGatedRef.current()
            } else if (action === 'stop') {
              pttPressActiveRef.current = false
              voiceStopRef.current()
            }
          }
          return false
        }
        // ── tapOrHold release: a long press (HOLD) sends; a quick press (TAP)
        //    leaves dictation listening hands-free. Modifiers may already be up,
        //    so match on the combo's main key only.
        if (mode !== 'toggle' && mode !== 'tapSpace' && e.type === 'keyup' && pttPressActiveRef.current
            && e.key.toLowerCase() === pushToTalkMainKey(vs.pushToTalkKey)) {
          e.preventDefault()
          const heldMs = performance.now() - pttPressStartRef.current
          pttPressActiveRef.current = false
          if (tapOrHoldKeyupAction({ pressActive: true, heldMs }) === 'stop') voiceStopRef.current()
          return false
        }
        // ── tapSpace: while listening, the send key (default Space, rebindable)
        //    ends dictation and is swallowed so it never reaches the shell/agent.
        if (mode === 'tapSpace' && e.type === 'keydown' && voiceListeningRef.current
            && matchesKeybinding(e, vs.sendKey || 'Space')) {
          e.preventDefault()
          voiceStopRef.current()
          return false
        }
      }

      if (e.type !== 'keydown') return true
      const kb = useTerminalStore.getState().keybindings

      // Keyboard copy mode intercepts first. While active it swallows EVERY key
      // (nothing leaks to the shell); Ctrl+Shift+Space enters it when idle.
      const selAction = selectionKeyAction(e, selectionModeRef.current)
      if (selectionModeRef.current) {
        e.preventDefault()
        applySelectionAction(selAction)
        return false
      }
      if (selAction?.kind === 'enter') {
        e.preventDefault()
        enterSelectionMode()
        return false
      }

      // When our handler returns false, xterm.js bails out of _keyDown WITHOUT
      // calling preventDefault — so the browser routes the keystroke to xterm's
      // hidden textarea, which then fires xterm's `input` listener and sends a
      // second copy to the PTY. For Shift+Enter that meant the PTY saw
      // "\\\r" + "\r" — line continuation immediately cancelled by a bare \r.
      // Calling preventDefault here BEFORE returning false is what stops the
      // textarea from seeing the keystroke at all. Same fix applies to every
      // shortcut below that returns false.

      // Shift+Enter → newline-without-submit. Two flavors:
      //   AI agents (Claude/Codex/Gemini) read Esc+Enter (\x1b\r) as the
      //     multi-line sequence — sends a literal LF inside the input box
      //     without firing the submit keybind.
      //   Plain shells (bash/zsh/fish on git-bash, mintty, etc.) treat
      //     backslash-Enter as line continuation, prompting `> ` for more.
      if (e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && e.key === 'Enter') {
        e.preventDefault()
        const seq = agent.agentDetectedRef.current ? '\x1b\r' : '\\\r'
        window.termpolis.writeToTerminal(terminalId, seq)
        return false
      }

      // Copy as code block (HTML + markdown plain-text)
      if (matchesKeybinding(e, kb.copyAsCodeBlock)) {
        e.preventDefault()
        if (term.getSelection()) window.termpolis.clipboardWriteRich(formatAsCodeBlockFromTerm(term), formatAsCodeBlockHtmlFromTerm(term)).catch(() => {})
        return false
      }
      // Copy for Teams/Slack — rich message format (emojis, tight line breaks, NOT a code box)
      if (matchesKeybinding(e, kb.copyForMessage)) {
        e.preventDefault()
        if (term.getSelection()) window.termpolis.clipboardWriteRich(formatAsMessagePlainTextFromTerm(term), formatAsMessageHtmlFromTerm(term)).catch(() => {})
        return false
      }
      // Copy (explicit force-copy form)
      if (matchesKeybinding(e, kb.copy)) {
        e.preventDefault()
        const selection = term.getSelection()
        if (selection) window.termpolis.clipboardWriteText(selection).catch(() => {})
        return false
      }
      // Paste (explicit form). Every paste goes through xterm's own paste(), never straight to
      // the PTY: paste() turns line breaks into \r and wraps the text in bracketed-paste markers
      // whenever the program asked for them (agent TUIs always do, and so do bash and zsh). The
      // raw text used to go to the PTY instead. ConPTY hands a long write to the program in ~1 KB
      // reads, and with no markers Claude Code took those reads for separate pastes, collapsed
      // all but the last into "[Pasted text #N]" placeholders and showed only the tail as typed
      // text. Bash ran each pasted line as it arrived, and PowerShell read the \n of every \r\n
      // as an extra key, leaving stray ">>" continuation prompts.
      if (matchesKeybinding(e, kb.paste)) {
        e.preventDefault()
        window.termpolis.clipboardReadText().then(res => {
          const text = res?.success ? res.data : ''
          if (text) term.paste(text)
        }).catch(() => {})
        return false
      }
      // App-level shortcuts must be caught HERE when a terminal is focused —
      // otherwise xterm turns Ctrl+<digit>/Ctrl+Alt+<key> into stray control
      // bytes (Ctrl+3 → ESC, Ctrl+4 → FS) sent to the shell. We preventDefault +
      // return false so xterm emits nothing; App's window handler skips events
      // we've already defaultPrevented. The launch needs App's deps, so signal
      // it via a window event; a macro just types into this focused terminal.
      // Alt+1..9 switches terminals. Left to xterm it became ESC+digit for the shell and the event stopped at the
      // terminal, so App's window handler never switched from inside a terminal, the one place it is pressed.
      const switchTo = matchTerminalSwitch(e)
      if (switchTo !== null) {
        e.preventDefault()
        const st = useTerminalStore.getState()
        const target = visibleTerminalAt(st.terminals, switchTo)
        if (target) st.setActiveTerminal(target.id)
        return false
      }
      const launchSlot = matchLaunchAgentSlot(e, kb)
      if (launchSlot !== null) {
        e.preventDefault()
        window.dispatchEvent(new CustomEvent('termpolis:launch-agent-slot', { detail: launchSlot }))
        return false
      }
      const macro = matchCustomKeybinding(e, useTerminalStore.getState().customKeybindings)
      if (macro) {
        e.preventDefault()
        window.termpolis.writeToTerminal(terminalId, macro.text + (macro.runOnSend ? '\r' : ''))
        return false
      }

      // Smart copy (no Shift): if there's a selection, copy + clear; else fall through.
      // The modifier is Cmd on macOS, Ctrl elsewhere — and on mac this MUST use the meta key alone,
      // because Ctrl+C there is SIGINT. Catching Ctrl+C here (as `ctrlKey || metaKey` used to) meant a
      // mac user with any leftover selection could not interrupt a running process. primaryModifier
      // encodes that: Ctrl+C falls through to the shell, Cmd+C copies.
      if (primaryModifier(e) && !e.shiftKey && !e.altKey && (e.key === 'C' || e.key === 'c')) {
        const selection = term.getSelection()
        if (selection) {
          e.preventDefault()
          window.termpolis.clipboardWriteText(selection).catch(() => {})
          term.clearSelection()
          return false
        }
        return true
      }
      // Paste (no Shift). Same modifier rule — on mac this is Cmd+V; Ctrl+V falls through to the
      // shell (readline quoted-insert), which is what a mac user expects. Through term.paste(),
      // like every paste — see the explicit form above.
      if (primaryModifier(e) && !e.shiftKey && !e.altKey && (e.key === 'V' || e.key === 'v')) {
        e.preventDefault()
        window.termpolis.clipboardReadText().then(res => {
          const text = res?.success ? res.data : ''
          if (text) term.paste(text)
        }).catch(() => {})
        return false
      }
      // The one point a keydown is handed to xterm as typing: only here does a key earn the echo nudge's credit.
      nudge.keyDown(e)
      return true // let terminal handle all other keys
    })

    const echo = echoTraceAttach(terminalId, term, { throttle: () => throttledWrite.pending(), held: () => pendingWriteRef.current.length })
    term.onData((data) => {
      // A focus-out report xterm sent because it is REPLAYING an old `?1004h` (see writeHistory):
      // not the user's input, and not news to the app. Dropped before it is forwarded or recorded.
      if (historyParses.count > 0 && data === FOCUS_OUT) return
      nudge.data(data)
      // AUTORELAY: a key sends a fresh-session countdown back to waiting (1.64.3), and the relay never quits Claude while
      // the user types.
      if (isUserKey(data)) noteRelayKey(terminalId)
      // Pass data to PTY
      echo.write(data)
      throttledWrite.typed(data) // a key is going in: the write scheduler serves this terminal first
      touchWebglPane(terminalId) // the pane typed into counts as used most recently when contexts are handed out

      // Record input if recording
      recording.appendRecordingEntry('input', data)

      // Track the current command line so we can record it to history on Enter and
      // dismiss the command-fix banner when the user starts a new command.
      const submitLine = () => {
        // Output still waiting for its pass goes into the window and through the detectors NOW: under the command that
        // PRODUCED it (lastCommandRef is replaced below, and a fix suggestion is looked up for that command), and before the
        // reset below drops it with the rest. That is what happened when every chunk was processed on arrival; otherwise the
        // output would be looked at under the NEW command and land in the window after the reset.
        paneEffectsRef.current?.flush()
        const cmd = inputBufferRef.current.trim()
        if (cmd) {
          window.termpolis.appendHistory(terminalId, terminalName, cmd)
          lastCommandRef.current = cmd
          const launch = claudeLaunchIn(cmd)
          if (launch !== undefined) claudeLaunchRef.current = launch
        }
        inputBufferRef.current = ''
        pastedDraftRef.current = false
        outputBufferRef.current = ''
        diffDetectedRef.current = false
        setDiffDetected(false)
      }
      if (data === '\r') {
        submitLine()
      } else if (data === '\u007f') {
        inputBufferRef.current = inputBufferRef.current.slice(0, -1)
      } else if (data.startsWith('\x1b[200~')) {
        // A paste into a program that asked for bracketed paste (an agent's TUI): even with a line
        // break inside, it stays on the agent's input line, unsent, until an Enter.
        pastedDraftRef.current = true
      } else if (!data.startsWith('\x1b')) {
        // A paste into a program that never asked for bracketed paste (PowerShell, cmd) arrives
        // here as ONE chunk whose \r are Enters: the shell runs each line as it lands. So each
        // \r submits the line before it, and only the text after the last one is still a draft.
        const lines = data.split('\r')
        for (let i = 0; i < lines.length - 1; i++) {
          inputBufferRef.current += lines[i]
          submitLine()
        }
        inputBufferRef.current += lines[lines.length - 1]
        // Dismiss fix banner when user starts typing a new command
        if (fixSuggestionRef.current) setFixSuggestion(null)
      }
    })

    // The backlog lives in a chunk list; localStorage 'termpolis.outputChunks' = '0' brings back the 1.54.4 string buffer.
    const chunkedOutput = switchEnabled(SWITCH_OUTPUT_CHUNKS)
    // With the switch off the whole 1.54.4 output path is back: the string buffer, the flush that loses a refused chunk,
    // the 1,000,000 char hold and its overflow rule. Otherwise the output goes through the renderer's write scheduler
    // (the focused terminal first, a bound on what xterm holds); localStorage 'termpolis.writeScheduler' = '0' gives
    // this pane its own output throttle again (paneOutput.ts).
    const throttledWrite = createPaneOutput({
      id: terminalId,
      // Live output only: the echo nudge looks at each chunk just before xterm gets it.
      term: {
        // Rest args: xterm gets exactly the arguments it got before (the throttle path passes no callback).
        write: (...args: [data: string, cb?: () => void]) => {
          nudge.beforeWrite(args[0])
          term.write(...args)
        },
      },
      tap: echo.tap,
      chunked: chunkedOutput,
      isVisible: () => isVisibleRef.current,
      isActive: () => useTerminalStore.getState().activeTerminalId === terminalId,
    })
    paneOutputRef.current = throttledWrite
    // Until this mount's replay lands, live output goes straight into xterm's own (ordered)
    // write queue rather than through the throttle: if the replay then has to be laid in behind
    // it (landReplay), nothing can still be sitting in the throttle to land after the replay.
    const toXterm = (data: string): void => {
      if (replayPending) term.write(data)
      else throttledWrite(data)
    }

    // Freeze writes into xterm while a selection/drag is active. Agent output
    // that scrolls or trims the buffer mid-selection is what drops the selection
    // (SelectionModel.handleTrim clears it when lines fall off the top; a
    // viewport scroll during a flush remaps the drag endpoint). We keep every
    // string-based side effect below live — only the term.write is deferred,
    // then flushed on release / when the selection clears. A hard cap stops
    // runaway buffering if output floods while a selection just sits there.
    // 256 KB = four throttle ticks, so the first key after a selection is not echoed behind sixteen
    // (selectionHold.ts); the 1.54.4 cap of 1,000,000 returns with the output-chunks switch.
    const PENDING_WRITE_CAP = chunkedOutput ? HOLD_CAP_CHARS : HOLD_CAP_LEGACY_CHARS
    // Long enough to cover a wheel report's round trip through the pty and the
    // app's repaint, short enough that the selection is protected again as soon
    // as the user stops scrolling. Each notch re-stamps it, so a continuous
    // scroll stays live.
    const USER_SCROLL_WINDOW_MS = 250
    const isSelectionActive = (): boolean => selectingRef.current || term.hasSelection()
    const isUserScroll = (): boolean => Date.now() - lastUserScrollRef.current < USER_SCROLL_WINDOW_MS
    const flushPendingWrite = (): void => {
      const buffered = pendingWriteRef.current.takeAll()
      if (buffered) toXterm(buffered)
    }
    const writeOutput = (data: string): void => {
      if (isSelectionActive() && !isUserScroll()) {
        // Safety valve: never balloon memory or appear frozen forever — if a lot
        // of output arrives while a selection sits active, resume live writes
        // (holdOutput lets go of what it holds, in order, once it would pass the cap).
        const through = (chunkedOutput ? holdOutput : holdOutputLegacy)(pendingWriteRef.current, data, PENDING_WRITE_CAP)
        if (through) toXterm(through)
        return
      }
      flushPendingWrite()
      toXterm(data)
    }
    // xterm's onSelectionChange is the authoritative, synchronous "the selection model changed"
    // signal: it fires the instant a selection exists, for ANY gesture (drag, double-click word,
    // select-all, the drag-scroll timer), decoupled from the rAF-throttled visual redraw. Bank the
    // snapshot HERE, not only at document mouseup — that lone mouseup sample can miss (the selection
    // is committed on xterm's own schedule, and a repaint can empty getSelection() before the user
    // right-clicks), which is the "selection vanishes and every Copy is greyed out" report. Only the
    // user retires a banked snapshot (a left-press, handled in the capture phase); output repaint
    // never does, so an empty change here must not drop it.
    // And flush the moment the selection is gone (a plain click clears it, or the user copies then
    // clicks away) — hasSelection() going false is the signal.
    let lastSelSnapAt = 0
    const selectionChangeDisposable = term.onSelectionChange(() => {
      if (term.hasSelection()) {
        const now = Date.now()
        if (now - lastSelSnapAt >= SELECTION_SNAP_THROTTLE_MS) {
          lastSelSnapAt = now
          const snap = buildCopySnapshot(term)
          if (snap) lastGoodSnapRef.current = { snap, t: now }
        }
      } else if (!isSelectionActive()) {
        flushPendingWrite()
      }
    })
    const handleDocumentMouseUp = (): void => {
      selectingRef.current = false
      // The drag just ended. This is the LAST instant we know xterm's buffer still matches what
      // the user highlighted — output was frozen for the whole drag and is about to resume. If
      // the selection survives to the right-click, `live` wins and this is never read; if a
      // repaint eats it first, this is the only thing standing between the user and a Copy that
      // silently does nothing.
      // Only ever UPGRADE the remembered snapshot — never downgrade a good one to null.
      // hasSelection() can be true while getSelection() transiently returns '' (a repaint mid-
      // drag shifted the selected cells out from under the model's range), which makes
      // buildCopySnapshot() null. Writing that here would clobber the good snapshot onSelectionChange
      // already banked, and right-click Copy would be greyed again — the exact bug v1.30.1 tried to
      // fix but this unguarded re-bank kept reintroducing. Guard it the same way onSelectionChange
      // does; only a LEFT press (capture phase) may retire the snapshot.
      if (term.hasSelection()) {
        const snap = buildCopySnapshot(term)
        if (snap) lastGoodSnapRef.current = { snap, t: Date.now() }
      }
      if (!isSelectionActive()) flushPendingWrite()
    }
    document.addEventListener('mouseup', handleDocumentMouseUp)

    // Parse the prompt for cwd and git branch.
    //
    // Throttled to one parse per 500ms, but on BOTH edges. Leading-edge only, it dropped the
    // prompt after every Enter under ConPTY: submitLine empties the buffer, main's coalescer
    // sends Enter's echo ("\r\n") alone because the pty was idle, the bracketed-paste toggles
    // and then the prompt follow ~30ms later, and the parse that ran on the bare echo had
    // already spent the window. An idle shell prints nothing more, so the prompt was never
    // parsed and the git mark never followed a `cd`. The trailing run reads the buffer as it
    // is THEN, so it sees the prompt that arrived after the request.
    //
    // Skipped while an AI agent owns the terminal: agent TUI output and injected context are
    // full of path/branch-shaped text that is NOT a live shell prompt, and parsing it corrupts
    // the status bar cwd/branch and the store cwd the Git Panel follows. Checked when the parse
    // runs, so an agent banner that lands while a trailing run is pending still stops it.
    const parsePromptNow = (): void => {
      if (disposed || agent.agentDetectedRef.current) return
      const text = stripEscapes(outputBufferRef.current)
      const promptInfo = parsePromptFromOutput(text, shellType)
      // A `~` is this machine's home only when the shell's own prompt drew it. The generic
      // pattern also matches an ssh or WSL prompt running inside this terminal, whose `~` is
      // the other machine's home: expanded here it would point the mark at an unrelated local
      // folder, and verbatim it is no path at all. The local shell has not moved (it is the one
      // running ssh), so nothing is reported, and the status bar falls back to the directory
      // OSC 7 or the pid probe last put in the store.
      const foreignTilde = !promptInfo.fromDialect && !!promptInfo.cwd?.startsWith('~')
      // A prompt reports the shell's OWN dialect: Git Bash says /c/Users/dev, and any
      // shell whose prompt abbreviates home says ~/repo. Neither is a path git can
      // open — and git:change-counts answers null for an unusable path exactly as it
      // does for "not a repo", so the mark would blank with nothing to show why.
      // Normalize before anything stores it.
      // Keeps the shell's own text when no native form exists (an MSYS /usr/bin, a WSL
      // /home/dev): it fails git cleanly, so the mark blanks — whereas dropping the
      // report would strand the mark on the directory the shell has already left.
      // The homedir matters most here: a Git Bash prompt abbreviates to `~/repos/x`, and
      // without an expansion target the tilde reached the store verbatim, so git could not
      // chdir to it and the dot reported "not a repository" inside a real repo.
      const promptCwd = promptInfo.cwd && !foreignTilde
        ? (normalizeShellPath(promptInfo.cwd, { homedir: hostHomedir() }) ?? promptInfo.cwd)
        : null
      tracePromptParse({ at: Date.now(), terminalId, tail: text.slice(-PROMPT_TRACE_TAIL), cwd: promptInfo.cwd, fromDialect: promptInfo.fromDialect, reported: promptCwd })
      if (foreignTilde) {
        setParsedCwd(null)
      } else if (promptCwd) {
        setParsedCwd(promptCwd)
        // Write live cwd back to the store so Git Panel and other components can use it — but ONLY
        // when it actually changed. updateTerminal replaces the whole terminals array (a new
        // reference), which re-renders every store subscriber; a plain shell re-emits the same
        // prompt ~twice a second, so an unconditional write was a full re-render for no change.
        // (setParsedCwd above already no-ops on an unchanged string — the store write did not.)
        const store = useTerminalStore.getState()
        if (!samePath(store.terminals.find(t => t.id === terminalId)?.cwd, promptCwd)) {
          store.updateTerminal(terminalId, { cwd: promptCwd })
        }
      }
      if (promptInfo.gitBranch !== undefined) setParsedBranch(promptInfo.gitBranch)
    }
    const promptParse = createTrailingThrottle(parsePromptNow, 500)

    outputHandler = (id, data, end) => {
      if (id !== terminalId) return
      echo.received(data.length)
      // Output that beat this mount's replay reply: note where it ends in the stream, so
      // landReplay can tell whether the replay already holds it.
      if (replayPending) {
        earlyLive.push({ data, end })
        earlyLiveChars += data.length
        if (earlyLiveChars > EARLY_LIVE_CAP) {
          replayPending = false // overtaken: landReplay now ignores the reply
          earlyLive.length = 0
        }
      }
      writeOutput(data)

      // Record output if recording
      recording.appendRecordingEntry('output', data)

      // Everything the output drives besides xterm (window, diff, prompt, agent, compaction, session, error patterns)
      // runs once per pass over what arrived since the last one (paneSideEffects.ts), or per chunk with the kill switch.
      if (paneEffects) paneEffects.push(data)
      else runEffects(data, 1)
    }

    const runEffects = (data: string, messages: number): void => {
      // Buffer recent output (keep last 4KB to avoid memory bloat)
      outputBufferRef.current += data
      if (outputBufferRef.current.length > 4096) {
        outputBufferRef.current = outputBufferRef.current.slice(-4096)
      }

      // Detect diff output (using compiled pattern)
      const hasDiff = DIFF_PATTERN.test(outputBufferRef.current)
      if (hasDiff !== diffDetectedRef.current) {
        diffDetectedRef.current = hasDiff
        if (!disposed) setDiffDetected(hasDiff)
      }

      // Strip ANSI for processing: the window, as ever (the conversation parser reads it).
      const stripped = stripEscapes(outputBufferRef.current)
      // A pass can be longer than the window (up to 64 KB: paneSideEffects.ts), and a pass is one big chunk. What looks for a
      // MARKER (an agent's banner, the compaction notice) reads all of it, as it read every chunk of it when each was handled on
      // arrival; the window alone would have scrolled a marker in the first part of a long pass out of sight before anything looked.
      // A pass no longer than the window is inside it, and with the pass switch off every chunk is its own pass.
      const scanned = paneEffects && data.length > 4096 ? stripEscapes(data) : stripped

      // Parse prompt for cwd and git branch — at most once per 500ms, and never skipping
      // the last prompt of a burst (see parsePromptNow).
      promptParse.request()

      // Agent detection + cost tracking + conversation parsing
      agent.processAgentDetection(stripped, data.length, terminalId, terminalName, messages, scanned)

      // Re-prime memory after the agent compacts its conversation (settles, then
      // re-injects recalled context). Stable callback; internally gated + debounced.
      onCompactionOutput(scanned)

      // Learn from this solo session: on a task pause / close, reflect the transcript
      // delta into the brain. Stable callback; internally gated + debounced.
      onSessionOutput(stripped)

      // Watch for OSC 633 exit code marker (if shell integration is enabled). A pass can hold several: any failure counts.
      const oscFailed = data.includes('\x1b]633;E;') && Array.from(data.matchAll(/\x1b\]633;E;(\d+)\x07/g)).some((m) => parseInt(m[1], 10) !== 0)
      if (oscFailed) {
        if (lastCommandRef.current) {
          const cmd = lastCommandRef.current
          const output = outputBufferRef.current
          getSuggestion(cmd, output).then(suggestion => {
            if (disposed) return
            if (suggestion) setFixSuggestion(suggestion)
          }).catch(() => {})
        }
      }

      // Pattern-matching fallback: detect common error patterns in output
      // (using compiled combined pattern)
      if (lastCommandRef.current && !fixSuggestionRef.current) {
        if (ERROR_PATTERN.test(data)) {
          const cmd = lastCommandRef.current
          const output = outputBufferRef.current
          getSuggestion(cmd, output).then(suggestion => {
            if (disposed) return
            if (suggestion) setFixSuggestion(suggestion)
          }).catch(() => {})
        }
      }
    }
    const paneEffects: PaneEffects | null = switchEnabled(SWITCH_PANE_EFFECTS)
      ? createPaneEffects({ run: runEffects, isVisible: () => isVisibleRef.current })
      : null
    paneEffectsRef.current = paneEffects
    const untrackEffects = paneEffects ? trackPaneEffects(terminalId, paneEffects) : null

    // 1.54.5: the fit happens in stream order (the output ahead of it is parsed at the size it was
    // drawn for), only while the pane is visible (a pane mounted hidden is fitted once, so its pty gets
    // its real size), never to a 0 px container's grid, and the pty is told even if fit() throws. The body below is the 1.54.4 fit, kept for the kill switch.
    const fitter = ordered
      ? createPaneFitter({
          isDisposed: () => disposed,
          isHeld: () => sizeHold.active || parkedRef.current || fitHeldForTest,
          isVisible: () => isVisibleRef.current,
          isSelectionActive,
          onFit: () => echo.resize(),
          flushHold: flushPendingWrite,
          throttle: throttledWrite,
          term,
          addon: fitAddon,
          send: (cols, rows) => window.termpolis.resizeTerminal(terminalId, cols, rows),
          floor: switchEnabled(SWITCH_FIT_FLOOR),
          tellFirst: switchEnabled(SWITCH_RESIZE_TELL_FIRST),
        })
      : null
    fitterRef.current = fitter
    let resizeTimer: ReturnType<typeof setTimeout> | null = null
    const doFit = (): void => {
      if (parkedRef.current) return // fitted once when shown again (the visibility effect)
      if (fitHeldForTest) return // OF41-NR2 probe
      if (fitter) { fitter.request(); return }
      if (disposed) return
      // A replay still being parsed at the pty's size refits when it is done (landReplay).
      if (sizeHold.active) return
      // fit() reflows the buffer, and xterm doesn't remap an active selection
      // across a resize — it'd be lost. Defer the reflow until the selection is
      // released so resizing the split/window mid-drag can't drop it.
      if (isSelectionActive()) {
        resizeTimer = setTimeout(doFit, 150)
        return
      }
      echo.resize()
      fitAddon.fit()
      window.termpolis.resizeTerminal(terminalId, term.cols, term.rows)
    }
    const ro = new ResizeObserver(() => {
      if (resizeTimer) clearTimeout(resizeTimer)
      resizeTimer = setTimeout(doFit, 100)
    })
    ro.observe(containerRef.current)

    // --- Replay the retained window ---
    //
    // A pane is rebuilt on every mount — a Settings round-trip, a tabs/split toggle, a split, a
    // terminal added or closed in split view — and main's 32 KB window is all it is rebuilt from.
    // Three things keep the rebuilt pane true to the terminal the user was looking at (issue #35):
    //
    //  1. The preamble. The modes an agent sets ONCE at startup — alt screen, mouse tracking,
    //     bracketed paste — are long gone from a busy session's window, and without them the
    //     pane sat on the wrong buffer with the wheel routed to an empty scrollback: the agent's
    //     response looked cut off and nothing scrolled to the rest of it. Main tracks the modes
    //     of the evicted output (terminalOutputBuffer.ts). They go through the parser handlers
    //     above like live output, so appWantedMouseRef and the encoding come back on their own.
    //  2. The pty's size. The bytes were drawn for it; parsed at any other width they wrap
    //     differently, and below ConPTY build 21376 (Windows 10) xterm never reflows them back,
    //     so every replayed line wider than xterm's default 80 columns stayed broken in two.
    //  3. Output that raced the reply. A chunk main sent before serving the request is in the
    //     reply AND arrives live — first, ahead of the older replay. Main tags every chunk with
    //     where it ends in the stream: what the reply covers is dropped, and the replay is laid
    //     in behind a reset so the early writes cannot stand in front of it.
    let sizeHoldTimer: ReturnType<typeof setTimeout> | undefined
    const releaseSizeHold = (): void => {
      if (!sizeHold.active) return
      sizeHold.active = false
      clearTimeout(sizeHoldTimer)
      doFit()
    }
    const landReplay = (reply: ReplayReply | undefined): void => {
      // Every exit below releases the mount's hold on fits (releaseSizeHold is a no-op once released).
      if (!replayPending) { releaseSizeHold(); return }
      replayPending = false
      const early = earlyLive.splice(0)
      if (disposed || !reply) { releaseSizeHold(); return }
      const skip = typeof reply.skip === 'number' && reply.skip > 0 ? reply.skip : 0
      let replay = (reply.preamble ?? '') + (reply.output ?? '').slice(skip)
      if (!replay) { releaseSizeHold(); return } // nothing to replay: whatever arrived early already stands, in order
      if (early.length > 0) {
        const covered = reply.nextOffset
        const uncovered = early.filter((c) => c.end === undefined || covered === undefined || c.end > covered)
        // The early chunks are already in xterm's queue — or frozen behind a selection — AHEAD
        // of this older replay. RIS, parsed in order, wipes what they drew; the replay redraws
        // the window; and whatever it does not cover goes back on top, once, in order.
        pendingWriteRef.current.clear()
        // A chunk that straddles nextOffset (the direct typing line cuts the stream elsewhere than main does) adds only
        // its part past it.
        const tail = (c: { data: string; end?: number }): string => {
          if (c.end === undefined || covered === undefined) return c.data
          const start = c.end - c.data.length
          return start < covered ? c.data.slice(covered - start) : c.data
        }
        replay = '\x1bc' + replay + uncovered.map(tail).join('')
      }
      // A resize that throws must not cost the replay: drawn at the wrong width beats a blank
      // pane, so carry on at the current size, without a hold.
      const atPtySize = isCellCount(reply.cols) && isCellCount(reply.rows)
        && (reply.cols !== term.cols || reply.rows !== term.rows)
        && tryResize(term, reply.cols, reply.rows)
      if (atPtySize) {
        // Hold every fit until xterm has parsed the replay at that size, then fit to the pane
        // (which tells the pty, if the pane is a different size). The timer only bounds a parse
        // that never reports back.
        sizeHold.active = true
        clearTimeout(sizeHoldTimer) // the mount's own bound must not cut this parse short
        sizeHoldTimer = setTimeout(releaseSizeHold, REPLAY_PARSE_GRACE_MS)
        writeHistory(term, historyParses, replay, releaseSizeHold)
        return
      }
      writeHistory(term, historyParses, replay)
      releaseSizeHold() // the fit waits for the replay's parse (resizeInStreamOrder), so it runs in stream order
    }
    // The mount's hold is bounded too, in case the reply never comes.
    if (sizeHold.active) sizeHoldTimer = setTimeout(releaseSizeHold, REPLAY_PARSE_GRACE_MS)
    replayRequest
      .then((res) => landReplay(res?.success ? res.data : undefined))
      .catch(() => landReplay(undefined)) // the terminal may have been killed before the replay

    return () => {
      disposed = true
      unsub()
      paneEffects?.cancel() // a pass still waiting for its window has nothing left to act on
      untrackEffects?.()
      paneEffectsRef.current = null
      echo.detach()
      throttledWrite.detach() // the write scheduler stops handing output to this pane's xterm
      if (paneOutputRef.current === throttledWrite) paneOutputRef.current = null
      promptParse.cancel()
      selectionChangeDisposable.dispose()
      document.removeEventListener('mouseup', handleDocumentMouseUp)
      if (resizeTimer) clearTimeout(resizeTimer)
      fitter?.cancel() // a resize waiting for output, or a retry behind a selection, must not reach a pty that is going away
      // A hold that outlives its mount would freeze the next one's fits; the next mount
      // publishes its own hold through the ref, and this one now reads as released.
      clearTimeout(sizeHoldTimer)
      sizeHold.active = false
      ro.disconnect()
      // Synchronously, unlike term.dispose() below: this is bookkeeping, not the xterm
      // instance, and leaving a dead pane in the budget would hold a slot that a live
      // terminal needs for TERMINAL_DISPOSE_DELAY_MS.
      releaseWebglPane?.()
      stopWatchingWebgl?.()
      if (leaseOnShowRef.current === leaseOnShow) leaseOnShowRef.current = null
      hiddenSelectionHold?.dispose()
      if (hiddenSelectionHoldRef.current === hiddenSelectionHold) hiddenSelectionHoldRef.current = null
      // Everything above is synchronous, so `disposed` is already true and every pending
      // callback in this effect is a no-op — but the Terminal itself has to outlive the
      // cleanup by TERMINAL_DISPOSE_DELAY_MS (see the constant) so xterm's own uncancelled
      // open() timer still finds a live renderer.
      setTimeout(() => {
        // A remount inside the delay hands the instance to a live pane, and two cleanups can
        // race for one instance; only the mount that still owns it may destroy it.
        if (liveTerminals.get(terminalId)?.term === term) liveTerminals.delete(terminalId)
        if (terminalOwners.get(term) !== mountToken) return
        terminalOwners.delete(term)
        // xterm's WebGL addon can throw during teardown: when a terminal is created
        // and disposed in quick succession its renderer is briefly undefined, so the
        // addon's dispose() reads `_isDisposed` off it and throws. This happens
        // deterministically under React StrictMode's dev double-mount, and
        // intermittently in production on a close/context-loss race (Sentry issue #16:
        // "Cannot read properties of undefined (reading '_isDisposed')"). The terminal
        // is going away regardless, so contain the throw instead of letting it escape
        // into a bare timer callback, where nothing above it can catch it at all.
        try { term.dispose() } catch { /* addon teardown race — nothing to recover */ }
      }, TERMINAL_DISPOSE_DELAY_MS)
    }
  }, [terminalId])

  // Dynamically update theme, font, and fontSize
  useEffect(() => {
    if (!termRef.current) return
    termRef.current.options.fontSize = fontSize
    termRef.current.options.fontFamily = fontFamily
    termRef.current.options.theme = getTheme(theme)
    // A replay still being parsed at the pty's size refits once it has (landReplay).
    if (replaySizeHoldRef.current?.active) return
    if (parkedRef.current) return // fitted when shown again
    if (fitHeldForTest) return // OF41-NR2 probe
    if (fitterRef.current) { fitterRef.current.request(); return }
    fitRef.current?.fit()
    window.termpolis.resizeTerminal(terminalId, termRef.current.cols, termRef.current.rows)
  }, [fontSize, theme, fontFamily])

  useEffect(() => {
    if (isVisible && fitRef.current && termRef.current) {
      setTimeout(() => {
        if (!fitRef.current || !termRef.current) return
        if (typeof window === 'undefined' || !window.termpolis?.resizeTerminal) return
        if (replaySizeHoldRef.current?.active) return // the replay refits once it has parsed
        if (parkedRef.current) return
        if (fitHeldForTest) return // OF41-NR2 probe
        if (fitterRef.current) { fitterRef.current.request(); return }
        fitRef.current.fit()
        window.termpolis.resizeTerminal(terminalId, termRef.current.cols, termRef.current.rows)
      }, 0)
    }
  }, [isVisible, terminalId])

  // Shown in a new place (a keep-alive slot took the pane: back from Settings, or another view): the move reset xterm's
  // scroll element to the top without xterm knowing, so it is put back where the buffer is before the next wheel turn.
  // Once per placement, when the pane is on screen; the mount's own placement needs nothing.
  const syncedPlacementRef = useRef(placement)
  useEffect(() => {
    if (!isVisible || syncedPlacementRef.current === placement) return
    syncedPlacementRef.current = placement
    const term = termRef.current
    if (term) resyncViewportScroll(term)
  }, [placement, isVisible])

  // Declared after the mount effect on purpose: registration has to exist before the
  // first visibility report, and React runs effects in declaration order.
  // A pane takes its lease when first shown (leaseOnShowRef), then reports.
  useEffect(() => {
    if (isVisible) leaseOnShowRef.current?.()
    setWebglPaneVisible(terminalId, isVisible)
  }, [isVisible, terminalId])

  // Shown: the side effects of the output that arrived while the pane was in the background run now (they run once a second
  // there, not per chunk), so what the user looks at, the prompt, the agent, the diff badge, is current.
  useEffect(() => {
    if (isVisible) paneEffectsRef.current?.flush()
  }, [isVisible, terminalId])

  // Shown: the selection repaint held while the pane was hidden is drawn now; hidden: the next ones are held.
  useEffect(() => {
    hiddenSelectionHoldRef.current?.setHidden(!isVisible)
  }, [isVisible, terminalId])

  // Put the cursor on the active terminal's command line so it's ready for input
  // the instant you switch to it (Alt+1..9) or launch an agent (Ctrl+1..4 →
  // addTerminal marks the new terminal active) — no manual click. Without this,
  // switching swaps the visible pane but keystrokes have nowhere to land until
  // the user clicks into xterm. Gate on isVisible so an off-screen grid pane or a
  // hidden tab never grabs the caret, and skip when an editable field (command
  // palette, settings input, modal) owns focus so we never yank it mid-type.
  const isActiveTerminal = useTerminalStore(s => s.activeTerminalId === terminalId)
  // Bumps on every switch (Alt+<n>, click, Ctrl+Tab) and every explicit
  // focusActiveTerminal() — e.g. right after voice dictation stops. Watching it
  // here re-runs this effect so the caret returns to the input line even when the
  // active terminal didn't change (re-selecting the same one, or voice ending).
  const focusNonce = useTerminalStore(s => s.focusNonce)
  // The active terminal on screen holds a GPU context before every other pane (the open map aside): one past the
  // budget's cap gets one from the pane used longest ago, which goes to the DOM renderer in the same task.
  useEffect(() => {
    if (isActiveTerminal && isVisible) setWebglFocus(terminalId)
  }, [isActiveTerminal, isVisible, terminalId])
  useEffect(() => {
    if (!isActiveTerminal || !isVisible) return
    const term = termRef.current
    if (!term) return
    // Don't yank the caret out of a NON-terminal editable field (command palette,
    // settings input, a modal). xterm captures input via a hidden <textarea>
    // inside .xterm, so a focused *terminal* is exempt — switching terminals
    // (Alt+1..9) must be able to move focus from the old terminal to this one.
    const active = document.activeElement as HTMLElement | null
    if (isEditableTarget(active) && !active?.closest('.xterm')) return
    try { term.focus() } catch { /* terminal disposed before the effect ran */ }
  }, [isActiveTerminal, isVisible, terminalId, focusNonce, placement])

  // The first prompt of a Claude session in this pane (main sends it from the memory hook's call):
  // offer a better-fitting model while switching still costs little. Only an offer. A compaction no longer starts the
  // relay from here: that hook is not installed on a profile connected before v1.55 (T4 run 6), so main reads the
  // compaction from the transcript and sends it as relay:context with compacted: true.
  useEffect(() => {
    if (badgeProvider !== 'claude') return
    return window.termpolis.onAgentFirstPrompt?.((p) => {
      if (p.terminalId !== terminalId) return
      // Right after a compaction the cache is cold, so a switch costs nothing extra: turn 0.
      setReroute(rerouteOffer(p.prompt, runningClaudeModel({ liveModel, routed, agentCommand }), p.afterCompact ? 0 : 1, routerTuning()))
    })
  }, [terminalId, badgeProvider, liveModel, routed, agentCommand, authoritativeProvider])

  // AUTORELAY (1.63.6): main read RELAY_CONTEXT_TOKENS of context at a clean turn end in this pane's Claude session. Main
  // sends it once per session, so a closed offer does not come back, and a fresh session reaching it again is new.
  // compacted: main read a compaction in the transcript, made after it was told of it (no context figure on the badge).
  // The message-count depth offer (headroom/depthOffer.ts) starts nothing here.
  useEffect(() => {
    if (badgeProvider !== 'claude') return
    return window.termpolis.onRelayContext?.((p) => {
      if (p.terminalId !== terminalId) return
      offerRelayRef.current(p.compacted ? undefined : p.context)
    })
  }, [terminalId, badgeProvider, agentCommand, authoritativeProvider])

  // The line the relay starts the fresh session from, or undefined when Claude here can't be quit for one. Termpolis
  // launched it, or the user typed `claude` here: either way the relay quits nothing until Claude has printed the
  // handoff's id, and types nothing until the OS says the shell is alone again (lib/relay.ts).
  function relayLaunch(): string | null | undefined {
    if (authoritativeProvider === 'claude') return agentCommand
    return claudeLaunchRef.current ?? undefined
  }

  // The relay's view of this pane (lib/autoRelay.ts): its IO, the relaunch lock a model pick uses, and the model, flags
  // and account Claude runs on here. A Claude started by hand runs on the default profile, so no account is named.
  const relayDeps = () => {
    const info = useTerminalStore.getState().terminals.find((t) => t.id === terminalId)
    return {
      terminalId,
      accountId: authoritativeProvider === 'claude' ? info?.agentAccountId : undefined,
      family: familyOf(shellType),
      api: window.termpolis,
      io: { ...terminalRelaunchIo(terminalId), now: Date.now, write: (d: string) => window.termpolis.writeToTerminal(terminalId, d) },
      hold: <T,>(fn: (write: (data: string) => void) => Promise<T>) => holdTerminal({
        terminalId,
        // PHONE1645: the phone and MCP clients are told a fresh session is starting, not a model change.
        kind: 'relay',
        begin: () => useTerminalStore.getState().beginRelaunch(terminalId, 'model'),
        end: () => useTerminalStore.getState().endRelaunch(terminalId),
        main: modelHoldBridge(),
        write: (id: string, data: string, key?: string) => (key === undefined ? window.termpolis.writeToTerminal(id, data) : window.termpolis.writeToTerminal(id, data, undefined, key)),
      }, fn),
      model: runningClaudeModel({ liveModel, routed, agentCommand }),
      catalog: modelCatalog,
      launchCommand: relayLaunch(),
      draft: unsubmittedLine,
      // 1.64.3: a closed terminal ends a relay still waiting for a clean point.
      alive: () => useTerminalStore.getState().terminals.some((t) => t.id === terminalId),
    }
  }

  // One relay run: the countdown and clean-point wait when it was offered, straight on for Retry. A run that was
  // cancelled (Not now, a key, or no clean point in time) closes the offer: main does not send this session's again.
  const runRelay = (countdown: boolean, resume: RelayResume | null): void => {
    const d = relayDeps()
    const wasRouted = !!routed
    // The fresh session runs: on the relay's own done, or on a late answer to a question that had failed it.
    const started = (): void => {
      setReroute(null)
      if (d.model) setLiveModel(d.model)
      if (wasRouted) useTerminalStore.getState().updateTerminal?.(terminalId, { routed: undefined })
    }
    void startAutoRelay({ ...d, countdown, resume, lateDone: started }).then((out) => {
      if (out === 'cancelled') setRelayOffer(null)
      if (out === 'done') started()
    })
  }

  // Claude only, never in a swarm or conductor pane, and only where the line Claude was started with can be typed again.
  function offerRelay(context: number | undefined): void {
    const info = useTerminalStore.getState().terminals.find((t) => t.id === terminalId)
    if (relayLaunch() === undefined || info?.isConductor || info?.isSwarm || relayRunning(terminalId)) return
    setRelayOffer({ context })
    if (autoRelayOn()) runRelay(true, null)
  }
  offerRelayRef.current = offerRelay

  const relayGoBack = (resume: RelayResume): void => {
    const d = relayDeps()
    void startGoBack({ terminalId, api: d.api, io: d.io, hold: d.hold, model: d.model, catalog: d.catalog, launchCommand: d.launchCommand, draft: d.draft }, resume)
  }

  const closeRelayBadge = (): void => {
    clearRelayView(terminalId)
    setRelayOffer(null)
  }

  return (
    <div
      data-terminal-id={terminalId}
      className="absolute inset-0 flex flex-col"
      style={paneRootStyle(isVisible, skipHiddenRender)}
    >
      {/* No padding here on purpose: the 4px inset lives on `.xterm` itself
          (index.css). FitAddon sizes the grid from getComputedStyle(parent).width,
          which under `box-sizing: border-box` reports the parent's BORDER box —
          padding on this element would be counted as usable space, so the rows
          overflowed to the right and painted over the scrollbar. */}
      <SwitchOverlay terminalId={terminalId} />
      <LimitCard terminalId={terminalId} />
      <SwarmRestartPaneCard terminalId={terminalId} />
      <LaunchStallCard terminalId={terminalId} />
      {relaunching === 'model' && anyAccount && (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/40 pointer-events-none" data-testid="relaunch-overlay">
          <span className="text-xs text-[#e0e0e0] bg-[#2d2d2d] border border-[#3c3c3c] rounded px-3 py-1.5">
            Changing model…
          </span>
        </div>
      )}
      <div
        ref={containerRef}
        className="flex-1 relative min-h-0 overflow-hidden"
        onMouseDownCapture={handleMouseDownCapture}
        onMouseUp={handleTerminalMouseUp}
        onContextMenu={handleContextMenu}
        onDragOver={(e) => { e.preventDefault(); e.stopPropagation() }}
        onDrop={(e) => {
          e.preventDefault()
          e.stopPropagation()
          // Paste file paths into terminal, quoted and space-separated. A file with no path on
          // disk (dragged out of a web page) has nothing to paste.
          const paths = Array.from(e.dataTransfer.files)
            .map(f => window.termpolis.getPathForFile(f))
            .filter(Boolean)
          if (paths.length > 0) {
            window.termpolis.writeToTerminal(terminalId, paths.map(p => `"${p}"`).join(' '))
          }
        }}
      >
        <PinnedOutput pins={pinnedItems} onUnpin={handleUnpin} />
        {searchOpen && (
          <div className="absolute top-1.5 right-2 z-40">
            <TerminalSearch
              onSearch={handleSearchIncremental}
              onNext={handleSearchNext}
              onPrevious={handleSearchPrev}
              onClose={handleSearchClose}
              resultIndex={searchResults.index}
              resultCount={searchResults.count}
            />
          </div>
        )}
        {selectionMode && (
          <div
            data-testid="selection-mode-badge"
            className="absolute top-1.5 left-2 z-30 flex items-center gap-1.5 text-[10px] font-medium text-[#1e1e1e] bg-[#22D3EE] rounded px-2 py-1 pointer-events-none shadow"
          >
            <i className="fa-solid fa-i-cursor text-[9px]"></i>
            SELECT — arrows move · Shift+arrows extend · Ctrl=word · a=all · Enter/y=copy · Esc=exit
          </div>
        )}
        {clickAnchorSet && !selectionMode && (
          <div
            data-testid="click-anchor-badge"
            className="absolute top-1.5 left-2 z-30 flex items-center gap-1.5 text-[10px] font-medium text-[#1e1e1e] bg-[#e2c08d] rounded px-2 py-1 pointer-events-none shadow"
          >
            <i className="fa-solid fa-anchor text-[9px]"></i>
            ANCHOR SET — scroll freely, then Alt+Shift+Click the end to select + copy · any click cancels
          </div>
        )}
        {voice.listening && (
          <button
            type="button"
            data-testid="voice-listening-badge"
            onClick={(e) => { e.stopPropagation(); voice.stop() }}
            title="Click to stop dictation"
            className="absolute top-1.5 left-2 z-30 flex items-center gap-2 text-[10px] font-medium text-white bg-[#c0392b] hover:bg-[#e74c3c] rounded px-2 py-1 shadow cursor-pointer"
          >
            <i className="fa-solid fa-microphone text-[9px] animate-pulse"></i>
            Listening…
            {/* Live mic level — lets the user SEE the mic is actually picking them
                up; the tick marks where audio becomes reliably transcribable. */}
            <span
              data-testid="voice-level-meter"
              className="relative inline-block h-1.5 w-20 rounded-full bg-[#ffffff2e] overflow-hidden align-middle"
              title="Live mic level — keep your voice above the tick"
            >
              <span
                data-testid="voice-level-fill"
                className="absolute left-0 top-0 h-full rounded-full transition-[width] duration-75"
                style={{
                  width: `${Math.round(voice.level * 100)}%`,
                  backgroundColor: voice.level >= computeDisplayLevel(RELIABLE_SPEECH_RMS) ? '#7ee787' : '#f0b86e',
                }}
              />
              <span className="absolute top-0 h-full w-px bg-white/70" style={{ left: `${computeDisplayLevel(RELIABLE_SPEECH_RMS) * 100}%` }} />
            </span>
            <span className="opacity-80 font-normal">— click to stop</span>
          </button>
        )}
        {voice.confirm && (
          <div
            data-testid="voice-confirm-bar"
            className="absolute bottom-2 left-2 right-2 z-40 flex items-center gap-2 text-xs bg-[#2d2d2d] border border-[#3c5f8a] rounded px-3 py-2 shadow-lg"
          >
            <i className="fa-solid fa-microphone-lines text-[#82aaff]"></i>
            <code className="flex-1 truncate text-[#e0e0e0]">{voice.confirm.text}</code>
            <span className="text-[10px] text-[#999]">dictated command — review before running</span>
            <button onClick={() => voice.confirmRun(true)} className="px-2 py-0.5 rounded bg-[#0e639c] hover:bg-[#1177bb] text-white">Run</button>
            <button onClick={() => voice.confirmRun(false)} className="px-2 py-0.5 rounded bg-[#3c3c3c] hover:bg-[#4a4a4a] text-[#e0e0e0]">Insert</button>
            <button onClick={voice.cancelConfirm} aria-label="Dismiss" className="px-1.5 py-0.5 rounded text-[#999] hover:text-white">✕</button>
          </div>
        )}
        {voice.status === 'error' && voice.errorMsg && (
          <div
            data-testid="voice-error-bar"
            className="absolute bottom-2 left-2 right-2 z-40 flex items-center gap-2 text-xs bg-[#3a2222] border border-[#a33] rounded px-3 py-2 shadow-lg"
          >
            <i className="fa-solid fa-microphone-slash text-[#ff8a8a]"></i>
            <span className="flex-1 text-[#f0c0c0]">Voice: {voice.errorMsg}</span>
            <button onClick={voice.clearError} aria-label="Dismiss" className="px-1.5 py-0.5 rounded text-[#caa] hover:text-white">✕</button>
          </div>
        )}
        <div className="absolute top-1.5 right-8 z-30 flex items-center gap-1.5">
          {voiceEnabled && voice.notice && (
            <span data-testid="voice-notice" role="status" className="text-[10px] text-[#9ca3af] bg-[#2d2d2d]/90 rounded px-2 py-1">{voice.notice}</span>
          )}
          {voiceEnabled && (
            <button
              type="button"
              data-testid="voice-toggle-btn"
              onClick={(e) => { e.stopPropagation(); void handleVoiceButtonClick() }}
              disabled={voice.status === 'transcribing'}
              aria-pressed={voice.listening}
              title={
                voice.listening
                  ? 'Stop voice dictation'
                  : voice.status === 'transcribing'
                    ? 'Transcribing…'
                    : 'Start voice dictation (or hold the push-to-talk hotkey)'
              }
              className={`flex items-center gap-1.5 text-[10px] font-medium border rounded px-2 py-1 transition-colors disabled:opacity-60 ${
                voice.listening
                  ? 'text-white bg-[#c0392b] hover:bg-[#e74c3c] border-[#e74c3c]'
                  : 'text-[#e0e0e0] bg-[#2d2d2d]/90 hover:bg-[#0e639c] border-[#3c3c3c] hover:border-[#1177bb]'
              }`}
            >
              <i className={`fa-solid ${voice.listening ? 'fa-stop' : voice.status === 'transcribing' ? 'fa-spinner fa-spin' : 'fa-microphone'} text-[9px]`}></i>
              {voice.listening ? 'Stop' : voice.status === 'transcribing' ? 'Transcribing…' : 'Voice'}
            </button>
          )}
          {/* Past AI Sessions / Model / Second Opinion only apply to AI terminals — an
              agent launched here, OR an AI CLI (claude/codex/…) the user started in a
              plain shell (picked up by output detection). `badgeAgent` captures both. */}
          {/* AUTORELAY (1.63.6): the automatic fresh session's status. Outside the model badge, which goes when Claude quits. */}
          <RelayBadge
            view={relayView}
            context={relayOffer?.context}
            offeredOff={!relayView && !!relayOffer && !autoRelayOn()}
            onNotNow={() => cancelAutoRelay(terminalId)}
            onRetry={(resume) => runRelay(false, resume)}
            onGoBack={relayGoBack}
            onDismiss={closeRelayBadge}
          />
          {/* Which account this terminal's agent runs on, once it has more than one. */}
          <AccountChip terminalId={terminalId} />
          {/* Clear is offered on AI terminals because it is the only place it is hard to
              reach: a shell has `clear`, an agent owns the screen and redraws over it.
              The hotkey (default Ctrl+Shift+X) works in every terminal regardless. */}
          {badgeAgent && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); void handleClearTerminal() }}
              className="flex items-center gap-1.5 text-[10px] font-medium text-[#e0e0e0] bg-[#2d2d2d]/90 hover:bg-[#0e639c] border border-[#3c3c3c] hover:border-[#1177bb] rounded px-2 py-1 transition-colors"
              title="Clear this terminal — wipes the screen and all scrollback. The agent keeps its own context; only what is displayed here is discarded."
              data-testid="clear-terminal-btn"
            >
              <i className="fa-solid fa-eraser text-[9px]"></i>
              Clear
            </button>
          )}
          {badgeAgent && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); setPastSessionsOpen(true) }}
              className="flex items-center gap-1.5 text-[10px] font-medium text-[#e0e0e0] bg-[#2d2d2d]/90 hover:bg-[#0e639c] border border-[#3c3c3c] hover:border-[#1177bb] rounded px-2 py-1 transition-colors"
              title="Browse past Claude AI sessions across every project on this machine. Click to resume any session in a new terminal at its original folder."
              data-testid="past-ai-sessions-btn"
            >
              <i className="fa-solid fa-clock-rotate-left text-[9px]"></i>
              Past AI Sessions
            </button>
          )}
          {/* Model picker. Offered for ANY recognized provider — a Codex terminal lists
              Codex's models, a Gemini terminal lists Gemini's. Claude's rows are its four
              self-resolving aliases (always-latest by construction); the other two come
              from the launch-time catalog, which is the only place their versioned ids
              exist. A non-Claude session Termpolis did NOT launch gets no picker: the
              switch is an interrupt-and-relaunch, and we only interrupt a process whose
              identity is authoritative (see modelRelaunch.ts). Claude keeps its `/model`
              hot-swap fallback for that case, which is a single harmless write. */}
          {badgeProvider && (badgeProvider === 'claude' || authoritativeProvider === badgeProvider) && (() => {
            const provider = badgeProvider
            const label = PROVIDER_LABEL[provider]
            if (installedAgents?.[PROVIDER_INSTALL_KEY[provider]] === false) {
              // Recognized agent terminal, but its CLI isn't on PATH — no models to offer;
              // the tooltip explains why (matches the Second Opinion install-gating).
              // A fragment like the ready branch's, so React keeps the same <select> when the CLI turns up.
              return (
                <>
                <select
                  data-testid="model-picker"
                  value=""
                  onClick={(e) => e.stopPropagation()}
                  title={`${label} must be installed to switch models.`}
                  className="text-[10px] font-medium text-[#9ca3af] bg-[#2d2d2d]/90 border border-[#3c3c3c] rounded px-1.5 py-1 outline-hidden"
                  onChange={(e) => e.stopPropagation()}
                >
                  <option value="">Model — needs {label}</option>
                </select>
                </>
              )
            }
            const options = modelOptionsFor(provider, modelCatalog)
            // One pick, from the dropdown or the re-route chip.
            const pick = (alias: string): void => {
              if (alias === REFRESH_MODELS_VALUE) {
                // Discovery found nothing for this provider — Codex has never been run
                // (so it has published no cache), or `agy models` has not run yet (only
                // this refresh runs it) or failed offline. Give the otherwise-dead
                // dropdown one honest action rather than waiting out the 12h TTL. Never
                // becomes liveModel: it is not a model.
                void window.termpolis.refreshModelCatalog?.()
                  ?.then((res) => { if (res?.success && res.data) setModelCatalog(res.data) })
                  ?.catch(() => { /* still nothing to offer — the row stays */ })
                return
              }
              // The "Model…" placeholder is not a choice: leave the picker on what it shows.
              if (!alias) return
              setReroute(null)
              // v1.64.6: a Claude session Termpolis launched switches in the proxy, from its next message, and keeps
              // running: no quit and resume. Main is asked first for every such pick (messageRouter.pickModel: the
              // pick becomes the pane's home there); one it cannot run falls through to the restart below, and has
              // let go of any earlier pick. Only the latest pick's answer counts: an earlier one answering late is
              // dropped, since main already holds what the later one set.
              if (authoritativeProvider === provider && provider === 'claude' && typeof window.termpolis.routerPickModel === 'function') {
                const seq = ++pickSeq.current
                void pickRouteModel(terminalId, alias).then((viaProxy) => {
                  if (seq !== pickSeq.current) return
                  if (!viaProxy) {
                    // Main let go of an earlier proxy pick: the session runs on the model it started with, so
                    // that is what the menu shows, and goes back to, should the restart not happen.
                    const from = proxyPicked.current ? '' : undefined
                    proxyPicked.current = false
                    if (from !== undefined) setLiveModel(from)
                    switchByRestart(alias, from)
                    return
                  }
                  proxyPicked.current = true
                  setLiveModel(alias)
                  if (routed) useTerminalStore.getState().updateTerminal?.(terminalId, { routed: undefined })
                  const target = options.find((o) => o.alias === alias)?.label ?? alias
                  setMemoryNotice?.(`ℹ️ ${label} runs on ${target} from your next message, with no restart. Claude Code's own status line still names the model it started on.`)
                })
                return
              }
              switchByRestart(alias)
            }
            // The quit-and-resume switch (modelRelaunch.ts), or Claude's in-place `/model` for a session Termpolis did not launch.
            const switchByRestart = (alias: string, from?: string): void => {
              // MODELHOME: a model picked by hand is this pane's new home. Routing carries on from it: simple
              // messages still step down to a cheaper model, and nothing goes above it. The home moves only
              // once the terminal runs the picked model (review M-2): a refused, reverted or failed switch
              // leaves the router starting from the model the terminal still runs. The switch claim below is
              // held until a pick's outcome is in, so no other pick can run meanwhile: each outcome belongs
              // to the one switch that ran, and no older one can land on top of a newer pick.
              const homeHere = (): void => { if (provider === 'claude') setRouteHome(terminalId, alias) }
              if (authoritativeProvider === provider) {
                // Claim the terminal first: one call both checks and takes it, so two picks
                // cannot both pass, and a pane remounted mid-switch is refused too.
                if (!beginModelSwitch(terminalId, alias)) return
                const previous = from ?? liveModel
                const back = (): void => setLiveModel(previous)
                setLiveModel(alias)
                const target = options.find((o) => o.alias === alias)?.label ?? alias
                // Under the terminal's relaunch lock: nothing else types into it meanwhile, and a lock an
                // account switch already holds refuses this one before a key is typed.
                void relaunchHeld({
                  terminalId,
                  provider,
                  modelId: alias,
                  catalog: modelCatalog,
                  launchCommand: agentCommand,
                  begin: () => useTerminalStore.getState().beginRelaunch(terminalId, 'model'),
                  end: () => useTerminalStore.getState().endRelaunch(terminalId),
                  main: modelHoldBridge(),
                  write: (id: string, data: string, key?: string) => (key === undefined ? window.termpolis.writeToTerminal(id, data) : window.termpolis.writeToTerminal(id, data, undefined, key)),
                  io: terminalRelaunchIo(terminalId),
                }).then((result) => {
                  if ('refused' in result) {
                    back()
                    setMemoryNotice?.(`⚠️ Termpolis didn't change the model: ${result.refused}.`)
                    return
                  }
                  const { text, reverted } = relaunchNotice(result.outcome, { provider, label, target, agentCommand })
                  // Nothing was started: do not leave the picker claiming a model that is not running.
                  if (reverted) back()
                  else {
                    homeHere()
                    if (routed) useTerminalStore.getState().updateTerminal?.(terminalId, { routed: undefined })
                  }
                  if (text) setMemoryNotice?.(text)
                }).catch(() => {
                  back()
                  setMemoryNotice?.(`⚠️ Switching ${label} to ${target} failed, so nothing more was typed. The terminal is as the failure left it.`)
                }).finally(() => endModelSwitch(terminalId))
              } else if (provider === 'claude') {
                // A /model typed into the session: it takes effect at once, so the home moves with it.
                homeHere()
                setLiveModel(alias)
                const cmd = modelSwitchCommand(alias)
                if (cmd) window.termpolis.writeToTerminal(terminalId, cmd + '\r')
              }
            }
            return (
              <>
              <select
                data-testid="model-picker"
                value={relaunchInFlight ? SWITCHING_VALUE : liveModel}
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => {
                  e.stopPropagation()
                  pick(e.target.value)
                }}
                disabled={relaunchInFlight || !!relaunching}
                title={provider === 'claude'
                  ? `Switch this ${label} agent's model. When Termpolis launched it through its proxy, Opus, Sonnet and Haiku apply from your next message with no restart; otherwise it restarts this terminal's session on the new model and resumes your conversation. Cheaper models save tokens.`
                  : `Switch this ${label} agent's model (restarts this terminal's session on the new model and resumes your conversation, when Termpolis launched it; cheaper models save tokens).`}
                className="text-[10px] font-medium text-[#e0e0e0] bg-[#2d2d2d]/90 hover:bg-[#0e639c] border border-[#3c3c3c] hover:border-[#1177bb] rounded px-1.5 py-1 transition-colors outline-hidden disabled:opacity-60"
              >
                {relaunchInFlight && (
                  <option value={SWITCHING_VALUE}>Restarting on {options.find((o) => o.alias === switchingTo)?.label ?? switchingTo}…</option>
                )}
                <option value="">{options.length === 0 ? 'Model — none found' : 'Model…'}</option>
                {options.length === 0 && <option value={REFRESH_MODELS_VALUE}>Retry discovery</option>}
                {(() => {
                  // agy lists the account's Claude models too: they stay pickable (agy runs them) but
                  // sit in their own group rather than among Gemini's (v1.55.0).
                  const row = (m: typeof options[number]) => (
                    <option key={m.alias} value={m.alias}>{m.label}{m.note ? ` · ${m.note}` : m.savingsPct > 0 ? ` · ${m.savingsPct}% cheaper` : ''}</option>
                  )
                  const viaAgy = provider === 'gemini' ? options.filter((m) => modelFamily(m.alias) === 'claude') : []
                  if (viaAgy.length === 0) return options.map(row)
                  return (
                    <>
                      {options.filter((m) => modelFamily(m.alias) !== 'claude').map(row)}
                      <optgroup label="Claude (via Antigravity)">{viaAgy.map(row)}</optgroup>
                    </>
                  )
                })()}
              </select>
              {provider === 'claude' && reroute && !relaunchInFlight && (
                <span
                  data-testid="model-reroute-chip"
                  className="flex items-center gap-1 text-[10px] font-medium text-[#e0e0e0] bg-[#2d2d2d]/90 border border-[#1177bb] rounded px-1.5 py-0.5 whitespace-nowrap"
                  title="Switching now costs little: the conversation is still short, so the new model reads only a little of it again at full price."
                >
                  {reroute.text}
                  <button
                    type="button"
                    data-testid="model-reroute-accept"
                    className="px-1 rounded bg-[#0e639c] hover:bg-[#1177bb] text-white"
                    onClick={(e) => {
                      e.stopPropagation()
                      const offer = reroute
                      if (offer.direction === 'up' && routed) noteMisroute(routed.rule)
                      pick(offer.model)
                    }}
                  >
                    Switch
                  </button>
                  <button
                    type="button"
                    data-testid="model-reroute-dismiss"
                    aria-label="Keep the current model"
                    className="px-1 rounded hover:bg-[#3c3c3c] text-[#9ca3af]"
                    onClick={(e) => { e.stopPropagation(); setReroute(null) }}
                  >
                    <i className="fa-solid fa-xmark text-[9px]"></i>
                  </button>
                </span>
              )}
              </>
            )
          })()}
          {routed && (!liveModel || liveModel === routed.model) && (
            <span
              data-testid="model-routed-chip"
              title={routedChipTitle(routed)}
              className="text-[10px] font-medium text-[#9ca3af] bg-[#2d2d2d]/90 border border-[#3c3c3c] rounded px-1.5 py-1 whitespace-nowrap"
            >
              {routedChipText(routed)}
            </span>
          )}
          {badgeAgent && (() => {
            // Second Opinion: one <optgroup> per INSTALLED provider, each with a "default"
            // row plus that vendor's discovered models — so a review can be asked of any
            // Codex or Gemini model too, not just Claude's aliases.
            const so = buildSecondOpinionMenu(installedAgents, modelCatalog)
            if (!so.hasAny) return null
            return (
              <select
                data-testid="second-opinion-picker"
                value=""
                disabled={secondOpinionBusy}
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => { e.stopPropagation(); void handleSecondOpinion(e.target.value) }}
                title="Get a second opinion — another installed agent (or a different Claude model) reviews the most recent response in this terminal and pastes concise feedback back here."
                className="text-[10px] font-medium text-[#e0e0e0] bg-[#2d2d2d]/90 hover:bg-[#0e639c] border border-[#3c3c3c] hover:border-[#1177bb] rounded px-1.5 py-1 transition-colors outline-hidden disabled:opacity-60"
              >
                <option value="">{secondOpinionBusy ? 'Reviewing…' : 'Second Opinion…'}</option>
                {so.groups.map((g) => (
                  <optgroup key={g.provider} label={g.label}>
                    {g.options.map((o) => (<option key={o.value} value={o.value}>{o.label}</option>))}
                  </optgroup>
                ))}
              </select>
            )
          })()}
        </div>
        <PastAISessions open={pastSessionsOpen} onClose={() => setPastSessionsOpen(false)} />
        {groqGateOpen && (
          <VoiceGroqGate
            onClose={() => setGroqGateOpen(false)}
            onOpenSettings={() => {
              setGroqGateOpen(false)
              setPendingSettingsTab('voice')
              setShowSettings(true)
            }}
          />
        )}
        {contextMenu.visible && (
          <div
            ref={menuRef}
            data-testid="terminal-context-menu"
            className="fixed z-50 bg-[#2d2d2d] border border-[#454545] rounded shadow-lg py-1 min-w-[200px]"
            style={{
              left: menuPos ? menuPos.left : contextMenu.x,
              top: menuPos ? menuPos.top : contextMenu.y,
              // Hide for the single pre-measure commit so it never flashes at
              // the un-flipped spot, then reveal at the corrected position.
              visibility: menuPos ? 'visible' : 'hidden',
            }}
          >
            {/* Copy is keyboard-driven now: a right-click can't reliably carry the
                xterm selection, so instead of greyed Copy buttons we surface the three
                reserved hotkeys here for discoverability. These rows are informational —
                never clickable, never greyed. */}
            <div className="px-3 pt-1.5 pb-1 text-[10px] font-semibold uppercase tracking-wide text-[#8a8a8a] select-none">
              Copy shortcuts
            </div>
            {RESERVED_COPY_ACTIONS.map(action => (
              <div
                key={action}
                data-testid={`copy-hint-${action}`}
                className="w-full px-3 py-1 text-xs text-[#b0b0b0] flex items-center justify-between gap-6 select-none cursor-default"
              >
                <span>{KEYBINDING_LABELS[action]}</span>
                <span className="text-[#8a8a8a]">{DEFAULT_KEYBINDINGS[action]}</span>
              </div>
            ))}
            <div className="border-t border-[#454545] my-1"></div>
            <button
              className="w-full text-left px-3 py-1.5 text-xs text-[#d4d4d4] hover:bg-[#094771] cursor-pointer"
              onClick={() => {
                window.termpolis.clipboardReadText().then(res => {
                  const text = res?.success ? res.data : ''
                  // Through term.paste(), like every paste — see the Ctrl+Shift+V handler.
                  if (text) termRef.current?.paste(text)
                }).catch(() => {})
                setContextMenu({ visible: false, x: 0, y: 0 })
              }}
            >
              Paste<span className="float-right text-[#999]">Ctrl+Shift+V</span>
            </button>
            <button
              className="w-full text-left px-3 py-1.5 text-xs text-[#d4d4d4] hover:bg-[#094771] cursor-pointer"
              onClick={() => {
                termRef.current?.selectAll()
                setContextMenu({ visible: false, x: 0, y: 0 })
              }}
            >
              Select All
            </button>
            <button
              className="w-full text-left px-3 py-1.5 text-xs text-[#d4d4d4] hover:bg-[#094771] cursor-pointer"
              onClick={() => {
                setContextMenu({ visible: false, x: 0, y: 0 })
                setSearchOpen(true)
              }}
              title="Search this terminal's output, including scrollback, and jump to matches."
            >
              Find...<span className="float-right text-[#999]">Ctrl+Shift+F</span>
            </button>
            <div className="border-t border-[#454545] my-1"></div>
            <button
              className="w-full text-left px-3 py-1.5 text-xs text-[#d4d4d4] hover:bg-[#094771] cursor-pointer"
              onClick={() => handleExport('full')}
            >
              Export Full Scrollback...
            </button>
            <button
              className="w-full text-left px-3 py-1.5 text-xs text-[#d4d4d4] hover:bg-[#094771] cursor-pointer"
              onClick={() => handleExport('visible')}
            >
              Export Visible Output...
            </button>
            <div className="border-t border-[#454545] my-1"></div>
            {!recording.isRecording ? (
              <button
                className="w-full text-left px-3 py-1.5 text-xs text-[#d4d4d4] hover:bg-[#094771] cursor-pointer"
                onClick={handleStartRecording}
              >
                <i className="fa-solid fa-circle text-red-500 text-[8px] mr-1.5"></i>
                Start Recording
              </button>
            ) : (
              <button
                className="w-full text-left px-3 py-1.5 text-xs text-[#d4d4d4] hover:bg-[#094771] cursor-pointer"
                onClick={handleStopRecording}
              >
                <i className="fa-solid fa-stop text-red-500 text-[8px] mr-1.5"></i>
                Stop Recording &amp; Save
              </button>
            )}
            <button
              className={`w-full text-left px-3 py-1.5 text-xs hover:bg-[#094771] cursor-pointer ${copySnapshotRef.current ? 'text-[#d4d4d4]' : 'text-[#999] pointer-events-none'}`}
              onClick={handlePinSelection}
              disabled={!copySnapshotRef.current}
            >
              <i className="fa-solid fa-thumbtack text-[10px] mr-1.5"></i>
              Pin Selection
            </button>
            <button
              className="w-full text-left px-3 py-1.5 text-xs text-[#d4d4d4] hover:bg-[#094771] cursor-pointer"
              onClick={() => {
                setShowDiffViewer(true)
                setContextMenu({ visible: false, x: 0, y: 0 })
              }}
            >
              <i className="fa-solid fa-code-compare text-[10px] mr-1.5"></i>
              View as Diff
            </button>
            {switchableAgent && (
              <button
                className="w-full text-left px-3 py-1.5 text-xs text-[#d4d4d4] hover:bg-[#094771] cursor-pointer"
                data-testid="context-switch-account"
                onClick={() => {
                  setContextMenu({ visible: false, x: 0, y: 0 })
                  useTerminalStore.getState().openAccountSwitch(terminalId)
                }}
              >
                <i className="fa-solid fa-user-group text-[10px] mr-1.5"></i>
                Switch account…<span className="float-right text-[#999]">{useTerminalStore.getState().keybindings.switchAccount}</span>
              </button>
            )}
            {(onSplitRight || onSplitDown) && (
              <>
                {/* No shortcut hint: splitting has no keybinding (Ctrl+Shift+D is the Redundancy
                    panel, Ctrl+Shift+R opens Lumopolis), so a hint here would name the wrong key. */}
                <div className="border-t border-[#454545] my-1"></div>
                {onSplitRight && (
                  <button
                    className="w-full text-left px-3 py-1.5 text-xs text-[#d4d4d4] hover:bg-[#094771] cursor-pointer"
                    onClick={() => {
                      onSplitRight()
                      setContextMenu({ visible: false, x: 0, y: 0 })
                    }}
                  >
                    Split Right
                  </button>
                )}
                {onSplitDown && (
                  <button
                    className="w-full text-left px-3 py-1.5 text-xs text-[#d4d4d4] hover:bg-[#094771] cursor-pointer"
                    onClick={() => {
                      onSplitDown()
                      setContextMenu({ visible: false, x: 0, y: 0 })
                    }}
                  >
                    Split Down
                  </button>
                )}
              </>
            )}
          </div>
        )}
        {fixSuggestion && (
          <CommandFixBanner
            suggestion={fixSuggestion}
            onAccept={() => {
              window.termpolis.writeToTerminal(terminalId, fixSuggestion + '\r')
              setFixSuggestion(null)
            }}
            onDismiss={() => setFixSuggestion(null)}
          />
        )}
        {diffDetected && (
          <button
            className="absolute top-2 right-2 z-40 px-2.5 py-1 text-[11px] bg-[#1e3a5f] hover:bg-[#264f78] text-[#82aaff] rounded border border-[#3c5f8a] cursor-pointer shadow-lg"
            onClick={() => setShowDiffViewer(true)}
          >
            <i className="fa-solid fa-code-compare mr-1"></i>
            View Diff
          </button>
        )}
      </div>
      <TerminalStatusBar
        terminalId={terminalId}
        shellType={shellType}
        cwd={parsedCwd || cwd}
        parsedBranch={parsedBranch}
        agent={badgeAgent}
        isRecording={recording.isRecording}
      />
      {showDiffViewer && (
        <DiffViewer
          rawDiff={outputBufferRef.current}
          onClose={() => setShowDiffViewer(false)}
        />
      )}
    </div>
  )
}

// Memoized: TabView and the split panes re-render on every store write (a live shell rewrites its
// prompt ~twice a second), but a pane's own props — id, name, cwd, theme, all primitives — rarely
// change. Without memo, each of those writes re-ran this ~1,600-line component for EVERY open
// terminal. With it, an unchanged pane skips entirely. (The split path must pass STABLE callback
// props for this to hold — see PaneRenderer.)
export const TerminalPane = React.memo(TerminalPaneInner)
