// The built page against a relay and a computer that misbehave: connections that hang, drop, die
// quietly or are taken over, and what the list and an open terminal do meanwhile. Each test has its
// own browser context and its own relay. Long waits are jumped with Playwright's clock, not sat out.
import { expect, test, type Page, type WebSocketRoute } from '@playwright/test'
import type { Server } from 'node:http'
import {
  ALL_ALLOWED,
  fakeDesktop,
  fakeRelay,
  isSessionRoom,
  pairingRoom,
  serveDist,
  sessionRoom,
  type FakeRequest,
  type SessionRoom,
} from './harness'

const PASS = '83920174'
const PROMPT = '❯ If you create an ADO ticket with the a…'

/** What the relay does with one dial of the session room. */
type Dial =
  | 'works'
  | 'never-opens'
  | 'no-hello'
  /** Closed before it opens: a full seat (409), or a relay that is down. */
  | 'refused'
  | 'opens-then-closes'
  /** The computer is in the room and never answers the greeting. */
  | 'computer-mute'

interface Terminal {
  id: string
  name: string
  shellType: string
  cwd: string
}

const terminal = (id: string, name: string): Terminal => ({ id, name, shellType: 'pwsh', cwd: `C:\\${name}` })

class World {
  readonly desktop = fakeDesktop('Test Desktop', 'unused')
  /** What the next dials do, in order; once empty, `then`. */
  plan: Dial[] = []
  then: Dial = 'works'
  dials = 0
  /** False while the computer is not in the room. */
  computerHere = true
  /** The connection is dead and neither end has been told. */
  dead = false
  terminals = [terminal('t1', 'alpha'), terminal('t2', 'beta')]
  allowed: Record<string, boolean> = { ...ALL_ALLOWED }
  /** Request kinds the computer refuses, with what it says. */
  refuse: Record<string, string> = {}
  readonly requests: FakeRequest[] = []
  private ws: WebSocketRoute | null = null
  private room: SessionRoom | null = null

  constructor(readonly page: Page) {}

  async take(ws: WebSocketRoute, room: string): Promise<void> {
    if (pairingRoom(ws, room, this.desktop) || !isSessionRoom(room, this.desktop)) return
    this.dials += 1
    this.dead = false
    const dial = this.plan.shift() ?? this.then
    // The page's socket opens when this returns, or on the first thing sent.
    if (dial === 'never-opens') return new Promise(() => undefined)
    if (dial === 'refused') return ws.close({ code: 1006 }).catch(() => ws.close())
    if (dial === 'no-hello') return
    if (dial === 'opens-then-closes') {
      setTimeout(() => void ws.close(), 5)
      return
    }
    this.ws = ws
    if (dial === 'computer-mute') return this.control({ kind: 'hello', role: 'device', peer: true })
    this.room = sessionRoom(ws, this.desktop, (request) => this.answer(request), {
      deaf: () => this.dead || !this.computerHere,
      answered: ({ kind, terminalId }) => {
        if (kind === 'subscribe' && terminalId !== undefined) this.print(terminalId, `opened ${terminalId}\r\n`)
      },
    })
    this.control({ kind: 'hello', role: 'device', peer: this.computerHere })
  }

  private answer(request: FakeRequest): unknown {
    this.requests.push(request)
    const refusal = this.refuse[request.kind]
    if (refusal !== undefined) throw new Error(refusal)
    if (request.kind === 'getCapabilities') return this.allowed
    if (request.kind === 'listTerminals') return this.terminals
    if (request.kind === 'closeTerminal') this.terminals = this.terminals.filter((t) => t.id !== request.terminalId)
    return null
  }

