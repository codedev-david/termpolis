import WebSocket from 'ws'
import {
  FRAME_KEEPALIVE,
  FRAME_SESSION,
  type Handshake,
  type Role,
  type SealedSession,
} from './sessionCrypto'
import { MAX_PAYLOAD_BYTES } from './outputChunker'
import type {
  QuotaLimit,
  RelayControlFrame,
  RemoteEnvelope,
  RemoteResponse,
} from './protocol'

/** Every session frame is tagged, so a receiver knows which key opens it before it
 *  tries. One byte, and it is the AEAD's associated data -- retagging a frame fails
 *  authentication rather than being reinterpreted as another frame type. */
const SESSION_HEADER = new Uint8Array([FRAME_SESSION])

/** The whole keepalive: one reserved tag byte. See `FRAME_KEEPALIVE`. */
const KEEPALIVE_FRAME = new Uint8Array([FRAME_KEEPALIVE])

/** Where this end stands in the relay room.
 *
 *  `connecting` -- dialing, or holding a socket the relay has not yet seated.
 *  `online`     -- seated. Reachable, with nobody on the other end.
 *  `attached`   -- a sealed session with the peer. The only state frames flow in.
 *  `offline`    -- no socket.
 *
 *  `online` and `attached` are separate because losing the PHONE is not the same
 *  event as losing the RELAY. Collapsing them tells the user their own machine
 *  dropped off the network when in fact the phone walked away, and it hides the
 *  case that actually needs a diagnosis: seated, reachable, and nobody arriving. */
export type RelayState = 'connecting' | 'online' | 'attached' | 'offline'

/** The subset of `ws` this module uses. Named so tests can inject a fake without
 *  standing up a server, and so the `ws` import stays in exactly one place.
 *
 *  `ws` is here because Electron 30 runs Node 20.16, where `WebSocket` is not a
 *  global -- `fetch` is, `WebSocket` is not. The utility process cannot dial the
 *  relay without it. */
export interface SocketLike {
  on(event: string, fn: (...args: never[]) => void): unknown
  send(data: Uint8Array): void
  close(): void
}

interface RelayCommonDeps {
  url: string
  /** The relay room to dial. Which room, and where its name came from, is the
   *  caller's business: a paired device's room is DERIVED and never announced,
   *  while a pairing room's name is on screen for as long as the QR is. */
  roomId: string
  /** Which seat to take. A desktop sits in `desktop` for every room it hosts --
   *  its phones, and the machines it linked by showing a code. A machine that
   *  ENTERED a link code sits in the host's `device` seat, exactly where a phone
   *  would: two desktops dialling one room's `desktop` seat is a 409 for
   *  whichever came second. Absent means `desktop`, which is every room that
   *  existed before linked machines. */
  role?: Role
  onStateChange(state: RelayState): void
  /** Told which limit the relay cut this connection for. Optional: it is a
   *  diagnosis for the user, not part of the request path. */
  onQuota?(limit: QuotaLimit): void
  /** Told every control frame the relay sends, AFTER this client has acted on
   *  it -- so on `hello` the seat is already taken. Joining a link needs exactly
   *  what this client already watches for: when the host is in the room, and
   *  when it leaves. A hint from an untrusted relay, like the frame itself. */
  onControl?(frame: RelayControlFrame): void
  /** Injected in tests. Production dials the real relay. */
  openSocket?(url: string): SocketLike
  /** Injected so backoff jitter is deterministic under test. */
  random?(): number
}

/** A room where the two ends are already paired and can therefore establish a
 *  session. The default: `mode` is optional so every existing call site reads as
 *  it did before the pairing room existed. */
export interface SessionRelayDeps extends RelayCommonDeps {
  mode?: 'session'
  /** A FACTORY, not a session: every attachment needs its own ephemeral key.
   *  Handing this client one long-lived channel is what made recorded traffic
   *  replayable across a bridge restart. */
  handshake(): Handshake
  onRequest(env: RemoteEnvelope): Promise<RemoteResponse>
}

/** A room the two ends meet in BEFORE they are paired.
 *
 *  There is no session here and there cannot be one: a session key is derived
 *  from two identity keys, and the whole purpose of this room is to learn the
 *  phone's. So frames go to the caller unopened, and this client never touches
 *  `handshake` -- which is not a comment but a type: the pairing shape has no
 *  `handshake` to touch. */
