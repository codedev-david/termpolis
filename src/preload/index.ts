import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { ModelCatalog } from '../renderer/src/lib/modelCatalog'
import type {
  TermpolisAPI,
  ShellType,
  PlatformInfo,
  RemoteCapabilities,
  RemoteEvent,
  RemoteStatusView,
  LinkedAPI,
  LinkedEvent,
  AccountsAPI,
  LinkedStatusView,
  McpServerSpecView,
  McpGatewayPolicyView,
} from '../renderer/src/types'
import { createTerminalDataRouter } from './terminalDataRouter'
import { createDirectLine } from './directLine'
import { TERMINAL_ANSWERS_IPC } from '../shared/terminalQueries'

const terminalData = createTerminalDataRouter(ipcRenderer)
// The direct typing line (1.61.0): keystrokes and echo skip main's thread whenever the pty host has the terminal.
const directLine = createDirectLine(ipcRenderer, terminalData)

const api: TermpolisAPI = {
  createTerminal: (id, shellType, cwd, extraPaths, claudeHeadroom, accountId, limitWatch, autoModel, codexRoute) =>
    ipcRenderer.invoke('terminal:create', { id, shellType, cwd, extraPaths, claudeHeadroom, ...(accountId ? { accountId } : {}), ...(limitWatch ? { limitWatch } : {}), ...(autoModel === true ? { autoModel } : {}), ...(codexRoute === true ? { codexRoute } : {}) }),

  killTerminal: (id) =>
    ipcRenderer.invoke('terminal:kill', { id }),

  terminalShellAlone: (id) =>
    ipcRenderer.invoke('terminal:shell-alone', { id }),

  terminalBaselineReady: (id) =>
    ipcRenderer.invoke('terminal:baseline-ready', { id }),

  listWorkflows: (cwd) => ipcRenderer.invoke('workflow:list', { cwd }),
  readWorkflow: (cwd, id, scope) => ipcRenderer.invoke('workflow:read', { cwd, id, scope }),
  saveWorkflow: (cwd, workflow, fromScope) => ipcRenderer.invoke('workflow:save', { cwd, workflow, fromScope }),
  deleteWorkflow: (cwd, id, scope) => ipcRenderer.invoke('workflow:delete', { cwd, id, scope }),
  runWorkflow: (cwd, id, scope, inputs) => ipcRenderer.invoke('workflow:run', { cwd, id, scope, inputs }),
  cancelWorkflow: (runId) => ipcRenderer.invoke('workflow:cancel', { runId }),
  watchWorkflowProject: (cwd) => ipcRenderer.invoke('workflow:watch-project', { cwd }),
  onWorkflowRunEvent: (cb) => { const h = (_: unknown, e: import('../renderer/src/types').WorkflowRunEvent) => cb(e); ipcRenderer.on('workflow:run-event', h); return () => ipcRenderer.removeListener('workflow:run-event', h) },

  // `t` is the sampled key's wall-clock stamp (the echo trace, 1 printable key in 10). Only a stamped
  // write carries it; every other write sends exactly the payload it always did. `key` is the model
  // picker's hold on the terminal (§7.5); only the relaunch's own writes carry it.
  // A write the direct line takes carries no `t`: it never passes main, where the echo trace is kept.
  writeToTerminal: (id, data, t, key) => {
    if (directLine.write(id, data, key)) return
    ipcRenderer.send('terminal:write', {
      id,
      data,
      ...(t === undefined ? {} : { t }),
      ...(key ? { key } : {}),
    })
    directLine.wentViaMain(id)
  },

  resizeTerminal: (id, cols, rows) =>
    ipcRenderer.send('terminal:resize', { id, cols, rows }),
  setTerminalAnswerPalette: (id, palette) =>
    ipcRenderer.send(TERMINAL_ANSWERS_IPC.palette, { id, palette }),
  setTerminalAnswerAppMouse: (allow) =>
    ipcRenderer.send(TERMINAL_ANSWERS_IPC.appMouse, allow === true),

  // One shared listener for every pane (onTerminalDataFor), the all-terminal listener it always was (onTerminalData).
  onTerminalData: terminalData.onAll,
  onTerminalDataFor: terminalData.onFor,
  terminalDataStats: terminalData.stats,
  setTerminalBehind: (id, behind) => ipcRenderer.send('terminal:behind', { id, behind }),
  /** v1.55.0: a Claude session's first prompt, for the pane it runs in (early re-route). */
  onAgentFirstPrompt: (cb: (p: { terminalId: string; prompt: string; afterCompact?: boolean }) => void) => {
    const handler = (_e: unknown, p: { terminalId: string; prompt: string }) => cb(p)
    ipcRenderer.on('agent:first-prompt', handler)
    return () => ipcRenderer.removeListener('agent:first-prompt', handler)
  },
  // v1.59.0: this terminal's conversation is deep enough that a fresh session saves savingPct per turn. Status only
  // since AUTORELAY (1.63.6): the relay starts from onRelayContext (the context trigger, and a compaction).
  onAgentDepthOffer: (cb: (p: { terminalId: string; messages: number; savingPct: number }) => void) => {
    const handler = (_e: unknown, p: { terminalId: string; messages: number; savingPct: number }) => cb(p)
    ipcRenderer.on('agent:depth-offer', handler)
    return () => ipcRenderer.removeListener('agent:depth-offer', handler)
  },
  // AUTORELAY (1.63.6): this terminal's Claude session holds RELAY_CONTEXT_TOKENS of context at a clean turn end, or
  // (compacted) Claude wrote a compaction into its transcript.
  onRelayContext: (cb: (p: { terminalId: string; sessionId: string; context: number; compacted?: boolean }) => void) => {
    const handler = (_e: unknown, p: { terminalId: string; sessionId: string; context: number; compacted?: boolean }) => cb(p)
    ipcRenderer.on('relay:context', handler)
    return () => ipcRenderer.removeListener('relay:context', handler)
  },
  /** v1.56.0 per-message routing: the model a submitted message runs on, for its pane's chip. */
  onRouterMessage: (cb: (e: import('../shared/smartRoute').RouteEvent) => void) => {
    const handler = (_e: unknown, e: import('../shared/smartRoute').RouteEvent) => cb(e)
    ipcRenderer.on('router:message', handler)
    return () => ipcRenderer.removeListener('router:message', handler)
  },
  routerConfigure: (opts: { mode?: string; tuning?: unknown }) => ipcRenderer.invoke('router:configure', opts),
  routerHome: (opts: { terminalId: string; model: string }) => ipcRenderer.invoke('router:home', opts),
  /** v1.64.6: run this pane's next messages on `model` through the proxy; data false = restart the agent instead. */
  routerPickModel: (opts: { terminalId: string; model: string }) => ipcRenderer.invoke('router:pick-model', opts),
  /** v1.64.6: the API refused the model picked in a pane's Model menu (routerPickModel). */
  onRouterPinRefused: (cb: (p: { terminalId: string; model: string }) => void) => {
    const handler = (_e: unknown, p: { terminalId: string; model: string }) => cb(p)
    ipcRenderer.on('router:pin-refused', handler)
    return () => ipcRenderer.removeListener('router:pin-refused', handler)
  },
  routerLearn: (opts: { prompt: string; label: string }) => ipcRenderer.invoke('router:learn', opts),

  getAvailableShells: () =>
    ipcRenderer.invoke('shell:available'),

  readConfigFile: (filePath) =>
    ipcRenderer.invoke('config:read', { filePath }),

  writeConfigFile: (filePath, content) =>
    ipcRenderer.invoke('config:write', { filePath, content }),

  appendHistory: (terminalId, terminalName, command) =>
    ipcRenderer.send('history:append', { terminalId, terminalName, command }),

  searchHistory: (query) =>
    ipcRenderer.invoke('history:search', { query }),

  getHomedir: () =>
    ipcRenderer.invoke('fs:homedir'),

  getMcpConfigPath: () =>
    ipcRenderer.invoke('fs:mcp-config-path'),

  loadSession: () =>
    ipcRenderer.invoke('session:load'),

  saveSession: (data) =>
    ipcRenderer.send('session:save', data),

  noteLiveSession: (page) =>
    ipcRenderer.send('session:live', page),

  exportTerminal: (opts) =>
    ipcRenderer.invoke('terminal:export', opts),

  detectAgents: () =>
    ipcRenderer.invoke('agents:detect'),

  secondOpinion: (opts: { agent: string; model?: string; content: string }) =>
    ipcRenderer.invoke('agent:second-opinion', opts),

  // Per-provider model catalog. `getModelCatalog` is cheap and always resolves — the
  // main process holds a builtin (Claude-only) catalog from the first tick, so a picker
  // can render before discovery finishes. `onModelCatalogUpdated` then fires once the
  // launch-time refresh lands, and returns its own unsubscribe.
  getModelCatalog: () =>
    ipcRenderer.invoke('models:catalog'),

  refreshModelCatalog: () =>
    ipcRenderer.invoke('models:refresh-catalog'),

  onModelCatalogUpdated: (cb) => {
    const handler = (_e: unknown, catalog: ModelCatalog) => cb(catalog)
    ipcRenderer.on('models:catalog-updated', handler)
    return () => { ipcRenderer.removeListener('models:catalog-updated', handler) }
  },

  pickDirectory: (defaultPath?: string) =>
    ipcRenderer.invoke('dialog:pick-directory', { defaultPath }),

  openPath: (path: string) =>
    ipcRenderer.invoke('shell:open-path', { path }),

  collectDiagnostics: () =>
    ipcRenderer.invoke('diagnostics:collect'),

  openExternal: (url: string) =>
    ipcRenderer.invoke('shell:open-external', { url }),

  completionPathEntries: (dirPath) =>
    ipcRenderer.invoke('completion:path-entries', { dirPath }),

  completionPathCommands: () =>
    ipcRenderer.invoke('completion:path-commands'),

  completionEnvVars: () =>
    ipcRenderer.invoke('completion:env-vars'),

  getTerminalStatus: (terminalId, fallbackCwd) =>
    ipcRenderer.invoke('terminal:status', { terminalId, fallbackCwd }),

  getGitInfo: (cwd) =>
    ipcRenderer.invoke('terminal:git-info', { cwd }),

  getGitDiff: (cwd) =>
    ipcRenderer.invoke('terminal:git-diff', { cwd }),

  // The reply's nextOffset tells the router how far main's copy of the stream has reached (terminalDataRouter.ts).
  readTerminalBuffer: (terminalId, fromOffset) =>
    ipcRenderer.invoke('terminal:read-buffer', { terminalId, fromOffset }).then((res) => {
      const next = res?.success ? res.data?.nextOffset : undefined
      if (typeof next === 'number') terminalData.noteReplay(terminalId, next)
      return res
    }),

  clearTerminalBuffer: (terminalId) =>
    ipcRenderer.invoke('terminal:clear', { terminalId }),

  // App log (the app's own behind-the-scenes output, not a terminal's)
  readAppLog: (limit) =>
    ipcRenderer.invoke('app-log:read', { limit }),
  clearAppLog: () =>
    ipcRenderer.invoke('app-log:clear'),
  appLogPath: () =>
    ipcRenderer.invoke('app-log:path'),
  writeAppLog: (level, message) =>
    ipcRenderer.send('app-log:append', { level, message }),
  reportStartupPainted: (report) =>
    ipcRenderer.send('startup:painted', report),

  // Git operations
  gitFindRoot: (cwd) =>
    ipcRenderer.invoke('git:find-root', { cwd }),
  gitStatusParsed: (cwd) =>
    ipcRenderer.invoke('git:status-parsed', { cwd }),
  gitStage: (cwd, files) =>
    ipcRenderer.invoke('git:stage', { cwd, files }),
  gitUnstage: (cwd, files) =>
    ipcRenderer.invoke('git:unstage', { cwd, files }),
  gitCommit: (cwd, message) =>
    ipcRenderer.invoke('git:commit', { cwd, message }),
  gitPull: (cwd) =>
    ipcRenderer.invoke('git:pull', { cwd }),
  gitPush: (cwd) =>
    ipcRenderer.invoke('git:push', { cwd }),
  gitFileDiff: (cwd, file) =>
    ipcRenderer.invoke('git:file-diff', { cwd, file }),

  // Changes rail. Additive rather than widening gitFileDiff: that bridge's payload
  // shape is asserted structurally in preload.test.ts, so a third key would fail it.
  gitChanges: (cwd) =>
    ipcRenderer.invoke('git:changes', { cwd }),
  gitChangeCounts: (cwd) =>
    ipcRenderer.invoke('git:change-counts', { cwd }),
  // Watch, rather than poll. Main resolves `cwd` to a repo root and returns it; the change events
  // below carry that root, so a panel matches by path prefix rather than by exact directory.
  gitWatch: (cwd) => ipcRenderer.invoke('git:watch', { cwd }),
  gitUnwatch: (cwd) => ipcRenderer.invoke('git:unwatch', { cwd }),
  onGitTreeChanged: (cb: (data: { root: string }) => void) => {
    const handler = (_: Electron.IpcRendererEvent, data: { root: string }) => cb(data)
    ipcRenderer.on('git:tree-changed', handler)
    return () => ipcRenderer.removeListener('git:tree-changed', handler)
  },
  gitChangeDiff: (cwd, file, mode) =>
    ipcRenderer.invoke('git:change-diff', { cwd, file, mode }),
  // Unpushed commits are the other half of what makes the sidebar dot pulse, and the
  // half the rail used to have no rows for.
  gitUnpushed: (cwd) =>
    ipcRenderer.invoke('git:unpushed', { cwd }),
  gitCommitDiff: (cwd, sha) =>
    ipcRenderer.invoke('git:commit-diff', { cwd, sha }),
  coverageForFile: (cwd, file) =>
    ipcRenderer.invoke('coverage:for-file', { cwd, file }),

  // Swarm Review
  gitRevParseHead: (cwd) =>
    ipcRenderer.invoke('git:rev-parse-head', { cwd }),
  gitDiffRange: (cwd, from, to) =>
    ipcRenderer.invoke('git:diff-range', { cwd, from, to }),
  gitFilesInRange: (cwd, from, to) =>
    ipcRenderer.invoke('git:files-in-range', { cwd, from, to }),
  gitApplyPatch: (cwd, patch, reverse) =>
    ipcRenderer.invoke('git:apply-patch', { cwd, patch, reverse }),
  gitCheckoutFile: (cwd, sha, files) =>
    ipcRenderer.invoke('git:checkout-file', { cwd, sha, files }),
  gitResetHard: (cwd, sha) =>
    ipcRenderer.invoke('git:reset-hard', { cwd, sha }),
  gitCommitAll: (cwd, message) =>
    ipcRenderer.invoke('git:commit-all', { cwd, message }),
  swarmRunCommand: (cwd, command) =>
    ipcRenderer.invoke('swarm:run-command', { cwd, command }),

  // Workspace trust
  workspaceIsTrusted: (cwd) =>
    ipcRenderer.invoke('workspace:is-trusted', { cwd }),
  workspaceTrust: (cwd) =>
    ipcRenderer.invoke('workspace:trust', { cwd }),
  workspaceRevokeTrust: (cwd) =>
    ipcRenderer.invoke('workspace:revoke-trust', { cwd }),
  workspaceListTrusted: () =>
    ipcRenderer.invoke('workspace:list-trusted'),
  // Seed Claude Code's own trust config for a folder, so its trust dialog never opens.
  claudeTrustWorkspace: (cwd, accountId) =>
    ipcRenderer.invoke('claude:trust-workspace', { cwd, ...(accountId ? { accountId } : {}) }),

  // Shared swarm memory (RAG)
  memoryWrite: (input) => ipcRenderer.invoke('memory:write', input),
  memorySearch: (opts) => ipcRenderer.invoke('memory:search', opts),
  memoryList: (opts) => ipcRenderer.invoke('memory:list', opts ?? {}),
  memoryActivity: (opts) => ipcRenderer.invoke('memory:activity', opts ?? {}),
  memoryReleaseSupersedes: (id) => ipcRenderer.invoke('memory:release-supersedes', id),
  memoryDelete: (id) => ipcRenderer.invoke('memory:delete', id),
  memoryCount: () => ipcRenderer.invoke('memory:count'),
  memoryClear: () => ipcRenderer.invoke('memory:clear'),
  memoryStats: () => ipcRenderer.invoke('memory:stats'),
  memoryMetrics: () => ipcRenderer.invoke('memory:metrics'),
  memoryGraphSample: (limit?: number) => ipcRenderer.invoke('memory:graph-sample', { limit }),
  memoryIngestConversations: () => ipcRenderer.invoke('memory:ingest-conversations'),
  memoryIngestCode: (repoRoot: string) => ipcRenderer.invoke('memory:ingest-code', { repoRoot }),
  // Native code graph (structural)
  codeGraphStats: () => ipcRenderer.invoke('code-graph:stats'),
  codeGraphSearch: (query: string, limit?: number) => ipcRenderer.invoke('code-graph:search', { query, limit }),
  codeGraphExplore: (query: string) => ipcRenderer.invoke('code-graph:explore', { query }),
  codeGraphImpact: (name: string) => ipcRenderer.invoke('code-graph:impact', { name }),
  codeGraphCallers: (name: string) => ipcRenderer.invoke('code-graph:callers', { name }),
  codeGraphBuild: (repoRoot: string) => ipcRenderer.invoke('code-graph:build', { repoRoot }),
  // Lumopolis (the world view): compiled in a utility process; main pushes progress and updates.
  worldGet: (root: string) => ipcRenderer.invoke('world:get', { root }),
  worldCompile: (root: string) => ipcRenderer.invoke('world:compile', { root }),
  worldRelayout: (root: string) => ipcRenderer.invoke('world:relayout', { root }),
  worldSettingsGet: () => ipcRenderer.invoke('world:settings-get'),
  // The cloud layer: off until the person turns it on from the screen that lists its commands; each command follows a press.
  worldCloudInfo: (root: string) => ipcRenderer.invoke('world:cloud-info', { root }),
  worldCloudOn: (cloud: string, on: boolean) => ipcRenderer.invoke('world:cloud-on', { cloud, on }),
  worldCloudChoices: (req: { cloud: string; account?: string; region?: string }) => ipcRenderer.invoke('world:cloud-choices', req),
  worldCloudRefresh: (req: { root: string; cloud?: string; account?: string; region?: string; groups?: string[] }) => ipcRenderer.invoke('world:cloud-refresh', req),
  worldCloudCancel: (root: string) => ipcRenderer.invoke('world:cloud-cancel', { root }),
  worldHandCamera: (on: boolean) => ipcRenderer.invoke('world:hand-camera', { on }),
  worldSettingsSet: (patch: { worldLabelling?: boolean; worldSpeakAnswers?: boolean; worldAnswerLocal?: boolean; worldWakeWord?: boolean; worldCiResults?: boolean; worldAgent?: 'claude' | 'codex' | 'gemini'; worldOpened?: boolean; worldHintDismissed?: boolean; showFrameRate?: boolean; quality?: 'auto' | 'high' | 'low' | 'flat'; handControl?: boolean }) => ipcRenderer.invoke('world:settings-set', patch),
  // "Hey Lumo": 80 ms frames of 16 kHz audio while the microphone is open and the setting is on; main drops them with the setting off.
  wakeFrame: (frame: Int16Array) => ipcRenderer.send('wake:frame', frame),
  wakeStop: () => ipcRenderer.send('wake:stop'),
  onWakeDetected: (cb: () => void) => {
    const handler = (): void => cb()
    ipcRenderer.on('wake:detected', handler)
    return () => ipcRenderer.removeListener('wake:detected', handler)
  },
  onWakeState: (cb: (state: string) => void) => {
    const handler = (_e: unknown, state: unknown): void => cb(String(state))
    ipcRenderer.on('wake:state', handler)
    return () => ipcRenderer.removeListener('wake:state', handler)
  },
  worldAsk: (req) => ipcRenderer.invoke('world:ask', req),
  worldAskCancel: (askId: string) => ipcRenderer.invoke('world:ask-cancel', { askId }),
  worldDesignDraft: (description: string, cancelKey?: string, model?: string) => ipcRenderer.invoke('world:design-draft', { description, ...(cancelKey === undefined ? {} : { cancelKey }), ...(model === undefined ? {} : { model }) }),
  worldDesignRefine: (key: string, message: string, summary: string, model?: string) => ipcRenderer.invoke('world:design-refine', { key, message, summary, ...(model === undefined ? {} : { model }) }),
  worldDesignCancel: (key: string) => ipcRenderer.invoke('world:design-cancel', { key }),
  worldDesignConfirm: (key: string, id: string) => ipcRenderer.invoke('world:design-confirm', { key, id }),
  worldDesignGet: (key: string) => ipcRenderer.invoke('world:design-get', { key }),
  worldSourcesList: () => ipcRenderer.invoke('world:sources-list'),
  worldMapProject: (root: string) => ipcRenderer.invoke('world:map-project', { root }),
  // The `lumopolis` shell command's OSC 7377 payload, from terminal terminalId's own output: main checks it and answers the folder.
  worldTerminalOpen: (args: { terminalId: string; payload: string; cwd?: string }) => ipcRenderer.invoke('world:terminal-open', args),
  worldTerminalTypable: (terminalId: string) => ipcRenderer.invoke('world:terminal-typable', { terminalId }),
  worldOpenFolder: () => ipcRenderer.invoke('world:open-folder'),
  worldPickFolder: () => ipcRenderer.invoke('world:pick-folder'),
  // `access` is how the person chose to sign in; a token travels only in this one request.
  worldClone: (url: string, ref?: string, access?: import('../shared/world/repoAccess').RepoAccess) =>
    ipcRenderer.invoke('world:clone', { url, ...(ref === undefined ? {} : { ref }), ...(access === undefined ? {} : { access }) }),
  worldCloneCancel: (url: string, ref?: string) => ipcRenderer.invoke('world:clone-cancel', ref === undefined ? { url } : { url, ref }),
  worldUpdateCancel: (key: string) => ipcRenderer.invoke('world:update-cancel', { key }),
  worldCompileCancel: (root: string) => ipcRenderer.invoke('world:compile-cancel', { root }),
  worldRemoveSource: (key: string) => ipcRenderer.invoke('world:remove-source', { key }),
  worldAnnotate: (key: string, itemId: string, text: string) => ipcRenderer.invoke('world:annotate', { key, itemId, text }),
  worldTouchSource: (key: string) => ipcRenderer.invoke('world:touch-source', { key }),
  worldUpdateSource: (key: string, access?: import('../shared/world/repoAccess').RepoAccess) =>
    ipcRenderer.invoke('world:update-source', access === undefined ? { key } : { key, access }),
  worldBuildIt: (req: { key: string; root: string; agent: string; confirmNonEmpty?: boolean }) => ipcRenderer.invoke('world:build-it', req),
  // Lumopolis export: the renderer names the world (a folder or a design key); main loads, titles and saves it.
  worldExportInfo: (req: { root?: string; designKey?: string }) => ipcRenderer.invoke('world:export-info', req),
  worldExportAiInfo: () => ipcRenderer.invoke('world:export-ai-info'),
  worldExport: (req: { exportId: string; root?: string; designKey?: string; smart: boolean; proposalId?: string; pageAi?: boolean }) => ipcRenderer.invoke('world:export', req),
  worldExportCancel: (exportId: string) => ipcRenderer.invoke('world:export-cancel', { exportId }),
  worldDocument: (req: { documentId?: string; root?: string; designKey?: string; title: string; picturePng?: string }) => ipcRenderer.invoke('world:document', req),
  worldDocumentCancel: (documentId: string) => ipcRenderer.invoke('world:document-cancel', { documentId }),
  worldShowFile: (path: string) => ipcRenderer.invoke('world:show-file', { path }),
  worldOpenFile: (path: string) => ipcRenderer.invoke('world:open-file', { path }),
  onWorldExportProgress: (cb) => { const h = (_: unknown, e: import('../shared/world/types').WorldExportProgressEvent) => cb(e); ipcRenderer.on('world:export-progress', h); return () => ipcRenderer.removeListener('world:export-progress', h) },
  onWorldProgress: (cb) => { const h = (_: unknown, e: import('../shared/world/types').WorldProgressEvent) => cb(e); ipcRenderer.on('world:progress', h); return () => ipcRenderer.removeListener('world:progress', h) },
  // The natural voice (package TALK): status, start/stop of its process, speak/stop, and its pushes (audio pieces, state).
  voiceStatus: () => ipcRenderer.invoke('voice:status'),
  voiceWarm: () => ipcRenderer.invoke('voice:warm'),
  voiceSpeak: (id: number, text: string, voice?: 'female' | 'male') => ipcRenderer.invoke('voice:speak', { id, text, ...(voice ? { voice } : {}) }),
  voiceStop: (id?: number) => ipcRenderer.invoke('voice:stop', id === undefined ? {} : { id }),
  voiceRelease: () => ipcRenderer.invoke('voice:release'),
  // BRAIN: the on-device answerer. Warm starts it ahead of a question; release ends it when the world closes.
  brainStatus: () => ipcRenderer.invoke('brain:status'),
  brainWarm: () => ipcRenderer.invoke('brain:warm'),
  brainRelease: () => ipcRenderer.invoke('brain:release'),
  onVoiceEvent: (cb) => { const h = (_: unknown, e: import('../shared/voice/protocol').VoiceEvent) => cb(e); ipcRenderer.on('voice:event', h); return () => ipcRenderer.removeListener('voice:event', h) },
  onWorldUpdated: (cb) => { const h = (_: unknown, e: import('../shared/world/types').WorldUpdatedEvent) => cb(e); ipcRenderer.on('world:updated', h); return () => ipcRenderer.removeListener('world:updated', h) },
  // Brain export / import (portable .zip)
  brainExport: () => ipcRenderer.invoke('brain:export'),
  brainImport: () => ipcRenderer.invoke('brain:import'),
  memoryBuildPrimer: (query: string, limit?: number, cwd?: string) => ipcRenderer.invoke('memory:build-primer', { query, limit, cwd }),
  memoryPreparePrimerFile: (query: string, cwd?: string, accountId?: string) => ipcRenderer.invoke('memory:prepare-primer-file', { query, cwd, accountId }),
  // AUTORELAY (1.63.6): the automatic fresh session (main/relayMain.ts).
  // With a pane: also whether main follows that pane's Claude transcript (T4 run 6).
  relayReady: (accountId?: string, terminalId?: string) => terminalId === undefined ? ipcRenderer.invoke('relay:ready', accountId) : ipcRenderer.invoke('relay:ready', accountId, terminalId),
  relayBusy: (terminalId: string) => ipcRenderer.invoke('relay:busy', terminalId),
  relayPrepare: (terminalId: string, memoryId: string, oldSessionId: string | null, askedAt: number) => ipcRenderer.invoke('relay:prepare', terminalId, memoryId, oldSessionId, askedAt),
  relayWrite: (terminalId: string, oldSessionId: string, askedAt: number) => ipcRenderer.invoke('relay:write', terminalId, oldSessionId, askedAt),
  relayReceipt: (terminalId: string, nonce: string) => ipcRenderer.invoke('relay:receipt', terminalId, nonce),
  relayCancel: (terminalId: string, reason: string) => ipcRenderer.invoke('relay:cancel', terminalId, reason),
  relayKeep: (terminalId: string, nonce: string) => ipcRenderer.invoke('relay:keep', terminalId, nonce),
  memoryPrepareCodexContext: (cwd: string, accountId?: string) =>
    ipcRenderer.invoke('memory:prepare-codex-context', { cwd, ...(accountId ? { accountId } : {}) }),
  // Agent integration: consent-gated writes into Claude Code / Codex / Gemini configs.
  agentIntegrationStatus: () => ipcRenderer.invoke('agents:integration-status'),
  agentIntegrationMemoryHook: () => ipcRenderer.invoke('agents:integration-memory-hook'),
  agentIntegrationSet: (req) => ipcRenderer.invoke('agents:integration-set', req),
  agentFolderTrustAllowed: (terminalId: string, fallbackCwd: string) =>
    ipcRenderer.invoke('agents:folder-trust-allowed', { terminalId, fallbackCwd }),
  agentRemoveCodexHomeTrust: (accountId?: string) =>
    (accountId ? ipcRenderer.invoke('agents:remove-codex-home-trust', { accountId }) : ipcRenderer.invoke('agents:remove-codex-home-trust')),
  tokenSavingsGetSettings: () => ipcRenderer.invoke('tokenSavings:get-settings'),
  tokenSavingsSetSettings: (p: { enabled?: boolean; wireProxy?: boolean; mode?: string; steering?: boolean; thinkingCap?: number; adaptiveSteering?: boolean; floorControl?: boolean; prefixDecay?: boolean; firstSightElision?: 'late' | 'legacy'; contextCap?: number }) => ipcRenderer.invoke('tokenSavings:set-settings', p),
  tokenSavingsGetReceipt: () => ipcRenderer.invoke('tokenSavings:get-receipt'),
  tokenSavingsGetProxyReceipt: () => ipcRenderer.invoke('tokenSavings:get-proxy-receipt'),
  /** Whether the wire proxy is on, running, stepped aside for the user's own routing, and at which tier. */
  tokenSavingsGetProxyStatus: () => ipcRenderer.invoke('tokenSavings:get-proxy-status'),
  /** Both compression layers summed, give-backs subtracted once — the number the UI shows. */
  tokenSavingsGetUnifiedReceipt: () => ipcRenderer.invoke('tokenSavings:get-unified-receipt'),
  tokenSavingsGetElisionHealth: () => ipcRenderer.invoke('tokenSavings:get-elision-health'),
  /** Vector count + what they cost as float32 vs int8. A one-shot read (tab open / Refresh) —
   *  it carries no process health and must never be put on a timer. */
  memoryHostStatus: () => ipcRenderer.invoke('memory:host-status'),
  memoryGetVectorRam: () => ipcRenderer.invoke('memory:get-vector-ram'),
  /** Flip int8 quantization and rebuild the packed store. Lossless both ways — disk keeps floats. */
  memorySetVectorQuantize: (value: boolean) => ipcRenderer.invoke('memory:set-vector-quantize', { value }),
  memoryGetPrimerLimit: () => ipcRenderer.invoke('memory:get-primer-limit'),
  memorySetPrimerLimit: (value: number) => ipcRenderer.invoke('memory:set-primer-limit', { value }),
  memoryGetLearnConversations: () => ipcRenderer.invoke('memory:get-learn-conversations'),
  memorySetLearnConversations: (value: boolean) => ipcRenderer.invoke('memory:set-learn-conversations', { value }),
  memoryGetDistillHaiku: () => ipcRenderer.invoke('memory:get-distill-haiku'),
  memorySetDistillHaiku: (value: boolean) => ipcRenderer.invoke('memory:set-distill-haiku', { value }),
  memoryGetRerankSearch: () => ipcRenderer.invoke('memory:get-rerank-search'),
  memorySetRerankSearch: (value: boolean) => ipcRenderer.invoke('memory:set-rerank-search', { value }),
  // Claude Code's saved notes (claudeNotesIpc.ts): the two switches, what was imported, and the undo.
  memoryGetNotesSettings: () => ipcRenderer.invoke('memory:get-notes-settings'),
  memorySetNotesSettings: (p: { indexClaudeNotes?: boolean; shareNotesAcrossProjects?: boolean }) => ipcRenderer.invoke('memory:set-notes-settings', p),
  memoryRemoveImportedNotes: () => ipcRenderer.invoke('memory:remove-imported-notes'),
  // The record of what memory did (memoryAuditIpc.ts): how big it is, and clearing it.
  memoryAuditSize: () => ipcRenderer.invoke('memory:audit-size'),
  memoryClearAudit: () => ipcRenderer.invoke('memory:audit-clear'),
  memoryReflectSession: (terminalId: string, cwd: string, agent: string) => ipcRenderer.invoke('memory:reflect-session', { terminalId, cwd, agent }),
  memorySyncStatus: () => ipcRenderer.invoke('memory:sync-status'),
  memorySetSyncDir: (dir: string | null) => ipcRenderer.invoke('memory:set-sync-dir', { dir }),
  memoryChooseSyncDir: () => ipcRenderer.invoke('memory:choose-sync-dir'),
  memorySetSyncPassphrase: (passphrase: string) => ipcRenderer.invoke('memory:set-sync-passphrase', { passphrase }),
  memoryDisableSyncEncryption: () => ipcRenderer.invoke('memory:disable-sync-encryption'),
  memoryEnableLocalEncryption: () => ipcRenderer.invoke('memory:enable-local-encryption'), // WP-F
  memoryDisableEncryption: () => ipcRenderer.invoke('memory:disable-encryption'), // WP-F
  memoryStartNewKey: () => ipcRenderer.invoke('memory:start-new-key'), // the only way past a LOCKED brain

  // Test-only (inert in production — handlers registered only under NODE_ENV=test):
  // feed synthetic terminal output and read back raw terminal writes, so e2e can
  // exercise the compaction re-prime end to end through onTerminalData.
  __testTerminalData: (id: string, data: string) => ipcRenderer.invoke('terminal:__test_data', { id, data }),
  __testTerminalWrites: () => ipcRenderer.invoke('terminal:__test_writes'),

  // Telemetry consent — main owns it (it gates Sentry, updater reports, events
  // and the launch ping); the renderer reads it and sends the user's changes.
  telemetryGetConsent: () =>
    ipcRenderer.invoke('telemetry:get-consent'),
  telemetrySetConsent: (choice: { crash?: boolean; usage?: boolean }) =>
    ipcRenderer.invoke('telemetry:set-consent', choice),
  recordTelemetryEvent: (name: string, props?: Record<string, unknown>) =>
    ipcRenderer.invoke('telemetry:record-event', { name, props }),

  getAppVersion: () => ipcRenderer.invoke('app:get-version'),
  getMcpPort: () => ipcRenderer.invoke('mcp:get-port'),

  // Static platform facts, read SYNCHRONOUSLY at preload load so the renderer has
  // windowsPty before it constructs the first xterm Terminal (the option must be
  // set at construction). Tiny one-shot payload from main; falls back to a safe
  // default when the channel is unavailable (e.g. unit tests with no sendSync).
  // The fallback runs only when sendSync is unavailable (tests, a stubbed bridge), so it states
  // what is actually known rather than guessing: empty homedir, like its null windowsPty sibling,
  // means "unknown", and normalizeShellPath reads an absent homedir as "leave the tilde alone".
  // Deliberately not os.homedir() — importing node into preload breaks under sandbox: true.
  platformInfo: (ipcRenderer.sendSync?.('app:platform-info-sync') as PlatformInfo | undefined)
    ?? { platform: process.platform, windowsPty: null, homedir: '' },

  // Whether the launch intro may play this time. Main decides once per process (first start, not an
  // update restart); read once here, so a stubbed bridge with no sendSync reads as "off".
  launchIntro: ipcRenderer.sendSync?.('launch-intro:should-play') === true,

  listAISessions: () => ipcRenderer.invoke('aiSessions:list'),
  digestAISession: (filePath: string) => ipcRenderer.invoke('aiSessions:digest', filePath),
  readActiveConversation: (cwd: string, agentType: string) =>
    ipcRenderer.invoke('conversation:read-active', { cwd, agentType }),

  // Clipboard — native Electron clipboard via main, so the terminal context menu
  // works regardless of renderer focus. navigator.clipboard is focus/permission
  // gated and silently rejects when called from a menu-button click.
  clipboardWriteText: (text: string) => ipcRenderer.invoke('clipboard:write-text', { text }),
  clipboardReadText: () => ipcRenderer.invoke('clipboard:read-text'),
  clipboardWriteRich: (text: string, html: string) => ipcRenderer.invoke('clipboard:write-rich', { text, html }),

  // Where a dropped file lives on disk ('' for one that isn't on disk). Electron 32 removed
  // `File.path`, which is what the terminal's drop handler used to read.
  getPathForFile: (file: File) => webUtils.getPathForFile(file),

  // Voice (Groq cloud STT). The API key stays in main (OS keychain) — these only
  // push the key one-way into main, read back a masked status, or send PCM out.
  groqValidateKey: (key: string) => ipcRenderer.invoke('groq:validate-key', { key }),
  groqSetApiKey: (key: string) => ipcRenderer.invoke('groq:set-api-key', { key }),
  groqGetKeyStatus: () => ipcRenderer.invoke('groq:get-key-status'),
  groqClearApiKey: () => ipcRenderer.invoke('groq:clear-api-key'),
  voiceTranscribe: (pcm: Float32Array, model?: string) => ipcRenderer.invoke('voice:transcribe', { pcm, model }),

  mcpInventory: () => ipcRenderer.invoke('mcp:inventory'),
  mcpGatewayServers: () => ipcRenderer.invoke('mcp:gateway-servers'),
  mcpGatewayAddServer: (spec: McpServerSpecView) => ipcRenderer.invoke('mcp:gateway-add-server', { spec }),
  mcpGatewayRemoveServer: (id: string) => ipcRenderer.invoke('mcp:gateway-remove-server', { id }),
  mcpGatewayPolicy: () => ipcRenderer.invoke('mcp:gateway-policy'),
  mcpGatewaySetPolicy: (policy: McpGatewayPolicyView) => ipcRenderer.invoke('mcp:gateway-set-policy', { policy }),
  mcpGatewayTest: (id: string) => ipcRenderer.invoke('mcp:gateway-test', { id }),

  // Settings ▸ Processes. Main re-scans before a kill and refuses any target that changed.
  processesScanStuck: () => ipcRenderer.invoke('processes:scan-stuck'),
  processesCancelScan: () => ipcRenderer.invoke('processes:cancel-scan'),
  processesKillStuck: (targets, opts) =>
    ipcRenderer.invoke('processes:kill-stuck', { targets, stuckOnly: opts?.stuckOnly === true }),
}

