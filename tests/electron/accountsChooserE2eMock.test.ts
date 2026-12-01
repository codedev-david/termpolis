// The mock agents of e2e/account-chooser.spec.ts (e2e/mocks/mock-agents.cjs), proven against the
// real thing they stand in for: on a real PTY, in each real shell this machine has (Git Bash,
// PowerShell, cmd on Windows; bash elsewhere), through the e2e shims first on PATH, the REAL
// usage-limit look (limitLook.ts) reads their screens as a limit, and the REAL switch engine
// (accountSwitch.ts, agySwitch.ts) moves them to the second account: its own exit command, the
// account line built by the real accountLine, the exact session resumed, the transcript carried.
// The spec can't run here (Electron 43 and Playwright run in CI only); this is what stands in for
// running it against the mocks.
import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { randomUUID } from 'crypto'
import { spawnSync } from 'child_process'
import { ACCOUNT_IDS, EMAILS, chooserShimEnv, makeChooserHome, readMockLog, removeChooserHome, seedRegistry, setClaudeSignIn, setCodexSignIn, setMockControl } from '../../e2e/helpers/chooserFixture'
import { CHECK_TIMEOUT_MS, claudeSignedInNow, codexSignedInNow } from '../../src/main/accountIdentity'
import type { ChooserHome, MockEvent } from '../../e2e/helpers/chooserFixture'
import { RealTerminal, cleanEnv, loadPty, prependPath, shellsHere, sleep } from './_realPty'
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
import { lineEntered, promptRule } from '../../src/main/switchGate'
import { TerminalScreen } from '../../src/shared/terminalScreen'
import { PROMPT_MARK_HEAD } from '../../src/main/shellIntegration'
// The IO a switch is given is armed, as main's is (accountsIpc.ts): its writer only the gate reaches (HOLD-C R5 H5-5).
const runAccountSwitch: typeof runAccountSwitchRaw = (req, ctx) => runAccountSwitchRaw(req, { ...ctx, io: arm(ctx.io) })
const runAgyStep: typeof runAgyStepRaw = (req, ctx) => runAgyStepRaw(req, { ...ctx, io: arm(ctx.io) })

const pty = loadPty()
const shells = pty ? shellsHere() : []
const homes: ChooserHome[] = []
const terminals: RealTerminal[] = []
const scratch: string[] = []

