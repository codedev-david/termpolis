/**
 * SRCSTALL, typing under SHED: how long a key takes to come back while the event-loop governor sheds and a repository
 * the terminal sits in keeps changing, base against head.
 *
 * Under SHED the watch gates hold every change. Head lets a held change run once SHED_WATCH_CAP_MS after its first event
 * (watchGuard.ts), so while SHED lasts the git dot's repository is re-read every few seconds instead of not at all; this
 * spec measures what that costs the person typing. SHED is put on through the test-only hook (shedTestHook.ts,
 * NODE_ENV=test and TERMPOLIS_TEST_FORCE_SHED=1 only): stalling the loop to get there would be the very thing measured.
 *
 * The terminal is opened in a fresh git repository and runs a raw-mode echo program (terminal-queries-echo.spec.ts's
 * method: each key sent with writeToTerminal and timed until its echo reaches the renderer for that terminal, the next
 * 30 ms after; 26 + 8 keys warm, 200 timed). While the keys are typed, main writes a file of the repository every
 * WRITE_EVERY_MS. Main's git:tree-changed sends during the typing are counted: on head they are the capped runs, on
 * base (held until SHED ends) there are none.
 *
 * It prints "[shed echo] {os, echoMs: {n, p50, p95, max}, lost, sendsWhileTyping, shedHeld}" and asserts every key
 * came back. The gate is across copies, base against head, pre-registered in the ledger.
 */
import path from 'path'
import fs from 'fs'
import { test, expect, type ElectronApplication } from '@playwright/test'
import { quitApp } from './helpers/launch'
import { launchTq, runNode, outputOf, writeTo, stats, type TqApp } from './helpers/termquery'
import { makeRepo, createTerminal, removeDirs } from './helpers/world'

const ECHO = String.raw`
process.stdin.setRawMode(true)
process.stdin.resume()
process.stdin.on('data', (d) => {
  const s = d.toString('latin1')
  if (s.includes('\x04')) { process.stdout.write('\r\nECHO-' + 'DONE\r\n'); process.exit(0) }
  process.stdout.write(s.includes('z') ? s + '\r\n' : s)
})
process.stdout.write('ECHO-' + 'READY\r\n')
`

/** A file of the repository is written this often while the keys are typed. */
const WRITE_EVERY_MS = 400

type Glob = {
  __seSends?: number[]
  __seWriter?: ReturnType<typeof setInterval>
  __termpolisTestForceShed?: (on: unknown) => boolean
}

/** Counts main's git:tree-changed sends (performance.now() of each). */
const recordSends = (app: ElectronApplication): Promise<void> =>
  app.evaluate(({ BrowserWindow }) => {
    const g = globalThis as unknown as Glob
    g.__seSends = []
    for (const win of BrowserWindow.getAllWindows()) {
      const wc = win.webContents
      const send = wc.send.bind(wc)
      wc.send = (channel: string, ...args: unknown[]) => {
        if (channel === 'git:tree-changed') g.__seSends!.push(performance.now())
        return send(channel, ...args)
      }
    }
  })

const sends = (app: ElectronApplication): Promise<number> =>
  app.evaluate(() => (globalThis as unknown as Glob).__seSends?.length ?? 0)

/** Writes `file` in main, once now and then (with `everyMs`) every so often until stopWriter. */
const writeInMain = (app: ElectronApplication, file: string, everyMs = 0): Promise<void> =>
  app.evaluate((_e, [f, ms]) => {
    const g = globalThis as unknown as Glob
    const fsm = process.getBuiltinModule('node:fs') as typeof import('node:fs')
    let n = 0
    const write = (): void => { try { fsm.writeFileSync(f, `export const n = ${n++}\n`) } catch { /* the test ends it */ } }
    write()
    if (ms > 0) g.__seWriter = setInterval(write, ms)
  }, [file, everyMs] as const)

const stopWriter = (app: ElectronApplication): Promise<void> =>
  app.evaluate(() => { const g = globalThis as unknown as Glob; if (g.__seWriter) clearInterval(g.__seWriter); g.__seWriter = undefined })

