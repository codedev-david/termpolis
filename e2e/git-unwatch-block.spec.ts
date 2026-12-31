/**
 * GITUNWATCH: closing a repository's file watches must not hold the main process's event loop.
 *
 * `git:unwatch` lets a repository go when the last thing watching it stops: the Changes rail closes, or the
 * terminal whose sidebar dot watches it leaves for another folder (or is closed). That used to close every OS
 * watch handle of the repository inside the handler, one after another; on macOS each close of an FSEvents watch
 * waits for the system's event stream to be rebuilt, and the handler held the main loop for 10-36 ms each time
 * (OPENHANG diagnosis 3, run 46931386132).
 *
 * The spec times, in the main process, every close of a watch handle on the test repository (patched onto
 * fs.FSWatcher's prototype here, never in the product) and adds the time up per event-loop turn. A turn that
 * spends 10 ms or more closing the repository's watches is a held loop. It also checks the watches are let go:
 * once the terminal is closed every handle the git registry opened is closed, each at least once. The registry's
 * handles are told apart by call site, not by path: openScopedGitWatch tags each OS handle it opens (GIT_WATCH_TAG,
 * Symbol.for('termpolis.gitWatch')). Other watches of the same repository (the code-graph watch) are untagged; they
 * are not this registry's to close, but their number must not grow from one cycle to the next.
 *
 * Each cycle does what a person does. The terminal sits in the repository's src/ directory, so the sidebar dot
 * (keyed by the terminal's cwd) and the Changes rail (keyed by the repository root) hold different watch keys on
 * every OS (with cwd = root they would share one ref-count and the rail would never reach git:unwatch). The rail is
 * opened (Ctrl/Cmd+Shift+J) and closed (its close button): one git:unwatch while the dot still holds the
 * repository. Then the terminal cd's to a folder outside the repository: the dot lets the repository go, its last
 * holder, so its watches are closed (after main's release grace), and the terminal cd's back. Last, the pane
 * remounts (Split View, then Tab View): on macOS the sidebar dot's cwd flips between /var and /private/var as it
 * remounts, so the repository's last hold is let go and taken again within the same millisecond (the OPENHANG
 * diagnosis 3 path; GITUNWATCH diag 47104108940). Every cycle must reach git:unwatch and close watches, so no
 * cycle's timing is vacuous.
 *
 * The git watch host (since GITUNWATCH v2). Stepping the closes one per turn was not enough: libuv rebuilds the
 * process's whole FSEvents stream inside each close, on the thread that closes, so one close could still take a turn
 * past 10 ms. The git registry now runs in its own utilityProcess (src/main/watchHost.ts), and this spec checks both
 * sides:
 *   - main (structural): main opens no watch inside the repository's .git (tag-free, so a build that still watches on
 *     main fails here) and no handle tagged as the git registry's, so no git watch is closed on main;
 *   - main (measured): no turn of main's loop spends 10 ms or more closing a watch of the repository (what is left on
 *     main, the code-graph watch, is timed and logged; WATCHHOST-2 moves it);
 *   - the host: every cycle closes the repository's watches there, the host is never restarted, and every handle the
 *     registry opened is closed once the terminal is closed (the host's own recorder, read with
 *     __termpolisWatchHost.probe(); main passes the recorder flag only in an unpackaged NODE_ENV=test build, and exposes
 *     the seam only when the launcher also sets TERMPOLIS_E2E=1).
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { quitApp, ensureE2eBuild } from './helpers/launch'
import { makeRepo, PROJECT_FILES, launchWorldApp, createTerminal, removeDirs } from './helpers/world'
import { titled } from './helpers/titled'

const CYCLES = 6
const TOGGLE_MS = 900
/** Past main's release grace (DEFAULT_RELEASE_GRACE_MS, 2 s) and the turns it takes to close a released repository. */
const RELEASED_MS = 3500
/** Past the time main keeps a released repository's watches open, and the turns it takes to close them. */
const AFTER_CLOSE_MS = 4000
const HELD_MS = 10
/** Main's release grace (DEFAULT_RELEASE_GRACE_MS in src/main/gitWatcher.ts; written out, as the base build has no such
 *  export): a hold taken again sooner than this after the last one was let go is taken before the parked release fires. */
