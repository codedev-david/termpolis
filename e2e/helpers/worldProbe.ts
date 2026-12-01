/**
 * OF-3 capture: diagnosis only, and it comes out once the cause is fixed. On a macOS runner the World chunk's
 * import has stayed pending on world-platform's first open (5 of 56 Tests jobs, 2026-11-30 to 12-01), and in 3 of
 * those 5 the retry, a new launch, stalled too. This module records such a stall in the regular Tests job, so the
 * next natural one is caught in full.
 *
 * It is on only when TERMPOLIS_E2E_OF3_CAPTURE=1, which test.yml sets on e2e-lumopolis-macos's world step and
 * nowhere else. Off, every hook is a no-op: the launch gets no extra argument, nothing is asked of the app or the
 * page, and nothing is written (tests/electron/worldProbe.test.ts pins this).
 *
 * On, world-platform's test 1 waits for the pane for 20 s (STALL_MS) instead of 60 s. Meanwhile it notes when the
 * product's own slow panel ("It may be stuck…", at 10 s) and its Try again show. A pane that has not come by
 * 20 s is a stall: the probe writes a dump (the app's main-process log, the page, the scripts the page parsed, the
 * runner, and a snapshot of what lasts across launches), then presses Try again and waits up to 40 s
 * (RECOVER_MS) for the pane, then fetches the chunk from the page, and the test fails whatever Try again did. A
 * retry that stalls too gets one more launch, from afterAll, with a new HOME, TMPDIR, agent home and project
 * against the same build: it opening says the cause is on disk, it stalling says it is the runner or the build.
 *
 * CDP: none on the way to a healthy open (world-platform's own Network.enable is there with or without this).
 * After a stall only: Debugger.enable, to have the page's parsed scripts replayed, then Debugger.disable before
 * Try again is pressed. No cache is turned off or cleared.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import crypto from 'crypto'

export const CAPTURE_ENV = 'TERMPOLIS_E2E_OF3_CAPTURE'
export const CAPTURE_DIR = path.resolve('test-results/world-probe')
/** A pane not open this long after the click is a stall; the product says "It may be stuck" at 10 s. */
export const STALL_MS = 20_000
/** How long Try again gets to bring the pane. */
export const RECOVER_MS = 40_000
export const POLL_MS = 250
/** The start of WorldPaneBoundary's SLOW_LINE (the test pins that the two agree). */
export const SLOW_TEXT = 'It may be stuck.'
const CHUNK = 'lumopolis-world.js'

export function probeOn(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[CAPTURE_ENV] === '1'
}

/** What the probe needs of Playwright's ElectronApplication, Page and CDPSession. */
export interface AppLike { evaluate<R>(fn: (electron: never) => R): Promise<R> }
export interface PageLike { evaluate<R, A>(fn: (arg: A) => R | Promise<R>, arg: A): Promise<R> }
export interface CdpLike {
  on(event: string, cb: (e: { url?: string }) => void): void
  send(method: string): Promise<unknown>
  detach(): Promise<void>
}

export interface PaneState { pane: boolean; opening: boolean; slow: boolean; slowLine: boolean; tryAgain: boolean; failed: boolean }

/** The pane's state, read in the page: run by page.evaluate, so it uses nothing from this module. */
export function paneStateIn(line: string, root: ParentNode = document): PaneState {
  const slow = root.querySelector('[data-testid="world-pane-slow"]')
  const buttons = slow ? Array.from(slow.querySelectorAll('button')) : []
  return {
    pane: root.querySelector('[data-testid="world-view"]') !== null,
    opening: root.querySelector('[data-testid="world-view-opening"]') !== null,
    slow: slow !== null,
    slowLine: slow !== null && (slow.textContent ?? '').includes(line),
    tryAgain: buttons.some((b) => (b.textContent ?? '').trim() === 'Try again'),
    failed: root.querySelector('[data-testid="world-pane-failed"]') !== null,
  }
}

/** Presses the slow panel's Try again, in the page. */
export function pressTryAgainIn(_: null, root: ParentNode = document): boolean {
  const slow = root.querySelector('[data-testid="world-pane-slow"]')
  const button = slow ? Array.from(slow.querySelectorAll('button')).find((b) => (b.textContent ?? '').trim() === 'Try again') : undefined
  if (!button) return false
  ;(button as HTMLButtonElement).click()
  return true
}

