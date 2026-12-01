import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import {
  CAPTURE_ENV, STALL_MS, RECOVER_MS, POLL_MS, SLOW_TEXT,
  probeOn, paneStateIn, pressTryAgainIn, pageFactsIn, pageProbesIn, attachMainIn, readMainIn, capped, listTree,
  rootsNow, persistenceSnapshot, watchOpen, captureStall, stallMessage, createWorldProbe, realDeps,
  type AppLike, type PageLike, type CdpLike, type OpenWatch, type PaneState, type ProbeDeps, type OpenCtx,
} from '../../e2e/helpers/worldProbe'

// The OF-3 capture (e2e/helpers/worldProbe.ts): off, it does nothing at all; on, a stall gets its dump before Try
// again is pressed, Try again's outcome, the page's fetches after it, and a failing test.

const ON = { [CAPTURE_ENV]: '1' }
const boom = (): never => { throw new Error('touched while off') }

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'world-probe-test-'))
  document.body.innerHTML = ''
})
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  delete (globalThis as Record<string, unknown>).__worldProbeMain
  delete (globalThis as Record<string, unknown>).__worldProbeMetrics
})

function clock(): { now: () => number; sleep: (ms: number) => Promise<void> } {
  let t = 5_000_000
  return { now: () => t, sleep: async (ms) => { t += ms } }
}

function deps(c = clock(), lines: string[] = []): ProbeDeps & { lines: string[] } {
  return { dir: path.join(dir, 'world-probe'), now: c.now, sleep: c.sleep, log: (l) => { lines.push(l) }, roots: (u) => ({ ...rootsNow(u, {}), tmp: dir, home: dir }), lines }
}

/** The pane's DOM: open, or held on its frame, with or without the product's slow panel. */
function paneDom(kind: 'open' | 'held' | 'slow' | 'slow-recovers'): void {
  if (kind === 'open') { document.body.innerHTML = '<div data-testid="world-view"></div>'; return }
  document.body.innerHTML = '<div data-testid="world-view-opening">Opening Lumopolis…</div>'
  if (kind === 'held') return
  const slow = document.createElement('div')
  slow.setAttribute('data-testid', 'world-pane-slow')
  slow.innerHTML = `<p>${SLOW_TEXT} Try again starts it over. Your terminals keep working.</p><button>Try again</button>`
  if (kind === 'slow-recovers') {
    slow.querySelector('button')!.addEventListener('click', () => {
      document.body.innerHTML = '<div data-testid="world-view"></div>'
    })
  }
  document.body.appendChild(slow)
}

/** A page double that runs the probe's in-page functions here, in jsdom, with the page's fetches answered. */
function pageDouble(): PageLike & { calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    evaluate: async (fn: (arg: never, ...rest: never[]) => unknown, arg: unknown) => {
      calls.push(fn.name)
      if (fn === (pageProbesIn as unknown)) {
        return pageProbesIn(arg as string, { href: 'file:///app/out/renderer/index.html', get: async () => ({ status: 200, arrayBuffer: async () => new ArrayBuffer(7) }) })
      }
      return (fn as (a: unknown) => unknown)(arg)
    },
  } as PageLike & { calls: string[] }
}

function appDouble(): AppLike & { calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    evaluate: async (fn: (e: never) => unknown) => {
      calls.push(fn.name)
      if (fn === (attachMainIn as unknown)) return undefined
      return (fn as () => unknown)()
    },
  } as AppLike & { calls: string[] }
}

function cdpDouble(): CdpLike & { sent: string[]; detached: boolean } {
  const handlers: Array<(e: { url?: string }) => void> = []
  const c = {
    sent: [] as string[],
    detached: false,
    on: (_event: string, cb: (e: { url?: string }) => void) => { handlers.push(cb) },
    send: async (method: string) => {
      c.sent.push(method)
      if (method === 'Debugger.enable') for (const h of handlers) { h({ url: 'file:///app/out/renderer/assets/index-abc.js' }); h({}) }
      return {}
    },
    detach: async () => { c.detached = true },
  }
  return c
}

