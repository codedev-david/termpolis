// @vitest-environment node
//
// The usage-limit chooser's look at a terminal, main's side (src/main/limitLook.ts): what the
// screen shows, judged once, and where the agent Termpolis started there stands (R5). A limit
// counts only while that agent is live, and only once it has taken a turn (R4). The terminal is the
// scripted one of _switchTerminal.ts: a shell and the agent in it, each drawn as it draws itself.
import { describe, it, expect } from 'vitest'
import { FOREGROUND_GRACE_MS, SIGN_IN_FOOT_LINES, agentGone, agentOfLaunch, lookForLimit, noteEnteredLine, signsInByHand } from '../../src/main/limitLook'
import type { LiveStart } from '../../src/main/limitLook'
import type { SwitchIO } from '../../src/main/accountSwitch'
import { stopKind } from '../../src/shared/agentStatusDetector'
import { FakeTerminal, ID, RULE } from './_switchTerminal'
import type { TermScript } from './_switchTerminal'

const E = '\x1b'
const LIMIT = '  ⎿ \u00a0You\'ve hit your session limit · resets 3pm (America/New_York)'
/** A screen as ConPTY paints it: cleared, then each row at its place. */
const paint = (rows: string[]): string => `${E}[H${E}[2J` + rows.map((r, i) => `${E}[${i + 1};1H${r}`).join('')
const CLAUDE_LIMIT = paint(['❯ Build the login page.', LIMIT, '', RULE, '❯ ', RULE, '  ⏵⏵ bypass permissions on (shift+tab to cycle)'])

function setup(over: Partial<TermScript> = {}): { t: FakeTerminal; start: LiveStart } {
  const t = new FakeTerminal({ agent: 'claude', family: 'posix', start: 'idle', exit: 'hint', ...over })
  return { t, start: { at: t.launchedAt, commands: [t.launchLine()], agent: t.s.agent, time: 0 } }
}


describe('agentOfLaunch: an agent typed with its path or extension (MODELS-R1-1)', () => {
  it('reads claude.exe, codex.cmd and a full path as the agent they start', () => {
    expect(agentOfLaunch('claude.exe --model opus')).toBe('claude')
    expect(agentOfLaunch('C:\\tools\\codex.cmd -m gpt-5.6-sol')).toBe('codex')
    expect(agentOfLaunch('/usr/local/bin/agy')).toBe('agy')
    expect(agentOfLaunch('cd proj && C:\\Tools\\Claude.EXE --resume x')).toBe('claude')
    expect(agentOfLaunch("& { $env:CLAUDE_CONFIG_DIR = 'C:\\h\\.claude-b'; claude.exe --resume x }")).toBe('claude')
  })

  it('still reads a word that only ends like an agent, or a path through one, as none', () => {
    expect(agentOfLaunch('myclaude')).toBeNull()
    expect(agentOfLaunch('claude-code --help')).toBeNull()
    expect(agentOfLaunch('cat /usr/share/claude/notes.txt')).toBeNull()
    expect(agentOfLaunch('echo claude.exe')).toBeNull()
  })
})
describe('agentOfLaunch', () => {
  it('reads the agent a line starts, as Termpolis types it in each shell, or as typed by hand', () => {
    expect(agentOfLaunch('claude')).toBe('claude')
    expect(agentOfLaunch(`claude --model opus --session-id ${ID}`)).toBe('claude')
    expect(agentOfLaunch("export CLAUDE_CONFIG_DIR='/home/u/.claude-b' && claude --resume x")).toBe('claude')
    expect(agentOfLaunch('unset CLAUDE_CONFIG_DIR && claude')).toBe('claude')
    expect(agentOfLaunch("& { $env:CODEX_HOME = 'C:\\Users\\u\\.codex-b'; codex -m gpt-5.6-sol }")).toBe('codex')
    expect(agentOfLaunch('& { Remove-Item Env:CODEX_HOME -ErrorAction SilentlyContinue; codex }')).toBe('codex')
    expect(agentOfLaunch('set "CLAUDE_CONFIG_DIR=C:\\Users\\u\\.claude-b" && call claude')).toBe('claude')
    expect(agentOfLaunch('agy')).toBe('agy')
    expect(agentOfLaunch(`agy --conversation=${ID}`)).toBe('agy')
    expect(agentOfLaunch('cd app | codex')).toBe('codex')
  })

  it('reads no launch in a prompt or another command', () => {
    for (const line of ['ls', 'please run claude now', 'recall claude', 'claude, fix the test', 'codexes', '']) {
      expect(agentOfLaunch(line), line).toBeNull()
    }
  })
})

