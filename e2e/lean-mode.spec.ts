/**
 * LEANMODE end to end in the real app. From 1.64.1 lean mode is on by default once the agents are connected: it
 * writes the skill and the two review commands into Claude Code's folder and adds the rule to the session-start
 * primer. Turned off, it takes them back and the choice is kept, across a disconnect too; disconnect and a refused
 * request leave nothing behind. A file of the same name the user already has is never touched.
 *
 * Every agent config lives in a scratch home passed as TERMPOLIS_TEST_AGENT_HOME, never the developer's real
 * ~/.claude*, ~/.codex or ~/.gemini.
 */
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { _electron as electron } from 'playwright'
import path from 'path'
import fs from 'fs'
import os from 'os'
import { e2eLaunchArgs, e2eUserDataDir, quitApp, ensureE2eBuild } from './helpers/launch'

const LABEL = 'lean-mode'
const MARK = 'Lean mode (on in Termpolis):'
const FILE_MARKER = '<!-- termpolis-lean v1 -->'
const FOREIGN = '---\ndescription: my own review\n---\nReview it my way.\n'

let app: ElectronApplication
let page: Page
let agentHome = ''

const claudePath = (...parts: string[]) => path.join(agentHome, '.claude', ...parts)
const SKILL = () => claudePath('skills', 'termpolis-lean', 'SKILL.md')
const REVIEW = () => claudePath('commands', 'termpolis-lean-review.md')
const AUDIT = () => claudePath('commands', 'termpolis-lean-audit.md')
const read = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : '')
const ledger = () => JSON.parse(fs.readFileSync(path.join(e2eUserDataDir(LABEL), 'agent-integration.json'), 'utf-8'))

const setIntegration = (req: { connect: boolean; primerHook?: boolean; leanMode?: boolean }) =>
  page.evaluate((r) => (window as any).termpolis.agentIntegrationSet(r), req)
const status = async () => (await page.evaluate(() => (window as any).termpolis.agentIntegrationStatus())).data

/** The session-start primer, as the SessionStart hook asks for it over MCP. */
async function sessionStartPrimer(): Promise<string> {
  const http = await import('http')
  const token = fs.readFileSync(path.join(e2eUserDataDir(LABEL), 'mcp-token'), 'utf-8').trim()
  const body = JSON.stringify({ jsonrpc: '2.0', method: 'tools/call', params: { name: 'memory_primer', arguments: { source: 'session-start', cwd: agentHome } }, id: 1 })
  const raw: string = await new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1', port: 9315, path: '/mcp', method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    }, (res) => { let d = ''; res.on('data', (c) => (d += c)); res.on('end', () => resolve(d)) })
    req.on('error', reject)
    req.write(body)
    req.end()
  })
  const data = JSON.parse(raw)
  expect(data.error, raw).toBeUndefined()
  return String(data.result?.content?.[0]?.text ?? '')
}

test.beforeAll(async () => {
  ensureE2eBuild()
  agentHome = fs.mkdtempSync(path.join(os.tmpdir(), 'termpolis-lean-home-'))
  for (const dir of ['.claude', '.codex']) fs.mkdirSync(path.join(agentHome, dir))
  // The user's own review command, with the name lean mode would use: it must never be touched.
  fs.mkdirSync(claudePath('commands'), { recursive: true })
  fs.writeFileSync(REVIEW(), FOREIGN)
  app = await electron.launch({
    args: e2eLaunchArgs(LABEL),
    env: { ...process.env, NODE_ENV: 'test', TERMPOLIS_TEST_AGENT_HOME: agentHome },
  })
  page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.waitForTimeout(5000)
})

test.afterAll(async () => {
  await quitApp(app)
  try { fs.rmSync(agentHome, { recursive: true, force: true }) } catch {}
})

