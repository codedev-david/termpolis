import { create } from 'zustand'
import { v4 as uuid } from 'uuid'
import type { TerminalSession, Workspace, ViewMode, ShellType, PaneNode, AIProfile, PromptTemplate, WorkflowRun, WorkflowRunEvent, WorkflowListItem, StepResult, CustomKeybinding } from '../types'
import { DEFAULT_KEYBINDINGS, isReservedAction, type KeybindingMap } from '../lib/keybindings'
import { DEFAULT_VOICE_SETTINGS, type VoiceSettings } from '../lib/voice/voiceTypes'
import type { ConversationIndex, ConversationTurn } from '../lib/conversationParser'
import type { AgentRatingOverrides } from '../lib/agentCapabilities'
import type { AccountAgent, AccountsView } from '../../../shared/agentAccounts'
import type { LimitBanner, LimitContext } from '../lib/limitWatch'
import type { QueuedSwitch, SwitchRun } from '../lib/accountSwitchRun'
import type { SwarmRestartGroup } from '../lib/swarmRestart'
import type { LaunchAskContext } from '../lib/launchAsk'
import { moveInVisibleOrder, moveInTree, swapInOrder, swapInTree } from '../lib/terminalOrder'

// ---- Pane tree helpers ----

export function buildPaneTree(terminalIds: string[], depth = 0): PaneNode | null {
  if (terminalIds.length === 0) return null
  if (terminalIds.length === 1) return { type: 'terminal', terminalId: terminalIds[0] }
  // Alternate directions for a grid layout: rows first (horizontal), then columns (vertical).
  // Weight the ratio by leaf count so every terminal gets equal area regardless of N.
  const direction = depth % 2 === 0 ? 'horizontal' : 'vertical'
  const mid = Math.ceil(terminalIds.length / 2)
  const left = buildPaneTree(terminalIds.slice(0, mid), depth + 1)
  const right = buildPaneTree(terminalIds.slice(mid), depth + 1)
  if (!left) return right
  if (!right) return left
  const ratio = mid / terminalIds.length
  return { type: 'split', direction, ratio, children: [left, right] }
}

function findAndReplace(node: PaneNode, terminalId: string, replacement: PaneNode): PaneNode | null {
  if (node.type === 'terminal') {
    return node.terminalId === terminalId ? replacement : null
  }
  const leftResult = findAndReplace(node.children[0], terminalId, replacement)
  if (leftResult) return { ...node, children: [leftResult, node.children[1]] }
  const rightResult = findAndReplace(node.children[1], terminalId, replacement)
  if (rightResult) return { ...node, children: [node.children[0], rightResult] }
  return null
}

function removeFromTree(node: PaneNode, terminalId: string): PaneNode | null {
  if (node.type === 'terminal') {
    return node.terminalId === terminalId ? null : node
  }
  const leftResult = removeFromTree(node.children[0], terminalId)
  const rightResult = removeFromTree(node.children[1], terminalId)
  if (!leftResult && !rightResult) return null
  if (!leftResult) return rightResult
  if (!rightResult) return leftResult
  return { ...node, children: [leftResult, rightResult] }
}

// ---- Workflow run retention ----

// A workflow run used to keep EVERYTHING forever: `step:output` concatenated every chunk into
// steps[].output and `run:finished` only flipped a status, so a day of CI-shaped runs left every
// byte of every build log resident for the life of the app. Both axes are bounded now, because
// either one alone still leaks: capping only the text lets finished runs pile up without limit,
// and capping only the run count lets one `tail -f`-shaped step grow unbounded inside a run that
// never finishes.
//
// Head+tail, not a plain tail cut: the head carries the command and the first error, the tail
// carries the failure you actually opened the panel to read. The elision is spelled out IN the
// retained text so the Runner's <pre> (WorkflowRunner.tsx:157, a scrollable box that renders
// output verbatim) can never imply it is showing a complete log.
const STEP_OUTPUT_HEAD = 32 * 1024
const STEP_OUTPUT_TAIL = 32 * 1024
const STEP_OUTPUT_ELISION = '\n…[output truncated by Termpolis — keeping the first 32 KB and the last 32 KB]…\n'
export const MAX_STEP_OUTPUT = STEP_OUTPUT_HEAD + STEP_OUTPUT_TAIL + STEP_OUTPUT_ELISION.length

