/**
 * GITUNWATCH: closing a repository's file watches must not hold the main process's event loop.
 *
 * A terminal pane that remounts (Split View, Tab View) or closes stops watching its repository through
 * `git:unwatch`. That used to close every OS watch handle of the repository inside the handler, one after
 * another; on macOS each close of an FSEvents watch waits for the system's event stream to be rebuilt, and the
 * handler held the main loop for 10-36 ms per remount (OPENHANG diagnosis 3, run 46931386132).
 *
 * The spec times, in the main process, every close of a watch handle on the test repository (patched onto
 * fs.FSWatcher's prototype here, never in the product) and adds the time up per event-loop turn. A turn that
 * spends 10 ms or more closing the repository's watches is a held loop. It also checks the watches are let go:
 * once the terminal is closed every handle opened on the repository is closed, each at least once.
 */
import path from 'path'
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { quitApp, ensureE2eBuild } from './helpers/launch'
import { makeRepo, PROJECT_FILES, launchWorldApp, createTerminal, removeDirs } from './helpers/world'

const CYCLES = 6
const TOGGLE_MS = 900
/** Past the time main keeps a released repository's watches open, and the turns it takes to close them. */
const AFTER_CLOSE_MS = 4000
const HELD_MS = 10

type Rec = {
  /** False when fs.FSWatcher has no start method to learn each watch's path from: every close is counted. */
  attributed: boolean
  watchers: Array<{ path: string; closes: number }>
  /** [wall ms, close ms] per close of a repository watch. */
  closes: Array<[number, number]>
  /** [wall ms, close ms summed, closes] per event-loop turn that closed any. */
  turns: Array<[number, number, number]>
  unwatch: number
}
type Glob = { __gitUnwatchRec?: Rec }

async function record(app: ElectronApplication, tag: string): Promise<void> {
  await app.evaluate(({ ipcMain }, repoTag) => {
    const rec: Rec = { attributed: false, watchers: [], closes: [], turns: [], unwatch: 0 }
    ;(globalThis as unknown as Glob).__gitUnwatchRec = rec
    // node:fs does not export FSWatcher: take its prototype from a watch opened (and closed) for the purpose.
    const fsm = process.getBuiltinModule('node:fs') as typeof import('node:fs')
    const osm = process.getBuiltinModule('node:os') as typeof import('node:os')
    const probe = fsm.watch(osm.tmpdir())
    const proto = Object.getPrototypeOf(probe) as Record<string | symbol, unknown>
    probe.close()
    type Fn = (this: object, ...a: unknown[]) => unknown
    const startKey = Object.getOwnPropertySymbols(proto).find((s) => s.description === 'kFSWatchStart' && typeof proto[s] === 'function')
    const owned = new WeakMap<object, { path: string; closes: number }>()
    if (startKey) {
      rec.attributed = true
      const start = proto[startKey] as Fn
      proto[startKey] = function (this: object, filename: unknown, ...rest: unknown[]) {
        const out = start.call(this, filename, ...rest)
        const p = String(filename)
        if (p.includes(repoTag)) {
          const w = { path: p, closes: 0 }
          owned.set(this, w)
          rec.watchers.push(w)
        }
        return out
      }
    }
    const turn = { ms: 0, n: 0, queued: false }
    const close = proto.close as Fn
    proto.close = function (this: object, ...a: unknown[]) {
      const mine = owned.get(this)
      if (rec.attributed && !mine) return close.apply(this, a)
      const t0 = performance.now()
      try {
        return close.apply(this, a)
      } finally {
        const ms = performance.now() - t0
        if (mine) mine.closes++
        rec.closes.push([Date.now(), ms])
        turn.ms += ms
        turn.n++
        if (!turn.queued) {
          turn.queued = true
          setImmediate(() => {
            rec.turns.push([Date.now(), turn.ms, turn.n])
            turn.ms = 0
            turn.n = 0
            turn.queued = false
          })
        }
      }
    }
    type Handler = (...a: unknown[]) => unknown
    const handlers = (ipcMain as unknown as { _invokeHandlers?: Map<string, Handler> })._invokeHandlers
    const unwatch = handlers?.get('git:unwatch')
    if (handlers && unwatch) {
      handlers.set('git:unwatch', (...a: unknown[]) => {
        rec.unwatch++
        return unwatch(...a)
      })
    }
  }, tag)
}

const take = (app: ElectronApplication): Promise<Rec> =>
  app.evaluate(() => JSON.parse(JSON.stringify((globalThis as unknown as Glob).__gitUnwatchRec)) as Rec)

test('git:unwatch: remounting and closing a terminal never holds the main loop closing watches', async () => {
  test.setTimeout(180_000)
  ensureE2eBuild()
  const project = makeRepo('gitunwatch', PROJECT_FILES)
  const tag = path.basename(project)
  let app: ElectronApplication | null = null
  let userDataDir: string | undefined
  try {
    const launched = await launchWorldApp()
    app = launched.app
    userDataDir = launched.userDataDir
    const page: Page = launched.page
    await record(app, tag)

    await createTerminal(page, 'Unwatch', project)
    // The terminal's repository is watched (its sidebar dot asks for it).
    await expect.poll(async () => { const r = await take(app!); return !r.attributed || r.watchers.length > 0 }, { timeout: 30_000 }).toBe(true)

    for (let i = 0; i < CYCLES; i++) {
      await page.locator('button[title="Split View"]').first().click()
      await page.waitForTimeout(TOGGLE_MS)
      await page.locator('button[title="Tab View"]').first().click()
      await page.waitForTimeout(TOGGLE_MS)
    }
    const remounted = await take(app)

    const closedAt = Date.now()
    await page.locator('aside button[aria-label="Close Unwatch"]').first().click()
    await page.waitForTimeout(AFTER_CLOSE_MS)
    const r = await take(app)

    const held = r.turns.filter(([, ms]) => ms >= HELD_MS)
    const afterClose = r.closes.filter(([t]) => t >= closedAt).length
    const open = r.watchers.filter((w) => w.closes === 0)
    const twice = r.watchers.filter((w) => w.closes > 1)
    const maxTurn = r.turns.reduce((m, [, ms]) => Math.max(m, ms), 0)
    const maxClose = r.closes.reduce((m, [, ms]) => Math.max(m, ms), 0)
    console.log(
      `GITUNWATCH ${process.platform}: attributed=${r.attributed}; git:unwatch calls ${remounted.unwatch} during ${CYCLES} remount cycles, ` +
        `${r.unwatch} in all; watches opened ${r.watchers.length}; closes ${r.closes.length} (${afterClose} after the terminal closed) ` +
        `over ${r.turns.length} turns; max turn ${maxTurn.toFixed(1)} ms, max close ${maxClose.toFixed(1)} ms; ` +
        `turns >= ${HELD_MS} ms: ${held.map(([, ms, n]) => `${ms.toFixed(1)}ms/${n}`).join(' ') || 'none'}; ` +
        `never closed ${open.length}; closed more than once ${twice.length}`,
    )

    expect(remounted.unwatch, 'the remounts unwatched the repository (the measurement is not vacuous)').toBeGreaterThan(0)
    expect(afterClose, 'closing the terminal let its watches go').toBeGreaterThan(0)
    expect(open.map((w) => w.path), 'every watch opened on the repository was closed').toEqual([])
    expect(held.map(([, ms, n]) => `${ms.toFixed(1)} ms over ${n} closes`), `no event-loop turn spent ${HELD_MS} ms or more closing watches`).toEqual([])
  } finally {
    await quitApp(app)
    removeDirs([project, userDataDir])
  }
})
