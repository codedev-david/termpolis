// The bridge's browser pairing, one rule at a time, against stub relay rooms:
// the switch, the offer and its three minutes, the web marker on the device it
// creates, the refusals between the three kinds of code, and which rooms open.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { createBridgeCore, type RelayLike } from '../../src/main/remoteBridge/entry'
import { generateIdentity } from '../../src/main/remoteBridge/sealedChannel'
import { deriveSessionRoomId } from '../../src/main/remoteBridge/sessionCrypto'
import { sealPairingHello } from '../../src/main/remoteBridge/pairing'
import { WEB_OFFER_TTL_MS, parseWebCode } from '../../src/main/remoteBridge/webCode'
import {
  DEVICE_IDLE_EXPIRY_MS,
  NO_CAPABILITIES,
  type BridgeToHost,
  type HostToBridge,
  type PairedDevice,
} from '../../src/main/remoteBridge/protocol'
import type { PairingRelayDeps, RelayClientDeps, RelayState } from '../../src/main/remoteBridge/relayClient'

afterEach(() => {
  vi.useRealTimers()
})

const DESKTOP_SECRET = 'a'.repeat(64)
const WEB_OFF = 'Browser pairing is off. Switch on "Allow browser pairing" first.'
const WEB_CODE_NOT_LINK = 'That code is for a browser. Create a code under Settings ▸ Linked machines.'

interface Room extends RelayLike {
  deps: RelayClientDeps
  stopped: boolean
  state: RelayState
}

function core(init: Partial<Extract<HostToBridge, { kind: 'init' }>> = {}) {
  const sent: BridgeToHost[] = []
  const rooms: Room[] = []
  const c = createBridgeCore({
    send: (m) => sent.push(m),
    mcp: { callTool: vi.fn().mockResolvedValue({ terminals: [] }) },
    relayUrl: 'wss://relay.test',
    desktopName: 'Bench desktop',
    openRelay: (deps) => {
      const room: Room = {
        deps,
        stopped: false,
        state: 'offline',
        start() {},
        send() {},
        sendFrame() {},
        stop() {
          room.stopped = true
        },
      }
      rooms.push(room)
      return room
    },
  })
  c.handleHostMessage({
    kind: 'init',
    mcpPort: 1,
    mcpToken: 't',
    identitySecretKey: DESKTOP_SECRET,
    devices: [],
    ...init,
  })
  const last = <K extends BridgeToHost['kind']>(kind: K): Extract<BridgeToHost, { kind: K }> | undefined =>
    [...sent].reverse().find((m) => m.kind === kind) as Extract<BridgeToHost, { kind: K }> | undefined
  return { c, sent, rooms, last }
}

type Ctx = ReturnType<typeof core>

/** What a browser (or phone) sends once it has read the offer, sealed with a key of its own. */
function hello(ctx: Ctx, over: { label?: string; peer?: 'desktop' } = {}): Uint8Array {
  const offer = JSON.parse(ctx.last('pairingCode')!.qrPayload) as {
    pairingId: string
    desktopPublicKey: string
    oneTimeSecret: string
  }
  const key = generateIdentity()
  return sealPairingHello({
    deviceSecretKey: key.secretKey,
    devicePublicKey: key.publicKey,
    desktopPublicKey: offer.desktopPublicKey,
    pairingId: offer.pairingId,
    label: over.label ?? 'Chrome on Windows',
    oneTimeSecret: offer.oneTimeSecret,
    peer: over.peer,
  })
}
const feed = (ctx: Ctx, frame: Uint8Array): void => (ctx.rooms.at(-1)!.deps as PairingRelayDeps).onFrame(frame)

function storedDevice(id: string, web: boolean, lastSeenAt = Date.now()): PairedDevice {
  const keys = generateIdentity()
  return {
    id,
    label: web ? 'Chrome on Windows' : 'Pixel',
    publicKey: keys.publicKey,
    sessionRoomId: deriveSessionRoomId(DESKTOP_SECRET, keys.publicKey),
    capabilities: { ...NO_CAPABILITIES },
    pairedAt: 0,
    lastSeenAt,
    ...(web ? { platform: 'web' as const } : {}),
  }
}

