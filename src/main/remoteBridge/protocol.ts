import type { AgentStatus } from '../../shared/agentStatusDetector'

/** Capabilities a paired device may be granted. Each is opt-in, default false. */
export interface Capabilities {
  /** List terminals and read their output. */
  read: boolean
  /** Create a new AI terminal. Commands go through sanitizeAgentCommand. */
  createTerminal: boolean
  /** Type into an EXISTING terminal. Bypasses the command allowlist entirely —
   *  see spec §4.5. Off until explicitly granted. */
  writeToTerminal: boolean
  /** Close a terminal. */
  closeTerminal: boolean
}

export const NO_CAPABILITIES: Capabilities = {
  read: false,
  createTerminal: false,
  writeToTerminal: false,
  closeTerminal: false,
}

/** A device the user has paired and not revoked. */
export interface PairedDevice {
  /** Stable id, derived from the device public key. */
  id: string
  /** Human label shown in Settings, supplied by the device at pairing. */
  label: string
  /** X25519 public key, hex. */
  publicKey: string
  /** The relay room this device and this desktop meet in.
   *
   *  DERIVED from the two identity keys, never announced -- see
   *  `deriveSessionRoomId`. It used to be the pairing id straight off the QR,
   *  which made the session room's address public to anyone who photographed the
   *  code: a room name is not a credential, so a stranger could take the `device`
   *  seat and leave the real phone looping on a 409 with nothing to show the user.
   *  Neither the offer's TTL nor its single-use flag touches that, because the
   *  exposure is the NAME and the name outlived the secret.
   *
   *  Stored rather than recomputed only so the registry is self-describing; both
   *  ends can derive it at any time from keys they already hold, which is what
   *  lets a desktop restart re-dial the room the phone is still waiting in. */
  sessionRoomId: string
  capabilities: Capabilities
  pairedAt: number
  lastSeenAt: number
  /** `'desktop'` for another Termpolis machine linked under Settings ▸ Linked
   *  machines; absent for a phone.
   *
   *  Absent rather than `'phone'` so every record written before linked machines
   *  existed -- and every one an older build writes -- reads as what it is. A
   *  desktop peer is served the `peer*` request kinds and nothing else, so the
   *  phone capabilities above never apply to it (spec §4.4). */
  kind?: 'desktop'
  /** `'web'` for a browser paired under Settings ▸ Remote ▸ Pair a browser;
   *  absent for a phone.
   *
   *  Absent rather than `'phone'` for the same reason as `kind`: every record an
   *  older build wrote reads as what it is. The marker comes from the OFFER the
   *  device answered (a browser code), never from anything the device says, so
   *  the wire protocol itself does not change. A browser is otherwise an
   *  ordinary phone-kind device: unconfirmed until the safety words match, every
   *  capability off until granted. */
  platform?: 'web'
  /** `false` from the moment a phone pairs until the desktop user says its safety
   *  words match. While false the phone is granted nothing, whatever
   *  `capabilities` holds: those are what it WILL get once confirmed.
   *
   *  Absent means confirmed. Every device paired before 1.60 was trusted the
   *  moment it scanned, and still is: a rule that took those back would unpair
   *  every phone in the field on update. */
  confirmed?: boolean
}

/** What a device may actually do now. An unconfirmed phone may do nothing. */
export function effectiveCapabilities(device: Pick<PairedDevice, 'capabilities' | 'confirmed'>): Capabilities {
  return device.confirmed === false ? { ...NO_CAPABILITIES } : device.capabilities
}

/** The three agents a phone may launch. A closed set on purpose: `launchAgent`
 *  turns the choice into a fixed binary name (dispatcher's AGENT_BINARY), so the
 *  command the desktop runs is never spelled by the phone. Keep in lockstep with
 *  the mobile mirror and with AGENT_BINARY/AGENT_LABEL. */
export type RemoteAgent = 'claude' | 'codex' | 'gemini'

