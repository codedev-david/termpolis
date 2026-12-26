import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

// A mutable copy, so a test can make one file operation fail the way a held-open file does.
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>()
  return { ...actual, default: { ...actual } }
})

import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { listRetiredSecrets, setSafeStorage, writeSecret } from '../../src/main/secureKeyStore'
import {
  deriveVerificationPhrase,
  generateIdentity,
} from '../../src/main/remoteBridge/sealedChannel'
import { deriveSessionRoomId } from '../../src/main/remoteBridge/sessionCrypto'
import {
  DEFAULT_RELAY_URL,
  NO_CAPABILITIES,
  type BridgeToHost,
  type HostToBridge,
  type PairedDevice,
  type TerminalSize,
} from '../../src/main/remoteBridge/protocol'
import { loadRemoteDevices, remoteDevicesPath, saveRemoteDevices } from '../../src/main/remoteDeviceStore'
import { remoteIdentityPath } from '../../src/main/remoteIdentityStore'
import { identityOf } from './fixtures/remoteIdentity'
import { loadRemoteSettings, saveRemoteSettings } from '../../src/main/remoteSettings'
import {
  MAX_LISTED_STATUS,
  REMOTE_KEYS_LOCKED,
  STATUS_WATCH_REFRESH_MS,
  createRemoteHost,
  type RemoteEvent,
  type RemoteHost,
  type RemoteHostDeps,
  type RemoteStatusView,
} from '../../src/main/remoteBridgeHost'

const XOR = 0x5a
function fakeSafeStorage() {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from([...Buffer.from(s, 'utf8')].map((b) => b ^ XOR)),
    decryptString: (b: Buffer) => Buffer.from([...b].map((x) => x ^ XOR)).toString('utf8'),
  }
}

const PHONE = generateIdentity()

function pairedDevice(over: Partial<PairedDevice> = {}): PairedDevice {
  return {
    id: 'dev1',
    label: 'Pixel 9 Pro',
    publicKey: PHONE.publicKey,
    sessionRoomId: 'c9dc49b87f0dc983be61f034ceab7c52',
    capabilities: { ...NO_CAPABILITIES, read: true },
    pairedAt: 1_700_000_000_000,
    lastSeenAt: 1_700_000_000_000,
    ...over,
  }
}

let dir: string
let harness: ReturnType<typeof makeHarness>

/** The host with every seam recorded: the supervisor, the renderer and the
 *  terminal buffers are all injected, so nothing here touches Electron.
 *  `extra` adds or replaces deps for one test. */
function makeHarness(extra: Partial<RemoteHostDeps> = {}) {
  const started: Array<{ init: Omit<Extract<HostToBridge, { kind: 'init' }>, 'kind'>; relayUrl: string }> = []
  const posted: HostToBridge[] = []
  const statuses: RemoteStatusView[] = []
  const events: RemoteEvent[] = []
  const timers: Array<() => void> = []
  let bridgeListener: (m: BridgeToHost) => void = () => {}
  let running = false
  let disabled = false
  let cleared = 0
  const text: Record<string, string> = {}
  let size: TerminalSize | null = { cols: 80, rows: 24 }

  const host: RemoteHost = createRemoteHost({
    userDataDir: dir,
    mcpPort: 3369,
    mcpToken: 'mcp-token',
    sendStatus: (s) => statuses.push(s),
    sendEvent: (e) => events.push(e),
    readOutput: (id, from) => {
      const all = text[id] ?? ''
      return { output: all.slice(from), nextOffset: all.length, missed: 0 }
    },
    readRecent: (id) => (id in text ? { output: text[id], name: id } : null),
    terminalSize: () => size,
    // A factory, asked at once as the supervisor's spawn does -- and again on
    // every respawn, which `remoteHostLinked.test.ts` exercises.
    startBridge: (init, relayUrl) => {
      started.push({ init: init(), relayUrl })
      running = true
    },
    stopBridge: () => {
      running = false
    },
    sendToBridge: (msg) => posted.push(msg),
    onBridgeMessage: (cb) => {
      bridgeListener = cb
    },
    isBridgeRunning: () => running,
    isDisabled: () => disabled,
    clearDisabled: () => {
      disabled = false
    },
    setTimer: (fn) => {
      timers.push(fn)
      return timers.length
    },
    clearTimer: () => {
      cleared++
    },
    ...extra,
  })

  return {
    host,
    get cleared() {
      return cleared
    },
    started,
    posted,
    statuses,
    events,
    /** Deliver a message as the bridge child would. */
    fromBridge: (m: BridgeToHost) => bridgeListener(m),
    write: (id: string, s: string) => {
      text[id] = (text[id] ?? '') + s
    },
    /** Fire every timer the pump has scheduled. */
    tick: () => {
      const due = timers.splice(0, timers.length)
      for (const fn of due) fn()
    },
    trip: () => {
      disabled = true
      running = false
    },
    /** Stand in for a resized pane, or for a terminal that has already gone. */
    setSize: (next: TerminalSize | null) => {
      size = next
    },
    get running() {
      return running
    },
  }
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-host-'))
  setSafeStorage(fakeSafeStorage())
  harness = makeHarness()
})
afterEach(() => {
  setSafeStorage(null)
  vi.restoreAllMocks()
  try {
    fs.rmSync(dir, { recursive: true, force: true })
  } catch {
    /* ignore */
  }
})

/** Everything pushed at the renderer, both channels, as one blob to scan. */
function pushedToRenderer(): string {
  return JSON.stringify({ statuses: harness.statuses, events: harness.events })
}

