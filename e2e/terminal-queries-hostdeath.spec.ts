/**
 * TERMQUERY gate 4, the model's host dies mid-session (a pin, head only: base has no model to lose).
 *
 * posix: the answer host (utility "termpolis-answers") holds every terminal's model. Killed, it is restarted
 * (answerHostClient.ts, at most MAX_RESTARTS = 3 times a minute, so the kills here are 22 s apart) and each model is
 * seeded, muted, from what main kept of that terminal (answerHostClient.ts). The test kills it once per phase, each time
 * after the program has asked its queries live (what a never-killed model answers), and asks them again after the
 * restart; the answers must be the same, and the program's next steps answered as the never-killed model would:
 *   A. little output since the clear: CUP 10;20 "abc", so ESC[6n is 10;23; then "d" and ESC[6n, four times, one column on;
 *   B. 256 KiB of mixed output since the clear (four times the 64 KiB byte tail), ending at the same CUP 10;20 "abc";
 *   C. origin mode in a scroll region (DECSTBM 5;20, DECOM) set before 128 KiB of output, then CUP 3;4 "x": 7;5;
 *   D. the alternate screen entered (1049h, at 5;11 on the main one) before 128 KiB drawn on it, then CUP 12;30: after
 *      the restart 12;30 and ?1049 set; then 1049l restores the main screen's cursor, 5;11, and ?1049 is reset;
 *   E. bracketed paste (?2004) and cursor keys (?1) set before 128 KiB of output: DECRQM reports both set.
 * Every query gets exactly one reply (a reply with no query outstanding counts as extra), the program reads nothing else
 * (stray), and the queries inside the seed are not answered again.
 * A query in flight at the very moment of death (in the batch the dead host never parsed) gets no reply: it is in the
 * seed, which is muted. Never two. Not exercised here; stated in answerHostClient.ts.
 *
 * Windows: the pty host (utility "termpolis-pty") holds the ptys and their models, and is not restarted (1.61's design,
 * ptyHostClient.ts): its terminals end with HOST_LOST_NOTE and every later terminal opens in main, answered by the answer
 * host. So: the terminal it held ends once, its program having had exactly one reply per query and nothing extra; the
 * next terminal gets exactly one correct reply per query, through 256 KiB of output too (phases A and B: ConPTY
 * re-renders the stream, so C to E's raw modes are not what reaches a Windows model).
 */
import { test, expect } from '@playwright/test'
import path from 'path'
import fs from 'fs'
import { quitApp } from './helpers/launch'
import { MIXED_BLOCK, launchTq, addTerminal, runNode, writeTo, outputOf, readJson, utilityPid, type TqApp } from './helpers/termquery'