describe('lookForLimit', () => {
  it('reads nothing as counting with no agent started there', () => {
    const { t } = setup()
    t.out += CLAUDE_LIMIT
    expect(lookForLimit(t.io(), 't', undefined, 0)).toMatchObject({ agent: null, live: false, turned: false, startAt: null, words: null })
  })

  it('reads a live agent that has taken no turn yet, then one at work as having taken it', () => {
    const { t, start } = setup()
    expect(lookForLimit(t.io(), 't', start, 0)).toMatchObject({ agent: 'claude', live: true, turned: false, startAt: t.launchedAt })
    t.agentState = 'busy'
    t.out += t.frame()
    expect(lookForLimit(t.io(), 't', start, 0)).toMatchObject({ live: true, turned: true })
    t.agentState = 'idle'
    t.out += t.frame()
    // The turn stays taken.
    expect(lookForLimit(t.io(), 't', start, 0)).toMatchObject({ live: true, turned: true })
  })

  it("reads a limit on a live agent's screen, with the CLI's own words", () => {
    const { t, start } = setup()
    start.turned = true
    t.out += CLAUDE_LIMIT
    const seen = lookForLimit(t.io(), 't', start, 0)
    expect(stopKind(seen.status)).toBe('limit')
    expect(seen).toMatchObject({ live: true, turned: true, words: "You've hit your session limit · resets 3pm (America/New_York)" })
  })

  it('reads the agent gone at its exit hint, and keeps it gone whatever the screen shows after (R5)', () => {
    const { t, start } = setup()
    t.type('/exit')
    t.type('\r')
    expect(lookForLimit(t.io(), 't', start, 0)).toMatchObject({ live: false })
    expect(start.ended).toBe(true)
    // `cat` of a captured limit screen, in the shell: a limit on screen, the agent gone.
    t.out += CLAUDE_LIMIT
    const seen = lookForLimit(t.io(), 't', start, 0)
    expect(stopKind(seen.status)).toBe('limit')
    expect(seen.live).toBe(false)
  })

  it("reads the agent gone at its shell's prompt report, an exit that printed no hint", () => {
    const { t, start } = setup({ exit: 'no-hint' })
    t.type('/exit')
    t.type('\r')
    expect(lookForLimit(t.io(), 't', start, 0).live).toBe(false)
  })

  it('reads the shell back in the PTY\'s foreground as the agent gone, once past the moment it takes to start one', () => {
    const { t, start } = setup({ exit: 'no-hint', reports: false, foreground: true })
    t.type('/exit')
    t.type('\r')
    expect(agentGone(t.io(), 't', start, FOREGROUND_GRACE_MS - 1)).toBe(false)
    expect(agentGone(t.io(), 't', start, FOREGROUND_GRACE_MS)).toBe(true)
    // With no time recorded, the start is old.
    expect(agentGone(t.io(), 't', { ...start, time: undefined }, FOREGROUND_GRACE_MS)).toBe(true)
  })

  it('reads no exit from a hint printed before the agent was started, or one quoted above its box', () => {
    const { t } = setup()
    t.type('/exit')
    t.type('\r')
    // A new launch after the old one's hint, before it draws: the old hint is still at the foot.
    const at = t.out.length
    t.out += `claude --resume ${ID}\r\n`
    const next = { at, commands: [`claude --resume ${ID}`], agent: 'claude' as const, time: 0 }
    expect(agentGone(t.io(), 't', next, 0)).toBe(false)
    t.out += t.frame()
    t.mode = 'agent'
    expect(agentGone(t.io(), 't', next, 0)).toBe(false)
    const quoted = setup({ quoteHint: true })
    expect(lookForLimit(quoted.t.io(), 't', quoted.start, 0).live).toBe(true)
  })

  it("can't tell an exit with no hint in a shell that reports nothing, on Windows: the agent stays live", () => {
    // David's Git Bash, and a session with no turns, which Claude Code prints no hint for.
    const { t, start } = setup({ exit: 'no-hint', reports: false })
    t.type('/exit')
    t.type('\r')
    expect(lookForLimit(t.io(), 't', start, 0).live).toBe(true)
  })

  it('never reads a start of an agent it doesn\'t name for its hint', () => {
    // A shell that reports nothing: the hint is the only sign.
    const { t, start } = setup({ reports: false })
    t.type('/exit')
    t.type('\r')
    expect(agentGone(t.io(), 't', { ...start, agent: undefined }, 0)).toBe(false)
    expect(lookForLimit(t.io(), 't', { ...start, agent: undefined }, 0).agent).toBeNull()
  })
})

