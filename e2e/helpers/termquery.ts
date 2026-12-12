/**
 * TERMQUERY gate specs' shared plumbing: a fresh app in tab view (every pane mounted), terminals added the way a user
 * adds them, and the small readers the gate specs use. Program sources are String.raw, so what the file says is what node
 * runs, escapes and all.
 */
import { expect, type ElectronApplication, type Page } from '@playwright/test'
import { _electron as electron } from 'playwright'
import path from 'path'
import fs from 'fs'
import os from 'os'
import { ensureE2eBuild } from './launch'

export interface TqApp { app: ElectronApplication; page: Page; dir: string }

/** One block of mixed output, about 64 KiB, varied by `n`: 256-colour and truecolour SGR, lines that wrap (300 columns),
 *  absolute (CUP) and relative (CUU/CUD/CUF) cursor moves, erase-in-line, tabs, box-drawing and accented text, background
 *  fills. No clear and no query: what `cat` of a coloured log or a build's output writes. A program source fragment. */
export const MIXED_BLOCK = String.raw`
const E = '\x1b'
function block(n) {
  let s = ''
  for (let i = 0; s.length < 65536; i++) {
    const k = (n * 131 + i) % 256
    switch (i % 6) {
      case 0: s += E + '[38;5;' + k + 'm' + 'colour line ' + n + '.' + i + ' ' + 'abcdefghij'.repeat(6) + E + '[0m\r\n'; break
      case 1: s += E + '[38;2;' + k + ';' + ((k * 7) % 256) + ';' + ((k * 13) % 256) + 'm' + 'x'.repeat(300) + E + '[0m\r\n'; break
      case 2: s += E + '[' + (1 + (k % 24)) + ';' + (1 + (k % 80)) + 'H' + E + '[1;4mcup ' + k + E + '[0m' + E + '[K'; break
      case 3: s += E + '[2A' + E + '[3C' + 'up' + E + '[2B\r\n'; break
      case 4: s += '\t' + 'tabbed\tcols\t' + k + ' ' + '─│é '.repeat(10) + '\r\n'; break
      default: s += E + '[48;5;' + k + 'm' + ' '.repeat(120) + E + '[49m\r\n'
    }
  }
  return s
}
`

