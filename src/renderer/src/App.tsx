import { useCallback, useEffect, useMemo, useRef, useState, lazy, Suspense } from 'react'
import { Sidebar } from './components/Sidebar/Sidebar'
import { TabView } from './components/TabView/TabView'
import { SplitView } from './components/SplitView/SplitView'
import { TerminalHosts } from './components/TerminalHosts/TerminalHosts'
// monaco-bootstrap (which pulls in the ~8.8 MB monaco-editor) is chained into SettingsPane's lazy
// load instead of being imported eagerly in main.tsx. SettingsPane is the ONLY <Editor> consumer and
// only renders when Settings is open, so monaco no longer blocks first paint — it loads on demand,
// and the bootstrap still runs BEFORE the SettingsPane module (and its Editor) evaluates, preserving
// the "configure before any <Editor> renders" ordering the CSP fix (v1.11.26) needs.
const SettingsPane = lazy(() =>
  import('./lib/monaco-bootstrap')
    .then(() => import('./components/SettingsPane/SettingsPane'))
    .then(m => ({ default: m.SettingsPane })))
const HistorySearchModal = lazy(() => import('./components/HistorySearch/HistorySearchModal').then(m => ({ default: m.HistorySearchModal })))
const PromptTemplates = lazy(() => import('./components/PromptTemplates/PromptTemplates').then(m => ({ default: m.PromptTemplates })))
const ContextPanel = lazy(() => import('./components/ContextPanel/ContextPanel').then(m => ({ default: m.ContextPanel })))
const Memory = lazy(() => import('./components/Memory/Memory').then(m => ({ default: m.Memory })))
// Lumopolis (world view): its own chunk, so the engine and Three.js load only when it opens.
const ActivityFeed = lazy(() => import('./components/ActivityFeed/ActivityFeed').then(m => ({ default: m.ActivityFeed })))
const ContextPinsPanel = lazy(() => import('./components/ContextPins/ContextPinsPanel').then(m => ({ default: m.ContextPinsPanel })))
const RedundancyPanel = lazy(() => import('./components/RedundancyPanel/RedundancyPanel').then(m => ({ default: m.RedundancyPanel })))
const EfficiencyPanel = lazy(() => import('./components/EfficiencyPanel/EfficiencyPanel').then(m => ({ default: m.EfficiencyPanel })))
const CommandPalette = lazy(() => import('./components/CommandPalette/CommandPalette').then(m => ({ default: m.CommandPalette })))
const ConversationSearch = lazy(() => import('./components/ConversationSearch/ConversationSearch').then(m => ({ default: m.ConversationSearch })))
const ChangesPanel = lazy(() => import('./components/ChangesPanel/ChangesPanel').then(m => ({ default: m.ChangesPanel })))
const SwarmDashboard = lazy(() => import('./components/SwarmDashboard/SwarmDashboard').then(m => ({ default: m.SwarmDashboard })))
const SwarmCompleteDialog = lazy(() => import('./components/SwarmDashboard/SwarmCompleteDialog').then(m => ({ default: m.SwarmCompleteDialog })))
const AddTerminalModal = lazy(() => import('./components/Sidebar/AddTerminalModal').then(m => ({ default: m.AddTerminalModal })))
const AppLogModal = lazy(() => import('./components/AppLogModal/AppLogModal').then(m => ({ default: m.AppLogModal })))
import { TitleBar } from './components/TitleBar/TitleBar'
import { useWorldPaneWidth, worldPaneOverlays } from './components/World/worldPane'
import { WorldPaneBoundary } from './components/World/WorldPaneBoundary'
import { loadWorldView } from './components/World/worldChunk'
import { WorldPaneDivider } from './components/World/WorldPaneDivider'
import { OPEN_WORLD_EVENT, useWorldPane } from './components/World/worldOpen'
import { LumopolisNotice } from './components/World/LumopolisNotice'
import { LaunchIntro } from './components/LaunchIntro/LaunchIntro'
import { StatusBar } from './components/StatusBar/StatusBar'
import { UpdateBanner } from './components/UpdateBanner/UpdateBanner'
import { SecretSentBanner } from './components/SecretSentBanner/SecretSentBanner'
import { SensitiveFileReadBanner } from './components/SensitiveFileReadBanner/SensitiveFileReadBanner'
import { ShieldScanFailedBanner } from './components/ShieldScanFailedBanner/ShieldScanFailedBanner'
import { OnboardingModal, hasSeenOnboarding } from './components/Onboarding/OnboardingModal'
import { MemoryTour, hasSeenMemoryTour } from './components/Memory/MemoryTour'
import { ConsentReviewModal, consentNeedsReview } from './components/ConsentReview/ConsentReviewModal'
import { AgentReviewModal, agentReviewNeeded } from './components/AgentIntegration/AgentReviewModal'
import type { AgentIntegrationStatus } from '../../shared/agentIntegration'
import { Welcome } from './components/Welcome/Welcome'
import { useTerminalStore, buildPaneTree } from './store/terminalStore'
import { startRepoResweep } from './hooks/useAutoCodeIndex'
import { useShallow } from 'zustand/react/shallow'
import { stepVisibleTerminal, visibleTerminalAt } from './lib/terminalOrder'
import { matchesKeybinding, matchLaunchAgentSlot, matchCustomKeybinding, matchTerminalSwitch, isEditableTarget, withReservedDefaults } from './lib/keybindings'
import { primaryModifier } from './lib/platform'
import { DEFAULT_AI_PROFILES, agentLaunchConfig, launchAgentProfile, welcomeShellType } from './lib/aiProfiles'

import { sanitizeVoiceSettings } from './lib/voice/voicePipeline'
import { getHomedir } from './lib/homedir'
import { resolveNewTerminalCwd } from './lib/newTerminalCwd'
import { getTerminalDefaults, agentTerminalName } from './lib/terminalDefaults'
import { v4 as uuid } from 'uuid'
import type { ShellInfo } from './types'
import { testDelay, isClaudeCommand, exposesWebglProbe } from './lib/testAgents'
import { webglHeld } from './lib/webglBudget'
import { launchAgents } from './lib/agentLaunch'
import { startBridgeForAgent, stopBridgeForAgent } from './lib/swarmBridgeManager'
import { noteSwarmStop, osNotify, pruneBanners, pruneChooser, pruneStops, showLimit, watchTerminal } from './lib/limitWatch'
import { isStopCarried } from './lib/swarmStopReports'
import { liveRestartDeps, noteConductorClosed, pruneSwarmRestarts } from './lib/swarmRestart'
import { listenRemoteInput } from './lib/autoRelay'
import { detectAgentStatus, limitWords, stopKind } from '../../shared/agentStatusDetector'
import { viewOfReplay } from '../../shared/terminalScreen'
import { replyToScreen, screenKey } from './lib/promptAutoDismiss'
import * as contextPressureLib from './lib/contextPressure'
import * as redundancyLib from './lib/redundancyDetector'
import * as efficiencyLib from './lib/efficiencyAnalyzer'
import { requestSettingsTab } from './lib/settingsNav'
import { watchAccounts } from './lib/accountsState'
import { syncTerminalAnswers } from './lib/terminalAnswerSync'
import { hasManyAccounts, terminalAgent } from './lib/accountSwitchFlow'
import { agentOfCommand, agentOfName, canSwitchAccount } from './lib/accountsView'
import { launchTerminalArgs } from './lib/accountLaunch'
import { SignInSheet } from './components/Accounts/SignInSheet'
import { LaunchAskSheet } from './components/Accounts/LaunchAskSheet'
import { launchAccountAsked } from './lib/launchAsk'
import { AddAccountSheet } from './components/Accounts/AddAccountSheet'
import { AccountMenu } from './components/Accounts/AccountMenu'
import { AgySwitchSheet } from './components/Accounts/AgySwitchSheet'
import { installSwitchQueue, offerSignInAgain } from './lib/accountSwitchRun'
import { LimitBanners } from './components/Accounts/LimitBanners'
import { SwarmRestartOffers } from './components/Accounts/SwarmRestartOffers'
import { splitActivePane, exportActivePane, toggleRecordingActivePane } from './lib/paneCommands'
import { useSwarmCompleteDialog } from './lib/swarmCompleteDialog'
import { isCodeGraphNotice } from './lib/codeGraphNotice'
import { scheduleEmojiPrewarm } from './lib/emojiPrewarm'
import { WorldAsk } from './components/World/WorldAsk'
import { defaultBuildAgent } from './components/World/buildAgent'
import type { BuildItResult } from '../../shared/world/types'

