// The mock agents of e2e/account-chooser.spec.ts (e2e/mocks/mock-agents.cjs), proven against the
// real thing they stand in for: on a real PTY, in each real shell this machine has (Git Bash,
// PowerShell, cmd on Windows; bash elsewhere), through the e2e shims first on PATH, the REAL
// usage-limit look (limitLook.ts) reads their screens as a limit, and the REAL switch engine
// (accountSwitch.ts, agySwitch.ts) moves them to the second account: its own exit command, the
// account line built by the real accountLine, the exact session resumed, the transcript carried.
// The spec can't run here (Electron 43 and Playwright run in CI only); this is what stands in for
// running it against the mocks.
import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { randomUUID } from 'crypto'
import { spawnSync } from 'child_process'
import { ACCOUNT_IDS, EMAILS, chooserShimEnv, makeChooserHome, readMockLog, removeChooserHome, seedRegistry, setClaudeSignIn, setCodexSignIn, setMockControl } from '../../e2e/helpers/chooserFixture'
import { CHECK_TIMEOUT_MS, claudeSignedInNow, codexSignedInNow } from '../../src/main/accountIdentity'
import type { ChooserHome, MockEvent } from '../../e2e/helpers/chooserFixture'
import { PWSH_FILES, RealTerminal, cleanEnv, loadPty, prependPath, pwshHere, shellsHere, sleep } from './_realPty'
import type { PtyModule, ShellSpec } from './_realPty'
import { accountEnv, accountLine } from '../../src/shared/agentAccounts'
import type { AgentAccount } from '../../src/shared/agentAccounts'
import { atIdleBox, relaunchLockReason, runAccountSwitch as runAccountSwitchRaw } from '../../src/main/accountSwitch'
import { RELAUNCH_HELD } from '../../src/shared/accountSwitch'
import type { AgentStartRecord, SwitchIO } from '../../src/main/accountSwitch'
import { lookForLimit, noteEnteredLine } from '../../src/main/limitLook'
import type { LiveStart } from '../../src/main/limitLook'
import { runAgyStep as runAgyStepRaw } from '../../src/main/agySwitch'
import { carryTranscript, findTranscript } from '../../src/main/accountCarry'
import { parseAccountsDoc } from '../../src/main/agentAccounts'
import { stopKind } from '../../src/shared/agentStatusDetector'
import { _resetSignInSessionsForTest, endSignIns, signInInput, startSignInSession } from '../../src/main/signInSession'
import type { PtyLike, SessionDeps } from '../../src/main/signInSession'
import { endProcessTree, killProcessTree } from '../../src/main/processTree'
import { shellAlone } from '../../src/main/shellAlone'
import type { InputHolder } from '../../src/main/shellAlone'
import type { SignInPhase, SignInState } from '../../src/shared/signInScreens'
import { AGENT_CLAIM, arm, holderOf, promptStateOf, proofViewOf } from './_switchTerminal'
import { lineEntered, markLatest, promptRule } from '../../src/main/switchGate'
import { TerminalScreen } from '../../src/shared/terminalScreen'
import { BUFFER_CHORD, BUFFER_CHORD_KEYS, PROMPT_MARK_HEAD, lastBufferMark, lastPromptMark } from '../../src/main/shellIntegration'
// The IO a switch is given is armed, as main's is (accountsIpc.ts): its writer only the gate reaches (HOLD-C R5 H5-5).
const runAccountSwitch: typeof runAccountSwitchRaw = (req, ctx) => runAccountSwitchRaw(req, { ...ctx, io: arm(ctx.io) })
const runAgyStep: typeof runAgyStepRaw = (req, ctx) => runAgyStepRaw(req, { ...ctx, io: arm(ctx.io) })

const pty = loadPty()
const shells = pty ? shellsHere() : []
const homes: ChooserHome[] = []
const terminals: RealTerminal[] = []
const scratch: string[] = []
/** Each PowerShell row's own PSReadLine history file (openShell), checked before its home goes. `typed`: a row whose shell openShell
 *  pointed there itself (no prelude of the row's own), each of which types a line at the prompt, so its file must be there. */
const histories: { name: string; file: string; typed: boolean }[] = []

afterEach(() => {
  // A PowerShell row keeps its history in its own home; the runner's file is never written (switchDraftMatrix checks it unchanged).
  const missing = histories.splice(0).filter((x) => {
    const there = existsSync(x.file)
    console.log(`PSHISTORY ${x.name} ${there ? `size ${statSync(x.file).size}` : 'absent'} ${x.file}`)
    return x.typed && !there
  })
  for (const t of terminals.splice(0)) t.kill()
  for (const h of homes.splice(0)) removeChooserHome(h)
  for (const d of scratch.splice(0)) rmSync(d, { recursive: true, force: true })
  expect(missing.map((x) => `${x.name} ${x.file}`), 'a PowerShell row wrote no history file in its own home').toEqual([])
})

const SESSION = '3f2a9c1e-5b7d-4e8f-a012-3456789abcde'
const ID = 'T'

function world(): { h: ChooserHome; accounts: Record<keyof typeof ACCOUNT_IDS, AgentAccount> } {
  const h = makeChooserHome()
  homes.push(h)
  const userData = mkdtempSync(join(tmpdir(), 'termpolis-chooser-userdata-'))
  scratch.push(userData)
  seedRegistry(userData, h)
  const doc = parseAccountsDoc(JSON.parse(readFileSync(join(userData, 'agent-accounts.json'), 'utf8')))
  const byId = (id: string): AgentAccount => {
    const a = doc.file.accounts.find((x) => x.id === id)
    if (!a) throw new Error(`the seeded registry lost ${id}`)
    return a
  }
  return { h, accounts: Object.fromEntries(Object.entries(ACCOUNT_IDS).map(([k, id]) => [k, byId(id)])) as Record<keyof typeof ACCOUNT_IDS, AgentAccount> }
}

/** A shell with the mock agents first on PATH and a test home, ready at its prompt: with Termpolis's shell integration, as a
 *  terminal of Termpolis's has it, unless `bare`. `extra.env` replaces those variables whatever their case (Windows names them in
 *  any); `extra.psPrelude` is run by PowerShell before its first prompt (RealTerminal). */
async function openShell(shell: ShellSpec, h: ChooserHome, bare = false, extra: { env?: Record<string, string>; psPrelude?: string } = {}): Promise<RealTerminal> {
  const shim = chooserShimEnv()
  const env = prependPath(shim.TERMPOLIS_TEST_SHIM_DIR, cleanEnv({ TERMPOLIS_TEST_AGENT_HOME: h.home, HOME: h.home, USERPROFILE: h.home, TERMPOLIS_LIMIT_CHOOSER: '1' }))
  // Every Windows PowerShell 5.1 here loads the PSReadLine its row names: the in-box 2.0 unless a row says otherwise.
  const pinned: Record<string, string> = shell.file.toLowerCase() === PS51.toLowerCase() ? { PSModulePath: PS51_MODULES } : {}
  for (const [k, v] of Object.entries({ ...pinned, ...extra.env })) {
    for (const key of Object.keys(env)) if (key.toLowerCase() === k.toLowerCase()) delete env[key]
    env[k] = v
  }
  // A PowerShell row keeps PSReadLine's history in its own home. PSReadLine's default file is the runner's own (it takes the known
  // folder, not HOME, USERPROFILE or APPDATA): a row's lines there would seed the predictions of every later PowerShell on the runner,
  // in this file and in any other, and switchDraftMatrix fails when that file changes. An integrated shell gets the option in its
  // prelude (run before the first prompt, never added to history); a bare one, which has no prelude, gets it as a -Command, as the
  // matrix does. A row's own prelude must set the same file itself (psrlPrelude does).
  let spec = shell
  let psPrelude = extra.psPrelude
  if (shell.family === 'powershell') {
    const history = join(h.home, 'ps_history.txt')
    const option = `Set-PSReadLineOption -HistorySavePath '${history.split("'").join("''")}'`
    if (bare) spec = { ...shell, args: [...shell.args, '-NoExit', '-Command', option] }
    else if (psPrelude === undefined) psPrelude = option
    else if (!psPrelude.includes(`-HistorySavePath '${history.split("'").join("''")}'`)) throw new Error('FIXTURE FAULT: a PowerShell prelude that keeps no history in the row\'s home')
    histories.push({ name: `${shell.shellType} ${shell.file}`, file: history, typed: extra.psPrelude === undefined })
  }
  const t = new RealTerminal(pty as PtyModule, spec, { cwd: h.project, env, bare, psPrelude })
  terminals.push(t)
  // Ready: it has drawn something and has been quiet for a moment.
  await t.until(() => t.total > 0, 30_000, 'the shell to start')
  let last = -1
  while (last !== t.total) {
    last = t.total
    await sleep(700)
  }
  return t
}