const DEATH = MIXED_BLOCK + String.raw`
const fs = require('fs')
const out = process.argv[2]
const run = process.argv[3]
const fill = (k) => { let s = ''; for (let n = 0; n < k; n++) s += block(n); return s + E + '[0m' }
const CPR = E + '[6n'
const KEYS = [['', CPR], ['d', CPR], ['d', CPR], ['d', CPR], ['d', CPR]]
const PHASES = {
  A: { setup: E + '[2J' + E + '[10;20Habc', live: [['', CPR]], after: KEYS },
  B: { setup: E + '[2J' + fill(4) + E + '[10;20Habc', live: [['', CPR]], after: KEYS },
  C: { setup: E + '[2J' + E + '[H' + E + '[5;20r' + E + '[?6h' + fill(2) + E + '[3;4Hx', live: [['', CPR]], after: [['', CPR], ['y', CPR]] },
  D: {
    setup: E + '[r' + E + '[?6l' + E + '[2J' + E + '[5;7Hmain' + E + '[?1049h' + fill(2) + E + '[12;30H',
    live: [['', CPR], ['', E + '[?1049$p']],
    after: [['', CPR], ['', E + '[?1049$p'], [E + '[?1049l', CPR], ['', E + '[?1049$p']],
  },
  E: {
    setup: E + '[?2004h' + E + '[?1h' + fill(2),
    live: [['', E + '[?2004$p'], ['', E + '[?1$p']],
    after: [['', E + '[?2004$p'], ['', E + '[?1$p']],
  },
}
const st = { step: 'start', replies: [], extra: 0, stray: '' }
let buf = ''
let pending = null
let goes = 0
let used = 0
let goWaiter = null
const save = (step) => { st.step = step; fs.writeFileSync(out, JSON.stringify(st)) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
process.stdin.setRawMode(true)
process.stdin.resume()
process.stdin.on('data', (d) => {
  buf += d.toString('latin1')
  for (;;) {
    const m = /\x1b\[\??(\d+);(\d+)(R|\$y)/.exec(buf)
    const g = buf.indexOf('g')
    if (m && (g < 0 || m.index < g)) {
      st.stray += buf.slice(0, m.index)
      buf = buf.slice(m.index + m[0].length)
      const r = m[1] + ';' + m[2]
      if (pending) { const p = pending; pending = null; p(r) } else { st.extra++; st.replies.push('extra ' + r) }
      continue
    }
    if (g >= 0) {
      st.stray += buf.slice(0, g)
      buf = buf.slice(g + 1)
      goes++
      if (goWaiter) { const w = goWaiter; goWaiter = null; w() }
      continue
    }
    break
  }
})
const ask = (label, query) => new Promise((resolve) => {
  const p = (r) => { st.replies.push(label + ' ' + r); resolve(r) }
  pending = p
  process.stdout.write(query)
  // Only this query's own timeout: an earlier query's timer must not drop a later query's waiter.
  setTimeout(() => { if (pending === p) { pending = null; st.replies.push(label + ' none'); resolve('none') } }, 5000)
})
const go = () => new Promise((resolve) => {
  if (goes > used) { used++; resolve(); return }
  goWaiter = () => { used++; resolve() }
})
const steps = async (label, list) => {
  for (let i = 0; i < list.length; i++) { process.stdout.write(list[i][0]); await ask(label + i, list[i][1]) }
}
;(async () => {
  for (const n of run) {
    const p = PHASES[n]
    process.stdout.write(p.setup)
    await steps(n + '-live', p.live)
    await sleep(1000)
    save(n + '-live')
    await go()
    await steps(n + '-after', p.after)
    await sleep(1000)
    save(n + '-after')
    await go()
  }
  process.stdout.write(E + '[?2004l' + E + '[?1l' + E + '[r' + E + '[?6l' + E + '[0m\r\n')
  await sleep(1500)
  st.stray += buf
  save('done')
  process.exit(0)
})()
`

interface DeathState { step: string; replies: string[]; extra: number; stray: string }

const ANSWERS: Record<string, { live: string[]; after: string[] }> = {
  A: { live: ['10;23'], after: ['10;23', '10;24', '10;25', '10;26', '10;27'] },
  B: { live: ['10;23'], after: ['10;23', '10;24', '10;25', '10;26', '10;27'] },
  C: { live: ['7;5'], after: ['7;5', '7;6'] },
  D: { live: ['12;30', '1049;1'], after: ['12;30', '1049;1', '5;11', '1049;2'] },
  E: { live: ['2004;1', '1;1'], after: ['2004;1', '1;1'] },
}
/** The replies a never-killed model gives the phases in `run`, labelled as the program records them. */
const expected = (run: string): string[] => [...run].flatMap((n) => [
  ...ANSWERS[n].live.map((r, i) => `${n}-live${i} ${r}`),
  ...ANSWERS[n].after.map((r, i) => `${n}-after${i} ${r}`),
])

