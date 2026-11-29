// @vitest-environment node
//
// HOLD-C R4 (signoff-decisions.md 'HOLD-C R4'): ONE GATE FOR EVERY BYTE. Every key the account switch types into a user's terminal goes
// through switchGate.ts, which asks right before each write for a fresh word of the key's kind: the OS, asked now with no output while it
// was asked, sees the agent running (an agent key); this terminal's own shell's verified prompt mark is the latest thing in it, or the OS,
// asked now, sees only the shell once the agent was seen running (a shell key). Codex R3's eight probes (holdc-codex-review.md '## Round 3',
// /tmp/hc3/tests/probe/hold-c-round3.test.ts :76 :83 :89 x2 :96 :101 :110 :116) and Opus R4's F1-F4 (holdc-review.md '## Round 4') are
// rebuilt here by name, with a static test that the gate's write is the only one, and seeded property tests of the invariant: no byte
// reaches the pty without a fresh authorizer of the matching kind.
import { describe, it, expect, beforeEach } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { ECHO_PROBE_CHARS, _resetSwitchLocksForTest, agentAtFoot, exitVetoed, livenessNow, look, runAccountSwitch, typeAtPrompt, typeIntoBox } from '../../src/main/accountSwitch'
import type { AgentStartRecord, OsMemo, SwitchContext, SwitchIO } from '../../src/main/accountSwitch'
import { runAgyStep } from '../../src/main/agySwitch'
import { noteEnteredLine } from '../../src/main/limitLook'
import type { LiveStart } from '../../src/main/limitLook'
import { promptLatest } from '../../src/main/mcpServer'
import { PROMPT_MARK, PROMPT_MARK_ST, PROMPT_NONCE_CHARS, createPromptMarkFilter } from '../../src/main/shellIntegration'
import { FRESH_TRIES, MARK_WAIT_MS, afterMark, markFloor, markLatest, onlyDraftAfter, switchGate } from '../../src/main/switchGate'
import { CLEAR_BOX_KEYS, EXIT_COMMAND, LINE_CLEAR } from '../../src/shared/accountSwitch'
import type { SwitchOutcome } from '../../src/shared/accountSwitch'
import type { GateLease, GateOptions, SwitchGate } from '../../src/main/switchGate'
import type { SwitchWiring } from '../../src/main/accountSwitch'
import type { InputHolder } from '../../src/main/shellAlone'
import type { PromptState } from '../../src/main/shellIntegration'
import { FakeTerminal, arm, holderOf, promptStateOf } from './_switchTerminal'
import type { TermScript } from './_switchTerminal'
import { agentUiAtFoot } from '../../src/shared/agentStatusDetector'
import type { AccountAgent, AgentAccount } from '../../src/shared/agentAccounts'
import { mulberry32 } from './_transcriptFixture'

const E = '\x1b'
const ESC = '\x1b'
const REPORT = `${E}]7;file://host/tmp/project\x07`
const OSC133 = `${E}]133;A\x07`
const OSC633 = `${E}]633;A\x07`
const WIPE = `${E}[H${E}[2J`
const RULE = '─'.repeat(20)
const FOOTER = '  ⏵⏵ bypass permissions on (shift+tab to cycle)'
const FRAME = 'Claude Code\r\n' + RULE + '\r\n❯ \r\n' + RULE
const LIVE = 'claude\r\n' + FRAME + '\r\n' + FOOTER
/** Claude Code's rate-limit menu, laid out as the real capture (agentScreensInput.json rateLimitMenu): under a rule, its box gone. */
const LIMIT_MENU = ['❯ hi', "  ⎿ \u00a0You've hit your session limit · resets 3pm (America/New_York)", '', '❯ /rate-limit-options', '', RULE, '  What do you want to do?', '', '  ❯ 1. Stop and wait for limit to reset', '    2. Add funds to continue with usage credits', '', '  Enter to confirm · Esc to cancel']
/** The report with this terminal's shell's verified mark after it, as main's buffer holds it. */
const MARKED = REPORT + PROMPT_MARK
/** A prompt as this terminal's shell prints it since HOLD-C R5: its report, the prompt, and its verified mark ending it. */
const prompted = (text: string): string => REPORT + text + PROMPT_MARK
const NEW_ID = '00000000-0000-4000-8000-000000000000'
const TARGET: AgentAccount = { id: 'g2', agent: 'claude', label: 'work', profile: null, autoOffer: true, order: 1, connect: false, origin: 'label', links: [] }

interface Probe {
  io: SwitchIO
  /** The IO before it was armed: with its write member, which only an armed IO's gate can reach. */
  wiring: SwitchWiring
  keys: string[]
  raw: () => string
}

/** A terminal whose output is `initial`; `onWrite` answers a key with output. The OS's word: `holder` as inputHolder gives it, or
 *  `alone` in shellAlone's words (true the shell alone, false a program, the agent: holderOf); absent, it has none. The verified marks'
 *  state is the filter's over the output (promptStateOf), unless `marks` says otherwise (null: no integration). The IO is armed as main's
 *  is (H5-5): only the gate writes. */
function probe(initial: string, opts: {
  onWrite?: (key: string, raw: string) => string
  alone?: (fresh?: boolean) => boolean | null
  holder?: () => Promise<InputHolder | null>
  marks?: PromptState | null
  /** Output that arrives while the OS is asked. */
  onAsk?: (raw: string) => string
  /** Output that arrives while the switch sleeps (`now` after the sleep). */
  onSleep?: (raw: string, now: number) => string
  cols?: number
  rows?: number
} = {}): Probe {
  let raw = initial
  let now = 0
  const keys: string[] = []
  const answer = opts.holder ?? (opts.alone ? async () => holderOf(opts.alone!(true)) : undefined)
  const holder = answer && (async () => {
    if (opts.onAsk) raw = opts.onAsk(raw)
    return answer()
  })
  const wiring: SwitchWiring = {
    output: () => ({ raw, end: raw.length }),
    outputFrom: (_id, at) => raw.slice(Math.max(0, at)),
    end: () => raw.length,
    size: () => ({ cols: opts.cols ?? 120, rows: opts.rows ?? 30 }),
    write: (_id, key) => {
      keys.push(key)
      if (opts.onWrite) raw = opts.onWrite(key, raw)
    },
    sleep: async (ms) => {
      now += ms
      if (opts.onSleep) raw = opts.onSleep(raw, now)
    },
    now: () => now,
    ...(opts.alone ? { shellAlone: async (_id: string, fresh?: boolean) => opts.alone!(fresh) } : {}),
    ...(holder ? { inputHolder: (_id: string) => holder() } : {}),
    promptState: () => (opts.marks !== undefined ? opts.marks : promptStateOf(raw)),
  }
  return { io: arm(wiring), wiring, keys, raw: () => raw }
}

/** A lease held for good, as a gate's tests need one (accountSwitch.ts's is tests/electron/switchLease.test.ts). */
const heldLease = (): GateLease => ({ held: () => true, deadline: Infinity, wrote: 0 })

/** A gate over `io` with what a switch gives it: a held lease, Claude Code's program name, its UI at the foot. */
function gateOf(io: SwitchIO, opts: Partial<GateOptions<object>> = {}): SwitchGate {
  return switchGate(io, 'probe', { os: { known: false }, lease: heldLease(), programs: ['claude'], atFoot: () => true, ...opts })
}

function switchOf(io: SwitchIO, agent: AccountAgent = 'claude', start: SwitchContext['start'] = { at: 0, commands: [agent] }, assumeExited = false): Promise<SwitchOutcome> {
  return runAccountSwitch({ terminalId: 'probe', targetId: TARGET.id, shellType: 'gitbash', ...(assumeExited ? { assumeExited: true } : {}) }, {
    io, agent, start, target: TARGET, newSessionId: () => NEW_ID, record: () => {},
  })
}

beforeEach(() => _resetSwitchLocksForTest())