describe('noteEnteredLine', () => {
  it('starts a record for an agent typed at the shell, with none started there before', () => {
    const { t } = setup({ start: 'gone-quiet' })
    expect(noteEnteredLine(t.io(), 't', undefined, 'codex -m gpt-5.6-sol', 120, 7)).toEqual({ at: 120, commands: ['codex -m gpt-5.6-sol'], agent: 'codex', time: 7 })
    expect(noteEnteredLine(t.io(), 't', undefined, 'ls', 120, 7)).toBeNull()
  })

  it('counts a prompt entered in the live agent\'s box as a turn (R4), never a slash command', () => {
    const { t, start } = setup()
    expect(noteEnteredLine(t.io(), 't', start, '/model sonnet', 500, 0)).toBeNull()
    expect(start.turned).toBeUndefined()
    // A prompt that reads like a launch is a prompt while the agent runs.
    expect(noteEnteredLine(t.io(), 't', start, 'claude fix the login test', 500, 0)).toBeNull()
    expect(start).toMatchObject({ turned: true })
    expect(start.ended).toBeUndefined()
  })

  it('counts no turn where the agent shows no box (a question of its own in its place)', () => {
    const { t, start } = setup({ start: 'question' })
    expect(noteEnteredLine(t.io(), 't', start, 'y', 500, 0)).toBeNull()
    expect(start.turned).toBeUndefined()
  })

  it('starts a new record for an agent typed once the one before exited, and marks that one gone', () => {
    const { t, start } = setup()
    t.type('/exit')
    t.type('\r')
    const next = noteEnteredLine(t.io(), 't', start, `claude --resume ${ID}`, 900, 5)
    expect(next).toEqual({ at: 900, commands: [`claude --resume ${ID}`], agent: 'claude', time: 5 })
    expect(start.ended).toBe(true)
    // A command at the shell after it is nobody's turn.
    const other = setup()
    other.t.type('/exit')
    other.t.type('\r')
    expect(noteEnteredLine(other.t.io(), 't', other.start, 'git status', 900, 5)).toBeNull()
    expect(other.start).toMatchObject({ ended: true })
    expect(other.start.turned).toBeUndefined()
  })
})

// ── round 1 ────────────────────────────────────────────────────────────────────────────────

/** A terminal showing Claude Code at rest (a real frame: input box, no exit hint, no prompt report), on a
 *  platform that cannot tell the foreground process (Windows): atShell answers null. */
function windowsLike(): SwitchIO {
  const t = new FakeTerminal({ agent: 'claude', family: 'posix', start: 'idle', exit: 'hint' })
  return { ...t.io(), atShell: () => null }
}

describe('a live agent on a platform that cannot tell the foreground process', () => {
  it('is not read as exited once past the start grace (Windows reports no foreground)', () => {
    const io = windowsLike()
    const start: LiveStart = { at: 0, commands: ['claude'], agent: 'claude', time: 0, turned: true }
    const now = FOREGROUND_GRACE_MS + 7000
    expect(agentGone(io, 't1', start, now)).toBe(false)
    const seen = lookForLimit(io, 't1', start, now)
    expect(seen.live).toBe(true)
    expect(start.ended).toBeUndefined()
  })

  it('stays gone once an exit was seen, after its evidence has scrolled away: the next launch typed by hand starts a record', () => {
    const io = windowsLike()
    const start: LiveStart = { at: 0, commands: ['claude'], agent: 'claude', time: 0, turned: true, ended: true }
    expect(agentGone(io, 't1', start, 10_000)).toBe(true)
    const next = noteEnteredLine(io, 't1', start, 'claude', 500, 10_000)
    expect(next).toMatchObject({ at: 500, agent: 'claude', commands: ['claude'] })
  })
})