const files = (d: string): string[] => (fs.existsSync(d) ? fs.readdirSync(d).sort() : [])
const read = (d: string, prefix: string): any => JSON.parse(fs.readFileSync(path.join(d, files(d).find((f) => f.startsWith(prefix))!), 'utf8'))

describe('the OF-3 capture, off', () => {
  it('is on only for TERMPOLIS_E2E_OF3_CAPTURE=1, and reads the process env by default', () => {
    expect(probeOn({})).toBe(false)
    expect(probeOn({ [CAPTURE_ENV]: '0' })).toBe(false)
    expect(probeOn({ TERMPOLIS_TEST_WORLD_PROBE: '1' })).toBe(false)
    expect(probeOn(ON)).toBe(true)
    expect(probeOn()).toBe(process.env[CAPTURE_ENV] === '1')
  })

  it('makes no call on the app, the page, the CDP session, the clock or the file system, adds no argument and writes nothing', async () => {
    const touched = vi.fn(boom)
    const fsCalls = ['mkdirSync', 'writeFileSync', 'readdirSync', 'rmSync', 'lstatSync', 'statSync', 'readFileSync'].map((m) => vi.spyOn(fs, m as 'mkdirSync'))
    const throwing: ProbeDeps = { dir: path.join(dir, 'world-probe'), now: touched, sleep: touched, log: touched, roots: touched }
    const probe = createWorldProbe({}, throwing)
    const app = { evaluate: touched } as unknown as AppLike
    const page = { evaluate: touched } as unknown as PageLike
    const cdp = vi.fn(boom)
    const wait = vi.fn(async () => {})
    const extra = vi.fn(boom)

    expect(probe.on).toBe(false)
    expect(probe.launchArgs()).toEqual([])
    await probe.attach(app)
    await probe.waitForPane(wait, { app, page, userDataDir: dir, clicked: 0, retry: 0, cdp, onStall: touched })
    expect(await probe.watch(page, 0, 1)).toMatchObject({ opened: false, polls: 0 })
    await probe.finish(1, extra)

    expect(wait).toHaveBeenCalledTimes(1)
    expect(touched).not.toHaveBeenCalled()
    expect(cdp).not.toHaveBeenCalled()
    expect(extra).not.toHaveBeenCalled()
    for (const spy of fsCalls) expect(spy).not.toHaveBeenCalled()
    expect(fs.existsSync(path.join(dir, 'world-probe'))).toBe(false)
  })

  it('passes on the wait\'s own failure unchanged', async () => {
    const probe = createWorldProbe({}, deps())
    await expect(probe.waitForPane(async () => { throw new Error('the 60 s expect') }, {} as OpenCtx)).rejects.toThrow('the 60 s expect')
  })
})

