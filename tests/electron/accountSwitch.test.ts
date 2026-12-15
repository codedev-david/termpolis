// @vitest-environment node
//
// The in-place account switch (src/main/accountSwitch.ts, §7.2), against a scripted terminal that
// draws each agent and shell as they draw themselves (_switchTerminal.ts). What it pins, by the
// design's rules:
//   R2  no exit key, ever: each agent exits with its own command, entered once its box shows it;
//       nothing goes to an agent that is already gone, and no Ctrl+D or Ctrl+C at all.
//   R3  the exit counts only as the hint at the screen's foot, or a prompt report since; the line is
//       entered only once it shows on the shell's rows: in an agent's box it is taken back out.
//   R7  the terminal's lock, held for the run and let go on every outcome.
//   R8  the exact id: the hint's, or the one Termpolis started the session with; never
//       --continue or resume --last.
import { describe, it, expect, beforeEach } from 'vitest'
import {
  ECHO_MAX_MS, ECHO_MS, ECHO_PROBE_CHARS, ECHO_SLOW_CHAR_MS, EXIT_CONFIRM_MS, LOCK_MS, MODEL_HOLD_MS, OUTCOME_MS, POLL_MS, PROMPT_REPORT_WAIT_MS, _resetSwitchLocksForTest, holdForModel, holdsModelKey, relaunchLockReason,
  LINE_HELD_WHY, exitConfirmed, exitShown, hintAtFoot, look, ownScreen, plain, releaseModelHold, runAccountSwitch as runAccountSwitchRaw, typeAtPrompt, watchOutcome,
} from '../../src/main/accountSwitch'
import type { Look, SwitchContext, SwitchIO } from '../../src/main/accountSwitch'
import { BLIND_EXIT_WAIT_MS, EXIT_CEILING_MS, PROMPT_SETTLE_MS, RESUME_PROBE_MS } from '../../src/renderer/src/lib/modelRelaunch'
import { CLEAR_BOX_KEYS, HINT_FROM_FOOT_ROWS, LINE_CLEAR, exitHintOf } from '../../src/shared/accountSwitch'
import type { SwitchOutcome, SwitchRequest } from '../../src/shared/accountSwitch'
import type { AgentAccount } from '../../src/shared/agentAccounts'
import { AGY_CONVERSATION_ID, AGY_EXIT_AFTER_A_TURN } from '../fixtures/agentExitOutput'
import { FakeTerminal, ID, ID2, keys, openGate, typeAt, arm } from './_switchTerminal'
import type { SwitchGate } from '../../src/main/switchGate'
import { HOOKED_MARK } from '../../src/main/shellIntegration'
import type { TermScript } from './_switchTerminal'
import { MARK_WAIT_MS } from '../../src/main/switchGate'
// The IO a switch is given is armed, as main's is (accountsIpc.ts): its writer only the gate reaches (HOLD-C R5 H5-5).
const runAccountSwitch: typeof runAccountSwitchRaw = (req, ctx) => runAccountSwitchRaw(req, { ...ctx, io: arm(ctx.io) })

const B: AgentAccount = { id: 'acc_b', agent: 'claude', label: 'codedev', profile: 'C:\\Users\\me\\.claude-b', autoOffer: true, order: 1, connect: true, origin: 'created', links: [] }
const CODEX_B: AgentAccount = { ...B, id: 'acc_cb', agent: 'codex', profile: 'C:\\Users\\me\\.codex-b' }
const NEW_ID = '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f'

interface Run {
  t: FakeTerminal
  outcome: SwitchOutcome
  recorded: Array<{ accountId: string; start: { at: number; commands: string[] }; sessionId: string | null }>
  progress: string[]
  /** What the gate wrote to main's log for each key it refused (HOLD-C R6 H6-5). */
  logs: string[]
}

async function run(script: TermScript, over: Partial<SwitchContext> = {}, req: Partial<SwitchRequest> = {}, prep?: (t: FakeTerminal) => void): Promise<Run> {
  const t = new FakeTerminal(script)
  prep?.(t)
  const recorded: Run['recorded'] = []
  const progress: string[] = []
  const logs: string[] = []
  const target = script.agent === 'codex' ? CODEX_B : B
  const io = t.io()
  const outcome = await runAccountSwitch(
    { terminalId: 't1', targetId: target.id, shellType: script.family === 'posix' ? 'gitbash' : script.family, ...req },
    {
      io: { ...io, progress: (p) => progress.push(p.step), log: (l) => logs.push(l) },
      target,
      agent: script.agent,
      // As main's record holds it once a look saw the agent up (limitLook.ts seenUpAt): the OS's "only the shell" is its exit (F4).
      start: { at: t.launchedAt, commands: [t.launchLine()], seenUpAt: 0 },
      newSessionId: () => NEW_ID,
      record: (r) => recorded.push(r),
      ...over,
    },
  )
  return { t, outcome, recorded, progress, logs }
}

const claude = (over: Partial<TermScript> = {}): TermScript => ({ agent: 'claude', family: 'posix', start: 'idle', exit: 'hint', ...over })
const codex = (over: Partial<TermScript> = {}): TermScript => ({ agent: 'codex', family: 'powershell', start: 'idle', exit: 'hint', ...over })

/** No key the shell would act on but its line, and nothing sent to the agent as a prompt. */
function cleanRun(r: Run): void {
  expect(keys(r.t)).not.toMatch(/[\u0003\u0004]/)
  expect(r.t.closed).toBe(false)
  expect(r.t.sentPrompts).toEqual([])
  for (const line of r.t.ran) expect(line).not.toMatch(/--continue|resume --last|\b(?:claude|agy)\b.*\s-c(?:\s|$)/)
}

beforeEach(() => _resetSwitchLocksForTest())

describe("a pane too narrow for the exit hint's command row (round 1)", () => {
  const look = (lines: string[], cols: number, box = -1): Look => ({ lines, title: '', raw: '', end: 0, box, cols })
  const wrap = (text: string, cols: number): string[] => text.match(new RegExp(`.{1,${cols}}`, 'g')) as string[]

  it.each([50, 40, 30])('reads the session id of a Claude Code hint that wraps at %i columns', (cols) => {
    const rows = ['', 'Resume this session with:', ...wrap(`claude --resume ${ID}`, cols), '']
    expect(rows.length).toBeGreaterThan(4)
    expect(hintAtFoot(look(rows, cols), 'claude')).toMatchObject({ id: ID, row: 1 })
  })

  it('reads a worktree hint that wraps, and a Codex one, an agy one', () => {
    const cols = 36
    expect(hintAtFoot(look(['Resume this session with:', ...wrap(`claude --worktree "feat-x" --resume ${ID}`, cols)], cols), 'claude')).toMatchObject({ id: ID, worktree: 'feat-x' })
    expect(hintAtFoot(look(['To continue this session, run:', ...wrap(`  codex resume ${ID2}`, cols)], cols), 'codex')).toMatchObject({ id: ID2 })
    expect(hintAtFoot(look(['Resume with -c (or command below):', ...wrap(`agy --conversation=${ID}`, cols)], cols), 'agy')).toMatchObject({ id: ID })
  })

  it('still reads rows that are not wrapped, whatever the width says, and joins nothing it does not need to', () => {
    const rows = ['Resume this session with:', `  claude --resume ${ID}`]
    expect(hintAtFoot(look(rows, 80), 'claude')).toMatchObject({ id: ID })
    expect(hintAtFoot(look(rows, undefined as unknown as number), 'claude')).toMatchObject({ id: ID })
    // A full-width row that merely ends there is not joined to the next, and what follows does not spoil it.
    const full = 'x'.repeat(40)
    expect(hintAtFoot(look([full, 'Resume this session with:', `  claude --resume ${ID}`], 40), 'claude')).toMatchObject({ id: ID, row: 1 })
  })

  it('names no id for a hint cut short with nothing under it, as before', () => {
    expect(hintAtFoot(look(['Resume this session with:', 'claude --resume 3f2a9c1e-5b7d'], 29), 'claude')).toMatchObject({ id: null })
  })

  it('keeps the box rule: a hint above the input box is history, not an exit', () => {
    const rows = ['Resume this session with:', ...wrap(`claude --resume ${ID}`, 40), '', '─'.repeat(40), '❯ ', '─'.repeat(40)]
    expect(hintAtFoot(look(rows, 40, 4), 'claude')).toBeNull()
  })
})

describe('Claude Code: the whole switch (§7.2)', () => {
  it('exits with /exit, resumes the hint\'s session on the target, and records it', async () => {
    const r = await run(claude())
    expect(r.outcome).toEqual({ kind: 'switched', resumed: true, sessionId: ID })
    // The exact order: the empty box gets /exit, then Enter; a sacrificial Enter on the shell's line, proven empty and given no
    // clear (1.63.4), then the line in two parts (its first characters, then the rest once those showed), then its Enter.
    const line = `export CLAUDE_CONFIG_DIR='C:\\Users\\me\\.claude-b' && claude --model opus --resume ${ID}`
    expect(r.t.writes).toEqual(['/exit', '\r', '\r', line.slice(0, ECHO_PROBE_CHARS), line.slice(ECHO_PROBE_CHARS), '\r'])
    expect(r.t.ran).toEqual(['', line])
    expect(r.recorded).toEqual([{ accountId: 'acc_b', start: { at: expect.any(Number), commands: [line] }, sessionId: ID }])
    expect(r.progress).toEqual(['exiting', 'confirming', 'typing', 'waiting'])
    cleanRun(r)
    expect(relaunchLockReason('t1', r.t.clock)).toBeNull()
  })

  it('in PowerShell, sends no Esc before the Enter and types the line in its own form; in cmd, types nothing at all (HOLD-C R7 H7-3, 1.63.4)', async () => {
    const ps = await run(claude({ family: 'powershell' }))
    const psLine = `& { $env:CLAUDE_CONFIG_DIR = 'C:\\Users\\me\\.claude-b'; claude --model opus --resume ${ID} }`
    expect(ps.t.writes.slice(2, 5)).toEqual(['\r', psLine.slice(0, ECHO_PROBE_CHARS), psLine.slice(ECHO_PROBE_CHARS)])
    expect(ps.t.writes).not.toContain('\u001b')
    expect(ps.outcome.kind).toBe('switched')
    const cmd = await run(claude({ family: 'cmd' }))
    expect(cmd.outcome).toEqual({ kind: 'unknown-exit', osSees: true, refusal: 'cmd-unsupported' })
    expect(cmd.t.writes).toEqual([])
    expect(cmd.t.ran).toEqual([])
  })

  // The hint names the session but is no word that the agent is gone: in a shell that reports no prompt, the OS's word carries
  // the switch, and where the OS cannot be asked either, nothing is typed at the shell (HOLD-C, signoff-decisions.md 2026-11-28).
  it('works in David\'s Git Bash, which reports no prompt: the OS\'s word carries it, the hint names the session', async () => {
    const r = await run(claude({ reports: true, os: 'tells' }))
    expect(r.outcome).toEqual({ kind: 'switched', resumed: true, sessionId: ID })
    cleanRun(r)
    // With no word from the OS, the screen authorizes no key: not even /exit is typed (HOLD-C R3, H3-1).
    const blind = await run(claude({ reports: false, os: 'none' }))
    expect(blind.outcome).toEqual({ kind: 'unknown-exit' })
    expect(blind.t.writes).toEqual([])
    expect(blind.t.ran).toEqual([])
    // HOLD-C R5 (H5-1W/U (b)): a shell whose integration did not load marks no prompt, and the OS's word alone types nothing either.
    const bare = await run(claude({ reports: true, os: 'tells', marks: false }))
    expect(bare.outcome).toEqual({ kind: 'unknown-exit', osSees: true, refusal: 'no-marks' })
    expect(bare.t.writes).toEqual([])
    expect(bare.t.ran).toEqual([])
  })

  it('resumes in a worktree as the hint printed it; a box holding the user\'s own draft gets no key at all (HOLD-C R8 H8-6)', async () => {
    const t0: TermScript = claude({ worktree: 'feat-x' })
    const r = await run(t0, {}, {})
    expect(r.t.ran[1]).toBe(`export CLAUDE_CONFIG_DIR='C:\\Users\\me\\.claude-b' && claude --worktree "feat-x" --model opus --resume ${ID}`)
    // The draft is the user's, not what the gate typed: never cleared (it was twenty Ctrl+U before H8-6), nothing typed after it.
    for (const clearFails of [false, true]) {
      const held = new FakeTerminal(claude({ clearFails }))
      held.box = 'half a prompt'
      held.out += held.frame()
      const outcome = await runAccountSwitch({ terminalId: 't9', targetId: 'acc_b', shellType: 'bash' }, {
        io: held.io(), target: B, agent: 'claude', start: { at: held.launchedAt, commands: [held.launchLine()] },
        newSessionId: () => NEW_ID, record: () => undefined,
      })
      expect(outcome).toEqual({ kind: 'unknown-exit', osSees: true })
      expect(held.writes).toEqual([])
      expect(held.box).toBe('half a prompt')
      expect(held.sentPrompts).toEqual([])
    }
  })

  // 1.63.4 (bb1f89e6), on the gate: keys the user typed while the agent ran went into its box, not onto the shell's line. A draft
  // the user typed there and took back leaves the box empty: those keys were the agent's, and the switch still types its line. A
  // draft left in the box is the user's own, and H8-6 refuses before the shell's line is looked at (above), never LINE_HELD_WHY.
  // pin: passes before the source half of the port (no line is held there); it guards that half against holding the agent's keys.
  it('pin: switches where the user\'s last keys were a draft in the live agent\'s box: they were the agent\'s, not the shell line\'s (1.63.4)', async () => {
    for (const family of ['posix', 'powershell'] as const) {
      const r = await run(claude({ family }), {}, {}, (t) => { t.userTypes('half a prompt'); t.userTypes('\x7f'.repeat('half a prompt'.length)) })
      expect(r.t.userWrite).toEqual({ at: expect.any(Number), enter: false })
      expect(r.outcome).toMatchObject({ kind: 'switched', resumed: true })
      expect(r.t.sentPrompts).toEqual([])
      const kept = await run(claude({ family }), {}, {}, (t) => { t.userTypes('half a prompt') })
      expect(kept.t.userWrite).toEqual({ at: expect.any(Number), enter: false })
      expect(kept.outcome).toMatchObject({ kind: 'unknown-exit' })
      expect(kept.t.writes).toEqual([])
      expect(kept.t.box).toBe('half a prompt')
    }
  })

  // 1.63.4: the agent had only the keys made before the switch typed its exit. A draft the user typed at the shell's prompt once
  // the agent was gone is on the shell's line: nothing is typed after it, and it stays there.
  it('types nothing after a draft the user typed at the shell\'s prompt once the agent exited: that line is the shell\'s', async () => {
    for (const family of ['posix', 'powershell'] as const) {
      const r = await run(claude({ family }), {}, {}, (t) => {
        const io = t.io.bind(t)
        t.io = () => {
          const x = io()
          let typed = false
          return { ...x, sleep: async (ms: number) => { await x.sleep(ms); if (!typed && t.mode === 'shell') { typed = true; t.userTypes('git com') } } }
        }
      })
      expect(r.t.exits).toBe(1)
      expect(r.t.userWrite).toEqual({ at: expect.any(Number), enter: false })
      expect(r.outcome).toEqual({ kind: 'refused', why: LINE_HELD_WHY })
      expect(r.t.line).toBe('git com')
      expect(r.t.ran).toEqual([])
      expect(r.t.writes).toEqual(['/exit', '\r'])
    }
  })

  // 1.63.4: a focus report (clicking the account menu sends one on Windows) is no key on the shell's line; a write with anything
  // else in it is.
  describe.each([['powershell'], ['posix']] as const)('focus reports at a shell the agent left (%s)', (family) => {
    const left = (keys: string[]) => run(claude({ family, start: 'gone-quiet' }), {}, { assumeExited: true }, (t) => { for (const k of keys) t.userTypes(k) })

    // Not a pin: before the port the switch typed a line clear (Esc in PowerShell, ^E^U in posix) ahead of the sacrificial Enter,
    // so the first write is no Enter there (48604267 takes the clear out). The outcome half held before the port too, where no
    // switch read the last write; it guards the port's lineHeld against reading a focus report as a key on the line (1ec60836).
    it('switches after focus reports alone: out and in, in one write or two', async () => {
      for (const keys of [['\x1b[O\x1b[I'], ['\x1b[O', '\x1b[I']]) {
        const r = await left(keys)
        expect(r.outcome).toMatchObject({ kind: 'fresh', why: 'no-session' })
        expect(r.t.writes[0]).toBe('\r')
      }
    })

    it.each([
      ['a focus report, then a character', ['\x1b[Ox']],
      ['a character, then a focus report', ['x\x1b[I']],
      ['an ESC [ and its letter in two writes', ['\x1b[', 'O']],
    ])('types nothing after %s: the line may hold it', async (_name, keys) => {
      const r = await left(keys)
      expect(r.outcome).toEqual({ kind: 'refused', why: LINE_HELD_WHY })
      expect(r.t.writes).toEqual([])
    })
  })
})

describe('R2: nothing goes to an agent that is gone', () => {
  it('reads the hint already on screen and types only the line', async () => {
    const r = await run(claude({ start: 'gone-hint' }))
    expect(r.outcome).toEqual({ kind: 'switched', resumed: true, sessionId: ID })
    expect(r.t.writes[0]).toBe('\r')
    expect(keys(r.t)).not.toContain('/exit')
    cleanRun(r)
  })

  it('reads a prompt report since the agent started as gone, and resumes the session Termpolis started', async () => {
    const r = await run(claude({ start: 'gone-quiet' }), { sessionId: ID2, hasTranscript: (id) => id === ID2 })
    expect(r.outcome).toEqual({ kind: 'switched', resumed: true, sessionId: ID2 })
    expect(keys(r.t)).not.toContain('/exit')
    expect(r.t.ran[1]).toContain(`--resume ${ID2}`)
  })

  it('reads the shell in the PTY\'s foreground as gone on macOS and Linux, where no hint or report shows it', async () => {
    const r = await run(claude({ start: 'gone-quiet', reports: true, foreground: true }), { sessionId: ID2, hasTranscript: (id) => id === ID2 })
    expect(r.outcome).toEqual({ kind: 'switched', resumed: true, sessionId: ID2 })
    expect(keys(r.t)).not.toContain('/exit')
    expect(r.t.closed).toBe(false)
  })

  it('starts a new session, with an id of its own, when the session Termpolis started has no transcript', async () => {
    const r = await run(claude({ start: 'gone-quiet' }), { sessionId: ID2, hasTranscript: () => false })
    expect(r.outcome).toEqual({ kind: 'fresh', why: 'no-session' })
    expect(r.t.ran[1]).toBe(`export CLAUDE_CONFIG_DIR='C:\\Users\\me\\.claude-b' && claude --model opus --session-id ${NEW_ID}`)
    expect(r.recorded[0].sessionId).toBe(NEW_ID)
  })

  it('asks the user when it can\'t tell, typing nothing; their word starts it at the line', async () => {
    const quiet = await run(claude({ start: 'blank' }))
    expect(quiet.outcome).toEqual({ kind: 'unknown-exit' })
    expect(quiet.t.writes).toEqual([])
    // Their word: the hint on screen still names the session.
    const said = await run(claude({ start: 'gone-hint' }), { start: undefined }, { assumeExited: true })
    // No record of how it was started: the conversation is resumed, and the outcome says its flags were not carried.
    expect(said.outcome).toEqual({ kind: 'switched', resumed: true, sessionId: ID, unseenStart: true })
    expect(keys(said.t)).not.toContain('/exit')
  })

  it('reads a terminal with no output, or none since a start main doesn\'t know, as unknown', async () => {
    const t = new FakeTerminal(claude({ start: 'blank' }))
    t.out = ''
    const outcome = await runAccountSwitch({ terminalId: 't1', targetId: 'acc_b', shellType: 'bash' }, {
      io: t.io(), target: B, agent: 'claude', newSessionId: () => NEW_ID, record: () => undefined,
    })
    expect(outcome).toEqual({ kind: 'unknown-exit' })
  })
})