describe('remote bridge host', () => {
  it('does not spawn while remote is disabled in settings', () => {
    // Off by default. A network-facing channel into every terminal on this
    // machine must not open because the app started.
    harness.host.start()
    expect(harness.started).toEqual([])
    expect(harness.host.status().enabled).toBe(false)
  })

  it('spawns with the persisted identity, devices and relay URL when enabled', () => {
    saveRemoteSettings(dir, { enabled: true, relayUrl: 'wss://relay.example/ws' })
    saveRemoteDevices(dir, [pairedDevice()])
    const identity = identityOf(dir)

    harness.host.start()
    expect(harness.started).toHaveLength(1)
    expect(harness.started[0].relayUrl).toBe('wss://relay.example/ws')
    expect(harness.started[0].init.identitySecretKey).toBe(identity.secretKey)
    expect(harness.started[0].init.devices.map((d) => d.id)).toEqual(['dev1'])
    expect(harness.started[0].init.mcpPort).toBe(3369)
    expect(harness.started[0].init.mcpToken).toBe('mcp-token')
  })

  it('starts the bridge and persists the switch when remote is enabled', () => {
    harness.host.start()
    harness.host.setEnabled(true)
    expect(harness.started).toHaveLength(1)
    expect(loadRemoteSettings(dir).enabled).toBe(true)
  })

  it('stops the bridge but keeps the paired devices when remote is disabled', () => {
    // Disabling is "stop listening", not "forget my phones". Re-pairing every
    // device to pause remote for an afternoon is not what the switch says.
    saveRemoteSettings(dir, { enabled: true })
    saveRemoteDevices(dir, [pairedDevice()])
    harness.host.start()
    harness.host.setEnabled(false)
    expect(harness.running).toBe(false)
    expect(loadRemoteDevices(dir).map((d) => d.id)).toEqual(['dev1'])
    expect(harness.host.status().devices.map((d) => d.id)).toEqual(['dev1'])
  })

  it('persists the device list the bridge reports', () => {
    harness.host.start()
    harness.host.setEnabled(true)
    harness.fromBridge({ kind: 'devicesChanged', devices: [pairedDevice()] })
    expect(loadRemoteDevices(dir).map((d) => d.id)).toEqual(['dev1'])
  })

  it('never exposes the identity secret to the renderer or in status', () => {
    // The renderer renders the pairing UI and nothing else needs the secret. A
    // key that reaches a window is a key in a devtools console.
    saveRemoteSettings(dir, { enabled: true })
    harness.host.start()
    const identity = identityOf(dir)
    harness.fromBridge({ kind: 'devicesChanged', devices: [pairedDevice()] })
    harness.fromBridge({ kind: 'pairingCode', qrPayload: 'qr', expiresAt: 9e15 })

    const serialized = JSON.stringify({ status: harness.host.status(), pushed: pushedToRenderer() })
    expect(serialized).not.toContain(identity.secretKey)
    expect(harness.host.status()).not.toHaveProperty('identitySecretKey')
  })

  it('keeps the session room id out of the renderer', () => {
    // The room id is the address on the relay. It is not a decryption key, but
    // knowing it is enough to occupy the desktop's seat -- the relay allows one
    // socket per role and answers the second with 409.
    saveRemoteSettings(dir, { enabled: true })
    harness.host.start()
    harness.fromBridge({ kind: 'devicesChanged', devices: [pairedDevice()] })
    const serialized = JSON.stringify({ status: harness.host.status(), pushed: pushedToRenderer() })
    expect(serialized).not.toContain('c9dc49b87f0dc983be61f034ceab7c52')
  })

  it('forwards bridge events to the renderer', () => {
    saveRemoteSettings(dir, { enabled: true })
    harness.host.start()
    harness.fromBridge({ kind: 'error', message: 'relay closed the connection' })
    expect(harness.events).toContainEqual({
      kind: 'error',
      message: 'relay closed the connection',
    })
  })

  it('carries the safety number and the device it belongs to', () => {
    // The phrase is worthless without knowing which device it is for -- that is
    // the entire comparison the user is being asked to make.
    saveRemoteSettings(dir, { enabled: true })
    harness.host.start()
    harness.fromBridge({ kind: 'verificationPhrase', deviceId: 'dev1', phrase: 'a b c d e f g h' })
    expect(harness.events).toContainEqual({
      kind: 'verificationPhrase',
      deviceId: 'dev1',
      phrase: 'a b c d e f g h',
    })
  })

  it('names the device that just paired without shipping its record', () => {
    saveRemoteSettings(dir, { enabled: true })
    harness.host.start()
    harness.fromBridge({ kind: 'paired', device: pairedDevice() })
    expect(harness.events).toContainEqual({
      kind: 'paired',
      deviceId: 'dev1',
      label: 'Pixel 9 Pro',
    })
  })

  it('passes on what the browser called itself, apart from the device label', () => {
    saveRemoteSettings(dir, { enabled: true })
    harness.host.start()
    harness.fromBridge({ kind: 'paired', device: pairedDevice(), claimedLabel: 'Firefox on Linux' })
    expect(harness.events).toContainEqual({
      kind: 'paired',
      deviceId: 'dev1',
      label: 'Pixel 9 Pro',
      claimedLabel: 'Firefox on Linux',
    })
  })

  it('names the device that attached and detached', () => {
    saveRemoteSettings(dir, { enabled: true })
    harness.host.start()
    harness.fromBridge({ kind: 'deviceConnected', deviceId: 'dev1' })
    harness.fromBridge({ kind: 'deviceDisconnected', deviceId: 'dev1' })
    expect(harness.events).toContainEqual({ kind: 'deviceConnected', deviceId: 'dev1' })
    expect(harness.events).toContainEqual({ kind: 'deviceDisconnected', deviceId: 'dev1' })
  })

  it('forwards a bare event with nothing to add', () => {
    saveRemoteSettings(dir, { enabled: true })
    harness.host.start()
    harness.fromBridge({ kind: 'ready' })
    expect(harness.events).toContainEqual({ kind: 'ready' })
  })

  it('exposes the pairing code and drops it once the device pairs', () => {
    saveRemoteSettings(dir, { enabled: true })
    harness.host.start()
    harness.fromBridge({ kind: 'pairingCode', qrPayload: 'qr-payload', expiresAt: 9e15 })
    expect(harness.host.status().pairing).toEqual({ qrPayload: 'qr-payload', expiresAt: 9e15 })
    harness.fromBridge({ kind: 'paired', device: pairedDevice() })
    expect(harness.host.status().pairing).toBeNull()
  })

  it('reports an expired pairing code as no pairing at all', () => {
    // A QR on screen is a bearer credential. Reporting a dead one as live puts a
    // code in front of the user that will simply never work.
    saveRemoteSettings(dir, { enabled: true })
    harness.host.start()
    harness.fromBridge({ kind: 'pairingCode', qrPayload: 'qr', expiresAt: Date.now() - 1 })
    expect(harness.host.status().pairing).toBeNull()
  })

  it('recomputes a verification phrase from the two public keys', () => {
    // A pure function of both identities, so it survives a restart and needs no
    // round trip through the child -- which would add a failure mode and answer
    // nothing extra.
    saveRemoteSettings(dir, { enabled: true })
    saveRemoteDevices(dir, [pairedDevice()])
    harness.host.start()
    const identity = identityOf(dir)
    expect(harness.host.verificationPhraseFor('dev1')).toBe(
      deriveVerificationPhrase(identity.publicKey, PHONE.publicKey),
    )
  })

  it('returns no phrase for a device it has never paired', () => {
    harness.host.start()
    expect(harness.host.verificationPhraseFor('ghost')).toBeNull()
  })

  it('tracks which devices are attached', () => {
    // Paired is not reachable: a device stays paired while the phone is in a
    // tunnel. Showing the two as one thing makes the indicator lie.
    saveRemoteSettings(dir, { enabled: true })
    saveRemoteDevices(dir, [pairedDevice()])
    harness.host.start()
    expect(harness.host.status().devices[0].attached).toBe(false)
    harness.fromBridge({ kind: 'deviceConnected', deviceId: 'dev1' })
    expect(harness.host.status().devices[0].attached).toBe(true)
    harness.fromBridge({ kind: 'deviceDisconnected', deviceId: 'dev1' })
    expect(harness.host.status().devices[0].attached).toBe(false)
  })

  it('forgets attachment when the device is revoked', () => {
    saveRemoteSettings(dir, { enabled: true })
    saveRemoteDevices(dir, [pairedDevice()])
    harness.host.start()
    harness.fromBridge({ kind: 'deviceConnected', deviceId: 'dev1' })
    harness.host.revokeDevice('dev1')
    harness.fromBridge({ kind: 'devicesChanged', devices: [] })
    expect(harness.host.status().devices).toEqual([])
    expect(harness.posted).toContainEqual({ kind: 'revokeDevice', deviceId: 'dev1' })
  })

  it('keeps the other devices attached when one is revoked', () => {
    // Attachment is per device. Clearing the whole set on any registry change
    // would make every other phone read as offline until it happened to send
    // something.
    const other = pairedDevice({ id: 'dev2', label: 'iPad' })
    saveRemoteSettings(dir, { enabled: true })
    saveRemoteDevices(dir, [pairedDevice(), other])
    harness.host.start()
    harness.fromBridge({ kind: 'deviceConnected', deviceId: 'dev1' })
    harness.fromBridge({ kind: 'deviceConnected', deviceId: 'dev2' })
    harness.fromBridge({ kind: 'devicesChanged', devices: [other] })
    expect(harness.host.status().devices).toEqual([
      expect.objectContaining({ id: 'dev2', attached: true }),
    ])
  })

  it('reports the supervisor giving up', () => {
    // The supervisor fails closed on a crash loop. If Settings still showed
    // remote as on, the user would have a switch that says yes and a phone that
    // never connects.
    saveRemoteSettings(dir, { enabled: true })
    harness.host.start()
    harness.trip()
    expect(harness.host.status().disabled).toBe(true)
  })

  it('re-arms the supervisor when the user switches remote back on', () => {
    saveRemoteSettings(dir, { enabled: true })
    harness.host.start()
    harness.trip()
    harness.host.setEnabled(false)
    harness.host.setEnabled(true)
    expect(harness.host.status().disabled).toBe(false)
    expect(harness.running).toBe(true)
  })

  it('hands the bridge an idle terminal the moment a phone opens it', () => {
    // The reported bug, one layer up from the pump. The terminal printed its
    // screen before anyone watched it and has been quiet since -- a TUI at its
    // prompt. Nothing will call noteTerminalOutput for it until the user types,
    // so the subscription itself has to carry the screen across. No
    // noteTerminalOutput and no tick here: either would hide the bug.
    saveRemoteSettings(dir, { enabled: true })
    harness.host.start()
    harness.write('t1', 'Claude Code\n> waiting for input')
    harness.fromBridge({ kind: 'subscriptionsChanged', terminalIds: ['t1'] })
    expect(harness.posted.filter((m) => m.kind === 'terminalOutput')).toEqual([
      {
        kind: 'terminalOutput',
        terminalId: 't1',
        slice: { output: 'Claude Code\n> waiting for input', nextOffset: 31, missed: 0 },
        size: { cols: 80, rows: 24 },
        // The bridge restarts its emulator from this, rather than feeding a
        // whole window into one that may already hold an older screen.
        reset: true,
      },
    ])
  })

  it('pumps output only for the terminals the bridge subscribed to', () => {
    // The whole point of the subscription message: main pays the serialisation
    // cost for watched terminals and no others.
    saveRemoteSettings(dir, { enabled: true })
    harness.host.start()
    harness.fromBridge({ kind: 'subscriptionsChanged', terminalIds: ['t1'] })
    harness.write('t1', 'watched')
    harness.write('t2', 'ignored')
    harness.host.noteTerminalOutput('t1')
    harness.host.noteTerminalOutput('t2')
    harness.tick()
    expect(harness.posted.filter((m) => m.kind === 'terminalOutput')).toEqual([
      // The opening read, taken as the bridge subscribed -- nothing printed yet.
      {
        kind: 'terminalOutput',
        terminalId: 't1',
        slice: { output: '', nextOffset: 0, missed: 0 },
        size: { cols: 80, rows: 24 },
        reset: true,
      },
      // And then the stream, as an ordinary slice: no `reset` key at all.
      {
        kind: 'terminalOutput',
        terminalId: 't1',
        slice: { output: 'watched', nextOffset: 7, missed: 0 },
        size: { cols: 80, rows: 24 },
      },
    ])
    // Nothing about the unwatched terminal crosses at all -- not its bytes and
    // not its status. Two pumps read the same subscription set, and a scope test
    // that only checked one of them would pass while the other leaked.
    expect(harness.posted.some((m) => JSON.stringify(m).includes('t2'))).toBe(false)
  })

  it('sends the geometry the bytes were drawn for, and omits it once there is none', () => {
    // The bridge emulates these bytes to flatten them for the phone, and a TUI
    // addresses cells by number -- a redraw meant for a 203-column grid replayed
    // into some other width lands on the wrong cells. A terminal that has
    // already closed has no size to report, and the field is left off rather
    // than guessed at.
    saveRemoteSettings(dir, { enabled: true })
    harness.host.start()
    harness.setSize({ cols: 203, rows: 51 })
    harness.fromBridge({ kind: 'subscriptionsChanged', terminalIds: ['t1'] })
    harness.write('t1', 'wide')
    harness.host.noteTerminalOutput('t1')
    harness.tick()
    harness.setSize(null)
    harness.write('t1', ' gone')
    harness.host.noteTerminalOutput('t1')
    harness.tick()
    const sizes = harness.posted
      .filter((m): m is Extract<HostToBridge, { kind: 'terminalOutput' }> => m.kind === 'terminalOutput')
      .map((m) => m.size)
    // The opening read carries it too: it is the first thing the emulator draws.
    expect(sizes).toEqual([{ cols: 203, rows: 51 }, { cols: 203, rows: 51 }, undefined])
  })

  it('does not read terminals at all while remote is off', () => {
    // No bridge means nowhere to send. Reading anyway would put the cost of
    // remote on every user who never turned it on.
    const read = vi.fn()
    const host = createRemoteHost({
      userDataDir: dir,
      mcpPort: 1,
      mcpToken: 't',
      sendStatus: () => {},
      sendEvent: () => {},
      readOutput: read,
      readRecent: () => null,
      terminalSize: () => null,
      startBridge: () => {},
      stopBridge: () => {},
      sendToBridge: () => {},
      onBridgeMessage: () => {},
      isBridgeRunning: () => false,
      isDisabled: () => false,
      clearDisabled: () => {},
      setTimer: (fn) => {
        fn()
        return 1
      },
      clearTimer: () => {},
    })
    host.start()
    host.noteTerminalOutput('t1')
    expect(read).not.toHaveBeenCalled()
  })

  // Plan P11: flush before a pty resize. The pump reads a terminal's size when it SENDS a slice, and main
  // records the new size the moment a resize arrives, so a slice still waiting for its 50 ms tick was
  // drawn for the old size and would be emulated at the new one. `flushTerminalOutput` is what main
  // calls first.
  describe('flushTerminalOutput', () => {
    const outputs = (): Array<Extract<HostToBridge, { kind: 'terminalOutput' }>> =>
      harness.posted.filter((m): m is Extract<HostToBridge, { kind: 'terminalOutput' }> => m.kind === 'terminalOutput')

    /** A watched terminal that has just printed what was drawn for 80x24 and is waiting for the tick. */
    function printedAt80x24(): void {
      saveRemoteSettings(dir, { enabled: true })
      harness.host.start()
      harness.fromBridge({ kind: 'subscriptionsChanged', terminalIds: ['t1'] })
      harness.write('t1', 'drawn for 80x24')
      harness.host.noteTerminalOutput('t1')
    }

    it('reads a terminal at its old size before the new size is recorded', () => {
      printedAt80x24()
      // The pane is resized: main flushes, THEN records the new size.
      harness.host.flushTerminalOutput('t1')
      harness.setSize({ cols: 40, rows: 10 })
      // The tick that used to carry these bytes comes and finds nothing left to read.
      harness.tick()
      harness.write('t1', ' and what the TUI drew for 40x10')
      harness.host.noteTerminalOutput('t1')
      harness.tick()
      expect(outputs().map((m) => [m.slice.output, m.size])).toEqual([
        ['', { cols: 80, rows: 24 }], // the opening read
        ['drawn for 80x24', { cols: 80, rows: 24 }], // the flush: the size the bytes were drawn for
        [' and what the TUI drew for 40x10', { cols: 40, rows: 10 }],
      ])
    })

    it('NEGATIVE CONTROL: without it, the same bytes are read at the new size when the tick comes', () => {
      printedAt80x24()
      harness.setSize({ cols: 40, rows: 10 })
      harness.tick()
      expect(outputs().map((m) => [m.slice.output, m.size])).toEqual([
        ['', { cols: 80, rows: 24 }],
        ['drawn for 80x24', { cols: 40, rows: 10 }],
      ])
    })

    it('takes the pending tick with it, so nothing is read twice', () => {
      printedAt80x24()
      const clearedBefore = harness.cleared
      harness.host.flushTerminalOutput('t1')
      expect(harness.cleared).toBe(clearedBefore + 1)
      const afterFlush = outputs().length
      harness.tick() // the cancelled tick's callback, if it ran, finds nothing dirty
      expect(outputs()).toHaveLength(afterFlush)
    })

    it('sends nothing when nothing is waiting', () => {
      printedAt80x24()
      harness.tick()
      const sent = outputs().length
      harness.host.flushTerminalOutput('t1')
      expect(outputs()).toHaveLength(sent)
    })

    it('reads only the terminals a phone is watching, as the tick does', () => {
      printedAt80x24()
      harness.write('t2', 'nobody is watching this')
      harness.host.noteTerminalOutput('t2')
      harness.host.flushTerminalOutput('t2')
      expect(harness.posted.some((m) => JSON.stringify(m).includes('t2'))).toBe(false)
      // The watched terminal that was waiting is read by the same flush, at the size it has.
      expect(outputs().map((m) => m.slice.output)).toEqual(['', 'drawn for 80x24'])
    })

    it('does nothing before the host starts, or while remote is off', () => {
      // Nothing to send to: the pump does not exist, and a resize must not be what makes it.
      expect(() => harness.host.flushTerminalOutput('t1')).not.toThrow()
      harness.host.start() // settings default to off
      harness.write('t1', 'bytes')
      harness.host.noteTerminalOutput('t1')
      expect(() => harness.host.flushTerminalOutput('t1')).not.toThrow()
      expect(outputs()).toEqual([])
    })

    it('does nothing once the host has stopped', () => {
      printedAt80x24()
      harness.host.stop()
      const sent = outputs().length
      expect(() => harness.host.flushTerminalOutput('t1')).not.toThrow()
      expect(outputs()).toHaveLength(sent)
    })
  })

  it('forgets a closed terminal so a reused id starts clean', () => {
    saveRemoteSettings(dir, { enabled: true })
    harness.host.start()
    harness.fromBridge({ kind: 'subscriptionsChanged', terminalIds: ['t1'] })
    harness.write('t1', 'first')
    harness.host.noteTerminalOutput('t1')
    harness.tick()
    harness.host.noteTerminalClosed('t1')
    harness.host.noteTerminalOutput('t1')
    harness.tick()
    // The read after the close is an opening read again -- from the top, and
    // marked, so the bridge rebuilds its screen instead of drawing the new
    // terminal over what the old one left.
    expect(
      harness.posted
        .filter((m): m is Extract<HostToBridge, { kind: 'terminalOutput' }> => m.kind === 'terminalOutput')
        .map((m) => [m.slice.output, m.reset === true]),
    ).toEqual([
      ['', true],
      ['first', false],
      ['first', true],
    ])
  })

  it('reads a terminal afresh when a respawned bridge watches it again', () => {
    // The supervisor restarts a crashed bridge by itself, with no `launch()`
    // here, so both pumps outlive the child that told them what to watch. The
    // new child holds no screen and no status until the phone subscribes
    // again -- and what it then announces is the set the dead one announced.
    // Unless `ready` empties the pumps first, that announcement joins nothing:
    // no opening read, no status, and a blank phone until the terminal prints.
    saveRemoteSettings(dir, { enabled: true })
    harness.host.start()
    harness.write('t1', 'Claude Code\n> waiting for input')
    harness.fromBridge({ kind: 'ready' })
    harness.fromBridge({ kind: 'subscriptionsChanged', terminalIds: ['t1'] })
    // The crash. Nothing reports it: the next word main hears is the new
    // child's `ready`, and then its subscription, once the phone re-opens.
    harness.fromBridge({ kind: 'ready' })
    harness.fromBridge({ kind: 'subscriptionsChanged', terminalIds: ['t1'] })
    expect(
      harness.posted
        .filter((m): m is Extract<HostToBridge, { kind: 'terminalOutput' }> => m.kind === 'terminalOutput')
        .map((m) => [m.slice.output, m.reset === true]),
    ).toEqual([
      ['Claude Code\n> waiting for input', true],
      ['Claude Code\n> waiting for input', true],
    ])
    // Status only crosses when it changes, so the new bridge would otherwise
    // never be told the answer the dead one was holding.
    expect(harness.posted.filter((m) => m.kind === 'terminalStatus')).toHaveLength(2)
    // A restart behind main's back, not a relaunch: one spawn from here.
    expect(harness.started).toHaveLength(1)
  })

  it('reads what an agent is doing off its screen, never off the prompt a full-screen one pins to the top', () => {
    // A full-screen Claude Code places its rows with cursor moves, so its raw output is one endless "line" that
    // starts with the person's last prompt: that prompt was the label over the terminals in the browser's list.
    saveRemoteSettings(dir, { enabled: true })
    harness.setSize({ cols: 100, rows: 30 })
    harness.host.start()
    const row = (n: number, text: string): string => `\x1b[${n};1H${text}\x1b[K`
    const rule = '─'.repeat(100)
    harness.write(
      't1',
      '\x1b[?1049h\x1b[2J' + row(1, '❯ If you create an ADO ticket with the a…') + row(3, '● I will allow it to run, then log in to check it.')
        + row(24, rule) + row(25, '❯ ') + row(26, rule) + row(27, '  ⏵⏵ bypass permissions on') + '\x1b]0;✳ ADO ticket\x07',
    )
    harness.fromBridge({ kind: 'subscriptionsChanged', terminalIds: ['t1'] })
    expect(harness.posted.filter((m) => m.kind === 'terminalStatus')).toEqual([
      { kind: 'terminalStatus', terminalId: 't1', status: 'idle', summary: 'Waiting at prompt' },
    ])
  })

  it('sends pairing, capability and relay changes down to the bridge', () => {
    saveRemoteSettings(dir, { enabled: true })
    harness.host.start()
    harness.host.beginPairing('iPhone 17')
    harness.host.cancelPairing()
    harness.host.setDeviceCapabilities('dev1', { ...NO_CAPABILITIES, read: true })
    expect(harness.posted).toEqual([
      { kind: 'beginPairing', label: 'iPhone 17' },
      { kind: 'cancelPairing' },
      { kind: 'setCapabilities', deviceId: 'dev1', capabilities: { ...NO_CAPABILITIES, read: true } },
    ])
  })

  it('carries the grant chosen before the QR down with the pairing request', () => {
    // The grant travels WITH the offer rather than as a follow-up, so the device
    // is never created in the state the user hit: paired, and refusing every
    // request the phone makes.
    saveRemoteSettings(dir, { enabled: true })
    harness.host.start()
    const granted = { ...NO_CAPABILITIES, read: true, closeTerminal: true }
    harness.host.beginPairing('iPhone 17', granted)
    expect(harness.posted.at(-1)).toEqual({
      kind: 'beginPairing',
      label: 'iPhone 17',
      capabilities: granted,
    })
  })

  it('clears a pending pairing code when pairing is cancelled', () => {
    saveRemoteSettings(dir, { enabled: true })
    harness.host.start()
    harness.fromBridge({ kind: 'pairingCode', qrPayload: 'qr', expiresAt: 9e15 })
    harness.host.cancelPairing()
    expect(harness.host.status().pairing).toBeNull()
  })

  it('says the relay is being dialled, not reached, until the bridge reports', () => {
    // `running` is only the child process. A relay that refuses every dial runs too.
    harness.host.start()
    harness.host.setEnabled(true)
    expect(harness.host.status()).toMatchObject({ running: true, relay: 'connecting' })
    harness.fromBridge({ kind: 'relayState', state: 'idle' })
    expect(harness.statuses.at(-1)?.relay).toBe('idle')
    harness.fromBridge({ kind: 'relayState', state: 'online' })
    expect(harness.statuses.at(-1)?.relay).toBe('online')
    // Nothing happened to a phone, so the renderer gets a status and no event.
    expect(harness.events).toHaveLength(0)
  })

  it("does not carry one bridge's word about the relay into the next", () => {
    saveRemoteSettings(dir, { enabled: true })
    harness.host.start()
    harness.fromBridge({ kind: 'relayState', state: 'online' })
    harness.host.setRelayUrl('wss://other.example/ws')
    expect(harness.host.status().relay).toBe('connecting')
  })

  it('restarts the bridge when the relay URL changes', () => {
    // The child reads the URL once, at bootstrap. Saving the setting without a
    // restart leaves every device dialling the old relay.
    saveRemoteSettings(dir, { enabled: true })
    harness.host.start()
    harness.host.setRelayUrl('wss://other.example/ws')
    expect(harness.started).toHaveLength(2)
    expect(harness.started[1].relayUrl).toBe('wss://other.example/ws')
    expect(harness.host.status().relayUrl).toBe('wss://other.example/ws')
  })

  it('leaves a running bridge alone when the address has not actually changed', () => {
    // Every restart drops every connected phone. Re-saving the address already in
    // effect -- or a malformed one the store refuses, which leaves the old value
    // standing -- is not worth that.
    saveRemoteSettings(dir, { enabled: true, relayUrl: 'wss://relay.example/ws' })
    harness.host.start()
    harness.host.setRelayUrl('wss://relay.example/ws')
    harness.host.setRelayUrl('http://relay.example')
    expect(harness.started).toHaveLength(1)
    expect(harness.host.status().relayUrl).toBe('wss://relay.example/ws')
  })

  it('does not start a stopped bridge just because the relay URL changed', () => {
    harness.host.start()
    harness.host.setRelayUrl('wss://other.example/ws')
    expect(harness.started).toEqual([])
    expect(loadRemoteSettings(dir).relayUrl).toBe('wss://other.example/ws')
  })

  it('keeps running when the renderer window is gone', () => {
    // Events are pushed at a window that may have been destroyed a moment ago.
    // A throw here would escape into a bridge message handler and kill remote.
    const host = createRemoteHost({
      userDataDir: dir,
      mcpPort: 1,
      mcpToken: 't',
      sendStatus: () => {
        throw new Error('Object has been destroyed')
      },
      sendEvent: () => {
        throw new Error('Object has been destroyed')
      },
      readOutput: () => ({ output: '', nextOffset: 0, missed: 0 }),
      readRecent: () => null,
      terminalSize: () => null,
      startBridge: () => {},
      stopBridge: () => {},
      sendToBridge: () => {},
      onBridgeMessage: (cb) => {
        listener = cb
      },
      isBridgeRunning: () => true,
      isDisabled: () => false,
      clearDisabled: () => {},
      setTimer: () => 1,
      clearTimer: () => {},
    })
    let listener: (m: BridgeToHost) => void = () => {}
    host.start()
    expect(() => listener({ kind: 'error', message: 'x' })).not.toThrow()
  })

  it('stops the bridge and the pump on shutdown', () => {
    saveRemoteSettings(dir, { enabled: true })
    harness.host.start()
    harness.fromBridge({ kind: 'subscriptionsChanged', terminalIds: ['t1'] })
    // The opening read goes as the subscription lands; what is under test is
    // everything after it.
    harness.posted.length = 0
    harness.write('t1', 'in flight')
    harness.host.noteTerminalOutput('t1')
    harness.host.stop()
    expect(harness.running).toBe(false)
    // Two, because there are two pumps behind `noteTerminalOutput` -- bytes and
    // status -- and each had a pass scheduled. A one here would mean one of them
    // survived the stop with a timer still armed against a dead bridge.
    expect(harness.cleared).toBe(2)
    harness.write('t1', 'after')
    harness.host.noteTerminalOutput('t1')
    harness.tick()
    expect(harness.posted).toEqual([])
  })

  it('mints an identity whose public key is what devices pair against', () => {
    harness.host.start()
    const status = harness.host.status()
    expect(status.publicKey).toMatch(/^[0-9a-f]{64}$/)
    expect(status.publicKey).toBe(identityOf(dir).publicKey)
    // And it is the key the session room is derived from, so a device paired
    // against it lands in a room this desktop actually dials.
    expect(deriveSessionRoomId(identityOf(dir).secretKey, PHONE.publicKey)).toMatch(
      /^[0-9a-f]{32}$/,
    )
  })
})