describe('the in-page functions', () => {
  it('read the pane, the slow panel, its line and its Try again', () => {
    paneDom('held')
    expect(paneStateIn(SLOW_TEXT)).toEqual({ pane: false, opening: true, slow: false, slowLine: false, tryAgain: false, failed: false })
    paneDom('slow')
    expect(paneStateIn(SLOW_TEXT)).toEqual({ pane: false, opening: true, slow: true, slowLine: true, tryAgain: true, failed: false })
    expect(paneStateIn('a line the panel does not say')).toMatchObject({ slow: true, slowLine: false })
    document.body.innerHTML = '<div data-testid="world-pane-slow"><button>Close</button></div><div data-testid="world-pane-failed"></div>'
    expect(paneStateIn(SLOW_TEXT)).toMatchObject({ slow: true, tryAgain: false, failed: true })
    paneDom('open')
    expect(paneStateIn(SLOW_TEXT)).toMatchObject({ pane: true, opening: false })
  })

  it('a node with no text counts as no text', () => {
    const root = { querySelector: (s: string) => (s.includes('slow') ? { textContent: null, querySelectorAll: () => [{ textContent: null }] } : null) } as unknown as ParentNode
    expect(paneStateIn(SLOW_TEXT, root)).toMatchObject({ slow: true, slowLine: false, tryAgain: false })
    expect(pressTryAgainIn(null, root)).toBe(false)
  })

  it('presses Try again only when the slow panel shows it', () => {
    paneDom('held')
    expect(pressTryAgainIn(null)).toBe(false)
    document.body.innerHTML = '<div data-testid="world-pane-slow"><button>Close</button></div>'
    expect(pressTryAgainIn(null)).toBe(false)
    paneDom('slow-recovers')
    expect(pressTryAgainIn(null)).toBe(true)
    expect(paneStateIn(SLOW_TEXT).pane).toBe(true)
  })

  it('list the page\'s links and scripts by file name', () => {
    document.head.innerHTML = '<link rel="stylesheet" href="file:///app/assets/index.css"><link rel="modulepreload"><script type="module" src="file:///app/assets/index.js"></script><script>1</script>'
    const facts = pageFactsIn(null) as { readyState: string; links: unknown[]; scripts: unknown[] }
    expect(facts.readyState).toBe(document.readyState)
    expect(facts.links).toEqual([['stylesheet', 'index.css', false], ['modulepreload', '', false]])
    expect(facts.scripts).toEqual([['module', 'index.js'], ['', 'inline']])
    document.head.innerHTML = ''
  })

  it('fetch the chunk beside the page and the page itself, each capped at 15 s', async () => {
    const got: string[] = []
    const at = { href: 'file:///app/out/renderer/index.html', get: async (u: string) => { got.push(u); return { status: 200, arrayBuffer: async () => new ArrayBuffer(3) } } }
    const r = (await pageProbesIn('lumopolis-world.js', at)) as { chunk: { got: unknown }; page: { got: unknown } }
    expect(got).toEqual(['file:///app/out/renderer/assets/lumopolis-world.js', 'file:///app/out/renderer/index.html'])
    expect(r.chunk.got).toEqual({ status: 200, bytes: 3 })

    const failed = (await pageProbesIn('x.js', { href: at.href, get: async () => { throw new Error('net::ERR_FILE_NOT_FOUND') } })) as { chunk: { got: unknown } }
    expect(failed.chunk.got).toEqual({ error: 'Error: net::ERR_FILE_NOT_FOUND' })

    vi.useFakeTimers()
    const held = pageProbesIn('x.js', { href: at.href, get: () => new Promise(() => {}) })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await held).toMatchObject({ chunk: { got: { timeout: 15_000 } }, page: { got: { timeout: 15_000 } } })
  })

  it('by default fetch with the page\'s own fetch, from its own address', async () => {
    const fetched: string[] = []
    vi.stubGlobal('fetch', async (u: string) => { fetched.push(u); return { status: 204, arrayBuffer: async () => new ArrayBuffer(0) } })
    await pageProbesIn('lumopolis-world.js')
    expect(fetched).toEqual([new URL('./assets/lumopolis-world.js', location.href).href, location.href])
  })
})