contextBridge.exposeInMainWorld('termpolis', api)

// E2E switches. The renderer has no `process` of its own (contextIsolation on,
// nodeIntegration off), so lib/testAgents.ts could never see these and every UI-driven
// agent launch under test quietly ran the REAL claude/codex at full delays. Ferried here
// as plain booleans — they are read-only and mean nothing outside a test run.
contextBridge.exposeInMainWorld('termpolisTestFlags', {
  agents: process.env.TERMPOLIS_TEST_AGENTS === '1',
  timing: process.env.TERMPOLIS_TEST_TIMING === '1',
  promptTrace: process.env.TERMPOLIS_TEST_PROMPT_TRACE === '1',
  worldProbe: process.env.TERMPOLIS_TEST_WORLD_PROBE === '1',
  echoNudgeProbe: process.env.TERMPOLIS_TEST_ECHO_NUDGE_PROBE === '1',
  // Only in a test run: it holds the first load of the Lumopolis chunk forever (OF-3).
  worldHang: process.env.NODE_ENV === 'test' && process.env.TERMPOLIS_TEST_WORLD_HANG === '1',
  webglProbe: process.env.TERMPOLIS_TEST_WEBGL_PROBE === '1',
  // Only in a test run: the launch intro's own end (its timeline and hard cap) waits for a release (LaunchIntro.tsx).
  introHold: process.env.NODE_ENV === 'test' && process.env.TERMPOLIS_TEST_INTRO_HOLD === '1',
})

