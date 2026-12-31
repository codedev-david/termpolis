/**
 * GITUNWATCH v2: the git watch host (src/main/watchHost.ts) delivers a repository's changes as fast as main did, and
 * survives its own crash.
 *
 * The git registry's OS watches run in a utilityProcess, so every change now takes one hop more (host to main) and the
 * first watch waits for the host to start. Two tests, timed in MAIN (performance.now, patched here, never in the
 * product): from the request or the write to main's webContents.send of git:tree-changed, the moment the renderer is
 * told.
 *   1. Cold start and latency (runs on any build; on the base build, with the registry still in main, it is the
 *      in-process baseline the pre-registered bound is scored against):
 *      - cold start: from the first git:watch of the repository to the first git:tree-changed for it, with a file of
 *        the repository written every 100 ms (the host is forked at the first watch);
 *      - latency: LAT_SAMPLES writes, each once the repository has been quiet LAT_QUIET_MS (past the 2 s repaint
 *        throttle, so each is a leading-edge change), each to its git:tree-changed.
 *      Logged as GITWATCH-LAT with the host's boot time and resident set.
 *   2. Crash (skipped on a build without the host's test seam, which main exposes only to an unpackaged NODE_ENV=test
 *      build started with TERMPOLIS_E2E=1): the host is killed (its own child handle, as a crash
 *      would end it) and a file is written at once. Main forks a new host, gives it back every repository it holds
 *      and tells the renderer each may have changed, so the file reaches the open Changes rail within CRASH_RAIL_MS
 *      (its timer poll is 15 s: only the watch path is that fast). The new host lets every watch go when the rail and
 *      the terminal are closed (the leak check, on the new host's own recorder).
 *   3. Poll first (same seam): the other order on purpose. Main's git:tree-changed for the repository is held back
 *      from the renderer from just before the kill, which is what the renderer sees when the new host is ready only
 *      after the rail has read the repository itself. The rail is opened after the write, so its own first read shows
 *      the file; main must still send git:tree-changed afterwards (the new host's resync, not suppressed because the
 *      rail already knows), and once it is let through the terminal's git dot reads the repository again within
 *      DOT_READ_MS (main's git:change-counts, which only the dot asks for; its timer poll is 15 s) and shows the file.
 *      The dot can show it before that from a read of its own (W-H3 47190080790: 16 of 16 did), so what it shows
 *      alone proves nothing about the event. Rail and dot each within CRASH_RAIL_MS of the kill.
 */
import path from 'path'
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { quitApp, ensureE2eBuild } from './helpers/launch'
import { titleOf } from './helpers/titled'
import { makeRepo, PROJECT_FILES, launchWorldApp, createTerminal, removeDirs } from './helpers/world'

const LAT_SAMPLES = 12
/** Past the 2 s repaint throttle (WATCH_MIN_INTERVAL_MS) since the repository's last git:tree-changed. */
const LAT_QUIET_MS = 2600
/** Cold start writes: one every this many ms until the first git:tree-changed. */
const COLD_WRITE_MS = 100
const CRASH_RAIL_MS = 5000
/** The rail's safety-net poll (pollingService, 1 s base tick) runs a new subscriber at its first tick, then every
 *  CHANGES_POLL_MS (15 s). Waiting this long (its 1 s tick plus the rail resolving its root) after the rail opens puts that first poll behind the crash, so a rail
 *  that shows the write within CRASH_RAIL_MS was told by main, not by its own poll. */
const RAIL_FIRST_POLL_MS = 2500
/** Past the release grace (2 s) and the turns it takes to close a released repository. */
const AFTER_CLOSE_MS = 4000