/** Types a launch line the way Termpolis does, and records the start as main would. */
function launch(t: RealTerminal, line: string, agent: 'claude' | 'codex' | 'agy'): LiveStart {
  const at = t.total
  t.write(line + '\r')
  return { at, commands: [line], agent, time: Date.now() }
}

async function untilBox(t: RealTerminal, what: string): Promise<void> {
  await t.until(() => atIdleBox(t.io(), ID) !== null, 30_000, what)
}

/** Waits for the turn `prompt` started to END: the mock paints '● Done.' in the same paint that clears its busy flag, and while it is
 *  busy it DROPS every key typed (mock-agents.cjs onInput), so a key typed on a guess (a sleep) is lost on a slow machine. */
async function untilTurnDone(t: RealTerminal): Promise<void> {
  await t.until(() => /● Done\./.test(t.screen()) && atIdleBox(t.io(), ID) !== null, 30_000, 'the mock turn to end')
}

/** Waits for the shell's own verified prompt mark printed since the output offset `from` (where '/exit' went out), the prompt current
 *  on the screen: the engine's word that the shell is back (switchGate.markLatest). The mock's exit hint comes first and the shell's
 *  prompt after the process is gone, so on a slow machine a fixed pause after the hint can end before it. */
async function untilShellPrompt(t: RealTerminal, from: number): Promise<void> {
  await t.until(() => markLatest(t.io(), ID, from), 30_000, "the shell's verified prompt after the exit")
}

/** The same for a shell with no integration (no marks at all): a prompt-looking last row UNDER the exit hint's resume line. */
async function untilBarePrompt(t: RealTerminal): Promise<void> {
  await t.until(() => {
    const rows = t.screen().trimEnd().split('\n')
    const hint = rows.map((r) => /claude --resume /.test(r)).lastIndexOf(true)
    return hint >= 0 && hint < rows.length - 1 && /[$#>%]\s*$/.test(rows[rows.length - 1])
  }, 30_000, 'the shell\'s prompt under the exit hint')
}

/** Types a prompt and notes it as main's terminal:write watch does. */
function prompt(t: RealTerminal, start: LiveStart, text: string): void {
  noteEnteredLine(t.io(), ID, start, text, t.total, Date.now())
  t.write(text + '\r')
}

async function untilLimit(t: RealTerminal, start: LiveStart): Promise<ReturnType<typeof lookForLimit>> {
  let seen = lookForLimit(t.io(), ID, start, Date.now())
  const end = Date.now() + 30_000
  while (stopKind(seen.status) !== 'limit' && Date.now() < end) {
    await sleep(250)
    seen = lookForLimit(t.io(), ID, start, Date.now())
  }
  return seen
}

/** What a failed assertion shows: the screen and the raw tail of the terminal. */
const debug = (t: RealTerminal): string => `${t.screen()}\n---- raw tail ----\n${JSON.stringify(t.raw.slice(-600))}\n---- trace ----\n${t.trace.slice(-40).join('\n')}`

const eventsOf = (h: ChooserHome, agent: MockEvent['agent']): MockEvent[] => readMockLog(h).filter((e) => e.agent === agent)

/** Path (c): the second Codex profile has no link to the first one's sessions, so the switch's resume line finds nothing and the
 *  engine types a fresh start after it, into the same shell: its resume line typed once, then a switch to the fresh line. */
async function pathC(shell: ShellSpec, open: (h: ChooserHome) => Promise<RealTerminal>): Promise<{ t: RealTerminal; h: ChooserHome; outcome: Awaited<ReturnType<typeof runAccountSwitch>> }> {
  const { h, accounts } = world()
  // The second profile has no link: it can't see the first one's rollouts.
  const { unlinkDir } = await import('../../e2e/helpers/chooserFixture')
  for (const l of h.links) unlinkDir(l)
  const t = await open(h)
  const built = accountLine(shell.family, accountEnv(accounts.codexMain, 'codex'), 'codex')
  if ('refused' in built) throw new Error(built.refused)
  const start = launch(t, built.line, 'codex')
  await untilBox(t, 'the mock Codex composer')
  prompt(t, start, 'a first turn')
  await untilTurnDone(t)
  const outcome = await runAccountSwitch({ terminalId: ID, targetId: accounts.codexSide.id, shellType: shell.shellType }, {
    io: ioOf(t, h), target: accounts.codexSide, agent: 'codex', source: accounts.codexMain, start, newSessionId: () => randomUUID(), record: () => undefined,
  })
  return { t, h, outcome }
}

/** Whether the process `pid` still runs: a signal 0 to that one process, no listing of any other. */
const running = (pid: number): boolean => {
  try { process.kill(pid, 0); return true } catch (err) { return (err as NodeJS.ErrnoException).code === 'EPERM' }
}

/** The switch engine's view of the terminal, with the OS's word on it (shellAlone.ts) given from the mock agents' own process
 *  ids: the shell is alone once no mock agent started in this home still runs. The engine types /exit into a live agent only
 *  when the OS sees it running (H3-1), and the console helper the product asks cannot run under vitest (it needs the app's own
 *  Node), so it answers "cannot tell" here: the SW2-10 case below keeps that real answer. */
function ioOf(t: RealTerminal, h: ChooserHome, writes: string[] = []): SwitchIO {
  const alone = (): boolean => !readMockLog(h).some((e) => e.event === 'start' && typeof e.pid === 'number' && running(e.pid))
  // Asked both ways main asks it (HOLD-C R5 H5-1W/U): a mock agent is a script run by node, the name inputHolder gives it.
  return { ...t.io(writes), shellAlone: async () => alone(), inputHolder: async () => holderOf(alone()), agentProof: () => proofViewOf([AGENT_CLAIM]) }
}

describe('the e2e fixture', () => {
  it('seeds a registry the real parser reads whole, and every profile it names exists', () => {
    const { h, accounts } = world()
    expect(Object.keys(accounts)).toHaveLength(6)
    expect(accounts.claudeMain.profile).toBeNull()
    expect(accounts.claudeSide.profile).toBe(h.claudeSide)
    expect(accounts.codexSide.profile).toBe(h.codexSide)
    expect(accounts.agyTwo.email).toBe(EMAILS.agyTwo)
    expect(accounts.agyOne.profile).toBeNull()
  })

  it('is read by the real identity checks as signed in to the email each profile names, and as signed out where it has none', async () => {
    const { h } = world()
    // What main hands the checks: the shim folder first on PATH, and the test home.
    const sep = process.platform === 'win32' ? ';' : ':'
    const deps = {
      cwd: h.project,
      env: { PATH: `${chooserShimEnv().TERMPOLIS_TEST_SHIM_DIR}${sep}${process.env.PATH ?? ''}`, TERMPOLIS_TEST_AGENT_HOME: h.home, SystemRoot: process.env.SystemRoot, COMSPEC: process.env.COMSPEC, PATHEXT: process.env.PATHEXT },
    }
    // Each check may take what the product gives it, CHECK_TIMEOUT_MS a run (a signed-in Codex runs twice, login status and
    // then its app server), and one that takes longer fails in the product's own words. Run one after another the six were
    // allowed up to 120 s, four times the test's 30 s, so on a loaded machine the test's clock ran out first and named no
    // check (#106). The checks read different profiles, so they run side by side: two rounds take at most three runs' time.
    // This test's budget, 3 * CHECK_TIMEOUT_MS + 10 s (55 s), in place of the 30 s it had: approved 2026-11-27.
    const [claudeMain, claudeSide, codexMain, codexSide] = await Promise.all([
      claudeSignedInNow(null, deps), claudeSignedInNow(h.claudeSide, deps), codexSignedInNow(null, deps), codexSignedInNow(h.codexSide, deps),
    ])
    expect(claudeMain).toMatchObject({ identity: { signedIn: true, email: EMAILS.claudeMain } })
    expect(claudeSide).toMatchObject({ identity: { signedIn: true, email: EMAILS.claudeSide } })
    expect(codexMain).toMatchObject({ identity: { signedIn: true, email: EMAILS.codexMain, plan: 'plus' } })
    expect(codexSide).toMatchObject({ identity: { signedIn: true, email: EMAILS.codexSide } })
    setClaudeSignIn(join(h.claudeSide, '.claude.json'), null)
    setCodexSignIn(h.codexSide, null)
    const [claudeOut, codexOut] = await Promise.all([claudeSignedInNow(h.claudeSide, deps), codexSignedInNow(h.codexSide, deps)])
    expect(claudeOut).toMatchObject({ identity: { signedIn: false, email: null } })
    expect(codexOut).toMatchObject({ identity: { signedIn: false } })
  }, 3 * CHECK_TIMEOUT_MS + 10_000)

  it('refuses to run a mock agent anywhere but in a test home', () => {
    const empty = mkdtempSync(join(tmpdir(), 'termpolis-notahome-'))
    scratch.push(empty)
    const r = spawnSync(process.execPath, [join('e2e', 'mocks', 'mock-agents.cjs'), 'claude', 'auth', 'status'], { env: { PATH: process.env.PATH ?? '', TERMPOLIS_TEST_AGENT_HOME: empty }, encoding: 'utf8' })
    expect(r.status).toBe(2)
    expect(r.stderr).toMatch(/not a test home/)
  })

  it('answers the identity checks the way main asks (auth status, login status, app-server)', () => {
    const { h } = world()
    const env = { PATH: process.env.PATH ?? '', TERMPOLIS_TEST_AGENT_HOME: h.home, HOME: h.home, USERPROFILE: h.home }
    const mock = join('e2e', 'mocks', 'mock-agents.cjs')
    const main = spawnSync(process.execPath, [mock, 'claude', 'auth', 'status', '--json'], { env, encoding: 'utf8' })
    expect(JSON.parse(main.stdout)).toMatchObject({ loggedIn: true, email: EMAILS.claudeMain })
    const side = spawnSync(process.execPath, [mock, 'claude', 'auth', 'status', '--json'], { env: { ...env, CLAUDE_CONFIG_DIR: h.claudeSide }, encoding: 'utf8' })
    expect(JSON.parse(side.stdout)).toMatchObject({ loggedIn: true, email: EMAILS.claudeSide })
    const codex = spawnSync(process.execPath, [mock, 'codex', 'login', 'status'], { env: { ...env, CODEX_HOME: h.codexSide }, encoding: 'utf8' })
    expect(codex.status).toBe(0)
    expect(codex.stderr).toMatch(/^Logged in using ChatGPT/m)
    setCodexSignIn(h.codexSide, null)
    const out = spawnSync(process.execPath, [mock, 'codex', 'login', 'status'], { env: { ...env, CODEX_HOME: h.codexSide }, encoding: 'utf8' })
    expect(out.status).toBe(1)
    expect(out.stderr).toMatch(/^Not logged in/m)
    const app = spawnSync(process.execPath, [mock, 'codex', 'app-server'], {
      env: { ...env, CODEX_HOME: h.codexSide },
      input: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }) + '\n' + JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'account/read' }) + '\n',
      encoding: 'utf8',
      timeout: 3000,
    })
    expect(app.stdout).toMatch(/"userAgent":"termpolis\/0\.164\.0/)
    expect(app.stdout).toMatch(/"account":null/)
  })
})