export interface PairingRelayDeps extends RelayCommonDeps {
  mode: 'pairing'
  onFrame(frame: Uint8Array): void
}

export type RelayClientDeps = SessionRelayDeps | PairingRelayDeps

const BASE_DELAY_MS = 1000
const MAX_DELAY_MS = 60_000

/** How often a seated connection sends a keepalive.
 *
 *  The relay closes a connection whose last BINARY frame is older than 300 s
 *  (`IDLE_TIMEOUT_MS`, `relay/src/quota.ts`), and it drops text ABOVE the
 *  `lastSeen` update -- so only a binary frame holds a room. A desktop waiting for
 *  a phone that has not arrived sends nothing at all, so without this it is cut
 *  every five minutes and redials a second later, forever: a Durable Object
 *  instantiation per paired device per ~301 s, and a window each time in which the
 *  phone finds an empty room. 120 s leaves room for one lost frame. */
export const KEEPALIVE_MS = 120_000

/** The least time between two greetings on one socket.
 *
 *  A greeting answers `hello{peer}` and `peer-joined`, and both are the relay's
 *  words. Unspaced, a hostile relay could ask for greetings as fast as this end
 *  can seal them, and every one goes out under the same handshake key: their
 *  random counters (`Handshake`) make a repeated nonce a birthday event, about
 *  2^24 greetings for even odds, and one a second puts that months away. A real
 *  peer never needs two inside a second -- it arrives once per connection -- and
 *  a new connection greets at once. */
export const GREET_INTERVAL_MS = 1000

/** The limit that means this client is the problem, and so must stop dialing.
 *
 *  The relay names the limit precisely so a client can tell "you sent too much"
 *  from "the network broke" (`relay/src/pairingRoom.ts`); the alternative is a
 *  client bug that reconnects in a loop and becomes a denial of service against
 *  everyone else on the relay.
 *
 *  `idle` and `connection-bytes` are deliberately absent. An idle cut is not a
 *  fault -- it is a lost keepalive, and never redialing after one would take
 *  remote dark until the app restarts. `connection-bytes` takes 256 MiB to reach,
 *  so a loop on it is self-limiting: worth reporting, not worth stranding a heavy
 *  user for. `frame-rate` is an older relay's answer to a burst of typing, which is
 *  over by the redial: latching on it left the browser Remote on "Connecting" until
 *  the app restarted. */
const FATAL_LIMITS: readonly QuotaLimit[] = ['frame-size']

/** Doubling backoff with a one-minute ceiling and jitter over the lower half.
 *
 *  The ceiling matters more than the curve: a desktop left running overnight
 *  against a relay that is down would otherwise reach delays measured in days
 *  and never notice the relay coming back.
 *
 *  The jitter matters because a relay deploy drops every live connection in the
 *  same instant, and the reconnects meet a limiter of 30 per 60 s keyed by SOURCE
 *  ADDRESS (`relay/src/index.ts`) -- which behind CGNAT or an office NAT is shared
 *  with strangers. Undithered, every desktop on that address redials in the same
 *  millisecond and they lock each other out of their own machines; the ceiling
 *  sharpens it, because clients that have been down a while are all on one rung.
 *  Same scheme as the phone's (`mobile/src/net/relaySocket.ts`), deliberately:
 *  two ends that back off differently against one relay is a difference nobody
 *  would think to look at when the reconnect storm is on the other end. */
export function backoffDelay(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** Math.min(attempt, 30))
  return Math.round(base * (0.5 + 0.5 * random()))
}

/** One session frame, opened and parsed, before anything in it is trusted. It
 *  is either a question from the other end (`request`) or an answer to one this
 *  end asked (`kind` of `ok` / `error`); every field is checked before use. */
interface InboundMessage {
  id?: unknown
  request?: { kind?: unknown } | null
  kind?: unknown
  data?: unknown
  message?: unknown
}

/** A payload as the plaintext that gets sealed. Its length is what the relay's
 *  frame cap is measured against, less the header and seal overhead that
 *  `MAX_PAYLOAD_BYTES` already leaves out -- bytes, not characters, since
 *  escaping can grow one character into six. */
function encodeJson(payload: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(payload))
}