type Rec = {
  /** [performance.now(), cwd] per git:watch request. */
  watch: Array<[number, string]>
  /** [performance.now(), root] per git:tree-changed main sent (once per change, not per window). */
  sends: Array<[number, string]>
  /** [performance.now(), cwd] per git:change-counts request: only the sidebar git dot asks for it (the rail reads git:changes). */
  counts: Array<[number, string]>
  /** [performance.now(), cwd] per git:unwatch request. */
  unwatch: Array<[number, string]>
  /** [performance.now(), channel] per message or request from the renderer (git:change-counts aside), to name what led to a read. */
  ipc: Array<[number, string]>
}
type HostRec = {
  attributed: boolean
  pid: number
  watchers: Array<{ path: string; closes: number; git: boolean }>
}
type Stats = {
  spawns: number
  exits: number
  stopped: boolean
  up: boolean
  lastSpawnAt: number | null
  lastReadyAt: number | null
  bootMs: number | null
  rss: number | null
}
type Seam = { stats(): Stats; probe(): Promise<HostRec | null>; kill(): boolean }
type Hold = {
  on: boolean
  /** [performance.now(), root] per git:tree-changed main sent for the repository while held. */
  held: Array<[number, string]>
  queued: Array<() => unknown>
}
type Glob = { __gwRec?: Rec; __gwCold?: ReturnType<typeof setInterval>; __gwHold?: Hold; __termpolisWatchHost?: Seam }

/** Records git:watch requests and git:tree-changed sends in main; with `coldFile`, writes it every COLD_WRITE_MS. */
async function record(app: ElectronApplication, coldFile?: string): Promise<void> {
  await app.evaluate(({ ipcMain, BrowserWindow }, [cold, everyMs]) => {
    const g = globalThis as unknown as Glob
    const rec: Rec = { watch: [], sends: [], counts: [], unwatch: [], ipc: [] }
    g.__gwRec = rec
    for (const win of BrowserWindow.getAllWindows()) {
      const wc = win.webContents
      const send = wc.send.bind(wc)
      wc.send = (channel: string, ...args: unknown[]) => {
        if (channel === 'git:tree-changed') rec.sends.push([performance.now(), String((args[0] as { root?: unknown } | undefined)?.root)])
        return send(channel, ...args)
      }
    }
    type Handler = (...a: unknown[]) => unknown
    const handlers = (ipcMain as unknown as { _invokeHandlers?: Map<string, Handler> })._invokeHandlers
    const ipcLog = (ch: string): void => {
      if (ch !== 'git:change-counts') rec.ipc.push([performance.now(), ch])
    }
    if (handlers) {
      for (const [ch, h] of [...handlers]) handlers.set(ch, (...a: unknown[]) => { ipcLog(ch); return h(...a) })
    }
    const emit = ipcMain.emit.bind(ipcMain)
    ipcMain.emit = ((ch: string | symbol, ...a: unknown[]) => {
      if (typeof ch === 'string') ipcLog(ch)
      return emit(ch, ...a)
    }) as typeof ipcMain.emit
    const unwatch = handlers?.get('git:unwatch')
    if (handlers && unwatch) {
      handlers.set('git:unwatch', (...a: unknown[]) => {
        rec.unwatch.push([performance.now(), String((a[1] as { cwd?: unknown } | undefined)?.cwd)])
        return unwatch(...a)
      })
    }
    const watch = handlers?.get('git:watch')
    if (handlers && watch) {
      handlers.set('git:watch', (...a: unknown[]) => {
        rec.watch.push([performance.now(), String((a[1] as { cwd?: unknown } | undefined)?.cwd)])
        return watch(...a)
      })
    }
    const counts = handlers?.get('git:change-counts')
    if (handlers && counts) {
      handlers.set('git:change-counts', (...a: unknown[]) => {
        rec.counts.push([performance.now(), String((a[1] as { cwd?: unknown } | undefined)?.cwd)])
        return counts(...a)
      })
    }
    if (cold) {
      const fsm = process.getBuiltinModule('node:fs') as typeof import('node:fs')
      let n = 0
      g.__gwCold = setInterval(() => { try { fsm.writeFileSync(cold, `cold ${n++}\n`) } catch { /* the test ends it */ } }, everyMs as number)
    }
  }, [coldFile ?? '', COLD_WRITE_MS] as const)
}