  control(frame: unknown): void {
    if (!this.dead) this.ws?.send(JSON.stringify(frame))
  }
  print(terminalId: string, chunk: string): void {
    this.room?.push({ kind: 'output', chunks: [{ terminalId, chunk, missed: 0, marker: null, replaceFrom: null }] })
  }
  status(terminalId: string, summary: string, status = 'working'): void {
    this.room?.push({ kind: 'status', terminalId, status, summary })
  }
  allow(change: Record<string, boolean>): void {
    this.allowed = { ...this.allowed, ...change }
    this.room?.push({ kind: 'capabilities', capabilities: this.allowed })
  }
  /** The computer comes back to the room as a new connection. */
  computerJoins(): void {
    this.computerHere = true
    this.room?.renew()
    this.control({ kind: 'peer-joined', role: 'desktop' })
  }
  computerLeaves(): void {
    this.computerHere = false
    this.control({ kind: 'peer-gone', role: 'desktop' })
  }
  async drop(): Promise<void> {
    await this.ws?.close()
  }
  count(kind: string): number {
    return this.requests.filter((r) => r.kind === kind).length
  }

  /** Lets `seconds` pass on the page, a few at a time so the relay's answers land in between. */
  async wait(seconds: number, step = 5): Promise<void> {
    for (let left = seconds; left > 0; left -= step) {
      await this.page.clock.fastForward(Math.min(step, left) * 1000)
      await this.page.waitForTimeout(20)
    }
  }
  /** Opens the page and pairs it. */
  async pair(): Promise<void> {
    await this.page.locator('#code').fill(this.desktop.webCode)
    await this.page.locator('#newpass').fill(PASS)
    await this.page.locator('#again').fill(PASS)
    await this.page.getByRole('button', { name: 'Pair', exact: true }).click()
    await expect(this.page.locator('.pill').first()).toBeVisible({ timeout: 60_000 })
  }
  async connected(): Promise<void> {
    await expect(this.page.locator('.bar .pill')).toHaveText('Connected')
    await expect(this.page.locator('button.item')).toHaveCount(this.terminals.length)
  }
  item(name: string) {
    return this.page.locator('button.item', { hasText: name })
  }
}

let server: Server
let origin: string
test.beforeAll(async () => {
  ;({ server, origin } = await serveDist())
})
test.afterAll(async () => {
  await new Promise<void>((done) => server.close(() => done()))
})

let world: World
let page: Page
const faults: string[] = []
test.beforeEach(async ({ page: fresh }) => {
  page = fresh
  world = new World(page)
  faults.length = 0
  page.on('pageerror', (error) => faults.push(error.message))
  await page.clock.install()
  await fakeRelay(page, (ws, room) => world.take(ws, room))
  await page.goto(origin)
})
test.afterEach(() => {
  expect(faults, 'uncaught errors on the page').toEqual([])
})

test.describe('getting connected', () => {
  for (const dial of ['never-opens', 'no-hello', 'computer-mute', 'refused', 'opens-then-closes'] as const) {
    test(`tries again by itself after a connection that is ${dial}`, async () => {
      world.plan = [dial]
      await world.pair()
      await expect.poll(() => world.dials).toBe(1)
      await world.wait(45)
      await world.connected()
      await expect(page.locator('.page .error', { hasText: /./ })).toHaveCount(0)
    })
  }

  for (const dial of ['opens-then-closes', 'refused'] as const) {
    test(`waits longer each time while every connection is ${dial}`, async () => {
      world.then = dial
      await world.pair()
      await world.wait(60, 1)
      expect(world.dials).toBeGreaterThan(2)
      expect(world.dials).toBeLessThan(10)
    })
  }

  test('says which end is not answering once it has tried a few times', async () => {
    world.then = 'never-opens'
    await world.pair()
    await expect(page.getByText('This can take a few seconds')).toBeVisible()
    await world.wait(75)
    await expect(page.getByText('Still trying to reach the relay')).toBeVisible()
    world.then = 'computer-mute'
    // The dial under way ends, then the pause, then this dial's 20 s; on a slow machine each runs a step over.
    await world.wait(70)
    await expect(page.getByText('The relay answers, but your computer does not')).toBeVisible()
    world.then = 'works'
    await page.getByRole('button', { name: 'Refresh' }).click()
    await world.wait(45)
    await world.connected()
    await expect(page.locator('.page')).toHaveText(/^alpha/)
  })

  test('says the computer is away, waits without dialling again and again, and connects when it is back', async () => {
    world.computerHere = false
    await world.pair()
    await expect(page.getByText('Your computer is not connected right now')).toBeVisible()
    await expect(page.getByText('Reaching your computer')).toHaveCount(0)
    await expect(page.locator('.bar .pill')).toHaveText('Computer away')
    await world.wait(60)
    expect(world.dials).toBe(1)
    world.computerJoins()
    await world.connected()
    await expect(page.getByText('Your computer is not connected right now')).toHaveCount(0)
  })

  test('takes its seat again now and then while the computer is away, in case the seat died', async () => {
    world.computerHere = false
    await world.pair()
    await expect(page.locator('.bar .pill')).toHaveText('Computer away')
    world.dead = true
    world.computerHere = true
    await world.wait(150, 10)
    await world.connected()
  })

  test('dials at once when the browser is back online, not after the rest of a long wait', async () => {
    world.then = 'refused'
    await world.pair()
    await world.wait(60, 1)
    world.then = 'works'
    await page.context().setOffline(true)
    await page.context().setOffline(false)
    await world.connected()
  })

  test('dials at once when the tab is looked at again', async () => {
    world.then = 'refused'
    await world.pair()
    await world.wait(60, 1)
    world.then = 'works'
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await world.connected()
  })
})

