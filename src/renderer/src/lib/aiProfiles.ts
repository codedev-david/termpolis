import { v4 as uuid } from 'uuid'
import type { AIProfile, ShellInfo, ShellType, TerminalSession } from '../types'
import { resolveAgentCommand, testDelay } from './testAgents'
import { getTerminalDefaults, agentTerminalName } from './terminalDefaults'
import { isAutoPrimerEnabled } from '../hooks/useAutoPrimer'
import { autoIndexRepo } from '../hooks/useAutoCodeIndex'
import { useTerminalStore } from '../store/terminalStore'
import { claudeModelArg } from './modelBroker'
import { accountLaunchLine, launchTerminalArgs } from './accountLaunch'
import { launchAccountAsked } from './launchAsk'
import { AUTO_MODEL, catalogForLaunch, defaultModelFor, droppedDefaultNotice, getAgentModelDefaults } from './agentModelDefaults'
import { autoLaunchArgs, carriesModelOrEffort, rememberUnavailable, skippedNotice, unavailableModels, unavailableNotice, watchModelUnavailable } from './autoModel'
import { providerForCommand } from './modelCatalog'
import { setRouteHome } from './messageRoute'
import { markAgentLaunch } from './agentLaunch'
import { untilBaseline } from './launchStall'
import { hostPlatform } from './platform'
import { isShellSafeInstruction, type CodexLaunchContext } from '../../../shared/agentIntegration'
import {
  waitForShellReady, afterCommandDelay, SHELL_READY_CEILING_MS, SHELL_QUIET_MS,
  PROMPT_ECHO_CEILING_MS, PRIMER_WAIT_MS,
} from './launchSequence'
import openaiIcon from '../assets/agents/openai.svg'
import antigravityIcon from '../assets/agents/antigravity.svg'

/** Brand marks for the built-in agents. Font Awesome has no OpenAI or Antigravity glyph,
 *  so these are bundled SVGs; `icon` stays as the fallback for places that only take a class. */
export const AGENT_ICON_IMAGES: Readonly<Record<'codex' | 'gemini', string>> = {
  codex: openaiIcon,
  gemini: antigravityIcon,
}

/** The shell of a built-in profile: the agent's default shell for this system (agentShellType), not one named shell (HOLD-C R8 HC-9).
 *  A profile the user saves names its own shell, and keeps it. */
export const AGENT_SHELL = 'agent-default'

/**
 * The three built-in AI agents. Always rendered first in the sidebar and always
 * mapped to launch shortcuts 1..3, so this order is load-bearing. Gemini launches the
 * Antigravity CLI (`agy`), Gemini's current command-line entry point, hence its name.
 */
export const DEFAULT_AI_PROFILES: AIProfile[] = [
  { id: 'claude', name: 'Claude Code', icon: 'fa-solid fa-robot', command: 'claude', shell: AGENT_SHELL, color: '#D97706' },
  { id: 'codex', name: 'OpenAI Codex', icon: 'fa-solid fa-microchip', iconImage: AGENT_ICON_IMAGES.codex, command: 'codex', shell: AGENT_SHELL, color: '#10B981' },
  { id: 'gemini', name: 'Gemini / Antigravity CLI', icon: 'fa-brands fa-google', iconImage: AGENT_ICON_IMAGES.gemini, command: 'agy', shell: AGENT_SHELL, color: '#4285F4' },
]

/** What the Welcome screen and the launch shortcuts start for a built-in agent id: the sidebar
 *  profile's own name, command and colour, so all three launch the same thing. Gemini's command is
 *  `agy`; these used to type the retired `gemini`, which isn't installed on a current setup. */
export function agentLaunchConfig(id: string): { name: string; command: string; color: string } | null {
  const p = DEFAULT_AI_PROFILES.find((x) => x.id === id)
  return p ? { name: p.name, command: p.command, color: p.color } : null
}

/**
 * The shell an agent of a built-in profile starts in (HOLD-C R8 HC-9). On macOS, zsh: macOS's login shell since Catalina, and its
 * "bash" is /bin/bash 3.2, which never says when it takes a line, so the account switch would refuse every switch of an agent in it.
 * zsh is on every macOS Termpolis runs on, so it is zsh too before the shell list has landed; bash only where zsh is missing.
 * Elsewhere bash, as before: Git Bash on Windows where it is installed.
 */