const take = (app: ElectronApplication): Promise<Rec> =>
  app.evaluate(() => JSON.parse(JSON.stringify((globalThis as unknown as Glob).__gwRec)) as Rec)

/** The host's client counters and its recorder's record; nulls on a build without the host's test seam. */
const takeHost = (app: ElectronApplication): Promise<{ stats: Stats | null; rec: HostRec | null }> =>
  app.evaluate(async () => {
    const seam = (globalThis as unknown as Glob).__termpolisWatchHost
    if (!seam) return { stats: null, rec: null }
    return JSON.parse(JSON.stringify({ stats: seam.stats(), rec: await seam.probe() }))
  })

/** Writes `file` in main and answers main's performance.now() just before. */
const writeInMain = (app: ElectronApplication, file: string, text: string): Promise<number> =>
  app.evaluate((_e, [f, t]) => {
    const fsm = process.getBuiltinModule('node:fs') as typeof import('node:fs')
    const at = performance.now()
    fsm.writeFileSync(f, t)
    return at
  }, [file, text] as const)

const nowInMain = (app: ElectronApplication): Promise<number> => app.evaluate(() => performance.now())

/** From now on, main's git:tree-changed for `tag` is noted (when main sent it) and kept from the renderer until
 *  releaseHeld. Installed after record(), so record() logs a held send only when it is let through. */
async function holdTreeChanged(app: ElectronApplication, tag: string): Promise<void> {
  await app.evaluate(({ BrowserWindow }, t) => {
    const g = globalThis as unknown as Glob
    const hold: Hold = { on: true, held: [], queued: [] }
    g.__gwHold = hold
    for (const win of BrowserWindow.getAllWindows()) {
      const wc = win.webContents
      const send = wc.send.bind(wc)
      wc.send = (channel: string, ...args: unknown[]) => {
        const root = channel === 'git:tree-changed' ? String((args[0] as { root?: unknown } | undefined)?.root) : ''
        if (hold.on && root.includes(t)) {
          hold.held.push([performance.now(), root])
          hold.queued.push(() => send(channel, ...args))
          return
        }
        return send(channel, ...args)
      }
    }
  }, tag)
}

const heldSends = (app: ElectronApplication): Promise<Array<[number, string]>> =>
  app.evaluate(() => JSON.parse(JSON.stringify((globalThis as unknown as Glob).__gwHold?.held ?? [])) as Array<[number, string]>)

/** Stops holding and sends what was held, in order; answers how many, and main's performance.now() just before. */
const releaseHeld = (app: ElectronApplication): Promise<{ n: number; at: number }> =>
  app.evaluate(() => {
    const at = performance.now()
    const hold = (globalThis as unknown as Glob).__gwHold
    if (!hold) return { n: 0, at }
    hold.on = false
    const q = hold.queued.splice(0)
    for (const f of q) f()
    return { n: q.length, at }
  })

/** A git:change-counts read the git dot made because of a git:tree-changed lands this soon after it (renderer
 *  listener to IPC, no timer in between); its own poll is 15 s, so one inside this window is not a coincidence. */
const DOT_READ_MS = 1000
/** The dot's timer poll (gitCountsCache COUNTS_POLL_MS); its first tick comes within ~1 s of the dot subscribing. */
const DOT_POLL_MS = 15000

/** An event-driven read is immediate (renderer listener to IPC, no timer): it lands this soon after the delivered
 *  git:tree-changed. Also the slack allowed around a timer tick when ruling a read out as the poll's. */
const EVENT_READ_MS = 150

/** Names what led to the dot's read at `t` of `cwd`, from main's record. "tree-changed" only when the read lands
 *  within EVENT_READ_MS after a delivered git:tree-changed AND is not where a timer read would also land: not at the
 *  subscribe (git:watch of that cwd < 250 ms before), not 1000 +/- 150 ms after it (the first 1 s tick), not 15 or 16 s
 *  +/- 150 ms after an earlier read of that cwd (the 15 s poll on the 1 s tick grid). If only the timing rule holds it
 *  is "ambiguous". Otherwise resubscribe, poll (first tick after subscribing), poll, or other. Each with the gaps and
 *  the renderer's channels in the second before, so an "other" can be traced. */