/** One selectable folder in the remote directory picker. `path` is an absolute
 *  path on the DESKTOP that the bridge found and resolved (links followed, never
 *  a network or device path) -- the phone only ever echoes it back to descend or
 *  to launch. A drive row is named by its own path: `{ name: 'D:\\', path: 'D:\\' }`. */
export interface DirectoryEntry {
  name: string
  path: string
}

/** One level of the desktop filesystem, as the phone's folder picker sees it.
 *
 *  `parent` is null at the picker's starting point (the desktop home) and an
 *  absolute path otherwise, so the phone can offer a ".." row without deciding
 *  for itself where the top is; up from a drive root is home. `entries` are
 *  directories only, each path at most once. At home the drive roots come first,
 *  in letter order (`/` on macOS and Linux), then home's folders sorted by name;
 *  anywhere else it is just the folders. A huge folder is cut to what one relay
 *  frame carries (MAX_PICKER_ENTRIES), keeping the first rows. */
export interface DirectoryListing {
  path: string
  parent: string | null
  entries: DirectoryEntry[]
}

/** What `launchAgent` answers with: the terminal it opened and a label to show
 *  while the phone navigates to it. `terminalId` is the uuid `create_terminal`
 *  returned, recovered from the MCP result. */
export interface LaunchedAgent {
  terminalId: string
  name: string
}

/** One agent account a browser may launch under (1.66): the desktop's own registry id, the name
 *  the user gave it and the agent it is for. Nothing else crosses the wire -- no email, no profile
 *  folder, no path -- and `launchAgent` takes the id back and resolves the profile on the desktop. */
export interface RemoteAccount {
  accountId: string
  label: string
  agent: RemoteAgent
}

/** Requests a remote device may send. */
export type RemoteRequest =
  // Needs no grant, and deliberately has no case in `requiredCapability`: it is
  // answered above the dispatcher in `entry.ts`. A device granted nothing must
  // still be able to learn that, or the only way for a phone to discover a
  // missing capability is to attempt the action and read the refusal -- which
  // means showing a button that errors. Keeping it out of the policy means that
  // if that interception is ever lost, the policy's default arm refuses it
  // rather than waving an ungranted kind through.
  | { kind: 'getCapabilities' }
  // Also answered above the dispatcher, and also deliberately absent from
  // `requiredCapability`. A phone says this as it unpairs so the desktop drops
  // its row rather than keeping one that can never connect again: the phone
  // destroys its half of the keypair on the way out, so without this the entry
  // is unreachable AND permanent. It revokes the sender and only the sender --
  // the device id comes from the sealed session, never from the payload.
  | { kind: 'unpair' }
  | { kind: 'listTerminals' }
  | { kind: 'createTerminal'; name: string; cwd?: string }
  | { kind: 'runCommand'; terminalId: string; command: string }
  | { kind: 'writeToTerminal'; terminalId: string; text: string }
  | { kind: 'closeTerminal'; terminalId: string }
  | { kind: 'subscribe'; terminalId: string }
  | { kind: 'unsubscribe'; terminalId: string }
  // Browse the desktop filesystem so a phone can pick a working folder. Opens at
  // the desktop home, which also lists the desktop's drives, and reaches any
  // local folder from there; `path` absent means home. A network or device path
  // is refused without being touched, and answered with home. Needs
  // `createTerminal` -- it exists only to feed `launchAgent`, and a device that
  // cannot open a terminal has no use for the folder list.
  | { kind: 'listDirectory'; path?: string }
  // Open a terminal in `cwd` and start `agent` in it. `agent` is one of a fixed
  // three, mapped to a binary name on the desktop -- the phone never spells the
  // command, so this is not the arbitrary-execution power that `runCommand`
  // carries and it rides `createTerminal`, not `writeToTerminal`. `cwd` should be
  // a folder the desktop offered; the dispatcher does not re-derive it, so it is
  // validated as a non-empty string that is not a network or device path, and
  // trusted only as far as `create_terminal` itself trusts a cwd.
  //
  // `accountId` (1.66, optional) names the agent account to run it under: a registry id from
  // `listAccounts`, never a path. Absent is today's launch on the default account. An unknown id,
  // one of another agent, or one whose profile folder is gone is refused before a terminal opens.
  | { kind: 'launchAgent'; agent: RemoteAgent; cwd: string; accountId?: string }
  // The accounts `launchAgent` may be given, labels only (RemoteAccount). Rides `createTerminal`
  // like the folder picker, since it exists only to feed `launchAgent`.
  | { kind: 'listAccounts' }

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
  /** Truncate the receiver's copy to this many chars before appending `chunk`.
   *
   *  `null` means append, which is what ordinary output does and what an older
   *  peer on either side falls back to. A number means the desktop redrew part
   *  of the screen: a status line ticking in place rewrites the same few dozen
   *  chars ten times a second, and without this the receiver keeps every frame
   *  as its own line. On the FIRST piece of a split chunk only -- the rest are
   *  appends onto the piece before them.
   *
   *  An empty chunk anchored past the end of any copy (`FORGET_FROM`) goes ahead
   *  of a whole screen. A phone keeps its copy for it and moves its end mark
   *  there, so the screen after it replaces the copy outright. */
  replaceFrom: number | null
}

