/**
 * Compaction re-primer E2E — verifies the FULL flow in the real Electron app:
 *
 *   terminal output "Compacting conversation" -> TerminalPane.onTerminalData
 *   -> useCompactionReprimer.onOutput (arms, debounces) -> injectAutoPrimer
 *   -> memoryBuildPrimer (real seeded memory, relevance gate) -> writeToTerminal
 *   (bracketed paste of the one-line memory_primer POINTER — not the digest)
 *
 * Seeds a real memory, detects an agent via injected output, feeds the compaction
 * marker, then asserts a bracketed-paste re-prime actually reached the terminal — the
 * one bit unit tests couldn't cover (the TerminalPane wiring + the real paste).
 * The launch primer is disabled so the only bracketed paste is the re-prime.
 *
 * The pointer is typed only where something runs in the terminal besides its shell: the app asks
 * the OS (terminalShellAlone, shellAlone.ts) before the paste and before the Enter. The injected
 * output above is no process, so the first terminal gets a real one to stand in for the agent,
 * and a second terminal with none proves that nothing is typed at a bare shell prompt.
 *
 * Since 1.63.1 nothing is typed into a Claude Code whose profile has Termpolis's SessionStart memory
 * hook either (claudeHookLoadsMemory): the hook loads the digest again after a compaction by itself.
 * Skipping the tour connects the agents with that hook on, so the re-prime is tested on a profile
 * that has the hook switched off, and a last terminal proves that a Claude with the hook gets nothing
 * typed. The agent configs live in this spec's own scratch home, so switching the hook leaves the
 * one the other specs share alone.
 */
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { _electron as electron } from 'playwright'
import path from 'path'
import fs from 'fs'
import os from 'os'
import { quitApp, ensureE2eBuild } from './helpers/launch'

let app: ElectronApplication
let page: Page
let isolatedUserData: string
let agentHome: string

const MARKER = 'E2E-REPRIME-MARKER'
const BP_START = '\x1b[200~'

test.beforeAll(async () => {
  ensureE2eBuild()

  isolatedUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'termpolis-reprime-'))
  agentHome = fs.mkdtempSync(path.join(os.tmpdir(), 'termpolis-reprime-home-'))
  fs.writeFileSync(
    path.join(isolatedUserData, 'session.json'),
    JSON.stringify({ terminals: [], workspaces: [], defaultShell: 'powershell', viewMode: 'tabs' }),
  )

  app = await electron.launch({
    args: [
      path.resolve('out/main/index.js'),
      `--user-data-dir=${isolatedUserData}`,
      ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
    ],
    env: { ...process.env, NODE_ENV: 'test', TERMPOLIS_TEST_AGENTS: '1', TERMPOLIS_TEST_AGENT_HOME: agentHome, TERMPOLIS_TEST_CONSOLE_LIST: '1', TERMPOLIS_SHELLFLAKE_DIAG_FILE: path.join(isolatedUserData, 'shellflake-diag.jsonl') }, // SHELLFLAKE :425 diag (diag branch only)
  })
  page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.waitForTimeout(1500)

  await page.evaluate(() => {
    try {
      localStorage.setItem('termpolis.onboarding.seen.v1', '1')
      localStorage.setItem('termpolis.telemetry.optIn', '0')
      // Isolate the re-prime: disable the launch primer so the ONLY bracketed paste
      // is the compaction re-prime; ensure the re-prime is on.
      localStorage.setItem('termpolis.memory.autoPrimerOnLaunch', '0')
      localStorage.setItem('termpolis.memory.autoReprimeOnCompaction', '1')
    } catch {}
  })
  const dlg = page.locator('[aria-labelledby="onboarding-title"]')
  if (await dlg.isVisible({ timeout: 5000 }).catch(() => false)) {
    await page.locator('button:has-text("Skip tour")').first().click({ force: true }).catch(() => {})
    await dlg.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {})
  }
})

test.afterAll(async () => {
  await quitApp(app)
  for (const dir of [isolatedUserData, agentHome]) {
    if (dir) try { fs.rmSync(dir, { recursive: true, force: true }) } catch {}
  }
})