// A real shell, a real PTY and processes of their own run against the clock: on a loaded runner a
// rare slow start is a flake, not a defect (a real defect fails twice).
// Real shells on a busy laptop are slow, and some of these cases wait on them (MODELS-R2-6): every wait is scaled by how loaded
// the machine is (RealTerminal.until), and a case that still gave up is run again, twice, before it counts as red.
describe.skipIf(!pty || shells.length === 0)('the mock agents on a real PTY, read and switched by the real engine', { retry: 2 }, () => {
  for (const shell of shells) {
    describe(shell.shellType, () => {
      // cmd gets no shell keys and no agent keys, ever (HOLD-C R7 H7-3): its switch stops before its first key with cmd-unsupported on the
      // card, so the cases that switch run in the other shells, and cmd's own case below shows the refusal on the real engine.
      const cmd = shell.family === 'cmd'

      it.runIf(cmd)('cmd: the switch types nothing into the agent or the shell, and says cmd-unsupported (H7-3)', async () => {
        const { h, accounts } = world()
        const t = await openShell(shell, h)
        const built = accountLine(shell.family, accountEnv(accounts.claudeMain, 'claude'), `claude --session-id ${SESSION}`)
        if ('refused' in built) throw new Error(built.refused)
        const start = launch(t, built.line, 'claude')
        await untilBox(t, 'the mock Claude Code box')
        const writes: string[] = []
        const outcome = await runAccountSwitch({ terminalId: ID, targetId: accounts.claudeSide.id, shellType: shell.shellType }, {
          io: ioOf(t, h, writes), target: accounts.claudeSide, agent: 'claude', source: accounts.claudeMain, start, sessionId: SESSION, newSessionId: () => randomUUID(), record: () => undefined,
        })
        expect(outcome, debug(t)).toMatchObject({ kind: 'unknown-exit', refusal: 'cmd-unsupported' })
        // The harness names the shell as main does (the lead's HOLD-C R8 ruling): cmd, so the refusal is cmd's at once, never mark-stale.
        expect(ioOf(t, h).shell?.(ID)).toBe('cmd')
        expect(writes, debug(t)).toEqual([])
        const log = eventsOf(h, 'claude')
        expect(log.filter((e) => e.event === 'line' || e.event === 'key')).toEqual([])
        expect(log.filter((e) => e.event === 'start')).toHaveLength(1)
        expect(t.screen()).not.toContain('.claude-b')
      }, 120_000)

      // HOLD-C R8 ruling 3: on macOS's zsh every switch whose account line ran past the pane's right edge stopped at screen-mismatch
      // (harness 46360680720): ZLE redraws a row that filled to its last column with a space, a carriage return and an erase from the first
      // cell, and xterm's wrap flag (the gate's reading of a wrapped row) is cleared by that erase. The gate takes that break as a soft wrap
      // for exactly its draft, the cursor at its end (the lead's rule). The rows, their wrap flags and the gate's reading go in the message.
      // Off Windows: ConPTY paints the line itself.
      it.skipIf(cmd || process.platform === 'win32')('a line typed past the right margin is exactly the draft to the gate; a differing draft is refused', async () => {
        const { h } = world()
        const t = await openShell(shell, h)
        const line = `echo ${'abcdefghij'.repeat(25)} margin-end`
        t.write(line)
        await t.until(() => t.screen().replace(/\n/g, '').includes('margin-end'), 30_000, 'the line echoed')
        let last = -1
        while (last !== t.total) {
          last = t.total
          await sleep(700)
        }
        const io = t.io()
        const { cols, rows } = t
        const plain = new TerminalScreen({ cols, rows })
        plain.write(t.raw)
        const flags = plain.wrappedRows()
        const shown = (): string => `${plain.lines().map((r, i) => `${flags[i] ? 'W' : '-'} ${r}`).join('\n')}\ngate: ${String(promptRule(io, ID, 0, line))}\n${debug(t)}`
        expect(promptRule(io, ID, 0, line), shown()).toBeNull()
        // The line as the gate joins it: every break a wrap or, zsh's, a soft wrap. With no draft only xterm's one logical line is taken
        // (markLatest: a soft wrap is the draft's alone, the lead's R8 ruling), so zsh's redraw is refused there; bash's wrap is not.
        // And no line entered, by either reading (the lead's R8 ruling on lineEntered).
        const gated = new TerminalScreen({ cols, rows }, { mark: PROMPT_MARK_HEAD.slice(2) })
        gated.write(io.output(ID)?.raw ?? '')
        const read = gated.promptLine()
        expect(read, shown()).toMatchObject({ soft: true, joined: true, after: '' })
        expect(promptRule(io, ID, 0, null), shown()).toBe(read?.oneLine ? null : 'screen-mismatch')
        expect(lineEntered(io, ID), shown()).toBe(false)
        expect(promptRule(io, ID, 0, line.slice(0, -1)), shown()).toBe('screen-mismatch')
        expect(promptRule(io, ID, 0, line + 'x'), shown()).toBe('screen-mismatch')
        expect(promptRule(io, ID, 0, line.replace('abcdefghij', 'abcdefghiJ')), shown()).toBe('screen-mismatch')
        // Entered: a line taken, never one to type at. Read from the REAL output (the lead's HOLD-C R8 ruling, the margin wait): cut just
        // before the first prompt mark printed after the Enter, the line taken and the next prompt not yet drawn, it is a line entered;
        // the whole output, the new prompt drawn, reads false, as it should: its latest prompt's line is a new, empty one. (Waiting for
        // lineEntered on the live output, as this did, raced the next prompt and lost on a quick shell: a test bug, not the gate's.)
        const enterAt = t.total
        t.write('\r')
        const markAfter = (): number => t.raw.indexOf(PROMPT_MARK_HEAD, Math.max(0, t.raw.length - (t.total - enterAt)))
        await t.until(() => markAfter() >= 0, 30_000, 'the next prompt mark')
        last = -1
        while (last !== t.total) {
          last = t.total
          await sleep(700)
        }
        const full = t.raw
        const cut = full.slice(0, markAfter())
        const over = (raw: string): SwitchIO => ({ ...t.io(), output: () => ({ raw, end: raw.length }), promptState: () => promptStateOf(raw) })
        expect(cut.length, shown()).toBeGreaterThan(full.length - (t.total - enterAt))
        expect(lineEntered(over(cut), ID), shown()).toBe(true)
        expect(lineEntered(over(full), ID), shown()).toBe(false)
        expect(lineEntered(t.io(), ID), shown()).toBe(false)
      }, 120_000)

      it.skipIf(cmd)('Claude Code: a limit is read as one, and the switch exits it, resumes the exact session on the second account and carries the transcript', async () => {
        const { h, accounts } = world()
        const t = await openShell(shell, h)
        const A = accounts.claudeMain
        const B = accounts.claudeSide
        const built = accountLine(shell.family, accountEnv(A, 'claude'), `claude --session-id ${SESSION}`)
        if ('refused' in built) throw new Error(built.refused)
        const start = launch(t, built.line, 'claude')
        await untilBox(t, 'the mock Claude Code box')
        expect(t.screen()).toContain('profile: (default)')

        setMockControl(h, { redrawLimit: true })
        prompt(t, start, 'please hit the limit')
        const seen = await untilLimit(t, start)
        expect(stopKind(seen.status)).toBe('limit')
        expect(seen).toMatchObject({ agent: 'claude', live: true, turned: true })
        expect(seen.words).toMatch(/hit your session limit · resets 3pm \(America\/New_York\)/)

        const writes: string[] = []
        const projectsA = join(h.home, '.claude', 'projects')
        const projectsB = join(h.claudeSide, 'projects')
        let recorded: { accountId: string; start: AgentStartRecord; sessionId: string | null } | null = null
        const outcome = await runAccountSwitch({ terminalId: ID, targetId: B.id, shellType: shell.shellType }, {
          io: ioOf(t, h, writes),
          target: B,
          agent: 'claude',
          source: A,
          start,
          sessionId: SESSION,
          hasTranscript: (id) => findTranscript([projectsA, projectsB], id) !== null,
          carry: (id) => {
            const r = carryTranscript([projectsA], projectsB, id, Date.now())
            return r.kind === 'carried' ? { carried: true, ...(r.kept ? { kept: r.kept } : {}) } : { carried: false }
          },
          newSessionId: () => randomUUID(),
          record: (r) => { recorded = r },
        })
        expect(outcome, debug(t)).toMatchObject({ kind: 'switched', resumed: true, sessionId: SESSION, carried: true })
        expect(recorded).toMatchObject({ accountId: B.id, sessionId: SESSION })

        // What the mock got: the exit command in its box, no key at all, then a second process on the
        // second account's profile that resumed the exact session.
        const log = eventsOf(h, 'claude')
        expect(log.filter((e) => e.event === 'key')).toEqual([])
        expect(log.filter((e) => e.event === 'line').map((e) => e.text)).toEqual(['please hit the limit', '/exit'])
        expect(log.filter((e) => e.event === 'start').map((e) => e.profile)).toEqual(['(default)', '.claude-b'])
        expect(log.find((e) => e.event === 'resume')).toMatchObject({ session: SESSION, profile: '.claude-b' })
        expect(t.screen()).toContain(`resumed ${SESSION.slice(0, 8)} on .claude-b`)
        // Keys the engine wrote: its clearing and the exit command, never a Ctrl+C or Ctrl+D.
        expect(writes.join('')).not.toMatch(/[\u0003\u0004]/)

        // R4: the resumed session draws the limit it stopped at again, and that is no new stop: the
        // agent it started has taken no turn.
        const again = lookForLimit(t.io(), ID, { ...recorded!.start, agent: 'claude', time: Date.now() }, Date.now())
        expect(again).toMatchObject({ live: true, turned: false })
        expect(stopKind(again.status)).toBe('limit')
      }, 120_000)

      // SW2-10: no committed real-PTY test wired the OS's own word on whether the agent is gone (shellAlone.ts, node-pty's console list
      // on Windows), which is the production switch's primary exit evidence: the cases here and above run on the shell's prompt report
      // alone. The same switch, with that word wired in as main wires it, and every answer it gave kept for a failure to be read by.
      it.skipIf(process.platform !== 'win32')('Claude Code: the switch exits and resumes the session with the OS\'s own word on the exit wired in', async () => {
        const { h, accounts } = world()
        const t = await openShell(shell, h)
        const A = accounts.claudeMain
        const B = accounts.claudeSide
        const built = accountLine(shell.family, accountEnv(A, 'claude'), `claude --session-id ${SESSION}`)
        if ('refused' in built) throw new Error(built.refused)
        const start = launch(t, built.line, 'claude')
        await untilBox(t, 'the mock Claude Code box')
        // A turn first: the mock writes its transcript when it takes one, and a session with none is not there to resume.
        prompt(t, start, 'a first turn')
        await t.until(() => t.screen().includes('Done.'), 20_000, 'the mock\'s reply to the first turn')
        await untilBox(t, 'the mock Claude Code box after the turn')
        const answers: Array<boolean | null> = []
        const holders: Array<InputHolder | null> = []
        const writes: string[] = []
        const base = t.io(writes)
        const io = {
          ...base,
          shellAlone: async () => {
            const alone = await shellAlone(t.pid, shell.file)
            answers.push(alone)
            return alone
          },
          // Who holds the input, as main asks it before each key (HOLD-C R5 H5-1W/U): the same console list.
          inputHolder: async (id: string) => {
            const holder = await base.inputHolder!(id)
            holders.push(holder)
            return holder
          },
        }
        const projectsA = join(h.home, '.claude', 'projects')
        const projectsB = join(h.claudeSide, 'projects')
        const outcome = await runAccountSwitch({ terminalId: ID, targetId: B.id, shellType: shell.shellType }, {
          io,
          target: B,
          agent: 'claude',
          source: A,
          start,
          sessionId: SESSION,
          hasTranscript: (id) => findTranscript([projectsA, projectsB], id) !== null,
          carry: (id) => {
            const r = carryTranscript([projectsA], projectsB, id, Date.now())
            return r.kind === 'carried' ? { carried: true, ...(r.kept ? { kept: r.kept } : {}) } : { carried: false }
          },
          newSessionId: () => randomUUID(),
          record: () => undefined,
        })
        // The OS was asked before anything was typed. What it answered is the machine's: a console it can list (still running, then
        // gone), or that it cannot tell (a runner with no console to list, or vitest, where the helper cannot load). The switch types
        // /exit into the live agent only on the OS's word that it runs (H3-1); with none it types nothing and says it couldn't tell.
        expect(answers.length).toBeGreaterThan(0)
        const why = `${debug(t)}\nOS answers: ${JSON.stringify(answers)}; holders: ${JSON.stringify(holders)}`
        if (answers[0] === null || (holders[0] ?? null) === null) {
          expect(outcome, why).toEqual({ kind: 'unknown-exit' })
          expect(writes, why).toEqual([])
          return
        }
        expect(outcome, why).toMatchObject({ kind: 'switched', resumed: true, sessionId: SESSION })
        expect(eventsOf(h, 'claude').find((e) => e.event === 'resume')).toMatchObject({ session: SESSION, profile: '.claude-b' })
        expect(writes.join('')).not.toMatch(/[\u0003\u0004]/)
      }, 120_000)

      it.skipIf(cmd)('Claude Code: its rate-limit menu is read as a limit, and the switch closes the menu with Esc before it types the exit command', async () => {
        const { h, accounts } = world()
        const t = await openShell(shell, h)
        const built = accountLine(shell.family, accountEnv(accounts.claudeMain, 'claude'), `claude --session-id ${SESSION}`)
        if ('refused' in built) throw new Error(built.refused)
        const start = launch(t, built.line, 'claude')
        await untilBox(t, 'the mock Claude Code box')
        setMockControl(h, { menu: true })
        prompt(t, start, 'please hit the limit')
        const seen = await untilLimit(t, start)
        expect(stopKind(seen.status), debug(t)).toBe('limit')
        expect(t.screen()).toContain('What do you want to do?')
        const projectsA = join(h.home, '.claude', 'projects')
        const projectsB = join(h.claudeSide, 'projects')
        const writes: string[] = []
        const outcome = await runAccountSwitch({ terminalId: ID, targetId: accounts.claudeSide.id, shellType: shell.shellType }, {
          io: ioOf(t, h, writes), target: accounts.claudeSide, agent: 'claude', source: accounts.claudeMain, start, sessionId: SESSION, newSessionId: () => randomUUID(), record: () => undefined,
          hasTranscript: (id) => findTranscript([projectsA, projectsB], id) !== null,
          carry: (id) => ({ carried: carryTranscript([projectsA], projectsB, id, Date.now()).kind === 'carried' }),
        })
        expect(outcome, debug(t)).toMatchObject({ kind: 'switched', resumed: true })
        // The menu got Esc first; then the exit command, and not one Ctrl+C or Ctrl+D.
        const log = eventsOf(h, 'claude').filter((e) => e.event === 'key' || e.event === 'line')
        expect(log.map((e) => (e.event === 'key' ? `key ${e.key}` : `line ${e.text}`))).toEqual(['line please hit the limit', 'key Esc', 'line /exit'])
        expect(writes.join('')).not.toMatch(/[\u0003\u0004]/)
      }, 120_000)

      it.skipIf(cmd)('a swarm worker\'s restart: the flags run_command started it with come back, the exact session resumes, and the lock says it is a worker\'s', async () => {
        const { h, accounts } = world()
        const t = await openShell(shell, h)
        // The worker as the conductor starts it (run_command's line): bypass mode, no session id of its own.
        const built = accountLine(shell.family, accountEnv(accounts.claudeMain, 'claude'), 'claude --dangerously-skip-permissions')
        if ('refused' in built) throw new Error(built.refused)
        const start = launch(t, built.line, 'claude')
        await untilBox(t, 'the mock Claude Code box')
        prompt(t, start, 'a task from the conductor')
        await untilTurnDone(t)
        const projectsA = join(h.home, '.claude', 'projects')
        const projectsB = join(h.claudeSide, 'projects')
        // The lock, sampled while the switch runs: a conductor's write is refused in a worker's words.
        const seen = new Set<string>()
        const sampler = setInterval(() => { const why = relaunchLockReason(ID); if (why) seen.add(why) }, 50)
        let outcome
        try {
          outcome = await runAccountSwitch({ terminalId: ID, targetId: accounts.claudeSide.id, shellType: shell.shellType }, {
            io: ioOf(t, h), target: accounts.claudeSide, agent: 'claude', source: accounts.claudeMain, start, lockKind: 'worker', newSessionId: () => randomUUID(), record: () => undefined,
            hasTranscript: (id) => findTranscript([projectsA, projectsB], id) !== null,
            carry: (id) => ({ carried: carryTranscript([projectsA], projectsB, id, Date.now()).kind === 'carried' }),
          })
        } finally {
          clearInterval(sampler)
        }
        expect(outcome, debug(t)).toMatchObject({ kind: 'switched', resumed: true })
        expect([...seen]).toEqual([RELAUNCH_HELD.worker])
        const starts = eventsOf(h, 'claude').filter((e) => e.event === 'start')
        const second = starts[1]
        expect(second).toMatchObject({ profile: '.claude-b' })
        expect(second.args).toEqual(['--dangerously-skip-permissions', '--resume', second.resume])
        expect(second.resume).toBe(starts[0].session)
        // Released at the end: the conductor can write again.
        expect(relaunchLockReason(ID)).toBeNull()
      }, 120_000)

      it.skipIf(cmd)('Claude Code: an agent that ignores its exit command stays up, and nothing more is typed', async () => {
        const { h, accounts } = world()
        const t = await openShell(shell, h)
        const built = accountLine(shell.family, accountEnv(accounts.claudeMain, 'claude'), `claude --session-id ${SESSION}`)
        if ('refused' in built) throw new Error(built.refused)
        const start = launch(t, built.line, 'claude')
        await untilBox(t, 'the mock Claude Code box')
        setMockControl(h, { ignoreExit: true })
        const writes: string[] = []
        const outcome = await runAccountSwitch({ terminalId: ID, targetId: accounts.claudeSide.id, shellType: shell.shellType }, {
          io: ioOf(t, h, writes), target: accounts.claudeSide, agent: 'claude', source: accounts.claudeMain, start, sessionId: SESSION, newSessionId: () => randomUUID(), record: () => undefined,
        })
        expect(outcome.kind, debug(t)).toBe('exit-unconfirmed')
        const log = eventsOf(h, 'claude')
        expect(log.filter((e) => e.event === 'exit-ignored')).toHaveLength(1)
        expect(log.filter((e) => e.event === 'start')).toHaveLength(1)
        // The account line never reached its box: the second profile's name is nowhere on screen.
        expect(t.screen()).not.toContain('.claude-b')
        expect(writes.join('')).not.toMatch(/[\u0003\u0004]/)
      }, 120_000)

      it.skipIf(cmd)('Claude Code: an agent that already exited gets no key, and the shell goes on to the resume', async () => {
        const { h, accounts } = world()
        const t = await openShell(shell, h)
        const built = accountLine(shell.family, accountEnv(accounts.claudeMain, 'claude'), `claude --session-id ${SESSION}`)
        if ('refused' in built) throw new Error(built.refused)
        const start = launch(t, built.line, 'claude')
        await untilBox(t, 'the mock Claude Code box')
        prompt(t, start, 'a first turn')
        await untilTurnDone(t)
        const exitAt = t.total
        t.write('/exit\r')
        await t.until(() => /Resume this session with:/.test(t.screen()) && t.screen().trimEnd().split('\n').length > 3, 20_000, 'the exit hint')
        await untilShellPrompt(t, exitAt)
        const writes: string[] = []
        const projectsA = join(h.home, '.claude', 'projects')
        const projectsB = join(h.claudeSide, 'projects')
        const outcome = await runAccountSwitch({ terminalId: ID, targetId: accounts.claudeSide.id, shellType: shell.shellType }, {
          io: ioOf(t, h, writes), target: accounts.claudeSide, agent: 'claude', source: accounts.claudeMain, start, sessionId: SESSION, newSessionId: () => randomUUID(), record: () => undefined,
          hasTranscript: (id) => findTranscript([projectsA, projectsB], id) !== null,
          carry: (id) => ({ carried: carryTranscript([projectsA], projectsB, id, Date.now()).kind === 'carried' }),
        })
        expect(outcome, `${JSON.stringify(outcome)} writes ${JSON.stringify(writes)}\n${debug(t)}`).toMatchObject({ kind: 'switched', resumed: true })
        // Not one key to an agent that is gone: the shell's line is cleared, the account line typed.
        expect(writes.join('')).not.toContain('/exit')
        expect(writes.join('')).not.toMatch(/[\u0003\u0004]/)
        expect(eventsOf(h, 'claude').filter((e) => e.event === 'exit')).toHaveLength(1)
      }, 120_000)

      // HOLD-C: the screen is no word that the agent is gone. In a shell whose prompt does not report (Termpolis's integration did not
      // load) and with the OS not asked, an exited agent's hint and the prompt under it leave the switch unsure, and it types nothing.
      it('Claude Code: in a shell without Termpolis\'s integration, an agent that already exited gets nothing typed, as nothing says it is gone', async () => {
        const { h, accounts } = world()
        const t = await openShell(shell, h, true)
        const built = accountLine(shell.family, accountEnv(accounts.claudeMain, 'claude'), `claude --session-id ${SESSION}`)
        if ('refused' in built) throw new Error(built.refused)
        const start = launch(t, built.line, 'claude')
        await untilBox(t, 'the mock Claude Code box')
        prompt(t, start, 'a first turn')
        await untilTurnDone(t)
        const exitAt = t.total
        t.write('/exit\r')
        await t.until(() => /Resume this session with:/.test(t.screen()) && t.screen().trimEnd().split('\n').length > 3, 20_000, 'the exit hint')
        await untilBarePrompt(t)
        const writes: string[] = []
        const outcome = await runAccountSwitch({ terminalId: ID, targetId: accounts.claudeSide.id, shellType: shell.shellType }, {
          io: t.io(writes), target: accounts.claudeSide, agent: 'claude', source: accounts.claudeMain, start, sessionId: SESSION, newSessionId: () => randomUUID(), record: () => undefined,
          hasTranscript: () => true, carry: () => ({ carried: true }),
        })
        expect(outcome, debug(t)).toMatchObject({ kind: 'unknown-exit' })
        expect(writes, debug(t)).toEqual([])
      }, 120_000)

      it('R5: a limit screen printed in the shell after the agent exited is no stop', async () => {
        const { h, accounts } = world()
        const t = await openShell(shell, h)
        const built = accountLine(shell.family, accountEnv(accounts.claudeMain, 'claude'), `claude --session-id ${SESSION}`)
        if ('refused' in built) throw new Error(built.refused)
        const start = launch(t, built.line, 'claude')
        await untilBox(t, 'the mock Claude Code box')
        prompt(t, start, 'a first turn')
        await untilTurnDone(t)
        const exitAt = t.total
        t.write('/exit\r')
        await t.until(() => /Resume this session with:/.test(t.screen()), 20_000, 'the exit hint')
        await sleep(1200)
        // The 2 s loop's look right after the exit latches the agent gone.
        expect(lookForLimit(t.io(), ID, start, Date.now()).live).toBe(false)
        // The mock by its full path, written with forward slashes so no shell reads a backslash.
        const mock = join(process.cwd(), 'e2e', 'mocks', 'mock-agents.cjs').split('\\').join('/')
        t.write(`node ${mock} --print-screen claude\r`)
        await t.until(() => /hit your session limit/.test(t.screen()), 15_000, 'the printed limit screen')
        const seen = lookForLimit(t.io(), ID, start, Date.now())
        expect(stopKind(seen.status)).toBe('limit')
        expect(seen.live).toBe(false)
      }, 120_000)

      it.skipIf(cmd)('Codex: a limit is read as one, and the switch exits it with /quit and resumes the rollout through the linked sessions folder', async () => {
        // OF-46: every check carries the steps' timings, the mock's own log and the screen, so a retry leaves its cause.
        const t0 = Date.now()
        const steps: string[] = []
        const step = (s: string): void => { steps.push(`${Date.now() - t0}ms ${s}`) }
        const why = (t: RealTerminal, h: ChooserHome): string => `STEPS:\n${steps.join('\n')}\nMOCKLOG:\n${JSON.stringify(readMockLog(h))}\n${debug(t)}`
        const { h, accounts } = world()
        const t = await openShell(shell, h)
        step('shell open')
        const X = accounts.codexMain
        const Y = accounts.codexSide
        const built = accountLine(shell.family, accountEnv(X, 'codex'), 'codex -m gpt-5.6-sol')
        if ('refused' in built) throw new Error(built.refused)
        const start = launch(t, built.line, 'codex')
        await untilBox(t, 'the mock Codex composer')
        step('composer up')
        expect(t.screen(), why(t, h)).toContain('profile: (default)')
        prompt(t, start, 'please hit the limit')
        const seen = await untilLimit(t, start)
        step(`limit seen ${JSON.stringify({ status: seen.status, live: seen.live, turned: seen.turned })}`)
        expect(stopKind(seen.status), why(t, h)).toBe('limit')
        expect(seen, why(t, h)).toMatchObject({ agent: 'codex', live: true, turned: true })
        expect(seen.words, why(t, h)).toMatch(/hit your usage limit/)

        const writes: string[] = []
        const outcome = await runAccountSwitch({ terminalId: ID, targetId: Y.id, shellType: shell.shellType }, {
          io: ioOf(t, h, writes), target: Y, agent: 'codex', source: X, start, newSessionId: () => randomUUID(), record: () => undefined,
        })
        step(`switch done ${JSON.stringify(outcome)}`)
        const w = (): string => `${why(t, h)}\nWRITES: ${JSON.stringify(writes)}`
        expect(outcome, w()).toMatchObject({ kind: 'switched', resumed: true })
        const log = eventsOf(h, 'codex')
        expect(log.filter((e) => e.event === 'key'), w()).toEqual([])
        expect(log.filter((e) => e.event === 'line').map((e) => e.text), w()).toEqual(['please hit the limit', '/quit'])
        const second = log.filter((e) => e.event === 'start')[1]
        expect(second, w()).toMatchObject({ profile: '.codex-b' })
        expect(second.resume, w()).toMatch(/^[0-9a-f-]{36}$/)
        // Path (a): the second profile finds the rollout through its linked sessions folder.
        expect(log.find((e) => e.event === 'resume'), w()).toMatchObject({ profile: '.codex-b' })
        expect(t.screen(), w()).toMatch(/resumed [0-9a-f]{8} on \.codex-b/)
        expect(writes.join(''), w()).not.toMatch(/[\u0003\u0004]/)
      }, 120_000)

      it.skipIf(cmd)('Codex: without the shared sessions folder the resume finds nothing, and the engine says so (path c)', async () => {
        const { t, h, outcome } = await pathC(shell, (home) => openShell(shell, home))
        expect(outcome.kind, `${debug(t)}\n---- outcome ----\n${JSON.stringify(outcome)}`).toBe('fresh')
        expect(eventsOf(h, 'codex').filter((e) => e.event === 'resume-missing')).toHaveLength(1)
      }, 120_000)

      it.skipIf(cmd)('agy: a quota stop is read as a limit, and its exit step names the conversation the resume step then types, on the new sign-in', async () => {
        const { h } = world()
        const t = await openShell(shell, h)
        const start = launch(t, 'agy', 'agy')
        await untilBox(t, 'the mock agy box')
        expect(t.screen()).toContain(`${EMAILS.agyOne} (Google AI Pro)`)
        prompt(t, start, 'please hit the limit')
        const seen = await untilLimit(t, start)
        expect(stopKind(seen.status)).toBe('limit')
        expect(seen).toMatchObject({ agent: 'agy', live: true, turned: true })
        expect(seen.words).toMatch(/exhausted your quota on this model/)

        const ctx = { io: ioOf(t, h), start, env: {}, record: () => undefined }
        const exited = await runAgyStep({ terminalId: ID, targetId: ACCOUNT_IDS.agyTwo, shellType: shell.shellType, step: 'exit' }, ctx)
        expect(exited, `${debug(t)}\n---- exit step ----\n${JSON.stringify(exited)}`).toMatchObject({ kind: 'exited' })
        const conversation = exited.kind === 'exited' ? exited.conversationId : null
        expect(conversation).toMatch(/^[0-9a-f-]{36}$/)
        // The sign-in moves (Termpolis's hidden session does it); then the conversation resumes.
        writeFileSync(join(h.home, '.mock-agy.json'), JSON.stringify({ signedIn: true, email: EMAILS.agyTwo }))
        const resumed = await runAgyStep({ terminalId: ID, targetId: ACCOUNT_IDS.agyTwo, shellType: shell.shellType, step: 'resume', conversationId: conversation }, ctx)
        expect(resumed, `${debug(t)}\n---- resume step ----\n${JSON.stringify(resumed)}`).toMatchObject({ kind: 'resumed', conversationId: conversation, shownEmail: EMAILS.agyTwo })
        expect(eventsOf(h, 'agy').filter((e) => e.event === 'start')[1]).toMatchObject({ resume: conversation })
        expect(eventsOf(h, 'agy').filter((e) => e.event === 'key')).toEqual([])
      }, 120_000)
    })
  }

  it('agy: the real hidden sign-in session signs the one Google sign-in out and in, relaying a pick and a code, and every agy started after shows the new email', async () => {
    const { h } = world()
    const mock = join(process.cwd(), 'e2e', 'mocks', 'mock-agents.cjs')
    const env = cleanEnv({ MOCK_AGENTS_HOME: h.home, MOCK_AGY_NEW_EMAIL: EMAILS.agyTwo })
    const sent: SignInState[] = []
    let signedInAs: string | null = 'none'
    const sessionDeps: SessionDeps = {
      spawn: (file, args, opts) => (pty as PtyModule).spawn(file, args as string[], opts as unknown as Record<string, unknown>) as unknown as PtyLike,
      killTree: (pid, canRetry) => endProcessTree(pid, { canRetry }),
      killTreeNow: (pid) => { killProcessTree(pid, { sync: true }) },
      send: (st) => { sent.push(st) },
      openExternal: () => undefined,
      now: () => Date.now(),
      sleep,
      setInterval: (fn, ms) => setInterval(fn, ms),
      clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
    }
    const until = async (kind: SignInPhase['kind'], ms = 40_000): Promise<SignInPhase> => {
      const end = Date.now() + ms
      while (Date.now() < end) {
        const last = sent[sent.length - 1]?.phase
        if (last?.kind === kind) return last
        await sleep(100)
      }
      throw new Error(`no ${kind}: ${sent.map((x) => x.phase.kind).join(',')}`)
    }
    try {
      const s = startSignInSession({
        accountId: ACCOUNT_IDS.agyTwo, agent: 'agy', key: 'agy', mode: 'agy-switch', label: 'google-two',
        file: process.execPath, args: [mock, 'agy'], env, cwd: h.project,
        onAgySignedIn: (email) => { signedInAs = email },
      }, sessionDeps)
      // The session types /logout into the mock's box itself; the mock draws agy's sign-in screen.
      const choose = await until('choose') as Extract<SignInPhase, { kind: 'choose' }>
      expect(choose.question).toBe('Select login method:')
      expect(JSON.parse(readFileSync(join(h.home, '.mock-agy.json'), 'utf8'))).toMatchObject({ signedIn: false })
      expect(await signInInput(s.sessionId, { kind: 'pick', index: 0, label: 'Continue with Google' })).toEqual({ ok: true })
      await until('browser')
      expect(await signInInput(s.sessionId, { kind: 'code', value: 'good-code' })).toEqual({ ok: true })
      expect(await until('success')).toEqual({ kind: 'success', email: EMAILS.agyTwo })
      expect(signedInAs).toBe(EMAILS.agyTwo)
    } finally {
      endSignIns()
      _resetSignInSessionsForTest()
    }
    // The one Google sign-in is the new account's now, for every agy that starts.
    expect(JSON.parse(readFileSync(join(h.home, '.mock-agy.json'), 'utf8'))).toEqual({ signedIn: true, email: EMAILS.agyTwo })
    const spec: ShellSpec = { shellType: 'bash', family: 'posix', file: process.execPath, args: [mock, 'agy'] }
    // agy itself on the PTY, no shell: bare, as no shell integration applies to it (the harness gave node bash's rcfile, "bad option: --rcfile").
    const next = new RealTerminal(pty as PtyModule, spec, { cwd: h.project, env, bare: true })
    terminals.push(next)
    await next.until(() => next.screen().includes(`${EMAILS.agyTwo} (Google AI Pro)`), 30_000, 'the new email in agy\'s header')
  }, 120_000)
})

