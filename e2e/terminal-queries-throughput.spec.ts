/**
 * TERMQUERY gate 1, throughput: how long one 50 MiB stream of mixed output takes to drain, base against head, per OS.
 *
 * At head every byte a terminal writes also goes through its answer model (in the pty host on Windows, in the answer
 * host on the others), so the question is whether that costs the stream anything. The emitter writes 50 MiB of mixed
 * output (MIXED_BLOCK: colour, cursor moves, long wrapping lines) with backpressure, as `cat` would, then clears, writes a
 * sentinel and asks one ESC[6n. The stream has drained when BOTH the pane's xterm holds the sentinel AND the query is
 * answered (at base the pane answers it, at head the model does), so drainMs = the later of the two, from the emitter's
 * first write. A 5 MiB run first warms the path; only the 50 MiB run counts.
 *
 * It prints "[termquery throughput] {...}" and asserts only that the run was a run (sentinel seen, query answered once).
 * The gate is across copies: the median drainMs of head's copies over the median of base's, per OS, at most 1.05.
 * Every clock is the same machine's wall clock (the emitter's Date.now and the renderer's).
 */
import { test, expect } from '@playwright/test'
import path from 'path'
import fs from 'fs'
import { quitApp } from './helpers/launch'
import { MIXED_BLOCK, launchTq, addTerminal, runNode, writeTo, readJson, cpuOf, cpuDelta, diagWindow, type TqApp } from './helpers/termquery'

const EMITTER = MIXED_BLOCK + String.raw`
const fs = require('fs')
const [out, mib] = [process.argv[2], Number(process.argv[3])]
const total = mib * 1024 * 1024
const blocks = []
for (let n = 0; n < 16; n++) blocks.push(block(n))
let buf = ''
let replies = 0
let cprAt = 0
let sent = 0
let wroteAt = 0
let n = 0
process.stdin.setRawMode(true)
process.stdin.resume()
process.stdin.on('data', (d) => {
  buf += d.toString('latin1')
  let m
  while ((m = /\x1b\[\d+;\d+R/.exec(buf))) {
    buf = buf.slice(m.index + m[0].length)
    replies++
    if (!cprAt) cprAt = Date.now()
  }
  if (buf.includes('x')) {
    fs.writeFileSync(out, JSON.stringify({ t0, wroteAt, cprAt, replies, bytes: sent }))
    process.exit(0)
  }
})
const t0 = Date.now()
function pump() {
  while (sent < total) {
    const b = blocks[n++ % blocks.length]
    sent += Buffer.byteLength(b)
    if (!process.stdout.write(b)) { process.stdout.once('drain', pump); return }
  }
  wroteAt = Date.now()
  process.stdout.write(E + '[0m' + E + '[2J' + E + '[H' + 'DRAIN-' + 'SENTINEL' + E + '[6n')
}
pump()
`

interface EmitResult { t0: number; wroteAt: number; cprAt: number; replies: number; bytes: number }

test.describe.serial('terminal output throughput', () => {
  test.setTimeout(900_000)
  let tq: TqApp

  test.beforeAll(async () => { tq = await launchTq('termpolis-tqthru-', { 'emitter.cjs': EMITTER }) })
  test.afterAll(async () => {
    await quitApp(tq.app)
    try { fs.rmSync(tq.dir, { recursive: true, force: true }) } catch { /* ignore */ }
  })

  test('50 MiB of mixed output drains, base against head', async () => {
    const { page, dir } = tq
    const id = await addTerminal(page, 'Emitter')
    await page.waitForTimeout(4000) // the shell's prompt

    /** One run: the time the pane's xterm first holds the sentinel, and what the emitter recorded. */
    const drain = async (mib: number, out: string): Promise<{ paneAt: number; r: EmitResult }> => {
      const seen = page.evaluate((id) => new Promise<number>((resolve, reject) => {
        const read = (window as any).__termpolis_cursor_line as (id: string) => string
        const until = Date.now() + 600_000
        // The last run's sentinel may still be on the cursor line (the prompt follows it there): it counts only once the
        // line has been without it, which this run's output makes it for the whole 50 MiB.
        let armed = false
        const tick = (): void => {
          const has = read(id).includes('DRAIN-SENTINEL')
          if (!has) armed = true
          if (has && armed) resolve(Date.now())
          else if (Date.now() > until) reject(new Error('sentinel never reached the pane'))
          else setTimeout(tick, 2)
        }
        tick()
      }), id)
      await runNode(page, id, dir, 'emitter.cjs', path.join(dir, out), mib)
      const paneAt = await seen
      // The answer, then a moment for any second one, then the emitter writes its record and exits.
      await page.waitForTimeout(1500)
      await writeTo(page, id, 'x')
      await expect.poll(() => fs.existsSync(path.join(dir, out)), { timeout: 600_000 }).toBe(true)
      const r = readJson<EmitResult>(path.join(dir, out))
      await page.waitForTimeout(1500) // the prompt again
      await writeTo(page, id, 'clear\r')
      await page.waitForTimeout(1500)
      return { paneAt, r }
    }

    await drain(5, 'warm.json')
    const cpu0 = await cpuOf(tq.app)
    const { paneAt, r } = await drain(50, 'run.json')
    const cpu1 = await cpuOf(tq.app)
    const line = {
      os: process.platform,
      bytes: r.bytes,
      drainMs: Math.max(paneAt, r.cprAt) - r.t0,
      paneMs: paneAt - r.t0,
      cprMs: r.cprAt - r.t0,
      writeMs: r.wroteAt - r.t0,
      replies: r.replies,
    }
    console.log(`[termquery throughput] ${JSON.stringify(line)}`)
    await new Promise((res) => setTimeout(res, 500))
    const end = Math.max(paneAt, r.cprAt)
    console.log(`[termquery diag] ${JSON.stringify({ os: process.platform, drainMs: line.drainMs, writeMs: line.writeMs, cpuSecIncl6s: cpuDelta(cpu0, cpu1), procs: diagWindow(dir, r.t0, end) })}`)
    expect(r.bytes).toBeGreaterThanOrEqual(50 * 1024 * 1024)
    expect(r.cprAt).toBeGreaterThan(0)
    expect(r.replies).toBe(1)
  })
})