/** The page's links and scripts, in the page. */
export function pageFactsIn(_: null, doc: Document = document): unknown {
  return {
    readyState: doc.readyState,
    links: Array.from(doc.querySelectorAll('link')).map((l) => [l.rel, (l.href || '').split('/').pop(), Boolean(l.sheet)]),
    scripts: Array.from(doc.querySelectorAll('script')).map((s) => [s.type, (s.src || 'inline').split('/').pop()]),
  }
}

/** After Try again: the page fetches the chunk and itself, each capped at 15 s. */
export async function pageProbesIn(chunk: string, at: { href: string; get: (url: string) => Promise<{ status: number; arrayBuffer(): Promise<ArrayBuffer> }> } = { href: location.href, get: (u) => fetch(u) }): Promise<unknown> {
  const timed = async (url: string): Promise<unknown> => {
    const start = Date.now()
    const got = await Promise.race([
      at.get(url).then(async (r) => ({ status: r.status, bytes: (await r.arrayBuffer()).byteLength }), (e: unknown) => ({ error: String(e) })),
      new Promise((done) => setTimeout(() => done({ timeout: 15_000 }), 15_000)),
    ])
    return { ms: Date.now() - start, got }
  }
  return { chunk: await timed(new URL(`./assets/${chunk}`, at.href).href), page: await timed(at.href) }
}

/** Main-process listeners and samplers, in the app: run by app.evaluate, so it uses nothing from this module. */
export function attachMainIn(electron: {
  app: { on(event: string, cb: (...a: never[]) => void): void; getAppMetrics(): Array<{ type: string; pid: number; cpu: { percentCPUUsage: number }; memory: { workingSetSize: number } }> }
  protocol: { isProtocolHandled(scheme: string): boolean }
  webContents: { getAllWebContents(): Array<{ id: number; on(event: string, cb: (...a: never[]) => void): void }> }
}): void {
  const g = globalThis as unknown as { __worldProbeMain?: unknown[][]; __worldProbeMetrics?: unknown[] }
  if (g.__worldProbeMain) return
  const log: unknown[][] = []
  const metrics: unknown[] = []
  g.__worldProbeMain = log
  g.__worldProbeMetrics = metrics
  log.push([Date.now(), 'file-handled', electron.protocol.isProtocolHandled('file')])
  type Wc = { id: number; on(event: string, cb: (...a: never[]) => void): void }
  const watch = (wc: Wc): void => {
    wc.on('render-process-gone', (_e: never, d: { reason: string; exitCode: number }) => { log.push([Date.now(), 'render-gone', wc.id, d.reason, d.exitCode]) })
    wc.on('unresponsive', () => { log.push([Date.now(), 'unresponsive', wc.id]) })
    wc.on('responsive', () => { log.push([Date.now(), 'responsive', wc.id]) })
    wc.on('did-fail-load', (_e: never, code: number, desc: string) => { log.push([Date.now(), 'fail-load', wc.id, code, desc]) })
  }
  electron.webContents.getAllWebContents().forEach(watch)
  electron.app.on('web-contents-created', (_e: never, wc: Wc) => { watch(wc) })
  electron.app.on('child-process-gone', (_e: never, d: { type: string; reason: string; exitCode: number }) => { log.push([Date.now(), 'child-gone', d.type, d.reason, d.exitCode]) })
  let last = Date.now()
  setInterval(() => {
    const now = Date.now()
    if (now - last > 400) log.push([now, 'main-lag', now - last - 250])
    last = now
  }, 250)
  setInterval(() => {
    metrics.push([Date.now(), electron.app.getAppMetrics().map((m) => [m.type, m.pid, Math.round(m.cpu.percentCPUUsage), Math.round(m.memory.workingSetSize / 1024)])])
    if (metrics.length > 60) metrics.shift()
  }, 2000)
}

/** The main-process log, in the app. */
export function readMainIn(): unknown {
  const g = globalThis as unknown as { __worldProbeMain?: unknown; __worldProbeMetrics?: unknown }
  return { log: g.__worldProbeMain ?? null, metrics: g.__worldProbeMetrics ?? null }
}

/** Settles with the promise's value, or with a note when it fails or takes longer than `ms`. */
export function capped<T>(p: Promise<T>, ms: number): Promise<T | { note: string }> {
  return new Promise((done) => {
    const timer = setTimeout(() => done({ note: `no answer in ${ms} ms` }), ms)
    p.then((v) => { clearTimeout(timer); done(v) }, (e: unknown) => { clearTimeout(timer); done({ note: `error: ${String(e)}` }) })
  })
}

