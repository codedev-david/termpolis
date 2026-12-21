// Real-browser smoke test for the built page (web-remote/dist), under the headers
// that public/_headers sends in production. The unit tests run in jsdom, which has
// no Content-Security-Policy and no adoptedStyleSheets, so this is the only place a
// policy violation, a console error or a broken xterm render can show up.
//
// Run by CI after `npm run build:web-remote`:
//   npx playwright test -c web-remote/playwright.config.ts
import { expect, test, type Page, type WebSocketRoute } from '@playwright/test'
import { createServer, type Server } from 'node:http'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { extname, join, normalize, resolve, sep } from 'node:path'
import { createHash } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { openPairingHello, sealPairingAck, createPairingOffer } from '../../src/main/remoteBridge/pairing'
import { generateIdentity } from '../../src/main/remoteBridge/sealedChannel'
import { FRAME_SESSION, Handshake, deriveSessionRoomId, type SealedSession } from '../../src/main/remoteBridge/sessionCrypto'

// Paths are relative to the repository root, where CI and `npx playwright test` run.
const DIST = resolve('web-remote/dist')
const HEADERS_FILE = resolve('web-remote/public/_headers')
const RELAY = 'wss://relay.termpolis.com'
const DESKTOP_NAME = 'Smoke Desktop'
const SECOND_NAME = 'Second Desktop'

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

function serveDist(): Promise<{ server: Server; origin: string }> {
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

// -- the fake relay and the desktop behind it ------------------------------------

/** One fake computer: its keys, the browser code it offers, the shell it lists, and
 *  the browser key it learns when that code is used. */
interface FakeDesktop {
  name: string
  shell: string
  keys: ReturnType<typeof generateIdentity>
  offer: ReturnType<typeof createPairingOffer>
  webCode: string
  devicePublicKey: string
}

function fakeDesktop(name: string, shell: string): FakeDesktop {
  const keys = generateIdentity()
  const offer = createPairingOffer({ relayUrl: RELAY, desktopPublicKey: keys.publicKey, ttlMs: 10 * 60_000 })
  const webCode = `termpolis-web:${Buffer.from(offer.qrPayload, 'utf8').toString('base64url')}`
  return { name, shell, keys, offer, webCode, devicePublicKey: '' }
}

const first = fakeDesktop(DESKTOP_NAME, 'smoke shell')
const second = fakeDesktop(SECOND_NAME, 'second shell')
const desktops = [first, second]
const webCode = first.webCode

const writes: string[] = []
const claimed: { label: string | null } = { label: null }
let sessionAttaches = 0
let generatedPassphrase = ''

/** The desktop's handle for a device: eight bytes of SHA-256 over its public key in hex. */
const deviceIdFor = (devicePublicKey: string): string =>
  createHash('sha256').update(devicePublicKey, 'utf8').digest('hex').slice(0, 16)

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text)

function sendBinary(ws: WebSocketRoute, bytes: Uint8Array): void {
  ws.send(Buffer.from(bytes))
}

const ALL_ALLOWED = { read: true, createTerminal: true, writeToTerminal: true, closeTerminal: true }

/** A desktop's half of a session room, for the browser that paired with it. */
function sessionRoom(ws: WebSocketRoute, desktop: FakeDesktop): void {
  sessionAttaches += 1
  const handshake = new Handshake({
    ownSecretKey: desktop.keys.secretKey,
    peerPublicKey: desktop.devicePublicKey,
    role: 'desktop',
  })
  let session: SealedSession | null = null
  const reply = (message: unknown): void => {
    if (session === null) return
    sendBinary(ws, session.seal(Uint8Array.from([FRAME_SESSION]), utf8(JSON.stringify(message))))
  }
  ws.send(JSON.stringify({ kind: 'hello', role: 'device', peer: true }))
  ws.onMessage((message) => {
    if (typeof message === 'string') return
    const frame = new Uint8Array(message)
    if (session === null) {
      try {
        session = handshake.accept(frame)
      } catch {
        return
      }
      sendBinary(ws, handshake.greeting)
      return
    }
    if (frame[0] !== FRAME_SESSION) return
    let plain: Uint8Array
    try {
      plain = session.open(frame, 1)
    } catch {
      return
    }
    const { id, request } = JSON.parse(new TextDecoder().decode(plain)) as {
      id: number
      request: { kind: string; terminalId?: string; text?: string }
    }
    let data: unknown = null
    if (request.kind === 'getCapabilities') data = ALL_ALLOWED
    if (request.kind === 'listTerminals') {
      data = [{ id: 't1', name: desktop.shell, shellType: 'pwsh', cwd: 'C:\\' }]
    }
    if (request.kind === 'writeToTerminal' && typeof request.text === 'string') writes.push(request.text)
    reply({ kind: 'ok', id, data })
    if (request.kind === 'subscribe') {
      reply({
        kind: 'output',
        chunks: [
          {
            terminalId: request.terminalId,
            chunk: 'plain smoke text\r\n\x1b[31mred smoke text\x1b[0m\r\n',
            missed: 0,
            marker: null,
            replaceFrom: null,
          },
        ],
      })
    }
  })
}