describe('the main-process side', () => {
  function electronDouble() {
    const appOn: Record<string, (...a: unknown[]) => void> = {}
    const wcOn: Record<string, (...a: unknown[]) => void> = {}
    const wc = { id: 1, on: (e: string, cb: (...a: unknown[]) => void) => { wcOn[e] = cb } }
    const metrics = vi.fn(() => [{ type: 'Browser', pid: 9, cpu: { percentCPUUsage: 12.6 }, memory: { workingSetSize: 4096 } }])
    const electron = {
      app: { on: (e: string, cb: (...a: unknown[]) => void) => { appOn[e] = cb }, getAppMetrics: metrics },
      protocol: { isProtocolHandled: (s: string) => s === 'file' },
      webContents: { getAllWebContents: () => [wc] },
    }
    return { electron, appOn, wcOn, metrics }
  }

  it('logs the file handler, each web contents\' events, child processes, main-thread lag and the app\'s metrics, once', () => {
    vi.useFakeTimers()
    const { electron, appOn, wcOn, metrics } = electronDouble()
    expect(readMainIn()).toEqual({ log: null, metrics: null })
    attachMainIn(electron as never)
    attachMainIn(electron as never)
    wcOn['render-process-gone']({}, { reason: 'crashed', exitCode: 5 })
    wcOn.unresponsive()
    wcOn.responsive()
    wcOn['did-fail-load']({}, -6, 'ERR_FILE_NOT_FOUND')
    const later: Record<string, (...a: unknown[]) => void> = {}
    appOn['web-contents-created']({}, { id: 2, on: (e: string, cb: (...a: unknown[]) => void) => { later[e] = cb } })
    later.unresponsive()
    appOn['child-process-gone']({}, { type: 'GPU', reason: 'killed', exitCode: 9 })
    vi.advanceTimersByTime(250)
    vi.setSystemTime(Date.now() + 1000)
    vi.advanceTimersByTime(250)
    vi.advanceTimersByTime(2000 * 61)
    const { log, metrics: m } = readMainIn() as { log: unknown[][]; metrics: unknown[][] }
    const kinds = log.map((e) => e[1])
    expect(kinds.slice(0, 7)).toEqual(['file-handled', 'render-gone', 'unresponsive', 'responsive', 'fail-load', 'unresponsive', 'child-gone'])
    expect(log[0][2]).toBe(true)
    expect(log.filter((e) => e[1] === 'main-lag')).toHaveLength(1)
    expect(log.find((e) => e[1] === 'main-lag')![2]).toBe(1000)
    expect(m).toHaveLength(60)
    expect(m[0][1]).toEqual([['Browser', 9, 13, 4]])
    expect(metrics).toHaveBeenCalled()
  })
})

describe('capped', () => {
  it('gives the value, a note on an error, or a note when it takes too long', async () => {
    expect(await capped(Promise.resolve(3), 100)).toBe(3)
    expect(await capped(Promise.reject(new Error('gone')), 100)).toEqual({ note: 'error: Error: gone' })
    vi.useFakeTimers()
    const slow = capped(new Promise(() => {}), 100)
    await vi.advanceTimersByTimeAsync(100)
    expect(await slow).toEqual({ note: 'no answer in 100 ms' })
  })
})