describe('confirming a phone, unattended agents and a replaced relay (1.60)', () => {
  it('shows each phone as confirmed or not, and an old record as confirmed', () => {
    saveRemoteSettings(dir, { enabled: true })
    harness.host.start()
    harness.fromBridge({
      kind: 'devicesChanged',
      devices: [pairedDevice(), pairedDevice({ id: 'dev2', confirmed: false }), pairedDevice({ id: 'dev3', confirmed: true })],
    })
    expect(harness.host.status().devices.map((d) => [d.id, d.confirmed])).toEqual([
      ['dev1', true],
      ['dev2', false],
      ['dev3', true],
    ])
  })

  it('asks the bridge to confirm a phone, never a linked computer or a stranger', () => {
    saveRemoteSettings(dir, { enabled: true })
    harness.host.start()
    harness.fromBridge({
      kind: 'devicesChanged',
      devices: [pairedDevice({ confirmed: false }), pairedDevice({ id: 'pc1', kind: 'desktop', confirmed: false })],
    })
    harness.posted.length = 0
    harness.host.confirmDevice('dev1')
    harness.host.confirmDevice('pc1')
    harness.host.confirmDevice('nobody')
    expect(harness.posted).toEqual([{ kind: 'confirmDevice', deviceId: 'dev1' }])
  })

  it('keeps unattended phone agents off until switched on, and saves the switch', () => {
    harness.host.start()
    expect(harness.host.status().unattendedAgents).toBe(false)
    harness.host.setUnattendedAgents(true)
    expect(harness.host.status().unattendedAgents).toBe(true)
    expect(loadRemoteSettings(dir).unattendedAgents).toBe(true)
    expect(harness.statuses[harness.statuses.length - 1]?.unattendedAgents).toBe(true)
    // No bridge restart: the setting is read where a launch runs.
    expect(harness.started).toEqual([])
    harness.host.setUnattendedAgents(false)
    expect(loadRemoteSettings(dir).unattendedAgents).toBe(false)
  })

  it('dials the default relay in place of a saved plain ws:// one, and names the old one', () => {
    fs.writeFileSync(path.join(dir, 'remote-settings.json'), JSON.stringify({ enabled: true, relayUrl: 'ws://relay.example/ws' }))
    harness.host.start()
    expect(harness.started[0].relayUrl).toBe(DEFAULT_RELAY_URL)
    expect(harness.host.status()).toMatchObject({
      relayUrl: DEFAULT_RELAY_URL,
      relayInsecure: false,
      relayReplaced: 'ws://relay.example/ws',
    })
    // Saving the default answers the notice, with no restart for the same URL.
    harness.host.setRelayUrl(DEFAULT_RELAY_URL)
    expect(harness.host.status().relayReplaced).toBeNull()
    expect(harness.started).toHaveLength(1)
  })
})