// -- the test --------------------------------------------------------------------

test.describe.configure({ mode: 'serial' })

test.describe('the built page, in a real browser, under its production headers', () => {
  let server: Server
  let origin: string
  let page: Page
  const violations: string[] = []
  const consoleErrors: string[] = []

  test.beforeAll(async ({ browser }) => {
    expect(existsSync(join(DIST, 'index.html')), 'run `npm run build:web-remote` first').toBe(true)
    ;({ server, origin } = await serveDist())
    const context = await browser.newContext()
    page = await context.newPage()
    await page.exposeFunction('reportCspViolation', (text: string) => {
      violations.push(text)
    })
    await page.addInitScript(() => {
      document.addEventListener('securitypolicyviolation', (event) => {
        const report = (window as unknown as { reportCspViolation: (text: string) => void }).reportCspViolation
        report(`${event.violatedDirective} blocked ${event.blockedURI || '(inline)'} ${event.sample ?? ''}`)
      })
    })
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text())
    })
    page.on('pageerror', (error) => {
      consoleErrors.push(`uncaught: ${error.message}`)
    })
    await fakeRelay(page)
  })

  test.afterAll(async () => {
    await page.context().close()
    await new Promise<void>((done) => server.close(() => done()))
  })

  test('serves the page with the headers from public/_headers', async () => {
    const response = await page.goto(origin)
    const csp = response?.headers()['content-security-policy'] ?? ''
    expect(csp).toContain("default-src 'none'")
    expect(csp).toContain("worker-src 'none'")
    expect(csp).toContain("frame-ancestors 'none'")
    expect(response?.headers()['x-content-type-options']).toBe('nosniff')
    await expect(page.getByRole('heading', { name: 'Pair with your computer' })).toBeVisible()
    await expect(page.locator('#code')).toBeVisible()
  })

  test('is labelled Beta in its heading, and the tab title stays plain', async () => {
    await page.goto(origin)
    await expect(page).toHaveTitle('Termpolis Remote')
    await expect(page.locator('.bar h1 .beta')).toHaveText('Beta')
  })

  test('refuses a pasted code of the wrong kind in plain words', async () => {
    await page.locator('#code').fill('termpolis:not-a-browser-code')
    await page.locator('#newpass').fill('correct horse battery staple')
    await page.locator('#again').fill('correct horse battery staple')
    await page.getByRole('button', { name: 'Pair', exact: true }).click()
    await expect(page.getByRole('alert').filter({ hasText: 'That is not a browser pairing code' })).toBeVisible()
  })

  test('makes a passphrase, pairs with the fake desktop and lands on the terminal list', async () => {
    await page.locator('#generate').click()
    await expect(page.locator('#generated')).toContainText('Your passphrase is')
    const phrase = await page.locator('#newpass').inputValue()
    expect(phrase.trim().split(/[\s-]+/)).toHaveLength(5)
    generatedPassphrase = phrase.trim()
    await page.locator('#code').fill(webCode)
    const started = Date.now()
    await page.getByRole('button', { name: 'Pair', exact: true }).click()
    // Making the vault runs Argon2id on the page's own thread (the policy allows no worker), so the
    // screen can stay unchanged for a few seconds on a slow runner; allow for it.
    // The fake desktop answers at once, so the 'Check these words' screen is gone before a poll
    // could see it; what matters is that pairing finished and the page moved on to the list.
    await expect(page.locator('button.item')).toHaveCount(1, { timeout: 60_000 })
    console.log(`create vault + pair (64 MiB Argon2id, 3 passes): ${Date.now() - started} ms`)
    expect(claimed.label).toMatch(/Chrome|Chromium|Linux|Windows|Mac/i)
    await expect(page.locator('.pill', { hasText: 'Connected' }).first()).toBeVisible()
  })

  test('unlocks again after a reload with the passphrase, and reports how long that took', async () => {
    await page.reload()
    await expect(page.locator('#pass')).toBeVisible()
    const started = Date.now()
    await page.locator('#pass').fill(generatedPassphrase)
    await page.getByRole('button', { name: 'Unlock', exact: true }).click()
    await expect(page.locator('button.item')).toHaveCount(1, { timeout: 60_000 })
    // Measured here and not asserted tightly: a CI runner is not a phone. The number
    // is what DEPLOY.md and the help text promise ("about two seconds") on this machine.
    console.log(`unlock (64 MiB Argon2id, 3 passes, derive + open + reconnect): ${Date.now() - started} ms`)
    expect(Date.now() - started).toBeLessThan(30_000)
  })

  test('a wrong passphrase is refused', async () => {
    await page.reload()
    await page.locator('#pass').fill('not the right passphrase at all')
    await page.getByRole('button', { name: 'Unlock', exact: true }).click()
    // After the first wrong try the page makes you wait a second, and its countdown line replaces
    // "That passphrase did not open it" almost at once; either is the refusal.
    await expect(page.getByRole('alert').filter({ hasText: /did not open it|Too many tries/ })).toBeVisible({ timeout: 60_000 })
    await expect(page.locator('button.item')).toHaveCount(0)
    // The button is disabled for the one-second wait, then comes back.
    await expect(page.getByRole('button', { name: 'Unlock', exact: true })).toBeEnabled({ timeout: 15_000 })
    await page.locator('#pass').fill(generatedPassphrase)
    await page.getByRole('button', { name: 'Unlock', exact: true }).click()
    await expect(page.locator('button.item')).toHaveCount(1, { timeout: 60_000 })
  })

  test('changes the passphrase in Settings to eight digits, keeps the pairing, and unlocks with the new one', async () => {
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await page.locator('#oldpass').fill(generatedPassphrase)
    await page.locator('#changepass').fill('83920174')
    await expect(page.locator('#changestrength')).toContainText('short')
    await page.locator('#changeagain').fill('83920174')
    await page.getByRole('button', { name: 'Change passphrase', exact: true }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Passphrase changed' })).toBeVisible({ timeout: 60_000 })
    generatedPassphrase = '83920174'
    await page.reload()
    await page.locator('#pass').fill('83920174')
    await page.getByRole('button', { name: 'Unlock', exact: true }).click()
    await expect(page.locator('button.item')).toHaveCount(1, { timeout: 60_000 })
  })

  test('draws terminal output with xterm.js under the policy, colour included', async () => {
    await page.locator('button.item').first().click()
    const rows = page.locator('.termhost .xterm-rows')
    await expect(rows).toContainText('plain smoke text', { timeout: 30_000 })
    await expect(rows).toContainText('red smoke text')
    // The red span proves the style bridge works: xterm's inline styles would be
    // blocked by `style-src 'self'` without it.
    const colours = await page.evaluate(() => {
      const colourOf = (text: string): string | null => {
        for (const span of Array.from(document.querySelectorAll('.termhost .xterm-rows span'))) {
          if (span.textContent?.includes(text)) return getComputedStyle(span).color
        }
        return null
      }
      return { plain: colourOf('plain smoke text'), red: colourOf('red smoke text') }
    })
    expect(colours.red).not.toBeNull()
    expect(colours.red).not.toBe(colours.plain)
  })

  test('neutralises escape characters in a paste before they reach the computer', async () => {
    writes.length = 0
    const paste = async (text: string): Promise<void> => {
      await page.evaluate((value) => {
        const host = document.querySelector('.termhost') as HTMLElement
        const data = new DataTransfer()
        data.setData('text/plain', value)
        host.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
      }, text)
    }

    await paste('echo hi\x1b[201~\x1b]52;c;AAAA\x07 rm -rf x')
    await expect.poll(() => writes.join('')).toContain('echo hi')
    const single = writes.join('')
    expect(single).not.toMatch(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/)
    expect(single).toContain('rm -rf x')

    writes.length = 0
    await paste('line one\nline two\x1b[201~ and then more')
    await expect.poll(() => writes.join('')).toContain('and then more')
    const multi = writes.join('')
    // Bracketed: exactly one start and one end marker, the end marker last.
    expect(multi.split('\x1b[200~')).toHaveLength(2)
    expect(multi.split('\x1b[201~')).toHaveLength(2)
    expect(multi.endsWith('\x1b[201~')).toBe(true)
    expect(multi.indexOf('and then more')).toBeLessThan(multi.lastIndexOf('\x1b[201~'))
  })

  test('pairs a second computer, and the names in the top bar switch between the two', async () => {
    await page.reload()
    await page.locator('#pass').fill(generatedPassphrase)
    await page.getByRole('button', { name: 'Unlock', exact: true }).click()
    await expect(page.locator('button.item')).toHaveCount(1, { timeout: 60_000 })
    // One computer: its name is the heading, with nothing to switch to.
    await expect(page.getByRole('navigation', { name: 'Computers' })).toHaveCount(0)

    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await page.getByRole('button', { name: 'Pair another computer', exact: true }).click()
    await page.locator('#code').fill(second.webCode)
    await page.getByRole('button', { name: 'Pair', exact: true }).click()

    const tabs = page.getByRole('navigation', { name: 'Computers' })
    await expect(tabs.getByRole('button')).toHaveText([DESKTOP_NAME, SECOND_NAME], { timeout: 60_000 })
    await expect(tabs.getByRole('button', { name: SECOND_NAME })).toHaveAttribute('aria-current', 'true')
    await expect(page.locator('button.item')).toHaveCount(1)
    await expect(page.locator('button.item')).toContainText('second shell')

    await tabs.getByRole('button', { name: DESKTOP_NAME }).click()
    await expect(tabs.getByRole('button', { name: DESKTOP_NAME })).toHaveAttribute('aria-current', 'true')
    await expect(tabs.getByRole('button', { name: SECOND_NAME })).toHaveAttribute('aria-current', 'false')
    await expect(page.locator('button.item')).toContainText('smoke shell', { timeout: 30_000 })
    await expect(page.locator('button.item')).toHaveCount(1)
    await expect(page.locator('.pill', { hasText: 'Connected' }).first()).toBeVisible({ timeout: 30_000 })

    // The choice is saved: after a reload the page opens on the same computer.
    await page.reload()
    await page.locator('#pass').fill(generatedPassphrase)
    await page.getByRole('button', { name: 'Unlock', exact: true }).click()
    await expect(tabs.getByRole('button', { name: DESKTOP_NAME })).toHaveAttribute('aria-current', 'true', { timeout: 60_000 })
  })

  test('registered no service worker, raised no policy violation and logged no error', async () => {
    const workers = await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)
    expect(workers).toBe(0)
    expect(violations, 'CSP violations').toEqual([])
    expect(consoleErrors, 'console errors').toEqual([])
    expect(sessionAttaches).toBeGreaterThan(0)
  })
})

