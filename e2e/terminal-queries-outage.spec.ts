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
 * it runs, keys go to the echo program in the other terminal, one 10 ms after the last came back, each timed until its
 * echo reaches the renderer. Rounds repeat until 200 keys were timed during floods (at most 8 rounds, each started within
 * 20 s of the last kill); no key is typed once a round's sentinel reached the renderer. Then it waits for every round's
 * query to be answered, and the CPU per process is measured from the first round until then.
 *
 * It prints "[termquery outage] {os, head, kills, echoMs: {n, p50, p95, max}, lost, rounds, floodMs, byRound, unmatched,
 * replyMs, hostDown, downMs, answeredMs, cpu}" and asserts every key came back, every round saw its sentinel, each
 * round's own query was answered exactly once (its reply names its round), and no reply was left unmatched. The gate is across copies: head's median p95 over base's median p95, per OS, at most
 * 1.05.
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

/** 'g': one 8 MiB flood, then the sentinel, the cursor to row 2, column COL0 + the round, and ESC[6n; 'q': its record,
 *  marked done, then exit. So each round's reply names its round (ESC[2;<COL0 + round>R), whenever it comes: a reply can
 *  come after the next round has started (an answerer behind the output). The record is written again at every reply:
 *  byRound[k - 1] counts round k's replies, replyMs[k - 1] is how long after its query the first came, and a reply that
 *  names no round sent (another row, or a column past the last round sent) is counted in unmatched. */
const FLOOD = MIXED_BLOCK + String.raw`
const fs = require('fs')
const out = process.argv[2]
const total = 8 * 1024 * 1024
const blocks = []
for (let n = 0; n < 16; n++) blocks.push(block(n))
const COL0 = 20
const rec = { rounds: 0, byRound: [], replyMs: [], unmatched: 0, done: false }
const sentAt = []
let buf = ''
let sent = 0
let k = 0
let round = 0
process.stdin.setRawMode(true)
process.stdin.resume()
process.stdin.on('data', (d) => {
  buf += d.toString('latin1')
  let m
  while ((m = /\x1b\[(\d+);(\d+)R/.exec(buf))) {
    buf = buf.slice(m.index + m[0].length)
    const r = Number(m[2]) - COL0
    if (m[1] === '2' && r >= 1 && r <= sentAt.length) {
      rec.byRound[r - 1]++
      if (rec.replyMs[r - 1] === null) rec.replyMs[r - 1] = Date.now() - sentAt[r - 1]
    } else rec.unmatched++
    fs.writeFileSync(out, JSON.stringify(rec))
  }
  while (buf.includes('g')) { buf = buf.replace('g', ''); round++; rec.rounds = round; rec.byRound.push(0); rec.replyMs.push(null); sent = 0; pump() }
  if (buf.includes('q')) { rec.done = true; fs.writeFileSync(out, JSON.stringify(rec)); process.exit(0) }
})
function pump() {
  while (sent < total) {
    const b = blocks[k++ % blocks.length]
    sent += Buffer.byteLength(b)
    if (!process.stdout.write(b)) { process.stdout.once('drain', pump); return }
  }
  process.stdout.write(E + '[0m' + E + '[2J' + E + '[H' + 'FLOOD-' + 'SENTINEL-' + round + E + '[2;' + (COL0 + round) + 'H' + E + '[6n')
  sentAt.push(Date.now())
}
process.stdout.write('FLOOD-' + 'READY\r\n')
`

/** DIAG: pdiag2 (TERMQUERY, pre-registered in the ledger). Each timed key's latency split end to end on main, on the
 *  renderer's clock by off = min(tIn - s0) over the idle warm keys: ipc = tIn - a, ptyw = tWr - tIn (the write handler),
 *  pty = tData - tWr, feed = tFed - tData (head's answers.feed; 0 on base), coal = tEmit - tFed (the coalescer, held or
 *  not), down = tSend - tEmit, rend = at - tSend. Then each busy category's overlap with [a, tSend], and the hooked main
 *  tasks begun in [a, tIn), [tIn, tData), [tData, tSend). */