describe('step 2: what holds the box', () => {
  it('closes Claude Code\'s rate-limit menu with Esc first', async () => {
    const r = await run(claude({ start: 'menu' }))
    expect(r.t.writes.slice(0, 3)).toEqual(['\u001b', '/exit', '\r'])
    expect(r.outcome.kind).toBe('switched')
  })

  it('closes a Codex popup with Esc first', async () => {
    const r = await run(codex({ start: 'menu' }))
    expect(r.t.writes.slice(0, 3)).toEqual(['\u001b', '/quit', '\r'])
    expect(r.outcome.kind).toBe('switched')
  })

  it('stops Claude Code\'s wait for its limit with Esc, without asking', async () => {
    const r = await run(claude({ start: 'waiting' }))
    expect(r.t.writes.slice(0, 2)).toEqual(['\u001b', '/exit'])
    expect(r.outcome.kind).toBe('switched')
  })

  it('asks before stopping a turn at work, and stops it only with the user\'s leave', async () => {
    const asked = await run(claude({ start: 'busy', escStops: true }))
    expect(asked.outcome).toEqual({ kind: 'busy' })
    expect(asked.t.writes).toEqual([])
    const stopped = await run(claude({ start: 'busy', escStops: true }), {}, { stopBusy: true })
    expect(stopped.t.writes.slice(0, 2)).toEqual(['\u001b', '/exit'])
    expect(stopped.outcome.kind).toBe('switched')
    const stuck = await run(claude({ start: 'busy', escStops: false }), {}, { stopBusy: true })
    expect(stuck.outcome).toEqual({ kind: 'busy' })
    expect(stuck.t.writes).toEqual(['\u001b'])
  })

  it('presses nothing on a question only the user answers', async () => {
    const r = await run(claude({ start: 'question' }))
    expect(r.outcome).toEqual({ kind: 'refused', why: 'Claude Code is asking something on its screen: answer it there, then switch again' })
    expect(r.t.writes).toEqual([])
  })

  it('gives up, typing nothing more, when a menu doesn\'t close', async () => {
    const r = await run(claude({ start: 'menu', escCloses: false }))
    // The Esc went out, so the terminal is not "as you left it" (HOLD-C R5 H5-6): exit-unconfirmed.
    expect(r.outcome).toEqual({ kind: 'exit-unconfirmed', osSees: true })
    expect(r.t.writes).toEqual(['\u001b'])
  })
})

// SAFETY-R2-4: where the operating system itself showed a program running in the terminal earlier in this switch, a card that says
// the agent could not be moved says that too, whichever step stopped it.
describe('what the OS showed, carried to the outcome that stopped the switch (SAFETY-R2-4)', () => {
  it('says it for a menu that does not close, and for a box that never shows the exit command', async () => {
    const menu = await run(claude({ start: 'menu', escCloses: false, os: 'tells', teardownMs: 90_000 }))
    expect(menu.outcome).toEqual({ kind: 'exit-unconfirmed', osSees: true })
    const noEcho = await run(claude({ exit: 'no-echo', os: 'tells', teardownMs: 90_000 }))
    expect(noEcho.outcome).toEqual({ kind: 'exit-unconfirmed', osSees: true, left: '/exit' })
  })

  it('says nothing of it where the OS was not asked, or could not tell', async () => {
    // With no word from the OS nothing is typed at all, not the Esc nor /exit (HOLD-C R3, H3-1).
    expect((await run(claude({ start: 'menu', escCloses: false, os: 'none' }))).outcome).toEqual({ kind: 'unknown-exit' })
    expect((await run(claude({ exit: 'no-echo', os: 'blind' }))).outcome).toEqual({ kind: 'unknown-exit' })
  })
})

describe('steps 3-4 (R3): the exit, shown', () => {
  it('stops when the agent ignores its exit command: nothing more is typed', async () => {
    const r = await run(claude({ exit: 'ignore' }))
    expect(r.outcome).toEqual({ kind: 'exit-unconfirmed', osSees: true })
    expect(r.t.writes).toEqual(['/exit', '\r'])
    expect(r.t.clock).toBeGreaterThanOrEqual(EXIT_CONFIRM_MS)
  })

  it('sends no clear to a box that never shows its exit command, and says the command may be left there (HOLD-C R8 H8-6)', async () => {
    // The box is not seen to hold exactly what was typed: the clear could take what it does hold, so it never goes out.
    const r = await run(claude({ exit: 'no-echo' }))
    expect(r.outcome).toEqual({ kind: 'exit-unconfirmed', osSees: true, left: '/exit' })
    expect(r.t.writes).toEqual(['/exit'])
    expect(r.t.clock).toBeGreaterThanOrEqual(ECHO_MS)
  })

  it('counts an exit with no hint by its prompt report, and resumes the session Termpolis started', async () => {
    const r = await run(claude({ exit: 'no-hint' }), { sessionId: ID2, hasTranscript: () => true })
    expect(r.outcome).toEqual({ kind: 'switched', resumed: true, sessionId: ID2 })
  })

  it('counts the shell back in the PTY\'s foreground as the exit on macOS and Linux, where nothing else shows it', async () => {
    // A session with no turns prints no hint, and zsh, fish and an rc file's PROMPT_COMMAND leave
    // no prompt report: before this read, all the switch could do was ask the user.
    const r = await run(claude({ exit: 'no-hint', reports: true, foreground: true }))
    expect(r.outcome).toEqual({ kind: 'fresh', why: 'no-session' })
    expect(r.t.ran).toEqual(['', `export CLAUDE_CONFIG_DIR='C:\\Users\\me\\.claude-b' && claude --model opus --session-id ${NEW_ID}`])
    expect(r.t.sentPrompts).toEqual([])
    // With no word from the OS, nothing is typed at all, /exit included (HOLD-C R3, H3-1).
    const blind = await run(claude({ exit: 'no-hint', reports: false, os: 'none' }))
    expect(blind.outcome).toEqual({ kind: 'unknown-exit' })
    expect(blind.t.writes).toEqual([])
  })

  it('waits for the hint that lands after the shell is back, and resumes the session it names', async () => {
    const r = await run(claude({ reports: true, foreground: true, exitOutputLateMs: 600 }))
    expect(r.outcome).toEqual({ kind: 'switched', resumed: true, sessionId: ID })
    expect(r.t.ran).toEqual(['', `export CLAUDE_CONFIG_DIR='C:\\Users\\me\\.claude-b' && claude --model opus --resume ${ID}`])
  })

  // OF-46: Git Bash reports its directory, then builds its prompt and prints the verified mark; on a loaded machine that took longer than
  // the gate gives a key for the mark, which refused the first Enter ('accepted-after-prompt'), and the switch stopped, nothing typed.
  // The switch waits for the mark itself, as the event it is.
  it.each([1500, 4000, 11_000])('waits for the shell\'s verified prompt mark that comes %i ms after its directory report, then types', async (promptMarkLateMs) => {
    const r = await run(claude({ reports: true, os: 'tells', promptMarkLateMs }))
    expect(r.outcome).toEqual({ kind: 'switched', resumed: true, sessionId: ID })
    expect(r.t.ran).toEqual(['', `export CLAUDE_CONFIG_DIR='C:\\Users\\me\\.claude-b' && claude --model opus --resume ${ID}`])
  })

  it('still refuses, typing nothing, where the shell\'s verified mark never comes', async () => {
    const r = await run(claude({ reports: true, os: 'tells', promptMarkLateMs: 600_000 }))
    expect(r.outcome).toMatchObject({ kind: 'exit-unconfirmed', refusal: 'mark-stale' })
    expect(r.t.writes).toEqual(['/exit', '\r'])
  })

  it('never reads a shell in the foreground while the agent is still up as its exit', async () => {
    const r = await run(claude({ exit: 'ignore', reports: true, foreground: true }))
    expect(r.outcome).toEqual({ kind: 'exit-unconfirmed', osSees: true })
    expect(r.t.writes).toEqual(['/exit', '\r'])
  })

  it('reads a hint quoted above a live box as no exit, before and after the exit command', async () => {
    // An answer that quotes the hint, the agent's box still under it: the agent is live, and gets
    // its exit command; it ignores it, and the quote still on screen proves nothing.
    const r = await run(claude({ exit: 'ignore', quoteHint: true }))
    expect(r.outcome).toEqual({ kind: 'exit-unconfirmed', osSees: true })
    expect(r.t.writes).toEqual(['/exit', '\r'])
  })
})

describe('step 8 (R3, R7, R1): the line, typed, looked at, then entered', () => {
  // HOLD-C R3, H3-3: the user's word that it exited is vetoed by a program the OS sees, and by a live box at the foot where the OS
  // cannot tell: nothing is typed into it.
  it('types nothing into a live agent\'s box at the user\'s word, on the OS\'s word or the box at the foot', async () => {
    const r = await run(claude(), { start: undefined }, { assumeExited: true })
    expect(r.outcome).toEqual({ kind: 'exit-unconfirmed', osSees: true })
    expect(r.t.writes).toEqual([])
    expect(r.recorded).toEqual([])
    const blind = await run(claude({ os: 'none' }), { start: undefined }, { assumeExited: true })
    expect(blind.outcome).toEqual({ kind: 'exit-unconfirmed' })
    expect(blind.t.writes).toEqual([])
    expect(blind.recorded).toEqual([])
  })

  // H3-3: the agent's last frame stays drawn after it exits (Windows draws nothing over it until the shell's prompt), so the OS's
  // "only the shell is left" outweighs a box at the foot, and the user's word goes on: once the agent was seen running (H4-5, F4), and
  // with the shell's verified mark the latest thing there (HOLD-C R5 H5-1W/U; ConPTY passes the mark on before it paints the prompt).
  // The prompt's report comes with it, as the shell prints both (shellIntegration.ts): it is the shell's word, after the launch's
  // Enter, that its line is empty (lineHeld, 1.63.4).
  it('goes on at the user\'s word where the OS says only the shell is left, though the agent\'s last frame is still at the foot', async () => {
    const back = (t: FakeTerminal): void => { t.mode = 'shell'; t.goneAt = 0; t.out += '\x1b]7;file://host/c/repo\x07' + HOOKED_MARK }
    const r = await run(claude(), {}, { assumeExited: true }, back)
    expect(r.t.osAsked).toBeGreaterThan(0)
    expect(r.outcome.kind).not.toBe('exit-unconfirmed')
    expect(r.t.writes.length).toBeGreaterThan(0)
    // The OS's word with no mark of the shell's latest: nothing is typed (R5).
    const unmarked = await run(claude(), {}, { assumeExited: true }, (t) => { t.mode = 'shell'; t.goneAt = 0 })
    expect(unmarked.t.writes).toEqual([])
    // Never seen running (no start recorded, the OS never saw it): F4 feared "only the shell" was the moment before it starts. The
    // mark answers that since R5: an agent starting is a line entered after it, and nothing has come after this one, so it goes on.
    const unseen = await run(claude(), { start: undefined }, { assumeExited: true }, back)
    expect(unseen.outcome.kind).toBe('fresh')
    expect(unseen.t.writes.length).toBeGreaterThan(0)
    // Without the mark, the same never-seen agent gets nothing typed.
    const unseenUnmarked = await run(claude(), { start: undefined }, { assumeExited: true }, (t) => { t.mode = 'shell'; t.goneAt = 0 })
    expect(unseenUnmarked.t.writes).toEqual([])
  })

  // SW2-7, MODELS-R2-1: "It has exited, switch now" replaces the exit check, not the screen. An agent's box still drawn, with
  // nothing to show the shell is back (no hint, no prompt since the start, no foreground word), is an agent that may well be
  // live with a draft in it, and a sacrificial Enter SUBMITS that draft where Esc does not clear it (PowerShell, cmd). So no
  // sacrificial key is sent there: the first part of the line is typed and looked at, and if it lands in the box it is taken
  // back out (the draft goes with it: nothing is submitted).
  describe.each([['powershell'], ['cmd'], ['posix']] as const)('at the user\'s word with an agent\'s box still on screen (%s)', (family) => {
    const DRAFT = 'refactor the whole module'
    const draft = (t: FakeTerminal): void => { t.box = DRAFT }

    it('submits no draft: nothing is typed into a box that may be live (HOLD-C R3, H3-3)', async () => {
      const r = await run(claude({ family, os: 'none' }), { start: undefined }, { assumeExited: true }, draft)
      expect(r.outcome).toEqual({ kind: 'exit-unconfirmed' })
      expect(r.t.sentPrompts).toEqual([])
      expect(r.t.writes).toEqual([])
      expect(r.t.box).toBe(DRAFT)
      expect(r.recorded).toEqual([])
    })

    // A hint at the foot alone is no word from the shell (HOLD-C): the line goes on there as at a box, its first part looked at.
    it('still sends it where the shell\'s own prompt since the start shows it is back, and not on a hint at the foot alone', async () => {
      // cmd gets no key at all (HOLD-C R7 H7-3): its marks authorize nothing.
      if (family === 'cmd') {
        const none = await run(claude({ family, start: 'gone-hint' }), { start: undefined }, { assumeExited: true })
        expect(none.outcome).toMatchObject({ refusal: 'cmd-unsupported' })
        expect(none.t.writes).toEqual([])
        return
      }
      const hint = await run(claude({ family, start: 'gone-hint' }), { start: undefined }, { assumeExited: true })
      expect(hint.outcome).toMatchObject({ kind: 'switched', resumed: true })
      expect(hint.t.writes[0]).toHaveLength(ECHO_PROBE_CHARS)
      // The first part showed at the shell: Backspaces take it back out, and no line clear is ever typed (1.63.4).
      expect(hint.t.writes[1]).toBe('\x7f'.repeat(ECHO_PROBE_CHARS))
      expect(hint.t.writes.indexOf('\r')).toBeGreaterThan(1)
      expect(hint.t.writes).not.toContain(LINE_CLEAR[family])
      // No hint on this screen, so the conversation starts new: what matters here is that the line was entered.
      const prompt = await run(claude({ family, start: 'gone-quiet' }), {}, { assumeExited: true })
      expect(prompt.outcome).toMatchObject({ kind: 'fresh', why: 'no-session' })
      expect(prompt.t.writes[0]).toBe('\r')
      expect(prompt.t.writes).not.toContain(LINE_CLEAR[family])
    })
  })

  it('sends it where the PTY\'s foreground says the shell is back, though a box is still drawn above', async () => {
    const r = await run(claude({ start: 'gone-hint', foreground: true }), { start: undefined }, { assumeExited: true })
    expect(r.t.writes[0]).toBe('\r')
    expect(r.outcome).toMatchObject({ kind: 'switched' })
  })

  // SW2-8 and 1.63.4: a line clear is never typed. Ctrl+U kills only what is LEFT of readline's cursor (text right of it stayed and
  // the sacrificial Enter ran it, SW2-8), and PowerShell's Esc puts a Vi-mode line in command mode, where the line typed next is read
  // as commands. The switch types only on a line proven empty, so it needs no clear: bash's End and Ctrl+U and PowerShell's Esc never
  // go out, on a switch that types its whole line and enters it.
  it.each(['posix', 'powershell'] as const)('never types a line clear at the shell, not before the Enter nor after it (%s, 1.63.4)', async (family) => {
    expect(LINE_CLEAR.posix).toBe('\u0005\u0015')
    expect(LINE_CLEAR.powershell).toBe('\u001b')
    expect(LINE_CLEAR.cmd).toBe('\u001b')
    const r = await run(claude({ family }))
    expect(r.outcome.kind).toBe('switched')
    expect(r.t.writes).not.toContain(LINE_CLEAR[family])
    expect(r.t.writes.some((w) => w.includes(LINE_CLEAR[family]))).toBe(false)
  })

  // HOLD-C R6 H6-3: a shell key goes only where the screen shows the shell's line ending with what the switch typed there, so the
  // Backspaces that would take back a first part the shell never drew are refused too, and the switch types nothing more.
  it('enters nothing when the line never shows, and types nothing more where the screen does not show what it typed', async () => {
    const r = await run(claude({ start: 'gone-hint', shellDead: true }))
    // The card says why, and what is left typed (HOLD-C R7 H7-6).
    expect(r.outcome).toEqual({ kind: 'exit-unconfirmed', refusal: 'screen-mismatch', left: 'export CLAUDE_CO' })
    expect(r.t.writes.slice(-1)).toEqual([`export CLAUDE_CONFIG_DIR='C:\\Users\\me\\.claude-b' && claude --model opus --resume ${ID}`.slice(0, ECHO_PROBE_CHARS)])
    expect(r.t.writes.join('')).not.toContain('\x7f')
    expect(r.logs).toEqual(['[switch gate] t1: shell key refused: screen-mismatch'])
    expect(r.recorded).toEqual([])
  })

  // Measured with a real Git Bash on a ConPTY: it reads typed text one character at a time, 39 ms
  // each when the laptop is idle and over 100 ms when it is busy, and draws the line only once it has
  // read all of it. The 100-character account line below shows after 4 s idle and 10 s busy, and a
  // real profile path makes it more. The wait for it to show was a flat 2 s, so the switch typed the
  // line, took it back out and said it never started.
  const LINE = `export CLAUDE_CONFIG_DIR='C:\\Users\\me\\.claude-b' && claude --model opus --resume ${ID}`

  it('types a long line in two parts, the first few characters, then the rest once those showed', async () => {
    const r = await run(claude({ shellCharMs: 5 }))
    expect(r.outcome).toMatchObject({ kind: 'switched', resumed: true, sessionId: ID })
    const at = r.t.writes.indexOf(LINE.slice(0, ECHO_PROBE_CHARS))
    expect(r.t.writes[at + 1]).toBe(LINE.slice(ECHO_PROBE_CHARS))
    expect(r.t.ran.filter(Boolean)).toEqual([LINE])
  })

  it.each([39, 100, 250])('gives a shell that reads %i ms a character the time it needs, and enters the whole line', async (ms) => {
    const r = await run(claude({ shellCharMs: ms }))
    expect(r.outcome).toMatchObject({ kind: 'switched', resumed: true, sessionId: ID })
    expect(r.t.ran.filter(Boolean)).toEqual([LINE])
  })

  it('does not type the line into an agent\'s box the user said had exited (HOLD-C R3, H3-3)', async () => {
    // The user said it exited, but the agent is up and its box at the foot: not even the first part goes in.
    const r = await run(claude({ os: 'none' }), { start: undefined }, { assumeExited: true })
    expect(r.outcome).toEqual({ kind: 'exit-unconfirmed' })
    expect(r.t.writes).toEqual([])
    expect(r.t.sentPrompts).toEqual([])
  })

  it('gives up on a shell that echoes nothing of the first part after one wait, and types no more', async () => {
    const r = await run(claude({ shellCharMs: 5000 }))
    // The take-back is a shell key, and the screen does not show the first part it would take back (H6-3): refused, after the gate's
    // wait for the prompt.
    expect(r.outcome).toMatchObject({ kind: 'exit-unconfirmed' })
    expect(r.logs).toEqual(['[switch gate] t1: shell key refused: screen-mismatch'])
    expect(r.t.writes).not.toContain(LINE.slice(ECHO_PROBE_CHARS))
    const typedAt = r.t.writeClocks[r.t.writes.indexOf(LINE.slice(0, ECHO_PROBE_CHARS))]
    const wait = r.t.clock - typedAt
    expect(wait).toBeGreaterThanOrEqual(ECHO_MS + ECHO_PROBE_CHARS * ECHO_SLOW_CHAR_MS + MARK_WAIT_MS)
    expect(wait).toBeLessThanOrEqual(ECHO_MS + ECHO_PROBE_CHARS * ECHO_SLOW_CHAR_MS + MARK_WAIT_MS + 2 * POLL_MS)
    expect(r.t.ran.filter(Boolean)).toEqual([])
  })

  it('gives up on a shell that read the first part and stopped, after a wait that follows how long that took', async () => {
    const r = await run(claude({ shellCharMs: 40, shellStallsAfter: ECHO_PROBE_CHARS }))
    // The rest was typed and never shown, so the screen does not end with what was typed: the take-back, a Backspace for each
    // character typed, is a shell key and is refused (H6-3), and nothing ran. No line clear is ever typed (1.63.4).
    expect(r.outcome).toMatchObject({ kind: 'exit-unconfirmed' })
    expect(r.logs).toEqual(['[switch gate] t1: shell key refused: screen-mismatch'])
    expect(r.t.writes.slice(-1)).toEqual([LINE.slice(ECHO_PROBE_CHARS)])
    expect(r.t.writes).not.toContain(LINE_CLEAR.posix)
    expect(r.t.ran.filter(Boolean)).toEqual([])
    const typedAt = r.t.writeClocks[r.t.writes.indexOf(LINE.slice(ECHO_PROBE_CHARS))]
    // ECHO_MS, and for each of the rest twice the time the first part took a character (as the
    // 250 ms polling saw it: 40 ms a character, and up to one poll more for all of them).
    const rest = LINE.length - ECHO_PROBE_CHARS
    const perChar = Math.ceil((ECHO_PROBE_CHARS * 40 + POLL_MS) / ECHO_PROBE_CHARS)
    const wait = r.t.clock - typedAt
    expect(wait).toBeGreaterThanOrEqual(ECHO_MS + rest * 2 * 40 + MARK_WAIT_MS)
    expect(wait).toBeLessThanOrEqual(ECHO_MS + rest * 2 * perChar + MARK_WAIT_MS + 2 * POLL_MS)
  })

  it('refuses when a shell of another family reported since: one started inside this one', async () => {
    const r = await run(claude({ nestedReport: 'powershell' }))
    expect(r.outcome).toEqual({ kind: 'didnt-start', line: expect.stringContaining('claude'), otherShell: true })
    // The nested shell's prompt is the latest thing there, with no mark of this shell's after it: after the agent's /exit, not a key
    // goes in (HOLD-C R5).
    expect(r.t.ran).toEqual([])
    expect(r.t.writes).toEqual(['/exit', '\r'])
  })

  it("is not refused by a prompt that writes the other family's report beside its own (oh-my-posh in Git Bash, OSC 7 from PowerShell)", async () => {
    for (const [script, over] of [
      [claude({ alsoReports: 'powershell' }), {}],
      [claude({ family: 'powershell', alsoReports: 'posix' }), { shellType: 'powershell' }],
    ] as const) {
      const r = await run(script, {}, over)
      expect(r.outcome.kind, JSON.stringify(over)).toBe('switched')
    }
  })

  it('refuses, before touching the agent, a line it can\'t build for this shell', async () => {
    const odd = await run(claude(), {}, { shellType: 'fish' })
    expect(odd.outcome).toEqual({ kind: 'refused', why: 'Termpolis can\'t type an account line into this terminal\'s shell' })
    const pct = await run(claude({ family: 'cmd' }), { target: { ...B, profile: 'C:\\100%' } })
    expect(pct.outcome).toEqual({ kind: 'refused', why: 'cmd would expand a % or ! in the line' })
    expect(pct.t.writes).toEqual([])
  })
})