describe('status for every terminal a phone lists (1.60)', () => {
  let listed: string[]
  let listCalls: number
  let throws: boolean
  beforeEach(() => {
    listed = ['t1', 't2']
    listCalls = 0
    throws = false
    harness = makeHarness({
      listTerminalIds: () => {
        listCalls++
        if (throws) throw new Error('session gone')
        return listed
      },
    })
    saveRemoteSettings(dir, { enabled: true })
  })

  const statuses = (): string[] =>
    harness.posted
      .filter((m): m is Extract<HostToBridge, { kind: 'terminalStatus' }> => m.kind === 'terminalStatus')
      .map((m) => m.terminalId)

  it('watches nothing listed until a phone is attached', () => {
    harness.host.start()
    harness.write('t1', 'Claude Code')
    harness.write('t2', 'Claude Code')
    harness.fromBridge({ kind: 'devicesChanged', devices: [pairedDevice()] })
    expect(statuses()).toEqual([])
    expect(listCalls).toBe(0)
  })

  it('sends a status for every listed terminal once a phone attaches, and when one changes', () => {
    harness.host.start()
    harness.write('t1', 'Claude Code')
    harness.write('t2', 'Claude Code')
    harness.fromBridge({ kind: 'devicesChanged', devices: [pairedDevice()] })
    harness.fromBridge({ kind: 'deviceConnected', deviceId: 'dev1' })
    expect([...statuses()].sort()).toEqual(['t1', 't2'])
    // t2 is not open on the phone, and still its badge moves.
    const before = statuses().length
    harness.write('t2', '\nTask completed successfully')
    harness.host.noteTerminalOutput('t2')
    harness.tick()
    expect(statuses().slice(before)).toContain('t2')
  })

  it('picks up a terminal opened since, on the next look', () => {
    harness.host.start()
    harness.fromBridge({ kind: 'devicesChanged', devices: [pairedDevice()] })
    harness.fromBridge({ kind: 'deviceConnected', deviceId: 'dev1' })
    harness.write('t3', 'Claude Code')
    listed = ['t1', 't2', 't3']
    harness.tick()
    expect(statuses()).toContain('t3')
    expect(STATUS_WATCH_REFRESH_MS).toBe(5000)
  })

  it('keeps the open terminals watched with the listed ones, and stops looking when the phone goes', () => {
    harness.host.start()
    harness.write('t9', 'Claude Code')
    harness.fromBridge({ kind: 'devicesChanged', devices: [pairedDevice()] })
    harness.fromBridge({ kind: 'deviceConnected', deviceId: 'dev1' })
    harness.fromBridge({ kind: 'subscriptionsChanged', terminalIds: ['t9'] })
    expect(statuses()).toContain('t9')
    const cleared = harness.cleared
    harness.fromBridge({ kind: 'deviceDisconnected', deviceId: 'dev1' })
    expect(harness.cleared).toBe(cleared + 1)
    const calls = listCalls
    harness.tick()
    expect(listCalls).toBe(calls)
  })

  it('does not count a linked computer as a phone', () => {
    harness.host.start()
    harness.fromBridge({ kind: 'devicesChanged', devices: [pairedDevice({ id: 'pc1', kind: 'desktop' })] })
    harness.fromBridge({ kind: 'deviceConnected', deviceId: 'pc1' })
    expect(listCalls).toBe(0)
  })

  it('caps the listed terminals, and survives a list that throws', () => {
    listed = Array.from({ length: MAX_LISTED_STATUS + 10 }, (_, i) => `t${i}`)
    for (const id of listed) harness.write(id, 'x')
    harness.host.start()
    harness.fromBridge({ kind: 'devicesChanged', devices: [pairedDevice()] })
    harness.fromBridge({ kind: 'deviceConnected', deviceId: 'dev1' })
    expect(new Set(statuses()).size).toBe(MAX_LISTED_STATUS)
    throws = true
    expect(() => harness.tick()).not.toThrow()
  })

  it('looks at nothing while Remote is off, and stops the look on shutdown', () => {
    harness.host.start()
    harness.fromBridge({ kind: 'devicesChanged', devices: [pairedDevice()] })
    harness.fromBridge({ kind: 'deviceConnected', deviceId: 'dev1' })
    const cleared = harness.cleared
    harness.host.setEnabled(false)
    expect(harness.cleared).toBeGreaterThan(cleared)
    const calls = listCalls
    harness.fromBridge({ kind: 'deviceConnected', deviceId: 'dev1' })
    harness.tick()
    expect(listCalls).toBe(calls)
  })
})