// E2E only (SHELLFLAKE :425): the raw console list of a terminal (pids, never names), for the shellAlone e2e. Exposed only
// in a test run that asks for it, the same two switches main registers its channel on (src/main/consoleListTestIpc.ts).
if (process.env.NODE_ENV === 'test' && process.env.TERMPOLIS_TEST_CONSOLE_LIST === '1') {
  contextBridge.exposeInMainWorld('termpolisTestConsole', {
    list: (id: string) => ipcRenderer.invoke('test:console-list', { id }),
  })
}

contextBridge.exposeInMainWorld('windowControls', {
  minimize: () => ipcRenderer.send('window:minimize'),
  maximize: () => ipcRenderer.send('window:maximize'),
  close: () => ipcRenderer.send('window:close'),
  /** Whether the window can be seen, each time it is minimised, hidden, restored or shown. Returns an unsubscribe. */
  onShown: (cb: (shown: boolean) => void) => {
    const handler = (_e: unknown, shown: boolean): void => cb(shown === true)
    ipcRenderer.on('window:shown', handler)
    return () => ipcRenderer.removeListener('window:shown', handler)
  },
})

// Global hotkey listeners from main process
contextBridge.exposeInMainWorld('globalEvents', {
  onNewTerminal: (cb: () => void) => {
    const handler = () => cb()
    ipcRenderer.on('global:new-terminal', handler)
    return () => ipcRenderer.removeListener('global:new-terminal', handler)
  },
  onToggleSwarm: (cb: () => void) => {
    const handler = () => cb()
    ipcRenderer.on('global:toggle-swarm', handler)
    return () => ipcRenderer.removeListener('global:toggle-swarm', handler)
  },
  onConfirmClose: (cb: () => void) => {
    const handler = () => cb()
    ipcRenderer.on('app:confirm-close', handler)
    return () => ipcRenderer.removeListener('app:confirm-close', handler)
  },
  forceClose: () => ipcRenderer.send('app:force-close'),
})