/** Terminal output, batched.
 *
 *  Many chunks per frame rather than one frame per chunk: the relay bills per
 *  frame and allows a burst of 40, so a frame per echoed keystroke would spend
 *  the whole burst on ordinary typing. */
export interface OutputPayload {
  kind: 'output'
  chunks: OutputChunk[]
}

/** What `onRequest` returns: an answer to exactly one envelope. */
export type RemoteResponse =
  | { kind: 'ok'; id: number; data: unknown }
  | { kind: 'error'; id: number; message: string }

/** Everything the desktop may put on the wire, answers and pushes alike. The
 *  phone switches on `kind` over exactly this union.
 *
 *  Kept as one type because two shapes behind a single discriminator is not a
 *  style problem -- it is a renderer that silently shows nothing. `RemoteResponse`
 *  used to declare an `output` variant with a `chunk` field that nothing
 *  constructed, while the bridge actually sent an `OutputPayload` with `chunks`.
 *  A phone reading `.chunk` off that would have got `undefined` for every field,
 *  with no error anywhere. */
export type RemoteMessage =
  | RemoteResponse
  | OutputPayload
  | { kind: 'status'; terminalId: string; status: AgentStatus; summary: string }
  // Pushed when the user changes the grants in Settings, not only answered on
  // request. Same reason the fan-out is dropped on the same edit: a toggle the
  // phone learns about only on its next attempt leaves the two screens
  // disagreeing about what this device is allowed to do.
  | { kind: 'capabilities'; capabilities: Capabilities }

/** Envelope carrying a request with its correlation id. */
export interface RemoteEnvelope {
  id: number
  request: RemoteRequest
}

// ── Linked machines ──────────────────────────────────────────────────────────
// Two desktops paired the way a phone pairs with one, carrying requests in BOTH
// directions over a single sealed session. Everything here is additive on
// PROTOCOL_VERSION 2. See docs/superpowers/specs/2026-10-05-linked-machines-design.md.

/** Which machine a linked request is for, or came from, as THIS bridge knows it.
 *
 *  `device` is a machine that entered a code this machine created: it is a
 *  `PairedDevice` with `kind: 'desktop'` in the registry, and its room is the one
 *  this machine already opens for every paired device. `link` is a machine whose
 *  code this machine entered: it lives in `BridgeLink`, and this machine dials
 *  its room as `device`. The `id` is the same 16-hex device id on both sides. */
export type LinkTarget = { via: 'device'; id: string } | { via: 'link'; id: string }

/** A link this machine JOINED, as main hands it down.
 *
 *  `secretKey` is a keypair minted for this one link, never the machine
 *  identity: two machines that each host a link to the other would otherwise
 *  derive the SAME session room from the same two keys, and one side would take
 *  a 409 forever. Provisioned in main, like the identity, because `safeStorage`
 *  does not exist in a utilityProcess. */
