// @vitest-environment node
//
// HOLD-C (signoff-decisions.md, 2026-11-28): the switch, its Codex fallback, agy's switch and the limit look treat an agent as
// gone, and type at the shell, only on positive evidence: the OS says only the shell is left (shellAlone), or the shell's own
// prompt report arrives after the agent's start record (after its prompt before the start). Silence, a repaint, a footer or a
// closing rule not drawn yet, a lost launch echo and a second look are never an exit: without evidence the switch types
// nothing ("unknown-exit"), and the limit look keeps the agent live. The probes are Codex R3's and Opus R3's (holdb review 3).
import { describe, it, expect, beforeEach } from 'vitest'
import { EXIT_CONFIRM_MS, HINT_GRACE_MS, _resetSwitchLocksForTest, atIdleBox, exitConfirmed, liveness, livenessNow, runAccountSwitch as runAccountSwitchRaw } from '../../src/main/accountSwitch'
import type { SwitchContext, SwitchIO } from '../../src/main/accountSwitch'
import { lookForLimit, noteEnteredLine } from '../../src/main/limitLook'
import type { LiveStart } from '../../src/main/limitLook'
import { LINE_CLEAR } from '../../src/shared/accountSwitch'
import type { SwitchOutcome } from '../../src/shared/accountSwitch'
import type { AccountAgent, AgentAccount } from '../../src/shared/agentAccounts'
import limits from '../fixtures/agentScreensLimit.json'
import inputScreens from '../fixtures/agentScreensInput.json'
import agentScreens from '../fixtures/agentScreens.json'
import { AGENT_CLAIM, FakeTerminal, ID, arm, holderOf, launchWriteOf, promptStateOf, proofViewOf } from './_switchTerminal'
import { HOOKED_MARK } from '../../src/main/shellIntegration'
import { QUIET_MS } from '../../src/main/switchGate'
// The IO a switch is given is armed, as main's is (accountsIpc.ts): its writer only the gate reaches (HOLD-C R5 H5-5).
const runAccountSwitch: typeof runAccountSwitchRaw = (req, ctx) => runAccountSwitchRaw(req, { ...ctx, io: arm(ctx.io) })

const E = '\x1b'
const REPORT = `${E}]7;file://host/tmp/project\x07`
const PS_REPORT = `${E}]9;9;C:\\repo\x07`
const WIPE = `${E}[H${E}[2J`
const RULE = '─'.repeat(20)
/** Claude Code's first frame caught half drawn at the shell's first prompt: its box, and no closing rule under it yet. */
const PARTIAL = REPORT + '$ \r\n' + WIPE + 'Claude Code\r\n' + RULE + '\r\n❯ '
/** A prompt of the person's own drawn like a box (powerlevel10k's ruler over its ❯), with a clock under it. */
const RULED_SHELL = REPORT + WIPE + RULE + '\r\n❯ \x1b7\r\n12:00:00\x1b8'
const NEW_ID = '00000000-0000-4000-8000-000000000000'

const TARGET: AgentAccount = { id: 'g2', agent: 'claude', label: 'work', profile: null, autoOffer: true, order: 1, connect: false, origin: 'label', links: [] }
const CODEX_TARGET: AgentAccount = { id: 'b', agent: 'codex', label: 'work', profile: 'C:\\work', autoOffer: true, order: 1, connect: true, origin: 'created', links: [] }

interface Probe {
  io: SwitchIO
  keys: string[]
  sleeps: number[]
}

/** A terminal whose output is `initial`, which `repaint` changes at each sleep (the clock moved by it): what is typed goes nowhere. */
function probe(initial: string, repaint: (raw: string, now: number) => string = (raw) => raw, cols = 120, rows = 30): Probe {
  let raw = initial
  let now = 0
  const keys: string[] = []
  const sleeps: number[] = []
  const launch = launchWriteOf(initial)
  const io: SwitchIO = {
    output: () => ({ raw, end: raw.length }),
    outputFrom: (_id, at) => raw.slice(at),
    end: () => raw.length,
    // main's record of the last write but the switch's (1.63.4): the launch line's Enter, where the probe starts with one.
    lastWrite: () => launch,
    size: () => ({ cols, rows }),
    write: (_id, key) => { keys.push(key) },
    sleep: async (ms) => {
      sleeps.push(ms)
      now += ms
      raw = repaint(raw, now)
    },
    now: () => now,
    // The verified marks' state, as the filter keeps it (HOLD-C R5 H5-1W/U (b)).
    promptState: () => promptStateOf(raw),
  }
  return { io, keys, sleeps }
}

/** `io` with the OS's word, given both ways main asks it: shellAlone and inputHolder (HOLD-C R5). */
function withOs(io: SwitchIO, alone: boolean): SwitchIO {
  return { ...io, shellAlone: async () => alone, inputHolder: async () => holderOf(alone), agentProof: () => proofViewOf([AGENT_CLAIM]) }
}

function switchOf(io: SwitchIO, agent: AccountAgent = 'claude', start: SwitchContext['start'] = { at: 0, commands: [agent] }): Promise<SwitchOutcome> {
  return runAccountSwitch({ terminalId: 'probe', targetId: TARGET.id, shellType: 'gitbash' }, {
    io, agent, start, target: agent === 'codex' ? CODEX_TARGET : TARGET, newSessionId: () => NEW_ID, record: () => {},
  })
}