/** The forced-SHED hook: true when the call changed the state. Null when the build has no hook. */
const forceShed = (app: ElectronApplication, on: boolean): Promise<boolean | null> =>
  app.evaluate((_e, v) => (globalThis as unknown as Glob).__termpolisTestForceShed?.(v) ?? null, on)

test.describe.serial('typing under SHED', () => {
  test.setTimeout(300_000)
  let tq: TqApp
  let repo = ''

  test.beforeAll(async () => {
    repo = makeRepo('shedecho', { 'src/a.ts': 'export const n = 0\n' })
    tq = await launchTq('termpolis-shedecho-', { 'echo.cjs': ECHO }, { TERMPOLIS_TEST_FORCE_SHED: '1' })
  })
  test.afterAll(async () => {
    await quitApp(tq.app)
    try { fs.rmSync(tq.dir, { recursive: true, force: true }) } catch { /* ignore */ }
    removeDirs([repo])
  })

  test('a key comes back while SHED holds the repository\'s changes: p50 and p95, base against head', async () => {
    const { app, page, dir } = tq
    const before = await page.evaluate(() => ((window as any).__termpolis_test_state?.()?.terminals || []).length)
    await createTerminal(page, 'ShedEcho', repo)
    await expect.poll(() => page.evaluate(() => ((window as any).__termpolis_test_state?.()?.terminals || []).length), { timeout: 20_000 }).toBe(before + 1)
    const id = await page.evaluate(() => { const ts = (window as any).__termpolis_test_state().terminals; return ts[ts.length - 1].id as string })
    await page.waitForTimeout(4000) // the shell's prompt

    // The git dot watches the repository: a write reaches the renderer before SHED.
    await recordSends(app)
    const file = path.join(repo, 'src', 'a.ts')
    await expect.poll(async () => { await writeInMain(app, file); return sends(app) }, { timeout: 30_000, intervals: [2500] }).toBeGreaterThan(0)

    expect(await forceShed(app, true), 'the forced-SHED hook is installed and SHED was off').toBe(true)
    await runNode(page, id, dir, 'echo.cjs')
    await expect.poll(() => outputOf(page, id), { timeout: 30_000 }).toContain('ECHO-READY')
    await page.waitForTimeout(500)

    const type = (n: number): Promise<number[]> => page.evaluate(async ({ id, n }) => {
      const api = (window as any).termpolis
      let want: { ch: string; done: (at: number) => void } | null = null
      let since = ''
      const off = api.onTerminalDataFor(id, (_id: string, data: string) => {
        if (!want) return
        since += data
        if (since.includes(want.ch)) { const w = want; want = null; w.done(performance.now()) }
      })
      const ms: number[] = []
      try {
        for (let i = 0; i < n; i++) {
          const ch = String.fromCharCode(97 + (i % 26))
          since = ''
          const back = new Promise<number>((resolve) => {
            const w = { ch, done: resolve }
            want = w
            setTimeout(() => { if (want === w) { want = null; resolve(-1) } }, 5000)
          })
          const t0 = performance.now()
          api.writeToTerminal(id, ch)
          const at = await back
          ms.push(at < 0 ? -1 : at - t0)
          await new Promise((r) => setTimeout(r, 30))
        }
      } finally {
        off()
      }
      return ms
    }, { id, n })

    await type(26)
    const s0 = await sends(app)
    await writeInMain(app, file, WRITE_EVERY_MS)
    const ms = await type(208)
    await stopWriter(app)
    const sendsWhileTyping = (await sends(app)) - s0
    // SHED stayed on through the typing when turning it off now changes the state.
    const shedHeld = (await forceShed(app, false)) === true
    await writeTo(page, id, '\x04')
    await expect.poll(() => outputOf(page, id), { timeout: 30_000 }).toContain('ECHO-DONE')

    const timed = ms.slice(8)
    const line = { os: process.platform, echoMs: stats(timed.filter((x) => x >= 0)), lost: timed.filter((x) => x < 0).length, sendsWhileTyping, shedHeld }
    console.log(`[shed echo] ${JSON.stringify(line)}`)
    expect(line.lost).toBe(0)
    expect(line.echoMs.n).toBe(200)
  })
})