afterEach(() => {
  for (const t of terminals.splice(0)) t.kill()
  for (const h of homes.splice(0)) removeChooserHome(h)
  for (const d of scratch.splice(0)) rmSync(d, { recursive: true, force: true })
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
 *  terminal of Termpolis's has it, unless `bare`. */
async function openShell(shell: ShellSpec, h: ChooserHome, bare = false): Promise<RealTerminal> {
  const shim = chooserShimEnv()
  const env = prependPath(shim.TERMPOLIS_TEST_SHIM_DIR, cleanEnv({ TERMPOLIS_TEST_AGENT_HOME: h.home, HOME: h.home, USERPROFILE: h.home, TERMPOLIS_LIMIT_CHOOSER: '1' }))
  const t = new RealTerminal(pty as PtyModule, shell, { cwd: h.project, env, bare })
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
        await sleep(2500)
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
        await sleep(2500)
        t.write('/exit\r')
        await t.until(() => /Resume this session with:/.test(t.screen()) && t.screen().trimEnd().split('\n').length > 3, 20_000, 'the exit hint')
        await sleep(1500)
        const writes: string[] = []
        const projectsA = join(h.home, '.claude', 'projects')
        const projectsB = join(h.claudeSide, 'projects')
        const outcome = await runAccountSwitch({ terminalId: ID, targetId: accounts.claudeSide.id, shellType: shell.shellType }, {
          io: ioOf(t, h, writes), target: accounts.claudeSide, agent: 'claude', source: accounts.claudeMain, start, sessionId: SESSION, newSessionId: () => randomUUID(), record: () => undefined,
          hasTranscript: (id) => findTranscript([projectsA, projectsB], id) !== null,
          carry: (id) => ({ carried: carryTranscript([projectsA], projectsB, id, Date.now()).kind === 'carried' }),
        })
        expect(outcome, debug(t)).toMatchObject({ kind: 'switched', resumed: true })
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
        await sleep(2500)
        t.write('/exit\r')
        await t.until(() => /Resume this session with:/.test(t.screen()) && t.screen().trimEnd().split('\n').length > 3, 20_000, 'the exit hint')
        await sleep(1500)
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
        await sleep(2500)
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
        const { h, accounts } = world()
        const t = await openShell(shell, h)
        const X = accounts.codexMain
        const Y = accounts.codexSide
        const built = accountLine(shell.family, accountEnv(X, 'codex'), 'codex -m gpt-5.6-sol')
        if ('refused' in built) throw new Error(built.refused)
        const start = launch(t, built.line, 'codex')
        await untilBox(t, 'the mock Codex composer')
        expect(t.screen()).toContain('profile: (default)')
        prompt(t, start, 'please hit the limit')
        const seen = await untilLimit(t, start)
        expect(stopKind(seen.status)).toBe('limit')
        expect(seen).toMatchObject({ agent: 'codex', live: true, turned: true })
        expect(seen.words).toMatch(/hit your usage limit/)

        const writes: string[] = []
        const outcome = await runAccountSwitch({ terminalId: ID, targetId: Y.id, shellType: shell.shellType }, {
          io: ioOf(t, h, writes), target: Y, agent: 'codex', source: X, start, newSessionId: () => randomUUID(), record: () => undefined,
        })
        expect(outcome, debug(t)).toMatchObject({ kind: 'switched', resumed: true })
        const log = eventsOf(h, 'codex')
        expect(log.filter((e) => e.event === 'key')).toEqual([])
        expect(log.filter((e) => e.event === 'line').map((e) => e.text)).toEqual(['please hit the limit', '/quit'])
        const second = log.filter((e) => e.event === 'start')[1]
        expect(second).toMatchObject({ profile: '.codex-b' })
        expect(second.resume).toMatch(/^[0-9a-f-]{36}$/)
        // Path (a): the second profile finds the rollout through its linked sessions folder.
        expect(log.find((e) => e.event === 'resume')).toMatchObject({ profile: '.codex-b' })
        expect(t.screen()).toMatch(/resumed [0-9a-f]{8} on \.codex-b/)
        expect(writes.join('')).not.toMatch(/[\u0003\u0004]/)
      }, 120_000)

      it.skipIf(cmd)('Codex: without the shared sessions folder the resume finds nothing, and the engine says so (path c)', async () => {
        const { h, accounts } = world()
        // The second profile has no link: it can't see the first one's rollouts.
        const { unlinkDir } = await import('../../e2e/helpers/chooserFixture')
        for (const l of h.links) unlinkDir(l)
        const t = await openShell(shell, h)
        const built = accountLine(shell.family, accountEnv(accounts.codexMain, 'codex'), 'codex')
        if ('refused' in built) throw new Error(built.refused)
        const start = launch(t, built.line, 'codex')
        await untilBox(t, 'the mock Codex composer')
        prompt(t, start, 'a first turn')
        await sleep(2500)
        const outcome = await runAccountSwitch({ terminalId: ID, targetId: accounts.codexSide.id, shellType: shell.shellType }, {
          io: ioOf(t, h), target: accounts.codexSide, agent: 'codex', source: accounts.codexMain, start, newSessionId: () => randomUUID(), record: () => undefined,
        })
        expect(outcome.kind, debug(t)).toBe('fresh')
        expect(eventsOf(h, 'codex').filter((e) => e.event === 'resume-missing')).toHaveLength(1)
      }, 120_000)

      // HOLD-C R8, the lead's ruling on PSReadLine's prediction (R1 is the path c case above). PSReadLine 2.1 and later draws the rest of a
      // line it predicts after the cursor (InlineView: the newest single-line history item that starts with the input, Prediction.Views.cs
      // GetOneHistorySuggestion; ListView: a list under the line of those that contain it), display only: its buffer (GetBufferState) holds
      // just what was typed. History is saved to disk and read by the next session, so a first switch meets it too (R2); its colour is the
      // user's to set (R4); its view may be a list (R5). A draft of the user's own after the cursor is the line's, and the switch types
      // nothing that edits it (R3). Windows PowerShell only: the shell whose PSReadLine the runner has.
      const psrl = shell.shellType === 'powershell'
      /** Runs one line at the shell and waits for `tag` it prints (the line builds it, so its own echo never shows it whole). */
      const psRun = async (t: RealTerminal, cmd: string, tag: string): Promise<string> => {
        t.write(`${cmd}; '${tag}' + ':' + 'done'\r`)
        await t.until(() => t.screen().includes(`${tag}:done`), 30_000, `${tag} run`)
        await sleep(700)
        return t.screen()
      }
      /** Path c's two switch lines in one session, after `setup` ran at the shell. */
      const pathC = async (setup: string, tag: string): Promise<void> => {
        const { h, accounts } = world()
        const { unlinkDir } = await import('../../e2e/helpers/chooserFixture')
        for (const l of h.links) unlinkDir(l)
        const t = await openShell(shell, h)
        await psRun(t, setup, tag)
        const built = accountLine(shell.family, accountEnv(accounts.codexMain, 'codex'), 'codex')
        if ('refused' in built) throw new Error(built.refused)
        const start = launch(t, built.line, 'codex')
        await untilBox(t, 'the mock Codex composer')
        prompt(t, start, 'a first turn')
        await sleep(2500)
        const outcome = await runAccountSwitch({ terminalId: ID, targetId: accounts.codexSide.id, shellType: shell.shellType }, {
          io: ioOf(t, h), target: accounts.codexSide, agent: 'codex', source: accounts.codexMain, start, newSessionId: () => randomUUID(), record: () => undefined,
        })
        expect(outcome, debug(t)).toMatchObject({ kind: 'fresh' })
        expect(eventsOf(h, 'codex').filter((e) => e.event === 'resume-missing')).toHaveLength(1)
      }

      it.runIf(psrl)('R2: a first switch at a PowerShell whose saved history holds an earlier switch line resumes the rollout', async () => {
        const { h, accounts } = world()
        const t = await openShell(shell, h)
        // An earlier session's switch line to the same profile, in the history file PSReadLine reads: what a user who switched before
        // has on disk. The file is the test home's (HistorySavePath), read in by the next line's save, as another session's lines are.
        const earlier = accountLine(shell.family, accountEnv(accounts.codexSide, 'codex'), `codex resume ${randomUUID()}`)
        if ('refused' in earlier) throw new Error(earlier.refused)
        const file = join(h.home, 'psrl-history.txt')
        writeFileSync(file, `${earlier.line}\n`)
        await psRun(t, `Set-PSReadLineOption -HistorySavePath '${file}'`, 'r2-path')
        const seen = await psRun(t, `'r2-psrl:' + (Get-Module PSReadLine).Version + ':' + @([Microsoft.PowerShell.PSConsoleReadLine]::GetHistoryItems() | Where-Object { $_.CommandLine -eq '${earlier.line.replace(/'/g, "''")}' }).Count`, 'r2-seed')
        expect(seen, debug(t)).toMatch(/r2-psrl:2\.\d+\.\d+:1/)
        const built = accountLine(shell.family, accountEnv(accounts.codexMain, 'codex'), 'codex')
        if ('refused' in built) throw new Error(built.refused)
        const start = launch(t, built.line, 'codex')
        await untilBox(t, 'the mock Codex composer')
        prompt(t, start, 'a first turn')
        await sleep(2500)
        const writes: string[] = []
        const outcome = await runAccountSwitch({ terminalId: ID, targetId: accounts.codexSide.id, shellType: shell.shellType }, {
          io: ioOf(t, h, writes), target: accounts.codexSide, agent: 'codex', source: accounts.codexMain, start, newSessionId: () => randomUUID(), record: () => undefined,
        })
        expect(outcome, debug(t)).toMatchObject({ kind: 'switched', resumed: true })
        expect(eventsOf(h, 'codex').find((e) => e.event === 'resume')).toMatchObject({ profile: '.codex-b' })
      }, 120_000)

      it.runIf(psrl)('R3: a draft of the user\'s with text after the cursor at a PowerShell prompt is refused, and stays exactly as it was', async () => {
        const { h, accounts } = world()
        const t = await openShell(shell, h)
        const built = accountLine(shell.family, accountEnv(accounts.claudeMain, 'claude'), `claude --session-id ${SESSION}`)
        if ('refused' in built) throw new Error(built.refused)
        const start = launch(t, built.line, 'claude')
        await untilBox(t, 'the mock Claude Code box')
        prompt(t, start, 'a first turn')
        await sleep(2500)
        t.write('/exit\r')
        await t.until(() => /Resume this session with:/.test(t.screen()) && t.screen().trimEnd().split('\n').length > 3, 20_000, 'the exit hint')
        await sleep(1500)
        // The user's own words at the prompt, the cursor moved back to its start (Home): all of the line is after the cursor.
        const draft = "'r3' + '-kept'"
        t.write(draft)
        await t.until(() => t.screen().includes(draft), 15_000, 'the draft echoed')
        t.write('\x1b[H')
        await sleep(1500)
        const writes: string[] = []
        const projectsA = join(h.home, '.claude', 'projects')
        const projectsB = join(h.claudeSide, 'projects')
        const outcome = await runAccountSwitch({ terminalId: ID, targetId: accounts.claudeSide.id, shellType: shell.shellType }, {
          io: ioOf(t, h, writes), target: accounts.claudeSide, agent: 'claude', source: accounts.claudeMain, start, sessionId: SESSION, newSessionId: () => randomUUID(), record: () => undefined,
          hasTranscript: (id) => findTranscript([projectsA, projectsB], id) !== null,
          carry: (id) => ({ carried: carryTranscript([projectsA], projectsB, id, Date.now()).kind === 'carried' }),
        })
        expect(outcome.kind, debug(t)).not.toBe('switched')
        expect(eventsOf(h, 'claude').filter((e) => e.event === 'start'), debug(t)).toHaveLength(1)
        // No key that edits a line went out: no character, Enter, Backspace, Esc, Ctrl+U or Ctrl+C. A modified F5 to F12 is allowed, as a
        // key PSReadLine leaves unbound inserts nothing (ReadLine.cs ProcessOneKey: SelfInsert returns on a key with no character).
        expect(writes.join('').replace(/\x1b\[(?:1[5-9]|2[0-4]);[2-8]~/g, ''), debug(t)).toBe('')
        // The draft is still the whole line, the cursor where the user left it: entered now, it runs as the user typed it.
        t.write('\r')
        await t.until(() => t.screen().includes('r3-kept'), 15_000, 'the draft run')
        expect(t.screen(), debug(t)).not.toMatch(/CommandNotFound|ParserError|Unexpected token/)
      }, 120_000)

      it.runIf(psrl)('R4: path c at a PowerShell whose prediction has its own colour starts a new session', async () => {
        await pathC('Set-PSReadLineOption -Colors @{ InlinePrediction = "$([char]27)[36m" }', 'r4-colour')
      }, 120_000)

      it.runIf(psrl)('R5: path c at a PowerShell whose prediction is a list starts a new session', async () => {
        await pathC('Set-PSReadLineOption -PredictionViewStyle ListView', 'r5-list')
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
        expect(exited).toMatchObject({ kind: 'exited' })
        const conversation = exited.kind === 'exited' ? exited.conversationId : null
        expect(conversation).toMatch(/^[0-9a-f-]{36}$/)
        // The sign-in moves (Termpolis's hidden session does it); then the conversation resumes.
        writeFileSync(join(h.home, '.mock-agy.json'), JSON.stringify({ signedIn: true, email: EMAILS.agyTwo }))
        const resumed = await runAgyStep({ terminalId: ID, targetId: ACCOUNT_IDS.agyTwo, shellType: shell.shellType, step: 'resume', conversationId: conversation }, ctx)
        expect(resumed).toMatchObject({ kind: 'resumed', conversationId: conversation, shownEmail: EMAILS.agyTwo })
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
