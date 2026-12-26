import { utf8Decode } from './bytes'

/** Capabilities a paired device may be granted. Each is opt-in, default false.
 *
 *  Mirrors `Capabilities` in `src/main/remoteBridge/protocol.ts`. The phone never
 *  enforces these -- the desktop does, on every request -- but it shows them, and
 *  a phone that displays a right the desktop is not granting is worse than one
 *  that shows nothing. */
export interface Capabilities {
  /** List terminals and read their output. */
  read: boolean
  /** Create a new AI terminal. Commands go through sanitizeAgentCommand. */
  createTerminal: boolean
  /** Type into an EXISTING terminal. Bypasses the command allowlist entirely. */
  writeToTerminal: boolean
  /** Close a terminal. */
  closeTerminal: boolean
}

/** Frozen so a missed spread fails loudly rather than granting one phone the
 *  rights another was given. */
export const NO_CAPABILITIES: Capabilities = Object.freeze({
  read: false,
  createTerminal: false,
  writeToTerminal: false,
  closeTerminal: false,
})

/** Mirrors `AgentStatus` in `src/shared/agentStatusDetector.ts`.
 *
 *  Retyped rather than imported: `wire/` compiles for React Native and must not
 *  reach into the desktop tree. `tests/electron/remoteMobileInterop.test.ts`
 *  imports both and asserts they agree, which is what keeps the copy honest. */
export type AgentStatus =
  | 'starting'
  | 'thinking'
  | 'waiting_for_input'
  | 'working'
  | 'idle'
  | 'errored'
  | 'completed'
  | 'blocked'

const AGENT_STATUSES: readonly string[] = [
  'starting',
  'thinking',
  'waiting_for_input',
  'working',
  'idle',
  'errored',
  'completed',
  'blocked',
]

/** One row of `listTerminals`.
 *
 *  The desktop answers `ok` with `data: unknown`, and the two ends ship through
 *  separate app stores -- an older desktop really does answer here -- so the
 *  phone parses this rather than casting it. */
export interface TerminalSummary {
  id: string
  name: string
  shellType: string
  cwd: string
}

/** Read a terminal list, keeping only rows the phone can actually render.
 *
 *  A bad row is dropped rather than failing the whole list: one terminal the
 *  phone cannot name is not a reason to show the user no terminals at all. */
export function parseTerminalList(data: unknown): TerminalSummary[] {
  if (!Array.isArray(data)) return []
  const rows: TerminalSummary[] = []
  for (const row of data) {
    if (typeof row !== 'object' || row === null) continue
    const { id, name, shellType, cwd } = row as Record<string, unknown>
    if (typeof id !== 'string' || id.length === 0) continue
    rows.push({
      id,
      name: typeof name === 'string' ? name : id,
      shellType: typeof shellType === 'string' ? shellType : '',
      cwd: typeof cwd === 'string' ? cwd : '',
    })
  }
  return rows
}

/** Read a capability record off the wire, failing closed.
 *
 *  Anything that is not literally `true` is a grant the phone does not have. That
 *  matters most for the flag this build has never heard of and the one an OLDER
 *  desktop omits: both must read as "not granted" rather than as truthy junk,
 *  because the phone decides which controls to OFFER from this. It never decides
 *  what is ALLOWED -- the desktop re-checks every request against its own record,
 *  so a phone lying to itself here gets refused rather than obeyed. */
export function parseCapabilities(data: unknown): Capabilities {
  if (!isObject(data)) return { ...NO_CAPABILITIES }
  return {
    read: data.read === true,
    createTerminal: data.createTerminal === true,
    writeToTerminal: data.writeToTerminal === true,
    closeTerminal: data.closeTerminal === true,
  }
}

/** Read a directory listing off an `ok` response, or `null` when it is unusable.
 *
 *  A listing with no `path` is dropped whole -- the picker cannot show where it
 *  is or launch there without one, and the store keeps the last good level
 *  rather than blanking. `parent` coerces anything that is not a string to null,
 *  so an older or malformed desktop simply offers no ".." row. Individual bad
 *  entries are dropped, never the whole list: one unnamed folder is not a reason
 *  to show none. */
export function parseDirectoryListing(data: unknown): DirectoryListing | null {
  if (!isObject(data) || typeof data.path !== 'string' || data.path.length === 0) return null
  const entries: DirectoryEntry[] = []
  if (Array.isArray(data.entries)) {
    for (const row of data.entries) {
      if (!isObject(row)) continue
      const { name, path } = row
      if (typeof name !== 'string' || name.length === 0) continue
      if (typeof path !== 'string' || path.length === 0) continue
      entries.push({ name, path })
    }
  }
  return {
    path: data.path,
    parent: typeof data.parent === 'string' ? data.parent : null,
    entries,
  }
}

/** Read a launched-agent result, or `null` when there is no terminal to open.
 *
 *  `terminalId` is required -- without it the phone has nothing to navigate to.
 *  `name` falls back to the id so the terminal screen still has a title. */