describe('Codex R3 probes (hold-c-round3.test.ts)', () => {
  it(':76 "It has exited" on an unintegrated shell with no OS answer has no key authorizer: nothing is typed, unknown-exit', async () => {
    const p = probe('user@host:~$ ')
    expect(await switchOf(p.io, 'claude', undefined, true)).toEqual({ kind: 'unknown-exit' })
    expect(p.keys).toEqual([])
  })

  it(':83 agy Resume into an unverified screen with no OS answer sends no key: unknown-exit', async () => {
    const p = probe('agy is waiting for a menu choice')
    const outcome = await runAgyStep({ terminalId: 'probe', targetId: 'g2', shellType: 'gitbash', step: 'resume' }, { io: p.io, env: {}, record: () => {} })
    expect(p.keys).toEqual([])
    expect(outcome).toEqual({ kind: 'unknown-exit' })
  })

  it.each([['OSC 133', OSC133], ['OSC 633', OSC633], ['a bare OSC 7', REPORT]])(':89 a live agent\'s nested shell printing %s and a prompt is no word of the outer shell: nothing is typed', async (_name, report) => {
    const before = MARKED + '$ '
    const p = probe(before + LIVE + '\r\n' + report + 'nested$ ')
    expect(await switchOf(p.io, 'claude', { at: before.length, commands: ['claude'] })).toEqual({ kind: 'unknown-exit' })
    expect(p.keys).toEqual([])
  })

  it(':89 nor is a mark it prints, forged or copied: main\'s filter voids every 7378 without this terminal\'s nonce', async () => {
    const nonce = 'a'.repeat(PROMPT_NONCE_CHARS)
    const filter = createPromptMarkFilter(nonce)
    const shell = filter.push(REPORT + `${E}]7378;${nonce}\x07` + '$ ')
    const before = shell
    // The agent prints a mark of its own, and the very mark main's buffer holds (its letters are no nonce).
    const agent = filter.push(LIVE + '\r\n' + REPORT + `${E}]7378;${'b'.repeat(PROMPT_NONCE_CHARS)}\x07` + PROMPT_MARK + 'nested$ ')
    expect(before).toContain(PROMPT_MARK)
    expect(agent).not.toContain(PROMPT_MARK)
    const p = probe(before + agent)
    expect(await switchOf(p.io, 'claude', { at: before.length, commands: ['claude'] })).toEqual({ kind: 'unknown-exit' })
    expect(p.keys).toEqual([])
  })

  it(':96 an indented real prompt under a retained menu is the shell\'s: the menu above its mark is history (H4-4)', async () => {
    // The shell prompted before `claude` was typed, so its marks count from the launch line (markFloor).
    const before = MARKED + '$ '
    // R5 (H5-1W/U): the OS, asked, sees only the shell; the mark ends the prompt.
    const p = probe(before + 'claude\r\n' + LIMIT_MENU.join('\r\n') + '\r\n' + prompted('  user@host:~$ '), { alone: () => true })
    await switchOf(p.io, 'claude', { at: before.length, commands: ['claude'] }, true)
    expect(p.keys[0]).toBe(LINE_CLEAR.posix)
  })

  it(':101 the agent exiting while the switch waits for its idle box gets no /exit, no Ctrl+U: each key asks the OS afresh (H4-2)', async () => {
    // The OS says the agent runs until the switch's first wait, then only the shell: the retained frame stays drawn.
    let gone = false
    const asks: Array<{ fresh: boolean; alone: boolean }> = []
    const writes: Array<{ key: string; lastAsk: { fresh: boolean; alone: boolean } | undefined; asksBefore: number }> = []
    const p = probe(LIVE, { alone: (fresh) => { asks.push({ fresh: fresh === true, alone: gone }); return gone } })
    const sleep = p.io.sleep
    p.io.sleep = async (ms) => { gone = true; await sleep(ms) }
    const write = p.io.write
    p.io.write = (id, key) => { writes.push({ key, lastAsk: asks[asks.length - 1], asksBefore: asks.length }); write(id, key) }
    await switchOf(p.io, 'claude', { at: 0, commands: ['claude'], seenUpAt: 0 })
    for (const w of writes) {
      if (w.key === ESC || w.key === EXIT_COMMAND.claude || w.key === CLEAR_BOX_KEYS) expect(w.lastAsk).toEqual({ fresh: true, alone: false })
    }
    expect(writes.map((w) => w.key)).not.toContain(EXIT_COMMAND.claude)
    // Every write followed its own ask.
    writes.forEach((w, i) => expect(w.asksBefore).toBeGreaterThan(i === 0 ? 0 : writes[i - 1].asksBefore))
  })

  it(':110 OSC 133 A, a two-line prompt, then B is one prompt, its B the latest report (H4-4, Opus F1)', () => {
    const raw = OSC133 + 'user@host ~/repo\r\n❯ ' + E + ']133;B\x07'
    expect(promptLatest(raw, 0, { cols: 120, rows: 30 })).toBe(true)
    expect(promptLatest(OSC133 + '\r\nuser@host:~$ ' + E + ']133;B\x07', 0, { cols: 120, rows: 30 })).toBe(true)
  })

  it(':116 a line typed while Claude Code\'s menu owns input never replaces the launch record (H4-6)', () => {
    const p = probe('claude\r\n' + LIMIT_MENU.join('\r\n'))
    const start: LiveStart = { at: 0, commands: ['claude'], agent: 'claude', time: 0 }
    expect(agentUiAtFoot(LIMIT_MENU, 'Claude Code', '')).toBe(true)
    expect(noteEnteredLine(p.io, 'probe', start, 'codex', p.io.end('probe'), 9000)).toBeNull()
    // The same for a picker's keys (Down, Enter): no line at all, and no record.
    expect(noteEnteredLine(p.io, 'probe', start, '\x1b[B', p.io.end('probe'), 9000)).toBeNull()
    // A record with no agent named: the agent its line launched owns the menu; one whose line launched none, the agent typed now.
    expect(noteEnteredLine(p.io, 'probe', { at: 0, commands: ['claude'], time: 0 }, 'codex', p.io.end('probe'), 9000)).toBeNull()
    expect(noteEnteredLine(p.io, 'probe', { at: 0, commands: ['npm test'], time: 0 }, 'claude', p.io.end('probe'), 9000)).toBeNull()
    expect(noteEnteredLine(p.io, 'probe', { at: 0, commands: [], time: 0 }, 'claude', p.io.end('probe'), 9000)).toBeNull()
    // A line echoed at the foot is the shell's, and a blank screen shows no menu: the agent typed over a record never seen ended.
    const echoed = probe('claude\r\n' + LIMIT_MENU.join('\r\n') + '\r\nuser@host:~$ codex')
    expect(noteEnteredLine(echoed.io, 'probe', start, 'codex', echoed.io.end('probe'), 9000)).toEqual(expect.objectContaining({ commands: ['codex'], overUnended: true }))
    // The menu's last row still drawn, the line echoed onto it by the shell under it: the line shows at the foot, so it is the shell's.
    const onMenu = probe('claude\r\n' + LIMIT_MENU.join('\r\n') + ' codex')
    expect(noteEnteredLine(onMenu.io, 'probe', start, 'codex', onMenu.io.end('probe'), 9000)).toEqual(expect.objectContaining({ commands: ['codex'], overUnended: true }))
    const blank = probe('claude\r\n' + WIPE)
    expect(noteEnteredLine(blank.io, 'probe', start, 'codex', blank.io.end('probe'), 9000)).toEqual(expect.objectContaining({ commands: ['codex'], overUnended: true }))
  })
})

describe('Opus R4', () => {
  it('F1: a two-line prompt ended by this shell\'s mark is the latest thing, and the switch types at it', async () => {
    const before = MARKED + '$ '
    // R5: the mark ends the prompt (its rows before it), and the OS, asked, sees only the shell.
    const p = probe(before + 'claude\r\n' + FRAME + '\r\n' + prompted('user@host ~/repo\r\n❯ '), { alone: () => true })
    expect(markLatest(p.io, 'probe', before.length)).toBe(true)
    await switchOf(p.io, 'claude', { at: before.length, commands: ['claude'] })
    expect(p.keys.slice(0, 2)).toEqual([LINE_CLEAR.posix, '\r'])
  })

  it('F2: the OS seeing the agent\'s process gone outweighs the screen\'s veto, as "only the shell" does', async () => {
    const answers = [false, true]
    const p = probe(LIVE, { alone: () => answers.shift() ?? true })
    const os: OsMemo = { known: false }
    expect(await exitVetoed(p.io, 'probe', 'claude', os, { at: 0, commands: ['claude'] })).toBeNull()
    // Still running at every ask: the OS's veto.
    const q = probe(LIVE, { alone: () => false })
    expect(await exitVetoed(q.io, 'probe', 'claude', { known: false }, { at: 0, commands: ['claude'] })).toBe('os')
  })

  it('F3: a ╰─❯ prompt under a retained menu, marked, is the shell\'s: what is above the mark vetoes nothing', async () => {
    const before = MARKED + '$ '
    const p = probe(before + 'claude\r\n' + LIMIT_MENU.join('\r\n') + '\r\n' + prompted('╭─ user@host ~/repo\r\n╰─❯ '), { alone: () => true })
    const start = { at: before.length, commands: ['claude'] }
    expect(await exitVetoed(p.io, 'probe', 'claude', { known: false }, start)).toBeNull()
    // Judged the same on a pane whose size is not known.
    expect(await exitVetoed({ ...p.io, size: () => null }, 'probe', 'claude', { known: false }, start)).toBeNull()
    await switchOf(p.io, 'claude', start, true)
    expect(p.keys[0]).toBe(LINE_CLEAR.posix)
  })

  it('F4: the OS\'s "only the shell" is the agent\'s exit only once the agent was seen running', async () => {
    // A switch fired between a typed `claude` and its process starting: the OS sees only the shell, the agent never seen.
    const unseen = probe(LIVE, { alone: () => true })
    expect((await livenessNow(unseen.io, 'probe', 'claude', { at: 0, commands: ['claude'] }, { known: false })).state).not.toBe('gone')
    expect(await exitVetoed(unseen.io, 'probe', 'claude', { known: false }, { at: 0, commands: ['claude'] })).toBe('screen')
    expect(await switchOf(unseen.io)).toEqual({ kind: 'unknown-exit' })
    expect(unseen.keys).toEqual([])
    // Seen running (a look saw it, or the OS said it runs): gone, and the switch types at the prompt.
    const seen = probe(LIVE, { alone: () => true })
    expect((await livenessNow(seen.io, 'probe', 'claude', { at: 0, commands: ['claude'], seenUpAt: 0 }, { known: false })).state).toBe('gone')
    expect((await livenessNow(seen.io, 'probe', 'claude', { at: 0, commands: ['claude'] }, { known: true })).state).toBe('gone')
    expect(await exitVetoed(seen.io, 'probe', 'claude', { known: false }, { at: 0, commands: ['claude'], seenUpAt: 0 })).toBeNull()
    // With no start recorded: gone where this shell's verified prompt is the latest thing.
    const marked = probe('claude\r\n' + FRAME + '\r\n' + MARKED + 'user@host:~$ ', { alone: () => true })
    expect((await livenessNow(marked.io, 'probe', 'claude', undefined, { known: false })).state).toBe('gone')
    const bare = probe('claude\r\n' + FRAME + '\r\n' + REPORT + 'user@host:~$ ', { alone: () => true })
    expect((await livenessNow(bare.io, 'probe', 'claude', undefined, { known: false })).state).not.toBe('gone')
  })
})

