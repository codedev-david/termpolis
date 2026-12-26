// What the page's Playwright specs share: the built page served under its production headers,
// and a fake computer behind a fake relay that a test can break on demand.
import type { Page, WebSocketRoute } from '@playwright/test'
import { createServer, type Server } from 'node:http'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { extname, join, normalize, resolve, sep } from 'node:path'
import { createHash } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { openPairingHello, sealPairingAck, createPairingOffer } from '../../src/main/remoteBridge/pairing'
import { generateIdentity } from '../../src/main/remoteBridge/sealedChannel'
import { FRAME_SESSION, Handshake, deriveSessionRoomId, type SealedSession } from '../../src/main/remoteBridge/sessionCrypto'

// Paths are relative to the repository root, where CI and `npx playwright test` run.
export const DIST = resolve('web-remote/dist')
const HEADERS_FILE = resolve('web-remote/public/_headers')
const RELAY = 'wss://relay.termpolis.com'

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
}

/** Read the same file Cloudflare reads: unindented lines are URL patterns, indented
 *  lines under them are headers. Only `/*` and `/assets/*` are used. */
function parseHeaders(text: string): Array<{ pattern: string; headers: Array<[string, string]> }> {
  const rules: Array<{ pattern: string; headers: Array<[string, string]> }> = []
  for (const raw of text.split(/\r?\n/)) {
    if (raw.trim() === '' || raw.trim().startsWith('#')) continue
    if (!/^\s/.test(raw)) {
      rules.push({ pattern: raw.trim(), headers: [] })
      continue
    }
    const at = raw.indexOf(':')
    const rule = rules[rules.length - 1]
    if (at > 0 && rule !== undefined) rule.headers.push([raw.slice(0, at).trim(), raw.slice(at + 1).trim()])
  }
  return rules
}