async function createTerminal(name: string): Promise<void> {
  await page.locator('button:has-text("+ Add Terminal")').first().click()
  await page.waitForTimeout(400)
  const nameInput = page.locator('h2:has-text("New Terminal")').locator('..').locator('input').first()
  await nameInput.fill(name)
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  await page.waitForTimeout(1500)
}

/** The id of the terminal created last. */
async function lastTerminalId(): Promise<string> {
  return page.evaluate(() => {
    const ts = (window as any).__termpolis_test_state?.()?.terminals || []
    return ts.length ? ts[ts.length - 1].id : ''
  })
}

/**
 * Asks the OS "does nothing run in this terminal but its shell?" until the answer is the one
 * wanted or `ms` is up, and returns the last answer: true, false, null (it cannot tell) or
 * undefined (the call failed). `alone` wants a definite yes. `running` wants anything else: a
 * process seen there, or an OS that cannot tell (the re-primer then types as it always did).
 * On Windows each answer takes a second or two, so this is a deadline, not a count. For `alone` it
 * also stops once the OS has said nothing six times running: a shell it cannot read is not going
 * to be read, and waiting out the whole budget for it only delays the skip.
 */
async function askShellAlone(termId: string, wanted: 'alone' | 'running', ms: number): Promise<boolean | null | undefined> {
  return page.evaluate(async ({ id, want, budget }) => {
    const api = (window as any).termpolis
    const until = Date.now() + budget
    let last: boolean | null | undefined
    let silent = 0 // answers in a row that were null (it cannot tell) or undefined (the call failed)
    while (Date.now() < until) {
      const r = await api.terminalShellAlone(id)
      last = r && r.success ? r.data : undefined
      if (want === 'alone' ? last === true : last !== true) break
      silent = last === null || last === undefined ? silent + 1 : 0
      if (want === 'alone' && silent >= 6) break
      await new Promise((res) => setTimeout(res, 500))
    }
    return last
  }, { id: termId, want: wanted, budget: ms })
}

/**
 * Waits until the terminal's shell has drawn its prompt (`submitted` false) or has taken a line in
 * after it (`submitted` true), read from the prompt reports Termpolis's shell integration writes
 * (OSC 9;9 from PowerShell, OSC 7 from bash, zsh and fish), or until `ms` is up. PowerShell on
 * macOS and Linux starts slowly, and a line typed before its line editor is up loses its Enter, so
 * the test types its own command only once the prompt is there, and where the OS cannot see the
 * command run it waits for the line to go in instead.
 */
async function waitForShellLine(termId: string, submitted: boolean, ms: number): Promise<boolean> {
  return page.evaluate(async ({ id, wantIn, budget }) => {
    const api = (window as any).termpolis
    const until = Date.now() + budget
    while (Date.now() < until) {
      const r = await api.readTerminalBuffer(id)
      const out: string = (r && r.success && r.data && r.data.output) || ''
      const last = Math.max(out.lastIndexOf('\x1b]9;9;'), out.lastIndexOf('\x1b]7;'))
      if (last >= 0 && (!wantIn || out.indexOf('\n', last) >= 0)) return true
      await new Promise((res) => setTimeout(res, 250))
    }
    return false
  }, { id: termId, wantIn: submitted, budget: ms })
}

/** What Agent Integration says about the profile, as the re-primer's guard reads it (agents:integration-memory-hook,
 *  the ledger's two answers): connected, and whether the memory hook is on. */
async function hookStatus(): Promise<{ connected: unknown; primerHook: unknown }> {
  return page.evaluate(async () => {
    const r = await (window as any).termpolis.agentIntegrationMemoryHook()
    return { connected: r?.data?.connected, primerHook: r?.data?.primerHook }
  })
}

/** A new terminal with a real process running in it, for the OS to find there (see the first re-prime test). */
async function terminalRunningNode(name: string): Promise<string> {
  await createTerminal(name)
  const termId = await lastTerminalId()
  expect(termId).toBeTruthy()
  // Typed once the shell's prompt is up (a line typed into a PowerShell still starting on macOS loses its Enter).
  expect(await waitForShellLine(termId, false, 30_000), 'expected the shell to report its prompt (OSC 9;9 or OSC 7) within 30 s').toBe(true)
  await page.evaluate((id) => (window as any).termpolis.writeToTerminal(id, 'node -e "setInterval(Boolean,1e3)"\r'), termId)
  const running = await askShellAlone(termId, 'running', 45_000)
  if (running === null) expect(await waitForShellLine(termId, true, 15_000), 'expected the shell to take the node line in').toBe(true)
  expect(running, 'expected the OS to see node running in the terminal').not.toBe(true)
  return termId
}