export class RelayClient {
  private socket: SocketLike | null = null
  private attempt = 0
  private stopped = false
  private timer: ReturnType<typeof setTimeout> | null = null
  private keepalive: ReturnType<typeof setInterval> | null = null
  /** Latched when the relay cuts us for something only this client can fix.
   *  Redialing then is exactly the loop the relay warns about, so nothing here
   *  ever clears it: the connection comes back when the bridge does. */
  private cutForQuota = false
  /** The handshake awaiting the peer's greeting, then the session it produced.
   *  Both are per-attachment, and both die with the peer or with the socket. */
  private pending: Handshake | null = null
  private session: SealedSession | null = null
  /** Armed for `GREET_INTERVAL_MS` by every greeting this socket sends; a
   *  greeting asked for while it runs waits for it to end. A timer rather than
   *  a deadline on the clock: the wall clock can step backwards, and a deadline
   *  read off it would then hold a greeting for as long as the step. Ended by
   *  every dial, so a new connection greets at once. */
  private greetCooldown: ReturnType<typeof setTimeout> | null = null
  /** A greeting was asked for during the cooldown, and goes out when it ends --
   *  held rather than dropped: dropping it strands a peer that really did
   *  arrive. Every ask in between is that same one greeting. */
  private greetDue = false
  /** The peer's greeting, when it landed while this end's was due. It is
   *  accepted only after this end has greeted: accepting it first would attach
   *  a session whose frames could reach the peer ahead of the greeting that
   *  keys them, where they would be taken for a greeting and fail. */
  private heldGreeting: Uint8Array | null = null
  /** Requests this end has asked and not yet had answered, by envelope id.
   *
   *  A link carries requests in BOTH directions over one session, and the two
   *  ends number their own: the other end's request 1 and this end's request 1
   *  are different things, told apart by shape -- a question has `request`, an
   *  answer has `kind`. */
  private readonly calls = new Map<
    number,
    { resolve(data: unknown): void; reject(err: Error): void; timer: ReturnType<typeof setTimeout> }
  >()
  /** Monotonic for this client's whole life, across every reconnect, so a late
   *  answer from a dead session can never settle a new request that happened to
   *  be given the same number. */
  private nextCallId = 1
  state: RelayState = 'offline'

  constructor(private readonly deps: RelayClientDeps) {}

  start(): void {
    this.stopped = false
    this.dial()
  }

  /** Deliberately has no `stopped` guard of its own. Both callers already hold
   *  the invariant -- `start` clears the flag before calling, and `retry` refuses
   *  to schedule while it is set, having had its pending timer cleared by `stop`
   *  besides. A third check here would be a branch no test could reach, which is
   *  a worse thing to have than the one it was guarding against. */
  private dial(): void {
    this.setState('connecting')
    const open =
      this.deps.openSocket ?? ((url: string) => new WebSocket(url) as unknown as SocketLike)
    const sock = open(`${this.deps.url}/v1/pair/${this.deps.roomId}?role=${this.deps.role ?? 'desktop'}`)
    this.socket = sock
    // A new socket greets at once. Redials are paced by the backoff already.
    this.endGreetCooldown()

    sock.on('open', (() => {
      // Reaching an open socket is what proves the relay is up, which is what the
      // backoff measures -- so the counter resets here rather than at `hello`.
      //
      // Deliberately does NOT greet, and deliberately not `online` either. A raw
      // socket is not a seat in the room, and a frame sent to a room with no
      // partner in it is DROPPED rather than queued. The desktop is almost always
      // first in, so greeting here put its half of the handshake nowhere and left
      // the phone waiting for a key that had already been thrown away. `hello`
      // says whether anyone is there and `peer-joined` says when someone arrives;
      // both are answered in `control`.
      this.attempt = 0
    }) as never)

    sock.on('message', ((data: Buffer, isBinary: boolean) => {
      // A socket this client has let go of speaks for nobody. `ws` goes on
      // emitting frames that were already in flight after `close()`, and one
      // acted on here would seat a stopped client all over again -- with a
      // keepalive `down` would never clear, since it only acts for the socket the
      // client still holds.
      if (this.socket !== sock) return
      // Text is the relay speaking for itself. Peers speak binary only, and the
      // relay refuses to forward text at all, so nothing here can have come from
      // the phone.
      if (!isBinary) {
        this.control(sock, data)
        return
      }
      const frame = new Uint8Array(data)
      // A keepalive carries nothing and is not sealed. Dropped here BY TAG, before
      // either the greeting path or the frame path can mistake it for something
      // that ought to open -- reaching `acceptGreeting` it would cost this end its
      // connection, for a frame whose entire purpose is to keep the connection.
      if (frame[0] === FRAME_KEEPALIVE) return
      // Pairing rooms end here: nothing in one is sealed under a key this client
      // holds, so the frame goes out whole and the bridge decides what it is.
      const { deps } = this
      if (deps.mode === 'pairing') {
        deps.onFrame(frame)
        return
      }
      if (this.session) {
        void this.handleFrame(deps, frame)
        return
      }
      // This end's greeting is waiting out the cooldown, so the peer's waits
      // for it. The latest one wins: a peer greets once per arrival, and
      // anything else in this window is the relay's to answer for.
      if (this.greetDue) {
        this.heldGreeting = frame
        return
      }
      this.acceptGreeting(sock, frame)
    }) as never)

    // `close` and `error` both land here, and `ws` emits `error` followed by
    // `close`. Guarding on the socket identity keeps that pair from counting as
    // two failures and doubling the backoff twice for one outage.
    const down = () => {
      if (this.socket !== sock) return
      this.socket = null
      this.stopKeepalive()
      // The session dies with the socket, and this is the only place that kills
      // it: `dial` reaches a live socket exclusively through here, so clearing it
      // in the `open` handler too would just make both copies unfalsifiable.
      //
      // Carrying a session into the next connection is not a small bug. The
      // message handler routes on `session`, so a stale one sends the peer's
      // greeting down the frame path, where it cannot open -- and the socket then
      // sits connected and permanently mute.
      this.pending = null
      this.session = null
      this.dropDueGreeting()
      this.failCalls()
      this.setState('offline')
      this.retry()
    }
    // Both listeners stay for the socket's whole life and are never removed. `ws`
    // emits `error` on the NEXT tick when a socket is closed while still
    // connecting, and an `error` with no listener is an uncaught exception --
    // which in the utilityProcess is the bridge dying because somebody cancelled
    // a join quickly.
    sock.on('close', down as never)
    sock.on('error', down as never)
  }

