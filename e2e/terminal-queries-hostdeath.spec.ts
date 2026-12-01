/**
 * TERMQUERY gate 4, the model's host dies mid-session (a pin, head only: base has no model to lose).
 *
 * posix: the answer host (utility "termpolis-answers") holds every terminal's model. Killed, it is restarted
 * (answerHostClient.ts, at most MAX_RESTARTS = 3 times a minute) and each model is seeded, muted, from the terminal's
 * own recent output: the last SEED_TAIL_CHARS (64 Ki characters, whole chunks, so a little more) that main fed that
 * terminal's sink. That tail is answerHostClient's own, not main's history buffer. The test kills it twice:
 *   A. little output since the clear: CUP 10;20 "abc", so ESC[6n is 10;23. After the restart the first CPR must be
 *      10;23, and each key after it ("d" then ESC[6n) one column on;
 *   B. 256 KiB of mixed output since the clear (four times the seed), ending at the same CUP 10;20 "abc". The seed holds
 *      only the end of it; the first CPR after the restart must still be 10;23, then one column on per key.
 * Every query gets exactly one reply (a reply with no query outstanding counts as extra), the program reads nothing else
 * (stray), and the queries inside the seed (the earlier ESC[6n) are not answered again.
 * A query in flight at the very moment of death (in the batch the dead host never parsed) gets no reply: it is in the
 * seed, which is muted. Never two. Not exercised here; stated in answerHostClient.ts.
 *
 * Windows: the pty host (utility "termpolis-pty") holds the ptys and their models, and is not restarted (1.61's design,
 * ptyHostClient.ts): its terminals end with HOST_LOST_NOTE and every later terminal opens in main, answered by the answer
 * host. So: the terminal it held ends once, its program having had exactly one reply per query and nothing extra; the
 * next terminal gets exactly one correct reply per query, through 256 KiB of output too.
 */
import { test, expect } from '@playwright/test'
import path from 'path'
import fs from 'fs'
import { quitApp } from './helpers/launch'
import { MIXED_BLOCK, launchTq, addTerminal, runNode, writeTo, outputOf, readJson, utilityPid, type TqApp } from './helpers/termquery'

const DEATH = MIXED_BLOCK + String.raw`
const fs = require('fs')
const out = process.argv[2]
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
    const m = /\x1b\[(\d+);(\d+)R/.exec(buf)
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
const ask = (label) => new Promise((resolve) => {
  pending = (r) => { st.replies.push(label + ' ' + r); resolve(r) }
  process.stdout.write(E + '[6n')
  setTimeout(() => { if (pending) { pending = null; st.replies.push(label + ' none'); resolve('none') } }, 5000)
})
const go = () => new Promise((resolve) => {
  if (goes > used) { used++; resolve(); return }
  goWaiter = () => { used++; resolve() }
})
;(async () => {
  process.stdout.write(E + '[2J' + E + '[10;20Habc')
  await ask('A-live')
  await sleep(1000)
  save('A-live')
  await go()
  await ask('A-after')
  for (let i = 0; i < 4; i++) { process.stdout.write('d'); await ask('A-key' + i) }
  await sleep(1000)
  save('A-keys')
  await go()
  process.stdout.write(E + '[2J')
  for (let n = 0; n < 4; n++) process.stdout.write(block(n))
  process.stdout.write(E + '[0m' + E + '[10;20Habc')
  await ask('B-live')
  await sleep(1000)
  save('B-live')
  await go()
  await ask('B-after')
  for (let i = 0; i < 4; i++) { process.stdout.write('d'); await ask('B-key' + i) }
  await sleep(1500)
  st.stray += buf
  save('done')
  await go()
  process.exit(0)
})()
`

interface DeathState { step: string; replies: string[]; extra: number; stray: string }

const EXPECTED = (phase: 'A' | 'B'): string[] => [
  `${phase}-after 10;23`, `${phase}-key0 10;24`, `${phase}-key1 10;25`, `${phase}-key2 10;26`, `${phase}-key3 10;27`,
]