// The key-handler slice (HOLD-C R8, path c on PowerShell). PSReadLine 2.2 and later draws the rest of a history line after the cursor
// (its InlineView prediction, dim italic), so the fresh line path (c) types after its resume line, which starts as that line did,
// shows text after the cursor that the gate can't tell from a draft of the person's. Each row pins the PSReadLine it runs (every
// Windows PowerShell 5.1 row sets PSModulePath: otherwise which one loads depends on the shell vitest was started from, pwsh 7's
// putting its own first) and checks the version loaded before anything is typed: a row on another is the fixture's fault.
const PS51 = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
/** Windows PowerShell 5.1's own modules, PSReadLine 2.0.0 among them on every supported Windows the runner images are. */
const PS51_MODULES = 'C:\\Windows\\system32\\WindowsPowerShell\\v1.0\\Modules'
/** pwsh 7's modules: its PSReadLine (2.2 or later) loads into Windows PowerShell 5.1 too when this folder comes first. */
const PWSH7_MODULES = 'C:\\Program Files\\PowerShell\\7\\Modules'
/** InlineView's prediction colour at PSReadLine's defaults: bright white, dim, italic. */
/** PSReadLine's inline prediction style (bright white, dim, italic): ConPTY splits it into three sequences, Linux's and macOS's PTYs
 *  carry pwsh's own single one (46729852849 drew it there as ESC[97;2;3m). */