/** Nothing was typed at the shell's prompt: no line clear, and no Enter. */
function typedNothingAtPrompt(keys: readonly string[]): void {
  expect(keys).not.toContain(LINE_CLEAR.posix)
  expect(keys).not.toContain('\r')
}

beforeEach(() => _resetSwitchLocksForTest())

describe('Codex R3 MAJOR (accountSwitch.ts:357): a frame caught half drawn at the first prompt is no exit', () => {
  it('a closing rule drawn 1.1 s late leads to no typing at the prompt, and no second look', async () => {
    const p = probe(PARTIAL, (raw, now) => (now >= 1100 && raw === PARTIAL ? raw + '\r\n' + RULE : raw))
    await switchOf(p.io)
    typedNothingAtPrompt(p.keys)
    expect(p.sleeps).not.toContain(1000)
  })

  it('a frame repainted as "Loading workspace…" is unknown, and nothing is typed', async () => {
    const p = probe(PARTIAL, (raw) => (raw === PARTIAL ? raw + WIPE + 'Loading workspace…' : raw))
    expect(await switchOf(p.io)).toEqual({ kind: 'unknown-exit' })
    expect(p.keys).toEqual([])
  })
})

describe('Codex R3 MINOR (accountSwitch.ts:458): what changes between two looks is no exit', () => {
  it('a frame cleared and drawn again leads to no typing at the prompt', async () => {
    const p = probe(PARTIAL, (raw, now) => (now === 1000 ? raw + WIPE : raw + 'Claude Code\r\n' + RULE + '\r\n❯ \r\n' + RULE))
    const outcome = await switchOf(p.io)
    typedNothingAtPrompt(p.keys)
    expect(outcome.kind).not.toBe('switched')
    expect(p.sleeps).not.toContain(1000)
  })

  it('a ruled prompt whose clock ticks, its first report the only one since the start, leads to no typing at the prompt', async () => {
    let tick = 0
    const p = probe(RULED_SHELL, (raw) => raw + `\x1b7${E}[2;1H12:00:0${++tick % 10}\x1b8`)
    const outcome = await switchOf(p.io)
    typedNothingAtPrompt(p.keys)
    expect(['switched', 'fresh']).not.toContain(outcome.kind)
  })
})

describe('Opus R3-3: a boxed clock prompt', () => {
  /** The shell's prompt, then the agent's line, its frame, its exit, and the shell's ruled prompt with its clock. */
  const before = REPORT + '$ ' + HOOKED_MARK
  // The clock is part of the prompt, before its mark (HOLD-C R5: the mark ends the prompt); its ticks only move the cursor.
  const exited = before + 'claude\r\n' + WIPE + 'Claude Code\r\n' + RULE + '\r\n❯ \r\n' + RULE + '\r\n' + '\r\nGoodbye!\r\n' + RULED_SHELL + HOOKED_MARK

  it.each([false, true])('reads the shell back where its report came after the agent ran and the OS sees only the shell (the clock ticking: %s), and types the relaunch', async (ticks) => {
    // The clock ticks once a second, so the output goes quiet between ticks for the quiet spell every shell key waits for (H7-1 (e)).
    let second = 0
    const p = probe(exited, (raw, now) => (ticks && Math.floor(now / 1000) !== second ? raw + `\x1b7${E}[2;1H12:00:0${(second = Math.floor(now / 1000)) % 10}\x1b8` : raw))
    // The agent seen running since its start (main's limit look sets seenUpAt): only then is the OS's "only the shell" its exit (HOLD-C R4, F4).
    await switchOf(withOs(p.io, true), 'claude', { at: before.length, commands: ['claude'], seenUpAt: 0 })
    // The line is proven empty: its first key is the Enter, and no line clear is ever typed (1.63.4).
    expect(p.keys[0]).toBe('\r')
    expect(p.keys.some((k) => k.includes(LINE_CLEAR.posix))).toBe(false)
    expect(p.keys).not.toContain('/exit')
  })

  // HOLD-C R3, H3-1: the report alone authorizes no key where what follows it is drawn like the agent's box, as a frame the agent
  // drew after the report would be. With no word from the OS the ruled prompt gets nothing: safe, the user switches by hand.
  it.each([false, true])('types nothing at it on the report alone, with no word from the OS (the clock ticking: %s)', async (ticks) => {
    let tick = 0
    const p = probe(exited, (raw) => (ticks ? raw + `\x1b7${E}[2;1H12:00:0${++tick % 10}\x1b8` : raw))
    const outcome = await switchOf(p.io, 'claude', { at: before.length, commands: ['claude'] })
    typedNothingAtPrompt(p.keys)
    expect(['switched', 'fresh']).not.toContain(outcome.kind)
  })
})