test.describe('staying connected', () => {
  test.beforeEach(async () => {
    await world.pair()
    await world.connected()
  })

  test('comes back from a dropped connection, and leaves no error behind', async () => {
    await world.drop()
    await expect(page.locator('.bar .pill')).toHaveText('Connecting')
    await page.getByRole('button', { name: 'Refresh' }).click()
    await world.wait(5, 1)
    await world.connected()
    await expect(page.locator('.page .error', { hasText: /./ })).toHaveCount(0)
  })

  test('notices a connection that died quietly, and makes a new one', async () => {
    world.dead = true
    await world.wait(60)
    await expect.poll(() => world.dials).toBe(2)
    await world.connected()
  })

  test('checks a connection that may have died in its sleep as soon as the tab is looked at', async () => {
    world.dead = true
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await world.wait(12, 3)
    await expect.poll(() => world.dials).toBe(2)
    await world.connected()
  })

  test('keeps a healthy connection for ten minutes, whatever the tab does', async () => {
    for (let i = 0; i < 5; i += 1) {
      await world.wait(120, 15)
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    }
    await world.connected()
    expect(world.dials).toBe(1)
  })

  test('follows a computer that leaves and comes back on the same connection', async () => {
    world.computerLeaves()
    await expect(page.locator('.bar .pill')).toHaveText('Computer away')
    world.computerJoins()
    await world.connected()
    expect(world.dials).toBe(1)
  })

  test('follows a computer that comes back before the relay said it had left', async () => {
    world.terminals = [terminal('t9', 'after')]
    world.computerJoins()
    await expect(world.item('after')).toBeVisible()
    await world.connected()
  })

  test('stops, and says why, when the page is opened somewhere else in this browser', async () => {
    world.control({ kind: 'replaced' })
    await world.drop()
    await expect(page.locator('.page .error').filter({ hasText: 'another tab' })).toBeVisible()
    await expect(page.locator('.bar .pill')).toHaveText('Paused')
    await world.wait(120)
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await page.getByRole('button', { name: 'Refresh' }).click()
    await expect(page.locator('.page .error').filter({ hasText: 'another tab' })).toBeVisible()
    expect(world.dials).toBe(1)
  })

  test('stops, and says why, when the relay will not carry a message', async () => {
    world.control({ kind: 'quota-exceeded', limit: 'frame-size' })
    await world.drop()
    await expect(page.locator('.bar .pill')).toHaveText('Paused')
    await page.getByRole('button', { name: 'Refresh' }).click()
    await expect(page.locator('.page .error').filter({ hasText: 'too large' })).toBeVisible()
    await world.wait(120)
    expect(world.dials).toBe(1)
  })

  test('locking while it reconnects stops the dialling, and unlocking connects', async () => {
    world.then = 'refused'
    await world.drop()
    await world.wait(3, 1)
    await page.getByRole('button', { name: 'Lock now' }).click()
    await expect(page.locator('#pass')).toBeVisible()
    const dials = world.dials
    await world.wait(120)
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    expect(world.dials).toBe(dials)
    world.then = 'works'
    await page.locator('#pass').fill(PASS)
    await page.getByRole('button', { name: 'Unlock', exact: true }).click()
    await expect(page.locator('button.item')).toHaveCount(2, { timeout: 60_000 })
    await world.connected()
  })
})

