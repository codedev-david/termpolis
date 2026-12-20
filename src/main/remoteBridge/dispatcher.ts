import { basename } from 'path'

import { isNetworkOrDevicePath, listDirectory } from './directoryPicker'
import { fenceFolder } from './folderFence'
import { assertAllowed, CapabilityError } from './remotePolicy'
import type {
  Capabilities,
  DirectoryListing,
  LaunchedAgent,
  RemoteAccount,
  RemoteAgent,
  RemoteRequest,
} from './protocol'

interface McpLike {
  callTool(name: string, args: Record<string, unknown>, deviceId: string): Promise<unknown>
}

/** The command each selectable agent runs. The phone picks a key from a closed
 *  set (`RemoteAgent`); the desktop owns the mapping to a real binary, so no
 *  phone-supplied string is ever the command. `gemini` launches `agy` -- the
 *  Gemini agent's binary is not named after it. This is the same command the
 *  local "new AI terminal" flow runs, reached a different way. */
const AGENT_BINARY: Record<RemoteAgent, string> = { claude: 'claude', codex: 'codex', gemini: 'agy' }

/** Human label for each agent -- names the terminal and rides back to the phone
 *  so it can say which agent it just started. */
const AGENT_LABEL: Record<RemoteAgent, string> = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini' }

/** What a browser is told when the account it picked is not usable. Main refuses the same ids with
 *  the same words (accountsIpc.ts); this side asks first so no terminal is opened for a refusal. */
export const ACCOUNT_GONE = "That account isn't on this computer any more. Pick one from the list again."

/** The registry's account id shape (agentAccounts.ts): `acc_` and twelve lowercase hex digits. */
const ACCOUNT_ID = /^acc_[0-9a-f]{12}$/

/** The accounts main answered with, rebuilt field by field. Only the three that may cross the wire
 *  are copied, so nothing else an answer carried (an email, a folder) can reach a browser, and an
 *  entry that is not exactly that shape is dropped rather than passed on. */
function accountsOf(raw: unknown): RemoteAccount[] {
  if (!Array.isArray(raw)) return []
  const out: RemoteAccount[] = []
  for (const item of raw) {
    if (item === null || typeof item !== 'object') continue
    const { accountId, label, agent } = item as Record<string, unknown>
    if (typeof accountId !== 'string' || !ACCOUNT_ID.test(accountId)) continue
    if (typeof label !== 'string' || label.length === 0) continue
    if (typeof agent !== 'string' || !Object.prototype.hasOwnProperty.call(AGENT_BINARY, agent)) continue
    out.push({ accountId, label, agent: agent as RemoteAgent })
  }
  return out
}

/** Recovers the terminal id from `create_terminal`'s result. That tool is
 *  Headroom-exempt and returns `{ terminalId, name }`, which the MCP client
 *  parses back into an object; a bare string is accepted too so a change to the
 *  tool's shape degrades to "no id" rather than a wrong one. */
function terminalIdOf(result: unknown): string | null {
  if (typeof result === 'string' && result.length > 0) return result
  if (result !== null && typeof result === 'object') {
    const id = (result as { terminalId?: unknown }).terminalId
    if (typeof id === 'string' && id.length > 0) return id
  }
  return null
}

/** The bytes that make a terminal act on what was typed rather than type more of
 *  it. Only a run at the very END of the text is a submit -- newlines in the
 *  middle are content the phone wrapped in a bracketed paste, and splitting
 *  those would submit a half-written message. */
const TRAILING_SUBMIT = /[\r\n]+$/