describe('Codex R3 MAJOR (accountSwitch.ts:971): the Codex fallback types only where the shell is proven back', () => {
  it('Codex that says "No saved session found with ID" and stays up is sent no Enter, and the switch says Codex didn\'t confirm it exited', async () => {
    const t = new FakeTerminal({ agent: 'codex', family: 'powershell', start: 'idle', exit: 'hint', relaunch: ['box'] })
    const base = t.io()
    let errorAt: number | undefined
    const writesWhileLive: string[] = []
    const io: SwitchIO = {
      ...base,
      write: (id, key) => {
        if (errorAt !== undefined) writesWhileLive.push(key)
        base.write(id, key)
        if (key === '\r' && errorAt === undefined && t.ran.some((line) => line.includes(' resume '))) {
          t.out += '\r\nNo saved session found with ID 123\r\n'
          errorAt = t.out.length
        }
      },
    }
    const outcome = await runAccountSwitch({ terminalId: 't1', targetId: CODEX_TARGET.id, shellType: 'powershell' }, {
      io, agent: 'codex', start: { at: t.launchedAt, commands: [t.launchLine()] }, target: CODEX_TARGET, newSessionId: () => NEW_ID, record: () => {},
    })
    expect(errorAt).toBeDefined()
    expect(writesWhileLive).not.toContain('\r')
    // HOLD-C R1 F1: nothing proves it exited, so it is not "the shell is at its prompt"; and the resume line was typed, so it is
    // exit-unconfirmed ("typed nothing more"), never unknown-exit's "typed nothing" (HOLD-C R1 residual). The OS saw Codex run, as
    // its /quit needs (HOLD-C R3, H3-1), and still sees it.
    expect(outcome).toEqual({ kind: 'exit-unconfirmed', osSees: true, relaunched: true })
  })

  /** A Codex that answers its resume line "No saved session found", then quits or stays: the OS's word decides (HOLD-C R5: with the
   *  shell's verified mark, which a shell of Termpolis's prints). */
  async function notFoundOnOs(quits: 'now' | 'later' | false): Promise<{ outcome: Awaited<ReturnType<typeof runAccountSwitch>>; t: FakeTerminal; writesAfter: string[] }> {
    const t = new FakeTerminal({ agent: 'codex', family: 'powershell', reports: true, os: 'tells', start: 'idle', exit: 'hint', relaunch: ['box'] })
    const base = t.io()
    let said = false
    const writesAfter: string[] = []
    const io: SwitchIO = {
      ...base,
      write: (id, key) => {
        if (said) writesAfter.push(key)
        base.write(id, key)
        if (key === '\r' && !said && t.ran.some((line) => line.includes(' resume '))) {
          said = true
          t.out += '\r\nNo saved session found with ID 123\r\n'
          if (quits === 'now') {
            t.mode = 'shell'
            t.goneAt = t.clock
            t.out += t.prompt()
          }
          if (quits === 'later') {
            t.goneAt = t.clock + 3000
            t.late = { at: t.goneAt, text: t.prompt(), mode: 'shell' }
          }
        }
      },
    }
    const outcome = await runAccountSwitch({ terminalId: 't1', targetId: CODEX_TARGET.id, shellType: 'powershell' }, {
      io, agent: 'codex', start: { at: t.launchedAt, commands: [t.launchLine()] }, target: CODEX_TARGET, newSessionId: () => NEW_ID, record: () => {},
    })
    return { outcome, t, writesAfter }
  }

  it.each(['now', 'later'] as const)('Codex that says it found no session and quits (%s) is read back on the OS\'s word and the shell\'s mark: a new session in place', async (when) => {
    const { outcome, writesAfter } = await notFoundOnOs(when)
    expect(outcome).toMatchObject({ kind: 'fresh', why: 'not-found' })
    expect(writesAfter).toContain('\r')
  })

  it('Codex that says it found no session and stays up, with the OS saying so, is sent nothing more', async () => {
    const { outcome, writesAfter } = await notFoundOnOs(false)
    expect(outcome).toEqual({ kind: 'exit-unconfirmed', osSees: true, relaunched: true })
    expect(writesAfter).toEqual([])
  })
})