test.describe('the list of terminals', () => {
  test.beforeEach(async () => {
    await world.pair()
    await world.connected()
  })

  test('puts each status under its own terminal, and nothing above the list', async () => {
    world.status('t2', 'Waiting at prompt', 'idle')
    await expect(world.item('beta').locator('.sub')).toHaveText('Waiting at prompt')
    await expect(world.item('alpha').locator('.sub')).toHaveText('C:\\alpha')
    world.status('t1', PROMPT)
    await expect(world.item('alpha').locator('.sub')).toHaveText(PROMPT)
    await expect(page.locator('.page')).toHaveText(new RegExp('^alpha'))
  })

  test('a long status stays inside a narrow window', async () => {
    await page.setViewportSize({ width: 360, height: 640 })
    world.status('t1', 'x'.repeat(120), 'waiting_for_input')
    await expect(world.item('alpha').locator('.sub')).toContainText('xxx')
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
  })

  test('an error goes away once the list loads again', async () => {
    world.refuse.listTerminals = 'The computer is busy.'
    await page.getByRole('button', { name: 'Refresh' }).click()
    await expect(page.locator('.page .error').filter({ hasText: 'busy' })).toBeVisible()
    world.refuse = {}
    await page.getByRole('button', { name: 'Refresh' }).click()
    await expect(page.locator('.page .error').filter({ hasText: 'busy' })).toHaveCount(0)
  })

  test('follows terminals opened and closed on the computer without a press of Refresh', async () => {
    world.terminals = [terminal('t2', 'beta'), terminal('t3', 'gamma')]
    await world.wait(35)
    await expect(world.item('gamma')).toBeVisible()
    await expect(world.item('alpha')).toHaveCount(0)
  })

  test('an old status does not come back with a new terminal of the same id', async () => {
    world.status('t1', 'old news')
    await expect(world.item('alpha').locator('.sub')).toHaveText('old news')
    world.terminals = [terminal('t2', 'beta')]
    await page.getByRole('button', { name: 'Refresh' }).click()
    await expect(world.item('alpha')).toHaveCount(0)
    world.terminals = [terminal('t1', 'alpha'), terminal('t2', 'beta')]
    await page.getByRole('button', { name: 'Refresh' }).click()
    await expect(world.item('alpha').locator('.sub')).toHaveText('C:\\alpha')
  })

  test('a press is not lost when a status arrives in the middle of it', async () => {
    await world.item('alpha').hover()
    await page.mouse.down()
    world.status('t1', 'thinking')
    world.status('t2', 'thinking too')
    await expect(world.item('beta').locator('.sub')).toHaveText('thinking too')
    await page.mouse.up()
    await expect(page.locator('.termhost')).toBeVisible()
    await expect(page.locator('.bar h1')).toHaveText('alpha')
  })

  test('keyboard focus stays where it is while statuses arrive', async () => {
    await world.item('beta').focus()
    world.status('t1', 'thinking')
    world.status('t2', 'thinking too')
    await expect(world.item('beta').locator('.sub')).toHaveText('thinking too')
    await expect(world.item('beta')).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page.locator('.bar h1')).toHaveText('beta')
  })

  test('follows what the computer allows, as it changes', async () => {
    world.allow({ read: false })
    await expect(page.getByText('has not let browsers see its terminals')).toBeVisible()
    world.allow({ read: true })
    await world.connected()
    await expect(page.getByText('has not let browsers see its terminals')).toHaveCount(0)
  })

  test('shows sixty terminals and their statuses, and opens the last one', async () => {
    world.terminals = Array.from({ length: 60 }, (_, i) => terminal(`n${i}`, `shell-${i}-`))
    await page.getByRole('button', { name: 'Refresh' }).click()
    await expect(page.locator('button.item')).toHaveCount(60)
    for (let round = 0; round < 5; round += 1) for (const t of world.terminals) world.status(t.id, `${t.name} round ${round}`)
    await expect(world.item('shell-59-').locator('.sub')).toHaveText('shell-59- round 4')
    await world.item('shell-59-').click()
    await expect(page.locator('.termhost .xterm-rows')).toContainText('opened n59')
  })
})