describe('where a turn began (R4): an old limit is not the answer to it', () => {
  const OLD = "You've hit your session limit · resets 3pm (America/New_York)"
  const screen = (words: string): string => paint(['❯ Build the login page.', `  ⎿ \u00a0${words}`, '', RULE, '❯ ', RULE, '  ⏵⏵ bypass permissions on (shift+tab to cycle)'])

  /** The terminal's output is `out`; its end is where output stands now. */
  function ioOver(out: { text: string }): SwitchIO {
    const t = new FakeTerminal({ agent: 'claude', family: 'posix', start: 'idle', exit: 'hint' })
    const base = t.io()
    return {
      ...base,
      output: () => ({ raw: out.text, end: out.text.length }),
      outputFrom: (_id, from) => out.text.slice(Math.max(0, from)),
      end: () => out.text.length,
      atShell: () => false,
    }
  }

  it('counts a limit printed after the turn began, and not one printed before it', () => {
    const out = { text: screen(OLD) }
    const io = ioOver(out)
    const start: LiveStart = { at: 0, commands: ['claude'], agent: 'claude', time: 0 }
    // The Enter that submits a prompt lands now; the CLI has not redrawn.
    expect(noteEnteredLine(io, 't1', start, 'continue', out.text.length, 1)).toBeNull()
    expect(start).toMatchObject({ turned: true, turnedAt: out.text.length })
    expect(lookForLimit(io, 't1', start, 1)).toMatchObject({ turned: false, words: OLD })
    out.text += screen(OLD)
    expect(lookForLimit(io, 't1', start, 2)).toMatchObject({ turned: true, words: OLD })
  })

  it('keeps a turn with no limit on screen a turn', () => {
    const io = ioOver({ text: '' })
    const start: LiveStart = { at: 0, commands: ['claude'], agent: 'claude', time: 0, turned: true, turnedAt: 0 }
    expect(lookForLimit(io, 't1', start, 1).turned).toBe(true)
  })

  // CHOOSER-R1-5 (K06): the words matched against what was printed since the turn began are the limit's first 40
  // letters. Anything else printed since is no redraw of the old limit.
  it('counts other text printed since the turn began as no redraw of the old limit', () => {
    const out = { text: screen(OLD) }
    const io = ioOver(out)
    const start: LiveStart = { at: 0, commands: ['claude'], agent: 'claude', time: 0 }
    noteEnteredLine(io, 't1', start, 'continue', out.text.length, 1)
    // Text with the letters of the old limit's start in it, but not its words.
    out.text += 'You asked your assistant to review the session now'
    expect(lookForLimit(io, 't1', start, 2)).toMatchObject({ turned: false, words: OLD })
  })

  // CHOOSER-R1-4: Codex 0.153's header says "model: loading" until it is up, with its box already drawn, and the
  // detector reads that as at work. The 45 real fresh-launch streams of the #36 runs latch a turn at 0.7 s that
  // way, before any prompt. A resumed conversation's old limit drawn after that would then count as fresh.
  it('does not take Codex\'s start-up "model: loading" for a turn, and takes the first real one', () => {
    const LOADING = ['╭──────────────────────────────────────────╮', '│ >_ OpenAI Codex (v0.153.4)               │', '│ model:     loading   /model to change    │', '╰──────────────────────────────────────────╯', '', '› Ask Codex to do anything', '', '  ? for shortcuts']
    const out = { text: paint(LOADING) }
    const io = ioOver(out)
    const start: LiveStart = { at: 0, commands: ['codex resume x'], agent: 'codex', time: 0 }
    expect(lookForLimit(io, 't1', start, 1)).toMatchObject({ live: true, turned: false })
    expect(start.turnedAt).toBeUndefined()
    // It is up, idle: still no turn.
    out.text += paint(['› Ask Codex to do anything', '', '  gpt-5.6-sol medium · ~/repo'])
    expect(lookForLimit(io, 't1', start, 2).turned).toBe(false)
    // The first turn the user takes.
    out.text += paint(['› go on', '• Working (3s • esc to interrupt)', '', '› Ask Codex to do anything', '', '  gpt-5.6-sol medium · ~/repo'])
    expect(lookForLimit(io, 't1', start, 3).turned).toBe(true)
    expect(start.turnedAt).toBe(out.text.length)
  })

  // F-R2-4 (P08, P09, C06): Codex 0.164 draws its composer while it still looks for the session ("Resuming session…"), and
  // the detector reads the row it draws there as at work. That is the same start-up as "model: loading": no prompt was taken,
  // so it is no turn, and the old limit its resumed session draws after is not a fresh one.
  it('does not take Codex\'s "Resuming session…" start-up for a turn either, and takes the first real one', () => {
    const RESUMING = ['  Resuming session…', '• Working (1s • esc to interrupt)', '', '› Ask Codex to do anything', '', '  gpt-5.6-sol medium · ~/repo']
    const out = { text: paint(RESUMING) }
    const io = ioOver(out)
    const start: LiveStart = { at: 0, commands: ['codex resume x'], agent: 'codex', time: 0 }
    expect(lookForLimit(io, 't1', start, 1)).toMatchObject({ live: true, turned: false })
    expect(start.turnedAt).toBeUndefined()
    // Up, with no such row any more: still no turn until the user takes one.
    out.text += paint(['› Ask Codex to do anything', '', '  gpt-5.6-sol medium · ~/repo'])
    expect(lookForLimit(io, 't1', start, 2).turned).toBe(false)
    out.text += paint(['› go on', '• Working (3s • esc to interrupt)', '', '› Ask Codex to do anything', '', '  gpt-5.6-sol medium · ~/repo'])
    expect(lookForLimit(io, 't1', start, 3).turned).toBe(true)
  })

  it('does not take either start-up of Claude Code or agy for anything but a turn at work', () => {
    // Only Codex's own start-up words are no turn; the same row on another agent's screen is work.
    for (const agent of ['claude', 'agy'] as const) {
      const io = ioOver({ text: paint(['  Resuming session…', '✻ Thinking… (3s · esc to interrupt)', '', RULE, '❯ ', RULE]) })
      const start: LiveStart = { at: 0, commands: [agent], agent, time: 0 }
      expect(lookForLimit(io, 't1', start, 1).turned, agent).toBe(true)
    }
  })

  it('still takes a turn at work from Claude Code and agy as before', () => {
    for (const agent of ['claude', 'agy'] as const) {
      // Even with the words Codex's loading screen uses in what it quoted: only Codex's own header means "starting".
      const io = ioOver({ text: paint(['● Resuming session… and model: loading are what Codex draws', '❯ go on', '✻ Thinking… (3s · esc to interrupt)', '', RULE, '❯ ', RULE]) })
      const start: LiveStart = { at: 0, commands: [agent], agent, time: 0 }
      expect(lookForLimit(io, 't1', start, 1).turned, agent).toBe(true)
    }
  })

  it('takes a turn seen at work from the look that saw it', () => {
    const out = { text: paint(['❯ go on', '✻ Thinking… (3s · esc to interrupt)', '', RULE, '❯ ', RULE]) }
    const io = ioOver(out)
    const start: LiveStart = { at: 0, commands: ['claude'], agent: 'claude', time: 0 }
    expect(lookForLimit(io, 't1', start, 1)).toMatchObject({ turned: true })
    expect(start.turnedAt).toBe(out.text.length)
    // A turn already begun keeps its place when it is seen at work again.
    const earlier = out.text.length
    out.text += paint(['❯ go on', '✻ Thinking… (9s · esc to interrupt)', '', RULE, '❯ ', RULE])
    lookForLimit(io, 't1', start, 2)
    expect(start.turnedAt).toBe(earlier)
  })

  it('has no turn in a start with none: a limit on screen is not counted, with or without words', () => {
    const out = { text: screen(OLD) }
    const start: LiveStart = { at: 0, commands: ['claude'], agent: 'claude', time: 0 }
    expect(lookForLimit(ioOver(out), 't1', start, 1)).toMatchObject({ turned: false, words: OLD })
  })

  it('matches the words in raw output by their letters and digits, through colour and cursor moves', () => {
    const out = { text: '' }
    const io = ioOver(out)
    const start: LiveStart = { at: 0, commands: ['claude'], agent: 'claude', time: 0, turned: true, turnedAt: 0 }
    out.text = `${E}[1;31m  ⎿ ${E}[0m${E}[2;5HYou've hit your ${E}[5;9Hsession limit · resets 3pm (America/New_York)${E}[H`
    out.text += screen(OLD)
    expect(lookForLimit(io, 't1', start, 1)).toMatchObject({ turned: true })
  })

  it('treats /resume and /continue typed in a live agent like a relaunch, and no other slash command', () => {
    const io = ioOver({ text: 'x'.repeat(50) })
    for (const line of ['/resume', '/continue', '/resume 3f2a']) {
      const start: LiveStart = { at: 5, commands: ['claude'], agent: 'claude', time: 1, turned: true, turnedAt: 9 }
      expect(noteEnteredLine(io, 't1', start, line, 77, 1234)).toBeNull()
      expect(start).toMatchObject({ turned: false, at: 77, time: 1234 })
      expect(start.turnedAt).toBeUndefined()
    }
    for (const line of ['/model', '/clear', '/resumed', '/exit']) {
      const start: LiveStart = { at: 5, commands: ['claude'], agent: 'claude', time: 1, turned: true, turnedAt: 9 }
      expect(noteEnteredLine(io, 't1', start, line, 77, 1234)).toBeNull()
      expect(start).toMatchObject({ turned: true, turnedAt: 9, at: 5 })
    }
  })

  it('leaves an agent that has exited, and a terminal with none, alone for /resume', () => {
    const io = ioOver({ text: '' })
    const gone: LiveStart = { at: 5, commands: ['claude'], agent: 'claude', time: 1, turned: true, ended: true }
    expect(noteEnteredLine(io, 't1', gone, '/resume', 77, 1234)).toBeNull()
    expect(gone).toMatchObject({ turned: true, at: 5 })
    expect(noteEnteredLine(io, 't1', undefined, '/resume', 77, 1234)).toBeNull()
  })
})

