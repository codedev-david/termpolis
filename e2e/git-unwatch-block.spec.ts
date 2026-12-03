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
 * once the terminal is closed every handle the git registry opened is closed, each at least once. The registry's
 * handles are told apart by call site, not by path: openScopedGitWatch tags each OS handle it opens (GIT_WATCH_TAG,
 * Symbol.for('termpolis.gitWatch')). Other watches of the same repository (the code-graph watch) are untagged; they
 * are not this registry's to close, but their number must not grow from one remount to the next.
 *
 * The terminal sits in the repository's src/ directory, so the sidebar dot (keyed by the terminal's cwd) and the
 * Changes rail (keyed by the repository root) hold different watch keys on every OS: a remount that drops the rail
 * reaches git:unwatch even while the dot still watches (with cwd = root they would share one ref-count).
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
  watchers: Array<{ path: string; closes: number; git: boolean }>
  /** [wall ms, close ms] per close of a repository watch. */
  closes: Array<[number, number]>
  /** [wall ms, close ms summed, closes] per event-loop turn that closed any. */
  turns: Array<[number, number, number]>
  unwatch: number
  /** [ms since record(), 'w' | 'u', cwd] per git:watch / git:unwatch request. */
  ipc: Array<[number, string, string]>
}
type Glob = { __gitUnwatchRec?: Rec; __gitUnwatchHandles?: object[] }

async function record(app: ElectronApplication, tag: string): Promise<void> {
  await app.evaluate(({ ipcMain }, repoTag) => {
    const rec: Rec = { attributed: false, watchers: [], closes: [], turns: [], unwatch: 0, ipc: [] }
    const handles: object[] = []
    ;(globalThis as unknown as Glob).__gitUnwatchRec = rec
    ;(globalThis as unknown as Glob).__gitUnwatchHandles = handles
    const t0 = Date.now()
    ;(globalThis as unknown as { __guT0?: number }).__guT0 = t0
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
          const w = { path: p, closes: 0, git: false }
          owned.set(this, w)
          rec.watchers.push(w)
          handles.push(this)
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
    const cwdOf = (a: unknown[]): string => String((a[1] as { cwd?: unknown } | undefined)?.cwd)
    const unwatch = handlers?.get('git:unwatch')
    if (handlers && unwatch) {
      handlers.set('git:unwatch', (...a: unknown[]) => {
        rec.unwatch++
        rec.ipc.push([Date.now() - t0, 'u', cwdOf(a)])
        return unwatch(...a)
      })
    }
    const watch = handlers?.get('git:watch')
    if (handlers && watch) {
      handlers.set('git:watch', (...a: unknown[]) => {
        rec.ipc.push([Date.now() - t0, 'w', cwdOf(a)])
        return watch(...a)
      })
    }
  }, tag)
}

// The tag is set after fs.watch returns, so it is read here, not when the handle starts.
const take = (app: ElectronApplication): Promise<Rec> =>
  app.evaluate(() => {
    const g = globalThis as unknown as Glob
    const tag = Symbol.for('termpolis.gitWatch')
    g.__gitUnwatchHandles!.forEach((h, i) => { g.__gitUnwatchRec!.watchers[i].git = (h as Record<symbol, unknown>)[tag] === true })
    return JSON.parse(JSON.stringify(g.__gitUnwatchRec)) as Rec
  })