describe('the gate', () => {
  const at = (raw: string): SwitchIO => probe(raw).io
  /** The agent as the OS names it on macOS and Linux: the foreground group's leader, the shell's child, Claude Code. */
  const AGENT: InputHolder = { shell: false, leader: 4242, comm: 'claude', child: true }
  /** Claude Code at its box, started at this shell's marked prompt: a mark, then an entered line. */
  const UP = prompted('$ ') + LIVE
  /** A prompt waiting: the shell's mark the latest thing, nothing entered after it. */
  const WAITING = prompted('user@host:~$ ')
  /** An OS that gives `answers` in turn, the last for good, counting its asks. */
  function osOf(answers: (InputHolder | null)[]): { asks: number; holder: () => Promise<InputHolder | null> } {
    const o = {
      asks: 0,
      holder: async (): Promise<InputHolder | null> => {
        o.asks++
        return answers.length > 1 ? answers.shift()! : answers[0]
      },
    }
    return o
  }
  type ProbeOpts = Parameters<typeof probe>[1]

  it('an agent key (H5-1W/U): two answers naming the agent, a mark followed by an entered line, the agent\'s UI at the foot', async () => {
    const o = osOf([AGENT])
    const p = probe(UP, { holder: o.holder })
    const memo: OsMemo = { known: false }
    const lease = heldLease()
    const gate = gateOf(p.io, { os: memo, lease })
    expect(await gate.write('agent', ESC)).toBe(true)
    expect(p.keys).toEqual([ESC])
    expect(o.asks).toBe(2)
    expect(gate.wrote).toBe(1)
    expect(lease.wrote).toBe(1)
    expect(memo).toMatchObject({ known: true, runs: 1 })
    // Windows tells no names: processes on the console beside the shell's own, the same in both answers.
    const win = probe(UP, { holder: async () => ({ shell: false, pids: [10, 20], own: 1 }) })
    expect(await gateOf(win.io).write('agent', ESC)).toBe(true)
    // A script interpreter names the agent too.
    const node = probe(UP, { holder: async () => ({ ...AGENT, comm: 'node' }) })
    expect(await gateOf(node.io).write('agent', ESC)).toBe(true)
  })

  it('an agent key needs every one of its conditions: without any, nothing is written', async () => {
    const cases: [string, string, ProbeOpts, Partial<GateOptions<object>>][] = [
      ['the OS sees only the shell', UP, { holder: async () => ({ shell: true }) }, {}],
      ['the OS can\'t answer', UP, { holder: async () => null }, {}],
      ['no OS to ask', UP, {}, {}],
      ['the OS\'s ask fails', UP, { holder: () => Promise.reject(new Error('ps failed')) }, {}],
      ['a pager in the foreground (Codex R4 4)', UP, { holder: async () => ({ ...AGENT, comm: 'less' }) }, {}],
      ['a foreground program the shell did not start (Codex R4 4)', UP, { holder: async () => ({ ...AGENT, child: false }) }, {}],
      ['Windows answers sharing no more than the shell\'s own', UP, { holder: async () => ({ shell: false, pids: [10], own: 1 }) }, {}],
      ['no verified mark (no integration)', LIVE, { alone: () => false }, {}],
      ['the mark with nothing entered after it', WAITING + 'claude', { alone: () => false }, {}],
      ['no mark state (a Windows shell with no integration)', UP, { alone: () => false, marks: null }, {}],
      // The filter's word alone, the screen showing the launch line: the mark's state is a condition of its own (H5-1W/U b).
      ['main\'s filter saw no line entered after the mark, whatever the screen shows', UP, { alone: () => false, marks: { marks: 1, entered: false } }, {}],
      ['the agent\'s UI not at the foot', UP, { alone: () => false }, { atFoot: () => false }],
      ['the lease let go', UP, { alone: () => false }, { lease: { held: () => false, deadline: Infinity, wrote: 0 } }],
      ['the deadline passed', UP, { alone: () => false }, { lease: { held: () => true, deadline: -1, wrote: 0 } }],
    ]
    for (const [name, raw, opts, gateOpts] of cases) {
      const p = probe(raw, opts)
      expect(await gateOf(p.io, gateOpts).write('agent', ESC), name).toBe(false)
      expect(p.keys, name).toEqual([])
    }
    // An IO with no mark state to ask at all.
    const { promptState: _none, ...noMarks } = probe(UP, { alone: () => false }).io
    expect(await gateOf(noMarks as SwitchIO).write('agent', ESC)).toBe(false)
  })

  it('an agent key: never on a prompt reported or a mark printed since the step began, nor with the shell\'s mark the latest thing', async () => {
    const reported = probe(UP + '\r\n' + REPORT + 'user@host:~$ ', { alone: () => false })
    expect(await gateOf(reported.io).write('agent', ESC, { since: UP.length })).toBe(false)
    const marked = probe(UP + '\r\n' + PROMPT_MARK + FRAME, { alone: () => false })
    expect(await gateOf(marked.io).write('agent', ESC, { since: UP.length })).toBe(false)
    // The shell's mark the latest thing, from before the step: its prompt is waiting, the agent's gone.
    const back = probe(UP + '\r\n' + WAITING, { alone: () => false })
    expect(await gateOf(back.io).write('agent', ESC)).toBe(false)
    // The same screen, though main's filter still counts a line entered after a mark: the screen's veto stands on its own.
    const backEntered = probe(UP + '\r\n' + WAITING, { alone: () => false, marks: { marks: 2, entered: true } })
    expect(await gateOf(backEntered.io).write('agent', ESC)).toBe(false)
    expect(backEntered.keys).toEqual([])
    expect([...reported.keys, ...marked.keys, ...back.keys]).toEqual([])
    // A prompt before the step began vetoes nothing.
    const ok = probe(UP, { alone: () => false })
    expect(await gateOf(ok.io).write('agent', ESC, { since: UP.length })).toBe(true)
  })

  it('Codex R4 2: an agent key\'s two answers must name the same program; a leader changed between them is asked again', async () => {
    const o = osOf([AGENT, { ...AGENT, leader: 5151 }, AGENT, AGENT])
    const p = probe(UP, { holder: o.holder })
    expect(await gateOf(p.io).write('agent', ESC)).toBe(true)
    expect(o.asks).toBe(4)
    // Disagreeing every time: FRESH_TRIES pairs, then nothing.
    let leader = 0
    const flip = probe(UP, { holder: async () => ({ ...AGENT, leader: leader++ }) })
    expect(await gateOf(flip.io).write('agent', ESC)).toBe(false)
    expect(leader).toBe(2 * FRESH_TRIES)
    expect(flip.keys).toEqual([])
    // The second answer sees only the shell (the agent gone between them): no key, and not asked again.
    const gone = osOf([AGENT, { shell: true }, AGENT])
    const g = probe(UP, { holder: gone.holder })
    expect(await gateOf(g.io).write('agent', ESC)).toBe(false)
    expect(gone.asks).toBe(2)
    expect(g.keys).toEqual([])
  })

  it('Codex R4 2: nothing awaits between the last check and the write: a turn queued at the last check runs after the key is out', async () => {
    for (const kind of ['agent', 'shell'] as const) {
      let between = false
      const seen: boolean[] = []
      const p = probe(kind === 'agent' ? UP : WAITING, {
        alone: () => kind === 'shell',
        onWrite: (_key, raw) => {
          seen.push(between)
          return raw
        },
      })
      const lease: GateLease = {
        held: () => {
          between = false
          queueMicrotask(() => { between = true })
          return true
        },
        deadline: Infinity,
        wrote: 0,
      }
      expect(await gateOf(p.io, { lease }).write(kind, 'x'), kind).toBe(true)
      expect(seen, kind).toEqual([false])
      expect(lease.wrote, kind).toBe(1)
    }
  })

  it('a shell key (H5-1W/U): the OS, asked with no output while it was asked, sees only the shell, and the shell\'s mark is latest', async () => {
    const o = osOf([{ shell: true }])
    const p = probe(WAITING, { holder: o.holder })
    expect(await gateOf(p.io).write('shell', LINE_CLEAR.posix)).toBe(true)
    expect(p.keys).toEqual([LINE_CLEAR.posix])
    expect(o.asks).toBe(1)
    const cases: [string, string, ProbeOpts][] = [
      ['no OS to ask (no integration types nothing)', WAITING, {}],
      ['the OS can\'t answer', WAITING, { holder: async () => null }],
      ['the OS\'s ask fails', WAITING, { holder: () => Promise.reject(new Error('ps failed')) }],
      ['a program holds the input', WAITING, { holder: async () => AGENT }],
      ['no verified mark', REPORT + 'user@host:~$ ', { alone: () => true }],
      ['a line entered after the mark', WAITING + 'ls\r\nfile', { alone: () => true }],
      ['the alternate screen entered after the mark', WAITING + `${E}[?1049h`, { alone: () => true }],
    ]
    for (const [name, raw, opts] of cases) {
      const q = probe(raw, opts)
      expect(await gateOf(q.io).write('shell', LINE_CLEAR.posix), name).toBe(false)
      expect(q.keys, name).toEqual([])
    }
    // A program seen holding the input is the OS's word that one runs.
    const memo: OsMemo = { known: false }
    expect(await gateOf(probe(WAITING, { holder: async () => AGENT }).io, { os: memo }).write('shell', 'x')).toBe(false)
    expect(memo).toMatchObject({ known: true, runs: 1 })
    // The lease let go, or the deadline passed, after a fresh "only the shell": nothing.
    for (const lease of [{ held: () => false, deadline: Infinity, wrote: 0 }, { held: () => true, deadline: -1, wrote: 0 }]) {
      const q = probe(WAITING, { alone: () => true })
      expect(await gateOf(q.io, { lease }).write('shell', 'x')).toBe(false)
      expect(q.keys).toEqual([])
    }
  })

  it('a shell key: an answer given while output arrived is no answer, asked again up to FRESH_TRIES times (H4-2)', async () => {
    let asks = 0
    const p = probe(WAITING, { alone: () => true, onAsk: (raw) => (++asks < 3 ? raw + 'x' : raw) })
    expect(await gateOf(p.io).write('shell', LINE_CLEAR.posix)).toBe(true)
    expect(asks).toBe(3)
    let n = 0
    const busy = probe(WAITING, { alone: () => true, onAsk: (raw) => { n++; return raw + 'x' } })
    expect(await gateOf(busy.io).write('shell', LINE_CLEAR.posix)).toBe(false)
    expect(n).toBe(FRESH_TRIES)
    expect(busy.keys).toEqual([])
  })

  it('Codex R4 1: a verified mark followed by a program\'s short output types no shell key; where the screen allows one, the OS refuses it', async () => {
    const memo: OsMemo = { known: false }
    const sleeping = osOf([{ shell: false, leader: 77, comm: 'sleep', child: true }])
    const out = probe(prompted('$ ') + 'sleep 60\r\nwaiting', { holder: sleeping.holder })
    expect(markLatest(out.io, 'probe', 0)).toBe(false)
    expect(await gateOf(out.io, { os: memo }).write('shell', '\r')).toBe(false)
    expect(out.keys).toEqual([])
    // Its line echoed and nothing printed yet: the screen can't tell it from a line being typed; the OS, asked, can.
    const quiet = probe(prompted('$ ') + 'sleep 60', { holder: sleeping.holder })
    expect(markLatest(quiet.io, 'probe', 0)).toBe(true)
    expect(await gateOf(quiet.io, { os: memo }).write('shell', '\r')).toBe(false)
    expect(quiet.keys).toEqual([])
    expect(sleeping.asks).toBe(1)
    expect(memo.runs).toBe(1)
  })

  it('Codex R4 3, Opus R5 3: a replayed mark (a capture printed, a child that read the nonce) authorizes no key: the OS still decides', async () => {
    // `cat` of a raw capture prints this shell's verified mark last; the screen shows the mark the latest thing.
    const replay = probe(prompted('$ ') + 'cat capture.raw\r\n' + prompted('$ '), { holder: async () => ({ shell: false, leader: 88, comm: 'cat', child: true }) })
    expect(markLatest(replay.io, 'probe', 0)).toBe(true)
    expect(await gateOf(replay.io).write('shell', LINE_CLEAR.posix)).toBe(false)
    // Under the agent, a replayed mark the latest thing is a veto, never a word for the agent's key.
    const agentReplay = probe(UP + '\r\n' + prompted('$ '), { holder: async () => AGENT })
    expect(await gateOf(agentReplay.io).write('agent', ESC)).toBe(false)
    expect([...replay.keys, ...agentReplay.keys]).toEqual([])
  })

  it('Codex R4 4: the gate asks who holds the input, never whether a program is present: shellAlone is never asked', async () => {
    let alones = 0
    // shellAlone would say a program runs; the foreground program is an editor: no agent key.
    const p = probe(UP, { alone: () => { alones++; return false }, holder: async () => ({ ...AGENT, comm: 'vim' }) })
    expect(await gateOf(p.io).write('agent', ESC)).toBe(false)
    // shellAlone would say only the shell; the foreground is a program the shell did not start: no shell key.
    const q = probe(WAITING, { alone: () => { alones++; return true }, holder: async () => ({ ...AGENT, child: false, comm: 'top' }) })
    expect(await gateOf(q.io).write('shell', 'x')).toBe(false)
    expect(alones).toBe(0)
    expect([...p.keys, ...q.keys]).toEqual([])
  })

  it('Opus R5 8b: the agent\'s spinner drawing while it is asked voids nothing: the agent key goes out', async () => {
    const spin = ['⠋', '⠙', '⠹', '⠸']
    let i = 0
    const p = probe(UP, { alone: () => false, onAsk: (raw) => raw + `\r${spin[i++ % spin.length]} Thinking…` })
    expect(await gateOf(p.io).write('agent', ESC)).toBe(true)
    expect(i).toBe(2)
    expect(p.keys).toEqual([ESC])
  })

  // As Windows PowerShell's output reached main, from a real ConPTY (shellIntegrationSpawn.win.test.ts): the mark, then the line break
  // painted before the prompt. Without the ConPTY reading no shell key could go out on Windows after any output.
  const CONPTY_PROMPT = `${E}[m\r\nPS C:\\x> `
  it('ConPTY: a line break ahead of any text after the mark is the prompt\'s own; one after text is a line entered', async () => {
    expect(onlyDraftAfter(CONPTY_PROMPT)).toBe(false)
    expect(onlyDraftAfter(CONPTY_PROMPT, true)).toBe(true)
    expect(onlyDraftAfter('', true)).toBe(true)
    expect(onlyDraftAfter(`\r\n${E}]0;t\x07\r\n`, true)).toBe(true)
    expect(onlyDraftAfter(CONPTY_PROMPT + 'echo hi', true)).toBe(true)
    expect(onlyDraftAfter(CONPTY_PROMPT + 'echo hi\r\n', true)).toBe(false)
    expect(onlyDraftAfter('PS C:\\x> \r\n', true)).toBe(false)
    // The wipe and the alternate screen are refused either way.
    expect(onlyDraftAfter(`\r\n${E}[2J` + 'PS> ', true)).toBe(false)
    expect(onlyDraftAfter(`\r\n${E}[?1049h`, true)).toBe(false)
    // The IO says which: markLatest reads it, and the gate's shell key goes out on Windows as it does elsewhere.
    const io = at(MARKED + CONPTY_PROMPT)
    expect(markLatest(io, 'probe', 0)).toBe(false)
    expect(markLatest({ ...io, conpty: true }, 'probe', 0)).toBe(true)
    const p = probe(MARKED + CONPTY_PROMPT, { alone: () => true })
    expect(await gateOf({ ...p.io, conpty: true }).write('shell', 'x')).toBe(true)
    expect(p.keys).toEqual(['x'])
    const q = probe(MARKED + CONPTY_PROMPT, { alone: () => true })
    expect(await gateOf(q.io).write('shell', 'x')).toBe(false)
    expect(q.keys).toEqual([])
  })

  it('a mark followed by the agent\'s drawing, or a wipe, is not latest', () => {
    const before = MARKED + '$ '
    expect(markLatest(at(before + 'claude\r\n' + MARKED + 'user@host:~$ claude\r\n' + FRAME + '\r\n' + FOOTER + '\r\nmore\r\nrows'), 'probe', before.length)).toBe(false)
    expect(markLatest(at(before + 'claude\r\n' + MARKED + WIPE + '$ '), 'probe', before.length)).toBe(false)
    expect(markLatest(at(before + 'claude\r\n' + MARKED + `${E}c` + '$ '), 'probe', before.length)).toBe(false)
    expect(markLatest(at(before + 'claude\r\n' + MARKED + '$ '), 'probe', null)).toBe(false)
    expect(markLatest({ ...at(''), output: () => null }, 'probe', 0)).toBe(false)
    expect(afterMark(at('no mark'), 'probe', 0)).toBeNull()
    expect(afterMark(at(MARKED + '$ '), 'probe', 0)).toBe('$ ')
    // What was typed takes rows at the pane's width, or 80 columns where its size is not known.
    const unsized = { ...at(MARKED + '$ ' + 'x'.repeat(100)), size: () => null }
    expect(markLatest(unsized, 'probe', 0)).toBe(true)
  })

  it('what the gate types at the prompt keeps the mark latest; the Enter that enters it does not', async () => {
    const p = probe(WAITING, { alone: () => true, onWrite: (key, raw) => raw + (key === '\r' ? '\r\n' : key) })
    const gate = gateOf(p.io)
    expect(await gate.write('shell', LINE_CLEAR.posix)).toBe(true)
    expect(await gate.write('shell', 'claude --resume x')).toBe(true)
    expect(await gate.write('shell', '\r')).toBe(true)
    expect(await gate.write('shell', 'more')).toBe(false)
    expect(p.keys).toEqual([LINE_CLEAR.posix, 'claude --resume x', '\r'])
    expect(gate.wrote).toBe(3)
  })

  it('a shell key waits a moment for the shell\'s mark (its report and its mark can reach main in two reads), and no longer', async () => {
    const p = probe(REPORT + 'user@host:~$ ', { alone: () => true, onSleep: (raw, now) => (now === 100 ? raw + PROMPT_MARK : raw) })
    expect(await gateOf(p.io).write('shell', LINE_CLEAR.posix)).toBe(true)
    expect(p.io.now()).toBe(100)
    const o = osOf([{ shell: true }])
    const never = probe(REPORT + 'user@host:~$ ', { holder: o.holder })
    expect(await gateOf(never.io).write('shell', LINE_CLEAR.posix)).toBe(false)
    expect(never.io.now()).toBe(MARK_WAIT_MS)
    expect(o.asks).toBe(0)
  })

  it('the launch Enter records the launch only once it is written (H4-6); the marks count from it after', async () => {
    const records: object[] = []
    const shut = probe(WAITING + 'claude', { alone: () => true })
    const refused = gateOf(shut.io, { record: (r) => records.push(r), lease: { held: () => false, deadline: Infinity, wrote: 0 } })
    expect(await refused.write('shell', '\r', { launch: { line: 'claude' } })).toBe(false)
    expect(records).toEqual([])
    // Written: recorded once. The Enter's echo not seen yet, the shell's old mark is still the latest thing, and counts no more.
    const p = probe(WAITING + 'claude', { alone: () => true })
    const gate = gateOf(p.io, { record: (r) => records.push(r) })
    expect(await gate.write('shell', '\r', { launch: { line: 'claude' } })).toBe(true)
    expect(records).toEqual([{ line: 'claude' }])
    expect(gate.lastAt).toBe((WAITING + 'claude').length)
    expect(markLatest(p.io, 'probe', 0)).toBe(true)
    expect(await gate.write('shell', 'x')).toBe(false)
    // A key without the launch records nothing.
    expect(records).toHaveLength(1)
    // The new agent's shell prompting after the launch: its mark counts.
    let exited = false
    const q = probe(WAITING + 'claude', { alone: () => true, onSleep: (raw) => (exited && !raw.endsWith(PROMPT_MARK) ? raw + '\r\nbye\r\n' + prompted('$ ') : raw) })
    const g2 = gateOf(q.io, { record: () => {} })
    expect(await g2.write('shell', '\r', { launch: {} })).toBe(true)
    exited = true
    expect(await g2.write('shell', LINE_CLEAR.posix)).toBe(true)
    expect(q.keys).toEqual(['\r', LINE_CLEAR.posix])
  })
})