describe('step 10: what the relaunch did', () => {
  it('says when Claude Code can\'t find the conversation on the target', async () => {
    const r = await run(claude({ relaunch: ['not-found'] }))
    expect(r.outcome).toEqual({ kind: 'resume-not-found' })
    expect(r.recorded).toHaveLength(1)
  })

  it('never answers the target\'s sign-in screen, or a question only the user answers', async () => {
    // It names the conversation that was being relaunched, for a new terminal to pick up once signed in.
    expect((await run(claude({ relaunch: ['sign-in'] }))).outcome).toEqual({ kind: 'sign-in', sessionId: ID })
    expect((await run(claude({ relaunch: ['asks'] }))).outcome).toEqual({ kind: 'asks-user', what: 'Bypass Permissions mode' })
    expect((await run(codex({ relaunch: ['sign-in'] }))).outcome).toEqual({ kind: 'sign-in', sessionId: expect.any(String) })
  })

  // SW2-2: a switch made at a usage limit resumes exactly the old, large sessions that make Claude Code ask how to resume
  // them. The dialog is the user's to answer; without it among the questions the switch held the user's keys for the whole
  // 30 s watch and ended with "nothing showed", with the dialog on screen.
  it('stops at Claude Code\'s resume-size dialog and says it is the user\'s to answer, at once', async () => {
    const r = await run(claude({ relaunch: ['resume-size'] }))
    expect(r.outcome).toEqual({ kind: 'asks-user', what: 'Resume from summary' })
    expect(r.t.clock).toBeLessThan(5000)
    // Nothing was pressed on it: the line's own Enter is the last key, and an Enter on it would have chosen for the user.
    expect(r.t.writes.slice(-1)).toEqual(['\r'])
    expect(r.t.ran.filter(Boolean)).toHaveLength(1)
  })

  it('gives up after 30 s with nothing shown', async () => {
    const r = await run(claude({ relaunch: ['nothing'] }))
    expect(r.outcome).toEqual({ kind: 'no-outcome' })
    expect(r.t.clock).toBeLessThan(LOCK_MS)
  })

  it('starts a new session when the user asked for one', async () => {
    const r = await run(claude({ start: 'gone-hint' }), {}, { fresh: true })
    expect(r.outcome).toEqual({ kind: 'fresh', why: 'asked' })
    expect(r.t.ran[1]).toContain(`--session-id ${NEW_ID}`)
    expect(r.t.ran[1]).not.toContain('--resume')
  })
})

describe('Codex', () => {
  it('exits with /quit and resumes by its hint\'s id, global options first, its instruction on the line', async () => {
    const r = await run(codex(), {}, { instructions: 'Use the memory tools.' })
    expect(r.t.writes.slice(0, 2)).toEqual(['/quit', '\r'])
    expect(r.t.ran[1]).toBe(`& { $env:CODEX_HOME = 'C:\\Users\\me\\.codex-b'; codex -m gpt-5.6-sol -c "developer_instructions='Use the memory tools.'" resume ${ID} }`)
    expect(r.outcome).toEqual({ kind: 'switched', resumed: true, sessionId: ID })
    expect(r.recorded[0].sessionId).toBe(ID)
    cleanRun(r)
  })

  it('reads its hint on one row, and its session line alone as a session with nothing to resume', async () => {
    expect((await run(codex({ codexHint: 'one-row' }))).outcome).toEqual({ kind: 'switched', resumed: true, sessionId: ID })
    const none = await run(codex({ codexHint: 'session-only' }))
    expect(none.outcome).toEqual({ kind: 'fresh', why: 'no-session' })
    expect(none.t.ran[1]).toBe(`& { $env:CODEX_HOME = 'C:\\Users\\me\\.codex-b'; codex -m gpt-5.6-sol }`)
  })

  it('falls back to a new session in place when the target can\'t see this one (path (c), F6)', async () => {
    const r = await run(codex({ relaunch: ['not-found', 'box'] }))
    expect(r.outcome).toEqual({ kind: 'fresh', why: 'not-found' })
    expect(r.t.ran).toEqual(['', expect.stringContaining(`resume ${ID}`), '', `& { $env:CODEX_HOME = 'C:\\Users\\me\\.codex-b'; codex -m gpt-5.6-sol }`])
    expect(r.recorded.map((x) => x.sessionId)).toEqual([ID, null])
  })

  it('reports what the new session showed when it didn\'t come up either', async () => {
    // Its second try is a new session: no conversation to name.
    expect((await run(codex({ relaunch: ['not-found', 'sign-in'] }))).outcome).toEqual({ kind: 'sign-in' })
    const dead = await run(codex({ relaunch: ['not-found'] }), {}, {})
    expect(dead.outcome).toEqual({ kind: 'resume-not-found' })
  })

  // Quiet is no word that the shell is back (HOLD-C): where it reports no prompt, the OS's is.
  it('has the OS\'s word that the shell is back before the new session, where the shell reports no prompt', async () => {
    const r = await run(codex({ family: 'posix', reports: true, os: 'tells', relaunch: ['not-found', 'box'] }))
    expect(r.outcome).toEqual({ kind: 'fresh', why: 'not-found' })
  })

  it("types nothing more when the new session's line never showed (HOLD-C R6 H6-3: its take-back is refused)", async () => {
    const r = await run(codex({ relaunch: ['not-found', 'box'], deadAfterRelaunches: 1 }))
    expect(r.outcome).toEqual({ kind: 'exit-unconfirmed', osSees: true, relaunched: true, refusal: 'screen-mismatch', left: '& { $env:CODEX_H' })
    expect(r.logs).toEqual(['[switch gate] t1: shell key refused: screen-mismatch'])
    expect(r.t.writes.join('')).not.toContain('\x7f')
  })

  it('keeps a worker\'s approval and sandbox flags', async () => {
    const t = new FakeTerminal(codex({ start: 'gone-hint' }))
    const outcome = await runAccountSwitch({ terminalId: 't1', targetId: 'acc_cb', shellType: 'powershell' }, {
      io: t.io(), target: CODEX_B, agent: 'codex', start: { at: t.launchedAt, commands: ['codex -a never -s workspace-write --model gpt-5.6-sol'] },
      newSessionId: () => NEW_ID, record: () => undefined,
    })
    expect(outcome.kind).toBe('switched')
    expect(t.ran[1]).toContain(`codex -m gpt-5.6-sol -a never -s workspace-write resume ${ID}`)
  })
})


// What the REAL CLIs drew, run through the engine (SWITCH-R1): the scripted terminal's defaults were friendlier than
// the real thing, and the suite stayed green while the real Codex switch was refused and the real Claude not-found
// was missed. Each of these failed before its fix.
describe('Codex 0.164 as it really draws (SWITCH-R1 C1, C2)', () => {
  it('switches a settled composer, whose status line and hint row stand under its blank row (C1)', async () => {
    const r = await run(codex({ codexStatus: true }))
    // Its box is empty: the exit command goes in with no Ctrl+U before it (which a held box would have sent twenty of).
    expect(r.t.writes.slice(0, 2)).toEqual(['/quit', '\r'])
    expect(r.outcome).toEqual({ kind: 'switched', resumed: true, sessionId: ID })
    expect(keys(r.t)).not.toContain('\u0015'.repeat(20))
    cleanRun(r)
  })

  it('sends no key to a settled composer that holds text the switch did not type, cleared or not (C1, HOLD-C R8 H8-6)', async () => {
    const hold = async (script: TermScript): Promise<{ t: FakeTerminal; outcome: SwitchOutcome }> => {
      const t = new FakeTerminal(script)
      t.box = 'half a prompt'
      t.out += t.frame()
      const outcome = await runAccountSwitch({ terminalId: 't1', targetId: CODEX_B.id, shellType: 'powershell' }, {
        io: t.io(), target: CODEX_B, agent: 'codex', start: { at: t.launchedAt, commands: [t.launchLine()] }, newSessionId: () => NEW_ID, record: () => undefined,
      })
      return { t, outcome }
    }
    for (const clearFails of [false, true]) {
      const held = await hold(codex({ codexStatus: true, clearFails }))
      expect(held.outcome).toEqual({ kind: 'unknown-exit', osSees: true })
      expect(held.t.writes).toEqual([])
      expect(held.t.box).toBe('half a prompt')
    }
  })

  it('does not call a switch done on the composer it draws while still "Resuming session…" (C2)', async () => {
    // The real 0.164: the composer shows under the loading row about 2 s after the Enter, and 0.3 s later it
    // prints that the session isn't there and exits to the shell.
    const r = await run(codex({ codexStatus: true, relaunch: ['loading-then-not-found', 'box'] }))
    expect(r.outcome).toEqual({ kind: 'fresh', why: 'not-found' })
    expect(r.t.ran[3]).toBe(`& { $env:CODEX_HOME = 'C:\\Users\\me\\.codex-b'; codex -m gpt-5.6-sol }`)
    // The terminal is recorded on the target both times, and the second try names no conversation.
    expect(r.recorded.map((x) => x.sessionId)).toEqual([ID, null])
  })

  it('waits as long as the loading row shows, however long the lookup takes (C2)', async () => {
    const r = await run(codex({ relaunch: ['loading-then-not-found', 'box'], resumeErrorMs: 20_000 }))
    expect(r.outcome).toEqual({ kind: 'fresh', why: 'not-found' })
  })

  it('gives a composer with no loading row a moment to turn into the error before calling it up (C2)', async () => {
    const r = await run(codex({ relaunch: ['box-then-not-found', 'box'], resumeErrorMs: 1500 }))
    expect(r.outcome).toEqual({ kind: 'fresh', why: 'not-found' })
    // And a switch that does come up costs that moment and no more.
    const up = await run(codex())
    expect(up.outcome).toEqual({ kind: 'switched', resumed: true, sessionId: ID })
    expect(up.t.clock).toBeLessThan(10_000)
  })

  it('starts the moment again whenever the loading row comes back, before calling it up (C2)', async () => {
    // Up at once, the loading row back at 1 s and gone again at 3 s, the error at 4.5 s: the 0.5 s the composer
    // stood up front is not the moment the last stretch has to stand.
    const r = await run(codex({ relaunch: ['flicker-then-not-found', 'box'], resumeErrorMs: 4500 }))
    expect(r.outcome).toEqual({ kind: 'fresh', why: 'not-found' })
  })

  it('says it took no outcome when Codex stays on its loading screen (C2)', async () => {
    const r = await run(codex({ relaunch: ['loading-then-not-found'], resumeErrorMs: 10 * 60_000 }))
    expect(r.outcome).toEqual({ kind: 'no-outcome' })
  })

  it('reports its Windows sandbox set-up menu as a question only the user answers (C2)', async () => {
    const r = await run(codex({ relaunch: ['sandbox-menu'] }))
    expect(r.outcome).toEqual({ kind: 'asks-user', what: 'Set up default sandbox' })
  })
})

describe('Claude Code 2.1.316 as it really draws (SWITCH-R1 N1, H)', () => {
  it('reads "No conversation found" drawn with a cursor-forward for each space (N1)', async () => {
    const r = await run(claude({ relaunch: ['not-found'], cursorForward: true }))
    expect(r.outcome).toEqual({ kind: 'resume-not-found' })
  })

  it('reads it from the bytes when a narrow pane wraps the line across rows (N1)', async () => {
    const r = await run(claude({ relaunch: ['not-found'], cursorForward: true, cols: 30 }))
    expect(r.outcome).toEqual({ kind: 'resume-not-found' })
  })

  it('reads it from the screen when each word is placed at its column (N1)', async () => {
    const r = await run(claude({ relaunch: ['not-found'], cursorForward: 'absolute' }))
    expect(r.outcome).toEqual({ kind: 'resume-not-found' })
  })

  it('is not taken in by a resumed conversation whose history holds the CLI\'s own error words (H)', async () => {
    for (const history of [
      ['● Invalid API key · Please run /login'],
      ['  Select login method:', '  ❯ 1. Claude account with subscription'],
      ['  New MCP servers found in .mcp.json'],
      ['  Do you trust the files in this folder?'],
    ]) {
      const r = await run(claude({ history }))
      expect(r.outcome, history.join(' / ')).toEqual({ kind: 'switched', resumed: true, sessionId: ID })
    }
  })

  // SW2-4: Claude Code prints "No conversation found with session ID" and EXITS, so no box is ever drawn under it. A healthy
  // resume whose HISTORY quotes the line (a conversation about this feature) has its box under it: it is history, and the
  // user is not offered "Start a new session" for a conversation that resumed.
  it('is not taken in by a resumed conversation whose history quotes Claude Code\'s own "no such session" line (SW2-4)', async () => {
    for (const history of [
      ['● Claude prints: No conversation found with session ID: 3f2a9c1e-5b7d-4e8f-a012-3456789abcde'],
      ['❯ what happens when the target cannot see the session?', '● It says "No conversation found with session ID" and exits.'],
    ]) {
      const r = await run(claude({ history }))
      expect(r.outcome, history.join(' / ')).toEqual({ kind: 'switched', resumed: true, sessionId: ID })
    }
    // The real thing is still read: no box under it, the shell back.
    expect((await run(claude({ relaunch: ['not-found'] }))).outcome).toEqual({ kind: 'resume-not-found' })
  })

  it('still reads a sign-in expired in the target: its footer under the box, or its sign-in screen (H)', async () => {
    const footer = await run(claude({ footer: '  ? for shortcuts      Not logged in · Run /login' }))
    expect(footer.outcome).toEqual({ kind: 'sign-in', sessionId: ID })
    const screen = await run(claude({ relaunch: ['sign-in'] }))
    expect(screen.outcome).toEqual({ kind: 'sign-in', sessionId: ID })
    const dialog = await run(claude({ relaunch: ['asks'] }))
    expect(dialog.outcome.kind).toBe('asks-user')
  })

  it('reads a Codex sign-in menu whose options draw a › row as a sign-in, not a box (H)', async () => {
    const r = await run(codex({ relaunch: ['sign-in'] }))
    expect(r.outcome).toEqual({ kind: 'sign-in', sessionId: ID })
  })
})
describe('ownScreen: where a sign-in screen\'s or a question\'s words are judged (SWITCH-R1 H)', () => {
  const RULE = '─'.repeat(40)

  it('is the whole screen when no box is drawn', () => {
    const rows = ['  Select login method:', '', '  ❯ 1. Claude account with subscription']
    expect(ownScreen(rows, 'claude')).toBe(rows.join('\n'))
    expect(ownScreen([], 'codex')).toBe('')
  })

  it('is Claude Code\'s box row and what is under it, never the history above', () => {
    const rows = ['● Invalid API key · Please run /login', '', RULE, '❯ ', RULE, '  ? for shortcuts      Not logged in · Run /login']
    expect(ownScreen(rows, 'claude')).toBe(['❯ ', RULE, '  ? for shortcuts      Not logged in · Run /login'].join('\n'))
    expect(ownScreen(rows, 'agy')).toBe(['❯ ', RULE, '  ? for shortcuts      Not logged in · Run /login'].join('\n'))
  })

  it('takes three rows over Codex\'s › row, which hold a menu\'s title, and stops at the top of the screen', () => {
    const rows = ['old history', 'more history', '  Sign in with ChatGPT to use Codex', '', '› Ask Codex to do anything', '', '  gpt-5.6-sol medium · ~/repo']
    expect(ownScreen(rows, 'codex')).toBe(rows.slice(1).join('\n'))
    expect(ownScreen(['› Ask Codex to do anything', ''], 'codex')).toBe(['› Ask Codex to do anything', ''].join('\n'))
  })
})

