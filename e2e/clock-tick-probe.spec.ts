/**
 * OF-24 landing gate: the clock the world host's typing gate reads, measured where the gate runs.
 *
 * The gate (src/main/world/typingGate.ts) reads Date.now, the e2e stamps its samples with performance.timeOrigin + performance.now(),
 * and bar (b'') allows two clock ticks of 1 ms between them. That assumes a 1 ms Date.now. This spec measures it, in a real
 * utilityProcess (the process the host runs in), under two loads: a bare spin on the clock, and the gate's own duty cycle
 * (16 ms of work, then a 32 ms sleep). It prints one line per phase and asserts only that the probe ran, so it can never
 * add a red of its own to the world-view result it ships with.
 */
import { test, expect } from '@playwright/test'
import { _electron as electron } from 'playwright'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { ensureE2eBuild, quitApp } from './helpers/launch'

const CHILD = `
const stamp = () => performance.timeOrigin + performance.now()
const median = (a) => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null }
const range = () => ({ lo: Infinity, hi: -Infinity, add(v) { if (v < this.lo) this.lo = v; if (v > this.hi) this.hi = v } })
function summary(name, steps, off, extra) {
  const pos = steps.filter((s) => s > 0)
  return Object.assign({
    phase: name,
    dateNowSteps: pos.length,
    minStepMs: pos.length ? pos.reduce((m, v) => Math.min(m, v), Infinity) : null,
    medianStepMs: median(pos),
    maxStepMs: pos.length ? pos.reduce((m, v) => Math.max(m, v), -Infinity) : null,
    offsetMinMs: off.lo,
    offsetMaxMs: off.hi,
    offsetSpanMs: off.hi - off.lo,
  }, extra || {})
}
function spin(ms) {
  const steps = [], off = range()
  let n = 0
  const t0 = performance.now()
  let last = Date.now()
  while (performance.now() - t0 < ms) {
    const a = Date.now()
    off.add(a - stamp())
    n++
    if (a !== last) { steps.push(a - last); last = a }
  }
  return summary('spin', steps, off, { samples: n })
}
async function duty(ms) {
  const steps = [], off = range(), lateness = []
  const t0 = performance.now()
  let last = Date.now()
  while (performance.now() - t0 < ms) {
    const w0 = performance.now()
    while (performance.now() - w0 < 16) { const a = Date.now(); off.add(a - stamp()); if (a !== last) { steps.push(a - last); last = a } }
    const s0 = performance.now()
    await new Promise((r) => setTimeout(r, 32))
    lateness.push(performance.now() - s0 - 32)
    const a = Date.now()
    off.add(a - stamp())
    if (a !== last) { steps.push(a - last); last = a }
  }
  return summary('gate duty cycle (16 ms work, 32 ms sleep)', steps, off, { sleeps: lateness.length, sleepLateMedianMs: median(lateness), sleepLateMaxMs: lateness.reduce((m, v) => Math.max(m, v), -Infinity) })
}
;(async () => {
  const res = [spin(600), await duty(1200)]
  process.parentPort.postMessage(JSON.stringify(res))
})()
`

test('clock tick probe: Date.now against performance.now inside a utilityProcess', async () => {
  test.setTimeout(90_000)
  ensureE2eBuild()
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'termpolis-clock-'))
  fs.writeFileSync(path.join(userData, 'session.json'), JSON.stringify({ terminals: [], workspaces: [], defaultShell: 'powershell', viewMode: 'tabs' }))
  const script = path.join(userData, 'clock-child.cjs')
  fs.writeFileSync(script, CHILD)
  const app = await electron.launch({
    args: [path.resolve('out/main/index.js'), `--user-data-dir=${userData}`, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    env: { ...process.env, NODE_ENV: 'test', TERMPOLIS_TEST_AGENTS: '1', TERMPOLIS_TEST_TIMING: '1', TERMPOLIS_SMOKE_SKIP_PICKERS: '1' },
  })
  try {
    const raw = await app.evaluate(
      ({ utilityProcess }, file: string) =>
        new Promise<string>((resolve, reject) => {
          const child = utilityProcess.fork(file)
          const timer = setTimeout(() => reject(new Error('clock probe child sent nothing in 30 s')), 30_000)
          child.once('message', (m: unknown) => {
            clearTimeout(timer)
            child.kill()
            resolve(String(m))
          })
        }),
      script,
    )
    const phases = JSON.parse(raw) as { phase: string }[]
    for (const p of phases) console.log(`[clock tick probe] platform=${process.platform} ${JSON.stringify(p)}`)
    expect(phases.length, 'the probe reported both phases').toBe(2)
  } finally {
    await quitApp(app)
    fs.rmSync(userData, { recursive: true, force: true })
  }
})