export function agentShellType(availableShells: ShellInfo[]): ShellType {
  if (navigator.platform.startsWith('Mac') && (availableShells.length === 0 || availableShells.some(s => s.type === 'zsh'))) return 'zsh'
  return resolveShellType('bash', availableShells)
}

/** The shell the Welcome screen's agent buttons and the launch shortcuts start their agent in: PowerShell on Windows, as before, and
 *  the built-in profiles' shell everywhere else (agentShellType), so macOS gets zsh there too (HOLD-C R8 HC-9). */
export function welcomeShellType(availableShells: ShellInfo[]): ShellType {
  return navigator.platform.startsWith('Win') ? 'powershell' : agentShellType(availableShells)
}

export function resolveShellType(profileShell: string, availableShells: ShellInfo[]): ShellType {
  if (profileShell === AGENT_SHELL) return agentShellType(availableShells)
  const available = availableShells.map(s => s.type)
  if (profileShell === 'bash') {
    // On Windows, prefer gitbash if available
    if (navigator.platform.startsWith('Win') && available.includes('gitbash')) return 'gitbash'
    if (available.includes('bash')) return 'bash'
  }
  if (available.includes(profileShell as ShellType)) return profileShell as ShellType
  // Fallback to first available shell
  return available[0] ?? 'bash'
}

export interface LaunchAgentDeps {
  availableShells: ShellInfo[]
  addTerminal: (t: TerminalSession) => void
  setLaunchingAgent: (name: string | null) => void
  /** Launch on this account (the sidebar's Launch on ▸); else on the agent's preferred one. */
  accountId?: string
  /** v1.55.0 Auto: what the user typed in "What's the task?". Routes the model and effort, and
   *  becomes the session's first prompt. Ignored unless the Claude default is Auto. */
  task?: string
  /** Lumopolis Build it: launch in this folder (the user picked it in Build it), with no folder dialog. */
  cwd?: string
  /** Lumopolis Build it: the session's first prompt, whatever the model default (Claude only, like task). */
  prompt?: string
}

/** v1.58.0: does a Codex command choose its own endpoint, provider or profile? Then it is launched as it is. */
export function codexCommandRoutes(command: string): boolean {
  return /openai_base_url|model_provider|chatgpt_base_url|(^|\s)--oss(\s|$)|(^|\s)(--profile|-p)(=|\s|$)/.test(command)
}

const CODEX_BASE_URL_RE = /^http:\/\/127\.0\.0\.1:\d{1,5}\/termpolis-codex\/[\w-]{1,128}\/backend-api\/codex$/

/**
 * Canonical AI-agent launch flow, shared by the sidebar click and the keyboard
 * launch shortcuts. Prompts for a directory, spawns the shell, seeds Claude's
 * project memory invisibly via --append-system-prompt-file when available (Codex:
 * `-c developer_instructions`), then types the launch command.
 */
export async function launchAgentProfile(profile: AIProfile, deps: LaunchAgentDeps): Promise<void> {
  // The terminal is added launch-pending (agentLaunchPending). A launch that ends before its
  // command is typed, refused or thrown, leaves it a plain shell: marked failed here, in a finally,
  // so useAutoPrimer's gate stays shut instead of opening on the agentCommand that was recorded.
  const launch: { id: string | null; typed: boolean } = { id: null, typed: false }
  try {
    await launchAgentProfileSteps(profile, deps, launch)
  } finally {
    if (launch.id && !launch.typed) markAgentLaunch(launch.id, 'failed')
  }
}