export function serveDist(): Promise<{ server: Server; origin: string }> {
  const rules = parseHeaders(readFileSync(HEADERS_FILE, 'utf8'))
  const matches = (pattern: string, path: string): boolean =>
    pattern.endsWith('*') ? path.startsWith(pattern.slice(0, -1)) : path === pattern
  const server = createServer((req, res) => {
    const path = decodeURIComponent((req.url ?? '/').split('?')[0] ?? '/')
    const file = normalize(join(DIST, path === '/' ? 'index.html' : path))
    const inside = file === DIST || file.startsWith(DIST + sep)
    // Cloudflare never serves the headers file or the assets ignore file.
    const hidden = path === '/_headers' || path === '/.assetsignore'
    if (!inside || hidden || !existsSync(file) || statSync(file).isDirectory()) {
      res.writeHead(404, { 'content-type': 'text/plain' })
      res.end('not found')
      return
    }
    const headers: Record<string, string> = { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }
    for (const rule of rules) {
      if (matches(rule.pattern, path)) for (const [k, v] of rule.headers) headers[k.toLowerCase()] = v
    }
    res.writeHead(200, headers)
    res.end(readFileSync(file))
  })
  return new Promise((done) => {
    server.listen(0, '127.0.0.1', () => {
      done({ server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` })
    })
  })
}

/** One fake computer: its keys, the browser code it offers, the shell it lists, and
 *  the browser key it learns when that code is used. */
export interface FakeDesktop {
  name: string
  shell: string
  keys: ReturnType<typeof generateIdentity>
  offer: ReturnType<typeof createPairingOffer>
  webCode: string
  devicePublicKey: string
}

export function fakeDesktop(name: string, shell: string): FakeDesktop {
  const keys = generateIdentity()
  const offer = createPairingOffer({ relayUrl: RELAY, desktopPublicKey: keys.publicKey, ttlMs: 10 * 60_000 })
  const webCode = `termpolis-web:${Buffer.from(offer.qrPayload, 'utf8').toString('base64url')}`
  return { name, shell, keys, offer, webCode, devicePublicKey: '' }
}

/** The desktop's handle for a device: eight bytes of SHA-256 over its public key in hex. */
const deviceIdFor = (devicePublicKey: string): string =>
  createHash('sha256').update(devicePublicKey, 'utf8').digest('hex').slice(0, 16)

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text)

function sendBinary(ws: WebSocketRoute, bytes: Uint8Array): void {
  ws.send(Buffer.from(bytes))
}

export const ALL_ALLOWED = { read: true, createTerminal: true, writeToTerminal: true, closeTerminal: true }

export interface FakeRequest {
  kind: string
  terminalId?: string
  text?: string
}

export interface SessionRoom {
  /** Sends the page a sealed message, once a session exists. */
  push(message: unknown): void
  /** Forgets the session, as a computer that dropped and came back has. */
  renew(): void
}

/** A desktop's half of a session room, for the browser that paired with it. `answer` gives a
 *  request's data, or throws to refuse it. While `deaf` is true nothing gets through either way. */
export function sessionRoom(
  ws: WebSocketRoute,
  desktop: FakeDesktop,
  answer: (request: FakeRequest) => unknown,
  hooks: { deaf?: () => boolean; answered?: (request: FakeRequest) => void; attached?: () => void } = {},
): SessionRoom {
  let handshake: Handshake
  let session: SealedSession | null = null
  const renew = (): void => {
    session = null
    handshake = new Handshake({ ownSecretKey: desktop.keys.secretKey, peerPublicKey: desktop.devicePublicKey, role: 'desktop' })
  }
  renew()
  const push = (message: unknown): void => {
    if (session === null || hooks.deaf?.() === true) return
    sendBinary(ws, session.seal(Uint8Array.from([FRAME_SESSION]), utf8(JSON.stringify(message))))
  }
  ws.onMessage((message) => {
    if (typeof message === 'string' || hooks.deaf?.() === true) return
    const frame = new Uint8Array(message)
    if (session === null) {
      try {
        session = handshake.accept(frame)
      } catch {
        return
      }
      sendBinary(ws, handshake.greeting)
      hooks.attached?.()
      return
    }
    if (frame[0] !== FRAME_SESSION) return
    let plain: Uint8Array
    try {
      plain = session.open(frame, 1)
    } catch {
      return
    }
    const { id, request } = JSON.parse(new TextDecoder().decode(plain)) as { id: number; request: FakeRequest }
    try {
      push({ kind: 'ok', id, data: answer(request) ?? null })
    } catch (error) {
      push({ kind: 'error', id, message: (error as Error).message })
      return
    }
    hooks.answered?.(request)
  })
  return { push, renew }
}

/** Answers `desktop`'s pairing room; false when `room` is another one. */
export function pairingRoom(ws: WebSocketRoute, room: string, desktop: FakeDesktop, claimed?: (label: string) => void): boolean {
  const { keys, offer } = desktop
  if (room !== offer.pairingId) return false
  ws.send(JSON.stringify({ kind: 'hello', role: 'device', peer: true }))
  ws.onMessage((message) => {
    if (typeof message === 'string') return
    const frame = new Uint8Array(message)
    const hello = openPairingHello({ desktopSecretKey: keys.secretKey, pairingId: offer.pairingId, frame })
    if (hello.oneTimeSecret !== offer.oneTimeSecret) return
    claimed?.(hello.label)
    desktop.devicePublicKey = hello.devicePublicKey
    sendBinary(
      ws,
      sealPairingAck({
        desktopSecretKey: keys.secretKey,
        devicePublicKey: hello.devicePublicKey,
        pairingId: offer.pairingId,
        deviceId: deviceIdFor(hello.devicePublicKey),
        name: desktop.name,
      }),
    )
  })
  return true
}

/** Whether `room` is where `desktop` meets the browser that paired with it. */
export const isSessionRoom = (room: string, desktop: FakeDesktop): boolean =>
  desktop.devicePublicKey !== '' && room === deriveSessionRoomId(desktop.keys.secretKey, desktop.devicePublicKey)

/** Hands every socket the page opens to `take`, with the name of its room. */
export async function fakeRelay(page: Page, take: (ws: WebSocketRoute, room: string) => void | Promise<void>): Promise<void> {
  await page.routeWebSocket(/^wss:\/\/relay\.termpolis\.com\//, (ws) => take(ws, new URL(ws.url()).pathname.split('/').pop() ?? ''))
}