export type Entry = [string, number | 'dir' | 'link', number]
export interface Tree { dir: string; entries: Entry[]; truncated: boolean; error?: string }

/** Each file and folder under `dir`, `depth` levels down, with its size (or kind) and mtime; at most `limit`. */
export function listTree(dir: string, depth: number, keep: (name: string) => boolean = () => true, limit = 400): Tree {
  const tree: Tree = { dir, entries: [], truncated: false }
  const walk = (at: string, rel: string, left: number, top: boolean): void => {
    let names: string[]
    try { names = fs.readdirSync(at) } catch (e) { if (top) tree.error = String(e); return }
    for (const name of names.sort()) {
      if (top && !keep(name)) continue
      if (tree.entries.length >= limit) { tree.truncated = true; return }
      const full = path.join(at, name)
      const r = rel ? `${rel}/${name}` : name
      try {
        const s = fs.lstatSync(full)
        tree.entries.push([r, s.isSymbolicLink() ? 'link' : s.isDirectory() ? 'dir' : s.size, Math.round(s.mtimeMs)])
        if (s.isDirectory() && left > 0) walk(full, r, left - 1, false)
      } catch { /* gone while listed */ }
    }
  }
  walk(dir, '', depth, true)
  return tree
}

export interface Roots { userDataDir?: string; tmp: string; home: string; agentHome?: string; chunk: string }

export function rootsNow(userDataDir?: string, env: NodeJS.ProcessEnv = process.env): Roots {
  return { userDataDir, tmp: os.tmpdir(), home: os.homedir(), agentHome: env.TERMPOLIS_TEST_AGENT_HOME, chunk: path.resolve('out/renderer/assets', CHUNK) }
}

const ours = (name: string): boolean => /termpolis|electron/i.test(name)

/** What lasts across launches in one job: the launch's profile, the temp folder, the agent home, the home's app caches and the chunk. */
export function persistenceSnapshot(r: Roots): unknown {
  const chunk = ((): unknown => {
    try {
      const s = fs.statSync(r.chunk)
      return { size: s.size, mtimeMs: Math.round(s.mtimeMs), md5: crypto.createHash('md5').update(fs.readFileSync(r.chunk)).digest('hex') }
    } catch (e) { return { error: String(e) } }
  })()
  return {
    userData: r.userDataDir ? listTree(r.userDataDir, 3) : null,
    tmp: listTree(r.tmp, 1, (n) => /^(termpolis|of3)/i.test(n)),
    agentHome: r.agentHome ? listTree(r.agentHome, 3) : null,
    home: ['Library/Caches', 'Library/Application Support', '.config', '.cache'].map((rel) => listTree(path.join(r.home, rel), 2, ours)),
    chunk,
  }
}

export interface OpenWatch { opened: boolean; openedAt: number | null; slowAt: number | null; slowLineAt: number | null; tryAgainAt: number | null; failedAt: number | null; polls: number; noAnswer: number }

export interface WatchDeps { now: () => number; sleep: (ms: number) => Promise<void>; state: () => Promise<PaneState | null> }

/** Polls the pane until it opens or `until` ms have passed since `from`, noting when the slow panel showed. */
export async function watchOpen(from: number, until: number, d: WatchDeps): Promise<OpenWatch> {
  const w: OpenWatch = { opened: false, openedAt: null, slowAt: null, slowLineAt: null, tryAgainAt: null, failedAt: null, polls: 0, noAnswer: 0 }
  for (;;) {
    const s = await d.state()
    const t = d.now() - from
    w.polls++
    if (!s) w.noAnswer++
    else {
      if (s.slow && w.slowAt === null) w.slowAt = t
      if (s.slowLine && w.slowLineAt === null) w.slowLineAt = t
      if (s.tryAgain && w.tryAgainAt === null) w.tryAgainAt = t
      if (s.failed && w.failedAt === null) w.failedAt = t
      if (s.pane) { w.opened = true; w.openedAt = t; return w }
    }
    if (t >= until) return w
    await d.sleep(POLL_MS)
  }
}

export interface StallResult {
  retry: number
  watch: OpenWatch
  /** The product's slow line and Try again both showed before the stall was called (OF-3's shipped answer). */
  slowShown: boolean
  tryAgain: 'recovered' | 'not-recovered' | 'no-button'
  recoveredInMs: number | null
  afterTry: OpenWatch | null
}

export interface CaptureDeps extends WatchDeps {
  dump: (label: string, probes: boolean) => Promise<void>
  pressTryAgain: () => Promise<boolean>
  log: (line: string) => void
  write: (name: string, data: unknown) => void
}