async function launchAgentProfileSteps(
  profile: AIProfile,
  deps: LaunchAgentDeps,
  launch: { id: string | null; typed: boolean },
): Promise<void> {
  const { availableShells, addTerminal, setLaunchingAgent } = deps
  // Prompt user to pick a project directory (Build it has picked one already)
  let cwd = deps.cwd
  if (!cwd) {
    const dirRes = await window.termpolis.pickDirectory()
    if (!dirRes.success || !dirRes.data) return // user cancelled
    cwd = dirRes.data
  }
  setLaunchingAgent(profile.name)
  const id = uuid()
  const shellType = resolveShellType(profile.shell, availableShells)
  // Claude Code launches through the Headroom compression proxy (on by default): signal main
  // to inject ANTHROPIC_BASE_URL. Main owns the proxy env and launches direct when the proxy is
  // switched off, unhealthy, or the user already routes Anthropic traffic elsewhere.
  const isClaude = profile.id === 'claude' || profile.command.trim().toLowerCase().startsWith('claude')
  const isCodex = profile.id === 'codex' || profile.command.trim().toLowerCase().startsWith('codex')
  // The account it launches on, first: its proxy step-aside, folder trust and Codex prepare are
  // that account's profile's. None for an agent with no accounts, and every call is today's.
  // (Asked first, in a sheet, when it is the preferred account that is out of usage and another is free.)
  const picked = await launchAccountAsked(profile.command, deps.accountId)
  if (picked.cancelled) {
    setLaunchingAgent(null)
    return
  }
  const accountId = picked.accountId
  const onAccount: [] | [string] = accountId ? [accountId] : []
  // Auto (v1.55.0): the Claude default picks model and effort from the task. Decided now, so main
  // can give an Auto session's subagents Sonnet. A profile's pinned model, or a command that names
  // its own model, effort or conversation, keeps Auto out entirely.
  const resolvedCommand = resolveAgentCommand(profile.command)
  const auto = (isClaude || providerForCommand(resolvedCommand) === 'claude')
    && !claudeModelArg(profile.model)
    && getAgentModelDefaults().claude === AUTO_MODEL
    && !carriesModelOrEffort(resolvedCommand)
  // Watched for usage limits for its whole life (R6): main marks it so for the agent's hooks.
  const terminalArgs = launchTerminalArgs(accountId, profile.command)
  // v1.58.0: a Codex launch may run through the proxy, which picks each message's effort. A command with
  // no effort of its own is an Auto terminal (routed freely); one that sets `model_reasoning_effort` is
  // routed down from that effort and never above it (MODELHOME). One that picks its own endpoint, provider
  // or profile (codexCommandRoutes) bypasses the proxy and is launched as it is. Claude terminals are
  // routed from their home in main (messageRouter.ts), not here.
  const codexRoute = isCodex && !isClaude && !codexCommandRoutes(resolvedCommand)
  const res = auto
    ? await window.termpolis.createTerminal(id, shellType, cwd, undefined, isClaude, terminalArgs[0], terminalArgs[1], true)
    : codexRoute
      ? await window.termpolis.createTerminal(id, shellType, cwd, undefined, false, terminalArgs[0], terminalArgs[1], !/model_reasoning_effort/.test(resolvedCommand), true)
      : await window.termpolis.createTerminal(id, shellType, cwd, undefined, isClaude, ...terminalArgs)
  if (!res.success) {
    setLaunchingAgent(null)
    alert(`Failed to open terminal: ${res.error}`)
    return
  }
  // The pane appears the moment its shell exists. It used to wait for the memory recall below,
  // which has no floor on how long it takes: a busy brain held a new pane off screen for up to
  // two minutes (116 s in this machine's own log). launchPrimed is set later, before the command
  // is typed, which is the only point anything reads it. Until the command is typed the terminal
  // holds only its shell: agentLaunchPending keeps useAutoPrimer's gate shut till then.
  addTerminal({
    id,
    name: agentTerminalName(profile.name, cwd),
    color: profile.color,
    shellType,
    cwd,
    ...getTerminalDefaults(),
    agentCommand: profile.command,
    ...(accountId ? { agentAccountId: accountId } : {}),
    launchPrimed: false,
    agentLaunchPending: true,
  })
  launch.id = id
  // Claude: seed project memory invisibly at launch via a system-prompt file
  // (--append-system-prompt-file) instead of typing a visible primer into the
  // terminal. The prepare call is the relevance gate — it returns null when
  // there's no saved memory for this project, in which case we launch bare.
  // The other agents get the slim typed pointer via useAutoPrimer on detection.
  let launchCommand = resolvedCommand
  // Judged on the command as the user configured it, before any primer arguments are appended, so
  // text inside those can never read as a flag. Settings › General › Default Models.
  const baseCommand = launchCommand
  const project = cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || ''
  const label = project || 'this project'
  // The agent's own list, for checking a saved Codex or Antigravity default against. Asked for now
  // so it overlaps the shell wait; a launch with no such default saved makes no call at all.
  const catalogPromise = catalogForLaunch()

  // START the recall now; do NOT await it yet. It used to sit in front of the shell wait, so its
  // whole duration was added to the launch — usually ~275 ms, but the tail is long (a 24 s recall
  // sits in this machine's own metrics). Running it alongside the shell wait costs nothing and
  // removes that tail from the critical path entirely.
  type PrimerOutcome = { file: string; count: number } | 'failed' | 'slow' | null
  const recall: Promise<PrimerOutcome> = isClaude && isAutoPrimerEnabled()
    ? (async () => {
        try {
          const query = project
            ? `recent work, decisions, conventions, and context for ${project}`
            : 'recent work, key decisions, and conventions'
          // For the account the agent launches on: main seeds only one the user connected (R17). Nothing
          // is added when there is no account, so a user who added none sees the same call as before.
          const primerRes = accountId
            ? await window.termpolis.memoryPreparePrimerFile(query, cwd, accountId)
            : await window.termpolis.memoryPreparePrimerFile(query, cwd)
          if (primerRes?.success && primerRes.data?.file) {
            return { file: primerRes.data.file, count: primerRes.data.count }
          }
          // The recall call FAILED (brain unreachable / error) — make the silent
          // failure visible instead of pretending nothing was available (#1).
          if (primerRes && !primerRes.success) return 'failed'
          return null // succeeded, nothing relevant — launch bare, no notice
        } catch {
          return 'failed' // the recall call threw — surface it rather than dropping recall (#1)
        }
      })()
    : Promise.resolve(null)
  // ...and never waits on it for more than PRIMER_WAIT_MS. The file it builds only points the
  // session at memory_primer, so a launch that goes ahead without it is the same as one with no
  // saved memory: the SessionStart hook and useAutoPrimer still bring memory in. A late answer is
  // dropped (main sweeps its file within minutes).
  let primerTimer: ReturnType<typeof setTimeout> | undefined
  const primerPromise: Promise<PrimerOutcome> = Promise.race([
    recall,
    new Promise<PrimerOutcome>((resolve) => { primerTimer = setTimeout(() => resolve('slow'), PRIMER_WAIT_MS) }),
  ]).finally(() => clearTimeout(primerTimer))

  // Codex parity. Codex takes no system-prompt flag, so the same instruction rides on its command
  // line for this one session (`-c developer_instructions=…`); nothing is written into the
  // project. The prepare call runs on EVERY Codex launch, whatever the primer setting, because it
  // also removes the note older versions wrote into `<cwd>/AGENTS.md`. Overlapped for the same
  // reason as the recall.
  const codexPromise: Promise<CodexLaunchContext | null> = isCodex
    ? (async () => {
        try {
          const r = await window.termpolis.memoryPrepareCodexContext(cwd, ...onAccount)
          return r?.success && r.data ? r.data : null
        } catch {
          return null // launch bare
        }
      })()
    : Promise.resolve(null)

  // Pre-approve the folder in Claude Code's own config so its workspace-trust dialog never
  // renders — only once the user connected the agents, and never for the home folder or a drive
  // root (main decides and otherwise writes nothing). Overlapped with the recall and the shell
  // wait — it is a small local file write —
  // but AWAITED before the command is typed, because the seed only counts if it is on disk
  // before Claude reads it. See src/main/claudeTrust.ts for why typing Enter is not the answer.
  const claudeTrusted: Promise<void> = isClaude
    ? (async () => { try { await window.termpolis.claudeTrustWorkspace(cwd, ...onAccount) } catch { /* dialog handler covers it */ } })()
    : Promise.resolve()

  // Started HERE, next to the recall, so the two overlap. Replaces a blind 4 s sleep with the
  // condition it stood for — the shell has spoken and gone quiet — keeping that 4 s as a ceiling.
  const shellReady = waitForShellReady({
    terminalId: id,
    subscribe: (cb) => window.termpolis.onTerminalData(cb),
    quietMs: testDelay(SHELL_QUIET_MS),
    ceilingMs: testDelay(SHELL_READY_CEILING_MS),
  })

  const primer = await primerPromise
  const codex = await codexPromise
  if (primer === 'failed') {
    useTerminalStore.getState().setMemoryNotice(`⚠️ Memory recall unavailable for "${label}" this session`)
  } else if (primer === 'slow') {
    useTerminalStore.getState().setMemoryNotice(`⏱️ Memory recall was slow for "${label}", so Claude started without it`)
  } else if (primer) {
    const fileArg = primer.file.replace(/\\/g, '/')
    launchCommand = `${launchCommand} --append-system-prompt-file "${fileArg}"`
    // Before the command is typed, so useAutoPrimer (which acts once Claude shows up) sees it.
    useTerminalStore.getState().updateTerminal(id, { launchPrimed: true })
    // Claude's priming is invisible (system-prompt file + SessionStart hook),
    // so surface HOW MUCH recall was injected — otherwise a working memory load
    // looks like nothing happened (#1 observable recall). Auto-dismisses (App.tsx).
    const n = primer.count
    useTerminalStore.getState().setMemoryNotice(`🧠 Loaded ${n} ${n === 1 ? 'memory' : 'memories'} for "${label}"`)
  }
  // The instruction is typed into the user's shell, so it goes on only if it is still the plain
  // text main promised: no quote, `$`, backtick or `%` that a shell would act on.
  const codexText = codex?.developerInstructions
  if (codexText && isAutoPrimerEnabled() && isShellSafeInstruction(codexText)) {
    launchCommand = `${launchCommand} -c "developer_instructions='${codexText}'"`
  }
  // Main hands back the proxy URL only when it may be used (proxy healthy, routing on, no endpoint of the user's own).
  const codexBaseUrl = codexRoute ? res.data?.codexBaseUrl : undefined
  if (codexBaseUrl && CODEX_BASE_URL_RE.test(codexBaseUrl)) {
    launchCommand = `${launchCommand} -c "openai_base_url='${codexBaseUrl}'"`
  }
  if (codex?.agentsMdCleaned) {
    useTerminalStore.getState().setMemoryNotice(codex.agentsMdCleaned === 'file-deleted'
      ? `🧹 Deleted AGENTS.md in "${label}": it held only the memory note older Termpolis versions wrote`
      : `🧹 Removed the memory note older Termpolis versions wrote into AGENTS.md in "${label}"`)
  }
  // Model selection, most specific first: the profile's own pinned model (Claude), else the
  // General › Default Models choice for this agent, else nothing (the agent's own default).
  // A Claude command is one however it is spelled (`C:\tools\claude.exe`): the pin and the default
  // must agree about that, or a pin would lose to a default that reads the command more carefully.
  const pinnedModel = isClaude || providerForCommand(baseCommand) === 'claude' ? claudeModelArg(profile.model) : ''
  let routed: ReturnType<typeof autoLaunchArgs> | null = null
  let homeArg = ''
  if (pinnedModel) {
    launchCommand = launchCommand + pinnedModel
    homeArg = pinnedModel
  } else if (auto) {
    routed = autoLaunchArgs(deps.task, baseCommand, unavailableModels(accountId))
    launchCommand = launchCommand + routed.modelArg + routed.effortArg
    if (routed.skipped) useTerminalStore.getState().setMemoryNotice(skippedNotice(routed.skipped))
  } else {
    const model = defaultModelFor(baseCommand, await catalogPromise)
    launchCommand = launchCommand + model.arg
    homeArg = model.arg
    if (model.dropped) useTerminalStore.getState().setMemoryNotice(droppedDefaultNotice(baseCommand, model.dropped))
  }
  // MODELHOME: a Claude terminal not on Auto starts on this model (its home), and the router only steps
  // simple messages down from it. With no model added (the agent's own default, or a command that names
  // its own), main learns the home from the session's first request instead.
  const home = / --model (\S+)/.exec(homeArg)?.[1]
  if (home && !auto && (isClaude || providerForCommand(baseCommand) === 'claude')) setRouteHome(id, home)
  // The pane was added before any of this; what Auto picked joins it now, for the agent header.
  if (routed?.decision && routed.modelArg) useTerminalStore.getState().updateTerminal(id, { routed: routed.decision })
  // Deterministically index the picked repo for EVERY agent (Claude/Codex/Gemini) — the
  // folder was chosen explicitly, so don't wait on cwd-tracking (agent TUIs don't emit OSC 633).
  // Deduped against the per-terminal effect, and it surfaces a "🧭 Code graph: N symbols" notice.
  void autoIndexRepo(cwd)
  // These timers fire seconds after the call returns. In unit tests jsdom may
  // tear down before they run — guard each writeToTerminal call so a gone-away
  // window doesn't raise an unhandled exception.
  const writeIfAlive = (data: string) => {
    if (typeof window === 'undefined' || !window.termpolis?.writeToTerminal) return
    window.termpolis.writeToTerminal(id, data)
  }
  // The no-op newline that used to precede the command was removed in v1.38.0 on the reasoning that
  // waiting for the shell to go quiet is the same guarantee, obtained rather than assumed. It is
  // not. Going quiet proves the shell has FINISHED SPEAKING; it does not prove the shell is yet
  // READING. Between those two moments the first byte we type is dropped on the floor — Git Bash
  // under ConPTY reliably eats it — and with the command typed first, the byte lost is the `c` of
  // `claude`:
  //
  //   ~/repos/termpolis $ laude --append-system-prompt-file "…/primer-c2db4f68….txt"
  //   bash: laude: command not found
  //
  // The primer was built and the file was written; the launch died on a missing first character.
  // So the sacrificial newline is back, and it is now the ONLY thing that byte can be. It is also
  // no longer followed by a blind 500 ms: we wait for the shell to ECHO it, which is the first
  // positive proof that input is being consumed rather than discarded. If nothing comes back, the
  // newline itself was the swallowed byte — the case this exists for — and the short ceiling lets
  // the command through regardless.
  // Main builds the line on the account, now that the command is whole: with no accounts, the
  // command itself. Refused, nothing is typed.
  const firstPrompt = (auto ? deps.task : undefined) ?? deps.prompt
  const built = firstPrompt !== undefined
    ? await accountLaunchLine(id, shellType, launchCommand, profile.command, accountId, undefined, firstPrompt)
    : await accountLaunchLine(id, shellType, launchCommand, profile.command, accountId)
  if ('refused' in built) {
    useTerminalStore.getState().setMemoryNotice(`⚠️ ${built.refused}`)
    setLaunchingAgent(null)
    return
  }
  if (built.sessionId) useTerminalStore.getState().updateTerminal(id, { agentSessionId: built.sessionId })
  // Windows proves an agent against the console read at its shell's prompt with the shell alone there (HOLD-C R8 H8-7). A quiet spell
  // is no prompt: a PowerShell still starting took the flush Enter and the line ahead of its first prompt, as typeahead (the Windows
  // soak of 46357186073), so no reading was taken at a prompt before the line went, and every announce of the agent was refused. On
  // Windows each of the two writes waits on main's reading too (terminalBaselineReady): the Enter goes at the shell's first prompt,
  // the line at the prompt that Enter drew. Main caps each wait; its cap is no reading, so nothing is typed then: launchStall.ts asks
  // again for LAUNCH_PATIENCE_MS, then the pane shows a card whose Try again asks again, and a launch the card ends, or whose
  // terminal goes, is marked failed above.
  const baseline = (): Promise<boolean> => (hostPlatform() === 'win32'
    ? untilBaseline(id, profile.name, (t) => window.termpolis.terminalBaselineReady?.(t), () => setLaunchingAgent(null))
    : Promise.resolve(true))
  await shellReady
  await claudeTrusted
  if (!(await baseline())) {
    setLaunchingAgent(null)
    return
  }
  writeIfAlive('\r')
  await waitForShellReady({
    terminalId: id,
    subscribe: (cb) => window.termpolis.onTerminalData(cb),
    quietMs: testDelay(SHELL_QUIET_MS),
    ceilingMs: testDelay(PROMPT_ECHO_CEILING_MS),
  })
  if (!(await baseline())) {
    setLaunchingAgent(null)
    return
  }
  writeIfAlive(built.line + '\r')
  launch.typed = true
  markAgentLaunch(id, 'typed')
  // An account without the routed model: Claude Code says so on screen. Remember it for this
  // account, so the next Auto launch there leaves it off, and tell the user how to go on now.
  const routedModel = routed?.decision && routed.modelArg ? routed.decision.model : null
  if (routedModel) {
    watchModelUnavailable({
      terminalId: id,
      subscribe: (cb) => window.termpolis.onTerminalData(cb),
      onFound: () => {
        rememberUnavailable(built.accountId ?? accountId, routedModel)
        useTerminalStore.getState().setMemoryNotice(unavailableNotice(routedModel))
      },
    })
  }
  // Nothing is typed after the command. Codex used to get a blind `1⏎` on a timer, which accepted
  // its folder-trust prompt whether or not the user wanted that folder trusted, and Claude a blind
  // Enter, which since its dialog opens on "No, exit" quit the session instead. A trust prompt is
  // the user's to answer. Only once they connected the agents does App.tsx's poller answer it, on
  // the row that is actually highlighted, and never for the home folder or a drive root.
  const dismissMs = profile.id === 'gemini' ? 15000 : 8000
  setTimeout(() => setLaunchingAgent(null), testDelay(afterCommandDelay(dismissMs)))
}