function pdiag2(probe: { ev: Array<[string, number, string]>; iv: Record<string, number[]>; elu: Array<[string, number, number, number]>; promiseInits: number }, warm: Array<[number, number, string]>, keys: Array<[number, number, string]>) {
  const NAMES = ['in', 'wr', 'data', 'fed', 'push', 'emit', 'send']
  const by: Record<string, Array<[string, number, string]>> = {}
  const idx: Record<string, number> = {}
  for (const n of NAMES) { by[n] = probe.ev.filter((e) => e[0] === n); idx[n] = 0 }
  const hasFed = by.fed.length > 0
  const next = (n: string, after: number, ch: string, exact: boolean): number | null => {
    const a = by[n]
    let i = idx[n]
    while (i < a.length && (a[i][1] < after || (exact ? a[i][2] !== ch : !a[i][2].includes(ch)))) i++
    if (i >= a.length) return null
    idx[n] = i + 1
    return a[i][1]
  }
  const match = (k: [number, number, string]): number[] | null => {
    const ch = k[2]
    const tIn = next('in', -Infinity, ch, true); if (tIn === null) return null
    const tWr = next('wr', tIn, ch, true); if (tWr === null) return null
    const tData = next('data', tWr, ch, false); if (tData === null) return null
    const tFed = hasFed ? next('fed', tData, ch, false) : tData; if (tFed === null) return null
    const tPush = next('push', tFed, ch, false); if (tPush === null) return null
    const tEmit = next('emit', tFed, ch, false); if (tEmit === null) return null
    const tSend = next('send', tEmit, ch, false); if (tSend === null) return null
    return [tIn, tWr, tData, tFed, tPush, tEmit, tSend]
  }
  const union = (flat: number[]): Array<[number, number]> => {
    const xs: Array<[number, number]> = []
    for (let i = 0; i + 1 < flat.length; i += 2) xs.push([flat[i], flat[i + 1]])
    xs.sort((a, b) => a[0] - b[0])
    const out: Array<[number, number]> = []
    for (const x of xs) {
      const l = out[out.length - 1]
      if (l && x[0] <= l[1]) l[1] = Math.max(l[1], x[1])
      else out.push([x[0], x[1]])
    }
    return out
  }
  const ov = (u: Array<[number, number]>, a: number, b: number): number => {
    let s = 0
    for (const [x, y] of u) { if (y <= a) continue; if (x >= b) break; s += Math.min(b, y) - Math.max(a, x) }
    return s
  }
  const iv = probe.iv
  const HEAD = ['feed', 'jrnl', 'scan', 'bat', 'flush', 'pump', 'hdl', 'pace', 'parse', 'snap', 'cut']
  const cats = Object.keys(iv).sort()
  const U: Record<string, Array<[number, number]>> = {}
  for (const c of cats) U[c] = union(iv[c])
  U.TASKS = union(cats.filter((c) => c.startsWith('T:')).flatMap((c) => iv[c]))
  U.HEAD = union(cats.filter((c) => HEAD.includes(c)).flatMap((c) => iv[c]))
  U.ALL = union(cats.flatMap((c) => iv[c]))
  const ocats = [...cats, 'TASKS', 'HEAD', 'ALL']
  const starts: number[] = []
  for (const c of cats) if (c.startsWith('T:')) for (let i = 0; i + 1 < iv[c].length; i += 2) starts.push(iv[c][i])
  starts.sort((a, b) => a - b)
  const lower = (x: number): number => { let lo = 0, hi = starts.length; while (lo < hi) { const m = (lo + hi) >> 1; if (starts[m] < x) lo = m + 1; else hi = m } return lo }
  const nIn = (a: number, b: number): number => lower(b) - lower(a)
  const r2 = (x: number) => Math.round(x * 100) / 100
  const wm = warm.map((k) => ({ k, m: match(k) }))
  const offs = wm.filter((x) => x.m).map((x) => x.m![0] - x.k[0])
  const off = offs.length ? Math.min(...offs) : 0
  const cols = ['lat', 'ipc', 'ptyw', 'pty', 'feed', 'coal', 'down', 'rend', 'held', 'nIpc', 'nPty', 'nOut', ...ocats.map((c) => 'ov:' + c)]
  const rows = keys.map((k) => {
    if (k[1] < 0) return null
    const m = match(k)
    if (!m) return null
    const [tIn, tWr, tData, tFed, tPush, tEmit, tSend] = m
    const a = k[0] + off, at = k[1] + off
    return [at - a, tIn - a, tWr - tIn, tData - tWr, tFed - tData, tEmit - tFed, tSend - tEmit, at - tSend, tEmit > tPush ? 1 : 0,
      nIn(a, tIn), nIn(tIn, tData), nIn(tData, tSend), ...ocats.map((c) => ov(U[c], a, tSend))].map(r2)
  })
  const t0 = keys.length ? keys[0][0] + off : 0, t1 = keys.length ? keys[keys.length - 1][1] + off : 0
  const tot: Record<string, [number, number, number]> = {}
  for (const [c, flat] of Object.entries(iv)) {
    let n = 0, s = 0, mx = 0
    for (let i = 0; i + 1 < flat.length; i += 2) {
      if (flat[i + 1] < t0 || flat[i] > t1) continue
      const d = flat[i + 1] - flat[i]
      n++; s += d; if (d > mx) mx = d
    }
    tot[c] = [n, r2(s), r2(mx)]
  }
  // Event-loop utilization per round window ('s<n>' to 'e<n>'): [round, ms, utilization, busy-union share].
  const elu: Array<[string, number, number, number]> = []
  for (const s of probe.elu) {
    if (s[0][0] !== 's') continue
    const e = probe.elu.find((x) => x[0] === 'e' + s[0].slice(1))
    if (!e) continue
    const dI = e[2] - s[2], dA = e[3] - s[3]
    elu.push([s[0].slice(1), r2(e[1] - s[1]), dA + dI > 0 ? Math.round((dA / (dA + dI)) * 1000) / 1000 : -1, e[1] > s[1] ? Math.round((ov(U.ALL, s[1], e[1]) / (e[1] - s[1])) * 1000) / 1000 : -1])
  }
  return { os: process.platform, hasFed, off: r2(off), offSpread: offs.length ? r2(Math.max(...offs) - off) : null, warmMatched: offs.length, unmatched: rows.filter((r) => r === null).length, spanMs: r2(t1 - t0), promiseInits: probe.promiseInits, elu, tot, cols, rows }
}

