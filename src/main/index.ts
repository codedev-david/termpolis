// FIRST, and it must stay first: it sets UV_THREADPOOL_SIZE before anything can start libuv's thread pool (see
// threadpoolEnv.ts; tests/electron/threadpoolEnv.test.ts pins this line). Kill switch TERMPOLIS_NO_GOVERNOR=1.
import './threadpoolEnv'
// SECOND: in a snap, undoes what electron-builder's snap launcher exported (XDG homes moved into ~/snap, GTK
// and library paths) before any shell or agent can inherit it (see snapEnv.ts). Nothing outside a snap.
import { snapEnvCleanup } from './snapEnv'
import { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu, MessageChannelMain, nativeImage, Notification, powerMonitor, powerSaveBlocker, safeStorage, screen as electronScreen, shell, systemPreferences } from 'electron'
import { initMainSentry } from './sentry'
import { gpuPolicy } from './gpuPolicy'
import {
  initTelemetry,
  getConsentForRenderer,
  setConsent as setTelemetryConsent,
  dailyLaunchPing,
  recordEvent as recordTelemetryEvent,
  recordUncleanExit,
} from './telemetry'
import { initCrashWatch, heartbeat as crashHeartbeat, markCleanExit, installCleanExitGuards } from './crashWatch'
import { installLoopGovernor, whenNotShed } from './loopGovernor'
import { registerShedTargets } from './shedRegistrations'
import { installForceShed } from './shedTestHook'
// Up here, above the `--disconnect-agents` block that calls homedir(), and not with the other
// builtins further down: under Vitest's jsdom environment a builtin's names are bound where its
// import is written, so from down there the block failed with "Cannot access 'homedir' before
// initialization" and disconnected nothing (tests/electron/mainDisconnectAgentsExit.test.ts).
import { availableParallelism, freemem, homedir, release, totalmem } from 'os'
import { startShutdownTrace, describeInflight } from './shutdownTrace'
import { installE2eLoadGate, loadWhenE2eReleased } from './e2eLoadGate'
import { startLaunchNotice, HELD_FLAG_FILE, type LaunchNotice } from './launchNotice'
import { showLaunchSplash, type LaunchSplash, type SplashNative } from './launchSplash'
import type { Bitmap } from './launchSplashFrame'
import { startKeepingInMemory } from './keepInMemory'
import { createStartupTimer } from './startupTiming'
import { createDeferredStart } from './deferredBoot'

// e2e: remember where every in-flight request came from, so a quit that stalls on one can say so.
if (process.env.NODE_ENV === 'test') startShutdownTrace()
// e2e: a spec can hold the window's page until its init scripts are in (e2eLoadGate.ts). Off unless asked for.
installE2eLoadGate()

// One `[startup]` line per launch in app.log: where the time to the first painted frame went (startupTiming.ts).
// `modules` is here, the first statement after every import has been evaluated.
const startupTimer = createStartupTimer(() => process.uptime(), (line) => logToApp('info', 'main', [line]))
// Window first (1.65.0, deferredBoot.ts): the helper processes start once the renderer shows it is running, so on a
// laptop that holds every process start their starts never queue ahead of the window's own.
// A renderer signal that lands during the quit (a page load aborted by the close, a renderer going with it) must not
// start helpers the quit has just stopped: the remote bridge would come back, and each start is a held process launch.
const deferredStart = createDeferredStart({ log: (line) => logToApp('info', 'main', [line]), blocked: () => appQuitting })
startupTimer.mark('modules')

// Force a stable app name. When launched via `electron out/main/index.js`
// (dev, E2E tests) Electron defaults to "Electron" for app.getName() and
// therefore stores userData under ~/AppData/Roaming/Electron instead of
// ~/AppData/Roaming/termpolis. That mismatch causes external callers
// (MCP clients, tests) to read a stale mcp-token from the wrong dir and
// hit 401. Pinning the name keeps userData consistent across all launch
// modes (unpacked, packaged, CI).
app.setName('termpolis')

// The snap launcher had moved XDG_CONFIG_HOME into ~/snap/termpolis/<revision>. snapEnv.ts put it back; this
// pins userData to the folder a .deb or AppImage uses, so settings and memory live in ~/.config/termpolis
// whatever Electron read first, and survive `snap remove` (which deletes ~/snap/termpolis).
if (snapEnvCleanup?.configHomeMoved) app.setPath('userData', join(homedir(), '.config', 'termpolis'))

// Windows taskbar identity. The NSIS installer stamps the Start-menu/desktop
// shortcut with an explicit AppUserModelID equal to build.appId. Windows groups
// taskbar buttons and resolves the taskbar/jump-list icon by that ID — but ONLY
// if the RUNNING process declares the SAME id. Without this call the process
// gets a default per-process id, Windows can't tie the live window to the
// installed shortcut, and the taskbar shows a GENERIC icon instead of ours.
// Must stay in sync with build.appId in package.json. No-op on macOS/Linux;
// optional-chained so a minimal `app` mock in unit tests can't trip on it.
app.setAppUserModelId?.('com.termpolis.app')

// `Termpolis.exe --disconnect-agents` removes what Termpolis wrote into Claude Code, Codex and
// Gemini CLI configs (the same Disconnect as Settings ▸ Agent integration) and exits. The
// Windows uninstaller runs it before deleting the app (build/installer.nsh). It sits above
// telemetry, Sentry and the single-instance lock because it must report nothing, must not hand
// off to a running window, and must end on its own; app.exit before ready stops this file at
// once, so nothing below it runs, and no window or child process has started that could keep
// the app's files open. It always exits 0, even when the disconnect throws: an uninstall must not
// fail over this. The uninstaller also caps the run at 30 seconds and ignores the exit code,
// which covers a hang here (a blocked file read, say); a timer in this file could not, because
// the disconnect is synchronous and a timer never fires while it runs.
if (process.argv.includes('--disconnect-agents')) {
  try {
    const rows = disconnectAgentIntegration(resolveAgentIntegrationPaths(homedir(), app.getPath('userData'), process.env))
    for (const r of rows) console.log(`${r.agent}: ${r.action} ${r.what} (${r.file})${r.error ? ` - ${r.error}` : ''}`)
  } catch (e) {
    console.error('Could not disconnect agents:', (e as Error)?.message ?? e)
  }
  app.exit(0)
}

// Telemetry must initialize before Sentry — Sentry's gate reads the
// persisted consent. Without this ordering a user who turned crash reports
// on would launch with them off, because the gate would read the default
// "off" before the persisted answer is loaded. The app version keys the
// once-per-version updater-report dedupe.
initTelemetry(app.getPath('userData'), app.getVersion?.())
initMainSentry()

// Linux sandbox: decided on the command line, never here. Chromium forks its zygote, sandboxed
// with user namespaces wherever the kernel allows them, before this file runs. A late
// appendSwitch('no-sandbox') then only tells each renderer it is unsandboxed while it still sits
// inside that sandbox: it can't create shared memory in /dev/shm and the window dies on launch
// (issue #32, Fedora 44 AppImage). Where the sandbox can't start, --no-sandbox already arrives up
// front: the AppImage's AppRun adds it when `unshare -Ur` fails, and the .deb's desktop entry
// carries it (build.linux.executableArgs).

// Linux blank/black-window safety net, as a testable policy (see gpuPolicy.ts). By DEFAULT this
// disables only VAAPI video decode/encode — the most-reported cause of a blank Electron window on
// Ubuntu, and free for us since we play no video — and leaves the GPU ON so xterm's WebGL renderer
// works. The FULL GPU disable is the documented TERMPOLIS_DISABLE_GPU=1 escape hatch for genuinely
// broken drivers. (Until now `--disable-gpu` was baked into the .deb launcher, forcing the slow DOM
// renderer on every Linux user and leaving this hatch dead — the executableArgs no longer do that.)
// Chromium 131 renamed the two features (Vaapi* -> Accelerated*) and ignores a name it doesn't know,
// so both spellings go in: the old ones for today's Electron 30, the new ones from Electron 34 on.
{
  const gpu = gpuPolicy(process.platform, process.env)
  if (gpu.disableVaapi) {
    app.commandLine.appendSwitch(
      'disable-features',
      'VaapiVideoDecoder,VaapiVideoEncoder,AcceleratedVideoDecoder,AcceleratedVideoEncoder',
    )
  }
  if (gpu.disableHardwareAcceleration) app.disableHardwareAcceleration()
  if (gpu.disableGpuSwitch) app.commandLine.appendSwitch('disable-gpu')
}
import { join, dirname, isAbsolute } from 'path'
import { writeFileSync, readFileSync, mkdirSync, readdirSync, statSync, unlinkSync, existsSync, appendFileSync, rmSync, renameSync } from 'fs'
import { runSecondOpinion, deliverWithDeadline, type SecondOpinionAgent } from './secondOpinion'
import { forkArgs, forkDriftWarning, forkEnv, FORK_SETTINGS, FORK_TIMEOUT_MS } from './relayWrite'
import { createSecondOpinionDeliver } from './secondOpinionDeliver'
import { createNoPersistProbe } from './cliFlagProbe'
import {
  builtinCatalog,
  catalogIsStale,
  isAllowedModel,
  parseStoredCatalog,
  refreshModelCatalog,
  type ModelCatalog,
} from './modelCatalog'
import { detectAvailableShells, resolveShellExecutable } from './shellDetector'
import { prepareSpawn, type SpawnPrep } from './terminalSpawnPrep'
import { createTerminalNameLookup } from './terminalNames'
import { initAppLog, logToApp, readAppLog, clearAppLog, appLogFilePath, captureConsole } from './appLog'
import { startTypingTrace, traceTerminalWrite, noteTerminalOutput, timedIpc, registerTypingTraceSource } from './typingTrace'
import { normalizeLevel } from '../shared/appLog'
import {
  appendOutput,
  readOutput,
  readOutputFrom,
  readOutputTail,
  clearOutput,
  replayPreamble, noteResize, drawnSizes,
  liveScreen,
  lumopolisReady,
  reportedFamilies,
  resizeScreen,
  takeRestarted,
  unwatchScreen,
  watchScreen,
  type OutputBuffers, type DrawnSize,
} from './terminalOutputBuffer'
import { registerTerminalDataRouting, sendTerminalData } from './terminalDataRouting'
import { proofView } from './agentProof'
import { spawnTerminal, killTerminal, writeToTerminal, noteTerminalWritten, resizeTerminal, killAll, whenTerminalsExit, runningShellCount, getTerminalCwdAsync, getTerminalPid, hasTerminal, terminalLumopolis, getTerminalSize, terminalShellAlone, terminalBaselineReady, shellAloneSince, terminalInputHolder, announceAgent, noteLaunch, terminalPromptState, terminalShellKind, computeWindowsPty, primeBundledToolsCheck, isShellInForeground, gateTerminal, setTerminalPalette, setAppMouseControl } from './terminalManager'
import { isAnswerPalette, TERMINAL_ANSWERS_IPC } from '../shared/terminalQueries'
import { bootAnswerHost, shutdownAnswerHost } from './answerHostClient'
import { inProcessAnswers } from './answerFallback'
import { createAnswerHostTransport } from './answerHostTransport'
import { createVoiceClient, VOICE_IDLE_MS } from './voice/voiceClient'
import { createVoiceTransport } from './voice/voiceTransport'
import { resolveVoiceFiles, voiceThreads } from './voice/voiceFiles'
import { registerVoiceIpc } from './voice/ipc'
import { createBrainClient } from './brain/brainClient'
import { createBrainTransport } from './brain/brainTransport'
import { brainThreads, resolveBrainFiles } from './brain/brainFiles'
import { createLocalAsker } from './brain/localAsker'
import { createSmartScorer } from './brain/smartScores'
import { registerBrainIpc } from './brain/ipc'
import { emptyCounters } from '../shared/brain/protocol'
import { BRAIN_ANSWER_TIMEOUT_MS, BRAIN_CONTEXT, BRAIN_IDLE_MS, BRAIN_MAX_START_FAILURES, BRAIN_START_TIMEOUT_MS } from '../shared/brain/config'
import { prepareShellAlone, primeShellAlone, consoleListCounters } from './shellAlone'
import { getRecentEgress, recordEgress, clearEgress, pollAgentEgress, type EgressEndpoint } from './egressAudit'
import { refreshAllowedIps, attributeEgress } from './egressAttribute'
import {
  subscribeSensitiveReads,
  getReadCount as getSensitiveReadCount,
  getRecentReads as getRecentSensitiveReads,
  clearReadCount as clearSensitiveReadCount,
  RULES as SENSITIVE_FILE_RULES,
  type SensitiveReadEvent,
} from './sensitiveFileWatcher'
import {
  initAiSecurity,
  getSettings as getAiSecuritySettings,
  setAuditEnabled,
  scanText as aiSecurityScan,
  screenText as aiSecurityScreen,
  maskForDisplay as aiSecurityMask,
  processOutboundChunk,
  stripPasteMarkers,
  appendAudit as aiSecurityAppend,
  getRecentAudit as aiSecurityRecent,
  clearAudit as aiSecurityClear,
  getAuditPath as aiSecurityAuditPath,
  AGENT_FACTS,
  detectGeminiAccount,
  setStrictGeminiPaidOnly,
  setCommitShield,
  setEgressGuard,
  setMemoryScrub,
  RULES as SECRET_RULES,
} from './aiSecurity'
import { scanStagedDiff, scanPushRange, blockMessage } from './commitScan'
import { deriveOutcome, outcomeAuditDetail, type WorkEvent } from './outcomeSignals'
// Safe Import — static scan -> hash-pinned approval -> install into the agent configs.
import { scanImportArtifact, type Finding as ImportFinding, type RiskLevel as ImportRiskLevel } from './importScanner'
import { initImportTrust, artifactHash, isApproved, approveArtifact, revokeArtifact, listImported } from './importTrust'
import {
  classifyArtifact, supportedTargets, installArtifact, defaultInstallerDeps,
  type ArtifactKind, type ArtifactFile, type AgentTarget,
} from './artifactInstaller'
import { readZip } from './zipArchive'
import { statSync as ipStat, readdirSync as ipReaddir, readFileSync as ipRead, chmodSync as ghChmod, existsSync as ghExists, lstatSync as ghLstat, accessSync as ghAccess, constants as ghConstants } from 'node:fs'
import { join as ipJoin, dirname as ghDirname, resolve as ghResolve } from 'node:path'
import * as ghPath from 'node:path'
import {
  buildChanges, countChanges, isUnmerged, parseUnpushedZ, resolveInsideRepo, synthesizeUntrackedDiff,
  UNPUSHED_FORMAT, UNPUSHED_MAX, type ChangeMode,
} from './gitChanges'
import { readFileCoverage, summarizeCoverage } from './coverageReader'
// Commit Shield git hooks — the layer that makes the shield cover terminal-typed git.
// (Its node path comes from resolveNodeCommand, imported with the agent-integration modules.)
import { keepScannerCopy, refreshScannerCopy, SHIELD_SCANNER_DIR, SHIELD_SCANNER_FILES, type ScannerCopyDeps } from './shieldScanner'
import { installHooks, uninstallHooks, hookStatus, hookFileKind, unsafeHook, shieldHooksVerdict, shieldNodePath, type HookDeps, type HookPaths, type ShieldHooksVerdict } from './gitHooks'
import { loadSession, loadRestoreSession, saveSession } from './sessionStore'
import { appendCommand, searchHistory, flushHistorySync, primeHistory } from './historyStore'
import { offMainFiles } from './offMainFiles'
import { nodeAsyncFs } from './gitRefs'
import { createIntroGate, isRendererPage } from './launchIntro'
import { readConfigFile, writeConfigFile } from './configFileManager'
import { listPathEntries, listPathCommands, listEnvVars } from './completionService'
import { startMcpServer, stopMcpServer, getMcpAuthToken, getMcpPort, awaitMcpPortBound, initAuditLog, executeToolForWorkflow, type McpToolHandlers } from './mcpServer'
import { getMcpBridgeKey, holdForLinkedJob } from './mcpLinkedWindow'
import { randomUUID } from 'node:crypto'
import { detectAgentStatus } from '../shared/agentStatusDetector'
import { makeTerminalRunner, makeAgentRunner, makeToolInvoker, realTimer } from './workflow/adapters'
import { runWorkflow as wfRun, cancelRun as wfCancel } from './workflow/workflowEngine'
import { registerWorkflowIpc } from './workflow/ipc'
import { TriggerSupervisor, setTriggerGitChecksPaused } from './workflow/triggers'
import { setClaudeLocatePaused, listSessionFiles as listClaudeSessionFiles } from './transcriptWatchers/claudeCodeWatcher'
import { sessionProjectCwds, type SessionLike } from './workflow/sessionProjects'
import { startLearningSignals, stopLearningSignals } from './learningSignals'
import { cleanupDemoWorkflows, oncePerVersion } from './workflow/demoCleanup'
import type { FsLike as WorkflowFsLike } from './workflow/workflowStore'
import type { WorkflowScope, WorkflowRun } from '../renderer/src/types'
import { retrieveFull as headroomRetrieveFull } from './headroom/compressToolResult'
import { getSettings as getHeadroomSettings, setSettings as setHeadroomSettings } from './headroom/config'
import { buildInjectedInstruction } from './headroom/injectedInstruction'
import { adaptSteeringMode, steeringDirective, type SteeringMode } from './headroom/outputSteering'
import { initOutputEconomy, armForSession, flushOutputEconomy, outputEconomyReport } from './headroom/outputEconomyStore'
import { resolveWireMode } from './headroom/savingsFloor'
import { describeWireTier } from './headroom/wireTier'
import { setCcrDir, ccrPut } from './headroom/ccrStore'
import { summarizeUnifiedSavings } from './headroom/unifiedReceipt'
import { summarizeElisionHealth } from './headroom/elisionHealth'
import { getProxyEnv, startProxy, stopProxy, onProxyResult, onProxyStash, setProxySpawner, createProxyTransport, pickFreePort, setProxyMode, setProxyThinkingCap, setProxyDecay, setProxyEnabled, isProxyEnabled, isProxyStarted, isProxyHealthy, userRoutingVar, getProxyMode, setAgentEnvReader, setProxyFirstSight, getProxyFirstSight, setProxyRoute, setProxyAgentRoute, setProxyPick, onProxyAgentTask, onProxyCodexTurn, setProxyCodexRoute, forgetProxyCodexTerminal, codexProxyBaseUrl, whenProxyAnswered, abandonProxyStart } from './headroomProxy/proxySupervisor'
import { codexHomeRoutes } from './codexLaunch'
import { atomicWriteText, readJsonObject } from './agentConfigIO'
import { claudeLaunchEnv as buildClaudeLaunchEnv, withAutoSubagent, withRouteHeader } from './headroom/shapingEnv'
import { configureRouter, registerTerminal, forgetTerminal, setTerminalHome, pickModel, noteProxyResult, routePrompt, routeAgentTask, routeCodexTurn, setRouterMode, getRouterMode, routeLogLine } from './messageRouter'
import { isSeedLabel } from '../shared/routerSeeds'
import type { RouterTuning } from '../shared/taskRouter'
import { readClaudeWindowSettings } from './headroom/shapingEnvReader'
import { recordProxyResult, summarizeProxySavings, loadProxyBaseFromDisk, saveProxyTotalsToDisk, setProxyLedgerFlush, resetProxyCounters } from './headroomProxy/proxyLedger'
import { loadDepthCurveFromDisk, saveDepthCurveToDisk } from './headroom/sessionDepth'
import { depthOfferFor } from './headroom/depthOffer'
import { fileURLToPath } from 'url'
import { summarizeSavings as summarizeHeadroomSavings, setLedgerFlush } from './headroom/savingsLedger'
import { loadSettingsFromDisk, saveSettingsToDisk, loadLedgerBaseFromDisk, saveLedgerToDisk } from './headroom/persist'
import { getGroqKey, setGroqKey, getGroqKeyStatus, clearGroqKey } from './groqKeyStore'
import { transcribeWithGroq, validateGroqKey } from './groqTranscription'
import {
  sendMessage, readMessages, getAllMessages,
  createTask, listTasks, updateTask, clearSwarm,
  type SwarmMessage, type SwarmTask,
} from './swarmManager'
import {
  initEventBus, query as queryEvents, subscribe as subscribeEvents,
  publish as publishEvent,
  getRingSize, getDroppedCount, shutdownEventBus,
  type AgentEvent, type EventFilter,
} from './agentEventBus'
import {
  attachWatcher, detachWatchers, detachAll as detachAllWatchers,
  type DetectedAgent,
} from './transcriptWatchers'
import {
  initContextPinStore,
  listPins, addPin, removePin, updatePin, clearPins,
  type ContextPin,
} from './contextPinStore'
import {
  initMcpGateway,
  gatewayListTools,
  gatewayCall,
  setGatewayPrompt,
  getGatewayPolicy,
  setGatewayPolicy,
  setBuiltinTransports,
} from './mcpGatewayRuntime'
import { registerMcpIpc } from './mcpIpc'
import { registerStuckProcessIpc } from './stuckProcessIpc'
import { remember } from './mcpGateway/policy'
import { initMemoryCorrections, correctMemory, applyCorrections, applyEntryCorrections, correctionForMemory, correctedMemoryIds } from './memoryCorrectionStore'
import { markerFs, recheckMarker, recheckStoredLessons, recheckStoredLessonsV2, RECHECK_V2_MARKER } from './mnemeLessonRecheck'
import { withoutCandidates } from './lessonSubstance'
import { runClaudeNotesIngest, removeImportedNotes, finishQueuedRemovals, clearNotesRecord, notesStatus, noteRoots, fileManifest, realNotesFs, type NotesDeps } from './claudeNotesIngest'
import { registerClaudeNotesIpc } from './claudeNotesIpc'
import { registerMemoryAuditIpc } from './memoryAuditIpc'
import { withBorrowedNotes, withoutUnshareableNotes, type NoteRow } from './claudeNotesShare'
import { fillVisible, type FillBounds } from './doorFill'
import { LINKED_RECHECK_MARKER, recheckLinkedHistory } from './linkedHistoryRecheck'
import { runHeadless, execRequestFromVerb, AGY_HOME_STALE_MS, type ExecAgent } from './headlessExec'
import { READ_ONLY_RUN_ENV, prepareIsolatedLaunch, sweepStaleAgyHomes } from './readOnlyIsolation'
import { initReceiptIdentity, issueReceipt, checkReceipt } from './headroom/receiptStore'
import { renderReceiptMarkdown, renderReceiptJson, type SignedReceipt } from './headroom/receiptArtifact'
import { buildProbes, runBench, checkRegression, baselineFrom, formatBench, type BenchMemory } from './recallBench'
import { initRecallBench, loadBenchBaseline, saveBenchBaseline } from './recallBenchStore'
// v1.26 — the memory brain lives in a utilityProcess (memoryHost.ts). NOTHING in main imports
// ./swarmMemory any more: main talks to the store through this proxy, so initSwarmMemory's ~4,276 ms
// launch block (measured, 475 MB / 90,817 entries) is off the thread that paints the window and
// echoes PTY keystrokes. Every store call below is therefore a PROMISE.
//
// The `await` is mechanical inside an async handler. It is NOT mechanical wherever a store call is
// handed to something that consumes it SYNCHRONOUSLY — a Promise is truthy, has no `.length`, and
// compares NaN — so those sites hoist the data first and hand the consumer a resolved value. See
// runConsolidation / runSummarization / runWeave in the indexer below, locateIssueSites, and the
// hasHashes wiring on both ingesters. Getting one of those wrong fails SILENTLY.
//
// normalizeProjectSlug / projectKeyOf / entityDedupHash are pure string helpers and stay SYNC.
import {
  startMemoryHost, announceMemoryHostStart, setMemoryHostSpawner, createMemoryHostTransport, stopMemoryHost, memoryHostMode, memoryHostPid, onMemoryChanged,
  graphStats, graphRelationStats,
  memoryWrite, memorySearch, memoryRelated, memoryLink, memoryGraphQuery, memoryFeedback, memoryList, memoryCount, memoryClear, memoryKnownHashes, edgeKeysIncident, memoryStats, memoryDashboardStats, memoryGraphSample, memoryRecentActivity, embeddingsReady, memorySourceById, memoryDelete, consolidationCandidates, consolidationSimOf,
  memoryPatchProjects, normalizeProjectSlug, memoryLessons, memoryPruneCodePath, warmProbeEmbeddings, compactSelfShard,
  entrySimMatrix,
  setMemoryScrubber,
  weaveCandidates, weaveNeighboursBatch, memorySupersedePass, memoryReleaseSupersedes, memoryActivity, backfillCodeRefs, symbolHistory, memoryArchive, searchArchive,
  getSyncStatus, setSyncDir, reloadMemoryFromSync, setSyncPassphrase, disableSyncEncryption, enableLocalEncryption, disableEncryption,
  startNewMemoryKey,
  persistMemoryIndex,
  entityDedupHash, projectKeyOf,
  type MemoryEntry,
  vectorRamStats,
  setVectorQuantization,
  applyRerankSearch,
  setMemoryRetryGovernor,
  routerClassify, routerLearn, routerWarm,
  type CallRoute,
  memoryNoteById,
} from './memoryClient'
import { memoryUnavailableInfo, skipPassWhileUnavailable, isWriteRefusedMessage } from './memoryFallbackGuard'
import { registerMemoryTraceSources } from './memoryTraceSources'
import { setSafeStorage } from './secureKeyStore'
import { isInTranscriptRoot, runConversationIngest } from './conversationIngest'
import { configureConversationIngest, getIngestRuntime, makeDrainRun, passResult } from './ingestRuntime'
import { noteTyping, whenTypingQuiet } from './typingQuiet'
import { sweepPause } from './sweepPause' // a code-graph sweep waits for the governor and for typing quiet
import { runCodeIngest, discoverRepoFiles, repoListingNotes } from './codeIngest'
import { outlineHint, countLinesIn, OUTLINE_MAX_FILE_BYTES, OUTLINE_MIN_FILE_BYTES } from './outlineHint'
import { initCodeGraph, loadCodeGraphInBackground, buildCodeGraph, reindexWatchedChange, fileSymbols, exploreOrWaiting, codeCallers, codeCallees, codeImpact, codeSymbols, codeGraphStats, allCodeGraphStats, flushCodeGraphSaves, graphKeyForRoot, graphSnapshot, graphStale, graphSweeping, graphLoaded, openedInPane, activateAfter, oneFolder, GRAPH_LOAD_WAIT_MS, resolveCodeRefs, resolveToken, type CodeRef, type GraphSnapshot } from './codeGraph'
import type { ExecFn } from './mnemeDistiller'
import { createWorldClient } from './world/worldClient'
import { shownError } from './world/windowError'
import { noFilesMessage } from '../shared/world/types'
import { confinedReader, isFolderEmpty } from './world/folderSafety'
import { registerWorldIpc } from './world/ipc'
import { registerWakeIpc, resolveWakeModelDir } from './wakeIpc'
import { createWakeWorkerHandle } from './wakeWorker'
import { watchScreenLock } from './screenLock'
import { createCloneHostGuard, dialogConfirm, guardSource } from './world/cloneHostGuard'
import { promises as dnsPromises } from 'node:dns'
import { registerWorldExportIpc } from './world/exportIpc'
import { registerWorldCloudIpc } from './world/cloud/cloudIpc'
import { awsCloud } from './world/cloud/awsRead'
import { createAwsRunner, findAws } from './world/cloud/awsRun'
import { azureCloud } from './world/cloud/azRead'
import { createAzRunner, findAz } from './world/cloud/azRun'
import type { CloudProgram, CloudRunDeps } from './world/cloud/cloudRun'
import { resolveExportAssets, resolvePageAiAssets } from './world/export'
import { lumopolisNonce, registerLumopolisIpc } from './world/lumopolisOpen'
import { createAskRunner, citedLabels } from './world/askRunner'
import { summarize as summarizeAsk } from './world/askContext'
import { createDesigner } from './world/designer'
import { adoptAnnotationAliases, createAnnotationStore, startAnnotationWrites, withAnnotations } from './world/annotations'
import { createSourceRegistry, keyForSource } from './world/sources'
import { forgetWorldData } from './world/forgetWorld'
import { adoptWorldAliases } from './world/worldAdoption'
import { testPickedFolder, testSavePath, withTestHostAnswer } from './world/testHooks'
import { createWorldStore, worldFileName } from './world/worldStore'
import { createWorldGatewayTransport } from './world/worldGatewayTransport'
import { createWorldSettings, WORLD_SETTINGS_FILE } from './world/worldSettings'
import { createWorldRuns } from './world/worldRuns'
import { assertRunnableFile, commandOnPath, programStart, resolveGitBin } from './binPath'
import { cheapModelFor, makeWorldLlm } from './world/label'
import { createLabelContext, GIT_TIMEOUT_MS, memoryForLabels } from './world/labelContext'
import { ensureRepoWatch, stopRepoWatch, stopRepoWatches, fsBackedWatchDeps } from './codeWatch'
import { watch as fsWatch, promises as fsPromises } from 'fs'
import { initAnomalyLog, getAnomalies, anomalyCount } from './memoryAnomalyLog'
import { startIndexer, stopIndexer, nudgeIndexer } from './memoryIndexer'
import { runWeave, WEAVE_NEIGHBOUR_K, type WeaveStats } from './mnemeWeave'
import { auditMemory, initMemoryAudit } from './memoryAudit' // WP-E: audit learning events (reflection / consolidation)
// Mneme — the learning layer (see docs/learning-architecture.md).
import { distillEpisode } from './mnemeReflect'
import { onTaskComplete, onSessionEpisode } from './mnemeReflex'
import { runSessionReflection } from './sessionReflectPass'
import { initSessionCursors, getSessionCursor, setSessionCursor, sessionCursorKey, flushSessionCursors } from './sessionCursorStore'
import { readSessionTranscript } from './liveTranscript'
import { initCompetence, recordOutcome, assessCompetence, competenceSummary, competenceRecords } from './mnemeCompetence'
import { describeCompetence } from './mnemeMeta'
import { noteRecall, claimRecalled } from './recallLedger'
import { initIdentity, identitySummary } from './mnemeIdentity'
import { findGaps, curiosityPrompts } from './mnemeCuriosity'
import { augmentPrimer } from './mnemePrimerAugment'
import { runConsolidation, runSummarization } from './mnemeConsolidateRun'
import { poolLessons, toAgentLesson, lessonSimilarity, SAME_LESSON_THRESHOLD, type PoolOptions } from './mnemeSociety'
import { detectConflictsNli } from './nliContradict'
import { proactiveQuery, proactiveSignals } from './mnemeRetrieval'
import { codeLocate, type LocatedSite, type LocatorSymbol, type LocatorMemory } from './codeLocate'
import { isHighValueEpisode } from './mnemeReflect'
import { makeHeadlessDistiller } from './mnemeDistiller'
import { buildBrainArchive, mergeBrainArchive, realBrainFs } from './brainIpc'
import { initMetrics, recordMetric, metricsSummary } from './metricsLedger'
import { embedBatch, setWorkerSpawner } from './localEmbedder'
import { createWorkerTransport } from './embedWorker'
import { setRerankWorkerSpawner } from './crossEncoderRerank'
import { createRerankWorkerTransport } from './rerankWorker'

// Mirror main's console into the app log from the moment this module loads, well before
// Electron is ready. Everything printed during startup -- which shell was resolved, why a
// service failed to wire, what the updater decided -- is exactly what a user needs when
// startup is what went wrong, and in a packaged build it otherwise goes to a stdout that
// does not exist. initAppLog() (in whenReady) later points these lines at a file; until
// then they accumulate in memory and are not lost.
captureConsole(console, 'main')


// v1.26 — the sync-void `link` dep, made safe against an out-of-process graph write.
//
// The mneme planners (onTaskComplete, onSessionEpisode, runSummarization, runWeave) all take
// `link: (from, to, relation, weight?) => void` and call it from inside a SYNC loop. memoryLink is a
// Promise now. Firing it and dropping the handle would mint the edges eventually, unordered, with an
// unhandled rejection if the host is down — so instead the planner's decisions are COLLECTED and
// applied afterwards, awaited, exactly once. Same edges, same order, and a failure is contained
// per-edge rather than aborting the pass (which is how every one of these call sites already behaves).
function collectEdges(createdBy?: string) {
  const pending: Array<{ from: string; to: string; relation: string; weight?: number }> = []
  return {
    /** The SYNC dep to hand the planner — it only records the decision. */
    collect: (from: string, to: string, relation: string, weight?: number): void => {
      if (!from || !to) return
      pending.push({ from, to, relation, weight })
    },
    /** Apply them for real, awaited. Call after the planner returns. */
    async flush(): Promise<number> {
      let minted = 0
      for (const e of pending.splice(0)) {
        try {
          // Spread createdBy only when set, so the minted edge is byte-identical to what each of
          // these call sites passed before (the session reflector deliberately stamps no provenance).
          await memoryLink({ from: e.from, to: e.to, relation: e.relation, weight: e.weight, ...(createdBy ? { createdBy } : {}) })
          minted++
        } catch { /* best effort — one bad edge never aborts the pass */ }
      }
      return minted
    },
  }
}

/**
 * The store deps every conversation-ingest pass uses — one definition, so the three call sites
 * (reindex IPC, slow indexer tick, fast indexer tick) cannot drift apart on the one that matters.
 *
 * `hasHashES`, never `hasHash`. The ingest loop consumes membership as a SYNC predicate over every
 * chunk; the store is out of process, so the only correct answers are batched-and-resolved. Wiring
 * the async `memoryHasHash` here instead would return a Promise per chunk — truthy — so every chunk
 * reads as "already stored" and ingestion silently writes NOTHING, forever, with no error anywhere.
 */
/** WPA fix round 3 (R2-M1): the bulk writers' route. Transcript, code and notes ingest, consolidation summaries, the
 *  agent-activity auto-ingest and reflection (its lessons and entity stubs, final minors R3-M1) write and remove many notes that
 *  nobody is waiting on, so each call waits behind a call a person is waiting on (at most a second), like the host's other bulk
 *  work. An agent's tool call, the router and a click send none. */
const BULK: CallRoute = { lane: 'background' }
const bulkWrite = (input: Parameters<typeof memoryWrite>[0]): ReturnType<typeof memoryWrite> => memoryWrite(input, BULK)
const bulkDelete = (id: string): Promise<void> => memoryDelete(id, undefined, BULK)

function ingestMemoryDeps() {
  return {
    hasHashes: memoryKnownHashes,
    write: bulkWrite,
    patchProjects: (patches: Array<{ hash: string; project: string }>): void => {
      void memoryPatchProjects(patches).catch(() => { /* best effort — F30 backfill */ })
    },
    link: (from: string, to: string, relation: string, weight: number, ts?: number): void => {
      // The BB6 'follows' backbone. Fire-and-forget by contract (a sync void dep called per chunk),
      // but the rejection is CAUGHT: an unhandled one in the main process is a crash, and losing a
      // backbone edge is not worth that.
      void memoryLink({ from, to, relation, weight, ts, createdBy: 'ingest' }).catch(() => {})
    },
  }
}

/**
 * The saved notes (claudeNotesIngest.ts) a read may hand an agent. A search or a listing that names a project is scoped by the
 * store and left as it gave it. One that names none, and a walk of the graph (which starts from a memory, not a project), cannot
 * say whose notes it may have: it gets none while "let general notes help in other projects" is off, and only the general kinds
 * once it is on, which is what memory_anticipate does too (claudeNotesShare.ts). A lesson the substance gate holds back is
 * never handed to an agent, whichever door it reads through.
 */
function visibleNotes<T extends NoteRow>(rows: T[], project?: string): T[] {
  return withoutCandidates(project ? rows : withoutUnshareableNotes(rows, getShareNotesAcrossProjects()))
}

// The store cuts a read to its limit before visibleNotes drops anything, so each door asks again, deeper, when that left it
// short (doorFill.ts). These are the numbers the store itself reads a missing limit and a large one by (swarmMemory.ts); the
// graph walk has no clamp of its own, so a deeper read of it stops at the same 100 the search doors do.
const SEARCH_READ: FillBounds = { fallback: 10, ceiling: 100 }
const LIST_READ: FillBounds = { fallback: 50, ceiling: 500 }
const RELATED_READ: FillBounds = { fallback: 5, ceiling: 100 }
const GRAPH_READ: FillBounds = { fallback: 20, ceiling: 100 }

/**
 * The saved-notes pass's deps (claudeNotesIngest.ts): one definition for the indexer tick, the "Remove imported
 * notes" undo and the switch that starts a pass at once. The pass reads nothing unless the switch is on AND the user has said
 * yes to connecting their agents (the consent every agent integration is gated on). An install an older version connected, that
 * nobody has asked yet, does not count: it keeps working in the narrower form v1.49 gave it, and this read is new.
 *
 * `roots: noteRoots` is the ONE call site that names the roots: once fix/accounts154 merges, noteRoots() (claudeNotesIngest.ts)
 * returns `walkRoots(transcriptRoots('claude'))`, so every sign-in profile's notes are read. Its comment lists what that switch
 * needs besides (the removal of a note that is gone must first be made to work per root).
 */
/** The Claude-notes pass's memory writes, with the folders they wrote for remembered (WPA fix M9: those projects' Ask primers are
 *  warmed when the pass ends, warmNotesProjects). */
const notesWrites = trackWrittenProjects(bulkWrite)
/** Warms, with a new build each, the Ask primer of every project the last Claude-notes pass wrote notes for. */
function warmNotesProjects(): void {
  for (const project of notesWrites.take()) void askPrimerWarm(project, { force: true })
}
function claudeNotesDeps(): NotesDeps {
  return {
    enabled: getIndexClaudeNotes,
    connected: () => isAgentIntegrationGrantedAsync(agentIntegrationPaths()),
    roots: noteRoots,
    fs: realNotesFs,
    manifest: fileManifest(app.getPath('userData')),
    store: { write: notesWrites.write, remove: bulkDelete, list: memoryList },
    stopped: () => appQuitting,
    // The id the store stamps on this computer's entries once memory sync has one (fix/memsync); until then, none.
    ownOrigin: async () => {
      const id = ((await getSyncStatus()) as { deviceId?: unknown }).deviceId
      return typeof id === 'string' && id ? id : undefined
    },
  }
}

// Mneme entity layer: upsert an `entity` node by name (idempotent via content-hash)
// and return its id, so a distilled lesson can link to the files/functions/errors it
// references — the connective tissue the knowledge graph was missing. Low importance
// so entity stubs never dominate recall. Best-effort: never breaks reflection.
async function ensureEntityNode(name: string, project?: string): Promise<string | null> {
  const n = (name || '').trim()
  if (!n) return null
  try {
    const e = await memoryWrite({
      agentId: 'mneme',
      kind: 'fact',
      memoryType: 'entity',
      content: n,
      source: 'mneme',
      importance: 0.3,
      ...(project ? { project } : {}),
      // WP-D: scope the DEDUP hash by projectKey so `parse` in repoA and repoB are DISTINCT entity
      // nodes (no false cross-repo conflation). Content stays the bare name (entities:[content] clean).
      hash: entityDedupHash(n, project ? projectKeyOf(project) : undefined),
    }, BULK)
    return e?.id ?? null
  } catch {
    return null
  }
}

// v1.23 C5 — the issue->location predictor, wired to the real code graph + memory bridge.
// Reused by the code_locate MCP tool, the code:locate IPC, and the proactive-on-error hook.
//
// codeLocate is a SYNC planner and its `history` dep returns an ARRAY — but symbolHistory now lives
// in the memory process. Handing it the async proxy would `.map()` a Promise, throw, get swallowed by
// the catch below, and make code_locate return [] forever: a feature that silently stops working.
//
// So the history is PRE-FETCHED. signals() and resolve() (the code graph) are both still sync and in
// main, so the exact set of queries codeLocate will ask for is derivable up front — it asks for each
// resolved symbol's NAME, and for each token that resolved to files. Same queries, same answers, and
// the planner keeps a sync dep.
async function locateIssueSites(issue: string, projectKey?: string, limit?: number): Promise<LocatedSite[]> {
  try {
    const resolveOne = (token: string): { symbols: LocatorSymbol[]; files: string[] } => {
      const r = resolveToken(token, projectKey)
      return { symbols: r.symbols.map((s) => ({ id: s.id, name: s.name, file: s.file })), files: r.files }
    }
    const tokens = proactiveSignals(issue) || []
    const queries = new Set<string>()
    for (const token of tokens) {
      let r: { symbols: LocatorSymbol[]; files: string[] }
      try { r = resolveOne(token) } catch { continue }
      for (const s of r.symbols) queries.add(s.name)
      if (r.files.length > 0) queries.add(token)
    }
    // proactiveSignals is capped (MAX_SIGNALS), so this is a bounded handful of round trips, not a
    // per-token stampede — and they go out concurrently.
    const histories = new Map<string, LocatorMemory[]>()
    await Promise.all([...queries].map(async (q) => {
      try {
        // The locator's `why` is lesson text read straight from the store, past every correction filter, so a
        // lesson the substance gate holds back (the `candidate` tag) is dropped here.
        const rows = withoutCandidates(await symbolHistory(q, projectKey))
        histories.set(q, rows.map((e) => ({ id: e.id, content: e.content, importance: e.importance, ts: e.ts, memoryType: e.memoryType })))
      } catch { histories.set(q, []) }
    }))
    return codeLocate(
      issue,
      {
        signals: (t) => proactiveSignals(t),
        resolve: resolveOne,
        history: (q) => histories.get(q) ?? [], // sync closure over already-resolved data
        impact: (name) => codeImpact(name, 6, projectKey).length,
        now: Date.now(),
      },
      { limit },
    )
  } catch {
    return []
  }
}

// v1.23 C7 — OPTIONAL headless LLM enrichment of reflection, OFF by default. With Settings ▸ Memory
// "Smarter lessons" on (or TERMPOLIS_MNEME_DISTILLER=1 for a run), a high-value episode ALSO gets a
// cheap `claude -p --model haiku` lesson (net-positive on tokens: the stored lesson prevents later
// re-derivation). The zero-token deterministic extractor always runs regardless, and the distiller
// never throws — so reflection can't be broken by enabling it. Read per episode, so the switch takes
// effect on the next reflection without a restart.
const MNEME_DISTILLER_FORCED = process.env.TERMPOLIS_MNEME_DISTILLER === '1'
const distillerEnabled = (): boolean => MNEME_DISTILLER_FORCED || getDistillWithHaiku()
const headlessDistiller = makeHeadlessDistiller()

/**
 * Mneme reflex: when a swarm task finishes, learn from it — ground the outcome
 * into self-competence and reflect the episode into distilled lessons.
 * Deterministic (zero-token) distillation by default. Fully guarded and
 * fire-and-forget: reflection never breaks or delays the task-update path.
 */
async function reflectOnTask(
  task: { id?: string; title?: string; description?: string; result?: string; project?: string } | null | undefined,
  status: string,
  result?: string,
): Promise<void> {
  try {
    // `link` is a SYNC void dep and memoryLink is now a Promise. Collect the edges the reflector
    // decides on and mint them after it returns — awaited, so reflectOnTask still completes with the
    // graph fully written (a fire-and-forget `void memoryLink(...)` would leave the edges racing the
    // next read, and drop a rejection on the floor).
    const edges = collectEdges('reflect')
    const res = await onTaskComplete(
      {
        id: task?.id ?? 'unknown',
        status,
        title: task?.title,
        description: task?.description,
        result: result ?? task?.result,
        project: task?.project,
        source: 'swarm',
      },
      {
        distill: (ep) => distillEpisode(ep, distillerEnabled() && isHighValueEpisode(ep) ? { llm: headlessDistiller } : {}),
        write: (input) => bulkWrite(input),
        recordOutcome,
        now: Date.now(),
        link: edges.collect,
        ensureEntity: ensureEntityNode,
        resolveCode: (names, project) => resolveCodeRefs(names, graphKeyForRoot(project ?? '')),
      },
    )
    await edges.flush()
    try {
      if (res.fired && res.lessons > 0) {
        recordMetric({ t: 'reflect', ts: Date.now(), lessons: res.lessons, skipped: res.skipped })
        auditMemory({ event: 'learn', kind: 'reflect', detail: `${res.lessons} lesson(s) distilled from a task` }) // WP-E
      }
    } catch { /* best effort */ }
  } catch {
    /* best effort — reflection never breaks task completion */
  }
}

// Per-terminal reflection cursors for solo-session learning: how far each agent
// terminal's transcript has already been reflected, so each pass only distils the
// newly-appended turns. In-memory (terminal ids are per-session uuids); a lost cursor
// just re-reads, and the content-addressed store dedups any overlap.
import { buildContextPrimer, type PrimerRecent, type PrimerSearch } from './contextPrimer'
import { createPrimerCache } from './primerCache'
import { createAskPrimer, createAskPrimerWarm, lockAwareBuild, trackWrittenProjects } from './askPrimer'
import { expandShortPath, liveProjectKeyAliases, loweredAliasKeys } from './projectKey'
import type { HostLaneName } from './hostLane'
import { createPrimerRecent } from './primerLane'
import { getPrimerLimit, setPrimerLimit, getVectorQuantize, setVectorQuantize, initMemorySettings, getLearnFromConversations, setLearnFromConversations, getIndexClaudeNotes, setIndexClaudeNotes, getShareNotesAcrossProjects, setShareNotesAcrossProjects, getDistillWithHaiku, setDistillWithHaiku, getRerankSearch, setRerankSearch } from './memorySettings'
import { initAutoUpdater } from './autoUpdater'
import { scheduleNoNewPrivsNotice } from './noNewPrivs'
import { installSudoAskpass, sudoAskpassPath } from './sudoAskpass'
import type { SessionData } from './types'
import { v4 as uuidv4 } from 'uuid'

import { ok, err } from './ipcResult'
import { registerConsoleListTestIpc } from './consoleListTestIpc'
import {
  noteTerminalClosed as remoteNoteTerminalClosed,
  noteTerminalOutput as remoteNoteTerminalOutput,
  realBridgeTransport,
  registerRemoteIpc,
  startRemoteBridgeHost,
  stopRemoteBridgeHost,
} from './remoteHost'
import { createRemoteTerminals } from './remoteTerminals'
import { createLiveSession, type CreatedTerminal, type LivePage } from './liveSession'
import { loadRemoteSettings } from './remoteSettings'
import {
  linkedInitForRemote,
  linkedStartOverForRemote,
  linkedToolCall,
  registerLinkedIpc,
  startLinkedHost,
  stopLinkedHost,
} from './linkedHost'

// Bypass for the agents-running close guard: armed when the user clicks
// "Restart" on a downloaded update, so the quit from quitAndInstall isn't
// intercepted (and cancelled) by the confirm dialog. Also armed right before a
// macOS Move to Applications, which quits the app from inside the move — and
// disarmed again if the move didn't happen.
let quittingForUpdate = false

// Armed by before-quit. app.quit() emits before-quit and only THEN closes the windows, and a
// close listener that calls preventDefault cancels the whole quit. By then the terminals are
// already killed and the background services stopped, so there is nothing left to confirm, and
// holding the window only strands the app: on macOS the window then closed by itself and, since
// window-all-closed never quits there, Termpolis sat in the Dock offline -- the first Cmd+Q never
// quit. Disarmed when a window is created again (a quit something else cancelled).
let appQuitting = false

let mainWindow: BrowserWindow | null = null

// Buffer terminal output for MCP read_output (capped at 32KB per terminal)
const terminalOutputBuffers: OutputBuffers = new Map()
// Where a terminal's output ends: what each write to its line is stamped with (shellLine.ts, 1.63.4).
setLineOutputEnd((id) => readOutputFrom(terminalOutputBuffers, id, 0).nextOffset)

// Track terminals created via MCP (swarm) so we can enforce agent commands
const mcpCreatedTerminals = new Set<string>()

// The terminals of those a paired phone opened, until the saved session lists them.
const remoteTerminals = createRemoteTerminals()
const liveSession = createLiveSession()

// Every terminal a phone opened, and the agent each one was opened to start, until
// that agent is typed. A phone's agent asks before it acts unless the desktop user
// turned on unattended phone agents (1.60): it is typed as the phone sent it, never
// with the swarm's --dangerously-skip-permissions or `-a never`.
const phoneTerminals = new Set<string>()
const phoneLaunches = new Map<string, string>()
/** The account a browser picked for the agent it launched in each terminal (1.66): its registry id and the
 *  shell it is typed into, until the launch line is typed. Main resolves the id; the browser sent no path. */
const phoneAccounts = new Map<string, { accountId: string; shellType: string }>()

/** What the user called a terminal, or '' when nothing is on record.
 *
 *  Names matter to the agent-status detector -- "please restart claude" is a
 *  blocked state for Claude and ordinary output for anything else -- and the
 *  remote status pump asks once per watched terminal per second. Cached, because
 *  the answer lives in the session file and this process is the one pumping
 *  every PTY in the window. */
const terminalDisplayName = createTerminalNameLookup({
  load: () => loadSession().terminals,
  now: () => Date.now(),
})
const MAX_MCP_TERMINALS = 8 // Cap concurrent swarm agent terminals to limit memory

import { isAgentBinary, sanitizeAgentCommand } from './agentCommandSanitizer'
import { agentSearchDirs, findCommandInDirs, getAgentExtraPathsAsync, getExtendedPath, primeInteractiveShellPath } from './agentPaths'
import { safeGitAsync, isValidGitRef, parseSafeCommand, runSafeCommandAsync } from './gitCommand'
import { setProcSpawner, startProcAskHost, execShellOffThread, execCaptureOffThread, shutdownProcHost, endProcHostGroupsNow } from './procClient'
import { createTerminalTreeKiller, setTerminalTreeKiller } from './terminalTreeKill'
import { createProcHostTransport } from './procHostTransport'
import { setPtyHostSpawner, startPtyHost, shutdownPtyHost, connectRendererPort, onPtyHostReady, onPtyHostDown, onPtyHostInput, ptyHostRouted, ptyHostSync } from './ptyHostClient'
import { installDirectTyping } from './directTyping'
import { createPtyHostTransport } from './ptyHostTransport'
import { cachedGit, gitRoot, invalidateGitCache } from './gitCache'
import { createCwdWatchTable } from './gitWatcher'
import { createWatchClient } from './watchClient'
import { createWatchHostTransport } from './watchHostTransport'
import { WATCH_MIN_INTERVAL_MS, setWatchGatesPaused } from './watchGuard'
import { scopedTriggerWatch } from './scopedWatch'
import { installApplicationMenu, globalHotkeys } from './appMenu'
import { writeSecureFile } from './secureFile'
import {
  initWorkspaceTrust,
  isWorkspaceTrusted,
  trustWorkspace,
  revokeWorkspaceTrust,
  listTrustedWorkspaces,
  ensureWorkspaceTrust,
} from './workspaceTrust'
import { resolveNodeCommand, resolveNodeRunner, termpolisServerEntry, hasPrimerHook, type ServerEntry } from './agentMcpRegistry'
import { createRelayMain, relayPaths, profileReady } from './relayMain'
import { createLinkedJobMcp } from './linkedJobMcp'
import {
  resolveAgentIntegrationPaths,
  bootAgentIntegration,
  disconnectAgentIntegration,
  getAgentIntegrationStatus,
  isAgentIntegrationGrantedAsync,
  agentMemoryHookAsync,
  isLeanModeOnAsync,
  setAgentIntegration,
  isFolderTrustAllowed,
  trustFolderForAgents,
  prepareCodexLaunch,
  removeCodexHomeTrust,
  conductorMcpConfig,
  codexHasTermpolisServer,
  isAgentIntegrationConnected,
  type AgentIntegrationPaths,
  type AgentIntegrationRuntime,
} from './agentIntegrationManager'
import { LEAN_RULE } from '../shared/leanText'
import {
  accountSettingsEnv, codexHomeFor, connectedProfileTargets, endAccountSignIns, forgetTerminalAccount, isTerminalAccountConnected,
  checkRemoteAccount, remoteAccountLine, remoteAccountList,
  firstPromptTerminal, noteSwarmWorker, noteTypedInput, noteWorkerCommand, noteWorkerInput, registerAccountsIpc, resolveAccountTarget, resolveLaunchTarget, withLimitChooser, workerStopCarried,
} from './accountsIpc'
import { relaunchLockReason, locks as relaunchLocks, releaseLease, takeLease } from './accountSwitch'
import { onFirstPrompt } from './primerSessionGuard'
import { isTerminalAnswer } from '../shared/terminalAnswers'
import { lastForeignWrite, noteForeignWrite, setLineOutputEnd } from './shellLine'
import { AGENT_INTEGRATION_IPC, isUnsafeTrustRoot, type AgentIntegrationSetRequest } from '../shared/agentIntegration'
import {
  createAppPage,
  fileUrlOf,
  installDeviceRefusals,
  installPermissionPolicy,
  refuseBluetooth,
  setGestureCamera,
  type PermissionPolicyDeps,
} from './permissionPolicy'
import { dropCameraOnLeave, registerHandControlIpc, withHandControlGate } from './handControl'
import {
  repairWindowsShortcuts,
  defaultShortcutPaths,
  restoreVanishedTaskbarPin,
  taskbarPinPath,
  readTaskbarPinRecord,
  exeInstallStamp,
  stampFile,
  type ShortcutWriteDetails,
} from './windowsShortcutRepair'

/** Start the Headroom proxy child unless it is already running — at boot, or when the user
 *  switches it back on. Both are re-checked after the port lookup: a second flip may have started
 *  it meanwhile, or the user may have switched it straight back off. */
function ensureHeadroomProxy(): void {
  if (isProxyStarted()) return
  // A start that does not happen says so, or a launch waiting for the proxy's first answer would wait out its cap.
  void pickFreePort().then((port) => {
    if (port > 0 && !isProxyStarted() && isProxyEnabled()) startProxy({ port })
    else if (!isProxyStarted()) abandonProxyStart()
  }).catch(() => abandonProxyStart())
}

// 1.65.0: the proxy starts with the other helpers, after the window. A Claude or Codex terminal opened before the
// proxy's first child has answered waits for that answer, so it is not launched direct for its whole life; at most
// this long. Nothing waits when the proxy is switched off or the user's own environment routes Anthropic traffic.
const PROXY_FIRST_ANSWER_WAIT_MS = 15_000
async function awaitProxyFirstAnswer(): Promise<void> {
  try {
    if (!isProxyEnabled() || userRoutingVar()) return
    await whenProxyAnswered(PROXY_FIRST_ANSWER_WAIT_MS)
  } catch { /* a wait is never worth a failed launch */ }
}

// Load the window/taskbar icon from a Buffer. We previously used
// nativeImage.createFromPath, but the assets/ dir lives INSIDE app.asar and
// createFromPath's native file read does NOT reliably resolve asar paths — it
// returned an EMPTY image, so `icon` was dropped and Windows showed the generic
// taskbar icon. fs (Electron-patched) reads the asar entry correctly, and a PNG
// buffer is a format nativeImage always decodes; Electron downscales it for the
// taskbar/title bar. The crisp multi-size .ico is what electron-builder stamps
// onto the exe + Start-menu/taskbar shortcut (build.win.icon).
function loadWindowIcon() {
  try {
    const buf = readFileSync(join(__dirname, '../../assets', 'logo-termpolis.png'))
    const img = nativeImage.createFromBuffer(buf)
    return img.isEmpty?.() ? undefined : img
  } catch {
    return undefined
  }
}

/**
 * The crash-watch "the OS is ending the session" handler, once installCleanExitGuards has produced
 * it. Held here because `session-end` is a BrowserWindow event and the window is recreated (macOS
 * 'activate'), so every new window has to pick it up again.
 */
let onSessionEnd: (() => void) | null = null

/** http(s) only: the one kind of link Termpolis hands to the user's browser. */
function isWebUrl(url: string): boolean {
  try {
    const { protocol } = new URL(url)
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

/** The page the window loads in a build: out/renderer/index.html. */
const rendererIndexFile = (): string => join(__dirname, '../renderer/index.html')

/** The Termpolis page as the window committed it (createWindow tracks it); computed until then. */
const appPage = createAppPage(() => process.env['ELECTRON_RENDERER_URL'] || fileUrlOf(rendererIndexFile()))

/** What the permission policy (permissionPolicy.ts) grants against: the Termpolis page, in the Termpolis window. */
const permissionDeps: PermissionPolicyDeps = {
  appPageUrl: () => appPage.url(),
  isAppContents: (wc) => wc != null && wc === mainWindow?.webContents,
}

/** This launch's native splash (launchNotice.ts decides when, launchSplash.ts draws it), until the page paints. */
let launchNotice: LaunchNotice | null = null
let launchSplash: LaunchSplash | null = null

/** The flag file that says the last launch was held, in userData. */
function launchHeldFlagPath(): string {
  return join(app.getPath('userData'), HELD_FLAG_FILE)
}

/** Where the native splash's module and images are: resources/launch-splash in a release (build.win.extraResources),
 *  the build output and the renderer's own images in a dev tree. */
function launchSplashFile(name: 'launchsplash.node' | 'termpolis-mark@2x.png' | 'termpolis-tag@2x.png'): string {
  if (app.isPackaged) return join(process.resourcesPath, 'launch-splash', name)
  return name.endsWith('.node')
    ? join(__dirname, '../../native/launchsplash/out/x64', name)
    : join(__dirname, '../../src/renderer/src/assets/intro', name)
}

/** native/launchsplash's module, loaded on first use; null where there is none (only x64 Windows has one). */
let launchSplashModule: SplashNative | null | undefined
function loadLaunchSplashModule(): SplashNative | null {
  if (launchSplashModule !== undefined) return launchSplashModule
  launchSplashModule = null
  if (process.platform !== 'win32' || process.arch !== 'x64') return null
  try {
    const file = launchSplashFile('launchsplash.node')
    if (!existsSync(file)) return null
    const mod: { exports: unknown } = { exports: {} }
    process.dlopen(mod, file)
    const m = mod.exports as Partial<SplashNative>
    if (typeof m.show === 'function' && typeof m.text === 'function' && typeof m.close === 'function') {
      launchSplashModule = m as SplashNative
    }
  } catch (err) {
    logToApp('warn', 'main', [`[startup] launch splash module did not load: ${(err as Error)?.message ?? err}`])
  }
  return launchSplashModule
}

/** The splash's name mark or tag line at this size, as premultiplied BGRA (what toBitmap gives on Windows). */
const launchSplashImages = new Map<string, Electron.NativeImage>()
function launchSplashImage(which: 'mark' | 'tag', width: number, height: number): Bitmap | null {
  try {
    const name = which === 'mark' ? 'termpolis-mark@2x.png' : 'termpolis-tag@2x.png'
    let src = launchSplashImages.get(name)
    if (!src) {
      src = nativeImage.createFromBuffer(readFileSync(launchSplashFile(name)), { scaleFactor: 1 })
      launchSplashImages.set(name, src)
    }
    if (src.isEmpty() || width <= 0 || height <= 0) return null
    const img = src.resize({ width, height, quality: 'best' })
    const size = img.getSize()
    const data = img.toBitmap()
    if (data.length < size.width * size.height * 4) return null
    return { width: size.width, height: size.height, data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) }
  } catch {
    return null
  }
}

/** Puts the native splash over `win` (launchSplash.ts). */
function putUpLaunchSplash(win: BrowserWindow): boolean {
  launchSplash?.close()
  launchSplash = showLaunchSplash({
    native: loadLaunchSplashModule,
    window: win,
    bounds: () => electronScreen.dipToScreenRect(win, win.getBounds()),
    scaleFactor: () => electronScreen.getDisplayMatching(win.getBounds()).scaleFactor,
    image: launchSplashImage,
    reducedMotion: () => {
      try { return systemPreferences.getAnimationSettings().prefersReducedMotion } catch { return false }
    },
    now: () => Date.now(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
    log: (line) => logToApp('info', 'main', [line]),
  })
  return launchSplash !== null
}

/** Windows' busy bar on the taskbar button, while the window waits for its first frame (1.64.7). */
function showLaunchBusy(on: boolean): void {
  if (process.platform !== 'win32') return
  try { mainWindow?.setProgressBar?.(on ? 2 : -1, on ? { mode: 'indeterminate' } : undefined) } catch { /* a taskbar hint is never worth a failed launch */ }
}

function takeDownLaunchSplash(): void {
  launchSplash?.close()
  launchSplash = null
  // The images are only needed while it is up.
  launchSplashImages.clear()
}

/** Whether the screen is locked or the computer asleep: nobody can see the window then, whatever the window says. */
let screenAway = false
let wakeGate: { stop(): void } | null = null
/** Tells the page whether anyone can see the window (and so whether Lumopolis may keep its microphone open). */
function sendWindowShown(): void {
  const w = mainWindow
  if (!w || w.isDestroyed()) return
  const shown = !screenAway && w.isVisible() && !w.isMinimized()
  // Hidden, minimised, locked or asleep: the "Hey Lumo" gate closes whatever the page does.
  if (!shown) wakeGate?.stop()
  w.webContents.send('window:shown', shown)
}

function createWindow() {
  appQuitting = false
  // If the icon fails to load we leave `icon` undefined so the OS uses the
  // executable's embedded icon, never a blank one.
  const windowIcon = loadWindowIcon()
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 600,
    minHeight: 400,
    title: 'Termpolis',
    icon: windowIcon ?? undefined,
    backgroundColor: '#1e1e1e',
    frame: false,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    // Electron 43 rounds a frameless window's corners on Linux wherever the desktop draws them,
    // which clips the custom close button in the top-right corner. Square, as before. (Electron
    // 30 only reads this on macOS, where the default stays.)
    ...(process.platform === 'linux' ? { roundedCorners: false } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // A terminal is not a web page: its content arrives from a PTY on its own schedule and has to
      // keep flowing whether or not anyone is looking at the window. Chromium's default is to
      // throttle timers and stop requestAnimationFrame outright once a window is hidden or
      // OCCLUDED — and on Windows a window with anything sitting on top of it is occluded, not
      // merely unfocused. That froze every terminal for as long as something covered Termpolis:
      // agent output stopped rendering, keystroke echo went dark, and the backlog dumped in one
      // burst on refocus. See outputThrottle.ts, which pairs a timer watchdog with rAF so the
      // buffer drains even if a frame never comes.
      backgroundThrottling: false,
    },
  })

  // Defensive: explicitly (re)assert the taskbar/window icon after creation —
  // some Windows setups don't apply the constructor `icon` to the taskbar button
  // until it's set on the live window.
  if (windowIcon) { try { mainWindow.setIcon(windowIcon) } catch { /* non-fatal */ } }

  // Permissions: an allowlist, granted only to the Termpolis page in this window (permissionPolicy.ts):
  // the microphone for voice, the camera only while hand control is on, the clipboard and
  // notifications. Everything else is refused and logged. app.on('session-created') puts the same
  // policy on every session; this is the window's own, set again for a window macOS re-creates.
  // NOTE: packaged macOS builds also need NSMicrophoneUsageDescription + the audio-input
  // entitlement (build config).
  installPermissionPolicy(mainWindow.webContents?.session, permissionDeps)
  installDeviceRefusals(mainWindow.webContents?.session)
  // Grant against the page URL as Chromium commits it on the load below (a UNC install path is
  // spelled differently from the computed one).
  appPage.track(mainWindow.webContents)
  dropCameraOnLeave(mainWindow.webContents, setGestureCamera)

  // The window only ever shows Termpolis itself. A link opened with window.open goes to the user's
  // browser, never into a second Electron window, which would be another page in the app. Nothing may navigate this window away either: a plain link, or a
  // file dropped outside a terminal pane, would otherwise replace the app with that page, preload
  // API and all.
  mainWindow.webContents?.setWindowOpenHandler?.(({ url }) => {
    if (isWebUrl(url)) shell.openExternal(url).catch(() => { /* no browser to hand it to */ })
    return { action: 'deny' }
  })
  mainWindow.webContents?.on?.('will-navigate', (event, url) => {
    event.preventDefault()
    if (isWebUrl(url)) shell.openExternal(url).catch(() => { /* no browser to hand it to */ })
  })

  mainWindow.webContents?.once?.('did-start-loading', () => startupTimer.mark('navigation'))
  // 1.64.7: until the page's first frame, the taskbar button shows Windows' busy bar. A managed computer's
  // security software can hold the page's start for a minute, and a blank window with no sign of life reads as
  // a broken app. It ends at the first paint, once the page has loaded (a renderer that threw as it started paints
  // nothing), or when the page fails to load or its process goes.
  showLaunchBusy(true)
  // 1.65.1: on a launch the computer's security software holds, the Termpolis splash is drawn natively over the empty
  // window until the page's first painted frame (launchNotice.ts, launchSplash.ts); LaunchIntro then shows as it always
  // does. Never in the end-to-end tests (TERMPOLIS_TEST_NO_SPLASH, e2e/global-setup.ts), so no spec meets it by chance.
  launchNotice?.closed()
  const splashWindow = mainWindow
  launchNotice = process.env.TERMPOLIS_TEST_NO_SPLASH === '1' ? null : startLaunchNotice({
    platform: process.platform,
    lastHeld: () => existsSync(launchHeldFlagPath()),
    setHeld: (held) => {
      if (held) writeFileSync(launchHeldFlagPath(), '1')
      else rmSync(launchHeldFlagPath(), { force: true })
    },
    show: () => !splashWindow.isDestroyed() && putUpLaunchSplash(splashWindow),
    hide: takeDownLaunchSplash,
    now: () => Date.now(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
    log: (line) => logToApp('info', 'main', [line]),
  })
  // did-stop-loading, not did-finish-load: the ask host's start owns that one (SHELLFLAKE P5 counts it), and the busy
  // bar only needs to know the page is no longer loading, whichever way it ended.
  mainWindow.webContents?.once?.('did-stop-loading', () => showLaunchBusy(false))
  mainWindow.webContents?.once?.('did-fail-load', () => { showLaunchBusy(false); launchNotice?.closed() })
  mainWindow.webContents?.once?.('render-process-gone', () => { showLaunchBusy(false); launchNotice?.closed() })
  // The helper processes start once the page is up (dom-ready: the splash is on screen by then), or it painted, or it
  // can't (failed, its process went), or the fallback timer ran out: whichever is first, once per launch.
  mainWindow.webContents?.once?.('dom-ready', () => { deferredStart.trigger('dom-ready') })
  mainWindow.webContents?.once?.('did-fail-load', () => { deferredStart.trigger('load-failed') })
  mainWindow.webContents?.once?.('render-process-gone', () => { deferredStart.trigger('renderer-gone') })
  deferredStart.arm()
  // At once, except in an e2e launch that holds the page until its init scripts are in (e2eLoadGate.ts).
  const win = mainWindow
  const loadPage = (): void => {
    if (process.env['ELECTRON_RENDERER_URL']) {
      win.loadURL(process.env['ELECTRON_RENDERER_URL'])
    } else {
      win.loadFile(rendererIndexFile())
    }
  }
  loadWhenE2eReleased(win, loadPage)

  // Confirm close when AI agents are running. Skipped in test mode, and skipped
  // when the user already chose Restart for an update — the agents-running
  // dialog must not interject and cancel the update's restart.
  let forceClose = false
  mainWindow.on('close', (e) => {
    if (forceClose || quittingForUpdate || appQuitting || process.env.NODE_ENV === 'test') return
    // A page whose process is dead never answers, and the window could not be closed.
    if (mainWindow?.webContents.isCrashed?.()) return
    // Ask renderer if agents are running, show in-app dialog if so
    const hasAgents = mainWindow?.webContents.executeJavaScript(
      `(() => { try { return window.__termpolis_has_agents?.() ?? false } catch { return false } })()`
    )
    hasAgents?.then((running: boolean) => {
      if (running) {
        // Send event to renderer to show in-app close confirmation dialog
        mainWindow?.webContents.send('app:confirm-close')
      } else {
        forceClose = true
        mainWindow?.close()
      }
    }).catch(() => {
      forceClose = true
      mainWindow?.close()
    })
    e.preventDefault()
  })

  // Renderer confirmed force close
  ipcMain.on('app:force-close', () => {
    forceClose = true
    mainWindow?.close()
  })

  // A Windows session end (force shutdown / restart / log off) is a BrowserWindow event, and the
  // window outlives neither a close nor a macOS re-activate — so it re-attaches on every creation.
  // Without it the marker stays uncleared and the next launch reports a phantom crash (#20).
  if (onSessionEnd) mainWindow.on('session-end', onSessionEnd)

  // The page that used them is gone (closed on a Mac, where the app runs on, or crashed): their 1 GB goes too. A new page
  // starts them again.
  const letGo = (): void => { voiceClient.release(); brainClient.release() }
  // Its process died (out of memory, say): the page is loaded again, or the window would stay blank for good with its
  // terminals running on unseen (session:load gives them back). One that keeps dying is given 10 s between tries.
  let deaths: number[] = []
  mainWindow.webContents?.on?.('render-process-gone', (_event, details) => {
    letGo()
    if (details?.reason === 'clean-exit') return
    console.error(`[window] its process ended (${details?.reason}); loading the page again`)
    const now = Date.now()
    deaths = [...deaths.filter((t) => now - t < 60_000), now]
    setTimeout(() => { if (!appQuitting && !win.isDestroyed?.()) loadPage() }, deaths.length > 3 ? 10_000 : 0)
  })
  mainWindow.on('closed', () => { mainWindow = null; launchNotice?.closed(); letGo() })
  // Whether anyone can see the window: backgroundThrottling is off (above), so the page's own visibility never
  // changes when the window is minimised or hidden. Lumopolis stops drawing frames while it cannot be seen.
  const sendShown = sendWindowShown
  mainWindow.on('minimize', sendShown)
  mainWindow.on('restore', sendShown)
  mainWindow.on('hide', sendShown)
  mainWindow.on('show', sendShown)
  // Some window managers emit minimize but never restore: gaining focus means the window is back too.
  mainWindow.on('focus', sendShown)
  // Each load of the page gets its own direct typing line to the pty host (directTyping.ts).
  directTyping.attachWindow(mainWindow)
}

// IPC Handlers

// Clipboard — routed through Electron's native clipboard module (main process)
// rather than the renderer's navigator.clipboard. The web Clipboard API is gated
// on the calling document being focused; when the user clicks a terminal
// context-menu item, focus has left xterm's hidden textarea, so
// navigator.clipboard.writeText/readText reject and copy/paste silently no-op
// (the keyboard path works because it fires while the textarea is still focused).
// The main-process clipboard module has no focus/permission gate.
ipcMain.handle('clipboard:write-text', (_e, { text }: { text?: string }) => {
  clipboard.writeText(typeof text === 'string' ? text : '')
  return ok()
})
ipcMain.handle('clipboard:read-text', () => ok(clipboard.readText()))
ipcMain.handle('clipboard:write-rich', (_e, { text, html }: { text?: string; html?: string }) => {
  clipboard.write({ text: text ?? '', html: html ?? '' })
  return ok()
})

// Which terminals the renderer listens to (terminal:subscribe / terminal:unsubscribe): main sends terminal:data for those only.
registerTerminalDataRouting(ipcMain)

// The extra environment of a Claude terminal: the proxy route, when the proxy is up, and the user's opt-in
// context window, which has nothing to do with the proxy (headroom/shapingEnv.ts). The only place the proxy
// route is taken, so a spawn site cannot carry one and miss the other.
//
// A launch on an account (1.54.6 switcher) reads that account's profile on both counts: the proxy steps aside
// for the profile's own routing (accountSettingsEnv), and a window the profile's settings already hold beats
// ours (readSettings from the profile folder, not Termpolis's default Claude folder). No account = the
// default folder, as before. A terminal moved to another sign-in LATER, by a typed line, keeps the env it
// was created with: docs/DOCUMENTATION.md names that limit.
const claudeLaunchEnv = async (cwd: string, accountId?: unknown) => {
  await awaitProxyFirstAnswer()
  const paths = agentIntegrationPaths()
  const profileDir = accountId === undefined ? null : (resolveAccountTarget(paths, accountId).target?.dir ?? null)
  return buildClaudeLaunchEnv(cwd, {
    settings: getHeadroomSettings,
    proxyEnv: getProxyEnv,
    env: process.env,
    settingsEnv: accountId === undefined ? undefined : () => accountSettingsEnv(paths, accountId),
    readSettings: (dir) => readClaudeWindowSettings(profileDir ?? paths.claudeDir, dir),
  })
}

// v1.55.0 early re-route: a Claude session's first prompt goes to the pane it runs in, so its header
// can offer a better-fitting model while a switch still costs little (the conversation is one turn).
onFirstPrompt((sessionId, prompt, _cwd, named, afterCompact) => {
  const terminalId = firstPromptTerminal(sessionId, named, (t) => terminalOutputBuffers.has(t))
  if (!terminalId) return
  mainWindow?.webContents.send('agent:first-prompt', { terminalId, prompt: prompt.slice(0, 2000), ...(afterCompact ? { afterCompact: true } : {}) })
})

// v1.56.0 per-message routing (messageRouter.ts): the submit hook asks for each message's model, the
// local classifier in the memory host votes, and the proxy runs the message on the pick.
let routerTuning: RouterTuning | undefined
configureRouter({
  classify: (text) => routerClassify(app.getPath('userData'), text),
  setRoute: (terminal, pick) => setProxyRoute(terminal, pick?.family ?? null, pick?.effort ?? null, pick !== null, pick?.down === true),
  // v1.57.0: a subagent's task is routed on its own (its first request waits briefly for this).
  setAgentRoute: (terminal, key, pick) => setProxyAgentRoute(terminal, key, pick?.family ?? null, pick?.effort ?? null, pick !== null, pick?.home === true),
  // v1.58.0: a Codex turn's effort (codexRoute.ts in the proxy waits briefly for it).
  setCodexRoute: (terminal, key, effort) => setProxyCodexRoute(terminal, key, effort),
  forgetCodex: (terminal) => forgetProxyCodexTerminal(terminal),
  // v1.64.6: a Model menu pick the proxy runs with no restart (modelRoute.setPick).
  setPick: (terminal, family) => setProxyPick(terminal, family),
  pinRefused: (terminalId, model) => {
    console.warn(`[termpolis][router] ${terminalId.slice(0, 8)} picked model refused: ${model}`)
    mainWindow?.webContents.send('router:pin-refused', { terminalId, model })
  },
  notify: (e) => { console.log(routeLogLine(e)); mainWindow?.webContents.send('router:message', e) },
  tuning: () => routerTuning,
})
onProxyAgentTask((q) => { void routeAgentTask(q).catch(() => null) })
onProxyCodexTurn((q) => { void routeCodexTurn(q).catch(() => setProxyCodexRoute(q.terminal, q.key, null)) })
ipcMain.handle('router:configure', (_, opts: { mode?: unknown; tuning?: unknown } = {}) => {
  const t = opts?.tuning as RouterTuning | undefined
  if (t && typeof t === 'object' && typeof t.haikuMaxWords === 'number' && t.misroutes && typeof t.misroutes === 'object') routerTuning = t
  return ok(setRouterMode(opts?.mode))
})
ipcMain.handle('router:status', () => ok(getRouterMode()))
// MODELHOME: the model a Claude terminal starts on and comes back to (its launch model, or a Model menu pick).
ipcMain.handle('router:home', (_, opts: { terminalId?: unknown; model?: unknown } = {}) => {
  setTerminalHome(opts?.terminalId, opts?.model)
  return ok()
})
// v1.64.6: the user picked this pane's model in its Model menu. true = the proxy runs its next messages on it, with
// no restart; false = it cannot (messageRouter.pickModel), and the pane restarts the agent on the model instead.
ipcMain.handle('router:pick-model', (_, opts: { terminalId?: unknown; model?: unknown } = {}) =>
  ok(pickModel(opts?.terminalId, opts?.model, isProxyEnabled() && isProxyHealthy())))
// The user moved a message to another model: the classifier keeps its vector (never its text) as an example.
ipcMain.handle('router:learn', async (_, opts: { prompt?: unknown; label?: unknown } = {}) => {
  const label = opts?.label
  if (typeof opts?.prompt !== 'string' || !opts.prompt.trim() || !isSeedLabel(label)) return err('Invalid example')
  try { return ok(await routerLearn(app.getPath('userData'), opts.prompt.slice(0, 2000), label)) } catch (e: any) { return err(e?.message ?? 'Could not learn') }
})

ipcMain.handle('terminal:create', async (_, { id, shellType, cwd, extraPaths, claudeHeadroom, accountId, limitWatch, autoModel, codexRoute }) => {
  const askedBy = liveSession.reloads()
  try {
    const shells = await detectAvailableShells()
    const shell = shells.find(s => s.type === shellType) ?? shells[0]
    if (!shell) return err('No shell available')
    // The terminal's id rides in a header only through Termpolis's proxy, which strips it (withRouteHeader).
    const launchEnv = claudeHeadroom ? withRouteHeader(await claudeLaunchEnv(cwd, accountId), id) : undefined
    // Only a session the proxy can tell apart is routed: one launched through it, carrying the header.
    // v1.58.0: a Codex terminal is pointed at the proxy (the renderer adds the URL to its command) unless
    // routing is off or the user already chose where Codex talks to (codexLaunch.ts).
    const codexBaseUrl = codexRoute === true && !claudeHeadroom ? await codexLaunchUrl(id, accountId) : null
    if (launchEnv?.TERMPOLIS_HEADROOM_PROXY) registerTerminal(id, autoModel === true)
    else if (codexBaseUrl) registerTerminal(id, autoModel === true, true)
    else forgetTerminal(id)
    // No folder trust is seeded here any more. Opening a terminal is not agreeing to let
    // an agent run in that folder unasked; Claude Code's own trust prompt stays the gate
    // unless the user connected the agents, and then only where Termpolis launches Claude
    // itself (`claude:trust-workspace`, via agentIntegrationManager).
    // What spawnTerminal would look up synchronously, on the thread that echoes every keystroke (the folder
    // that exists, the shell-integration script, NVM's folders), is looked up here, on the thread pool.
    const agentPaths = await getAgentExtraPathsAsync()
    const prep = await prepareSpawn(cwd, shell.executable)
    // Whether the bundled jq/yq/nano are needed is answered before the first terminal opens (start-up primes it, on the
    // proc host); waiting for that answer here is what keeps spawnTerminal from probing with execSync on this thread.
    await primeBundledToolsCheck()
    await new Promise<void>((resolve, reject) => {
      // NOTE: a `setTimeout(() => reject('timeout'), 5000)` "hang guard" used to sit here. It was
      // DEAD CODE: the executor body below is fully SYNCHRONOUS, so clearTimeout always won the
      // race and the timer could never fire. It could never have worked anyway — a blocking
      // synchronous spawn blocks the event loop, so the timer still could not fire. It read like
      // a hang guard and provided none, which is worse than no guard at all.
      try {
        const allExtraPaths = [...agentPaths, ...(extraPaths || [])]
        Promise.resolve(spawnTerminal(id, shell.executable, cwd, (data) => {
          // Buffer first, so the event can carry where this chunk ENDS in the stream: a pane
          // replaying the buffer on mount compares it with the reply's nextOffset, to drop a
          // chunk that is both in its replay and on its way live instead of drawing it twice.
          const end = appendOutput(terminalOutputBuffers, id, data)
          sendTerminalData(mainWindow, id, data, end)
          noteTerminalOutput(id)
          // Mark only. The remote pump reads the buffer on its own 50ms tick, so a
          // paired phone never adds work proportional to PTY chatter -- and with no
          // phone subscribed this is a set lookup that finds nothing.
          remoteNoteTerminalOutput(id)
          // A launch on an account steps aside for that profile's own routing, not the default one's (claudeLaunchEnv).
          // A terminal launched to run an agent Termpolis watches carries the chooser's marker (R6).
        }, allExtraPaths, withLimitChooser(withAutoSubagent(launchEnv, claudeHeadroom === true && autoModel === true), limitWatch), undefined, prep, directTyping.spawnOption(id)))
          // Settles when the shell started: at once here, or when the pty host says so (a spawn there rejects).
          .then(() => { directTyping.afterSpawn(id); resolve() }, reject)
      } catch (e) {
        reject(e)
      }
    })
    // The page that asked was loaded again while the shell started: this answer reaches nobody.
    if (liveSession.reloads() !== askedBy) {
      endTerminal(id)
      return err('The window was loaded again')
    }
    liveSession.opened(id)
    return ok(codexBaseUrl ? { codexBaseUrl } : undefined)
  } catch (e: any) {
    return err(e.message ?? 'Failed to create terminal')
  }
})

/** The base URL a new Codex terminal runs through, or null to launch it as it is (codexLaunch.ts). */
async function codexLaunchUrl(id: unknown, accountId: unknown): Promise<string | null> {
  try {
    if (typeof id !== 'string' || getRouterMode() === 'off') return null
    await awaitProxyFirstAnswer()
    const url = codexProxyBaseUrl(id)
    if (!url) return null
    const paths = agentIntegrationPaths()
    const home = codexHomeFor(paths, accountId)
    if ('error' in home) return null
    return (await codexHomeRoutes(home.home ?? paths.codexHome)) ? null : url
  } catch {
    return null
  }
}

// Heuristic: when the user types `claude`, `codex`, `agy` or `gemini` as
// the start of a command line, the next bytes typed are about to be a prompt
// going to that AI provider's network. We log a terminal_open audit entry
// (only if the audit toggle is on) so security-conscious teams can prove
// "exactly when did developer X launch agent Y in repo Z." `agy` is the
// Antigravity CLI, which every built-in Gemini launch types; it is recorded as gemini. A launch on
// an account in cmd puts `call` in front of the agent (accountLine).
const auditLaunchPattern = /(?:^|[\r\n;&|])\s*(?:call\s+)?(claude|codex|gemini|agy)(?:\s|$)/
const launchedAgentName = (m: RegExpMatchArray | null): string | null => (m ? (m[1] === 'agy' ? 'gemini' : m[1]) : null)
// Strict mode: refuse to forward a `gemini` invocation when the account
// detector says we're on the free OAuth tier. We intercept before the bytes
// hit the PTY, write a clear refusal message to the terminal, and audit it.
const strictBlockPattern = /(?:^|[\r\n;&|])\s*gemini(?:\s|$|\r|\n)/
const recentlyAuditedTerminals = new Map<string, number>()

// Per-terminal "this is an AI session" flag. We set this the first time a
// terminal:write matches auditLaunchPattern (the user typed `claude` /
// `codex` / `gemini`). All subsequent writes on that terminal are
// then auto-scanned for secrets before they reach the PTY.
const aiTerminalFlag = new Set<string>()
// Per-terminal staging buffer: characters typed since the last submit. We
// flush + scan when the user presses Enter (\r or \n) OR when a single
// chunked write is large enough to look like a paste (≥32 chars). This
// keeps the regex pass amortized — at most one per submit / per paste.
const aiInputStaging = new Map<string, string>()
// Per-terminal "we already prompted on this submit" — when redaction fires
// we hold the write and emit a renderer event; the user resolves with allow
// or block. Until they do, we drop further writes for that submit.
const PASTE_THRESHOLD = 32
const STAGE_CAP = 64 * 1024 // 64 KB per terminal — safety bound on staging

// Whether nothing runs in a terminal but its shell, as the OS tells (shellAlone.ts). The model
// switcher polls this after it quits an agent: the agent is gone when this turns true, and typing
// the relaunch any earlier lands in a process that is still shutting down and is lost. The memory
// pointer asks it before it is typed into an agent (useAutoPrimer.ts), by itself: twice per prime,
// up to four times when only the shell seems to run. Only that terminal's own console or process
// group is read, never a process listing. null = cannot tell.
ipcMain.handle('terminal:shell-alone', async (_, { id }: { id?: unknown } = {}) => {
  if (typeof id !== 'string' || !id) return err('Invalid terminal id')
  return ok(await terminalShellAlone(id).catch(() => null))
})
// E2E only (SHELLFLAKE :425): the raw console list for the shellAlone e2e, registered only in a test run that asks for it
// (consoleListTestIpc.ts).
registerConsoleListTestIpc(ipcMain, process.env)

// HOLD-C R8 H8-7 (e): a Windows launch waits on this before it types its agent, so the console was read with the shell alone at the
// prompt the agent's line lands at, the baseline its announce is weighed against, or typing is safe without one (typeAnyway).
// A failed wait is no reading: 'timeout', on which the launch types nothing.
ipcMain.handle('terminal:baseline-ready', async (_, { id }: { id?: unknown } = {}) => {
  if (typeof id !== 'string' || !id) return err('Invalid terminal id')
  return ok(await terminalBaselineReady(id).catch(() => 'timeout' as const))
})

function endTerminal(id: string): void {
  killTerminal(id)
  terminalOutputBuffers.delete(id)
  remoteNoteTerminalClosed(id)
  // Closing from the desktop frees the MCP slot too. Only close_terminal used to, so every
  // agent or phone terminal closed by hand counted against MAX_MCP_TERMINALS until a restart.
  mcpCreatedTerminals.delete(id)
  remoteTerminals.remove(id)
  phoneTerminals.delete(id)
  phoneLaunches.delete(id)
  phoneAccounts.delete(id)
  forgetTerminalAccount(id)
  forgetTerminal(id)
  try { detachWatchers(id) } catch {}
  if (recentlyAuditedTerminals.has(id)) {
    recentlyAuditedTerminals.delete(id)
    aiSecurityAppend({ agent: 'unknown', event: 'terminal_close', terminalId: id }).catch(() => {})
  }
  aiTerminalFlag.delete(id)
  aiInputStaging.delete(id)
  try { clearEgress(id) } catch {}
  try { reportedEgressViolations.delete(id) } catch {}
  try { clearSensitiveReadCount(id) } catch {}
}

ipcMain.handle('terminal:kill', async (_, { id }) => {
  try {
    endTerminal(id)
    return ok()
  } catch (e: any) { return err(e.message) }
})

// Per-terminal egress poll + cache. Nothing calls it: the renderer never invokes
// window.aiSecurity.egress (tests/electron/endpointActivityGuard.test.ts), so no
// connection table is read. The every-60s `netstat -ano` triad it replaced
// (process-enum + subprocess-spawn + signed-exe from a fresh-reputation OV cert)
// was load-bearing in Defender's cloud-ML false-positive against v1.11.55, and
// on a monitored work laptop repeated connection listing reads as network
// discovery. Wiring a caller back in has to stay an explicit user action.
// Egress Guard — turn the egress RECORD into a POLICY.
//
// The poller only ever hands us IP literals (netstat/ss/lsof do not reverse-DNS), while the
// allowlist is expressed in hostnames. egressAttribute closes that gap by FORWARD-resolving
// the known AI-provider hosts to their current IPs and judging what we observed against
// that set — the agent resolved the same names from this same machine, so its connected IP
// is overwhelmingly likely to be in it. Anything left over is the signal that actually
// matters: an agent talking to a host nobody expects.
//
// We FLAG (audit + surface), we do not kill the process: a false positive must never take
// down the user's agent mid-task.
// Per-terminal memo of already-reported violations, so re-opening the Security panel does
// not re-log the same IP on every poll.
const reportedEgressViolations = new Map<string, Set<string>>()
function alreadyReportedEgress(terminalId: string, ip: string): boolean {
  let seen = reportedEgressViolations.get(terminalId)
  if (!seen) { seen = new Set(); reportedEgressViolations.set(terminalId, seen) }
  if (seen.has(ip)) return true
  seen.add(ip)
  return false
}

async function judgeEgressForTerminal(terminalId: string, endpoints: EgressEndpoint[]): Promise<void> {
  try {
    if (!getAiSecuritySettings().egressGuard) return
    const allowed = await refreshAllowedIps()
    // LOAD-BEARING. An empty allowlist means DNS failed or the machine is offline — judging
    // against it would report every legitimate provider IP as exfiltration. Say nothing
    // rather than cry wolf; a guard that fires constantly is a guard nobody reads.
    if (allowed.size === 0) return
    const report = attributeEgress(endpoints.map((e) => e.remoteHost).filter(Boolean), allowed)
    const fresh = report.violations.filter((v) => !alreadyReportedEgress(terminalId, v.ip))
    if (fresh.length === 0) return
    await aiSecurityAppend({
      agent: 'egress',
      event: 'egress_violation',
      terminalId,
      hitCount: fresh.length,
      notes: report.summary,
    })
  } catch { /* best effort — the guard must never break the egress panel */ }
}

ipcMain.handle('ai-security:egress', async (_, { terminalId }: { terminalId: string }) => {
  try {
    const pid = getTerminalPid(terminalId)
    if (pid && pid > 0) {
      const endpoints = await pollAgentEgress(pid)
      if (endpoints.length) {
        recordEgress(terminalId, endpoints)
        await judgeEgressForTerminal(terminalId, endpoints)
      }
    }
    return ok({ endpoints: getRecentEgress(terminalId) })
  } catch (e: any) { return err(e.message) }
})

// Renderer-facing read of the per-terminal sensitive-file-read counter.
// The Security panel uses this to show "3 sensitive reads this session"
// alongside the running list of which files / which agent.
ipcMain.handle('ai-security:sensitive-reads', async (_, { terminalId }: { terminalId: string }) => {
  try {
    return ok({
      count: getSensitiveReadCount(terminalId),
      recent: getRecentSensitiveReads(terminalId),
    })
  } catch (e: any) { return err(e.message) }
})

// Test-only: record raw terminal writes so e2e can assert the compaction re-prime
// paste actually reached a terminal. Only populated under NODE_ENV=test.
const __testTerminalWrites: Array<{ id: string; data: string }> = []
ipcMain.on('terminal:write', traceTerminalWrite((_, { id, data, key }: { id: string; data: string; key?: string; t?: number }) => {
  handleTerminalWrite(id, data, typeof key === 'string' ? key : undefined)
}))

/**
 * Everything a write to a terminal goes through. `written`: the pty host already wrote it, straight from the renderer
 * (the direct typing line, directTyping.ts), so the gates and the write itself are skipped and only what watches writes
 * runs. The host never writes one the gates could stop: a held terminal's writes and a possible strict-mode refusal
 * come here unwritten (ptyHost.ts).
 */
function handleTerminalWrite(id: string, data: string, key: string | undefined, written = false): void {
  noteTyping() // background work (conversation ingest, the indexer) stands aside for 500 ms after this
  // OF-24: a running world host rests between short slices while keys arrive (throttled; never starts one). The direct
  // line's keys come here too, as copies, so this is one behaviour on every OS.
  try { worldClient.noteTyping() } catch { /* not built yet at startup: nothing to pulse */ }
  if (process.env.NODE_ENV === 'test') __testTerminalWrites.push({ id, data })
  // A switch is typing into it itself (accountSwitch.ts, R7): nothing else may meanwhile. The model
  // picker's own writes carry the key of its hold (§7.5). xterm's answers to a query (the cursor
  // position, device attributes, a colour) are no keys: the agent starting under the lock asked for
  // them and may wait on them (SW5-2).
  // A prompt Termpolis is sending there (submit_prompt, the phone's) holds it as one, from its first key to its Enter: nothing else types
  // between them meanwhile (HOLD-C R5 H5-4).
  if (!written && !isTerminalAnswer(data) && relaunchLockReason(id, Date.now(), key)) return
  // The pty host wrote it to the PTY itself (direct typing): recorded here, as writeToTerminal records every other (shellLine.ts).
  if (written) noteForeignWrite(id, data)
  // The launch patterns below read what was typed or pasted, so a paste's bracketed-paste
  // markers come off first (see stripPasteMarkers). `data` itself still goes to the PTY as is.
  const typed = typeof data === 'string' ? stripPasteMarkers(data) : data
  // Strict-mode enforcement: if the user is launching `gemini` on a free-tier
  // account and the operator has enabled the lock, intercept BEFORE forwarding
  // to the PTY. We write a refusal banner directly back to the terminal stream
  // and a Ctrl+C, so the user's shell drops back to a fresh prompt without
  // the unsafe `gemini` token having reached the agent.
  try {
    if (!written && typeof data === 'string' && data.length > 0) {
      const s = getAiSecuritySettings()
      if (s.strictGeminiPaidOnly && strictBlockPattern.test(typed)) {
        const acct = detectGeminiAccount()
        if (!acct.safeForTraining) {
          writeToTerminal(id, '\u0003')
          const banner =
            '\r\n\x1b[31m⛔ Termpolis Strict Mode: Gemini CLI launch BLOCKED.\x1b[0m\r\n' +
            '\x1b[33mDetected account mode: ' + acct.mode + ' (unsafe — prompts may be used for training).\x1b[0m\r\n' +
            'To proceed, set one of: GEMINI_API_KEY, GOOGLE_GENAI_USE_GCA=true, or GOOGLE_APPLICATION_CREDENTIALS + GOOGLE_CLOUD_PROJECT.\r\n' +
            'Or disable Strict Mode in Settings → AI Security.\r\n\r\n'
          // Render the banner by sending it STRAIGHT TO THE RENDERER, on the same channel the PTY's own
          // output uses. It used to be wrapped in `printf '<banner>'` and written to the PTY as a TYPED
          // SHELL COMMAND — which only works on a shell that HAS printf. On Windows (cmd.exe /
          // PowerShell: the default, and Termpolis's primary platform) the user got
          // `'printf' is not recognized` INSTEAD of the explanation — at the exact moment they most
          // needed to know why the launch was refused. The BLOCK always worked; it was the MESSAGE that
          // failed. xterm renders bytes; it does not need a shell to print for us, and going direct also
          // means the shell never sees the text at all.
          mainWindow?.webContents.send('terminal:data', id, banner)
          aiSecurityAppend({
            agent: 'gemini',
            event: 'terminal_open',
            terminalId: id,
            notes: 'BLOCKED: strict-mode + free-tier (' + acct.mode + ')',
          }).catch(() => {})
          return
        }
      }
    }
  } catch {}

  // Mark the terminal as an AI session if the user just typed an agent name —
  // this gates auto-scan to only the terminals where the leak risk lives.
  let detectedAgent: string | null = null
  try {
    if (typeof data === 'string' && auditLaunchPattern.test(typed)) {
      detectedAgent = launchedAgentName(typed.match(auditLaunchPattern))
      if (detectedAgent) {
        aiTerminalFlag.add(id)
      }
    }
  } catch {}

  // Auto-scan: every prompt typed into an AI terminal is screened for
  // well-shaped secrets BEFORE it reaches the PTY. The decision logic lives
  // in processOutboundChunk so it can be unit-tested without IPC.
  try {
    const decision = processOutboundChunk(aiInputStaging.get(id) ?? '', data, {
      isAiTerminal: aiTerminalFlag.has(id),
    })
    aiInputStaging.set(id, decision.newStaging)

    // A secret was in what just went to the model. It is ALREADY GONE — we do not pretend
    // otherwise. Record it (rule ids + a redacted sample; never the prompt itself) so the
    // audit log can answer "was a secret sent?" after the fact, which is the one question
    // the old redact-before-send design could never answer when it was switched off.
    if (decision.action === 'observed') {
      const r = decision.scan!
      aiSecurityAppend({
        agent: detectedAgent ?? 'unknown',
        event: 'prompt_secret_sent',
        terminalId: id,
        hitCount: r.hitCount,
        byteCount: data.length,
        // NAMES AND RULE IDS ONLY. Never the value, and never `hit.sample` either — for the
        // named rules the match spans the whole assignment (`DB_PASSWORD=hunter2xyz`), so the
        // sample's tail characters come out of the secret itself. An audit log full of secret
        // fragments is just a second place the secret leaked to.
        notes: [...new Set(r.hits.map((h) => (h.name ? `${h.name} (${h.rule})` : h.rule)))].join(', '),
      }).catch(() => {})
      // Same rule as the audit note, enforced a second time at the process boundary: the
      // renderer is told WHAT leaked, never the value. `hit.sample` is deliberately dropped
      // here — for the named rules the match spans the whole assignment, so the sample carries
      // the secret inside it, and shipping that into the renderer would put a live credential
      // in a devtools console, a heap snapshot and any future component that renders a hit.
      // The banner needs a name and a label to be useful; it never needs the value.
      mainWindow?.webContents.send('terminal:secret-observed', {
        id,
        hits: r.hits.map((h) => ({ rule: h.rule, label: h.label, name: h.name })),
        agent: detectedAgent ?? null,
      })
    }

    // Code-shaped / env-shaped prompts get their OWN events. They used to be logged as
    // 'redaction_hit', which conflated "you pasted a big file" with "you leaked a key" and
    // would inflate the secrets-sent count with things that are not secrets at all.
    if (decision.codeChunk?.isCode) {
      aiSecurityAppend({
        agent: detectedAgent ?? 'unknown',
        event: 'code_chunk_sent',
        terminalId: id,
        byteCount: decision.codeChunk.byteSize,
        notes: 'code-chunk:' + decision.codeChunk.signals.join(','),
      }).catch(() => {})
      mainWindow?.webContents.send('terminal:code-chunk-detected', {
        id,
        agent: detectedAgent ?? null,
        byteSize: decision.codeChunk.byteSize,
        lineCount: decision.codeChunk.lineCount,
        signals: decision.codeChunk.signals,
      })
    }
    if (decision.envDump?.isEnvDump) {
      aiSecurityAppend({
        agent: detectedAgent ?? 'unknown',
        event: 'env_dump_sent',
        terminalId: id,
        byteCount: data.length,
        notes: 'env-dump:' + decision.envDump.varCount + ':' + decision.envDump.variableNames.slice(0, 5).join(','),
      }).catch(() => {})
      mainWindow?.webContents.send('terminal:env-dump-detected', {
        id,
        agent: detectedAgent ?? null,
        varCount: decision.envDump.varCount,
        variableNames: decision.envDump.variableNames,
      })
    }
  } catch { /* watching must never break the terminal */ }

  // ALWAYS. Unmodified. Never withheld. This is the "don't touch" half of the contract.
  // A write the host made is counted all the same (terminalManager.ts noteTerminalWritten): the launch's wait for its prompt reads it.
  if (!written) writeToTerminal(id, data)
  else noteTerminalWritten(id, data)
  // Which account the terminal's agents run on, as typed: Termpolis's own launch line, or a line
  // typed by hand that changes it (accountsIpc.ts).
  // The raw data, not `typed`: a paste's markers say its line breaks are text, not Enters (accountsIpc.ts gatherLines).
  try { if (typeof data === 'string') noteTypedInput(id, data, Date.now(), key) } catch {}
  try {
    if (typeof data === 'string' && auditLaunchPattern.test(typed)) {
      const last = recentlyAuditedTerminals.get(id) || 0
      const now = Date.now()
      if (now - last > 5000) {
        recentlyAuditedTerminals.set(id, now)
        const agent = launchedAgentName(typed.match(auditLaunchPattern)) ?? 'unknown'
        aiSecurityAppend({ agent, event: 'terminal_open', terminalId: id, byteCount: data.length, notes: 'AI agent invocation detected' }).catch(() => {})
      }
    }
  } catch {}
}

// The direct typing line (1.61.0): keystrokes and their echo go between the renderer and the pty host without waiting
// on this thread; this process keeps judging and watching every write, from the copies the host hands it.
// TERMPOLIS_NO_DIRECT_TYPING=1 keeps every write on the path above.
const directTyping = installDirectTyping({
  platform: process.platform,
  env: process.env,
  window: () => mainWindow,
  makeChannel: () => new MessageChannelMain(),
  connectPort: (port) => connectRendererPort(port),
  onHostReady: onPtyHostReady,
  onHostDown: onPtyHostDown,
  onHostInput: onPtyHostInput,
  routed: ptyHostRouted,
  sync: ptyHostSync,
  handleWrite: handleTerminalWrite,
  onMark: (cb) => { ipcMain.on('terminal:direct-sync', (_e, msg) => cb(msg)) },
  onLockChange: (cb) => relaunchLocks.onChange(cb),
  lockUntil: (id) => relaunchLocks.get(id)?.until ?? 0,
  gate: (id, until) => gateTerminal(id, until),
  bufferTotal: (id) => terminalOutputBuffers.get(id)?.total ?? 0,
})

// TERMQUERY: what a terminal's model answers with, from the renderer: each terminal's theme colours (null once it is
// gone), and the app's mouse setting. The models live off this thread (pty host, answer host); these only pass along.
ipcMain.on(TERMINAL_ANSWERS_IPC.palette, (_e, msg: unknown) => {
  const m = msg as { id?: unknown; palette?: unknown } | null
  if (!m || typeof m.id !== 'string') return
  if (m.palette === null) setTerminalPalette(m.id, null)
  else if (isAnswerPalette(m.palette)) setTerminalPalette(m.id, m.palette)
})
ipcMain.on(TERMINAL_ANSWERS_IPC.appMouse, (_e, allow: unknown) => {
  setAppMouseControl(allow === true)
})

ipcMain.on('terminal:resize', timedIpc('terminal:resize', (_, { id, cols, rows }) => {
  const before = getTerminalSize(id)
  resizeTerminal(id, cols, rows) // what it still held, drawn at the old size, joins the window in here
  noteResize(terminalOutputBuffers, id, before, getTerminalSize(id))
  // A screen kept for an agent's terminal is drawn again at the new size; the CLI's repaint fills it in.
  resizeScreen(terminalOutputBuffers, id, getTerminalSize(id))
}))

ipcMain.handle('shell:available', async () => {
  try { return ok(await detectAvailableShells()) }
  catch (e: any) { return err(e.message) }
})

ipcMain.handle('config:read', async (_, { filePath }) => {
  try { return ok(readConfigFile(filePath)) }
  catch (e: any) { return err(e.message) }
})

ipcMain.handle('config:write', async (_, { filePath, content }) => {
  try { writeConfigFile(filePath, content); return ok() }
  catch (e: any) { return err(e.message) }
})

ipcMain.on('history:append', (_, { terminalId, terminalName, command }) => {
  try { appendCommand(terminalId, terminalName ?? terminalId, command) } catch {}
})

ipcMain.handle('history:search', async (_, { query }) => {
  try { return ok(searchHistory(query)) }
  catch (e: any) { return err(e.message) }
})

ipcMain.handle('fs:homedir', () => ok(homedir()))

// The renderer (conductorManager) needs to pass --mcp-config <path> to
// `claude -p` so headless Claude Code sessions actually load the Termpolis
// MCP server. Without this, even though `claude mcp list` shows termpolis
// as connected, -p mode bypasses user-scope plugins and the swarm runs
// with zero tools. We write the config file at startup (see mcpConfigPath
// below); this handler just hands the resolved absolute path to the renderer.
ipcMain.handle('fs:mcp-config-path', () =>
  ok(join(app.getPath('userData'), 'claude-mcp-config.json')),
)

// The one caller that must NOT see the stored terminals: this is the boot restore,
// and every launch starts with a clean terminal list (workspaces own "which
// terminals are open"); a page loaded again gets those still running, hidden ones too (liveSession.ts). Everything
// else in main still reads loadSession() so it can see what the session actually holds.
ipcMain.handle('session:load', async () => {
  try {
    const session = liveSession.restore(loadRestoreSession((id) => hasTerminal(id)), (id) => hasTerminal(id))
    for (const id of liveSession.takeLost((t) => hasTerminal(t))) endTerminal(id)
    return ok(session)
  } catch (e: any) { return err(e.message) }
})

ipcMain.on('session:live', (_, page: LivePage) => liveSession.note(page))

ipcMain.on('session:save', (_, data: SessionData) => {
  try {
    saveSession(data)
    // The session lists these now, so main stops answering for the ones a phone opened.
    remoteTerminals.recorded(data.terminals.map(t => t.id))
  } catch {}
})

ipcMain.handle('terminal:export', async (_, { content, defaultFilename }) => {
  try {
    const result = await dialog.showSaveDialog(mainWindow!, {
      defaultPath: defaultFilename,
      filters: [{ name: 'Text Files', extensions: ['txt'] }],
    })
    if (result.canceled || !result.filePath) return ok()
    writeFileSync(result.filePath, content, 'utf-8')
    return ok({ filePath: result.filePath })
  } catch (e: any) { return err(e.message) }
})

ipcMain.handle('diagnostics:collect', async () => {
  try {
    const { collectDiagnostics } = await import('./diagnostics')
    return ok(collectDiagnostics())
  } catch (e: any) { return err(e.message) }
})

// Telemetry consent: crash reports and usage statistics, each off until the
// user turns it on (onboarding's privacy step, the launch review, Settings ▸
// Privacy). Main owns the answer — it gates Sentry, updater reports, feature
// events and the launch ping — and persists it to userData/telemetry.json.
// A change applies at once, in both processes.
ipcMain.handle('telemetry:get-consent', async () => {
  try {
    return ok(getConsentForRenderer())
  } catch (e: any) { return err(e.message) }
})

ipcMain.handle('telemetry:set-consent', async (_, choice?: { crash?: unknown; usage?: unknown } | null) => {
  try {
    const { crash, usage } = choice ?? {}
    if ((crash !== undefined && typeof crash !== 'boolean') || (usage !== undefined && typeof usage !== 'boolean')) {
      return err('crash and usage must be booleans')
    }
    setTelemetryConsent({ crash, usage })
    return ok(getConsentForRenderer())
  } catch (e: any) { return err(e.message) }
})

ipcMain.handle('app:get-version', () => ok({ version: app.getVersion() }))

// Whether the launch intro may play: decided once per process, here, so a renderer reload or a second
// window can never replay it. The decision reads the update-restart marker off the main thread; it
// starts early (introGate.start() below, before the window exists) and the preload's synchronous ask
// only reads the cached answer (launchIntro.ts says why "not ready yet" means no intro).
const introGate = createIntroGate({
  userData: app.getPath('userData'),
  env: process.env,
  now: () => Date.now(),
  readFile: (p) => fsPromises.readFile(p, 'utf8'),
  removeFile: (p) => fsPromises.unlink(p),
})
ipcMain.on('launch-intro:should-play', (e) => {
  // Only the main window's own page may use up the single claim. The preload also runs in the window's
  // initial empty document and in any other window or page; telling one of those "yes" would leave
  // the real page a "no", and the intro would never play.
  const own = mainWindow !== null && e.sender === mainWindow.webContents && isRendererPage(e.sender.getURL(), {
    ...(process.env['ELECTRON_RENDERER_URL'] ? { devUrl: process.env['ELECTRON_RENDERER_URL'] } : {}),
    indexFile: join(__dirname, '../renderer/index.html'),
    platform: process.platform,
  })
  e.returnValue = own ? introGate.claim() : false
})

/** How long the status bar waits for the MCP server to bind before it stops saying "starting". */
const MCP_PORT_IPC_WAIT_MS = 10_000

// The port the MCP server actually bound. 9315 is only the first one tried: when it is taken the
// server moves up, and the status bar used to print 9315 regardless. `port: null` means it has not
// bound within the wait (or failed to), so the UI can say so instead of naming a port nothing serves.
ipcMain.handle('mcp:get-port', async () => {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const port = await Promise.race([
      awaitMcpPortBound(),
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), MCP_PORT_IPC_WAIT_MS) }),
    ])
    return ok({ port })
  } catch (e: any) {
    return err(e?.message ?? String(e))
  } finally {
    if (timer) clearTimeout(timer)
  }
})

// Synchronous so the renderer can read windowsPty BEFORE it constructs the first
// xterm Terminal (the option must be set at construction time). Tiny static
// payload: tells xterm the Windows ConPTY backend + OS build so its reflow and
// scrollback heuristics match the pty — otherwise a heavy-redraw TUI (Claude
// Code's Ink UI) progressively desyncs and overlaps the prompt box.
ipcMain.on('app:platform-info-sync', (e) => {
  e.returnValue = {
    platform: process.platform,
    windowsPty: computeWindowsPty(process.platform, release()),
    // Shipped on the same synchronous payload because the renderer needs it before the
    // first prompt is parsed. `fs:homedir` exists but is async, and a cwd that arrives
    // one tick late is a cwd the git mark has already polled with a tilde in it.
    homedir: homedir(),
  }
})

// Voice (Groq cloud STT). The API key lives ONLY in main, encrypted in the OS
// keychain — the renderer never receives it, it only ever sees a connected flag
// + masked hint. validate/set/status/clear manage the key; transcribe reads it,
// encodes the captured PCM to WAV, and posts it to Groq's Whisper API.
ipcMain.handle('groq:validate-key', async (_, input: { key?: string }) => {
  try {
    return ok(await validateGroqKey(input?.key ?? ''))
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e))
  }
})
ipcMain.handle('groq:set-api-key', (_, input: { key?: string }) => {
  try {
    setGroqKey(app.getPath('userData'), input?.key ?? '')
    return ok(getGroqKeyStatus(app.getPath('userData')))
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e))
  }
})
ipcMain.handle('groq:get-key-status', () => {
  try {
    return ok(getGroqKeyStatus(app.getPath('userData')))
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e))
  }
})
ipcMain.handle('groq:clear-api-key', () => {
  try {
    clearGroqKey(app.getPath('userData'))
    return ok(getGroqKeyStatus(app.getPath('userData')))
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e))
  }
})
ipcMain.handle('voice:transcribe', async (_, input: { pcm?: Float32Array | number[]; model?: string }) => {
  try {
    const key = getGroqKey(app.getPath('userData'))
    if (!key) return err('Groq is not connected — add your API key in Settings → Voice.')
    const pcm = input?.pcm instanceof Float32Array ? input.pcm : new Float32Array(input?.pcm ?? [])
    return ok(await transcribeWithGroq(pcm, { apiKey: key, model: input?.model }))
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e))
  }
})

// Past AI sessions — scans ~/.claude/projects/ across all project folders so
// the renderer can offer a "Resume any session" picker that bypasses the
// cwd-scoping baked into `claude --resume`.
ipcMain.handle('aiSessions:list', async () => {
  try {
    const { listAISessions } = await import('./aiSessions')
    return ok(await listAISessions({}))
  } catch (e) {
    return err((e as Error).message)
  }
})

// Live transcript source for Conversation Search: read + parse the active agent
// session's JSONL — the COMPLETE, up-to-the-second conversation Claude writes to
// disk — into clean dialogue turns. Lets the search find anything in the session
// rather than just the visible screen a fullscreen agent repaints. Best-effort;
// returns [] for unknown agents or when no session exists.
ipcMain.handle('conversation:read-active', async (_evt, opts: { cwd?: string; agentType?: string }) => {
  try {
    const { readActiveTranscript } = await import('./liveTranscript')
    return ok(await readActiveTranscript(opts?.cwd ?? '', opts?.agentType ?? ''))
  } catch (e) {
    return err((e as Error).message)
  }
})

// Context handoff: read a full Claude Code JSONL and return a prompt
// the renderer can inject into any AI shell (Codex, Gemini, or
// even a fresh Claude). Filepath is supplied by the renderer and must
// match a file under a Claude Code projects folder (~/.claude/projects/, or an account's) — we check that.
ipcMain.handle('aiSessions:digest', async (_evt, filePath: string) => {
  try {
    if (typeof filePath !== 'string' || !filePath) {
      return err('filePath is required')
    }
    const { normalize } = await import('path')
    const requested = normalize(filePath)
    // Inside a Claude Code projects folder: the default one, or a registered account's (§10).
    if (!isInTranscriptRoot(requested, 'claude')) {
      return err('filePath must be inside a Claude Code projects folder')
    }
    const { digestAISession, renderDigestAsPrompt } = await import('./aiSessions')
    const digest = await digestAISession(requested)
    if (!digest) return err('Could not digest session (missing cwd or unreadable)')
    return ok({ digest, prompt: renderDigestAsPrompt(digest) })
  } catch (e) {
    return err((e as Error).message)
  }
})

// AI Security Center — verifiable outbound-data controls.
ipcMain.handle('aiSecurity:get-status', () => {
  try {
    return ok({
      settings: getAiSecuritySettings(),
      facts: AGENT_FACTS,
      auditPath: aiSecurityAuditPath(),
      geminiAccount: detectGeminiAccount(),
      // Derived, never hardcoded. The UI used to render a literal "91-rule engine" while the
      // table held 97, and the README said "~70" — three numbers, none of them right. A count
      // typed into copy is a fact with no owner: it goes stale the moment a rule is added and
      // nothing fails. Ship the real length and the number cannot drift again.
      ruleCount: SECRET_RULES.length,
      // Same reason for the sensitive-file watcher: the copy said "~17" while the table held 20.
      sensitiveRuleCount: SENSITIVE_FILE_RULES.length,
    })
  } catch (e: any) { return err(e.message) }
})
ipcMain.handle('aiSecurity:set-strict-gemini', (_, { value }: { value: boolean }) => {
  try { return ok(setStrictGeminiPaidOnly(value === true)) } catch (e: any) { return err(e.message) }
})
ipcMain.handle('aiSecurity:set-audit', (_, { value }: { value: boolean }) => {
  try {
    const updated = setAuditEnabled(value === true)
    if (updated.auditEnabled) {
      // Mark the moment audit was turned on, so users can see in the log
      // exactly when monitoring started.
      aiSecurityAppend({ agent: 'system', event: 'manual_scan', notes: 'audit log enabled' }).catch(() => {})
    }
    return ok(updated)
  } catch (e: any) { return err(e.message) }
})
ipcMain.handle('aiSecurity:set-commit-shield', (_, { value }: { value: boolean }) => {
  try { return ok(setCommitShield(value === true)) } catch (e: any) { return err(e.message) }
})
ipcMain.handle('aiSecurity:set-egress-guard', (_, { value }: { value: boolean }) => {
  try { return ok(setEgressGuard(value === true)) } catch (e: any) { return err(e.message) }
})
ipcMain.handle('aiSecurity:set-memory-scrub', (_, { value }: { value: boolean }) => {
  try { return ok(setMemoryScrub(value === true)) } catch (e: any) { return err(e.message) }
})
ipcMain.handle('aiSecurity:scan', (_, { text }: { text: string }) => {
  try { return ok(aiSecurityScan(typeof text === 'string' ? text : '')) } catch (e: any) { return err(e.message) }
})
// Does this terminal have an un-submitted draft in the agent's input line?
//
// `aiInputStaging` is the shadow copy of what the user has typed since their last Enter —
// it accumulates keystrokes and resets to '' on submit. It was built for the prompt watch,
// but it is also the only signal we have for "the user is mid-sentence", because the line
// buffer itself lives inside the agent's TUI, not here.
//
// Anything that WRITES to a terminal unprompted (the compaction re-prime) must check this
// first: writeToTerminal appends at the cursor, so an unprompted write while the user is
// typing is appended onto their draft. Over-approximates (a typed-then-erased line still
// reads as pending), which is the safe direction — it defers rather than clobbers.
ipcMain.handle('aiSecurity:input-pending', (_, { id }: { id: string }) => {
  try { return ok((aiInputStaging.get(id) ?? '').length > 0) } catch (e: any) { return err(e.message) }
})
ipcMain.handle('aiSecurity:recent-audit', async (_, { limit }: { limit?: number }) => {
  // Number.isFinite, NOT `typeof === 'number'`: typeof NaN is 'number', so NaN took the clamp arm —
  // and Math.min/Math.max PROPAGATE NaN rather than clamping it. getRecentAudit(NaN) then does
  // lines.slice(Math.max(0, len - NaN)) -> slice(NaN) -> slice(0), returning the ENTIRE audit log:
  // exactly what the 2000 cap exists to prevent, and reachable straight from the renderer.
  try {
    const n = Number.isFinite(limit) ? Math.max(1, Math.min(2000, limit as number)) : 200
    return ok(await aiSecurityRecent(n))
  } catch (e: any) { return err(e.message) }
})
ipcMain.handle('aiSecurity:clear-audit', async () => {
  try { await aiSecurityClear(); return ok() } catch (e: any) { return err(e.message) }
})
ipcMain.handle('aiSecurity:append', async (_, entry: { agent: string; event: string; terminalId?: string; byteCount?: number; hitCount?: number; notes?: string }) => {
  try {
    if (!entry || typeof entry.agent !== 'string' || typeof entry.event !== 'string') return err('invalid entry')
    const allowed = ['terminal_open', 'terminal_close', 'redaction_hit', 'manual_scan']
    if (!allowed.includes(entry.event)) return err('invalid event')
    await aiSecurityAppend({
      agent: entry.agent,
      event: entry.event as any,
      terminalId: entry.terminalId,
      byteCount: entry.byteCount,
      hitCount: entry.hitCount,
      notes: entry.notes,
    })
    return ok()
  } catch (e: any) { return err(e.message) }
})

// Anonymous usage events from the renderer (e.g. report-problem.submit,
// swarm.start): recorded only with usage statistics on (recordEvent gates it).
// Caller is responsible for keeping props PII-free.
ipcMain.handle('telemetry:record-event', async (_, { name, props }: { name: string; props?: Record<string, unknown> }) => {
  try {
    if (typeof name !== 'string' || !name.trim()) return err('event name required')
    recordTelemetryEvent(name, props)
    return ok()
  } catch (e: any) { return err(e.message) }
})

// Open a URL in the user's default browser. Scoped to http(s) only —
// refuse file://, javascript:, chrome:, etc. so a misbehaving renderer
// cannot use this surface to launch local helpers or navigate to a
// dangerous scheme. The Report-a-Problem flow is the only current caller.
ipcMain.handle('shell:open-external', async (_, { url }: { url: string }) => {
  try {
    if (typeof url !== 'string') return err('url must be a string')
    let parsed: URL
    try { parsed = new URL(url) } catch { return err('invalid url') }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return err(`disallowed protocol: ${parsed.protocol}`)
    }
    await shell.openExternal(url)
    return ok()
  } catch (e: any) { return err(e.message) }
})

ipcMain.handle('shell:open-path', async (_, { path: pathStr }) => {
  try {
    const errorMsg = await shell.openPath(pathStr)
    if (errorMsg) return err(errorMsg)
    return ok()
  } catch (e: any) { return err(e.message) }
})

ipcMain.handle('dialog:pick-directory', async (_, { defaultPath }) => {
  try {
    if (process.env.TERMPOLIS_TEST_PROJECT_CWD) {
      trustWorkspace(process.env.TERMPOLIS_TEST_PROJECT_CWD)
      return ok(process.env.TERMPOLIS_TEST_PROJECT_CWD)
    }
    const result = await dialog.showOpenDialog(mainWindow!, {
      defaultPath: defaultPath || homedir(),
      properties: ['openDirectory'],
      title: 'Choose project directory',
    })
    if (result.canceled || !result.filePaths[0]) return ok(null)
    // Picking a folder through the native dialog is an explicit user
    // action — auto-trust so the user isn't double-prompted before the
    // first swarm run.
    // Not for the home folder, a folder above it or a drive root: that would trust every project under it.
    if (!isUnsafeTrustRoot(result.filePaths[0], homedir())) trustWorkspace(result.filePaths[0])
    return ok(result.filePaths[0])
  } catch (e: any) { return err(e.message) }
})

ipcMain.handle('completion:path-entries', async (_, { dirPath }) => {
  try { return ok(await listPathEntries(dirPath)) }
  catch (e: any) { return err(e.message) }
})

ipcMain.handle('completion:path-commands', async () => {
  try { return ok(await listPathCommands()) }
  catch (e: any) { return err(e.message) }
})

ipcMain.handle('completion:env-vars', async () => {
  try { return ok(listEnvVars()) }
  catch (e: any) { return err(e.message) }
})

ipcMain.handle('terminal:git-diff', async (_, { cwd }) => {
  try {
    const diff = (await safeGitAsync(['diff', '--stat'], { cwd, timeout: 5000 })).trim()
    return ok(diff)
  } catch { return ok('') }
})

// Git operations for the Git Panel
ipcMain.handle('git:stage', async (_, { cwd, files }: { cwd: string; files: string[] }) => {
  try {
    const args = files.length > 0 ? ['add', '--', ...files] : ['add', '.']
    await safeGitAsync(args, { cwd, timeout: 10000 })
    invalidateGitCache(cwd)
    return ok()
  } catch (e: any) { return err(e.message) }
})

ipcMain.handle('git:unstage', async (_, { cwd, files }: { cwd: string; files: string[] }) => {
  try {
    const args = files.length > 0 ? ['reset', 'HEAD', '--', ...files] : ['reset', 'HEAD', '.']
    await safeGitAsync(args, { cwd, timeout: 10000 })
    invalidateGitCache(cwd)
    return ok()
  } catch (e: any) { return err(e.message) }
})

// Commit/Push Secret Shield -- run the SAME secret-rule engine the prompt watch uses, but at the
// GIT boundary: on what a commit will capture (the staged diff) and what a push will send (every
// unpushed patch). Returns a block reason, or null to allow.
//
// FAILS OPEN by design: a git or scanner error must never wedge the user's commit for a reason
// unrelated to secrets. The gate only ever BLOCKS on a positive secret match.
//
// But fail-open must never be fail-SILENT, and that distinction is most of this function's security
// value. A control whose failure looks exactly like success is worse than no control, because you
// go on believing you are protected. (Exactly the bug that made the gpg-private watcher rule
// useless: it could never fire, and its silence read as "nothing to report".)
//
// The realistic trigger is the PUSH scan. `git log -p --not --remotes` on a repo with no
// remote-tracking refs excludes nothing, so it diffs the ENTIRE history. That is CORRECT -- you are
// about to push all of it -- but it is unbounded. Overflow the buffer or hit the timeout and the
// throw used to be swallowed: the push went out UNSCANNED, with no warning, at exactly the moment
// the shield matters most. The first push of a whole history to a fresh remote is precisely when an
// old secret actually gets published.
async function gitShieldGate(cwd: string, op: 'commit' | 'push'): Promise<string | null> {
  let enabled = false
  try {
    enabled = getAiSecuritySettings().commitShield
  } catch {
    return null // settings unreadable -> treat as off. That is not a scan FAILURE, so do not cry one.
  }
  if (!enabled) return null

  try {
    // Give the push scan room and time. The alternative is throwing, and a throw here used to mean
    // the shield silently did nothing.
    const limits =
      op === 'push'
        ? { timeout: 120_000, maxBuffer: 512 * 1024 * 1024 }
        : { timeout: 20_000, maxBuffer: 32 * 1024 * 1024 }
    const deps = { git: (args: string[]) => safeGitAsync(args, { cwd, ...limits }) }
    const res = op === 'commit' ? await scanStagedDiff(deps) : await scanPushRange(deps)
    const reason = res.clean ? null : blockMessage(res, op)
    aiSecurityAppend({
      agent: 'git',
      event: res.clean ? 'commit_scan' : op === 'commit' ? 'commit_blocked' : 'push_blocked',
      byteCount: res.scannedBytes,
      hitCount: res.hitCount,
      notes: reason ?? `${op} scan clean`,
    }).catch(() => {})
    return reason
  } catch (e: any) {
    // Still ALLOW the operation -- but say so, loudly. Recorded in the audit log and surfaced to the
    // user, so "the shield did not run" can never again be mistaken for "the shield found nothing".
    const msg = String(e?.message ?? e)
    aiSecurityAppend({
      agent: 'git',
      event: 'shield_scan_failed',
      notes: `${op} scan DID NOT RUN (operation allowed through): ${msg}`,
    }).catch(() => {})
    mainWindow?.webContents.send('shield:scan-failed', { op, cwd, error: msg })
    return null
  }
}

// Feed REAL work outcomes into the competence layer, so "self-competence by domain"
// populates from ORDINARY use (a commit that landed, a test run that passed or failed)
// instead of only from swarm tasks and end-of-session magic phrases — which is why it
// sat empty at attempts:0 forever. Best-effort: a competence write must never break
/**
 * Remember that these memories were served into this project, so an outcome minutes from now can
 * be charged back to them. The other end of the loop is groundOutcomeInMemories.
 *
 * Only recalls that CARRY a project are noted. memory_anticipate and memory_list have no
 * attribution key, and inventing one — the last cwd seen, say — would charge a failing test run to
 * memories that were never anywhere near it. A missed attribution costs one signal; a wrong one
 * actively teaches the ranking the wrong thing.
 */
function noteServed(project: string | undefined, rows: Array<{ id?: string }>): void {
  try {
    const slug = normalizeProjectSlug(project || '')
    if (!slug) return
    const ids = rows.map((r) => r.id).filter((id): id is string => typeof id === 'string' && id.length > 0)
    if (ids.length > 0) noteRecall(slug, ids, Date.now())
  } catch { /* best effort — never fail a recall over bookkeeping */ }
}

/**
 * Close the loop: charge a work outcome back to the memories that informed it.
 *
 * Both halves of this have shipped for releases and were never connected. Outcome detection reached
 * the competence record; memoryFeedback could demote a memory but only when an agent explicitly
 * called memory_feedback, which in practice never happens. So the brain could learn from being TOLD
 * it was wrong and never from being wrong.
 *
 * The evidence from any single outcome is weak, and the weights respect that: ±1 on the usage
 * counter, suppression only at -3, so it takes three INDEPENDENT recall→failure pairs before a
 * memory stops surfacing — and a later success walks it straight back. claimRecalled clears what it
 * returns, so one recall is charged once however many outcomes follow it.
 *
 * Fire-and-forget: a red test run must not get slower, or fail differently, because the brain is
 * busy.
 */
function groundOutcomeInMemories(project: string, success: boolean, now: number): void {
  const ids = claimRecalled(project, now)
  if (ids.length === 0) return
  for (const id of ids) {
    void Promise.resolve(memoryFeedback({ id, helpful: success })).catch(() => { /* best effort */ })
  }
  try {
    auditMemory({ event: 'learn', kind: 'feedback', detail: outcomeAuditDetail(success, ids.length) }) // a count only: memory_audit hands this to every agent
  } catch { /* best effort */ }
}

// the user's git or test path.
function recordWorkOutcome(e: WorkEvent): void {
  try {
    const o = deriveOutcome(e)
    if (!o) return
    const now = Date.now()
    recordOutcome(o.domain, o.success, now)
    groundOutcomeInMemories(o.domain, o.success, now)
  } catch { /* best effort */ }
}

ipcMain.handle('git:commit', async (_, { cwd, message }: { cwd: string; message: string }) => {
  try {
    if (!message.trim()) return err('Commit message cannot be empty')
    const blocked = await gitShieldGate(cwd, 'commit')
    if (blocked) return err(blocked)
    await safeGitAsync(['commit', '-m', message], { cwd, timeout: 30000 })
    invalidateGitCache(cwd)
    recordWorkOutcome({ kind: 'git-commit', project: normalizeProjectSlug(cwd), ok: true })
    return ok()
  } catch (e: any) { return err(e.message) }
})

// ---- Commit Shield: git hooks (terminal + external-git coverage) -------------------
//
// WHY THIS EXISTS. `gitShieldGate` above only ever covered the git operations Termpolis
// ITSELF runs — the Git panel and Swarm Review. A `git commit` typed into a terminal pane,
// which is how most people actually commit, went straight past it. The shield was far
// narrower than its name implied.
//
// A real pre-commit/pre-push hook closes that. The hook shells out to a STANDALONE scanner
// (resources/mcp-adapter/termpolis-githook.cjs) that carries its own copy of the rule table,
// so it still protects you with Termpolis CLOSED — a hook that only works while the app is
// running would silently stop protecting you the moment you quit, which is worse than no
// hook at all. It fails OPEN on every error: a hook left behind by an uninstalled Termpolis
// must never wedge someone's git.
const SHIELD_REPOS_FILE = 'commit-shield-repos.json'

function shieldReposPath(): string { return join(app.getPath('userData'), SHIELD_REPOS_FILE) }

/** Canonical key for the protected-repo list.
 *
 *  The list used to be compared with a bare `!==`. Install stores either `opts.cwd` (renderer-
 *  supplied, e.g. `C:/repo`) or `picked.filePaths[0]` from the native dialog (OS-native, `C:
epo`),
 *  so installing via the picker and then uninstalling via cwd never matched: the repo stayed in
 *  commit-shield-repos.json and `gitHooks:list` kept reporting it as PROTECTED after its hooks were
 *  gone — a security control claiming to be armed when it is not. The same mismatch let install add
 *  both spellings as two separate entries. Resolve, unify separators, and case-fold on Windows
 *  (NTFS is case-insensitive; POSIX is not, so only fold where it is correct to). */
function shieldKey(p: string): string {
  // ghResolve: `resolve` is imported under an alias in this file.
  const r = ghResolve(p)
  if (process.platform !== 'win32') return r.replace(/\/+$/, '')
  // Windows only: separators are interchangeable and NTFS is case-insensitive, so the native
  // picker's `C:\\repo` and the renderer's `C:/repo` are the SAME repository. On POSIX a
  // backslash is a legal filename character and the filesystem is case-sensitive, so applying
  // either of these there would conflate two genuinely different paths.
  return r.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

function readShieldRepos(): string[] {
  try {
    const arr = JSON.parse(ipRead(shieldReposPath(), 'utf8'))
    return Array.isArray(arr) ? arr.filter((x: unknown): x is string => typeof x === 'string') : []
  } catch { return [] }
}

function writeShieldRepos(list: string[]): void {
  // Dedupe on the CANONICAL key so the same repo cannot be stored twice under two different
    // spellings (forward-slash vs backslash, or differing case on Windows), while still
    // persisting each path in its original spelling for display.
  try {
    const seen = new Set<string>()
    const uniq = list.filter((r) => { const k = shieldKey(r); if (seen.has(k)) return false; seen.add(k); return true })
    atomicWriteText(shieldReposPath(), JSON.stringify(uniq, null, 2))
  } catch { /* best effort */ }
}

// What the hook's `[ -x ]` asks of its node (I1). On Windows X_OK is only whether it is there. Named, as are the scanner
// copy's file calls below, so the main-thread allowlist names each site (tests/electron/main-thread-allowlist.json).
const hookNodeRuns = (p: string): boolean => { try { ghAccess(p, ghConstants.X_OK); return true } catch { return false } }
const realHookDeps: HookDeps = {
  readFile: (p) => { try { return ipRead(p, 'utf8') } catch { return null } },
  writeFile: (p, d) => { mkdirSync(ghDirname(p), { recursive: true }); atomicWriteText(p, d) },
  exists: (p) => ghExists(p),
  canRun: hookNodeRuns,
  chmod: (p, m) => { try { ghChmod(p, m) } catch { /* windows has no exec bit */ } },
  remove: (p) => { try { unlinkSync(p) } catch { /* already gone */ } },
  // lstat, never stat: a hook that is a link is reported as one, not as the file it names (I1).
  fileKind: (p) => hookFileKind(() => ghLstat(p)),
}

const readScannerCopy = (p: string): string | null => { try { return ipRead(p, 'utf8') } catch { return null } }
const writeScannerCopy = (p: string, d: string): void => { mkdirSync(ghDirname(p), { recursive: true }); writeFileSync(p, d, 'utf8') }
const renameScannerCopy = (from: string, to: string): void => renameSync(from, to)
const scannerCopyDeps: ScannerCopyDeps = { read: readScannerCopy, write: writeScannerCopy, rename: renameScannerCopy }
const shippedScannerDir = (): string => join(process.resourcesPath, 'mcp-adapter')
const scannerCopyDir = (): string => join(app.getPath('userData'), SHIELD_SCANNER_DIR)

/** The scanner a hook Protect writes names. A packaged build names its copy in userData (shieldScanner.ts, I1), made or
 *  refreshed here, because its own folder may not be there once this launch exits (an AppImage mount, a snap revision,
 *  a translocated macOS app); the shipped one only when the copy can't be made. A dev build names the source file. */
function shieldScannerPath(): string {
  if (!app.isPackaged) return join(__dirname, '../../src/mcp-adapter/termpolis-githook.cjs')
  return keepScannerCopy(shippedScannerDir(), scannerCopyDir(), scannerCopyDeps) ?? join(shippedScannerDir(), SHIELD_SCANNER_FILES[0])
}

/** The person's own config files, which their git reads core.hooksPath from (gitCommand.ts GitOptions.keepEnv, M7). */
const HOOKS_KEEP_ENV = ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM'] as const

/** Resolve the repo's REAL hooks dir (honours worktrees / core.hooksPath), plus an absolute
 *  node ('' when none is found: the install refuses) and the scanner (shieldScannerPath, which Protect asks for: status
 *  and removal read the node and scanner a block names from the block itself). Null when `cwd` is not a git repository. */
async function hookPathsFor(cwd: string, scanner: () => string = () => ''): Promise<HookPaths | null> {
  try {
    const rel = (await safeGitAsync(['rev-parse', '--git-path', 'hooks'], { cwd, timeout: 5000, keepEnv: HOOKS_KEEP_ENV })).trim()
    if (!rel) return null
    return {
      hooksDir: ghResolve(cwd, rel),
      nodePath: shieldNodePath(process.env, (env) => resolveNodeCommand(env), ghPath, ghPath.delimiter) ?? '',
      scriptPath: scanner(),
    }
  } catch { return null }
}

/** #36 (WPS M7): the installer writes hooks only into the repository's git folder or working tree, or a folder the
 *  person's own core.hooksPath names (gitHooks.ts shieldHooksVerdict), never where the repository's config points. */
const shieldMayWrite = (repo: string, hooksDir: string): Promise<ShieldHooksVerdict> => shieldHooksVerdict({
  repo,
  hooksDir,
  git: (args) => safeGitAsync(args, { cwd: repo, timeout: 5000, keepEnv: HOOKS_KEEP_ENV }),
  readFile: (p) => fsPromises.readFile(p, 'utf8').then((t) => t, () => null),
  path: ghPath, // the rules ghResolve resolved hooksDir with
  platform: process.platform,
  realpath: async (p) => fsPromises.realpath(p),
})

/** Why the Commit Shield was not installed, by shieldHooksVerdict's reason. SIGNED OFF 2026-11-27 (signoff-decisions.md) (new wording, #36; N2). */
const SHIELD_NOT_INSTALLED: Record<Exclude<ShieldHooksVerdict, 'allowed'>, string> = {
  hooksPath: "The Commit Shield was not installed: this repository's settings put its git hooks outside it (core.hooksPath).",
  gitDirOutside: 'The Commit Shield was not installed: this repository keeps its git folder outside its working folder.',
}
/** What Remove protection says when a shield may still be there: one it was refused to touch, or none there.
 *  SIGNED OFF 2026-11-27 (signoff-decisions.md) (new wording, HOLD-A N2); hooksPath in the install refusal's words,
 *  SIGNED OFF 2026-11-28 (signoff-decisions.md, COPY1 R1 M1). */
const SHIELD_NOT_REMOVED: Record<Exclude<ShieldHooksVerdict, 'allowed'>, string> = {
  hooksPath: "The Commit Shield was not removed: this repository's settings put its git hooks outside it (core.hooksPath).",
  gitDirOutside: 'The Commit Shield was not removed: this repository keeps its git folder outside its working folder.',
}
const SHIELD_NONE_TO_REMOVE = 'There was no Commit Shield to remove in this repository.'
/** What Remove protection says of a hook file it never reads or writes, which may still carry a shield. SIGNED OFF 2026-11-27 (signoff-decisions.md)
 *  (new wording, HOLD-A R2-3; the install refusal's form). */
const shieldHookNotRemoved = (u: { name: string; kind: 'link' | 'other' }): string => u.kind === 'link'
  ? `The Commit Shield was not removed: this repository's ${u.name} hook is a link to another file.`
  : `The Commit Shield was not removed: this repository's ${u.name} hook is not an ordinary file.`

ipcMain.handle('gitHooks:status', async (_, { cwd }: { cwd: string }) => {
  try {
    const paths = await hookPathsFor(cwd)
    if (!paths) return err('Not a git repository')
    return ok({ status: hookStatus(paths, realHookDeps) })
  } catch (e: any) { return err(e.message) }
})

ipcMain.handle('gitHooks:install', async (_, opts: { cwd?: string } = {}) => {
  try {
    let repo = opts?.cwd
    if (!repo) {
      const picked = await dialog.showOpenDialog(mainWindow!, {
        title: 'Protect a repository with the Commit Shield',
        // Electron 43 opens a dialog with no defaultPath in Downloads, where no repository lives.
        defaultPath: homedir(),
        properties: ['openDirectory'],
      })
      if (picked.canceled || !picked.filePaths[0]) return ok({ canceled: true })
      repo = picked.filePaths[0]
    }
    const paths = await hookPathsFor(repo, shieldScannerPath)
    if (!paths) return err('Not a git repository — pick the folder that contains .git')
    const verdict = await shieldMayWrite(repo, paths.hooksDir)
    if (verdict !== 'allowed') return err(SHIELD_NOT_INSTALLED[verdict])
    // SIGNED OFF 2026-11-27 (signoff-decisions.md) (new wording, M1): the hook runs node by the full path found here, never one on PATH.
    if (paths.nodePath === '') return err('The Commit Shield was not installed: Termpolis could not find node on this computer.')
    mkdirSync(paths.hooksDir, { recursive: true })
    // Again, now that the folder exists: a link in its path that led nowhere before is followed now (I1).
    const again = await shieldMayWrite(repo, paths.hooksDir)
    if (again !== 'allowed') return err(SHIELD_NOT_INSTALLED[again])
    // SIGNED OFF 2026-11-27 (signoff-decisions.md) (new wording, I1): a hook file that is a link, or not a regular file, refuses the whole install.
    const unsafe = unsafeHook(paths, realHookDeps)
    if (unsafe) {
      return err(unsafe.kind === 'link'
        ? `The Commit Shield was not installed: this repository's ${unsafe.name} hook is a link to another file.`
        : `The Commit Shield was not installed: this repository's ${unsafe.name} hook is not an ordinary file.`)
    }
    const written = installHooks(paths, realHookDeps)
    writeShieldRepos([...readShieldRepos(), repo])
    aiSecurityAppend({ agent: 'git', event: 'commit_scan', notes: `commit shield hooks installed: ${repo}` }).catch(() => {})
    return ok({ canceled: false, repo, written })
  } catch (e: any) { return err(e.message) }
})

ipcMain.handle('gitHooks:uninstall', async (_, { cwd }: { cwd: string }) => {
  try {
    const paths = await hookPathsFor(cwd)
    if (!paths) return err('Not a git repository')
    // A hooks folder outside the repository that its own config names is not touched (HOLD-A N2).
    const verdict = await shieldMayWrite(cwd, paths.hooksDir)
    const removed = verdict === 'allowed' ? uninstallHooks(paths, realHookDeps) : []
    // A shield may still be there: a block it left, or a hook file it never reads (a link, or not a regular file). The
    // repository then stays listed as protected and the person hears why; otherwise it leaves the list (HOLD-A R2-3).
    const unsafe = unsafeHook(paths, realHookDeps)
    const stays = unsafe !== null || Object.values(hookStatus(paths, realHookDeps)).some((st) => st === 'installed' || st === 'outdated')
    if (!stays) {
      writeShieldRepos(readShieldRepos().filter((r) => r !== cwd))
      return removed.length > 0 ? ok({ removed }) : ok({ removed, notice: SHIELD_NONE_TO_REMOVE })
    }
    if (verdict !== 'allowed') return ok({ removed, notice: SHIELD_NOT_REMOVED[verdict] })
    if (unsafe) return ok({ removed, notice: shieldHookNotRemoved(unsafe) })
    return ok({ removed }) // a block still there after its remove (a race): listed still, with nothing more to say
  } catch (e: any) { return err(e.message) }
})

ipcMain.handle('gitHooks:list', async () => {
  try {
    return ok(await Promise.all(readShieldRepos().map(async (repo) => {
      const paths = await hookPathsFor(repo)
      return { repo, status: paths ? hookStatus(paths, realHookDeps) : null }
    })))
  } catch (e: any) { return err(e.message) }
})

ipcMain.handle('git:pull', async (_, { cwd }: { cwd: string }) => {
  try {
    const output = (await safeGitAsync(['pull'], { cwd, timeout: 60000 })).trim()
    invalidateGitCache(cwd)
    return ok(output)
  } catch (e: any) { return err(e.message) }
})

ipcMain.handle('git:push', async (_, { cwd }: { cwd: string }) => {
  try {
    const blocked = await gitShieldGate(cwd, 'push')
    if (blocked) return err(blocked)
    const output = (await safeGitAsync(['push'], { cwd, timeout: 60000 })).trim()
    invalidateGitCache(cwd)
    return ok(output)
  } catch (e: any) { return err(e.message) }
})

ipcMain.handle('git:file-diff', async (_, { cwd, file }: { cwd: string; file: string }) => {
  try {
    const diff = await safeGitAsync(['diff', '--', file], { cwd, timeout: 5000 })
    return ok(diff)
  } catch { return ok('') }
})

ipcMain.handle('git:find-root', async (_, { cwd }: { cwd: string }) => {
  try { return ok(await gitRoot(cwd)) } catch { return ok(null) }
})

// ── Watch the repo, instead of asking it every three seconds ─────────────────────────────────────
//
// See gitWatcher.ts for the shape. Main resolves the cwd the panel gave us to a repo ROOT so ten
// terminals in one repo share one watcher, drops the git cache for that root on every change, and
// tells the renderer to repaint. The handles are the git watch host's (below).
//
// The renderer still polls, but at 15 s instead of 3 — a safety net for what a watcher cannot see
// (network shares, an exhausted inotify budget, a platform without recursive watch), not the
// mechanism. Nothing here is load-bearing for correctness: if every watcher on the box fails to
// open, the app behaves exactly like v1.47 with a slower poll.
//
// GITUNWATCH: the watches themselves live in the git watch host (watchHost.ts), never on this thread: on macOS each
// close of one rebuilds the process's FSEvents stream on the thread that closes it, 10-36 ms per pane remount here.
// Main tells the host which roots it holds and the host tells main which one changed (watchClient.ts).
const gitWatchHost = createWatchClient({
  // The e2e recorder (watchHost.ts) only under NODE_ENV=test in an unpackaged build.
  spawn: () => createWatchHostTransport({ record: process.env.NODE_ENV === 'test' && !app.isPackaged }),
  log: (msg) => console.warn(msg),
  onChange: (root) => {
    invalidateGitCache(root)
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('git:tree-changed', { root })
    }
  },
})

/** cwd -> resolved repo root and how many watches hold it, so unwatch undoes exactly what watch did even if the
 *  panel has since forgotten which repo it was in. One cwd's requests run in arrival order (gitWatcher.ts). */
const gitCwdWatches = createCwdWatchTable({
  resolveRoot: async (cwd) => (await cachedGit(['rev-parse', '--show-toplevel'], { cwd, timeout: 3000 }, 60_000)).trim(), // '' (no repository) holds nothing
  registry: gitWatchHost,
  log: (msg) => console.warn(msg),
})

ipcMain.handle('git:watch', async (_, { cwd }: { cwd: string }) => {
  return ok(await gitCwdWatches.watch(cwd)) // never rejects: the table answers null for any failure
})

ipcMain.handle('git:unwatch', async (_, { cwd }: { cwd: string }) => {
  return ok(await gitCwdWatches.unwatch(cwd))
})

// ── Changes rail + the per-terminal git dot ───────────────────────────────────
// Three new channels rather than widening git:status-parsed and git:file-diff.
// Not squeamishness about the existing tests: status-parsed splits porcelain on
// newlines and does `.slice(3).trim()`, which cannot represent a rename's old path
// or a filename ending in a space no matter what is bolted onto it. The -z forms
// can. All parsing lives in ./gitChanges so it is testable as plain functions;
// these handlers only run git and hand over the bytes.
//
// safeGitAsync throughout, never safeGit: every one of these sits on a poll, and
// execFileSync blocks the thread pumping every PTY for the whole spawn (~106 ms of
// process-creation tax alone, on Windows, before git reads an object).

// Per-hunk test coverage for the diff view: reads whatever artifact the project's OWN
// test run last left behind, in any of the five formats coverageReader parses — so this
// answers for .NET, Java, Kotlin, Go, PHP and Python as well as for JS/TS. A repo that
// has never produced one answers null, and that is not an error — the diff simply shows
// no percentage rather than a zero.
ipcMain.handle('coverage:for-file', async (_, { cwd, file }: { cwd: string; file: string }) => {
  try {
    // The path came from the renderer. Every legitimate value came from git one poll
    // earlier, which is exactly why the illegitimate one has to be refused here.
    if (!resolveInsideRepo(cwd, file)) return err('Path escapes the repository')
    return ok(readFileCoverage(cwd, file))
  } catch (e: any) {
    return err(e.message)
  }
})

ipcMain.handle('git:changes', async (_, { cwd }: { cwd: string }) => {
  try {
    const opts = { cwd, timeout: 8000, maxBuffer: 8 * 1024 * 1024 }
    const [status, unstaged, staged] = await Promise.all([
      cachedGit(['status', '--porcelain', '-b', '-z'], opts),
      // Line counts are decoration; the file list is the payload. A repo with no
      // commits yet has no index to diff against, so let those two fail quietly
      // rather than blanking the whole rail.
      cachedGit(['diff', '--numstat', '-z'], opts).catch(() => ''),
      cachedGit(['diff', '--cached', '--numstat', '-z'], opts).catch(() => ''),
    ])
    return ok(buildChanges(status, unstaged, staged))
  } catch (e: any) { return err(e.message) }
})

// One spawn per terminal per tick. The rail's three would buy nothing a dot can show.
// Returns null only when git itself says the folder is not a repository, and the dot says so. Any other failure (a
// read that timed out, a git that cannot start) is no answer about the folder: it comes back as a failure, and the dot
// keeps what it last knew.
ipcMain.handle('git:change-counts', async (_, { cwd }: { cwd: string }) => {
  try {
    // Same argv as the rail's first command above, so on a repo with both open this is one spawn
    // between them rather than two.
    const status = await cachedGit(
      ['status', '--porcelain', '-b', '-z'],
      { cwd, timeout: 5000, maxBuffer: 8 * 1024 * 1024 },
    )
    return ok(countChanges(status))
  } catch (e: any) {
    if (/not a git repository/i.test(`${e?.message ?? ''} ${e?.stderr ?? ''}`)) return ok(null)
    return err(String(e?.message ?? e))
  }
})

ipcMain.handle('git:change-diff', async (
  _,
  { cwd, file, mode }: { cwd: string; file: string; mode: ChangeMode },
) => {
  try {
    if (mode === 'untracked') {
      // git will not diff a file it does not track, and `diff --no-index` is the wrong
      // tool: it exits 1 whenever the files differ, so execFile rejects on every
      // success. Read the bytes and synthesise the diff instead — see gitChanges.ts.
      // The path came from git one poll ago, but it arrives from the renderer, so it
      // is re-checked against the repo root before anything is opened.
      const target = resolveInsideRepo(cwd, file)
      if (!target) return err('Refusing to read a path outside the repository')
      return ok(synthesizeUntrackedDiff(file, ipRead(target)))
    }
    const args = mode === 'staged' ? ['diff', '--cached', '--', file] : ['diff', '--', file]
    return ok(await safeGitAsync(args, { cwd, timeout: 8000, maxBuffer: 8 * 1024 * 1024 }))
  } catch (e: any) { return err(e.message) }
})

// The rail's Unpushed section. The dot has always counted `ahead` as outstanding work, so
// without these rows a clean-but-ahead repo pulsed amber and then reported itself clean.
// The range is the same one `git status` derives `ahead` from: list any other and the rail
// would show a different set of commits than the one that made the dot pulse.
//
// An empty list on failure rather than an error envelope, for the same reason
// git:change-counts returns null outside a repo — a branch that tracks nothing makes
// `@{upstream}` fail outright, that is the ordinary state of a local-only branch, and an
// error once per poll would be noise rather than information.
ipcMain.handle('git:unpushed', async (_, { cwd }: { cwd: string }) => {
  try {
    const out = await safeGitAsync(
      ['log', `--max-count=${UNPUSHED_MAX}`, `--format=${UNPUSHED_FORMAT}`, '@{upstream}..HEAD'],
      { cwd, timeout: 8000, maxBuffer: 8 * 1024 * 1024 },
    )
    return ok(parseUnpushedZ(out))
  } catch { return ok([]) }
})

// The patch for the one unpushed commit that was clicked. `--format=` drops the commit
// header, leaving a pure patch for the same parseUnifiedDiff the file rows use.
ipcMain.handle('git:commit-diff', async (_, { cwd, sha }: { cwd: string; sha: string }) => {
  try {
    // The sha arrives from the renderer. Every legitimate value came from git one poll
    // earlier, which is exactly why the illegitimate one has to be refused here — and
    // isValidGitRef rejects `..`, so a range cannot be smuggled in as a single row.
    if (!isValidGitRef(sha)) return err('Invalid SHA')
    return ok(await safeGitAsync(
      ['show', '--format=', '--patch', '--no-color', sha],
      { cwd, timeout: 8000, maxBuffer: 16 * 1024 * 1024 },
    ))
  } catch (e: any) { return err(e.message) }
})

// Swarm Review: capture the HEAD SHA at a point in time so we can diff the full
// swarm delta later. Returns null when outside a repo so the caller can skip
// review mode cleanly.
ipcMain.handle('git:rev-parse-head', async (_, { cwd }: { cwd: string }) => {
  try {
    const sha = (await safeGitAsync(['rev-parse', 'HEAD'], { cwd, timeout: 3000 })).trim()
    return ok(sha)
  } catch { return ok(null) }
})

// Swarm Review: unified diff across a range. If `to` is omitted we diff against
// working tree + index so uncommitted swarm changes are included.
ipcMain.handle('git:diff-range', async (_, { cwd, from, to }: { cwd: string; from: string; to?: string }) => {
  try {
    if (!isValidGitRef(from)) return err('Invalid "from" ref')
    if (to !== undefined && !isValidGitRef(to)) return err('Invalid "to" ref')
    const range = to ? `${from}..${to}` : from
    const diff = await safeGitAsync(['diff', '--no-color', '--no-ext-diff', range], {
      cwd, timeout: 15000, maxBuffer: 16 * 1024 * 1024,
    })
    return ok(diff)
  } catch (e: any) { return err(e.message) }
})

// Swarm Review: list files changed between two refs (or from ref to working tree).
// Returns [{file, status}] where status is A/M/D/R100/etc.
ipcMain.handle('git:files-in-range', async (_, { cwd, from, to }: { cwd: string; from: string; to?: string }) => {
  try {
    if (!isValidGitRef(from)) return err('Invalid "from" ref')
    if (to !== undefined && !isValidGitRef(to)) return err('Invalid "to" ref')
    const range = to ? `${from}..${to}` : from
    // -z: NUL-separated and never quoted, so a non-ASCII name or one with spaces at its ends comes back as it is.
    const raw = await safeGitAsync(['diff', '--name-status', '-z', range], { cwd, timeout: 5000 })
    const parts = raw.split('\0')
    const files: { file: string; status: string }[] = []
    for (let i = 0; i < parts.length; ) {
      const status = parts[i++]
      if (!status) continue
      // A rename or copy ("R100", "C75") is followed by two names, anything else by one; take the final name.
      const names = parts.slice(i, i + (/^[RC]/.test(status) ? 2 : 1))
      i += names.length
      const file = names[names.length - 1]
      if (file) files.push({ file, status })
    }
    return ok(files)
  } catch (e: any) { return err(e.message) }
})

// Swarm Review: apply a patch string. Used to reverse-apply a single hunk to
// reject a change. reverse=true maps to `git apply -R`.
ipcMain.handle('git:apply-patch', async (_, { cwd, patch, reverse }: { cwd: string; patch: string; reverse?: boolean }) => {
  try {
    if (!patch || !patch.trim()) return err('Empty patch')
    const tmpPath = join(homedir(), `.termpolis-patch-${Date.now()}.diff`)
    writeFileSync(tmpPath, patch, 'utf8')
    try {
      const args = reverse
        ? ['apply', '-R', '--whitespace=nowarn', tmpPath]
        : ['apply', '--whitespace=nowarn', tmpPath]
      await safeGitAsync(args, { cwd, timeout: 10000 })
      invalidateGitCache(cwd)
      return ok()
    } finally {
      try { require('fs').unlinkSync(tmpPath) } catch {}
    }
  } catch (e: any) { return err(e.message) }
})

// Swarm Review: restore one or more files to a specific SHA. Used for
// "reject this entire file" without touching other files.
ipcMain.handle('git:checkout-file', async (_, { cwd, sha, files }: { cwd: string; sha: string; files: string[] }) => {
  try {
    if (!files.length) return err('No files specified')
    if (!isValidGitRef(sha)) return err('Invalid SHA')
    await safeGitAsync(['checkout', sha, '--', ...files], { cwd, timeout: 10000 })
    invalidateGitCache(cwd)
    return ok()
  } catch (e: any) { return err(e.message) }
})

// Swarm Review: hard reset back to pre-swarm SHA (revert-all). Destructive —
// UI must confirm before calling.
ipcMain.handle('git:reset-hard', async (_, { cwd, sha }: { cwd: string; sha: string }) => {
  try {
    if (!sha || !/^[a-f0-9]{7,40}$/i.test(sha)) return err('Invalid SHA')
    await safeGitAsync(['reset', '--hard', sha], { cwd, timeout: 10000 })
    invalidateGitCache(cwd)
    return ok()
  } catch (e: any) { return err(e.message) }
})

// Swarm Review: stage everything then commit. Separate from git:commit because
// that one only commits already-staged changes.
ipcMain.handle('git:commit-all', async (_, { cwd, message }: { cwd: string; message: string }) => {
  try {
    if (!message.trim()) return err('Commit message cannot be empty')
    await safeGitAsync(['add', '-A'], { cwd, timeout: 15000 })
    // Gate AFTER `add -A` so the staged diff the shield scans is the complete set.
    const blocked = await gitShieldGate(cwd, 'commit')
    if (blocked) return err(blocked)
    await safeGitAsync(['commit', '-m', message], { cwd, timeout: 30000 })
    invalidateGitCache(cwd)
    recordWorkOutcome({ kind: 'git-commit', project: normalizeProjectSlug(cwd), ok: true })
    return ok()
  } catch (e: any) { return err(e.message) }
})

// Shared swarm memory — RAG layer so agents and the UI can write / retrieve
// facts across terminals without re-running expensive tools.
ipcMain.handle('memory:write', async (_, input: { agentId: string; kind: string; content: string; tags?: string[]; taskId?: string }) => {
  try {
    const entry = await memoryWrite({
      agentId: input.agentId,
      kind: (input.kind as MemoryEntry['kind']) || 'note',
      content: input.content,
      tags: input.tags,
      taskId: input.taskId,
    })
    try { recordMetric({ t: 'write', ts: Date.now(), ok: true, memoryType: entry.memoryType }) } catch { /* best effort */ }
    return ok(entry)
  } catch (e: any) {
    try { recordMetric({ t: 'write', ts: Date.now(), ok: false }) } catch { /* best effort */ }
    return err(e.message)
  }
})

ipcMain.handle('memory:search', async (_, opts: { query: string; limit?: number; agentId?: string; kind?: string; taskId?: string }) => {
  try {
    const started = Date.now()
    const results = await memorySearch({
      query: opts.query,
      limit: opts.limit,
      agentId: opts.agentId,
      kind: opts.kind as MemoryEntry['kind'] | undefined,
      taskId: opts.taskId,
      namedIds: true, // 1.63.3: a person typed this query, so a memory id in it finds that memory (swarmMemory.ts)
      lane: 'interactive', // WPA fix I5: a person is waiting on this, so it goes ahead of the host's background work
    })
    // Reliability/receipt SLIs: a UI recall is a real recall — record it so the
    // dashboard reflects actual usage, not just agent-side MCP tool calls.
    //
    // Latency is captured BEFORE the embeddingsReady() probe below: that probe is a second RPC to
    // the memory process, and folding its round-trip into `ms` would inflate the recall-latency SLI
    // by the cost of a call the recall itself never made.
    const ms = Date.now() - started
    try {
      // `path`/`available` must reflect what ACTUALLY ran. embeddingsReady() asks the memory process
      // — where the embedder lives since v1.26.0 — whether semantic recall is up; booking a keyword
      // fallback as a vector recall would make this proof dashboard flatter itself, which is worse
      // than none. await: it is a Promise (a cross-process call), and a Promise is truthy, so
      // un-awaited EVERY recall would read as a vector hit even with the embedder down.
      const ready = await embeddingsReady()
      recordMetric({ t: 'recall', ts: Date.now(), ms, hits: results.length, topScore: results[0]?.score ?? 0, path: ready ? 'vector' : 'keyword' })
      recordMetric({ t: 'embed', ts: Date.now(), available: ready })
    } catch { /* best effort */ }
    return ok(results)
  } catch (e: any) { return err(e.message) }
})

ipcMain.handle('memory:list', async (_, opts: { limit?: number; agentId?: string; kind?: string; since?: number } = {}) => {
  try {
    const list = await memoryList({
      limit: opts.limit,
      agentId: opts.agentId,
      kind: opts.kind as MemoryEntry['kind'] | undefined,
      since: opts.since,
    })
    return ok(list)
  } catch (e: any) { return err(e.message) }
})
// Memory ▸ This week: what was learned and replaced in the window (default 7 days).
ipcMain.handle('memory:activity', async (_, opts: { sinceMs?: number } = {}) => {
  try {
    return ok(await memoryActivity(typeof opts?.sinceMs === 'number' ? { sinceMs: opts.sinceMs } : {}))
  } catch (e: any) { return err(e.message) }
})
// Undo on a replacement row: everything the newer memory replaced comes back, for good.
ipcMain.handle('memory:release-supersedes', async (_, id: string) => {
  try {
    if (typeof id !== 'string' || !id) return err('id required')
    return ok(await memoryReleaseSupersedes(id))
  } catch (e: any) { return err(e.message) }
})
// The memory tour removes the demo fact it saved. The text is the user's own, so only this entry goes:
// its content hash is not tombstoned, and the same words written again later are kept.
ipcMain.handle('memory:delete', async (_, id: string) => {
  try {
    if (typeof id !== 'string' || !id) return err('id required')
    await memoryDelete(id, { keepContentHash: true })
    dropAskPrimers()
    return ok()
  } catch (e: any) { return err(e.message) }
})

// These MUST await. ok(promise) would ship a Promise across the IPC boundary, where it is not
// structured-clonable — the renderer gets a clone error or an empty object, i.e. "your memory is
// gone". An un-awaited memoryClear() would also return success before the store had cleared.
ipcMain.handle('memory:count', async () => { try { return ok(await memoryCount()) } catch (e: any) { return err(e.message) } })
ipcMain.handle('memory:clear', async () => { try { await clearNotesRecord({ manifest: fileManifest(app.getPath('userData')) }, memoryClear); dropAskPrimers(); return ok() } catch (e: any) { return err(e.message) } })
/** What the last Weave pass drew. Null until the indexer has run one — which is itself the
 *  signal worth surfacing, because "the Weave has never run" and "the Weave runs and mints
 *  nothing" used to look identical from outside. */
let lastWeaveStats: WeaveStats | null = null
ipcMain.handle('memory:stats', async () => { try { return ok({ ...(await memoryStats()), weave: lastWeaveStats }) } catch (e: any) { return err(e.message) } })
// Memory & Learning dashboard: the proof numbers, computed locally and offline.
// Store-derived composition + graph connections are always real; the ledger adds
// live reliability/receipt SLIs (sparse until the brain has been used a while).
ipcMain.handle('memory:metrics', async () => {
  try {
    const competence = competenceRecords()
      .slice()
      .sort((a, b) => b.attempts - a.attempts)
      .slice(0, 8)
      .map((c) => ({ domain: c.domain, attempts: c.attempts, confidence: c.confidence }))
    // EVERY one of these crosses to the memory process — the graph included. Un-awaited they sit in
    // the payload as Promises: `gs.nodes` reads undefined and byRelation structured-clones to {}, so
    // the dashboard reports an empty brain and nothing throws. The graph reads were the two that
    // v1.26.0 left behind pointing at the in-main module, which is the same empty answer by a
    // different route. graphRelationStats still counts in place, in the child — the tallies cross the
    // wire, never the edge set.
    const [store, recentActivity, gs, byRelation, embedderUp] = await Promise.all([
      memoryDashboardStats(), memoryRecentActivity(14), graphStats(), graphRelationStats(), embeddingsReady(),
    ])
    return ok({
      // embedUp reflects the LIVE embedder (a fresh cross-process probe), NOT the last recorded event.
      // Otherwise a stale 'down' embed event lingers on the tile after an upgrade until ~20 fresh
      // recalls age it out — the exact v1.27.4 field report: "down — keyword fallback" over a brain
      // that was actually serving semantic hits. The historical window (embedRecentUp/Total) is kept.
      ledger: { ...metricsSummary(Date.now()), embedUp: embedderUp },
      store,
      graph: { nodes: gs.nodes, edges: gs.edges, byRelation },
      // The STRUCTURAL code graph is a SEPARATE store from the semantic memory graph:
      // indexing a repo mints code symbols + caller->callee edges that never land in `graph`.
      // Surfacing it here is what makes "index a repo -> see connections" actually true.
      codeGraph: await allCodeGraphStats(),
      competence,
      recentActivity,
    })
  } catch (e: any) { return err(e.message) }
})

// Live connections graph — a legible sample of the REAL knowledge graph (the densest
// subgraph: nodes + induced edges, labeled + typed). Fetched on demand rather than in
// the 5s metrics poll, since it's heavier and the force layout shouldn't reset each tick.
ipcMain.handle('memory:graph-sample', async (_e, opts: { limit?: number } = {}) => {
  try {
    return ok(await memoryGraphSample({ limit: opts?.limit }))
  } catch (e: any) { return err(e.message) }
})

// What a bulk writer says when the brain is LOCKED (Decision 2) — the panel's banner says why.
const MEMORY_LOCKED = 'Memory is locked, so nothing new can be saved. Open the Memory panel to see why.'
// What a conversation indexer says when the "Learn from conversations" switch (Settings) is OFF.
const MEMORY_LEARN_OFF = 'Learning from conversations is turned off (Settings, Memory). Turn it on to index past sessions.'

// Ingest past AI sessions (Claude/Codex/Gemini transcripts on disk) into the
// shared memory so every agent can semantically recall them. Idempotent — only
// genuinely new chunks are embedded, so re-running is cheap.
ipcMain.handle('memory:ingest-conversations', async () => {
  try {
    if (!getLearnFromConversations()) return err(MEMORY_LEARN_OFF)
    if (await memoryIsLocked()) return err(MEMORY_LOCKED)
    const stats = await runConversationIngest(ingestMemoryDeps(), { stopped: () => appQuitting })
    return ok(stats)
  } catch (e: any) { return err(e.message) }
})

// Index the working repo's git-tracked source into the shared memory so agents
// can semantically recall the codebase. Secrets are never indexed (reuses the
// sensitive-file denylist). repoRoot is the active project directory.
ipcMain.handle('memory:ingest-code', async (_, opts: { repoRoot: string }) => {
  try {
    if (!opts?.repoRoot) return err('repoRoot required')
    if (await memoryIsLocked()) return err(MEMORY_LOCKED)
    // HP-3: this starts the moment the user cd's into a repo, which is when they type. While the loop governor says
    // the main thread is starved, wait (capped at SHED_WAIT_CAP_MS, fails open); the sweep asks again at its boundaries.
    await whenNotShed()
    // hasHashES, not hasHash: the sync per-chunk predicate cannot be answered by an out-of-process
    // store, and an async one would report every chunk as already-indexed (a Promise is truthy) —
    // the repo would appear to index and nothing would be written.
    const stats = await runCodeIngest(
      {
        hasHashes: memoryKnownHashes,
        write: bulkWrite,
        // memoryPruneCodePath resolves to the number pruned; the dep is void-returning. AWAITED, not
        // dropped: ingestCode re-asks membership right after this, and it must see the post-prune store.
        prunePath: async (filePath) => { await memoryPruneCodePath(filePath) },
      },
      { repoRoot: opts.repoRoot },
    )
    // Also (re)build the native STRUCTURAL code graph over the same repo — best-effort, so a
    // graph hiccup never fails the semantic ingest that already succeeded.
    let codeGraph
    try {
      // fsPromises.readFile, NOT readFileSync. The sweep `await`s this once per file, and an `await`
      // on an already-resolved promise (which is all an async-wrapped readFileSync returns) yields
      // only a microtask — Node drains those to completion WITHOUT running the event loop. That made
      // the whole repo sweep one unbroken 2.8s block: no PTY, no IPC, "(Not Responding)". A real
      // async read hits the threadpool and gives the main thread back between files.
      codeGraph = await buildGraphFor(opts.repoRoot)
      // Keep the graph FRESH: watch the repo and, on source-file changes (debounced), incrementally
      // re-index just the changed files (AST-first) with a full-sweep fallback — so edits show up in
      // seconds without re-parsing the whole tree. reindexWatchedChange owns the incremental-vs-full
      // logic (and is unit-tested); this callback just wires the real fs reader.
      // The promise is RETURNED, not dropped: the watch gate (watchGuard.ts) waits for it, so two
      // re-indexes never overlap however long one takes. reindexWatchedChange never rejects.
      // The last two arguments: no custom nested-repo probe, and `scoped` (scopedWatch.ts) so that nothing
      // under .worktrees, node_modules, dist ... is ever delivered to this thread by the OS.
      watchRepoForGraphAndWorld(opts.repoRoot)
    } catch { /* best effort */ }
    // WPA: that project's memory just grew, so its Ask primer is rebuilt now, ahead of the next question.
    void askPrimerWarm(opts.repoRoot, { force: true })
    return ok({ ...stats, codeGraph })
  } catch (e: any) { return err(e.message) }
})

/** Indexes the project's files, pausing while the app sheds load and keeping reads inside the project. A `background`
 *  build (the rebuild a load schedules) never makes its project the active one (WP6 W6-1). */
function buildGraphFor(root: string, background = false) {
  const read = (f: string): Promise<string> => fsPromises.readFile(f, 'utf8')
  return buildCodeGraph({ listFiles: () => discoverRepoFiles(root), readFile: confinedReader(root, read), pause: () => sweepPause(), root, background }, graphKeyForRoot(root))
}
/** Background indexes started for a first world or by a load, one per graph key at a time: the folder, whether the
 *  user opened it (or a load scheduled it), and the build. */
const worldGraphBuilds = new Map<string, { root: string; background: boolean; run: Promise<void> }>()
function indexInBackground(root: string, background = false, apart = false): Promise<void> {
  const key = graphKeyForRoot(root)
  const running = worldGraphBuilds.get(key)
  // The same folder's build is under way: it is joined. A folder the user opened joining a load's build of it becomes
  // the active project once that build ends (W6-1).
  if (running?.root === root) return running.background && !background ? running.run.then(activateAfter(root)) : running.run
  // Another spelling of the key (`C:\App` and `c:\app`: the key is the folder's path in the one form WP6 compares paths
  // in) is building: the disk says whether it is this folder, joined if so (W7-3). The user's turn is taken now, at
  // the user's act, not once the disk answers.
  if (running && !apart) {
    const activate = running.background && !background ? activateAfter(root) : undefined
    return oneFolder(running.root, root).then((same) => (same ? running.run.then(activate) : indexInBackground(root, background, true)))
  }
  // Another folder of the key (a sibling the pane's folder set aside, W6-2) is building: this folder's own build runs
  // after it, never beside it, and is never answered with the sibling's.
  const start = (): Promise<unknown> => buildGraphFor(root, background)
  const run: Promise<void> = (running ? running.run.then(start) : start())
    .then(() => undefined)
    .catch((e: unknown) => console.error('[world] background index failed:', (e as Error)?.message ?? e))
    .finally(() => { if (worldGraphBuilds.get(key)?.run === run) worldGraphBuilds.delete(key) })
  worldGraphBuilds.set(key, { root, background, run })
  return run
}
/** The rebuild a load schedules (WP6 W5-2): a background build, which never moves the active project (W6-1). */
const rebuildInBackground = (root: string): Promise<void> => indexInBackground(root, true)

// Native code-graph IPC (for the app UI / on-demand build + structural queries).
ipcMain.handle('code-graph:build', async (_, opts: { repoRoot: string }) => {
  try {
    if (!opts?.repoRoot) return err('repoRoot required')
    return ok(await buildGraphFor(opts.repoRoot))
  } catch (e: any) { return err(e.message) }
})
ipcMain.handle('memory:anomalies', async (_, opts?: { limit?: number }) => { try { return ok({ anomalies: getAnomalies(opts?.limit ?? 100), total: anomalyCount() }) } catch (e: any) { return err(e.message) } })
ipcMain.handle('code-graph:stats', async () => { try { return ok(codeGraphStats()) } catch (e: any) { return err(e.message) } })
ipcMain.handle('code-graph:explore', async (_, opts: { query: string }) => { try { return ok(await exploreOrWaiting(opts?.query || '')) } catch (e: any) { return err(e.message) } })
ipcMain.handle('code-graph:search', async (_, opts: { query?: string; limit?: number }) => { try { return ok(codeSymbols(opts?.query, opts?.limit ?? 50)) } catch (e: any) { return err(e.message) } })
ipcMain.handle('code-graph:callers', async (_, opts: { name: string }) => { try { return ok(codeCallers(opts?.name || '')) } catch (e: any) { return err(e.message) } })
ipcMain.handle('code-graph:impact', async (_, opts: { name: string }) => { try { return ok(codeImpact(opts?.name || '')) } catch (e: any) { return err(e.message) } })

// Lumopolis (the world view): the world compiler runs in its own utility process (world/worldHost.ts),
// spawned on the first world request, never at app start. Main keeps three jobs: the code-graph
// snapshot and git revision it posts, and the labelling model call, which needs the token-proxy
// environment only main owns. world:get / world:compile / world:relayout, plus world:progress and
// world:updated pushes and the world:settings-get/-set pair, are registered by world/ipc.ts.
const worldSettings = createWorldSettings(() => join(app.getPath('userData'), WORLD_SETTINGS_FILE))
// Loaded off the main thread at startup; until it lands get() answers the defaults, and a labelling call waits for it.
void worldSettings.ready()
/** `claude -p` for labelling, with the same launch environment (token proxy included) an agent gets in
 *  `root`. Spawned by the proc host, never on the main thread: a watcher-driven recompile can label.
 *  `tree`: a cancel (the call's signal) or the timeout ends claude's whole tree in the proc host, and a
 *  cancelled call answers no output, so nothing it printed is labelled. */
const worldClaudeExec = (root: string, signal?: AbortSignal): ExecFn => async (cmd, args, opts) => {
  try {
    // READ_ONLY_RUN_ENV last: labelling is a Lumopolis run, and the memory hook stays quiet for it.
    const env = { ...process.env, PATH: getExtendedPath(), ...((await claudeLaunchEnv(root)) ?? {}), ...READ_ONLY_RUN_ENV }
    // By its full path, never the bare name, which on Windows runs a claude.exe committed to the project.
    const start = await programStart(cmd, env, root)
    // Consent again at the last moment: labelling may have been turned off, or the call cancelled (its world
    // removed, its compile ended), while the env was built.
    if (start === null || worldSettings.get().worldLabelling === false || signal?.aborted) return { stdout: '', code: 1 }
    const out = await execCaptureOffThread(start.bin, [...start.args, ...args], { cwd: root, timeout: opts.timeoutMs, maxBuffer: 8 * 1024 * 1024, env, tree: true, ...(opts.input !== undefined ? { input: opts.input } : {}) }, signal)
    if (signal?.aborted) return { stdout: '', code: 1 }
    const code = out.error ? (typeof out.error.code === 'number' ? out.error.code : 1) : 0
    return { stdout: String(out.stdout ?? ''), code }
  } catch {
    return { stdout: '', code: 1 }
  }
}
/** The environment a Lumopolis run of `agent` in `cwd` gets: the token proxy where the agent has a route
 *  (Claude's launch env, Codex's base URL). Gemini has no proxy route for any Termpolis launch, so it runs
 *  direct, as a Gemini terminal does. A failure is the caller's to absorb: a run never waits on the proxy. */
const worldRunEnv = async (agent: ExecAgent, cwd: string): Promise<{ env: Record<string, string>; baseUrl?: string }> => {
  if (agent === 'claude') return { env: (await claudeLaunchEnv(cwd)) ?? {} }
  if (agent === 'codex') return { env: {}, baseUrl: (await codexLaunchUrl('lumopolis', undefined)) ?? undefined }
  return { env: {} }
}
// Design worlds (keyed design:<id>): main's own store and the one source registry; the agent runs read-only
// in an empty folder per design under <userData>/world/designs, on the Lumopolis agent, with no primer
// (there is no project to prime from) and noRemember.
const worldUserData = app.getPath('userData')
const worldSources = createSourceRegistry(worldUserData, {
  exists: (p) => fsPromises.access(p).then(() => true, () => false),
  now: () => Date.now(),
})
// Design worlds always carry their stored annotations, merged on load and save (a confirm during a refine survives).
// Design worlds are written in main only, by the designer, annotations included (DSN D1); the world host refuses design keys.
const worldDesignAnnotations = createAnnotationStore(worldUserData)
const worldDesignStore = withAnnotations(createWorldStore(worldUserData), worldDesignAnnotations)
// DSN R7 (D7-1): no annotation write runs until this launch holds the single-instance lock: startAnnotationWrites, in the
// lock's branch below, lets them run and settles what a crash left pending (recover). A second launch never writes.
const worldDesigner = createDesigner({
  exec: runHeadless,
  execDeps: { deliver: (...a) => deliverSecondOpinion(...a) },
  agent: () => worldSettings.get().worldAgent,
  runEnv: worldRunEnv,
  store: worldDesignStore,
  registry: worldSources,
  designsDir: join(worldUserData, 'world', 'designs'),
  newId: () => randomUUID(),
  annotations: worldDesignAnnotations,
})
const worldLabelContext = createLabelContext({
  git: (args, cwd) => safeGitAsync(args, { cwd, timeout: GIT_TIMEOUT_MS }),
  // The brain's decisions that name the building; none while it is unavailable or locked (the context hook treats a throw as none).
  // Lazy: correctedSearch is declared further down this file.
  // WPA: a label search is background work (the background lane, rerank off), and a note with no project key never matches
  // this project by folder name (strictProject).
  memory: memoryForLabels((o) => correctedSearch({ ...o, strictProject: true, rerank: false, lane: 'background' })),
})
// Test runs for the world: what the agents' transcripts ran, and (while "Read CI results with GitHub CLI" is on, as it
// is by default) the newest CI conclusion, only when `gh` is on PATH and the repository has a GitHub remote. Reads are
// async and the commands go to the proc host.
const worldRuns = createWorldRuns({
  listTranscripts: (root) => listClaudeSessionFiles(root),
  transcriptsAllowed: () => getLearnFromConversations(),
  ciAllowed: async () => { await worldSettings.ready(); return worldSettings.get().worldCiResults },
  // Looked for in the fixed PATH folders (never the current one), never by starting a program: no `gh` means no CI
  // result, and the one found is started by its full path.
  ghOnPath: () => commandOnPath('gh', process.env, process.platform, assertRunnableFile, process.cwd()),
  // git by its full path, found the same way (never the bare name, which on Windows runs a git.exe in the repository).
  gitBin: resolveGitBin,
  realpath: (p) => fsPromises.realpath(p),
  exec: async (bin, args, opts) => {
    try {
      const out = await execCaptureOffThread(bin, args, { cwd: opts.cwd, timeout: opts.timeout, maxBuffer: 4 * 1024 * 1024, addEnv: opts.addEnv, dropEnv: opts.dropEnv })
      return { stdout: String(out.stdout ?? ''), ...(out.error ? { error: out.error } : {}) }
    } catch (error) {
      return { stdout: '', error }
    }
  },
  now: () => Date.now(),
})
const worldClient = createWorldClient(undefined, {
  // DSN R6 (D6-1a): main writes every notes file, a project world's too; the host sends its writes here.
  annotations: worldDesignAnnotations,
  transcriptFiles: worldRuns.transcriptFiles,
  ciRuns: worldRuns.ciRuns,
  userDataPath: () => app.getPath('userData'),
  // The askpass Termpolis ships for a token run (package.json extraResources; checked by verifyPackagedResources).
  // In development it is resolved from out/main the way terminalManager finds resources/tools.
  askpassPath: () =>
    app.isPackaged ? join(process.resourcesPath, 'git-askpass', 'askpass.sh') : join(__dirname, '../../resources', 'git-askpass', 'askpass.sh'),
  // A project's linked design (plan versus built): registry entry -> linkedDesign -> the stored design.
  planFor: async (projectKey) => {
    const entry = await worldSources.get(projectKey)
    const design = entry && entry.source.kind !== 'design' ? entry.source.linkedDesign : undefined
    return design ? worldDesignStore.load(design) : null
  },
  labelling: () => worldSettings.get().worldLabelling,
  // Who labels: the Lumopolis agent and the model llm below picks for it. The host holds a reply that described
  // nothing under this name, so a new agent or cheap model is asked again (review I1).
  labeller: () => {
    const agent = worldSettings.get().worldAgent
    return `${agent}/${cheapModelFor(agent, modelCatalog) ?? ''}`
  },
  // The cheapest model of the Lumopolis agent (worldAgent): Haiku for Claude, a mini or flash model for the
  // others. Claude goes through worldClaudeExec; Codex and Gemini through runHeadless, read-only, with the
  // same run environment (Codex's proxy URL) a question gets.
  llm: async (root, prompt, signal) => {
    // The saved agent and consent, never the defaults, decide a model call.
    await worldSettings.ready()
    // Cancelled while the settings loaded: no CLI starts (caveat 4).
    if (signal?.aborted) return null
    const agent = worldSettings.get().worldAgent
    return makeWorldLlm(agent, cheapModelFor(agent, modelCatalog), {
      claudeExec: worldClaudeExec(root, signal),
      run: async (req) => {
        let route: { env: Record<string, string>; baseUrl?: string } = { env: {} }
        try { route = await worldRunEnv(agent, root) } catch { /* a broken proxy must not stop labelling: it runs direct */ }
        return runHeadless({ ...req, cwd: root, env: route.env, ...(route.baseUrl ? { baseUrl: route.baseUrl } : {}), ...(signal ? { signal } : {}) }, { deliver: deliverSecondOpinion })
      },
    })(prompt)
  },
  // Evidence a label may cite beyond the files: commit subjects, markdown docs lines, and the brain's decisions.
  context: worldLabelContext,
  head: async (root) => {
    // Both reads run concurrently with every live change. safeGitAsync supplies the read-only prefix
    // and disables filter drivers for status. An unborn HEAD can still have staged changes. A status that
    // fails leaves the revision unknown too: a revision without it would read as a clean commit.
    const [rev, status] = await Promise.all([
      safeGitAsync(['rev-parse', 'HEAD'], { cwd: root, timeout: 3000 }).catch(() => ''),
      safeGitAsync(['status', '--porcelain', '--untracked-files=no'], { cwd: root, timeout: 5000 }).catch(() => null),
    ])
    if (status === null) return { head: '', dirty: false }
    return { head: rev.trim(), dirty: status.trim() !== '' }
  },
  // A project the code graph has not indexed yet compiles from a snapshot the world process makes (it
  // lists and parses the files there, never on the main thread), and main's own index starts in the
  // background once the world's compile has finished (WP4a Ruling R3: its reads never compete with the
  // first map), for the next compile and the code tools. Still nothing (an unmounted
  // drive, an emptied folder) is an error, never an empty world saved over the stored one: that would
  // throw away every stored position. The ipc handler answers err(message), in the words for why the folder has
  // nothing to map (WP4b F-R9: empty, no language Lumopolis maps, or it cannot be read).
  snapshot: async (root): Promise<GraphSnapshot> => {
    const key = graphKeyForRoot(root)
    // The folder the pane opened is the project's (WP6 W5-3): another folder of the same key that claimed it first is
    // set aside, and its graph is built again below from this one. A saved graph still being confined is waited for,
    // for GRAPH_LOAD_WAIT_MS at most (a realpath on a hung mount must not hold the world): after that it reads as stale.
    const until = Date.now() + GRAPH_LOAD_WAIT_MS
    await openedInPane(root, GRAPH_LOAD_WAIT_MS)
    await graphLoaded(key, Math.max(0, until - Date.now()))
    // graphSnapshot reads the in-memory graph only: no file or database access on this path. While a sweep of
    // the project is under way the graph holds only the files read so far (a terminal opened in the folder
    // starts one), and a world compiled from that would map part of the project: the world lists it itself. A graph
    // saved before this format (WP6 W2-3: an oversized file left out, a file linked out of the folder kept) is never
    // the world's either: the world lists the folder, and the graph is built again in the background below. Nothing
    // is built from such a graph before that is known (WP6 R3-1): one saved in another format may not even have the
    // shape a snapshot reads, and a throw there would leave the folder no world at all.
    if (!graphSweeping(key) && !graphStale(key)) {
      const snap = graphSnapshot(key, root, { structureOnly: true })
      if (snap.files.length > 0) return snap
    }
    const built = await worldClient.snapshotFromFiles(root)
    void worldClient.whenCompiled(root).then(() => indexInBackground(root))
    // A Build it folder starts empty: its world is the linked design's plan alone until files arrive.
    if (built.files.length === 0) {
      const source = (await worldSources.get(key))?.source
      if (!source || source.kind === 'design' || !source.linkedDesign) throw shownError(noFilesMessage(built.noFiles))
      // A linked Build it folder starting empty is no failure: its world never hears why the folder is empty.
      delete built.noFiles
    }
    return built
  },
})
// The settings load off the main thread: once they land, a host that started on the defaults is told
// (applySettings never starts one; a host started later reads them in its init).
const tellWorldHostSettings = (): void => worldClient.applySettings()
void worldSettings.ready().then(tellWorldHostSettings)
/** Keeps a folder's code graph fresh and, once the graph has a change, refreshes that project's world, but
 *  only if one is already stored (a watcher never makes the first world). Fire and forget: the watch gate
 *  waits on the re-index alone, and notifyChanged never throws. Used by code ingest and by Build it (a new
 *  build folder is often outside git, so nothing else would watch it). True when a new watch started. */
function watchRepoForGraphAndWorld(repoRoot: string): boolean {
  return ensureRepoWatch(repoRoot, {
    ...fsBackedWatchDeps(
      fsWatch,
      (root, files) => {
        const reindexed = reindexWatchedChange(root, files, confinedReader(root, (f) => fsPromises.readFile(f, 'utf8')))
        void Promise.resolve(reindexed).then(() => worldClient.notifyChanged(root, files))
        return reindexed
      },
      undefined,
      true,
    ),
    // The nested repositories the last listing mapped: their edits refresh the map as the root's do.
    nestedKept: () => repoListingNotes(repoRoot)?.nested ?? [],
    // Each listing replaces the notes: a re-sweep after which they are the same listed nothing (holdb-codex-review).
    listed: () => repoListingNotes(repoRoot),
  })
}
// Ask: the Lumopolis agent runs read-only with the project's memory primer (headlessPrimer) and noRemember, so
// a question reads the brain but never writes to it. deliver and headlessPrimer are resolved at call time
// because they are declared further down this file.
// WPA: the Ask's primer is askPrimer (cached, the interactive lane, cancelled with the ask), and opening a world warms it.
const cloneHosts = createCloneHostGuard({
  lookup: (host) => dnsPromises.lookup(host, { all: true }),
  confirm: withTestHostAnswer(process.env, dialogConfirm((win: BrowserWindow, box) => dialog.showMessageBox(win, box), () => mainWindow)),
})
// The natural voice (package TALK): a utilityProcess that speaks answers with a neural voice, started when the world
// opens with "Speak answers" on, ended when it closes. Not started here: the window asks (voice:warm).
const voiceClient = createVoiceClient({
  spawn: () => createVoiceTransport(),
  files: () => resolveVoiceFiles(
    { resourcesPath: app.isPackaged ? process.resourcesPath : undefined, cwd: app.getAppPath() },
    (p) => fsPromises.access(p).then(() => true, () => false),
  ),
  emit: (e) => { mainWindow?.webContents.send('voice:event', e) },
  threads: () => voiceThreads(availableParallelism()),
  startTimeoutMs: 120_000,
  idleMs: VOICE_IDLE_MS,
})
registerVoiceIpc(ipcMain, voiceClient)
// The on-device answerer (package BRAIN): a utilityProcess running a small language model that phrases answers the map
// already holds. Started by the first question asked with "Answer on this computer" on, ended after two idle minutes or
// when the world closes; never at launch. Anything it cannot answer goes to the person's own agent, as before.
const brainClient = createBrainClient({
  spawn: () => createBrainTransport(),
  files: () => resolveBrainFiles(
    { resourcesPath: app.isPackaged ? process.resourcesPath : undefined, cwd: app.getAppPath() },
    (p) => fsPromises.access(p).then(() => true, () => false),
  ),
  threads: () => brainThreads(availableParallelism()),
  contextSize: BRAIN_CONTEXT,
  startTimeoutMs: BRAIN_START_TIMEOUT_MS,
  answerTimeoutMs: BRAIN_ANSWER_TIMEOUT_MS,
  readyWaitMs: 15_000,
  idleMs: BRAIN_IDLE_MS,
  maxStartFailures: BRAIN_MAX_START_FAILURES,
})
const brainCounters = emptyCounters()
registerBrainIpc(ipcMain, { client: brainClient, enabled: () => worldSettings.get().worldAnswerLocal, counters: () => brainCounters })
const agentAsker = createAskRunner({
  exec: runHeadless,
  execDeps: { deliver: (...a) => deliverSecondOpinion(...a) },
  agent: () => worldSettings.get().worldAgent,
  runEnv: worldRunEnv,
  primer: (cwd, signal) => askPrimer(cwd, signal),
  cloud: (root) => worldCloud.snapshotOf(root),
  client: worldClient,
})
const localAsker = createLocalAsker({
  inner: agentAsker,
  client: worldClient,
  enabled: () => worldSettings.get().worldAnswerLocal,
  brain: brainClient,
  smart: createSmartScorer((texts, opts) => embedBatch(texts, { ...opts, workerOnly: true })),
  counters: brainCounters,
  summarize: summarizeAsk,
  citedLabels,
})
registerWorldIpc(ipcMain, worldClient, () => mainWindow, withHandControlGate(worldSettings, setGestureCamera), {
  ...localAsker,
  warm: (root) => { void askPrimerWarm(root); localAsker.warm(root) },
  // WPA fix M2: a root whose key WPA changed (a Git Bash or WSL spelling) brings the annotations made under its older key along.
  // WP5: on Linux the key now keeps the folder's case, so the saved world and its recent-list line follow too (copied, never moved).
  // WP5 fix I1: the lowercased key from before WP5 only while no other folder has that spelling, and only from a recent-list line
  // of this very folder. The keys it adopted from go back with the world, so its saved views follow too (fix I5).
  prepare: async (root) => {
    const key = graphKeyForRoot(root)
    const adopted = await adoptWorldAliases(key, (await liveProjectKeyAliases(root)).slice(1), {
      store: createWorldStore(worldUserData),
      hasWorld: (k) => fsPromises.access(join(worldUserData, 'world', worldFileName(k))).then(() => true, () => false),
      registry: worldSources,
      keyOf: keyForSource,
      lowered: new Set(loweredAliasKeys(root)),
      annotationsDir: worldUserData, // HOLD-B #17: a lowered key still to adopt is kept until its notes are copied
    })
    await adoptAnnotationAliases(worldUserData, key, adopted.aliases)
    return adopted.aliases
  },
}, worldDesigner, {
  registry: worldSources,
  designs: worldDesignStore,
  // The Lumopolis home's folder dialog. In a test run (NODE_ENV=test) TERMPOLIS_TEST_WORLD_PICK_FILE can
  // answer it instead (testHooks.ts); anywhere else that env var does nothing.
  pickFolder: async () => {
    const testPick = await testPickedFolder(process.env, (f) => fsPromises.readFile(f, 'utf8'))
    if (testPick !== undefined) return testPick
    const win = mainWindow
    const result = win
      ? await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], title: 'Choose a folder for Lumopolis' })
      : await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'], title: 'Choose a folder for Lumopolis' })
    return result.canceled || !result.filePaths[0] ? null : result.filePaths[0]
  },
  isEmpty: (root) => isFolderEmpty(root),
  // S4: a host on this computer or a private network (as written or as resolved) needs the person's yes in main's own
  // dialog before git runs there with this computer's login (cloneHostGuard.ts).
  clone: guardSource(cloneHosts, 'clone', (...a: Parameters<typeof worldClient.clone>) => worldClient.clone(...a)),
  updateSource: guardSource(cloneHosts, 'update', (...a: Parameters<typeof worldClient.updateSource>) => worldClient.updateSource(...a)),
  cancelClone: (url, ref) => worldClient.cancelClone(url, ref),
  watch: (root) => watchRepoForGraphAndWorld(root),
  unwatch: (root) => void stopRepoWatch(root),
  homeDir: homedir(),
  userDataDir: worldUserData,
  // Privacy audit B3: removing a world deletes its map, notes and clone or design, only inside userData/world.
  forget: async (key, source, remaining) => { await worldCloud.forget(key); await forgetWorldData(worldUserData, key, source, remaining) },
})
// Hand control's camera (handControl.ts): on only from the Termpolis page, with Settings ▸ Lumopolis ▸ Hand control on
// (and, on macOS, the system's camera permission); it goes off when the setting does, and when the page leaves.
registerHandControlIpc(ipcMain, {
  setting: () => worldSettings.get().handControl,
  isAppContents: (sender) => sender != null && sender === mainWindow?.webContents,
  setCamera: setGestureCamera,
  askOs: () => (process.platform === 'darwin' ? systemPreferences.askForMediaAccess('camera') : Promise.resolve(true)),
})
// Lumopolis export (world/exportIpc.ts): the renderer names a world; main loads it without a background refresh,
// asks where to save (Documents by default; in a test run TERMPOLIS_TEST_WORLD_SAVE_FILE can answer instead) and
// writes one offline page or the documentation. Show in folder and Open take only a file exported here.
// The cloud layer: the person's own Azure and AWS CLIs, listed read-only commands, only when asked and only while that cloud is on.
const cloudRunDeps = (find: (...a: Parameters<typeof findAz>) => Promise<CloudProgram | null>): CloudRunDeps => ({
  find: () => find({ ...process.env, PATH: getExtendedPath() }, process.platform, assertRunnableFile, process.cwd()),
  exec: execCaptureOffThread,
  cwd: () => app.getPath('userData'),
})
const worldCloud = registerWorldCloudIpc(ipcMain, {
  clouds: { azure: azureCloud(createAzRunner(cloudRunDeps(findAz))), aws: awsCloud(createAwsRunner(cloudRunDeps(findAws))) },
  settings: worldSettings,
  keyOf: graphKeyForRoot,
  now: () => Date.now(),
})
registerWorldExportIpc(ipcMain, {
  getWorld: (root) => worldClient.get(root, { refresh: false }),
  loadDesign: (key) => worldDesignStore.load(key),
  entries: () => worldSources.list(),
  saveDialog: async (defaultPath) => {
    const opts = { defaultPath, filters: [{ name: 'Web page', extensions: ['html'] }] }
    const win = mainWindow
    const result = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    return result.canceled || !result.filePath ? null : result.filePath
  },
  testSave: () => testSavePath(process.env, (f) => fsPromises.readFile(f, 'utf8')),
  documentsDir: () => app.getPath('documents'),
  homeDir: homedir(),
  userDataDir: worldUserData,
  assets: () => resolveExportAssets({ resourcesPath: process.resourcesPath, appPath: app.getAppPath() }),
  pageAi: () => resolvePageAiAssets({ resourcesPath: process.resourcesPath, appPath: app.getAppPath() }),
  embed: (texts) => embedBatch(texts, { workerOnly: true }),
  fs: fsPromises,
  send: (channel, payload) => {
    const win = mainWindow
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
  },
  showItemInFolder: (path) => shell.showItemInFolder(path),
  openPath: (path) => shell.openPath(path),
})
// The `lumopolis` shell command: a terminal's own output asks to open the Lumopolis pane on a folder. Checked
// (an open terminal, this run's nonce, a folder that exists) and stat'ed, never run (world/lumopolisOpen.ts).
registerLumopolisIpc(ipcMain, {
  nonce: lumopolisNonce(),
  hasTerminal: (id) => hasTerminal(id),
  isDirectory: (p) => fsPromises.stat(p).then((s) => s.isDirectory(), () => false),
  platform: process.platform,
  homedir: homedir(),
  // world:terminal-typable (#29): how each terminal's shell has lumopolis, and whether a zsh one printed its ready mark.
  typing: { way: (id) => terminalLumopolis(id), ready: (id) => lumopolisReady(terminalOutputBuffers, id) },
})
/** An agent's working directory → the project root Lumopolis keys its world by: the git root of the
 *  folder, or the folder itself outside a repository. The same rule the Lumopolis pane applies
 *  (WorldView.tsx, through git:find-root), so an agent and the pane name the same world. */
const worldRootFor = async (cwd?: string): Promise<string | null> => {
  if (typeof cwd !== 'string' || cwd.trim() === '') return null
  // A failure is kept too: outside a repository every primer and every world_read would spawn git again.
  // Not a repository: the folder is the project.
  return (await gitRoot(cwd, { cacheFailures: true }).catch(() => null)) ?? cwd
}
/** The memory primer's "this project has a Lumopolis map" check: a file-existence probe, never a
 *  world load and never the world process. */
const worldPrimerProbe = async (projectPath: string): Promise<boolean> => {
  const root = await worldRootFor(projectPath)
  return root !== null && (await worldClient.hasWorld(root))
}
// Lumopolis behind the MCP gateway (gateway_call, server "lumopolis"): a trusted built-in provider,
// never prompted, but under every deny in the user's policy (privacy audit B5). Registered here so the gateway runtime never imports world
// code. A read with no host running starts it, as the pane's first request does. world_propose writes
// only Lumopolis data under userData (a design world and its registry entries).
const worldGatewayTransport = createWorldGatewayTransport(worldClient, worldRootFor, undefined, {
  designer: worldDesigner,
  registry: worldSources,
  readDesign: (key, q) => worldClient.readDesign(key, q),
})
setBuiltinTransports(() => [worldGatewayTransport])
// v1.23 C5 — issue->location prediction (on-demand for the UI; agents get the code_locate MCP tool).
ipcMain.handle('code-graph:locate', async (_, opts: { issue: string; projectKey?: string; limit?: number }) => { try { return ok(await locateIssueSites(opts?.issue || '', opts?.projectKey, opts?.limit)) } catch (e: any) { return err(e.message) } })
// v1.23 C6 — DEEP recall over the archive tier (cold/consolidated memories beyond the hot window).
ipcMain.handle('memory:deep-search', async (_, opts: { query: string; limit?: number }) => { try { return ok(await searchArchive(opts?.query || '', opts?.limit ?? 20)) } catch (e: any) { return err(e.message) } })

// ---- Safe Import ----------------------------------------------------------------
// Bring in a third-party skill / plugin / command / subagent / MCP server, PROVE it is
// safe and LOCAL-ONLY, then wire it into the agents.
//
// WHY: skill and MCP marketplaces are a live supply-chain vector — a skill is just files
// an agent will happily execute. The artifact is staged in memory and statically scanned
// BEFORE a single byte lands in ~/.claude. Nothing installs until the user approves the
// report, and a RED artifact (it can exfiltrate data or execute code) can NEVER install.
interface PendingImport {
  name: string
  kind: ArtifactKind
  hash: string
  files: ArtifactFile[]
  level: ImportRiskLevel
  targets: AgentTarget[]
}
let pendingImport: PendingImport | null = null
let importTrustReady = false

function ensureImportTrust(): void {
  if (importTrustReady) return
  initImportTrust(app.getPath('userData'))
  importTrustReady = true
}

function emitImportProgress(pct: number, stage: string): void {
  try { mainWindow?.webContents.send('safeImport:progress', { pct, stage }) } catch { /* window gone */ }
}

const MAX_IMPORT_FILE_BYTES = 2 * 1024 * 1024

/** Read a .zip or a directory into a flat, text-only file list (the quarantine copy). */
function readArtifactFiles(src: string): ArtifactFile[] {
  const out: ArtifactFile[] = []
  if (ipStat(src).isDirectory()) {
    const walk = (dir: string, rel: string): void => {
      for (const e of ipReaddir(dir, { withFileTypes: true })) {
        if (e.name === '.git' || e.name === 'node_modules') continue
        const abs = ipJoin(dir, e.name)
        const r = rel ? `${rel}/${e.name}` : e.name
        if (e.isDirectory()) walk(abs, r)
        else if (ipStat(abs).size <= MAX_IMPORT_FILE_BYTES) out.push({ path: r, content: ipRead(abs, 'utf8') })
      }
    }
    walk(src, '')
  } else {
    for (const e of readZip(ipRead(src))) {
      if (e.data.length <= MAX_IMPORT_FILE_BYTES) out.push({ path: e.name, content: e.data.toString('utf8') })
    }
  }
  return out
}

ipcMain.handle('safeImport:scan', async () => {
  try {
    ensureImportTrust()
    const picked = await dialog.showOpenDialog(mainWindow!, {
      title: 'Import a Skill or Plugin',
      properties: ['openFile', 'openDirectory'],
      filters: [{ name: 'Skill / Plugin', extensions: ['zip'] }],
    })
    if (picked.canceled || !picked.filePaths[0]) return ok({ canceled: true })

    emitImportProgress(5, 'Reading artifact')
    const files = readArtifactFiles(picked.filePaths[0])
    if (files.length === 0) return err('Nothing to import — the artifact is empty')

    emitImportProgress(15, 'Classifying')
    const cls = classifyArtifact(files)
    if (!cls) return err('Unrecognised artifact — expected a skill (SKILL.md), plugin, slash-command, subagent, or MCP server')

    // Scan file-by-file so the progress bar reflects REAL work, yielding to the event
    // loop between files so the renderer actually paints each step.
    const findings: ImportFinding[] = []
    for (let i = 0; i < files.length; i++) {
      findings.push(...scanImportArtifact([files[i]]).findings)
      emitImportProgress(15 + Math.round(((i + 1) / files.length) * 70), `Scanning ${files[i].path}`)
      await new Promise((r) => setImmediate(r))
    }

    emitImportProgress(90, 'Assessing risk')
    const reds = findings.filter((f) => f.severity === 'red').length
    const yellows = findings.length - reds
    const level: ImportRiskLevel = reds > 0 ? 'red' : yellows > 0 ? 'yellow' : 'green'
    const summary = findings.length === 0 ? 'no dangerous constructs found' : `${reds} red, ${yellows} yellow`
    const hash = artifactHash(files)
    pendingImport = { name: cls.name, kind: cls.kind, hash, files, level, targets: supportedTargets(cls.kind) }

    aiSecurityAppend({
      agent: 'import',
      event: level === 'red' ? 'import_blocked' : 'import_scan',
      hitCount: findings.length,
      notes: `${cls.kind} "${cls.name}" — ${summary}`,
    }).catch(() => {})

    emitImportProgress(100, 'Done')
    return ok({
      canceled: false,
      name: cls.name, kind: cls.kind, hash, level, findings,
      filesScanned: files.length, summary,
      targets: pendingImport.targets,
      alreadyApproved: isApproved(hash),
    })
  } catch (e: any) { return err(e.message) }
})

ipcMain.handle('safeImport:approve-install', async (_, { targets }: { targets: string[] }) => {
  try {
    ensureImportTrust()
    const staged = pendingImport
    if (!staged) return err('Nothing staged to import — scan an artifact first')
    // The hard invariant: a red artifact is never installable, no matter what the UI sends.
    if (staged.level === 'red') {
      return err('Refusing to install: this artifact can exfiltrate data or execute code on your machine.')
    }
    const chosen = (targets || []).filter((t): t is AgentTarget => staged.targets.includes(t as AgentTarget))
    if (chosen.length === 0) return err('Pick at least one agent to wire it into')

    approveArtifact({
      id: staged.name, name: staged.name, kind: staged.kind,
      hash: staged.hash, riskLevel: staged.level, targets: chosen,
    })
    const installed = installArtifact(
      { name: staged.name, kind: staged.kind, files: staged.files },
      chosen, defaultInstallerDeps(),
    )
    aiSecurityAppend({ agent: 'import', event: 'import_scan', notes: `installed "${staged.name}" -> ${chosen.join(', ')}` }).catch(() => {})
    pendingImport = null
    return ok({ installed })
  } catch (e: any) { return err(e.message) }
})

ipcMain.handle('safeImport:list', () => {
  try { ensureImportTrust(); return ok(listImported()) } catch (e: any) { return err(e.message) }
})
ipcMain.handle('safeImport:revoke', (_, { id }: { id: string }) => {
  try { ensureImportTrust(); return ok(revokeArtifact(id)) } catch (e: any) { return err(e.message) }
})

// Brain export / import (portable .zip) — integrity-gated (zipArchive CRC + manifest SHA-256).
ipcMain.handle('brain:export', async () => {
  try {
    const result = await dialog.showSaveDialog(mainWindow!, {
      title: 'Export Memory',
      defaultPath: `termpolis-brain-${new Date().toISOString().slice(0, 10)}.zip`,
      filters: [{ name: 'Zip Archive', extensions: ['zip'] }],
    })
    if (result.canceled || !result.filePath) return ok({ canceled: true })
    const ud = app.getPath('userData')
    const zip = await buildBrainArchive(ud, app.getVersion(), Date.now(), realBrainFs())
    writeFileSync(result.filePath, zip)
    return ok({ canceled: false, path: result.filePath, bytes: zip.length })
  } catch (e: any) { return err(e.message) }
})
ipcMain.handle('brain:import', async () => {
  try {
    const result = await dialog.showOpenDialog(mainWindow!, {
      title: 'Import Memory',
      properties: ['openFile'],
      filters: [{ name: 'Zip Archive', extensions: ['zip'] }],
    })
    if (result.canceled || !result.filePaths?.[0]) return ok({ canceled: true })
    const buf = readFileSync(result.filePaths[0])
    const ud = app.getPath('userData')
    await flushCodeGraphSaves() // the reload below reads the graphs from disk
    const res = await mergeBrainArchive(ud, buf, realBrainFs())
    if (!res.ok) return err(res.error || 'Import failed')
    dropAskPrimers()
    // Reload stores whose files a fresh-machine import may have restored, so they take effect now.
    try { initCompetence(ud) } catch { /* best effort */ }
    try { initIdentity(ud) } catch { /* best effort */ }
    try { initMetrics(ud) } catch { /* best effort */ }
    try { initCodeGraph(ud, { rebuild: rebuildInBackground }) } catch { /* best effort */ }
    return ok({ canceled: false, memoriesImported: res.memoriesImported, edgesImported: res.edgesImported, restored: res.restored })
  } catch (e: any) { return err(e.message) }
})

// Freshness lane for every primer: a newest-first listing, scoped to the same repo the
// digest is about. Relevance ranking answers "most similar to the query"; a session-start
// digest also has to answer "where did we leave off", and only a time-ordered read can.
// Measured before this existed: a live primer for the termpolis repo returned hits aged
// 12 days to 1 month and nothing from that same day, while the store held that day's work.
// 1.55.0: the listing leaves out what a search would (superseded, suppressed, retracted) — see primerLane.ts.
const primerRecent: PrimerRecent = createPrimerRecent({ list: (o) => memoryList(o), correct: (rows) => applyEntryCorrections(rows) })

/** `memorySearch` with the in-flow correction overlay already applied.
 *
 *  A correction binds to the MEMORY, not to the one tool the user noticed the bad fact in,
 *  so every path that reaches agents goes through this rather than the raw search — every
 *  primer (the Memory panel's preview, the launch check, a headless run's, the MCP one) and
 *  `memory_anticipate` included. Through v1.46 only `memory_search` applied the overlay, so a
 *  retracted fact still reached agents through the other five tools; through v1.54 three of
 *  the four primers still searched raw.
 *
 *  The overlay drops what was retracted and every lesson the substance gate holds back AFTER the store has cut the read to
 *  its limit, best rows first, so a read whose best rows were of that kind came back short, or empty, with rows an agent may
 *  have sitting just behind them. It asks again, deeper, while that is so (doorFill.ts), as the four doors do. */
const correctedSearch: typeof memorySearch = (opts) =>
  fillVisible(opts.limit, (limit) => memorySearch({ ...opts, limit }), (rows) => applyCorrections(rows), SEARCH_READ)

// Pre-context primer: pull the most relevant memories for a query (e.g. the
// user's first ask or the active project) so it can be injected as an agent's
// first input — the agent starts already knowing the context instead of the
// user re-explaining it. Returns a shell-paste-safe string, or null.
ipcMain.handle('memory:build-primer', async (_, opts: { query: string; limit?: number; cwd?: string }) => {
  try {
    // Current-directory precedence: context for the cwd's project leads the
    // primer; unrelated global hits are labeled "may NOT apply".
    const project = opts?.cwd ? normalizeProjectSlug(opts.cwd) : ''
    const primer = await buildContextPrimer(correctedSearch, { query: opts?.query ?? '', limit: opts?.limit ?? getPrimerLimit(), project: project || undefined, projectPath: opts?.cwd || undefined, recent: primerRecent, hasWorld: worldPrimerProbe })
    // Economics SLI: a built primer that gets returned is context injected on the
    // agent's behalf — record the (estimated) tokens so "tokens injected" is real.
    try { if (primer) recordMetric({ t: 'inject', ts: Date.now(), tokens: Math.ceil(primer.length / 4) }) } catch { /* best effort */ }
    return ok(primer)
  } catch (e: any) { return err(e.message) }
})

// Primer size (memories injected per primer) — user-tunable in the Memory panel.
// Lives in main because the MCP memory_primer handler reads it server-side too.
ipcMain.handle('memory:get-primer-limit', async () => {
  try { return ok(getPrimerLimit()) } catch (e: any) { return err(e.message) }
})
ipcMain.handle('memory:set-primer-limit', async (_, opts: { value: number }) => {
  try { return ok(setPrimerLimit(opts?.value)) } catch (e: any) { return err(e.message) }
})

// "Learn from conversations": the pause switch for conversation ingest and the indexer passes (default ON).
// OFF stops them at their next timer, file or slice; nothing is deleted and memory search keeps working.
ipcMain.handle('memory:get-learn-conversations', async () => {
  try { return ok(getLearnFromConversations()) } catch (e: any) { return err(e.message) }
})
ipcMain.handle('memory:set-learn-conversations', async (_, opts: { value: boolean }) => {
  try {
    const settings = setLearnFromConversations(opts?.value)
    // Back ON: do not wait for the next 30-minute tick to catch up on what was missed.
    if (settings.learnFromConversations) nudgeIndexer()
    return ok(settings)
  } catch (e: any) { return err(e.message) }
})

// "Smarter lessons": Claude Haiku writes the lesson after a substantial session (default OFF; spends the user's quota).
ipcMain.handle('memory:get-distill-haiku', async () => {
  try { return ok(getDistillWithHaiku()) } catch (e: any) { return err(e.message) }
})
ipcMain.handle('memory:set-distill-haiku', async (_, opts: { value: boolean }) => {
  try { return ok(setDistillWithHaiku(opts?.value)) } catch (e: any) { return err(e.message) }
})

// "Re-read search results": a local cross-encoder reorders each search's top hits (default ON; nothing leaves the machine).
// Saved first, then applied where the store runs, so a host that is down still comes back with the choice.
ipcMain.handle('memory:get-rerank-search', async () => {
  try { return ok(getRerankSearch()) } catch (e: any) { return err(e.message) }
})
ipcMain.handle('memory:set-rerank-search', async (_, opts: { value: boolean }) => {
  try {
    const settings = setRerankSearch(opts?.value)
    // Saved first. A memory host that is down cannot apply it now, but its next start reads the saved
    // value, so report what was saved: an error here made the Settings switch flip back to a stale state.
    try { await applyRerankSearch(settings.rerankSearch) } catch { /* applied at the host's next start */ }
    return ok(settings)
  } catch (e: any) { return err(e.message) }
})

// Claude Code's saved notes in memory (claudeNotesIngest.ts): the two switches, what was imported, and the undo.
registerClaudeNotesIpc(ipcMain, {
  index: { get: getIndexClaudeNotes, set: setIndexClaudeNotes },
  share: { get: getShareNotesAcrossProjects, set: setShareNotesAcrossProjects },
  connected: () => isAgentIntegrationGrantedAsync(agentIntegrationPaths()),
  locked: () => memoryIsLocked(),
  status: () => notesStatus(fileManifest(app.getPath('userData'))),
  remove: () => removeImportedNotes(claudeNotesDeps()),
  // Turning the notes on starts a pass now, not at the next 30-minute tick; a locked memory just waits.
  passSoon: () => { void memoryIsLocked().then((locked) => (locked ? undefined : runClaudeNotesIngest(claudeNotesDeps()))).then(() => warmNotesProjects(), () => warmNotesProjects()) },
})

// The record of what memory did (memoryAudit.ts): how big it is, and clearing it. Settings > Memory & Learning > Activity record.
registerMemoryAuditIpc(ipcMain, { dir: () => app.getPath('userData') })

// Vector quantization — the RAM/exactness dial for the packed vector store.
//
// Exposed so the Memory panel can be a DECISION AID rather than a mystery switch: it can show what
// the vectors actually cost and what the other mode would cost, and so it can say "don't turn this
// on" — which, at any ordinary corpus size, is the true answer. Off by default; losslessly
// reversible (disk always keeps exact floats), so it can be tried and reverted.
//
// What v1.25.16 deleted was NOT this read. `vectorRamStats()` is O(1) — it multiplies the store's
// row count by its dimension. What it deleted was the live PROCESS-HEALTH read (RSS, heap, GC
// pauses, event-loop percentiles) that used to ride along with it on a 2 s poll, off the same
// thread that echoes the user's keystrokes. So: no health here, and nothing on a timer. The panel
// reads this when the tab is opened and when Refresh is pressed, exactly like `memory:metrics`.
// See tests/electron/noMainThreadInstruments.test.ts.
// v1.26.1 — is the brain actually in its own process, or did it silently fall back to the main
// thread? The fallback is DESIGNED to be invisible (the app keeps working), which means a user
// could run for months paying the full main-thread cost with no way to know. Surface it.
ipcMain.handle('memory:host-status', async () => {
  try { return ok({ mode: memoryHostMode(), pid: memoryHostPid() ?? null, ...memoryUnavailableInfo() }) } catch (e: any) { return err(e.message) }
})
ipcMain.handle('memory:get-vector-ram', async () => {
  // await before the spread: spreading a Promise yields {} — the panel would show a store with no
  // vectors at all and invite the user to "fix" it.
  try { return ok({ ...(await vectorRamStats()), persisted: getVectorQuantize() }) } catch (e: any) { return err(e.message) }
})
ipcMain.handle('memory:set-vector-quantize', async (_, opts: { value: boolean }) => {
  try {
    const on = opts?.value === true
    setVectorQuantize(on)                          // persist the choice...
    const stats = await setVectorQuantization(on)  // ...and rebuild the packed store in the new mode
    return ok({ ...stats, persisted: on })
  } catch (e: any) { return err(e.message) }
})

// The freeze history (`memory:get-stalls`) is GONE and stays gone — see
// tests/electron/noMainThreadInstruments.test.ts. Its detector named each freeze by harvesting a V8
// CPU profile on the main thread, a call that blocks for ~1 s at a 1.1 GB heap, from the very
// watchdog that reacted to blocking: 1,139 freezes / 890 s in one 21-minute session, every one of
// them its own doing. Diagnostics paid for out of the user's typing latency are not worth having.

// Claude launch primer: when relevant memory exists, write the memory-recall
// instruction to a temp file so Claude Code can be launched with
// `--append-system-prompt-file <path>` — seeding the session invisibly (nothing
// typed into the terminal) while keeping MCP tool access. Returns the file path,
// or null when there is no relevant memory to seed. The instruction routes the
// agent to memory_primer/memory_search; the digest itself loads via the tool, not
// inline, so it never bloats the system prompt.
// AUTORELAY (1.63.6): the automatic fresh session (relayMain.ts). Its files sit under userData, looked up when used;
// the note is read by its id; a launch is ready only on a connected account whose profile has the memory hook.
let forkSettingsWritten: Promise<void> | null = null
const relayMain = createRelayMain({
  get dir() { return relayPaths(app.getPath('userData')).dir },
  get logFile() { return relayPaths(app.getPath('userData')).logFile },
  noteById: (id) => memoryNoteById(id),
  ready: (accountId) => {
    const paths = agentIntegrationPaths()
    return profileReady(resolveLaunchTarget(paths, accountId, 'claude'), paths.claudeDir, (f) => fsPromises.readFile(f, 'utf8'), hasPrimerHook)
  },
  send: (channel, payload) => { mainWindow?.webContents.send(channel, payload) },
  // 1.64.1: the handoff note is written by a hidden fork of the pane's session (relayWrite.ts), through the same
  // deliver as Second Opinion: the prompt never goes on a command line, and the run ends at its deadline and at quit.
  fork: async ({ sessionId, transcript, cwd, model, prompt, signal }) => {
    const dir = relayPaths(app.getPath('userData')).dir
    await fsPromises.mkdir(dir, { recursive: true })
    const settings = join(dir, 'fork-settings.json')
    // Written once per run, atomically: two panes forking together never read a half-written file.
    forkSettingsWritten ??= (async () => {
      const tmp = `${settings}.tmp-${process.pid}`
      await fsPromises.writeFile(tmp, FORK_SETTINGS, 'utf8')
      await fsPromises.rename(tmp, settings)
    })().catch((e) => { forkSettingsWritten = null; throw e })
    await forkSettingsWritten
    const r = await deliverWithDeadline(deliverSecondOpinion, 'claude', forkArgs(sessionId, model, settings), prompt, FORK_TIMEOUT_MS, undefined,
      { cwd, signal, env: forkEnv(transcript, homedir()) })
    if (r.code !== 0 && !r.stdout.trim()) throw new Error(`claude exited ${r.code}: ${(r.stderr ?? '').trim().slice(-200)}`)
    // 1.64.2 drift check: the fork must save nothing. A Claude Code release that ignores --no-session-persistence would
    // leave the fork's transcript beside the session's, so it would show in /resume: logged, so the drift is seen.
    const drift = await forkDriftWarning(r.stdout, sessionId, transcript, (f) => fsPromises.access(f).then(() => true, () => false))
    if (drift) console.warn(drift)
    return r.stdout
  },
  writeNote: async (content, project) => {
    const e = await memoryWrite({ agentId: 'termpolis-relay', kind: 'note', content, tags: ['handoff', 'relay'], project })
    return e.id
  },
  // RELAYFIX (1.65.2): a handoff note the relay wrote and dropped is deleted, with keepContentHash (as the memory tour
  // does): a plain delete tombstones the text, and the same handoff written again later would be refused as deleted.
  deleteNote: (id) => memoryDelete(id, { keepContentHash: true }),
})
relayMain.register(ipcMain)
// The context trigger: every few seconds, each Claude pane's own transcript (async reads only).
relayMain.watchContext()

ipcMain.handle('memory:prepare-primer-file', async (_, opts: { query: string; cwd?: string; accountId?: string }) => {
  try {
    // The primer points the session at the project's saved memory, so an account the user didn't
    // connect (a work account) gets none of it (R17), the same gate Codex's launch has.
    const launch = resolveLaunchTarget(agentIntegrationPaths(), opts?.accountId, 'claude')
    if (!launch.connected) return ok({ file: null, count: 0 })
    const project = opts?.cwd ? normalizeProjectSlug(opts.cwd) : ''
    const digest = await buildContextPrimer(correctedSearch, { query: opts?.query ?? '', limit: getPrimerLimit(), project: project || undefined, projectPath: opts?.cwd || undefined, recent: primerRecent, hasWorld: worldPrimerProbe })
    if (!digest) return ok({ file: null, count: 0 }) // no relevant memory → launch bare, skip seeding
    try { recordMetric({ t: 'inject', ts: Date.now(), tokens: Math.ceil(digest.length / 4) }) } catch { /* best effort */ }
    const dir = join(app.getPath('userData'), 'primers')
    try { mkdirSync(dir, { recursive: true }) } catch { /* already exists */ }
    // Sweep stale primer files so the dir can't grow unbounded — Claude reads the
    // file at startup, so it's disposable within seconds of launch.
    try {
      const now = Date.now()
      for (const f of readdirSync(dir)) {
        const p = join(dir, f)
        try { if (now - statSync(p).mtimeMs > 5 * 60_000) unlinkSync(p) } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
    // Build the injected system-prompt bytes via a pure, determinism-guarded helper
    // (see injectedInstruction.ts) — the digest itself is fetched via memory_primer,
    // never inlined, so these bytes stay byte-stable per (cwd, steering, mode) and the
    // prompt cache survives. Steering settings are best-effort (optional feature).
    let steering = false
    let steeringMode: SteeringMode | undefined
    try {
      const hs = getHeadroomSettings()
      steering = hs.steering
      // No cast: SteeringMode and the config Mode must stay the same union. The cast that used to
      // sit here hid the 'max' tier from steering entirely — it fell through to the BALANCED
      // directive, so picking the hardest compression silently bought the weakest output nudge.
      steeringMode = hs.mode
      // Adaptive strength, resolved HERE (launch) and frozen for the session — the directive is
      // part of the re-sent system prompt, so a mid-conversation change would bust the prompt
      // cache. Measured lifetime output volume decides; too little history leaves the mode alone.
      if (hs.adaptiveSteering) {
        const cum = summarizeProxySavings().cumulative
        steeringMode = adaptSteeringMode(steeringMode, cum.outputTokens, cum.requests)
      }
      // Randomized holdout. A small deterministic slice of sessions launches UNSTEERED so
      // the app can answer "does steering actually reduce output?" with a comparison rather
      // than an assumption. The existing steered-vs-unsteered split in the ledger is
      // confounded — a session is unsteered because the user turned steering off, which
      // correlates with everything else about how they work — so it can describe the two
      // populations but cannot attribute the difference to steering. This can. The bucket is
      // keyed by cwd so a project stays on one side for the life of the experiment.
      if (steering && armForSession(opts?.cwd || 'default') === 'holdout') steering = false
    } catch { /* steering optional */ }
    // With Termpolis's SessionStart hook in this profile, the digest arrives on its own at session start
    // and after a compaction, so the launch text stops asking for a primer every time (v1.55.0).
    let hookInstalled = false
    try {
      const settingsFile = join(launch.target?.dir ?? agentIntegrationPaths().claudeDir, 'settings.json')
      hookInstalled = hasPrimerHook(JSON.parse(await fsPromises.readFile(settingsFile, 'utf8')))
    } catch { /* no settings, or unreadable: keep asking for the primer */ }
    const instruction = buildInjectedInstruction({ cwd: opts?.cwd, steering, mode: steeringMode, sudoAskpass: sudoAskpassPath() !== null, hookInstalled })
    const file = join(dir, `primer-${uuidv4()}.txt`)
    writeFileSync(file, instruction, 'utf8')
    // Count the memories in the digest so the launch banner can show how much
    // recall was injected (observable recall — #1). Each gate-passed memory is
    // rendered as one "- [...]" line.
    const count = digest.split('\n').filter((l) => l.startsWith('- [')).length
    return ok({ file, count })
  } catch (e: any) { return err(e.message) }
})

// Codex parity. Codex has no `--append-system-prompt-file`, so the memory instruction Claude gets
// at launch reaches Codex as a one-session config override the renderer appends to the launch
// command (`-c "developer_instructions='…'"`): nothing is written into the user's repo. Earlier
// versions wrote `<cwd>/AGENTS.md`; prepareCodexLaunch takes that block back out. It also adds
// the memory tools' approvals Codex is missing, never changing one the user set, and returns no
// instruction when the user's config.toml sets developer_instructions itself or they haven't
// connected the agents. See agentIntegrationManager.ts.
ipcMain.handle('memory:prepare-codex-context', async (_, opts: { cwd?: string; accountId?: string }) => {
  try {
    if (!opts?.cwd) return err('cwd required')
    let steering = false
    let steeringMode: SteeringMode | undefined
    try {
      const hs = getHeadroomSettings()
      steering = hs.enabled && hs.steering
      steeringMode = hs.mode
      if (hs.adaptiveSteering) {
        const cum = summarizeProxySavings().cumulative
        steeringMode = adaptSteeringMode(steeringMode, cum.outputTokens, cum.requests)
      }
      // Same holdout as the Claude path — keyed by cwd so a project is on the same side of
      // the experiment whichever agent it launches, and the arms stay comparable.
      if (steering && armForSession(opts.cwd) === 'holdout') steering = false
    } catch { /* steering optional */ }
    // A launch on an account is prepared in that account's CODEX_HOME, and not at all in one the
    // user didn't connect (R9).
    const paths = agentIntegrationPaths()
    const account = resolveLaunchTarget(paths, opts.accountId, 'codex')
    return ok(prepareCodexLaunch(paths, opts.cwd, {
      steering: steering ? steeringDirective(steeringMode) : null,
      accountConnected: account.connected,
    }, account.target?.dir))
  } catch (e: any) { return err(e.message) }
})

// Solo-session learning: reflect on a solo agent terminal's transcript delta so the
// learning brain (self-competence, distilled lessons, cross-agent pooling) grows from
// individual Claude / Codex / Gemini sessions — not only completed swarm tasks. Called
// by the renderer's useSessionReflection hook on idle-settle and on terminal close.
// Guarded / best-effort: a read, distill, or write failure never disturbs the terminal.
ipcMain.handle('memory:reflect-session', timedIpc('memory:reflect-session', async (_, opts: { terminalId: string; cwd: string; agent: string }) => {
  try {
    if (!opts?.terminalId || !opts?.cwd || !opts?.agent) return ok({ fired: false, lessons: 0 })
    // "Learn from conversations" OFF (Settings, Memory): no transcript is listed, stat'ed or read, and nothing is learned.
    // The cursor stays where it is.
    if (!getLearnFromConversations()) return ok({ fired: false, lessons: 0 })
    // SHED (the event-loop governor): hold the reflection until the loop is calm (capped), never drop it: a reflection
    // asked at terminal close has no second chance. No wait at all while calm or with TERMPOLIS_NO_GOVERNOR=1.
    await whenNotShed()
    // LOCKED: every lesson write would be refused, yet the cursor would still advance past the turns —
    // and they would never be reflected. Leave the cursor where it is; the first pass after unlock does it.
    if (await memoryIsLocked()) return ok({ fired: false, lessons: 0 })
    // UNAVAILABLE (MEM2-1): the memory host is down and the in-process fallback refused, so every write throws and
    // getSyncStatus throws too (the LOCKED gate above lets it through). Same rule: read nothing, distil nothing,
    // leave the cursor. TERMPOLIS_INGEST_UNAVAILABLE_SKIP=off runs the pass anyway.
    if (skipPassWhileUnavailable()) return ok({ fired: false, lessons: 0 })
    const project = normalizeProjectSlug(opts.cwd)
    const cursorKey = sessionCursorKey(opts.cwd, opts.agent)
    // A lesson write the store refused as a whole (unavailable, or LOCKED since the gate) means nothing of this pass
    // was saved. groundEpisode swallows each failed write, so the pass is failed here instead: reflectSoloSession
    // then leaves the cursor, and the next pass reflects the same turns. Any other write failure stays best effort.
    let refused = false
    const res = await runSessionReflection(
      { terminalId: opts.terminalId, cwd: opts.cwd, agent: opts.agent, project },
      {
        readTranscript: (cwd, agent) => readSessionTranscript(cwd, agent),
        // Keyed on the TRANSCRIPT (cwd + agent), not on the terminal showing it: terminalId
        // is minted fresh every launch, so the old Map lost the position on every quit and
        // re-reflected transcripts it had already read end to end.
        getCursor: () => getSessionCursor(cursorKey),
        setCursor: (_id, c) => { setSessionCursor(cursorKey, c) },
        reflect: (episode) => {
          // Same sync-void `link` dep as reflectOnTask — collect, then mint after the reflector
          // returns, so the edges are on the graph before this resolves.
          const edges = collectEdges()
          return onSessionEpisode(episode, {
            distill: (ep) => distillEpisode(ep, distillerEnabled() && isHighValueEpisode(ep) ? { llm: headlessDistiller } : {}),
            write: async (input) => {
              try { return await bulkWrite(input) } catch (e: any) {
                if (isWriteRefusedMessage(e?.message)) refused = true
                throw e
              }
            },
            recordOutcome,
            now: Date.now(),
            link: edges.collect,
            ensureEntity: ensureEntityNode,
            resolveCode: (names, project) => resolveCodeRefs(names, graphKeyForRoot(project ?? '')),
          }).then(async (r) => {
            await edges.flush()
            if (refused) throw new LessonsNotSavedError()
            try { if (r.fired && r.lessons > 0) recordMetric({ t: 'reflect', ts: Date.now(), lessons: r.lessons, skipped: r.skipped }) } catch { /* best effort */ }
            return { fired: r.fired, lessons: r.lessons }
          })
        },
      },
    )
    return ok(res)
  } catch (e: any) {
    if (e instanceof LessonsNotSavedError) return ok({ fired: false, lessons: 0 })
    return err(e.message)
  }
}))

/** memory:reflect-session: a lesson write was refused as a whole, so the pass is failed and its cursor stays. */
class LessonsNotSavedError extends Error {
  constructor() { super('the store refused the lesson writes; the cursor stays') }
}

// Cross-machine sync: the brain lives in device-sharded JSONL. Pointing it at a
// folder the user already syncs (Syncthing/Dropbox/iCloud/git) makes the same
// memory follow them across machines — no Termpolis server, no new trust. Each
// device writes only its own shard, so a file-sync tool never hits a conflict.
ipcMain.handle('memory:sync-status', async () => {
  try { return ok(await getSyncStatus()) } catch (e: any) { return err(e.message) }
})

// Decision 5: v1 sync can LOCK or overwrite a brain (it copied the local log into the folder, cached
// the passphrase key over the device key, and snapshotted the union back over the local file on the
// way out). Turning it ON is refused here, in main, whatever the renderer sends — the panel no longer
// offers it, and this holds even against a devtools call. Turning it OFF stays allowed: it only ever
// reopens the local brain as it was left. The v2 flow replaces this.
const SYNC_TEMPORARILY_DISABLED = "SYNC_TEMPORARILY_DISABLED: memory sync between computers is not available — each computer keeps its own memory (use Import / Export to move it)."

ipcMain.handle('memory:set-sync-dir', async (_, opts: { dir: string | null }) => {
  try {
    if (opts?.dir) return err(SYNC_TEMPORARILY_DISABLED)
    const status = await setSyncDir(null)
    dropAskPrimers()
    return ok(status)
  } catch (e: any) { return err(e.message) }
})

// Was: a native folder picker that turned sync on in one step. Refused before any dialog opens.
ipcMain.handle('memory:choose-sync-dir', async () => err(SYNC_TEMPORARILY_DISABLED))

// At-rest encryption of the synced folder. Set/enter the passphrase (encrypts
// this device's shard + unlocks peers' encrypted shards); the key is derived
// locally and never leaves the machine, so the sync provider only sees
// ciphertext. Returns an error (e.g. wrong passphrase) without throwing.
ipcMain.handle('memory:set-sync-passphrase', async (_, opts: { passphrase: string }) => {
  try { const r = await setSyncPassphrase(opts?.passphrase ?? ''); dropAskPrimers(); return ok(r) } catch (e: any) { return err(e.message) }
})

ipcMain.handle('memory:disable-sync-encryption', async () => {
  try { const r = await disableSyncEncryption(); dropAskPrimers(); return ok(r) } catch (e: any) { return err(e.message) }
})

// WP-F: local at-rest encryption (no cross-machine sync required). Default-ON when the OS keychain is
// available; these let the user re-enable after an opt-out, or turn it off (decrypts + remembers).
ipcMain.handle('memory:enable-local-encryption', async () => {
  try { const r = await enableLocalEncryption(); dropAskPrimers(); return ok(r) } catch (e: any) { return err(e.message) }
})
ipcMain.handle('memory:disable-encryption', async () => {
  try { const r = await disableEncryption(); dropAskPrimers(); return ok(r) } catch (e: any) { return err(e.message) }
})

// Decision 1: the ONLY way past a LOCKED brain, and only ever on the user's click in the Memory panel.
// The old key file is retired (renamed aside, never deleted) and a new one minted; older memories stay
// on disk, readable again whenever the old key works — they are never rewritten.
ipcMain.handle('memory:start-new-key', async () => {
  try { const r = await startNewMemoryKey(); dropAskPrimers(); return ok(r) } catch (e: any) { return err(e.message) }
})

/**
 * Decision 2: is the brain LOCKED? The store refuses every write itself; this is for the BULK writers,
 * so they skip a pass instead of reading every transcript to attempt (and fail) every chunk — and so
 * nothing that records "done" (a session's reflection cursor, the lesson recheck marker) advances over
 * memories that were never saved. They are all picked up again on the first pass after it unlocks.
 * A store that can't even answer is not reported as locked: its own writes will fail loudly enough.
 */
async function memoryIsLocked(): Promise<boolean> {
  try { return (await getSyncStatus()).ownLocked === true } catch { return false }
}

ipcMain.handle('workspace:is-trusted', async (_, req: { cwd?: unknown }) => {
  try {
    // Checked in here, as in claude:trust-workspace: destructured in the parameter list, a null
    // payload threw before this try and rejected the call instead of answering it.
    const cwd = req?.cwd
    if (typeof cwd !== 'string' || !cwd) return err('cwd required')
    return ok(isWorkspaceTrusted(cwd))
  } catch (e: any) { return err(e.message) }
})

ipcMain.handle('workspace:trust', async (_, req: { cwd?: unknown }) => {
  try {
    // Checked in here for the reason workspace:is-trusted gives.
    const cwd = req?.cwd
    if (typeof cwd !== 'string' || !cwd) return err('cwd required')
    trustWorkspace(cwd)
    return ok()
  } catch (e: any) { return err(e.message) }
})

// The stdio adapter each agent runs to reach this app's MCP server, and the SessionStart hook
// that loads the memory primer into new Claude Code sessions. Both ship as extraResources.
function agentAdapterPath(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'mcp-adapter', 'stdio-adapter.cjs')
    : join(__dirname, '../../src/mcp-adapter/stdio-adapter.cjs')
}

function agentHookPath(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'mcp-adapter', 'memory-primer-hook.cjs')
    : join(__dirname, '../../src/mcp-adapter/memory-primer-hook.cjs')
}

// Resolved per call, not cached: CLAUDE_CONFIG_DIR / CODEX_HOME are read from the env the
// way the agents themselves read them.
function agentIntegrationPaths(): AgentIntegrationPaths {
  return resolveAgentIntegrationPaths(homedir(), app.getPath('userData'), process.env)
}

// A Linked machines job keeps Termpolis's MCP server, restricted to this machine's memory and
// code index (see headlessExec and the stdio adapter). claude is handed a config file holding
// only that server; codex keeps the one in its config.toml when it is Termpolis's own.
// The entry is worked out once: finding the node runner scans PATH with synchronous stats, and
// this runs on the main thread, per job.
let linkedJobServerEntry: ServerEntry | null = null
const linkedJobMcp = createLinkedJobMcp({
  serverEntry: () => {
    if (!linkedJobServerEntry) {
      const rt = agentIntegrationRuntime()
      linkedJobServerEntry = termpolisServerEntry(rt.node, rt.adapterPath)
    }
    return linkedJobServerEntry
  },
  codexHasTermpolis: () => codexHasTermpolisServer(agentIntegrationPaths()),
  tempDir: () => app.getPath('temp'),
})

function agentIntegrationRuntime(): AgentIntegrationRuntime {
  const hook = agentHookPath()
  const paths = agentIntegrationPaths()
  return {
    paths,
    // Every connected account's profile (Settings ▸ Accounts) gets what the default one gets.
    profiles: connectedProfileTargets(paths),
    adapterPath: agentAdapterPath(),
    // Forward slashes for the embedded hook command: node accepts them on every OS.
    hookScriptPath: existsSync(hook) ? hook.replace(/\\/g, '/') : null,
    // One interpreter decision for all three agents. A bare `node` is ENOENT whenever
    // Termpolis was started from a desktop launcher (a GUI PATH has no nvm) or on a machine
    // with no Node at all — the .deb ships Electron, not Node.
    node: resolveNodeRunner(),
  }
}

// The swarm conductor's `--mcp-config` file. It is Termpolis's own file under userData, passed
// explicitly on the conductor's command line, not an agent config, so it is written whatever
// the agent-integration consent.
function writeConductorMcpConfig(): void {
  try {
    writeFileSync(
      join(app.getPath('userData'), 'claude-mcp-config.json'),
      JSON.stringify(conductorMcpConfig(agentIntegrationRuntime()), null, 2),
      'utf-8',
    )
  } catch (e) {
    console.warn('Could not write the conductor MCP config (non-fatal):', (e as Error)?.message ?? e)
  }
}

// Pre-approve the folder in Claude Code's own config so its workspace-trust dialog
// never renders when Termpolis launches Claude there. Answering that dialog by typing keys
// is what used to kill launches — since Claude Code 2.1.x it opens focused on "No, exit".
// Only once the user connected the agents, and never for the home folder or a filesystem
// root: there Claude asks, as it would anywhere else. See agentIntegrationManager.ts.
ipcMain.handle('claude:trust-workspace', async (_, req: { cwd?: unknown; accountId?: unknown }) => {
  try {
    // Checked in here, not destructured in the parameter list: a null payload threw there, before
    // this try, and rejected the call instead of answering it.
    const cwd = req?.cwd
    if (typeof cwd !== 'string' || !cwd) return err('cwd required')
    const paths = agentIntegrationPaths()
    // Trusted in the profile the launch runs on, and never in one the user didn't connect (R9).
    const account = resolveLaunchTarget(paths, req?.accountId, 'claude')
    if (!account.connected) return ok({ changed: false, keys: [], skipped: 'account-not-connected' })
    if (!isFolderTrustAllowed(paths, cwd)) return ok(trustFolderForAgents(paths, cwd, undefined, account.target))
    // Claude keys a git repo by its ROOT, so seed that too when there is one — it is
    // the exact key Claude itself would write, and it covers launches from a subdir.
    const root = await safeGitAsync(['rev-parse', '--show-toplevel'], { cwd, timeout: 2000 })
      .then((s) => s.trim())
      .catch(() => '')
    return ok(trustFolderForAgents(paths, cwd, root || null, account.target))
  } catch (e: any) { return err(e.message) }
})

// Agent integration: consent, what Termpolis writes into Claude Code / Codex / Gemini CLI
// configs, and taking it all back out. Everything runs in agentIntegrationManager.ts.
ipcMain.handle(AGENT_INTEGRATION_IPC.status, async () => {
  try { return ok(getAgentIntegrationStatus(agentIntegrationPaths())) } catch (e: any) { return err(e.message) }
})

// Asked per Claude launch and per compaction (useAutoPrimer): the ledger's two answers, read on the thread pool.
ipcMain.handle(AGENT_INTEGRATION_IPC.memoryHook, async () => {
  try { return ok(await agentMemoryHookAsync(agentIntegrationPaths())) } catch (e: any) { return err(e.message) }
})

ipcMain.handle(AGENT_INTEGRATION_IPC.set, async (_, req: AgentIntegrationSetRequest) => {
  try {
    if (!req || typeof req.connect !== 'boolean') return err('connect must be true or false')
    const primerHook = typeof req.primerHook === 'boolean' ? req.primerHook : undefined
    const removeForeignPrimerHooks = req.removeForeignPrimerHooks === true ? true : undefined
    const promptHook = typeof req.promptHook === 'boolean' ? req.promptHook : undefined
    // LEANMODE (1.64.0): only a real true or false switches lean mode; anything else leaves the stored choice.
    const leanMode = typeof req.leanMode === 'boolean' ? req.leanMode : undefined
    const result = setAgentIntegration(agentIntegrationRuntime(), {
      connect: req.connect, primerHook,
      ...(promptHook !== undefined ? { promptHook } : {}),
      ...(leanMode !== undefined ? { leanMode } : {}),
      ...(removeForeignPrimerHooks ? { removeForeignPrimerHooks } : {}),
    })
    // The swarm conductor's config is Termpolis's own and is kept either way.
    writeConductorMcpConfig()
    return ok(result)
  } catch (e: any) { return err(e.message) }
})

// Asked by App.tsx's prompt poller before it answers a folder-trust prompt. The folder is the
// shell's LIVE directory where it can be probed (an agent relaunched after `cd ~` asks about
// home), else the renderer's shell-integration cwd. The git root is checked too, because
// Codex applies trust to the repository root, not the folder opened.
ipcMain.handle(AGENT_INTEGRATION_IPC.folderTrustAllowed, async (_, req: { terminalId?: unknown; fallbackCwd?: unknown }) => {
  try {
    const paths = agentIntegrationPaths()
    // Never in a terminal Termpolis put on an account the user didn't connect (R9): Claude would
    // write that trust itself, where no ledger records it and Disconnect never takes it back.
    if (!isTerminalAccountConnected(paths, req?.terminalId)) return ok(false)
    const live = typeof req?.terminalId === 'string' ? await getTerminalCwdAsync(req.terminalId) : null
    const cwd = live || req?.fallbackCwd
    if (typeof cwd !== 'string' || !cwd || !isFolderTrustAllowed(paths, cwd)) return ok(false)
    const root = await safeGitAsync(['rev-parse', '--show-toplevel'], { cwd, timeout: 2000 })
      .then((s) => s.trim()).catch(() => '')
    return ok(isFolderTrustAllowed(paths, cwd, root || null))
  } catch (e: any) { return err(e.message) }
})

ipcMain.handle(AGENT_INTEGRATION_IPC.removeCodexHomeTrust, async (_, req?: { accountId?: unknown }) => {
  try {
    const paths = agentIntegrationPaths()
    // An account's own CODEX_HOME; never the default one in place of a missing one.
    const home = codexHomeFor(paths, req?.accountId)
    if ('error' in home) return ok({ changed: false, error: home.error })
    return ok(removeCodexHomeTrust(paths, home.home))
  } catch (e: any) { return err(e.message) }
})

// Settings ▸ Accounts: more than one sign-in per agent. Everything runs in accountsIpc.ts.
registerAccountsIpc(ipcMain, {
  paths: agentIntegrationPaths,
  runtime: agentIntegrationRuntime,
  integrationConnected: () => isAgentIntegrationConnected(agentIntegrationPaths()),
  pickFolder: async (title) => {
    // An e2e run can't drive the OS dialog; the folder it names must be in its scratch home.
    if (process.env.TERMPOLIS_TEST_AGENT_HOME && process.env.TERMPOLIS_TEST_ACCOUNT_FOLDER) return process.env.TERMPOLIS_TEST_ACCOUNT_FOLDER
    // Every profile folder is a dot-folder, which the macOS and GTK dialogs hide by default.
    const r = await dialog.showOpenDialog(mainWindow!, { title, defaultPath: homedir(), properties: ['openDirectory', 'showHiddenFiles'] })
    return r.canceled || !r.filePaths[0] ? null : r.filePaths[0]
  },
  send: (channel, payload) => { mainWindow?.webContents.send(channel, payload) },
  // The sign-in sheet's Open again: a provider's sign-in page, checked in main (signInSession.ts).
  openExternal: (url) => { void shell.openExternal(url) },
  outputEnd: (terminalId) => readOutputFrom(terminalOutputBuffers, terminalId, 0).nextOffset,
  // A switch reads and types through these, beside the buffers (accountSwitch.ts).
  switchIO: {
    output: (terminalId) => {
      const raw = readOutputTail(terminalOutputBuffers, terminalId, 1000)
      return raw ? { raw, end: readOutputFrom(terminalOutputBuffers, terminalId, 0).nextOffset } : null
    },
    outputFrom: (terminalId, from) => readOutputFrom(terminalOutputBuffers, terminalId, from).output,
    end: (terminalId) => readOutputFrom(terminalOutputBuffers, terminalId, 0).nextOffset,
    size: (terminalId) => getTerminalSize(terminalId),
    // The screen kept for a terminal an agent runs in: the 32 KB window above loses its input box (F-R2-2).
    screen: (terminalId) => liveScreen(terminalOutputBuffers, terminalId),
    watch: (terminalId) => { watchScreen(terminalOutputBuffers, terminalId, getTerminalSize(terminalId)) },
    unwatch: (terminalId) => { unwatchScreen(terminalOutputBuffers, terminalId) },
    // Which shells have ever reported a prompt here, though the window has lost the reports (SW2-10).
    reported: (terminalId) => reportedFamilies(terminalOutputBuffers, terminalId),
    // David's wrapper restarted Claude Code here on another profile since this was last asked (SW3-3).
    restarted: (terminalId) => takeRestarted(terminalOutputBuffers, terminalId),
    // A switch's own keys: not recorded as a write to the shell's line (shellLine.ts), which they are typed only once it is proven empty.
    write: (terminalId, data) => writeToTerminal(terminalId, data, true),
    // The last write anything else made to it, and where the output stood then (shellLine.ts, 1.63.4).
    lastWrite: (terminalId) => lastForeignWrite(terminalId),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
    atShell: (terminalId) => isShellInForeground(terminalId),
    // The OS's full word on whether the agent is gone, asked at the moments that need it (a switch's
    // exit), never polled: the same read as the model switch's and write_to_terminal's submit's.
    shellAlone: (terminalId, fresh) => terminalShellAlone(terminalId, fresh),
    // The last of those answers, which the usage-limit look reads and never asks for (HOLD-C R1).
    aloneSince: (terminalId, since) => shellAloneSince(terminalId, since),
    // Who holds the terminal's input, asked fresh, and the state of its verified prompt marks: what the switch's gate authorizes each key
    // on (HOLD-C R5 H5-1W/U).
    inputHolder: (terminalId) => terminalInputHolder(terminalId),
    promptState: (terminalId) => terminalPromptState(terminalId),
    conpty: process.platform === 'win32',
    // Why the gate refused a key, in app.log, which the account-chooser e2e prints when a switch fails (HOLD-C R6 H6-5).
    log: (line) => { console.warn(line) },
    // cmd gets no key (HOLD-C R7 H7-3), and an agent key needs a pid proven to be the agent's (H7-5, agentProof.ts).
    shell: (terminalId) => terminalShellKind(terminalId),
    agentProof: (terminalId) => proofView(terminalId),
    noteLaunch: (terminalId, holder) => noteLaunch(terminalId, holder),
  },
  checkCwd: () => {
    const dir = join(app.getPath('userData'), 'account-checks')
    mkdirSync(dir, { recursive: true })
    return dir
  },
})

ipcMain.handle('workspace:revoke-trust', async (_, req: { cwd?: unknown }) => {
  try {
    // Checked in here for the reason workspace:is-trusted gives.
    const cwd = req?.cwd
    if (typeof cwd !== 'string' || !cwd) return err('cwd required')
    revokeWorkspaceTrust(cwd)
    return ok()
  } catch (e: any) { return err(e.message) }
})

ipcMain.handle('workspace:list-trusted', async () => {
  try { return ok(listTrustedWorkspaces()) } catch (e: any) { return err(e.message) }
})

// Swarm Review: run the project's test runner and capture stdout/stderr/exitCode.
// Locked down to an allowlist of known test runners (npm/yarn/pytest/cargo/…)
// with zero shell metacharacters, so a compromised renderer or MCP client
// can't turn this into arbitrary RCE. 10 minute cap.
ipcMain.handle('swarm:run-command', async (_, { cwd, command }: { cwd: string; command: string }) => {
  const parsed = parseSafeCommand(command)
  if ('error' in parsed) return err(parsed.error)
  // Workspace trust gate: repo-controlled scripts (e.g. npm test) run whatever
  // the package.json author put in the script, so an untrusted repo could
  // execute arbitrary code. Prompt once per folder; auto-trust on dialog pick.
  const trusted = await ensureWorkspaceTrust({
    cwd,
    reason: `Running "${command}"`,
    parentWindow: mainWindow,
  })
  if (!trusted) return err('Workspace not trusted — command cancelled')
  const result = await runSafeCommandAsync(parsed, { cwd, timeout: 10 * 60 * 1000, maxBuffer: 16 * 1024 * 1024 })
  // Ground truth, in BOTH directions: a passing suite raises competence for this
  // project, a failing one lowers it. This is the signal that makes the calibration
  // honest instead of a ratchet that only ever goes up.
  recordWorkOutcome({ kind: 'test-run', project: normalizeProjectSlug(cwd), exitCode: result.exitCode })
  return ok(result)
})

// POLLED every 3 s by the git status bar, per repo terminal. safeGit is execFileSync, which blocks
// the main thread for the entire spawn — measured at 227-300 ms per poll (a Windows git spawn alone
// is ~106 ms of process-creation tax), paid TWICE, on the thread that pumps every PTY. That is a
// 7-10% duty cycle of dead main thread for as long as the panel is open, and it reads as periodic
// stutter in terminal output. Same two commands, same parsing — just off-thread, and concurrent.
ipcMain.handle('git:status-parsed', async (_, { cwd }: { cwd: string }) => {
  try {
    const [branchRes, statusRes] = await Promise.all([
      cachedGit(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd, timeout: 2000 }).catch(() => ''),
      cachedGit(['status', '--porcelain'], { cwd, timeout: 5000 }),
    ])
    const branch = branchRes.trim()
    const statusRaw = statusRes.trim()
    const staged: { file: string; status: string }[] = []
    const unstaged: { file: string; status: string }[] = []
    for (const line of statusRaw.split('\n')) {
      if (!line.trim()) continue
      const indexStatus = line[0]
      const workTreeStatus = line[1]
      const file = line.slice(3).trim()
      // A merge conflict (UU, AA, DU, …) is one unresolved file, not a staged change plus an
      // unstaged one: it is listed once, under unstaged, as U. Staging it marks it resolved.
      // Untracked files keep git's own '?', so U only ever means "conflicted".
      if (isUnmerged(indexStatus, workTreeStatus)) { unstaged.push({ file, status: 'U' }); continue }
      if (indexStatus !== ' ' && indexStatus !== '?') staged.push({ file, status: indexStatus })
      if (workTreeStatus !== ' ' && workTreeStatus !== undefined) unstaged.push({ file, status: workTreeStatus })
    }
    return ok({ branch, staged, unstaged })
  } catch (e: any) { return err(e.message) }
})

// safeGitAsync, never safeGit, for the same reason as the handlers above: ContextPanel puts
// this on a 5-second poll, and two *synchronous* spawns here froze the main thread — and with
// it the pump that forwards every PTY chunk to the renderer — for twice Windows' process-
// creation tax, on a repeating timer. That reads as the terminal stuttering while you type.
// The two spawns are independent, so they overlap rather than queue.
ipcMain.handle('terminal:git-info', async (_, { cwd }) => {
  try {
    const [status, recentCommits] = await Promise.all([
      cachedGit(['status', '--short'], { cwd, timeout: 3000 }).then(s => s.trim()).catch(() => ''),
      cachedGit(['log', '--oneline', '-5'], { cwd, timeout: 3000 }).then(s => s.trim()).catch(() => ''),
    ])
    return ok({ status, recentCommits })
  } catch (e: any) { return err(e.message) }
})

// POLLED every 5 s by the status bar, per terminal. Both the cwd probe (lsof on macOS, always slow —
// there is no /proc) and the git branch read were SYNCHRONOUS, so this stalled the PTY-pumping thread
// for a few hundred ms every 5 s per open terminal. Both are async now; the handler was already async.
ipcMain.handle('terminal:status', async (_, { terminalId, fallbackCwd }) => {
  try {
    const liveCwd = await getTerminalCwdAsync(terminalId)
    const cwd = liveCwd || fallbackCwd
    const gitBranch = await cachedGit(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd, timeout: 2000 })
      .then((s) => s.trim())
      .catch(() => '')
    return ok({ cwd, gitBranch })
  } catch (e: any) { return err(e.message) }
})

// Check which AI agent commands are installed on the system
// Agent install-path discovery lives in ./agentPaths so the unix-only
// branches (NVM/fnm enumeration, interactive-shell PATH fork) can be unit-
// tested with Object.defineProperty(process,'platform',...) without
// dragging the whole Electron main module through resetModules.

// Is a command installed? Read from the disk first -- the extended PATH plus the known install folders
// (Claude Code's native ~/.local/bin among them) -- with no process of its own: where endpoint security
// vets every new process, a `where claude` at startup timed out and Claude Code showed as not installed
// (1.64.6). `where`/`which` stays as the last resort, for a PATH entry the file check can't read.
async function findAgentInstalled(command: string): Promise<boolean> {
  const dirs = await agentSearchDirs()
  if (await findCommandInDirs(command, dirs)) return true
  try {
    // `where`/`which` is a SPAWN, and a spawn on the main thread is a frozen PTY (procHost.ts).
    await execShellOffThread(process.platform === 'win32' ? `where ${command}` : `which ${command}`, {
      timeout: 3000,
      // The folders already listed off the main thread: no second, synchronous listing of NVM's and fnm's here.
      env: { ...process.env, PATH: dirs.join(process.platform === 'win32' ? ';' : ':') },
    })
    return true
  } catch {
    return false
  }
}

/** Which agents are installed here, by the id each is launched under. `agents:detect` answers
 *  the renderer with it, and Linked machines tells a linked computer what it may ask this one to
 *  run -- one probe, so the two can never disagree about what is installed. */
async function detectInstalledAgents(): Promise<Record<string, boolean>> {
  const agents = ['claude', 'codex']
  const results: Record<string, boolean> = {}
  for (const agent of agents) {
    results[agent] = await findAgentInstalled(agent)
  }
  // Gemini's CLI is the Antigravity CLI (`agy`) now — both the sidebar "Gemini CLI" profile
  // (id 'gemini') and the Second Opinion Gemini option key off agy availability, not the
  // deprecated `gemini` binary.
  results['agy'] = await findAgentInstalled('agy')
  results['gemini'] = results['agy']
  // Test hook: force a comma-separated list of agent ids to report as not installed,
  // so Playwright can deterministically open the InstallHint modal for that agent.
  const forceMissing = process.env.TERMPOLIS_FORCE_MISSING_AGENTS
  if (forceMissing) {
    for (const id of forceMissing.split(',').map((s) => s.trim()).filter(Boolean)) {
      results[id] = false
    }
  }
  return results
}

ipcMain.handle('agents:detect', async () => ok(await detectInstalledAgents()))

// ---------------------------------------------------------------------------
// Model catalog — what the model pickers may offer, per provider.
//
// Refreshed once on launch (see primeModelCatalog in whenReady) and cached to
// userData so a launch with no network, or with Codex never yet run, still gets
// the last-known list instead of an empty dropdown. Claude's entry is a builtin
// and never expires: its aliases self-resolve to the newest model in each family.
// Gemini's list comes from `agy models`, which only an explicit refresh runs.
// ---------------------------------------------------------------------------
let modelCatalog: ModelCatalog = builtinCatalog()

function modelCatalogPath(): string {
  return join(app.getPath('userData'), 'model-catalog.json')
}

/** Off-thread, non-throwing binary run — the CatalogIO.run seam. A spawn on the main
 *  thread is a frozen PTY (see procHost.ts), and `agy models` hits the network. */
async function runForCatalog(bin: string, args: string[], timeoutMs: number): Promise<string | null> {
  try {
    // execCapture, not execShell: argv stays a real array, so nothing is shell-parsed,
    // and a non-zero exit comes back as `error` instead of throwing.
    const out = await execCaptureOffThread(bin, args, {
      timeout: timeoutMs,
      env: { ...process.env, PATH: getExtendedPath() },
    })
    return out.stdout && out.stdout.trim() ? out.stdout : null
  } catch {
    return null // an uninstalled/failing CLI is not an error — that provider just has no list
  }
}

async function installedForCatalog(explicit: boolean): Promise<Record<string, boolean>> {
  // `agy models` is the only discovery step that leaves the machine — the user's own
  // already-signed-in CLI asking its own vendor. It runs only when someone asks for a
  // refresh: Termpolis starts no agent CLI on its own, since an agent CLI it launched in
  // the background, reading its saved sign-in, is attributed to Termpolis.exe by
  // endpoint security. A network call also gets an off switch:
  // TERMPOLIS_SKIP_MODEL_CATALOG=1 suppresses it (naming follows TERMPOLIS_SKIP_UPDATER).
  // Codex discovery is a plain local file read and keeps working air-gapped either way.
  const probeAgy = explicit && process.env.TERMPOLIS_SKIP_MODEL_CATALOG !== '1'
  const [codex, agy] = await Promise.all([findAgentInstalled('codex'), probeAgy ? findAgentInstalled('agy') : false])
  return { claude: true, codex, agy }
}

/** Read disk → re-probe if stale → persist. `force` skips the TTL check, which is what
 *  the explicit refresh does. Fully guarded: a model list must never be able to take
 *  down startup (the app-boot rule). */
async function primeModelCatalog(force = false): Promise<void> {
  try {
    let stored: ModelCatalog | null = null
    try {
      stored = parseStoredCatalog(readFileSync(modelCatalogPath(), 'utf-8'))
    } catch { /* absent or unreadable — fall through to a probe */ }
    if (stored) {
      modelCatalog = stored
      void worldSettings.ready().then(tellWorldHostSettings)
    }
    if (!force && !catalogIsStale(stored, Date.now())) return
    const fresh = await refreshModelCatalog(
      {
        readFile: async (p) => { try { return readFileSync(p, 'utf-8') } catch { return null } },
        run: runForCatalog,
        codexCachePath: join(app.getPath('home'), '.codex', 'models_cache.json'),
        installed: await installedForCatalog(force),
        now: () => Date.now(),
      },
      stored,
    )
    modelCatalog = fresh
    // The Lumopolis labeller's cheap model comes from the catalog: a running world host is told its new name.
    void worldSettings.ready().then(tellWorldHostSettings)
    try { writeFileSync(modelCatalogPath(), JSON.stringify(fresh, null, 2), 'utf-8') } catch { /* cache is best-effort */ }
    try { mainWindow?.webContents.send('models:catalog-updated', fresh) } catch { /* window may be gone */ }
  } catch { /* never block startup on a model list */ }
}

ipcMain.handle('models:catalog', async () => ok(modelCatalog))

ipcMain.handle('models:refresh-catalog', async () => {
  await primeModelCatalog(true)
  return ok(modelCatalog)
})

// Swarm IPC handlers for the dashboard
// Read terminal output buffer from renderer (used by swarm bridge for non-MCP agents)
// `fromOffset` is a position in the terminal's WHOLE output stream, not in the retained
// window — pollers must echo back `nextOffset` rather than adding `length` themselves, or
// they drift the moment the 32 KB window starts evicting. `missed` reports output that was
// evicted before the caller read it, so falling behind is visible instead of silent.
ipcMain.handle('terminal:read-buffer', async (_, { terminalId, fromOffset }) => {
  const slice = readOutputFrom(terminalOutputBuffers, terminalId, fromOffset || 0)
  // The screen kept for an agent's terminal comes with the replay: the swarm's loop reads a worker's stop off it.
  const screen = liveScreen(terminalOutputBuffers, terminalId)
  return ok({ ...slice, length: slice.output.length, ...replayContext(terminalId, fromOffset || 0), ...(screen ? { screen } : {}) })
})

// A pane rebuilding a terminal from the window (TerminalPane, on every mount) needs more than
// the bytes: the modes the EVICTED output left set — the alt screen, mouse tracking and
// bracketed paste an agent turns on once at startup — how much of the window finishes a
// sequence the eviction cut in half, and the geometry the bytes were drawn for (parsed at any
// other width they wrap differently, and on Windows 10 xterm never reflows them back). Only a
// read from the window's start is a replay; empty parts are left out. Output drawn before a resize
// says so too (`sizes`): the pane parses each part at the size it was drawn for. The geometry comes with a
// poller's read too: the swarm bridge reads on from its own offset, and on Linux and macOS
// nothing in the output says a worker's terminal was made smaller (only ConPTY reports a resize).
function replayContext(terminalId: string, fromOffset: number): { preamble?: string; skip?: number; cols?: number; rows?: number; sizes?: DrawnSize[] } {
  const size = getTerminalSize(terminalId)
  const geometry = size ? { cols: size.cols, rows: size.rows } : {}
  const replay = replayPreamble(terminalOutputBuffers, terminalId, fromOffset)
  if (!replay) return geometry
  const sizes = drawnSizes(terminalOutputBuffers, terminalId)
  return {
    ...(sizes.length > 0 ? { sizes } : {}),
    ...(replay.preamble ? { preamble: replay.preamble } : {}),
    ...(replay.skip > 0 ? { skip: replay.skip } : {}),
    ...geometry,
  }
}

// Wipe a terminal's retained output. The renderer clears xterm itself; this is the
// half that makes it STICK -- TerminalPane replays this window into a fresh xterm on
// every mount, so without it the transcript the user just cleared comes straight back
// on the next tab switch or split re-layout. Nothing is sent to the pty: a clear is a
// display action, and typing `clear` into a running agent would be a message to the
// agent rather than a command to the terminal.
ipcMain.handle('terminal:clear', async (_, { terminalId }) => {
  if (typeof terminalId !== 'string' || !terminalId) return err('terminalId required')
  clearOutput(terminalOutputBuffers, terminalId)
  // The renderer's term.reset() also wipes the modes the running agent set -- bracketed paste,
  // the alternate screen, the mouse -- and the agent will not send them again. clearOutput has
  // just folded the cleared window into the evicted-mode tracker, so the full mode state is
  // known here; handing it back from this same synchronous step means no output can land
  // between the clear and the state reported. The renderer writes it straight after its reset.
  return ok({ preamble: replayPreamble(terminalOutputBuffers, terminalId)?.preamble ?? '' })
})

// The app's own log -- what Termpolis printed about itself, which in a packaged build
// goes to a console nobody can open. The viewer (default Ctrl+Shift+O) reads from the
// in-memory ring; the file beside it is what survives a crash.
ipcMain.handle('app-log:read', async (_, args) => {
  const limit = typeof args?.limit === 'number' ? args.limit : 500
  return ok({ entries: readAppLog(limit), path: appLogFilePath() })
})

ipcMain.handle('app-log:clear', async () => {
  clearAppLog()
  return ok()
})

ipcMain.handle('app-log:path', async () => ok(appLogFilePath()))

// Renderer-side console lines. `on`, not `handle`: a log line that makes the caller
// await a round trip would put IPC latency inside every console.log in the app.
// The renderer's first frame reached the screen: completes this launch's `[startup]` line (startupTiming.ts).
ipcMain.on('startup:painted', (_e, report) => {
  startupTimer.painted(report)
  showLaunchBusy(false)
  launchNotice?.painted()
  deferredStart.trigger('painted')
  // The persisted code graphs load now that the window is on screen, one file per turn (see initCodeGraph).
  void loadCodeGraphInBackground()
})

ipcMain.on('app-log:append', (_e, payload) => {
  const message = typeof payload?.message === 'string' ? payload.message : String(payload?.message ?? '')
  logToApp(normalizeLevel(payload?.level), 'renderer', [message])
})

// Remote access (phone companion). Registered here, at module scope, because the
// Settings pane asks for status the moment it mounts -- long before the bridge
// itself starts, which waits on the MCP port. Every handler resolves the host at
// call time and answers "not running" until then.
registerRemoteIpc(ipcMain)

// Linked machines, for the same reason: Settings asks for its status at mount, and the
// service starts with Remote, once the MCP port is bound.
registerLinkedIpc(ipcMain)

// Second Opinion and `termpolis exec`: run a chosen agent headless and return what it printed.
// `args` carries a PROMPT_TOKEN placeholder where the (UNTRUSTED, terminal-scraped) prompt goes,
// and the prompt is NEVER placed on a shell command line: on Windows PowerShell reads it from a
// temp file into $p (a .cmd/.bat shim is refused), and elsewhere the binary is exec'd directly
// with the token swapped for the prompt. secondOpinionDeliver.ts owns the process side,
// including ending the agent's whole process tree at its deadline and at quit. The agent itself is started by the
// background proc host: main must never wait for a process to start.
const secondOpinionRuns = createSecondOpinionDeliver({
  tempDir: () => app.getPath('temp'),
  env: () => ({ ...process.env, PATH: getExtendedPath() }),
})
const deliverSecondOpinion = secondOpinionRuns.deliver
// Whether this computer's claude / codex can run a linked job without saving its session, asked
// through the same deliver and kept ten minutes (cliFlagProbe.ts).
const linkedNoPersist = createNoPersistProbe({ deliver: deliverSecondOpinion })

/** The memory primer a headless run starts with, scoped to the folder it runs in. One function
 *  for `termpolis exec` and for jobs a linked computer starts here, so both start equally warm.
 *  HOLD-B #50 (WPA): someone waits on a headless run (a terminal, a git hook, the other computer of a linked job), so its reads
 *  ride the memory host's interactive lane, as an Ask's do: a read sent with no lane waited behind the host's background work at
 *  its lowered priority (primer-diagnosis.md: 0.6 to 321 s under full CPU). They stop when the run is cancelled. The digest is
 *  the one it was: rerank and the deeper reads stay, and it is not cached (the Ask's cached primer is the fast, rerank-off one). */
async function headlessPrimer(cwd: string, signal?: AbortSignal): Promise<string | null> {
  const project = cwd ? normalizeProjectSlug(cwd) : ''
  return await buildContextPrimer((o) => correctedSearch({ ...o, lane: 'interactive' }), {
    query: project
      ? `recent work, decisions, conventions, and context for ${project}`
      : 'recent work, key decisions, and conventions',
    limit: getPrimerLimit(),
    maxSnippetChars: 400,
    project: project || undefined,
    projectPath: cwd || undefined,
    recent: askPrimerRecent(signal, 'interactive'),
    hasWorld: worldPrimerProbe,
    ...(signal ? { signal } : {}),
  })
}

/** WPA: the Ask's primer. The same digest as headlessPrimer's, made the fast way for a person who is waiting: one combined
 *  search with rerank off, both reads in the build's memory lane and under its cancel signal (the primer cache's own), no deeper
 *  re-reads (fillVisible) behind them. Corrections still apply. */
const askPrimerSearch = (lane: HostLaneName): PrimerSearch => async (o) => applyCorrections(await memorySearch({ ...o, rerank: false, lane }))
const askPrimerRecent = (signal: AbortSignal | undefined, lane: HostLaneName): PrimerRecent =>
  createPrimerRecent({ list: (o) => memoryList({ ...o, lane, ...(signal ? { signal } : {}) }), correct: (rows) => applyEntryCorrections(rows) })
/** The finished Ask primers, per project, in memory only (primerCache.ts). Warmed when a world opens, when that project's code
 *  ingest finishes and when the Claude-notes pass wrote notes for it; dropped whenever memory changes under it (onMemoryChanged
 *  below). An ask's build reads on the interactive lane; a warm-up's and a refresh's on the background lane. A build that lands
 *  while the store is locked is refused (lockAwareBuild), so a locked store is never served a digest. */
const askPrimers = createPrimerCache({
  build: lockAwareBuild((root, limit, signal, lane = 'interactive') => {
    const project = normalizeProjectSlug(root)
    return buildContextPrimer(askPrimerSearch(lane), {
      query: project ? `recent work, decisions, conventions, and context for ${project}` : 'recent work, key decisions, and conventions',
      limit,
      maxSnippetChars: 400,
      project: project || undefined,
      projectPath: root,
      recent: askPrimerRecent(signal, lane),
      hasWorld: worldPrimerProbe,
      combined: true,
      ...(signal ? { signal } : {}),
    })
  }, () => memoryIsLocked()),
})
/** Drops every cached Ask primer: the memory under them changed (a delete, a clear, a correction, a key or lock change, an
 *  import). Which project a deleted or corrected memory belonged to is the memory process's to know, so all are dropped. */
function dropAskPrimers(): void { askPrimers.clear() }
// WPA fix I3: one boundary. Every memory call that removes, supersedes or reloads notes (delete, archive, forget, the supersede
// and release passes, a sync reload, a key or encryption change, an import), and the store restarting, drops the primers.
onMemoryChanged(() => dropAskPrimers())
/** WPA fix I5: the Ask's folder with its 8.3 short parts spelled out, before it keys the cache and scopes the reads. */
const expandAskRoot = (root: string): Promise<string> => expandShortPath(root)
const askPrimer = createAskPrimer({
  cache: askPrimers,
  limit: () => getPrimerLimit(),
  hostDown: () => memoryHostMode() === 'unavailable',
  isLocked: () => memoryIsLocked(),
  expand: expandAskRoot,
})
/** Warms a folder's Ask primer (background lane; never rejects). `force` after an ingest: always a new build. */
const askPrimerWarm = createAskPrimerWarm({ cache: askPrimers, limit: () => getPrimerLimit(), expand: expandAskRoot })
/** correctMemory, and the cached Ask primers dropped when it took. */
const correctMemoryAndDrop: typeof correctMemory = (input) => {
  const r = correctMemory(input)
  if (r.ok) dropAskPrimers()
  return r
}

ipcMain.handle('agent:second-opinion', async (_e, opts: { agent: string; model?: string; content: string }) => {
  try {
    const agent = opts?.agent as SecondOpinionAgent
    if (!['claude', 'codex', 'gemini'].includes(agent)) return err('unsupported agent')
    // First gate on the model: it must be one the launch-time catalog actually
    // discovered for that provider. secondOpinionCommand applies a second, shape-only
    // gate; anything that fails either is dropped and the agent runs its own default.
    const model = isAllowedModel(agent, opts?.model, modelCatalog) ? opts?.model : undefined
    // Isolated as a Lumopolis read-only run is: no MCP server of the person's, no command, no write.
    const res = await runSecondOpinion({ agent, model, content: opts?.content || '' }, deliverSecondOpinion, prepareIsolatedLaunch)
    return res.ok ? ok({ feedback: res.feedback }) : err(res.error || 'second opinion failed')
  } catch (e: any) { return err(e.message) }
})

ipcMain.handle('swarm:messages', async () => ok(getAllMessages()))
ipcMain.handle('swarm:tasks', async () => ok(listTasks()))
ipcMain.handle('swarm:send-message', async (_, { from, to, type, content }) => {
  try { return ok(sendMessage(from, to, type, content)) }
  catch (e: any) { return err(e.message) }
})
ipcMain.handle('swarm:create-task', async (_, { title, description, createdBy, assignTo }) => {
  try { return ok(createTask(title, description, createdBy, assignTo)) }
  catch (e: any) { return err(e.message) }
})
ipcMain.handle('swarm:update-task', async (_, { taskId, status, result }) => {
  try {
    const task = updateTask(taskId, status, result)
    if (!task) return err('Task not found')
    // Same Mneme reflex the MCP path has always had (see swarmUpdateTask below). Without it a task
    // finished from the dashboard or the auto-completion bridge taught the brain nothing, and the
    // two routes to the identical state change learned differently.
    if (status === 'completed' || status === 'failed') void reflectOnTask(task, status, result)
    return ok(task)
  } catch (e: any) { return err(e.message) }
})
ipcMain.handle('swarm:clear', async () => {
  try { clearSwarm(); return ok() }
  catch (e: any) { return err(e.message) }
})

// ---- Agent Event Bus IPC ----
// Query the recent event ring (renderer drives pagination via `since`/`limit`)
ipcMain.handle('agentActivity:query', async (_, { filter }: { filter?: EventFilter } = {}) => {
  try { return ok(queryEvents(filter || {})) }
  catch (e: any) { return err(e.message) }
})

ipcMain.handle('agentActivity:stats', async () => {
  try { return ok({ ringSize: getRingSize(), dropped: getDroppedCount() }) }
  catch (e: any) { return err(e.message) }
})

// Test-only seam: e2e drives a synthetic agent event through the REAL bus so the
// renderer receives it via the exact same push path as live watcher events. Only
// registered under NODE_ENV=test, so production has no way to inject events.
if (process.env.NODE_ENV === 'test') {
  // The camera's main-side flag (permissionPolicy.ts), for e2e: a spec turns hand control's camera
  // on from the main process (electronApp.evaluate) the way WP-GESTURE will.
  // Never in a packaged build, even one started with NODE_ENV=test.
  if (!app.isPackaged) Object.assign(globalThis, { __termpolisGestureCamera: setGestureCamera })
  // The git watch host, for e2e (GITUNWATCH): its counters, its recorder's record, and a crash (this client kills its
  // own child; nothing else is looked up or signalled). Only when the e2e launcher also sets TERMPOLIS_E2E=1: a dev
  // build started with NODE_ENV=test exposes no way to kill its watch host.
  if (!app.isPackaged && process.env.TERMPOLIS_E2E === '1') {
    Object.assign(globalThis, {
      // The client's methods close over its state (no `this`), so they are handed over as they are.
      __termpolisWatchHost: { stats: gitWatchHost.stats, probe: gitWatchHost.probe, kill: gitWatchHost.killForTest },
    })
  }
  ipcMain.handle('agentActivity:__test_publish', async (_, { event }: { event?: Partial<AgentEvent> } = {}) => {
    try {
      if (!event || typeof event !== 'object') return err('event required')
      publishEvent(event as Omit<AgentEvent, 'id' | 'ts'> & { ts?: number })
      return ok(true)
    } catch (e: any) { return err(e.message) }
  })
  // Inject synthetic terminal output for a terminal id, so e2e can feed an agent
  // signature + a "Compacting conversation" marker into the real onTerminalData path.
  ipcMain.handle('terminal:__test_data', async (_, { id, data }: { id?: string; data?: string } = {}) => {
    try {
      if (id) mainWindow?.webContents.send('terminal:data', id, data ?? '')
      return ok(true)
    } catch (e: any) { return err(e.message) }
  })
  // Read back the raw terminal writes recorded above (the re-prime paste lands here).
  ipcMain.handle('terminal:__test_writes', async () => ok([...__testTerminalWrites]))
}

// ---- Context Pin IPC ----
ipcMain.handle('contextPins:list', async (_, { cwd }: { cwd: string }) => {
  try { return ok(listPins(cwd)) }
  catch (e: any) { return err(e.message) }
})

ipcMain.handle('contextPins:add', async (_, { cwd, input }: { cwd: string; input: { label: string; body: string; source?: string; tags?: string[] } }) => {
  try { return ok(addPin(cwd, input)) }
  catch (e: any) { return err(e.message) }
})

ipcMain.handle('contextPins:update', async (_, { cwd, id, patch }: { cwd: string; id: string; patch: Partial<ContextPin> }) => {
  try {
    const r = updatePin(cwd, id, patch)
    if (!r) return err('pin not found')
    return ok(r)
  } catch (e: any) { return err(e.message) }
})

ipcMain.handle('contextPins:remove', async (_, { cwd, id }: { cwd: string; id: string }) => {
  try { return ok({ removed: removePin(cwd, id) }) }
  catch (e: any) { return err(e.message) }
})

ipcMain.handle('contextPins:clear', async (_, { cwd }: { cwd: string }) => {
  try { clearPins(cwd); return ok() }
  catch (e: any) { return err(e.message) }
})

// ---- Transcript Watcher IPC ----
// Renderer calls these when an agent is detected / terminal closes
ipcMain.handle('agentWatcher:attach', timedIpc('agentWatcher:attach', async (_, { terminalId, cwd, agentType, sessionId }: { terminalId: string; cwd: string; agentType: DetectedAgent; sessionId?: string }) => {
  try {
    // The transcript is looked for on the thread pool; the answer is the same, a moment later.
    const handle = await attachWatcher(terminalId, cwd, agentType, sessionId)
    return ok({ attached: handle !== null })
  } catch (e: any) { return err(e.message) }
}))

ipcMain.handle('agentWatcher:detach', async (_, { terminalId }: { terminalId: string }) => {
  try { detachWatchers(terminalId); return ok() }
  catch (e: any) { return err(e.message) }
})

ipcMain.on('window:minimize', () => mainWindow?.minimize())
ipcMain.on('window:maximize', () => {
  if (mainWindow?.isMaximized()) mainWindow.unmaximize()
  else mainWindow?.maximize()
})
ipcMain.on('window:close', () => mainWindow?.close())

// Suppress node-pty async errors (e.g. resize on dead pty) that can't be try-caught
process.on('uncaughtException', (err) => {
  if (err.message?.includes('pty that has already exited')) return
  console.error('Uncaught exception:', err)
})

// Single instance lock — prevent multiple Termpolis windows from corrupting session data
const gotTheLock = app.requestSingleInstanceLock()

if (!gotTheLock) {
  // Another instance is already running — quit immediately
  app.quit()
} else {
  // DSN R7 (D7-1): only the launch that holds the lock writes Lumopolis annotations. At start-up, before any write, each
  // notes file's pending adds and rename copies are kept when their design (or the copy's record) recorded them and taken
  // back when it did not (a crash between the two writes). It never rejects; a file it cannot settle now is settled by the
  // next write on its key, first.
  startAnnotationWrites(worldDesignAnnotations)
  // The launch intro's decision, started now so it is ready long before the window asks. Only the
  // instance that holds the lock reads (and consumes) the update-restart marker.
  void introGate.start()
  // Every session the app creates gets the permission policy, the default one (created at ready,
  // after this line) included. Only the Termpolis window's page is ever granted anything.
  app.on('session-created', (ses) => {
    installPermissionPolicy(ses, permissionDeps)
    installDeviceRefusals(ses)
  })
  // Electron hands a page the first Bluetooth device it finds unless a listener cancels the chooser.
  app.on('web-contents-created', (_event, wc) => refuseBluetooth(wc))
  // When a second instance tries to launch, focus the existing window
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  let mcpServer: ReturnType<typeof startMcpServer> | null = null

  // The workflow command runner, reused by the run_and_wait MCP tool so an agent gets the same
  // real exit codes the Run button already gets. Assigned during app init, far below where
  // mcpHandlers is built, so the handler reads it at call time rather than closing over null.
  //
  // Deliberately NOT runSafeCommand: that one is execSync on the main thread and freezes every
  // PTY and IPC call in the process for as long as it runs.
  let mcpExecRunner: ReturnType<typeof makeTerminalRunner> | null = null
  let mcpExecShell = 'bash'
  let mcpExecSeq = 0

  app.whenReady().then(() => {
    startupTimer.mark('ready')
    // FIRST, before anything can want a child process. Every spawn main used to do — git for the
    // status bar and the Changes rail, `where`/`which` for agent detection, the login-shell PATH
    // dump, swarm test runs — now goes to the procHost utilityProcess instead. CreateProcess blocks
    // the thread that calls it, and this thread is the one pumping every PTY; that is where the ten
    // seconds of typing lag came from. See procHost.ts for the measurements. Two hosts from one file: the background
    // host, lowered, for all of that, and (Windows) the ask host, raised above normal, for the console-list helper alone.
    setProcSpawner((role) => createProcHostTransport(role))
    // Closing a terminal ends the process tree under its shell too (terminalTreeKill.ts): on Windows a taskkill /T
    // the proc host runs, on macOS and Linux the shell's process group. Quit keeps its own path (killAll).
    setTerminalTreeKiller(createTerminalTreeKiller())
    // Windows: the terminal process host (ptyHost.ts). Wired now, started with the other helpers once the window is up
    // (deferredBoot.ts, 1.65.0). A terminal asked for before it is ready waits for it (whenPtyHostReady); only a host
    // that does not come up in time, or dies, sends terminals to this process. TERMPOLIS_NO_PTY_HOST=1: never.
    if (process.platform === 'win32') {
      setPtyHostSpawner(() => createPtyHostTransport())
      deferredStart.run('the pty host', () => startPtyHost())
    }
    // TERMQUERY: the answer host, for the models of terminals whose pty is in this process. Linux and macOS: every
    // terminal, so it starts now. Windows: only a terminal opened without the pty host, so it starts with the first.
    // While no host is ready (starting, restarting, or given up on), this process answers itself (answerFallback.ts).
    bootAnswerHost(() => createAnswerHostTransport(), process.platform, inProcessAnswers)
    // A Commit Shield scanner copy that Protect made is brought up to this version's rules, so the hooks naming it scan
    // with them (shieldScanner.ts, I1): four small files, in a packaged build only.
    refreshScannerCopy(app.isPackaged, shippedScannerDir, scannerCopyDir, scannerCopyDeps)
    // Windows: node-pty's folder and the console-list helper script, found and written now, so the first submit to an agent
    // and the first close of a terminal make no file call on this thread, even one that comes before the window has loaded.
    // It starts no process: the ask host and its kept helper wait for did-finish-load (below).
    void prepareShellAlone().catch(() => { /* the first ask finds out */ })
    // The primes below ask the proc host, whose first call forks it: they wait for the window too (1.65.0, deferredBoot.ts).
    deferredStart.run('the start-up primes', () => {
      // Warm the shell-PATH cache off-thread so the sync readers of it never fork a login shell.
      // No-op on Windows, where PATH is global and the sync version short-circuits anyway.
      void primeInteractiveShellPath()
      // Same idea for the bundled-tools probe: spawnTerminal asks whether jq/yq/nano exist, and
      // asking it there means three CreateProcess calls on the main thread while the user waits for
      // the terminal to open. Answered here instead, long before the first terminal.
      void primeBundledToolsCheck()
      // The shells installed here, probed once (on the thread pool), so a workflow step that opens a terminal
      // reads them from memory instead of probing the disk on the main thread.
      void Promise.resolve().then(() => detectAvailableShells()).catch(() => { /* none found: the next terminal asks again */ })
      // Refresh what each installed agent says its own models are, so the pickers offer
      // today's list rather than whatever was hardcoded at release. Fire-and-forget and
      // fully guarded: it reads Codex's own cache file and starts no agent CLI (Gemini's
      // `agy models` waits for an explicit refresh), and every failure path leaves the
      // previous cached list in place.
      void primeModelCatalog()
    })

    // null on Windows/Linux (custom title bar, no menu bar); a minimal app/edit/window role menu on
    // macOS, without which Cmd+Q and copy/paste in native inputs do not work. See appMenu.ts.
    installApplicationMenu(Menu, process.platform)
    // Before the window, so the first terminal it opens already has SUDO_ASKPASS (sudoAskpass.ts).
    installSudoAskpass(app.getPath('userData'))
    createWindow()
    // "Hey Lumo": the gate that reads the setting on every frame, and the lock-screen / sleep watch that closes the microphone.
    wakeGate = registerWakeIpc(ipcMain, {
      enabled: () => worldSettings.get().worldWakeWord === true,
      spawn: () => { const dir = resolveWakeModelDir(); return dir ? createWakeWorkerHandle(dir) : null },
      win: () => mainWindow,
    })
    // Electron's powerMonitor is read inside the try: a stand-in 'electron' that lacks it (some tests) simply watches nothing.
    try { watchScreenLock(powerMonitor, () => { screenAway = true; sendWindowShown() }, () => { screenAway = false; sendWindowShown() }) } catch { /* no power events: the window's own events still close the gate */ }
    startupTimer.mark('window')
    // Windows, once the window has loaded (so neither costs the first paint): the proc host that serves console asks,
    // started now so the first submit to an agent does not wait for a utility process to start (SHELLFLAKE OF-6, P5);
    // then that host's kept helper started (the prime), so the first ask finds it loaded. If the window never loads, the
    // first ask starts both.
    if (process.platform === 'win32') {
      mainWindow?.webContents?.once?.('did-finish-load', () => {
        startProcAskHost()
        void primeShellAlone().catch(() => { /* the first ask finds out */ })
      })
    }
    // A Termpolis started with no_new_privs can't run sudo in any of its terminals (noNewPrivs.ts).
    // Never under test: its Restart button relaunches whatever process is running.
    if (process.env.NODE_ENV !== 'test') {
      scheduleNoNewPrivsNotice(
        app.getPath('userData'),
        (d) => (mainWindow ? dialog.showMessageBox(mainWindow, d) : dialog.showMessageBox(d)),
        () => app.quit(),
      )
    }

    // Repair Windows shortcuts whose ICON_LOCATION was corrupted by the over-long
    // package.json description (see windowsShortcutRepair.ts). Shortening the
    // description fixes shortcuts the installer writes from here on, but the PINNED
    // TASKBAR shortcut lives in the user's profile and no installer ever rewrites
    // it — without this, existing users keep a generic taskbar icon forever.
    // Best-effort and fully guarded: an icon must never be able to break startup.
    if (process.platform === 'win32' && app.isPackaged) {
      const shortcuts = {
        platform: process.platform,
        exePath: process.execPath,
        exeDir: dirname(process.execPath),
        appUserModelId: 'com.termpolis.app',
        description: 'Secure AI-assisted development terminal.',
        fileExists: existsSync,
        writeShortcutLink: (p: string, op: 'create' | 'update', details: ShortcutWriteDetails) => shell.writeShortcutLink(p, op, details),
        log: (m: string) => console.log(m),
      }
      try {
        repairWindowsShortcuts({
          ...shortcuts,
          candidatePaths: defaultShortcutPaths(process.env, join),
          readShortcutLink: (p) => shell.readShortcutLink(p),
        })
      } catch { /* never block startup on shortcut cosmetics */ }
      // …and put back a pinned shortcut that was DELETED while the pin stayed (Defender's
      // quarantine of the unsigned v1.49.1 took it): the taskbar draws that pin blank, and no
      // reinstall writes it back. Never rejects.
      // After the window: reading the pin's record goes through the proc host, whose first call forks it.
      deferredStart.run('the taskbar pin check', () => {
        const pinChecked = stampFile(join(app.getPath('userData'), 'taskbar-pin-check'), { readFileSync, writeFileSync })
        void restoreVanishedTaskbarPin({
          ...shortcuts,
          pinPath: taskbarPinPath(process.env, join),
          installStamp: exeInstallStamp(process.execPath, statSync),
          readCheckedStamp: pinChecked.read,
          writeCheckedStamp: pinChecked.write,
          readPinRecord: () => readTaskbarPinRecord(execCaptureOffThread),
        })
      })
    }

    // Move ALL embedding onto a worker_thread so the memory brain's one-time model
    // load + per-chunk forward passes never peg the MAIN thread that also pumps PTY
    // echo. This is the fix for "typing lags for the first few minutes after opening
    // an AI agent terminal, then warms up": keystroke round-trips no longer wait behind
    // embedding. Safe by construction — any spawn/timeout/failure disables the worker
    // and falls back to the in-process embedder (today's behavior), so recall cannot
    // regress. The worker is spawned lazily on the first embed, off the main thread.
    try { setWorkerSpawner(() => createWorkerTransport()) } catch { /* keep in-process embedding */ }
    // The same for the search re-ranker, which only runs here when the memory store has fallen back into this process:
    // its model then loads and runs on a worker_thread, never on the thread that pumps the terminals. This only stores the
    // spawner (it cannot throw); the worker starts on the first search that needs it.
    setRerankWorkerSpawner(() => createRerankWorkerTransport())

    // Usage-statistics heartbeat — counts unique daily launches, and only with
    // that tier on. Internally de-duped to once per UTC day, so re-opening the
    // window does not re-fire.
    try { dailyLaunchPing(app.getVersion()) } catch {}

    // Check GitHub releases for updates, auto-download in background,
    // notify renderer when ready to install.
    initAutoUpdater(() => mainWindow, { onBeforeQuitAndInstall: (armed?: boolean) => { quittingForUpdate = armed !== false } })

/**
 * Embedding-backed grouping for memory_pool.
 *
 * Cross-agent corroboration only pays off if two agents SAYING the same thing pool together, and
 * shared words cannot see that "bump the toolchain before touching the addon" and "recompile
 * bindings when the runtime version moves" are one lesson. Embeddings can. The whole set crosses
 * the process boundary in ONE matrix call — a per-pair RPC over 200 lessons is 40k crossings.
 *
 * Cosine and word-overlap are NOT the same scale: 0.6 Jaccard is a strict bar, 0.6 cosine on
 * bge-small merges almost anything. So the injected threshold moves with the injected scorer, and a
 * row the embedder never saw votes on WORDS at exactly the bar — it clears, but loses every tie to
 * a genuine semantic match rather than outranking one.
 *
 * Returns undefined whenever the matrix is unusable, which puts poolLessons back on its own word
 * default: plain word pooling is honest, pooling nothing is not.
 */
const SEMANTIC_POOL_THRESHOLD = 0.9
async function semanticPoolOptions(
  rows: Array<{ id?: string; content: string }>,
): Promise<PoolOptions | undefined> {
  const keyed = rows.filter((r): r is { id: string; content: string } => !!r.id)
  if (keyed.length < 2) return undefined
  const ids = keyed.map((r) => r.id)
  let sim: number[]
  try {
    sim = await entrySimMatrix(ids)
  } catch {
    return undefined
  }
  const n = ids.length
  if (!Array.isArray(sim) || sim.length < n * n) return undefined
  const idx = new Map<string, number>()
  keyed.forEach((r, i) => { if (!idx.has(r.content)) idx.set(r.content, i) })
  return {
    threshold: SEMANTIC_POOL_THRESHOLD,
    similar: (a, b) => {
      const i = idx.get(a)
      const j = idx.get(b)
      if (i !== undefined && j !== undefined) {
        const v = sim[i * n + j] ?? 0
        if (v > 0) return v
      }
      return lessonSimilarity(a, b) >= SAME_LESSON_THRESHOLD ? SEMANTIC_POOL_THRESHOLD : 0
    },
  }
}



    // Start MCP server for AI agent integration
    const mcpHandlers: McpToolHandlers = {
      // The agent's Termpolis MCP adapter says which terminal it runs in, that spawn's value and its parent's pid: proof (i) of who holds
      // the input there (HOLD-C R7 H7-5, R8 H8-3), kept only where the OS shows the pid as that terminal's; the switch's gate still needs
      // the OS to show that pid holding the input.
      noteAgent: (terminalId, spawn, pid) => announceAgent(terminalId, spawn, pid),
      listTerminals: () => {
        const session = loadSession()
        return remoteTerminals.merge(session.terminals.map(t => ({ id: t.id, name: t.name, shellType: t.shellType, cwd: t.cwd })))
      },
      createTerminal: async (name, shell, cwd, remote) => {
        if (mcpCreatedTerminals.size >= MAX_MCP_TERMINALS) {
          throw new Error(`Agent terminal limit reached (${MAX_MCP_TERMINALS}). Close existing agent terminals before creating more.`)
        }
        // A browser's choice of account is checked before anything opens: an unknown id, one of another
        // agent, or a profile folder that is gone is refused here, with no terminal left behind.
        if (remote?.accountId !== undefined) {
          const agent = remote.agentCommand
          if (agent !== 'claude' && agent !== 'codex' && agent !== 'agy') throw new Error('An account needs an agent to run.')
          checkRemoteAccount(remote.accountId, agent)
        }
        const id = uuidv4()
        const resolvedCwd = cwd || homedir()
        const shells = await detectAvailableShells()
        const shellInfo = shells.find(s => s.type === shell) || shells[0]
        if (shellInfo) {
          // The folder, the integration script and NVM's folders are looked up on the thread pool, not here.
          const mcpAgentPaths = await getAgentExtraPathsAsync()
          const mcpPrep = await prepareSpawn(resolvedCwd, shellInfo.executable)
          await primeBundledToolsCheck()
          const launchEnv = await claudeLaunchEnv(resolvedCwd)
          await spawnTerminal(id, shellInfo.executable, resolvedCwd, (data) => {
            // Buffer first: the event carries the chunk's end offset (see terminal:create).
            const end = appendOutput(terminalOutputBuffers, id, data)
            sendTerminalData(mainWindow, id, data, end)
            noteTerminalOutput(id)
            remoteNoteTerminalOutput(id)
          // Inject the proxy env for EVERY swarm worker: create_terminal fixes env BEFORE run_command
          // reveals the real command, and the conductor may name a Claude worker anything ("Backend
          // Dev"), so a name check would miss it. ANTHROPIC_BASE_URL is inert for non-Anthropic agents
          // (codex/gemini read OPENAI_*/Google env), so this compresses every Claude worker and
          // no-ops the rest; the proxy route is absent when the proxy is unhealthy → direct launch. The opt-in
          // context window rides in the same env, proxy or not, and is just as inert for a Codex or Gemini worker.
          // A swarm worker is watched, by the swarm's loop (R6); a phone's terminal isn't.
          }, mcpAgentPaths, withLimitChooser(launchEnv, !remote), undefined, mcpPrep, directTyping.spawnOption(id))
          directTyping.afterSpawn(id)
        }
        // Track as MCP-created (swarm) terminal for command enforcement
        mcpCreatedTerminals.add(id)
        // An agent's terminal is a swarm worker, which a usage limit can restart on another account (§9).
        if (!remote) noteSwarmWorker(id)
        const shellType = shellInfo?.type || shell
        if (remote) {
          remoteTerminals.add({ id, name, shellType, cwd: resolvedCwd })
          phoneTerminals.add(id)
          if (remote.agentCommand) phoneLaunches.set(id, remote.agentCommand)
          if (remote.accountId) phoneAccounts.set(id, { accountId: remote.accountId, shellType })
        }
        // Notify renderer to add the terminal to the store. A phone's terminal goes in the
        // sidebar as the user's own; an agent's becomes a hidden swarm worker.
        const created: CreatedTerminal = {
          id, name, shell: shellType, cwd: resolvedCwd,
          ...(remote ? { remote: true, ...(remote.agentCommand ? { agentCommand: remote.agentCommand } : {}), ...(remote.accountId ? { agentAccountId: remote.accountId } : {}) } : {}),
        }
        // Sent to a page that is being loaded again, this reaches nobody: the next page gets it as it loads.
        liveSession.created(created)
        mainWindow?.webContents.send('mcp:terminal-created', created)
        return id
      },
      remoteAccounts: () => remoteAccountList(),
      runCommand: (terminalId, command) => {
        // Enforce correct agent commands on swarm terminals. A phone's terminal is not a
        // swarm worker: its agent gets the swarm's flags only when the desktop user allowed
        // unattended phone agents, and only for the launch the phone asked for.
        let safeCommand = command
        if (phoneTerminals.has(terminalId)) {
          const launch = phoneLaunches.get(terminalId)
          phoneLaunches.delete(terminalId)
          const account = phoneAccounts.get(terminalId)
          phoneAccounts.delete(terminalId)
          if (launch === command && isAgentBinary(command) && loadRemoteSettings(app.getPath('userData')).unattendedAgents) {
            safeCommand = sanitizeAgentCommand(command)
          }
          // The launch a browser asked for on an account types the in-app launch's own line for it
          // (the profile variable and then the agent), never the bare binary.
          if (account && launch === command && (command === 'claude' || command === 'codex' || command === 'agy')) {
            safeCommand = remoteAccountLine({ terminalId, agent: command, accountId: account.accountId, shellType: account.shellType, command: safeCommand })
          }
        } else if (mcpCreatedTerminals.has(terminalId)) {
          safeCommand = sanitizeAgentCommand(command)
        }
        // A worker's agent as typed here: what its restart on another account starts again (§9).
        noteWorkerCommand(terminalId, safeCommand)
        writeToTerminal(terminalId, safeCommand + '\r')
      },
      readOutput: (terminalId, lines) => {
        return readOutputTail(terminalOutputBuffers, terminalId, lines)
      },
      terminalSize: (terminalId) => getTerminalSize(terminalId),
      outputOffset: (terminalId) => readOutputFrom(terminalOutputBuffers, terminalId, 0).nextOffset,
      relaunchLock: (terminalId) => relaunchLockReason(terminalId),
      // A prompt's lease on its terminal, from its first key to its Enter (HOLD-C R5 H5-4).
      takeTerminal: (terminalId, ms) => {
        const now = Date.now()
        const lease = takeLease(terminalId, 'submit', now, now + ms)
        return lease ? { held: () => lease.held(), release: () => releaseLease(lease) } : (relaunchLockReason(terminalId, now) ?? 'a switch is already running in this terminal')
      },
      carriedStop: (terminalId) => workerStopCarried(terminalId),
      shellAlone: (terminalId) => terminalShellAlone(terminalId),
      runAndWait: async ({ command, cwd, shell, timeoutMs }) => {
        if (!mcpExecRunner) return { exitCode: -1, output: '[run_and_wait] terminal runner not ready' }
        // stepId only keys the runner's in-flight map, so per-call uniqueness is all it needs.
        const stepId = `mcp-exec-${++mcpExecSeq}`
        const res = await mcpExecRunner.run({
          stepId,
          command,
          shell: shell || mcpExecShell,
          cwd: cwd || process.cwd(),
          // Clamped both ways: an agent-supplied timeout must not be able to pin a PTY open
          // indefinitely, nor round down to something that kills a legitimate build.
          timeoutMs: Math.min(Math.max(timeoutMs ?? 120_000, 1_000), 600_000),
          // visible:false is load-bearing, not a display preference. The runner only appends
          // `exit $?\n` for a non-visible spawn; a visible PTY keeps an interactive shell alive
          // after the command finishes, so onExit never fires and the whole point of this tool —
          // an exit code — would arrive only as a timeout.
          visible: false,
        })
        return { exitCode: res.exitCode, output: res.output, timedOut: res.timedOut }
      },
      testCoverage: ({ file, cwd, startLine, endLine }) => {
        const root = cwd || process.cwd()
        // The same guard the coverage:for-file channel uses. There the path came from git one
        // poll earlier; here it is supplied by an agent, which makes refusing it more important
        // rather than less.
        if (!resolveInsideRepo(root, file)) {
          return { file, hasCoverage: false, hint: 'Path escapes the repository' }
        }
        const cov = readFileCoverage(root, file)
        // Null is the ordinary answer for a repo that has never produced an lcov file, not a
        // fault. Naming the remedy is what stops an agent retrying the same call and then
        // reporting the tool as broken.
        if (!cov) {
          return { file, hasCoverage: false, hint: 'No coverage artifact found (lcov/cobertura/jacoco/clover/go) — run the test suite with coverage enabled first' }
        }
        return { file, hasCoverage: true, ...summarizeCoverage(cov, startLine, endLine) }
      },
      closeTerminal: (terminalId) => {
        killTerminal(terminalId)
        forgetTerminalAccount(terminalId)
        terminalOutputBuffers.delete(terminalId)
        remoteNoteTerminalClosed(terminalId)
        mcpCreatedTerminals.delete(terminalId)
        remoteTerminals.remove(terminalId)
        phoneTerminals.delete(terminalId)
        phoneLaunches.delete(terminalId)
        phoneAccounts.delete(terminalId)
        mainWindow?.webContents.send('mcp:terminal-closed', terminalId)
      },
      // PHONE1645: the phone typed here, so the window's automatic fresh session waits for the user to be away.
      remoteInput: (terminalId) => { mainWindow?.webContents.send('mcp:remote-input', terminalId) },
      writeToTerminal: (terminalId, text) => {
        writeToTerminal(terminalId, text)
        // A prompt the conductor sends a worker is the worker's turn (R4).
        try { noteWorkerInput(terminalId, text) } catch {}
      },
      getFileTree: async (path) => {
        return await listPathEntries(path)
      },
      // Three sequential safeGit calls used to run here, on the thread that pumps every
      // PTY. Agents invoke this, concurrently, from swarm — so a tool the user never
      // touched stalled every terminal for three Windows process spawns (~100ms each).
      // Promise.all over safeGitAsync is the pattern the renderer-facing git handlers in
      // this same file already use; this one was just never converted. Each arm keeps its
      // own catch so a detached HEAD or an empty repo still yields the other two answers.
      // Connected agents may call this without a prompt, in any folder they name, so the
      // repo's own .git/config, hooks and attributes must not run anything. `-c
      // core.fsmonitor=false` alone did not do that: a clean filter and the
      // post-index-change hook still ran on `status`, and log.showSignature with
      // gpg.program on `log`. safeGitAsync now gives every read the read-only prefix and
      // switches the repo's own filter drivers off (gitSafety.ts).
      getGitStatus: async (cwd) => {
        const run = async (args: string[]) => {
          try { return (await safeGitAsync(args, { cwd, timeout: 3000 })).trim() } catch { return '' }
        }
        const [status, recentCommits, branch] = await Promise.all([
          run(['status', '--short']),
          run(['log', '--oneline', '-5']),
          run(['rev-parse', '--abbrev-ref', 'HEAD']),
        ])
        return { status, recentCommits, branch }
      },
      swarmSendMessage: (from, to, type, content) => {
        const validTypes = ['task', 'result', 'question', 'info', 'review'] as const
        if (!validTypes.includes(type as any)) throw new Error(`Invalid message type: ${type}`)
        return sendMessage(from, to, type as typeof validTypes[number], content)
      },
      swarmReadMessages: (terminalId) => {
        return readMessages(terminalId)
      },
      swarmCreateTask: (title, description, createdBy, assignTo) => {
        return createTask(title, description, createdBy, assignTo)
      },
      swarmListTasks: () => {
        return listTasks()
      },
      swarmUpdateTask: (taskId, status, result) => {
        const validStatuses = ['pending', 'in_progress', 'completed', 'failed'] as const
        if (!validStatuses.includes(status as any)) throw new Error(`Invalid task status: ${status}`)
        const task = updateTask(taskId, status as typeof validStatuses[number], result)
        // Mneme reflex: a finished task is an episode to learn from. Fire-and-forget.
        if (status === 'completed' || status === 'failed') void reflectOnTask(task, status, result)
        return task
      },
      swarmListAgents: () => {
        const session = loadSession()
        return session.terminals.map(t => ({ id: t.id, name: t.name, shellType: t.shellType, cwd: t.cwd }))
      },
      memoryWrite: async (input) => {
        try {
          const e = await memoryWrite({
            agentId: input.agentId,
            kind: (input.kind as MemoryEntry['kind']) || 'note',
            content: input.content,
            tags: input.tags,
            taskId: input.taskId,
            project: input.project,
          })
          try { recordMetric({ t: 'write', ts: Date.now(), ok: true, memoryType: e.memoryType }) } catch { /* best effort */ }
          return e
        } catch (writeErr) {
          try { recordMetric({ t: 'write', ts: Date.now(), ok: false }) } catch { /* best effort */ }
          throw writeErr
        }
      },
      memorySearch: async (opts) => {
        const started = Date.now()
        const res = await fillVisible(opts.limit, (limit) => memorySearch({
          query: opts.query,
          limit,
          agentId: opts.agentId,
          kind: opts.kind as MemoryEntry['kind'] | undefined,
          taskId: opts.taskId,
          project: opts.project,
          diversify: opts.diversify, // agent-facing recall is gated + diversified (executeTool defaults it on)
          fuseGraph: opts.fuseGraph, // …and fuses graph-connected neighbours one hop out
          namedIds: true, // 1.63.3: an agent typed this query (the relay's "call memory_search for that id"), so an id in it finds that memory
          lane: 'interactive', // WPA: an agent is waiting on this, so it goes ahead of the host's background work
        }), (rows) => visibleNotes(rows, opts.project), SEARCH_READ)
        // Capture latency BEFORE the readiness probe (a second memory-process RPC) so the probe's
        // round-trip does not inflate the recall-latency SLI.
        const ms = Date.now() - started
        try {
          // The embedder lives in the memory utilityProcess since v1.26.0, so main's
          // localEmbedder.isEmbedderReady() is ALWAYS false here — reading it booked every agent
          // recall as a keyword fallback even while the child returned a real semantic hit, so the
          // dashboard read "Embedding model: down" over a healthy brain. Ask the CHILD, via the same
          // proxied embeddingsReady() the UI recall path uses.
          const ready = await embeddingsReady()
          recordMetric({ t: 'recall', ts: Date.now(), hits: res.length, topScore: res[0]?.score ?? 0, path: ready ? 'vector' : 'keyword', ms })
          recordMetric({ t: 'embed', ts: Date.now(), available: ready })
        } catch { /* metrics are best-effort */ }
        // In-flow corrections apply on the READ path, not by rewriting the store: a memory
        // the user just retracted has to stop reaching agents on the very next recall, and
        // waiting for a re-index would mean the wrong fact gets used again in the same
        // session it was corrected in. Retracted entries are dropped; amended ones carry
        // the replacement text; demoted ones keep their place in the list but not their rank.
        // 1.55.0: with "let general notes help in other projects" on, a project-scoped search is also handed up to two
        // reference / feedback / user notes from another project, after its own results (claudeNotesShare.ts).
        const served = await withBorrowedNotes(applyCorrections(res), {
          // Not to a caller that asked for something narrower than notes: one agent's memories, one kind, one task's.
          enabled: getShareNotesAcrossProjects() && !opts.agentId && !opts.kind && !opts.taskId,
          project: opts.project ? normalizeProjectSlug(opts.project) : '',
          query: opts.query,
          limit: opts.limit,
          search: async (o) => applyCorrections(await memorySearch({ ...o, lane: 'interactive' })),
        })
        // Note what the agent actually received, not what the store returned: a retracted entry
        // was never served, so an outcome must not be charged to it.
        noteServed(opts.project, served)
        return served
      },
      memoryList: async (opts) => applyEntryCorrections(await fillVisible(opts.limit, (limit) => memoryList({
        limit,
        agentId: opts.agentId,
        kind: opts.kind as MemoryEntry['kind'] | undefined,
        since: opts.since,
        project: opts.project,
        // What an agent should act on: no superseded memory, no suppressed one, no entity stub (each lesson mints a few).
        active: true,
      }), (rows) => visibleNotes(rows, opts.project), LIST_READ)),
      // Behind-the-scenes memory load: agents call this (prompted by the one-line
      // launch pointer) instead of having the digest pasted into the terminal.
      // Current-directory context leads; cross-project hits follow, labeled.
      routePrompt: (opts) => routePrompt(opts),
      // AUTORELAY (1.63.6): the memory hook claims a pane's handoff note at SessionStart, and names its transcript.
      relayHandoff: (terminalId, nonce, sessionId, transcriptPath) => relayMain.claim(terminalId, nonce, sessionId, transcriptPath),
      relayLate: (terminalId, nonce, sessionId) => relayMain.late(terminalId, nonce, sessionId),
      // LEANMODE (1.64.0): the rule while lean mode is on, read from the ledger at each session start.
      leanRule: async () => ((await isLeanModeOnAsync(agentIntegrationPaths())) ? LEAN_RULE : null),
      noteTranscript: (terminalId, sessionId, transcriptPath, started) => relayMain.noteTranscript(terminalId, sessionId, transcriptPath, started),
      memoryPrimer: async (opts) => {
        const project = opts.cwd ? normalizeProjectSlug(opts.cwd) : ''
        const query = (opts.query || '').trim() ||
          (project
            ? `recent work, decisions, conventions, and context for ${project}`
            : 'recent work, key decisions, and conventions')
        // buildContextPrimer returns prose, so the ids it chose are visible only here, in the
        // search it is handed. This is the largest single recall an agent ever gets — leaving it
        // unattributed would mean the loop closes on hand-written queries and not on the context
        // every session actually starts from.
        const notingSearch: typeof correctedSearch = async (args) => {
          const rows = await correctedSearch(args)
          noteServed(project, rows)
          return rows
        }
        const primer = await buildContextPrimer(notingSearch, {
          query,
          limit: opts.limit ?? getPrimerLimit(),
          maxSnippetChars: 600,
          project: project || undefined,
          projectPath: opts.cwd || undefined, // F19: scope precisely by the full cwd (projectKey)
          // The first-prompt primer is only what the prompt asks about: no recent-work lane, and no
          // Lumopolis line (the session-start digest already carried it).
          ...(opts.focused ? {} : { recent: primerRecent, hasWorld: worldPrimerProbe }),
          ...(opts.excludeIds ? { excludeIds: opts.excludeIds } : {}),
        })
        if (opts.focused) {
          try { if (primer) recordMetric({ t: 'inject', ts: Date.now(), tokens: Math.ceil(primer.length / 4) }) } catch { /* best effort */ }
          return { project: project || null, primer }
        }
        // Metacognition + curiosity + identity (P1c/P5): augment the primer with the
        // brain's self-assessed weak spots, open questions worth exploring, and its
        // continuous-identity digest. All no-ops until that state accrues.
        const primerOut = augmentPrimer(primer, {
          competence: competenceSummary(3),
          curiosity: curiosityPrompts(findGaps(competenceRecords()), 2),
          identity: identitySummary(3),
        })
        try { if (primerOut) recordMetric({ t: 'inject', ts: Date.now(), tokens: Math.ceil(primerOut.length / 4) }) } catch { /* best effort */ }
        return { project: project || null, primer: primerOut }
      },
      memoryRelated: async (opts) => applyEntryCorrections(await fillVisible(opts.limit, (limit) => memoryRelated({
        id: opts.id,
        query: opts.query,
        limit,
      }), (rows) => visibleNotes(rows), RELATED_READ)),
      memoryLink: (opts) => memoryLink({ from: opts.from, to: opts.to, relation: opts.relation, createdBy: 'agent' }),
      memoryGraph: async (opts) => applyEntryCorrections(await fillVisible(opts.limit, (limit) => memoryGraphQuery({
        id: opts.id,
        query: opts.query,
        relation: opts.relation,
        depth: opts.depth,
        limit,
      }), (rows) => visibleNotes(rows), GRAPH_READ)),
      memoryFeedback: async (opts) => {
        const helpful = opts.helpful !== false
        try {
          recordMetric({ t: 'feedback', ts: Date.now(), helpful })
          // Cross-agent teaching: a helpful memory authored by a DIFFERENT agent than the
          // one giving feedback is real cross-agent reuse — the teaching-matrix signal.
          // await: un-awaited, `author` is a Promise — never === opts.agentId — so EVERY feedback
          // would book a cross_recall, with "[object Promise]" as the teaching agent.
          if (helpful && opts.agentId) {
            const author = await memorySourceById(opts.id)
            if (author && author !== opts.agentId) recordMetric({ t: 'cross_recall', ts: Date.now(), author, reader: opts.agentId })
          }
        } catch { /* best effort */ }
        return await memoryFeedback({ id: opts.id, helpful: opts.helpful, query: opts.query })
      },
      // `summary` answers about the domain ASKED about. It used to be the fleet-wide warnings
      // digest, so a question about one project could come back warning about another.
      memorySelfcheck: (opts) => ({
        ...assessCompetence(opts.domain),
        summary: describeCompetence(competenceRecords(), opts.domain),
      }),
      memoryPool: async (opts) => {
        // F13: pool over the LESSONS in the full window, not just the newest ~200 rows (which an
        // actively-ingesting brain floods with non-lesson message chunks, hiding real corroboration).
        // poolLessons takes an ARRAY — .map() on the un-awaited Promise would throw.
        const rows = applyEntryCorrections(await memoryLessons(opts.limit ?? 200))
        const lessons = rows.map((m) => ({ id: m.id, source: m.source || m.agentId || 'unknown', content: m.content, memoryType: m.memoryType, importance: m.importance }))
        return poolLessons(lessons, await semanticPoolOptions(rows))
      },
      memoryAnticipate: async (opts) => {
        const q = proactiveQuery(opts.task || '')
        if (!q) return []
        const limit = opts.limit ?? 5
        // F12: over-fetch, THEN filter to procedural/high-importance and cap — otherwise a lesson
        // ranked just below the naive top-`limit` is a false negative and the fleet re-derives it.
        // 1.55.0: this door names no project, so a saved note (importance 0.9) would reach every project: none does unless
        // the user lets general notes help in other projects, and then only the general kinds (claudeNotesShare.ts).
        // The window is of rows an agent may be handed: a crowd of saved notes at the top does not eat it (doorFill.ts).
        const sharing = getShareNotesAcrossProjects()
        const hits = await fillVisible(limit * 8, (window) => correctedSearch({ query: q, limit: window }), (rows) => withoutUnshareableNotes(rows, sharing), SEARCH_READ)
        return hits.filter((h) => h.memoryType === 'procedural' || (h.importance ?? 0) >= 0.6).slice(0, limit)
      },
      memoryConflicts: async (opts) => {
        // Surface cross-agent contradictions over the SAME lesson set memory_pool uses. Read-only.
        // detectConflictsNli uses the conservative heuristic by default and the NLI model only when
        // it's been explicitly enabled + bundled (opt-in, per the learning-soundness rule).
        const lessons = applyEntryCorrections(await memoryLessons(opts.limit ?? 200)).map(toAgentLesson)
        const conflicts = await detectConflictsNli(lessons)
        // Each side carries its memory id: memory_link needs it for the `supersedes` this tool advises.
        return conflicts.map((c) => ({
          a: { id: c.a.id, source: c.a.source, content: c.a.content },
          b: { id: c.b.id, source: c.b.source, content: c.b.content },
        }))
      },
      // Native code graph — structural "what/where" over the repo (complements the semantic
      // "roughly where is X" of memory_search). Read-only queries over the pre-indexed graph.
      codeExplore: (opts) => exploreOrWaiting(opts.query),
      codeCallers: (opts) => codeCallers(opts.name),
      codeCallees: (opts) => codeCallees(opts.name),
      codeImpact: (opts) => codeImpact(opts.name),
      codeSearch: (opts) => codeSymbols(opts.query, opts.limit ?? 50),
      codeLocate: (opts) => locateIssueSites(opts.issue, undefined, opts.limit),
      // In-flow memory correction: the agent (or the user through it) can strike out a
      // wrong recall at the moment it surfaces, instead of filing it for a review pass
      // that never happens. Nothing is deleted — see memoryCorrection.ts.
      memoryCorrect: (opts) => {
        const r = correctMemoryAndDrop({ id: opts.id, kind: opts.kind as 'retract' | 'amend' | 'demote', reason: opts.reason, replacement: opts.replacement })
        // A corrected memory no longer gets to hide what it replaced (mnemeSupersede.ts).
        if (r.ok) void memoryReleaseSupersedes(opts.id).catch(() => { /* best effort; the idle pass releases it too */ })
        return r
      },
      // Governed access to EXTERNAL MCP servers. Termpolis has always published tools to
      // the agents; this is the other direction, and it is the only path by which an
      // upstream server's traffic passes the app's policy, secret scan and audit log.
      gatewayListTools: () => gatewayListTools(),
      gatewayCall: (opts) => gatewayCall(opts),
      retrieveFull: (token: string, ask?: { grep?: unknown; lines?: unknown }) => headroomRetrieveFull(token, ask),
      // Ask a linked computer's agents to do work, and wait for the answer (linkedHost.ts). Safe
      // before the service starts: it then answers, as data, that Linked machines is off.
      linkedMachines: (opts) => linkedToolCall(opts),

      // ── Operator verbs (CLI-only — see McpToolHandlers) ───────────────────────────────
      // A headless run of a hosted CLI, primed with this project's memory. The point of
      // the primer is that a CI job or a git hook starts with everything the app already
      // learned instead of from zero, which is the whole difference between "an agent in
      // a pipeline" and "an agent that has worked here before".
      // The verb is checked at the edge (execRequestFromVerb): an unknown agent is refused and
      // the timeout is clamped to [10 s, 60 min]. runHeadless then refuses a cwd that isn't an
      // existing absolute folder, and runs the agent in it.
      agentExec: async (opts) => await runHeadless(
        execRequestFromVerb(opts),
        {
          deliver: deliverSecondOpinion,
          primer: headlessPrimer,
          remember: async (input) => await memoryWrite({
            agentId: 'headless-exec',
            kind: 'result',
            content: input.content,
            project: input.project,
          }),
        },
      ),

      savingsReceipt: (opts) => {
        if (opts.verify) {
          let parsed: SignedReceipt
          try {
            parsed = JSON.parse(opts.verify) as SignedReceipt
          } catch {
            return { ok: false, error: 'not valid JSON — pass the contents of a receipt file' }
          }
          return { ok: true, verify: checkReceipt(parsed) }
        }
        const receipt = issueReceipt(summarizeUnifiedSavings().cumulative, Date.now())
        return opts.format === 'json'
          ? { ok: true, receipt, text: renderReceiptJson(receipt) }
          : { ok: true, receipt, text: renderReceiptMarkdown(receipt) }
      },

      // Scored recall quality over the brain's OWN memories. Probes are derived from
      // signals already in the data (graph edges, distinctive terms, write-time
      // adjacency), so the benchmark measures this install's real corpus rather than a
      // synthetic set that would drift away from it.
      // The Read hook's outline hint (v1.55.0): the symbols of a large file read whole.
      codeOutline: (opts) => outlineHint(opts, {
        symbols: fileSymbols,
        countLines: async (file) => {
          try {
            // The size alone settles most Reads, so the file is read only when it may be long.
            const { size } = await fsPromises.stat(file)
            if (size > OUTLINE_MAX_FILE_BYTES) return null
            if (size < OUTLINE_MIN_FILE_BYTES) return 0
            return countLinesIn(await fsPromises.readFile(file))
          } catch { return null }
        },
      }),
      recallBench: async (opts) => {
        const limit = Math.min(Math.max(opts.limit ?? 200, 20), 1000)
        // Probe only what search can return: no entity stubs, no superseded memories, and no link whose
        // target is one of them, or the bench reports a regression that is the filter working.
        const entries = await memoryList({ limit, project: opts.project, active: true })
        const listed = new Set(entries.map((e) => e.id))
        const sample = await memoryGraphSample({ limit: Math.min(limit, 300) })
        const links = new Map<string, string[]>()
        for (const edge of sample.edges) {
          if (!listed.has(edge.to)) continue
          const list = links.get(edge.from)
          if (list) list.push(edge.to)
          else links.set(edge.from, [edge.to])
        }
        const memories: BenchMemory[] = entries.map((e) => ({
          id: e.id,
          content: e.content,
          ts: e.ts,
          ...(e.project ? { project: e.project } : {}),
          ...(links.has(e.id) ? { links: links.get(e.id) as string[] } : {}),
        }))
        const probes = buildProbes(memories)
        const result = await runBench(probes, async (query, searchLimit) =>
          await memorySearch({ query, limit: searchLimit, project: opts.project }))
        const verdict = checkRegression(result, loadBenchBaseline())
        // Only ever re-baseline on an explicit request: a bench that rebaselines every
        // run can never report a regression, because each result becomes the new normal.
        const saved = opts.save ? saveBenchBaseline(baselineFrom(result)) : false
        return { ok: true, text: formatBench(result), result, verdict, saved }
      },
    }

    // Point the app log at the profile now that userData exists. Console capture
    // (below, at module scope) has been filling the in-memory ring since load, so
    // startup lines survive into the file the first time anything is written.
    initAppLog(app.getPath('userData'))
    startTypingTrace()
    // The memory passes' counters and the brain's host mode go into the same record (typing.extra.passes and
    // .memoryHost in diagnostics:collect). Read only when a snapshot is asked for: no timer, nothing on a hot path.
    registerMemoryTraceSources(registerTypingTraceSource, { hostMode: memoryHostMode, unavailable: memoryUnavailableInfo })
    // The console helper's counters (EDR2-2: runs, failures, timeouts, missingHelper) as typing.extra.consoleList.
    registerTypingTraceSource('consoleList', () => consoleListCounters())
    initAuditLog(app.getPath('userData'))
    initEventBus(app.getPath('userData'))
    initContextPinStore(app.getPath('userData'))
    // The event-loop governor (1.54.5): background timers that registered with it stand down while the loop is
    // struggling. Started here, stopped at will-quit. Kill switch TERMPOLIS_NO_GOVERNOR=1.
    installLoopGovernor(app)
    // What SHED may pause in the other lanes' files (shedRegistrations.ts lists each and what is never paused). Arrows,
    // so a module a test mocks without these exports is only touched if SHED actually starts.
    registerShedTargets({
      // This process's gates, and the git watch host's (its gates are in its own process).
      setWatchGatesPaused: (paused, opts) => { setWatchGatesPaused(paused, opts); gitWatchHost.setGatesPaused(paused, opts) },
      setMemoryRetryGovernor: (fn) => setMemoryRetryGovernor(fn),
      setClaudeLocatePaused: (paused) => setClaudeLocatePaused(paused),
      setTriggerGitChecksPaused: (paused) => setTriggerGitChecksPaused(paused),
    })
    // Tests only, inert unless NODE_ENV=test, TERMPOLIS_TEST_FORCE_SHED=1 and an unpackaged app: an e2e turns SHED on.
    installForceShed(process.env, app.isPackaged, globalThis as unknown as Record<string, unknown>)
    initMcpGateway(app.getPath('userData'))
    registerMcpIpc(ipcMain)
    registerStuckProcessIpc(ipcMain)

    // The human in the gateway's loop. Without this, `defaultDecision: 'ask'` resolves
    // to deny for want of anyone to ask -- which is how the whole subsystem shipped
    // inert. A modal (rather than a renderer round trip) because the answer gates a
    // call that is already in flight, and because a headless or unfocused window must
    // still fail closed rather than hang: no window, no dialog, throw, deny.
    setGatewayPrompt(async (server, tool, findings) => {
      const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
      if (!win) throw new Error('no window to ask')
      const detail = findings.length
        ? `Its arguments look like they contain: ${[...new Set(findings.map(f => f.label))].join(', ')}.`
        : 'No secrets were detected in its arguments.'
      const { response } = await dialog.showMessageBox(win, {
        type: 'question',
        buttons: ['Deny', 'Allow once', 'Always allow'],
        defaultId: 0,
        cancelId: 0,
        title: 'MCP tool request',
        message: `An agent wants to call "${tool}" on the MCP server "${server}".`,
        detail,
      })
      // Remembering writes a rule, so the next identical call never reaches this dialog.
      if (response === 2) setGatewayPolicy(remember(getGatewayPolicy(), server, tool, 'allow'))
      return response === 0 ? 'deny' : 'allow'
    })
    initMemoryCorrections(app.getPath('userData'))
    initSessionCursors(app.getPath('userData'))
    initReceiptIdentity(app.getPath('userData'))
    initRecallBench(app.getPath('userData'))
    initOutputEconomy(app.getPath('userData'))
    initAiSecurity()
    // The memory settings and the command history are read now, at start-up (the history on the thread pool), so the
    // first Enter and the first memory call of a session do not read a file on the thread that echoes keystrokes.
    initMemorySettings()
    void primeHistory().catch(() => { /* an empty history */ })
    // Back the memory sync-key cache with the OS keychain (safeStorage: DPAPI /
    // Keychain / libsecret) — no native module, ships in the one executable.
    setSafeStorage(safeStorage)
    initAnomalyLog(app.getPath('userData')) // burn-in: capture surprising memory events (incl. this init's)

    // ── Token Headroom: settings + savings-ledger persistence (best-effort) ─────────────────────
    // Guarded per the app.whenReady rule — a bad file must never take the boot down.
    try {
      const hrDir = join(app.getPath('userData'), 'headroom')
      loadSettingsFromDisk(hrDir)
      loadLedgerBaseFromDisk(hrDir)
      // Compressed originals live on DISK from v1.34.0 on. The store used to be memory-only and
      // 192 entries deep, so a busy session evicted its own stashes within minutes and
      // retrieve_full answered "expired" for content that was never actually gone — and a restart
      // took every token with it. Disk-backed + size-capped, they survive both.
      setCcrDir(join(hrDir, 'ccr'))
      let hrFlushTimer: ReturnType<typeof setTimeout> | null = null
      setLedgerFlush(() => { // debounced, async, best-effort — never on the hot path
        if (hrFlushTimer) return
        hrFlushTimer = setTimeout(() => { hrFlushTimer = null; saveLedgerToDisk(hrDir) }, 2000)
      })
      ipcMain.handle('tokenSavings:get-settings', () => ok(getHeadroomSettings()))
      ipcMain.handle('tokenSavings:set-settings', (_e, p) => {
        const next = setHeadroomSettings(p || {})
        try { saveSettingsToDisk(hrDir) } catch { /* best effort */ }
        // Re-tier only when a tier input changed. Pushing next.mode on every save dropped a
        // floor-escalated tier back to the selector's value whenever an unrelated box was ticked.
        const patch = (p || {}) as Record<string, unknown>
        if ('mode' in patch || 'floorControl' in patch) {
          try {
            const wm = next.floorControl ? resolveWireMode(next.mode, summarizeProxySavings().cumulative, getProxyFirstSight()) : next.mode
            setProxyMode(wm)
          } catch { /* proxy honors the new mode live; aggressive default holds if this fails */ }
        }
        try { setProxyDecay(next.prefixDecay) } catch { /* decay stays where it was → never silently turns itself on */ }
        try { setProxyThinkingCap(next.thinkingCap) } catch { /* cap stays where it was → never silently tightens */ }
        // The master switch acts on NEW launches only; a live session keeps the port it was given.
        try { setProxyEnabled(next.wireProxy); if (next.wireProxy) ensureHeadroomProxy() } catch { /* best effort */ }
        return ok(next)
      })
      ipcMain.handle('tokenSavings:get-receipt', () => ok(summarizeHeadroomSavings()))
      // The one honest number: wire proxy + MCP tool compressor, minus retrieve_full give-backs,
      // counted once. The two legacy per-layer handlers stay for back-compat.
      ipcMain.handle('tokenSavings:get-unified-receipt', () => ok(summarizeUnifiedSavings()))
      // How often the model asks for elided text back, by class, and whether eliding it pays.
      ipcMain.handle('tokenSavings:get-elision-health', () => {
        try { return ok(summarizeElisionHealth()) }
        catch (e) { return err((e as Error).message) }
      })
      // The output side of the bill. Separate from the unified receipt on purpose: the
      // receipt reports what was saved, this reports whether the thing believed to be saving
      // it actually is — including the verdict that it is not.
      ipcMain.handle('tokenSavings:get-output-economy', () => {
        try { return ok(outputEconomyReport(getHeadroomSettings().thinkingCap || null)) }
        catch (e: any) { return err(e.message) }
      })
      // A portable, signed receipt. The dashboard number is only convincing to whoever is
      // looking at the dashboard; this one can be pasted into a procurement thread.
      ipcMain.handle('tokenSavings:export-receipt', (_e, opts: { format?: 'markdown' | 'json' } = {}) => {
        try {
          const receipt = issueReceipt(summarizeUnifiedSavings().cumulative, Date.now())
          return ok({ receipt, text: opts.format === 'json' ? renderReceiptJson(receipt) : renderReceiptMarkdown(receipt) })
        } catch (e: any) { return err(e.message) }
      })
    } catch { /* headroom persistence is best-effort */ }

    // ── Headroom compression proxy for Claude Code: ON by default, the user's switch───────────────────────────────────
    // Runs in a utilityProcess (off the main/PTY thread). Claude terminals launch through it via
    // ANTHROPIC_BASE_URL — unless Settings switched it off or the user already routes Anthropic
    // traffic (a base URL, an outbound proxy or a cloud provider; see userRoutingVar). Health-gated AT LAUNCH: if the proxy isn't up, getProxyEnv() returns null and
    // Claude launches DIRECT. A live session is pinned to the proxy port for its lifetime, so a
    // sustained proxy outage would surface transient API errors until the child self-heals — it rebinds
    // the SAME port and maybeRestart() never gives up (backs off, then retries). New launches during an
    // outage always go direct. Net: launch is failure-proof; a live session is self-healing, not immune.
    try {
      const hrProxyDir = join(app.getPath('userData'), 'headroom')
      loadProxyBaseFromDisk(hrProxyDir)
      // The depth curve is fitted to this user's own traffic, so it has to survive relaunches —
      // a curve rebuilt from scratch every launch would sit below MIN_BAND_SAMPLES forever and
      // the advisory would never say anything.
      loadDepthCurveFromDisk(hrProxyDir)
      // One-shot lifetime-meter reset: a `.reset-proxy-totals` file in the headroom dir zeroes the
      // cumulative baseline once on next launch (e.g. after a compression-methodology change), so the
      // reported savedPct reflects the NEW rate instead of a stale blended lifetime average.
      try {
        const resetSentinel = join(hrProxyDir, '.reset-proxy-totals')
        if (existsSync(resetSentinel)) { resetProxyCounters(); saveProxyTotalsToDisk(hrProxyDir); unlinkSync(resetSentinel) }
      } catch { /* best effort */ }
      let hrProxyFlushTimer: ReturnType<typeof setTimeout> | null = null
      setProxyLedgerFlush(() => {
        if (hrProxyFlushTimer) return
        // The output experiment rides the same debounce as the ledger it samples from: the
        // two must never disagree about which requests happened, and one timer guarantees it.
        hrProxyFlushTimer = setTimeout(() => { hrProxyFlushTimer = null; saveProxyTotalsToDisk(hrProxyDir); saveDepthCurveToDisk(hrProxyDir); flushOutputEconomy() }, 3000)
      })
      onProxyResult((r) => {
        try { recordProxyResult(r) } catch { /* best effort */ }
        try { noteProxyResult(r) } catch { /* routing reads what it can */ }
        // v1.59.0: after the ledger, so the depth curve already counts this request.
        try { const offer = depthOfferFor(r); if (offer) mainWindow?.webContents.send('agent:depth-offer', offer) } catch { /* only an offer */ }
      })
      // The result only lands once the upstream response ends, but Claude can call retrieve_full
      // the moment the token streams back — so the originals are committed on the request path too.
      onProxyStash((s) => { for (const st of s.stashes) { try { ccrPut(st.token, st.original, 'proxy', st.meta) } catch { /* best effort */ } } })
      // A route set in Claude Code's own settings.json `env` block counts like one in our env.
      setAgentEnvReader(() => {
        // A blank home leaves claudeDir '', and joined that would read a settings.json
        // relative to wherever Termpolis was started from.
        const { claudeDir } = agentIntegrationPaths()
        if (!isAbsolute(claudeDir)) return null
        const read = readJsonObject(join(claudeDir, 'settings.json'))
        const env = read.kind === 'ok' ? read.value.env : null
        return env && typeof env === 'object' && !Array.isArray(env) ? env : null
      })
      ipcMain.handle('tokenSavings:get-proxy-receipt', () => ok(summarizeProxySavings()))
      // What the proxy is actually doing, as opposed to what Settings asked for: floor control may
      // have raised the tier, and the user's own routing may have sent it aside entirely.
      ipcMain.handle('tokenSavings:get-proxy-status', () => {
        const hs = getHeadroomSettings()
        return ok({
          enabled: isProxyEnabled(), running: isProxyStarted(), healthy: isProxyHealthy(),
          bypassVar: userRoutingVar(), selectedMode: hs.mode, effectiveMode: getProxyMode(),
          selectedFirstSight: hs.firstSightElision, effectiveFirstSight: getProxyFirstSight(),
        })
      })
      const hrProxyEntry = fileURLToPath(new URL('./headroomProxy.js', import.meta.url))
      setProxySpawner(() => createProxyTransport(hrProxyEntry))
      // Carry the user's mode + thinking cap into the proxy child from its very first init
      // (defaults: mode 'aggressive', cap 0 = off). When floor control is on, the ledger — not
      // the selector alone — decides the tier under the Legacy policy (Late leaves it as selected):
      // it escalates if the measured 50% floor isn't holding. Resolved HERE, before the first request, and frozen for the session, because a
      // mid-conversation re-tier would rewrite already-cached history and bust the prompt cache.
      try {
        const hs = getHeadroomSettings()
        let wireMode = hs.mode
        // The first-sight policy is taken once per run, here, and frozen (proxySupervisor): it is
        // pushed before anything is resolved from it. A Settings change takes effect at the next start.
        setProxyFirstSight(hs.firstSightElision)
        if (hs.floorControl) {
          const cum = summarizeProxySavings().cumulative
          wireMode = resolveWireMode(wireMode, cum, getProxyFirstSight())
        }
        setProxyMode(wireMode)
        setProxyThinkingCap(hs.thinkingCap)
        setProxyDecay(hs.prefixDecay)
        setProxyEnabled(hs.wireProxy)
        // Last, and once per launch: which tier this run's proxy uses and from what size it elides.
        logToApp('info', 'main', [describeWireTier(hs.mode, wireMode, hs.floorControl, getProxyFirstSight())])
      } catch { /* defaults hold */ }
      // Switched off → no child at all. Settings starts it the moment the user turns it back on.
      // Its process starts with the other helpers, after the window; a Claude or Codex launch before then waits for its first answer.
      deferredStart.run('the headroom proxy', () => { if (getHeadroomSettings().wireProxy) ensureHeadroomProxy(); else abandonProxyStart() })
    } catch { abandonProxyStart() /* headroom proxy is best-effort; Claude launches direct */ }

    // ── The memory brain starts in ANOTHER PROCESS ────────────────────────────────────────────────
    // initSwarmMemory() blocked THIS thread for ~4,276 ms on a real 475 MB / 90,817-entry store —
    // the thread that paints the window and echoes every PTY keystroke. It now runs in a
    // utilityProcess (memoryHost.ts) and main talks to it over RPC.
    //
    // Deliberately NOT awaited. Awaiting would trade a 4.3 s freeze for a 4.3 s blank screen: the
    // point is that createWindow() happens NOW and the store loads behind it. Calls made before the
    // child reports ready queue on the handshake inside memoryClient rather than failing.
    //
    // The quantization choice rides along in the init message instead of being applied here, because
    // it must be set BEFORE the packed vector array is allocated — and that allocation now happens
    // in the child. (Applying it after would re-run initSwarmMemory: a second full load, every boot.)
    // The settings read is guarded exactly as it was in-process: a corrupt settings file must fall
    // back to exact float32, never take the brain down with it.
    let quantize = false
    try { quantize = getVectorQuantize() } catch { /* fall back to exact floats */ }
    // "Re-read search results" rides along the same way, so the host applies it once its store is up.
    let rerank = true
    try { rerank = getRerankSearch() } catch { /* the default: on */ }
    setMemoryHostSpawner(() => createMemoryHostTransport())
    // 1.65.0: started with the other helpers once the window is up. Announced now, so a call made before that waits
    // for the start instead of being refused.
    announceMemoryHostStart()
    deferredStart.run('the memory host', () => { void startMemoryHost({
      userDataPath: app.getPath('userData'),
      quantize,
      rerank,
    }).then((m) => {
      // Say which side is serving. An in-process fallback is a real regression in launch latency and
      // typing lag, so it must never be silent — this is the line that tells us the child died.
      // Embed the router's examples now, so the first message's decision is as quick as the rest.
      if (m === 'host' || m === 'inproc') void Promise.resolve(app.getPath('userData')).then((d) => routerWarm(d)).catch(() => false)
      if (m === 'host') console.log(`[termpolis][memory] brain is OFF the main thread (mode=${m})`)
      else if (m === 'unstarted') { /* the app quit before the host came up: nothing to report */ }
      else if (m === 'unavailable') console.warn(`[termpolis][memory] UNAVAILABLE — the brain could not start and its store is too large to load on the main thread; retrying in the background (mode=${m})`)
      else console.warn(`[termpolis][memory] FALLBACK — the brain is running ON the main thread (mode=${m}); launch and typing will stall`)
    }).catch((e) => console.error('[termpolis][memory] the brain could not start:', e)) })
    // Memory-at-rest secret scrub. Redact secrets BEFORE a memory is hashed, embedded, or
    // written to disk, so a key sitting in a transcript or an indexed source file never
    // lands in the brain — and can therefore never be recalled back into an agent's context
    // later. Installing this scrubber IS the security boundary: with none installed the
    // store keeps content verbatim, so this call is not optional.
    setMemoryScrubber((content) => {
      if (!getAiSecuritySettings().memoryScrub) return { redacted: content, hitCount: 0 }
      const scan = aiSecurityScan(content)
      if (scan.hitCount > 0) {
        aiSecurityAppend({
          agent: 'memory',
          event: 'memory_scrub',
          hitCount: scan.hitCount,
          notes: scan.hits.map((h) => h.rule).join(','),
        }).catch(() => {})
      }
      return scan
    })
    initCodeGraph(app.getPath('userData'), { rebuild: rebuildInBackground, defer: true }) // native code graph: lists the persisted graphs; they load after the first paint
    // Warm the embedder shortly after startup so the FIRST recall isn't a cold model-load spike (was
    // ~2.8 s in the field). Since v1.26.0 the embedder lives in the memory utilityProcess, so the load
    // is OFF the main thread — it can no longer stall first keystrokes and needn't wait the old ~20 s;
    // warming it early makes recall fast from the first query instead of paying the cold load then.
    setTimeout(() => { warmProbeEmbeddings().catch(() => {}) }, 2500)
    // agy run homes a crash or a quit mid-run left in the temp folder. Async and late, off the startup path;
    // sweepStaleAgyHomes never throws.
    setTimeout(() => { void sweepStaleAgyHomes(AGY_HOME_STALE_MS) }, 30_000)
    // Periodically compact this device's append-only shard once it's mostly dead lines
    // (threshold-gated + non-forced → a no-op until it's worth it), so per-reload parse cost
    // stays bounded as the log grows. Lossless + atomic (compactSelfShard proves the round-trip).
    // It runs in the memory process now, so the compaction itself costs main nothing; the .catch is
    // what keeps a rejected RPC from becoming an unhandled rejection in main.
    setInterval(() => { compactSelfShard().catch(() => { /* best effort */ }) }, 30 * 60 * 1000)
    initCompetence(app.getPath('userData')) // Mneme: load the persistent self-competence store
    initMetrics(app.getPath('userData')) // Memory & Learning dashboard: device-local metrics ledger
    // The audit's other half. What agents recalled and were injected is raised HERE, in main, whose copy of the
    // module was never initialised (the memory host initialises its own), so memory_audit showed only the host's
    // writes. Its own file, merged with the host's on read; counts, ids and kinds only, never a query.
    try { initMemoryAudit(app.getPath('userData'), 'main') } catch { /* best effort: the audit never blocks launch */ }
    initIdentity(app.getPath('userData')) // Mneme: load the continuous-identity store
    // A native fatal (V8 abort, OOM kill) never becomes a JS exception, so the Sentry→GitHub alert —
    // which matches catchable JS errors — files NOTHING: v1.27.4's 3-second crash-loop made the app
    // unusable for hours and opened ZERO issues. You can't catch your own abort, but you can notice it
    // NEXT boot: an uncleared marker means the last session died hard. Reported as a JS-level event,
    // which the existing alert does file.
    // Guarded like the dailyLaunchPing(app.getVersion()) call above, and for the same reason: this is
    // crash reporting, a nicety — it must NEVER be the thing that stops the app launching. (Written
    // unguarded first, it threw on app.getVersion() and took whenReady down with it before
    // startMcpServer ever ran — the cascade the macOS Menu.buildFromTemplate lesson warns about.)
    try {
      const crashMarkerPath = join(app.getPath('userData'), 'last-session.json')
      initCrashWatch({
        readMarker: () => { try { return readFileSync(crashMarkerPath, 'utf8') } catch { return null } },
        // The heartbeat writes this every minute: on the thread pool, not on the thread that echoes keystrokes. Once the
        // app is quitting the write goes straight to disk (the clean-exit mark must land before the process ends).
        writeMarker: (json) => {
          try {
            void offMainFiles.write(crashMarkerPath, json).catch(() => { /* best effort */ })
            if (appQuitting) offMainFiles.flushSync()
          } catch { /* best effort */ }
        },
        now: () => Date.now(),
        version: app.getVersion(),
        pid: process.pid,
        report: (ctx) => recordUncleanExit(ctx),
      })
      // Advances lastSeen so the next boot can report HOW LONG the dead session ran — a ~0s uptime is
      // the crash-loop tell. One tiny JSON write a minute.
      setInterval(() => { try { crashHeartbeat() } catch { /* best effort */ } }, 60_000)
    } catch { /* crash detection unavailable — never block launch over it */ }
    // Not during the launch: it loads a module.
    setTimeout(() => startKeepingInMemory({
      keep: () => loadLaunchSplashModule()?.keep,
      metrics: () => app.getAppMetrics(),
      windowPid: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents.getOSProcessId() : undefined),
      totalMemory: totalmem,
      freeMemory: freemem,
      every: (fn, ms) => setInterval(fn, ms),
      log: (line) => logToApp('info', 'main', [line]),
    }), 10_000)
    initWorkspaceTrust()

    // Auto-feed the memory brain: ingest past AI conversations on a quiet timer
    // (10s after launch, then every 30 min) so it grows itself with no user
    // action. Ingestion is idempotent (content-hash dedup) — steady-state runs
    // only embed genuinely new chunks and are cheap.
    //
    // Each pass is capped (maxChunks) and the ingest loop yields between embeds,
    // so a first index over months of history can't peg the main thread / freeze
    // the UI — it drains as short, responsive bursts (the indexer reschedules a
    // quick follow-up whenever a pass reports more backlog).
    // P4: the watermark, byte budget, time slices, typing gate and pass counters every ingest pass below gets
    // (ingestRuntime). Never blocks launch.
    try {
      configureConversationIngest({
        userData: app.getPath('userData'),
        appVersion: app.getVersion(),
        isLocked: memoryIsLocked,
        paused: () => !getLearnFromConversations(),
      })
    } catch { /* ingest stays what it was */ }
    startIndexer({
      log: (msg) => console.log(`[mneme] ${msg}`), // nobody could see drain mode before: every pass that did something is logged now
      paused: () => !getLearnFromConversations(), // "Learn from conversations" OFF: no timer starts a pass
      quiet: () => whenTypingQuiet(), // nothing starts within 500 ms of a keystroke (capped at 2 s)
      // MEM-F1 backstop: a drain stops after DEFAULT_MAX_DRAIN_PASSES in a row. Under TERMPOLIS_INGEST_FAST=off (or with
      // no runtime) the cap is lifted, as in 1.54.4.
      maxDrainPasses: getIngestRuntime()?.legacy === false ? undefined : Number.POSITIVE_INFINITY,
      // A pass that hit its cap continues with the incremental tier only (ingest, nothing else), not a whole full pass again.
      drainRun: makeDrainRun({
        memory: ingestMemoryDeps,
        isLocked: memoryIsLocked,
        persist: persistMemoryIndex,
        stopped: () => appQuitting,
        ingest: runConversationIngest,
      }),
      run: async () => {
        // LOCKED (Decision 2): no ingest, no lesson recheck, no consolidation, no Weave, no index
        // persist — every one of them either writes to a brain that refuses writes or decides things
        // from a hot window missing everything that can't be decrypted. Nothing is marked done, so the
        // first pass after an unlock picks it all up.
        if (await memoryIsLocked()) return { written: 0 }
        // Pick up entries other machines synced into the shared folder (no-op
        // when cross-machine sync is off).
        try { await reloadMemoryFromSync() } catch { /* best effort */ }
        // The chunk hashes of every delegated session the pass skips, for the linked-history
        // recheck below.
        const delegatedHashes = new Set<string>()
        const stats = await runConversationIngest(
          ingestMemoryDeps(), // F30: backfill legacy project tags each pass (now persisted)
          { maxChunks: 250, stopped: () => appQuitting, onDelegated: (hashes) => { for (const h of hashes) delegatedHashes.add(h) } },
        )
        // "Learn from conversations" went OFF while the pass ran: it ends here, planners included.
        if (stats.stop === 'stopped' && !getLearnFromConversations()) return passResult(stats)
        // 1.55.0: Claude Code's saved notes into shared memory (claudeNotesIngest.ts). The pass checks the switch and the
        // agent-connection consent itself and reads nothing when either is off. Best effort, like the rest of this tick.
        let notesWritten = 0
        let notesMore = false
        try {
          const notes = await runClaudeNotesIngest(claudeNotesDeps())
          warmNotesProjects()
          notesWritten = notes.chunksWritten
          notesMore = notes.truncated
          // An idle pass reads nothing, so it cannot retry a removal that memory being locked left queued: this does.
          if (notes.idle) await finishQueuedRemovals(claudeNotesDeps())
        } catch { /* the next tick tries again */ }
        // Keep the on-disk HNSW graph tracking recent state (no-op if not built).
        try { await persistMemoryIndex() } catch { /* best effort */ }
        // The three once-per-install markers below are asked for and recorded on the thread pool: this pass runs on the
        // main thread, on a timer, and a synchronous look there stalls typing (each is inspected by Defender).
        const recheckMarkerFs = markerFs(fsPromises)
        // Once per install: demote the sessions other computers' jobs left in memory through 1.52
        // (linkedHistoryRecheck.ts). Only after a pass that read every transcript, so it knows
        // every delegated session still on disk; a pass cut short leaves it for the next one.
        if (!stats.truncated) {
          try {
            await recheckLinkedHistory({
              list: (opts) => memoryList(opts),
              edgeKeys: (ids) => edgeKeysIncident(ids),
              delegatedHashes,
              isCorrected: (id) => correctionForMemory(id) !== null,
              demote: (id, reason) => correctMemoryAndDrop({ id, kind: 'demote', reason, by: 'termpolis' }),
              ...recheckMarker(app.getPath('userData'), recheckMarkerFs, join, LINKED_RECHECK_MARKER),
            })
          } catch { /* the store wasn't readable: the next complete pass tries again */ }
        }
        // Once per install: demote the junk lessons the extractor wrote through 1.50.0
        // (mnemeLessonRecheck.ts). A no-op on every later pass.
        try {
          await recheckStoredLessons({
            list: (opts) => memoryList(opts),
            isCorrected: (id) => correctionForMemory(id) !== null,
            demote: (id, reason) => correctMemoryAndDrop({ id, kind: 'demote', reason, by: 'termpolis' }),
            ...recheckMarker(app.getPath('userData'), recheckMarkerFs, join),
          })
        } catch { /* the store wasn't readable: the next pass tries again */ }
        // 1.55.0: and once more, now also judged by the substance gate groundEpisode applies at write time.
        // Its own marker, so a store that already ran the pass above runs this one too.
        try {
          await recheckStoredLessonsV2({
            list: (opts) => memoryList(opts),
            isCorrected: (id) => correctionForMemory(id) !== null,
            demote: (id, reason) => correctMemoryAndDrop({ id, kind: 'demote', reason, by: 'termpolis' }),
            ...recheckMarker(app.getPath('userData'), recheckMarkerFs, join, RECHECK_V2_MARKER, 2),
          })
        } catch { /* the store wasn't readable: the next pass tries again */ }

        // ── The three PURE PLANNERS ───────────────────────────────────────────────────────────────
        // runConsolidation and runWeave are SYNC, and runSummarization hands its deps to a sync
        // planMerges. They call candidates() / simOf() / neighbours() and use the result IMMEDIATELY.
        //
        // The store is out of process, so every one of those is a Promise now. Passing the proxies
        // straight through would hand the planners a Promise where they expect an array (planMerges
        // iterates it → nothing) and a Promise where they expect a number (`sim > threshold` → NaN →
        // false). Consolidation would then either stop working forever or decide to forget the WRONG
        // memories — and the `catch { /* best effort */ }` around it would swallow every trace.
        //
        // So: AWAIT the data first, hand the planner sync closures over the resolved values, let it
        // DECIDE, and apply its decisions afterwards with real awaits and real error handling.
        try {
          const cnow = Date.now()
          // v1.23 C6: ARCHIVE cold chatter (recoverable) instead of memoryDelete (permanent
          // tombstone) — the "rock solid: never silently lose memory" fix. Archived entries leave
          // the hot window but stay recoverable via searchArchive / the deep-search IPC.
          //
          // The SAME limit must go to consolidationCandidates and consolidationSimOf, or the
          // comparator will not know the entries it is asked about (an unknown id scores 0 —
          // exactly what the in-process closure does for a vector-less entry). Fetched together
          // so no other main-process task can slip a write between the two calls and desync the
          // candidate list from the matrix. The pair is hoisted here because BOTH the merge below
          // and the summarization further down consolidate over it.
          const [sumCands, simOf] = await Promise.all([consolidationCandidates(200), consolidationSimOf(200)])

          const decayCands = await consolidationCandidates(500)
          const toArchive: string[] = []
          runConsolidation({
            candidates: () => decayCands,          // resolved data, not a Promise
            // Through v1.46 this was hardcoded `() => 0`. planMerges needs > 0.92 to group
            // anything, so near-duplicate merging was dead code in every build — and the comment
            // that called merge "on-demand" pointed at a path that did not exist. A store fed the
            // same lesson by four agents kept all four forever, and a recall returned that one
            // fact four times instead of four different facts.
            //
            // The comparator only knows the 200-entry summarization window, which is a subset of
            // this 500-entry decay window. That is deliberate and safe: a pair involving an entry
            // outside it scores 0 and is simply never merged. Partial merging, never a false one —
            // and no second O(n²·384) cosine matrix on the idle tick to get it.
            simOf,
            forget: (id) => { toArchive.push(id) }, // COLLECT the decision — do not act in the planner
            now: cnow,
          })
          for (const id of toArchive) {
            try { await memoryArchive(id) } catch { /* best effort — one failure never aborts the pass */ }
          }

          // P2 (summaries): cluster near-duplicates in a bounded window and write a
          // higher-level `summary` node linking them (additive; a no-op when the
          // embedder is unavailable, since it needs real vectors).
          //
          const sumEdges = collectEdges('consolidate')
          await runSummarization({
            candidates: () => sumCands,
            simOf,                          // a sync (a, b) => number, rebuilt in main over the shipped matrix
            write: (i) => bulkWrite(i),     // genuinely async, and runSummarization already awaits it
            link: sumEdges.collect,
            now: cnow,
          })
          await sumEdges.flush()
          auditMemory({ event: 'learn', kind: 'consolidate', detail: 'idle consolidation + summarization pass' }) // WP-E
          // Same idle tick: persist reflection's transcript positions, so a crash costs at
          // most one pass rather than every open session's place in its transcript.
          try { flushSessionCursors() } catch { /* best effort */ }
        } catch { /* best effort */ }

        // v1.23 C4 — The Weave: continuously draw cross-repo analogies + backfill bridge anchors
        // AHEAD OF TIME so the agents reason faster (the connections are already there). Bounded,
        // idempotent, best-effort; runs on this idle tick so it never touches a hot path.
        try {
          const wcands = await weaveCandidates(300)
          // runWeave asks for neighbours(id, k) from INSIDE its loop, once per candidate — 300 RPCs
          // per pass if proxied naively. One batched call instead, keyed by id, with the SAME k
          // runWeave will use (imported, so the two cannot drift).
          const nbrs = await weaveNeighboursBatch(wcands.map((c) => c.id), WEAVE_NEIGHBOUR_K)
          const weaveEdges = collectEdges('weave')
          const backfills: Array<{ id: string; refs: CodeRef[] }> = []
          const weaveStats = runWeave(
            {
              candidates: () => wcands,
              neighbours: (id) => nbrs[id] ?? [], // sync closure over the pre-fetched neighbourhood
              link: weaveEdges.collect,
              // The CODE graph stays in main and is still synchronous — leave it alone.
              resolveCode: (names, projectKey) => resolveCodeRefs(names, projectKey),
              backfillCodeRefs: (id, refs) => { backfills.push({ id, refs }) },
            },
            { maxPerPass: 200, neighbourK: WEAVE_NEIGHBOUR_K },
          )
          // B2: the Weave used to run silently, so "is the graph actually being drawn?" had no
          // answer short of dumping the store. `considered` without `minted` is the shape that
          // matters — it means the miner spent its whole 200-edge budget re-proposing edges that
          // already exist, which is exactly the failure the novelty check in addMemoryEdge fixes.
          lastWeaveStats = weaveStats
          if (weaveStats.minted > 0 || weaveStats.considered > 0) {
            console.log(`[mneme] weave: considered ${weaveStats.considered}, minted ${weaveStats.minted} (bridge ${weaveStats.bridged}, code ${weaveStats.codeAnalogies}, knowledge ${weaveStats.knowledgeAnalogies}, explains ${weaveStats.explains})`)
          }
          // Deferring the backfill is behaviour-identical: weaveCandidates returns a fresh
          // PROJECTION, so a codeRefs write never reached the objects this pass reasons over anyway
          // (the explains miner reads e.codeRefs off the projection), and weaveNeighbours ranks by
          // vector, which a codeRefs patch does not touch.
          for (const b of backfills) {
            try { await backfillCodeRefs(b.id, b.refs) } catch { /* best effort */ }
          }
          await weaveEdges.flush()
        } catch { /* best effort */ }
        // Supersession: a newer agent-written decision / fact / lesson that restates, contradicts or
        // explicitly replaces an older one gets a `supersedes` edge, so recall stops returning the
        // replaced one (mnemeSupersede.ts). Runs entirely in the memory process; one round trip.
        try {
          const sup = await memorySupersedePass({ batch: 100, max: 200, exclude: correctedMemoryIds() })
          if (sup.minted > 0) console.log(`[mneme] supersede: considered ${sup.considered}, minted ${sup.minted}`)
        } catch { /* best effort */ }
        const result = passResult(stats)
        return { ...result, written: result.written + notesWritten, more: result.more || notesMore }
      },
      // Fast tier (#2 live-session lag): every 90s, ingest ONLY transcripts touched
      // in the last 10 min — i.e. the ACTIVE session — so its new turns become
      // searchable via memory_search within seconds instead of waiting the full
      // 30-min pass. The freshness stat-filter keeps this cheap even with hundreds
      // of past sessions on disk (it stats, not re-reads, the cold ones).
      fastIntervalMs: 90_000,
      fastRun: async () => {
        if (await memoryIsLocked()) return { written: 0 } // see run: nothing is marked done while LOCKED
        const stats = await runConversationIngest(
          ingestMemoryDeps(), // F30: backfill legacy project tags each pass (now persisted)
          // F16: the fast pass re-reads the ACTIVE session — emit only sealed chunks so a
          // growing trailing partial doesn't deposit a superset duplicate every 90s.
          { maxChunks: 250, freshSinceTs: Date.now() - 10 * 60_000, chunkOptions: { sealedOnly: true }, stopped: () => appQuitting },
        )
        // "Learn from conversations" went OFF while the pass ran: nothing more is done on its behalf.
        if (stats.stop === 'stopped' && !getLearnFromConversations()) return passResult(stats)
        try { await persistMemoryIndex() } catch { /* best effort */ }
        return passResult(stats)
      },
    })

    // Sensitive-file-read watcher: subscribe to agent tool_call events from
    // the transcript watchers and surface a banner + audit entry when the
    // agent autonomously reads a high-risk file (.env, *.pem, ~/.aws/*, ...).
    // The file's already been read by the time we see the event — this is
    // an after-the-fact alert so the user can add the path to .claudeignore
    // (or equivalent) before the next session.
    try {
      subscribeSensitiveReads((ev: SensitiveReadEvent) => {
        try {
          aiSecurityAppend({
            agent: ev.agent || 'unknown',
            event: 'sensitive_file_read',
            terminalId: ev.terminalId,
            notes: ev.rule + ':' + ev.tool + ':' + ev.source + ':' + ev.filePath.slice(0, 200),
          }).catch(() => {})
        } catch {}
        try {
          mainWindow?.webContents.send('terminal:sensitive-file-read', {
            id: ev.terminalId,
            agent: ev.agent,
            tool: ev.tool,
            rule: ev.rule,
            label: ev.label,
            filePath: ev.filePath,
            source: ev.source,
            ts: ev.ts,
          })
        } catch {}
      })
    } catch {}

    // Push events to the renderer (live feed)
    subscribeEvents((event: AgentEvent) => {
      try { mainWindow?.webContents.send('agentActivity:event', event) } catch {}
      // Auto-ingest swarm messages/results into shared memory so other agents
      // can RAG-retrieve context without re-running the same tools.
      try {
        if ((event.kind === 'message' || event.kind === 'tool_result') && event.summary) {
          memoryWrite({
            agentId: event.terminalId || event.agentType || 'unknown',
            kind: event.kind === 'message' ? 'message' : 'result',
            content: event.summary,
            tags: [event.agentType].filter(Boolean) as string[],
            ...(event.taskId && { taskId: event.taskId }),
          }, BULK).catch(() => { /* ignore */ })
        }
      } catch { /* ignore */ }
    })
    mcpServer = startMcpServer(mcpHandlers)

    // ── Workflow Orchestrator: deterministic local automation engine ──
    // Deps are built from the SAME substrate the app already trusts: managed
    // PTYs (terminalManager), the agent-status heuristic, and the in-process
    // MCP handlers. Wrapped in try/catch per the app-boot rule so a wiring
    // fault can never fatal `whenReady`.
    try {
      const wfFs = { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync: atomicWriteText, appendFileSync, rmSync } as unknown as WorkflowFsLike
      // v1.54.5: the sidebar lists the workflows of the ACTIVE terminal's project, and arms its triggers, on every `cd`
      // and tab switch; both read on the thread pool. TERMPOLIS_SYNC_WORKFLOW_LIST=1 brings back the 1.54.4 synchronous
      // reads (the kill switch).
      const wfListFs = process.env.TERMPOLIS_SYNC_WORKFLOW_LIST === '1'
        ? undefined
        : { exists: nodeAsyncFs.exists, readText: nodeAsyncFs.readText, readdir: (d: string) => fsPromises.readdir(d) }
      // `prepare`: what opening a terminal looks up (the folder, the shell integration script, the bundled tools) is asked
      // on the thread pool before the spawn, as terminal:create does for a click: a workflow step, an agent step and an
      // agent's run_and_wait each open a terminal, and none of them may stall the thread that echoes the user's typing.
      const wfSpawn = { spawnTerminal, writeToTerminal, killTerminal, prepare: (exe: string, cwd: string) => prepareSpawn(cwd, exe), relaunchLock: (id: string) => relaunchLockReason(id) }
      // Command steps store a logical shell TYPE ('bash'|'powershell'|...).
      // node-pty needs a concrete executable — bare 'bash' throws "File not
      // found" on Windows — so resolve the type to a real path before spawning.
      // Agent steps launch CLIs (claude/codex/agy) that are NOT shell types, so
      // they keep the plain, unresolved spawn.
      // Fall back to the platform's default shell TYPE when a Command step's
      // chosen shell can't be spawned in this environment (e.g. a CI runner
      // that can't posix_spawn `/bin/bash`). Matches getDefaultShell's
      // preferredByOs so the fallback is a shell the OS is guaranteed to have.
      const wfDefaultShellType = (({ darwin: 'zsh', linux: 'bash', win32: 'powershell' }) as Record<string, string>)[process.platform] ?? 'bash'
      const wfCommandSpawn = {
        ...wfSpawn,
        defaultShell: wfDefaultShellType,
        // The shell TYPE becomes a real executable here, so the lookups are made for the executable that will run.
        prepare: (exe: string, cwd: string) => prepareSpawn(cwd, resolveShellExecutable(exe)),
        spawnTerminal: (id: string, exe: string, cwd: string, onData: (s: string) => void, extraPaths?: string[], extraEnv?: Record<string, string>, onExit?: (code: number) => void, prep?: SpawnPrep) =>
          spawnTerminal(id, resolveShellExecutable(exe), cwd, onData, extraPaths, extraEnv, onExit, prep),
      }
      const wfTerminal = makeTerminalRunner(wfCommandSpawn)
      // Same runner, same PTY plumbing, same exit-code semantics for the run_and_wait MCP tool.
      mcpExecRunner = wfTerminal
      mcpExecShell = wfDefaultShellType
      const wfAgentLaunch: Record<'claude' | 'codex' | 'gemini', string> = { claude: 'claude', codex: 'codex', gemini: 'agy' }
      const wfAgent = makeAgentRunner(
        wfSpawn,
        (out: string, name?: string) => detectAgentStatus(out, name || 'claude'),
        (agent) => wfAgentLaunch[agent],
      )
      // Through the same rate limits and audit log as an agent's call (mcpServer.ts): a looping
      // workflow must not be the one way past either.
      const wfTools = makeToolInvoker(mcpHandlers, executeToolForWorkflow)
      // Trigger supervisor: arms schedule/gitCommit/gitPush/fileWatch workflows
      // and drives them through the SAME startRun the Run button uses. Created
      // before the IPC so it can be handed the change callbacks, and given
      // startRun afterwards (the two reference each other).
      let wfStartRun: ((cwd: string, id: string, opts?: { scope?: WorkflowScope }) => { ok: boolean; done?: Promise<void>; error?: string }) | null = null
      const wfTriggers = new TriggerSupervisor({
        fs: wfFs,
        fsAsync: nodeAsyncFs, // the tick reads git refs on the thread pool, and writes its state there too
        readBytes: (p: string) => readFileSync(p),
        listFs: wfListFs,
        // Scoped (scopedWatch.ts): nothing under .worktrees, node_modules, .termpolis ... reaches this thread.
        watch: scopedTriggerWatch(fsWatch, (msg) => console.warn(msg)),
        setTimer: (fn, ms) => setTimeout(fn, ms),
        clearTimer: (t) => clearTimeout(t as NodeJS.Timeout),
        now: Date.now,
        isTrusted: (cwd: string) => { try { return isWorkspaceTrusted(cwd) } catch { return false } },
        // Global workflows arm in every watched project, not just the one they
        // were authored in.
        globalDir: app.getPath('userData'),
        fire: (cwd, id, reason, scope) => {
          const r = wfStartRun?.(cwd, id, { scope })
          if (!r?.ok) console.warn(`[workflow] trigger (${reason}) could not start ${id}: ${r?.error ?? 'no runner'}`)
          return r?.done
        },
        log: (m) => console.log(m),
      })
      const wfIpc = registerWorkflowIpc(ipcMain, () => mainWindow, {
        fs: wfFs,
        fsAsync: wfListFs,
        gitFsAsync: wfListFs ? nodeAsyncFs : undefined,
        onWorkflowsChanged: (cwd, scope) => { if (scope === 'global') wfTriggers.rearmAll(); else wfTriggers.rearm(cwd) },
        onWatchProject: (cwd) => wfTriggers.watchProject(cwd),
        engine: { runWorkflow: wfRun, cancelRun: wfCancel },
        isTrusted: (cwd: string) => { try { return isWorkspaceTrusted(cwd) } catch { return false } },
        newRunId: () => randomUUID(),
        userDataDir: app.getPath('userData'),
        // A run's record goes to the thread pool (a run a file-watch trigger started can finish while the user types).
        appendHistory: (dir: string, run: WorkflowRun) => { void offMainFiles.append(join(dir, `${run.workflowId}.jsonl`), JSON.stringify(run) + '\n').catch(() => { /* history is best-effort */ }) },
        makeDeps: (emit, runId) => ({ terminal: wfTerminal, agent: wfAgent, tools: wfTools, timer: realTimer, now: Date.now, newRunId: () => runId, emit }),
      })
      wfStartRun = wfIpc.startRun
      // The home store is always watched: it's the fallback project the sidebar
      // shows before any terminal exists, so triggers saved there must arm too.
      // Before arming it, sweep out any demo workflows a screenshot/demo run
      // left behind in the home store — once per version, so a fresh install or
      // an upgrade cleans up and ordinary launches do nothing.
      oncePerVersion(app.getPath('userData'), app.getVersion(), wfFs, () => {
        cleanupDemoWorkflows(homedir(), wfFs, undefined, (m) => console.log(m))
      })
      // Arm every project the last session had open, not just the home store.
      // The sidebar registers a project when you look at it, which is too late
      // for a cron saved in a project you don't click into this launch.
      // Only the session READ is guarded — a broken session file must still
      // leave the home store armed, which sessionProjectCwds guarantees.
      let wfSession: SessionLike = null
      try {
        wfSession = loadSession()
      } catch (e) {
        console.warn('[workflow] could not read the saved session:', (e as Error)?.message)
      }
      for (const c of sessionProjectCwds(wfSession, homedir())) wfTriggers.watchProject(c)
      wfTriggers.start()
      app.on('before-quit', () => { try { wfTriggers.stop() } catch { /* shutting down anyway */ } })
      console.log(`[workflow] orchestrator IPC registered (${wfTriggers.armedCount} trigger(s) armed)`)

      // Learning signals. deriveOutcome has graded 'git-commit' and 'test-run' since the
      // competence layer shipped, but nothing emitted them for ordinary work done in a
      // terminal, so every domain sat at attempts:0 forever. Started here because this is
      // where the session + git plumbing the two watchers need is already resolved.
      //
      // A commit made through the app's own git UI is credited twice: once inline at the
      // ipcMain 'git:commit' handler and once when the poller sees HEAD move. Both are
      // ok:true, so the overlap inflates a positive count and can never flip a verdict —
      // not worth cross-module suppression state. Terminal commits, the case this exists
      // for, are credited exactly once.
      try {
        startLearningSignals({
          openProjects: () => { try { return sessionProjectCwds(loadSession(), homedir()) } catch { return [] } },
          cwdForTerminal: (id) => { try { return loadSession().terminals.find((t) => t.id === id)?.cwd ?? null } catch { return null } },
          normalizeProject: normalizeProjectSlug,
          emit: recordWorkOutcome,
          subscribe: subscribeEvents,
          fs: { existsSync, readFileSync },
          fsAsync: nodeAsyncFs, // the poll reads git on the thread pool
          readBytes: (rp: string) => readFileSync(rp),
        })
        app.on('before-quit', () => { try { stopLearningSignals() } catch { /* shutting down anyway */ } })
      } catch (e) {
        console.warn('[learning] signal watchers could not start:', (e as Error)?.message)
      }
    } catch (wfErr) {
      console.error('[workflow] failed to register orchestrator IPC', wfErr)
    }
    // Write token to a file so AI agents can discover it. On Windows the
    // 0o600 mode is a no-op, so writeSecureFile also applies an NTFS ACL
    // restricting the file to the current user.
    //
    // Guarded because everything below it in this callback — the port file, Remote, Linked
    // machines, agent integration, the global hotkeys — would otherwise die with it. A token file
    // that can't be written costs agents their MCP connection; it must not cost the rest.
    //
    // replaceIfLocked: the token is new every launch, so a token file an older Termpolis locked
    // this user out of is granted back, deleted and written afresh; the new file drops any other
    // account that old ACL let in.
    const tokenPath = join(app.getPath('userData'), 'mcp-token')
    try {
      const tokenWrite = writeSecureFile(tokenPath, getMcpAuthToken(), { replaceIfLocked: true })
      if (!tokenWrite.aclApplied) {
        console.warn(`[mcp-token] ACL not applied on ${tokenPath}: ${tokenWrite.aclError}`)
      }
      console.log(`MCP token written to: ${tokenPath}`)
    } catch (e) {
      console.error(`[mcp-token] could not write ${tokenPath}:`, (e as Error)?.message)
    }
    // Write the actual port (may differ from 9315 if port was taken).
    // awaitMcpPortBound resolves when server.listen succeeds on any of the
    // 5 candidate ports — unlike the old setTimeout(500, ...) this can't race.
    const portPath = join(app.getPath('userData'), 'mcp-port')
    awaitMcpPortBound().then((boundPort) => {
      const portWrite = writeSecureFile(portPath, String(boundPort), { replaceIfLocked: true })
      if (!portWrite.aclApplied) {
        console.warn(`[mcp-port] ACL not applied on ${portPath}: ${portWrite.aclError}`)
      }
      console.log(`MCP port written to: ${portPath} (port ${boundPort})`)
    }).catch((err) => {
      console.error(`[mcp-port] Failed to bind MCP server, port file not written: ${err.message}`)
    })

    // ── Remote access (phone companion) ──
    // Started after the port binds, not beside startMcpServer: the bridge serves a
    // phone by calling the same MCP handlers this app exposes locally, so a port
    // it cannot reach makes it a bridge to nothing. Nothing is spawned unless the
    // user turned remote on -- `start()` reads the setting and returns.
    //
    // The secret key crosses exactly one boundary, main -> bridge child, because
    // `safeStorage` does not exist in a utilityProcess. It never reaches the
    // renderer: everything pushed there is rebuilt from an allowlist.
    awaitMcpPortBound().then((boundPort) => {
      // ── Linked machines ──
      // Started just BEFORE Remote: the one bridge carries both, and Remote's start() asks
      // `linkedInit` straight away. Loaded first, the bridge comes up once with both features'
      // rooms instead of coming up for phones and being restarted a moment later for links.
      // Delegated jobs run headless with the same deliver and primer as `termpolis exec`, and
      // deliberately without `remember`: text another machine asked for must never become a
      // later run's primer here. For the same reason the agent's CLI is told not to save the
      // session wherever it can be (`noPersist`).
      //
      // While another computer's job runs here, the system must not idle-sleep under it, nor
      // macOS put the app in App Nap: a sleeping machine drops off the relay. 'prevent-app-suspension'
      // still lets the display sleep. One blocker, held by id; powerSaveBlocker is read only when
      // called, never at load.
      let sleepBlocker: number | null = null
      // The latest job notification per linked computer: a newer one from the same computer
      // replaces it rather than stacking, and holding it keeps its click handler alive.
      const linkedNotices = new Map<string, Notification>()
      try {
        startLinkedHost({
          userDataDir: app.getPath('userData'),
          version: app.getVersion(),
          sendStatus: (status) => { try { mainWindow?.webContents.send('linked:status-changed', status) } catch { /* window gone */ } },
          sendEvent: (event) => { try { mainWindow?.webContents.send('linked:event', event) } catch { /* window gone */ } },
          runHeadless: (req) => runHeadless(req, { deliver: deliverSecondOpinion, primer: headlessPrimer, linkedJobMcp, noPersist: linkedNoPersist }),
          agentsInstalled: async () => {
            const found = await detectInstalledAgents()
            return { claude: found.claude === true, codex: found.codex === true, gemini: found.gemini === true }
          },
          // Every prompt and answer that crosses between two computers is screened for
          // credentials on both, and what was found goes to the AI Security audit log.
          screenSecrets: aiSecurityScreen,
          // ...and a job's summary has every possible one taken out before the job history
          // keeps it or a notification shows it.
          maskSecrets: aiSecurityMask,
          audit: (entry) => aiSecurityAppend(entry),
          // While a job another computer started runs here, the MCP key in mcp-token (which that
          // job can read) reaches only the read-only tools.
          holdMcp: holdForLinkedJob,
          keepAwake: (on) => {
            if (on && sleepBlocker === null) sleepBlocker = powerSaveBlocker.start('prevent-app-suspension')
            else if (!on && sleepBlocker !== null) {
              const id = sleepBlocker
              sleepBlocker = null
              powerSaveBlocker.stop(id)
            }
          },
          // A job another computer started here. Windows needs the AppUserModelId set at the top
          // of this file; Linux without a notification daemon reports no support, and gets none.
          // A click opens Settings ▸ Linked machines, where the job can be stopped.
          notifyJob: (notice) => {
            if (!Notification.isSupported()) return
            linkedNotices.get(notice.tag)?.close()
            const toast = new Notification({ title: notice.title, body: notice.body })
            toast.on('click', () => {
              // Brought forward first, so the pane opens where the user is looking. A window that
              // has gone away (null, or destroyed) throws on the way, and the click opens nothing.
              try {
                const win = mainWindow as BrowserWindow
                if (win.isMinimized()) win.restore()
                win.show()
                win.focus()
                win.webContents.send('linked:show')
              } catch { /* window gone */ }
            })
            linkedNotices.set(notice.tag, toast)
            toast.show()
          },
        })
      } catch (e) {
        // Same rule as Remote below: a wiring fault must not fatal `whenReady`. Linked machines
        // is off in that run, and every channel and the agent tool say so.
        console.error(`[linked] failed to start: ${(e as Error).message}`)
      }
      // Its process starts with the other helpers, after the window (deferredBoot.ts): at once when they already have.
      deferredStart.run('the remote bridge', () => { try { startRemoteBridgeHost({
          userDataDir: app.getPath('userData'),
          mcpPort: boundPort,
          // Its own key, never on disk: the one in mcp-token is limited while a linked job runs.
          mcpToken: getMcpBridgeKey(),
          sendStatus: (status) => { try { mainWindow?.webContents.send('remote:status-changed', status) } catch { /* window gone */ } },
          sendEvent: (event) => { try { mainWindow?.webContents.send('remote:event', event) } catch { /* window gone */ } },
          readOutput: (terminalId, fromOffset) => readOutputFrom(terminalOutputBuffers, terminalId, fromOffset),
          terminalSize: (terminalId) => getTerminalSize(terminalId),
          readRecent: (terminalId) => {
            if (!terminalOutputBuffers.has(terminalId)) return null
            const screen = liveScreen(terminalOutputBuffers, terminalId)
            return {
              output: readOutput(terminalOutputBuffers, terminalId),
              name: terminalDisplayName(terminalId),
              ...replayContext(terminalId, 0),
              ...(screen ? { screen } : {}),
            }
          },
          createTransport: realBridgeTransport,
          // Asked at every bridge start and crash respawn: answered from memory, synchronously.
          linkedInit: () => linkedInitForRemote(),
          // "Start over" covers the links too: forgotten before the bridge comes back and asks.
          linkedStartOver: () => linkedStartOverForRemote(),
          // What a phone's list shows, so every badge on it stays current, not just the open one.
          listTerminalIds: () =>
            remoteTerminals.merge(loadSession().terminals.map(t => ({ id: t.id, name: t.name, shellType: t.shellType, cwd: t.cwd }))).map(t => t.id),
        }) } catch (e) {
        // A wiring fault here must not fatal `whenReady` -- the app-boot rule. Remote
        // is off in that run and every channel says so; the terminal still works.
        console.error(`[remote] failed to start: ${(e as Error).message}`)
      } })
    }).catch(() => { /* the port failure is already reported above */ })

    // Agent integration (Claude Code, Codex, Gemini CLI) is consent-gated. agentIntegrationManager
    // writes into an agent's config only after the user connects the agents (onboarding, the
    // one-time review, or Settings ▸ Agent integration). Boot runs the one-time cleanups of what
    // older versions wrote without asking, then re-applies the connection if there is one.
    const adapterPath = agentAdapterPath()

    // Preflight — if the adapter file isn't on disk, EVERY Claude Code session
    // will silently fail to register the Termpolis MCP server, and the
    // conductor will bypass the swarm. Logging this loudly on startup turns
    // a silent packaging bug into a visible one.
    if (!require('fs').existsSync(adapterPath)) {
      const msg = `[FATAL] MCP stdio adapter not found at ${adapterPath} — the swarm conductor will have NO MCP tools. Check electron-builder extraResources config.`
      console.error(msg)
      try {
        const Sentry = require('@sentry/electron/main')
        Sentry.captureMessage?.(msg, 'error')
      } catch {}
    }

    // Portable SessionStart memory hook — ships alongside the adapter. Claude Code gets it only
    // when the user connected the agents and left the memory hook on.
    const hookPath = agentHookPath()
    if (!require('fs').existsSync(hookPath)) {
      console.warn(`[memory-primer] SessionStart hook not found at ${hookPath} — deterministic memory recall will be disabled for new Claude sessions (non-fatal).`)
    }

    writeConductorMcpConfig()

    for (const c of bootAgentIntegration(agentIntegrationRuntime()).changes) {
      console.log(`[agents] ${c.agent}: ${c.action} ${c.what} (${c.file})${c.error ? ` — ${c.error}` : ''}`)
    }

    // Global hotkeys. On Windows/Linux these are Win+Shift+T / Win+Shift+S; on macOS `Super` is Cmd
    // and Cmd+Shift+T/S belong to other apps, so appMenu.globalHotkeys hands mac a non-conflicting
    // Ctrl+Alt combo instead. register() returns false if the OS already owns the combo (common for
    // Super+Shift on GNOME/KDE) — log it rather than fail silently.
    const hotkeys = globalHotkeys(process.platform)
    if (!globalShortcut.register(hotkeys.newTerminal, () => {
      if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore()
        mainWindow.focus()
        mainWindow.webContents.send('global:new-terminal')
      }
    })) console.log(`Global hotkey ${hotkeys.newTerminal} unavailable (already registered by the OS)`)

    if (!globalShortcut.register(hotkeys.toggleSwarm, () => {
      if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore()
        mainWindow.focus()
        mainWindow.webContents.send('global:toggle-swarm')
      }
    })) console.log(`Global hotkey ${hotkeys.toggleSwarm} unavailable (already registered by the OS)`)
    // The end of launch work that runs before this thread can let the window's page load (see startupTiming.ts).
    startupTimer.mark('init')
  })

  // How far teardown got, so the `will-quit` watchdog below can name the step it stalled on. Under
  // e2e each step also goes to stderr as it is reached: a quit that stalls where no JS runs any more
  // takes the watchdog down with it, and then the last line printed is the only record of where.
  let shutdownStage = 'idle'
  const shutdownStep = (stage: string): void => {
    shutdownStage = stage
    if (process.env.NODE_ENV === 'test') console.error(`[shutdown] ${stage}`)
  }
  // OF-1b: the memory host's stop, started at before-quit and waited for at will-quit (null: nothing to wait for).
  let memoryHostGoing: Promise<void> | null = null
  // The linked host's stop writing its last job-history lines, the same way: started at before-quit (or by
  // window-all-closed, whose promise the call here gets back) and waited for at will-quit (null: nothing to wait for).
  let linkedHostGoing: Promise<void> | null = null
  app.on('before-quit', () => {
    appQuitting = true
    shutdownStep('start')
    // FIRST: this is a clean shutdown, so the next boot must not report it as a crash. Everything
    // below can throw; the marker must be cleared regardless.
    try { markCleanExit() } catch { /* best effort */ }
    try { globalShortcut.unregisterAll() } catch { /* best effort */ }
    try { killAll() } catch { /* best effort */ }
    shutdownStep('terminals')
    try { clearSensitiveReadCount() } catch {}
    try { detachAllWatchers() } catch {}
    try { stopRepoWatches() } catch {}
    // The git watch host is told to close its watches and killed; main never waits on it (watchClient.ts). Its
    // events would otherwise keep FIRING into teardown: three git processes and a send() to a dying webContents each.
    try { gitWatchHost.shutdown() } catch {}
    shutdownStep('watchers')
    try { shutdownEventBus() } catch {}
    try { stopIndexer() } catch {}
    // How far reflection got into each transcript. Losing this doesn't lose memory, but it
    // makes the next launch re-read every open session from turn zero.
    try { flushSessionCursors() } catch {}
    // Command history is written in the background and debounced, so a quit can land
    // between the last Enter and its flush. This is the one place a blocking write is
    // correct: there is no event loop left to await on.
    try { flushHistorySync() } catch {}
    shutdownStep('history')
    // Stop the memory process. The store's own lines are on disk before each write's RPC resolves, but the audit and
    // correction lines its calls queued on its thread pool are not (OF-1b): the host finishes those first and is killed
    // after, within a bound (memoryClient MEMORY_HOST_DRAIN_MS). Started here, so it runs beside the rest of the teardown;
    // will-quit holds the quit until it is done.
    try { memoryHostGoing = stopMemoryHost() } catch {}
    // Stop the Lumopolis world process, if a world was ever asked for. Worlds are saved atomically, so nothing is lost.
    try { worldClient.dispose() } catch {}
    // Jobs a linked computer started here stop with the app, as do calls waiting on one.
    // Before the bridge: a job's cancellation is the last thing it reports.
    try { linkedHostGoing = stopLinkedHost() } catch {}
    // Ask the bridge to close its relay rooms before the process goes. A seat is
    // exclusive -- the relay answers a second desktop socket for the same room
    // with 409 -- so a killed child leaves the next launch racing its timeout.
    try { stopRemoteBridgeHost() } catch {}
    // The agent runs still going, before the host that started them goes: on Windows its going would end only each
    // run's PowerShell wrapper, and leave no way to find the agent under it. will-quit says the rest.
    try { secondOpinionRuns.stopAll() } catch { /* shutting down anyway */ }
    // Reap the spawn host and latch it off. The latch is the point: the git dot and the status bar
    // are still polling as the window goes, and without it the next poll forks a REPLACEMENT host
    // out of a process that is trying to exit.
    try { shutdownProcHost() } catch {}
    // The terminal host goes too: killAll above already asked it to end every shell, and its going ends any left.
    try { shutdownPtyHost() } catch {}
    try { shutdownAnswerHost() } catch {}
    try { voiceClient.release() } catch {}
    try { brainClient.release() } catch {}
    shutdownStep('hosts')
    try { stopProxy() } catch { /* ignore */ }
    try { saveProxyTotalsToDisk(join(app.getPath('userData'), 'headroom')) } catch { /* ignore */ }
    try { saveDepthCurveToDisk(join(app.getPath('userData'), 'headroom')) } catch { /* ignore */ }
    shutdownStep('proxy')
    if (mcpServer) {
      try { stopMcpServer(mcpServer) } catch { /* already down */ }
      mcpServer = null
    }
    shutdownStep('mcp')
    // What the thread-pool writers (offMainFiles) still hold goes to disk now: the one synchronous flush the app is allowed.
    try { offMainFiles.flushSync() } catch { /* shutting down anyway */ }
    shutdownStep('queued writes')
  })
  // The force-exit that ends a stalled shutdown lives in `window-all-closed` — and Electron never
  // emits that event for a quit we asked for. Cmd/Ctrl+Q, the menu, an update restart and
  // Playwright's app.close() all go through app.quit(), which closes the windows and jumps straight
  // to `will-quit`. So the net has to be armed here too, or one stray handle hangs the quit forever
  // with no window left to show for it. `will-quit` is the right place rather than `before-quit`:
  // it only fires once the quit is really happening, so a close the user cancels never arms this.
  // Set once will-quit has waited for the shells, or for the memory host, so the quit it re-issues goes straight through.
  let terminalsReaped = false
  let memoryHostWaited = false
  let linkedHostWaited = false
  // QUITOVERRUN: a quit will-quit held must still end if the quit it re-issues never comes back. Every wait is capped
  // (memory host and shells 2 s, job history 1 s), and the quit after them gets the 5 s below: 7 s from the first
  // will-quit. unref'd, and cleared when the re-issued quit arrives, so the quit's own 5 s takes over from there --
  // and an update's install-on-quit, which runs at 'quit' after that, is never under this one.
  const QUIT_HELD_BOUND_MS = 7000
  let quitHeldBound: ReturnType<typeof setTimeout> | null = null
  app.on('will-quit', (event) => {
    // Everything this quit waits for, gathered in one pass: one preventDefault, and app.quit() re-issued once, after all of it.
    const waits: Array<Promise<unknown>> = []
    if (!terminalsReaped && process.platform !== 'win32' && runningShellCount() > 0) {
      // Every shell has to be gone, and its exit delivered, before Node tears down. node-pty
      // waits on each shell from a thread of its own, and reports the exit by calling into JS.
      // A shell that exits DURING teardown makes that call fail: it throws (Napi::Error), the
      // process aborts, and on Linux CI the abort then hung in the crash handler with the main
      // thread blocked on a pipe write -- the e2e app.close() hang. One that never exits holds
      // the teardown open forever instead. So: wait here, SIGKILL whatever is left after a
      // second, and quit for real once they're all reported. (Windows: ConPTY, which neither
      // waits nor calls back like this.)
      terminalsReaped = true
      shutdownStep('terminals exiting')
      waits.push(whenTerminalsExit())
    }
    // OF-1b: the memory host finishing its writes, on every platform. Bounded in memoryClient, so a hung host cannot hold the quit.
    if (!memoryHostWaited && memoryHostGoing) {
      memoryHostWaited = true
      shutdownStep('memory host finishing its writes')
      waits.push(memoryHostGoing)
    }
    // The job history's last lines (a cancelled job, the refusals still being counted), on every platform. Bounded in
    // linkedHost (LINKED_LOG_DRAIN_MS), so a disk that never answers cannot hold the quit. Waited for beside the
    // others: every wait here is already running, so the quit takes the longest of them, not their sum.
    if (!linkedHostWaited && linkedHostGoing) {
      linkedHostWaited = true
      shutdownStep('linked job history')
      waits.push(linkedHostGoing)
    }
    // Edits the watcher took in within the last minute (CODE_SAVE_MS), bounded with the rest by QUIT_HELD_BOUND_MS.
    // Null the second time round: the watchers stopped in before-quit, so no new edit waits.
    const graphSaves = flushCodeGraphSaves()
    if (graphSaves) {
      shutdownStep('code graph saves')
      waits.push(graphSaves)
    }
    if (waits.length > 0) {
      event.preventDefault()
      if (!quitHeldBound) {
        quitHeldBound = setTimeout(() => {
          console.error(`[shutdown] stalled after "${shutdownStage}" — forcing exit`)
          try { markCleanExit() } catch { /* best effort */ }
          process.exit(0)
        }, QUIT_HELD_BOUND_MS)
        quitHeldBound.unref?.()
      }
      // Re-issued from a task of its own, never from the microtask that settles the waits: Electron runs the microtask
      // queue as the will-quit emit returns, while Browser::Quit still counts the app as quitting and so ignores a quit.
      // Waits that had all finished before will-quit fired (a slow window close) settle right there, and that quit was lost.
      void Promise.allSettled(waits).finally(() => {
        setImmediate(() => {
          shutdownStep('re-quit issued')
          app.quit()
        })
      })
      return
    }
    if (quitHeldBound) {
      clearTimeout(quitHeldBound)
      quitHeldBound = null
    }
    shutdownStep('windows closed')
    // A Second Opinion or `termpolis exec` run still going would outlive the app and keep
    // spending tokens: on Windows the agent runs under a PowerShell wrapper, outside the job
    // that takes the wrapper down with the proc host. before-quit stopped every run it found; this
    // ends any started since, which run from main now that the host is gone. stopAll is
    // synchronous, because the app exits right after this handler returns. It is bounded per
    // run, not in total: each run's taskkill has its own timeout (SYNC_TASKKILL_TIMEOUT_MS), so
    // several runs still going can hold quit for that long each. It goes before the watchdog: a
    // timer can't interrupt it anyway, and it shouldn't use up the watchdog's 5s.
    try { secondOpinionRuns.stopAll() } catch { /* shutting down anyway */ }
    // A sign-in the sheet left running (the hidden session's CLI and its tree) ends with the app.
    try { endAccountSignIns() } catch { /* shutting down anyway */ }
    // A world's labelling run (claude -p) on macOS and Linux leads a detached process group, which
    // outlives the proc host and the app. before-quit's shutdownProcHost sent it SIGTERM; whatever
    // is left gets SIGKILL now (process.kill(-pid) only, nothing spawned). Windows: nothing to do, the
    // run is in the proc host's kill-on-close job and ends with it.
    try { endProcHostGroupsNow() } catch { /* shutting down anyway */ }
    shutdownStep('agent runs')
    if (process.env.NODE_ENV === 'test') {
      // What Node still holds open. After `quit` no JS runs, this watchdog included, and Node's
      // own teardown waits on every request still in flight before the process can exit.
      const open: Record<string, number> = {}
      for (const kind of process.getActiveResourcesInfo()) open[kind] = (open[kind] ?? 0) + 1
      console.error(`[shutdown] still open: ${JSON.stringify(open)}`)
      for (const request of describeInflight()) console.error(`[shutdown] in flight: ${request}`)
    }
    const watchdog = setTimeout(() => {
      console.error(`[shutdown] stalled after "${shutdownStage}" — forcing exit`)
      // A forced exit is still a deliberate one: without this the next boot files it as a crash.
      try { markCleanExit() } catch { /* best effort */ }
      process.exit(0)
    }, 5000)
    // unref so the watchdog itself never holds open a shutdown that is going fine.
    watchdog.unref?.()
  })
  // The last JS that runs. A process still alive after this line is stuck in native teardown.
  app.on('quit', (_event, exitCode) => shutdownStep(`quit (exit code ${exitCode})`))
  // `before-quit` above misses the shutdowns we don't initiate — an OS session end and a
  // termination signal — and each of those would otherwise be filed as a phantom native crash
  // (Sentry ELECTRON-D / #20). Neither is one.
  installCleanExitGuards({
    onSessionEnd: (handler) => {
      onSessionEnd = handler
      mainWindow?.on('session-end', handler)
    },
    onSignal: (signal, handler) => { process.on(signal as NodeJS.Signals, handler) },
    quit: () => app.quit(),
  })
  app.on('window-all-closed', () => {
    // Arm the last-resort exit BEFORE any teardown. Every line below is a chance to throw, and all
    // of them sit between here and the `app.quit()` that actually ends the process — so one throw
    // strands a main process with no windows and no way out, which is invisible to a user (they
    // closed the window; it looks shut) and hangs e2e teardown on app.close() for its full timeout.
    // 5s is far clear of a normal shutdown, which exits ~500ms after the app.quit() below.
    let stage = 'start'
    if (process.platform !== 'darwin') {
      const watchdog = setTimeout(() => {
        console.error(`[shutdown] stalled after "${stage}" — forcing exit`)
        // A forced exit is still a deliberate one: without this the next boot files it as a crash.
        try { markCleanExit() } catch { /* best effort */ }
        process.exit(0)
      }, 5000)
      // unref so the watchdog itself never delays a shutdown that is going fine.
      watchdog.unref?.()
    }
    try { killAll() } catch { /* shutting down anyway */ }
    stage = 'terminals'
    try { clearSensitiveReadCount() } catch {}
    try { detachAllWatchers() } catch {}
    try { shutdownEventBus() } catch {}
    // macOS keeps the app running in the Dock with no window, and `activate` only makes a new
    // window -- nothing would start these three again. So there they live until the app quits:
    // `before-quit` stops all of them, and every quit (Cmd+Q, the Dock, an update restart,
    // Playwright's app.close()) is app.quit(), which emits it. Stopped here, a Mac whose window was
    // closed would drop offline to its linked machines and phones, and its agents would lose MCP.
    if (process.platform === 'darwin') return
    try { stopLinkedHost() } catch {}
    try { stopRemoteBridgeHost() } catch {}
    stage = 'watchers'
    // close() on an already-stopped server throws ERR_SERVER_NOT_RUNNING, and this used to be the
    // one unguarded call standing in front of the exit path.
    if (mcpServer) {
      try { stopMcpServer(mcpServer) } catch { /* already down */ }
      mcpServer = null
    }
    stage = 'mcp'
    app.quit()
    // Force exit — MCP server or PTY processes may keep event loop alive
    setTimeout(() => process.exit(0), 500)
  })
  app.on('activate', () => { if (!mainWindow) createWindow() })
}
