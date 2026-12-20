import {
  REMOTE_KEYS_LOCKED,
  createRemoteHost,
  type LinkedBridgePort,
  type LinkedInit,
  type RemoteEvent,
  type RemoteHost,
  type RemoteStatusView,
} from './remoteBridgeHost'
import {
  clearRemoteDisabled,
  createRemoteBridgeTransport,
  isRemoteBridgeRunning,
  isRemoteDisabled,
  onBridgeMessage,
  sendToBridge,
  setBridgeSpawner,
  startRemoteBridge,
  stopRemoteBridge,
  type BridgeHandle,
} from './remoteBridgeSupervisor'
import { coerceCapabilities } from './remoteDeviceStore'
import {
  DEFAULT_RELAY_URL,
  NO_CAPABILITIES,
  type BridgeToHost,
  type Capabilities,
  type OutputSlice,
  type TerminalSize,
} from './remoteBridge/protocol'
import { sanitizeDeviceLabel } from './remoteBridge/deviceLabel'
import { isSecureRelayUrl } from './remoteBridge/relayUrl'
import type { TerminalSnapshot } from './remoteStatusPump'
import { keyStorageMode } from './secureKeyStore'
import { ok, err } from './ipcResult'
import { onBeforeResize } from './ptyResizeFlush'

export { REMOTE_KEYS_LOCKED }

/**
 * The app's single remote host: one bridge, one device registry, one IPC surface.
 *
 * `index.ts` owns nothing here but the bindings -- the BrowserWindow it pushes
 * to, the terminal buffers it reads from, and the real fork. Everything else is
 * in `remoteBridgeHost.ts`, which has no Electron in it at all.
 */

export interface RemoteHostBinding {
  userDataDir: string
  mcpPort: number
  mcpToken: string
  sendStatus(status: RemoteStatusView): void
  sendEvent(event: RemoteEvent): void
  readOutput(terminalId: string, fromOffset: number): OutputSlice
  readRecent(terminalId: string): TerminalSnapshot | null
  /** The geometry the terminal is actually running at, or null once it has
   *  closed. It rides along with every slice because the bridge emulates those
   *  bytes, and a redraw meant for one grid replayed into another lands on the
   *  wrong cells. */
  terminalSize(terminalId: string): TerminalSize | null
  /** How a bridge child is forked. Injected so tests never fork anything; the
   *  app passes `realBridgeTransport`. */
  createTransport(relayUrl: string): BridgeHandle
  /** Linked machines' switch and joined links, asked at every bridge start and
   *  respawn and on `refreshRemoteLinked()`. The one bridge runs while Remote OR
   *  Linked machines is on. Optional: absent means Linked machines is off. */
  linkedInit?: () => LinkedInit
  /** Linked machines' half of "Start over": forget the links it holds in memory. */
  linkedStartOver?: () => void
  /** The terminals a phone's list shows, so their status badges stay current. */
  listTerminalIds?: () => string[]
}

/** Answered by every remote channel while the feature has not started -- which is
 *  every run where remote never came up, since the renderer's Settings pane asks
 *  for status regardless. A message, not a throw: an unhandled rejection in the
 *  renderer would surface as a blank pane with nothing to read. */
export const REMOTE_UNAVAILABLE = 'Remote access is not running in this session'

/** Answered by the three channels that only POST to the bridge and cannot wait
 *  for an answer. `sendToBridge` is `handle?.postMessage(...)` -- with the child
 *  down it discards the message and reports nothing, so without this the
 *  renderer is told the pairing/revoke/capability change succeeded and then
 *  waits forever for a result the bridge was never asked to produce. */
export const REMOTE_NOT_RUNNING =
  'Remote access is off. Switch on "Allow phones to connect" first.'

/** Answered by the Remote channels that change a device, when the device is a
 *  linked computer. The phone UI never lists one, so only a confused or hostile
 *  renderer gets here -- and acting on it would unlink a machine without the
 *  goodbye Linked machines sends, or hand a computer phone capabilities. */
export const REMOTE_LINKED_DEVICE =
  'That device is a linked computer. Manage it under Settings ▸ Linked machines.'

/** Answered by `remote:begin-pairing` when a browser code is asked for while
 *  "Allow browser pairing" is off. */
export const REMOTE_BROWSER_OFF = 'Browser pairing is off. Switch on "Allow browser pairing" first.'

/** Answered by `remote:set-relay-url` for an address a save will not take. */
export const REMOTE_RELAY_URL_RULE =
  'Relay URL must be a wss:// address (ws:// only to this computer: localhost or 127.0.0.1).'