const GHOST = /\x1b\[97m\x1b\[2m\x1b\[3m|\x1b\[97;2;3m/g

interface PsRow { name: string; spec: () => ShellSpec | null; modulePath?: string; psrl: 'in-box 2.0' | '2.2 or later' }
const ps51 = (): ShellSpec | null => existsSync(PS51) ? { shellType: 'powershell', family: 'powershell', file: PS51, args: ['-NoLogo', '-NoProfile'] } : null
const psRows: PsRow[] = [
  ...(process.platform === 'win32' ? [
    { name: 'pin: powershell-5.1 with its in-box PSReadLine 2.0, which draws no prediction', spec: ps51, modulePath: PS51_MODULES, psrl: 'in-box 2.0' as const },
    { name: 'powershell-5.1 with PSReadLine 2.2 or later (pwsh 7\'s modules first on PSModulePath)', spec: ps51, modulePath: `${PWSH7_MODULES};${PS51_MODULES}`, psrl: '2.2 or later' as const },
  ] : []),
  { name: 'pwsh-7', spec: pwshHere, psrl: '2.2 or later' },
]

/** PowerShell lines run before the first prompt: PSReadLine loaded (as the host would, from PSModulePath), its history kept in this
 *  test's home, and a line naming the version and prediction defaults loaded. A 2.2-or-later row whose defaults predict nothing
 *  (2.2.x's) turns history prediction on, as 2.3's defaults do. */
function psrlPrelude(home: string, row: PsRow): string {
  const hist = join(home, 'ps_history.txt').split("'").join("''")
  return [
    'Import-Module PSReadLine',
    `Set-PSReadLineOption -HistorySavePath '${hist}'`,
    '$__tp_o = Get-PSReadLineOption',
    "Write-Host ('PSRL' + '-PROBE v=' + (Get-Module PSReadLine).Version + ' src=' + $__tp_o.PredictionSource + ' view=' + $__tp_o.PredictionViewStyle + ' path0=' + $env:PSModulePath.Split([IO.Path]::PathSeparator)[0])",
    ...(row.psrl === '2.2 or later' ? ["if ($__tp_o.PredictionSource -eq 'None') { Set-PSReadLineOption -PredictionSource History -PredictionViewStyle InlineView }"] : []),
    'Remove-Variable __tp_o',
  ].join('\n')
}

/** The probe line, checked against the row: a FIXTURE FAULT on another version, or on none printed. */
async function psrlChecked(t: RealTerminal, row: PsRow): Promise<string> {
  const PROBE = /PSRL-PROBE v=(\S*) src=(\S*) view=(\S*) path0=([^\r\n\x1b]*)/
  try {
    await t.until(() => PROBE.test(t.raw), 30_000, 'the PSReadLine probe line')
  } catch (err) {
    throw new Error(`FIXTURE FAULT: no PSReadLine probe line (${(err as Error).message})`)
  }
  const m = PROBE.exec(t.raw)!
  const [major, minor] = m[1].split('.').map(Number)
  const ok = row.psrl === 'in-box 2.0' ? major === 2 && minor === 0 : major > 2 || (major === 2 && minor >= 2)
  const seen = `PSReadLine ${m[1] || '(none)'} src=${m[2]} view=${m[3]} path0=${m[4]}`
  if (!ok) throw new Error(`FIXTURE FAULT: ${seen}, not ${row.psrl}`)
  return seen
}

describe.skipIf(!pty)('PowerShell with PSReadLine predictions: path (c) types its resume line once, then the fresh one, on a real PTY (the key-handler slice)', { retry: 2 }, () => {
  for (const row of psRows) {
    it(row.name, async () => {
      const spec = row.spec()
      if (!spec) throw new Error(`FIXTURE FAULT: ${row.name}: no such shell on this runner (pwsh looked for at ${(PWSH_FILES[process.platform as 'win32' | 'linux' | 'darwin'] ?? []).join(', ')})`)
      let probe = ''
      const { t, h, outcome } = await pathC(spec, async (home) => {
        const opened = await openShell(spec, home, false, { psPrelude: psrlPrelude(home.home, row), env: row.modulePath ? { PSModulePath: row.modulePath } : {} })
        probe = await psrlChecked(opened, row)
        // The first prompt, then a quiet spell: pwsh on Linux and macOS takes its terminal over only as it reads the first line, and a
        // launch line typed before that is echoed by the terminal and lost (46719828322: one attempt of each gave up on the composer).
        await opened.until(() => (opened.io().promptState?.(ID)?.marks ?? 0) > 0, 30_000, 'the first prompt mark')
        for (let last = -1; last !== opened.total;) {
          last = opened.total
          await sleep(700)
        }
        return opened
      })
      console.log(`PSRL ROW ${row.name}: ${probe}; outcome ${JSON.stringify(outcome)}`)
      expect(t.cursorQueryFault(), debug(t)).toBeNull()
      expect(outcome.kind, `${probe}\n${JSON.stringify(outcome)}\n${debug(t)}`).toBe('fresh')
      expect(eventsOf(h, 'codex').filter((e) => e.event === 'resume-missing')).toHaveLength(1)
      // The rows past 2.2 are only a test of the slice when the prediction was drawn; 2.0 draws none.
      const ghosts = (t.raw.match(GHOST) ?? []).length
      if (row.psrl === '2.2 or later') expect(ghosts, `${probe}\n${debug(t)}`).toBeGreaterThan(0)
      else expect(ghosts, `${probe}\n${debug(t)}`).toBe(0)
    }, 120_000)
  }
})

// The chord the key-handler slice's gate sends to ask PSReadLine for its line (the lead's condition 1): it must never put a character
// in the person's line, on any OS, in Emacs or Vi mode, whether it is bound (Termpolis's handler) or not (the race where the person
// unbinds it after the prompt said it was bound). Each row types a draft, the chord, then a `z`, and runs the line: it must run as
// `echo tpchordz`, so nothing was inserted and Vi is still in insert mode. The bound row also reads the handler's report. Before the
// handler existed, probe rows bound one of the test's own to this chord and to Ctrl+Shift+F12, and every one passed on all three OSes
// (runs 46723527479 and 46725479412).
const DRAFT = 'echo tpchord'
type ChordHow = 'termpolis' | 'unbound'

/** What `t` drew since the absolute offset `at`. */
const drawnSince = (t: RealTerminal, at: number): string => t.raw.slice(Math.max(0, t.raw.length - (t.total - at)))

/** Until `t` has drawn nothing for 700 ms. */
async function quiet(t: RealTerminal): Promise<void> {
  for (let last = -1; last !== t.total;) {
    last = t.total
    await sleep(700)
  }
}

describe.skipIf(!pty)('the key-handler slice\'s chord puts no character in the line and leaves the edit mode, in Emacs and Vi mode, on a real PTY', () => {
  for (const row of psRows) for (const mode of ['Emacs', 'Vi'] as const) for (const how of ['termpolis', 'unbound'] as ChordHow[]) {
    const what = how === 'termpolis' ? 'bound to Termpolis\'s handler, which reports the line' : 'unbound after the prompt said it was bound'
    const name = `${how === 'unbound' ? 'pin: ' : ''}${row.name}, ${mode} mode: ${BUFFER_CHORD} ${what}`
    it(name, async () => {
      const spec = row.spec()
      if (!spec) throw new Error(`FIXTURE FAULT: ${row.name}: no such shell on this runner (pwsh looked for at ${(PWSH_FILES[process.platform as 'win32' | 'linux' | 'darwin'] ?? []).join(', ')})`)
      const { h } = world()
      // A short prompt: macOS's temp folder made the path's prompt wrap the draft at 110 columns, so no row held it whole.
      const prelude = [psrlPrelude(h.home, row), `Set-PSReadLineOption -EditMode ${mode}`, "function global:prompt { 'PS> ' }"].join('\n')
      const t = await openShell(spec, h, false, { psPrelude: prelude, env: row.modulePath ? { PSModulePath: row.modulePath } : {} })
      const probe = await psrlChecked(t, row)
      const marks = (): number => t.io().promptState?.(ID)?.marks ?? 0
      await t.until(() => marks() > 0, 30_000, 'the first prompt mark')
      await quiet(t)
      // The prompt offered the chord: PSReadLine loaded, full language, nothing of the person's on it.
      expect(lastPromptMark(t.raw)?.buffer, `${probe}\n${debug(t)}`).toBe(true)
      if (how === 'unbound') {
        const before = marks()
        t.write(`Remove-PSReadLineKeyHandler -Chord '${BUFFER_CHORD}'\r`)
        await t.until(() => marks() > before, 15_000, 'the prompt after the unbinding')
        await quiet(t)
        // Its next prompt no longer offers it.
        expect(lastPromptMark(t.raw)?.buffer, debug(t)).toBe(false)
      }
      t.write(DRAFT)
      await t.until(() => t.screen().includes(DRAFT), 15_000, 'the draft drawn')
      await quiet(t)
      const at = t.total
      t.write(BUFFER_CHORD_KEYS)
      let report = ''
      if (how === 'termpolis') {
        await t.until(() => lastBufferMark(drawnSince(t, at)) !== null, 15_000, 'Termpolis\'s buffer mark')
        const b = lastBufferMark(drawnSince(t, at))!
        report = `cursor ${b.cursor} length ${b.length}`
      }
      await quiet(t)
      if (how === 'unbound') expect(lastBufferMark(drawnSince(t, at)), debug(t)).toBeNull()
      t.write('z')
      await t.until(() => t.screen().includes(DRAFT + 'z'), 15_000, 'the z typed after the chord, in the line')
      await quiet(t)
      const line = t.screen().split('\n').find((l) => l.includes(DRAFT + 'z'))!
      t.write('\r')
      await t.until(() => /^tpchordz\s*$/m.test(t.screen()), 15_000, 'the line run as typed')
      console.log(`CHORD ROW ${name}: ${probe}; report ${report || '(none)'}; line ${JSON.stringify(line.trimEnd())}`)
      expect(t.cursorQueryFault(), debug(t)).toBeNull()
      expect(line.trimEnd().endsWith(`> ${DRAFT}z`), `${JSON.stringify(line)}\n${debug(t)}`).toBe(true)
      if (how === 'termpolis') expect(report, debug(t)).toBe(`cursor ${DRAFT.length} length ${DRAFT.length}`)
    }, 90_000)
  }
})

// The handler's rules, each on a real PTY with a profile of the person's own (the integration runs the profiles itself, before it binds
// the chord; the row points $PROFILE at one in the test's home, so no profile of the runner's is touched):
// - strict: the lead's condition 5. A profile under Set-StrictMode -Version Latest, with $LASTEXITCODE 7 and its $Error count noted:
//   the chord is still bound and offered, it answers under strict mode, and after a prompt and the chord's answer the person's $Error
//   holds nothing more and $LASTEXITCODE is still 7.
// - user-binding: a binding of the person's own on the chord (its parts in another order) is kept and runs; the prompt never offers the
//   chord, so the gate never sends it, and no buffer mark is ever printed.
type RuleHow = 'strict' | 'user-binding'
const USER_REPORT = '\x1b]7380;mine\x07'

describe.skipIf(!pty)('the key-handler slice\'s handler: strict mode, $Error and $LASTEXITCODE kept, and the person\'s own binding never taken, on a real PTY', () => {
  for (const row of psRows) for (const how of ['strict', 'user-binding'] as RuleHow[]) {
    const name = how === 'strict'
      ? `${row.name}: under Set-StrictMode -Version Latest the chord is bound and answers, and the person's $Error and $LASTEXITCODE are unchanged`
      : `${row.name}: a binding of the person's own on ${BUFFER_CHORD} is kept and runs, and the prompt never offers the chord`
    it(name, async () => {
      const spec = row.spec()
      if (!spec) throw new Error(`FIXTURE FAULT: ${row.name}: no such shell on this runner (pwsh looked for at ${(PWSH_FILES[process.platform as 'win32' | 'linux' | 'darwin'] ?? []).join(', ')})`)
      const { h } = world()
      const profile = join(h.home, 'tp_profile.ps1')
      writeFileSync(profile, how === 'strict'
        ? ['Set-StrictMode -Version Latest', '$global:LASTEXITCODE = 7', '$global:__tp_e = $global:Error.Count', ''].join('\n')
        : ["Set-PSReadLineKeyHandler -Chord 'Shift+Ctrl+Alt+F12' -BriefDescription MyOwn -ScriptBlock { [Console]::Write([char]27 + ']7380;mine' + [char]7) }", ''].join('\n'))
      const q = profile.split("'").join("''")
      const prelude = [psrlPrelude(h.home, row), "function global:prompt { 'PS> ' }",
        `$global:PROFILE = [pscustomobject]@{ AllUsersAllHosts = ''; AllUsersCurrentHost = ''; CurrentUserAllHosts = ''; CurrentUserCurrentHost = '${q}' }`].join('\n')
      const t = await openShell(spec, h, false, { psPrelude: prelude, env: row.modulePath ? { PSModulePath: row.modulePath } : {} })
      const probe = await psrlChecked(t, row)
      const marks = (): number => t.io().promptState?.(ID)?.marks ?? 0
      await t.until(() => marks() > 0, 30_000, 'the first prompt mark')
      await quiet(t)
      const m = lastPromptMark(t.raw)
      expect(m?.hooked, `${probe}\n${debug(t)}`).toBe(true)
      expect(m?.buffer, `${probe}\n${debug(t)}`).toBe(how === 'strict')
      if (how === 'strict') {
        // A second prompt first, so the prompt's own check of the chord has run under strict mode too.
        const before = marks()
        t.write('\r')
        await t.until(() => marks() > before, 15_000, 'the second prompt')
        await quiet(t)
        expect(lastPromptMark(t.raw)?.buffer, debug(t)).toBe(true)
        // The check line, the chord's answer for it, then the line run: the $Error count since the profile, $LASTEXITCODE, and
        // whether strict mode is on (an unset variable read throws), in that order, so the last one's own error is not counted.
        const check = '"TPCHK $($global:Error.Count - $global:__tp_e) $global:LASTEXITCODE $(try { $null = $tp_unset_x; \'off\' } catch { \'on\' })"'
        t.write(check)
        await t.until(() => t.screen().includes('TPCHK $('), 15_000, 'the check line drawn')
        await quiet(t)
        const at = t.total
        t.write(BUFFER_CHORD_KEYS)
        await t.until(() => lastBufferMark(drawnSince(t, at)) !== null, 15_000, 'Termpolis\'s buffer mark')
        const b = lastBufferMark(drawnSince(t, at))!
        await quiet(t)
        t.write('\r')
        await t.until(() => /^TPCHK -?\d+ \S* \w+\s*$/m.test(t.screen()), 15_000, 'the check line\'s answer')
        const said = /^TPCHK -?\d+ \S* \w+/m.exec(t.screen())![0]
        console.log(`RULE ROW ${name}: ${probe}; report cursor ${b.cursor} length ${b.length}; ${said}`)
        expect(b, debug(t)).toMatchObject({ cursor: check.length, length: check.length })
        expect(said, debug(t)).toBe('TPCHK 0 7 on')
      } else {
        t.write(DRAFT)
        await t.until(() => t.screen().includes(DRAFT), 15_000, 'the draft drawn')
        await quiet(t)
        const at = t.total
        // As a person would press it: the gate never would, since the prompt didn't offer it.
        t.write(BUFFER_CHORD_KEYS)
        await t.until(() => drawnSince(t, at).includes(USER_REPORT), 15_000, 'the person\'s own handler\'s report')
        await quiet(t)
        console.log(`RULE ROW ${name}: ${probe}; the person's handler ran; buffer marks ${lastBufferMark(drawnSince(t, at)) === null ? 'none' : 'one'}`)
        expect(lastBufferMark(t.raw), debug(t)).toBeNull()
        expect(t.raw.includes(PROMPT_MARK_HEAD + ';HB'), debug(t)).toBe(false)
      }
      expect(t.cursorQueryFault(), debug(t)).toBeNull()
    }, 90_000)
  }
})