// Swarm orchestration API
contextBridge.exposeInMainWorld('swarmAPI', {
  getMessages: () => ipcRenderer.invoke('swarm:messages'),
  getTasks: () => ipcRenderer.invoke('swarm:tasks'),
  sendMessage: (from: string, to: string, type: string, content: string) =>
    ipcRenderer.invoke('swarm:send-message', { from, to, type, content }),
  createTask: (title: string, description: string, createdBy: string, assignTo?: string) =>
    ipcRenderer.invoke('swarm:create-task', { title, description, createdBy, assignTo }),
  updateTask: (taskId: string, status: string, result?: string) =>
    ipcRenderer.invoke('swarm:update-task', { taskId, status, result }),
  clear: () => ipcRenderer.invoke('swarm:clear'),
})

// Context pins — per-project user-pinned snippets
contextBridge.exposeInMainWorld('contextPins', {
  list: (cwd: string) => ipcRenderer.invoke('contextPins:list', { cwd }),
  add: (cwd: string, input: { label: string; body: string; source?: string; tags?: string[] }) =>
    ipcRenderer.invoke('contextPins:add', { cwd, input }),
  update: (cwd: string, id: string, patch: { label?: string; body?: string; source?: string; tags?: string[] }) =>
    ipcRenderer.invoke('contextPins:update', { cwd, id, patch }),
  remove: (cwd: string, id: string) =>
    ipcRenderer.invoke('contextPins:remove', { cwd, id }),
  clear: (cwd: string) => ipcRenderer.invoke('contextPins:clear', { cwd }),
})