  /** Act on a frame the relay authored.
   *
   *  Anything unparseable, or of a kind this client does not know, is dropped. The
   *  relay is untrusted and a control frame is a hint, never an instruction worth
   *  a disconnect. */
  private control(sock: SocketLike, data: Buffer): void {
    let frame: RelayControlFrame
    try {
      frame = JSON.parse(data.toString('utf8'))
    } catch {
      return
    }
    switch (frame?.kind) {
      case 'hello':
        this.setState('online')
        this.startKeepalive(sock)
        // Greet only into a room that has someone in it -- see `dial`.
        if (frame.peer) this.greet(sock)
        break
      case 'peer-joined':
        this.greet(sock)
        break
      case 'peer-gone':
        // `online`, NOT `offline`: this desktop is still seated and still
        // reachable, and telling the user otherwise blames the wrong machine.
        //
        // The session is over regardless. Whoever takes the role next is a
        // different connection with a different ephemeral key, and holding the old
        // session would route their greeting down the frame path where it cannot
        // open -- leaving a socket that is connected, attached, and mute.
        this.pending = null
        this.session = null
        // A greeting due to that peer has nobody left to read it.
        this.dropDueGreeting()
        // Anything asked over that session can only be answered over it.
        this.failCalls()
        this.setState('online')
        break
      case 'quota-exceeded':
        if (FATAL_LIMITS.includes(frame.limit)) this.cutForQuota = true
        this.deps.onQuota?.(frame.limit)
        break
      default:
        // Unknown kinds stop here and never reach `onControl`: the caller is told
        // about frames this client understood, not handed whatever arrived.
        return
    }
    this.deps.onControl?.(frame)
  }