function readTrigger(rec: Rec, t: number, cwd: string, tag: string): string {
  const gap = (xs: Array<[number, string]>, keep: (c: string) => boolean): number =>
    xs.reduce((m, [x, c]) => (x < t && keep(c) ? Math.min(m, t - x) : m), Number.POSITIVE_INFINITY)
  const w = gap(rec.watch, (c) => c === cwd)
  const u = gap(rec.unwatch, (c) => c === cwd)
  const s = gap(rec.sends, (r) => r.includes(tag))
  const p = gap(rec.counts, (c) => c === cwd)
  const near = (x: number, at: number): boolean => Math.abs(x - at) <= EVENT_READ_MS
  const firstTick = near(w, 1000)
  const pollPhase = rec.counts.some(([x, c]) => x < t && c === cwd && (near(t - x, DOT_POLL_MS) || near(t - x, DOT_POLL_MS + 1000)))
  const timerCould = w < 250 || firstTick || pollPhase
  const label =
    s <= EVENT_READ_MS
      ? timerCould
        ? 'ambiguous'
        : 'tree-changed'
      : w < 250
        ? 'resubscribe'
        : firstTick
          ? 'poll (first tick after subscribing this cwd)'
          : pollPhase
            ? 'poll'
            : 'other'
  const f = (x: number): string => (Number.isFinite(x) ? x.toFixed(0) : '-')
  const chans = [...new Set(rec.ipc.filter(([x]) => x < t && t - x < 1000).map(([, ch]) => ch))].slice(0, 12)
  return (
    `${label} (gap to the delivered git:tree-changed ${Number.isFinite(s) ? s.toFixed(1) : '-'} ms; last read ${f(p)}, ` +
    `watch ${f(w)}, unwatch ${f(u)} ms before; poll phase ${pollPhase}; ipc ${chans.join(',') || 'none'})`
  )
}

const pct = (xs: number[], p: number): number => {
  const s = [...xs].sort((a, b) => a - b)
  return s.length ? s[Math.max(0, Math.ceil(p * s.length) - 1)] : NaN
}

/** Waits until the repository has had no git:tree-changed for LAT_QUIET_MS (none at all counts as quiet). */
async function quiet(app: ElectronApplication, tag: string): Promise<void> {
  await expect.poll(async () => {
    const r = await take(app)
    const last = r.sends.filter(([, root]) => root.includes(tag)).pop()
    return last ? (await nowInMain(app)) - last[0] : Infinity
  }, { timeout: 30_000, intervals: [200] }).toBeGreaterThanOrEqual(LAT_QUIET_MS)
}