// Re-truncating an already-elided string keeps the original head and the newest tail, and the old
// marker lands inside the freshly elided middle — so exactly one marker ever survives and the
// retained length stays pinned at MAX_STEP_OUTPUT no matter how many chunks arrive.
function capStepOutput(text: string): string {
  if (text.length <= MAX_STEP_OUTPUT) return text
  return text.slice(0, STEP_OUTPUT_HEAD) + STEP_OUTPUT_ELISION + text.slice(-STEP_OUTPUT_TAIL)
}

// Finished runs are history, not state: the Runner shows the newest run per workflow
// (WorkflowOverlayBody.tsx:79) and the sidebar only asks whether one is still running. Keeping the
// 20 most recent leaves both reads intact. Running runs are never evicted — that would blank a live
// timeline mid-run.
export const MAX_FINISHED_RUNS = 20

// ---- Conversation retention ----

// useAgentDetection calls addConversationTurn for every terminal an agent is detected in — never
// opt-in (useAgentDetection.ts:60) — and nothing ever removed a turn: clearConversations existed
// but had no caller anywhere in the renderer. Hosting long-lived agents is what this app IS, so an
// unbounded transcript is the steady state here, not an edge case.
//
// Two bounds, because each covers what the other cannot: closing a terminal reclaims that whole
// transcript, and the rolling window bounds the terminal that is never closed. The window is safe
// for the only consumer: ConversationSearch already prefers the agent's full on-disk JSONL per
// terminal and falls back to this parse only where that is unavailable (ConversationSearch.tsx:94),
// so this array is a recent-history buffer, not the system of record.
export const MAX_CONVERSATION_TURNS = 200

// Shared by the manual action and the automatic terminal-close path so the two can never drift.
function dropConversationsFor(conversations: ConversationIndex[], terminalId: string): ConversationIndex[] {
  return conversations.filter(c => c.terminalId !== terminalId)
}

export type SwarmAgentStatus = 'starting' | 'thinking' | 'waiting_for_input' | 'working' | 'idle' | 'errored' | 'completed' | 'blocked'

export interface SwarmAgentEntry {
  terminalId: string
  agentName: string
  role: string
  status: SwarmAgentStatus
  /** One-line summary of what the agent is doing */
  summary?: string
}

