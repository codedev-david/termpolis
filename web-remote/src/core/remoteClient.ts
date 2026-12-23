import { accountTag, parseAccounts, type AccountOption } from './accounts'
import type { StoredDesktop } from './book'
import { OutputBuffer, type OutputOp } from './termBuffer'
import {
  Handshake,
  NO_CAPABILITIES,
  RelaySocket,
  RemoteSession,
  parseCapabilities,
  parseDirectoryListing,
  parseLaunchedAgent,
  parseTerminalList,
  type Capabilities,
  type DirectoryListing,
  type LaunchedAgent,
  type RelayState,
  type RemoteAgent,
  type RemoteRequest,
  type SocketLike,
  type StatusUpdate,
  type TerminalSummary,
} from './wire'

/** The browser's end of a paired desktop: one relay connection, one encrypted
 *  session on it, and the state the screens draw from. It is the web twin of the
 *  phone's remoteStore and rides the same RelaySocket and RemoteSession, with the
 *  browser's WebSocket, clock and timers handed in by the page. */

export interface ClientDeps {
  open(url: string): SocketLike
  now(): number
  setTimer(fn: () => void, ms: number): unknown
  clearTimer(timer: unknown): void
  random?(): number
}

export interface ClientState {
  link: RelayState
  /** True whenever there is no live encrypted session to the desktop. */
  stale: boolean
  error: string | null
  capabilities: Capabilities
  terminals: TerminalSummary[]
  agentStatus: Record<string, StatusUpdate>
}

export const NOT_CONNECTED = 'Not connected to your desktop right now. It will reconnect on its own.'
export const BLOCKED_MESSAGE =
  'The relay stopped this page because a message was too large. Reload the page to connect again.'
/** How long forgetting a desktop waits for the desktop to acknowledge it. */
export const GOODBYE_TIMEOUT_MS = 2000