describe('a long launch line Git Bash on Windows echoes late (the CI run of 2026-11-07)', () => {
  const LINE = `unset CODEX_HOME && codex -c "developer_instructions='${'Termpolis project memory: saved background context exists. '.repeat(12)}'"`
  const report = `${E}]7;file://host/tmp/project\x07`
  const prompt = `${E}[32m\r\nrunner@host ${E}[35mUCRT64 ${E}[33m/tmp/project${E}[m\r\n$ `
  /** Bash at its prompt when the line is entered (at), one more prompt it prints before the echo, then the echo. */
  const BEFORE = `${report}${prompt}${E}[?2004h`
  const AFTER = `${E}[?2004l${report}${prompt}`
  function io(out: string): SwitchIO {
    return {
      output: () => ({ raw: out, end: out.length }),
      outputFrom: (_id, from) => out.slice(from),
      end: () => out.length,
      size: () => ({ cols: 98, rows: 36 }),
      write: () => undefined,
      sleep: async () => undefined,
      now: () => 0,
    }
  }
  const start: LiveStart = { at: BEFORE.length, commands: [LINE], agent: 'codex', time: 0 }

  it('is no exit at the prompt printed before the echo, in the moment the shell takes to start the agent', () => {
    expect(agentGone(io(BEFORE + AFTER), 't', start, FOREGROUND_GRACE_MS - 1)).toBe(false)
    // Past it, a prompt and nothing more is the shell back: the line never ran.
    expect(agentGone(io(BEFORE + AFTER), 't', start, FOREGROUND_GRACE_MS)).toBe(true)
  })

  it('is no exit with the line half echoed, at any moment', () => {
    for (const cut of [40, 100, LINE.length - 5]) {
      expect(agentGone(io(BEFORE + AFTER + LINE.slice(0, cut)), 't', start, FOREGROUND_GRACE_MS * 10)).toBe(false)
    }
    expect(agentGone(io(BEFORE + AFTER + LINE + '\r\n'), 't', start, FOREGROUND_GRACE_MS * 10)).toBe(false)
  })

  it('still reads an agent that printed something and exited in that moment as gone', () => {
    expect(agentGone(io(`${BEFORE}${LINE}\r\nError: no such model${AFTER}`), 't', start, 0)).toBe(true)
  })

  it('reads a prompt that only ends like the line, or like a line too short to tell, as the shell back', () => {
    expect(agentGone(io(BEFORE + AFTER + LINE.slice(0, 20)), 't', start, FOREGROUND_GRACE_MS)).toBe(true)
    const brief: LiveStart = { ...start, commands: ['codex -m o3'] }
    expect(agentGone(io(BEFORE + AFTER + 'codex -m'), 't', brief, FOREGROUND_GRACE_MS)).toBe(true)
    // The line's head twice, the second time not followed by the rest of it.
    expect(agentGone(io(BEFORE + AFTER + LINE.slice(0, 40) + ' ' + LINE.slice(0, 30) + 'zzz'), 't', start, FOREGROUND_GRACE_MS)).toBe(true)
  })
})

