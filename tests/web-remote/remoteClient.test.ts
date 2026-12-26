// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { utf8Decode, utf8Encode } from '../../mobile/src/wire/bytes'
import { FRAME_SESSION, Handshake, type SealedSessionLike } from './sessionTypes'
import type { StoredDesktop } from '../../web-remote/src/core/book'
import {
  AWAY_REDIAL_MS,
  BLOCKED_MESSAGE,
  CHECK_EVERY_MS,
  CHECK_TIMEOUT_MS,
  GOODBYE_TIMEOUT_MS,
  NOT_CONNECTED,
  REPLACED_MESSAGE,
  RemoteClient,
  type ClientDeps,
} from '../../web-remote/src/core/remoteClient'
import type { OutputOp } from '../../web-remote/src/core/termBuffer'
import type { RelayControlFrame, RemoteRequest, SocketLike } from '../../web-remote/src/core/wire'
import { FakeClock } from './helpers'

const DESKTOP_ID_SK = '11'.repeat(32)
const DESKTOP_ID_PK = '7b4e909bbe7ffe44c465a220037d608ee35897d31ef972f07f74892cb0f73f13'
const DEVICE_ID_SK = '22'.repeat(32)
const DEVICE_ID_PK = '0faa684ed28867b97f4a6a2dee5df8ce974e76b7018e3f22a1c4cf2678570f20'
const ROOM = 'c9dc49b87f0dc983be61f034ceab7c52'

const DESKTOP: StoredDesktop = {
  desktopPublicKey: DESKTOP_ID_PK,
  sessionRoomId: ROOM,
  relayUrl: 'wss://relay.test',
  deviceId: '12faa049f0ec7720',
  label: 'Office',
  pairedAt: 1,
  secretKey: DEVICE_ID_SK,
}

const ALL_ALLOWED = { read: true, createTerminal: true, writeToTerminal: true, closeTerminal: true }
const NOTHING = Symbol('no reply')

type Reply = unknown | typeof NOTHING | { error: string }