// Agent activity event bus (live feed + query)
contextBridge.exposeInMainWorld('agentActivity', {
  query: (filter?: unknown) => ipcRenderer.invoke('agentActivity:query', { filter }),
  stats: () => ipcRenderer.invoke('agentActivity:stats'),
  attachWatcher: (terminalId: string, cwd: string, agentType: string, sessionId?: string) =>
    ipcRenderer.invoke('agentWatcher:attach', { terminalId, cwd, agentType, sessionId }),
  detachWatcher: (terminalId: string) =>
    ipcRenderer.invoke('agentWatcher:detach', { terminalId }),
  onEvent: (cb: (event: unknown) => void) => {
    const handler = (_: Electron.IpcRendererEvent, event: unknown) => cb(event)
    ipcRenderer.on('agentActivity:event', handler)
    return () => ipcRenderer.removeListener('agentActivity:event', handler)
  },
  // Test-only: drive a synthetic event through the real bus. Inert in production —
  // the main-side handler is registered only under NODE_ENV=test.
  __testPublish: (event: unknown) => ipcRenderer.invoke('agentActivity:__test_publish', { event }),
})

// Auto-updater — status + install trigger for the update banner in the renderer.
contextBridge.exposeInMainWorld('updater', {
  getStatus: () => ipcRenderer.invoke('updater:status'),
  check: () => ipcRenderer.invoke('updater:check'),
  quitAndInstall: () => ipcRenderer.invoke('updater:quit-and-install'),
  onState: (cb: (state: unknown) => void) => {
    const handler = (_: Electron.IpcRendererEvent, state: unknown) => cb(state)
    ipcRenderer.on('updater:state', handler)
    return () => ipcRenderer.removeListener('updater:state', handler)
  },
})