/** A keychain that opens only what it sealed itself: the one on another
 *  computer or user account, or after a password reset. */
function anotherKeychain() {
  const mark = 0x99
  return {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from([mark, ...Buffer.from(s, 'utf8')]),
    decryptString: (b: Buffer) => {
      if (b[0] !== mark) throw new Error('Error while decrypting the ciphertext provided to safeStorage.decryptString.')
      return b.subarray(1).toString('utf8')
    },
  }
}

/** This userData's identity, sealed by the usual keychain -- and from now on a
 *  keychain that can't open it. */
function lockedIdentity(): { secretKey: string; publicKey: string; bytes: Buffer } {
  const id = identityOf(dir)
  setSafeStorage(anotherKeychain())
  return { ...id, bytes: fs.readFileSync(remoteIdentityPath(dir)) }
}

describe('keys that cannot be opened', () => {
  // The data-loss guard. Such a key used to read as "no identity", and the one
  // minted over it orphaned every phone and computer paired with it, for good.
  it('are never minted over: nothing starts, the status says locked, and nothing throws', () => {
    const locked = lockedIdentity()
    saveRemoteSettings(dir, { enabled: true })
    harness.host.start()
    expect(harness.started).toEqual([])
    expect(harness.host.status()).toMatchObject({
      keyStorage: 'locked',
      keyLockReason: 'unwrap-failed',
      keysUnencrypted: false,
      publicKey: null,
      running: false,
    })
    // One error, for the one attempt to start.
    expect(harness.events).toEqual([{ kind: 'error', message: REMOTE_KEYS_LOCKED }])
    expect(fs.readFileSync(remoteIdentityPath(dir)).equals(locked.bytes)).toBe(true)
    expect(listRetiredSecrets(remoteIdentityPath(dir))).toEqual([])
  })

  it('tell the phone pane only while Remote is on, once per attempt to start', () => {
    lockedIdentity()
    harness = makeHarness({ linkedInit: () => ({ enabled: true, links: [] }) })
    // For Linked machines alone: nothing for the phone pane to hear.
    harness.host.start()
    expect(harness.started).toEqual([])
    expect(harness.events).toEqual([])
    harness.host.setEnabled(true)
    harness.host.setEnabled(false)
    harness.host.setEnabled(true)
    expect(harness.events).toEqual([
      { kind: 'error', message: REMOTE_KEYS_LOCKED },
      { kind: 'error', message: REMOTE_KEYS_LOCKED },
    ])
  })

  it('make no safety words: those come from the identity', () => {
    lockedIdentity()
    saveRemoteDevices(dir, [pairedDevice()])
    harness.host.start()
    expect(harness.host.verificationPhraseFor('dev1')).toBeNull()
  })

  it('are tried once a session, not on every status read', () => {
    // On a Mac each try can be a Keychain prompt.
    identityOf(dir)
    const decrypt = vi.fn(anotherKeychain().decryptString)
    setSafeStorage({ ...anotherKeychain(), decryptString: decrypt })
    harness.host.start()
    harness.host.status()
    harness.host.status()
    harness.host.linkedPort().keys()
    expect(decrypt).toHaveBeenCalledTimes(1)
  })

  it('show through the port, for the Linked machines pane', () => {
    lockedIdentity()
    harness.host.start()
    harness.host.status()
    expect(harness.host.linkedPort().keys()).toEqual({ keyStorage: 'locked', keyLockReason: 'unwrap-failed', keysUnencrypted: false })
  })

  it('Start over sets the identity and the devices aside, and comes back with a new identity and nothing paired', () => {
    const old = lockedIdentity()
    saveRemoteSettings(dir, { enabled: true })
    saveRemoteDevices(dir, [pairedDevice()])
    const forget = vi.fn()
    harness = makeHarness({ linkedStartOver: forget })
    harness.host.start()
    expect(harness.host.status().keyStorage).toBe('locked')
    harness.statuses.length = 0

    harness.host.startOver()

    expect(forget).toHaveBeenCalledTimes(1)
    const status = harness.host.status()
    expect(status.keyStorage).toBe('keychain')
    expect(status.publicKey).toMatch(/^[0-9a-f]{64}$/)
    expect(status.publicKey).not.toBe(old.publicKey)
    expect(status.devices).toEqual([])
    expect(harness.statuses.at(-1)?.publicKey).toBe(status.publicKey)
    // Back under the new identity, with no room of the old one to dial.
    expect(harness.started).toHaveLength(1)
    expect(harness.started[0].init.identitySecretKey).not.toBe(old.secretKey)
    expect(harness.started[0].init.devices).toEqual([])
    // Nothing deleted: the old key and device list sit beside the new ones.
    const [aside] = listRetiredSecrets(remoteIdentityPath(dir))
    expect(fs.readFileSync(aside).equals(old.bytes)).toBe(true)
    expect(listRetiredSecrets(remoteDevicesPath(dir))).toHaveLength(1)
    expect(loadRemoteDevices(dir)).toEqual([])
  })

  it('Start over that cannot set the identity aside changes nothing', () => {
    // There, and unreadable: locked, and it will not move either.
    fs.mkdirSync(remoteIdentityPath(dir))
    saveRemoteDevices(dir, [pairedDevice()])
    const forget = vi.fn()
    harness = makeHarness({ linkedStartOver: forget })
    harness.host.start()
    expect(harness.host.status().keyLockReason).toBe('unreadable')
    expect(() => harness.host.startOver()).toThrow()
    expect(forget).not.toHaveBeenCalled()
    expect(harness.host.status().keyStorage).toBe('locked')
    expect(loadRemoteDevices(dir)).toHaveLength(1)
  })

  it('Start over goes on when Linked machines fails to forget: the bridge asks it afresh anyway', () => {
    lockedIdentity()
    saveRemoteSettings(dir, { enabled: true })
    harness = makeHarness({
      linkedStartOver: () => {
        throw new Error('boom')
      },
    })
    harness.host.start()
    expect(() => harness.host.startOver()).not.toThrow()
    expect(harness.host.status().keyStorage).toBe('keychain')
    expect(harness.started).toHaveLength(1)
  })

  it('Start over with both switches off starts nothing', () => {
    lockedIdentity()
    harness.host.start()
    harness.host.startOver()
    expect(harness.started).toEqual([])
    expect(harness.host.status().keyStorage).toBe('keychain')
  })
})

