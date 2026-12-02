/**
 * TERMQUERY gate 2, typing echo: how long a key takes to come back, base against head, per OS.
 *
 * A raw-mode program echoes every byte it reads. The renderer sends a key with writeToTerminal (the direct typing line
 * on Windows, the pty host's, where head's model also runs; through main elsewhere) and times it until the echo reaches
 * the renderer for that terminal (onTerminalDataFor, the pane's own feed). The next key goes 30 ms after the echo, a fast
 * typist. 20 keys warm the path; 200 are timed. A line holds each letter once ('a'..'z', then a new line), so a key's echo
 * is the first time its letter arrives after it was sent.
 *
 * It prints "[termquery echo] {os, echoMs: {n, p50, p95, max}, lost}" and asserts every key came back. The gate is across
 * copies: head's median p95 may exceed base's median p95 by no more than base's own spread (max minus min of its p95s).
 */
import { test, expect } from '@playwright/test'
import fs from 'fs'
import { quitApp } from './helpers/launch'
import { launchTq, addTerminal, runNode, outputOf, writeTo, stats, type TqApp } from './helpers/termquery'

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

test.describe.serial('typing echo', () => {
  test.setTimeout(300_000)
  let tq: TqApp

  test.beforeAll(async () => { tq = await launchTq('termpolis-tqecho-', { 'echo.cjs': ECHO }) })
  test.afterAll(async () => {
    await quitApp(tq.app)
    try { fs.rmSync(tq.dir, { recursive: true, force: true }) } catch { /* ignore */ }
  })

  test('a key comes back: p50 and p95, base against head', async () => {
    const { page, dir } = tq
    const id = await addTerminal(page, 'Echo')
    await page.waitForTimeout(4000) // the shell's prompt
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
            // Only this key's own timeout. An earlier key's timer, firing while this one is in flight, once dropped
            // this key's waiter: its echo was then ignored, its promise was held by nothing and collected, and
            // Playwright reported that as "Execution context was destroyed".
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

    // A line a key per letter: start each run at 'a' on a fresh line.
    await type(26)
    const ms = await type(208)
    await writeTo(page, id, '\x04')
    await expect.poll(() => outputOf(page, id), { timeout: 30_000 }).toContain('ECHO-DONE')

    const timed = ms.slice(8) // the first 8 of the second run warm it too: 200 timed keys
    const line = { os: process.platform, echoMs: stats(timed.filter((x) => x >= 0)), lost: timed.filter((x) => x < 0).length }
    console.log(`[termquery echo] ${JSON.stringify(line)}`)
    expect(line.lost).toBe(0)
    expect(line.echoMs.n).toBe(200)
  })
})