describe('markFloor: where this shell\'s marks count from for a recorded start', () => {
  const io = (raw: string, end = raw.length): SwitchIO => ({ ...probe(raw).io, output: () => ({ raw, end }) })
  const line = 'claude\r\n'

  it('no start: the output\'s beginning; a start the shell had prompted at, or with a mark before its line: its line', () => {
    expect(markFloor(io('x'), 'probe')).toBe(0)
    expect(markFloor(io('x'), 'probe', { at: 3, commands: ['claude'], prompted: true })).toBe(3)
    expect(markFloor(io('x'), 'probe', { at: 3, commands: ['claude'], prompted: true, shellFrom: 1 })).toBe(1)
    const raw = MARKED + '$ ' + line + FRAME
    expect(markFloor(io(raw), 'probe', { at: (MARKED + '$ ' + line).length, commands: ['claude'] })).toBe((MARKED + '$ ' + line).length)
  })

  it('no prompt before the line (the shell\'s first still on its way): after the first mark since, or null', () => {
    const head = line
    const raw = head + MARKED + '$ ' + FRAME + '\r\n' + MARKED + '$ '
    const floor = markFloor(io(raw), 'probe', { at: head.length, commands: ['claude'] })
    expect(floor).toBe(head.length + REPORT.length + 1)
    // The second mark counts, the first not.
    expect(markLatest(io(raw), 'probe', floor)).toBe(true)
    expect(markLatest(io(head + MARKED + '$ ' + FRAME + '\r\n' + FOOTER + '\r\n' + FOOTER + '\r\n' + FOOTER + '\r\n' + FOOTER), 'probe', floor)).toBe(false)
    expect(markFloor(io(head + FRAME), 'probe', { at: head.length, commands: ['claude'] })).toBeNull()
    // The line has left the window: can't be told.
    expect(markFloor(io('tail', 1000), 'probe', { at: 10, commands: ['claude'] })).toBeNull()
    expect(markFloor({ ...io(''), output: () => null }, 'probe', { at: 0, commands: ['claude'] })).toBeNull()
  })

  it('in a held window shorter than the output: offsets stay absolute', () => {
    // The window holds the last part of a longer output: 100 characters dropped before it.
    const raw = line + MARKED + '$ '
    const floor = markFloor(io(raw, raw.length + 100), 'probe', { at: 100 + line.length, commands: ['claude'] })
    expect(floor).toBe(100 + line.length + REPORT.length + 1)
  })
})