/** "Encrypt keys now" on a computer with no keychain: there is nothing to seal them with. */
export const REMOTE_KEYS_NO_KEYCHAIN =
  'There is no keychain on this computer to encrypt the keys with. Install and unlock a keyring (GNOME Keyring or KWallet), then restart Termpolis.'

/** "Start over" asked of keys that open. Refused: that would throw away every pairing that works. */
export const REMOTE_KEYS_NOT_LOCKED = "Start over is only for keys this computer can't open. These open, so nothing was changed."

/** The lead of each key action's failure; the reason follows. */
export const REMOTE_KEYS_NOT_ENCRYPTED = "Termpolis couldn't encrypt every key, and each one is either encrypted or exactly as it was:"
export const REMOTE_START_OVER_FAILED = "Termpolis couldn't start over, so nothing was changed:"

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))

let host: RemoteHost | null = null
let handler: ((m: BridgeToHost) => void) | null = null
let subscribed = false
/** Removes the reader that makes the phone pump send what it holds before a terminal is resized. Set
 *  while a host runs: with Remote off nothing is registered, so a resize costs the remote nothing. */
let unhookResizeFlush: (() => void) | null = null

/** Linked machines' listeners. Held here rather than on a host so they outlive a
 *  host stop/start, and so `linkedHost.ts` can subscribe BEFORE Remote starts --
 *  which it has to: Remote starts once the MCP port binds, and its `start()`
 *  asks `linkedInit` straight away. */
const linkedListeners = new Set<(m: BridgeToHost) => void>()

/** The bridge as Linked machines sees it, valid at any time. With no host it
 *  answers "down": nothing running, nothing attached, sends dropped -- the same
 *  as a host whose bridge is stopped. */
const linkedPort: LinkedBridgePort = {
  running: () => host?.linkedPort().running() ?? false,
  send: (msg) => host?.linkedPort().send(msg),
  onMessage(cb) {
    linkedListeners.add(cb)
    return () => {
      linkedListeners.delete(cb)
    }
  },
  desktopPeers: () => host?.linkedPort().desktopPeers() ?? [],
  attachedDeviceIds: () => host?.linkedPort().attachedDeviceIds() ?? new Set<string>(),
  verificationPhraseFor: (deviceId) => host?.linkedPort().verificationPhraseFor(deviceId) ?? null,
  relayUrl: () => host?.linkedPort().relayUrl() ?? DEFAULT_RELAY_URL,
  linkOfferLive: () => host?.linkedPort().linkOfferLive() ?? false,
  relay: () => host?.linkedPort().relay() ?? 'idle',
  keys: () => host?.linkedPort().keys() ?? { keyStorage: keyStorageMode(), keysUnencrypted: false },
}

/* c8 ignore start -- only reachable inside a packaged/dev Electron run, exactly
   like the transport it wraps. Named so `index.ts` holds no fork logic of its own. */
export function realBridgeTransport(relayUrl: string): BridgeHandle {
  return createRemoteBridgeTransport(undefined, relayUrl)
}
/* c8 ignore stop */

/** A child that falls silent once it has been killed.
 *
 *  The supervisor reads every `exit` as a crash of the CURRENT child. A child
 *  killed by a stop exits a moment later -- after the restart that followed has
 *  already spawned its replacement -- and that late exit would clear the new
 *  child's handle and spawn a third, leaving the second running, unkilled, in
 *  every relay seat the third then dials (a 409 each). Restarts are routine now:
 *  switching Remote or Linked machines while the other is on is one. Anything
 *  else a killed child says describes a bridge main has already let go of. */
function quietOnceKilled(child: BridgeHandle): BridgeHandle {
  let killed = false
  return {
    postMessage: (msg) => child.postMessage(msg),
    on(event: 'message' | 'exit', cb: (arg: never) => void): void {
      const live = (arg: unknown): void => {
        if (!killed) cb(arg as never)
      }
      if (event === 'message') child.on('message', live)
      else child.on('exit', live)
    },
    kill: () => {
      killed = true
      child.kill()
    },
  }
}