// HOLD-C R1 F1: resume-not-found's card says the shell is at its prompt, and a swarm restart answers it with "it has exited" on
// its own, so it is said only where the shell is proven back: wherever the "can't see the conversation" line shows and nothing
// proves the program that printed it is gone, the switch ends with nothing typed after it. The resume line was typed, so that is
// exit-unconfirmed ("typed nothing more"), never unknown-exit ("typed nothing"): HOLD-C R1 residual.
describe('HOLD-C R1 F1: resume-not-found only where the shell is proven back', () => {
  /** A terminal whose relaunch prints `words` on the Enter of the line that holds `on`, and stays up (no box, no prompt). */
  function staysUp(agent: AccountAgent, on: (line: string) => boolean, words: string, over: Partial<ConstructorParameters<typeof FakeTerminal>[0]> = {}): { t: FakeTerminal; io: SwitchIO; writesAfter: string[]; said: () => boolean } {
    const t = new FakeTerminal({ agent, family: 'powershell', reports: true, os: 'tells', start: 'idle', exit: 'hint', relaunch: ['nothing'], ...over })
    const base = t.io()
    let said = false
    const writesAfter: string[] = []
    const io: SwitchIO = {
      ...base,
      write: (id, key) => {
        if (said) writesAfter.push(key)
        base.write(id, key)
        if (key === '\r' && !said && on(t.ran[t.ran.length - 1] ?? '')) {
          said = true
          t.mode = 'agent'
          t.out += `\r\n${words}\r\n`
        }
      },
    }
    return { t, io, writesAfter, said: () => said }
  }

  it('Claude Code that prints "No conversation found" and is still running, the OS saying so, is exit-unconfirmed with nothing more typed', async () => {
    const s = staysUp('claude', (line) => line.includes('--resume'), `No conversation found with session ID: ${NEW_ID}`)
    const outcome = await runAccountSwitch({ terminalId: 't1', targetId: TARGET.id, shellType: 'powershell' }, {
      io: s.io, agent: 'claude', start: { at: s.t.launchedAt, commands: [s.t.launchLine()] }, target: TARGET, newSessionId: () => NEW_ID, record: () => {},
    })
    expect(s.said()).toBe(true)
    expect(outcome).toEqual({ kind: 'exit-unconfirmed', osSees: true, relaunched: true })
    expect(s.writesAfter).toEqual([])
  })

  it('Claude Code that prints it and goes, the OS saying the shell is alone, is still resume-not-found', async () => {
    const s = staysUp('claude', (line) => line.includes('--resume'), `No conversation found with session ID: ${NEW_ID}`)
    const write = s.io.write
    s.io.write = (id, key) => {
      const before = s.said()
      write(id, key)
      if (!before && s.said()) s.t.mode = 'shell'
    }
    const outcome = await runAccountSwitch({ terminalId: 't1', targetId: TARGET.id, shellType: 'powershell' }, {
      io: s.io, agent: 'claude', start: { at: s.t.launchedAt, commands: [s.t.launchLine()] }, target: TARGET, newSessionId: () => NEW_ID, record: () => {},
    })
    expect(outcome).toEqual({ kind: 'resume-not-found' })
  })

  it('Codex whose new session in place says it too and stays up is exit-unconfirmed, with nothing typed after it', async () => {
    // The resume line's "No saved session found" ends at the shell's prompt (FakeTerminal's 'not-found'); the new session's line
    // gets the same words, and that Codex stays.
    const s = staysUp('codex', (line) => line.includes('codex') && !line.includes(' resume '), 'No saved session found with ID 123', { relaunch: ['not-found', 'nothing'], reports: true })
    const outcome = await runAccountSwitch({ terminalId: 't1', targetId: CODEX_TARGET.id, shellType: 'powershell' }, {
      io: s.io, agent: 'codex', start: { at: s.t.launchedAt, commands: [s.t.launchLine()] }, target: CODEX_TARGET, newSessionId: () => NEW_ID, record: () => {},
    })
    expect(s.said()).toBe(true)
    expect(outcome).toEqual({ kind: 'exit-unconfirmed', osSees: true, relaunched: true })
    expect(s.writesAfter).toEqual([])
  })

  // HOLD-C R8 backfill (accountSwitch.ts shellBack :1044, exitUnconfirmed :1291): the OS that can't tell is asked, and then only the
  // shell's own prompt says it is back. Codex that stays up after saying it can't see the session gets nothing typed after it, and the
  // card does not say the OS sees it (the OS never said so); a prompt after the same words is the shell back, and a new session goes in.
  it('Codex that says it can\'t see the session and stays up, the OS unable to tell: exit-unconfirmed, nothing typed after, no osSees', async () => {
    const s = staysUp('codex', (line) => line.includes(' resume '), `ERROR: No saved session found with ID ${ID}. Run \`codex resume\` without an ID to choose from existing sessions.`, { start: 'gone-hint' })
    const io: SwitchIO = { ...s.io, shellAlone: async () => null }
    const outcome = await runAccountSwitch({ terminalId: 't1', targetId: CODEX_TARGET.id, shellType: 'powershell' }, {
      io, agent: 'codex', start: { at: s.t.launchedAt, commands: [s.t.launchLine()] }, target: CODEX_TARGET, newSessionId: () => NEW_ID, record: () => {},
    })
    expect(s.said()).toBe(true)
    expect(outcome).toEqual({ kind: 'exit-unconfirmed', relaunched: true })
    expect(s.writesAfter).toEqual([])
  })

  it('Codex that says it and goes, its shell\'s prompt after it, the OS unable to tell: the shell is back, a new session in place', async () => {
    const t = new FakeTerminal({ agent: 'codex', family: 'powershell', reports: true, os: 'tells', start: 'gone-hint', exit: 'hint', relaunch: ['not-found', 'box'] })
    const io: SwitchIO = { ...t.io(), shellAlone: async () => null }
    const outcome = await runAccountSwitch({ terminalId: 't1', targetId: CODEX_TARGET.id, shellType: 'powershell' }, {
      io, agent: 'codex', start: { at: t.launchedAt, commands: [t.launchLine()] }, target: CODEX_TARGET, newSessionId: () => NEW_ID, record: () => {},
    })
    expect(outcome).toMatchObject({ kind: 'fresh', why: 'not-found' })
  })
})