describe('plain, and typing at a terminal main holds nothing for', () => {
  it('turns a cursor-forward into the spaces it moves over, one by default', () => {
    expect(plain('a\u001b[1Cb\u001b[3Cc\u001b[Cd')).toBe('a b   c d')
    // A huge move is capped: it can't build a megabyte of spaces.
    expect(plain('a\u001b[999999Cb')).toBe('a        b')
  })

  it('enters nothing at a terminal with no output held', async () => {
    // Nothing has written to the terminal (lastWrite null), so its line is not held, and with no output held nothing is entered.
    const t = new FakeTerminal(claude({ start: 'gone-hint', lastWrite: 'never' }))
    const io = { ...t.io(), output: () => null }
    const typed = await typeAt(io, 't1', 'posix', 'claude --resume x', 0, io.now() + 3000)
    expect(typed.outcome).toBe('didnt-start')
  })

  // 1.63.4 design rule (lineHeld): a line not proven empty is held, and nothing at all is typed over it. The launch line's Enter is
  // the last write and no prompt shows after it here (no output held), so the line is not proven empty: held, with no key sent.
  it('types no key at a terminal with no output held after the launch line\'s Enter: its line is not proven empty', async () => {
    const t = new FakeTerminal(claude({ start: 'gone-hint' }))
    const io = { ...t.io(), output: () => null }
    const typed = await typeAt(io, 't1', 'posix', 'claude --resume x', 0, io.now() + 3000)
    expect(typed.outcome).toBe('held')
    expect(t.writes).toEqual([])
    expect(t.ran).toEqual([])
  })
})

describe('B1 and MODELS-R1-3: the agent is gone on screen while a program still runs in the terminal', () => {
  it.each([45_000, 90_000])('types nothing into it, and does not guess it has gone (teardown %i ms)', async (teardownMs) => {
    // The agent was quit by hand a moment ago; the OS says a program has held the terminal ever since.
    const r = await run(claude({ start: 'gone-hint', reports: true, os: 'tells', teardownMs }))
    expect(r.outcome).toEqual({ kind: 'unknown-exit', osSees: true })
    expect(r.t.writes).toEqual([])
    expect(r.t.ran).toEqual([])
    expect(r.t.clock).toBeGreaterThanOrEqual(EXIT_CEILING_MS)
  })

  it('goes on once that program is gone within the wait (a slow teardown)', async () => {
    const r = await run(claude({ start: 'gone-hint', os: 'tells', teardownMs: 6000 }))
    expect(r.outcome).toEqual({ kind: 'switched', resumed: true, sessionId: ID })
  })

  it('waits through a moment the OS cannot answer, and types nothing before the process is gone (MODELS-R1-5)', async () => {
    const r = await run(claude({ start: 'gone-hint', reports: true, os: 'flaky', teardownMs: 6000, relaunch: ['box'] }))
    expect(r.t.writeClocks.length).toBeGreaterThan(0)
    expect(Math.min(...r.t.writeClocks), 'the first key was typed while a program still ran in the terminal').toBeGreaterThanOrEqual(6000)
    expect(r.outcome.kind).toBe('switched')
  })

  it('gives the shell a moment to draw its prompt once the process is gone, before it types (MODELS-R1-5)', async () => {
    // The shell reads keys only 550 ms after the process is gone: a line typed at once would be lost.
    const r = await run(claude({ start: 'gone-hint', reports: true, os: 'tells', teardownMs: 6000, shellLateMs: PROMPT_SETTLE_MS - 50, relaunch: ['box'] }))
    expect(r.outcome.kind).toBe('switched')
    expect(Math.min(...r.t.writeClocks)).toBeGreaterThanOrEqual(6000 + PROMPT_SETTLE_MS - 50)
  })

  // HOLD-C R3, H3-3: the user's word is checked against the OS, which still sees a program: nothing is typed.
  it('asks the OS at the user\'s word that it has exited, and types nothing while a program still runs', async () => {
    const r = await run(claude({ start: 'gone-hint', reports: true, os: 'tells', teardownMs: 90_000 }), {}, { assumeExited: true })
    expect(r.t.osAsked).toBeGreaterThan(0)
    expect(r.outcome).toEqual({ kind: 'exit-unconfirmed', osSees: true })
    expect(r.t.writes).toEqual([])
  })
})

describe('the lock outlasts the longest chain of waits a switch makes (MODELS-R1-5)', () => {
  it('is longer than the screen\'s exit window, the OS\'s ceiling, the prompt\'s settle and the relaunch\'s watch together', () => {
    expect(LOCK_MS).toBeGreaterThan(EXIT_CONFIRM_MS + EXIT_CEILING_MS + PROMPT_SETTLE_MS + OUTCOME_MS)
  })

  it('is not shorter than the model picker\'s hold', () => {
    expect(LOCK_MS).toBeGreaterThanOrEqual(MODEL_HOLD_MS)
  })
})

describe('G1: a line longer than the pane can show', () => {
  const line = `& { $env:CODEX_HOME = 'C:\\Users\\me\\.codex-b'; codex -c "developer_instructions='${'Termpolis memory for this folder; '.repeat(45)}'" resume ${ID} }`

  it('is entered once both its ends show, though its start has scrolled off the top of a short pane', async () => {
    const t = new FakeTerminal(codex({ start: 'gone-hint', cols: 60, rows: 10 }))
    expect(line.length).toBeGreaterThan(1400)
    const io = t.io()
    const typed = await typeAt(io, 't1', 'powershell', line, io.end('t1'))
    expect(typed.outcome).toBe('entered')
  })

  it('is still compared whole where the pane is tall enough to show it', async () => {
    // A character dropped from the middle of a line a tall pane can show is caught.
    const t = new FakeTerminal(codex({ start: 'gone-hint', cols: 80, rows: 40 }))
    const io = t.io()
    const typed = await typeAt(io, 't1', 'powershell', line.slice(0, 300), io.end('t1'))
    expect(typed.outcome).toBe('entered')
  })

  it('gives up at the lock\'s end, not minutes later, on a shell that reads a line very slowly', async () => {
    // 150 ms a character, a 1.5k line: twice that is nearly 8 minutes, far past the lock.
    const t = new FakeTerminal(codex({ start: 'gone-hint', shellCharMs: 150 }))
    const io = t.io()
    const until = io.now() + LOCK_MS
    const typed = await typeAt(io, 't1', 'powershell', line, io.end('t1'), until)
    expect(typed.outcome).toBe('didnt-start')
    expect(t.clock).toBeLessThanOrEqual(LOCK_MS + 2 * POLL_MS)
  })

  it('bounds the short waits before the line too: a shell that echoes nothing costs the deadline, not seconds past it', async () => {
    const t = new FakeTerminal(claude({ start: 'gone-hint', family: 'powershell', shellDead: true }))
    const io = t.io()
    const typed = await typeAt(io, 't1', 'powershell', 'a short line', io.end('t1'), io.now() + 300)
    expect(typed.outcome).toBe('didnt-start')
    expect(t.clock).toBeLessThanOrEqual(300 + 2 * POLL_MS)
    // Without a deadline the same shell costs the full waits.
    const open = new FakeTerminal(claude({ start: 'gone-hint', family: 'powershell', shellDead: true }))
    await typeAt(open.io(), 't1', 'powershell', 'a short line', open.io().end('t1'))
    expect(open.clock).toBeGreaterThan(2000)
  })

  it('is given up on at the lock\'s end through the whole switch too, not minutes later (the engine hands its deadline on)', async () => {
    const instructions = 'Termpolis memory for this folder; '.repeat(40).trim()
    const r = await run(codex({ start: 'gone-hint', shellCharMs: 150 }), {}, { instructions })
    // The line never showed whole, so its clear is refused (H6-3) or past the lock: nothing more is typed either way.
    expect(r.outcome.kind).toBe('exit-unconfirmed')
    expect(r.t.ran.filter(Boolean)).toEqual([])
    expect(r.t.clock).toBeLessThanOrEqual(LOCK_MS + 2 * POLL_MS)
  })
})

describe('G2: a flag the shell cannot carry is refused before the agent is asked to exit', () => {
  it('cmd would expand a % in a carried flag', async () => {
    const r = await run({ agent: 'claude', family: 'cmd', start: 'idle', exit: 'hint', launch: 'claude --add-dir %USERPROFILE%\\docs' })
    expect(r.outcome.kind).toBe('refused')
    expect((r.outcome as { why: string }).why).toMatch(/cmd/)
    expect(r.t.writes).toEqual([])
  })

  it('and so would a ! in the instructions Codex is given', async () => {
    const r = await run(codex({ family: 'cmd', start: 'idle' }), {}, { instructions: 'Use the memory tools (ask!)' })
    expect(r.outcome).toEqual({ kind: 'refused', why: 'not a shell-safe instruction' })
    expect(r.t.writes).toEqual([])
  })

  it('a session id that is not one is refused as such, not thrown as a TypeError after the exit', async () => {
    const r = await run(claude({ exit: 'no-hint' }), { sessionId: 'not-a-session-id', hasTranscript: () => true })
    expect(r.outcome).toEqual({ kind: 'refused', why: 'not a session id' })
  })

  it('a % stays fine in PowerShell and Git Bash', async () => {
    for (const family of ['powershell', 'posix'] as const) {
      const r = await run(claude({ family, launch: 'claude --add-dir %USERPROFILE%\\docs' }))
      expect(r.outcome.kind, family).toBe('switched')
    }
  })
})

// MODELS-R2-4: Termpolis carries a relaunch's model and options from the line it saw the agent started with. Where it saw none
// (a start by a history recall, a reverse search), or saw one the shell edited as it was typed (Tab completion), the relaunch is
// bare and the user is told so, since a restriction (Codex's -s read-only, a permission mode) is among what is not carried.
describe('a start Termpolis did not follow (MODELS-R2-4)', () => {
  it('flags a switch that had no record of the start, whether it resumed or began anew', async () => {
    const resumed = await run(claude({ start: 'gone-hint', os: 'tells' }), { start: undefined })
    expect(resumed.outcome).toEqual({ kind: 'switched', resumed: true, sessionId: ID, unseenStart: true })
    const fresh = await run(claude({ start: 'gone-hint', os: 'tells' }), { start: undefined }, { fresh: true })
    expect(fresh.outcome).toEqual({ kind: 'fresh', why: 'asked', unseenStart: true })
    // With no start to read a prompt since, and no OS to ask, the hint under the box is no exit: nothing is typed (HOLD-C).
    const blind = await run(claude({ start: 'gone-hint', os: 'none' }), { start: undefined })
    expect(blind.outcome).toEqual({ kind: 'unknown-exit' })
    expect(blind.t.writes).toEqual([])
    const none = await run(claude({ exit: 'no-hint' }), { start: undefined })
    expect(none.outcome).toEqual({ kind: 'fresh', why: 'no-session', unseenStart: true })
  })

  it('flags a start the shell edited, which names only the agent, and carries none of what the keys said', async () => {
    const r = await run(claude(), { start: { at: 0, commands: ['claude'], unsure: true } })
    expect(r.outcome).toEqual({ kind: 'switched', resumed: true, sessionId: ID, unseenStart: true })
    expect(r.recorded[0].start.commands[0]).toBe(`export CLAUDE_CONFIG_DIR='C:\\Users\\me\\.claude-b' && claude --resume ${ID}`)
  })

  it('flags nothing of a start it followed: its flags came back, and a bare one has none to lose', async () => {
    const withFlags = await run(claude({ launch: 'claude --model opus' }))
    expect(withFlags.outcome).toEqual({ kind: 'switched', resumed: true, sessionId: ID })
    const bare = await run(claude({ launch: 'claude' }))
    expect(bare.outcome).toEqual({ kind: 'switched', resumed: true, sessionId: ID })
  })

  it('says so for Codex too, whose -s read-only is a restriction that would be dropped', async () => {
    const r = await run(codex(), { start: undefined })
    expect(r.outcome).toMatchObject({ unseenStart: true })
  })
})

// MODELS-R2-3: a Claude Code session in a worktree that ended with NO hint (zero turns print none) comes back in the main
// folder, as it always did: re-adding `--worktree` is not safe (exiting a zero-turn worktree session on Windows leaves an
// orphan directory, and `claude --worktree <name>` over it stops with "Cannot self-heal orphaned worktree … EBUSY"). So the
// outcome says which worktree it did not go back into, and the toast says so.
describe('a worktree session that exited with no hint (MODELS-R2-3)', () => {
  it.each([
    ['--worktree "feat-x"', 'claude --worktree "feat-x" --model opus'],
    ['--worktree feat-x', 'claude --worktree feat-x --model opus'],
    ['-w feat-x', 'claude -w feat-x --model opus'],
    ['--worktree=feat-x', 'claude --worktree=feat-x --model opus'],
  ])('says it started in the main folder, not in the worktree named by %s', async (_what, launch) => {
    const r = await run(claude({ exit: 'no-hint', launch }))
    expect(r.outcome).toEqual({ kind: 'fresh', why: 'no-session', leftWorktree: 'feat-x' })
    // As before: the model comes back, the worktree does not (nothing is re-added on a guess).
    expect(r.recorded[0].start.commands[0]).toBe(`export CLAUDE_CONFIG_DIR='C:\\Users\\me\\.claude-b' && claude --model opus --session-id ${NEW_ID}`)
  })

  it('says the same when the user asked for a new session, which leaves the worktree behind too', async () => {
    const r = await run(claude({ worktree: 'feat-x', launch: `claude --worktree "feat-x" --model opus --session-id ${ID}` }), {}, { fresh: true })
    expect(r.outcome).toEqual({ kind: 'fresh', why: 'asked', leftWorktree: 'feat-x' })
  })

  it('says nothing of a worktree the exit named, though it named no session id to resume in it', async () => {
    // An id that is no session id is none, and the worktree it named is still gone back into, in a new session.
    const r = await run(claude({ worktree: 'feat-x', id: 'not-an-id', launch: 'claude --worktree "feat-x" --model opus' }))
    expect(r.outcome).toEqual({ kind: 'fresh', why: 'no-session' })
    expect(r.recorded[0].start.commands[0]).toContain('claude --worktree "feat-x" --model opus --session-id')
  })

  it('says nothing of one when the exit named it, the session had none, or the worktree has no name', async () => {
    const named = await run(claude({ worktree: 'feat-x', launch: `claude --worktree "feat-x" --session-id ${ID}` }))
    expect(named.outcome).toEqual({ kind: 'switched', resumed: true, sessionId: ID })
    const none = await run(claude({ exit: 'no-hint', launch: 'claude --model opus' }))
    expect(none.outcome).toEqual({ kind: 'fresh', why: 'no-session' })
    const generated = await run(claude({ exit: 'no-hint', launch: 'claude -w --model opus' }))
    expect(generated.outcome).toEqual({ kind: 'fresh', why: 'no-session' })
  })
})

describe('MODELS-R1-2: a worktree session, switched and switched back', () => {
  it('carries the quoted --worktree the first switch typed through the second and the third', async () => {
    let line = `claude --worktree "feat-x" --model opus --session-id ${ID}`
    for (let hop = 1; hop <= 3; hop++) {
      const r = await run(claude({ worktree: 'feat-x', launch: line }))
      expect(r.outcome, `hop ${hop}`).toEqual({ kind: 'switched', resumed: true, sessionId: ID })
      line = r.recorded[0].start.commands[0]
      expect(line).toContain(`claude --worktree "feat-x" --model opus --resume ${ID}`)
    }
  })
})

describe('a shell of another kind (SWITCH-R1 F2, UI-R1-H)', () => {
  it('is refused with a card of its own once the agent is gone, with nothing entered', async () => {
    const r = await run(claude({ nestedReport: 'powershell' }))
    expect(r.outcome).toEqual({ kind: 'didnt-start', line: expect.stringContaining('claude'), otherShell: true })
    // The nested shell's prompt is the latest thing there, with no mark of this shell's after it: after the agent's /exit, not a key
    // goes in (HOLD-C R5).
    expect(r.t.ran).toEqual([])
    expect(r.t.writes).toEqual(['/exit', '\r'])
  })

  it('is not guessed at from a prompt that only ever writes the other family\'s marker (oh-my-posh in Git Bash)', async () => {
    const r = await run(claude({ reportsOnly: 'powershell' }))
    expect(r.outcome).toEqual({ kind: 'switched', resumed: true, sessionId: ID })
  })
})

describe('agy, through the same steps', () => {
  const agy = (over: Partial<TermScript> = {}): TermScript => ({ agent: 'agy', family: 'posix', start: 'idle', exit: 'hint', ...over })
  const G: AgentAccount = { id: 'g2', agent: 'agy', label: 'work', profile: null, autoOffer: true, order: 1, connect: false, origin: 'label', links: [] }

  it('exits with /exit, never Ctrl+C, and resumes by --conversation', async () => {
    const r = await run(agy(), { target: G })
    expect(r.t.writes.slice(0, 2)).toEqual(['/exit', '\r'])
    expect(r.t.ran[1]).toBe(`agy --conversation=${ID}`)
    expect(r.outcome).toEqual({ kind: 'switched', resumed: true, sessionId: ID })
    expect(r.recorded[0].sessionId).toBe(ID)
    cleanRun(r)
  })

  it('reads agy\'s "not found" as a new conversation it started by itself', async () => {
    const r = await run(agy({ relaunch: ['not-found'] }), { target: G })
    expect(r.outcome).toEqual({ kind: 'fresh', why: 'not-found' })
  })
})

describe('R25: the transcript carried, and what is said of it', () => {
  it('carries before typing, and says it kept an older copy', async () => {
    const order: string[] = []
    const r = await run(claude(), { carry: (id) => { order.push(`carry ${id}`); return { carried: true, kept: `${id}.jsonl.bak-5` } } })
    expect(order).toEqual([`carry ${ID}`])
    expect(r.outcome).toEqual({ kind: 'switched', resumed: true, sessionId: ID, carried: true, kept: `${ID}.jsonl.bak-5` })
    expect(r.progress).toContain('carrying')
  })

  it('goes on when the copy fails: the target says if it can\'t find the session', async () => {
    const r = await run(claude(), { carry: () => { throw new Error('EACCES') } })
    expect(r.outcome).toEqual({ kind: 'switched', resumed: true, sessionId: ID })
  })

  it('carries nothing for a new session', async () => {
    let carried = 0
    await run(claude({ start: 'gone-hint' }), { carry: () => { carried++; return { carried: false } } }, { fresh: true })
    expect(carried).toBe(0)
  })
})