export function parseLaunchedAgent(data: unknown): LaunchedAgent | null {
  if (!isObject(data) || typeof data.terminalId !== 'string' || data.terminalId.length === 0) {
    return null
  }
  return {
    terminalId: data.terminalId,
    name: typeof data.name === 'string' && data.name.length > 0 ? data.name : data.terminalId,
  }
}

/** The three agents a phone may launch. Mirrors `RemoteAgent` on the desktop;
 *  the interop test asserts the two agree. A closed set on purpose -- the phone
 *  sends a key, never a command, and the desktop maps it to a binary. */
export type RemoteAgent = 'claude' | 'codex' | 'gemini'

/** One selectable folder in the remote directory picker. `path` is an absolute
 *  path on the DESKTOP that the desktop already found and resolved -- never a
 *  network path; the phone only ever echoes it back to descend or to launch. A
 *  drive row (`D:\`) is named by its own path, and travels like any folder. */
export interface DirectoryEntry {
  name: string
  path: string
}

/** One level of the desktop filesystem, as the folder picker sees it. `parent`
 *  is null at the desktop home, where the picker opens, and an absolute path
 *  otherwise, so the phone can offer a ".." row without deciding where the top
 *  is. Home lists the desktop's drives ahead of its own folders, and ".." from a
 *  drive root leads back there -- all decided on the desktop, so this build
 *  walks other drives without knowing they exist. */
export interface DirectoryListing {
  path: string
  parent: string | null
  entries: DirectoryEntry[]
}

/** What `launchAgent` answers with: the terminal the desktop opened and a label
 *  to show while the phone navigates to it. */
export interface LaunchedAgent {
  terminalId: string
  name: string
}

/** Requests a remote device may send. */
export type RemoteRequest =
  // The two requests that need no grant. A phone that could not ask the first
  // could only discover a missing capability by attempting the action and
  // reading the refusal -- which means offering a control that errors.
  | { kind: 'getCapabilities' }
  // Said on the way out, so the desktop drops this phone's row instead of
  // keeping a dead one forever. It revokes the sender and nobody else -- the
  // device id comes from the sealed session, not from the payload, so there is
  // no field here to point at somebody else's pairing.
  | { kind: 'unpair' }
  | { kind: 'listTerminals' }
  | { kind: 'createTerminal'; name: string; cwd?: string }
  | { kind: 'runCommand'; terminalId: string; command: string }
  | { kind: 'writeToTerminal'; terminalId: string; text: string }
  | { kind: 'closeTerminal'; terminalId: string }
  | { kind: 'subscribe'; terminalId: string }
  | { kind: 'unsubscribe'; terminalId: string }
  // Browse the desktop's folders, on any of its drives, to pick a working
  // directory; `path` absent means the desktop home. Both this and `launchAgent`
  // need the `createTerminal` grant.
  | { kind: 'listDirectory'; path?: string }
  // Open a terminal in `cwd` and start `agent` in it. `agent` is one of three
  // fixed keys the desktop maps to a binary, so the command is never phone text.
  | { kind: 'launchAgent'; agent: RemoteAgent; cwd: string }

/** Envelope carrying a request with its correlation id. */
export interface RemoteEnvelope {
  id: number
  request: RemoteRequest
}

/** One terminal's output as it crosses the wire.
 *
 *  `missed` stays numeric alongside the rendered `marker` so a client can count a
 *  gap as well as print it. */
export interface OutputChunk {
  terminalId: string
  chunk: string
  /** Chars evicted before the fan-out reached them. Non-zero means output is gone. */
  missed: number
  /** Rendered gap notice, on the FIRST piece of a split chunk only. */
  marker: string | null
  /** Truncate this terminal's accumulated text to this many chars before
   *  appending `chunk`.
   *
   *  `null` is append, which is what ordinary output does. A number means the
   *  desktop redrew part of the screen rather than adding to it: a status line
   *  ticking in place rewrites the same few dozen chars ten times a second, and
   *  appending each of those frames is what put sixty copies of "Compacting
   *  conversation..." on the screen. A desktop older than this field sends
   *  nothing and the parser reads that as append, which is what it always was.
   *
   *  A desktop puts an empty chunk anchored past the end of any copy ahead of a
   *  whole screen, and relies on the store clamping it -- keep everything, move
   *  the end mark there -- so the screen after it replaces the copy outright. */
  replaceFrom: number | null
}

/** Terminal output, batched. Many chunks per frame rather than one frame per
 *  chunk: the relay bills per frame and allows a burst of 40, so a frame per
 *  echoed keystroke would spend the whole burst on ordinary typing. */
export interface OutputPayload {
  kind: 'output'
  chunks: OutputChunk[]
}

/** An answer to exactly one envelope. */
export type RemoteResponse =
  | { kind: 'ok'; id: number; data: unknown }
  | { kind: 'error'; id: number; message: string }