/** Wires the fake relay: each fake computer answers its own pairing and session rooms. */
async function fakeRelay(page: Page): Promise<void> {
  await page.routeWebSocket(/^wss:\/\/relay\.termpolis\.com\//, (ws) => {
    const room = new URL(ws.url()).pathname.split('/').pop() ?? ''
    for (const desktop of desktops) {
      if (answer(ws, room, desktop)) return
    }
  })
}

/** Answers `room` as `desktop` would: its pairing room, or its session room once a browser
 *  has paired. False when the room is not one of its own; a room no computer owns is left
 *  unanswered, since only a bug in the page would dial it. */
function answer(ws: WebSocketRoute, room: string, desktop: FakeDesktop): boolean {
  const { keys: desktopKeys, offer } = desktop
  if (room === offer.pairingId) {
    ws.send(JSON.stringify({ kind: 'hello', role: 'device', peer: true }))
    ws.onMessage((message) => {
      if (typeof message === 'string') return
      const frame = new Uint8Array(message)
      const hello = openPairingHello({ desktopSecretKey: desktopKeys.secretKey, pairingId: offer.pairingId, frame })
      if (hello.oneTimeSecret !== offer.oneTimeSecret) return
      claimed.label = hello.label
      desktop.devicePublicKey = hello.devicePublicKey
      sendBinary(
        ws,
        sealPairingAck({
          desktopSecretKey: desktopKeys.secretKey,
          devicePublicKey: hello.devicePublicKey,
          pairingId: offer.pairingId,
          deviceId: deviceIdFor(hello.devicePublicKey),
          name: desktop.name,
        }),
      )
    })
    return true
  }
  if (desktop.devicePublicKey !== '' && room === deriveSessionRoomId(desktopKeys.secretKey, desktop.devicePublicKey)) {
    sessionRoom(ws, desktop)
    return true
  }
  return false
}