describe('the browser pairing switch', () => {
  it('refuses a browser code while "Allow browser pairing" is off, and mints nothing', () => {
    const ctx = core({ web: false })
    ctx.c.handleHostMessage({ kind: 'beginPairing', label: '', web: true })
    expect(ctx.last('error')?.message).toBe(WEB_OFF)
    expect(ctx.last('pairingCode')).toBeUndefined()
    expect(ctx.rooms).toHaveLength(0)
  })

  it('is off when init says nothing about it', () => {
    const ctx = core()
    ctx.c.handleHostMessage({ kind: 'beginPairing', label: '', web: true })
    expect(ctx.last('error')?.message).toBe(WEB_OFF)
  })

  it('does not hand a code out while phones are off, whatever the browser switch says', () => {
    const ctx = core({ web: true, phones: false })
    ctx.c.handleHostMessage({ kind: 'beginPairing', label: '', web: true })
    expect(ctx.last('error')?.message).toMatch(/Allow phones to connect/)
    expect(ctx.last('pairingCode')).toBeUndefined()
  })

  it('leaves phone pairing alone when the browser switch is off', () => {
    const ctx = core({ web: false })
    ctx.c.handleHostMessage({ kind: 'beginPairing', label: 'Pixel' })
    expect(ctx.last('pairingCode')?.webCode).toBeUndefined()
    expect(ctx.last('error')).toBeUndefined()
  })
})

describe('a browser offer', () => {
  it('carries the code beside the offer, and lives three minutes', () => {
    vi.useFakeTimers({ now: 5_000_000 })
    const ctx = core({ web: true })
    ctx.c.handleHostMessage({ kind: 'beginPairing', label: '', web: true })
    const shown = ctx.last('pairingCode')!
    expect(shown.expiresAt).toBe(5_000_000 + WEB_OFFER_TTL_MS)
    expect(parseWebCode(shown.webCode!)).toEqual(JSON.parse(shown.qrPayload))
    expect(shown.linkCode).toBeUndefined()
    const room = ctx.rooms.at(-1)!
    vi.advanceTimersByTime(WEB_OFFER_TTL_MS - 1)
    expect(room.stopped).toBe(false)
    vi.advanceTimersByTime(2)
    expect(room.stopped).toBe(true)
  })

  it('pairs a device marked web, unconfirmed, with nothing granted', () => {
    const ctx = core({ web: true })
    ctx.c.handleHostMessage({ kind: 'beginPairing', label: '', web: true })
    feed(ctx, hello(ctx))
    const device = ctx.last('paired')!.device
    expect(device.platform).toBe('web')
    expect(device.confirmed).toBe(false)
    expect(device.capabilities).toEqual(NO_CAPABILITIES)
    expect(device.kind).toBeUndefined()
    expect(device.label).toBe('Chrome on Windows')
  })

  it('sends what the browser said about itself apart from the name the user typed', () => {
    const ctx = core({ web: true })
    ctx.c.handleHostMessage({ kind: 'beginPairing', label: 'Desk', web: true })
    feed(ctx, hello(ctx, { label: 'Firefox on Linux' }))
    expect(ctx.last('paired')?.device.label).toBe('Desk')
    expect(ctx.last('paired')?.claimedLabel).toBe('Firefox on Linux')
  })

  it('cleans the claim: no control, C1 or direction-changing character, and none when nothing is left', () => {
    const ctx = core({ web: true })
    ctx.c.handleHostMessage({ kind: 'beginPairing', label: '', web: true })
    feed(ctx, hello(ctx, { label: 'Chrome\u202e\u0085 on\u2066 Windows\u200f' }))
    expect(ctx.last('paired')?.claimedLabel).toBe('Chrome on Windows')

    const empty = core({ web: true })
    empty.c.handleHostMessage({ kind: 'beginPairing', label: '', web: true })
    feed(empty, hello(empty, { label: '\u0000\u202e' }))
    expect(empty.last('paired')?.claimedLabel).toBeUndefined()
  })

  it('names a browser that sent nothing usable "Browser", and keeps the name the user typed', () => {
    const a = core({ web: true })
    a.c.handleHostMessage({ kind: 'beginPairing', label: '', web: true })
    feed(a, hello(a, { label: '\u0000' }))
    expect(a.last('paired')?.device.label).toBe('Browser')

    const b = core({ web: true })
    b.c.handleHostMessage({ kind: 'beginPairing', label: 'Desk', web: true })
    feed(b, hello(b))
    expect(b.last('paired')?.device.label).toBe('Desk')
  })

  it('grants exactly what was ticked, and only once the words are confirmed', () => {
    const ctx = core({ web: true })
    ctx.c.handleHostMessage({
      kind: 'beginPairing',
      label: '',
      web: true,
      capabilities: { ...NO_CAPABILITIES, read: true },
    })
    feed(ctx, hello(ctx))
    const device = ctx.last('paired')!.device
    expect(device.capabilities).toEqual({ ...NO_CAPABILITIES, read: true })
    expect(device.confirmed).toBe(false)
  })

  it('refuses a computer that answers it, and keeps the offer for the browser', () => {
    const ctx = core({ web: true })
    ctx.c.handleHostMessage({ kind: 'beginPairing', label: '', web: true })
    feed(ctx, hello(ctx, { peer: 'desktop' }))
    expect(ctx.last('error')?.message).toBe(WEB_CODE_NOT_LINK)
    expect(ctx.last('paired')).toBeUndefined()
    feed(ctx, hello(ctx))
    expect(ctx.last('paired')?.device.platform).toBe('web')
  })

  it('does not make the next phone offer a browser one', () => {
    const ctx = core({ web: true })
    ctx.c.handleHostMessage({ kind: 'beginPairing', label: '', web: true })
    ctx.c.handleHostMessage({ kind: 'beginPairing', label: 'Pixel' })
    expect(ctx.last('pairingCode')?.webCode).toBeUndefined()
    feed(ctx, hello(ctx, { label: 'Pixel 9' }))
    const device = ctx.last('paired')!.device
    expect(device.platform).toBeUndefined()
    expect(device.label).toBe('Pixel')
  })

  it('shows a phone offer the phone error when a computer answers it', () => {
    const ctx = core({ web: true })
    ctx.c.handleHostMessage({ kind: 'beginPairing', label: 'Pixel' })
    feed(ctx, hello(ctx, { peer: 'desktop' }))
    expect(ctx.last('error')?.message).toBe(
      'That code is for a phone. Create a code under Settings ▸ Linked machines.',
    )
  })

  it('a link offer wins when both are asked for', () => {
    const ctx = core({ web: true, linked: true })
    ctx.c.handleHostMessage({ kind: 'beginPairing', label: '', link: true, web: true })
    const shown = ctx.last('pairingCode')!
    expect(shown.webCode).toBeUndefined()
    expect(shown.linkCode).toBeDefined()
  })
})