describe('a swarm worker restarted on another account (§9)', () => {
  it('Claude Code: closes its rate-limit menu, exits, and resumes with the worker\'s own command, the lock saying it is a worker\'s', async () => {
    let held: string | null = null
    const t0 = new FakeTerminal(claude({ start: 'menu', launch: 'claude --dangerously-skip-permissions' }))
    const io = t0.io()
    const outcome = await runAccountSwitch({ terminalId: 'tW', targetId: B.id, shellType: 'gitbash', reason: 'usage limit' }, {
      io: { ...io, write: (id, d) => { held ??= relaunchLockReason('tW', t0.clock); io.write(id, d) } },
      target: B, agent: 'claude', lockKind: 'worker',
      start: { at: t0.launchedAt, commands: [t0.launchLine()] }, newSessionId: () => NEW_ID, record: () => undefined,
    })
    expect(outcome).toEqual({ kind: 'switched', resumed: true, sessionId: ID })
    expect(held).toBe('Termpolis is restarting this worker; wait for system\'s next message')
    expect(relaunchLockReason('tW', t0.clock)).toBeNull()
    // Esc closed the menu; the line keeps the worker's flag, and never --continue.
    expect(t0.writes[0]).toBe('\u001b')
    expect(t0.ran).toEqual(['', `export CLAUDE_CONFIG_DIR='C:\\Users\\me\\.claude-b' && claude --dangerously-skip-permissions --resume ${ID}`])
    expect(t0.sentPrompts).toEqual([])
  })

  it('Codex: resumes with the worker\'s -a, -s and update check off, before resume', async () => {
    const r = await run(codex({ launch: 'codex -a never -s workspace-write -c check_for_update_on_startup=false' }), { lockKind: 'worker' })
    expect(r.outcome).toEqual({ kind: 'switched', resumed: true, sessionId: ID })
    expect(r.t.ran).toEqual(['', `& { $env:CODEX_HOME = 'C:\\Users\\me\\.codex-b'; codex -a never -s workspace-write -c check_for_update_on_startup=false resume ${ID} }`])
    cleanRun(r)
  })
})

describe('R7: the lock', () => {
  it('holds the terminal for the run, refuses a second switch, and lets go on every outcome', async () => {
    const t = new FakeTerminal(claude({ relaunch: ['nothing'] }))
    let seenLocked: string | null = null
    const io = t.io()
    const p = runAccountSwitch({ terminalId: 'tL', targetId: 'acc_b', shellType: 'bash' }, {
      io: { ...io, write: (id, d) => { seenLocked = relaunchLockReason('tL', t.clock); io.write(id, d) } },
      target: B, agent: 'claude', start: { at: t.launchedAt, commands: [t.launchLine()] }, newSessionId: () => NEW_ID, record: () => undefined,
    })
    const second = await runAccountSwitch({ terminalId: 'tL', targetId: 'acc_b', shellType: 'bash' }, {
      io, target: B, agent: 'claude', newSessionId: () => NEW_ID, record: () => undefined,
    })
    expect(second).toEqual({ kind: 'refused', why: 'a switch is already running in this terminal' })
    await p
    expect(seenLocked).toBe('Termpolis is switching this agent\'s account; try again in a few seconds')
    expect(relaunchLockReason('tL', t.clock)).toBeNull()
  })

  it('holds the lock until its outcome, however long the terminal\'s clock runs, and lets it go then (HOLD-C R5 H5-4)', async () => {
    const t = new FakeTerminal(claude({ relaunch: ['nothing'] }))
    const io = t.io()
    const p = runAccountSwitch({ terminalId: 'tX', targetId: 'acc_b', shellType: 'bash' }, {
      io, target: B, agent: 'claude', start: { at: t.launchedAt, commands: [t.launchLine()] }, newSessionId: () => NEW_ID, record: () => undefined,
    })
    // Held to the final write: past LOCK_MS by any clock, nothing else may type there while the switch can (its deadline ends it).
    expect(relaunchLockReason('tX', LOCK_MS + 1)).toBe('Termpolis is switching this agent\'s account; try again in a few seconds')
    await p
    expect(relaunchLockReason('tX', LOCK_MS + 1)).toBeNull()
  })

  it('answers a thrown error as a refusal, and lets the lock go', async () => {
    const t = new FakeTerminal(claude())
    const outcome = await runAccountSwitch({ terminalId: 'tE', targetId: 'acc_b', shellType: 'bash' }, {
      io: { ...t.io(), outputFrom: () => { throw new Error('buffer gone') } }, target: B, agent: 'claude',
      start: { at: t.launchedAt, commands: [t.launchLine()] }, newSessionId: () => NEW_ID, record: () => undefined,
    })
    expect(outcome).toEqual({ kind: 'refused', why: 'buffer gone' })
    expect(relaunchLockReason('tE')).toBeNull()
    const odd = await runAccountSwitch({ terminalId: 'tE', targetId: 'acc_b', shellType: 'bash' }, {
      io: { ...t.io(), output: () => { throw 'odd' } }, target: B, agent: 'claude', newSessionId: () => NEW_ID, record: () => undefined,
    })
    expect(odd).toEqual({ kind: 'refused', why: 'odd' })
  })

  it('gives the model picker its own hold (§7.5): its keyed writes pass, nothing else does, and it lapses', () => {
    const key = holdForModel('tM', 1000) as string
    expect(key).toMatch(/^[0-9a-f-]{36}$/)
    expect(relaunchLockReason('tM', 1000)).toBe('Termpolis is changing this agent\'s model; try again in a few seconds')
    expect(relaunchLockReason('tM', 1000, 'k-other')).toBe('Termpolis is changing this agent\'s model; try again in a few seconds')
    expect(relaunchLockReason('tM', 1000, key)).toBeNull()
    // One hold at a time: a second pick, or a switch, while it holds.
    expect(holdForModel('tM', 1001)).toBeNull()
    // Another's key lets nothing go; its own does.
    releaseModelHold('tM', 'k-other')
    expect(relaunchLockReason('tM', 1002)).not.toBeNull()
    releaseModelHold('tM', key)
    expect(relaunchLockReason('tM', 1002)).toBeNull()
    // Nothing held: nothing to let go.
    expect(() => releaseModelHold('tM', key)).not.toThrow()
    // A renderer that stops halfway leaves it held no longer than MODEL_HOLD_MS.
    const again = holdForModel('tM', 2000) as string
    expect(relaunchLockReason('tM', 2000 + MODEL_HOLD_MS - 1)).not.toBeNull()
    expect(relaunchLockReason('tM', 2000 + MODEL_HOLD_MS)).toBeNull()
    expect(holdForModel('tM', 2000 + MODEL_HOLD_MS)).not.toBe(again)
  })

  it('PHONE1645: the fresh-session relay\'s hold refuses with its own words, not the model picker\'s, and its key still passes', () => {
    const key = holdForModel('tRelay', 1000, 'relay') as string
    expect(key).toMatch(/^[0-9a-f-]{36}$/)
    expect(relaunchLockReason('tRelay', 1000)).toBe('Termpolis is starting a fresh session in this terminal; try again in a minute')
    expect(relaunchLockReason('tRelay', 1000, 'k-other')).toBe('Termpolis is starting a fresh session in this terminal; try again in a minute')
    expect(relaunchLockReason('tRelay', 1000, key)).toBeNull()
    expect(holdsModelKey('tRelay', key, 1000)).toBe(true)
    releaseModelHold('tRelay', key)
    // The model picker\'s words are unchanged.
    const m = holdForModel('tRelay', 2000) as string
    expect(relaunchLockReason('tRelay', 2000)).toBe('Termpolis is changing this agent\'s model; try again in a few seconds')
    releaseModelHold('tRelay', m)
  })

  it('tells the key of the picker\'s live hold from every other: no hold, another key, a lapsed hold, a switch\'s hold', async () => {
    expect(holdsModelKey('tK', 'any', 1000)).toBe(false)
    const key = holdForModel('tK', 1000) as string
    expect(holdsModelKey('tK', key, 1000)).toBe(true)
    expect(holdsModelKey('tK', key)).toBe(false) // the real clock is long past a hold taken at 1000
    expect(holdsModelKey('tK', 'k-other', 1000)).toBe(false)
    expect(holdsModelKey('tK', undefined, 1000)).toBe(false)
    expect(holdsModelKey('tK', '', 1000)).toBe(false)
    expect(holdsModelKey('tK', key, 1000 + MODEL_HOLD_MS - 1)).toBe(true)
    expect(holdsModelKey('tK', key, 1000 + MODEL_HOLD_MS)).toBe(false)
    expect(holdsModelKey('tOther', key, 1000)).toBe(false)
    releaseModelHold('tK', key)
    expect(holdsModelKey('tK', key, 1000)).toBe(false)
    // A switch's hold has no key anyone could hold.
    const t = new FakeTerminal(claude({ relaunch: ['nothing'] }))
    const io = t.io()
    let during: boolean | null = null
    await runAccountSwitch({ terminalId: 'tK', targetId: 'acc_b', shellType: 'bash' }, {
      io: { ...io, write: (id, d) => { during = holdsModelKey('tK', 'any', t.clock); io.write(id, d) } },
      target: B, agent: 'claude', start: { at: t.launchedAt, commands: ['claude'] }, newSessionId: () => NEW_ID, record: () => undefined,
    })
    expect(during).toBe(false)
  })

  it('holds the picker\'s terminal for longer than the longest relaunch the picker can make (modelRelaunch.ts)', () => {
    // The picker's relaunch waits up to EXIT_CEILING_MS for the agent to hand the prompt back (after
    // a first answer and a settle), reads, types, and gives a resume of "the latest" RESUME_PROBE_MS
    // to fail; the hold has to outlast all of it, or main would drop the picker's own last keys.
    expect(MODEL_HOLD_MS).toBeGreaterThan(EXIT_CEILING_MS + BLIND_EXIT_WAIT_MS + PROMPT_SETTLE_MS + RESUME_PROBE_MS)
    expect(MODEL_HOLD_MS).toBeLessThanOrEqual(LOCK_MS)
  })

  it('refuses the picker a terminal a switch holds, and a switch one the picker holds; no key opens a switch\'s', async () => {
    const t = new FakeTerminal(claude({ relaunch: ['nothing'] }))
    let pickerKey: string | null = 'unset'
    let keyed: string | null = 'unset'
    const io = t.io()
    const p = runAccountSwitch({ terminalId: 'tS', targetId: 'acc_b', shellType: 'bash' }, {
      io: { ...io, write: (id, d) => { pickerKey = holdForModel('tS', t.clock); keyed = relaunchLockReason('tS', t.clock, 'any'); io.write(id, d) } },
      target: B, agent: 'claude', start: { at: t.launchedAt, commands: ['claude'] }, newSessionId: () => NEW_ID, record: () => undefined,
    })
    await p
    expect(pickerKey).toBeNull()
    expect(keyed).toBe('Termpolis is switching this agent\'s account; try again in a few seconds')
    const key = holdForModel('tS', t.clock) as string
    const refused = await runAccountSwitch({ terminalId: 'tS', targetId: 'acc_b', shellType: 'bash' }, {
      io: t.io(), target: B, agent: 'claude', newSessionId: () => NEW_ID, record: () => undefined,
    })
    expect(refused).toEqual({ kind: 'refused', why: 'a switch is already running in this terminal' })
    releaseModelHold('tS', key)
  })
})

// The OS's word (shellAlone.ts) on whether only the shell is left in the terminal has the last say,
// as it has in the model switch (modelRelaunch.ts), whose live runs found: Claude Code takes 4 to 11 s
// to hand the terminal back on a machine with SessionEnd hooks, and what is typed meanwhile is lost
// without a sound. The screen shows the goodbye at once, and on Windows nothing else shows the end.
describe('the OS has the last word on whether the agent is gone', () => {
  const LINE = (id: string) => `export CLAUDE_CONFIG_DIR='C:\\Users\\me\\.claude-b' && claude --model opus --resume ${id}`

  it('types nothing until the process is gone, though its exit hint shows at once', async () => {
    const r = await run(claude({ reports: true, os: 'tells', teardownMs: 6000 }))
    expect(r.outcome).toEqual({ kind: 'switched', resumed: true, sessionId: ID })
    expect(r.t.ran).toEqual(['', LINE(ID)])
    // The sacrificial Enter and the line itself came after the process was gone, not while it was going.
    const exitAt = r.t.writeClocks[r.t.writes.indexOf('\r', r.t.writes.indexOf('/exit') + 1)]
    expect(r.t.writeClocks[r.t.writes.length - 1]).toBeGreaterThanOrEqual(exitAt + 6000)
    cleanRun(r)
  })

  it('types nothing at the shell, and says it could not confirm the exit, where the OS cannot be asked', async () => {
    // The contrast: without the OS's word, the hint shown at once is no exit (HOLD-C), so no line goes to a shell that is not
    // reading yet.
    // ...and with no word from the OS, not even /exit is typed (HOLD-C R3, H3-1).
    const r = await run(claude({ reports: false, os: 'none', teardownMs: 6000 }))
    expect(r.outcome).toEqual({ kind: 'unknown-exit' })
    expect(r.t.writes).toEqual([])
    expect(r.t.ran).toEqual([])
  })

  it('waits on past the screen\'s 8 s for an exit that only shows at the end of a slow teardown', async () => {
    const r = await run(claude({ reports: true, os: 'tells', teardownMs: 12_000, hintAfterTeardown: true }))
    expect(r.outcome).toEqual({ kind: 'switched', resumed: true, sessionId: ID })
    expect(r.t.clock).toBeGreaterThanOrEqual(12_000)
    // ...where without the OS the same 8 s window ends with nothing confirmed and nothing more typed.
    const blind = await run(claude({ reports: false, os: 'none', teardownMs: 12_000, hintAfterTeardown: true }))
    expect(blind.outcome).toEqual({ kind: 'unknown-exit' })
    expect(blind.t.writes).toEqual([])
  })

  it('confirms an exit that printed no hint at all (a session with no turns), on Windows too', async () => {
    const r = await run(claude({ exit: 'no-hint', reports: true, os: 'tells' }))
    expect(r.outcome).toEqual({ kind: 'fresh', why: 'no-session' })
    expect(r.t.ran).toEqual(['', `export CLAUDE_CONFIG_DIR='C:\\Users\\me\\.claude-b' && claude --model opus --session-id ${NEW_ID}`])
  })

  it('sends no exit key to an agent the OS says is gone, though its last frame is still on the screen', async () => {
    const r = await run(claude({ start: 'gone-quiet', reports: true, os: 'tells' }), { sessionId: ID2, hasTranscript: (id) => id === ID2 })
    expect(r.outcome).toEqual({ kind: 'switched', resumed: true, sessionId: ID2 })
    expect(keys(r.t)).not.toContain('/exit')
    expect(r.t.ran).toEqual(['', LINE(ID2)])
    // ...where the same screen with no OS to ask and no prompt report is a frame left above the shell's prompt, no live box at the
    // foot: nothing is typed, never /exit (HOLD-C R2, Codex C2).
    const blind = await run(claude({ start: 'gone-quiet', reports: false, os: 'none' }), { sessionId: ID2, hasTranscript: (id) => id === ID2 })
    expect(blind.outcome).toEqual({ kind: 'unknown-exit' })
    expect(blind.t.writes).toEqual([])
  })

  it('waits for an agent the user quit by hand a moment ago, whose process is still going', async () => {
    const r = await run(claude({ start: 'gone-hint', reports: true, os: 'tells', teardownMs: 5000 }))
    expect(r.outcome).toEqual({ kind: 'switched', resumed: true, sessionId: ID })
    expect(keys(r.t)).not.toContain('/exit')
    expect(r.t.ran).toEqual(['', LINE(ID)])
    expect(r.t.writeClocks[0]).toBeGreaterThanOrEqual(5000)
  })

  it('types nothing but its exit command, and says it could not confirm, when the process outlives the ceiling', async () => {
    const r = await run(claude({ exit: 'ignore', reports: true, os: 'tells' }))
    expect(r.outcome).toEqual({ kind: 'exit-unconfirmed', osSees: true })
    expect(r.t.writes).toEqual(['/exit', '\r'])
    expect(r.t.clock).toBeGreaterThanOrEqual(EXIT_CONFIRM_MS + EXIT_CEILING_MS)
    expect(r.t.ran).toEqual([])
  })

  // The OS answered "a program still runs" for the whole ceiling, though the exit hint is on screen (a
  // teardown that outlasts it, or a background job in the shell that keeps the console busy). The model
  // switch types nothing then, and neither does this one: its keys would reach whatever still holds the
  // terminal. The card's "It has exited, switch now" is the user's word that it has.
  it.each([45_000, 90_000])('types nothing more when the process outlives the ceiling, though its hint shows (teardown %i ms)', async (teardownMs) => {
    const r = await run(claude({ reports: true, os: 'tells', teardownMs }))
    expect(r.outcome).toEqual({ kind: 'exit-unconfirmed', osSees: true })
    expect(r.t.writes).toEqual(['/exit', '\r'])
    expect(r.t.ran).toEqual([])
    expect(keys(r.t)).not.toMatch(/[\u0003\u0004]/)
  })


  // HOLD-C R3, H3-1: the screen authorizes no key, so where the OS cannot tell, /exit is not typed into what looks like the agent.
  it('types nothing on the screen\'s word where the OS cannot tell', async () => {
    const blind = await run(claude({ os: 'blind' }))
    expect(blind.outcome).toEqual({ kind: 'unknown-exit' })
    expect(blind.t.writes).toEqual([])
    const none = await run(claude({ exit: 'ignore', reports: false, os: 'blind' }))
    expect(none.outcome).toEqual({ kind: 'unknown-exit' })
    expect(none.t.writes).toEqual([])
  })

  it('treats a question it cannot answer after "still running" as a hiccup, and goes on waiting', async () => {
    const r = await run(claude({ reports: true, os: 'flaky', teardownMs: 6000 }))
    expect(r.outcome).toEqual({ kind: 'switched', resumed: true, sessionId: ID })
    expect(r.t.ran).toEqual(['', LINE(ID)])
  })

  it('asks the OS when the user said the agent exited, and goes on once it sees only the shell (HOLD-C R3, H3-3)', async () => {
    const r = await run(claude({ start: 'gone-hint', reports: true, os: 'tells' }), {}, { assumeExited: true })
    expect(r.t.osAsked).toBeGreaterThan(0)
    expect(r.outcome).toMatchObject({ kind: 'switched' })
  })

  it('keeps the terminal\'s lock through a long teardown, and still has time to watch the relaunch come up', async () => {
    const r = await run(claude({ reports: true, os: 'tells', teardownMs: 28_000, hintAfterTeardown: true }))
    expect(r.outcome).toEqual({ kind: 'switched', resumed: true, sessionId: ID })
    expect(relaunchLockReason('t1', r.t.clock)).toBeNull()
  })
})