function initialState(): ClientState {
  return {
    link: 'offline',
    stale: true,
    error: null,
    capabilities: NO_CAPABILITIES,
    terminals: [],
    agentStatus: {},
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong.'
}

export class RemoteClient {
  state: ClientState = initialState()

  private session: RemoteSession | null = null
  private socket: RelaySocket | null = null
  private watching: string | null = null
  private readonly listeners = new Set<() => void>()
  private readonly outputListeners = new Set<(terminalId: string, op: OutputOp) => void>()
  private readonly buffers = new Map<string, OutputBuffer>()
  /** Which account each terminal started from this page runs under, kept in memory only. */
  private readonly accountTags = new Map<string, string>()

  constructor(private readonly deps: ClientDeps) {}

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  onOutput(listener: (terminalId: string, op: OutputOp) => void): () => void {
    this.outputListeners.add(listener)
    return () => this.outputListeners.delete(listener)
  }

  /** What this page holds for a terminal so far. */
  buffer(terminalId: string): OutputBuffer {
    let held = this.buffers.get(terminalId)
    if (held === undefined) {
      held = new OutputBuffer()
      this.buffers.set(terminalId, held)
    }
    return held
  }

  get connected(): boolean {
    return this.socket !== null
  }

  connect(desktop: StoredDesktop): void {
    if (this.socket !== null) return
    const live = new RemoteSession({
      send: (plaintext) => this.socket?.send(plaintext),
      setTimer: (fn, ms) => this.deps.setTimer(fn, ms),
      clearTimer: (timer) => this.deps.clearTimer(timer),
    })
    this.session = live

    live.onOutput((chunks) => {
      for (const chunk of chunks) {
        const op = this.buffer(chunk.terminalId).apply(chunk)
        for (const listener of this.outputListeners) listener(chunk.terminalId, op)
      }
    })
    live.onStatus((update) => {
      this.patch({ agentStatus: { ...this.state.agentStatus, [update.terminalId]: update } })
    })
    // The desktop pushes this when the person edits what this browser may do.
    live.onCapabilities((caps) => {
      const gainedRead = caps.read && !this.state.capabilities.read
      this.patch({ capabilities: caps })
      if (gainedRead) void this.refreshTerminals()
    })

    this.socket = new RelaySocket({
      url: desktop.relayUrl,
      roomId: desktop.sessionRoomId,
      open: (url) => this.deps.open(url),
      // A factory: every attachment needs its own ephemeral key.
      handshake: () => new Handshake('device', desktop.secretKey, desktop.desktopPublicKey),
      onFrame: (plaintext) => live.handleFrame(plaintext),
      onControl: () => undefined,
      onState: (next) => {
        const attached = next === 'attached'
        if (!attached) live.reset('The connection to your desktop dropped.')
        this.patch({
          link: next,
          stale: !attached,
          error: next === 'blocked' ? BLOCKED_MESSAGE : attached ? null : this.state.error,
        })
        if (attached) void this.afterAttach()
      },
      now: () => this.deps.now(),
      setTimer: (fn, ms) => this.deps.setTimer(fn, ms),
      clearTimer: (timer) => this.deps.clearTimer(timer),
      ...(this.deps.random === undefined ? {} : { random: this.deps.random }),
    })
    this.socket.connect()
  }

  /** Closes the connection and forgets everything held about it. */
  disconnect(): void {
    this.socket?.close()
    this.socket = null
    this.session?.reset('This page locked.')
    this.session = null
    this.watching = null
    this.buffers.clear()
    this.accountTags.clear()
    this.state = initialState()
    this.emit()
  }

  /** Tells the desktop to drop this browser, then disconnects. Best effort: the
   *  person's decision to forget a desktop never waits on one that is switched off. */
  async sayGoodbye(): Promise<void> {
    if (this.session !== null && !this.state.stale) {
      await this.session.request({ kind: 'unpair' }, GOODBYE_TIMEOUT_MS).catch(() => undefined)
    }
    this.disconnect()
  }

  async refreshTerminals(): Promise<void> {
    if (!this.state.capabilities.read) {
      this.patch({ terminals: [] })
      return
    }
    try {
      const terminals = parseTerminalList(await this.ask({ kind: 'listTerminals' }))
      const live = new Set(terminals.map((t) => t.id))
      for (const id of [...this.buffers.keys()]) if (!live.has(id)) this.buffers.delete(id)
      for (const id of [...this.accountTags.keys()]) if (!live.has(id)) this.accountTags.delete(id)
      this.patch({ terminals })
    } catch (error) {
      this.patch({ error: messageOf(error) })
    }
  }

  async createTerminal(name: string, cwd?: string): Promise<void> {
    await this.ask({ kind: 'createTerminal', name, ...(cwd === undefined ? {} : { cwd }) })
    await this.refreshTerminals()
  }

  /** The accounts the desktop offers to run an AI terminal under, or null when it
   *  cannot say: the request failed, the answer was not a list, or the desktop is
   *  too old to know the request. The caller must treat null as "do not launch". */
  async listAccounts(): Promise<AccountOption[] | null> {
    try {
      return parseAccounts(await this.ask({ kind: 'listAccounts' } as unknown as RemoteRequest))
    } catch {
      return null
    }
  }

  /** Starts an agent under a named account. It refuses without one, and sends
   *  nothing: there is no default to fall back to. */
  async launchAgent(agent: RemoteAgent, cwd: string, account: AccountOption): Promise<LaunchedAgent | null> {
    if (typeof account.accountId !== 'string' || account.accountId === '') {
      throw new Error('Choose which account this AI terminal should run under.')
    }
    const launched = parseLaunchedAgent(
      await this.ask({ kind: 'launchAgent', agent, cwd, accountId: account.accountId } as unknown as RemoteRequest),
    )
    if (launched !== null) this.accountTags.set(launched.terminalId, accountTag(agent, account.label))
    await this.refreshTerminals()
    return launched
  }

  /** "Claude: work" for a terminal this page started, otherwise null. */
  accountTagFor(terminalId: string): string | null {
    return this.accountTags.get(terminalId) ?? null
  }

  async closeTerminal(terminalId: string): Promise<void> {
    await this.ask({ kind: 'closeTerminal', terminalId })
    if (this.watching === terminalId) this.watching = null
    await this.refreshTerminals()
  }

  async listDirectory(path?: string): Promise<DirectoryListing | null> {
    return parseDirectoryListing(
      await this.ask({ kind: 'listDirectory', ...(path === undefined ? {} : { path }) }),
    )
  }

  /** Starts output for one terminal. Only one is watched at a time. */
  async watch(terminalId: string): Promise<void> {
    if (this.watching !== null && this.watching !== terminalId) await this.unwatch()
    this.watching = terminalId
    await this.ask({ kind: 'subscribe', terminalId })
  }

  async unwatch(): Promise<void> {
    const id = this.watching
    this.watching = null
    if (id !== null && !this.state.stale) {
      await this.ask({ kind: 'unsubscribe', terminalId: id }).catch(() => undefined)
    }
  }

  async write(terminalId: string, text: string): Promise<void> {
    await this.ask({ kind: 'writeToTerminal', terminalId, text })
  }

  private async afterAttach(): Promise<void> {
    try {
      this.patch({ capabilities: parseCapabilities(await this.ask({ kind: 'getCapabilities' })) })
    } catch {
      // An older desktop that cannot say keeps the safe default: everything off.
    }
    await this.refreshTerminals()
    // A reconnect starts a new session on the desktop, which has forgotten who
    // was watching what.
    if (this.watching !== null) {
      await this.ask({ kind: 'subscribe', terminalId: this.watching }).catch(() => undefined)
    }
  }

  /** Sends a request, or refuses at once when there is no live session. Never
   *  queues: a keystroke that waits for a reconnect lands in the wrong place. */
  private async ask<T>(request: RemoteRequest): Promise<T> {
    if (this.session === null || this.state.stale) throw new Error(NOT_CONNECTED)
    return this.session.request<T>(request)
  }

  private patch(change: Partial<ClientState>): void {
    this.state = { ...this.state, ...change }
    this.emit()
  }

  private emit(): void {
    for (const listener of this.listeners) listener()
  }
}