/** Shows an agent's banner in the terminal, then a compaction marker, as the first re-prime test does. */
async function compactionAfter(termId: string, banner: string): Promise<void> {
  await page.evaluate(({ id, text }) => (window as any).termpolis.__testTerminalData(id, text), { id: termId, text: banner })
  await page.waitForTimeout(1200) // let agent detection re-render (updates the re-primer's agent ref)
  await page.evaluate((id) => (window as any).termpolis.__testTerminalData(id, '✻ Compacting conversation… (2m 30s)\r\n'), termId)
}

/** The first bracketed paste written to one terminal within `ms`, or null. */
async function firstPaste(termId: string, ms: number): Promise<string | null> {
  return page.evaluate(async ({ id, bp, budget }) => {
    const api = (window as any).termpolis
    const until = Date.now() + budget
    while (Date.now() < until) {
      const r = await api.__testTerminalWrites()
      const hit = ((r && r.data) || []).find((w: any) => w.id === id && typeof w.data === 'string' && w.data.includes(bp))
      if (hit) return hit.data
      await new Promise((res) => setTimeout(res, 200))
    }
    return null
  }, { id: termId, bp: BP_START, budget: ms })
}

/** Connects the agents with Termpolis's SessionStart memory hook on or off, and returns the status after. */
async function setMemoryHook(on: boolean): Promise<{ connected: unknown; primerHook: unknown }> {
  const res = await page.evaluate((primerHook) => (window as any).termpolis.agentIntegrationSet({ connect: true, primerHook }), on)
  expect(res?.success, JSON.stringify(res)).toBe(true)
  return hookStatus()
}

/** The bracketed pastes written to one terminal so far (a pointer is one). */
async function pastesTo(termId: string): Promise<number> {
  return page.evaluate(async ({ id, bp }) => {
    const r = await (window as any).termpolis.__testTerminalWrites()
    return ((r && r.data) || []).filter((w: any) => w.id === id && typeof w.data === 'string' && w.data.includes(bp)).length
  }, { id: termId, bp: BP_START })
}

// How long the first test saw the re-prime take, so the last one waits longer than that.
let rePrimeMs = 8000