// Three guards that defend in depth and that no test pinned (found by mutation): each is what keeps a
// leftover on the screen from passing for this switch's own evidence.
describe('what on the screen is not this switch\'s own evidence', () => {
  const LINE = `export CLAUDE_CONFIG_DIR='C:\\Users\\me\\.claude-b' && claude --model opus --resume ${ID}`

  it('an exit hint printed before the exit command was typed is no exit (the hint must be printed since)', async () => {
    const t = new FakeTerminal(claude({ start: 'gone-hint' }))
    const io = t.io()
    // The hint is at the screen's foot, a leftover of an earlier exit: nothing was printed since this mark.
    const mark = io.end('t1')
    expect(hintAtFoot(look(io, 't1'), 'claude')).not.toBeNull()
    expect(exitShown(io, 't1', 'claude', mark)).toBeNull()
    // Printed after the mark, the same hint is the exit.
    expect(exitShown(io, 't1', 'claude', 0)?.hint?.id).toBe(ID)
  })

  it("an exit hint far above the screen's foot is history, not this exit", () => {
    // 14 rows from the foot is as far as a hint counts (HINT_FROM_FOOT_ROWS); these are literal rows, not that constant.
    const filler = (n: number): string[] => Array.from({ length: n }, () => 'x')
    expect(exitHintOf(['Resume this session with:', `  claude --resume ${ID}`, ...filler(10)], 'claude')?.id).toBe(ID)
    expect(exitHintOf(['Resume this session with:', `  claude --resume ${ID}`, ...filler(20)], 'claude')).toBeNull()
  })

  it('the same account line still on the screen from an earlier switch is no echo of this one', async () => {
    // The screen's last rows still hold the very line, typed before; what the shell wrote since is nothing.
    const raw = `\x1b]7;file://host/c/repo\x07me@host MINGW64 /c/repo\r\n$ ${LINE}\r\nsome output\r\n\x1b]7;file://host/c/repo\x07me@host MINGW64 /c/repo\r\n$ `
    let clock = 0
    const io: SwitchIO = {
      lastWrite: () => null,
      output: () => ({ raw, end: raw.length }),
      outputFrom: () => '',
      end: () => raw.length,
      size: () => ({ cols: 120, rows: 24 }),
      write: () => undefined,
      sleep: async (ms: number) => { clock += ms },
      now: () => clock,
    }
    const typed = await typeAt(io, 't1', 'posix', LINE, raw.length)
    expect(typed.outcome).toBe('didnt-start')
    // A line no longer than the first part typed has only that one look to pass: its echo must be in what was written since.
    const short = 'claude --x'
    const raw2 = `$ ${short}\r\nsome output\r\n\x1b]7;file://host/c/repo\x07me@host MINGW64 /c/repo\r\n$ `
    const io2: SwitchIO = { ...io, output: () => ({ raw: raw2, end: raw2.length }), end: () => raw2.length }
    expect((await typeAt(io2, 't1', 'posix', short, raw2.length)).outcome).toBe('didnt-start')
  })

  it('presses no Enter on a line that came back with a character dropped from its middle, though both its ends show', async () => {
    const at = LINE.indexOf('claude-b') + 3
    const dropped = LINE.slice(0, at) + LINE.slice(at + 1)
    expect(dropped).not.toBe(LINE)
    const prompt = '\x1b]7;file://host/c/repo\x07me@host MINGW64 /c/repo\r\n$ '
    let raw = prompt
    let clock = 0
    const writes: string[] = []
    const io: SwitchIO = {
      lastWrite: () => null,
      output: () => ({ raw, end: raw.length }),
      outputFrom: (_id, from) => raw.slice(Math.max(0, from)),
      end: () => raw.length,
      size: () => ({ cols: 120, rows: 24 }),
      // The shell echoes what it is given, but loses a character of the path in the middle.
      write: (_id, data) => {
        writes.push(data)
        if (data === LINE.slice(0, 16)) raw += data
        else if (data === LINE.slice(16)) raw += dropped.slice(16)
      },
      sleep: async (ms: number) => { clock += ms },
      now: () => clock,
    }
    const typed = await typeAt(io, 't1', 'posix', LINE, raw.length)
    expect(typed.outcome).toBe('didnt-start')
    // One Enter only: the sacrificial one before the line. None for the line.
    expect(writes.filter((w) => w === '\r')).toHaveLength(1)
  })

  // HOLD-C R8 path c: zsh at the right margin, byte for byte as the w25 run's dump recorded it (110 columns, a 15-column prompt, the
  // line's 95th character the row's last; its buffer marks left out, as Termpolis's filter turns them into nothing on the screen): a
  // space, `\r\e[K`, the next row's first character, `\r`, and that row again from its start. The 6 is in the bytes twice, on the screen
  // once. Built from those bytes, with no zsh, so its read batching can't move the case.
  describe("zsh's margin redraw (HOLD-C R8 path c, the w25 dump's bytes)", () => {
    const PROMPT = 'runnervm3lb7s% '
    const CODEX_LINE = "export CODEX_HOME='/tmp/termpolis-chooser-home-MV63nF/.codex-b' && codex resume c003930c-005b-4697-b9f6-6178962f0a7e"
    const MARGIN_ECHO = "e\bexport CODEX_HOME='/tmp/termpolis-chooser-home-MV63nF/.codex-b' && codex resume c003930c-005b-4 \r\x1b[K6\r697-b9f6-6178962f0a7e"
    /** A zsh at its prompt that echoes `echo`: the first part's share (its first `first` characters) as the first part goes out, the
     *  rest with the rest. `before` is what the screen held above the prompt; `prompt` and `width` the prompt and the pane's columns;
     *  `resizeOnFirst` resizes the pane once the first part is echoed, before it is looked at, rather than once the rest is. */
    function zshEchoing(echo: string, before = '', resizeTo: number | null = null, { prompt = PROMPT, width = 110, first = 2 + ECHO_PROBE_CHARS, resizeOnFirst = false } = {}): { io: SwitchIO; writes: string[]; at: number } {
      let raw = `${before}\r\x1b[0m\x1b[27m\x1b[24m\x1b[J${prompt}\x1b[K\x1b[?1h\x1b=\x1b[?2004h`
      let clock = 0
      let cols = width
      const writes: string[] = []
      const io: SwitchIO = {
        output: () => ({ raw, end: raw.length }),
        outputFrom: (_id, from) => raw.slice(Math.max(0, from)),
        end: () => raw.length,
        // Nothing typed in this terminal since its prompt (main's record, shellLine.ts): the line is proven empty (lineHeld, 1.63.4),
        // and what is under test is the echo.
        lastWrite: () => null,
        size: () => ({ cols, rows: 24 }),
        // `resizeTo`: the pane is resized once the rest is echoed, before the line is looked at.
        write: (_id, data) => {
          writes.push(data)
          if (data === CODEX_LINE.slice(0, ECHO_PROBE_CHARS)) {
            raw += echo.slice(0, first)
            if (resizeTo !== null && resizeOnFirst) cols = resizeTo
          } else if (data === CODEX_LINE.slice(ECHO_PROBE_CHARS)) {
            raw += echo.slice(first)
            if (resizeTo !== null) cols = resizeTo
          }
        },
        sleep: async (ms: number) => { clock += ms },
        now: () => clock,
      }
      return { io, writes, at: raw.length }
    }

    it('pin: the fixture is the margin: the prompt and the line up to the space fill the 110 columns exactly', () => {
      expect(PROMPT.length + CODEX_LINE.indexOf('697-b9f6')).toBe(110)
      expect(MARGIN_ECHO.slice(2, 2 + ECHO_PROBE_CHARS)).toBe(CODEX_LINE.slice(0, ECHO_PROBE_CHARS))
      // In the bytes the 6 is there twice; drawn, the line is whole and once.
      expect(plain(MARGIN_ECHO).replace(/[\b\r]/g, '')).not.toContain(CODEX_LINE.slice(-24))
    })

    it('a line zsh drew whole past the right margin is entered (its echo read as drawn, not as its bytes)', async () => {
      const z = zshEchoing(MARGIN_ECHO)
      const typed = await typeAt(z.io, 't1', 'posix', CODEX_LINE, z.at)
      expect(typed.outcome, JSON.stringify(z.writes)).toBe('entered')
      // The same line left to the terminal's own wrap, no redraw: entered as before, so the case above is the margin redraw and nothing else.
      const wide = zshEchoing('e\b' + CODEX_LINE)
      expect((await typeAt(wide.io, 't1', 'posix', CODEX_LINE, wide.at)).outcome).toBe('entered')
    })

    it('pin: the same margin redraw with one character drawn wrong is still refused, and no Enter goes out for it', async () => {
      for (const wrong of [MARGIN_ECHO.replace('\r697-', '\r797-'), MARGIN_ECHO.replace('6178962f0a7e', '6178962f0a8e'), MARGIN_ECHO.replace('\x1b[K6\r697', '\x1b[K6\r69')]) {
        const z = zshEchoing(wrong)
        const typed = await typeAt(z.io, 't1', 'posix', CODEX_LINE, z.at)
        expect(typed.outcome, JSON.stringify(wrong)).toBe('didnt-start')
        expect(z.writes.filter((w) => w === '\r'), JSON.stringify(wrong)).toHaveLength(1)
      }
    })

    it('pin: the echo is only what was written since the key: the same line on the screen from before, the rest never echoed, is refused', async () => {
      // An earlier switch's identical line still on the screen, above the prompt; this time the shell echoes only the first part.
      const z = zshEchoing(MARGIN_ECHO.slice(0, 2 + ECHO_PROBE_CHARS), `${PROMPT}${CODEX_LINE}\r\n`)
      const typed = await typeAt(z.io, 't1', 'posix', CODEX_LINE, z.at)
      expect(typed.outcome).toBe('didnt-start')
      expect(z.writes.filter((w) => w === '\r')).toHaveLength(1)
    })

    it('a pane resized between the typing and the look is refused: the echo is drawn only at the size the line was typed at', async () => {
      // A whole echo by the terminal's own wrap, which drawn at the new width would read whole: refused all the same, wider or narrower,
      // as the size it was printed at is no longer known (printed at either size, or part at each).
      for (const to of [120, 200, 80]) {
        const z = zshEchoing('e\b' + CODEX_LINE, '', to)
        const typed = await typeAt(z.io, 't1', 'posix', CODEX_LINE, z.at)
        expect(typed.outcome, String(to)).toBe('didnt-start')
        expect(z.writes.filter((w) => w === '\r'), String(to)).toHaveLength(1)
      }
      // The margin redraw, resized: refused.
      const m = zshEchoing(MARGIN_ECHO, '', 120)
      expect((await typeAt(m.io, 't1', 'posix', CODEX_LINE, m.at)).outcome).toBe('didnt-start')
    })

    // The same redraw inside the first part (macOS e2e run 49110703777, account-chooser.spec.ts): an 80-column prompt row in an 88-column
    // pane leaves 8 columns, fewer than the 16 characters of the first part, so the first part's own 9th character (the O) is the one zsh
    // redraws, and it is in the bytes twice. `landed` read the bytes, never matched, took the first part back and said the line never showed.
    describe('inside the first part (an 80-column prompt in an 88-column pane)', () => {
      const PROMPT80 = `${'runnervm3lb7s:/Users/runner/work/termpolis/termpolis/e2e/account-chooser'.padEnd(78, '-')}% `
      const FIRST_ECHO = "e\bexport C \r\x1b[KO\rODEX_HOM"
      const PROBE_MARGIN_ECHO = FIRST_ECHO + CODEX_LINE.slice(ECHO_PROBE_CHARS)
      const narrow = (echo: string, before = '', resizeTo: number | null = null): ReturnType<typeof zshEchoing> =>
        zshEchoing(echo, before, resizeTo, { prompt: PROMPT80, width: 88, first: FIRST_ECHO.length })

      it('pin: the fixture puts the margin inside the first part, whose 9th character is in the bytes twice and on the screen once', () => {
        expect(PROMPT80.length).toBe(80)
        expect(PROMPT80.length + 'export C'.length).toBe(88)
        expect(88 - PROMPT80.length).toBeLessThan(ECHO_PROBE_CHARS)
        const probe = CODEX_LINE.slice(0, ECHO_PROBE_CHARS)
        expect(probe).toBe('export CODEX_HOM')
        // The bytes, as letters and digits, hold `exportCOODEXHOM`: never the first part's own `exportCODEXHOM`.
        expect(plain(FIRST_ECHO).replace(/[^\p{L}\p{N}]/gu, '')).toBe('eexportCOODEXHOM')
        expect(plain(FIRST_ECHO).replace(/[^\p{L}\p{N}]/gu, '')).not.toContain(probe.replace(/[^\p{L}\p{N}]/gu, ''))
      })

      it('a first part zsh drew past the right margin lands at the shell, and the line is entered', async () => {
        const z = narrow(PROBE_MARGIN_ECHO)
        const typed = await typeAt(z.io, 't1', 'posix', CODEX_LINE, z.at)
        expect(typed.outcome, JSON.stringify(z.writes)).toBe('entered')
        // The first part, then the rest: no Backspace took anything back.
        expect(z.writes.some((w) => w.includes('\x7f')), JSON.stringify(z.writes)).toBe(false)
        // The same pane and prompt left to the terminal's own wrap, no redraw: entered too, so the case above is the redraw and nothing else.
        const plainWrap = narrow('e\b' + CODEX_LINE, '', null)
        expect((await typeAt(plainWrap.io, 't1', 'posix', CODEX_LINE, plainWrap.at)).outcome).toBe('entered')
      })

      it('pin: a first part never echoed lands nowhere, even with the same line on the screen from before, and no Enter goes out for it', async () => {
        for (const before of ['', `${PROMPT80}${CODEX_LINE}\r\n`]) {
          const z = narrow('', before)
          const typed = await typeAt(z.io, 't1', 'posix', CODEX_LINE, z.at)
          expect(typed.outcome, JSON.stringify(before)).toBe('didnt-start')
          // Only the sacrificial Enter; the first part taken back with a Backspace for each of its characters.
          expect(z.writes.filter((w) => w === '\r'), JSON.stringify(before)).toHaveLength(1)
          expect(z.writes).toContain('\x7f'.repeat(ECHO_PROBE_CHARS))
          expect(z.writes).not.toContain(CODEX_LINE.slice(ECHO_PROBE_CHARS))
        }
      })

      it('pin: the same margin redraw with a character of the first part drawn wrong lands nowhere, and no Enter goes out for it', async () => {
        // The redrawn O drawn as a Q, a character past it wrong, and the redraw that never writes the row again (the O only once in the
        // bytes, drawn where the row starts, the rest after it): none is the first part as drawn.
        for (const first of ["e\bexport C \r\x1b[KO\rQDEX_HOM", "e\bexport C \r\x1b[KO\rODEX_HXM", "e\bexport C \r\x1b[KO\rDEX_HOM"]) {
          const z = zshEchoing(first + CODEX_LINE.slice(ECHO_PROBE_CHARS), '', null, { prompt: PROMPT80, width: 88, first: first.length })
          const typed = await typeAt(z.io, 't1', 'posix', CODEX_LINE, z.at)
          expect(typed.outcome, JSON.stringify(first)).toBe('didnt-start')
          expect(z.writes.filter((w) => w === '\r'), JSON.stringify(first)).toHaveLength(1)
          expect(z.writes, JSON.stringify(first)).not.toContain(CODEX_LINE.slice(ECHO_PROBE_CHARS))
        }
      })

      it('a pane resized between the first part and the look lands nowhere: the rest is never typed, and no Enter goes out for it', async () => {
        // Drawn at the new width, the first part would read whole either way (a wider pane holds it on the prompt's row): refused all the
        // same, as the size it was printed at is no longer known.
        for (const echo of [PROBE_MARGIN_ECHO, 'e\b' + CODEX_LINE]) {
          for (const to of [120, 80]) {
            const z = zshEchoing(echo, '', to, { prompt: PROMPT80, width: 88, first: echo === PROBE_MARGIN_ECHO ? FIRST_ECHO.length : 2 + ECHO_PROBE_CHARS, resizeOnFirst: true })
            const typed = await typeAt(z.io, 't1', 'posix', CODEX_LINE, z.at)
            expect(typed.outcome, `${to} ${JSON.stringify(echo)}`).toBe('didnt-start')
            expect(z.writes, String(to)).not.toContain(CODEX_LINE.slice(ECHO_PROBE_CHARS))
            expect(z.writes.filter((w) => w === '\r'), String(to)).toHaveLength(1)
          }
        }
      })
    })
  })

  it('shows a long line whole on a narrow pane, wrapped over several rows', async () => {
    const long = `& { $env:CODEX_HOME = 'C:\\Users\\me\\.codex-b'; codex -m gpt-5.6-sol resume ${ID2} }`
    const cols = 40
    expect(Math.ceil(long.length / cols)).toBeGreaterThan(2)
    let raw = 'PS C:\\repo> '
    let clock = 0
    const io: SwitchIO = {
      lastWrite: () => null,
      output: () => ({ raw, end: raw.length }),
      outputFrom: (_id, from) => raw.slice(Math.max(0, from)),
      end: () => raw.length,
      size: () => ({ cols, rows: 24 }),
      write: (_id, data) => { if (data !== '\x1b' && data !== '\r') raw += data },
      sleep: async (ms: number) => { clock += ms },
      now: () => clock,
    }
    expect((await typeAt(io, 't1', 'powershell', long, raw.length)).outcome).toBe('entered')
  })

  it('reads a pane whose size nobody knows as 80 columns wide, and still sees a long line whole', async () => {
    const line = `& { $env:CODEX_HOME = 'C:\\Users\\me\\.codex-b'; codex -m gpt-5.6-sol resume ${ID2} }`
    expect(line.length).toBeGreaterThan(80)
    let raw = 'PS C:\\repo> '
    let clock = 0
    const io: SwitchIO = {
      lastWrite: () => null,
      output: () => ({ raw, end: raw.length }),
      outputFrom: (_id, from) => raw.slice(Math.max(0, from)),
      end: () => raw.length,
      size: () => null,
      write: (_id, data) => { if (data !== '\x1b' && data !== '\r') raw += data },
      sleep: async (ms: number) => { clock += ms },
      now: () => clock,
    }
    expect(look(io, 't1').cols).toBeUndefined()
    expect((await typeAt(io, 't1', 'powershell', line, raw.length)).outcome).toBe('entered')
  })
})