/** Everything the desktop may put on the wire, answers and pushes alike.
 *
 *  Kept as one type because two shapes behind a single discriminator is not a
 *  style problem -- it is a renderer that silently shows nothing. */
export type RemoteMessage =
  | RemoteResponse
  | OutputPayload
  | { kind: 'status'; terminalId: string; status: AgentStatus; summary: string }
  // Pushed when the user edits the grants on the desktop. Unprompted, and only
  // while this phone is attached -- which is why the phone also asks on attach
  // rather than treating the push as its only source.
  | { kind: 'capabilities'; capabilities: Capabilities }

/** The relay refuses -- and cuts the connection on -- any frame larger than this.
 *  Mirrors `RELAY_MAX_FRAME_BYTES` on the desktop and `MAX_FRAME_BYTES` in the
 *  relay; the interop test asserts all three agree. */
export const RELAY_MAX_FRAME_BYTES = 1_048_576

/** Where the phone dials when the QR did not name a relay of its own. */
export const DEFAULT_RELAY_URL = 'wss://relay.termpolis.com'

/** Which limit a peer hit, as the relay names it just before cutting it off. */
export type QuotaLimit = 'frame-size' | 'frame-rate' | 'connection-bytes' | 'idle'

/** The relay's own messages -- the only frames it authors, and the only ones it
 *  reads. They arrive as JSON TEXT on the same socket as sealed payload, which is
 *  BINARY and opaque.
 *
 *  `role` is `string` rather than a union: nothing here acts on it, and a relay is
 *  not trusted to be truthful about it anyway. */
export type RelayControlFrame =
  | { kind: 'hello'; role: string; peer: boolean }
  | { kind: 'peer-joined'; role: string }
  | { kind: 'peer-gone'; role: string }
  /** A newer connection of this device's own has taken its seat. Only one that dialled with
   *  `take=1` can, which today is the browser page. */
  | { kind: 'replaced' }
  | { kind: 'quota-exceeded'; limit: QuotaLimit }

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A correlation id has to be an integer we can key a map by. A float or a
 *  numeric string would resolve nothing and leave the request pending forever. */
function isId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value)
}

function isOutputChunk(value: unknown): value is OutputChunk {
  if (!isObject(value)) return false
  return (
    typeof value.terminalId === 'string' &&
    typeof value.chunk === 'string' &&
    typeof value.missed === 'number' &&
    (value.marker === null || typeof value.marker === 'string') &&
    // Absent is valid: a desktop that predates screen flattening sends only
    // appends, and rejecting its chunks would black out the terminal entirely
    // rather than degrade to the behaviour that shipped before.
    (value.replaceFrom === undefined ||
      value.replaceFrom === null ||
      (typeof value.replaceFrom === 'number' &&
        Number.isInteger(value.replaceFrom) &&
        value.replaceFrom >= 0))
  )
}

/** Read one plaintext message, or `null`.
 *
 *  Never throws. A frame that opens and is not a valid envelope is dropped
 *  silently: an exception out of the message handler is an unhandled rejection
 *  that tears down the connection, which a hostile peer could then trigger at
 *  will. Every field that is later READ is guarded here, once, rather than at
 *  each of its call sites. */
export function parseRemoteMessage(plaintext: Uint8Array): RemoteMessage | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(utf8Decode(plaintext))
  } catch {
    return null
  }
  if (!isObject(parsed)) return null

  switch (parsed.kind) {
    case 'ok':
      return isId(parsed.id) ? { kind: 'ok', id: parsed.id, data: parsed.data } : null

    case 'error':
      return isId(parsed.id) && typeof parsed.message === 'string'
        ? { kind: 'error', id: parsed.id, message: parsed.message }
        : null

    case 'output': {
      const { chunks } = parsed
      // The whole batch or none of it. Partial delivery would paint a terminal
      // that is missing a span it never marks as missing -- worse than nothing.
      if (!Array.isArray(chunks) || !chunks.every(isOutputChunk)) return null
      // Normalise the absent field here so nothing downstream has to know that
      // an older desktop exists: past this point a chunk always says whether it
      // replaces or appends.
      return {
        kind: 'output',
        chunks: chunks.map((c) => ({ ...c, replaceFrom: c.replaceFrom ?? null })),
      }
    }

    case 'status':
      return typeof parsed.terminalId === 'string' &&
        typeof parsed.status === 'string' &&
        AGENT_STATUSES.includes(parsed.status) &&
        typeof parsed.summary === 'string'
        ? {
            kind: 'status',
            terminalId: parsed.terminalId,
            status: parsed.status as AgentStatus,
            summary: parsed.summary,
          }
        : null

    // Structure gates the message; a missing FLAG does not. A `capabilities`
    // field that is not an object is a frame this phone cannot read, and
    // dropping it leaves the last known-good record in place -- better than
    // replacing it with four falses invented here.
    case 'capabilities':
      return isObject(parsed.capabilities)
        ? { kind: 'capabilities', capabilities: parseCapabilities(parsed.capabilities) }
        : null

    default:
      return null
  }
}