describe('the persistence snapshot', () => {
  it('lists files, folders and links with size or kind and mtime, to its depth, filtered at the top, and says when it stopped', () => {
    fs.mkdirSync(path.join(dir, 'Code Cache', 'js', 'deeper'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'Code Cache', 'js', 'a.bin'), 'abcd')
    fs.writeFileSync(path.join(dir, 'skip.txt'), '')
    try { fs.symlinkSync(path.join(dir, 'skip.txt'), path.join(dir, 'link')) } catch { /* no symlinks for this user */ }
    const t = listTree(dir, 1, (n) => n !== 'skip.txt')
    const names = t.entries.map((e) => e[0])
    expect(names).toContain('Code Cache/js')
    expect(names).not.toContain('Code Cache/js/a.bin')
    expect(names).not.toContain('skip.txt')
    expect(t.entries.find((e) => e[0] === 'Code Cache')![1]).toBe('dir')
    if (names.includes('link')) expect(t.entries.find((e) => e[0] === 'link')![1]).toBe('link')
    expect(listTree(dir, 3).entries.find((e) => e[0] === 'Code Cache/js/a.bin')![1]).toBe(4)
    const cut = listTree(dir, 3, undefined, 2)
    expect(cut.entries).toHaveLength(2)
    expect(cut.truncated).toBe(true)
    expect(listTree(path.join(dir, 'nothing-here'), 1)).toMatchObject({ entries: [], error: expect.stringContaining('ENOENT') })
  })

  it('skips a folder it cannot read and a file gone while it was listed', () => {
    fs.mkdirSync(path.join(dir, 'locked'))
    fs.writeFileSync(path.join(dir, 'gone.txt'), '')
    const readdir = fs.readdirSync
    vi.spyOn(fs, 'readdirSync').mockImplementation(((p: fs.PathLike, ...rest: unknown[]) => {
      if (String(p).endsWith('locked')) throw new Error('EACCES')
      return (readdir as (...a: unknown[]) => unknown)(p, ...rest)
    }) as typeof fs.readdirSync)
    const lstat = fs.lstatSync
    vi.spyOn(fs, 'lstatSync').mockImplementation(((p: fs.PathLike, ...rest: unknown[]) => {
      if (String(p).endsWith('gone.txt')) throw new Error('ENOENT')
      return (lstat as (...a: unknown[]) => unknown)(p, ...rest)
    }) as typeof fs.lstatSync)
    const t = listTree(dir, 2)
    expect(t.entries.map((e) => e[0])).toEqual(['locked'])
    expect(t.error).toBeUndefined()
  })

  it('takes the profile, the temp folder\'s termpolis and of3 entries, the agent home, the home\'s app caches and the chunk\'s md5', () => {
    const chunk = path.join(dir, 'lumopolis-world.js')
    fs.writeFileSync(chunk, 'abc')
    for (const n of ['termpolis-world-ud-1', 'of3-x', 'other']) fs.mkdirSync(path.join(dir, n))
    fs.mkdirSync(path.join(dir, 'Library', 'Caches', 'com.github.Electron'), { recursive: true })
    fs.mkdirSync(path.join(dir, 'Library', 'Caches', 'Spotlight'), { recursive: true })
    const s = persistenceSnapshot({ userDataDir: path.join(dir, 'of3-x'), tmp: dir, home: dir, agentHome: path.join(dir, 'other'), chunk }) as any
    expect(s.chunk).toMatchObject({ size: 3, md5: '900150983cd24fb0d6963f7d28e17f72' })
    expect(s.tmp.entries.map((e: unknown[]) => e[0])).toEqual(['of3-x', 'termpolis-world-ud-1'])
    expect(s.home[0].entries.map((e: unknown[]) => e[0])).toEqual(['com.github.Electron'])
    expect(s.userData.dir).toBe(path.join(dir, 'of3-x'))
    expect(s.agentHome.dir).toBe(path.join(dir, 'other'))
    const none = persistenceSnapshot({ tmp: dir, home: dir, chunk: path.join(dir, 'missing.js') }) as any
    expect(none.userData).toBeNull()
    expect(none.agentHome).toBeNull()
    expect(none.chunk.error).toContain('ENOENT')
  })

  it('finds its roots in the run: the temp folder, the home, the agent home and the built chunk', () => {
    expect(rootsNow('/ud', { TERMPOLIS_TEST_AGENT_HOME: '/ah' })).toEqual({ userDataDir: '/ud', tmp: os.tmpdir(), home: os.homedir(), agentHome: '/ah', chunk: path.resolve('out/renderer/assets/lumopolis-world.js') })
    expect(rootsNow().agentHome).toBe(process.env.TERMPOLIS_TEST_AGENT_HOME)
  })
})

describe('the open watch', () => {
  const st = (p: Partial<PaneState>): PaneState => ({ pane: false, opening: true, slow: false, slowLine: false, tryAgain: false, failed: false, ...p })

  it('notes when the slow panel, its line, Try again and a failure first showed, and stops when the pane opens', async () => {
    const c = clock()
    const from = c.now()
    const seq: Array<PaneState | null> = [st({}), null, st({ slow: true }), st({ slow: true, slowLine: true, tryAgain: true, failed: true }), st({ slow: true, slowLine: true, tryAgain: true }), st({ pane: true })]
    const w = await watchOpen(from, STALL_MS, { ...c, state: async () => seq.shift()! })
    expect(w).toEqual({ opened: true, openedAt: 5 * POLL_MS, slowAt: 2 * POLL_MS, slowLineAt: 3 * POLL_MS, tryAgainAt: 3 * POLL_MS, failedAt: 3 * POLL_MS, polls: 6, noAnswer: 1 })
  })

  it('gives up once `until` has passed', async () => {
    const c = clock()
    const w = await watchOpen(c.now(), STALL_MS, { ...c, state: async () => st({}) })
    expect(w.opened).toBe(false)
    expect(w.polls).toBe(STALL_MS / POLL_MS + 1)
  })
})