interface TerminalStore {
  terminals: TerminalSession[]
  workspaces: Workspace[]
  activeTerminalId: string | null
  // Bumped on every terminal switch and on every explicit focus request. Each
  // TerminalPane's focus effect watches this so the active terminal's input line
  // is (re)focused and ready to type — on Alt+<n>/click switches AND after voice
  // dictation stops (even when re-selecting the already-active terminal).
  focusNonce: number
  viewMode: ViewMode
  defaultShell: ShellType
  showSettings: boolean
  // Legacy input-history autocomplete dropdown. The dropdown was removed from the
  // terminal UI in v1.16.3 (it popped "similar past commands" while typing); this
  // flag now defaults off and is no longer surfaced in Settings. Kept only so the
  // dormant useCompletionDropdown hook still type-checks.
  autocompleteEnabled: boolean
  // When false, Termpolis swallows apps' mouse-tracking requests so a click-drag
  // selects text (and right-click Copy works) instead of being captured by the TUI
  // (Claude Code, vim, lazygit…). Set true to let apps use the mouse instead.
  allowAppMouseControl: boolean
  sidebarCollapsed: boolean
  keybindings: KeybindingMap
  customKeybindings: CustomKeybinding[]
  voiceSettings: VoiceSettings
  paneTree: PaneNode | null
  aiProfiles: AIProfile[]
  promptTemplates: PromptTemplate[]
  workflows: WorkflowListItem[]
  activeRuns: Record<string, WorkflowRun>
  conversations: ConversationIndex[]
  swarmActive: boolean
  swarmAgents: SwarmAgentEntry[]
  launchingAgent: string | null
  swarmNotification: { message: string; type: 'success' | 'error' } | null
  // Transient "project memory loaded for X" confirmation, shown briefly when an
  // agent launches with recalled context — so the silent (system-prompt / hook)
  // priming for Claude is actually visible to the user.
  memoryNotice: string | null
  swarmCompletionSummary: { message: string; tasks: Array<{ id: string; title: string; status: string; result?: string }>; projectCwd?: string | null; preSwarmSha?: string | null } | null
  agentRatingOverrides: AgentRatingOverrides
  /** Settings ▸ Accounts as main last answered it (accounts:list): what the account chips, the
   *  switch dialog and the sidebar's Launch on ▸ read. null until it is first read. */
  accountsView: AccountsView | null
  /** Terminals whose account a line typed by hand changed (main's accounts:terminal-account):
   *  Termpolis no longer knows it, and their chip shows "?". */
  accountsByHand: Record<string, true>
  /** The usage-limit chooser, open for the limit that stopped `terminalId`, and the other terminals
   *  the same limit stopped. */
  accountSwitch: { terminalId: string; limit?: LimitContext } | null
  /** The account menu, open for a terminal: its chip's popover (the in-app account UI, §2.1). */
  accountMenu: { terminalId: string } | null
  /** A fresh launch on an account that is out of usage, waiting for the user's word (launchAsk.ts). */
  launchAsk: LaunchAskContext | null
  /** Each terminal's last switch while its pane shows it: the overlay, then a toast or an error card. */
  switchRuns: Record<string, SwitchRun>
  /** Switches waiting for a busy agent to finish its turn (§2.2). */
  queuedSwitches: Record<string, QueuedSwitch>
  /** agy's switch-all sheet, open for the agy account every agy terminal moves to (§2.4). */
  agySwitchSheet: { targetId: string } | null
  /** The Add account wizard (the in-app account UI, §2.5), for this agent. */
  addAccountSheet: { agent: AccountAgent } | null
  /** The usage-limit banners on screen (§8.4), one per stop or per account's group of stops. */
  limitBanners: LimitBanner[]
  /** The swarm restart offers on screen (§9): one per agent and account that ran out, with the
   *  workers it stopped (swarmRestart.ts). */
  swarmRestarts: SwarmRestartGroup[]
  /** Terminals whose agent Termpolis is relaunching, and for what: one at a time per terminal, the
   *  model picker and the account switch alike. Their panes take no keys meanwhile, and the
   *  prompt pollers answer nothing in them. 'sign-in': agy's switch waits for the user to sign in
   *  there, so the pane takes keys, and the pollers still answer nothing. */
  relaunching: Record<string, 'account' | 'model' | 'sign-in'>
  /** The sign-in sheet, open for an account (the in-app account UI, §2.3). `then` runs once it
   *  signed in: a switch that needed the sign-in goes on. */
  /** `then`: what goes on once it signed in; `doneLabel` names it on the sheet's button; `cancelled` runs when the
   *  sheet is closed without signing in (a swarm offer's clock runs again). */
  signInSheet: { accountId: string; then?: () => void; doneLabel?: string; cancelled?: () => void; replaced?: (next: { accountId: string; then?: () => void; cancelled?: () => void }) => void } | null