// Safe Import — bring in a third-party skill/plugin, PROVE it is safe and local-only
// (static scan for exfiltration / code-exec / injection), then wire it into the agents.
// The scan streams progress so the UI can show a real percentage, not a fake spinner.
contextBridge.exposeInMainWorld('safeImport', {
  scan: () => ipcRenderer.invoke('safeImport:scan'),
  approveInstall: (targets: string[]) => ipcRenderer.invoke('safeImport:approve-install', { targets }),
  list: () => ipcRenderer.invoke('safeImport:list'),
  revoke: (id: string) => ipcRenderer.invoke('safeImport:revoke', { id }),
  onProgress: (cb: (p: { pct: number; stage: string }) => void) => {
    const handler = (_e: unknown, p: { pct: number; stage: string }): void => cb(p)
    ipcRenderer.on('safeImport:progress', handler)
    return () => ipcRenderer.removeListener('safeImport:progress', handler)
  },
})

// AI Security Center — outbound-data controls (redaction, audit, agent facts).
contextBridge.exposeInMainWorld('aiSecurity', {
  getStatus: () => ipcRenderer.invoke('aiSecurity:get-status'),
  setAudit: (value: boolean) => ipcRenderer.invoke('aiSecurity:set-audit', { value }),
  setStrictGemini: (value: boolean) => ipcRenderer.invoke('aiSecurity:set-strict-gemini', { value }),
  setCommitShield: (value: boolean) => ipcRenderer.invoke('aiSecurity:set-commit-shield', { value }),
  // Commit Shield git hooks — what makes the shield cover git typed into a terminal, not
  // just the git ops Termpolis runs itself.
  gitHooksList: () => ipcRenderer.invoke('gitHooks:list'),
  gitHooksInstall: (cwd?: string) => ipcRenderer.invoke('gitHooks:install', { cwd }),
  gitHooksUninstall: (cwd: string) => ipcRenderer.invoke('gitHooks:uninstall', { cwd }),
  setEgressGuard: (value: boolean) => ipcRenderer.invoke('aiSecurity:set-egress-guard', { value }),
  setMemoryScrub: (value: boolean) => ipcRenderer.invoke('aiSecurity:set-memory-scrub', { value }),
  scan: (text: string) => ipcRenderer.invoke('aiSecurity:scan', { text }),
  /** The Commit Shield tried to scan and COULD NOT — the git op was allowed through UNSCANNED.
   *  Fail-open is deliberate (git must never wedge), but it must never be fail-SILENT: a control
   *  whose failure looks like success is worse than no control. */
  onShieldScanFailed: (
    cb: (data: { op: 'commit' | 'push'; cwd: string; error: string }) => void,
  ) => {
    const handler = (
      _: Electron.IpcRendererEvent,
      data: { op: 'commit' | 'push'; cwd: string; error: string },
    ) => cb(data)
    ipcRenderer.on('shield:scan-failed', handler)
    return () => ipcRenderer.removeListener('shield:scan-failed', handler)
  },
  /** True when the user has an un-submitted draft in this terminal's input line. Anything
   *  that writes to the terminal unprompted must check this — a write appends at the cursor. */
  inputPending: (id: string) => ipcRenderer.invoke('aiSecurity:input-pending', { id }),
  recentAudit: (limit?: number) => ipcRenderer.invoke('aiSecurity:recent-audit', { limit }),
  clearAudit: () => ipcRenderer.invoke('aiSecurity:clear-audit'),
  append: (entry: { agent: string; event: string; terminalId?: string; byteCount?: number; hitCount?: number; notes?: string }) =>
    ipcRenderer.invoke('aiSecurity:append', entry),
  // A secret WAS sent to a model. Nothing was redacted and nothing was withheld — by the time
  // this fires the bytes are already gone. There is no `sample` in the payload on purpose:
  // main strips it, because the renderer only ever needs to say WHAT leaked, not show it.
  onSecretSent: (
    cb: (data: { id: string; hits: { rule: string; label: string; name?: string }[]; agent: string | null }) => void,
  ) => {
    const handler = (
      _: Electron.IpcRendererEvent,
      data: { id: string; hits: { rule: string; label: string; name?: string }[]; agent: string | null },
    ) => cb(data)
    ipcRenderer.on('terminal:secret-observed', handler)
    return () => ipcRenderer.removeListener('terminal:secret-observed', handler)
  },
  onCodeChunkDetected: (
    cb: (data: { id: string; agent: string | null; byteSize: number; lineCount: number; signals: string[] }) => void,
  ) => {
    const handler = (
      _: Electron.IpcRendererEvent,
      data: { id: string; agent: string | null; byteSize: number; lineCount: number; signals: string[] },
    ) => cb(data)
    ipcRenderer.on('terminal:code-chunk-detected', handler)
    return () => ipcRenderer.removeListener('terminal:code-chunk-detected', handler)
  },
  onEnvDumpDetected: (
    cb: (data: { id: string; agent: string | null; varCount: number; variableNames: string[] }) => void,
  ) => {
    const handler = (
      _: Electron.IpcRendererEvent,
      data: { id: string; agent: string | null; varCount: number; variableNames: string[] },
    ) => cb(data)
    ipcRenderer.on('terminal:env-dump-detected', handler)
    return () => ipcRenderer.removeListener('terminal:env-dump-detected', handler)
  },
  egress: (terminalId: string) => ipcRenderer.invoke('ai-security:egress', { terminalId }),
  sensitiveReads: (terminalId: string) => ipcRenderer.invoke('ai-security:sensitive-reads', { terminalId }),
  onSensitiveFileRead: (
    cb: (data: {
      id: string
      agent: string
      tool: string
      rule: string
      label: string
      filePath: string
      source: 'path' | 'command'
      ts: number
    }) => void,
  ) => {
    const handler = (
      _: Electron.IpcRendererEvent,
      data: {
        id: string
        agent: string
        tool: string
        rule: string
        label: string
        filePath: string
        source: 'path' | 'command'
        ts: number
      },
    ) => cb(data)
    ipcRenderer.on('terminal:sensitive-file-read', handler)
    return () => ipcRenderer.removeListener('terminal:sensitive-file-read', handler)
  },
})