  /** Mint an ephemeral key for this attachment and send the greeting it makes.
   *
   *  Once per PEER rather than once per socket. A phone that drops and comes back
   *  while the desktop's connection holds gets a session key that is new at both
   *  ends, because `peer-gone` cleared the last one and `peer-joined` lands here.
   *
   *  At most one a `GREET_INTERVAL_MS` on a socket: each greeting starts a
   *  cooldown, and one asked for during it goes out when it ends. */
  private greet(sock: SocketLike): void {
    const { deps } = this
    // A pairing room has nobody to greet. The peer arriving there is a phone this
    // desktop has never seen, so there is no identity key to handshake against --
    // the phone speaks first, with a hello sealed under the QR's own root.
    if (deps.mode === 'pairing') return
    if (this.greetCooldown) {
      this.greetDue = true
      return
    }
    this.pending = deps.handshake()
    sock.send(this.pending.greeting)
    this.greetCooldown = setTimeout(() => {
      this.greetCooldown = null
      if (!this.greetDue) return
      this.greetDue = false
      this.greet(sock)
    }, GREET_INTERVAL_MS)
    // Now that this end has greeted, the peer's greeting can be answered.
    const held = this.heldGreeting
    this.heldGreeting = null
    if (held) this.acceptGreeting(sock, held)
  }

  /** Forget a greeting waiting on the cooldown, and the peer's that waited on
   *  it. Both belong to one peer, and go with it or with the socket. The
   *  cooldown itself runs on: `peer-gone` is the relay's word as much as
   *  `peer-joined` is, and ending the spacing on it would undo the spacing. */
  private dropDueGreeting(): void {
    this.greetDue = false
    this.heldGreeting = null
  }

  /** End the cooldown outright -- for a socket being replaced or stopped. Left
   *  running on a dead one it would only fire into `dropDueGreeting`'s
   *  cleared state, but it would hold the next socket's first greeting. */
  private endGreetCooldown(): void {
    if (this.greetCooldown) clearTimeout(this.greetCooldown)
    this.greetCooldown = null
  }

  /** The peer's first binary frame must be its greeting. Anything else is an
   *  impostor, a stale frame from a previous connection, or a relay playing games. */
  private acceptGreeting(sock: SocketLike, frame: Uint8Array): void {
    try {
      this.session = this.pending!.accept(frame)
    } catch {
      // Drop the connection rather than sit in a half-open state the user cannot
      // see: a room that never reaches `attached` is at least legible, and the
      // backoff will try again against what may be a transient relay fault.
      sock.close()
      return
    }
    this.setState('attached')
  }

  /** `deps` is passed in already narrowed rather than read off `this`. Only the
   *  session path reaches here -- a pairing room returns above -- and handing the
   *  narrowed value down says so in the types instead of in a comment. */
  private async handleFrame(deps: SessionRelayDeps, frame: Uint8Array): Promise<void> {
    let message: InboundMessage
    try {
      // Two distinct rejections, both silent: a frame that does not open (forged,
      // replayed, or corrupted in transit) and one that opens but is not an
      // envelope. Neither may throw out of here -- an unhandled rejection in the
      // message handler tears down a connection that a hostile phone could then
      // drop at will.
      message = JSON.parse(new TextDecoder().decode(this.session!.open(frame, 1)))
    } catch {
      return
    }
    // `typeof null` is 'object', so null is refused by name. Everything below
    // needs a numeric id: a question is answered under it, an answer settles by it.
    if (typeof message !== 'object' || message === null || typeof message.id !== 'number') return
    const id = message.id

    if (typeof message.request?.kind === 'string') {
      const envelope = message as RemoteEnvelope
      let response: RemoteResponse
      try {
        response = await deps.onRequest(envelope)
      } catch (err) {
        response = { kind: 'error', id, message: (err as Error).message }
      }
      // An answer the relay would cut is replaced by one it will carry. A cut for
      // `frame-size` latches, so sending it would take this room dark until the
      // bridge restarts -- and leave the asker waiting out its timeout besides.
      let body = encodeJson(response)
      if (body.length > MAX_PAYLOAD_BYTES) {
        body = encodeJson({ kind: 'error', id, message: 'response too large for the relay' })
      }
      this.transmit(body)
      return
    }

    // An answer to something this end asked. Anything else -- an answer nobody
    // is waiting for, a second answer to one already settled, a push of a kind
    // this end does not take -- is dropped like any other malformed frame.
    if (message.kind === 'ok') {
      this.takeCall(id)?.resolve(message.data)
    } else if (message.kind === 'error') {
      // The far end is authenticated, not trusted to be well-formed: an Error
      // whose message is `undefined` would reach an agent as the word "undefined".
      const reason = typeof message.message === 'string' ? message.message : 'request failed'
      this.takeCall(id)?.reject(new Error(reason))
    }
  }