test.describe.serial('Compaction re-primer (real app, full flow)', () => {
  test('seeded memory produces a non-empty primer (precondition)', async () => {
    const primer = await page.evaluate(async (marker) => {
      const api = (window as any).termpolis
      await api.memoryWrite({
        agentId: 'e2e', kind: 'fact',
        content: `${marker} recent work, key decisions, conventions and context for this project auth module`,
      })
      const r = await api.memoryBuildPrimer('recent work, decisions, conventions, and context for proj')
      return (r && r.data) || ''
    }, MARKER)
    expect(primer).toContain(MARKER)
  })

  test('the profile has no memory hook (precondition: the re-prime is for a Claude that cannot load its memory itself)', async () => {
    // Skipping the tour answers its first step as shown: connected, with the memory hook on. A Claude
    // Code with that hook gets no re-prime typed (the last test), so switch it off here, once the
    // tour's own answer is in: sent after it, the tour's would switch the hook back on.
    const tour = await page.evaluate(async () => {
      const until = Date.now() + 5000
      let r: any = null
      while (Date.now() < until) {
        r = await (window as any).termpolis.agentIntegrationStatus()
        if (r?.data?.consent != null) break
        await new Promise((res) => setTimeout(res, 100))
      }
      return { consent: r?.data?.consent ?? null, connected: r?.data?.connected, primerHook: r?.data?.primerHook }
    })
    // Without the tour's answer in, a late one could switch the hook back on after this test switched it off.
    expect(tour.consent, `expected the tour's answer within 5 s, got ${JSON.stringify(tour)}`).not.toBeNull()
    expect(await setMemoryHook(false)).toEqual({ connected: true, primerHook: false })
  })

  test('a "Compacting conversation" marker triggers a re-prime paste into the terminal', async () => {
    await createTerminal('Reprime1')
    const termId = await lastTerminalId()
    expect(termId).toBeTruthy()

    // 0) A real process in the terminal, for the OS to find there. The injected output below is
    //    no agent, and the pointer is not typed where nothing runs but the shell. Not mock-claude:
    //    it opens on a trust prompt, which the re-primer waits out. Typed once the shell's prompt is
    //    up: a line typed into a PowerShell still starting on macOS loses its Enter, and the guard
    //    (rightly) types nothing onto a shell prompt holding an unsent line.
    expect(await waitForShellLine(termId, false, 30_000), 'expected the shell to report its prompt (OSC 9;9 or OSC 7) within 30 s').toBe(true)
    await page.evaluate((id) => (window as any).termpolis.writeToTerminal(id, 'node -e "setInterval(Boolean,1e3)"\r'), termId)
    const running = await askShellAlone(termId, 'running', 45_000)
    if (running === null) expect(await waitForShellLine(termId, true, 15_000), 'expected the shell to take the node line in').toBe(true)
    expect(running, 'expected the OS to see node running in the terminal (is `node` on the PATH of the terminals the app opens?)').not.toBe(true)
    // Where the OS cannot read the shell only the screen half of the guard runs (the shell's prompt
    // report, which shows node's line went in), not the OS half. Say so in the report.
    if (running === null) test.info().annotations.push({ type: 'note', description: 'the OS cannot tell what runs in this shell: only the prompt-report half of the guard was exercised here' })

    // 1) Detect an agent (the re-primer only fires when an agent is present). The
    //    launch primer is disabled, so this does NOT paste.
    await page.evaluate((id) => (window as any).termpolis.__testTerminalData(id, 'claude code v1.0 starting\r\n'),
      termId)
    await page.waitForTimeout(1200) // let agent detection re-render (updates the re-primer's agent ref)

    // 2) Feed the compaction marker → the re-primer arms and, once output settles
    //    (~3s debounce), fires injectAutoPrimer.
    await page.evaluate((id) => (window as any).termpolis.__testTerminalData(id, '✻ Compacting conversation… (2m 30s)\r\n'),
      termId)
    const fedAt = Date.now()

    // 3) Poll the recorded terminal writes for the bracketed-paste re-prime. The deadline covers
    //    the 3s debounce, the screen reads and the OS question before the paste (a second or two on Windows).
    const pasted: string | null = await page.evaluate(async ({ id, bp }) => {
      const api = (window as any).termpolis
      const until = Date.now() + 40_000
      while (Date.now() < until) {
        const r = await api.__testTerminalWrites()
        const writes = (r && r.data) || []
        const hit = writes.find((w: any) => w.id === id && typeof w.data === 'string' && w.data.includes(bp))
        if (hit) return hit.data
        await new Promise((res) => setTimeout(res, 200))
      }
      return null
    }, { id: termId, bp: BP_START })
    rePrimeMs = Date.now() - fedAt

    expect(pasted, 'expected a bracketed-paste re-prime to reach the terminal').toBeTruthy()
    // The paste is the one-line pointer (content loads behind the scenes via MCP),
    // framed as background only — never the digest itself, never an auto-continue.
    expect(pasted).toContain('memory_primer')
    expect(pasted).toContain('do NOT act on it')
    expect(pasted).not.toContain(MARKER)
  })

  test('no second re-prime fires within the cooldown (one paste per compaction)', async () => {
    const before: number = await page.evaluate(async () => {
      const r = await (window as any).termpolis.__testTerminalWrites()
      return ((r && r.data) || []).filter((w: any) => typeof w.data === 'string' && w.data.includes('\x1b[200~')).length
    })
    // A lingering marker in the same window must not re-fire (cooldown guards it).
    const termId: string = await page.evaluate(() => {
      const ts = (window as any).__termpolis_test_state?.()?.terminals || []
      return ts.length ? ts[ts.length - 1].id : ''
    })
    await page.evaluate((id) => (window as any).termpolis.__testTerminalData(id, 'Compacting conversation again\r\n'), termId)
    await page.waitForTimeout(4500)
    const after: number = await page.evaluate(async () => {
      const r = await (window as any).termpolis.__testTerminalWrites()
      return ((r && r.data) || []).filter((w: any) => typeof w.data === 'string' && w.data.includes('\x1b[200~')).length
    })
    expect(after).toBe(before) // cooldown held — no extra paste
  })

  test('nothing is typed at the prompt of a terminal whose agent has exited', async () => {
    // Only the shell runs here: what an agent that died at startup leaves behind. The same
    // signals as above (an agent on screen, a compaction marker) and the same app, so the one
    // difference is what the OS says runs in the terminal.
    await createTerminal('Reprime2')
    const termId = await lastTerminalId()
    expect(termId).toBeTruthy()
    const alone = await askShellAlone(termId, 'alone', 15_000)
    // The OS reads a terminal's processes only for the shells it knows (bash, zsh, fish, sh, ksh,
    // and PowerShell, cmd and Git Bash on Windows). For any other shell it answers null, and the
    // guard has nothing to act on: the pointer is typed, as it always was.
    test.skip(alone === null, "the OS cannot tell what runs in this terminal's shell, so the guard has nothing to act on")
    expect(alone, 'expected the OS to say only the shell runs in the idle terminal').toBe(true)

    await page.evaluate((id) => (window as any).termpolis.__testTerminalData(id, 'claude code v1.0 starting\r\n'),
      termId)
    await page.waitForTimeout(1200)
    await page.evaluate((id) => (window as any).termpolis.__testTerminalData(id, '✻ Compacting conversation… (2m 30s)\r\n'),
      termId)

    // Longer than the first test saw the same flow take, so a pointer that was going to be typed has been.
    // That first test is this one's control: the describe is serial, so this runs only after the same
    // flow, fed the same two signals, typed its pointer where a process ran. The unit tests
    // (useAutoPrimer.test.tsx) show the flow reaching the OS question here; this shows the real OS
    // answering it for an idle terminal and the real app honouring the answer.
    await page.waitForTimeout(Math.max(12_000, rePrimeMs * 2 + 3000))
    expect(await pastesTo(termId), 'a pointer was typed at a bare shell prompt').toBe(0)
    // Still only a shell: the silence is the OS's answer, not an agent that came and went.
    expect(await askShellAlone(termId, 'alone', 10_000)).toBe(true)
  })

  test("nothing is typed into a Claude Code whose profile has Termpolis's memory hook", async () => {
    // The hook loads the digest again after a compaction by itself (SessionStart, source compact).
    // The same flow as the first terminal, a process running included, so the one difference is the hook.
    expect(await setMemoryHook(true)).toEqual({ connected: true, primerHook: true })
    const termId = await terminalRunningNode('Reprime3')
    await compactionAfter(termId, 'claude code v1.0 starting\r\n')

    // Longer than the first test saw the same flow take to type its pointer, as in the test above.
    await page.waitForTimeout(Math.max(12_000, rePrimeMs * 2 + 3000))
    expect(await pastesTo(termId), 'a pointer was typed into a Claude that loads its memory itself').toBe(0)
    // What the guard read over that window: still connected with the hook on.
    expect(await hookStatus()).toEqual({ connected: true, primerHook: true })
  })

  test('with the hook still on, the same compaction in a Codex terminal is re-primed (the hook is why the Claude got nothing)', async () => {
    // The positive control for the test above: the same hook state, the same flow and marker, and only the agent
    // differs. Codex has no SessionStart hook, so the guard lets its re-prime through. A paste here shows the marker is
    // seen and the re-prime fires with the hook on, so the empty Claude terminal above is the guard's doing.
    expect(await hookStatus()).toEqual({ connected: true, primerHook: true })
    const termId = await terminalRunningNode('Reprime4')
    await compactionAfter(termId, 'OpenAI Codex v0.1 starting\r\n')
    const pasted = await firstPaste(termId, 40_000)
    expect(pasted, 'expected the re-prime to reach a Codex terminal with the hook on').toBeTruthy()
    expect(pasted).toContain('memory_primer')
  })
})