describe('keys saved in the clear', () => {
  it("are plaintext without a keychain, with Electron's name for its store as small print", () => {
    setSafeStorage({ ...fakeSafeStorage(), isEncryptionAvailable: () => false, getSelectedStorageBackend: () => 'basic_text' })
    harness.host.start()
    expect(harness.host.status()).toMatchObject({ keyStorage: 'plaintext', keyBackend: 'basic_text', keysUnencrypted: false })
    // Minted all the same, in the clear -- which is what the warning says.
    expect(fs.readFileSync(remoteIdentityPath(dir), 'utf8')).toBe(identityOf(dir).secretKey)
  })

  it('are flagged once a keychain is here, and Encrypt keys now seals them, looks again and says so', () => {
    const secretKey = 'ab'.repeat(32)
    fs.writeFileSync(remoteIdentityPath(dir), secretKey) // saved by a launch with no keyring
    harness.host.start()
    expect(harness.host.status()).toMatchObject({ keyStorage: 'keychain', keysUnencrypted: true })
    harness.statuses.length = 0
    harness.host.encryptKeys()
    expect(fs.readFileSync(remoteIdentityPath(dir), 'utf8').startsWith('osk:v1:')).toBe(true)
    expect(harness.statuses.at(-1)?.keysUnencrypted).toBe(false)
    // The same identity, sealed: nothing paired with it notices.
    expect(identityOf(dir).secretKey).toBe(secretKey)
    expect(harness.host.status().publicKey).toBe(identityOf(dir).publicKey)
  })

  it('a failed Encrypt keys now still looks again and says so', () => {
    fs.writeFileSync(remoteIdentityPath(dir), 'ab'.repeat(32))
    harness.host.start()
    expect(harness.host.status().keysUnencrypted).toBe(true)
    harness.statuses.length = 0
    const rename = vi.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw Object.assign(new Error('in use'), { code: 'EBUSY' })
    })
    expect(() => harness.host.encryptKeys()).toThrow(/in use/)
    rename.mockRestore()
    expect(harness.statuses).toHaveLength(1)
    expect(harness.statuses[0].keysUnencrypted).toBe(true)
  })

  it('are looked at without minting: the facts alone never write a key file', () => {
    // The Linked pane reads them at every launch, Remote on or not.
    harness.host.start()
    expect(harness.host.linkedPort().keys()).toEqual({ keyStorage: 'keychain', keysUnencrypted: false })
    expect(fs.existsSync(remoteIdentityPath(dir))).toBe(false)
    // And they are read once: a file sealed since is not looked at again unasked.
    writeSecret(remoteIdentityPath(dir), 'ab'.repeat(32))
    expect(harness.host.linkedPort().keys().keysUnencrypted).toBe(false)
  })
})