const RELEASE_GRACE_MS = 2000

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
type Glob = { __gitUnwatchRec?: Rec; __gitUnwatchHandles?: object[]; __termpolisWatchHost?: WatchHostSeam }

/** What the git watch host's recorder answers (src/main/watchHost.ts installRecorder). Times are ms since its t0. */
type HostRec = {
  attributed: boolean
  t0: number
  pid: number
  rss: number
  watchers: Array<{ path: string; rec: boolean; at: number; closes: number; git: boolean }>
  closes: Array<[number, number, string]>
  turns: Array<[number, number, number]>
}
type WatchHostSeam = {
  stats(): { spawns: number; exits: number; stopped: boolean; up: boolean; bootMs: number | null; rss: number | null }
  probe(): Promise<HostRec | null>
}

async function record(app: ElectronApplication, tag: string): Promise<void> {
  await app.evaluate(({ ipcMain }, repoTag) => {
    const rec: Rec = { attributed: false, watchers: [], closes: [], turns: [], unwatch: 0, ipc: [] }
    const handles: object[] = []
    ;(globalThis as unknown as Glob).__gitUnwatchRec = rec
    ;(globalThis as unknown as Glob).__gitUnwatchHandles = handles
    const t0 = Date.now()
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

/** The git watch host's record, and its client's counters. Null record: no host up, or no recorder in it. */
const takeHost = (app: ElectronApplication): Promise<{ rec: HostRec | null; stats: ReturnType<WatchHostSeam['stats']> | null }> =>
  app.evaluate(async () => {
    const seam = (globalThis as unknown as Glob).__termpolisWatchHost
    if (!seam) return { rec: null, stats: null }
    const rec = await seam.probe()
    return JSON.parse(JSON.stringify({ rec, stats: seam.stats() }))
  })

/** The host's closes of the repository's watches. */
const hostCloses = (h: HostRec | null, tag: string): Array<[number, number, string]> => (h?.closes ?? []).filter(([, , p]) => p.includes(tag))

/** Is a watched path inside the repository's `.git` directory? Only the git registry watches there (the code-graph watch
 *  skips `.git`), so this tells its handles without the tag, on a build that predates the tag as well. */
const isInGitDir = (p: string, tag: string): boolean => /^[\\/]?\.git([\\/]|$)/.test(p.split(tag).pop() ?? '')

/** Main's watches inside the repository's `.git`, over EVERY watch main opened since record() (the list only grows: a
 *  watch closed again stays in it), and record() runs before the app is ever told the repository's path, so "none" means
 *  main never opened one at any point, not just that none is open at the moment of the check. */
const inGitDir = (r: Rec, tag: string): Rec['watchers'] => r.watchers.filter((w) => isInGitDir(w.path, tag))

/** Untagged (not the git registry's) handles on the repository still open. */
const otherOpen = (r: Rec): number => r.watchers.filter((w) => !w.git && w.closes === 0).length

/**
 * The indexes in the IPC record of each git:unwatch that let go the repository root's last hold and was followed by a
 * git:watch that took the root again within RELEASE_GRACE_MS, i.e. before a parked release would fire. Main holds a
 * root once per distinct cwd string (each spelling of the same folder is its own cwd), so the holds are mirrored here
 * from the requests: a cwd inside the repository is held from its git:watch to its git:unwatch.
 */
const retakes = (ipc: Array<[number, string, string]>, tag: string): number[] => {
  const held = new Map<string, number>()
  const holders = (): number => [...held.values()].filter((n) => n > 0).length
  const out: number[] = []
  let dropped: { at: number; t: number } | null = null
  ipc.forEach(([t, op, c], i) => {
    if (!c.includes(tag)) return
    if (op === 'w') {
      if (dropped && holders() === 0 && t - dropped.t < RELEASE_GRACE_MS) out.push(dropped.at)
      dropped = null
      held.set(c, (held.get(c) ?? 0) + 1)
    } else {
      const was = holders()
      held.set(c, Math.max(0, (held.get(c) ?? 0) - 1))
      if (was > 0 && holders() === 0) dropped = { at: i, t }
    }
  })
  return out
}

/** The repository-relative key of a cwd, with either spelling of the temp folder (short or long, /var or /private/var). */
const keyOf = (tag: string, c: string): string => c.split(tag).pop()!.replace(/\\/g, '/') || '/'

test('git:unwatch: closing the Changes rail and leaving the repository never holds the main loop closing watches', async () => {
  test.setTimeout(240_000)
  ensureE2eBuild()
  const project = makeRepo('gitunwatch', PROJECT_FILES)
  const away = fs.mkdtempSync(path.join(os.tmpdir(), 'termpolis-gu-away-'))
  const tag = path.basename(project)
  const src = path.join(project, 'src')
  let app: ElectronApplication | null = null
  let userDataDir: string | undefined
  try {
    const launched = await launchWorldApp({ env: { TERMPOLIS_E2E: '1' } })
    app = launched.app
    userDataDir = launched.userDataDir
    const page: Page = launched.page
    await record(app, tag)
    /** The git:watch / git:unwatch requests since the n-th, as op + repository key. */
    const ipcSince = async (n: number): Promise<string[]> => (await take(app!)).ipc.slice(n).map(([, op, c]) => `${op}${keyOf(tag, c)}`)
    const cd = async (dir: string): Promise<void> => {
      await page.locator('.xterm:visible').first().click()
      await page.keyboard.type(`cd "${dir}"`)
      await page.keyboard.press('Enter')
    }

    await createTerminal(page, 'Unwatch', src)
    // The terminal's repository is watched by the git registry (its sidebar dot asks for it): in the host, or, on a
    // build without one, on main (its `.git` watch), so a build that still watches on main reaches the structural
    // check below and fails there, not here.
    await expect.poll(async () => {
      const h = (await takeHost(app!)).rec
      if (h !== null && (!h.attributed || h.watchers.some((w) => w.git && w.path.includes(tag)))) return true
      return inGitDir(await take(app!), tag).length > 0
    }, { timeout: 30_000 }).toBe(true)
    // Other watches of the repository (the code-graph watch, opened when it is indexed) settle before the cycles,
    // so a watch still starting is not read as growth. Best effort: with none at all the check compares 0 with 0.
    let settled = -1
    for (let i = 0, prev = -2; i < 20 && settled < 0; i++) {
      const n = otherOpen(await take(app))
      if (n > 0 && n === prev) settled = n
      prev = n
      await page.waitForTimeout(1000)
    }

    let firstOther = -1
    /** Per cycle: git:unwatch requests, closes of the git registry's handles, and the requests in order. */
    const cycles: Array<{ unwatch: number; closes: number; retaken: number; ipc: string[] }> = []
    for (let i = 0; i < CYCLES; i++) {
      const before = await take(app)
      const closesBefore = hostCloses((await takeHost(app)).rec, tag).length

      // The rail: opened by its shortcut (with the focus outside the terminal, which would take the keys itself),
      // watched by the repository root, then closed by its button.
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
      await page.keyboard.press('ControlOrMeta+Shift+J')
      await expect(page.getByTestId('changes-panel')).toBeVisible()
      await expect.poll(async () => (await ipcSince(before.ipc.length)).includes('w/'), { timeout: 15_000 }).toBe(true)
      await page.waitForTimeout(TOGGLE_MS)
      await page.getByRole('button', { name: 'Close changes panel' }).click()
      await expect(page.getByTestId('changes-panel')).toHaveCount(0)
      await expect.poll(async () => (await ipcSince(before.ipc.length)).includes('u/'), { timeout: 15_000 }).toBe(true)

      // Leaving the repository: the dot, its last holder, lets it go; main closes its watches after the grace.
      const left = (await take(app)).ipc.length
      await cd(away)
      await expect.poll(async () => (await ipcSince(left)).includes('u/src'), { timeout: 30_000 }).toBe(true)
      await page.waitForTimeout(RELEASED_MS)

      // And back: the dot watches the repository again.
      const back = (await take(app)).ipc.length
      await cd(src)
      await expect.poll(async () => (await ipcSince(back)).includes('w/src'), { timeout: 30_000 }).toBe(true)
      await page.waitForTimeout(TOGGLE_MS)

      // A remount: the pane goes to Split View and back to Tab View.
      await page.locator(`button${titled('Split View')}`).first().click()
      await page.waitForTimeout(TOGGLE_MS)
      await page.locator(`button${titled('Tab View')}`).first().click()
      await page.waitForTimeout(TOGGLE_MS)

      const after = await take(app)
      const hostAfter = (await takeHost(app)).rec
      const retaken = retakes(after.ipc, tag).filter((at) => at >= before.ipc.length).length
      cycles.push({
        unwatch: after.unwatch - before.unwatch,
        closes: hostCloses(hostAfter, tag).length - closesBefore,
        retaken,
        ipc: after.ipc.slice(before.ipc.length).map(([, op, c]) => `${op}${keyOf(tag, c)}`),
      })
      if (i === 0) firstOther = otherOpen(after)
    }
    const cycled = await take(app)
    const lastOther = otherOpen(cycled)

    const closedAt = Date.now()
    await page.locator('aside button[aria-label="Close Unwatch"]').first().click()
    await page.waitForTimeout(AFTER_CLOSE_MS)
    const r = await take(app)
    const { rec: h, stats } = await takeHost(app)

    // Main: what is left of the repository's watches on this thread (not the registry's), timed.
    const held = r.turns.filter(([, ms]) => ms >= HELD_MS)
    const mainGit = r.watchers.filter((w) => w.git)
    const mainGitDir = inGitDir(r, tag)
    const maxTurn = r.turns.reduce((m, [, ms]) => Math.max(m, ms), 0)
    const maxClose = r.closes.reduce((m, [, ms]) => Math.max(m, ms), 0)
    // The host: the registry's watches of the repository.
    const hc = hostCloses(h, tag)
    const afterClose = h ? hc.filter(([t]) => h.t0 + t >= closedAt).length : 0
    const mine = (h?.watchers ?? []).filter((w) => w.git && w.path.includes(tag))
    const open = mine.filter((w) => w.closes === 0)
    // The other half of the structural check: the registry's `.git` watch exists, in the host (so "main opened none" is
    // not vacuous on a build where nobody watches `.git`).
    const hostGitDir = mine.filter((w) => isInGitDir(w.path, tag))
    const twice = mine.filter((w) => w.closes > 1)
    const hostTurns = h?.turns ?? []
    const hostMaxTurn = hostTurns.reduce((m, [, ms]) => Math.max(m, ms), 0)
    const hostMaxClose = hc.reduce((m, [, ms]) => Math.max(m, ms), 0)
    console.log(
      `GITUNWATCH ${process.platform}: main attributed=${r.attributed}; git:unwatch calls ${cycled.unwatch} during ${CYCLES} cycles, ` +
        `${r.unwatch} in all; per cycle unwatch/hostCloses/retaken ${cycles.map((c) => `${c.unwatch}/${c.closes}/${c.retaken}`).join(' ')}; ` +
        `MAIN: watches of the repository opened ${r.watchers.length} (git registry's ${mainGit.length}, inside its .git ${mainGitDir.length}), closes ${r.closes.length} over ${r.turns.length} turns, ` +
        `max turn ${maxTurn.toFixed(1)} ms, max close ${maxClose.toFixed(1)} ms, turns >= ${HELD_MS} ms: ${held.map(([, ms, n]) => `${ms.toFixed(1)}ms/${n}`).join(' ') || 'none'}, ` +
        `close ms ${r.closes.map(([, ms]) => ms.toFixed(1)).join(' ') || 'none'}; ` +
        `HOST: attributed=${h?.attributed}, spawns ${stats?.spawns}, exits ${stats?.exits}, bootMs ${stats?.bootMs}, rss ${stats?.rss}; ` +
        `registry handles ${mine.length} (inside its .git ${hostGitDir.length}), closes ${hc.length} (${afterClose} after the terminal closed), max close ${hostMaxClose.toFixed(1)} ms, ` +
        `max turn ${hostMaxTurn.toFixed(1)} ms; never closed ${open.length}; closed more than once ${twice.length}; ` +
        `main others (settled before cycles: ${settled}, open after cycle 1: ${firstOther}, after cycle ${CYCLES}: ${lastOther}); ` +
        `ipc ${r.ipc.map(([t, op, c]) => `${op}${keyOf(tag, c)}@${t}`).join(' ')}`,
    )

    expect(r.attributed, 'each watch is told by its path and call site (fs.FSWatcher has its start method)').toBe(true)
    // Structural, first: main opens none of the git registry's handles, told tag-free by their path (this fails on a
    // build without the host, which predates the tag) and by the tag.
    expect(mainGitDir.map((w) => w.path), "main opened no watch inside the repository's .git (the git registry's are the host's)").toEqual([])
    expect(mainGit.map((w) => w.path), 'main opened none of the git registry\'s watches (they are the host\'s)').toEqual([])
    expect(h, 'the git watch host is up and has its recorder (unpackaged NODE_ENV=test build, TERMPOLIS_E2E=1)').not.toBeNull()
    expect(h!.attributed, "the host's watches are told by their path").toBe(true)
    expect(stats!.spawns, 'one host for the whole run: it never exited and was never started again').toBe(1)
    expect(stats!.exits).toBe(0)
    expect(cycles.map((c) => c.unwatch >= 1), 'every cycle reached git:unwatch (no cycle is vacuous)').toEqual(Array(CYCLES).fill(true))
    expect(cycled.unwatch, `the cycles reached git:unwatch at least ${CYCLES} times`).toBeGreaterThanOrEqual(CYCLES)
    expect(cycles.map((c) => c.closes >= 1), "every cycle closed the repository's watches (its timing is not vacuous)").toEqual(Array(CYCLES).fill(true))
    // PATH guard. On macOS each cycle must let the repository's last hold go and take it again before the parked
    // release fires (the OPENHANG diagnosis 3 path): base closes and reopens every watch inside that git:unwatch.
    // Today the macOS remount's /var vs /private/var flip of the dot's cwd is what drives it. CWDSPELL removes that
    // flip, so when CWDSPELL lands this guard goes red, and CWDSPELL must drive the path another way (not drop the
    // guard). Windows and ubuntu have no such flip: there it is logged, not asserted.
    if (process.platform === 'darwin') {
      expect(cycles.map((c) => c.retaken >= 1), 'every cycle let the last hold go and took it again within the grace (PATH guard)').toEqual(Array(CYCLES).fill(true))
    }
    expect(afterClose, 'closing the terminal let its watches go').toBeGreaterThan(0)
    expect(mine.length, "the git registry's handles in the host are told apart (the leak check is not vacuous)").toBeGreaterThan(0)
    expect(hostGitDir.length, "the git registry's .git watch is the host's (main's none-inside-.git check is not vacuous)").toBeGreaterThan(0)
    expect(lastOther, 'other watches of the repository do not grow from one cycle to the next').toBe(firstOther)
    expect(open.map((w) => w.path), 'every handle the git registry opened on the repository was closed (in the host)').toEqual([])
    expect(held.map(([, ms, n]) => `${ms.toFixed(1)} ms over ${n} closes`), `no turn of MAIN's loop spent ${HELD_MS} ms or more closing watches`).toEqual([])
  } finally {
    await quitApp(app)
    removeDirs([project, away, userDataDir])
  }
})