test.describe('one terminal', () => {
  const rows = () => page.locator('.termhost .xterm-rows')
  test.beforeEach(async () => {
    await world.pair()
    await world.connected()
    await world.item('alpha').click()
    await expect(rows()).toContainText('opened t1')
  })

  test('goes on after the connection drops, and does not send what was typed meanwhile', async () => {
    await world.drop()
    await expect(page.locator('.bar .pill')).toHaveText('Reconnecting')
    await page.locator('.termhost textarea').focus()
    await page.keyboard.type('rm lost')
    await expect(page.locator('.hint')).toContainText('Not connected')
    await world.wait(5, 1)
    await expect(page.locator('.bar .pill')).toHaveText('Connected')
    await expect(page.locator('.hint')).toContainText('Typing here goes to your computer')
    await expect.poll(() => world.count('subscribe')).toBe(2)
    world.print('t1', 'after the drop\r\n')
    await expect(rows()).toContainText('after the drop')
    await page.keyboard.type('ls')
    await expect.poll(() => world.requests.filter((r) => r.kind === 'writeToTerminal').map((r) => r.text).join('')).toBe('ls')
  })

  test('typing into a connection that died quietly brings a new one', async () => {
    world.dead = true
    await page.locator('.termhost textarea').focus()
    await page.keyboard.type('x')
    await world.wait(45)
    await expect.poll(() => world.dials).toBe(2)
    await expect(page.locator('.bar .pill')).toHaveText('Connected')
  })

  test('an error stays readable while other terminals are busy', async () => {
    world.refuse.writeToTerminal = 'Typing was refused.'
    await page.locator('.termhost textarea').focus()
    await page.keyboard.type('x')
    await expect(page.locator('.hint')).toHaveText('Typing was refused.')
    world.status('t2', 'busy')
    world.print('t1', 'marker\r\n')
    await expect(rows()).toContainText('marker')
    await expect(page.locator('.hint')).toHaveText('Typing was refused.')
    world.refuse = {}
    await page.keyboard.type('y')
    await expect(page.locator('.hint')).toContainText('Typing here goes to your computer')
  })

  test('the close button keeps asking while other terminals are busy, then closes', async () => {
    await page.getByRole('button', { name: 'Close terminal' }).click()
    world.status('t2', 'busy')
    world.print('t1', 'marker\r\n')
    await expect(rows()).toContainText('marker')
    await page.getByRole('button', { name: 'Really close it?' }).click()
    await expect(page.locator('button.item')).toHaveCount(1)
    await expect(world.item('beta')).toBeVisible()
  })

  test('says so when the computer will not close it', async () => {
    world.refuse.closeTerminal = 'Closing was refused.'
    await page.getByRole('button', { name: 'Close terminal' }).click()
    await page.getByRole('button', { name: 'Really close it?' }).click()
    await expect(page.locator('.hint')).toHaveText('Closing was refused.')
  })

  test('says so when the terminal is closed on the computer', async () => {
    world.terminals = [terminal('t2', 'beta')]
    await world.wait(35)
    await expect(page.locator('.hint')).toContainText('closed on your computer')
    await page.getByRole('button', { name: 'Back' }).click()
    await expect(page.locator('button.item')).toHaveCount(1)
  })

  test('draws only its own output, and keeps up with a flood of it', async () => {
    world.print('t2', 'from the other one\r\n')
    for (let i = 0; i < 400; i += 1) world.print('t1', `line ${i} ${'y'.repeat(200)}\r\n`)
    world.print('t1', 'the end\r\n')
    await expect(rows()).toContainText('the end', { timeout: 30_000 })
    await expect(rows()).not.toContainText('from the other one')
  })

  test('stops taking keys when typing is switched off, and takes them again after', async () => {
    world.allow({ writeToTerminal: false })
    await expect(page.locator('.hint')).toContainText('watch only')
    world.allow({ writeToTerminal: true })
    await expect(page.locator('.hint')).toContainText('Typing here goes to your computer')
  })
})