describe('browser pairing (1.66)', () => {
  it('is off until switched on, and the switch is saved', () => {
    expect(harness.host.status().allowBrowserPairing).toBe(false)
    harness.host.setAllowBrowser(true)
    expect(harness.host.status().allowBrowserPairing).toBe(true)
    expect(loadRemoteSettings(dir).allowBrowser).toBe(true)
    expect(harness.statuses.at(-1)?.allowBrowserPairing).toBe(true)
    harness.host.setAllowBrowser(false)
    expect(loadRemoteSettings(dir).allowBrowser).toBe(false)
  })

  it('tells the bridge at init, and replaces a running bridge when the switch changes', () => {
    saveRemoteSettings(dir, { enabled: true })
    harness.host.start()
    expect(harness.started).toHaveLength(1)
    expect(harness.started[0].init.web).toBe(false)
    harness.host.setAllowBrowser(true)
    expect(harness.started).toHaveLength(2)
    expect(harness.started[1].init.web).toBe(true)
    // The same value again is not a reason to drop every live session.
    harness.host.setAllowBrowser(true)
    expect(harness.started).toHaveLength(2)
    harness.host.setAllowBrowser(false)
    expect(harness.started).toHaveLength(3)
    expect(harness.started[2].init.web).toBe(false)
  })

  it('starts nothing for the switch alone while Remote is off', () => {
    harness.host.start()
    harness.host.setAllowBrowser(true)
    expect(harness.started).toEqual([])
  })

  it('withdraws a browser code on screen when the switch goes off', () => {
    saveRemoteSettings(dir, { enabled: true, allowBrowser: true })
    harness.host.start()
    harness.host.beginPairing('', undefined, true)
    harness.fromBridge({ kind: 'pairingCode', qrPayload: 'qr', expiresAt: 9e15, webCode: 'termpolis-web:abc' })
    expect(harness.host.status().pairing).not.toBeNull()
    harness.host.setAllowBrowser(false)
    expect(harness.host.status().pairing).toBeNull()
  })

  it('asks the bridge for a browser offer only when told to', () => {
    saveRemoteSettings(dir, { enabled: true, allowBrowser: true })
    harness.host.start()
    harness.host.beginPairing('Desk', undefined, true)
    harness.host.beginPairing('Pixel', undefined, false)
    harness.host.beginPairing('Pixel')
    expect(harness.posted.filter((m) => m.kind === 'beginPairing')).toEqual([
      { kind: 'beginPairing', label: 'Desk', web: true },
      { kind: 'beginPairing', label: 'Pixel' },
      { kind: 'beginPairing', label: 'Pixel' },
    ])
  })

  it('shows the code and no QR for a browser offer, and the QR for a phone offer', () => {
    saveRemoteSettings(dir, { enabled: true, allowBrowser: true })
    harness.host.start()
    harness.host.beginPairing('', undefined, true)
    harness.fromBridge({ kind: 'pairingCode', qrPayload: '{"v":1}', expiresAt: 9e15, webCode: 'termpolis-web:abc' })
    expect(harness.host.status().pairing).toEqual({ qrPayload: '', expiresAt: 9e15, webCode: 'termpolis-web:abc' })
    harness.host.beginPairing('Pixel')
    harness.fromBridge({ kind: 'pairingCode', qrPayload: '{"v":1}', expiresAt: 9e15 })
    expect(harness.host.status().pairing).toEqual({ qrPayload: '{"v":1}', expiresAt: 9e15 })
  })

  it('lists a browser as a browser and a phone as a phone', () => {
    saveRemoteSettings(dir, { enabled: true })
    harness.host.start()
    harness.fromBridge({
      kind: 'devicesChanged',
      devices: [pairedDevice(), pairedDevice({ id: 'web1', label: 'Chrome on Windows', platform: 'web' })],
    })
    expect(harness.host.status().devices.map((d) => [d.id, d.platform])).toEqual([
      ['dev1', 'phone'],
      ['web1', 'web'],
    ])
  })
})