/**
 * shellAlone (v1.54.2) is the guard that stops a task being typed at a bare prompt: it asks the OS whether anything but
 * the shell runs in a terminal. On Windows it reads the terminal's console with a small helper script. That helper used
 * to be forked from the main process on every ask (0.1-0.3 s of the thread that echoes keystrokes, on a busy laptop);
 * it now runs through the proc host (utility process). Its failure mode is SILENT: if the helper cannot run, every answer
 * is "cannot tell" (null) and the guard is off. So this drives a REAL cmd.exe: alone at its prompt it answers true, with
 * a program running on its console it answers false, and after that program ends it answers true again.
 * Windows only: the other platforms ask ps and pgrep, which tests/electron/shellAlone.test.ts covers.
 */
test.describe.serial('shellAlone answers for a real shell, through the proc host (Windows)', () => {
  test.skip(process.platform !== 'win32', 'Windows reads the console; Unix asks ps and pgrep (unit-tested)')

  const ID = 'e2e-shell-alone-cmd'
  // SHELLFLAKE :425 diag (diag branch only, never lands): when the test wrote, the pane just after the Ctrl+C, and how far
  // into the app's diag file (main's writes and asks, the helper's lists with image names) the last print reached.
  const diagT: Record<string, number> = {}
  let paneAfterCtrlC: unknown = null
  let diagOffset = 0

  /** Ask until the answer is `want` (the console takes a moment to show a program starting or ending). */
  async function aloneBecomes(want: boolean): Promise<boolean | null> {
    return page.evaluate(async ({ id, want: w }) => {
      const api = (window as any).termpolis
      let last: boolean | null = null
      const asks = ((window as any).__shellAloneAsks = (window as any).__shellAloneAsks || [])
      for (let i = 0; i < 40; i++) { // up to ~40 s: the helper takes 1-2 s a try
        const t0 = Date.now()
        const r = await api.terminalShellAlone(id)
        last = r && r.success ? r.data : null
        const ask: Record<string, unknown> = { t0, at: Date.now(), want: w, reply: r }
        asks.push(ask)
        if (last === w) return last
        // the pane only on an ask that goes round again, so the diag adds nothing between the answer and the test's return
        ask.pane = await api.readTerminalBuffer(id).then((b: any) => b && b.success && b.data ? String(b.data.output).slice(-400) : b, (e: unknown) => String(e))
        ask.paneAt = Date.now()
        await new Promise((res) => setTimeout(res, 500))
      }
      return last
    }, { id: ID, want })
  }

  test('opens a real cmd.exe', async () => {
    const res = await page.evaluate(async (id) => (window as any).termpolis.createTerminal(id, 'cmd', 'C:\\Windows'), ID)
    expect(res.success, JSON.stringify(res)).toBe(true)
  })

  test('answers true when nothing but the shell runs (never null: null would switch the guard off)', async () => {
    expect(await aloneBecomes(true)).toBe(true)
  })

  test('answers false while a program runs on the shell\'s console', async () => {
    // SHELLFLAKE :425: a "not alone" can come from a pid that lives for a moment (CI-1c decided ~10 ms after the write,
    // sooner than timeout.exe was ever seen listed, and the Ctrl+C that followed reached nothing). So a false answer
    // decides only when a fresh read of the console (test-only channel, pids only: consoleListTestIpc.ts) lists a pid
    // that was not there just before the write AND a second fresh read >= 20 ms later still lists it. Same 40 asks as
    // aloneBecomes, no wait made longer. Every new pid seen is recorded (annotation + a SHELLALONE-EXTRA-PID line for the
    // soak reader), the ones gone at the second read marked TRANSIENT.
    const out = await page.evaluate(async (id) => {
      const api = (window as any).termpolis
      const tc = (window as any).termpolisTestConsole
      const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms))
      const read = async (): Promise<number[] | null> => {
        const r = await tc.list(id)
        return r && r.success && r.data && Array.isArray(r.data.list) ? r.data.list : null
      }
      let base: number[] | null = null
      for (let i = 0; i < 5 && base === null; i++) { base = await read(); if (base === null) await sleep(500) }
      if (base === null) return { result: 'no-baseline' as const, sightings: [] as object[] }
      const before = new Set(base)
      const t0 = performance.now()
      await api.writeToTerminal(id, 'cmd /c exit & %SystemRoot%\\System32\\timeout.exe /t 60 /nobreak >nul\r') // SHELLFLAKE :425 DECOY (decoy branch only, never lands): a short-lived cmd.exe on the console first. Windows' own timeout: with Git's usr\bin ahead on PATH (CI runs Playwright under Git bash) a bare `timeout` is GNU coreutils, which rejects /t and exits at once
      const sightings: object[] = []
      const seen = new Set<number>()
      let last: boolean | null = null
      for (let i = 0; i < 40; i++) { // up to ~40 s: the helper takes 1-2 s a try
        const r = await api.terminalShellAlone(id)
        last = r && r.success ? r.data : null
        if (last === false) {
          const a = await read()
          const tA = performance.now()
          const fresh = a === null ? [] : a.filter((p) => !before.has(p))
          if (a === null || fresh.length === 0) {
            sightings.push({ pid: null, ask: i, msAfterWrite: Math.round(tA - t0), note: a === null ? 'fresh read failed' : 'not alone, but no new pid on the fresh read' })
          } else {
            do await sleep(20 - (performance.now() - tA)); while (performance.now() - tA < 20)
            const b = await read()
            const gap = Math.round(performance.now() - tA)
            const persisted = fresh.filter((p) => b !== null && b.includes(p))
            for (const pid of fresh) {
              if (seen.has(pid)) continue
              if (b === null) { sightings.push({ pid, ask: i, msAfterWrite: Math.round(tA - t0), persisted: null, note: 'second read failed' }); continue }
              seen.add(pid)
              const kept = persisted.includes(pid)
              sightings.push({ pid, ask: i, msAfterWrite: Math.round(tA - t0), persisted: kept, transient: !kept, secondReadMs: gap })
            }
            if (persisted.length > 0) return { result: false as const, sightings }
          }
        }
        await sleep(500)
      }
      return { result: last === false ? ('transient-only' as const) : last, sightings }
    }, ID)
    for (const s of out.sightings) {
      test.info().annotations.push({ type: 'shellalone-extra-pid', description: JSON.stringify(s) })
      console.log(`SHELLALONE-EXTRA-PID ${JSON.stringify(s)}`)
    }
    expect(out.result, JSON.stringify(out.sightings)).toBe(false)
  })

  test('answers true again once that program has ended', async () => {
    diagT.ctrlcA = Date.now()
    await page.evaluate((id) => (window as any).termpolis.writeToTerminal(id, '\x03'), ID)
    diagT.ctrlcB = Date.now()
    paneAfterCtrlC = await page.evaluate(async (id) => {
      const b = await (window as any).termpolis.readTerminalBuffer(id).catch((e: unknown) => String(e))
      return { at: Date.now(), pane: b && b.success && b.data ? String(b.data.output).slice(-400) : b }
    }, ID).catch((e: unknown) => String(e))
    expect(await aloneBecomes(true)).toBe(true)
  })

  test('closes the terminal', async () => {
    await page.evaluate((id) => (window as any).termpolis.killTerminal(id), ID)
  })

  // SHELLFLAKE :425 decoy-design PROBE (probe branch only, never lands, asserts nothing). Each variant opens its own cmd.exe,
  // waits until shellAlone says alone, takes a pid baseline through the test-only console list, writes, and reads the list
  // (pids only) on a schedule. 'lines-ctrlc' / 'amp-ctrlc': a ~2 s ping first, a Ctrl+C once ping is listed, then reads
  // 1, 2.5 and 4 s after it: does the timeout.exe that follows still start after a Ctrl+C on the line before it (two lines)
  // and on the same '&' line? 'decoy-trace': the pair's decoy design (cmd /c exit, then timeout.exe on its own line), no
  // Ctrl+C, reads back to back for 1.5 s: is the decoy listed before timeout.exe and gone soon after?
  const TIMEOUT_LINE = '%SystemRoot%\\System32\\timeout.exe /t 60 /nobreak >nul\r'
  const PROBES: Record<string, string> = {
    'lines-ctrlc': 'ping -n 3 127.0.0.1 >nul\r' + TIMEOUT_LINE,
    'amp-ctrlc': 'ping -n 3 127.0.0.1 >nul & ' + TIMEOUT_LINE,
    'decoy-trace': 'cmd /c exit\r' + TIMEOUT_LINE,
  }
  for (const [variant, line] of Object.entries(PROBES)) {
    test(`PROBE decoy design ${variant}`, async () => {
      const out = await page.evaluate(async ({ id, variant: v, line: text }) => {
        const api = (window as any).termpolis
        const tc = (window as any).termpolisTestConsole
        const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms))
        const reads: object[] = []
        let t0 = performance.now()
        const read = async (tag: string): Promise<number[] | null> => {
          const r = await tc.list(id)
          const list = r && r.success && r.data && Array.isArray(r.data.list) ? r.data.list : null
          reads.push({ tag, ms: Math.round(performance.now() - t0), list })
          return list
        }
        const created = await api.createTerminal(id, 'cmd', 'C:\\Windows')
        let alone: unknown = null
        for (let i = 0; i < 40 && alone !== true; i++) {
          const r = await api.terminalShellAlone(id)
          alone = r && r.success ? r.data : null
          if (alone !== true) await sleep(500)
        }
        const base = await read('base')
        t0 = performance.now()
        await api.writeToTerminal(id, text)
        let ctrlcMs: number | null = null
        if (v === 'decoy-trace') {
          while (performance.now() - t0 < 1500) await read('trace')
        } else {
          // the Ctrl+C once a pid new since the baseline is listed (the ping), or at 1 s if none is seen
          while (performance.now() - t0 < 1000) {
            const l = await read('pre')
            if (l && base && l.some((p) => !base.includes(p))) break
            await sleep(50)
          }
          ctrlcMs = Math.round(performance.now() - t0)
          await api.writeToTerminal(id, '\x03')
          for (const at of [1000, 2500, 4000]) {
            const wait = ctrlcMs + at - (performance.now() - t0)
            if (wait > 0) await sleep(wait)
            await read(`afterC+${at}`)
          }
        }
        const pane = await api.readTerminalBuffer(id).then((b: any) => b && b.success && b.data ? String(b.data.output).slice(-600) : b, (e: unknown) => String(e))
        await api.writeToTerminal(id, '\x03')
        await sleep(300)
        await api.writeToTerminal(id, '\x03')
        await sleep(300)
        await api.killTerminal(id)
        return { variant: v, created: created && created.success, alone, base, ctrlcMs, reads, pane }
      }, { id: `e2e-decoy-probe-${variant}`, variant, line })
      console.log(`SHELLFLAKE-DECOY-PROBE ${JSON.stringify(out)}`)
    })
  }

  // SHELLFLAKE :425 diagnostic (diag branch only, never lands), every test of this block, pass or fail: the asks since the last
  // print (reply, and the pane on each ask that went round again), the test's write times, the pane just after the Ctrl+C,
  // the shell's pane now, the console-list counters, and the app's diag lines since the last print. Asserts nothing, waits for nothing.
  // eslint-disable-next-line no-empty-pattern -- Playwright reads the first argument's fixtures, and this hook uses none
  test.afterEach(async ({}, testInfo) => {
    const file = path.join(isolatedUserData, 'shellflake-diag.jsonl')
    let lines: string[] = []
    try {
      const all = fs.readFileSync(file, 'utf8')
      lines = all.slice(diagOffset).split('\n').filter((l) => l.length > 0)
      diagOffset = all.length
    } catch (e) {
      lines = [`(no diag file: ${String(e)})`]
    }
    if (testInfo.title.startsWith('opens')) return
    const seen = await page.evaluate(async (id) => {
      const api = (window as any).termpolis
      const buf = await api.readTerminalBuffer(id).catch((e: unknown) => ({ success: false, error: String(e) }))
      const diag = await api.collectDiagnostics().catch((e: unknown) => ({ success: false, error: String(e) }))
      const asks = (window as any).__shellAloneAsks || []
      ;(window as any).__shellAloneAsks = []
      return { now: Date.now(), output: buf && buf.success && buf.data ? String(buf.data.output).slice(-600) : buf, asks, diag }
    }, ID).catch((e: unknown) => ({ error: String(e) }))
    const { diag, ...rest } = seen as { diag?: unknown }
    const consoleList = JSON.stringify(diag ?? null).match(/"consoleList":\{[^}]*\}/)
    console.log(`SHELLFLAKE-425-DIAG ${JSON.stringify({ test: testInfo.title, status: testInfo.status, retry: testInfo.retry, duration: testInfo.duration, diagT, paneAfterCtrlC: testInfo.title.startsWith('answers true again') ? paneAfterCtrlC : undefined, ...rest, consoleList: consoleList ? consoleList[0] : null, keptEnv: process.env.TERMPOLIS_CONSOLE_LIST_KEPT ?? null, appDiag: lines })}`)
  })
})