export function startRemoteBridgeHost(binding: RemoteHostBinding): void {
  if (host) return
  host = createRemoteHost({
    userDataDir: binding.userDataDir,
    mcpPort: binding.mcpPort,
    mcpToken: binding.mcpToken,
    sendStatus: binding.sendStatus,
    sendEvent: binding.sendEvent,
    readOutput: binding.readOutput,
    readRecent: binding.readRecent,
    terminalSize: binding.terminalSize,
    startBridge: (init, relayUrl) => {
      // Re-armed on every launch: the spawner closes over the relay URL, and the
      // supervisor calls it again on a crash restart. Wiring it once at bootstrap
      // would make a changed relay address take effect only until the first crash.
      setBridgeSpawner(() => quietOnceKilled(binding.createTransport(relayUrl)))
      // The factory itself, not its result: the supervisor asks it again on a
      // crash respawn, so the new child gets the devices and links of now.
      startRemoteBridge(init)
    },
    stopBridge: stopRemoteBridge,
    sendToBridge,
    onBridgeMessage: (cb) => {
      handler = cb
      if (subscribed) return
      subscribed = true
      // One subscription for the life of the process, dispatching to whichever
      // host is current. The supervisor has no unsubscribe, so a stop/start cycle
      // that subscribed again would leave the previous host's handler live --
      // still writing its stale device list to disk on every `devicesChanged`.
      onBridgeMessage((m) => handler?.(m))
    },
    isBridgeRunning: isRemoteBridgeRunning,
    isDisabled: isRemoteDisabled,
    clearDisabled: clearRemoteDisabled,
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    linkedInit: binding.linkedInit,
    linkedStartOver: binding.linkedStartOver,
    listTerminalIds: binding.listTerminalIds,
  })
  // Before `start()`, so nothing the new bridge says is missed. Each listener is
  // guarded on its own: one that throws must not deafen the others.
  host.linkedPort().onMessage((m) => {
    for (const cb of [...linkedListeners]) {
      try {
        cb(m)
      } catch {
        /* a listener's fault is its own */
      }
    }
  })
  // The terminal manager runs this ahead of every resize that changes a size, with the old size still
  // in force (ptyResizeFlush.ts). Installed with the host and removed with it.
  unhookResizeFlush = onBeforeResize((terminalId) => flushTerminalOutput(terminalId))
  host.start()
}

export function stopRemoteBridgeHost(): void {
  unhookResizeFlush?.()
  unhookResizeFlush = null
  host?.stop()
  host = null
  handler = null
}

/** The one bridge as Linked machines uses it. Never null: valid before Remote
 *  starts and across a stop/start, so a subscription made once lasts the run. */
export function remoteLinkedPort(): LinkedBridgePort {
  return linkedPort
}

/** Re-read `linkedInit` and start, stop, restart or re-link the bridge to match.
 *  Call after every change to Linked machines' switch or joined links. A no-op
 *  while Remote has not started -- its `start()` reads `linkedInit` itself. */
export function refreshRemoteLinked(): void {
  host?.refreshLinked()
}

/** Ask the bridge for a code for another computer. It replaces any phone QR,
 *  and answers with a `pairingCode` carrying `linkCode` -- or a plain `error`
 *  while `linkOfferLive()` is true. */
export function beginRemoteLinkPairing(label?: string): void {
  host?.beginLinkPairing(label)
}

/** Withdraw this machine's code for another computer, and only that. */
export function cancelRemoteLinkPairing(): void {
  host?.cancelLinkPairing()
}

/** "Encrypt keys now", for either pane. Null when it is done, else what to tell
 *  the user. */
export function encryptRemoteKeys(): string | null {
  if (!host) return REMOTE_UNAVAILABLE
  if (keyStorageMode() !== 'keychain') return REMOTE_KEYS_NO_KEYCHAIN
  try {
    host.encryptKeys()
    return null
  } catch (e) {
    return `${REMOTE_KEYS_NOT_ENCRYPTED} ${messageOf(e)}`
  }
}

/** "Start over", for either pane -- each checks first that its keys are the
 *  locked ones. Null when it is done, else what to tell the user. */
export function startOverRemoteKeys(): string | null {
  if (!host) return REMOTE_UNAVAILABLE
  try {
    host.startOver()
    return null
  } catch (e) {
    return `${REMOTE_START_OVER_FAILED} ${messageOf(e)}`
  }
}

/** Both called from the PTY data path, on every chunk. A null host has to be
 *  free, not merely cheap -- this runs ahead of the renderer's own write. */
export function noteTerminalOutput(terminalId: string): void {
  host?.noteTerminalOutput(terminalId)
}

/** Send the phone what the output pump holds, now. Called, through ptyResizeFlush, just before a
 *  terminal's pty is resized: bytes drawn for the old size must be read at the old size. */
export function flushTerminalOutput(terminalId: string): void {
  host?.flushTerminalOutput(terminalId)
}

export function noteTerminalClosed(terminalId: string): void {
  host?.noteTerminalClosed(terminalId)
}

/** The device label as the user typed it, made safe. The bridge applies the
 *  same treatment to the name the PHONE sends -- see `deviceLabel.ts` -- so
 *  neither end can put an escape sequence in the device list. */