/** DIAG pdiag4 (never lands): which bisect arm this branch is, and the idle wait (ms) R1 runs where head kills. */
const TQ_ARM = 'R1'
const TQ_WAIT_MS = 32_000

test.describe.serial('typing echo while another terminal floods, the answer host down', () => {
  test.setTimeout(600_000)
  let tq: TqApp
  let launchAt = 0

  test.beforeAll(async () => {
    launchAt = Date.now()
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
    await app.evaluate((_e, id) => { (globalThis as any).__tqProbe.echo = id }, echoId)
    await page.waitForTimeout(4000) // the shells' prompts
    await runNode(page, echoId, dir, 'echo.cjs')
    const out = path.join(dir, 'flood.json')
    await runNode(page, floodId, dir, 'flood.cjs', out)
    await expect.poll(() => outputOf(page, echoId), { timeout: 30_000 }).toContain('ECHO-READY')
    await expect.poll(() => outputOf(page, floodId), { timeout: 30_000 }).toContain('FLOOD-READY')
    await page.waitForTimeout(500)

    /** Types keys into the echo terminal, timing each; with `round`, sends the flooder 'g' first and stops once that
     *  round's sentinel reached the renderer (or after `max` keys). */
    const type = (max: number, round: number): Promise<{ ms: number[]; floodMs: number; st: Array<[number, number, string]> }> => page.evaluate(async ({ echoId, floodId, max, round }) => {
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
        // Matched on the whole chunk (with the end of the last one), not on its last 64 characters: ConPTY sends its
        // own sequences after the text it repaints, in the same chunk. Its CSI sequences come out first.
        const seen = (tail + data).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
        tail = seen.slice(-64)
        if (seen.includes(`FLOOD-SENTINEL-${round}`)) { flooding = false; floodMs = performance.now() - t0 }
      })
      const ms: number[] = []
      const st: Array<[number, number, string]> = []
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
          st.push([performance.timeOrigin + s0, at < 0 ? -1 : performance.timeOrigin + at, ch])
          await new Promise((r) => setTimeout(r, 10))
        }
        // Each round's flood drains before the next starts.
        const until = performance.now() + 120_000
        while (flooding && performance.now() < until) await new Promise((r) => setTimeout(r, 20))
      } finally {
        offE()
        offF()
      }
      return { ms, floodMs, st }
    }, { echoId, floodId, max, round })

    // Warm the echo path, then a line per letter from 'a' again (a round's keys start at 'a' on a fresh line).
    await app.evaluate(() => { (globalThis as any).__tqProbe.on = true })
    const warm = await type(26, 0)
    const keys: Array<[number, number, string]> = []

    // Head: kill the answer host until its next restart waits 30 s. Base has none.
    const head = (await utilityPid(app, 'termpolis-answers')) > 0
    let kills = 0
    const killFrom = Date.now()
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
    const killPhaseMs = head ? Date.now() - killFrom : 0
    const waitFrom = Date.now()
    // pdiag4 R1: the app stays up and idle for head's kill-phase time, nothing else changed.
    if (TQ_WAIT_MS > 0) await page.waitForTimeout(TQ_WAIT_MS)
    const waitMs = Date.now() - waitFrom
    let r1At = 0
    const downAt = Date.now()

    const meter = cpuMeter(app)
    await meter.start()
    const timed: number[] = []
    const floods: number[] = []
    let rounds = 0
    // A round starts only within 20 s of the last kill, so (floods of a few seconds) all of it runs in the 30 s outage.
    while (timed.length < 200 && rounds < 8 && Date.now() - downAt < 20_000) {
      rounds++
      if (rounds === 1) r1At = Date.now()
      await app.evaluate(({ app: a }, l) => {
        const p = (globalThis as any).__tqProbe
        p.mark(l)
        ;(p.cpu || (p.cpu = [])).push([l, Date.now(), a.getAppMetrics().map((m: any) => [m.type, m.serviceName || m.name || '', m.pid, m.cpu.cumulativeCPUUsage ?? -1])])
      }, 's' + rounds)
      const r = await type(200 - timed.length, rounds)
      await app.evaluate(({ app: a }, l) => {
        const p = (globalThis as any).__tqProbe
        p.mark(l)
        ;(p.cpu || (p.cpu = [])).push([l, Date.now(), a.getAppMetrics().map((m: any) => [m.type, m.serviceName || m.name || '', m.pid, m.cpu.cumulativeCPUUsage ?? -1])])
      }, 'e' + rounds)
      timed.push(...r.ms)
      keys.push(...r.st)
      floods.push(Math.round(r.floodMs))
    }
    const downMs = Date.now() - downAt
    const hostDown = head ? (await utilityPid(app, 'termpolis-answers')) === 0 : null
    // Every round's query answered: an answerer behind the floods answers the later ones after the last round. The CPU
    // is measured until then, so it counts the work the floods cost, not only the part done while they ran.
    type Rec = { rounds: number; byRound: number[]; replyMs: Array<number | null>; unmatched: number; done: boolean }
    const answered = (): number => { try { return readJson<Rec>(out).byRound.filter((n) => n > 0).length } catch { return 0 } }
    await expect.poll(answered, { timeout: 120_000, intervals: [100] }).toBe(rounds)
    const cpu = await meter.stop()
    const probe = await app.evaluate(() => { const p = (globalThis as any).__tqProbe; p.on = false; return { ev: p.ev, iv: p.iv, elu: p.elu, promiseInits: p.promiseInits } }) as any
    console.log(`[termquery pdiag2] ${JSON.stringify(pdiag2(probe, warm.st, keys))}`)
    const extra = await app.evaluate(() => { const p = (globalThis as any).__tqProbe; return { inertEnv: process.env.TERMPOLIS_TQ_INERT || '', inert: (globalThis as any).__tqInert || null, cpu: p.cpu || [], elu: p.elu } }) as any
    console.log(`[termquery pdiag3] ${JSON.stringify(extra)}`)
    const arm = await app.evaluate(() => ({ noFeed: (globalThis as any).__tqNoFeed ?? null })) as any
    const noSwallow = await page.evaluate(() => (window as any).__tqNoSwallow ?? null)
    console.log(`[termquery pdiag4] ${JSON.stringify({ arm: TQ_ARM, head, waitSet: TQ_WAIT_MS, waitMs, killPhaseMs, launchToR1Ms: r1At - launchAt, noFeed: arm.noFeed, noSwallow })}`)
    const answeredMs = Date.now() - downAt
    await page.waitForTimeout(1000) // a second answer to any of them would come in this second

    await writeTo(page, echoId, '\x04')
    await expect.poll(() => outputOf(page, echoId), { timeout: 30_000 }).toContain('ECHO-DONE')
    await writeTo(page, floodId, 'q')
    await expect.poll(() => { try { return readJson<Rec>(out).done } catch { return false } }, { timeout: 60_000 }).toBe(true)
    const rec = readJson<Rec>(out)

    const line = {
      os: process.platform,
      head,
      kills,
      echoMs: stats(timed.filter((x) => x >= 0)),
      lost: timed.filter((x) => x < 0).length,
      rounds,
      floodMs: floods,
      byRound: rec.byRound,
      unmatched: rec.unmatched,
      replyMs: rec.replyMs,
      hostDown,
      downMs,
      answeredMs,
      cpu,
    }
    console.log(`[termquery outage] ${JSON.stringify(line)}`)
    expect(line.lost).toBe(0)
    expect(line.echoMs.n).toBeGreaterThanOrEqual(50)
    expect(line.floodMs.every((ms) => ms > 0), 'every round saw its sentinel').toBe(true)
    expect(rec.rounds).toBe(rounds)
    expect(rec.byRound).toEqual(Array(rounds).fill(1)) // each round's own query answered, and none twice
    expect(rec.unmatched).toBe(0) // and no reply that answers no round's query
  })
})