// SW2-3: the words of a resumed conversation's history are not the target's own screen. The H fix reads a screen below the
// agent's box, but a one-time dialog replaces the box, and the whole screen is judged then: real Claude Code 2.1.316 draws
// "Try the new fullscreen renderer?" under the history on a profile never used before, and a history whose last message is
// "Please run /login" (the switch was made from an account whose sign-in expired) read as the target's sign-in screen,
// with a false "signed out" for a healthy account. These rows are the real frame.
describe('a question drawn under the resumed history (SW2-3)', () => {
  const E = '\u001b'
  const RULE = '─'.repeat(100)
  const HISTORY = [' ▐▛███▛█   Claude Code v2.1.316', '▝▜██████▀  Sonnet 4.5 · API Usage Billing', ' ▝▝   ▝▝   C:\\work', '', '❯ hi', '', '● Hello from the synthetic transcript.', '', '❯ and now?', '', '● Invalid API key - Please run /login', '']
  const DIALOG = [RULE, '  Try the new fullscreen renderer?', '', '  · Flicker-free output — fixes the flashing you see during long responses', '  · Mouse support — click to move your cursor or expand results', '', '  ❯ 1. Yes, try it', '    2. Not now', '', '  Enter to confirm · Esc to cancel']
  const SIGN_IN = ['  Select login method:', '', '  ❯ 1. Claude account with subscription', '    2. Anthropic Console account', '', '  Enter to confirm · Esc to cancel']
  const frame = (rows: string[]): string => `${E}[H${E}[2J` + rows.map((r, i) => `${E}[${i + 1};1H${r}`).join('')
  const LINE_ = 'claude --resume 8c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f'

  /** What the terminal has shown by each moment: the frames in order, each from its time on. */
  function io(frames: Array<[number, string]>): SwitchIO {
    let now = 0
    const raw = (): string => frames.filter(([at]) => at <= now).map(([, f]) => f).join('')
    return {
      output: () => ({ raw: raw(), end: raw().length }),
      outputFrom: (_id, from) => raw().slice(Math.min(from, raw().length)),
      end: () => raw().length,
      size: () => ({ cols: 120, rows: 30 }),
      write: () => undefined,
      sleep: async (ms) => { now += ms },
      now: () => now,
    }
  }

  it('is a question for the user, not the target\'s sign-in screen, when the history holds login words', async () => {
    const r = await watchOutcome(io([[0, frame([...HISTORY, ...DIALOG])]]), 'T', 'claude', 0, LINE_, Infinity)
    expect(r.seen).toEqual({ asks: 'Try the new fullscreen renderer' })
  })

  it('is the same question where the history has no login words', async () => {
    const r = await watchOutcome(io([[0, frame([...HISTORY.map((x) => x.replace('Invalid API key - Please run /login', 'Done.')), ...DIALOG])]]), 'T', 'claude', 0, LINE_, Infinity)
    expect(r.seen).toEqual({ asks: 'Try the new fullscreen renderer' })
  })

  it('waits out the moment the history is drawn and the dialog is not yet, instead of calling the history a sign-in screen', async () => {
    // The history first, the dialog 700 ms later: the look at 500 ms sees the history alone, the one at 1000 ms the dialog.
    const r = await watchOutcome(io([[0, frame(HISTORY)], [700, frame([...HISTORY, ...DIALOG])]]), 'T', 'claude', 0, LINE_, Infinity)
    expect(r.seen).toEqual({ asks: 'Try the new fullscreen renderer' })
  })

  it('still reads a real sign-in screen with no box, once it has stood for two looks', async () => {
    const shown = io([[0, frame(SIGN_IN)]])
    const r = await watchOutcome(shown, 'T', 'claude', 0, LINE_, Infinity)
    expect(r.seen).toBe('sign-in')
    // Not at the first look: that look could be a frame of the history on its way, which a second look clears.
    expect(shown.now()).toBeGreaterThanOrEqual(POLL_MS * 4)
  })

  it('reads a sign-in footer under a drawn box at the first look', async () => {
    const shown = io([[0, frame([...HISTORY, RULE, '❯ ', RULE, '  Not logged in · Run /login'])]])
    const r = await watchOutcome(shown, 'T', 'claude', 0, LINE_, Infinity)
    expect(r.seen).toBe('sign-in')
    expect(shown.now()).toBe(POLL_MS * 2)
  })
})

// SW2-6: agy prints its exit hint at the TOP of a block it repaints, 13 to 18 rows above the shell's prompt in the only
// real capture main holds. The hint is read within HINT_FROM_FOOT_ROWS of the foot, so a pane tall enough to hold the
// whole block (24 rows and more) lost the conversation's id, and each Gemini terminal came back with a NEW conversation
// instead of `agy --conversation=<id>`. The id is read from what agy printed since the exit command as well.
describe('the real agy exit, read at any pane size (SW2-6)', () => {
  const ioOfRaw = (raw: string, cols: number, rows: number): SwitchIO => ({
    output: () => ({ raw, end: raw.length }),
    outputFrom: (_id, from) => raw.slice(Math.min(from, raw.length)),
    end: () => raw.length,
    size: () => ({ cols, rows }),
    write: () => undefined,
    sleep: async () => undefined,
    now: () => 0,
  })

  it.each([[80, 24], [60, 25], [50, 30], [100, 30], [120, 45], [200, 80], [100, 14], [100, 20]])('names the conversation at %i columns by %i rows', (cols, rows) => {
    const shown = exitShown(ioOfRaw(AGY_EXIT_AFTER_A_TURN, cols, rows), 't1', 'agy', 0)
    expect(shown?.hint?.id).toBe(AGY_CONVERSATION_ID)
  })

  it('still names the conversation a hint at the foot names, and none where agy printed none', () => {
    expect(exitShown(ioOfRaw(AGY_EXIT_AFTER_A_TURN, 100, 30), 't1', 'agy', 0)?.hint?.id).toBe(AGY_CONVERSATION_ID)
    // A hint printed BEFORE the mark is no exit of this switch's: nothing since.
    expect(exitShown(ioOfRaw(AGY_EXIT_AFTER_A_TURN, 80, 24), 't1', 'agy', AGY_EXIT_AFTER_A_TURN.length)).toBeNull()
  })

  it('does not take the hint of another agent from what was printed', () => {
    expect(exitShown(ioOfRaw(AGY_EXIT_AFTER_A_TURN, 80, 24), 't1', 'claude', 0)?.hint ?? null).toBeNull()
  })
})

// SW2-5: the account line's first part had a fixed 4.4 s to show, and the shell was taken to be back after 250 ms of
// silence. Measured with real shells on this laptop (probe-out k2): right after a child exits, Git Bash with David's git-aware
// PROMPT_COMMAND took 4.9 to 15.5 s to echo 16 characters, PowerShell 1.7 to 4.3 s with one sample that never echoed. Under
// load that ended a healthy switch as "the account line never showed" (a safe failure, with Try again, but frequent). A shell
// that is still PRINTING is not stalled, so the wait goes on while its output grows and ends after a quiet spell; and where the
// terminal's shell reports its prompts, the prompt's report says when it is back, not 250 ms of silence.
describe('a shell that is slow to draw its prompt and to echo (SW2-5)', () => {
  const OSC = '\x1b]9;9;C:\\repo\x07'
  const ESC_KEY = '\x1b'
  const LINE_SW = 'claude --resume 3f2a9c1e-5b7d-4e8f-a012-3456789abcde'

  interface Slow {
    /** When the shell reads keys: those typed before are lost (ConPTY drops the first byte of what is typed too early). */
    readyAt: number
    /** How long after a key is read the shell draws it. */
    echoMs: number
    /** Prints a dot this often while a key waits to be drawn: a shell that is busy, not stalled. */
    chatterMs?: number
    /** After the Enter, the prompt (and its report) comes at readyAt; without it only a newline is drawn. */
    report: boolean
    /** The terminal has printed this family's reports before. */
    knownReporting: boolean
    /** A shell of the other family took the terminal's place: it reports as bash does (OSC 7). */
    nested?: boolean
    /** The reports main has kept of this terminal (default: PowerShell's, OSC 9;9). */
    kept?: { posix: boolean; windows: boolean }
    /** What the shell's prompt report is (default: PowerShell's, OSC 9;9). */
    osc?: string
  }

  function slowShell(o: Slow) {
    let now = 0
    let raw = 'PS C:\\repo> '
    const writes: Array<{ at: number; d: string }> = []
    const later: Array<{ at: number; text: string }> = []
    const settle = (): void => {
      later.sort((a, b) => a.at - b.at)
      while (later.length > 0 && later[0].at <= now) raw += later.shift()!.text
    }
    const io: SwitchIO = {
      lastWrite: () => null,
      output: () => { settle(); return { raw, end: raw.length } },
      outputFrom: (_id, from) => { settle(); return raw.slice(Math.min(from, raw.length)) },
      end: () => { settle(); return raw.length },
      size: () => ({ cols: 120, rows: 30 }),
      write: (_id, d) => {
        settle()
        writes.push({ at: now, d })
        if (d === '\r') {
          later.push({ at: now + 30, text: '\r\n' })
          if (o.nested) later.push({ at: now + 30, text: '\x1b]7;file://host/c/repo\x07me@host $ ' })
          else if (o.report) later.push({ at: Math.max(o.readyAt, now + 30), text: `${o.osc ?? OSC}PS C:\\repo> ` })
        } else if (d !== ESC_KEY && now >= o.readyAt) {
          later.push({ at: now + o.echoMs, text: d })
          if (o.chatterMs) for (let t = o.chatterMs; t < o.echoMs; t += o.chatterMs) later.push({ at: now + t, text: '.' })
        }
      },
      sleep: async (ms) => { now += ms },
      now: () => now,
      ...(o.knownReporting ? { reported: () => o.kept ?? { posix: false, windows: true } } : {}),
    }
    return { io, writes, clock: () => now }
  }
  const typed = (s: ReturnType<typeof slowShell>) => s.writes.map((w) => w.d)

  it('goes on waiting while the shell is still printing, and enters the line once it shows', async () => {
    // The shell reads at once and draws the key 8 s later, printing a dot a second meanwhile.
    const s = slowShell({ readyAt: 0, echoMs: 8000, chatterMs: 1000, report: false, knownReporting: false })
    const r = await typeAt(s.io, 't1', 'powershell', LINE_SW, 0)
    expect(r.outcome).toBe('entered')
    expect(typed(s).slice(-1)).toEqual(['\r'])
  })

  it('gives up on a shell that draws nothing at all, after the same quiet spell as before, where its prompt reports', async () => {
    const s = slowShell({ readyAt: 0, echoMs: 60_000, report: true, knownReporting: true })
    const r = await typeAt(s.io, 't1', 'powershell', LINE_SW, 0)
    expect(r.outcome).toBe('didnt-start')
    // The quiet spell is ECHO_MS plus the probe's characters at the slow shell's rate, as it always was.
    const probeAt = s.writes.find((w) => w.d === LINE_SW.slice(0, ECHO_PROBE_CHARS))!.at
    expect(s.clock() - probeAt).toBeGreaterThanOrEqual(ECHO_MS + ECHO_PROBE_CHARS * ECHO_SLOW_CHAR_MS)
    expect(s.clock() - probeAt).toBeLessThan(ECHO_MS + ECHO_PROBE_CHARS * ECHO_SLOW_CHAR_MS + 1000)
    // Nothing showed where the line went, so it is taken back with Backspaces, never with Esc (SW3-8).
    const after = typed(s).slice(typed(s).indexOf(LINE_SW.slice(0, ECHO_PROBE_CHARS)) + 1)
    expect(after).toEqual(['\x7f'.repeat(ECHO_PROBE_CHARS)])
  })

  // SW3-5: a shell that reports nothing (David's Git Bash, whose rc drops the report) can be busy and silent for seconds right after an
  // agent exits, and echo what it was sent only then (4.9 to 15.5 s measured); the 4.4 s of quiet it was given ended healthy switches as
  // "never showed". It is given the ceiling a reporting shell's report is given.
  it('gives a shell that reports nothing the ceiling a reporting shell gets, and no less', async () => {
    const s = slowShell({ readyAt: 0, echoMs: 60_000, report: false, knownReporting: false })
    expect((await typeAt(s.io, 't1', 'powershell', LINE_SW, 0)).outcome).toBe('didnt-start')
    const probeAt = s.writes.find((w) => w.d === LINE_SW.slice(0, ECHO_PROBE_CHARS))!.at
    expect(s.clock() - probeAt).toBeGreaterThanOrEqual(PROMPT_REPORT_WAIT_MS)
    expect(s.clock() - probeAt).toBeLessThanOrEqual(PROMPT_REPORT_WAIT_MS + 2 * POLL_MS)
    expect(typed(s).slice(-1)).toEqual(['\x7f'.repeat(ECHO_PROBE_CHARS)])
  })

  it.each([6000, 9000, 11_000])('and enters the line of a shell that reports nothing and echoes its first part only %i ms after it was typed', async (echoMs) => {
    const s = slowShell({ readyAt: 0, echoMs, report: false, knownReporting: false })
    const r = await typeAt(s.io, 't1', 'powershell', LINE_SW, 0)
    expect(r.outcome).toBe('entered')
    expect(typed(s).slice(-1)).toEqual(['\r'])
    // The shell that reports gets the 4.4 s it always did, and no more.
    const reporting = slowShell({ readyAt: 0, echoMs, report: true, knownReporting: true })
    expect((await typeAt(reporting.io, 't1', 'powershell', LINE_SW, 0)).outcome).toBe('didnt-start')
  })

  it('and in the probe-first path too, where the receiver is not known: a quiet shell is waited for as long', async () => {
    const s = slowShell({ readyAt: 0, echoMs: 9000, report: false, knownReporting: false })
    const r = await typeAt(s.io, 't1', 'powershell', LINE_SW, 0, Infinity, false)
    expect(r.outcome).toBe('entered')
    // The first part showed at the shell, so it was taken back with Backspaces and the line typed again from the start; no Esc.
    expect(typed(s).slice(-1)).toEqual(['\r'])
    expect(typed(s).filter((d) => d === '\x7f'.repeat(ECHO_PROBE_CHARS)).length).toBeGreaterThanOrEqual(1)
    expect(typed(s)).not.toContain('\x1b')
    const reporting = slowShell({ readyAt: 0, echoMs: 9000, report: true, knownReporting: true })
    expect((await typeAt(reporting.io, 't1', 'powershell', LINE_SW, 0, Infinity, false)).outcome).toBe('didnt-start')
  })

  it('does not wait for ever on a shell that keeps printing and never shows the line: ECHO_MAX_MS, or the lock, ends it', async () => {
    const s = slowShell({ readyAt: 0, echoMs: 600_000, chatterMs: 1000, report: false, knownReporting: false })
    expect((await typeAt(s.io, 't1', 'powershell', LINE_SW, 0)).outcome).toBe('didnt-start')
    const probeAt = s.writes.find((w) => w.d === LINE_SW.slice(0, ECHO_PROBE_CHARS))!.at
    expect(s.clock() - probeAt).toBeGreaterThanOrEqual(ECHO_MAX_MS)
    expect(s.clock() - probeAt).toBeLessThanOrEqual(ECHO_MAX_MS + POLL_MS)
    // The lock the switch holds the terminal under ends it earlier, whatever it prints.
    const held = slowShell({ readyAt: 0, echoMs: 600_000, chatterMs: 1000, report: false, knownReporting: false })
    expect((await typeAt(held.io, 't1', 'powershell', LINE_SW, 0, held.io.now() + 20_000)).outcome).toBe('didnt-start')
    expect(held.clock()).toBeLessThanOrEqual(20_000 + POLL_MS)
  })

  it('waits for the prompt\'s report where the terminal\'s shell reports, and types the line only once it is back', async () => {
    // Silent for 3 s after the Enter (the prompt is being built), reading nothing until its report: keys typed before are lost.
    const s = slowShell({ readyAt: 3000, echoMs: 40, report: true, knownReporting: true })
    const r = await typeAt(s.io, 't1', 'powershell', LINE_SW, 0)
    expect(r.outcome).toBe('entered')
    const probeAt = s.writes.find((w) => w.d === LINE_SW.slice(0, ECHO_PROBE_CHARS))!.at
    expect(probeAt).toBeGreaterThanOrEqual(3000)
  })

  // A shell that took seconds to answer an Enter will take as long to read and draw what is typed next, so the quiet spell it is
  // given grows with the time it took to answer (three times it, to ECHO_MAX_MS): a loaded laptop's Git Bash answered in 3 s and drew
  // the first part of the line 8 s after it was typed, and a fixed 4.4 s of quiet gave up on it (SW2-5, in the real-PTY runs).
  it('gives a shell that answered its Enter slowly a longer quiet spell to draw the first part of the line', async () => {
    const slow = slowShell({ readyAt: 3000, echoMs: 8000, report: true, knownReporting: true })
    expect((await typeAt(slow.io, 't1', 'powershell', LINE_SW, 0)).outcome).toBe('entered')
  })

  it('does not give it the whole ECHO_MAX_MS: three times what it took to answer, and no more', async () => {
    const s = slowShell({ readyAt: 3000, echoMs: 60_000, report: true, knownReporting: true })
    expect((await typeAt(s.io, 't1', 'powershell', LINE_SW, 0)).outcome).toBe('didnt-start')
    const probeAt = s.writes.find((w) => w.d === LINE_SW.slice(0, ECHO_PROBE_CHARS))!.at
    expect(s.clock() - probeAt).toBeGreaterThanOrEqual(3 * 3000)
    expect(s.clock() - probeAt).toBeLessThanOrEqual(3 * 3000 + 2 * POLL_MS + 1000)
  })

  it("reads a bash terminal's kept reports as its own: it waits for the report there, and a PowerShell report is another shell's", async () => {
    const OSC7 = '\x1b]7;file://host/c/repo\x07'
    const waits = slowShell({ readyAt: 3000, echoMs: 40, report: true, knownReporting: true, kept: { posix: true, windows: false }, osc: OSC7 })
    expect((await typeAt(waits.io, 't1', 'posix', LINE_SW, 0)).outcome).toBe('entered')
    expect(waits.writes.find((w) => w.d === LINE_SW.slice(0, ECHO_PROBE_CHARS))!.at).toBeGreaterThanOrEqual(3000)
    // What main kept is the other family's only: it is no report of this terminal's own shell, so it is not waited for.
    const silent = slowShell({ readyAt: 3000, echoMs: 40, report: true, knownReporting: true, kept: { posix: false, windows: true }, osc: OSC7 })
    expect((await typeAt(silent.io, 't1', 'posix', LINE_SW, 0)).outcome).toBe('didnt-start')
    expect(silent.writes.find((w) => w.d === LINE_SW.slice(0, ECHO_PROBE_CHARS))!.at).toBeLessThan(3000)
  })

  it('takes silence for the prompt where the terminal has never reported, as before', async () => {
    const s = slowShell({ readyAt: 3000, echoMs: 40, report: true, knownReporting: false })
    const r = await typeAt(s.io, 't1', 'powershell', LINE_SW, 0)
    // The probe went in at the first 250 ms of quiet, before the shell read: lost, so the line never showed.
    expect(r.outcome).toBe('didnt-start')
    const probeAt = s.writes.find((w) => w.d === LINE_SW.slice(0, ECHO_PROBE_CHARS))!.at
    expect(probeAt).toBeLessThan(3000)
  })

  // SW2-10: the guard against a shell of another kind (one started inside this terminal's) needs to know that the terminal's
  // OWN shell reported before. The window the engine reads holds the last 32 KB, and after an agent's work no report is in
  // it, so the guard never fired and the switch ended as "nothing showed within 30 s" instead of the card that says why.
  it('knows a nested shell by what main kept of the terminal\'s own reports, after the window lost them', async () => {
    const s = slowShell({ readyAt: 0, echoMs: 40, report: false, knownReporting: true, nested: true })
    const r = await typeAt(s.io, 't1', 'powershell', LINE_SW, 0)
    expect(r.outcome).toBe('mismatch')
    // Nothing of the line was typed into the other shell.
    expect(typed(s).filter((d) => d.includes('claude'))).toEqual([])
  })

  it('does not take a shell for nested that never reported as its own family, in the window or kept', async () => {
    const s = slowShell({ readyAt: 0, echoMs: 40, report: false, knownReporting: false, nested: true })
    const r = await typeAt(s.io, 't1', 'powershell', LINE_SW, 0)
    expect(r.outcome).not.toBe('mismatch')
  })

  it('gives up on a report that never comes, after the ceiling, and types the probe all the same', async () => {
    const s = slowShell({ readyAt: 0, echoMs: 40, report: false, knownReporting: true })
    const r = await typeAt(s.io, 't1', 'powershell', LINE_SW, 0)
    expect(r.outcome).toBe('entered')
    const probeAt = s.writes.find((w) => w.d === LINE_SW.slice(0, ECHO_PROBE_CHARS))!.at
    expect(probeAt).toBeGreaterThanOrEqual(PROMPT_REPORT_WAIT_MS)
    expect(probeAt).toBeLessThanOrEqual(PROMPT_REPORT_WAIT_MS + POLL_MS * 2)
  })
})