describe('a stall', () => {
  const watched = (slowLineAt: number | null, tryAgainAt: number | null): OpenWatch => ({ opened: false, openedAt: null, slowAt: slowLineAt, slowLineAt, tryAgainAt, failedAt: null, polls: 81, noAnswer: 0 })

  it('dumps before Try again, then records Try again\'s outcome, then dumps with the page\'s fetches', async () => {
    const c = clock()
    const order: string[] = []
    const lines: string[] = []
    let pressed = false
    let after = 0
    const r = await captureStall(0, watched(10_000, 10_000), {
      ...c,
      // The pane comes on the second look after the press.
      state: async () => {
        const open = pressed && ++after > 1
        return { pane: open, opening: !open, slow: true, slowLine: true, tryAgain: true, failed: false }
      },
      dump: async (label, probes) => { order.push(`${label}:${probes}`) },
      pressTryAgain: async () => { order.push('press'); pressed = true; return true },
      log: (l) => { lines.push(l) },
      write: (name) => { order.push(name) },
    })
    expect(order).toEqual(['hit-r0:false', 'press', 'after-try-r0:true', 'result-r0'])
    expect(r).toMatchObject({ slowShown: true, tryAgain: 'recovered', recoveredInMs: POLL_MS })
    expect(lines).toEqual([`[world-probe] try-again: recovered in ${POLL_MS} ms`])
  })

  it('says so when Try again does not bring the pane, or is not there, and when the product\'s slow panel never showed', async () => {
    const lines: string[] = []
    const base = { state: async () => null, dump: async () => {}, log: (l: string) => { lines.push(l) }, write: () => {} }
    const dead = await captureStall(1, watched(10_000, 10_000), { ...clock(), ...base, pressTryAgain: async () => true })
    expect(dead).toMatchObject({ tryAgain: 'not-recovered', recoveredInMs: null })
    expect(dead.afterTry!.polls).toBe(RECOVER_MS / POLL_MS + 1)
    const gone = await captureStall(1, watched(null, 10_250), { ...clock(), ...base, pressTryAgain: async () => false })
    expect(gone).toMatchObject({ tryAgain: 'no-button', slowShown: false, afterTry: null })
    expect(await captureStall(1, watched(10_000, null), { ...clock(), ...base, pressTryAgain: async () => false })).toMatchObject({ slowShown: false })
    expect(lines).toEqual([
      `[world-probe] try-again: not recovered at ${RECOVER_MS / 1000} s`,
      '[world-probe] PRODUCT: Try again did not bring the pane after a real stall',
      `[world-probe] PRODUCT: a real stall reached ${STALL_MS} ms without the slow line and Try again (slow line never, Try again 10250 ms)`,
      '[world-probe] try-again: no Try again to press',
      '[world-probe] PRODUCT: Try again did not bring the pane after a real stall',
      `[world-probe] PRODUCT: a real stall reached ${STALL_MS} ms without the slow line and Try again (slow line 10000 ms, Try again never)`,
      '[world-probe] try-again: no Try again to press',
      '[world-probe] PRODUCT: Try again did not bring the pane after a real stall',
    ])
  })

  it('fails the test with a message that says what showed and what Try again did', () => {
    const w = watched(10_000, 10_250)
    expect(stallMessage({ retry: 0, watch: w, slowShown: true, tryAgain: 'recovered', recoveredInMs: 750, afterTry: null })).toBe(
      'OF-3 stall captured: no pane by 20 s (slow line 10000 ms, Try again 10250 ms; pressed: recovered in 750 ms)')
    expect(stallMessage({ retry: 0, watch: watched(null, null), slowShown: false, tryAgain: 'no-button', recoveredInMs: null, afterTry: null })).toBe(
      'OF-3 stall captured: no pane by 20 s (slow line never, Try again never; pressed: no-button)')
  })
})