export async function launchTq(prefix: string, programs: Record<string, string>, env: Record<string, string> = {}): Promise<TqApp> {
  ensureE2eBuild()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ terminals: [], workspaces: [], defaultShell: process.platform === 'win32' ? 'powershell' : 'bash', viewMode: 'tabs' }))
  for (const [f, src] of Object.entries(programs)) fs.writeFileSync(path.join(dir, f), src, 'utf8')
  const app = await electron.launch({
    args: [path.resolve('out/main/index.js'), `--user-data-dir=${dir}`, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    env: { ...process.env, NODE_ENV: 'test', TERMPOLIS_TEST_AGENTS: '1', ...env },
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  // The app has mounted when its test hook exists (the onboarding dialog, if shown, mounts with it).
  await page.waitForFunction(() => typeof (window as any).__termpolis_test_state === 'function')
  await page.evaluate(() => {
    try { localStorage.setItem('termpolis.onboarding.seen.v1', '1'); localStorage.setItem('termpolis.telemetry.optIn', '0') } catch { /* ignore */ }
  })
  const onboard = page.locator('[aria-labelledby="onboarding-title"]')
  if (await onboard.isVisible({ timeout: 5000 }).catch(() => false)) {
    await page.locator('button:has-text("Skip tour")').first().click({ force: true }).catch(() => {})
    await onboard.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {})
  }
  return { app, page, dir }
}

/** Add a terminal through the New Terminal dialog, as a user does; its id. */
export async function addTerminal(page: Page, name: string): Promise<string> {
  const before = await page.evaluate(() => ((window as any).__termpolis_test_state?.()?.terminals || []).length)
  await page.locator('button:has-text("+ Add Terminal")').first().click()
  await page.locator('h2:has-text("New Terminal")').locator('..').locator('input').first().fill(name)
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  await expect.poll(() => page.evaluate(() => ((window as any).__termpolis_test_state?.()?.terminals || []).length), { timeout: 20_000 }).toBe(before + 1)
  return page.evaluate(() => { const ts = (window as any).__termpolis_test_state().terminals; return ts[ts.length - 1].id as string })
}

export const writeTo = (page: Page, id: string, d: string): Promise<unknown> =>
  page.evaluate(({ id, d }) => (window as any).termpolis.writeToTerminal(id, d), { id, d })

/** Main's buffered output of a terminal (what a pane replays). */
export const outputOf = (page: Page, id: string): Promise<string> => page.evaluate(async (id) => {
  const r = await (window as any).termpolis.readTerminalBuffer(id)
  return (r && r.success && r.data && r.data.output) || ''
}, id)

export const quoted = (p: string): string => `"${p}"`

/** `node <program> <args>` typed into a terminal's shell. */
export const runNode = (page: Page, id: string, dir: string, program: string, ...args: Array<string | number>): Promise<unknown> =>
  writeTo(page, id, `node ${quoted(path.join(dir, program))} ${args.map((a) => (typeof a === 'number' ? String(a) : quoted(a))).join(' ')}\r`)

export interface ProcMetric { type: string; serviceName?: string; name?: string; pid: number; ws: number }

/** Electron's own processes (app.getAppMetrics), with their working sets in KiB. */
export const appMetrics = (app: ElectronApplication): Promise<ProcMetric[]> => app.evaluate(({ app }) =>
  app.getAppMetrics().map((m) => ({ type: m.type, serviceName: m.serviceName, name: m.name, pid: m.pid, ws: m.memory.workingSetSize })))

/**
 * Whether a metric is the utility process forked with this serviceName. Electron reports utilityProcess.fork's
 * serviceName option in ProcessMetric.name; ProcessMetric.serviceName is Chromium's service (node.mojom.NodeService).
 */
export const isUtility = (m: ProcMetric, serviceName: string): boolean => m.type === 'Utility' && m.name === serviceName

/** The pid of the utility process forked with this serviceName, or 0. */
export async function utilityPid(app: ElectronApplication, serviceName: string): Promise<number> {
  const m = (await appMetrics(app)).find((p) => isUtility(p, serviceName))
  return m ? m.pid : 0
}

export const stats = (xs: number[]): { n: number; p50: number; p95: number; max: number } => {
  const s = [...xs].sort((a, b) => a - b)
  const at = (q: number): number => s[Math.min(s.length - 1, Math.max(0, Math.ceil(s.length * q) - 1))] ?? -1
  return { n: s.length, p50: at(0.5), p95: at(0.95), max: s[s.length - 1] ?? -1 }
}

export const readJson = <T>(file: string): T => JSON.parse(fs.readFileSync(file, 'utf8')) as T

/** CPU seconds per process over a stretch: `start()` before it, `stop()` after (Electron's percentCPUUsage counts since
 *  the last getAppMetrics, so nothing else may read the metrics in between). Keyed by process type, a utility by its
 *  name, e.g. "Browser" (main), "Tab", "GPU", "Utility:termpolis-answers". */
export function cpuMeter(app: ElectronApplication): { start(): Promise<void>; stop(): Promise<Record<string, number>> } {
  let t0 = 0
  const read = (): Promise<Array<{ k: string; pct: number }>> => app.evaluate(({ app }) => app.getAppMetrics().map((m) =>
    ({ k: m.type === 'Utility' ? `Utility:${m.name}` : m.type, pct: m.cpu.percentCPUUsage })))
  return {
    async start() { await read(); t0 = Date.now() },
    async stop() {
      const ms = await read()
      const secs = (Date.now() - t0) / 1000
      const out: Record<string, number> = {}
      for (const m of ms) out[m.k] = Math.round(((out[m.k] ?? 0) + (m.pct / 100) * secs) * 100) / 100
      return out
    },
  }
}