// SW2-7 / MODELS-R2-1, the other half: where no sacrificial key goes in because the screen still draws an agent's box, the
// receiver can be the SHELL (ConPTY leaves an exited agent's last frame on screen), with text the user left on its line. The
// first part of the line is then typed after it, so it is proven to be the shell that holds it, and only then is the line
// cleared and the ordinary steps run: the line entered is the account line, never what was left joined to it.
describe('the first part of the line typed at a shell that still shows the agent\'s last frame (SW2-7)', () => {
  const E_ = '\u001b'
  const LINE_S = `export CLAUDE_CONFIG_DIR='C:\\Users\\me\\.claude-b' && claude --resume ${ID}`

  /** A shell under the agent's last frame, its line holding `leftover`. What main recorded of it (shellLine.ts): the user's keys that
   *  typed the leftover, with no Enter after them; with none left, nothing written since the terminal started. */
  function staleFrameShell(leftover: string, _family: 'posix' | 'powershell' | 'cmd') {
    let now = 0
    const rule = '─'.repeat(80)
    const frame = `${E_}[H${E_}[2J` + [rule, '❯ ', rule, '  ? for shortcuts'].map((r, i) => `${E_}[${i + 1};1H${r}`).join('')
    let raw = frame + `${E_}[6;1H$ ${leftover}`
    const userWrite = leftover ? { at: frame.length, enter: false } : null
    let typed = leftover
    let row = 6
    const ran: string[] = []
    const writes: string[] = []
    const io: SwitchIO = {
      output: () => ({ raw, end: raw.length }),
      outputFrom: (_id, from) => raw.slice(Math.min(from, raw.length)),
      end: () => raw.length,
      size: () => ({ cols: 80, rows: 12 }),
      lastWrite: () => userWrite,
      write: (_id, d) => {
        writes.push(d)
        if (/^\x7f+$/.test(d)) {
          typed = typed.slice(0, Math.max(0, typed.length - d.length))
          raw += `${E_}[${row};1H$ ${typed}${E_}[K`
        } else if (d === '\r') {
          ran.push(typed)
          typed = ''
          row++
          raw += `\r\n${E_}[${row};1H$ `
        } else {
          typed += d
          raw += d
        }
      },
      sleep: async (ms) => { now += ms },
      now: () => now,
    }
    return { io, ran, writes }
  }

  it.each(['posix', 'powershell', 'cmd'] as const)('types nothing over text the user left on the line, and runs nothing (%s, 1.63.4)', async (family) => {
    const s = staleFrameShell('rm -rf ', family)
    const r = await typeAt(s.io, 't1', family, LINE_S, 0, Infinity, false)
    expect(r.outcome).toBe('held')
    expect(s.writes).toEqual([])
    expect(s.ran).toEqual([])
    // Never typed: the line clear that went out right after the first part before 1.63.4.
    expect(s.writes).not.toContain(LINE_CLEAR[family])
  })

  it.each(['posix', 'powershell', 'cmd'] as const)('on an empty line, takes the first part back with Backspaces and runs the account line clean (%s)', async (family) => {
    const s = staleFrameShell('', family)
    const r = await typeAt(s.io, 't1', family, LINE_S, 0, Infinity, false)
    expect(r.outcome).toBe('entered')
    // The sacrificial Enter ran an empty line; the line that ran is the account line alone.
    expect(s.ran).toEqual(['', LINE_S])
    // The probe went in first, alone, then its Backspaces, and no clear at all.
    expect(s.writes.slice(0, 3)).toEqual([LINE_S.slice(0, ECHO_PROBE_CHARS), '\x7f'.repeat(ECHO_PROBE_CHARS), '\r'])
    expect(s.writes).not.toContain(LINE_CLEAR[family])
  })

  it('takes the probe back out, and enters nothing, when no shell line ever shows it', async () => {
    let now = 0
    const writes: string[] = []
    const rule = '─'.repeat(80)
    const raw = `${E_}[H${E_}[2J` + [rule, '❯ ', rule, '  ? for shortcuts'].map((r, i) => `${E_}[${i + 1};1H${r}`).join('')
    const io: SwitchIO = {
      lastWrite: () => null,
      output: () => ({ raw, end: raw.length }),
      outputFrom: (_id, from) => raw.slice(Math.min(from, raw.length)),
      end: () => raw.length,
      size: () => ({ cols: 80, rows: 12 }),
      write: (_id, d) => { writes.push(d) },
      sleep: async (ms) => { now += ms },
      now: () => now,
    }
    const r = await typeAt(io, 't1', 'powershell', LINE_S, 0, Infinity, false)
    expect(r.outcome).toBe('didnt-start')
    // Nothing proved the receiver was the shell: a Backspace for each character typed, and never the Esc that stops a turn (SW3-8).
    expect(writes).toEqual([LINE_S.slice(0, ECHO_PROBE_CHARS), '\x7f'.repeat(ECHO_PROBE_CHARS)])
    expect(writes).not.toContain('\r')
    expect(writes).not.toContain(LINE_CLEAR.powershell)
  })
})

// SW3-8, SAFETY-R3-2, MODELS-R3-2: at the user's word that the agent exited, with nothing on screen that shows the shell is back, the
// receiver of a key is not known. The line clear PowerShell and cmd use is Esc, which stops a turn at work, closes a menu and declines a
// question; so where the first part of the line shows nowhere, it is taken back with Backspaces, and the user's own word is no reason to
// press a key that does more than that. A screen no detector knows (a dialog, a blank one) is not a screen that shows the shell back.
describe("the user's word that the agent exited, and nothing proves it (SW3-8, MODELS-R3-2)", () => {
  const ESC = '\x1b'

  describe.each([['powershell'], ['cmd'], ['posix']] as const)('a live agent that echoes nothing of what is typed (%s)', (family) => {
    it.each([
      ['a turn at work', { start: 'busy', escStops: true }],
      ['a rate-limit menu', { start: 'menu' }],
      ['a permission question', { start: 'question' }],
    ] as const)('%s: its UI at the foot vetoes the user\'s word, and nothing at all is typed (HOLD-C R3, H3-3)', async (_what, over) => {
      const r = await run(claude({ family, exit: 'no-echo', os: 'none', ...over }), { start: undefined }, { assumeExited: true })
      expect(r.outcome).toEqual({ kind: 'exit-unconfirmed' })
      expect(r.t.writes).toEqual([])
      // The turn is still at work, the menu still open, the question still unanswered.
      expect(r.t.agentState).toBe(over.start)
      expect(r.t.sentPrompts).toEqual([])
      expect(r.t.closed).toBe(false)
      expect(r.recorded).toEqual([])
    })

    it('a live agent with a draft in its box at the foot is typed nothing, its draft kept (HOLD-C R3, H3-3)', async () => {
      const r = await run(claude({ family, os: 'none' }), { start: undefined }, { assumeExited: true }, (t) => { t.box = 'half a prompt' })
      expect(r.outcome).toEqual({ kind: 'exit-unconfirmed' })
      expect(r.t.sentPrompts).toEqual([])
      expect(r.t.writes).toEqual([])
      expect(r.t.box).toBe('half a prompt')
    })
  })

  describe.each([['powershell'], ['cmd'], ['posix']] as const)('a screen that shows neither the agent nor the shell (%s)', (family) => {
    // An agent dialog no detector knows by its words (the resume-size question) is still the agent's own select list at the foot,
    // and vetoes the user's word (HOLD-C R3, H3-3).
    it('an agent dialog no detector knows (the resume-size question): nothing is typed', async () => {
      const prep = (t: FakeTerminal): void => { t.agentState = 'resume-size'; t.out += t.frame() }
      const r = await run(claude({ family, os: 'none', start: 'idle' }), { start: undefined }, { assumeExited: true }, prep)
      expect(r.outcome).toEqual({ kind: 'exit-unconfirmed' })
      expect(r.t.writes).toEqual([])
    })

    // HOLD-C R4 (H4-1) and 1.63.4: even the line's first part is a key. On a blank screen with no mark since the start and no OS to
    // ask, no prompt was drawn after the Enter that started the agent, so the shell's line is not proven empty: nothing at all is
    // typed. cmd's gate refuses every key, the lasting reason the card says. An OS that sees the agent's program vetoes the word.
    it('a blank one: nothing is typed, not even the first part of the line, the shell\'s line not proven empty (1.63.4)', async () => {
      const r = await run(claude({ family, os: 'none', start: 'blank' }), { start: undefined }, { assumeExited: true })
      expect(r.outcome).toEqual(family === 'cmd' ? { kind: 'unknown-exit', refusal: 'cmd-unsupported' } : { kind: 'refused', why: LINE_HELD_WHY })
      expect(r.t.writes).toEqual([])
      expect(r.t.sentPrompts).toEqual([])
      const running = await run(claude({ family, start: 'blank' }), {}, { assumeExited: true })
      expect(running.outcome).toEqual({ kind: 'exit-unconfirmed', osSees: true })
      expect(running.t.writes).toEqual([])
      expect(running.t.sentPrompts).toEqual([])
    })

    it('a screen that shows the shell back (a prompt since the start) still gets the ordinary steps, sacrificial Enter and all', async () => {
      const r = await run(claude({ family, start: 'gone-quiet' }), {}, { assumeExited: true })
      // cmd gets no key at all (HOLD-C R7 H7-3).
      if (family === 'cmd') {
        expect(r.outcome).toEqual({ kind: 'unknown-exit', refusal: 'cmd-unsupported' })
        expect(r.t.writes).toEqual([])
        return
      }
      expect(r.outcome).toMatchObject({ kind: 'fresh', why: 'no-session' })
      expect(r.t.writes[0]).toBe('\r')
      expect(r.t.writes).not.toContain(LINE_CLEAR[family])
    })
  })

  it('a shell that is back behind a screen nothing proves it on is found by the first part, and the ordinary steps then run', async () => {
    const r = await run(claude({ family: 'powershell', start: 'blank' }), { start: undefined }, { assumeExited: true }, (t) => {
      // The agent exited long ago and the screen was cleared: the shell's prompt is on a line of its own, and reads what is typed.
      // The Enter that started it went in before all that is left of the output.
      t.mode = 'shell'
      t.out = `${t.prompt()}`
      t.userWrite = { at: 0, enter: true }
    })
    expect(r.outcome).toMatchObject({ kind: 'fresh', why: 'no-session' })
    // The probe first, then its Backspaces, then the sacrificial Enter, then the line, as the ordinary steps type it; no Esc.
    expect(r.t.writes[0]).toHaveLength(ECHO_PROBE_CHARS)
    expect(r.t.writes.slice(1, 3)).toEqual(['\x7f'.repeat(ECHO_PROBE_CHARS), '\r'])
    expect(r.t.writes).not.toContain(ESC)
    expect(r.t.ran.filter(Boolean)).toHaveLength(1)
  })
})

// SW3-4: the agy hint read from what agy printed since its exit command (SW2-6) has no row to be above or below a box, so a quoted
// hint in an answer of an agy that ignored /exit and repainted its frame read as an exit. R3: a hint with the agent's box drawn
// after it doesn't count.
describe("an agy hint that is quoted, with agy's box drawn under it, is no exit (SW3-4)", () => {
  const RULE80 = '─'.repeat(80)
  const ioOf = (raw: string): SwitchIO => ({
    output: () => ({ raw, end: raw.length }),
    outputFrom: (_id, from) => raw.slice(Math.min(from, raw.length)),
    end: () => raw.length,
    size: () => ({ cols: 80, rows: 24 }),
    write: () => undefined,
    sleep: async () => undefined,
    now: () => 0,
  })
  const QUOTED = ['● To resume later it prints:', '', 'Resume with -c (or command below):', `agy --conversation=${ID}`, '', RULE80, '> ', RULE80, '  ? for shortcuts'].join('\r\n')
  const PRINTED = ['', 'Resume with -c (or command below):', `agy --conversation=${ID}`, '', '', 'me@host MINGW64 /c/repo', '$ '].join('\r\n')

  it('reads nothing of an answer that quotes the hint above the box agy repainted', () => {
    expect(exitShown(ioOf(QUOTED), 't1', 'agy', 0)).toBeNull()
  })

  it('reads the hint agy printed as it exited, with nothing of its box drawn after it', () => {
    expect(exitShown(ioOf(PRINTED), 't1', 'agy', 0)?.hint?.id).toBe(ID)
  })

  it('reads a hint with the last frame of agy left drawn above it, when the pane holds the whole block and the row-based read misses it', () => {
    // The hint is more than HINT_FROM_FOOT_ROWS above the foot (SW2-6), so the text agy printed is what names it: the box before it is
    // the frame it left, not a repaint under a quote.
    const frame = [RULE80, '> ', RULE80, '  ? for shortcuts', '', 'Resume with -c (or command below):', `agy --conversation=${ID}`, ...Array(16).fill('agy banner row'), 'me@host $ '].join('\r\n')
    expect(frame.split('\r\n')).toHaveLength(24)
    expect(exitShown(ioOf(frame), 't1', 'agy', 0)?.hint?.id).toBe(ID)
  })

  it('reads the hint printed with the last frame of agy left drawn above it, as the real capture has it', () => {
    const left = `${QUOTED.split('\r\n').slice(4).join('\r\n')}\r\n${PRINTED}`
    expect(exitShown(ioOf(left), 't1', 'agy', 0)?.hint?.id).toBe(ID)
  })

  it('takes a hint with a box after it where the OS says the process is gone', () => {
    expect(exitShown(ioOf(QUOTED), 't1', 'agy', 0, true)?.hint?.id).toBe(ID)
  })

  it('and the exit is confirmed with it once the OS says only the shell is left', async () => {
    const io: SwitchIO = { ...ioOf(QUOTED), shellAlone: async () => true }
    const shown = await exitConfirmed(io, 't1', 'agy', 0, { known: false })
    expect(shown?.hint?.id).toBe(ID)
    // Where it cannot tell, the screen's word stands, and the screen shows a box under a quote: not confirmed.
    expect(await exitConfirmed({ ...ioOf(QUOTED), shellAlone: async () => null }, 't1', 'agy', 0, { known: false })).toBeNull()
  })

  it('where the hint names no id to find, the box on the screen now is what there is to go on', () => {
    const cut = ['Resume with -c (or command below):', 'agy --conversation=not-an-id', '', RULE80, '> ', RULE80].join('\r\n')
    expect(exitShown(ioOf(cut), 't1', 'agy', 0)).toBeNull()
    expect(exitShown(ioOf('Resume with -c (or command below):\r\nagy --conversation=not-an-id\r\n\r\nme@host $ '), 't1', 'agy', 0)?.hint).toEqual({ id: null, row: 0 })
  })

  it('an agy that ignores /exit and repaints is not confirmed as exited: the quote stays no proof', async () => {
    const t = new FakeTerminal({ agent: 'agy', family: 'posix', start: 'idle', exit: 'ignore', quoteHint: true })
    const outcome = await runAccountSwitch(
      { terminalId: 't1', targetId: 'acc_b', shellType: 'gitbash' },
      { io: t.io(), target: { ...B, agent: 'agy' }, agent: 'agy', start: { at: t.launchedAt, commands: [t.launchLine()] }, newSessionId: () => NEW_ID, record: () => undefined },
    )
    expect(outcome.kind).toBe('exit-unconfirmed')
    expect(t.writes).toEqual(['/exit', '\r'])
  })
})

// An agent's box that is not on screen at the user's word that it exited, and is drawn by the time the first part of the line is
// typed (a wrapper that starts it again, a TUI that redraws late), is where that part lands after the sacrificial Enter: it is taken
// back out of the box, the rest of the line is never typed, and the agent is reported alive.
describe('typeAtPrompt: an agent\'s box that comes back after the sacrificial Enter', () => {
  it('takes the first part back out of the box, types no more and enters nothing', async () => {
    const t = new FakeTerminal(claude({ start: 'gone-hint', family: 'powershell' }))
    const base = t.io()
    let drawn = false
    const io: SwitchIO = {
      ...base,
      write: (id, d) => {
        base.write(id, d)
        if (d === '\r' && !drawn) {
          drawn = true
          t.mode = 'agent'
          t.out += t.frame()
        }
      },
    }
    const line = `& { claude --resume ${ID} }`
    const typed = await typeAt(io, 't1', 'powershell', line, io.end('t1'))
    expect(typed.outcome).toBe('agent-alive')
    expect(t.writes).toContain(line.slice(0, ECHO_PROBE_CHARS))
    expect(t.writes).not.toContain(line.slice(ECHO_PROBE_CHARS))
    expect(t.writes.slice(-1)).toEqual(['\u0015'.repeat(20)])
    expect(t.writes.filter((w) => w === '\r')).toHaveLength(1)
  })

  // HOLD-C R8 backfill (accountSwitch.ts inTheBox :868): the probe in the box, and a gate that says its keys left nothing typed (the
  // real gate's left is empty once the shell's verified prompt comes after its keys, switchGate.ts typedNow): the box does not hold
  // exactly what the gate left, so it gets no clear, and the card names nothing as left.
  it('the probe in the box with nothing the gate left: no clear, and no left on the card', async () => {
    const t = new FakeTerminal(claude({ start: 'gone-hint', family: 'powershell' }))
    const base = t.io()
    const line = `& { claude --resume ${ID} }`
    let drawn = false
    const io: SwitchIO = {
      ...base,
      write: (id, d) => {
        base.write(id, d)
        if (d === '\r' && !drawn) {
          drawn = true
          t.mode = 'agent'
          t.out += t.frame()
        }
      },
    }
    const open = openGate(io, 't1')
    const gate: SwitchGate = {
      write: (kind, data, o) => open.write(kind, data, o),
      proveLaunch: (until) => open.proveLaunch(until),
      get wrote() { return open.wrote },
      get lastAt() { return open.lastAt },
      lastRefusal: null,
      typed: '',
      left: '',
    }
    const typed = await typeAtPrompt(io, 't1', 'powershell', line, io.end('t1'), Infinity, true, gate, {})
    expect(typed.outcome).toBe('unauthorized')
    expect(typed).not.toHaveProperty('left')
    expect(t.writes).toContain(line.slice(0, ECHO_PROBE_CHARS))
    expect(t.writes).not.toContain(CLEAR_BOX_KEYS)
  })
})