// May the prompt pollers answer the folder-trust dialog in this terminal? Main judges
// the shell's live directory (the store's cwd follows `cd` via shell integration, and
// is only the fallback), so an agent relaunched after `cd ~` is judged by home.
async function mayTrustFolder(terminalId: string): Promise<boolean> {
  const cwd = useTerminalStore.getState().terminals.find((t) => t.id === terminalId)?.cwd ?? ''
  const res = await window.termpolis.agentFolderTrustAllowed(terminalId, cwd)
  return res.success === true && res.data === true
}

// The terminal's buffer as main has it now: the pollers' second look before answering.
async function readScreen(terminalId: string): Promise<string | null> {
  const res = await window.termpolis.readTerminalBuffer(terminalId)
  return res.success && res.data ? res.data.output || '' : null
}

export default function App() {
  // useShallow: App is the ROOT — a bare useTerminalStore() re-ran this whole component (and every
  // non-memoized child: StatusBar, TitleBar, …) on EVERY store write, including the ~twice-a-second
  // cwd churn from each live shell. Select exactly the fields used; actions are stable references and
  // never trigger a render.
  const {
    viewMode, showSettings, terminals, workspaces, activeTerminalId,
    defaultShell, keybindings, customKeybindings, voiceSettings, aiProfiles, promptTemplates, agentRatingOverrides, allowAppMouseControl,
    addTerminal, removeTerminal, setActiveTerminal,
    toggleViewMode, setShowSettings, setSidebarCollapsed,
  } = useTerminalStore(useShallow(s => ({
    viewMode: s.viewMode, showSettings: s.showSettings, terminals: s.terminals, workspaces: s.workspaces, activeTerminalId: s.activeTerminalId,
    defaultShell: s.defaultShell, keybindings: s.keybindings, customKeybindings: s.customKeybindings, voiceSettings: s.voiceSettings,
    aiProfiles: s.aiProfiles, promptTemplates: s.promptTemplates, agentRatingOverrides: s.agentRatingOverrides,
    allowAppMouseControl: s.allowAppMouseControl,
    addTerminal: s.addTerminal, removeTerminal: s.removeTerminal, setActiveTerminal: s.setActiveTerminal,
    toggleViewMode: s.toggleViewMode, setShowSettings: s.setShowSettings, setSidebarCollapsed: s.setSidebarCollapsed,
  })))
  const [historyOpen, setHistoryOpen] = useState(false)
  const [showPrompts, setShowPrompts] = useState(false)
  const [showAddModal, setShowAddModal] = useState(false)
  const [showContextPanel, setShowContextPanel] = useState(false)
  const [showChangesPanel, setShowChangesPanel] = useState(false)
  // Which terminal's repo the Changes rail is showing. Set when a sidebar git dot is
  // clicked, so the rail follows the row you pointed at rather than snapping to the
  // active terminal; null means "follow the active terminal", which is what the
  // keyboard shortcut wants.
  const [changesTerminalId, setChangesTerminalId] = useState<string | null>(null)
  const [showActivityFeed, setShowActivityFeed] = useState(false)
  const [showContextPins, setShowContextPins] = useState(false)
  const [showRedundancyPanel, setShowRedundancyPanel] = useState(false)
  const [showEfficiencyPanel, setShowEfficiencyPanel] = useState(false)
  const [showCommandPalette, setShowCommandPalette] = useState(false)
  const [showConversationSearch, setShowConversationSearch] = useState(false)
  const [showSwarmDashboard, setShowSwarmDashboard] = useState(false)
  const [showMemory, setShowMemory] = useState(false)
  // The Lumopolis pane: shown or not, and the folder last asked for (worldOpen.ts listens for termpolis:openWorld).
  const worldPane = useWorldPane()
  const showWorld = worldPane.show
  // The palette's export asks: each one counts up, so the pane opens its dialog once per ask; a closed pane forgets it.
  const [worldExportRequest, setWorldExportRequest] = useState<{ kind: 'world' | 'document'; seq: number } | undefined>(undefined)
  useEffect(() => { if (!showWorld) setWorldExportRequest(undefined) }, [showWorld])
  const mainRef = useRef<HTMLElement>(null)
  const { width: worldWidth, min: worldMin, max: worldMax, onDrag: onWorldDrag, overlay: worldOverlay } = useWorldPaneWidth(mainRef, showWorld, showSettings)
  // In a row too narrow for both, Settings and the pane take turns: Settings opening hides the pane (worldOverlay.hidden),
  // and an ask for the pane, closed or hidden, closes Settings.
  const worldHidden = showWorld && worldOverlay?.hidden === true
  const worldForward = useRef(() => {})
  worldForward.current = () => {
    if (worldHidden || (!showWorld && worldPaneOverlays((mainRef.current as HTMLElement).clientWidth))) setShowSettings(false)
  }
  useEffect(() => {
    const forward = (): void => worldForward.current()
    window.addEventListener(OPEN_WORLD_EVENT, forward)
    return () => window.removeEventListener(OPEN_WORLD_EVENT, forward)
  }, [])
  const openWorld = (): void => { worldForward.current(); worldPane.open() }
  const toggleWorldPane = worldPane.toggle
  const toggleWorld = useCallback(() => { worldForward.current(); if (!worldHidden) toggleWorldPane() }, [worldHidden, toggleWorldPane])
  // Bumped to open the Memory panel on its This week tab.
  const [memoryWeekRequest, setMemoryWeekRequest] = useState(0)
  const [showMemoryTour, setShowMemoryTour] = useState(false)
  const [showAppLog, setShowAppLog] = useState(false)
  const launchingAgent = useTerminalStore(s => s.launchingAgent)
  const setLaunchingAgent = useTerminalStore(s => s.setLaunchingAgent)
  const swarmNotification = useTerminalStore(s => s.swarmNotification)
  const setSwarmNotification = useTerminalStore(s => s.setSwarmNotification)
  const memoryNotice = useTerminalStore(s => s.memoryNotice)
  const setMemoryNotice = useTerminalStore(s => s.setMemoryNotice)
  // HOLD-B #27 (F9): the code graph banner is put away while the Lumopolis pane is open (the pane shows that world
  // itself): not drawn for the render that brings it, and dropped (below) so it does not come back when the pane closes.
  const codeGraphHidden = showWorld && isCodeGraphNotice(memoryNotice)
  const swarmCompletionSummary = useTerminalStore(s => s.swarmCompletionSummary)
  // Closing the swarm-complete dialog keeps the summary, so the dashboard's Review tab stays.
  const swarmCompleteDialog = useSwarmCompleteDialog(swarmCompletionSummary)
  const [swarmReviewRequest, setSwarmReviewRequest] = useState(0)
  const [showCloseConfirm, setShowCloseConfirm] = useState(false)
  // Whether the tour shows at this launch, read once on the first render. The launch reviews
  // below key off this same read and never a later one: e2e writes the seen flag right after the
  // page loads, and closing the tour writes it too, and neither may bring a review up.
  const [tourAtStart] = useState(() => !hasSeenOnboarding())
  const [showOnboarding, setShowOnboarding] = useState(tourAtStart)
  // Asked again, once, at launch, of someone who saw the tour in an earlier session: the agent
  // integration when there is no answer on record, then telemetry when its answer predates the
  // current consent version. A launch that shows the tour asks neither: its first and last steps
  // answer both, and once it closes a check that is still in flight is ignored.
  const [agentReview, setAgentReview] = useState<AgentIntegrationStatus | null>(null)
  const [consentReview, setConsentReview] = useState(false)
  const reviewsAnswered = useRef(false)
  useEffect(() => {
    if (tourAtStart) return
    void Promise.all([agentReviewNeeded(true), consentNeedsReview()]).then(([agent, consent]) => {
      if (reviewsAnswered.current) return
      setAgentReview(agent)
      setConsentReview(consent)
    })
  }, [tourAtStart])
  const [swarmStartCwd, setSwarmStartCwd] = useState<string | null>(null)
  const [availableShells, setAvailableShells] = useState<ShellInfo[]>([])
  const [restoring, setRestoring] = useState(true)
  const started = useRef(false)
  const loaded = useRef(false)
  // Live ref of available shells for the global keybinding handler — it reads
  // at event time and must not capture the empty initial array in its closure.
  const availableShellsRef = useRef<ShellInfo[]>([])
  useEffect(() => { availableShellsRef.current = availableShells }, [availableShells])

  // Re-index open repos every 15 min so mid-session code edits land in the
  // memory brain (cheap — the code index is content-hash deduped). Reads the
  // open terminals' cwds at each tick; opt-out via Settings → Auto-index.
  useEffect(() => startRepoResweep(() => useTerminalStore.getState().terminals.map(t => t.cwd)), [])

  // Load the emoji fallback font once, in an idle moment after the first mount: the first emoji Blink shapes (the code-graph
  // banner's) loads "Segoe UI Emoji" inside the layout that adds it, a 100 ms main-thread task that landed in the typing window.
  useEffect(() => scheduleEmojiPrewarm(), [])

  // Restore session on mount (guard against StrictMode double-fire)
  useEffect(() => {
    if (started.current) return
    started.current = true
    window.termpolis.loadSession().then(res => {
      if (res.success && res.data) {
        const { terminals: saved, workspaces, defaultShell: ds, viewMode: vm, keybindings: kb, customKeybindings: cz, voiceSettings: vsRaw, aiProfiles: ap, promptTemplates: pt, agentRatingOverrides: aro, allowAppMouseControl: amc } = res.data
        // Migration defaults already applied by sessionStore.loadSession in main process
        // Migrate old 'grid' viewMode to 'split'
        const resolvedVm = (vm as string) === 'grid' ? 'split' as const : vm
        useTerminalStore.setState({
          terminals: saved,
          workspaces,
          defaultShell: ds,
          viewMode: resolvedVm,
          activeTerminalId: saved[0]?.id ?? null,
          // withReservedDefaults forces the reserved copy hotkeys (Ctrl+Shift+C/K/Q)
          // back to their fixed defaults, so a stale persisted combo can't survive upgrade.
          keybindings: withReservedDefaults(kb),
          customKeybindings: cz ?? [],
          voiceSettings: sanitizeVoiceSettings(vsRaw),
          allowAppMouseControl: amc ?? false,
          aiProfiles: ap ?? [],
          promptTemplates: pt ?? [],
          agentRatingOverrides: aro ?? {},
          paneTree: resolvedVm === 'split' ? buildPaneTree(saved.filter(t => !t.hidden).map(t => t.id)) : null,
        })
        // Loose terminals are never restored at launch: `session:load` answers with
        // loadRestoreSession(), whose terminal list is always empty, because saving a
        // group of terminals is a WORKSPACE's job now. So there is nothing to spawn
        // and no agent to re-launch here — activating a workspace is what brings
        // terminals and their agents back (see WorkspaceList).
        setRestoring(false)
      } else {
        setRestoring(false)
      }
      loaded.current = true
    }).catch((err: unknown) => {
      // The launch goes on with no saved session; why goes to the app log.
      console.error('[session] restore failed:', err)
    })

    // Load available shells in parallel with session restore
    window.termpolis.getAvailableShells().then(res => {
      if (res.success && res.data) setAvailableShells(res.data)
    })
  }, [])

  // The WebGL context budget's books, for e2e/webgl-contexts.spec.ts: which members hold a context now. Only under
  // the test flag, and read-only.
  useEffect(() => {
    if (!exposesWebglProbe()) return
    const w = window as unknown as { __termpolis_webgl?: () => { held: string[] } }
    w.__termpolis_webgl = () => ({ held: webglHeld() })
    return () => { delete w.__termpolis_webgl }
  }, [])

  // Expose agent check for close confirmation dialog in main process
  useEffect(() => {
    (window as any).__termpolis_has_agents = () => {
      return terminals.some(t => t.agentCommand)
    }
    // Read-only test inspection hook — used by e2e swarm tests
    ;(window as any).__termpolis_test_state = () => {
      const s = useTerminalStore.getState()
      return {
        terminals: s.terminals,
        swarmActive: s.swarmActive,
        swarmAgents: s.swarmAgents,
        swarmCompletionSummary: s.swarmCompletionSummary,
        swarmNotification: s.swarmNotification,
        // The launch's session restore has answered (it replaces the terminal list, so a terminal added before it is
        // dropped): what e2e helpers wait on before they add one.
        sessionRestored: loaded.current,
      }
    }
    // Bundled observability libs, exposed for e2e tests so they exercise
    // the real renderer build instead of a re-imported source copy.
    ;(window as any).__termpolis_test_libs = {
      contextPressure: contextPressureLib,
      redundancy: redundancyLib,
      efficiency: efficiencyLib,
    }
    // Narrow, named test-only setters. The full store is intentionally NOT
    // exposed so tests can't mutate arbitrary fields and mask regressions
    // against the real code paths. These setters are used by
    // e2e/ui-screens-show-results.spec.ts to seed state that normally comes
    // from the conductor, so the dialog/banner render paths can be asserted
    // without running a full swarm.
    ;(window as any).__setSwarmCompletionSummary = (summary: any) =>
      useTerminalStore.getState().setSwarmCompletionSummary(summary)
    ;(window as any).__setSwarmNotification = (n: any) =>
      useTerminalStore.getState().setSwarmNotification(n)
    // Focus a terminal id — used by e2e/context-pressure.spec.ts to scope the
    // status-bar pressure indicator to a known terminal (narrow setter, not the
    // full store, per the convention above).
    ;(window as any).__setActiveTerminal = (id: string | null) =>
      useTerminalStore.getState().setActiveTerminal(id)
    ;(window as any).__setShowSettings = (show: boolean) =>
      useTerminalStore.getState().setShowSettings(show)
    // Inject a hidden "test terminal" with a chosen cwd and mark it active.
    // Used by e2e/ui-screens-show-results.spec.ts so panels that derive
    // state from the active terminal's cwd (e.g. ContextPinsPanel) can be
    // exercised without spawning a real pty.
    ;(window as any).__openCommandPalette = (show: boolean) =>
      setShowCommandPalette(show)
    ;(window as any).__seedTestTerminalCwd = (cwd: string) => {
      const store = useTerminalStore.getState()
      const id = `__e2e_seed_${Math.random().toString(36).slice(2, 10)}`
      store.addTerminal({
        id,
        name: 'e2e-seed',
        color: '#888',
        shellType: 'bash' as any,
        cwd,
        fontSize: 12,
        theme: 'default',
        fontFamily: 'monospace',
        hidden: true,
      })
      store.setActiveTerminal(id)
      return id
    }
  }, [terminals])

  // Persist session on state changes (debounced to avoid excessive writes)
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    if (!loaded.current) return
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
    saveTimerRef.current = setTimeout(() => {
      const state = useTerminalStore.getState()
      window.termpolis.saveSession({
        terminals: state.terminals.filter(t => !t.isSwarm && !t.hidden),
        workspaces: state.workspaces,
        defaultShell: state.defaultShell,
        viewMode: state.viewMode,
        keybindings: { ...state.keybindings },
        customKeybindings: state.customKeybindings,
        voiceSettings: state.voiceSettings,
        allowAppMouseControl: state.allowAppMouseControl,
        aiProfiles: state.aiProfiles,
        promptTemplates: state.promptTemplates,
        agentRatingOverrides: state.agentRatingOverrides,
      })
    }, 1000) // debounce 1 second
    // Nothing pending may outlive App: an unmounted App used to leave this timer to fire a second
    // later, into a window whose bridge was already gone. (The next run of this effect clears it too.)
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
      saveTimerRef.current = null
    }
  }, [terminals, workspaces, keybindings, customKeybindings, voiceSettings, aiProfiles, promptTemplates, agentRatingOverrides, allowAppMouseControl])

  // Lumopolis Build it: the agents that take a first prompt on launch (Claude Code's profiles; the 2.0
  // ruling, see buildAgent.ts), the user's default among them preselected, and the launch itself,
  // through the same path as the sidebar's (so the launch flags and the account apply), in the folder
  // the design was linked to, with the build prompt as the first message.
  const worldBuildIt = useMemo(() => {
    const profiles = [...DEFAULT_AI_PROFILES, ...aiProfiles].filter((p) => agentOfCommand(p.command) === 'claude')
    return {
      agents: profiles.map((p) => ({ id: p.id, name: p.name })),
      defaultAgent: defaultBuildAgent(profiles, DEFAULT_AI_PROFILES.map((p) => p.id), terminals, activeTerminalId),
      launch: (res: BuildItResult, agentId: string) => {
        const profile = profiles.find((p) => p.id === agentId)
        if (!profile) return
        const st = useTerminalStore.getState()
        void launchAgentProfile(profile, {
          availableShells: availableShellsRef.current,
          addTerminal: st.addTerminal,
          setLaunchingAgent: st.setLaunchingAgent,
          cwd: res.root,
          prompt: res.prompt,
        })
      },
    }
  }, [aiProfiles, terminals, activeTerminalId])

  // Global keyboard shortcuts
  useEffect(() => {
    const launchAgentBySlot = (slot: number) => {
      const st = useTerminalStore.getState()
      const profile = [...DEFAULT_AI_PROFILES, ...st.aiProfiles][slot]
      if (profile) {
        launchAgentProfile(profile, {
          availableShells: availableShellsRef.current,
          addTerminal: st.addTerminal,
          setLaunchingAgent: st.setLaunchingAgent,
        })
      }
    }

    const handler = (e: KeyboardEvent) => {
      const kb = useTerminalStore.getState().keybindings
      // Skip anything a focused terminal already handled — TerminalPane
      // preventDefaults launch/macro/copy combos so xterm emits no stray byte,
      // and this window-level fallback must not then fire the action a second
      // time (also stops Ctrl+Shift+M both copying and toggling the panel).
      if (e.defaultPrevented) return

      // The primary modifier is Cmd on macOS, Ctrl elsewhere. The hardcoded shortcuts below were
      // written `e.ctrlKey` only, so on a Mac every one of them — command palette, all the panels,
      // the shortcut help — was simply dead. (The configurable keybindings above already route
      // through matchesKeybinding, which handles both.)
      const primaryMod = primaryModifier(e)

      if (matchesKeybinding(e, kb.historySearch)) {
        e.preventDefault()
        setHistoryOpen(v => !v)
        return
      }

      if (matchesKeybinding(e, kb.newTerminal)) {
        e.preventDefault()
        setShowAddModal(true)
        return
      }

      if (matchesKeybinding(e, kb.closeTerminal)) {
        e.preventDefault()
        const { activeTerminalId } = useTerminalStore.getState()
        if (activeTerminalId) {
          window.termpolis.killTerminal(activeTerminalId)
          removeTerminal(activeTerminalId)
        }
        return
      }

      if (matchesKeybinding(e, kb.nextTerminal)) {
        e.preventDefault()
        // In the list's order, skipping hidden terminals (a swarm's workers, the scratch shell).
        const { terminals, activeTerminalId } = useTerminalStore.getState()
        const next = stepVisibleTerminal(terminals, activeTerminalId, 1)
        if (next) setActiveTerminal(next.id)
        return
      }

      if (matchesKeybinding(e, kb.prevTerminal)) {
        e.preventDefault()
        const { terminals, activeTerminalId } = useTerminalStore.getState()
        const prev = stepVisibleTerminal(terminals, activeTerminalId, -1)
        if (prev) setActiveTerminal(prev.id)
        return
      }

      if (matchesKeybinding(e, kb.toggleSidebar)) {
        e.preventDefault()
        const { sidebarCollapsed } = useTerminalStore.getState()
        setSidebarCollapsed(!sidebarCollapsed)
        return
      }

      // Show what the app itself has been printing. In a packaged build there is no
      // console to open, so without this the answer to "why did it do that?" is a
      // dev build.
      if (matchesKeybinding(e, kb.viewLogs)) {
        e.preventDefault()
        setShowAppLog(v => !v)
        return
      }

      // The account switch dialog for the active terminal (§7.1). A focused pane handles the key
      // itself, so its shell gets no stray Ctrl+N.
      // D13: with no account registered, the key is the terminal's, as before accounts.
      if (useTerminalStore.getState().accountsView?.accounts.length && matchesKeybinding(e, kb.switchAccount)) {
        const s = useTerminalStore.getState()
        // A terminal whose agent has no account is the shell's, and the key goes to it.
        if (canSwitchAccount(s.terminals.find((t) => t.id === s.activeTerminalId), s.accountsView)) {
          e.preventDefault()
          s.openAccountSwitch(s.activeTerminalId as string)
          return
        }
      }

      // Wipe the active terminal the way `clear` does -- scrollback included. The
      // pane owns the reset (it holds the xterm instance), so this window-level
      // path only names the terminal; a focused pane handles the key itself.
      if (matchesKeybinding(e, kb.clearTerminal)) {
        e.preventDefault()
        const { activeTerminalId: clearId } = useTerminalStore.getState()
        if (clearId) {
          window.dispatchEvent(new CustomEvent('termpolis:clear-terminal', { detail: clearId }))
        }
        return
      }

      if (matchesKeybinding(e, kb.toggleGrid)) {
        e.preventDefault()
        const { activeTerminalId: aid, terminals: terms } = useTerminalStore.getState()
        toggleViewMode()
        setShowSettings(false)
        if (!aid && terms.length > 0) {
          setActiveTerminal(terms[0].id)
        }
        return
      }

      // Launch an AI agent by slot (Ctrl+1..4 by default → first four profiles,
      // which are always the built-in Claude/Codex/Gemini). This window
      // path runs when NO terminal is focused; a focused terminal routes through
      // TerminalPane → the 'termpolis:launch-agent-slot' listener below.
      const launchSlot = matchLaunchAgentSlot(e, kb)
      if (launchSlot !== null) {
        if (isEditableTarget(e.target)) return // don't hijack typing in a field
        e.preventDefault()
        launchAgentBySlot(launchSlot)
        return
      }

      // Ctrl+K to toggle command palette
      if (primaryMod && !e.shiftKey && e.key === 'k') {
        e.preventDefault()
        setShowCommandPalette(v => !v)
        return
      }

      // Ctrl+Shift+I to toggle conversation search
      if (primaryMod && e.shiftKey && e.key === 'I') {
        e.preventDefault()
        setShowConversationSearch(v => !v)
        return
      }

      // Ctrl+Shift+E to toggle context panel
      if (primaryMod && e.shiftKey && e.key === 'E') {
        e.preventDefault()
        setShowContextPanel(v => !v)
        return
      }

      // Ctrl+Shift+A to toggle activity feed
      if (primaryMod && e.shiftKey && e.key === 'A') {
        e.preventDefault()
        setShowActivityFeed(v => !v)
        return
      }

      // Ctrl+Shift+B to toggle context pins panel
      if (primaryMod && e.shiftKey && e.key === 'B') {
        e.preventDefault()
        setShowContextPins(v => !v)
        return
      }

      // Ctrl+Shift+J to toggle the changes rail (J was free; see keybindings.ts)
      if (primaryMod && e.shiftKey && e.key === 'J') {
        e.preventDefault()
        setChangesTerminalId(null)
        setShowChangesPanel(v => !v)
        return
      }

      // Ctrl+Shift+D to toggle duplicate-work / redundancy panel
      if (primaryMod && e.shiftKey && e.key === 'D') {
        e.preventDefault()
        setShowRedundancyPanel(v => !v)
        return
      }

      // Ctrl+Shift+Y to toggle efficiency panel
      if (primaryMod && e.shiftKey && e.key === 'Y') {
        e.preventDefault()
        setShowEfficiencyPanel(v => !v)
        return
      }

      // Ctrl+Shift+M to toggle the memory panel
      if (primaryMod && e.shiftKey && e.key === 'M') {
        e.preventDefault()
        setShowMemory(v => !v)
        return
      }

      // Ctrl+Shift+R to toggle Lumopolis. Not W: Ctrl+Shift+W is the default closeTerminal binding.
      if (primaryMod && e.shiftKey && e.key === 'R') {
        e.preventDefault()
        toggleWorld()
        return
      }

      // Ctrl+Shift+P to toggle prompt templates
      if (primaryMod && e.shiftKey && e.key === 'P') {
        e.preventDefault()
        setShowPrompts(v => !v)
        return
      }

      // Ctrl+Shift+S to toggle swarm dashboard
      if (primaryMod && e.shiftKey && e.key === 'S') {
        e.preventDefault()
        setShowSwarmDashboard(v => !v)
        return
      }

      // Ctrl+/ opens the Keybindings/Shortcuts panel
      if (primaryMod && !e.shiftKey && !e.altKey && (e.key === '/' || e.key === '?')) {
        e.preventDefault()
        setShowSettings(true)
        window.dispatchEvent(new CustomEvent('termpolis:openShortcuts'))
        return
      }

      // Alt+1 through Alt+9 to jump to terminal by index (a focused terminal switches in its own key handler)
      const idx = matchTerminalSwitch(e)
      if (idx !== null) {
        e.preventDefault()
        // The number on the sidebar row, which counts visible terminals only.
        const target = visibleTerminalAt(useTerminalStore.getState().terminals, idx)
        if (target) setActiveTerminal(target.id)
        return
      }

      // User-defined custom shortcuts (macros) — checked last so they never
      // shadow a built-in shortcut. Send the snippet into the active terminal.
      const cst = useTerminalStore.getState()
      const customMatch = matchCustomKeybinding(e, cst.customKeybindings)
      if (customMatch && cst.activeTerminalId && !isEditableTarget(e.target)) {
        e.preventDefault()
        window.termpolis.writeToTerminal(cst.activeTerminalId, customMatch.text + (customMatch.runOnSend ? '\r' : ''))
        return
      }
    }

    window.addEventListener('keydown', handler)

    // A focused terminal can't launch agents itself (it lacks the launch deps),
    // so TerminalPane asks via this event when a Ctrl+1..4 combo is pressed over
    // the terminal — keeping the launch off the PTY (no stray control byte).
    const onLaunchSlot = (e: Event) => launchAgentBySlot((e as CustomEvent).detail as number)
    window.addEventListener('termpolis:launch-agent-slot', onLaunchSlot)

    // Listen for global Win+Shift+T hotkey from main process
    const unsubGlobal = window.globalEvents?.onNewTerminal(() => {
      setShowAddModal(true)
    })

    // Listen for global Win+Shift+S hotkey to toggle swarm dashboard
    const unsubSwarm = window.globalEvents?.onToggleSwarm(() => {
      setShowSwarmDashboard(v => !v)
    })

    const unsubClose = window.globalEvents?.onConfirmClose(() => {
      setShowCloseConfirm(true)
    })

    // Listen for request from status bar to open context pins panel
    const onOpenPins = () => setShowContextPins(true)
    window.addEventListener('termpolis:openContextPins', onOpenPins)

    // Same bridge for the per-terminal git dot, which sits three components deep
    // (Sidebar → TerminalTab → TerminalGitDot). It carries the terminal id so the
    // rail opens on the repo whose dot was clicked.
    const onOpenChanges = (e: Event) => {
      setChangesTerminalId((e as CustomEvent<{ terminalId?: string }>).detail?.terminalId ?? null)
      setShowChangesPanel(true)
    }
    window.addEventListener('termpolis:openChanges', onOpenChanges)

    // Listen for "Show tour again" from the Help modal
    const onReopenOnboarding = () => setShowOnboarding(true)
    window.addEventListener('termpolis:reopenOnboarding', onReopenOnboarding)

    // Listen for the Settings "Open the Memory panel" link (SettingsPane is
    // rendered propless, so a window event is the bridge — like openContextPins)
    // detail.view 'week' opens it on the This week tab.
    const onOpenMemory = (e: Event) => {
      if ((e as CustomEvent<{ view?: string }>).detail?.view === 'week') setMemoryWeekRequest(n => n + 1)
      setShowMemory(true)
    }
    window.addEventListener('termpolis:openMemory', onOpenMemory)

    // The sidebar, a terminal's globe, the `lumopolis` command and the file tree open Lumopolis through the
    // same kind of bridge, termpolis:openWorld: useWorldPane (worldOpen.ts) listens for it.

    // Same bridge for the app log, so the Help modal / command palette can open it
    // without threading a prop through every panel.
    const onOpenAppLog = () => setShowAppLog(true)
    window.addEventListener('termpolis:openAppLog', onOpenAppLog)

    return () => {
      window.removeEventListener('keydown', handler)
      window.removeEventListener('termpolis:launch-agent-slot', onLaunchSlot)
      window.removeEventListener('termpolis:openContextPins', onOpenPins)
      window.removeEventListener('termpolis:openChanges', onOpenChanges)
      window.removeEventListener('termpolis:reopenOnboarding', onReopenOnboarding)
      window.removeEventListener('termpolis:openMemory', onOpenMemory)
      window.removeEventListener('termpolis:openAppLog', onOpenAppLog)
      unsubGlobal?.()
      unsubSwarm?.()
      unsubClose?.()
    }
  }, [removeTerminal, setActiveTerminal, setSidebarCollapsed, toggleViewMode, setShowSettings, toggleWorld])

  // Listen for MCP server events (AI agent created/closed terminals)
  useEffect(() => {
    const TERMINAL_COLORS = ['#22D3EE', '#81C784', '#FFB74D', '#E57373', '#BA68C8', '#4DB6AC', '#FF8A65']
    const unsubCreated = window.mcpEvents?.onTerminalCreated((data) => {
      const store = useTerminalStore.getState()
      const color = TERMINAL_COLORS[store.terminals.length % TERMINAL_COLORS.length]
      const terminal = {
        id: data.id,
        name: data.name,
        color,
        shellType: data.shell as any,
        cwd: data.cwd,
        ...getTerminalDefaults(),
      }
      if (data.remote) {
        // A paired phone opened this one for the user, so it is theirs like any other: in the
        // sidebar, in the saved session that the phone's list is read from, and an AI terminal
        // when the phone launched an agent in it. As a hidden swarm worker it was in neither
        // place, and vanished from the phone the moment the user left it.
        addTerminal({ ...terminal, ...(data.agentCommand ? { agentCommand: data.agentCommand } : {}), ...(data.agentAccountId ? { agentAccountId: data.agentAccountId } : {}) })
        return
      }
      addTerminal({ ...terminal, isSwarm: true, hidden: true })

      // Extract agent name and role from terminal name (e.g. "Claude (Build UI)" → agent: "Claude", role: "Build UI")
      const nameMatch = data.name.match(/^(.+?)\s*\((.+)\)$/)
      const agentName = nameMatch ? nameMatch[1].trim() : data.name
      const role = nameMatch ? nameMatch[2].trim() : 'Agent'

      // Add to swarmAgents list so the dashboard shows them
      const updatedStore = useTerminalStore.getState()
      const newAgent = { terminalId: data.id, agentName, role, status: 'starting' as const }
      updatedStore.setSwarmAgents([...updatedStore.swarmAgents, newAgent])

      // Auto-trust is now handled by the polling loop below — it watches the
      // terminal buffer for the actual trust-prompt pattern and sends the
      // dismiss character as soon as it appears. The old timer-based approach
      // (fire at 10s + 15s) missed prompts that arrived early or late and sent
      // noise into agents that didn't need it.
      const isClaudeAgent = /claude/i.test(agentName)

      // Start bridge for non-MCP agents (output monitoring + signal detection)
      // Claude Code has native MCP, but others (Codex, Gemini) need the bridge
      if (!isClaudeAgent) {
        startBridgeForAgent(data.id, agentName)
      }

      // Status detection is handled by the agent status polling effect below
    })
    const unsubClosed = window.mcpEvents?.onTerminalClosed((terminalId) => {
      // The conductor closed it: it knows, so a restart offer it was on says nothing of it (swarmRestart.ts).
      noteConductorClosed(terminalId)
      stopBridgeForAgent(terminalId)
      // Remove from swarmAgents
      const store = useTerminalStore.getState()
      store.setSwarmAgents(store.swarmAgents.filter(a => a.terminalId !== terminalId))
      removeTerminal(terminalId)
    })
    // PHONE1645: what a paired phone types counts as the user being there (the automatic fresh session waits).
    const unsubRemote = listenRemoteInput(window.mcpEvents)
    return () => {
      unsubCreated?.()
      unsubClosed?.()
      unsubRemote()
    }
  }, [addTerminal, removeTerminal])

  // Poll swarm agent terminals for real-time status detection
  useEffect(() => {
    // Remember the screen fingerprint we most recently judged for each terminal,
    // so we don't keep pounding Enter on the same prompt every tick.
    const lastDismissedPrompt = new Map<string, string>()
    // Clear the stale "needs input" notification once the agent has moved past
    // the trust prompt and back to actually working.
    const priorNotifKey = new Map<string, string>()

    const interval = setInterval(async () => {
      const store = useTerminalStore.getState()
      if (store.swarmAgents.length === 0) return

      for (const agent of store.swarmAgents) {
        // Don't re-detect completed or errored agents. We DO keep polling
        // blocked agents so we can clear the status if the user restarts
        // the CLI and it starts producing fresh output again.
        if (agent.status === 'completed' || agent.status === 'errored') continue
        // A relaunch is typing into it: nothing is answered, and nothing is read as a stop.
        if (store.relaunching[agent.terminalId]) continue

        try {
          const bufferRes = await window.termpolis.readTerminalBuffer(agent.terminalId)
          if (!bufferRes.success || !bufferRes.data) continue

          const output = bufferRes.data.output || ''

          // Pattern-based auto-dismiss for onboarding screens, and for folder trust
          // where the user allows it. Approvals are never answered (promptAutoDismiss.ts).
          // Keyed on the last ~200 chars of the buffer so each screen is judged once;
          // the key is claimed before the consent lookup so an overlapping tick
          // can't answer the same screen twice, and the screen is read again before
          // answering so a dialog the user already answered gets nothing.
          const dismissKey = screenKey(output)
          if (lastDismissedPrompt.get(agent.terminalId) !== dismissKey) {
            lastDismissedPrompt.set(agent.terminalId, dismissKey)
            // Its agent as main recorded run_command's line, else as its name says (R10).
            const worker = store.terminals.find((t) => t.id === agent.terminalId)
            const dismissChar = await replyToScreen(
              output, agent.agentName,
              () => mayTrustFolder(agent.terminalId), () => readScreen(agent.terminalId),
              !hasManyAccounts(store.accountsView, worker?.swarmAgent ?? agentOfName(agent.agentName)),
            )
            if (dismissChar) {
              window.termpolis.writeToTerminal(agent.terminalId, dismissChar)
              // Give the agent a beat to register the input before the next poll
              // runs the status detector
              continue
            }
          }

          // Read off the screen the output draws, not the raw output: on Windows a TUI's redraws
          // leave "esc to interrupt" and its other furniture in the raw tail after they are gone
          // (GitHub #36). The screen also shows a usage limit or a menu, which the conductor is
          // told about once per stop.
          // The screen main kept for it when it kept one: a replay of the window alone has lost the input box of
          // an agent that worked a while (F-R2-2).
          const screen = viewOfReplay(bufferRes.data)
          const rows = screen.lines.join('\n')
          let result = detectAgentStatus(rows, agent.agentName, agent.status, { screen: true, title: screen.title })
          // A worker Termpolis restarted on another account draws the limit it stopped at again above its empty
          // box: waiting, until it has taken a turn (N5; the conductor's follow-up is typed the same way).
          if (stopKind(result) === 'limit' && await isStopCarried(agent.terminalId)) result = { status: 'idle', summary: 'Waiting at prompt' }
          void noteSwarmStop(agent, result, () => limitWords(rows))

          // Only update if status or summary actually changed
          if (result.status !== agent.status || (result.summary && result.summary !== agent.summary)) {
            store.updateSwarmAgentStatus(agent.terminalId, result.status, result.summary)

            // Notify user when agent needs input — but only once per prompt
            if (result.status === 'waiting_for_input' && agent.status !== 'waiting_for_input') {
              const notifKey = `${agent.terminalId}:${result.summary}`
              if (priorNotifKey.get(agent.terminalId) !== notifKey) {
                priorNotifKey.set(agent.terminalId, notifKey)
                store.setSwarmNotification({
                  message: `${agent.agentName} (${agent.role}) needs your input: ${result.summary}`,
                  type: 'error',
                })
              }
            }
            // Blocked agent — dead process, user needs to relaunch. Surface
            // once per transition; notifKey changes if the cause changes.
            if (result.status === 'blocked' && agent.status !== 'blocked') {
              const notifKey = `${agent.terminalId}:blocked:${result.summary}`
              if (priorNotifKey.get(agent.terminalId) !== notifKey) {
                priorNotifKey.set(agent.terminalId, notifKey)
                store.setSwarmNotification({
                  message: `${agent.agentName} (${agent.role}) is blocked: ${result.summary}`,
                  type: 'error',
                })
              }
            }
            // Clear any lingering "needs input" notification when the agent
            // moves back to working/thinking after we dismissed a prompt.
            if (result.status !== 'waiting_for_input' && agent.status === 'waiting_for_input') {
              priorNotifKey.delete(agent.terminalId)
              const n = store.swarmNotification
              if (n && n.message.includes(agent.agentName) && n.message.includes('needs your input')) {
                store.setSwarmNotification(null)
              }
            }
          }
        } catch {
          // Terminal may have been closed — skip
        }
      }
    }, testDelay(5000))

    return () => clearInterval(interval)
  }, [])

  // Prompt auto-dismiss for regular (non-swarm) AI agent terminals.
  // When a user launches Claude / Codex / Gemini from the sidebar, each tool
  // can open on a first-run screen ("Press Enter to continue" splash, theme or
  // login picker, folder trust). The swarm loop above handles this for
  // swarm-tracked agents; this loop covers everyone else. Folder trust is
  // answered only where the user allows it, and no approval, permission or
  // MCP-server prompt is ever answered. Two small loops are simpler than
  // merging them since the swarm loop also tracks status.
  useEffect(() => {
    const lastDismissedPrompt = new Map<string, string>()
    const interval = setInterval(async () => {
      const store = useTerminalStore.getState()
      const swarmIds = new Set(store.swarmAgents.map((a) => a.terminalId))
      const agentTerminals = store.terminals.filter(
        (t) => t.agentCommand && !swarmIds.has(t.id) && !store.relaunching[t.id],
      )
      pruneStops(new Set(store.terminals.map((t) => t.id)))
      // A worker closed while on a restart offer leaves it, and the conductor waiting on it is told.
      if (store.swarmRestarts.length > 0) void pruneSwarmRestarts(new Set(store.terminals.map((t) => t.id)), liveRestartDeps())
      pruneChooser(store)
      pruneBanners(store)
      if (agentTerminals.length === 0) return

      for (const term of agentTerminals) {
        try {
          const bufferRes = await window.termpolis.readTerminalBuffer(term.id)
          if (!bufferRes.success || !bufferRes.data) continue
          const output = bufferRes.data.output || ''
          const dismissKey = screenKey(output)
          if (lastDismissedPrompt.get(term.id) === dismissKey) continue
          // Claimed before the consent lookup, so an overlapping tick can't answer twice;
          // replyToScreen reads the screen again first, so an answered dialog gets nothing.
          lastDismissedPrompt.set(term.id, dismissKey)
          const agent = terminalAgent(term)
          const dismissChar = await replyToScreen(
            output, term.name, () => mayTrustFolder(term.id), () => readScreen(term.id),
            !hasManyAccounts(store.accountsView, agent),
          )
          if (dismissChar) {
            window.termpolis.writeToTerminal(term.id, dismissChar)
            continue
          }
          // The usage-limit chooser (§8.1): main judges the changed screen, beside its buffer, with
          // what it knows of the agent there. Never the conductor's (terminalAgent).
          if (agent && window.accounts?.limitLook) {
            const looked = await watchTerminal(term.id, agent, store.accountsView, {
              accounts: window.accounts,
              now: Date.now,
              screen: dismissKey,
              onLimit: (note) => showLimit(note, {
                store: useTerminalStore.getState, focused: () => document.hasFocus(), now: Date.now, newId: uuid, notify: osNotify,
              }),
              // 1.64.7: a sign-in that ran out mid-conversation opens the sign-in sheet, and the conversation goes on after.
              onSignIn: (id, accountId) => offerSignInAgain(id, accountId, { focused: () => document.hasFocus(), notify: osNotify }),
            })
            // A limit screen is still: a look that failed (main busy, an IPC error), or one main has not
            // caught up with yet, must be tried again on the next tick, not passed by as a screen already judged.
            if (!looked) lastDismissedPrompt.delete(term.id)
          }
        } catch {
          // Terminal gone — skip
        }
      }
    }, testDelay(2000))

    return () => clearInterval(interval)
  }, [])

  // The accounts the chips, the switch dialog and the sidebar show, and main's word on each
  // terminal's account (a switch, or a change typed by hand).
  useEffect(() => watchAccounts(), [])
  // TERMQUERY: each terminal's colours and the mouse setting, for the models in main that answer its queries.
  useEffect(() => syncTerminalAnswers(), [])
  // A switch waiting for a busy agent's turn to end runs once it is done.
  useEffect(() => (window.accounts ? installSwitchQueue() : undefined), [])

  // A Linked machines job notification, clicked: main has brought the window forward, and this
  // opens the pane listing that job, where it can be stopped. Settings may be open already, on
  // another tab: it switches then. Read now, not from a render that may be stale.
  useEffect(() => {
    const off = window.linked?.onShow(() => {
      const open = useTerminalStore.getState().showSettings
      requestSettingsTab('linked', open)
      if (!open) setShowSettings(true)
    })
    return () => off?.()
  }, [setShowSettings])

  // Auto-dismiss swarm notification after 15 seconds
  useEffect(() => {
    if (!swarmNotification) return
    const timer = setTimeout(() => setSwarmNotification(null), 15000)
    return () => clearTimeout(timer)
  }, [swarmNotification, setSwarmNotification])

  // Auto-dismiss the "project memory loaded" confirmation after 6 seconds.
  useEffect(() => {
    if (!memoryNotice) return
    const timer = setTimeout(() => setMemoryNotice(null), 6000)
    return () => clearTimeout(timer)
  }, [memoryNotice, setMemoryNotice])
  useEffect(() => { if (codeGraphHidden) setMemoryNotice(null) }, [codeGraphHidden, setMemoryNotice])

  const handleCreateTerminal = async (opts: { name: string; shellType: any; color: string; fontSize?: number; theme?: string; fontFamily?: string; cwd?: string }) => {
    const id = uuid()
    // Not merely a nicety: this launch directory is the ONLY thing the git dot and the
    // Changes rail ever see (Windows cannot follow a `cd`), so pinning every new
    // terminal to the home directory left both permanently blank. See newTerminalCwd.ts.
    const activeCwd = terminals.find(t => t.id === activeTerminalId)?.cwd
    const cwd = resolveNewTerminalCwd(opts.cwd, activeCwd, await getHomedir())
    const res = await window.termpolis.createTerminal(id, opts.shellType, cwd)
    if (!res.success) { alert(`Failed to open terminal: ${res.error}`); return }
    const defaults = getTerminalDefaults()
    addTerminal({
      id,
      name: opts.name,
      color: opts.color,
      shellType: opts.shellType,
      cwd,
      fontSize: opts.fontSize ?? defaults.fontSize,
      theme: opts.theme ?? defaults.theme,
      fontFamily: opts.fontFamily ?? defaults.fontFamily,
    })
    setShowAddModal(false)
  }

  const handleCommandPaletteAction = async (action: string, captured?: string) => {
    const state = useTerminalStore.getState()
    switch (action) {
      case 'create_terminal':
        setShowAddModal(true)
        break
      case 'split_right':
        void splitActivePane('vertical')
        break
      case 'split_down':
        void splitActivePane('horizontal')
        break
      case 'close_terminal':
        if (state.activeTerminalId) {
          window.termpolis.killTerminal(state.activeTerminalId)
          removeTerminal(state.activeTerminalId)
        }
        break
      case 'toggle_sidebar':
        setSidebarCollapsed(!state.sidebarCollapsed)
        break
      case 'toggle_split':
        toggleViewMode()
        setShowSettings(false)
        break
      case 'open_settings':
        setShowSettings(true)
        break
      case 'search_history':
        setHistoryOpen(true)
        break
      case 'save_workspace': {
        const name = `Workspace ${state.workspaces.length + 1}`
        useTerminalStore.getState().addWorkspace(name)
        break
      }
      case 'export_output':
        exportActivePane()
        break
      case 'toggle_recording':
        toggleRecordingActivePane()
        break
      case 'show_context':
        setShowContextPanel(v => !v)
        break
      case 'show_prompts':
        setShowPrompts(v => !v)
        break
      case 'show_swarm':
        setShowSwarmDashboard(v => !v)
        break
      case 'show_memory':
        setShowMemory(v => !v)
        break
      case 'show_world':
        openWorld()
        break
      case 'world_export':
      case 'world_document': {
        const kind = action === 'world_export' ? 'world' : 'document'
        openWorld()
        setWorldExportRequest((r) => ({ kind, seq: (r?.seq ?? 0) + 1 }))
        break
      }
      case 'memory_tour':
        setShowMemoryTour(true)
        break
      case 'switch_account':
        if (canSwitchAccount(state.terminals.find((t) => t.id === state.activeTerminalId), state.accountsView)) useTerminalStore.getState().openAccountSwitch(state.activeTerminalId as string)
        else useTerminalStore.getState().setMemoryNotice('Open an agent terminal whose agent has an account to switch it.')
        break
      case 'launch_claude':
      case 'launch_codex':
      case 'launch_gemini': {
        const prof = agentLaunchConfig(action.slice('launch_'.length))
        if (!prof) break
        const dirRes = await window.termpolis.pickDirectory()
        if (!dirRes.success || !dirRes.data) break
        const pCwd = dirRes.data
        const pId = uuid()
        const pShellType = welcomeShellType(availableShellsRef.current)
        // The account it will launch on (launchAgents resolves the same one): the proxy's step-aside and the
        // folder trust are that account's profile's.
        // (Asked first, in a sheet, when that account is out of usage and another is free: launchAsk.ts.)
        const picked = await launchAccountAsked(prof.command)
        if (picked.cancelled) break
        const pAccount = picked.accountId
        const pRes = await window.termpolis.createTerminal(pId, pShellType, pCwd, undefined, isClaudeCommand(prof.command), ...launchTerminalArgs(pAccount, prof.command))
        if (pRes.success) {
          addTerminal({ id: pId, name: agentTerminalName(prof.name, pCwd), color: prof.color, shellType: pShellType, cwd: pCwd, ...getTerminalDefaults(), agentCommand: prof.command })
          // The account the user answered with goes to the typed line too, or launchAgents asks main for the
          // preferred one: the account that is out of usage.
          launchAgents([{ id: pId, agentCommand: prof.command, cwd: pCwd, shellType: pShellType, ...(pAccount ? { agentAccountId: pAccount } : {}) }])
        }
        break
      }
      case 'run_command':
        if (captured && state.activeTerminalId) {
          window.termpolis.writeToTerminal(state.activeTerminalId, captured + '\r')
        }
        break
      case 'goto_terminal':
        if (captured) {
          // Numbered as the sidebar numbers them: hidden terminals don't count.
          const shown = state.terminals.filter(t => !t.hidden)
          const idx = parseInt(captured) - 1
          if (idx >= 0 && idx < shown.length) {
            setActiveTerminal(shown[idx].id)
          }
        }
        break
    }
  }

  const handleWelcomeLaunchAgent = async (agentId: string) => {
    const config = agentLaunchConfig(agentId)
    if (!config) return
    // Prompt user to pick a project directory
    const dirRes = await window.termpolis.pickDirectory()
    if (!dirRes.success || !dirRes.data) return  // user cancelled
    const cwd = dirRes.data
    setLaunchingAgent(config.name)
    const id = uuid()
    const shellType = welcomeShellType(availableShellsRef.current)
    const picked = await launchAccountAsked(config.command)
    if (picked.cancelled) {
      setLaunchingAgent(null)
      return
    }
    const account = picked.accountId
    const res = await window.termpolis.createTerminal(id, shellType, cwd, undefined, isClaudeCommand(config.command), ...launchTerminalArgs(account, config.command))
    if (res.success) {
      addTerminal({ id, name: agentTerminalName(config.name, cwd), color: config.color, shellType, cwd, ...getTerminalDefaults(), agentCommand: config.command })
      launchAgents([{ id, agentCommand: config.command, cwd, shellType, ...(account ? { agentAccountId: account } : {}) }], { onSettled: () => setLaunchingAgent(null) })
    } else {
      setLaunchingAgent(null)
    }
  }

  // Start swarm: pick directory first, then open dashboard with wizard
  const handleStartSwarm = async () => {
    const res = await window.termpolis.pickDirectory()
    if (res.success && res.data) {
      setSwarmStartCwd(res.data)
      setShowSwarmDashboard(true)
    }
  }

  const renderMain = () => {
    if (showSettings) return <Suspense fallback={<div className="flex items-center justify-center h-full text-[#6b7280]">Loading settings...</div>}><SettingsPane /></Suspense>
    if (terminals.length === 0 || restoring) {
      return (
        <Welcome
          onNewTerminal={() => setShowAddModal(true)}
          onLaunchAgent={handleWelcomeLaunchAgent}
          onStartSwarm={handleStartSwarm}
        />
      )
    }
    if (viewMode === 'split') return <SplitView />
    return <TabView />
  }

  return (
    <div className="flex flex-col h-screen bg-[#1e1e1e] text-[#d4d4d4] overflow-hidden">
      <TitleBar />
      <div className="flex flex-1 overflow-hidden relative">
        <Sidebar />
        <main ref={mainRef} className="flex-1 overflow-hidden relative flex flex-col">
          {swarmNotification && (
            <div className={`px-4 py-2.5 flex items-center justify-between text-sm ${
              swarmNotification.type === 'success'
                ? 'bg-green-900/30 border-b border-green-800/50 text-green-300'
                : 'bg-red-900/30 border-b border-red-800/50 text-red-300'
            }`}>
              <div className="flex items-center gap-2">
                <i className={`fa-solid ${swarmNotification.type === 'success' ? 'fa-check-circle' : 'fa-exclamation-triangle'}`}></i>
                <span>{swarmNotification.message}</span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setShowSwarmDashboard(true)}
                  className="text-xs px-2 py-1 rounded hover:bg-white/10"
                >
                  View Dashboard
                </button>
                <button
                  onClick={() => setSwarmNotification(null)}
                  className="text-xs px-1.5 py-1 rounded hover:bg-white/10"
                >
                  <i className="fa-solid fa-xmark"></i>
                </button>
              </div>
            </div>
          )}
          <LimitBanners />
          {memoryNotice && !codeGraphHidden && (
            <div className="px-4 py-2 flex items-center justify-between text-sm bg-[#D97706]/15 border-b border-[#D97706]/40 text-[#F0B86E]">
              <div className="flex items-center gap-2">
                <i className="fa-solid fa-brain"></i>
                <span>{memoryNotice}</span>
              </div>
              <button
                onClick={() => setMemoryNotice(null)}
                className="text-xs px-1.5 py-1 rounded hover:bg-white/10"
                aria-label="Dismiss memory notice"
              >
                <i className="fa-solid fa-xmark"></i>
              </button>
            </div>
          )}
          <div className="flex-1 overflow-hidden relative">
          {renderMain()}
          {/* Every terminal's pane, kept alive across view switches and Settings; the views place them (TYPEP95-2). */}
          <TerminalHosts />
          {launchingAgent && (
            <div
              className="absolute inset-0 z-40 flex flex-col items-center justify-center bg-[#1e1e1e]/85 backdrop-blur-xs cursor-pointer"
              data-testid="agent-launch-overlay"
              onClick={() => setLaunchingAgent(null)}
            >
              <div className="relative mb-6">
                <div className="w-16 h-16 rounded-full border-2 border-[#22D3EE]/30 border-t-[#22D3EE] animate-spin"></div>
                <i className="fa-solid fa-robot text-[#22D3EE] text-xl absolute inset-0 flex items-center justify-center"></i>
              </div>
              <h3 className="text-sm font-semibold text-[#d4d4d4] mb-1">Launching {launchingAgent}</h3>
              <p className="text-xs text-[#6b7280]">Waiting for agent to initialize...</p>
              <p className="text-[10px] text-[#555] mt-4">Click anywhere to dismiss</p>
            </div>
          )}
          </div>
        </main>
        <Suspense fallback={null}>
          {showContextPanel && (
            <ContextPanel
              cwd={terminals.find(t => t.id === activeTerminalId)?.cwd ?? ''}
              onClose={() => setShowContextPanel(false)}
            />
          )}
          {showChangesPanel && (
            <ChangesPanel
              cwd={terminals.find(t => t.id === (changesTerminalId ?? activeTerminalId))?.cwd ?? ''}
              terminalId={changesTerminalId ?? activeTerminalId}
              onClose={() => setShowChangesPanel(false)}
            />
          )}
          {showActivityFeed && (
            <ActivityFeed
              terminalId={activeTerminalId ?? undefined}
              onClose={() => setShowActivityFeed(false)}
            />
          )}
          {showContextPins && (
            <ContextPinsPanel
              cwd={terminals.find(t => t.id === activeTerminalId)?.cwd ?? ''}
              onClose={() => setShowContextPins(false)}
            />
          )}
          {showRedundancyPanel && (
            <RedundancyPanel onClose={() => setShowRedundancyPanel(false)} />
          )}
          {showEfficiencyPanel && (
            <EfficiencyPanel onClose={() => setShowEfficiencyPanel(false)} />
          )}
          {showMemory && (
            <Memory
              activeTerminalId={activeTerminalId}
              activeCwd={terminals.find(t => t.id === activeTerminalId)?.cwd ?? ''}
              // A request to open on This week is used once: the next opening starts on Overview.
              onClose={() => { setShowMemory(false); setMemoryWeekRequest(0) }}
              weekRequest={memoryWeekRequest}
            />
          )}
          {showWorld && (
            // A pane beside the terminals, like the Changes panel, with a divider to resize it; in a row too
            // narrow for both, over the terminals' column (which stays mounted underneath), with no divider.
            // Its own boundary: the opaque pane frame fills its column at once while the Lumopolis chunk (the
            // engine and Three.js) loads.
            <>
              {!worldOverlay && <WorldPaneDivider onDrag={onWorldDrag} width={worldWidth} min={worldMin} max={worldMax} />}
              <WorldPaneBoundary
                load={loadWorldView}
                root={terminals.find(t => t.id === activeTerminalId)?.cwd ?? ''}
                request={worldPane.request}
                width={worldWidth}
                overlay={worldOverlay}
                onClose={worldPane.close}
                askSlot={(v, d, r, link, proposal) => <WorldAsk viewer={v} doc={d} root={r ?? ''} link={link} proposal={proposal} hidden={worldHidden} />}
                buildIt={worldBuildIt}
                exportRequest={worldExportRequest}
              />
            </>
          )}
        </Suspense>
      </div>
      <UpdateBanner />
      <SecretSentBanner />
      <LumopolisNotice />
      <SensitiveFileReadBanner />
      <ShieldScanFailedBanner />
      <StatusBar onSwarmClick={() => setShowSwarmDashboard(true)} />
      <Suspense fallback={null}>
        {historyOpen && <HistorySearchModal onClose={() => setHistoryOpen(false)} />}
        {showAppLog && <AppLogModal onClose={() => setShowAppLog(false)} />}
        <SignInSheet />
        <AddAccountSheet />
        <AccountMenu />
        <AgySwitchSheet />
        <LaunchAskSheet />
        <SwarmRestartOffers dashboardOpen={showSwarmDashboard} />
        {showPrompts && <PromptTemplates onClose={() => setShowPrompts(false)} />}
        {showAddModal && (
          <AddTerminalModal
            shells={availableShells}
            nextIndex={terminals.length + 1}
            defaultShell={defaultShell}
            defaultCwd={terminals.find(t => t.id === activeTerminalId)?.cwd ?? ''}
            onCreate={handleCreateTerminal}
            onCancel={() => setShowAddModal(false)}
          />
        )}
        {showCommandPalette && (
          <CommandPalette
            onAction={handleCommandPaletteAction}
            onClose={() => setShowCommandPalette(false)}
          />
        )}
        {showConversationSearch && (
          <ConversationSearch
            onClose={() => setShowConversationSearch(false)}
          />
        )}
        {showSwarmDashboard && (
          <SwarmDashboard
            onClose={() => { setShowSwarmDashboard(false); setSwarmStartCwd(null); setSwarmReviewRequest(0) }}
            initialCwd={swarmStartCwd}
            reviewRequest={swarmReviewRequest}
          />
        )}
        {swarmCompletionSummary && swarmCompleteDialog.open && (
          <SwarmCompleteDialog
            message={swarmCompletionSummary.message}
            tasks={swarmCompletionSummary.tasks}
            projectCwd={swarmCompletionSummary.projectCwd ?? swarmStartCwd}
            preSwarmSha={swarmCompletionSummary.preSwarmSha}
            onViewDashboard={() => { swarmCompleteDialog.hide(); setShowSwarmDashboard(true) }}
            onReviewChanges={() => { swarmCompleteDialog.hide(); setSwarmReviewRequest(n => n + 1); setShowSwarmDashboard(true) }}
            onDismiss={swarmCompleteDialog.hide}
          />
        )}
      </Suspense>
      {showOnboarding && (
        <OnboardingModal
          onDone={({ completed }) => {
            reviewsAnswered.current = true
            setShowOnboarding(false)
            setAgentReview(null)
            setConsentReview(false)
            // The memory tour follows a first-run tour that was finished, never one that was skipped.
            if (completed && !hasSeenMemoryTour()) setShowMemoryTour(true)
          }}
        />
      )}
      {showMemoryTour && !showOnboarding && (
        <MemoryTour
          onClose={(opts) => {
            setShowMemoryTour(false)
            if (opts?.openWeek) {
              setMemoryWeekRequest(n => n + 1)
              setShowMemory(true)
            }
          }}
        />
      )}
      {/* One at a time, agents first; never over the tour. */}
      {agentReview && !showOnboarding && <AgentReviewModal status={agentReview} onDone={() => setAgentReview(null)} />}
      {consentReview && !agentReview && !showOnboarding && <ConsentReviewModal onDone={() => setConsentReview(false)} />}
      {showCloseConfirm && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70">
          <div className="bg-[#252526] border border-[#3c3c3c] rounded-xl shadow-2xl w-[420px] p-6 flex flex-col gap-4" onClick={e => e.stopPropagation()}>
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-full bg-[#D97706]/15 flex items-center justify-center">
                <i className="fa-solid fa-triangle-exclamation text-[#D97706]"></i>
              </div>
              <div>
                <h3 className="text-sm font-semibold text-[#d4d4d4]">AI Agents Running</h3>
                <p className="text-xs text-[#6b7280]">Closing will stop all work in progress</p>
              </div>
            </div>
            <p className="text-xs text-[#999] leading-relaxed">
              AI agents are still running. Closing Termpolis will terminate all agents and any in-progress work will be lost.
            </p>
            <div className="flex items-center justify-end gap-2 mt-1">
              <button
                onClick={() => setShowCloseConfirm(false)}
                className="px-4 py-1.5 text-xs text-[#999] hover:text-white rounded hover:bg-[#37373d]"
              >
                Cancel
              </button>
              <button
                onClick={() => { setShowCloseConfirm(false); (window as any).globalEvents?.forceClose() }}
                className="px-4 py-1.5 text-xs rounded bg-red-500/20 text-red-400 hover:bg-red-500/30 font-medium"
              >
                Close Anyway
              </button>
            </div>
          </div>
        </div>
      )}
      <LaunchIntro />
    </div>
  )
}