export interface BridgeLink {
  id: string
  hostPublicKey: string
  relayUrl: string
  sessionRoomId: string
  secretKey: string
}

/** The agents a linked machine may be asked to run headless. */
export type PeerAgent = 'claude' | 'codex' | 'gemini'

/** What one linked machine may ask another.
 *
 *  Deliberately NOT part of `RemoteRequest`: the phone's union is mirrored by
 *  the mobile app and pinned by the parity tests, and a phone is never served
 *  these. They are absent from `requiredCapability` for the same reason
 *  `getCapabilities` is -- a lost interception fails closed for a phone. */
export type PeerRequest =
  | { kind: 'peerHello' }
  | {
      kind: 'peerRun'
      agent: PeerAgent
      prompt: string
      cwd?: string
      write?: boolean
      model?: string
      timeoutMs?: number
    }
  // A long-poll: the answering side holds it up to `waitMs` (≤ 50_000).
  | { kind: 'peerResult'; jobId: string; waitMs?: number }
  | { kind: 'peerCancel'; jobId: string }
  // "I unlinked you." Handled inside the bridge, never forwarded to main.
  | { kind: 'peerBye' }

/** The data of a `peerHello` answer. */
export interface PeerHelloInfo {
  /** The answering machine's own name. */
  name: string
  agents: { claude: boolean; codex: boolean; gemini: boolean }
  /** What the CALLER may do on the answering machine. */
  grants: { run: boolean; write: boolean }
  confirmed: boolean
  /** App version. */
  version: string
}

/** The data of a `peerRun` / `peerResult` / `peerCancel` answer. */
export interface PeerJobView {
  /** 12 hex, minted by the executing machine. */
  jobId: string
  agent: PeerAgent
  status: 'running' | 'done' | 'failed' | 'cancelled'
  /** At most 200_000 chars, and at most 600_002 bytes once written as a JSON
   *  string (linkedJobs MAX_OUTPUT_JSON_BYTES), so an answer always fits one
   *  relay frame; the TAIL is kept on truncation. */
  output?: string
  truncated?: boolean
  error?: string
  startedAt: number
  durationMs?: number
}

/** Every kind in `PeerRequest`. The one list the bridge routes on. */
export const PEER_REQUEST_KINDS: readonly PeerRequest['kind'][] = [
  'peerHello',
  'peerRun',
  'peerResult',
  'peerCancel',
  'peerBye',
]

/** Whether a request kind is one of the linked-machine kinds.
 *
 *  Takes `unknown` because what it is asked about arrived over the network: a
 *  sealed frame proves who sent it, not that the sender spoke this version. */
export function isPeerKind(kind: unknown): kind is PeerRequest['kind'] {
  return (PEER_REQUEST_KINDS as readonly unknown[]).includes(kind)
}

/** At most this many linked machines per install, hosted and joined together.
 *
 *  Sixteen, like the phone's own cap on paired desktops: past a handful, a
 *  list of names is no longer something a person reads, and every link is a
 *  socket held open against the relay for as long as the app runs. */
export const MAX_LINKED_MACHINES = 16

/** Messages main sends down to the bridge process. */
/** One read of a terminal's output stream, as `readOutputFrom` in main produces it. */
export interface OutputSlice {
  output: string
  nextOffset: number
  /** Chars evicted before the reader got to them. Non-zero means output is gone. */
  missed: number
}

/** A terminal's grid size, as the child currently believes it to be. */
export interface TerminalSize {
  cols: number
  rows: number
}