  addTerminal: (t: TerminalSession) => void
  removeTerminal: (id: string) => void
  updateTerminal: (id: string, patch: Partial<Omit<TerminalSession, 'id'>>) => void
  /** Move a terminal to position `to` in the sidebar list (visible terminals only; clamped). In split
   *  view its pane moves to match: the panes refill in list order and the layout keeps its shape. */
  moveTerminal: (id: string, to: number) => void
  /** Split view: panes `a` and `b` trade places (the layout keeps its shape), and so do their rows. */
  swapPanes: (a: string, b: string) => void
  setActiveTerminal: (id: string | null) => void
  /** Re-focus the active terminal's input line (e.g. right after voice dictation stops). */
  focusActiveTerminal: () => void
  toggleViewMode: () => void
  setShowSettings: (show: boolean) => void
  setDefaultShell: (shell: ShellType) => void
  addWorkspace: (name: string) => void
  renameWorkspace: (id: string, name: string) => void
  updateWorkspace: (id: string) => void
  removeWorkspace: (id: string) => void
  setAutocompleteEnabled: (enabled: boolean) => void
  setAllowAppMouseControl: (enabled: boolean) => void
  setSidebarCollapsed: (collapsed: boolean) => void
  setKeybinding: (action: keyof KeybindingMap, binding: string) => void
  resetKeybindings: () => void
  addCustomKeybinding: (binding: CustomKeybinding) => void
  updateCustomKeybinding: (id: string, patch: Partial<Omit<CustomKeybinding, 'id'>>) => void
  removeCustomKeybinding: (id: string) => void
  setVoiceSettings: (patch: Partial<VoiceSettings>) => void
  setPaneTree: (tree: PaneNode | null) => void
  splitTerminal: (terminalId: string, direction: 'horizontal' | 'vertical', newTerminalId: string) => void
  removePaneTerminal: (terminalId: string) => void
  addAIProfile: (profile: AIProfile) => void
  removeAIProfile: (id: string) => void
  addPromptTemplate: (template: PromptTemplate) => void
  removePromptTemplate: (id: string) => void
  setWorkflows: (workflows: WorkflowListItem[]) => void
  applyRunEvent: (e: WorkflowRunEvent) => void
  addConversationTurn: (terminalId: string, terminalName: string, agentName: string, turn: ConversationTurn) => void
  clearConversations: (terminalId: string) => void
  setSwarmActive: (active: boolean) => void
  setSwarmAgents: (agents: SwarmAgentEntry[]) => void
  updateSwarmAgentStatus: (terminalId: string, status: SwarmAgentStatus, summary?: string) => void
  setLaunchingAgent: (name: string | null) => void
  setSwarmNotification: (notification: { message: string; type: 'success' | 'error' } | null) => void
  setMemoryNotice: (message: string | null) => void
  setSwarmCompletionSummary: (summary: { message: string; tasks: Array<{ id: string; title: string; status: string; result?: string }>; projectCwd?: string | null; preSwarmSha?: string | null } | null) => void
  setAgentRatingOverrides: (overrides: AgentRatingOverrides) => void
  setAccountsView: (view: AccountsView | null) => void
  setAccountByHand: (terminalId: string, byHand: boolean) => void
  /** Switch account…, from the chip, Ctrl+Shift+N, the palette or the context menu: the account menu. */
  openAccountSwitch: (terminalId: string) => void
  closeAccountMenu: () => void
  setLaunchAsk: (ctx: LaunchAskContext | null) => void
  closeAccountSwitch: () => void
  putSwitchRun: (run: SwitchRun) => void
  dropSwitchRun: (terminalId: string) => void
  /** A key typed into a pane while its switch holds it: the overlay says so. */
  noteHeldKey: (terminalId: string) => void
  queueSwitch: (terminalId: string, q: QueuedSwitch) => void
  dropQueuedSwitch: (terminalId: string) => void
  openAgySwitchSheet: (targetId: string) => void
  closeAgySwitchSheet: () => void
  openAddAccount: (agent: AccountAgent) => void
  closeAddAccount: () => void
  /** The chooser, in limit mode, for its first terminal. */
  openLimitChooser: (ctx: LimitContext) => void
  /** A stop on the same account joins the chooser open for it (R22). */
  joinLimitChooser: (terminalId: string) => void
  /** A terminal the chooser moved on from: off its list, and the dialog on the next one; closed
   *  when none is left. */
  leaveLimitChooser: (terminalId: string) => void
  /** Shows a banner, or replaces the one with its id. */
  showLimitBanner: (banner: LimitBanner) => void
  dismissLimitBanner: (id: string) => void
  /** Shows a swarm restart offer, or replaces the one with its id. */
  putSwarmRestart: (group: SwarmRestartGroup) => void
  dropSwarmRestart: (id: string) => void
  /** Takes the terminal's relaunch lock: false when a relaunch already holds it. */
  beginRelaunch: (terminalId: string, kind: 'account' | 'model' | 'sign-in') => boolean
  endRelaunch: (terminalId: string) => void
  /** A sheet open already gives way to this one: its `replaced` is called with the new one (review S-b), nothing else of it. */
  openSignInSheet: (accountId: string, then?: () => void, opts?: { doneLabel?: string; cancelled?: () => void; replaced?: (next: { accountId: string; then?: () => void; cancelled?: () => void }) => void }) => void
  closeSignInSheet: () => void
}