function sanitizeLabel(raw: unknown, fallback = 'Phone'): string {
  return sanitizeDeviceLabel(raw) || fallback
}

function deviceIdOf(input: unknown): string {
  const raw = (input as { deviceId?: unknown } | undefined)?.deviceId
  return typeof raw === 'string' ? raw.trim() : ''
}

/** Whether a device id names a linked computer rather than a phone. */
function isLinkedComputer(remote: RemoteHost, deviceId: string): boolean {
  return remote
    .linkedPort()
    .desktopPeers()
    .some((d) => d.id === deviceId)
}

/** Why a channel that needs the bridge can't have it, or null when it can. The
 *  keys first: while they are locked the bridge never starts, and "switch it
 *  on" would send the user round a switch that is already on. */
function bridgeRefusal(status: RemoteStatusView): string | null {
  if (status.keyStorage === 'locked') return REMOTE_KEYS_LOCKED
  return status.running ? null : REMOTE_NOT_RUNNING
}

/** Validate a capability payload, or say why it is not one.
 *
 *  The one place a compromised renderer could grant itself `writeToTerminal`, so
 *  it rejects rather than coerces: a payload that is not exactly four booleans is
 *  a bug or an attack, and answering it with "granted nothing" would hide both.
 *  `coerceCapabilities` still rebuilds the object afterwards, so an extra key
 *  that passed the shape check cannot ride along into the registry. */
function readCapabilities(input: unknown): { caps: Capabilities } | { error: string } {
  const raw = (input as { capabilities?: unknown } | undefined)?.capabilities
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { error: 'Capabilities must be an object' }
  }
  const record = raw as Record<string, unknown>
  const bad = (Object.keys(NO_CAPABILITIES) as (keyof Capabilities)[]).filter(
    (key) => key in record && typeof record[key] !== 'boolean',
  )
  if (bad.length > 0) return { error: `Capability flags must be booleans: ${bad.join(', ')}` }
  return { caps: coerceCapabilities(record) }
}

export interface RemoteIpcLike {
  handle(channel: string, listener: (event: unknown, input?: unknown) => unknown): void
}

/**
 * Register the remote channels. Safe to call before the host starts -- every
 * handler resolves the singleton at call time, because `index.ts` registers IPC
 * during bootstrap and starts remote only once the MCP port is bound.
 */