/** A time since the click for a log line: `N ms`, or `never`. */
const msOr = (n: number | null): string => (n === null ? 'never' : `${n} ms`)

/** A stall: dump first, then Try again and its outcome, then the page's fetches; the result is its own file. */
export async function captureStall(retry: number, watch: OpenWatch, d: CaptureDeps): Promise<StallResult> {
  const slowShown = watch.slowLineAt !== null && watch.tryAgainAt !== null
  if (!slowShown) d.log(`[world-probe] PRODUCT: a real stall reached ${STALL_MS} ms without the slow line and Try again (slow line ${msOr(watch.slowLineAt)}, Try again ${msOr(watch.tryAgainAt)})`)
  await d.dump(`hit-r${retry}`, false)
  let tryAgain: StallResult['tryAgain'] = 'no-button'
  let afterTry: OpenWatch | null = null
  if (await d.pressTryAgain()) {
    afterTry = await watchOpen(d.now(), RECOVER_MS, d)
    tryAgain = afterTry.opened ? 'recovered' : 'not-recovered'
  }
  const result: StallResult = { retry, watch, slowShown, tryAgain, recoveredInMs: afterTry?.openedAt ?? null, afterTry }
  d.log(`[world-probe] try-again: ${tryAgain === 'recovered' ? `recovered in ${result.recoveredInMs} ms` : tryAgain === 'not-recovered' ? `not recovered at ${RECOVER_MS / 1000} s` : 'no Try again to press'}`)
  if (tryAgain !== 'recovered') d.log('[world-probe] PRODUCT: Try again did not bring the pane after a real stall')
  await d.dump(`after-try-r${retry}`, true)
  d.write(`result-r${retry}`, result)
  return result
}

export function stallMessage(r: StallResult): string {
  return `OF-3 stall captured: no pane by ${STALL_MS / 1000} s (slow line ${msOr(r.watch.slowLineAt)}, Try again ${msOr(r.watch.tryAgainAt)}; pressed: ${r.tryAgain}${r.recoveredInMs === null ? '' : ` in ${r.recoveredInMs} ms`})`
}

/** The spec's side of one open: the page, the app and where the launch keeps its profile. */
export interface OpenCtx {
  app: AppLike
  page: PageLike
  userDataDir: string
  /** Date.now() at the click. */
  clicked: number
  retry: number
  cdp: () => Promise<CdpLike>
  /** Called once a stall is seen, before the capture: the spec gives the test the time the capture takes. */
  onStall?: () => void
}

/** The spec's extra launch: a new HOME, TMPDIR, agent home and project, against the same build. It takes its
 *  own persistenceSnapshot before it removes them. */
export type ExtraLaunch = (probe: WorldProbe) => Promise<{ watch: OpenWatch; snapshot: unknown }>

export interface WorldProbe {
  readonly on: boolean
  /** Arguments for the app's launch: a net-log, kept only when the launch stalled. */
  launchArgs(): string[]
  attach(app: AppLike): Promise<void>
  /** Test 1's wait for the pane. Off: `wait`, only. On: the 20 s watch, then `wait` once the pane is there, or on
   *  a stall the capture, then a throw. */
  waitForPane(wait: () => Promise<void>, ctx: OpenCtx): Promise<void>
  /** Polls the pane from `from` for up to `until` ms (the extra launch's open). */
  watch(page: PageLike, from: number, until: number): Promise<OpenWatch>
  /** afterAll, once the app has quit: the extra launch after a retry that stalled too, and the net-logs of launches that did not stall go. */
  finish(retry: number, extra: ExtraLaunch): Promise<void>
}

const noop: WorldProbe = {
  on: false,
  launchArgs: () => [],
  attach: async () => {},
  waitForPane: async (wait) => { await wait() },
  watch: async () => ({ opened: false, openedAt: null, slowAt: null, slowLineAt: null, tryAgainAt: null, failedAt: null, polls: 0, noAnswer: 0 }),
  finish: async () => {},
}

export interface ProbeDeps { dir: string; now: () => number; sleep: (ms: number) => Promise<void>; log: (line: string) => void; roots: (userDataDir?: string) => Roots }

