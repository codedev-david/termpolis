/**
 * TERMQUERY outage soak: typing echo in one terminal while another floods, with the answer host down, base against head.
 *
 * At head, while no answer host is up, main answers its terminals from in-process models (answerHostClient.ts, main's
 * fallback, paced so every piece of output waits for a round: answerPace.ts, setPaceYieldAlways). The question is what
 * that costs the user's keys. Both terminals open in main on every OS (TERMPOLIS_NO_PTY_HOST=1, so on Windows too), base
 * and head alike. At head the host is killed until its restart waits 30 s (failures in a row wait 0, 1, 2, 4, 8, 16, then
 * 30 s), so the whole measurement runs on the fallback; base has no host, and runs the same rounds unkilled.
 *
 * A round: the flooder writes 8 MiB of mixed output (MIXED_BLOCK) with backpressure, then a sentinel and one ESC[6n; while
 * it runs, keys go to the echo program in the other terminal, one 30 ms after the last came back, each timed until its
 * echo reaches the renderer. Rounds repeat until 200 keys were timed during floods (at most 8 rounds, each started within
 * 20 s of the last kill); no key is typed once a round's sentinel reached the renderer.
 *
 * It prints "[termquery outage] {os, head, echoMs: {n, p50, p95, max}, lost, rounds, replies, hostDown, cpu}" and asserts
 * every key came back, and each flood's query was answered exactly once. The gate is across copies: head's median p95
 * over base's median p95, per OS, at most 1.05.
 */
import { test, expect } from '@playwright/test'
import path from 'path'
import fs from 'fs'
import { quitApp } from './helpers/launch'
import { MIXED_BLOCK, launchTq, addTerminal, runNode, outputOf, writeTo, readJson, utilityPid, stats, cpuMeter, type TqApp } from './helpers/termquery'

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

/** 'g': one 8 MiB flood, then the sentinel and ESC[6n; 'q': its record, then exit. */
const FLOOD = MIXED_BLOCK + String.raw`
const fs = require('fs')
const out = process.argv[2]
const total = 8 * 1024 * 1024
const blocks = []
for (let n = 0; n < 16; n++) blocks.push(block(n))
const rec = { rounds: 0, replies: [] }
let buf = ''
let sent = 0
let k = 0
let round = 0
process.stdin.setRawMode(true)
process.stdin.resume()
process.stdin.on('data', (d) => {
  buf += d.toString('latin1')
  let m
  while ((m = /\x1b\[\d+;\d+R/.exec(buf))) { buf = buf.slice(m.index + m[0].length); rec.replies[round - 1] = (rec.replies[round - 1] || 0) + 1 }
  while (buf.includes('g')) { buf = buf.replace('g', ''); round++; rec.rounds = round; rec.replies[round - 1] = 0; sent = 0; pump() }
  if (buf.includes('q')) { fs.writeFileSync(out, JSON.stringify(rec)); process.exit(0) }
})
function pump() {
  while (sent < total) {
    const b = blocks[k++ % blocks.length]
    sent += Buffer.byteLength(b)
    if (!process.stdout.write(b)) { process.stdout.once('drain', pump); return }
  }
  process.stdout.write(E + '[0m' + E + '[2J' + E + '[H' + 'FLOOD-' + 'SENTINEL-' + round + E + '[6n')
}
process.stdout.write('FLOOD-' + 'READY\r\n')
`

