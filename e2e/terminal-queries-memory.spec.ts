/**
 * TERMQUERY gate 3, memory: what 20 hidden worker terminals cost in the processes that hold their ptys and models, base
 * against head, per OS.
 *
 * At head each terminal has one answer model, an @xterm/headless screen with scrollback 0 (terminalAnswerer.ts; the
 * answers read only the visible screen's cursor, modes and colours, never history), in the pty host on Windows and in
 * the answer host elsewhere. The workers are what a swarm's are: real ptys with no pane (terminal:create, never added to
 * the sidebar), each writing 1 MiB of mixed output so every model has parsed a screenful many times over.
 *
 * Memory is Electron's own account of its processes (app.getAppMetrics, working set in KiB): main ("Browser"), the pty
 * host (utility "termpolis-pty", Windows) and the answer host (utility "termpolis-answers", head only), each the median of
 * 5 samples a second apart, before the workers and after them. It prints "[termquery memory] {...}" in MiB and asserts
 * only that the 20 workers ran.
 */
import { test, expect } from '@playwright/test'
import path from 'path'
import fs from 'fs'
import os from 'os'
import { quitApp } from './helpers/launch'
import { MIXED_BLOCK, launchTq, appMetrics, isUtility, outputOf, quoted, type TqApp } from './helpers/termquery'

const CHATTER = MIXED_BLOCK + String.raw`
for (let n = 0; n < 16; n++) process.stdout.write(block(n))
process.stdout.write(E + '[0m\r\nCHATTER-' + 'DONE\r\n')
`

const WORKERS = 20
const median = (xs: number[]): number => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)] ?? 0 }
const mib = (kib: number): number => Math.round((kib / 1024) * 10) / 10

test.describe.serial('hidden worker terminals: memory', () => {
  test.setTimeout(300_000)
  let tq: TqApp
  const ids: string[] = []

  test.beforeAll(async () => { tq = await launchTq('termpolis-tqmem-', { 'chatter.cjs': CHATTER }) })
  test.afterAll(async () => {
    for (const id of ids) await tq.page.evaluate((id) => (window as any).termpolis.killTerminal(id), id).catch(() => {})
    await quitApp(tq.app)
    try { fs.rmSync(tq.dir, { recursive: true, force: true }) } catch { /* ignore */ }
  })

  test('20 hidden workers: main, pty host and answer host RSS, base against head', async () => {
    const { app, page, dir } = tq
    const sample = async (): Promise<{ main: number; ptyHost: number; answerHost: number }> => {
      const runs: Array<{ main: number; ptyHost: number; answerHost: number }> = []
      for (let i = 0; i < 5; i++) {
        const ms = await appMetrics(app)
        const ws = (f: (m: (typeof ms)[number]) => boolean): number => ms.filter(f).reduce((a, m) => a + m.ws, 0)
        runs.push({
          main: ws((m) => m.type === 'Browser'),
          ptyHost: ws((m) => isUtility(m, 'termpolis-pty')),
          answerHost: ws((m) => isUtility(m, 'termpolis-answers')),
        })
        await page.waitForTimeout(1000)
      }
      return { main: median(runs.map((r) => r.main)), ptyHost: median(runs.map((r) => r.ptyHost)), answerHost: median(runs.map((r) => r.answerHost)) }
    }

    await page.waitForTimeout(3000)
    const before = await sample()

    const shell = process.platform === 'win32' ? 'powershell' : 'bash'
    for (let i = 0; i < WORKERS; i++) {
      const id = `tqmem-worker-${i}`
      const r = await page.evaluate(({ id, shell, cwd }) => (window as any).termpolis.createTerminal(id, shell, cwd), { id, shell, cwd: os.tmpdir() })
      expect(r && r.success, `worker ${i} started`).toBe(true)
      ids.push(id)
    }
    await page.waitForTimeout(5000) // the shells' prompts
    const cmd = `node ${quoted(path.join(dir, 'chatter.cjs'))}\r`
    for (const id of ids) await page.evaluate(({ id, cmd }) => (window as any).termpolis.writeToTerminal(id, cmd), { id, cmd })
    for (const id of ids) await expect.poll(() => outputOf(page, id), { timeout: 120_000 }).toContain('CHATTER-DONE')
    await page.waitForTimeout(3000)
    const after = await sample()

    const line = {
      os: process.platform,
      workers: ids.length,
      beforeMiB: { main: mib(before.main), ptyHost: mib(before.ptyHost), answerHost: mib(before.answerHost) },
      afterMiB: { main: mib(after.main), ptyHost: mib(after.ptyHost), answerHost: mib(after.answerHost) },
      totalAfterMiB: mib(after.main + after.ptyHost + after.answerHost),
      deltaMiB: mib(after.main + after.ptyHost + after.answerHost - before.main - before.ptyHost - before.answerHost),
    }
    console.log(`[termquery memory] ${JSON.stringify(line)}`)
    expect(ids.length).toBe(WORKERS)
    // The host this build answers queries in is measured, not read as 0: the pty host on Windows, and on macOS and
    // Linux the answer host when the build has one (head; base has none). The same spec runs at base and head.
    const host = process.platform === 'win32' ? 'ptyHost' : fs.existsSync(path.resolve('out/main/answerHost.js')) ? 'answerHost' : null
    if (host) {
      expect(before[host], `${host} working set before`).toBeGreaterThan(0)
      expect(after[host], `${host} working set after`).toBeGreaterThan(0)
    }
  })
})
