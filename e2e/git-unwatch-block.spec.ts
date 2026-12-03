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
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { quitApp, ensureE2eBuild } from './helpers/launch'
import { makeRepo, PROJECT_FILES, launchWorldApp, createTerminal, removeDirs } from './helpers/world'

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
  /** DIAG (closediag): one row per close of a repository watch, and the test's phase marks [ms since record(), label]. */
  dump: Array<Record<string, unknown>>
  marks: Array<[number, string]>
  t0: number
}
type Glob = { __gitUnwatchRec?: Rec; __gitUnwatchHandles?: object[] }

async function record(app: ElectronApplication, tag: string): Promise<void> {
  await app.evaluate(({ ipcMain }, repoTag) => {
    const t0 = Date.now()
    const rec: Rec = { attributed: false, watchers: [], closes: [], turns: [], unwatch: 0, ipc: [], dump: [], marks: [], t0 }
    const handles: object[] = []
    ;(globalThis as unknown as Glob).__gitUnwatchRec = rec
    ;(globalThis as unknown as Glob).__gitUnwatchHandles = handles
    // DIAG: every fs.watch handle open in the process (any path), and a 20 ms sampler of the loop: its utilization
    // since the last tick (what the loop was doing just before a close) and how late the first tick after a close was
    // (how long the turn that closed ran in all, close included).
    const live = new WeakSet<object>()
    let fsw = 0
    const ph = process.getBuiltinModule('node:perf_hooks') as typeof import('node:perf_hooks')
    let snap = ph.performance.eventLoopUtilization()
    let due = performance.now() + 20
    const awaitingPost: Array<Record<string, unknown>> = []
    const tick = setInterval(() => {
      const now = performance.now()
      const late = now - due
      due = now + 20
      snap = ph.performance.eventLoopUtilization()
      for (const d of awaitingPost.splice(0)) d.post = Math.round(late * 10) / 10
    }, 20)
    tick.unref()
    // node:fs does not export FSWatcher: take its prototype from a watch opened (and closed) for the purpose.
    const fsm = process.getBuiltinModule('node:fs') as typeof import('node:fs')
    const osm = process.getBuiltinModule('node:os') as typeof import('node:os')
    const probe = fsm.watch(osm.tmpdir())
    const proto = Object.getPrototypeOf(probe) as Record<string | symbol, unknown>
    probe.close()
    type Fn = (this: object, ...a: unknown[]) => unknown
    const startKey = Object.getOwnPropertySymbols(proto).find((s) => s.description === 'kFSWatchStart' && typeof proto[s] === 'function')
    const owned = new WeakMap<object, { path: string; closes: number; rec?: unknown; at?: number }>()
    if (startKey) {
      rec.attributed = true
      const start = proto[startKey] as Fn
      proto[startKey] = function (this: object, filename: unknown, ...rest: unknown[]) {
        const out = start.call(this, filename, ...rest)
        live.add(this)
        fsw++
        const p = String(filename)
        if (p.includes(repoTag)) {
          // kFSWatchStart(filename, persistent, recursive, encoding)
          const w = { path: p, closes: 0, git: false, rec: rest[1], at: performance.now() }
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
      const wasLive = live.delete(this)
      if (wasLive) fsw--
      if (rec.attributed && !mine) return close.apply(this, a)
      const pre = ph.performance.eventLoopUtilization(snap).utilization
      const openBefore = fsw + (wasLive ? 1 : 0)
      const t0c = performance.now()
      try {
        return close.apply(this, a)
      } finally {
        const ms = performance.now() - t0c
        if (mine) mine.closes++
        const stack = (new Error().stack ?? '').split('\n').slice(2, 8).map((l) => (/at (?:async )?([^\s(]+)/.exec(l)?.[1] ?? '?')).join('<')
        const d: Record<string, unknown> = {
          t: Date.now() - t0, ms: Math.round(ms * 100) / 100, path: mine?.path, rec: mine?.rec, live: wasLive, n: mine?.closes,
          git: (this as Record<symbol, unknown>)[Symbol.for('termpolis.gitWatch')] === true,
          age: mine?.at === undefined ? null : Math.round(t0c - mine.at), fsw: openBefore, pre: Math.round(pre * 100) / 100, stack,
        }
        rec.dump.push(d)
        awaitingPost.push(d)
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

/** DIAG: a phase mark on the same clock as the IPC record. */
const mark = (app: ElectronApplication, label: string): Promise<void> =>
  app.evaluate((_e, l) => {
    const r = (globalThis as unknown as Glob).__gitUnwatchRec!
    r.marks.push([Date.now() - r.t0, l])
  }, label)

/** DIAG: per watched path, whether it is a directory, its direct entries and every entry below it (capped). */
const treeOf = (app: ElectronApplication, paths: string[]): Promise<Record<string, [boolean, number, number]>> =>
  app.evaluate((_e, ps) => {
    const fsm = process.getBuiltinModule('node:fs') as typeof import('node:fs')
    const pm = process.getBuiltinModule('node:path') as typeof import('node:path')
    const out: Record<string, [boolean, number, number]> = {}
    for (const p of ps) {
      try {
        if (!fsm.lstatSync(p).isDirectory()) { out[p] = [false, 0, 0]; continue }
        const direct = fsm.readdirSync(p).length
        let all = 0
        const stack = [p]
        while (stack.length && all < 50_000) {
          const d = stack.pop()!
          let es: import('node:fs').Dirent[] = []
          try { es = fsm.readdirSync(d, { withFileTypes: true }) } catch { continue }
          for (const e of es) { all++; if (e.isDirectory()) stack.push(pm.join(d, e.name)) }
        }
        out[p] = [true, direct, all]
      } catch { out[p] = [false, -1, -1] }
    }
    return out
  }, paths)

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
    const launched = await launchWorldApp()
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
    // The terminal's repository is watched by the git registry (its sidebar dot asks for it).
    await expect.poll(async () => { const r = await take(app!); return !r.attributed || r.watchers.some((w) => w.git) }, { timeout: 30_000 }).toBe(true)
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
      const closesBefore = before.closes.length

      // The rail: opened by its shortcut (with the focus outside the terminal, which would take the keys itself),
      // watched by the repository root, then closed by its button.
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
      await mark(app, `c${i + 1}:rail-open`)
      await page.keyboard.press('ControlOrMeta+Shift+J')
      await expect(page.getByTestId('changes-panel')).toBeVisible()
      await expect.poll(async () => (await ipcSince(before.ipc.length)).includes('w/'), { timeout: 15_000 }).toBe(true)
      await page.waitForTimeout(TOGGLE_MS)
      await mark(app, `c${i + 1}:rail-close`)
      await page.getByRole('button', { name: 'Close changes panel' }).click()
      await expect(page.getByTestId('changes-panel')).toHaveCount(0)
      await expect.poll(async () => (await ipcSince(before.ipc.length)).includes('u/'), { timeout: 15_000 }).toBe(true)

      // Leaving the repository: the dot, its last holder, lets it go; main closes its watches after the grace.
      const left = (await take(app)).ipc.length
      await mark(app, `c${i + 1}:away`)
      await cd(away)
      await expect.poll(async () => (await ipcSince(left)).includes('u/src'), { timeout: 30_000 }).toBe(true)
      await page.waitForTimeout(RELEASED_MS)

      // And back: the dot watches the repository again.
      const back = (await take(app)).ipc.length
      await mark(app, `c${i + 1}:back`)
      await cd(src)
      await expect.poll(async () => (await ipcSince(back)).includes('w/src'), { timeout: 30_000 }).toBe(true)
      await page.waitForTimeout(TOGGLE_MS)

      // A remount: the pane goes to Split View and back to Tab View.
      await mark(app, `c${i + 1}:split`)
      await page.locator('button[title="Split View"]').first().click()
      await page.waitForTimeout(TOGGLE_MS)
      await mark(app, `c${i + 1}:tab`)
      await page.locator('button[title="Tab View"]').first().click()
      await page.waitForTimeout(TOGGLE_MS)

      const after = await take(app)
      const retaken = retakes(after.ipc, tag).filter((at) => at >= before.ipc.length).length
      cycles.push({
        unwatch: after.unwatch - before.unwatch,
        closes: after.closes.length - closesBefore,
        retaken,
        ipc: after.ipc.slice(before.ipc.length).map(([, op, c]) => `${op}${keyOf(tag, c)}`),
      })
      if (i === 0) firstOther = otherOpen(after)
    }
    const cycled = await take(app)
    const lastOther = otherOpen(cycled)

    await mark(app, 'teardown')
    const closedAt = Date.now()
    await page.locator('aside button[aria-label="Close Unwatch"]').first().click()
    await page.waitForTimeout(AFTER_CLOSE_MS)
    const r = await take(app)

    const held = r.turns.filter(([, ms]) => ms >= HELD_MS)
    const afterClose = r.closes.filter(([t]) => t >= closedAt).length
    const mine = r.watchers.filter((w) => w.git)
    const open = mine.filter((w) => w.closes === 0)
    const twice = mine.filter((w) => w.closes > 1)
    const maxTurn = r.turns.reduce((m, [, ms]) => Math.max(m, ms), 0)
    const maxClose = r.closes.reduce((m, [, ms]) => Math.max(m, ms), 0)
    console.log(
      `GITUNWATCH ${process.platform}: attributed=${r.attributed}; git:unwatch calls ${cycled.unwatch} during ${CYCLES} cycles, ` +
        `${r.unwatch} in all; per cycle unwatch/closes/retaken ${cycles.map((c) => `${c.unwatch}/${c.closes}/${c.retaken}`).join(' ')}; ` +
        `watches opened ${r.watchers.length}; closes ${r.closes.length} (${afterClose} after the terminal closed) ` +
        `over ${r.turns.length} turns; max turn ${maxTurn.toFixed(1)} ms, max close ${maxClose.toFixed(1)} ms; ` +
        `turns >= ${HELD_MS} ms: ${held.map(([, ms, n]) => `${ms.toFixed(1)}ms/${n}`).join(' ') || 'none'}; ` +
        `never closed ${open.length}; closed more than once ${twice.length}; registry handles ${mine.length}, others ${r.watchers.length - mine.length} ` +
        `(settled before cycles: ${settled}, open after cycle 1: ${firstOther}, after cycle ${CYCLES}: ${lastOther}); ` +
        `ipc ${r.ipc.map(([t, op, c]) => `${op}${keyOf(tag, c)}@${t}`).join(' ')}`,
    )

    // DIAG: the per-close dump, the phase marks and the watched trees, printed before any assertion can fail.
    const trees = await treeOf(app, [...new Set(r.watchers.map((w) => w.path))])
    console.log(`GITUNWATCH-MARKS ${r.marks.map(([t, l]) => `${l}@${t}`).join(' ')}`)
    console.log(`GITUNWATCH-TURNS ${r.turns.map(([t, ms, n]) => `${t - r.t0}:${ms.toFixed(2)}/${n}`).join(' ')}`)
    for (const [i, d] of r.dump.entries()) {
      const p = typeof d.path === 'string' ? d.path : ''
      const rel = p ? keyOf(tag, p) : '?'
      const tr = trees[p] ?? [false, -2, -2]
      console.log(`GITUNWATCH-CLOSE ${JSON.stringify({ i, ...d, path: undefined, rel, depth: rel.split('/').filter(Boolean).length, dir: tr[0], direct: tr[1], tree: tr[2] })}`)
    }

    expect(r.attributed, 'each watch is told by its path and call site (fs.FSWatcher has its start method)').toBe(true)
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
    expect(mine.length, "the git registry's handles are told apart (the leak check is not vacuous)").toBeGreaterThan(0)
    expect(lastOther, 'other watches of the repository do not grow from one cycle to the next').toBe(firstOther)
    expect(open.map((w) => w.path), 'every handle the git registry opened on the repository was closed').toEqual([])
    expect(held.map(([, ms, n]) => `${ms.toFixed(1)} ms over ${n} closes`), `no event-loop turn spent ${HELD_MS} ms or more closing watches`).toEqual([])
  } finally {
    await quitApp(app)
    removeDirs([project, away, userDataDir])
  }
})