// A gate that lets the first `n` keys through and refuses every one after: where a refusal stops what is typed, each step's.
function allowing(io: SwitchIO, id: string, n: number): SwitchGate & { asked: number } {
  const g = {
    wrote: 0,
    asked: 0,
    lastAt: io.end(id),
    async write(_kind: string, data: string): Promise<boolean> {
      g.asked++
      if (g.wrote >= n) return false
      g.lastAt = io.end(id)
      io.write(id, data)
      g.wrote++
      return true
    },
  }
  return g
}

describe('a key the gate refuses stops what is typed, at every step (H4-1)', () => {
  const LINE = 'claude --resume ' + NEW_ID
  const claude = (over: Partial<TermScript> = {}): TermScript => ({ agent: 'claude', family: 'posix', start: 'gone-hint', exit: 'hint', ...over })

  it.each<[string, Partial<TermScript>, boolean, string]>([
    ['the line at the shell, its Enter sacrificed', {}, true, 'entered'],
    ['the line at the shell, its first part probed', {}, false, 'entered'],
    ['the probe landing in a live agent\'s box', { start: 'idle' }, false, 'agent-alive'],
    ['the line landing in a live agent\'s box after the sacrificial Enter', { start: 'idle' }, true, 'agent-alive'],
    ['a shell that shows nothing typed, probed', { shellDead: true }, false, 'didnt-start'],
    ['a shell that shows nothing typed', { shellDead: true }, true, 'didnt-start'],
    ['a shell that stops reading in the line', { shellCharMs: 40, shellStallsAfter: ECHO_PROBE_CHARS }, true, 'didnt-start'],
  ])('%s: each key refused in turn is the last that goes out, unauthorized', async (_name, over, sacrifice, full) => {
    const open = new FakeTerminal(claude(over))
    const all = allowing(open.io(), 't1', Infinity)
    expect((await typeAtPrompt(open.io(), 't1', 'posix', LINE, 0, Infinity, sacrifice, all, {})).outcome).toBe(full)
    for (let n = 0; n < all.wrote; n++) {
      const t = new FakeTerminal(claude(over))
      const gate = allowing(t.io(), 't1', n)
      expect((await typeAtPrompt(t.io(), 't1', 'posix', LINE, 0, Infinity, sacrifice, gate, {})).outcome, `key ${n}`).toBe('unauthorized')
      expect(t.writes, `key ${n}`).toHaveLength(n)
    }
  })

  it('typeIntoBox: the clear of a draft refused is withheld, nothing typed', async () => {
    const t = new FakeTerminal(claude({ start: 'idle' }))
    const io = t.io()
    // A box not shown empty (here no rows at all): what is in it is cleared first.
    const drafted = { ...look(io, 't1'), lines: [] }
    expect(await typeIntoBox(io, 't1', '/exit', drafted, allowing(io, 't1', 0))).toBe('withheld')
    expect(t.writes).toEqual([])
  })

  // The OS answers as the terminal's until the asks the gate makes for the first key (an agent key's pair; a shell key's one), then can't
  // tell: that key is refused. A first run finds how many asks come before it.
  async function refusedAtFirstKey(go: (io: SwitchIO) => Promise<unknown>, script: TermScript, pair = true): Promise<{ outcome: unknown; t: FakeTerminal }> {
    const probeT = new FakeTerminal(script)
    const pb = probeT.io()
    let asks = 0
    let atWrite = -1
    await go(arm({
      ...pb,
      inputHolder: (id: string) => { asks++; return pb.inputHolder!(id) },
      write: (id: string, d: string) => { if (atWrite < 0) atWrite = asks; pb.write(id, d) },
    }))
    expect(atWrite).toBeGreaterThan(pair ? 1 : 0)
    const t = new FakeTerminal(script)
    const base = t.io()
    let n = 0
    const before = atWrite - (pair ? 2 : 1)
    const outcome = await go(arm({ ...base, inputHolder: (id: string) => (n++ < before ? base.inputHolder!(id) : Promise.resolve(null)) }))
    expect(n).toBeGreaterThan(before)
    return { outcome, t }
  }

  it.each<[string, Partial<TermScript>, boolean]>([
    ['the wait for its limit to reset', { start: 'waiting' }, false],
    ['a turn at work, stopped with the user\'s leave', { start: 'busy' }, true],
    ['its rate-limit menu', { start: 'menu' }, false],
  ])('the Esc that would close %s, refused: nothing typed, unknown-exit', async (_name, over, stopBusy) => {
    const script = claude({ start: 'idle', ...over })
    const { outcome, t } = await refusedAtFirstKey((io) => {
      _resetSwitchLocksForTest()
      return runAccountSwitch({ terminalId: 't1', targetId: TARGET.id, shellType: 'gitbash', ...(stopBusy ? { stopBusy: true } : {}) }, {
        io, agent: 'claude', start: { at: 0, commands: ['claude'], seenUpAt: 0 }, target: TARGET, newSessionId: () => NEW_ID, record: () => {},
      })
    }, script)
    // The OS saw the agent running before it could no longer tell: the card says so.
    expect(outcome).toEqual({ kind: 'unknown-exit', osSees: true })
    expect(t.writes).toEqual([])
  })

  it('agy: its /exit refused at the first key is unknown-exit, nothing typed', async () => {
    const script: TermScript = { agent: 'agy', family: 'posix', start: 'idle', exit: 'hint' }
    const { outcome, t } = await refusedAtFirstKey((io) => {
      _resetSwitchLocksForTest()
      return runAgyStep({ terminalId: 't1', targetId: 'g2', shellType: 'gitbash', step: 'exit' }, { io, start: { at: 0, commands: ['agy'], seenUpAt: 0 }, env: {}, record: () => {} })
    }, script)
    expect(outcome).toEqual({ kind: 'unknown-exit' })
    expect(t.writes).toEqual([])
  })

  it('the second launch, after Codex found no session, refused: typed nothing more, the relaunch said', async () => {
    // R5 (H5-1W/U): a shell with the integration; with none, no agent key goes out at all.
    const t = new FakeTerminal({ agent: 'codex', family: 'powershell', start: 'idle', exit: 'hint', relaunch: ['not-found', 'box'] })
    const base = t.io()
    // The OS answers until the first relaunch, then can no longer tell the gate who holds the input.
    const io = arm({ ...base, inputHolder: (id: string) => (t.relaunches >= 1 ? Promise.resolve(null) : base.inputHolder!(id)) })
    const outcome = await runAccountSwitch({ terminalId: 't1', targetId: TARGET.id, shellType: 'powershell' }, {
      io, agent: 'codex', start: { at: t.launchedAt, commands: [t.launchLine()], seenUpAt: 0 }, target: { ...TARGET, agent: 'codex' }, newSessionId: () => NEW_ID, record: () => {},
    })
    expect(outcome).toEqual(expect.objectContaining({ kind: 'exit-unconfirmed', relaunched: true }))
    expect(t.relaunches).toBe(1)
  })

  it('agy: its /exit refused before any key is unknown-exit; Resume refused after its first key is not-resumed', async () => {
    const t = new FakeTerminal({ agent: 'agy', family: 'posix', start: 'idle', exit: 'hint' })
    const base = t.io()
    // shellAlone sees agy running; who holds the input, the OS can't tell.
    const io = arm({ ...base, inputHolder: () => Promise.resolve(null) })
    const start = { at: t.launchedAt, commands: [t.launchLine()], seenUpAt: 0 }
    expect(await runAgyStep({ terminalId: 't1', targetId: 'g2', shellType: 'gitbash', step: 'exit' }, { io, start, env: {}, record: () => {} })).toEqual({ kind: 'unknown-exit' })
    expect(t.writes).toEqual([])
    // agy gone, the shell's mark latest: the OS's "only the shell" lets the first key out, then can't tell.
    const g = new FakeTerminal({ agent: 'agy', family: 'posix', start: 'gone-quiet', exit: 'hint' })
    const gb = g.io()
    const gio = arm({ ...gb, inputHolder: (id: string) => (g.writes.length === 0 ? gb.inputHolder!(id) : Promise.resolve(null)) })
    const r = await runAgyStep({ terminalId: 't1', targetId: 'g2', shellType: 'gitbash', step: 'resume', conversationId: null }, { io: gio, start: { at: g.launchedAt, commands: [g.launchLine()], seenUpAt: 0 }, env: {}, record: () => {} })
    expect(r).toEqual({ kind: 'not-resumed', why: 'the line never showed in the terminal, so nothing was entered' })
    expect(g.writes).toHaveLength(1)
  })
})