describe('the OF-3 capture, on', () => {
  const ctx = (d: ReturnType<typeof deps>, retry: number, page = pageDouble(), app = appDouble(), cdp = cdpDouble()) => ({
    ctx: { app, page, userDataDir: dir, clicked: d.now(), retry, cdp: async () => cdp, onStall: vi.fn() },
    page, app, cdp,
  })

  it('adds a net-log per launch and attaches to the main process', async () => {
    const d = deps()
    const probe = createWorldProbe(ON, d)
    expect(probe.on).toBe(true)
    const args = probe.launchArgs()
    expect(args[0]).toMatch(/^--log-net-log=.*netlog-\d+-1-\d+\.json$/)
    expect(args[1]).toBe('--net-log-capture-mode=Everything')
    expect(probe.launchArgs()[0]).toMatch(/netlog-\d+-2-/)
    const app = appDouble()
    await probe.attach(app)
    expect(app.calls).toEqual(['attachMainIn'])
  })

  it('on a healthy open: records the open and its snapshot, runs the spec\'s own wait, asks for no CDP, and keeps no net-log', async () => {
    const d = deps()
    const probe = createWorldProbe(ON, d)
    const [netlog] = probe.launchArgs()
    const file = netlog.slice('--log-net-log='.length)
    fs.writeFileSync(file, '{}')
    paneDom('open')
    const { ctx: c } = ctx(d, 0)
    const cdp = vi.fn()
    const wait = vi.fn(async () => {})
    await probe.waitForPane(wait, { ...c, cdp })
    expect(wait).toHaveBeenCalledTimes(1)
    expect(cdp).not.toHaveBeenCalled()
    expect(c.onStall).not.toHaveBeenCalled()
    expect(read(d.dir, 'open-r0').watch).toMatchObject({ opened: true, openedAt: 0 })
    expect(read(d.dir, 'open-r0').snapshot.userData.dir).toBe(dir)
    await probe.finish(0, vi.fn())
    expect(fs.existsSync(file)).toBe(false)
    expect(files(d.dir).filter((f) => f.startsWith('netlog'))).toEqual([])
  })

  it('on a stall: dumps (parsed scripts, debugger off again), presses Try again, fetches, keeps the net-log and fails the test', async () => {
    const lines: string[] = []
    const d = deps(clock(), lines)
    const probe = createWorldProbe(ON, d)
    const [netlog] = probe.launchArgs()
    fs.writeFileSync(netlog.slice('--log-net-log='.length), '{}')
    paneDom('slow-recovers')
    const { ctx: c, page, cdp } = ctx(d, 0)
    const wait = vi.fn(async () => {})
    await expect(probe.waitForPane(wait, c)).rejects.toThrow(/^OF-3 stall captured: no pane by 20 s \(slow line 0 ms, Try again 0 ms; pressed: recovered in 0 ms\)$/)
    expect(wait).not.toHaveBeenCalled()
    expect(c.onStall).toHaveBeenCalledTimes(1)
    expect(cdp.sent).toEqual(['Debugger.enable', 'Debugger.disable'])
    expect(cdp.detached).toBe(true)
    expect(page.calls.indexOf('pressTryAgainIn')).toBeGreaterThan(page.calls.indexOf('pageFactsIn'))
    expect(page.calls.indexOf('pageProbesIn')).toBeGreaterThan(page.calls.indexOf('pressTryAgainIn'))
    const hit = read(d.dir, 'hit-r0')
    expect(hit.parsed).toEqual(['index-abc.js'])
    expect(hit.main).toEqual({ log: null, metrics: null })
    expect(hit.page).toMatchObject({ slow: true, tryAgain: true })
    expect(hit.probes).toBeUndefined()
    expect(read(d.dir, 'after-try-r0').probes.chunk.got).toEqual({ status: 200, bytes: 7 })
    expect(read(d.dir, 'result-r0')).toMatchObject({ tryAgain: 'recovered', slowShown: true })
    expect(lines).toEqual(['[world-probe] dump hit-r0', '[world-probe] try-again: recovered in 0 ms', '[world-probe] dump after-try-r0'])
    const extra = vi.fn()
    await probe.finish(0, extra)
    expect(extra).not.toHaveBeenCalled()
    expect(files(d.dir).filter((f) => f.startsWith('netlog'))).toHaveLength(1)
  })

  it('a page that does not answer counts as a held pane, and its Try again as not there', async () => {
    const d = deps()
    const probe = createWorldProbe(ON, d)
    const silent = { evaluate: async () => { throw new Error('Target closed') } } as unknown as PageLike
    const { ctx: c } = ctx(d, 0, silent as never)
    await expect(probe.waitForPane(async () => {}, c)).rejects.toThrow('pressed: no-button')
    expect(read(d.dir, 'open-r0').watch).toMatchObject({ opened: false, noAnswer: STALL_MS / POLL_MS + 1 })
  })

  it('after a retry that stalled as its first try did: one extra launch, its result recorded, and a failed one said', async () => {
    const lines: string[] = []
    const d = deps(clock(), lines)
    fs.mkdirSync(d.dir, { recursive: true })
    fs.writeFileSync(path.join(d.dir, 'hit-r0-1.json'), '{}')
    paneDom('slow')
    const probe = createWorldProbe(ON, d)
    await expect(probe.waitForPane(async () => {}, ctx(d, 1).ctx)).rejects.toThrow('not-recovered')
    const opened: OpenWatch = { opened: true, openedAt: 4200, slowAt: null, slowLineAt: null, tryAgainAt: null, failedAt: null, polls: 17, noAnswer: 0 }
    const extra = vi.fn(async (p) => { expect(p).toBe(probe); return { watch: opened, snapshot: { tmp: 'fresh' } } })
    await probe.finish(1, extra)
    expect(extra).toHaveBeenCalledTimes(1)
    expect(read(d.dir, 'extra-r1')).toEqual({ watch: opened, snapshot: { tmp: 'fresh' } })
    await probe.finish(1, async () => ({ watch: { ...opened, opened: false, openedAt: null }, snapshot: {} }))
    await probe.finish(1, async () => { throw new Error('launch failed') })
    expect(lines.filter((l) => l.includes('extra launch'))).toEqual([
      '[world-probe] extra launch (new HOME, TMPDIR, agent home and project; same build): opened in 4200 ms',
      '[world-probe] extra launch (new HOME, TMPDIR, agent home and project; same build): stalled too',
      '[world-probe] extra launch failed: Error: launch failed',
    ])
  })

  it('no extra launch for a first try, or a retry whose first try did not stall', async () => {
    const d = deps()
    paneDom('held')
    const probe = createWorldProbe(ON, d)
    await expect(probe.waitForPane(async () => {}, ctx(d, 1).ctx)).rejects.toThrow('OF-3 stall captured')
    const extra = vi.fn()
    await probe.finish(1, extra)
    await probe.finish(0, extra)
    expect(extra).not.toHaveBeenCalled()
  })

  it('watches another launch\'s page on request', async () => {
    const d = deps()
    paneDom('open')
    const probe = createWorldProbe(ON, d)
    expect(await probe.watch(pageDouble(), d.now(), 60_000)).toMatchObject({ opened: true, polls: 1 })
  })
})

describe('the real clock, sleep, log and roots', () => {
  it('are the process\'s own', async () => {
    const r = realDeps()
    expect(r.dir).toBe(path.resolve('test-results/world-probe'))
    expect(Math.abs(r.now() - Date.now())).toBeLessThan(1000)
    await r.sleep(1)
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    r.log('[world-probe] x')
    expect(log).toHaveBeenCalledWith('[world-probe] x')
    expect(r.roots('/ud').userDataDir).toBe('/ud')
  })

  it('back createWorldProbe when no deps are given', () => {
    expect(createWorldProbe({}).on).toBe(false)
    expect(createWorldProbe().on).toBe(probeOn())
  })
})