export function registerRemoteIpc(ipc: RemoteIpcLike): void {
  ipc.handle('remote:status', () => (host ? ok(host.status()) : err(REMOTE_UNAVAILABLE)))

  ipc.handle('remote:set-enabled', (_e, input) => {
    if (!host) return err(REMOTE_UNAVAILABLE)
    // `=== true`, so a malformed payload turns remote OFF rather than on. The
    // safe direction for a switch that opens a network path.
    host.setEnabled((input as { enabled?: unknown } | undefined)?.enabled === true)
    return ok(host.status())
  })

  ipc.handle('remote:set-relay-url', (_e, input) => {
    if (!host) return err(REMOTE_UNAVAILABLE)
    const raw = (input as { relayUrl?: unknown } | undefined)?.relayUrl
    const wanted = typeof raw === 'string' ? raw.trim() : ''
    // Asked here, by the rule the store applies, rather than read back from the
    // store afterwards. It keeps the previous address when it refuses one, and
    // the old read-back missed the case that matters most: a plain ws://
    // address an older version saved, typed again, IS the previous address --
    // the field would look saved and nothing would connect.
    if (!isSecureRelayUrl(wanted)) return err(REMOTE_RELAY_URL_RULE)
    host.setRelayUrl(wanted)
    return ok(host.status())
  })

  ipc.handle('remote:begin-pairing', (_e, input) => {
    if (!host) return err(REMOTE_UNAVAILABLE)
    const status = host.status()
    const refusal = bridgeRefusal(status)
    if (refusal) return err(refusal)
    // Only when the renderer actually sent a grant. Absent means "grant nothing",
    // the way pairing behaved before the choice existed; a malformed one is
    // refused outright rather than silently downgraded, for the same reason
    // `remote:set-capabilities` refuses it -- this is the other door to
    // `writeToTerminal`, and answering "granted nothing" would hide both a bug
    // and an attack.
    const wanted = (input as { capabilities?: unknown } | undefined)?.capabilities
    let capabilities: Capabilities | undefined
    if (wanted !== undefined) {
      const read = readCapabilities(input)
      if ('error' in read) return err(read.error)
      capabilities = read.caps
    }
    const label = (input as { label?: unknown } | undefined)?.label
    // `=== true`, so a malformed flag asks for a phone's QR, never a browser's code.
    if ((input as { browser?: unknown } | undefined)?.browser === true) {
      if (!status.allowBrowserPairing) return err(REMOTE_BROWSER_OFF)
      host.beginPairing(sanitizeLabel(label, 'Browser'), capabilities, true)
    } else {
      host.beginPairing(sanitizeLabel(label), capabilities)
    }
    return ok(host.status())
  })

  ipc.handle('remote:cancel-pairing', () => {
    if (!host) return err(REMOTE_UNAVAILABLE)
    host.cancelPairing()
    return ok(host.status())
  })

  ipc.handle('remote:revoke-device', (_e, input) => {
    if (!host) return err(REMOTE_UNAVAILABLE)
    const deviceId = deviceIdOf(input)
    if (!deviceId) return err('A device id is required')
    if (isLinkedComputer(host, deviceId)) return err(REMOTE_LINKED_DEVICE)
    const refusal = bridgeRefusal(host.status())
    if (refusal) return err(refusal)
    host.revokeDevice(deviceId)
    return ok(host.status())
  })

  ipc.handle('remote:set-capabilities', (_e, input) => {
    if (!host) return err(REMOTE_UNAVAILABLE)
    const deviceId = deviceIdOf(input)
    if (!deviceId) return err('A device id is required')
    const read = readCapabilities(input)
    if ('error' in read) return err(read.error)
    if (isLinkedComputer(host, deviceId)) return err(REMOTE_LINKED_DEVICE)
    const refusal = bridgeRefusal(host.status())
    if (refusal) return err(refusal)
    host.setDeviceCapabilities(deviceId, read.caps)
    return ok(host.status())
  })

  // The desktop half of pairing: the user read the words on both screens and
  // they match. Until then the bridge grants the phone nothing (1.60), which
  // works with every phone app, since the phone is not asked anything.
  ipc.handle('remote:confirm-device', (_e, input) => {
    if (!host) return err(REMOTE_UNAVAILABLE)
    const deviceId = deviceIdOf(input)
    if (!deviceId) return err('A device id is required')
    if (isLinkedComputer(host, deviceId)) return err(REMOTE_LINKED_DEVICE)
    const status = host.status()
    const refusal = bridgeRefusal(status)
    if (refusal) return err(refusal)
    if (!status.devices.some((d) => d.id === deviceId)) return err('That device is not paired with this desktop')
    host.confirmDevice(deviceId)
    return ok(host.status())
  })

  // `=== true`, so a malformed payload leaves phone agents asking first.
  ipc.handle('remote:set-unattended-agents', (_e, input) => {
    if (!host) return err(REMOTE_UNAVAILABLE)
    host.setUnattendedAgents((input as { enabled?: unknown } | undefined)?.enabled === true)
    return ok(host.status())
  })

  // `=== true`, so a malformed payload leaves browser pairing off.
  ipc.handle('remote:set-allow-browser', (_e, input) => {
    if (!host) return err(REMOTE_UNAVAILABLE)
    host.setAllowBrowser((input as { enabled?: unknown } | undefined)?.enabled === true)
    return ok(host.status())
  })

  ipc.handle('remote:verification-phrase', (_e, input) => {
    if (!host) return err(REMOTE_UNAVAILABLE)
    const deviceId = deviceIdOf(input)
    if (!deviceId) return err('A device id is required')
    if (isLinkedComputer(host, deviceId)) return err(REMOTE_LINKED_DEVICE)
    // The words are made from this desktop's key, which a locked one can't give.
    if (host.status().keyStorage === 'locked') return err(REMOTE_KEYS_LOCKED)
    const phrase = host.verificationPhraseFor(deviceId)
    if (!phrase) return err('That device is not paired with this desktop')
    return ok({ deviceId, phrase })
  })

  ipc.handle('remote:encrypt-keys', () => {
    if (!host) return err(REMOTE_UNAVAILABLE)
    const problem = encryptRemoteKeys()
    return problem ? err(problem) : ok(host.status())
  })

  ipc.handle('remote:start-over', () => {
    if (!host) return err(REMOTE_UNAVAILABLE)
    // Only for an identity that can't be opened. Any other day this would throw
    // away every pairing that works, at one click from a confused or hostile
    // renderer.
    if (host.status().keyStorage !== 'locked') return err(REMOTE_KEYS_NOT_LOCKED)
    const problem = startOverRemoteKeys()
    return problem ? err(problem) : ok(host.status())
  })
}

/** @internal test-only */
export function _resetRemoteHostForTests(): void {
  unhookResizeFlush?.()
  unhookResizeFlush = null
  host = null
  handler = null
  subscribed = false
  linkedListeners.clear()
}