test('git watch host: the first change and each later change reach main as fast as with the registry in main', async () => {
  test.setTimeout(180_000)
  ensureE2eBuild()
  const project = makeRepo('gwhost', PROJECT_FILES)
  const tag = path.basename(project)
  const src = path.join(project, 'src')
  let app: ElectronApplication | null = null
  let userDataDir: string | undefined
  try {
    const launched = await launchWorldApp({ env: { TERMPOLIS_E2E: '1' } })
    app = launched.app
    userDataDir = launched.userDataDir
    const page: Page = launched.page
    await record(app, path.join(src, 'gw-cold.txt'))

    // Cold start: the terminal's sidebar dot is the repository's first watch.
    await createTerminal(page, 'GwHost', src)
    await expect.poll(async () => (await take(app!)).sends.some(([, root]) => root.includes(tag)), { timeout: 30_000 }).toBe(true)
    await app.evaluate(() => clearInterval((globalThis as unknown as Glob).__gwCold))
    const r0 = await take(app)
    const firstWatch = r0.watch.find(([, c]) => c.includes(tag))
    const firstSend = r0.sends.find(([, root]) => root.includes(tag))
    expect(firstWatch, 'the terminal asked main to watch its repository').toBeDefined()
    const cold = firstSend![0] - firstWatch![0]

    // Latency: one write per quiet window.
    const lat: number[] = []
    for (let i = 0; i < LAT_SAMPLES; i++) {
      await quiet(app, tag)
      const at = await writeInMain(app, path.join(src, 'gw-lat.txt'), `sample ${i}\n`)
      await expect.poll(async () => (await take(app!)).sends.some(([t, root]) => t >= at && root.includes(tag)), { timeout: 10_000, intervals: [50] }).toBe(true)
      const sent = (await take(app)).sends.find(([t, root]) => t >= at && root.includes(tag))!
      lat.push(sent[0] - at)
    }

    const { stats } = await takeHost(app)
    const boot = stats && stats.lastReadyAt !== null && stats.lastSpawnAt !== null ? stats.lastReadyAt - stats.lastSpawnAt : null
    console.log(
      `GITWATCH-LAT ${process.platform}: host=${stats ? 'yes' : 'no (registry in main)'}; cold ${cold.toFixed(1)} ms ` +
        `(first git:watch to first git:tree-changed, writes every ${COLD_WRITE_MS} ms); latency ms ${lat.map((x) => x.toFixed(1)).join(' ')}; ` +
        `p50 ${pct(lat, 0.5).toFixed(1)}, p95 ${pct(lat, 0.95).toFixed(1)}, max ${Math.max(...lat).toFixed(1)}; ` +
        `host spawns ${stats?.spawns}, exits ${stats?.exits}, fork-to-ready ${boot} ms, bootMs ${stats?.bootMs}, rss ${stats?.rss}`,
    )

    expect(lat, 'every write reached main as a git:tree-changed').toHaveLength(LAT_SAMPLES)
    expect(Math.max(...lat), 'no change took longer than 250 ms to reach main (pre-registered bound)').toBeLessThanOrEqual(250)
    if (stats) {
      expect(stats.spawns, 'one host, never restarted').toBe(1)
      expect(stats.exits).toBe(0)
    }
  } finally {
    await quitApp(app)
    removeDirs([project, userDataDir])
  }
})