// HOLD-C R8 backfill (accountSwitch.ts livenessNow :573, exitConfirmed :715 and :725-726): the exit on the OS's word or the shell's,
// at the line that decides it.
describe('HOLD-C R8: the exit on the OS\'s or the shell\'s word, at the lines that decide it', () => {
  it('a hint under the box, no word from the shell, the OS seeing a program that then goes: gone, the hint naming the session (livenessNow :573)', async () => {
    const t = new FakeTerminal({ agent: 'claude', family: 'powershell', reports: true, os: 'tells', start: 'idle', exit: 'hint' })
    t.out += t.hint()
    // The OS: a program at the first ask, the shell alone at every one after (the program went while it was waited for).
    let asks = 0
    const io: SwitchIO = { ...t.io(), shellAlone: async () => ++asks > 1 }
    const start = { at: t.launchedAt, commands: [t.launchLine()] }
    // The screen alone: a hint is no exit.
    expect(liveness(io, 't1', 'claude', start)).toEqual({ state: 'unknown' })
    const memo = { known: false }
    expect(await livenessNow(io, 't1', 'claude', start, memo)).toMatchObject({ state: 'gone', hint: { id: ID } })
    expect(memo.known).toBe(true)
    expect(asks).toBeGreaterThan(1)
  })

  it('the shell in the PTY\'s foreground with no hint, the OS unable to tell: the exit, once that held HINT_GRACE_MS (exitConfirmed :715)', async () => {
    const t = new FakeTerminal({ agent: 'claude', family: 'posix', os: 'none', start: 'idle' })
    const mark = t.out.length
    const io: SwitchIO = { ...t.io(), atShell: () => true }
    expect(await exitConfirmed(io, 't1', 'claude', mark, { known: false })).toEqual({ hint: null })
    expect(io.now()).toBeGreaterThanOrEqual(HINT_GRACE_MS)
    expect(io.now()).toBeLessThan(EXIT_CONFIRM_MS)
  })

  it('a hint printed, the OS unable to tell: the exit once the shell has the foreground, its hint naming the session; never on the hint alone (exitConfirmed :725-726)', async () => {
    for (const back of [true, false]) {
      const t = new FakeTerminal({ agent: 'claude', family: 'posix', os: 'none', start: 'idle', exit: 'hint' })
      const mark = t.out.length
      t.out += t.hint()
      const base = t.io()
      const io: SwitchIO = { ...base, atShell: () => back && base.now() >= 2000 }
      const r = await exitConfirmed(io, 't1', 'claude', mark, { known: false })
      if (back) {
        expect(r?.hint?.id).toBe(ID)
        expect(base.now()).toBeGreaterThanOrEqual(2000 + HINT_GRACE_MS)
      } else expect(r).toBeNull()
    }
  })
})

describe('Codex R3 MINOR (limitLook.ts:120): the limit look never latches "ended" from the screen alone', () => {
  it('keeps an agent whose closing rule came late live, at every look', () => {
    let raw = PARTIAL
    const io: SwitchIO = {
      output: () => ({ raw, end: raw.length }), outputFrom: (_id, at) => raw.slice(at), end: () => raw.length,
      size: () => ({ cols: 120, rows: 30 }), write: () => {}, sleep: async () => {}, now: () => 0,
    }
    const start: LiveStart = { at: 0, time: 0, agent: 'claude', commands: ['claude'] }
    expect(lookForLimit(io, 'probe', start, 3000).live).toBe(true)
    expect(lookForLimit(io, 'probe', start, 4000).live).toBe(true)
    raw = PARTIAL + '\r\n' + RULE
    expect(lookForLimit(io, 'probe', start, 4100).live).toBe(true)
    expect(start.ended).toBeUndefined()
  })
})

// Opus R3-1: a static agent screen at the shell's first prompt, the only report since the start, reads as running: Claude Code's
// 13 captured limit screens, its rate-limit menu, its edit question, its bypass warning, Codex's rate-limit and update menus, and
// Codex's "Resuming session…". No look of them is an exit, however many, and nothing is typed at the prompt.
interface Screen {
  name: string
  agent: AccountAgent
  raw: string
  start: LiveStart
  cols: number
  rows: number
}

function fakeScreen(name: string, agent: AccountAgent, state: FakeTerminal['agentState']): Screen {
  const t = new FakeTerminal({ agent, family: 'posix', start: 'idle', exit: 'hint' })
  t.agentState = state
  return { name, agent, raw: t.prompt() + t.launchLine() + '\r\n' + t.frame(), start: { at: t.launchedAt, commands: [t.launchLine()], agent, time: 0, prompted: true } as LiveStart, cols: 80, rows: 24 }
}

const SCREENS: Screen[] = [
  ...Object.entries(limits.captures).flatMap(([name, c]) => c.screens.map((s, i) => ({
    name: `capture ${name} #${i}`, agent: 'claude' as const, raw: c.raw.slice(0, s.at), start: { at: 0, commands: ['claude'], agent: 'claude' as const, time: 0 }, cols: s.cols, rows: s.rows,
  }))),
  { name: 'rateLimitMenu', agent: 'claude', raw: REPORT + '$ ' + inputScreens.rateLimitMenu.raw, start: { at: 0, commands: ['claude'], agent: 'claude', time: 0 }, cols: 80, rows: 24 },
  { name: 'codex updateMenu', agent: 'codex', raw: PS_REPORT + agentScreens.codex.updateMenu, start: { at: 0, commands: ['codex'], agent: 'codex', time: 0 }, cols: 120, rows: 30 },
  fakeScreen('claude edit question', 'claude', 'question'),
  fakeScreen('claude bypass warning', 'claude', 'asks'),
  fakeScreen('claude rate-limit menu', 'claude', 'menu'),
  fakeScreen('codex rate-limit menu', 'codex', 'menu'),
  fakeScreen('codex resuming session', 'codex', 'loading'),
]