test.describe.serial('the answer model\'s host dies mid-session', () => {
  test.setTimeout(480_000)
  let tq: TqApp

  test.beforeAll(async () => { tq = await launchTq('termpolis-tqdeath-', { 'death.cjs': DEATH }) })
  test.afterAll(async () => {
    await quitApp(tq.app)
    try { fs.rmSync(tq.dir, { recursive: true, force: true }) } catch { /* ignore */ }
  })

  const stateOf = (file: string): DeathState | null => (fs.existsSync(file) ? readJson<DeathState>(file) : null)
  const stepOf = (file: string): string => stateOf(file)?.step ?? ''

  /** Kill a utility process by its service name from main, and return its pid. */
  const kill = async (serviceName: string): Promise<number> => {
    const pid = await utilityPid(tq.app, serviceName)
    expect(pid, `${serviceName} is running`).toBeGreaterThan(0)
    await tq.app.evaluate((_e, pid) => { process.kill(pid, 'SIGKILL') }, pid)
    return pid
  }

  test('posix: killed once a phase, the answer host comes back and answers as a never-killed model, once each', async () => {
    test.skip(process.platform === 'win32', 'Windows keeps its models in the pty host, the next test')
    const { app, page, dir } = tq
    const out = path.join(dir, 'posix.json')
    const RUN = 'ABCDE'
    const id = await addTerminal(page, 'Death')
    await page.waitForTimeout(4000) // the shell's prompt
    await runNode(page, id, dir, 'death.cjs', out, RUN)

    let lastKill = 0
    for (const n of RUN) {
      await expect.poll(() => stepOf(out), { timeout: 60_000 }).toBe(`${n}-live`)
      // At most MAX_RESTARTS (3) restarts a minute: 22 s apart keeps every one of these well inside the budget.
      const wait = lastKill + 22_000 - Date.now()
      if (wait > 0) await page.waitForTimeout(wait)
      const was = await kill('termpolis-answers')
      lastKill = Date.now()
      await expect.poll(async () => { const now = await utilityPid(app, 'termpolis-answers'); return now > 0 && now !== was }, { timeout: 30_000 }).toBe(true)
      await writeTo(page, id, 'g')
      await expect.poll(() => stepOf(out), { timeout: 60_000 }).toBe(`${n}-after`)
      await writeTo(page, id, 'g')
    }
    await expect.poll(() => stepOf(out), { timeout: 60_000 }).toBe('done')

    const st = stateOf(out)!
    console.log(`[termquery hostdeath] ${JSON.stringify({ os: process.platform, ...st })}`)
    expect(st.replies).toEqual(expected(RUN))
    expect(st.extra).toBe(0)
    expect(st.stray).toBe('')
  })

  test('Windows: the pty host dies; its terminal ends once, and the next terminal is answered once each', async () => {
    test.skip(process.platform !== 'win32', 'the pty host is Windows only')
    const { app, page, dir } = tq
    const before = path.join(dir, 'before.json')
    const idA = await addTerminal(page, 'Held')
    await page.waitForTimeout(4000)
    await runNode(page, idA, dir, 'death.cjs', before, 'A')
    await expect.poll(() => stepOf(before), { timeout: 30_000 }).toBe('A-live')

    await kill('termpolis-pty')
    await expect.poll(() => outputOf(page, idA), { timeout: 30_000 }).toContain('the terminal process stopped')
    await page.waitForTimeout(3000)
    const ended = await outputOf(page, idA)
    const stA = stateOf(before)!
    expect(ended.split('the terminal process stopped').length - 1).toBe(1)
    expect(stA.replies).toEqual(['A-live0 10;23'])
    expect(stA.extra).toBe(0)
    expect(stA.stray).toBe('')
    expect(await utilityPid(app, 'termpolis-pty')).toBe(0)

    const after = path.join(dir, 'after.json')
    const RUN = 'AB'
    const idB = await addTerminal(page, 'Next')
    await page.waitForTimeout(4000)
    await runNode(page, idB, dir, 'death.cjs', after, RUN)
    for (const n of RUN) {
      await expect.poll(() => stepOf(after), { timeout: 60_000 }).toBe(`${n}-live`)
      expect(await utilityPid(app, 'termpolis-answers')).toBeGreaterThan(0)
      await writeTo(page, idB, 'g')
      await expect.poll(() => stepOf(after), { timeout: 60_000 }).toBe(`${n}-after`)
      await writeTo(page, idB, 'g')
    }
    await expect.poll(() => stepOf(after), { timeout: 60_000 }).toBe('done')

    const stB = stateOf(after)!
    console.log(`[termquery hostdeath] ${JSON.stringify({ os: process.platform, held: stA, next: stB })}`)
    expect(stB.replies).toEqual(expected(RUN))
    expect(stB.extra).toBe(0)
    expect(stB.stray).toBe('')
  })
})