/** How long the body is left alone before the carriage return follows it.
 *
 *  This is not padding for a slow machine. Agent TUIs decide whether bytes are
 *  TYPED or PASTED by how they arrive, and one pty write is one stdin read at
 *  the far end (measured). Send `text\r` fused and Codex reads a single burst,
 *  classifies the whole thing as a paste, and files the carriage return as
 *  content: the message lands in the `›` composer and just sits there -- exactly
 *  the bug reported from the phone. Send the same bytes as two reads a beat
 *  apart and it submits.
 *
 *  Measured against real agents on Windows/ConPTY:
 *
 *    agent          fused `text\r`        split (this path)
 *    Claude Code    submits               submits
 *    Codex          NOT submitted         submits
 *    Gemini         unverified            unverified
 *
 *  Gemini is unverified rather than assumed: every probe run landed on its
 *  sign-in screen, never a composer, so there is no result to record. The split
 *  is still the safer default for it, because split is what a HUMAN looks like
 *  at the pty -- text, a pause, then Enter -- and an agent that refused that
 *  would refuse a person typing.
 *
 *  150ms is comfortably past the burst windows those TUIs use (tens of ms) and
 *  far under what anyone notices on a message they just sent from a phone. */
export const SUBMIT_SETTLE_MS = 150

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** The longest name a phone may give a terminal. It labels a sidebar row and a
 *  tab; past this it is only something to scroll. */
export const MAX_REMOTE_TERMINAL_NAME = 120

/** What the fence answers for a folder a phone named (folderFence.ts). */
type Fence = (raw: string) => Promise<{ ok: true; path: string } | { ok: false; reason: string }>

/** Translates remote requests into MCP tool calls, after checking capability. */
export class RequestDispatcher {
  /** The terminals each phone opened, by device id. A phone allowed to start
   *  terminals may close the ones it started without the separate "Close
   *  terminals" grant -- it could have left them unopened in the first place --
   *  but never one the desktop user or another device opened. Held in memory:
   *  after a bridge restart a phone closes only with the grant. */
  private readonly started = new Map<string, Set<string>>()

  /** `settle` is injected only so tests do not spend real time asleep. Nothing
   *  in production passes it. */
  constructor(
    private readonly mcp: McpLike,
    private readonly settle: (ms: number) => Promise<void> = wait,
    /** Injected only so a test can list a fixture tree instead of the real
     *  desktop. Nothing in production passes it. */
    private readonly listDir: (path?: string) => Promise<DirectoryListing> = listDirectory,
    /** Injected only so a test can fence against a fixture tree. */
    private readonly fence: Fence = fenceFolder,
  ) {}

  /** `deviceId` is carried through to MCP purely so the audit line names the
   *  phone. It is NOT part of authorisation -- `caps` is, and it was resolved
   *  from the registry before this was called. */
  async dispatch(request: RemoteRequest, caps: Capabilities, deviceId: string): Promise<unknown> {
    // Capability first, always — never let an unauthorized request reach MCP.
    if (request.kind === 'closeTerminal') this.assertMayClose(request.terminalId, caps, deviceId)
    else assertAllowed(request, caps)

    switch (request.kind) {
      case 'listTerminals':
        return this.mcp.callTool('list_terminals', {}, deviceId)
      case 'createTerminal': {
        const created = await this.createTerminal(request.name, request.cwd, deviceId)
        this.remember(deviceId, terminalIdOf(created))
        return created
      }
      case 'runCommand':
        return this.mcp.callTool('run_command', {
          terminalId: request.terminalId, command: request.command,
        }, deviceId)
      case 'writeToTerminal':
        return this.writeThenSubmit(request.terminalId, request.text, deviceId)
      case 'closeTerminal': {
        const closed = await this.mcp.callTool('close_terminal', { terminalId: request.terminalId }, deviceId)
        this.started.get(deviceId)?.delete(request.terminalId)
        return closed
      }
      case 'subscribe':
      case 'unsubscribe':
        // Subscription state lives in OutputFanout; nothing to ask MCP for.
        return { ok: true }
      case 'listDirectory':
        // Bridge-local fs, opening at home. `path` is typed string|undefined here
        // but arrives unvalidated over the wire; listDirectory refuses anything
        // that is not text, a network or device path, or a real folder -- before
        // touching it -- so it is safe to hand straight over.
        return this.listDir(request.path)
      case 'listAccounts':
        return this.listAccounts(deviceId)
      case 'launchAgent': {
        const launched = await this.launchAgent(request.agent, request.cwd, deviceId, request.accountId)
        this.remember(deviceId, launched.terminalId)
        return launched
      }
    }
  }

