/**
 * DIAGNOSTIC ONLY (flake 459, mode 1). Lives on a wip branch; never lands, never part of the Tests gate.
 *
 * One Electron launch, 30 terminals one after another. Each is typed into at a different moment against its
 * own first prompt: terminals 0-19 at a fixed delay after the PTY was created (0 to 1900 ms, which straddles
 * the first prompt), terminals 20-29 at a fixed delay after the first prompt was seen on screen. The keys go
 * the way the terminal pane sends them (window.termpolis.writeToTerminal, one key at a time), so they take the
 * direct line to the pty host when it is bound and main when it is not.
 *
 * Per terminal it logs: when the PTY was created, when the first prompt showed, when the keys were sent, how
 * many keys main received for that id (all writes, the host's direct copies included), how many of those came
 * through main's own terminal:write listener (the via-main route), the sync marks main saw, and what the shell
 * printed. A lost command with all keys at main and none via main means the pty host wrote them and the shell
 * lost them; a lost command with fewer keys at main than sent means the hand-off lost them.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import os from 'os'
import { e2eLaunchArgs, ensureE2eBuild, quitApp } from './helpers/launch'

const SHELL = process.platform === 'win32' ? 'powershell' : 'bash'
const COUNT = 30
const PROMPT = /^(PS [^>]*>|.*[$#>] ?)$/

interface Rec {
  i: number
  mode: string
  delayMs: number
  createdAt: number
  promptAt: number | null
  sentAt: number
  sentDoneAt: number
  sentKeys: number
  mainKeys: number
  viaMainKeys: number
  syncMarks: number
  outputOk: boolean
  outputAt: number | null
  echoLines: string[]
  lost: boolean
  direct: unknown
}

async function lines(page: Page, id: string): Promise<string[]> {
  return page.evaluate((tid) => {
    const f = (window as unknown as { __termpolis_terminal_lines?: (t: string) => string[] }).__termpolis_terminal_lines
    return f ? f(tid) : []
  }, id)
}

async function mounted(page: Page, id: string): Promise<boolean> {
  return page.evaluate((tid) => {
    const f = (window as unknown as { __termpolis_terminal_size?: (t: string) => unknown }).__termpolis_terminal_size
    return !!f && f(tid) !== null
  }, id)
}

test.describe.configure({ mode: 'serial' })

test('typeahead diag: 30 terminals typed into at different offsets from the first prompt', async () => {
  test.setTimeout(15 * 60_000)
  ensureE2eBuild()
  const env: Record<string, string> = { ...(process.env as Record<string, string>), NODE_ENV: 'test', TERMPOLIS_TEST_AGENTS: '1' }
  delete env.TERMPOLIS_TEST_LAUNCH_INTRO
  const app: ElectronApplication = await electron.launch({ args: [...e2eLaunchArgs('typeahead-diag'), '--force-device-scale-factor=1'], env })
  const recs: Rec[] = []
  try {
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.waitForLoadState('domcontentloaded')
    // Main's own view: every terminal:write it is sent (the via-main route) and every sync mark, by id and time.
    await app.evaluate(({ ipcMain }) => {
      const g = globalThis as unknown as { __diagVia: Array<[string, number, number]>; __diagSync: Array<[number, number]> }
      g.__diagVia = []
      g.__diagSync = []
      ipcMain.on('terminal:write', (_e, m: { id: string; data: string }) => { g.__diagVia.push([m.id, Date.now(), typeof m.data === 'string' ? m.data.length : -1]) })
      ipcMain.on('terminal:direct-sync', (_e, m: unknown) => { g.__diagSync.push([Date.now(), JSON.stringify(m).length]) })
    })
    const run = Date.now()
    for (let i = 0; i < COUNT; i++) {
      const id = `typeahead-diag-${run}-${i}`
      const afterPrompt = i >= 20
      const delay = afterPrompt ? [0, 5, 20, 50, 100, 200, 400, 800, 1600, 0][i - 20] : i * 100
      const res = await page.evaluate(async ({ tid, shell, cwd }) => {
        const api = (window as unknown as { termpolis: { createTerminal: (...a: unknown[]) => Promise<{ success: boolean }> } }).termpolis
        return api.createTerminal(tid, shell, cwd)
      }, { tid: id, shell: SHELL, cwd: os.homedir() })
      expect(res.success, `terminal ${i} created`).toBe(true)
      const createdAt = Date.now()
      await app.evaluate(({ BrowserWindow }, data) => {
        BrowserWindow.getAllWindows()[0].webContents.send('mcp:terminal-created', data)
      }, { id, name: `typeahead-${i}`, shell: SHELL, cwd: os.homedir(), remote: true })
      let promptAt: number | null = null
      const seePrompt = async (): Promise<boolean> => {
        if (promptAt !== null) return true
        const l = (await lines(page, id).catch(() => [])).filter((x) => x !== '')
        if (l.some((x) => PROMPT.test(x))) { promptAt = Date.now(); return true }
        return false
      }
      if (afterPrompt) {
        const deadline = Date.now() + 30_000
        while (!(await seePrompt()) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10))
        await new Promise((r) => setTimeout(r, delay))
      } else {
        const wait = createdAt + delay - Date.now()
        if (wait > 0) await new Promise((r) => setTimeout(r, wait))
        await seePrompt()
      }
      const token = `Z${i}Q${i}Z`
      const cmd = `echo ${token}`
      const sentAt = Date.now()
      await page.evaluate(async ({ tid, text }) => {
        const api = (window as unknown as { termpolis: { writeToTerminal: (id: string, d: string) => void } }).termpolis
        for (const ch of text) { api.writeToTerminal(tid, ch); await new Promise((r) => setTimeout(r, 3)) }
        api.writeToTerminal(tid, '\r')
      }, { tid: id, text: cmd })
      const sentDoneAt = Date.now()
      let outputAt: number | null = null
      const until = Date.now() + 8000
      let ls: string[] = []
      while (Date.now() < until) {
        ls = await lines(page, id).catch(() => [])
        if (ls.filter((x) => x === token).length >= 1) { outputAt = Date.now(); break }
        await new Promise((r) => setTimeout(r, 50))
      }
      await seePrompt()
      const mainWrites = await page.evaluate(async () => {
        const api = (window as unknown as { termpolis: { __testTerminalWrites: () => Promise<{ data: Array<{ id: string; data: string }> }> } }).termpolis
        const r = await api.__testTerminalWrites()
        return r.data
      })
      const mine = mainWrites.filter((w) => w.id === id)
      const mainText = mine.map((w) => w.data).join('')
      const via = await app.evaluate((_a, tid) => {
        const g = globalThis as unknown as { __diagVia: Array<[string, number, number]> }
        return g.__diagVia.filter((v) => v[0] === tid).reduce((n, v) => n + v[2], 0)
      }, id)
      const syncs = await app.evaluate(() => (globalThis as unknown as { __diagSync: unknown[] }).__diagSync.length)
      const direct = await page.evaluate(() => {
        const api = (window as unknown as { termpolis: { terminalDataStats?: () => unknown } }).termpolis
        try { return api.terminalDataStats ? api.terminalDataStats() : null } catch { return null }
      })
      const out = ls.filter((x) => x.includes(`Z${i}Q${i}Z`))
      const rec: Rec = {
        i, mode: afterPrompt ? 'after-prompt' : 'after-create', delayMs: delay, createdAt: 0,
        promptAt: promptAt === null ? null : promptAt - createdAt,
        sentAt: sentAt - createdAt, sentDoneAt: sentDoneAt - createdAt, sentKeys: cmd.length + 1,
        mainKeys: mainText.length, viaMainKeys: via, syncMarks: syncs - 0,
        outputOk: ls.filter((x) => x === token).length === 1, outputAt: outputAt === null ? null : outputAt - createdAt,
        echoLines: out.slice(0, 4), lost: ls.filter((x) => x === token).length !== 1, direct,
      }
      recs.push(rec)
      const mounted_ = await mounted(page, id).catch(() => false)
      console.log(`typeahead DIAG ${i}: ${JSON.stringify({ ...rec, createdAt: undefined, mainText: mainText === cmd + '\r' ? 'exact' : mainText, mounted: mounted_ })}`)
    }
    const lost = recs.filter((r) => r.lost)
    const early = recs.filter((r) => r.promptAt === null || r.sentAt < r.promptAt)
    console.log(`typeahead DIAG SUMMARY: ${recs.length} terminals, ${lost.length} lost (${lost.map((r) => r.i).join(',') || 'none'}); ${early.length} typed before their first prompt, ${early.filter((r) => r.lost).length} of those lost`)
    expect(recs.length).toBe(COUNT)
    expect(lost.map((r) => r.i), 'terminals whose typed command never ran exactly once').toEqual([])
  } finally {
    await quitApp(app)
  }
})