export const realDeps = (): ProbeDeps => ({
  dir: CAPTURE_DIR,
  now: () => Date.now(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  log: (line) => { console.log(line) },
  roots: (userDataDir) => rootsNow(userDataDir),
})

export function createWorldProbe(env: NodeJS.ProcessEnv = process.env, deps: ProbeDeps = realDeps()): WorldProbe {
  if (!probeOn(env)) return noop
  const d = deps
  const netLogs: string[] = []
  let stalled = false
  let seq = 0
  const write = (name: string, data: unknown): void => {
    fs.mkdirSync(d.dir, { recursive: true })
    fs.writeFileSync(path.join(d.dir, `${name}-${d.now()}.json`), JSON.stringify(data, null, 1))
  }
  const stateOf = (page: PageLike) => async (): Promise<PaneState | null> => {
    const s = await capped(page.evaluate(paneStateIn, SLOW_TEXT), 2000)
    return 'note' in s ? null : s
  }
  const watch = (page: PageLike, from: number, until: number): Promise<OpenWatch> => watchOpen(from, until, { now: d.now, sleep: d.sleep, state: stateOf(page) })
  const dump = (ctx: OpenCtx) => async (label: string, probes: boolean): Promise<void> => {
    const out: Record<string, unknown> = { label, at: d.now(), retry: ctx.retry, host: { loadavg: os.loadavg(), freemem: os.freemem(), totalmem: os.totalmem(), cpus: os.cpus().length, uptime: os.uptime() } }
    out.snapshot = persistenceSnapshot(d.roots(ctx.userDataDir))
    const started = d.now()
    out.main = await capped(ctx.app.evaluate(readMainIn), 10_000)
    out.mainMs = d.now() - started
    out.page = await capped(ctx.page.evaluate(paneStateIn, SLOW_TEXT), 10_000)
    out.facts = await capped(ctx.page.evaluate(pageFactsIn, null), 10_000)
    if (probes) out.probes = await capped(ctx.page.evaluate(pageProbesIn, CHUNK), 40_000)
    else {
      // The page's parsed scripts, replayed by the debugger, which is off again before Try again is pressed.
      const parsed: string[] = []
      out.parsed = await capped((async () => {
        const cdp = await ctx.cdp()
        cdp.on('Debugger.scriptParsed', (e) => { parsed.push((e.url ?? '').replace(/^.*\//, '')) })
        await cdp.send('Debugger.enable')
        await d.sleep(1000)
        await cdp.send('Debugger.disable')
        await cdp.detach()
        return parsed.filter(Boolean)
      })(), 10_000)
    }
    write(label, out)
    d.log(`[world-probe] dump ${label}`)
  }
  const probe: WorldProbe = {
    on: true,
    launchArgs: () => {
      fs.mkdirSync(d.dir, { recursive: true })
      const file = path.join(d.dir, `netlog-${process.pid}-${++seq}-${d.now()}.json`)
      netLogs.push(file)
      return [`--log-net-log=${file}`, '--net-log-capture-mode=Everything']
    },
    attach: async (app) => { await capped(app.evaluate(attachMainIn as (e: never) => void), 10_000) },
    waitForPane: async (wait, ctx) => {
      const w = await watch(ctx.page, ctx.clicked, STALL_MS)
      write(`open-r${ctx.retry}`, { watch: w, snapshot: persistenceSnapshot(d.roots(ctx.userDataDir)) })
      if (w.opened) { await wait(); return }
      stalled = true
      ctx.onStall?.()
      const result = await captureStall(ctx.retry, w, {
        now: d.now,
        sleep: d.sleep,
        state: stateOf(ctx.page),
        dump: dump(ctx),
        pressTryAgain: async () => (await capped(ctx.page.evaluate(pressTryAgainIn, null), 5000)) === true,
        log: d.log,
        write,
      })
      throw new Error(stallMessage(result))
    },
    watch,
    finish: async (retry, extra) => {
      // The retry's stall is the second in a row only when the attempt before it stalled too, which its first dump
      // (hit-r<n>, written before Try again is pressed) says.
      if (stalled && retry > 0 && fs.readdirSync(d.dir).some((n) => n.startsWith(`hit-r${retry - 1}-`))) {
        try {
          const { watch: w, snapshot } = await extra(probe)
          write(`extra-r${retry}`, { watch: w, snapshot })
          d.log(`[world-probe] extra launch (new HOME, TMPDIR, agent home and project; same build): ${w.opened ? `opened in ${w.openedAt} ms` : 'stalled too'}`)
        } catch (e) {
          d.log(`[world-probe] extra launch failed: ${String(e)}`)
        }
      }
      if (!stalled) for (const f of netLogs) fs.rmSync(f, { force: true })
    },
  }
  return probe
}