/** Untagged (not the git registry's) handles on the repository still open. */
const otherOpen = (r: Rec): number => r.watchers.filter((w) => !w.git && w.closes === 0).length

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

    // DIAG (not for landing): the terminal at the repository root, as in OPENHANG diag3; DOM adds/removals of the
    // sidebar git dot on main's clock, and marks at each click, so each git:unwatch is attributed by raw arg and time.
    await page.evaluate(() => {
      const w = window as unknown as { __dot?: Array<[number, string]> }
      w.__dot = []
      const has = (n: Node): boolean => n instanceof Element && (n.matches('[data-testid^="git-dot-"]') || !!n.querySelector('[data-testid^="git-dot-"]'))
      new MutationObserver((ms) => { for (const m of ms) { m.removedNodes.forEach((n) => { if (has(n)) w.__dot!.push([Date.now(), '-']) }); m.addedNodes.forEach((n) => { if (has(n)) w.__dot!.push([Date.now(), '+']) }) } })
        .observe(document.body, { childList: true, subtree: true })
    })
    const mark = (l: string): Promise<void> => app!.evaluate((_e, l) => {
      const g = globalThis as unknown as { __gitUnwatchRec: { ipc: Array<[number, string, string]> }; __guT0: number }
      g.__gitUnwatchRec.ipc.push([Date.now() - g.__guT0, 'm', l])
    }, l)
    await mark('create')
    await createTerminal(page, 'Unwatch', project)
    await mark('created')
    // The terminal's repository is watched by the git registry (its sidebar dot asks for it).
    await expect.poll(async () => { const r = await take(app!); return !r.attributed || r.watchers.some((w) => w.git) }, { timeout: 30_000 }).toBe(true)
    // Other watches of the repository (the code-graph watch, opened when it is indexed) settle before the remounts,
    // so a watch still starting is not read as growth. Best effort: with none at all the check compares 0 with 0.
    let settled = -1
    for (let i = 0, prev = -2; i < 20 && settled < 0; i++) {
      const n = otherOpen(await take(app))
      if (n > 0 && n === prev) settled = n
      prev = n
      await page.waitForTimeout(1000)
    }

    let firstOther = -1
    for (let i = 0; i < CYCLES; i++) {
      await mark(`split${i + 1}`)
      await page.locator('button[title="Split View"]').first().click()
      await page.waitForTimeout(TOGGLE_MS)
      await mark(`tab${i + 1}`)
      await page.locator('button[title="Tab View"]').first().click()
      await page.waitForTimeout(TOGGLE_MS)
      if (i === 0) firstOther = otherOpen(await take(app))
    }
    const remounted = await take(app)
    const lastOther = otherOpen(remounted)

    await mark('close')
    const closedAt = Date.now()
    await page.locator('aside button[aria-label="Close Unwatch"]').first().click()
    await page.waitForTimeout(AFTER_CLOSE_MS)
    const r = await take(app)

    const held = r.turns.filter(([, ms]) => ms >= HELD_MS)
    const afterClose = r.closes.filter(([t]) => t >= closedAt).length
    const mine = r.watchers.filter((w) => w.git)
    const open = mine.filter((w) => w.closes === 0)
    const twice = mine.filter((w) => w.closes > 1)
    const key = (c: string): string => c.split(tag).pop()!.replace(/\\/g, '/') || '/'
    const maxTurn = r.turns.reduce((m, [, ms]) => Math.max(m, ms), 0)
    const maxClose = r.closes.reduce((m, [, ms]) => Math.max(m, ms), 0)
    console.log(
      `GITUNWATCH ${process.platform}: attributed=${r.attributed}; git:unwatch calls ${remounted.unwatch} during ${CYCLES} remount cycles, ` +
        `${r.unwatch} in all; watches opened ${r.watchers.length}; closes ${r.closes.length} (${afterClose} after the terminal closed) ` +
        `over ${r.turns.length} turns; max turn ${maxTurn.toFixed(1)} ms, max close ${maxClose.toFixed(1)} ms; ` +
        `turns >= ${HELD_MS} ms: ${held.map(([, ms, n]) => `${ms.toFixed(1)}ms/${n}`).join(' ') || 'none'}; ` +
        `never closed ${open.length}; closed more than once ${twice.length}; registry handles ${mine.length}, others ${r.watchers.length - mine.length} ` +
        `(settled before remounts: ${settled}, open after remount 1: ${firstOther}, after remount ${CYCLES}: ${lastOther}); ` +
        `ipc ${r.ipc.map(([t, op, c]) => `${op}${key(c)}@${t}`).join(' ')}`,
    )
    const t0m = await app.evaluate(() => (globalThis as unknown as { __guT0: number }).__guT0)
    const dots = await page.evaluate(() => (window as unknown as { __dot?: Array<[number, string]> }).__dot ?? [])
    console.log(`GITUNWATCH-DIAG ${process.platform}: tag=${JSON.stringify(tag)} project=${JSON.stringify(project)}`)
    console.log(`GITUNWATCH-DIAG ${process.platform}: raw ${r.ipc.map(([t, op, c]) => `${op}${op === 'm' ? c : JSON.stringify(c)}@${t}`).join(' ')}`)
    console.log(`GITUNWATCH-DIAG ${process.platform}: dot ${dots.map(([t, op]) => `${op}@${t - t0m}`).join(' ') || 'none'}`)

    expect(r.attributed, 'each watch is told by its path and call site (fs.FSWatcher has its start method)').toBe(true)
    expect(remounted.unwatch, 'the remounts unwatched the repository (the measurement is not vacuous)').toBeGreaterThan(0)
    expect(afterClose, 'closing the terminal let its watches go').toBeGreaterThan(0)
    expect(mine.length, "the git registry's handles are told apart (the leak check is not vacuous)").toBeGreaterThan(0)
    expect(lastOther, 'other watches of the repository do not grow from one remount to the next').toBe(firstOther)
    expect(open.map((w) => w.path), 'every handle the git registry opened on the repository was closed').toEqual([])
    expect(held.map(([, ms, n]) => `${ms.toFixed(1)} ms over ${n} closes`), `no event-loop turn spent ${HELD_MS} ms or more closing watches`).toEqual([])
  } finally {
    await quitApp(app)
    removeDirs([project, userDataDir])
  }
})