describe('Opus R3-1: a static agent screen reads as running', () => {
  it.each(SCREENS.map((s) => [s.name, s] as const))('%s', async (_name, s) => {
    // The switch's first look, with no second one: not gone, and no sleep spent on a look again.
    const look = probe(s.raw, undefined, s.cols, s.rows)
    const alive = await livenessNow(look.io, 'probe', s.agent, s.start, { known: false })
    expect(alive.state).not.toBe('gone')
    expect(look.sleeps).toEqual([])
    // The limit look, again and again as the screen stays: live each time.
    const start: LiveStart = { ...s.start }
    for (const now of [3000, 4000, 6000, 10_000]) expect(lookForLimit(look.io, 'probe', start, now).live).toBe(true)
    // And the switch types nothing at the prompt.
    const sw = probe(s.raw, undefined, s.cols, s.rows)
    await switchOf(sw.io, s.agent, s.start)
    typedNothingAtPrompt(sw.keys)
  })
})

describe('a real shell with integration whose agent exited still switches with no wait but the quiet spell', () => {
  it.each(['posix', 'powershell', 'cmd'] as const)('%s: the relaunch is typed after only the quiet spell (cmd: never, H7-3)', async (family) => {
    const t = new FakeTerminal({ agent: 'claude', family, start: 'gone-hint', exit: 'hint' })
    const writeAt: number[] = []
    const base = t.io()
    const io: SwitchIO = { ...base, write: (id, key) => { writeAt.push(t.clock); base.write(id, key) } }
    const outcome = await runAccountSwitch({ terminalId: 't1', targetId: TARGET.id, shellType: family === 'posix' ? 'gitbash' : family }, {
      // cmd prints no prompt mark: its word is the OS's, which counts once the agent was seen running (HOLD-C R4, F4).
      io, agent: 'claude', start: { at: t.launchedAt, commands: [t.launchLine()], seenUpAt: 0 }, target: TARGET, newSessionId: () => NEW_ID, record: () => {},
    })
    if (family === 'cmd') {
      expect(outcome).toEqual({ kind: 'unknown-exit', refusal: 'cmd-unsupported' })
      expect(writeAt).toEqual([])
      return
    }
    expect(outcome).toMatchObject({ kind: 'switched', sessionId: ID })
    // The output quiet for QUIET_MS before the first key, and no other wait (H7-1 (e)).
    expect(writeAt[0]).toBe(QUIET_MS)
    expect(t.ran.filter((line) => line !== '')).toHaveLength(1)
  })
})

// HOLD-C R1 F2: a record of an agent typed over one never seen ended (limitLook.ts noteEnteredLine, a terminal that can't show an exit) may be
// a line the agent before took into itself: the switch from it types nothing, whatever the screen shows, and on the user's word that it
// exited resumes no conversation, neither the one a hint on screen names nor the one Termpolis launched, and carries no flags.
describe('a record typed over one never seen ended (HOLD-C R1 F2)', () => {
  const over = (t: FakeTerminal) => ({ at: t.launchedAt, commands: ['claude'], unsure: true as const, overUnended: true as const })

  it('types nothing without the user\'s word, even where the screen shows the shell back with an exit hint', async () => {
    const t = new FakeTerminal({ agent: 'claude', family: 'posix', start: 'gone-hint', exit: 'hint' })
    const outcome = await runAccountSwitch({ terminalId: 't1', targetId: TARGET.id, shellType: 'gitbash' }, {
      io: t.io(), agent: 'claude', start: over(t), target: TARGET, sessionId: ID, hasTranscript: () => true, newSessionId: () => NEW_ID, record: () => {},
    })
    expect(outcome).toEqual({ kind: 'unknown-exit' })
    expect(t.writes).toEqual([])
  })

  it('on the user\'s word starts a new session, bare, resuming neither the hint\'s conversation nor the launch\'s', async () => {
    const t = new FakeTerminal({ agent: 'claude', family: 'posix', start: 'gone-hint', exit: 'hint' })
    const outcome = await runAccountSwitch({ terminalId: 't1', targetId: TARGET.id, shellType: 'gitbash', assumeExited: true }, {
      io: t.io(), agent: 'claude', start: over(t), target: TARGET, sessionId: '33333333-4444-4555-8666-777777777777', hasTranscript: () => true,
      newSessionId: () => NEW_ID, record: () => {},
    })
    expect(outcome).toEqual({ kind: 'fresh', why: 'no-session', unseenStart: true })
    expect(t.ran.join('\n')).not.toContain(ID)
    expect(t.ran.join('\n')).not.toContain('33333333-4444-4555-8666-777777777777')
    expect(t.ran.join('\n')).toContain(`--session-id ${NEW_ID}`)
  })
})