test.describe.serial('the answer model\'s host dies mid-session', () => {
  test.setTimeout(300_000)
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

  test('posix: killed twice, the answer host comes back and answers from its seed, once each', async () => {
    test.skip(process.platform === 'win32', 'Windows keeps its models in the pty host, the next test')
    const { app, page, dir } = tq
    const out = path.join(dir, 'posix.json')
    const id = await addTerminal(page, 'Death')
    await page.waitForTimeout(4000) // the shell's prompt
    await runNode(page, id, dir, 'death.cjs', out)
    await expect.poll(() => stepOf(out), { timeout: 30_000 }).toBe('A-live')

    const restartAfterKill = async (): Promise<void> => {
      const was = await kill('termpolis-answers')
      await expect.poll(async () => { const now = await utilityPid(app, 'termpolis-answers'); return now > 0 && now !== was }, { timeout: 30_000 }).toBe(true)
    }

    await restartAfterKill()
    await writeTo(page, id, 'g')
    await expect.poll(() => stepOf(out), { timeout: 60_000 }).toBe('A-keys')
    await writeTo(page, id, 'g')
    await expect.poll(() => stepOf(out), { timeout: 60_000 }).toBe('B-live')
    await restartAfterKill()
    await writeTo(page, id, 'g')
    await expect.poll(() => stepOf(out), { timeout: 60_000 }).toBe('done')
    await writeTo(page, id, 'g')

    const st = stateOf(out)!
    console.log(`[termquery hostdeath] ${JSON.stringify({ os: process.platform, ...st })}`)
    expect(st.replies).toEqual(['A-live 10;23', ...EXPECTED('A'), 'B-live 10;23', ...EXPECTED('B')])
    expect(st.extra).toBe(0)
    expect(st.stray).toBe('')
  })

  test('Windows: the pty host dies; its terminal ends once, and the next terminal is answered once each', async () => {
    test.skip(process.platform !== 'win32', 'the pty host is Windows only')
    const { app, page, dir } = tq
    const before = path.join(dir, 'before.json')
    const idA = await addTerminal(page, 'Held')
    await page.waitForTimeout(4000)
    await runNode(page, idA, dir, 'death.cjs', before)
    await expect.poll(() => stepOf(before), { timeout: 30_000 }).toBe('A-live')

    await kill('termpolis-pty')
    await expect.poll(() => outputOf(page, idA), { timeout: 30_000 }).toContain('the terminal process stopped')
    await page.waitForTimeout(3000)
    const ended = await outputOf(page, idA)
    const stA = stateOf(before)!
    expect(ended.split('the terminal process stopped').length - 1).toBe(1)
    expect(stA.replies).toEqual(['A-live 10;23'])
    expect(stA.extra).toBe(0)
    expect(stA.stray).toBe('')
    expect(await utilityPid(app, 'termpolis-pty')).toBe(0)

    const after = path.join(dir, 'after.json')
    const idB = await addTerminal(page, 'Next')
    await page.waitForTimeout(4000)
    await runNode(page, idB, dir, 'death.cjs', after)
    await expect.poll(() => stepOf(after), { timeout: 30_000 }).toBe('A-live')
    expect(await utilityPid(app, 'termpolis-answers')).toBeGreaterThan(0)
    for (const step of ['A-keys', 'B-live', 'done']) {
      await writeTo(page, idB, 'g')
      await expect.poll(() => stepOf(after), { timeout: 60_000 }).toBe(step)
    }
    await writeTo(page, idB, 'g')

    const stB = stateOf(after)!
    console.log(`[termquery hostdeath] ${JSON.stringify({ os: process.platform, held: stA, next: stB })}`)
    expect(stB.replies).toEqual(['A-live 10;23', ...EXPECTED('A'), 'B-live 10;23', ...EXPECTED('B')])
    expect(stB.extra).toBe(0)
    expect(stB.stray).toBe('')
  })
})