describe('lookForLimit: a sign-in that ran out during a turn (1.64.7)', () => {
  const EXPIRED = '  ⎿  API Error: 401 OAuth token has expired · Please run /login'
  const CLAUDE_EXPIRED = paint(['❯ Build the login page.', EXPIRED, '', RULE, '❯ ', RULE, '  ⏵⏵ bypass permissions on (shift+tab to cycle)'])

  it('says signIn for "Please run /login" printed after the turn began', () => {
    const { t, start } = setup()
    t.agentState = 'busy'
    t.out += t.frame()
    expect(lookForLimit(t.io(), 't', start, 0).signIn).toBeUndefined()
    t.agentState = 'idle'
    t.out += CLAUDE_EXPIRED
    expect(lookForLimit(t.io(), 't', start, 0)).toMatchObject({ live: true, turned: true, signIn: true })
  })

  it('says nothing for one drawn before any turn: the old screen of a resumed conversation (SWITCH-R1 H)', () => {
    const { t, start } = setup()
    t.out += CLAUDE_EXPIRED
    expect(lookForLimit(t.io(), 't', start, 0).signIn).toBeUndefined()
  })

  it('says nothing for one still on screen but printed before the turn that is on now', () => {
    const { t, start } = setup()
    t.out += CLAUDE_EXPIRED
    const io = t.io()
    // A turn began after the old words were drawn; since then only a cursor move, which leaves them on screen.
    const turnedStart: LiveStart = { ...start, turned: true, turnedAt: io.end('t') }
    t.out += `${E}[5;3H`
    expect(lookForLimit(t.io(), 't', turnedStart, 0)).toMatchObject({ live: true })
    expect(lookForLimit(t.io(), 't', turnedStart, 0).signIn).toBeUndefined()
    // The same words printed again since the turn are this turn's.
    t.out += CLAUDE_EXPIRED
    expect(lookForLimit(t.io(), 't', turnedStart, 0).signIn).toBe(true)
  })

  it('says nothing for the words quoted in what the agent shows: mid-line, above the foot, or while it is at work', () => {
    const quoted = (body: string[]) => paint(['❯ Show me the sign-in code.', ...body, '', RULE, '❯ ', RULE, '  ⏵⏵ bypass permissions on (shift+tab to cycle)'])
    // A file line that only quotes the words, at the foot.
    let { t, start } = setup()
    t.agentState = 'busy'
    t.out += t.frame()
    lookForLimit(t.io(), 't', start, 0)
    t.agentState = 'idle'
    t.out += quoted(['  42  // the CLI says "Please run /login" under a failed answer (limitLook.ts)'])
    expect(lookForLimit(t.io(), 't', start, 0).signIn).toBeUndefined()
    // The words ending a line, but far above the foot: part of a long reply.
    ;({ t, start } = setup())
    t.agentState = 'busy'
    t.out += t.frame()
    lookForLimit(t.io(), 't', start, 0)
    t.agentState = 'idle'
    t.out += quoted(['  ⎿  API Error: 401 · Please run /login', ...Array.from({ length: SIGN_IN_FOOT_LINES }, (_, i) => `  line ${i}`)])
    expect(lookForLimit(t.io(), 't', start, 0).signIn).toBeUndefined()
  })

  it('says nothing while the agent is still at work, and says it once it stops there', () => {
    const { t, start } = setup()
    t.agentState = 'busy'
    t.out += t.frame()
    lookForLimit(t.io(), 't', start, 0)
    // The words at the foot, and the agent still at work under them (it retries, or goes on with the next step).
    t.out += paint(['❯ Build the login page.', EXPIRED, '', '✻ Thinking… (2s · esc to interrupt)', '', RULE, '❯ ', RULE, '  ⏵⏵ bypass permissions on (shift+tab to cycle)'])
    expect(lookForLimit(t.io(), 't', start, 0)).toMatchObject({ live: true, status: { status: 'working' } })
    expect(lookForLimit(t.io(), 't', start, 0).signIn).toBeUndefined()
    t.agentState = 'idle'
    t.out += CLAUDE_EXPIRED
    expect(lookForLimit(t.io(), 't', start, 0).signIn).toBe(true)
  })

  it("says nothing for Claude Code's sign-in screen: the CLI never opens it by itself mid-session, only a /login the user ran does (review V2)", () => {
    const { t, start } = setup()
    t.agentState = 'busy'
    t.out += t.frame()
    lookForLimit(t.io(), 't', start, 0)
    t.agentState = 'idle'
    // `/lo` and Enter on the CLI's suggestion: main saw only `/lo`, and even a line it never saw brings no sheet over the screen.
    t.out += paint([' Claude Code can be used with your Claude subscription or billed based on API usage.', '', ' Select login method:', '', ' ❯ 1. Claude account with subscription · Pro, Max, Team, or Enterprise', '   2. Anthropic Console account · API usage billing'])
    expect(lookForLimit(t.io(), 't', start, 0).signIn).toBeUndefined()
    t.out += paint([' Paste code here if prompted >'])
    expect(lookForLimit(t.io(), 't', start, 0).signIn).toBeUndefined()
  })

  /** A Claude terminal that took a turn and is idle again, with `rows` drawn since. */
  const after = (rows: string[], agent: 'claude' | 'codex' = 'claude') => {
    const { t, start } = setup({ agent })
    t.agentState = 'busy'
    t.out += t.frame()
    lookForLimit(t.io(), 't', start, 0)
    t.agentState = 'idle'
    t.out += paint(rows)
    return lookForLimit(t.io(), 't', start, 0).signIn
  }
  const BOX = ['', RULE, '❯ ', RULE, '  ⏵⏵ bypass permissions on (shift+tab to cycle)']

  it("says it for the 401 error Claude Code wraps at the terminal's width, \"/login\" on a row of its own", () => {
    expect(after(['❯ Build the login page.', '  ⎿  API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth', '     authentication is currently not supported."}} · Please run', '     /login', ...BOX])).toBe(true)
    expect(after(['❯ Build the login page.', '  ⎿  API Error: 401 {"type":"error","error":{"type":"authentication_error"}} ·', '     Please run /login', ...BOX])).toBe(true)
    expect(after(['❯ hi', '● Invalid API key · Please run /login', ...BOX])).toBe(true)
  })

  it('says nothing for a reply that quotes the sign-in words with the input box up, or a line that only ends in them', () => {
    // Claude's idle reply, quoting the sign-in screen's words (a session working on this very code).
    expect(after(['❯ What does the sheet look for?', '● It looks for these words:', '', '  Select login method:', '  Paste code here if prompted >', ...BOX])).toBeUndefined()
    // The footer's words in a reply, above the box: only the footer under it counts.
    expect(after(['❯ What does the footer say?', '● It says: Not logged in · Run /login', ...BOX])).toBeUndefined()
    // A listing row that ends in the words, in no error block of the CLI's.
    expect(after(['❯ Show me the test.', '● Here it is:', '', '  41  const EXPIRED =', '  42    "Please run /login"', ...BOX])).toBeUndefined()
    expect(after(['❯ Show me the test.', '● Here it is:', '', '  42  // ends "Please run /login"', ...BOX])).toBeUndefined()
    // The words in the middle of a block, more of it under them.
    expect(after(['❯ hi', '  ⎿  Invalid API key · Please run /login', '     and some more of the same block', ...BOX])).toBeUndefined()
  })

  it("says it for Claude Code's footer under its box once a turn ran out of sign-in, as the CLI draws it (lower case, review V3)", () => {
    expect(after(['❯ hi', '● Done.', '', RULE, '❯ ', RULE, '  ? for shortcuts      Not logged in · run /login'])).toBe(true)
    expect(after(['❯ hi', '● Done.', '', RULE, '❯ ', RULE, '  ? for shortcuts      Not logged in · Run /login'])).toBe(true)
    expect(after(['❯ hi', '● Done.', '', RULE, '❯ ', RULE, '  Login expired · Run /login to sign in again, or re-authenticate your Anthropic profile'])).toBe(true)
    // The footer's words typed into the box are no footer.
    expect(after(['❯ hi', '● Done.', '', RULE, '❯ Not logged in · run /login', RULE, '  ? for shortcuts'])).toBeUndefined()
  })

  it('says nothing for an old error block that a newer reply sits under, though the reply quotes its words (review V4)', () => {
    const { t, start } = setup()
    t.agentState = 'busy'
    t.out += t.frame()
    lookForLimit(t.io(), 't', start, 0)
    t.agentState = 'idle'
    t.out += CLAUDE_EXPIRED
    expect(lookForLimit(t.io(), 't', start, 0).signIn).toBe(true)
    // Signed in and relaunched: the resumed transcript shows the old error, and a new turn's short reply quotes it.
    const again = setup()
    again.t.out += paint(['❯ Build the login page.', EXPIRED, '', RULE, '❯ ', RULE])
    again.t.agentState = 'busy'
    again.t.out += again.t.frame()
    lookForLimit(again.t.io(), 't', again.start, 0)
    again.t.agentState = 'idle'
    again.t.out += paint(['❯ Build the login page.', EXPIRED, '', '❯ why did it say Please run /login?', '● Your sign-in had run out. It said: Please run /login', '', '❯ ok', '● Fine.', ...BOX])
    expect(lookForLimit(again.t.io(), 't', again.start, 0).signIn).toBeUndefined()
    // A newer error under a reply, in the same block: the last head's.
    expect(after(['❯ hi', '● Let me look.', '  ⎿  OAuth token revoked · Please run /login', ...BOX])).toBe(true)
  })

  it('says it with lines of a todo list or a tall box between the error and the foot of the screen (S2)', () => {
    const todo = Array.from({ length: SIGN_IN_FOOT_LINES }, (_, i) => `x line ${i}`)
    expect(after(['❯ hi', '  ⎿  Login expired · Please run /login', '', '', ...BOX.slice(1, 3), ...todo.map(() => '  '), ...BOX.slice(3)])).toBe(true)
  })

  it('says it for Codex when its access ran out mid-session, and not for the words quoted in a reply', () => {
    const composer = ['', '› ', '', '  100% context left · ? for shortcuts']
    expect(after(['› Fix the test.', '', '■ Your access token could not be refreshed because your refresh', '  token has expired. Please log out and sign in again.', ...composer], 'codex')).toBe(true)
    expect(after(['› Fix the test.', '', '■ Your access token could not be refreshed. Please log out and sign in again.', ...composer], 'codex')).toBe(true)
    expect(after(['› Fix the test.', '', '• Your access token could not be refreshed, it said.', ...composer], 'codex')).toBeUndefined()
    expect(after(['› Fix the test.', '', '■ Your authentication session could not be refreshed automatically.', '  Please log out and sign in again.', ...composer], 'codex')).toBe(true)
    // The words in a diff or a file shown, with a reply under it: the last block is the reply's.
    expect(after(['› Fix the test.', '', '• Edited src/main/limitLook.ts', '  91 // "Your access token could not be refreshed …"', '  92 // ending "… sign in again."', '', '• Done.', ...composer], 'codex')).toBeUndefined()
    // Quoted in the middle of a reply, more of it under: the words do not lead the block.
    expect(after(['› Fix the test.', '', '• The CLI says: Your access token could not be refreshed. Please sign in again.', ...composer], 'codex')).toBeUndefined()
  })

  it('says nothing for the sign-in screen a /login typed by hand brings up: the sign-in is the user\'s own', () => {
    const { t, start } = setup()
    t.agentState = 'busy'
    t.out += t.frame()
    lookForLimit(t.io(), 't', start, 0)
    t.agentState = 'idle'
    t.out += t.frame()
    expect(noteEnteredLine(t.io(), 't', start, '/login', t.io().end('t'), 0)).toBeNull()
    expect(start).toMatchObject({ turned: false })
    t.out += paint([' Claude Code can be used with your Claude subscription or billed based on API usage.', '', ' Select login method:', '', ' ❯ 1. Claude account with subscription · Pro, Max, Team, or Enterprise', '   2. Anthropic Console account · API usage billing'])
    expect(lookForLimit(t.io(), 't', start, 0).signIn).toBeUndefined()
    // Codex's /logout, the same.
    const codex = setup({ agent: 'codex' })
    codex.start.turned = true
    codex.start.turnedAt = 0
    expect(noteEnteredLine(codex.t.io(), 't', codex.start, '/logout', 10, 0)).toBeNull()
    expect(codex.start.turnedAt).toBeUndefined()
  })

  it("reads a /login or /logout cut short for the CLI's completion, or recalled from its history, as the user's own (review V2)", () => {
    for (const line of ['/login', '/logout', '/lo', '/log', '/logi', '/logo', '/LOGIN', '/login --console']) expect(signsInByHand(line)).toBe(true)
    for (const line of ['', '/l', '/model', '/loop', '/logs', 'login', 'Fix the login page']) expect(signsInByHand(line)).toBe(false)
    const { t, start } = setup()
    start.turned = true
    start.turnedAt = 0
    expect(noteEnteredLine(t.io(), 't', start, '/lo', 10, 0)).toBeNull()
    expect(start.turnedAt).toBeUndefined()
  })

  it("says it under Claude Code's line at a turn's end, a failed turn's too (review R1)", () => {
    expect(after(['❯ Build the login page.', EXPIRED, '', '✻ Crunched for 0s · done 1:21 AM', ...BOX])).toBe(true)
    expect(after(['❯ Build the login page.', EXPIRED, '', '✻ Worked for 12s · done 1:21 AM, and a long row a narrow screen', '  wraps', ...BOX])).toBe(true)
    // The line alone, under a reply that only quotes the words: nothing.
    expect(after(['❯ hi', '● It says: Please run /login. Shall I?', '', '✻ Crunched for 0s · done 1:21 AM', ...BOX])).toBeUndefined()
  })

  it('says nothing once the agent has exited, nor for agy', () => {
    const { t, start } = setup()
    t.agentState = 'busy'
    t.out += t.frame()
    lookForLimit(t.io(), 't', start, 0)
    t.out += CLAUDE_EXPIRED
    expect(lookForLimit(t.io(), 't', { ...start, ended: true }, 0).signIn).toBeUndefined()
    expect(lookForLimit(t.io(), 't', { ...start, agent: 'agy' }, 0).signIn).toBeUndefined()
  })
})