// HOLD-C R2 (signoff-decisions.md, 2026-11-28): the switch types only into what it has proven. /exit goes only to an agent proven
// live, and a line clear or an Enter only to a prompt proven to be the shell's. The probes are Codex's (holdc-codex-review.md, R1).
describe('HOLD-C R2 C1 (Codex MAJOR, accountSwitch.ts:792): the Codex fallback types nothing on a cwd report or silence', () => {
  /** A live Codex that answers its resume line "No saved session found" and stays up, a child shell's cwd report printed after it. */
  async function notFoundWithReport(os: 'tells' | 'stops'): Promise<{ outcome: SwitchOutcome; after: string[]; t: FakeTerminal }> {
    const t = new FakeTerminal({ agent: 'codex', family: 'powershell', os: 'tells', start: 'idle', exit: 'hint', relaunch: ['box'] })
    const base = t.io()
    const after: string[] = []
    let said = false
    const io: SwitchIO = {
      ...base,
      // 'stops': the OS saw Codex run (its /quit needs that word, HOLD-C R3 H3-1), and can't tell once it answered.
      shellAlone: async (id) => (os === 'stops' && said ? null : base.shellAlone!(id)),
      write: (id, key) => {
        if (said) after.push(key)
        base.write(id, key)
        if (!said && key === '\r' && t.ran.some((line) => line.includes(' resume '))) {
          said = true
          t.out += '\r\nNo saved session found with ID 123\r\n' + PS_REPORT
        }
      },
    }
    const outcome = await runAccountSwitch({ terminalId: 't1', targetId: CODEX_TARGET.id, shellType: 'powershell' }, {
      io, agent: 'codex', start: { at: t.launchedAt, commands: [t.launchLine()] }, target: CODEX_TARGET, newSessionId: () => NEW_ID, record: () => {},
    })
    return { outcome, after, t }
  }

  it('a live Codex whose child shell reports its cwd, the OS saying a program still runs, is sent nothing after its answer', async () => {
    const { outcome, after, t } = await notFoundWithReport('tells')
    expect(t.mode).toBe('agent')
    expect(after).toEqual([])
    expect(outcome).toEqual({ kind: 'exit-unconfirmed', osSees: true, relaunched: true })
  })

  it('a bare cwd report, with no prompt drawn after it and no word from the OS, is no prompt: nothing is sent', async () => {
    const { outcome, after } = await notFoundWithReport('stops')
    expect(after).toEqual([])
    // osSees: the OS's last word was that Codex ran.
    expect(outcome).toEqual({ kind: 'exit-unconfirmed', osSees: true, relaunched: true })
  })
})

describe('HOLD-C R2 C2 (Codex MAJOR, accountSwitch.ts:398): /exit goes only to a live box at the screen\'s foot', () => {
  const frame = 'Claude Code\r\n' + RULE + '\r\n❯ \r\n' + RULE + '\r\n'
  const PROMPTS = { bash: 'user@host:~$ ', zsh: 'host% ' } as const

  it.each(['bash', 'zsh'] as const)('a normal Claude exit that left its last frame above a plain %s prompt, with no report and no OS answer, is refused with nothing typed', async (shell) => {
    const p = probe('claude\r\n' + frame + PROMPTS[shell])
    const outcome = await switchOf(p.io)
    expect(outcome).toEqual({ kind: 'unknown-exit' })
    expect(p.keys).toEqual([])
  })

  it.each(['bash', 'zsh'] as const)('the same exit over %s switches where the shell marked its prompt after the start and the OS sees only the shell', async (shell) => {
    // This shell's verified mark at the end of its prompt (HOLD-C R4 H4-3, R5), and the OS's "only the shell" (R5 H5-1W/U).
    const before = REPORT + '$ ' + HOOKED_MARK
    const p = probe(before + 'claude\r\n' + frame + REPORT + PROMPTS[shell] + HOOKED_MARK)
    await switchOf(withOs(p.io, true), 'claude', { at: before.length, commands: ['claude'] })
    expect(p.keys).not.toContain('/exit')
    // The line is proven empty: its first key is the Enter, and no line clear is ever typed (1.63.4).
    expect(p.keys[0]).toBe('\r')
    expect(p.keys.some((k) => k.includes(LINE_CLEAR.posix))).toBe(false)
  })

  it.each(['bash', 'zsh'] as const)('the same exit over %s, the OS saying only the shell is left but no mark of the shell\'s latest, types nothing (HOLD-C R5)', async (shell) => {
    const p = probe('claude\r\n' + frame + PROMPTS[shell])
    // Claude Code seen running since its start (F4).
    const outcome = await switchOf(withOs(p.io, true), 'claude', { at: 0, commands: ['claude'], seenUpAt: 0 })
    expect(p.keys).toEqual([])
    expect(outcome.kind).toBe('unknown-exit')
  })

  it('a prompt drawn with an opening and a closing rule, reported after the start, is never sent /exit, nor anything else', async () => {
    const p = probe(REPORT + '$ claude\r\nGoodbye!\r\n' + REPORT + RULE + '\r\n❯ \r\n' + RULE)
    const outcome = await switchOf(p.io, 'claude', { at: (REPORT + '$ ').length, commands: ['claude'] })
    expect(p.keys).toEqual([])
    expect(outcome).toEqual({ kind: 'unknown-exit' })
  })

  it('a frame left above the prompt that shows Claude Code\'s limit is not answered with Esc or /exit', async () => {
    const limit = 'Claude Code\r\n❯ hi\r\n  ⎿  You\'ve hit your session limit · resets 3pm (America/New_York)\r\n\r\n' + RULE + '\r\n❯ \r\n' + RULE + '\r\n'
    const p = probe('claude\r\n' + limit + PROMPTS.bash)
    const outcome = await switchOf(p.io)
    expect(p.keys).toEqual([])
    expect(outcome).toEqual({ kind: 'unknown-exit' })
  })

  it('a frame left above the prompt that shows Claude Code waiting out its limit is not live: no Esc to stop the wait, nothing typed', async () => {
    const waiting = 'Claude Code\r\n' + RULE + '\r\n❯ \r\n' + RULE + '\r\n  continuing automatically at 3pm · esc to cancel\r\n'
    const p = probe('claude\r\n' + waiting + PROMPTS.bash)
    const outcome = await switchOf(p.io)
    expect(p.keys).toEqual([])
    expect(outcome).toEqual({ kind: 'unknown-exit' })
  })

  it('atIdleBox, which agy\'s switch and the sign-in session also type by, takes only the live box at the foot, never a frame left above a prompt', () => {
    expect(atIdleBox(probe('claude\r\n' + frame + PROMPTS.bash).io, 'probe')).toBeNull()
    expect(atIdleBox(probe('claude\r\n' + frame + PROMPTS.zsh).io, 'probe')).toBeNull()
    expect(atIdleBox(probe('claude\r\n' + frame + '  ⏵⏵ bypass permissions on').io, 'probe')).not.toBeNull()
  })
})