class FakeSocket implements SocketLike {
  binaryType = 'blob'
  onopen: (() => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  readonly sent: Uint8Array[] = []
  closed = false
  onSend: ((frame: Uint8Array) => void) | null = null

  send(data: Uint8Array): void {
    const copy = data.slice()
    this.sent.push(copy)
    this.onSend?.(copy)
  }
  close(): void {
    this.closed = true
  }
  open(): void {
    this.onopen?.()
  }
  control(frame: RelayControlFrame): void {
    this.onmessage?.({ data: JSON.stringify(frame) })
  }
  binary(frame: Uint8Array): void {
    this.onmessage?.({ data: frame.buffer.slice(frame.byteOffset, frame.byteOffset + frame.length) })
  }
  drop(): void {
    this.onclose?.()
  }
}

interface Rig {
  client: RemoteClient
  clock: FakeClock
  sockets: FakeSocket[]
  requests: RemoteRequest[]
  replies: { handler: (req: RemoteRequest) => Reply }
  /** Seat the desktop in the room and complete the handshake on the latest socket. */
  attach(): void
  /** The desktop sends the client a message. */
  push(message: unknown): void
  settle(): Promise<void>
  changes(): number
}

function rig(options: { random?: boolean } = {}): Rig {
  const clock = new FakeClock()
  const sockets: FakeSocket[] = []
  const requests: RemoteRequest[] = []
  const replies = {
    handler: (req: RemoteRequest): Reply => {
      switch (req.kind) {
        case 'getCapabilities':
          return ALL_ALLOWED
        case 'listTerminals':
          return [{ id: 't1', name: 'one', shellType: 'pwsh', cwd: 'C:\\' }]
        case 'launchAgent':
          return { terminalId: 't2', name: 'claude' }
        case 'listDirectory':
          return { path: 'C:\\', parent: null, entries: [{ name: 'a', path: 'C:\\a' }] }
        default:
          return null
      }
    },
  }
  let session: SealedSessionLike | null = null
  let changeCount = 0

  const deps: ClientDeps = {
    open: () => {
      const socket = new FakeSocket()
      sockets.push(socket)
      return socket
    },
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    ...(options.random === false ? {} : { random: () => 0.5 }),
  }
  const client = new RemoteClient(deps)
  client.subscribe(() => {
    changeCount++
  })

  const latest = (): FakeSocket => sockets[sockets.length - 1] as FakeSocket

  const sealToClient = (message: unknown): void => {
    if (session === null) throw new Error('desktop is not attached')
    latest().binary(session.seal(Uint8Array.from([FRAME_SESSION]), utf8Encode(JSON.stringify(message))))
  }

  const attach = (): void => {
    const socket = latest()
    socket.open()
    socket.control({ kind: 'hello', role: 'device', peer: true })
    const greeting = socket.sent[socket.sent.length - 1] as Uint8Array
    const hs = new Handshake('desktop', DESKTOP_ID_SK, DEVICE_ID_PK)
    const accepted = hs.accept(greeting)
    if (accepted === null) throw new Error('the desktop could not accept the greeting')
    session = accepted
    socket.onSend = (frame) => {
      if (frame[0] !== FRAME_SESSION || session === null) return
      const plain = session.open(frame, 1)
      if (plain === null) return
      const envelope = JSON.parse(utf8Decode(plain)) as { id: number; request: RemoteRequest }
      requests.push(envelope.request)
      const reply = replies.handler(envelope.request)
      if (reply === NOTHING) return
      queueMicrotask(() => {
        if (typeof reply === 'object' && reply !== null && 'error' in reply) {
          sealToClient({ kind: 'error', id: envelope.id, message: (reply as { error: string }).error })
        } else {
          sealToClient({ kind: 'ok', id: envelope.id, data: reply })
        }
      })
    }
    socket.binary(hs.greeting())
  }

  return {
    client,
    clock,
    sockets,
    requests,
    replies,
    attach,
    push: sealToClient,
    settle: () => new Promise((resolve) => setTimeout(resolve, 0)),
    changes: () => changeCount,
  }
}

async function connected(options?: { random?: boolean }): Promise<Rig> {
  const r = rig(options)
  r.client.connect(DESKTOP)
  r.attach()
  await r.settle()
  return r
}

const outputMessage = (terminalId: string, chunk: string, extra: Record<string, unknown> = {}) => ({
  kind: 'output',
  chunks: [{ terminalId, chunk, missed: 0, marker: null, replaceFrom: null, ...extra }],
})

describe('RemoteClient: connecting', () => {
  it('starts offline and stale, with nothing allowed', () => {
    const { client } = rig()
    expect(client.connected).toBe(false)
    expect(client.state).toMatchObject({
      link: 'offline',
      stale: true,
      error: null,
      terminals: [],
      agentStatus: {},
      capabilities: { read: false, createTerminal: false, writeToTerminal: false, closeTerminal: false },
    })
  })

  it('dials the relay room as the device and does not greet an empty room', () => {
    const r = rig()
    r.client.connect(DESKTOP)
    expect(r.sockets).toHaveLength(1)
    expect(r.client.connected).toBe(true)
    expect(r.client.state.link).toBe('connecting')
    r.sockets[0]?.open()
    expect(r.sockets[0]?.sent).toHaveLength(0)
  })

  it('attaches, learns what the desktop allows and lists its terminals', async () => {
    const r = await connected()
    expect(r.client.state.link).toBe('attached')
    expect(r.client.state.stale).toBe(false)
    expect(r.client.state.error).toBeNull()
    expect(r.client.state.capabilities).toEqual(ALL_ALLOWED)
    expect(r.client.state.terminals).toEqual([{ id: 't1', name: 'one', shellType: 'pwsh', cwd: 'C:\\' }])
    expect(r.requests.map((q) => q.kind)).toEqual(['getCapabilities', 'listTerminals'])
    expect(r.changes()).toBeGreaterThan(0)
  })

  it('works without an injected random source', async () => {
    const r = await connected({ random: false })
    expect(r.client.state.link).toBe('attached')
  })

  it('connect is a no-op while already connected', async () => {
    const r = await connected()
    r.client.connect(DESKTOP)
    expect(r.sockets).toHaveLength(1)
  })

  it('stops telling a listener once it unsubscribes', async () => {
    const r = rig()
    let calls = 0
    const off = r.client.subscribe(() => {
      calls++
    })
    r.client.connect(DESKTOP)
    const before = calls
    expect(before).toBeGreaterThan(0)
    off()
    r.attach()
    await r.settle()
    expect(calls).toBe(before)
  })

  it('carries on with nothing allowed when the desktop refuses to say what it allows', async () => {
    const r = rig()
    r.replies.handler = (req) => (req.kind === 'getCapabilities' ? { error: 'nope' } : [])
    r.client.connect(DESKTOP)
    r.attach()
    await r.settle()
    expect(r.client.state.capabilities.read).toBe(false)
    expect(r.client.state.terminals).toEqual([])
    expect(r.client.state.link).toBe('attached')
  })
})

describe('RemoteClient: what the desktop sends', () => {
  it('turns output into screen operations and keeps the text', async () => {
    const r = await connected()
    const seen: [string, OutputOp][] = []
    const off = r.client.onOutput((id, op) => seen.push([id, op]))
    r.push(outputMessage('t1', 'hello\nworld'))
    await r.settle()
    expect(seen).toEqual([['t1', { kind: 'append', text: 'hello\r\nworld' }]])
    expect(r.client.buffer('t1').text).toBe('hello\nworld')
    expect(r.client.buffer('t1')).toBe(r.client.buffer('t1'))
    off()
    r.push(outputMessage('t1', 'more'))
    await r.settle()
    expect(seen).toHaveLength(1)
    expect(r.client.buffer('t1').text).toBe('hello\nworldmore')
  })

  it('keeps each terminal\'s agent status', async () => {
    const r = await connected()
    r.push({ kind: 'status', terminalId: 't1', status: 'waiting_for_input', summary: 'Needs a yes' })
    await r.settle()
    r.push({ kind: 'status', terminalId: 't2', status: 'working', summary: '' })
    await r.settle()
    expect(r.client.state.agentStatus.t1).toEqual({ terminalId: 't1', status: 'waiting_for_input', summary: 'Needs a yes' })
    expect(r.client.state.agentStatus.t2?.status).toBe('working')
  })

  it('lists terminals when read access is switched on, and clears them when it is switched off', async () => {
    const r = rig()
    r.replies.handler = (req) => {
      if (req.kind === 'getCapabilities') return { ...ALL_ALLOWED, read: false }
      if (req.kind === 'listTerminals') return [{ id: 't7' }]
      return null
    }
    r.client.connect(DESKTOP)
    r.attach()
    await r.settle()
    expect(r.client.state.terminals).toEqual([])
    r.push({ kind: 'capabilities', capabilities: ALL_ALLOWED })
    await r.settle()
    expect(r.client.state.capabilities.read).toBe(true)
    expect(r.client.state.terminals).toEqual([{ id: 't7', name: 't7', shellType: '', cwd: '' }])
    // Pushed again with read still on: no second listing.
    const listings = r.requests.filter((q) => q.kind === 'listTerminals').length
    r.push({ kind: 'capabilities', capabilities: ALL_ALLOWED })
    await r.settle()
    expect(r.requests.filter((q) => q.kind === 'listTerminals')).toHaveLength(listings)
    r.push({ kind: 'capabilities', capabilities: { ...ALL_ALLOWED, read: false } })
    await r.settle()
    expect(r.client.state.capabilities.read).toBe(false)
    await r.client.refreshTerminals()
    expect(r.client.state.terminals).toEqual([])
  })

  it('forgets the text of a terminal that no longer exists', async () => {
    const r = await connected()
    r.push(outputMessage('t9', 'ghost'))
    r.push(outputMessage('t1', 'alive'))
    await r.settle()
    expect(r.client.buffer('t9').text).toBe('ghost')
    await r.client.refreshTerminals()
    expect(r.client.buffer('t9').text).toBe('')
    expect(r.client.buffer('t1').text).toBe('alive')
  })

  it('shows the error when listing fails, and a plain one for something odd', async () => {
    const r = await connected()
    r.replies.handler = () => ({ error: 'The desktop is busy.' })
    await r.client.refreshTerminals()
    expect(r.client.state.error).toBe('The desktop is busy.')
    const odd = r.client as unknown as { ask: () => Promise<never> }
    odd.ask = async () => {
      throw 'not an Error'
    }
    await r.client.refreshTerminals()
    expect(r.client.state.error).toBe('Something went wrong.')
  })
})

describe('RemoteClient: asking the desktop', () => {
  it('creates a terminal with and without a folder, then refreshes the list', async () => {
    const r = await connected()
    await r.client.createTerminal('build')
    await r.client.createTerminal('tests', 'C:\\work')
    const created = r.requests.filter((q) => q.kind === 'createTerminal')
    expect(created).toEqual([
      { kind: 'createTerminal', name: 'build' },
      { kind: 'createTerminal', name: 'tests', cwd: 'C:\\work' },
    ])
    expect(r.requests[r.requests.length - 1]?.kind).toBe('listTerminals')
  })

  it('launches an agent and returns what the desktop made', async () => {
    const r = await connected()
    const work = { accountId: 'acct-work', label: 'work', agent: 'claude' }
    expect(await r.client.launchAgent('claude', 'C:\\work', work)).toEqual({ terminalId: 't2', name: 'claude' })
    expect(r.requests.find((q) => q.kind === 'launchAgent')).toEqual({
      kind: 'launchAgent',
      agent: 'claude',
      cwd: 'C:\\work',
      accountId: 'acct-work',
    })
    r.replies.handler = (req) => (req.kind === 'launchAgent' ? 'garbage' : [])
    expect(await r.client.launchAgent('codex', 'C:\\', { accountId: 'c1', label: 'one', agent: 'codex' })).toBeNull()
  })

  it('lists folders, with and without a starting path', async () => {
    const r = await connected()
    expect(await r.client.listDirectory()).toEqual({ path: 'C:\\', parent: null, entries: [{ name: 'a', path: 'C:\\a' }] })
    await r.client.listDirectory('C:\\a')
    const asked = r.requests.filter((q) => q.kind === 'listDirectory')
    expect(asked).toEqual([{ kind: 'listDirectory' }, { kind: 'listDirectory', path: 'C:\\a' }])
  })

  it('writes keystrokes', async () => {
    const r = await connected()
    await r.client.write('t1', 'ls\r')
    expect(r.requests).toContainEqual({ kind: 'writeToTerminal', terminalId: 't1', text: 'ls\r' })
  })

  it('shows the desktop\'s refusal as an error', async () => {
    const r = await connected()
    r.replies.handler = () => ({ error: 'Not allowed.' })
    await expect(r.client.write('t1', 'x')).rejects.toThrow('Not allowed.')
  })

  it('refuses at once when not connected, without sending anything', async () => {
    const r = rig()
    await expect(r.client.write('t1', 'x')).rejects.toThrow(NOT_CONNECTED)
    r.client.connect(DESKTOP)
    await expect(r.client.createTerminal('x')).rejects.toThrow(NOT_CONNECTED)
    expect(r.sockets[0]?.sent).toHaveLength(0)
  })

  it('watches one terminal at a time, and closing the watched one stops watching it', async () => {
    const r = await connected()
    await r.client.watch('t1')
    await r.client.watch('t1')
    await r.client.watch('t2')
    const kinds = r.requests.filter((q) => q.kind === 'subscribe' || q.kind === 'unsubscribe')
    expect(kinds).toEqual([
      { kind: 'subscribe', terminalId: 't1' },
      { kind: 'subscribe', terminalId: 't1' },
      { kind: 'unsubscribe', terminalId: 't1' },
      { kind: 'subscribe', terminalId: 't2' },
    ])
    const before = r.requests.length
    await r.client.closeTerminal('t2')
    expect(r.requests.slice(before).map((q) => q.kind)).toEqual(['closeTerminal', 'listTerminals'])
    await r.client.unwatch()
    expect(r.requests.filter((q) => q.kind === 'unsubscribe')).toHaveLength(1)
    await r.client.closeTerminal('t1')
  })

  it('unwatch does not ask the desktop when nothing is watched or the link is down, and ignores a refusal', async () => {
    const r = await connected()
    await r.client.unwatch()
    expect(r.requests.some((q) => q.kind === 'unsubscribe')).toBe(false)
    await r.client.watch('t1')
    r.replies.handler = () => ({ error: 'gone' })
    await expect(r.client.unwatch()).resolves.toBeUndefined()
    await r.client.watch('t1').catch(() => undefined)
    r.sockets[0]?.drop()
    const before = r.requests.length
    await r.client.unwatch()
    expect(r.requests).toHaveLength(before)
  })
})

describe('RemoteClient: losing and regaining the connection', () => {
  it('marks the page stale, fails what was waiting, then reconnects and watches again', async () => {
    const r = await connected()
    await r.client.watch('t1')
    r.replies.handler = () => NOTHING
    const waiting = r.client.write('t1', 'x')
    const outcome = waiting.then(
      () => 'ok',
      (e: Error) => e.message,
    )
    r.sockets[0]?.drop()
    expect(await outcome).toBe('The connection to your desktop dropped.')
    expect(r.client.state.link).toBe('offline')
    expect(r.client.state.stale).toBe(true)
    await expect(r.client.write('t1', 'y')).rejects.toThrow(NOT_CONNECTED)

    r.clock.advance(2000)
    expect(r.sockets).toHaveLength(2)
    r.replies.handler = (req) => (req.kind === 'getCapabilities' ? ALL_ALLOWED : req.kind === 'listTerminals' ? [{ id: 't1' }] : null)
    r.attach()
    await r.settle()
    expect(r.client.state.link).toBe('attached')
    expect(r.client.state.stale).toBe(false)
    const tail = r.requests.slice(-3).map((q) => q.kind)
    expect(tail).toEqual(['getCapabilities', 'listTerminals', 'subscribe'])
  })

  it('keeps an earlier error while the link is down, and clears it on attach', async () => {
    const r = await connected()
    r.replies.handler = () => ({ error: 'The desktop is busy.' })
    await r.client.refreshTerminals()
    r.sockets[0]?.drop()
    expect(r.client.state.error).toBe('The desktop is busy.')
    r.clock.advance(2000)
    r.replies.handler = () => ALL_ALLOWED
    r.attach()
    await r.settle()
    expect(r.client.state.error).toBeNull()
  })

  it('says so when the relay blocks the page for a message it will not carry', async () => {
    const r = await connected()
    r.sockets[0]?.control({ kind: 'quota-exceeded', limit: 'frame-size' })
    expect(r.client.state.link).toBe('blocked')
    expect(r.client.state.stale).toBe(true)
    expect(r.client.state.error).toBe(BLOCKED_MESSAGE)
    r.sockets[0]?.drop()
    r.clock.advance(120_000)
    expect(r.sockets).toHaveLength(1)
  })
})

describe('RemoteClient: leaving', () => {
  it('disconnect closes the socket, forgets everything and fails what was waiting', async () => {
    const r = await connected()
    r.push(outputMessage('t1', 'secret text'))
    await r.settle()
    r.replies.handler = () => NOTHING
    const waiting = r.client.write('t1', 'x').then(
      () => 'ok',
      (e: Error) => e.message,
    )
    const before = r.changes()
    r.client.disconnect()
    expect(await waiting).toBe('The connection to your desktop dropped.')
    expect(r.sockets[0]?.closed).toBe(true)
    expect(r.client.connected).toBe(false)
    expect(r.client.state.terminals).toEqual([])
    expect(r.client.state.capabilities.read).toBe(false)
    expect(r.client.buffer('t1').text).toBe('')
    expect(r.changes()).toBeGreaterThan(before)
    // Safe to do twice.
    r.client.disconnect()
  })

  it('says goodbye to the desktop before disconnecting', async () => {
    const r = await connected()
    await r.client.sayGoodbye()
    expect(r.requests[r.requests.length - 1]).toEqual({ kind: 'unpair' })
    expect(r.client.connected).toBe(false)
  })

  it('stops waiting for a goodbye the desktop never answers', async () => {
    const r = await connected()
    r.replies.handler = () => NOTHING
    const done = r.client.sayGoodbye()
    r.clock.advance(GOODBYE_TIMEOUT_MS)
    await done
    expect(r.client.connected).toBe(false)
  })

  it('just disconnects when there is no one to say goodbye to', async () => {
    const never = rig()
    await never.client.sayGoodbye()
    expect(never.client.connected).toBe(false)

    const r = await connected()
    r.sockets[0]?.drop()
    const before = r.requests.length
    await r.client.sayGoodbye()
    expect(r.requests).toHaveLength(before)
    expect(r.client.connected).toBe(false)
  })
})

describe('RemoteClient: choosing the account an AI terminal runs under', () => {
  const personal = { accountId: 'a1', label: 'personal', agent: 'claude' }

  it('lists the accounts the desktop offers', async () => {
    const r = await connected()
    r.replies.handler = (req) =>
      (req.kind as string) === 'listAccounts' ? [{ accountId: 'a1', label: 'personal', agent: 'claude' }] : []
    expect(await r.client.listAccounts()).toEqual([personal])
    expect(r.requests.map((q) => q.kind as string)).toContain('listAccounts')
  })

  it('says nothing is available when the list fails, is not a list, or the desktop is too old', async () => {
    const r = await connected()
    r.replies.handler = () => ({ error: 'Unknown request.' })
    expect(await r.client.listAccounts()).toBeNull()
    r.replies.handler = () => 'garbage'
    expect(await r.client.listAccounts()).toBeNull()
  })

  it('never sends launchAgent without an account', async () => {
    const r = await connected()
    const before = r.requests.length
    await expect(r.client.launchAgent('claude', 'C:\\', { accountId: '', label: '', agent: 'claude' })).rejects.toThrow(
      'Choose which account',
    )
    await expect(r.client.launchAgent('claude', 'C:\\', undefined as never)).rejects.toThrow()
    expect(r.requests.length).toBe(before)
    expect(r.requests.some((q) => q.kind === 'launchAgent')).toBe(false)
  })

  it('keeps the account on a terminal it started, in memory only, and drops it with the terminal', async () => {
    const r = await connected()
    expect(r.client.accountTagFor('t2')).toBeNull()
    r.replies.handler = (req) => {
      if (req.kind === 'launchAgent') return { terminalId: 't1', name: 'claude' }
      if (req.kind === 'listTerminals') return [{ id: 't1', name: 'one', shellType: 'pwsh', cwd: 'C:\\' }]
      return []
    }
    await r.client.launchAgent('claude', 'C:\\', { accountId: 'a2', label: 'work', agent: 'claude' })
    expect(r.client.accountTagFor('t1')).toBe('Claude: work')
    r.replies.handler = (req) => (req.kind === 'listTerminals' ? [] : [])
    await r.client.refreshTerminals()
    expect(r.client.accountTagFor('t1')).toBeNull()
  })

  it('forgets the tags when it disconnects', async () => {
    const r = await connected()
    r.replies.handler = (req) => {
      if (req.kind === 'launchAgent') return { terminalId: 't1', name: 'claude' }
      if (req.kind === 'listTerminals') return [{ id: 't1', name: 'one', shellType: 'pwsh', cwd: 'C:\\' }]
      return []
    }
    await r.client.launchAgent('codex', 'C:\\', { accountId: 'a3', label: 'codedev', agent: 'codex' })
    expect(r.client.accountTagFor('t1')).toBe('Codex: codedev')
    r.client.disconnect()
    expect(r.client.accountTagFor('t1')).toBeNull()
  })
})

describe('RemoteClient: a connection nobody said was dead', () => {
  it('checks every so often, brings the list up to date and says nothing is wrong', async () => {
    const r = await connected()
    r.replies.handler = () => [{ id: 't9', name: 'nine' }]
    r.clock.advance(CHECK_EVERY_MS)
    await r.settle()
    expect(r.client.state.terminals.map((t) => t.id)).toEqual(['t9'])
    expect(r.client.state.error).toBeNull()
    expect(r.sockets).toHaveLength(1)
  })

  it('dials again when a check hears nothing at all', async () => {
    const r = await connected()
    r.replies.handler = () => NOTHING
    r.clock.advance(CHECK_EVERY_MS)
    r.clock.advance(CHECK_TIMEOUT_MS)
    await r.settle()
    expect(r.sockets).toHaveLength(2)
    expect(r.sockets[0]?.closed).toBe(true)
    expect(r.client.state.link).toBe('connecting')
    expect(r.client.state.error).toBeNull()
  })

  it('keeps a connection that is slow to answer but still talking', async () => {
    const r = await connected()
    r.replies.handler = () => NOTHING
    r.client.resume()
    r.push(outputMessage('t1', 'busy'))
    r.clock.advance(CHECK_TIMEOUT_MS)
    await r.settle()
    expect(r.sockets).toHaveLength(1)
    expect(r.client.state.link).toBe('attached')
  })

  it('checks with something it is allowed to ask when it may not read', async () => {
    const r = await connected()
    r.push({ kind: 'capabilities', capabilities: { ...ALL_ALLOWED, read: false } })
    const before = r.requests.length
    r.client.resume()
    await r.settle()
    expect(r.requests.slice(before)).toEqual([{ kind: 'getCapabilities' }])
    r.replies.handler = () => NOTHING
    r.client.resume()
    r.clock.advance(CHECK_TIMEOUT_MS)
    await r.settle()
    expect(r.sockets).toHaveLength(2)
  })

  it('stops checking once disconnected', async () => {
    const r = await connected()
    r.client.disconnect()
    const before = r.requests.length
    r.clock.advance(CHECK_EVERY_MS * 10)
    r.client.resume()
    expect(r.requests).toHaveLength(before)
    expect(r.sockets).toHaveLength(1)
  })
})

describe('RemoteClient: saying what it waits for', () => {
  const hello = (r: Rig, peer: boolean) =>
    r.sockets[r.sockets.length - 1]?.control({ kind: 'hello', role: 'device', peer })

  it('knows the computer is away, and takes its seat again after a while', () => {
    const r = rig()
    r.client.connect(DESKTOP)
    hello(r, false)
    expect(r.client.state.away).toBe(true)
    for (let t = 0; t < AWAY_REDIAL_MS - CHECK_EVERY_MS; t += CHECK_EVERY_MS) r.clock.advance(CHECK_EVERY_MS)
    expect(r.sockets).toHaveLength(1)
    r.clock.advance(CHECK_EVERY_MS)
    expect(r.sockets).toHaveLength(2)
    expect(r.client.state.away).toBe(false)
    hello(r, false)
    r.sockets[1]?.control({ kind: 'peer-joined', role: 'desktop' })
    expect(r.client.state.away).toBe(false)
  })

  it('knows the computer left, and dials on request instead of waiting', async () => {
    const r = await connected()
    r.sockets[0]?.control({ kind: 'peer-gone', role: 'desktop' })
    expect(r.client.state).toMatchObject({ away: true, stale: true, loaded: false })
    r.client.resume()
    expect(r.sockets).toHaveLength(2)
    // One dial at a time: this one has not been answered yet.
    r.client.resume()
    expect(r.sockets).toHaveLength(2)
  })

  it('names the relay after three dials it never answered, until the page attaches', async () => {
    const r = rig()
    r.client.connect(DESKTOP)
    for (let i = 0; i < 3; i++) {
      expect(r.client.state.trouble).toBeNull()
      r.sockets[i]?.drop()
      r.client.resume()
    }
    expect(r.client.state.trouble).toBe('relay')
    r.attach()
    await r.settle()
    expect(r.client.state).toMatchObject({ trouble: null, loaded: true })
  })

  it('names the computer when the relay answers and it does not', () => {
    const r = rig()
    r.client.connect(DESKTOP)
    for (let i = 0; i < 3; i++) {
      hello(r, true)
      r.sockets[i]?.drop()
      r.client.resume()
    }
    expect(r.client.state.trouble).toBe('computer')
    hello(r, false)
    expect(r.client.state).toMatchObject({ trouble: null, away: true })
  })

  it('stops, with the reason, when the page is connected somewhere else', async () => {
    const r = await connected()
    r.sockets[0]?.control({ kind: 'replaced' })
    r.sockets[0]?.drop()
    await r.client.refreshTerminals()
    r.client.resume()
    r.clock.advance(AWAY_REDIAL_MS)
    expect(r.client.state).toMatchObject({ link: 'blocked', error: REPLACED_MESSAGE })
    expect(r.sockets).toHaveLength(1)
  })

  it('is not loaded when the connection goes before the computer has answered', async () => {
    const r = rig()
    r.replies.handler = () => NOTHING
    r.client.connect(DESKTOP)
    r.attach()
    r.sockets[0]?.drop()
    await r.settle()
    expect(r.client.state).toMatchObject({ link: 'offline', loaded: false })
  })

  it('ignores a control frame that is not about who is here', async () => {
    const r = await connected()
    r.sockets[0]?.control({ kind: 'quota-exceeded', limit: 'rate' } as unknown as RelayControlFrame)
    expect(r.client.state).toMatchObject({ link: 'attached', away: false, error: null })
  })

  it('forgets the status of a terminal that is gone, and an error once the list loads', async () => {
    const r = await connected()
    r.push({ kind: 'status', terminalId: 't1', status: 'working', summary: 'old' })
    r.replies.handler = () => ({ error: 'Busy.' })
    await r.client.refreshTerminals()
    expect(r.client.state.error).toBe('Busy.')
    expect(r.client.state.agentStatus.t1?.summary).toBe('old')
    r.replies.handler = () => []
    await r.client.refreshTerminals()
    expect(r.client.state).toMatchObject({ error: null, agentStatus: {} })
  })
})