// Remote access (phone companion). Its own namespace rather than more surface on
// `termpolis`: nothing here is a terminal operation, and a renderer that never
// opens Settings never touches it.
contextBridge.exposeInMainWorld('remote', {
  status: () => ipcRenderer.invoke('remote:status'),
  setEnabled: (enabled: boolean) => ipcRenderer.invoke('remote:set-enabled', { enabled }),
  setRelayUrl: (relayUrl: string) => ipcRenderer.invoke('remote:set-relay-url', { relayUrl }),
  beginPairing: (label: string, capabilities?: RemoteCapabilities, browser?: boolean) =>
    ipcRenderer.invoke('remote:begin-pairing', { label, capabilities, browser }),
  cancelPairing: () => ipcRenderer.invoke('remote:cancel-pairing'),
  revokeDevice: (deviceId: string) => ipcRenderer.invoke('remote:revoke-device', { deviceId }),
  setCapabilities: (deviceId: string, capabilities: RemoteCapabilities) =>
    ipcRenderer.invoke('remote:set-capabilities', { deviceId, capabilities }),
  verificationPhrase: (deviceId: string) =>
    ipcRenderer.invoke('remote:verification-phrase', { deviceId }),
  confirmDevice: (deviceId: string) => ipcRenderer.invoke('remote:confirm-device', { deviceId }),
  setUnattendedAgents: (enabled: boolean) => ipcRenderer.invoke('remote:set-unattended-agents', { enabled }),
  setAllowBrowser: (enabled: boolean) => ipcRenderer.invoke('remote:set-allow-browser', { enabled }),
  encryptKeys: () => ipcRenderer.invoke('remote:encrypt-keys'),
  startOver: () => ipcRenderer.invoke('remote:start-over'),
  onStatus: (cb: (status: RemoteStatusView) => void) => {
    const handler = (_: Electron.IpcRendererEvent, status: RemoteStatusView) => cb(status)
    ipcRenderer.on('remote:status-changed', handler)
    return () => ipcRenderer.removeListener('remote:status-changed', handler)
  },
  onEvent: (cb: (event: RemoteEvent) => void) => {
    const handler = (_: Electron.IpcRendererEvent, event: RemoteEvent) => cb(event)
    ipcRenderer.on('remote:event', handler)
    return () => ipcRenderer.removeListener('remote:event', handler)
  },
})