  /** Ask the other end something and wait for its answer.
   *
   *  Refused at once with `offline` when there is no session: seated-but-alone
   *  is not attached, and a request written then is sealed under no key and
   *  dropped, so the caller would wait out the whole timeout for an answer that
   *  was never asked for. A pairing room never has a session, so this is always
   *  refused there.
   *
   *  `timed out` when no answer comes in time; `offline` when the session dies
   *  first -- see `failCalls`. */
  request(request: unknown, timeoutMs: number): Promise<unknown> {
    if (!this.session) return Promise.reject(new Error('offline'))
    const id = this.nextCallId++
    const body = encodeJson({ id, request })
    // Refused here rather than sent and cut for: see the response case above.
    if (body.length > MAX_PAYLOAD_BYTES) return Promise.reject(new Error('request too large'))
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        // Removed before rejecting, so an answer that arrives a moment later
        // finds nothing to settle rather than settling a dead promise.
        this.calls.delete(id)
        reject(new Error('timed out'))
      }, timeoutMs)
      this.calls.set(id, { resolve, reject, timer })
      this.transmit(body)
    })
  }

  /** Claim a call, so each id is settled at most once. */
  private takeCall(id: number) {
    const call = this.calls.get(id)
    if (!call) return null
    this.calls.delete(id)
    clearTimeout(call.timer)
    return call
  }

  /** Fail everything asked over the session that just died.
   *
   *  Its answers could only come back over that session. Waiting out each
   *  timeout instead would tell an agent a machine is slow when it has gone. */
  private failCalls(): void {
    for (const id of [...this.calls.keys()]) this.takeCall(id)?.reject(new Error('offline'))
  }

  /** Seal and write. Drops the payload when there is no socket or no session yet:
   *  the fan-out is the buffer for output, and a second queue here would
   *  double-store it.
   *
   *  The session check is not redundant with the socket check. Between `hello` and
   *  the peer's greeting there is a live socket and no key, and the output pump
   *  runs on every terminal write -- sealing on a null session there would throw
   *  into the pump and stall every later chunk for this device. */
  send(payload: unknown): void {
    this.transmit(encodeJson(payload))
  }

  /** Seal already-serialised plaintext and write it, under the same drop rules
   *  as `send`. */
  private transmit(plaintext: Uint8Array): void {
    if (!this.socket || !this.session) return
    try {
      this.socket.send(this.session.seal(SESSION_HEADER, plaintext))
    } catch {
      // A write to a socket the peer already closed. `close` will follow.
    }
  }

  /** Write a frame exactly as given, sealing nothing.
   *
   *  Pairing is the only caller. Its two frames are sealed under a root derived
   *  from the QR, which this client does not hold and should not: routing them
   *  through `send` would seal them a second time under a session that does not
   *  exist in a pairing room, so they would be dropped instead of sent.
   *
   *  Drops rather than throws when the socket is gone. This runs inside the
   *  message handler, and the phone can leave between its hello and this answer;
   *  a throw there escapes into the socket callback and takes the bridge with it. */
  sendFrame(frame: Uint8Array): void {
    try {
      this.socket?.send(frame)
    } catch {
      // A write to a socket the peer already closed. `close` will follow.
    }
  }

  /** Hold the room open for as long as this socket is seated.
   *
   *  The socket is captured rather than read from `this`, so a timer that somehow
   *  outlived its connection could not write into the next one. It is replaced
   *  rather than added to: a second `hello` on one socket would otherwise leave an
   *  interval nothing holds a handle to, firing forever into a dead socket. */
  private startKeepalive(sock: SocketLike): void {
    this.stopKeepalive()
    this.keepalive = setInterval(() => sock.send(KEEPALIVE_FRAME), KEEPALIVE_MS)
  }

  private stopKeepalive(): void {
    if (this.keepalive) clearInterval(this.keepalive)
    this.keepalive = null
  }

  private retry(): void {
    if (this.stopped || this.cutForQuota) return
    const delay = backoffDelay(this.attempt++, this.deps.random)
    this.timer = setTimeout(() => this.dial(), delay)
  }

  stop(): void {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.stopKeepalive()
    this.socket?.close()
    this.socket = null
    this.pending = null
    this.session = null
    this.dropDueGreeting()
    this.endGreetCooldown()
    this.failCalls()
    this.setState('offline')
  }

  private setState(next: RelayState): void {
    if (this.state === next) return
    this.state = next
    this.deps.onStateChange(next)
  }
}