describe('which rooms open for a browser that is already paired', () => {
  it('opens a browser room when both switches are on', () => {
    const ctx = core({ web: true, devices: [storedDevice('w1', true)] })
    expect(ctx.rooms).toHaveLength(1)
  })

  it('keeps a browser room shut while "Allow browser pairing" is off, but not a phone room', () => {
    const ctx = core({ web: false, devices: [storedDevice('w1', true), storedDevice('p1', false)] })
    expect(ctx.rooms).toHaveLength(1)
  })

  it('keeps every room shut while phones are off', () => {
    const ctx = core({ web: true, phones: false, devices: [storedDevice('w1', true), storedDevice('p1', false)] })
    expect(ctx.rooms).toHaveLength(0)
  })
})

describe('a browser that stays away', () => {
  it('is forgotten after the idle window, and the message says browser', () => {
    const stale = Date.now() - DEVICE_IDLE_EXPIRY_MS - 1
    const ctx = core({ web: true, devices: [storedDevice('w1', true, stale), storedDevice('p1', false, stale)] })
    const messages = ctx.sent.filter((m) => m.kind === 'error').map((m) => (m as { message: string }).message)
    expect(messages).toHaveLength(2)
    expect(messages.some((m) => m.startsWith('a paired browser was forgotten after 30 days'))).toBe(true)
    expect(messages.some((m) => m.startsWith('a paired phone was forgotten after 30 days'))).toBe(true)
    expect(ctx.rooms).toHaveLength(0)
  })
})
