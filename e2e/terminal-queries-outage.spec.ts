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

/** DIAG: each timed key's latency split (TERMQUERY pdiag, pre-registered in the ledger). Main's clock is put on the
 *  renderer's by off = min(tIn - s0) over the idle warm keys. Per key: [lat, main = tSend - s0, rend = at - tSend, and the
 *  overlap of [s0, tSend] with main's busy intervals: parse, mainside (cut + snap + post, less parse), gc, cut, snap, post]. */
function pdiag(probe: { ev: Array<[string, number, string]>; iv: Record<string, number[]> }, warm: Array<[number, number, string]>, keys: Array<[number, number, string]>) {
  const pick = (n: string) => probe.ev.filter((e) => e[0] === n)
  const ins = pick('in'), datas = pick('data'), sends = pick('send')
  let ii = 0, di = 0, si = 0
  const match = (k: [number, number, string]): [number, number, number] | null => {
    while (ii < ins.length && ins[ii][2] !== k[2]) ii++
    if (ii >= ins.length) return null
    const tIn = ins[ii++][1]
    while (di < datas.length && (datas[di][1] < tIn || !datas[di][2].includes(k[2]))) di++
    if (di >= datas.length) return null
    const tData = datas[di][1]
    while (si < sends.length && (sends[si][1] < tData || !sends[si][2].includes(k[2]))) si++
    if (si >= sends.length) return null
    return [tIn, tData, sends[si][1]]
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
  const U = {
    parse: union(iv.parse || []),
    gc: union(iv.gc || []),
    cut: union(iv.cut || []),
    snap: union(iv.snap || []),
    post: union(iv.post || []),
    side: union([...(iv.cut || []), ...(iv.snap || []), ...(iv.post || [])]),
    sideParse: union([...(iv.cut || []), ...(iv.snap || []), ...(iv.post || []), ...(iv.parse || [])]),
  }
  const r2 = (x: number) => Math.round(x * 100) / 100
  const wm = warm.map((k) => ({ k, m: match(k) }))
  const offs = wm.filter((x) => x.m).map((x) => x.m![0] - x.k[0])
  const off = offs.length ? Math.min(...offs) : 0
  const rows = keys.map((k) => {
    const m = match(k)
    if (!m || k[1] < 0) return null
    const a = k[0] + off, b = m[2]
    const parse = ov(U.parse, a, b)
    return [k[1] - k[0], b - off - k[0], k[1] - (b - off), parse, ov(U.sideParse, a, b) - parse, ov(U.gc, a, b), ov(U.cut, a, b), ov(U.snap, a, b), ov(U.post, a, b)].map(r2)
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
  return { os: process.platform, off: r2(off), offSpread: offs.length ? r2(Math.max(...offs) - off) : null, warmMatched: offs.length, unmatched: rows.filter((r) => r === null).length, spanMs: r2(t1 - t0), tot, rows }
}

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
    await app.evaluate((_e, id) => {
      const g = globalThis as any
      const st = g.__tqProbe || (g.__tqProbe = { echo: '', on: false, ev: [], iv: {} })
      st.echo = id
    }, echoId)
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
    const probe = await app.evaluate(() => { const p = (globalThis as any).__tqProbe; p.on = false; return { ev: p.ev, iv: p.iv } }) as { ev: Array<[string, number, string]>; iv: Record<string, number[]> }
    console.log(`[termquery pdiag] ${JSON.stringify(pdiag(probe, warm.st, keys))}`)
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