  /** Close needs the "Close terminals" grant, or "Start terminals" and a
   *  terminal this phone started. Anything else is the same refusal an older
   *  desktop gives, so a phone shows one message either way. */
  private assertMayClose(terminalId: unknown, caps: Capabilities, deviceId: string): void {
    if (caps.closeTerminal === true) return
    if (caps.createTerminal === true && typeof terminalId === 'string' && this.started.get(deviceId)?.has(terminalId)) return
    throw new CapabilityError('closeTerminal')
  }

  private remember(deviceId: string, terminalId: string | null): void {
    if (terminalId === null) return
    let mine = this.started.get(deviceId)
    if (mine === undefined) this.started.set(deviceId, (mine = new Set()))
    mine.add(terminalId)
  }

  /** The real folder to start in, or a refusal naming why. Home when the phone
   *  named none. */
  private async fenced(cwd: string): Promise<string> {
    const verdict = await this.fence(cwd)
    if (!verdict.ok) throw new Error(verdict.reason)
    return verdict.path
  }

  /**
   * Opens a plain terminal under the name the phone gave it.
   *
   * The desktop shows a phone's terminal in its sidebar, and React renders the
   * name there as text: an object in its place crashes the whole window rather
   * than labelling a tab. The relay boundary validates only the request KIND
   * (relayClient.ts), so both fields are checked here, as launchAgent checks its
   * own, and the name is cut to a length a tab can show.
   *
   * A network or device folder is refused before it reaches main, which checks
   * that a new terminal's folder exists before spawning it -- and on Windows,
   * checking `\\host\share` exists is connecting to that host and offering it the
   * user's NTLM hash. The picker never offers such a path; only a crafted request
   * carries one.
   */
  private async createTerminal(name: unknown, cwd: unknown, deviceId: string): Promise<unknown> {
    if (typeof name !== 'string') {
      throw new Error('remote device asked for a terminal without a name')
    }
    if (cwd !== undefined && typeof cwd !== 'string') {
      throw new Error('remote device asked for a terminal in a working directory that is not text')
    }
    if (cwd !== undefined && isNetworkOrDevicePath(cwd)) {
      throw new Error('remote device asked for a terminal on a network or device path')
    }
    // An empty cwd is "no folder" -- main opens it at home, inside the fence.
    const folder = cwd === undefined || cwd === '' ? cwd : await this.fenced(cwd)
    return this.mcp.callTool('create_terminal', {
      name: name.slice(0, MAX_REMOTE_TERMINAL_NAME),
      ...(folder === undefined ? {} : { cwd: folder }),
    }, deviceId)
  }

