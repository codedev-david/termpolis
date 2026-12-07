/**
 * Launch timing: every launch writes one `[startup]` line to app.log (src/main/startupTiming.ts), naming how
 * long main took to load its modules, to `ready`, to create the window, to finish the launch work that holds
 * the window's page back, and when the renderer's first frame reached the screen.
 *
 * Two launches on one profile: the first is a fresh install's, the second an ordinary relaunch. The lines are
 * printed, so a run on a CI runner is also the measurement (e2e-soak with this spec; compare branches).
 * The bound is loose on purpose: this guards that the line exists and the window paints at all, and a CI
 * runner's timing is too noisy for a tight one.
 */
import { test, expect } from '@playwright/test'
import { _electron as electron } from 'playwright'
import path from 'path'
import fs from 'fs'
import { quitApp, ensureE2eBuild, e2eLaunchArgs, e2eUserDataDir } from './helpers/launch'

const LAUNCHES = 2

function startupLine(userData: string, skip: number): string {
  let text = ''
  try { text = fs.readFileSync(path.join(userData, 'app.log'), 'utf8') } catch { return '' }
  const lines = text.split(/\r?\n/).filter((l) => l.includes('[startup] '))
  return lines[skip] ?? ''
}

test('each launch logs one [startup] line once its first frame is painted', async () => {
  test.setTimeout(LAUNCHES * 120_000)
  ensureE2eBuild()
  const userData = e2eUserDataDir('startup')
  fs.writeFileSync(
    path.join(userData, 'session.json'),
    JSON.stringify({ terminals: [], workspaces: [], defaultShell: 'powershell', viewMode: 'tabs' }),
  )
  for (let i = 0; i < LAUNCHES; i++) {
    const app = await electron.launch({
      args: e2eLaunchArgs('startup'),
      env: { ...process.env, NODE_ENV: 'test', TERMPOLIS_TEST_AGENTS: '1' },
    })
    try {
      await app.firstWindow()
      let line = ''
      await expect.poll(() => (line = startupLine(userData, i)), { timeout: 60_000 }).toMatch(/painted=\d+ms/)
      console.log(`[startup launch ${i + 1}/${LAUNCHES}] ${line.slice(line.indexOf('[startup] '))}`)
      expect(line).toMatch(/modules=\d+ms .*ready=\d+ms .*window=\d+ms .*init=\d+ms .*painted=\d+ms \(renderer: script=\d+ms paint=\d+ms/)
      const painted = Number(/painted=(\d+)ms/.exec(line)![1])
      expect(painted).toBeLessThan(60_000)
    } finally {
      await quitApp(app)
    }
  }
})