export const useTerminalStore = create<TerminalStore>((set, get) => ({
  terminals: [],
  workspaces: [],
  activeTerminalId: null,
  focusNonce: 0,
  viewMode: 'tabs',
  defaultShell: navigator.platform.startsWith('Win') ? 'powershell' : navigator.platform.startsWith('Mac') ? 'zsh' : 'bash',
  showSettings: false,
  autocompleteEnabled: false, // removed from the UI in v1.16.3; dropdown no longer renders

  allowAppMouseControl: false, // selection-friendly by default (Termpolis is built around copying AI output)
  sidebarCollapsed: false,
  keybindings: { ...DEFAULT_KEYBINDINGS },
  customKeybindings: [],
  voiceSettings: { ...DEFAULT_VOICE_SETTINGS },
  paneTree: null,
  aiProfiles: [],
  promptTemplates: [],
  workflows: [],
  activeRuns: {},
  conversations: [],
  swarmActive: false,
  swarmAgents: [],
  launchingAgent: null,
  swarmNotification: null,
  memoryNotice: null,
  swarmCompletionSummary: null,
  agentRatingOverrides: {},
  accountsView: null,
  accountsByHand: {},
  accountSwitch: null,
  accountMenu: null,
  launchAsk: null,
  switchRuns: {},
  queuedSwitches: {},
  agySwitchSheet: null,
  addAccountSheet: null,
  limitBanners: [],
  swarmRestarts: [],
  relaunching: {},
  signInSheet: null,

  addTerminal: (t) => set(s => {
    const visibleCount = s.terminals.filter(t => !t.hidden).length
    if (visibleCount >= 20 && !t.hidden) {
      console.warn(`[Termpolis] ${visibleCount + 1} terminals open — consider closing unused terminals to reduce memory usage`)
    }
    const newTerminals = [...s.terminals, t]
    let newTree = s.paneTree
    if (s.viewMode === 'split' && !t.hidden) {
      const visibleIds = newTerminals.filter(x => !x.hidden).map(x => x.id)
      newTree = buildPaneTree(visibleIds)
    }
    return {
      terminals: newTerminals,
      activeTerminalId: t.id,
      showSettings: false,
      paneTree: newTree,
      focusNonce: s.focusNonce + 1,
    }
  }),

  removeTerminal: (id) => set(s => {
    const remaining = s.terminals.filter(t => t.id !== id)
    // The bottom row of the list takes over, not a hidden swarm worker behind it.
    const nextActive = s.activeTerminalId === id
      ? ([...remaining].reverse().find(t => !t.hidden)?.id ?? remaining[remaining.length - 1]?.id ?? null)
      : s.activeTerminalId
    // Rebuild from scratch so every remaining pane gets equal area in split view.
    const newTree = s.viewMode === 'split'
      ? buildPaneTree(remaining.filter(t => !t.hidden).map(t => t.id))
      : (s.paneTree ? removeFromTree(s.paneTree, id) : null)
    // Evict here rather than at the call sites: five of them close terminals (App, Sidebar,
    // PaneRenderer, conductorManager, SwarmDashboard) and a transcript outliving its terminal is
    // unreachable by every consumer anyway.
    return {
      terminals: remaining,
      activeTerminalId: nextActive,
      paneTree: newTree,
      focusNonce: s.focusNonce + 1,
      conversations: dropConversationsFor(s.conversations, id),
    }
  }),

  updateTerminal: (id, patch) => set(s => ({
    terminals: s.terminals.map(t => t.id === id ? { ...t, ...patch } : t),
  })),

  moveTerminal: (id, to) => set(s => {
    const terminals = moveInVisibleOrder(s.terminals, id, to)
    if (terminals === s.terminals) return {}
    if (s.viewMode !== 'split') return { terminals }
    return { terminals, paneTree: moveInTree(s.paneTree, terminals.filter(t => !t.hidden).map(t => t.id), id) }
  }),

  swapPanes: (a, b) => set(s => {
    const paneTree = swapInTree(s.paneTree, a, b)
    if (paneTree === s.paneTree) return {}
    return { paneTree, terminals: swapInOrder(s.terminals, a, b) }
  }),

  setActiveTerminal: (id) => set(s => ({ activeTerminalId: id, showSettings: false, focusNonce: s.focusNonce + 1 })),
  focusActiveTerminal: () => set(s => ({ focusNonce: s.focusNonce + 1 })),

  toggleViewMode: () => set(s => {
    const newMode: ViewMode = s.viewMode === 'tabs' ? 'split' : 'tabs'
    // Always rebuild the pane tree on entering split mode so every pane gets equal area.
    const newTree = newMode === 'split'
      ? buildPaneTree(s.terminals.filter(t => !t.hidden).map(t => t.id))
      : s.paneTree
    return { viewMode: newMode, paneTree: newTree }
  }),

  setShowSettings: (show) => set(s => ({
    showSettings: show,
    // Don't clear activeTerminalId — preserve it so closing settings returns to the same terminal
    activeTerminalId: !show && !s.activeTerminalId ? (s.terminals[0]?.id || null) : s.activeTerminalId,
  })),

  setDefaultShell: (shell) => set({ defaultShell: shell }),

  addWorkspace: (name) => set(s => ({
    workspaces: [...s.workspaces, {
      id: uuid(),
      name,
      terminals: s.terminals.map(({ id, ...rest }) => rest),
    }],
  })),

  renameWorkspace: (id, name) => set(s => ({
    workspaces: s.workspaces.map(w => w.id === id ? { ...w, name } : w),
  })),

  updateWorkspace: (id) => set(s => ({
    workspaces: s.workspaces.map(w => w.id === id
      ? { ...w, terminals: s.terminals.map(({ id, ...rest }) => rest) }
      : w
    ),
  })),

  removeWorkspace: (id) => set(s => ({
    workspaces: s.workspaces.filter(w => w.id !== id),
  })),

  setAutocompleteEnabled: (enabled) => set({ autocompleteEnabled: enabled }),

  setAllowAppMouseControl: (enabled) => set({ allowAppMouseControl: enabled }),

  setSidebarCollapsed: (collapsed) => set({ sidebarCollapsed: collapsed }),

  setKeybinding: (action, binding) => set(s => (
    // The three copy actions are reserved — always their fixed defaults, never
    // remappable. Silently ignore any attempt to change one.
    isReservedAction(action)
      ? {}
      : { keybindings: { ...s.keybindings, [action]: binding } }
  )),

  resetKeybindings: () => set({ keybindings: { ...DEFAULT_KEYBINDINGS } }),

  addCustomKeybinding: (binding) => set(s => ({
    customKeybindings: [...s.customKeybindings, binding],
  })),

  updateCustomKeybinding: (id, patch) => set(s => ({
    customKeybindings: s.customKeybindings.map(c => c.id === id ? { ...c, ...patch, id } : c),
  })),

  removeCustomKeybinding: (id) => set(s => ({
    customKeybindings: s.customKeybindings.filter(c => c.id !== id),
  })),

  setVoiceSettings: (patch) => set(s => ({ voiceSettings: { ...s.voiceSettings, ...patch } })),

  setPaneTree: (tree) => set({ paneTree: tree }),

  splitTerminal: (terminalId, direction, newTerminalId) => set(s => {
    if (!s.paneTree) return {}
    const replacement: PaneNode = {
      type: 'split',
      direction,
      ratio: 0.5,
      children: [
        { type: 'terminal', terminalId },
        { type: 'terminal', terminalId: newTerminalId },
      ],
    }
    const newTree = findAndReplace(s.paneTree, terminalId, replacement)
    // The pane split can be gone: its terminal closed while the new shell started. The new terminal
    // still needs a pane, or it is active, numbered and on Ctrl+Tab with nowhere to show or type.
    const visible = s.terminals.filter(t => !t.hidden).map(t => t.id)
    return {
      paneTree: newTree || (visible.includes(newTerminalId) ? buildPaneTree(visible) : s.paneTree),
      activeTerminalId: newTerminalId,
    }
  }),

  removePaneTerminal: (terminalId) => set(s => {
    if (!s.paneTree) return {}
    const newTree = removeFromTree(s.paneTree, terminalId)
    return { paneTree: newTree }
  }),

  addAIProfile: (profile) => set(s => ({
    aiProfiles: [...s.aiProfiles, profile],
  })),

  removeAIProfile: (id) => set(s => ({
    aiProfiles: s.aiProfiles.filter(p => p.id !== id),
  })),

  addPromptTemplate: (template) => set(s => ({
    promptTemplates: [...s.promptTemplates, template],
  })),

  removePromptTemplate: (id) => set(s => ({
    promptTemplates: s.promptTemplates.filter(t => t.id !== id),
  })),

  setWorkflows: (workflows) => set({ workflows }),

  applyRunEvent: (e) => set(st => {
    const runs = { ...st.activeRuns }
    if (e.type === 'run:started') runs[e.runId] = { runId: e.runId, workflowId: e.workflowId, status: 'running', steps: [], startedAt: e.at }
    const run = runs[e.runId]
    if (!run) return { activeRuns: runs } // event for an unknown/finished run -> ignore
    const upsert = (stepId: string, patch: Partial<StepResult>) => {
      const steps = [...run.steps]
      const i = steps.findIndex(x => x.stepId === stepId)
      if (i >= 0) steps[i] = { ...steps[i], ...patch }
      else steps.push({ stepId, status: 'running', output: '', ...patch })
      runs[e.runId] = { ...run, steps }
    }
    if (e.type === 'step:started') upsert(e.stepId, { status: 'running', startedAt: e.at })
    if (e.type === 'step:status') upsert(e.stepId, { status: e.status })
    if (e.type === 'step:output') upsert(e.stepId, { output: capStepOutput((run.steps.find(x => x.stepId === e.stepId)?.output ?? '') + e.chunk) })
    if (e.type === 'step:finished') upsert(e.result.stepId, { ...e.result, output: capStepOutput(e.result.output) })
    if (e.type === 'run:finished') {
      runs[e.runId] = { ...run, status: e.status, endedAt: e.at }
      const finished = Object.values(runs).filter(r => r.status !== 'running')
      if (finished.length > MAX_FINISHED_RUNS) {
        // Ranked on startedAt, the one timestamp a WorkflowRun always carries: runs finish in the
        // order they start here, so it ranks identically to endedAt without a `??` arm that no
        // event could ever reach.
        finished
          .sort((a, b) => b.startedAt - a.startedAt)
          .slice(MAX_FINISHED_RUNS)
          .forEach(stale => { delete runs[stale.runId] })
      }
    }
    return { activeRuns: runs }
  }),

  addConversationTurn: (terminalId, terminalName, agentName, turn) => set(s => {
    const existing = s.conversations.find(c => c.terminalId === terminalId)
    if (existing) {
      return {
        conversations: s.conversations.map(c =>
          c.terminalId === terminalId
            ? { ...c, turns: [...c.turns, turn].slice(-MAX_CONVERSATION_TURNS) }
            : c
        ),
      }
    }
    return {
      conversations: [...s.conversations, {
        turns: [turn],
        terminalId,
        terminalName,
        agentName,
        startedAt: Date.now(),
      }],
    }
  }),

  clearConversations: (terminalId) => set(s => ({
    conversations: dropConversationsFor(s.conversations, terminalId),
  })),

  setSwarmActive: (active) => set({ swarmActive: active }),

  setSwarmAgents: (agents) => set({ swarmAgents: agents }),

  updateSwarmAgentStatus: (terminalId, status, summary) => set(s => ({
    swarmAgents: s.swarmAgents.map(a =>
      a.terminalId === terminalId ? { ...a, status, ...(summary !== undefined && { summary }) } : a
    ),
  })),

  setLaunchingAgent: (name) => set({ launchingAgent: name }),

  setSwarmNotification: (notification) => set({ swarmNotification: notification }),
  setMemoryNotice: (message) => set({ memoryNotice: message }),

  setSwarmCompletionSummary: (summary) => set({ swarmCompletionSummary: summary }),
  setAgentRatingOverrides: (overrides) => set({ agentRatingOverrides: overrides }),
  setAccountsView: (view) => set({ accountsView: view }),
  setAccountByHand: (terminalId, byHand) => set(s => {
    const next = { ...s.accountsByHand }
    if (byHand) next[terminalId] = true
    else delete next[terminalId]
    return { accountsByHand: next }
  }),
  openAccountSwitch: (terminalId) => set({ accountMenu: { terminalId } }),
  closeAccountMenu: () => set({ accountMenu: null }),
  setLaunchAsk: (ctx) => set({ launchAsk: ctx }),
  closeAccountSwitch: () => set({ accountSwitch: null }),
  putSwitchRun: (run) => set(s => ({ switchRuns: { ...s.switchRuns, [run.terminalId]: run } })),
  dropSwitchRun: (terminalId) => set(s => {
    const next = { ...s.switchRuns }
    delete next[terminalId]
    return { switchRuns: next }
  }),
  noteHeldKey: (terminalId) => set(s => {
    const run = s.switchRuns[terminalId]
    return run ? { switchRuns: { ...s.switchRuns, [terminalId]: { ...run, heldAt: Date.now() } } } : {}
  }),
  queueSwitch: (terminalId, q) => set(s => ({ queuedSwitches: { ...s.queuedSwitches, [terminalId]: q } })),
  dropQueuedSwitch: (terminalId) => set(s => {
    const next = { ...s.queuedSwitches }
    delete next[terminalId]
    return { queuedSwitches: next }
  }),
  openAgySwitchSheet: (targetId) => set({ agySwitchSheet: { targetId } }),
  closeAgySwitchSheet: () => set({ agySwitchSheet: null }),
  openAddAccount: (agent) => set({ addAccountSheet: { agent } }),
  closeAddAccount: () => set({ addAccountSheet: null }),
  openLimitChooser: (ctx) => set({ accountSwitch: { terminalId: ctx.terminals[0], limit: ctx } }),
  joinLimitChooser: (terminalId) => set(s => {
    const open = s.accountSwitch
    if (!open?.limit || open.limit.terminals.includes(terminalId)) return {}
    return { accountSwitch: { ...open, limit: { ...open.limit, terminals: [...open.limit.terminals, terminalId] } } }
  }),
  leaveLimitChooser: (terminalId) => set(s => {
    const open = s.accountSwitch
    if (!open?.limit) return {}
    const terminals = open.limit.terminals.filter((id) => id !== terminalId)
    return { accountSwitch: terminals.length === 0 ? null : { terminalId: terminals[0], limit: { ...open.limit, terminals } } }
  }),
  showLimitBanner: (banner) => set(s => {
    const at = s.limitBanners.findIndex((b) => b.id === banner.id)
    return { limitBanners: at < 0 ? [...s.limitBanners, banner] : s.limitBanners.map((b, i) => (i === at ? banner : b)) }
  }),
  dismissLimitBanner: (id) => set(s => ({ limitBanners: s.limitBanners.filter((b) => b.id !== id) })),
  putSwarmRestart: (group) => set(s => {
    const at = s.swarmRestarts.findIndex((g) => g.id === group.id)
    return { swarmRestarts: at < 0 ? [...s.swarmRestarts, group] : s.swarmRestarts.map((g, i) => (i === at ? group : g)) }
  }),
  dropSwarmRestart: (id) => set(s => ({ swarmRestarts: s.swarmRestarts.filter((g) => g.id !== id) })),
  beginRelaunch: (terminalId, kind) => {
    if (useTerminalStore.getState().relaunching[terminalId]) return false
    set(s => ({ relaunching: { ...s.relaunching, [terminalId]: kind } }))
    return true
  },
  openSignInSheet: (accountId, then, opts) => {
    const before = get().signInSheet
    set({
      signInSheet: { accountId, ...(then ? { then } : {}), ...(opts?.doneLabel ? { doneLabel: opts.doneLabel } : {}), ...(opts?.cancelled ? { cancelled: opts.cancelled } : {}), ...(opts?.replaced ? { replaced: opts.replaced } : {}) },
    })
    const next = get().signInSheet
    if (next) before?.replaced?.(next)
  },
  closeSignInSheet: () => set({ signInSheet: null }),
  endRelaunch: (terminalId) => set(s => {
    const next = { ...s.relaunching }
    delete next[terminalId]
    return { relaunching: next }
  }),
}))