export type HostToBridge =
  | {
      kind: 'init'
      mcpPort: number
      mcpToken: string
      identitySecretKey: string
      devices: PairedDevice[]
      /** The links this machine joined. Their rooms open only when `linked`. */
      links?: BridgeLink[]
      /** Whether phone rooms open. Absent means true: every init sent before
       *  linked machines existed was a phone init. */
      phones?: boolean
      /** Whether desktop-peer rooms and link rooms open. Absent means false, so
       *  turning on Remote never quietly exposes Linked machines -- nor the other
       *  way round, which is why the bridge is told both. */
      linked?: boolean
      /** Whether "Allow browser pairing" is on. Absent means false: browser
       *  pairing is a switch the person turns on, so an init that does not say
       *  never quietly offers it. While false no browser code is minted and the
       *  rooms of browsers already paired stay shut. */
      web?: boolean
    }
  /** `capabilities` is what the user granted in Settings before the QR was
   *  shown. Optional so an older host still pairs -- absent means nothing is
   *  granted, which is what pairing did before the choice existed.
   *
   *  `link` makes it a code for ANOTHER COMPUTER rather than a phone: it lives
   *  five minutes instead of ninety seconds, is announced with a `linkCode`, and
   *  accepts only a hello marked `peer: 'desktop'`.
   *
   *  `web` makes it a code for a BROWSER: three minutes, announced with a
   *  `webCode`, and the device that answers is marked `platform: 'web'`. Refused
   *  while "Allow browser pairing" is off. */
  | {
      kind: 'beginPairing'
      label: string
      capabilities?: Capabilities
      link?: boolean
      web?: boolean
    }
  | { kind: 'cancelPairing' }
  | { kind: 'revokeDevice'; deviceId: string }
  | { kind: 'setCapabilities'; deviceId: string; capabilities: Capabilities }
  /** The desktop user compared the safety words and they match: the phone gets
   *  the capabilities on its record from now on. */
  | { kind: 'confirmDevice'; deviceId: string }
  // PTY output, pushed down from main. Main already owns the rolling window and the
  // per-terminal offsets (terminalOutputBuffer.ts), so the bridge is handed slices
  // rather than reaching back for them -- it never touches the PTY.
  //
  // `size` is the geometry the child was drawing for when it wrote these bytes.
  // A TUI redraws by addressing cells -- move to row 4, erase to end of line --
  // so the same bytes replayed into a grid of a different width do not merely
  // wrap differently, they land on different cells. Optional because it is
  // unknown for a terminal that has already gone; the bridge keeps whatever size
  // it had rather than guessing a new one.
  //
  // `reset` marks main's OPENING read of a terminal: the first since it joined
  // the watched set, or since its id was dropped. The slice is then the whole
  // window from its start, not the next part of a stream, so the bridge throws
  // away any screen it was keeping for that id and builds a new one from these
  // bytes -- and tells the phones to replace what they hold, even when the
  // window is empty. Optional, and absent on every ordinary slice. This message
  // never leaves the machine (the bridge ships with main), so no phone ever
  // sees the field.
  | {
      kind: 'terminalOutput'
      terminalId: string
      slice: OutputSlice
      size?: TerminalSize
      reset?: boolean
    }
  // Agent status, derived in main from the same rolling buffer the slices come
  // from. It is computed there rather than here because the detector needs the
  // WINDOW and the bridge is only ever handed increments -- and because the
  // terminal's name, which the detector keys several of its rules off, lives in
  // main's session record and nowhere the bridge can see.
  | { kind: 'terminalStatus'; terminalId: string; status: AgentStatus; summary: string }
  | { kind: 'shutdown' }
  // Enter a code another computer created. `secretKey` is a FRESH keypair for
  // this one link (see `BridgeLink`); `label` is what this machine suggests the
  // other one call it. Answered with `linkJoined` or `joinFailed`.
  | { kind: 'joinLink'; code: string; secretKey: string; label: string }
  | { kind: 'cancelJoin' }
  // The whole joined-link list. The bridge diffs it against the rooms it holds.
  | { kind: 'setLinks'; links: BridgeLink[] }
  | { kind: 'renameDevice'; deviceId: string; label: string }
  // A request to a linked machine, answered with `linkCallResult` under the same
  // `callId`. Main mints the id.
  | { kind: 'linkCall'; callId: string; target: LinkTarget; request: PeerRequest; timeoutMs: number }
  // Main's answer to a `peerRequest`, under the bridge's `callId`.
  | { kind: 'peerReply'; callId: string; ok: true; data: unknown }
  | { kind: 'peerReply'; callId: string; ok: false; message: string }