  /**
   * Opens a terminal in `cwd` and starts the chosen agent in it -- the remote
   * form of the desktop's own "new AI terminal".
   *
   * The command is composed HERE from a three-value enum, never from anything the
   * phone typed, which is why this rides `createTerminal` and not
   * `writeToTerminal`. The relay boundary validates only the request KIND
   * (relayClient.ts), so `agent` and `cwd` are re-checked before either reaches
   * MCP: an unknown agent, an empty cwd, or a network or device cwd (see
   * createTerminal) is refused rather than passed to `create_terminal`.
   *
   * The two MCP calls are separated by the same settle the typed-message path
   * uses. `run_command` reaches the just-spawned PTY as a single burst, and an
   * agent TUI still drawing its first frame can swallow a command fused onto its
   * startup -- the exact class of "typed it and nothing happened" the split cured
   * for messages. The terminal id is recovered from `create_terminal` so the
   * phone can navigate straight to the terminal it just made.
   *
   * `agentCommand` rides along so the desktop records the terminal as an AI
   * terminal from the start -- agent badge, prompt handling, a restored
   * workspace relaunching it -- the way its own launch does. Main honours it
   * only on a request tagged with a paired device.
   */
  private async launchAgent(agent: RemoteAgent, cwd: unknown, deviceId: string, accountId?: unknown): Promise<LaunchedAgent> {
    if (!Object.prototype.hasOwnProperty.call(AGENT_BINARY, agent)) {
      throw new Error('remote device asked to launch an unknown agent')
    }
    if (typeof cwd !== 'string' || cwd.length === 0) {
      throw new Error('remote device asked to launch an agent with no working directory')
    }
    if (isNetworkOrDevicePath(cwd)) {
      throw new Error('remote device asked to launch an agent on a network or device path')
    }

    // An account is the desktop's to resolve: the id is looked up in its registry, and an unknown
    // one, or one of another agent, is refused before any terminal opens. Main checks it again
    // (the profile folder too) when it creates the terminal.
    let account: RemoteAccount | undefined
    if (accountId !== undefined) {
      if (typeof accountId !== 'string' || !ACCOUNT_ID.test(accountId)) throw new Error(ACCOUNT_GONE)
      account = (await this.listAccounts(deviceId)).find((a) => a.accountId === accountId)
      if (account === undefined) throw new Error(ACCOUNT_GONE)
      if (account.agent !== agent) {
        throw new Error(`That account is for ${AGENT_LABEL[account.agent]}, not ${AGENT_LABEL[agent]}.`)
      }
    }

    // The terminal starts in the REAL folder the fence approved, not the path
    // the phone spelled, so a link swapped in afterwards cannot move it.
    const folder = await this.fenced(cwd)
    // The account's label rides in the name, so the browser and the desktop sidebar both say which
    // account the terminal runs under.
    const who = account === undefined ? AGENT_LABEL[agent] : `${AGENT_LABEL[agent]} (${account.label})`
    const name = `${who} · ${basename(folder) || folder}`
    const created = await this.mcp.callTool(
      'create_terminal',
      { name, cwd: folder, agentCommand: AGENT_BINARY[agent], ...(account === undefined ? {} : { accountId: account.accountId }) },
      deviceId,
    )
    const terminalId = terminalIdOf(created)
    if (terminalId === null) {
      throw new Error('create_terminal did not return a terminal id')
    }

    await this.settle(SUBMIT_SETTLE_MS)
    await this.mcp.callTool('run_command', { terminalId, command: AGENT_BINARY[agent] }, deviceId)
    return { terminalId, name }
  }

  /** The agent accounts a launch may name: labels only, as main's registry holds them. */
  private async listAccounts(deviceId: string): Promise<RemoteAccount[]> {
    return accountsOf(await this.mcp.callTool('remote_accounts', {}, deviceId))
  }

  /**
   * Types the message, then presses Enter -- as two writes, not one.
   *
   * The split is asked for HERE, on the remote path (`enterAfterMs`), and is
   * not the `write_to_terminal` MCP tool's default. That tool is raw by contract
   * ("without pressing Enter") and local agents depend on it staying that way; a
   * delay baked in there would slow every scripted write to buy something only a
   * human-typed message needs. Main makes both writes, under one hold of the
   * terminal (mcpServer.ts writeThenEnter, HOLD-C R5 H5-4), so nothing types
   * between them. It does not live on the phone either: two relay
   * messages would put network jitter in charge of the gap, and the fix would
   * need a new TestFlight build to reach anyone.
   *
   * Text with no trailing newline is forwarded untouched, in one call, so a
   * client sending raw keystrokes still gets raw keystrokes. A bare newline is
   * likewise one call -- there is no body for it to settle behind.
   *
   * Both writes are awaited in main and a failure in either is propagated. Reporting
   * success when the Enter never landed would tell the phone to clear a
   * composer whose message is still sitting unsent on the desktop.
   */
  private async writeThenSubmit(
    terminalId: string,
    text: string,
    deviceId: string,
  ): Promise<unknown> {
    const submit = TRAILING_SUBMIT.exec(text)
    if (submit === null || submit.index === 0) {
      return this.mcp.callTool('write_to_terminal', { terminalId, text }, deviceId)
    }
    // One call: main writes the text, waits the settle and writes the Enter under one hold of the terminal, so nothing (an account
    // switch, another writer) types between them (mcpServer.ts writeThenEnter, HOLD-C R5 H5-4).
    return this.mcp.callTool('write_to_terminal', { terminalId, text, enterAfterMs: SUBMIT_SETTLE_MS }, deviceId)
  }
}