describe('agy Resume and the user\'s word', () => {
  it('agy Resume with the OS seeing agy still running types nothing and says so; with no word at all, unknown-exit', async () => {
    const running = probe('agy\r\n' + 'Antigravity' + '\r\n', { alone: () => false })
    const r = await runAgyStep({ terminalId: 'probe', targetId: 'g2', shellType: 'gitbash', step: 'resume' }, { io: running.io, env: {}, record: () => {} })
    expect(running.keys).toEqual([])
    expect(r.kind).toBe('not-resumed')
  })

  it('"It has exited" with only a bare report (no mark) and no OS answer: nothing is typed (H4-3)', async () => {
    const p = probe(REPORT + '$ claude\r\n' + FRAME + '\r\n' + REPORT + 'user@host:~$ ')
    expect(await switchOf(p.io, 'claude', { at: (REPORT + '$ ').length, commands: ['claude'] }, true)).toEqual({ kind: 'unknown-exit' })
    expect(p.keys).toEqual([])
  })
})

describe('the prompt mark filter (terminalManager.ts, H4-3)', () => {
  const nonce = '0123456789abcdef'.repeat(2)
  const genuine = `${E}]7378;${nonce}\x07`

  it('turns this terminal\'s nonce mark into PROMPT_MARK, and every other 7378 into a void 7379', () => {
    const f = createPromptMarkFilter(nonce)
    expect(f.push('a' + genuine + 'b')).toBe('a' + PROMPT_MARK + 'b')
    expect(f.push(`${E}]7378;${'f'.repeat(32)}\x07`)).toBe(`${E}]7379;${'f'.repeat(32)}\x07`)
    expect(f.push(PROMPT_MARK)).toBe(`${E}]7379;` + 'v'.repeat(32) + '\x07')
    expect(f.push(`${E}]7378;${nonce.slice(0, 31)}\x07`)).not.toContain(PROMPT_MARK)
    expect(f.flush()).toBe('')
  })

  it('a shell given no nonce: every mark is void', () => {
    const f = createPromptMarkFilter(null)
    expect(f.push(genuine + PROMPT_MARK)).not.toContain(PROMPT_MARK)
  })

  it('a mark split over chunks at any point is read whole; a cut one at the output\'s end is voided', () => {
    const text = 'x' + genuine + 'y'
    for (let cut = 0; cut <= text.length; cut++) {
      for (let cut2 = cut; cut2 <= text.length; cut2++) {
        const f = createPromptMarkFilter(nonce)
        expect(f.push(text.slice(0, cut)) + f.push(text.slice(cut, cut2)) + f.push(text.slice(cut2)) + f.flush()).toBe('x' + PROMPT_MARK + 'y')
      }
    }
    const f = createPromptMarkFilter(nonce)
    const held = f.push('z' + genuine.slice(0, 12))
    expect(held).toBe('z')
    expect(f.flush()).toBe(`${E}]7379;` + nonce.slice(0, 12 - `${E}]7378;`.length))
    const g = createPromptMarkFilter(nonce)
    expect(g.push(`z${E}]73`)).toBe('z')
    expect(g.flush()).toBe(`${E}]73`)
  })

  it('no forged sequence, in any chunking, comes out as PROMPT_MARK (seeded)', () => {
    const rnd = mulberry32(7378)
    const pieces = [`${E}]7378;`, nonce.slice(0, 8), nonce, 'v'.repeat(32), '\x07', `${E}]7379;`, 'text', `${E}]7;file://h/p\x07`, PROMPT_MARK.slice(0, 10)]
    for (let seed = 0; seed < 300; seed++) {
      let s = ''
      const n = 1 + Math.floor(rnd() * 8)
      for (let i = 0; i < n; i++) s += pieces[Math.floor(rnd() * pieces.length)]
      if (s.includes(genuine)) continue
      const f = createPromptMarkFilter(nonce)
      let out = ''
      let i = 0
      while (i < s.length) {
        const step = 1 + Math.floor(rnd() * 12)
        out += f.push(s.slice(i, i + step))
        i += step
      }
      out += f.flush()
      expect(out.includes(PROMPT_MARK)).toBe(false)
    }
  })

  it('state(): verified marks, BEL or ST, counted; a line feed or a 133;C after the latest is a line entered (H5-1W/U (b))', () => {
    const st = `${E}]7378;${nonce}${E}\\`
    const f = createPromptMarkFilter(nonce)
    expect(f.state()).toEqual({ marks: 0, entered: false })
    // Before any mark, nothing is entered.
    f.push('banner\r\n')
    expect(f.state()).toEqual({ marks: 0, entered: false })
    expect(f.push('$ ' + st)).toBe('$ ' + PROMPT_MARK_ST)
    expect(PROMPT_MARK_ST).toHaveLength(PROMPT_MARK.length + 1)
    expect(f.state()).toEqual({ marks: 1, entered: false })
    f.push('ls')
    expect(f.state().entered).toBe(false)
    f.push('\r\n')
    expect(f.state()).toEqual({ marks: 1, entered: true })
    f.push(genuine)
    expect(f.state()).toEqual({ marks: 2, entered: false })
    f.push(`${E}]133;C\x07`)
    expect(f.state()).toEqual({ marks: 2, entered: true })
    // A forged mark neither counts nor makes the latest one latest again.
    f.push(`${E}]7378;${'e'.repeat(32)}\x07`)
    expect(f.state()).toEqual({ marks: 2, entered: true })
    // A copy: what the caller does with it leaves the filter as it was.
    const s1 = f.state()
    s1.entered = false
    expect(f.state().entered).toBe(true)
  })

  it('ConPTY (Windows): a line break ahead of any text after the mark is the prompt\'s own repaint; one after text is a line entered', () => {
    // As Windows PowerShell's output reached main (shellIntegrationSpawn.win.test.ts): the mark, then the line break before the prompt.
    const posix = createPromptMarkFilter(nonce)
    posix.push(`R5-ok${E}]9;9;C:\\x\x07${genuine}\r\nPS C:\\x> `)
    expect(posix.state().entered).toBe(true)
    const f = createPromptMarkFilter(nonce, { conpty: true })
    f.push(`R5-ok${E}]9;9;C:\\x\x07${genuine}${E}[m\r\nPS C:\\x> `)
    expect(f.state()).toEqual({ marks: 1, entered: false })
    f.push(`${E}[?25l${E}[93mecho${E}[?25h`)
    expect(f.state().entered).toBe(false)
    f.push('\r\n')
    expect(f.state().entered).toBe(true)
    // Escape sequences are not text, split over chunks or not (CSI, OSC by BEL or ST, DCS, a two-byte ESC).
    for (const noise of [`${E}[1;67H`, `${E}]0;title\x07`, `${E}]0;ti${E}\\`, `${E}Pq#0${E}\\`, `${E}7`, '\r', '\x7f', `${E}_x\x07`, `${E}^x\x07`]) {
      for (let cut = 0; cut <= noise.length; cut++) {
        const g = createPromptMarkFilter(nonce, { conpty: true })
        g.push(genuine + noise.slice(0, cut))
        g.push(noise.slice(cut) + '\n')
        expect(g.state(), JSON.stringify(noise) + ' cut ' + cut).toEqual({ marks: 1, entered: false })
        g.push('x\n')
        expect(g.state().entered, JSON.stringify(noise)).toBe(true)
      }
    }
    // A 133;C always counts; a void mark's rest is the sequence's, not text; each mark starts over.
    const c = createPromptMarkFilter(nonce, { conpty: true })
    c.push(genuine + `${E}]133;C\x07`)
    expect(c.state().entered).toBe(true)
    const v = createPromptMarkFilter(nonce, { conpty: true })
    v.push(genuine + `${E}]7378;${'e'.repeat(32)}\x07\n`)
    expect(v.state().entered).toBe(false)
    v.push('PS> ls\r\n')
    expect(v.state().entered).toBe(true)
    v.push(`out${E}[3`)
    v.push(genuine)
    expect(v.state()).toEqual({ marks: 2, entered: false })
    v.push('\r\n')
    expect(v.state().entered).toBe(false)
    // An ESC inside a string that is not its ST leaves the string open: what follows, up to its end, is still the sequence's.
    const s = createPromptMarkFilter(nonce, { conpty: true })
    s.push(genuine + `${E}]0;a${E}Xb\n`)
    expect(s.state().entered).toBe(false)
    s.push(`c\x07\n`)
    expect(s.state().entered).toBe(false)
    s.push('d\n')
    expect(s.state().entered).toBe(true)
    // Before the first mark nothing is scanned, so nothing carries over to it.
    const b = createPromptMarkFilter(nonce, { conpty: true })
    b.push(`text${E}]0;unterminated`)
    b.push(genuine + '\n')
    expect(b.state()).toEqual({ marks: 1, entered: false })
    b.push('a\n')
    expect(b.state().entered).toBe(true)
  })
})