/** Where a desktop stands on its own relay, over every room it holds there.
 *  `online` -- the relay seated at least one. `connecting` -- it holds rooms and
 *  none is seated: dialling, or backing off after a refusal (a dead relay stays
 *  here). `idle` -- it holds none: nothing paired, no QR open, nothing to dial. */
export type RelayReach = 'idle' | 'connecting' | 'online'

/** Messages the bridge sends up to main. */
export type BridgeToHost =
  | { kind: 'ready' }
  // No verificationPhrase: the safety number needs BOTH public keys and the
  // device's does not exist until it answers. It arrives in its own message below.
  //
  // `linkCode` is present for a link offer only: the same payload as the QR,
  // wrapped as text a person can carry between two computers (`linkCode.ts`).
  //
  // `webCode` is present for a browser offer only: the same payload again, behind
  // the web prefix (`webCode.ts`). A browser offer has no QR, so `qrPayload` is
  // still sent -- main needs it for nothing but the offer's bookkeeping -- but it
  // is never shown.
  | { kind: 'pairingCode'; qrPayload: string; expiresAt: number; linkCode?: string; webCode?: string }
  | { kind: 'verificationPhrase'; deviceId: string; phrase: string }
  // `claimedLabel` is what the other end said about itself in its hello, cleaned,
  // and nothing else: `device.label` is the name the user typed here when they
  // typed one. Browser pairing shows the first as the browser's claim.
  | { kind: 'paired'; device: PairedDevice; claimedLabel?: string }
  | { kind: 'devicesChanged'; devices: PairedDevice[] }
  | { kind: 'attachedChanged'; attachedDeviceIds: string[] }
  // Which terminals at least one phone is watching. Main pumps PTY output for
  // exactly this set: without it main would either serialise every terminal
  // across the process boundary or none of them, and the bridge is the only
  // side that knows which a device actually subscribed to.
  | { kind: 'subscriptionsChanged'; terminalIds: string[] }
  // Reachability, which is not the same as paired: a device stays paired while
  // the phone is in a tunnel. Settings shows the two separately.
  | { kind: 'deviceConnected'; deviceId: string }
  | { kind: 'deviceDisconnected'; deviceId: string }
  // `scope: 'link'` marks an error about Linked machines -- a link room the
  // relay cut, a link record the bridge refused, a code for another computer.
  // Main shows it under Settings ▸ Linked machines and keeps it out of the
  // phone pane. Absent means what every error meant before linked machines
  // existed: Remote's to show, unless the offer it concerns says otherwise.
  | { kind: 'error'; message: string; scope?: 'link' }
  // The joining side of a link pairing, finished. Everything in it is derived
  // from the two keys or read off the authenticated ack; `phrase` is the safety
  // number the user compares with the other screen before main trusts the link.
  | {
      kind: 'linkJoined'
      publicKey: string
      hostPublicKey: string
      hostName: string | null
      deviceId: string
      sessionRoomId: string
      relayUrl: string
      phrase: string
    }
  | { kind: 'joinFailed'; message: string }
  | { kind: 'linkCallResult'; callId: string; ok: true; data: unknown }
  | { kind: 'linkCallResult'; callId: string; ok: false; message: string }
  // A linked machine asked something only main can answer. Reply with
  // `peerReply` under the same `callId`.
  | { kind: 'peerRequest'; callId: string; from: LinkTarget; request: PeerRequest }
  // Reachability of a JOINED link. Hosted desktop peers report through
  // `deviceConnected` / `deviceDisconnected`, like every other paired device.
  | { kind: 'linkStateChanged'; id: string; attached: boolean }
  // The other machine unlinked this one. The bridge has already dropped its side.
  | { kind: 'linkBye'; from: LinkTarget }
  // On every change, and once at `init` so main never carries the last child's
  // word into this one. Not a device's reachability: seated alone is `online`
  // here and still `deviceDisconnected` for the phone.
  | { kind: 'relayState'; state: RelayReach }