test.describe.serial('Lean mode (real app)', () => {
  test('on by default: connecting writes the skill and audit command, keeps the user\'s own review command, and the primer carries the rule', async () => {
    const res = await setIntegration({ connect: true, primerHook: true })
    expect(res.success, JSON.stringify(res)).toBe(true)
    expect(res.data.status.leanMode).toBe(true)
    expect(read(SKILL())).toContain(FILE_MARKER)
    expect(read(SKILL())).toMatch(/^---\nname: termpolis-lean\n/)
    expect(read(AUDIT())).toContain(FILE_MARKER)
    expect(read(REVIEW())).toBe(FOREIGN)
    const rows = res.data.changes.filter((c: any) => String(c.what).startsWith('Lean mode'))
    expect(rows.find((c: any) => c.what === 'Lean mode review command')?.action).toBe('skipped')
    expect(rows.find((c: any) => c.what === 'Lean mode skill')?.action).toBe('add')
    // No choice is stored: the default is what is on.
    expect('leanMode' in ledger()).toBe(false)
    expect((await status()).leanMode).toBe(true)
    const primer = await sessionStartPrimer()
    expect(primer.split(MARK)).toHaveLength(2)
  })

  test('turned off: the lean files are removed, the user\'s file stays, the rule is gone and the choice is kept', async () => {
    const res = await setIntegration({ connect: true, leanMode: false })
    expect(res.data.status.leanMode).toBe(false)
    expect(res.data.status.leanTurnedOff).toBe(true)
    expect(fs.existsSync(SKILL())).toBe(false)
    expect(fs.existsSync(claudePath('skills', 'termpolis-lean'))).toBe(false)
    expect(fs.existsSync(AUDIT())).toBe(false)
    expect(read(REVIEW())).toBe(FOREIGN)
    expect(await sessionStartPrimer()).not.toContain(MARK)
    expect(ledger().leanMode).toBe(false)
  })

  test('an explicit off survives a disconnect and a reconnect', async () => {
    const off = await setIntegration({ connect: false })
    expect(off.data.status.connected).toBe(false)
    expect(ledger().leanMode).toBe(false)
    const back = await setIntegration({ connect: true, primerHook: true })
    expect(back.data.status.connected).toBe(true)
    expect(back.data.status.leanMode).toBe(false)
    expect(fs.existsSync(SKILL())).toBe(false)
    expect(await sessionStartPrimer()).not.toContain(MARK)
  })

  test('turned back on, then disconnected: disconnect takes the files back, and a reconnect brings the default (on) back', async () => {
    expect((await setIntegration({ connect: true, leanMode: true })).data.status.leanMode).toBe(true)
    expect(fs.existsSync(SKILL())).toBe(true)
    const off = await setIntegration({ connect: false })
    expect(off.data.status.connected).toBe(false)
    expect(fs.existsSync(SKILL())).toBe(false)
    expect(fs.existsSync(AUDIT())).toBe(false)
    expect(read(REVIEW())).toBe(FOREIGN)
    const l = ledger()
    expect('leanMode' in l).toBe(false)
    expect('leanFiles' in l).toBe(false)
    const back = await setIntegration({ connect: true, primerHook: true })
    expect(back.data.status.leanMode).toBe(true)
    expect(fs.existsSync(SKILL())).toBe(true)
    expect(read(REVIEW())).toBe(FOREIGN)
  })

  test('without the session-start memory hook it is off and its files go; turning lean on is refused; the hook back brings it back', async () => {
    const noHook = await setIntegration({ connect: true, primerHook: false })
    expect(noHook.data.status.primerHook).toBe(false)
    expect(noHook.data.status.leanMode).toBe(false)
    expect(fs.existsSync(SKILL())).toBe(false)
    const res = await setIntegration({ connect: true, leanMode: true })
    expect(res.data.status.leanMode).toBe(false)
    expect(res.data.changes.some((c: any) => c.what === 'Lean mode' && c.action === 'skipped')).toBe(true)
    expect(fs.existsSync(SKILL())).toBe(false)
    expect('leanMode' in ledger()).toBe(false)
    const hookBack = await setIntegration({ connect: true, primerHook: true })
    expect(hookBack.data.status.leanMode).toBe(true)
    expect(fs.existsSync(SKILL())).toBe(true)
    expect(read(REVIEW())).toBe(FOREIGN)
  })
})