test('git watch host: a crashed host is replaced, a write made meanwhile reaches the Changes rail, and the new host lets every watch go', async () => {
  test.setTimeout(180_000)
  ensureE2eBuild()
  const project = makeRepo('gwcrash', PROJECT_FILES)
  const tag = path.basename(project)
  const src = path.join(project, 'src')
  let app: ElectronApplication | null = null
  let userDataDir: string | undefined
  try {
    const launched = await launchWorldApp({ env: { TERMPOLIS_E2E: '1' } })
    app = launched.app
    userDataDir = launched.userDataDir
    const page: Page = launched.page
    const hasSeam = await app.evaluate(() => (globalThis as unknown as Glob).__termpolisWatchHost !== undefined)
    test.skip(!hasSeam, 'this build has no git watch host (the registry runs in main)')
    await record(app)

    await createTerminal(page, 'GwCrash', src)
    await expect.poll(async () => {
      const h = (await takeHost(app!)).rec
      return h !== null && h.watchers.some((w) => w.git && w.path.includes(tag))
    }, { timeout: 30_000 }).toBe(true)
    const before = await takeHost(app)

    // The rail, open on the repository.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await page.keyboard.press('ControlOrMeta+Shift+J')
    const rail = page.getByTestId('changes-panel')
    await expect(rail).toBeVisible()
    await page.waitForTimeout(RAIL_FIRST_POLL_MS)
    await quiet(app, tag)

    // The crash, and a write while no host watches the repository.
    const file = path.join(src, 'gw-after-crash.txt')
    const crash = await app.evaluate((_e, f) => {
      const fsm = process.getBuiltinModule('node:fs') as typeof import('node:fs')
      const at = performance.now()
      const killed = (globalThis as unknown as Glob).__termpolisWatchHost!.kill()
      fsm.writeFileSync(f, 'written while the host was down\n')
      return { at, killed }
    }, file)
    const killedAt = Date.now()
    expect(crash.killed, 'the seam killed the host it holds').toBe(true)
    await expect(rail).toContainText('gw-after-crash.txt', { timeout: CRASH_RAIL_MS })
    const railMs = Date.now() - killedAt
    // Main's git:tree-changed and the new host's own answer are each waited for rather than read once at the moment
    // the rail showed the write: in W-H2 (47172921506) 3 of 16 runs read them ~125 ms after the kill, before the new
    // host was ready (no pid yet, so no resync yet), because the rail had been refreshed by its own first poll.
    const sentAfter = async (): Promise<[number, string] | undefined> =>
      (await take(app!)).sends.find(([t, root]) => t >= crash.at && root.includes(tag))
    await expect.poll(sentAfter, { timeout: CRASH_RAIL_MS }).toBeDefined()
    const sent = await sentAfter()
    await expect.poll(async () => (await takeHost(app!)).rec !== null, { timeout: CRASH_RAIL_MS }).toBe(true)
    const after = await takeHost(app)

    // Let go: the rail, then the terminal. The new host must close every watch it opened.
    await page.getByRole('button', { name: 'Close changes panel' }).click()
    await expect(rail).toHaveCount(0)
    await page.locator('aside button[aria-label="Close GwCrash"]').first().click()
    await page.waitForTimeout(AFTER_CLOSE_MS)
    const end = await takeHost(app)
    const mine = (end.rec?.watchers ?? []).filter((w) => w.git && w.path.includes(tag))
    const open = mine.filter((w) => w.closes === 0)
    const twice = mine.filter((w) => w.closes > 1)
    console.log(
      `GITWATCH-CRASH ${process.platform}: rail showed the write ${railMs} ms after the kill; git:tree-changed ` +
        `${sent ? `${(sent[0] - crash.at).toFixed(1)} ms` : 'none'} after it; host pid ${before.rec?.pid} -> ${after.rec?.pid}; ` +
        `spawns ${after.stats?.spawns}, exits ${after.stats?.exits}, stopped ${after.stats?.stopped}, bootMs ${after.stats?.bootMs}, rss ${after.stats?.rss}; ` +
        `new host registry handles ${mine.length}, never closed ${open.length}, closed more than once ${twice.length}`,
    )

    expect(railMs, `the write reached the rail within ${CRASH_RAIL_MS} ms of the kill`).toBeLessThan(CRASH_RAIL_MS)
    expect(sent, 'main told the renderer the repository changed').toBeDefined()
    expect(sent![0] - crash.at, `main told the renderer within ${CRASH_RAIL_MS} ms of the kill`).toBeLessThan(CRASH_RAIL_MS)
    expect(after.stats!.spawns, 'one new host').toBe(2)
    expect(after.stats!.exits).toBe(1)
    expect(after.stats!.stopped).toBe(false)
    expect(after.rec?.pid, 'the new host answered with its pid').toEqual(expect.any(Number))
    expect(after.rec?.pid, 'a new process').not.toBe(before.rec?.pid)
    expect(end.rec?.attributed).toBe(true)
    expect(mine.length, "the new host's registry handles are told apart (the leak check is not vacuous)").toBeGreaterThan(0)
    expect(open.map((w) => w.path), 'the new host closed every handle it opened on the repository').toEqual([])
  } finally {
    await quitApp(app)
    removeDirs([project, userDataDir])
  }
})