/** The relay refuses -- and cuts the connection on -- any frame larger than this.
 *
 *  Mirrors `MAX_FRAME_BYTES` in `relay/src/quota.ts`. The two packages cannot
 *  share a module (one compiles for workerd, the other for Electron), so
 *  `tests/electron/remoteOutputChunker.test.ts` imports both and asserts they
 *  agree. Without that guard the drift shows up as a phone that disconnects
 *  under load, which looks like a network fault and is not.
 */
export const RELAY_MAX_FRAME_BYTES = 1_048_576

/** How long a paired phone may go unseen before the desktop forgets it.
 *
 *  The design promises that "idle pairings auto-expire", and a pairing that
 *  never expires is a key that outlives the phone it was minted for -- a lost
 *  handset stays authorised until somebody remembers to revoke it. Thirty days
 *  is long enough that a holiday does not cost the user a re-pair, and short
 *  enough that a drawer full of old phones does not accumulate access.
 *
 *  Counted from `lastSeenAt`, which the bridge advances on every request a
 *  device makes. */
export const DEVICE_IDLE_EXPIRY_MS = 30 * 24 * 60 * 60 * 1000

/** How often the bridge looks for devices that have aged out.
 *
 *  Six hours, not six seconds: expiry is measured in days, and a sweep is only
 *  ever going to find something at the granularity the thing it sweeps for
 *  changes. The bridge also sweeps once at startup, which is what catches a
 *  desktop that was closed for the whole of a device's idle window. */
export const DEVICE_EXPIRY_SWEEP_MS = 6 * 60 * 60 * 1000

/** How stale `lastSeenAt` may get before the bridge tells main about it.
 *
 *  Every request a phone makes advances the timestamp, and announcing each one
 *  would rewrite `remote-devices.json` per keystroke. Settings rounds the column
 *  to the minute and redraws it on a one-minute tick, so anything finer than
 *  this could not be seen even if it were sent. */
export const SEEN_ANNOUNCE_INTERVAL_MS = 60_000

/** Where a desktop dials when the user has not named a relay of their own.
 *
 *  `wss:` and not `ws:`. Every frame that crosses it is already sealed end to
 *  end, so plaintext transport would not leak a keystroke -- but it would expose
 *  the room ids to any middlebox on the path, which is enough to map who talks to
 *  whom and when. It also makes the app's default traffic look strippable.
 *
 *  Lives here rather than in `remoteSettings` so the bridge child -- which reads
 *  it out of `TERMPOLIS_RELAY_URL` and must have a fallback -- and main agree by
 *  construction instead of by two matching string literals. */
export const DEFAULT_RELAY_URL = 'wss://relay.termpolis.com'

/** Which limit a peer hit, as the relay names it just before cutting it off.
 *
 *  Mirrors `QuotaLimit` in `relay/src/wire.ts`, for the reason
 *  `RELAY_MAX_FRAME_BYTES` mirrors `MAX_FRAME_BYTES`: the two packages compile for
 *  different runtimes and cannot share a module. */
export type QuotaLimit = 'frame-size' | 'frame-rate' | 'connection-bytes' | 'idle'

/** The relay's own messages -- the only frames it authors, and the only ones it
 *  reads. They arrive as JSON TEXT on the same socket as sealed payload, which is
 *  BINARY and opaque. Mirrors `ControlFrame` in `relay/src/wire.ts`.
 *
 *  `role` is `string` rather than a union: nothing here acts on it, and a relay is
 *  not trusted to be truthful about it anyway. `kind` and `hello.peer` are the
 *  only fields that change what this client does. */
export type RelayControlFrame =
  | { kind: 'hello'; role: string; peer: boolean }
  | { kind: 'peer-joined'; role: string }
  | { kind: 'peer-gone'; role: string }
  | { kind: 'quota-exceeded'; limit: QuotaLimit }