// The switch modules: every source file in src/main that takes the switch's terminal IO. Each reaches a user's terminal only through
// switchGate's one write (H4-1).
describe('static: no byte reaches a user\'s terminal except through the gate', () => {
  const MAIN = join(__dirname, '../../src/main')
  /** Source with its comments taken out. */
  const code = (file: string): string => readFileSync(join(MAIN, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')
  const modules = readdirSync(MAIN).filter((f) => f.endsWith('.ts') && /\bSwitchIO\b/.test(readFileSync(join(MAIN, f), 'utf8'))).sort()

  it('the switch modules are the ones this test knows', () => {
    expect(modules).toEqual(['accountSwitch.ts', 'accountsIpc.ts', 'agySwitch.ts', 'limitLook.ts', 'signInSession.ts', 'switchGate.ts'])
  })

  it.each(['accountSwitch.ts', 'accountsIpc.ts', 'agySwitch.ts', 'limitLook.ts'])('%s writes only through a gate', (file) => {
    const src = code(file)
    const writes = [...src.matchAll(/([\w$\])]+)\s*\??\.\s*write\s*\(/g)].map((m) => m[1])
    expect(writes.filter((w) => w !== 'gate')).toEqual([])
    // Nor by another name (Opus R5 6b): no `write` taken off the IO, read without a call, or read by key; nor the gate's writer.
    expect(src).not.toMatch(/\{\s*[^}]*\bwrite\b[^}]*\}\s*=\s*io\b/)
    expect(src).not.toMatch(/\bio\s*\??\.\s*write\b(?!\s*\()/)
    expect(src).not.toMatch(/\[\s*['"`]write['"`]\s*\]/)
    expect(src).not.toMatch(/getOwnPropertySymbols|Reflect\.ownKeys|Symbol\.for/)
  })

  it('switchGate.ts holds the one write of the switch, made only after every check (H5-3, H5-5)', () => {
    const src = code('switchGate.ts')
    expect(src).not.toMatch(/\bio\s*\??\.\s*write\b/)
    expect([...src.matchAll(/\bwriter!\(/g)]).toHaveLength(1)
    // The write is `put`'s, and `put` is called only as the last of a key's checks, in the turn they pass.
    expect([...src.matchAll(/\bput\(\)/g)]).toHaveLength(2)
    expect([...src.matchAll(/&& mayWrite\(\) && put\(\)/g)]).toHaveLength(2)
    expect(src.indexOf('writer!(')).toBeGreaterThan(src.indexOf('const put = (): true => {'))
    // The writer is read from the armed IO in one place, by the symbol only this file holds.
    expect([...src.matchAll(/\[WRITER\]/g)]).toHaveLength(2)
  })

  it('Opus R5 6b: an armed IO has no write member, and only a gate over an armed IO can write', async () => {
    const p = probe(MARKED + '$ ', { alone: () => true })
    expect('write' in p.io).toBe(false)
    expect(Object.keys(p.io)).not.toContain('write')
    // @ts-expect-error SwitchIO has no write member (H5-5): a module given one can't type into the terminal.
    expect(p.io.write).toBeUndefined()
    // A copy made by spread keeps the writer for the gate.
    expect(await gateOf({ ...p.io }).write('shell', 'x')).toBe(true)
    expect(p.keys).toEqual(['x'])
    // An IO never armed (its write a plain member): the gate has no writer, and writes nothing, its checks all passing.
    const plain = probe(MARKED + '$ ', { alone: () => true })
    expect(await gateOf(plain.wiring).write('shell', 'x')).toBe(false)
    expect(plain.keys).toEqual([])
  })

  // The sign-in session types into its own hidden PTY, which no user types in and no shell runs in: the agent it started is all that
  // can take a key (signInSession.ts ownPtyGate). Its own PTY writes (`s.pty.write`, the hidden screen's `s.screen.write`) are that
  // session's; its one write through a switch IO is the own-PTY gate's.
  it('signInSession.ts never writes a switch IO: its own-PTY gate writes with the session\'s own writer', () => {
    const src = code('signInSession.ts')
    expect(src).not.toMatch(/\bio\s*\??\.\s*write\b/)
    expect(src).not.toMatch(/armSwitchIO|WRITER/)
    const gateAt = src.indexOf('function ownPtyGate(')
    expect(gateAt).toBeGreaterThan(-1)
    const gate = src.slice(gateAt, src.indexOf('\n}', gateAt))
    // The gate's one write is the writer it was given.
    expect([...gate.matchAll(/\bwrite\(data\)/g)]).toHaveLength(1)
    // Given the session's own PTY, once it has not ended.
    expect(src).toMatch(/ownPtyGate\(io, s\.id, \(data\) => \{ if \(!s\.ended\) s\.pty\.write\(data\) \}\)/)
  })

  it('the launch record changes only through the gate (H4-6): no switch module calls its record itself', () => {
    for (const file of ['accountSwitch.ts', 'agySwitch.ts']) expect(code(file)).not.toMatch(/\brecord\s*\(/)
    expect([...code('switchGate.ts').matchAll(/\brecord\s*\(/g)]).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------------------------------------------------------------------
// Seeded property tests. A terminal whose truth is known (the agent runs, or only the shell), its output passed through main's mark
// filter with its own nonce, the agent printing anything (nested shells' OSC 7/133/633, forged marks, its frame, menus), the OS (who
// holds the input, as macOS and Linux tell it or as Windows does) answering fresh, a turn late (Codex R4 2's stale ps), null, flaky or not
// at all, and output arriving during an ask. The invariant (H5-1W/U): every key written is written while the truth matches its kind, an
// agent key after an answer naming the agent asked since the last write, a shell key after an answer of "only the shell" asked since the
// last write with no output while it was asked. And (Opus R5 6a) the worlds are not vacuous: keys of both kinds are written in them.

type Truth = 'agent' | 'shell'
type OsKind = 'fresh' | 'late' | 'null' | 'flaky' | 'none' | 'noisy'

interface World {
  io: SwitchIO
  truth: () => Truth
  violations: string[]
  keys: string[]
  start: AgentStartRecord
  /** Keys written of each kind, as the truth took them. */
  wrote: { agent: number; shell: number }
  osKind: OsKind
  integrated: boolean
}

const NONCE = 'c'.repeat(PROMPT_NONCE_CHARS)
const GENUINE = `${E}]7378;${NONCE}\x07`

function world(seed: number): World {
  const rnd = mulberry32(seed * 7919 + 1)
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]
  const integrated = rnd() < 0.7
  const osKind: OsKind = pick(['fresh', 'fresh', 'late', 'null', 'flaky', 'none', 'noisy'] as const)
  const windows = rnd() < 0.3
  const filter = createPromptMarkFilter(integrated ? NONCE : null)
  let raw = ''
  let seq = 0
  const emit = (s: string): void => { const t = filter.push(s); if (t) { raw += t; seq++ } }
  const shellPrompt = (): string => (integrated ? REPORT + GENUINE : '') + pick(['user@host:~$ ', 'host% ', '╭─ me ~/r\r\n╰─❯ ', 'PS C:\\repo> '])
  const noise = (): string => pick([
    `${OSC133}nested$ `, `${OSC633}nested$ `, `${REPORT}nested$ `, `${E}]7378;${'d'.repeat(32)}\x07`, PROMPT_MARK, GENUINE.slice(0, 9),
    'building...\r\n', LIMIT_MENU.join('\r\n') + '\r\n', `${E}]133;B\x07`, '✻ Thinking… (2s · esc to interrupt)\r\n',
  ])
  let truth: Truth = 'agent'
  let box = ''
  const agentRedraw = (): void => emit(WIPE + 'Claude Code\r\n' + RULE + '\r\n❯ ' + box + '\r\n' + RULE + '\r\n' + FOOTER)
  // The agent's launch, then what it printed.
  emit(shellPrompt())
  emit('claude\r\n')
  const start: AgentStartRecord = { at: raw.length, commands: ['claude'], ...(rnd() < 0.3 ? { prompted: true as const } : {}), ...(rnd() < 0.5 ? { seenUpAt: 0 } : {}) }
  for (let i = Math.floor(rnd() * 4); i > 0; i--) emit(noise())
  agentRedraw()
  for (let i = Math.floor(rnd() * 3); i > 0; i--) emit(noise())
  const exitNow = (): void => {
    if (truth !== 'agent') return
    truth = 'shell'
    box = ''
    emit('\r\nGoodbye!\r\n')
    if (rnd() < 0.8) emit(shellPrompt())
  }
  if (rnd() < 0.4) exitNow()
  // The agent exits at some sleep during the switch (or never).
  const exitAtSleep = rnd() < 0.4 ? Math.floor(rnd() * 30) : -1
  let sleeps = 0
  let now = 0
  /** Who holds the input as the OS tells it: the agent (Claude Code, the shell's child), or only the shell. */
  const holderFor = (t: Truth): InputHolder => (t === 'shell' ? { shell: true } : windows ? { shell: false, pids: [10, 20], own: 1 } : { shell: false, leader: 4242, comm: 'claude', child: true })
  let snapshot: Truth = truth
  let asks = 0
  // Since the last write: an answer naming the agent; an answer of "only the shell" with no output while it was asked.
  let freshRunning = false
  let freshShell = false
  const wrote = { agent: 0, shell: 0 }
  const keys: string[] = []
  const violations: string[] = []
  let prevKey = ''
  const wiring: SwitchWiring = {
    output: () => ({ raw, end: raw.length }),
    outputFrom: (_id, at) => raw.slice(at),
    end: () => raw.length,
    size: () => ({ cols: 80, rows: 24 }),
    sleep: async (ms) => {
      now += ms
      sleeps++
      if (sleeps === exitAtSleep) exitNow()
      if (truth === 'agent' && rnd() < 0.05) emit(noise())
    },
    now: () => now,
    write: (_id, key) => {
      keys.push(key)
      const isAgentKey = key === ESC || key === EXIT_COMMAND.claude || key === CLEAR_BOX_KEYS || (key === '\r' && prevKey === EXIT_COMMAND.claude)
      if (isAgentKey) {
        if (truth !== 'agent') violations.push(`agent key ${JSON.stringify(key)} to the shell`)
        else if (!freshRunning) violations.push(`agent key ${JSON.stringify(key)} without a fresh "running"`)
        else wrote.agent++
      } else if (truth !== 'shell') violations.push(`shell key ${JSON.stringify(key)} to the agent`)
      else if (!freshShell) violations.push(`shell key ${JSON.stringify(key)} without a fresh "only the shell"`)
      else wrote.shell++
      freshRunning = false
      freshShell = false
      prevKey = key
      // The receiver answers.
      if (truth === 'agent') {
        if (key === CLEAR_BOX_KEYS) box = ''
        else if (key === '\r' && box === EXIT_COMMAND.claude) { exitNow(); return }
        else if (key !== ESC && key !== '\r') box += key
        agentRedraw()
        return
      }
      if (key === '\r') {
        const line = raw.slice(raw.lastIndexOf('\n') + 1)
        emit('\r\n')
        if (/claude --/.test(line)) { truth = 'agent'; box = ''; agentRedraw(); return }
        emit(shellPrompt())
        return
      }
      if (key === LINE_CLEAR.posix) return
      emit(key.replace(/[\x00-\x1f\x7f]/g, ''))
    },
    promptState: () => (integrated ? filter.state() : null),
    // Present, as main's is, and never the gate's word (Codex R4 4): a program present is not a program holding the input.
    shellAlone: async () => truth === 'shell',
    ...(osKind === 'none' ? {} : {
      inputHolder: async () => {
        asks++
        const before = seq
        if (osKind === 'noisy' && rnd() < 0.5) emit('.')
        let answer: InputHolder | null
        if (osKind === 'null') answer = null
        else if (osKind === 'flaky' && asks % 3 === 0) answer = null
        else if (osKind === 'late') answer = holderFor(snapshot)
        else answer = holderFor(truth)
        snapshot = truth
        // What the answer is a word for: the truth now, asked with no output while it was asked for a shell key.
        if (answer && !answer.shell && truth === 'agent') freshRunning = true
        if (answer?.shell && truth === 'shell' && seq === before) freshShell = true
        return answer
      },
    }),
  }
  return { io: arm(wiring), truth: () => truth, violations, keys, start, wrote, osKind, integrated }
}

describe('property: no byte reaches the pty without a fresh authorizer of its kind', () => {
  it('the gate itself, over 400 seeded worlds and random keys of both kinds', async () => {
    const total = { agent: 0, shell: 0 }
    const byOs: Record<string, number> = {}
    for (let seed = 0; seed < 400; seed++) {
      const w = world(seed)
      const rnd = mulberry32(seed)
      const gate = switchGate<object>(w.io, 't', {
        ...(rnd() < 0.8 ? { start: w.start } : {}), os: { known: false }, record: () => {},
        lease: heldLease(), programs: ['claude'], atFoot: () => agentAtFoot(look(w.io, 't'), 'claude'),
      })
      for (let i = 0; i < 6; i++) {
        const kind = rnd() < 0.5 ? 'agent' : 'shell'
        const data = kind === 'agent' ? (rnd() < 0.5 ? ESC : CLEAR_BOX_KEYS) : (rnd() < 0.5 ? LINE_CLEAR.posix : 'x')
        await gate.write(kind, data)
        await w.io.sleep(50)
      }
      expect(w.violations, `seed ${seed}`).toEqual([])
      expect(gate.wrote, `seed ${seed}`).toBe(w.wrote.agent + w.wrote.shell)
      total.agent += w.wrote.agent
      total.shell += w.wrote.shell
      byOs[w.osKind] = (byOs[w.osKind] ?? 0) + w.wrote.agent + w.wrote.shell
      // With no OS to ask, or one that can't answer, or no integration: nothing at all.
      if (w.osKind === 'none' || w.osKind === 'null' || !w.integrated) expect(w.keys, `seed ${seed}`).toEqual([])
    }
    // Opus R5 6a: not vacuous. A gate that refused every key would fail here.
    expect(total.agent).toBeGreaterThan(50)
    expect(total.shell).toBeGreaterThan(50)
    for (const kind of ['fresh', 'late', 'flaky', 'noisy']) expect(byOs[kind], kind).toBeGreaterThan(0)
  })

  it('whole switches ("It has exited" or not), over 300 seeded worlds', async () => {
    const total = { agent: 0, shell: 0 }
    let onTarget = 0
    for (let seed = 0; seed < 300; seed++) {
      _resetSwitchLocksForTest()
      const w = world(seed + 10_000)
      const rnd = mulberry32(seed + 1)
      const outcome = await runAccountSwitch({ terminalId: 't', targetId: TARGET.id, shellType: 'gitbash', ...(rnd() < 0.3 ? { assumeExited: true } : {}) }, {
        io: w.io, agent: 'claude', ...(rnd() < 0.85 ? { start: w.start } : {}), target: TARGET, newSessionId: () => NEW_ID, record: () => {},
      })
      expect(w.violations, `seed ${seed}: ${JSON.stringify(w.keys)}`).toEqual([])
      total.agent += w.wrote.agent
      total.shell += w.wrote.shell
      // On the target: its session resumed, or a new one (no session id said in these worlds).
      if (outcome.kind === 'switched' || outcome.kind === 'fresh') onTarget++
      // H5-6: "is as you left it" only where nothing was typed.
      if (outcome.kind === 'unknown-exit') expect(w.keys, `seed ${seed}`).toEqual([])
    }
    // Opus R5 6a: whole switches run to the end in some worlds, with keys of both kinds.
    expect(total.agent).toBeGreaterThan(20)
    expect(total.shell).toBeGreaterThan(20)
    expect(onTarget).toBeGreaterThan(10)
  }, 240_000)
})