describe('HOLD-C R2 C3 (Codex MINOR, limitLook.ts:175): only the live box at the foot takes a typed line', () => {
  it('a real shell launch whose text matches a draft left in a stale frame above the prompt is a new start, not a turn', () => {
    const screen = RULE + '\r\n❯ codex 你好🙂世界\r\n' + RULE + '\r\nuser@host:~$ codex 你好🙂世界'
    const p = probe(screen, undefined, 80, 24)
    const start: LiveStart = { at: 0, agent: 'claude', commands: ['claude'], time: 0 }
    const next = noteEnteredLine(p.io, 'probe', start, 'codex 你好🙂世界', screen.length, 9000)
    expect(next).toMatchObject({ agent: 'codex', overUnended: true, unsure: true })
    expect(start.turned).not.toBe(true)
  })

  it('the same line drawn in the live box at the foot is a turn of the agent there', () => {
    const screen = 'Claude Code\r\n' + RULE + '\r\n❯ codex 你好🙂世界\r\n' + RULE + '\r\n  ⏵⏵ bypass permissions on'
    const p = probe(screen, undefined, 80, 24)
    const start: LiveStart = { at: 0, agent: 'claude', commands: ['claude'], time: 0 }
    expect(noteEnteredLine(p.io, 'probe', start, 'codex 你好🙂世界', screen.length, 9000)).toBeNull()
    expect(start.turned).toBe(true)
  })

  it('a plain shell line entered under a stale frame is no turn of an agent, nor the agent seen running', () => {
    const screen = 'Claude Code\r\n' + RULE + '\r\n❯ \r\n' + RULE + '\r\nuser@host:~$ ls'
    const p = probe(screen, undefined, 80, 24)
    const start: LiveStart = { at: 0, agent: 'claude', commands: ['claude'], time: 0 }
    expect(noteEnteredLine(p.io, 'probe', start, 'ls', screen.length, 9000)).toBeNull()
    expect(start.turned).not.toBe(true)
    expect(start.seenUpAt).toBeUndefined()
  })
})

describe('HOLD-C R2-1 (Codex MINOR 4, accountSwitchRun.ts:156): an outcome after the relaunch says so', () => {
  it('a resume the target answers "No saved session found", recorded on the target, is exit-unconfirmed and relaunched', async () => {
    const t = new FakeTerminal({ agent: 'codex', family: 'powershell', os: 'tells', start: 'idle', exit: 'hint', relaunch: ['box'] })
    const base = t.io()
    const recorded: string[] = []
    const io: SwitchIO = {
      ...base,
      write: (id, key) => {
        base.write(id, key)
        if (key === '\r' && t.ran.some((line) => line.includes(' resume '))) t.out += '\r\nNo saved session found with ID 123\r\n'
      },
    }
    const outcome = await runAccountSwitch({ terminalId: 'probe', targetId: CODEX_TARGET.id, shellType: 'powershell' }, {
      io, target: CODEX_TARGET, agent: 'codex', start: { at: t.launchedAt, commands: [t.launchLine()] }, newSessionId: () => NEW_ID, record: ({ accountId }) => recorded.push(accountId),
    })
    expect(recorded).toEqual([CODEX_TARGET.id])
    expect(outcome).toEqual({ kind: 'exit-unconfirmed', osSees: true, relaunched: true })
  })
})

describe('HOLD-C R2 Codex MINOR 5 (accountSwitch.ts:911), R8 H8-6: a draft in the agent box', () => {
  it('a draft the gate did not type gets no key, not even the clear: unknown-exit ("typed nothing")', async () => {
    const p = probe(REPORT + '$ ' + HOOKED_MARK + 'claude\r\n' + 'Claude Code\r\n' + RULE + '\r\n❯ draft\r\n' + RULE)
    // The OS sees Claude Code run, started by a line entered at the shell's marked prompt; the box holds the user's text, not the gate's.
    const outcome = await switchOf(withOs(p.io, false))
    expect(p.keys).toEqual([])
    expect(outcome).toEqual({ kind: 'unknown-exit', osSees: true })
  })
})