// Linked machines (Settings ▸ Linked machines). Its own namespace, like Remote's. Annotated,
// so a method the renderer's `LinkedAPI` adds or reshapes fails the typecheck here instead
// of reaching the pane as an undefined function.
const linked: LinkedAPI = {
  status: () => ipcRenderer.invoke('linked:status'),
  setEnabled: (enabled) => ipcRenderer.invoke('linked:set-enabled', { enabled }),
  createCode: (grants) => ipcRenderer.invoke('linked:create-code', { grants }),
  cancelCode: () => ipcRenderer.invoke('linked:cancel-code'),
  join: (code, grants) => ipcRenderer.invoke('linked:join', { code, grants }),
  cancelJoin: () => ipcRenderer.invoke('linked:cancel-join'),
  confirm: (ref, name) => ipcRenderer.invoke('linked:confirm', { ref, name }),
  rename: (ref, name) => ipcRenderer.invoke('linked:rename', { ref, name }),
  setGrants: (ref, grants, confirmWrite) =>
    ipcRenderer.invoke('linked:set-grants', { ref, grants, ...(confirmWrite ? { confirmWrite: true } : {}) }),
  unlink: (ref) => ipcRenderer.invoke('linked:unlink', { ref }),
  encryptKeys: () => ipcRenderer.invoke('linked:encrypt-keys'),
  startOver: () => ipcRenderer.invoke('linked:start-over'),
  setNotify: (enabled) => ipcRenderer.invoke('linked:set-notify', { enabled }),
  stopJob: (id) => ipcRenderer.invoke('linked:stop-job', { id }),
  jobLog: (limit) => ipcRenderer.invoke('linked:job-log', { limit }),
  onStatus: (cb) => {
    const handler = (_: Electron.IpcRendererEvent, status: LinkedStatusView) => cb(status)
    ipcRenderer.on('linked:status-changed', handler)
    return () => ipcRenderer.removeListener('linked:status-changed', handler)
  },
  onEvent: (cb) => {
    const handler = (_: Electron.IpcRendererEvent, event: LinkedEvent) => cb(event)
    ipcRenderer.on('linked:event', handler)
    return () => ipcRenderer.removeListener('linked:event', handler)
  },
  // Sent when a job notification is clicked. Nothing rides with it: what to show is the pane's.
  onShow: (cb) => {
    const handler = () => cb()
    ipcRenderer.on('linked:show', handler)
    return () => ipcRenderer.removeListener('linked:show', handler)
  },
}
contextBridge.exposeInMainWorld('linked', linked)

// Settings ▸ Accounts (v1.54.0): more than one sign-in per agent. Its own namespace, like
// Linked's, and annotated for the same reason. Channel names match src/shared/agentAccounts.ts's
// ACCOUNTS_IPC (preload.test.ts checks each one); the preload imports types only.
const accounts: AccountsAPI = {
  list: () => ipcRenderer.invoke('accounts:list'),
  pickFolder: (agent) => ipcRenderer.invoke('accounts:pick-folder', { agent }),
  add: (req) => ipcRenderer.invoke('accounts:add', req),
  update: (id, patch) => ipcRenderer.invoke('accounts:update', { id, ...patch }),
  move: (id, by) => ipcRenderer.invoke('accounts:move', { id, by }),
  remove: (id) => ipcRenderer.invoke('accounts:remove', { id }),
  setConnect: (id, connect) => ipcRenderer.invoke('accounts:set-connect', { id, connect }),
  stripCopied: (id) => ipcRenderer.invoke('accounts:strip-copied', { id }),
  recopy: (id) => ipcRenderer.invoke('accounts:recopy', { id }),
  setPreferred: (agent, id) => ipcRenderer.invoke('accounts:set-preferred', { agent, id }),
  setChooser: (on) => ipcRenderer.invoke('accounts:set-chooser', { on }),
  hideAdvice: (which) => ipcRenderer.invoke('accounts:hide-advice', { which }),
  importPreview: () => ipcRenderer.invoke('accounts:import-preview'),
  import: (keys, connect) => ipcRenderer.invoke('accounts:import', { keys, connect }),
  check: (id) => ipcRenderer.invoke('accounts:check', { id }),
  noteLimit: (id, limit) => ipcRenderer.invoke('accounts:note-limit', { id, ...limit }),
  clearLimit: (id) => ipcRenderer.invoke('accounts:clear-limit', { id }),
  launchAccount: (agent, accountId) => ipcRenderer.invoke('accounts:launch-account', { agent, accountId }),
  launchLine: (req) => ipcRenderer.invoke('accounts:launch-line', req),
  switchAccount: (req) => ipcRenderer.invoke('accounts:switch', req),
  agySwitch: (req) => ipcRenderer.invoke('accounts:agy-switch', req),
  modelHold: (req) => ipcRenderer.invoke('accounts:model-hold', req),
  modelRelease: (terminalId, key) => ipcRenderer.invoke('accounts:model-release', { terminalId, key }),
  limitLook: (terminalId) => ipcRenderer.invoke('accounts:limit-look', { terminalId }),
  signInStart: (req) => ipcRenderer.invoke('accounts:sign-in-start', req),
  signInInput: (sessionId, input) => ipcRenderer.invoke('accounts:sign-in-input', { ...input, sessionId }),
  onSignInState: (cb) => {
    const handler = (_: Electron.IpcRendererEvent, s: Parameters<typeof cb>[0]) => cb(s)
    ipcRenderer.on('accounts:sign-in-state', handler)
    return () => ipcRenderer.removeListener('accounts:sign-in-state', handler)
  },
  onSwitchProgress: (cb) => {
    const handler = (_: Electron.IpcRendererEvent, p: Parameters<typeof cb>[0]) => cb(p)
    ipcRenderer.on('accounts:switch-progress', handler)
    return () => ipcRenderer.removeListener('accounts:switch-progress', handler)
  },
  onTerminalAccount: (cb) => {
    const handler = (_: Electron.IpcRendererEvent, e: Parameters<typeof cb>[0]) => cb(e)
    ipcRenderer.on('accounts:terminal-account', handler)
    return () => ipcRenderer.removeListener('accounts:terminal-account', handler)
  },
}
contextBridge.exposeInMainWorld('accounts', accounts)

// MCP server events — terminals created/closed by AI agents
contextBridge.exposeInMainWorld('mcpEvents', {
  onTerminalCreated: (cb: (data: { id: string; name: string; shell: string; cwd: string; remote?: boolean; agentCommand?: string; agentAccountId?: string }) => void) => {
    const handler = (_: Electron.IpcRendererEvent, data: { id: string; name: string; shell: string; cwd: string; remote?: boolean; agentCommand?: string; agentAccountId?: string }) => cb(data)
    ipcRenderer.on('mcp:terminal-created', handler)
    return () => ipcRenderer.removeListener('mcp:terminal-created', handler)
  },
  onTerminalClosed: (cb: (terminalId: string) => void) => {
    const handler = (_: Electron.IpcRendererEvent, terminalId: string) => cb(terminalId)
    ipcRenderer.on('mcp:terminal-closed', handler)
    return () => ipcRenderer.removeListener('mcp:terminal-closed', handler)
  },
  /** PHONE1645: a paired phone wrote to that terminal. */
  onRemoteInput: (cb: (terminalId: string) => void) => {
    const handler = (_: Electron.IpcRendererEvent, terminalId: string) => cb(terminalId)
    ipcRenderer.on('mcp:remote-input', handler)
    return () => ipcRenderer.removeListener('mcp:remote-input', handler)
  },
})