test.describe.serial('typing echo while another terminal floods, the answer host down', () => {
  test.setTimeout(600_000)
  let tq: TqApp

  test.beforeAll(async () => {
    tq = await launchTq('termpolis-tqoutage-', { 'echo.cjs': ECHO, 'flood.cjs': FLOOD }, { TERMPOLIS_NO_PTY_HOST: '1' })
  })
  test.afterAll(async () => {
    await quitApp(tq.app)
    try { fs.rmSync(tq.dir, { recursive: true, force: true }) } catch { /* ignore */ }
  })

  test('echo p50 and p95 during 8 MiB floods, base against head', async () => {
    const { app, page, dir } = tq
    const echoId = await addTerminal(page, 'Echo')
    const floodId = await addTerminal(page, 'Flood')
    await page.waitForTimeout(4000) // the shells' prompts
    await runNode(page, echoId, dir, 'echo.cjs')
    const out = path.join(dir, 'flood.json')
    await runNode(page, floodId, dir, 'flood.cjs', out)
    await expect.poll(() => outputOf(page, echoId), { timeout: 30_000 }).toContain('ECHO-READY')
    await expect.poll(() => outputOf(page, floodId), { timeout: 30_000 }).toContain('FLOOD-READY')
    await page.waitForTimeout(500)

    /** Types keys into the echo terminal, timing each; with `round`, sends the flooder 'g' first and stops once that
     *  round's sentinel reached the renderer (or after `max` keys). */
    const type = (max: number, round: number): Promise<{ ms: number[]; floodMs: number }> => page.evaluate(async ({ echoId, floodId, max, round }) => {
      const api = (window as any).termpolis
      let want: { ch: string; done: (at: number) => void } | null = null
      let since = ''
      let flooding = round > 0
      let tail = ''
      const t0 = performance.now()
      let floodMs = 0
      const offE = api.onTerminalDataFor(echoId, (_id: string, data: string) => {
        if (!want) return
        since += data
        if (since.includes(want.ch)) { const w = want; want = null; w.done(performance.now()) }
      })
      const offF = api.onTerminalDataFor(floodId, (_id: string, data: string) => {
        if (!flooding) return
        tail = (tail + data).slice(-64)
        if (tail.includes(`FLOOD-SENTINEL-${round}`)) { flooding = false; floodMs = performance.now() - t0 }
      })
      const ms: number[] = []
      try {
        if (round > 0) api.writeToTerminal(floodId, 'g')
        for (let i = 0; i < max && (round === 0 || flooding); i++) {
          const ch = String.fromCharCode(97 + (i % 26))
          since = ''
          const back = new Promise<number>((resolve) => {
            const w = { ch, done: resolve }
            want = w
            setTimeout(() => { if (want === w) { want = null; resolve(-1) } }, 5000)
          })
          const s0 = performance.now()
          api.writeToTerminal(echoId, ch)
          const at = await back
          ms.push(at < 0 ? -1 : at - s0)
          await new Promise((r) => setTimeout(r, 30))
        }
        // Each round's flood drains before the next starts.
        const until = performance.now() + 120_000
        while (flooding && performance.now() < until) await new Promise((r) => setTimeout(r, 20))
      } finally {
        offE()
        offF()
      }
      return { ms, floodMs }
    }, { echoId, floodId, max, round })

    // Warm the echo path, then a line per letter from 'a' again (a round's keys start at 'a' on a fresh line).
    await type(26, 0)

    // Head: kill the answer host until its next restart waits 30 s. Base has none.
    const head = (await utilityPid(app, 'termpolis-answers')) > 0
    let kills = 0
    if (head) {
      for (; kills < 7; kills++) {
        const pid = await utilityPid(app, 'termpolis-answers')
        expect(pid, `the answer host is up for kill ${kills + 1}`).toBeGreaterThan(0)
        await app.evaluate((_e, pid) => { process.kill(pid, 'SIGKILL') }, pid)
        await expect.poll(() => utilityPid(app, 'termpolis-answers'), { timeout: 10_000 }).not.toBe(pid)
        if (kills < 6) await expect.poll(() => utilityPid(app, 'termpolis-answers'), { timeout: 40_000, intervals: [100] }).toBeGreaterThan(0)
      }
      expect(await utilityPid(app, 'termpolis-answers')).toBe(0)
    }
    const downAt = Date.now()

    const meter = cpuMeter(app)
    await meter.start()
    const timed: number[] = []
    const floods: number[] = []
    let rounds = 0
    // A round starts only within 20 s of the last kill, so (floods of a few seconds) all of it runs in the 30 s outage.
    while (timed.length < 200 && rounds < 8 && Date.now() - downAt < 20_000) {
      rounds++
      const r = await type(200 - timed.length, rounds)
      timed.push(...r.ms)
      floods.push(Math.round(r.floodMs))
    }
    const cpu = await meter.stop()
    const downMs = Date.now() - downAt
    const hostDown = head ? (await utilityPid(app, 'termpolis-answers')) === 0 : null

    await writeTo(page, echoId, '\x04')
    await expect.poll(() => outputOf(page, echoId), { timeout: 30_000 }).toContain('ECHO-DONE')
    await writeTo(page, floodId, 'q')
    await expect.poll(() => fs.existsSync(out), { timeout: 60_000 }).toBe(true)
    const rec = readJson<{ rounds: number; replies: number[] }>(out)

    const line = {
      os: process.platform,
      head,
      kills,
      echoMs: stats(timed.filter((x) => x >= 0)),
      lost: timed.filter((x) => x < 0).length,
      rounds,
      floodMs: floods,
      replies: rec.replies,
      hostDown,
      downMs,
      cpu,
    }
    console.log(`[termquery outage] ${JSON.stringify(line)}`)
    expect(line.lost).toBe(0)
    expect(line.echoMs.n).toBeGreaterThanOrEqual(50)
    expect(rec.rounds).toBe(rounds)
    expect(rec.replies).toEqual(Array(rounds).fill(1))
  })
})