test('git watch host: when the rail reads a write before the new host is ready, main still sends git:tree-changed and the git dot shows the write too', async () => {
  test.setTimeout(180_000)
  ensureE2eBuild()
  const project = makeRepo('gwpoll', PROJECT_FILES)
  const tag = path.basename(project)
  const src = path.join(project, 'src')
  let app: ElectronApplication | null = null
  let userDataDir: string | undefined
  try {
    const launched = await launchWorldApp({ env: { TERMPOLIS_E2E: '1' } })
    app = launched.app
    userDataDir = launched.userDataDir
    const page: Page = launched.page
    const hasSeam = await app.evaluate(() => (globalThis as unknown as Glob).__termpolisWatchHost !== undefined)
    test.skip(!hasSeam, 'this build has no git watch host (the registry runs in main)')
    await record(app)

    await createTerminal(page, 'GwPoll', src)
    await expect.poll(async () => {
      const h = (await takeHost(app!)).rec
      return h !== null && h.watchers.some((w) => w.git && w.path.includes(tag))
    }, { timeout: 30_000 }).toBe(true)
    // The terminal's dot: makeRepo stages every file and makes no commit, so it reads "N staged" and nothing untracked.
    const dot = page.locator('[data-testid^="git-dot-"][data-repo="true"]').first()
    await expect.poll(() => titleOf(dot), { timeout: 30_000 }).toMatch(/staged/)
    await expect.poll(() => titleOf(dot)).not.toMatch(/untracked/)
    await quiet(app, tag)
    const before = await takeHost(app)

    // Hold, crash, write: from here the renderer hears nothing of this repository from main until released.
    await holdTreeChanged(app, tag)
    const file = path.join(src, 'gw-poll-first.txt')
    const crash = await app.evaluate((_e, f) => {
      const fsm = process.getBuiltinModule('node:fs') as typeof import('node:fs')
      const at = performance.now()
      const killed = (globalThis as unknown as Glob).__termpolisWatchHost!.kill()
      fsm.writeFileSync(f, 'written while the host was down\n')
      return { at, killed }
    }, file)
    const killedAt = Date.now()
    expect(crash.killed, 'the seam killed the host it holds').toBe(true)

    // The rail opens only now, past main's git cache window (GIT_CACHE_TTL_MS, 1.5 s: a git status the dot's poll may
    // have run just before the write must not be what the rail is answered with), so its own first read shows the file.
    await page.waitForTimeout(1600)
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await page.keyboard.press('ControlOrMeta+Shift+J')
    const rail = page.getByTestId('changes-panel')
    await expect(rail).toContainText('gw-poll-first.txt', { timeout: CRASH_RAIL_MS })
    const railMs = Date.now() - killedAt
    const deliveredAtRail = (await take(app)).sends.filter(([t, root]) => t >= crash.at && root.includes(tag)).length
    const upAtRail = (await takeHost(app)).stats?.up

    // Main must still say the repository changed (the new host's resync), though the rail already shows it.
    await expect.poll(async () => (await heldSends(app!)).filter(([t]) => t >= crash.at).length, { timeout: CRASH_RAIL_MS }).toBeGreaterThan(0)
    const held = (await heldSends(app)).filter(([t]) => t >= crash.at)
    const dotAtRelease = await titleOf(dot)
    // The dot may already show the write from a read of its own (logged with what led to each, so it is visible why):
    // the dot's assertion is therefore on the read the released git:tree-changed makes it do, not only on what it shows.
    const release = await releaseHeld(app)
    const dotReadAfter = async (): Promise<[number, string] | undefined> =>
      (await take(app!)).counts.find(([t, c]) => t >= release.at && c.includes(tag))
    // Waited for here, but judged only at the DOT_READ_MS bar below, after the log.
    const readBy = Date.now() + CRASH_RAIL_MS
    let dotRead = await dotReadAfter()
    while (!dotRead && Date.now() < readBy) {
      await page.waitForTimeout(50)
      dotRead = await dotReadAfter()
    }
    const dotReadMs = dotRead ? dotRead[0] - release.at : Number.POSITIVE_INFINITY
    const all = await take(app)
    const dotReadsHeld = all.counts
      .filter(([t, c]) => t >= crash.at && t < release.at && c.includes(tag))
      .map(([t, c]) => `+${(t - crash.at).toFixed(0)} ${readTrigger(all, t, c, tag)}`)
    const cwds: string[] = []
    const cwdId = (c: string): string => {
      if (!cwds.includes(c)) cwds.push(c)
      return `c${cwds.indexOf(c)}`
    }
    const dotWatches = [
      ...all.watch.map(([t, c]) => ['watch', t, c] as const),
      ...all.unwatch.map(([t, c]) => ['unwatch', t, c] as const),
      ...all.counts.map(([t, c]) => ['read', t, c] as const),
    ]
      .filter(([, t, c]) => t < release.at && c.includes(tag))
      .sort((a, b) => a[1] - b[1])
      .map(([k, t, c]) => `${k} ${(t - crash.at).toFixed(0)} ${cwdId(c)}`)
    const dotReadWhy = dotRead ? readTrigger(all, dotRead[0], dotRead[1], tag) : 'none'
    // Waited for, but judged only after the log and the DOT_READ_MS bar, so a dot that never reads fails there.
    const dotShown = await expect.poll(() => titleOf(dot), { timeout: CRASH_RAIL_MS })
      .toMatch(/1 untracked/)
      .then(() => true, () => false)
    const dotMs = dotShown ? Date.now() - killedAt : Number.POSITIVE_INFINITY
    await expect.poll(async () => (await takeHost(app!)).rec !== null, { timeout: CRASH_RAIL_MS }).toBe(true)
    const after = await takeHost(app)

    // Let go: the rail (whose watch was asked for while no host was up), then the terminal.
    await page.getByRole('button', { name: 'Close changes panel' }).click()
    await expect(rail).toHaveCount(0)
    await page.locator('aside button[aria-label="Close GwPoll"]').first().click()
    await page.waitForTimeout(AFTER_CLOSE_MS)
    const end = await takeHost(app)
    const mine = (end.rec?.watchers ?? []).filter((w) => w.git && w.path.includes(tag))
    const open = mine.filter((w) => w.closes === 0)
    console.log(
      `GITWATCH-POLLFIRST ${process.platform}: rail showed the write ${railMs} ms after the kill (host up then: ${upAtRail}, ` +
        `git:tree-changed delivered before it ${deliveredAtRail}); main sent git:tree-changed ${(held[0][0] - crash.at).toFixed(1)} ms ` +
        `after the kill (${held.length} held, ${release.n} released); dot before release "${dotAtRelease}" (its reads while held, ms after the kill: ` +
        `${dotReadsHeld.join(' | ') || 'none'}; git:watch/unwatch/dot read of the repository up to the release, ms from the kill: ` +
        `${dotWatches.join(', ') || 'none'}; cwds ${cwds.map((c, i) => `c${i}=${JSON.stringify(c)}`).join(' ')}), ` +
        `read again ${dotReadMs.toFixed(1)} ms after the release [${dotReadWhy}], showed the write ${dotMs} ms ` +
        `after the kill; host pid ${before.rec?.pid} -> ${after.rec?.pid}; spawns ${after.stats?.spawns}, exits ${after.stats?.exits}; ` +
        `new host registry handles ${mine.length}, never closed ${open.length}`,
    )

    expect(deliveredAtRail, 'the rail showed the write from its own read: nothing from main had reached the renderer').toBe(0)
    expect(railMs, `the write reached the rail within ${CRASH_RAIL_MS} ms of the kill`).toBeLessThan(CRASH_RAIL_MS)
    expect(held[0][0] - crash.at, `main sent git:tree-changed within ${CRASH_RAIL_MS} ms of the kill`).toBeLessThan(CRASH_RAIL_MS)
    expect(dotReadMs, `the released git:tree-changed made the dot read again within ${DOT_READ_MS} ms`).toBeLessThan(DOT_READ_MS)
    expect(dotMs, `the write reached the git dot within ${CRASH_RAIL_MS} ms of the kill`).toBeLessThan(CRASH_RAIL_MS)
    expect(after.stats!.spawns, 'one new host').toBe(2)
    expect(after.stats!.exits).toBe(1)
    expect(after.rec?.pid, 'the new host answered with its pid').toEqual(expect.any(Number))
    expect(after.rec?.pid, 'a new process').not.toBe(before.rec?.pid)
    expect(mine.length, "the new host's registry handles are told apart (the leak check is not vacuous)").toBeGreaterThan(0)
    expect(open.map((w) => w.path), 'the new host closed every handle it opened on the repository').toEqual([])
  } finally {
    await quitApp(app)
    removeDirs([project, userDataDir])
  }
})

