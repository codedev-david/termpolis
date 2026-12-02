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
import { ACCEPT_MARK, BUFFER_CHORD_KEYS, BUF_MARK_HEAD, CONT_MARK, HOOKED_MARK, PROMPT_MARK, PROMPT_MARK_HEAD, PROMPT_MARK_ST, PROMPT_NONCE_CHARS, createPromptMarkFilter, lastBufferMark, lastPromptMark } from '../../src/main/shellIntegration'
import { FRESH_TRIES, MARK_WAIT_MS, QUIET_MS, SETTLE_MAX_MS, afterCursorFor, afterMark, lineEntered, markFloor, markLatest, nextDraft, promptRule, shellUnhooked, switchGate } from '../../src/main/switchGate'
import { CLEAR_BOX_KEYS, EXIT_COMMAND, LINE_CLEAR, NO_HOOK_WHY, REFUSAL_SAYS } from '../../src/shared/accountSwitch'
import type { SwitchOutcome } from '../../src/shared/accountSwitch'
import type { GateLease, GateOptions, SwitchGate } from '../../src/main/switchGate'
import type { SwitchWiring } from '../../src/main/accountSwitch'
import type { InputHolder } from '../../src/main/shellAlone'
import type { PromptState, ShellKind } from '../../src/main/shellIntegration'
import { AGENT_CLAIM, AGENT_PID, AGENT_START, FakeTerminal, SHELL_PID, agentInForeground, agentRows, arm, holderOf, launchWriteOf, promptStateOf, proofViewOf } from './_switchTerminal'
import type { AgentClaim } from '../../src/main/agentProof'
import type { TermScript } from './_switchTerminal'
import { agentUiAtFoot } from '../../src/shared/agentStatusDetector'
import type { AccountAgent, AgentAccount } from '../../src/shared/agentAccounts'
import { mulberry32 } from './_transcriptFixture'
import { Terminal as HeadlessTerminal } from '@xterm/headless'
import { plain } from '../../src/main/accountSwitch'
import { appendOutput, readOutput, readOutputFrom, replayPreamble } from '../../src/main/terminalOutputBuffer'
import type { OutputBuffers } from '../../src/main/terminalOutputBuffer'
import { signInText } from '../../src/shared/signInScreens'
import { screenOf } from '../../src/shared/terminalScreen'
import { stripAnsi } from '../../src/renderer/src/lib/exportTerminal'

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
/** The report with this terminal's shell's verified mark after it, as main's buffer holds it: a shell that prints accepted marks (zsh,
 *  fish, bash 4.4 and later). bash before 4.4's plain mark is refused at once, 'no-hook' (HOLD-C R8 HC-8). */
const MARKED = REPORT + HOOKED_MARK
/** A prompt as this terminal's shell prints it since HOLD-C R5: its report, the prompt, and its verified mark ending it. */
const prompted = (text: string): string => REPORT + text + HOOKED_MARK
/** A hooked prompt mark (PSReadLine's, Git Bash's) carrying the last line of its prompt, as ConPTY's prompt rule reads it (H7-1). */
const hooked = (tail: string): string => PROMPT_MARK_HEAD + ';H;' + tail + ''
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
  /** The pids proven to be the agent's (H7-5): its MCP server's word. Absent: the agent's, AGENT_PID. */
  proofs?: AgentClaim[]
  /** The shell's kind, as terminalManager names it; absent, none said. */
  shell?: ShellKind
} = {}): Probe {
  let raw = initial
  let now = 0
  const keys: string[] = []
  const answer = opts.holder ?? (opts.alone ? async () => holderOf(opts.alone!(true)) : undefined)
  const holder = answer && (async () => {
    if (opts.onAsk) raw = opts.onAsk(raw)
    return answer()
  })
  const launch = launchWriteOf(initial)
  const wiring: SwitchWiring = {
    output: () => ({ raw, end: raw.length }),
    outputFrom: (_id, at) => raw.slice(Math.max(0, at)),
    end: () => raw.length,
    // main's record of the last write but the switch's (1.63.4): the launch line's Enter, where the probe starts with one.
    lastWrite: () => launch,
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
    agentProof: () => proofViewOf(opts.proofs ?? [AGENT_CLAIM]),
    ...(opts.shell ? { shell: () => opts.shell! } : {}),
  }
  return { io: arm(wiring), wiring, keys, raw: () => raw }
}

/** A lease held for good, as a gate's tests need one (accountSwitch.ts's is tests/electron/switchLease.test.ts). */
const heldLease = (): GateLease => ({ held: () => true, deadline: Infinity, wrote: 0 })

/** A gate over `io` with what a switch gives it: a held lease, Claude Code's program name, its UI at the foot. */
function gateOf(io: SwitchIO, opts: Partial<GateOptions<object>> = {}): SwitchGate {
  return switchGate(io, 'probe', { os: { known: false }, lease: heldLease(), atFoot: () => true, ...opts })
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
    expect(await switchOf(p.io, 'claude', undefined, true)).toEqual({ kind: 'unknown-exit', refusal: 'mark-stale' })
    expect(p.keys).toEqual([])
  })

  it(':83 agy Resume into an unverified screen with no OS answer sends no key: unknown-exit', async () => {
    const p = probe('agy is waiting for a menu choice')
    const outcome = await runAgyStep({ terminalId: 'probe', targetId: 'g2', shellType: 'gitbash', step: 'resume' }, { io: p.io, env: {}, record: () => {} })
    expect(p.keys).toEqual([])
    expect(outcome).toEqual({ kind: 'unknown-exit', refusal: 'mark-stale' })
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
    const shell = filter.push(REPORT + `${E}]7378;${nonce};H\x07` + '$ ')
    const before = shell
    // The agent prints a mark of its own, and the very mark main's buffer holds (its letters are no nonce).
    const agent = filter.push(LIVE + '\r\n' + REPORT + `${E}]7378;${'b'.repeat(PROMPT_NONCE_CHARS)};H\x07` + PROMPT_MARK + HOOKED_MARK + 'nested$ ')
    expect(before).toContain(HOOKED_MARK)
    expect(agent).not.toContain(PROMPT_MARK_HEAD)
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
    // The line is proven empty: its first key is the Enter, and no line clear is ever typed (1.63.4).
    expect(p.keys[0]).toBe('\r')
    expect(p.keys.some((k) => k.includes(LINE_CLEAR.posix))).toBe(false)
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
    // The line is proven empty: its first key is the Enter, and no line clear is ever typed (1.63.4).
    expect(p.keys[0]).toBe('\r')
    expect(p.keys.some((k) => k.includes(LINE_CLEAR.posix))).toBe(false)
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
    // The line is proven empty: its first key is the Enter, and no line clear is ever typed (1.63.4).
    expect(p.keys[0]).toBe('\r')
    expect(p.keys.some((k) => k.includes(LINE_CLEAR.posix))).toBe(false)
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
  const AGENT: InputHolder = agentInForeground('claude')
  /** The OS's answer with `pid`, the shell's child started at the agent's time, leading the foreground. */
  const inForeground = (pid: number, comm = 'claude'): InputHolder => ({ shell: false, leader: pid, comm, child: true, group: [pid], fg: pid, rows: agentRows(comm, pid) })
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
    const win = probe(UP, { holder: async () => ({ shell: false, pids: [SHELL_PID, AGENT_PID], own: 1 }) })
    expect(await gateOf(win.io).write('agent', ESC)).toBe(true)
    // A name authorizes nothing (H7-5): the proven pid does, under any name a script's interpreter runs as.
    const node = probe(UP, { holder: async () => ({ ...AGENT, comm: 'node' }) })
    expect(await gateOf(node.io).write('agent', ESC)).toBe(true)
    // Named "claude" and the shell's child, its pid proven by nothing: no key, agent-unproven.
    const named = probe(UP, { holder: async () => AGENT, proofs: [] })
    const ng = gateOf(named.io)
    expect(await ng.write('agent', ESC)).toBe(false)
    expect(ng.lastRefusal).toBe('agent-unproven')
    expect(named.keys).toEqual([])
  })

  it('an agent key needs every one of its conditions: without any, nothing is written', async () => {
    const cases: [string, string, ProbeOpts, Partial<GateOptions<object>>][] = [
      ['the OS sees only the shell', UP, { holder: async () => ({ shell: true }) }, {}],
      ['the OS can\'t answer', UP, { holder: async () => null }, {}],
      ['no OS to ask', UP, {}, {}],
      ['the OS\'s ask fails', UP, { holder: () => Promise.reject(new Error('ps failed')) }, {}],
      ['a pager in the foreground (Codex R4 4)', UP, { holder: async () => inForeground(77, 'less') }, {}],
      ['a foreground program no proof names (Codex R4 4, H7-5)', UP, { holder: async () => ({ ...inForeground(78), child: false }) }, {}],
      ['the agent\'s pid proven by nothing (H7-5)', UP, { holder: async () => AGENT, proofs: [] }, {}],
      ['a proof of another pid than the one holding the input (H7-5)', UP, { holder: async () => AGENT, proofs: [{ pid: 5151, start: AGENT_START }] }, {}],
      ['Windows answers sharing no more than the shell\'s own', UP, { holder: async () => ({ shell: false, pids: [SHELL_PID], own: 1 }) }, {}],
      ['no verified mark (no integration)', LIVE, { alone: () => false }, {}],
      ['the mark with nothing entered after it', WAITING + 'claude', { alone: () => false }, {}],
      ['no mark state (a Windows shell with no integration)', UP, { alone: () => false, marks: null }, {}],
      // Under ConPTY only an accepted mark tells a line entered (H6-1): the ConPTY tests below.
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
    const marked = probe(UP + '\r\n' + HOOKED_MARK + FRAME, { alone: () => false })
    expect(await gateOf(marked.io).write('agent', ESC, { since: UP.length })).toBe(false)
    // The shell's mark the latest thing, from before the step: its prompt is waiting, the agent's gone.
    const back = probe(UP + '\r\n' + WAITING, { alone: () => false })
    expect(await gateOf(back.io).write('agent', ESC)).toBe(false)
    // The same screen, though main's filter still counts a line entered after a mark: the screen's veto stands on its own.
    const backEntered = probe(UP + '\r\n' + WAITING, { alone: () => false, marks: { marks: 2, entered: true, hooked: true, continuation: false } })
    expect(await gateOf(backEntered.io).write('agent', ESC)).toBe(false)
    expect(backEntered.keys).toEqual([])
    expect([...reported.keys, ...marked.keys, ...back.keys]).toEqual([])
    // A prompt before the step began vetoes nothing.
    const ok = probe(UP, { alone: () => false })
    expect(await gateOf(ok.io).write('agent', ESC, { since: UP.length })).toBe(true)
  })

  it('different-brackets (Codex R4 2, H8-1): an agent key\'s two answers must name the same proven pid; two proven pids, one in each, are asked again', async () => {
    // Both pids proven (each announced), each the holder in one of the answers: neither answer alone is wrong, the pair is.
    const both = [AGENT_CLAIM, { pid: 5151, start: AGENT_START }]
    const o = osOf([AGENT, inForeground(5151), AGENT, AGENT])
    const p = probe(UP, { holder: o.holder, proofs: both })
    expect(await gateOf(p.io).write('agent', ESC)).toBe(true)
    expect(o.asks).toBe(4)
    // Disagreeing every time: FRESH_TRIES pairs, then nothing.
    let leader = 0
    const flip = probe(UP, { holder: async () => inForeground(leader++) })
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
    const p = probe(WAITING, { alone: () => true, onAsk: (raw) => (++asks < 3 ? raw + `${E}[0m` : raw) })
    expect(await gateOf(p.io).write('shell', LINE_CLEAR.posix)).toBe(true)
    expect(asks).toBe(3)
    let n = 0
    const busy = probe(WAITING, { alone: () => true, onAsk: (raw) => { n++; return raw + `${E}[0m` } })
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
    // Its line echoed and nothing printed yet: not what the gate typed, so the screen refuses it (H7-1 (c)) before the OS is asked.
    const quiet = probe(prompted('$ ') + 'sleep 60', { holder: sleeping.holder })
    expect(markLatest(quiet.io, 'probe', 0)).toBe(true)
    const qg = gateOf(quiet.io, { os: memo })
    expect(await qg.write('shell', '\r')).toBe(false)
    expect(qg.lastRefusal).toBe('screen-mismatch')
    expect(quiet.keys).toEqual([])
    expect(sleeping.asks).toBe(0)
    // The screen an empty prompt (the line typed ahead, not echoed): the OS, asked, sees the program.
    const ahead = probe(prompted('$ '), { holder: sleeping.holder })
    const ag = gateOf(ahead.io, { os: memo })
    expect(await ag.write('shell', '\r')).toBe(false)
    expect(ag.lastRefusal).toBe('os-program')
    expect(ahead.keys).toEqual([])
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
    const p = probe(UP, { alone: () => { alones++; return false }, holder: async () => inForeground(99, 'vim') })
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

  // Windows (ConPTY, HOLD-C R6): marks keep their order among themselves, but not against the text they come with, so a line feed is
  // read for nothing. As Windows PowerShell's output reached main from a real ConPTY (shellIntegrationSpawn.win.test.ts): the mark, then
  // the line break painted before the prompt.
  const CONPTY_PROMPT = `${E}[m\r\nPS C:\\x> `
  /** PowerShell's hooked mark, carrying the last line of its prompt (H7-1): what the cursor's row must read, with what the gate typed. */
  const PS_MARK = hooked('PS C:\\x> ')
  const win = (raw: string, opts: ProbeOpts = {}): Probe => {
    const p = probe(raw, opts)
    return { ...p, io: { ...p.io, conpty: true } }
  }
  it('ConPTY, PowerShell (H6-1): a hooked prompt mark with no accepted mark after it is current, whatever line feeds come with it', async () => {
    const rule = (raw: string, draft: string | null = ''): string | null => promptRule(win(raw).io, 'probe', 0, draft)
    expect(rule(REPORT + PS_MARK + CONPTY_PROMPT)).toBeNull()
    // The mark ahead of the prompt's text reads the same: the screen, not the byte order.
    expect(rule(REPORT + PS_MARK + 'PS C:\\x> ')).toBeNull()
    // The cursor off the prompt's row (a line feed after it), or another prompt on it: the screen doesn't show the line (H7-1 (c)).
    expect(rule(REPORT + PS_MARK + 'PS C:\\x> \r\n')).toBe('screen-mismatch')
    expect(rule(REPORT + PS_MARK + CONPTY_PROMPT + 'echo hi\r\n', null)).toBe('screen-mismatch')
    expect(rule(REPORT + hooked('PS D:\\y> ') + CONPTY_PROMPT)).toBe('screen-mismatch')
    // Text on the line the gate did not type, or text after the cursor (a prediction drawn ahead of it).
    expect(rule(REPORT + PS_MARK + CONPTY_PROMPT + 'del *')).toBe('screen-mismatch')
    expect(rule(REPORT + PS_MARK + CONPTY_PROMPT + 'del *', 'del *')).toBeNull()
    // A prediction after exactly the draft, and nothing to say it is no part of the line: after-cursor (option (b)), never a pass.
    expect(rule(REPORT + PS_MARK + CONPTY_PROMPT + 'claude' + `${E}[90m --resume${E}[m${E}[9D`, 'claude')).toBe('after-cursor')
    // A hooked mark with no prompt line in it (an older integration): nothing to read the row against.
    expect(rule(REPORT + HOOKED_MARK + CONPTY_PROMPT)).toBe('screen-mismatch')
    // A line taken: the accepted mark after the prompt's, wherever its text went.
    expect(rule(REPORT + PS_MARK + CONPTY_PROMPT + 'Read-Host\r\n' + ACCEPT_MARK)).toBe('accepted-after-prompt')
    expect(rule(REPORT + PS_MARK + ACCEPT_MARK + CONPTY_PROMPT)).toBe('accepted-after-prompt')
    // An accepted mark before the latest prompt mark is history.
    expect(rule(REPORT + PS_MARK + ACCEPT_MARK + 'out\r\n' + PS_MARK + CONPTY_PROMPT)).toBeNull()
    // No PSReadLine (or Git Bash's bash before 4.4): the prompt mark is plain, and the shell key is refused, the reason said.
    expect(rule(REPORT + PROMPT_MARK + CONPTY_PROMPT)).toBe('no-hook')
    // The gate: a shell key at the hooked prompt.
    const p = win(REPORT + PS_MARK + CONPTY_PROMPT, { alone: () => true })
    expect(await gateOf(p.io).write('shell', 'x')).toBe(true)
    expect(p.keys).toEqual(['x'])
    // A line typed ahead and taken (one that runs Read-Host): the OS sees only the shell, the accepted mark refuses (H6-1).
    for (const [raw, why] of [
      [REPORT + PS_MARK + CONPTY_PROMPT + 'Read-Host\r\n' + ACCEPT_MARK + 'Input: ', 'accepted-after-prompt'],
      [REPORT + PROMPT_MARK + CONPTY_PROMPT, 'no-hook'],
    ] as const) {
      const lines: string[] = []
      const q = win(raw, { alone: () => true })
      const gate = gateOf({ ...q.io, log: (l) => lines.push(l) })
      expect(await gate.write('shell', LINE_CLEAR.powershell)).toBe(false)
      expect(q.keys).toEqual([])
      expect(gate.lastRefusal).toBe(why)
      expect(lines).toEqual([`[switch gate] probe: shell key refused: ${why}`])
    }
  })

  it('ConPTY: a hooked mark carrying an empty prompt line can\'t be placed, whatever the screen shows, and refuses until the next prompt', () => {
    for (const draft of ['', null]) {
      expect(promptRule(win(REPORT + hooked('')).io, 'probe', 0, draft)).toBe('screen-mismatch')
      expect(promptRule(win(REPORT + 'PS C:\\x> ' + hooked('')).io, 'probe', 0, draft)).toBe('screen-mismatch')
    }
  })

  it('pwsh on macOS and Linux (no ConPTY): the prompt line its mark carries is no part of the rule; the line is read from the mark\'s cell', () => {
    const rule = (text: string, draft: string | null): string | null =>
      promptRule(probe(REPORT + 'PS /x> ' + hooked('PS /x> ') + text, { shell: 'pwsh' }).io, 'probe', 0, draft)
    expect(rule('', '')).toBeNull()
    expect(rule('', null)).toBeNull()
    expect(rule('claude', 'claude')).toBeNull()
    expect(rule('del *', '')).toBe('screen-mismatch')
  })

  it('no draft said (a line not the gate\'s) with text after the cursor: screen-mismatch, never after-cursor, whatever the line reads', () => {
    const raw = prompted('% ') + 'null' + 'xyz' + `${E}[3D`
    expect(promptRule(probe(raw).io, 'probe', 0, null)).toBe('screen-mismatch')
    expect(promptRule(probe(raw).io, 'probe', 0, 'null')).toBe('after-cursor')
  })

  it('ConPTY, PowerShell (H6-1): an agent key needs an accepted mark after the latest prompt mark', async () => {
    const AGENT: InputHolder = { shell: false, pids: [SHELL_PID, AGENT_PID], own: 1 }
    const up = REPORT + HOOKED_MARK + CONPTY_PROMPT + 'claude\r\n' + ACCEPT_MARK + FRAME + '\r\n' + FOOTER
    const p = win(up, { holder: async () => AGENT })
    expect(lineEntered(p.io, 'probe')).toBe(true)
    expect(await gateOf(p.io).write('agent', ESC)).toBe(true)
    // ConPTY's line feeds after the mark are no line entered.
    const fed = win(REPORT + HOOKED_MARK + 'claude\r\n' + FRAME + '\r\n' + FOOTER, { holder: async () => AGENT })
    expect(lineEntered(fed.io, 'probe')).toBe(false)
    const gate = gateOf(fed.io)
    expect(await gate.write('agent', ESC)).toBe(false)
    expect(gate.lastRefusal).toBe('not-entered')
    // main's filter counting a line entered with the output showing no accepted mark after the latest prompt: the output vetoes.
    const told = win(REPORT + HOOKED_MARK + CONPTY_PROMPT, { holder: async () => AGENT, marks: { marks: 1, entered: true, hooked: true, continuation: false } })
    expect(lineEntered(told.io, 'probe')).toBe(false)
    // The output showing an accepted mark main's filter did not count: the filter vetoes.
    const unseen = win(REPORT + HOOKED_MARK + CONPTY_PROMPT + 'claude\r\n' + ACCEPT_MARK, { holder: async () => AGENT, marks: { marks: 1, entered: false, hooked: true, continuation: false } })
    expect(lineEntered(unseen.io, 'probe')).toBe(false)
    // Without PSReadLine no accepted mark ever comes: no agent key.
    const plain = win(REPORT + PROMPT_MARK + 'claude\r\n' + FRAME, { holder: async () => AGENT })
    expect(lineEntered(plain.io, 'probe')).toBe(false)
    expect([...fed.keys, ...plain.keys]).toEqual([])
    expect(p.keys).toEqual([ESC])
  })

  it('cmd (R7 H7-3): no shell key and no agent key, ever: cmd-unsupported, said on the card; its marks authorize nothing', async () => {
    const cmd = (raw: string, opts: ProbeOpts = {}): Probe => {
      const p = win(raw, opts)
      return { ...p, io: { ...p.io, shell: () => 'cmd' as const } }
    }
    // Every screen a key could ever be allowed at, forged marks and all, and the OS's word either way.
    const screens = [
      'C:\\repo>' + PROMPT_MARK,
      REPORT + hooked('C:\\repo>') + '\r\nC:\\repo>',
      REPORT + HOOKED_MARK + 'C:\\repo>claude\r\n' + ACCEPT_MARK + FRAME + '\r\n' + FOOTER,
      'C:\\repo>',
    ]
    for (const raw of screens) {
      for (const kind of ['shell', 'agent'] as const) {
        const lines: string[] = []
        const p = cmd(raw, kind === 'shell' ? { alone: () => true } : { holder: async () => ({ shell: false, pids: [AGENT_PID], own: 1 }) })
        const gate = gateOf({ ...p.io, log: (l) => lines.push(l) })
        expect(await gate.write(kind, 'x'), raw).toBe(false)
        expect(gate.lastRefusal).toBe('cmd-unsupported')
        expect(lines).toEqual([`[switch gate] probe: ${kind} key refused: cmd-unsupported`])
        expect(p.keys).toEqual([])
        // Refused at once: no wait for a mark, no quiet spell, no OS asked.
        expect(p.io.now()).toBe(0)
      }
    }
    // cmd's own PROMPT prints OSC 133 and its folder, no 7378: no verified mark, so nothing reads as a prompt to type at.
    expect(promptRule(win('C:\\repo>' + `${E}]133;A${E}\\${E}]9;9;C:\\repo${E}\\C:\\repo>${E}]133;B${E}\\`).io, 'probe', 0, '')).toBe('mark-stale')
  })

  // HOLD-C R8 ruling 3 (the macOS zsh screen-mismatch, harness 46360680720, e2e soak 46364786385): zsh's ZLE, when a row fills to its
  // last column and more is to come, writes a space (the autowrap), a carriage return and an erase from the first cell, then the next
  // character, a carriage return and that character again ("'/var \r\e[K/\r/folders" in the trace). xterm clears the new row's isWrapped
  // on that erase, and the gate read two rows: every key at a zsh line wider than the pane was refused. The lead's rule: such a break is
  // a soft wrap only where (1) the row above is filled to its last column, (2) the joined text is exactly the draft and (3) the cursor
  // sits at its end. Anything else is refused as before.
  const zle = (text: string, col: number, cols: number): string => {
    let out = ''
    for (const ch of text) {
      if (col === cols) {
        out += ` \r${E}[K${ch}\r`
        col = 0
      }
      out += ch
      col++
    }
    return out
  }
  const ACCOUNT_LINE = "export CLAUDE_CONFIG_DIR='/var/folders/q2/p1t6rgxj5fj32g1dc7dmd49r0000gn/T/x/.claude-b' && claude --resume 3f2a9c1e"

  it('zsh past the right margin, the e2e soak\'s 94 columns (HOLD-C R8 ruling 3): every key of the account line is the draft at its prompt', () => {
    // The soak's pane: 94 columns, a 79-column prompt, so "export CLAUDE_C" fills the row and the "O" is redrawn on the next one (the
    // gate read {"text":"export CLAUDE_CO","oneLine":false,"after":""} and refused).
    const prompt = 'runner@host ' + 'w'.repeat(56) + ' project % '
    expect(prompt.length).toBe(79)
    const io = (raw: string): SwitchIO => probe(raw, { cols: 94, rows: 12 }).io
    for (let i = 1; i <= ACCOUNT_LINE.length; i++) {
      const draft = ACCOUNT_LINE.slice(0, i)
      expect(promptRule(io(REPORT + prompt + HOOKED_MARK + zle(draft, 79, 94)), 'probe', 0, draft), draft).toBeNull()
    }
    const drawn = REPORT + prompt + HOOKED_MARK + zle('export CLAUDE_CO', 79, 94)
    expect(promptRule(io(drawn), 'probe', 0, 'export CLAUDE_CO')).toBeNull()
    expect(promptRule(io(drawn), 'probe', 0, 'export CLAUDE_C')).toBe('screen-mismatch')
    expect(promptRule(io(drawn), 'probe', 0, 'export CLAUDE_CX')).toBe('screen-mismatch')
    // No line entered there (the lead's R8 ruling on lineEntered).
    expect(lineEntered(io(drawn), 'probe')).toBe(false)
  })

  it('zsh past the right margin (HOLD-C R8 ruling 3): a soft wrap only after a full row, for exactly the draft, the cursor at its end', async () => {
    const cols = 40
    const io = (raw: string): SwitchIO => probe(raw, { cols, rows: 10 }).io
    const rule = (raw: string, draft: string | null): string | null => promptRule(io(raw), 'probe', 0, draft)
    const at = (tail: string): string => REPORT + 'runner@host project % ' + HOOKED_MARK + tail
    const typed = ACCOUNT_LINE
    const drawn = at(zle(typed, 22, cols))
    expect(rule(drawn, typed)).toBeNull()
    // (1) The row above filled to its last column. A break before it, the joined text still exactly the draft (the blank cells are in
    // it): by a cursor move into the next row, or a line feed. A full row and then a line feed: two lines (H7-1 (d)).
    const short = typed.slice(0, 15)
    const gap = ' '.repeat(cols - 22 - 15)
    expect(rule(at(short + `${E}[2;1H` + typed.slice(15)), short + gap + typed.slice(15))).toBe('screen-mismatch')
    expect(rule(at(short + '\r\n' + typed.slice(15)), short + gap + typed.slice(15))).toBe('screen-mismatch')
    expect(rule(at(typed.slice(0, 18) + '\r\n' + typed.slice(18)), typed)).toBe('screen-mismatch')
    expect(rule(at(typed.slice(0, 18) + '\r\n' + zle(typed.slice(18), 0, cols)), typed)).toBe('screen-mismatch')
    expect(rule(drawn + '\r\n', typed)).toBe('screen-mismatch')
    // (2) The joined text exactly the draft: one character changed, one short, one more.
    expect(rule(drawn, typed.replace('claude-b', 'claude-c'))).toBe('screen-mismatch')
    expect(rule(drawn, typed.slice(0, -1))).toBe('screen-mismatch')
    expect(rule(drawn, typed + 'x')).toBe('screen-mismatch')
    // (3) The cursor where the joined text ends. Extra text right of the cursor on its row; the cursor a cell back from the end. All that
    // differs is text after the cursor, which no buffer mark says is none of the line (option (b), below): 'after-cursor'.
    expect(rule(at(zle(typed + ' extra', 22, cols)) + `${E}[6D`, typed)).toBe('after-cursor')
    expect(rule(drawn + `${E}[D`, typed.slice(0, -1))).toBe('after-cursor')
    // A full row followed by extra text on the next row: a 5-column prompt, so the draft ends at the last column of its third row, and
    // "extra" redrawn on the fourth; the cursor back at the draft's end (its last cell printed again, the wrap pending). The joined line
    // goes on past the cursor, though xterm's (no wrap flag on the redrawn row) ends there.
    const five = (tail: string): string => REPORT + 'ab % ' + HOOKED_MARK + tail
    expect((5 + typed.length) % cols).toBe(0)
    const back = (line: string): string => `${E}[1A${E}[${cols}G${line.slice(-1)}`
    expect(rule(five(zle(typed, 5, cols)), typed)).toBeNull()
    expect(rule(five(zle(typed + 'extra', 5, cols)) + back(typed), typed)).toBe('after-cursor')
    // One logical line to xterm, the same: the draft fills the prompt's row and "XYZ" is redrawn on the next. Before ruling 3 the gate
    // took it (xterm's line ends at the cursor); the line joined through the soft wrap does not.
    const row = typed.slice(0, 18)
    expect(rule(at(zle(row, 22, cols)), row)).toBeNull()
    expect(rule(at(zle(row + 'XYZ', 22, cols)) + back(row), row)).toBe('after-cursor')
    // No draft: only one logical line, as before (the soft wrap is the draft's alone).
    expect(rule(drawn, null)).toBe('screen-mismatch')
    expect(rule(at(typed.slice(0, 10)), null)).toBeNull()
    // zsh-autosuggestions (the lead's R8 ruling): the rest of a line from history drawn dim after the cursor, the cursor moved back to the
    // draft's end. Text after the cursor, refused as before ruling 3 where it is on the cursor's row or a row xterm wraps to (H7-1 (c));
    // and now also where the draft fills its row and the suggestion is on the next one, joined by a soft wrap, which the gate before
    // ruling 3 took (it did not look past such a break). The probe (the account line's first ECHO_PROBE_CHARS) is what a second switch
    // types where the first switch's line is in the history: with no buffer mark the switch stops at 'after-cursor' (its card says clearing
    // the line won't help), the probe left on the line.
    const DIM = `${E}[2m`
    const OFF = `${E}[0m`
    const probeText = typed.slice(0, 16)
    // The prompt on the first row, so the probe ends at its column 39 (22 + 16 + 1), where the cursor is put back.
    const suggested = (rest: string): string => at(`${probeText}${DIM}${rest}${OFF}${E}[1;39H`)
    expect(rule(at(probeText), probeText)).toBeNull()
    expect(rule(suggested(''), probeText)).toBeNull()
    expect(rule(suggested(typed.slice(16, 17)), probeText)).toBe('after-cursor')
    expect(rule(suggested(typed.slice(16)), probeText)).toBe('after-cursor')
    expect(rule(at(row + ` \r${E}[K${DIM}${typed.slice(18, 30)}${OFF}`) + back(row), row)).toBe('after-cursor')
    expect(rule(at(row) + back(row), row)).toBeNull()
    // lineEntered (the lead's R8 ruling): its screen reading takes the soft wrap as a wrap too, so zsh's redraw is no line entered and
    // lifts no veto from an agent key. Each screen above whose line is one joined so, with an OS answer naming the proven agent (which
    // the OS gives at no prompt, H8-1): the key refused, not-entered, nothing written. Before, the redraw read as a line entered.
    for (const raw of [drawn, five(zle(typed, 5, cols)), five(zle(typed + 'extra', 5, cols)) + back(typed), at(zle(typed + ' extra', 22, cols)) + `${E}[6D`]) {
      expect(lineEntered(io(raw), 'probe'), JSON.stringify(raw)).toBe(false)
      const p = probe(raw, { cols, rows: 10, holder: async () => agentInForeground('claude') })
      const gate = gateOf(p.io)
      expect(await gate.write('agent', ESC), JSON.stringify(raw)).toBe(false)
      expect(gate.lastRefusal).toBe('not-entered')
      expect(p.keys).toEqual([])
    }
    // A real mismatch, as before: a line entered.
    expect(lineEntered(io(drawn + '\r\n' + FRAME), 'probe')).toBe(true)
    expect(lineEntered(io(at(typed.slice(0, 18) + '\r\n' + typed.slice(18))), 'probe')).toBe(true)
    expect(rule(drawn + '\r\n' + FRAME, typed)).toBe('screen-mismatch')
  })

  // HOLD-C R8 option (b) (the lead's ruling): zsh's buffer mark (shellIntegration.ts), printed by its line-pre-redraw hook before each
  // redraw of the line, ZLE's CURSOR and ${#BUFFER}. Text after the cursor passes only where the latest one, after the prompt's mark and
  // at or after where the output ended as the gate's last key went out, says CURSOR == #BUFFER == the draft's length; the text up to the
  // cursor exactly the prompt's head and the draft; wrapped rows by the soft rule as before. With none, as before: 'after-cursor'.
  it('zsh\'s buffer mark (HOLD-C R8 option (b)): text after the cursor passes only on its word that the line ends at the cursor', () => {
    const cols = 40
    // No draft, no key's time: the rule takes the one only with the other.
    const rule = (raw: string, draft: string | null, typedAt: number | null = 0): string | null => draft === null
      ? promptRule(probe(raw, { cols, rows: 10 }).io, 'probe', 0, null)
      : promptRule(probe(raw, { cols, rows: 10 }).io, 'probe', 0, draft, typedAt)
    const bm = (cursor: number, length: number): string => `${BUF_MARK_HEAD};B;${cursor};${length}\x07`
    const at = (tail: string): string => REPORT + 'runner@host project % ' + HOOKED_MARK + tail
    const DIM = `${E}[2m`
    const OFF = `${E}[0m`
    const typed = ACCOUNT_LINE
    const n = typed.length
    const probeText = typed.slice(0, 16)
    const suggested = (rest: string, pre = ''): string => at(`${pre}${probeText}${DIM}${rest}${OFF}${E}[1;39H`)
    const back = (line: string): string => `${E}[1A${E}[${cols}G${line.slice(-1)}`
    const row = typed.slice(0, 18)
    // The second switch's probe, the rest of the account line suggested after it: passes on a mark that says the cursor ends a 16-character line.
    const good = suggested(typed.slice(16), bm(16, 16))
    expect(rule(good, probeText)).toBeNull()
    // A mark counts from where the output ended as the gate's last key went out: printed there, yes; one character before it, no.
    expect(rule(good, probeText, good.indexOf(BUF_MARK_HEAD))).toBeNull()
    expect(rule(good, probeText, good.indexOf(BUF_MARK_HEAD) + 1)).toBe('after-cursor')
    // No key of this gate's (typedAt null: the line clear, the first key, is refused at a right prompt as before), or no draft: none counts.
    expect(rule(good, probeText, null)).toBe('after-cursor')
    expect(rule(good, null)).toBe('screen-mismatch')
    // A mark before the prompt's is an older line's.
    expect(rule(REPORT + bm(16, 16) + 'runner@host project % ' + HOOKED_MARK + `${probeText}${DIM}${typed.slice(16)}${OFF}${E}[1;39H`, probeText)).toBe('after-cursor')
    // The mark says the cursor is short of the line's end, the line is longer, both more, both less: refused, the line not the draft.
    for (const [c, l] of [[15, 16], [16, 17], [17, 17], [15, 15]]) expect(rule(suggested(typed.slice(16), bm(c, l)), probeText), `${c};${l}`).toBe('screen-mismatch')
    // The latest mark is the one read.
    expect(rule(suggested(typed.slice(16), bm(16, 16) + bm(15, 16)), probeText)).toBe('screen-mismatch')
    expect(rule(suggested(typed.slice(16), bm(15, 16) + bm(16, 16)), probeText)).toBeNull()
    // The text up to the cursor exactly the head and the draft, the mark or not.
    expect(rule(good, typed.slice(0, 15) + 'X')).toBe('screen-mismatch')
    // Wrapped rows: the soft rule as before. The draft filling its row, the suggestion redrawn on the next; the whole line past the margin
    // with a suggestion, or other text, after the cursor; the same with nothing after it.
    expect(rule(at(bm(18, 18) + row + ` \r${E}[K${DIM}${typed.slice(18, 30)}${OFF}`) + back(row), row)).toBeNull()
    expect(rule(at(bm(n, n) + zle(typed, 22, cols) + DIM + ' sugg' + OFF + `${E}[5D`), typed)).toBeNull()
    expect(rule(at(bm(n, n) + zle(typed + ' extra', 22, cols)) + `${E}[6D`, typed)).toBeNull()
    expect(rule(at(bm(n, n) + zle(typed, 22, cols)), typed)).toBeNull()
    // A hard line feed is two lines, the mark or not.
    expect(rule(at(bm(n, n) + typed.slice(0, 18) + '\r\n' + typed.slice(18)), typed)).toBe('screen-mismatch')
    expect(rule(at(bm(n, n) + typed.slice(0, 18) + '\r\n' + zle(typed.slice(18), 0, cols)), typed)).toBe('screen-mismatch')
    // The length in characters, as ZLE counts them: an astral character is one, not two UTF-16 units.
    expect(rule(at(bm(3, 3) + 'a\u{1D400}b' + DIM + 'cd' + OFF + `${E}[2D`), 'a\u{1D400}b')).toBeNull()
    expect(rule(at(bm(4, 4) + 'a\u{1D400}b' + DIM + 'cd' + OFF + `${E}[2D`), 'a\u{1D400}b')).toBe('screen-mismatch')
    // Nothing after the cursor: as before.
    expect(rule(at(probeText), probeText)).toBeNull()
    expect(rule(at(probeText), probeText, null)).toBeNull()
  })

  // HOLD-C R8 P1 (the lead's ruling, signoff-decisions.md 'HOLD-C R8: p10k async reset-prompt'). powerlevel10k's gitstatus answer calls
  // `zle reset-prompt` after the switch's last key: the prompt, its mark with it, is drawn again over the same line, and zsh prints no
  // buffer mark after that. zsh's precmd now prints a verified `;B;0;0` before each new prompt. For zsh only, the latest verified buffer
  // mark counts where it is at or after the gate's last key and no accepted or continuation mark follows it, wherever the prompt mark
  // is; bash, fish and PowerShell keep the rule above (after the latest prompt mark). A missing or stale mark refuses, never allows.
  describe('zsh\'s prompt drawn again (HOLD-C R8 P1): the latest buffer mark since the key counts, whatever prompt mark follows', () => {
    const cols = 50
    const bm = (cursor: number, length: number): string => `${BUF_MARK_HEAD};B;${cursor};${length}\x07`
    const PROMPT = 'runner@host project % '
    const DIM = `${E}[2m`
    const OFF = `${E}[0m`
    /** A new prompt as zsh draws it since P1: precmd's report and its `;B;0;0`, then the prompt and its mark. `precmd` false: a theme took
     *  Termpolis's precmd hook away. */
    const fresh = (precmd = true): string => REPORT + (precmd ? bm(0, 0) : '') + PROMPT + HOOKED_MARK
    /** p10k's reset-prompt: the prompt drawn again on its row (its git segment in now), its mark with it, then the line; no buffer mark. */
    const reset = (line: string): string => `\r${E}[0m${E}[J[git:main] ${PROMPT}${HOOKED_MARK}${line}`
    /** A line with a suggestion drawn dim after it, the cursor put back at the line's end. */
    const suggest = (line: string, rest: string): string => `${line}${DIM}${rest}${OFF}${E}[${rest.length}D`
    /** A right prompt, drawn near the row's end, the cursor put back after the prompt (column 23, or 34 after p10k's segment). */
    const rprompt = (back: number): string => `${E}[41G[12:00]${E}[${back}G`
    // `null`: no shell said (an `undefined` here would take the default, zsh).
    const rule = (raw: string, draft: string, typedAt: number | null, shell: ShellKind | null = 'zsh'): string | null =>
      promptRule(probe(raw, { cols, rows: 10, ...(shell ? { shell } : {}) }).io, 'probe', 0, draft, typedAt)

    it('(1) a reset-prompt after the draft (and on an empty line): allowed on the buffer mark printed since the key; bash as before', () => {
      // The gate types 'echo' (its key goes out where `typed` is); zsh's line-pre-redraw mark, the echo and a suggestion; then the reset.
      const before = fresh()
      const typed = before.length
      const raw = before + bm(4, 4) + suggest('echo', ' seeded') + reset(suggest('echo', ' seeded'))
      expect(rule(raw, 'echo', typed)).toBeNull()
      // The same output from bash (or no shell said): the mark is before the latest prompt mark, so it is an older line's, as before.
      expect(rule(raw, 'echo', typed, 'bash')).toBe('after-cursor')
      expect(rule(raw, 'echo', typed, null)).toBe('after-cursor')
      // Two resets in a row: the same mark still the latest.
      expect(rule(raw + reset(suggest('echo', ' seeded')), 'echo', typed)).toBeNull()
      // An empty line (the gate's line clear the last key): the reset leaves it empty; a right prompt passes on the `;B;0;0` since the key.
      const cleared = fresh() + 'echo' + bm(4, 4)
      expect(rule(cleared + bm(0, 0) + `\b\b\b\b${E}[K` + reset(''), '', cleared.length)).toBeNull()
      expect(rule(cleared + bm(0, 0) + `\b\b\b\b${E}[K` + reset(rprompt(34)), '', cleared.length)).toBeNull()
      expect(rule(cleared + bm(0, 0) + `\b\b\b\b${E}[K` + reset(rprompt(34)), '', cleared.length, 'bash')).toBe('after-cursor')
      // The screen check stays: the mark says 4;4, but the line drawn again is not the draft.
      expect(rule(before + bm(4, 4) + 'echo' + reset(suggest('ech0', ' seeded')), 'echo', typed)).toBe('screen-mismatch')
    })

    it('(2) the person\'s own draft, there before the key with no mark since, then a reset-prompt: refused; a redraw is never a buffer mark', () => {
      // 'ls -la', typed by the person before the switch: its mark is older than the gate's key.
      const raw = fresh() + 'ls -la' + bm(6, 6)
      const at = raw.length
      expect(rule(raw + reset('ls -la'), '', at)).toBe('screen-mismatch')
      expect(rule(raw + reset(suggest('ls -la', ' /tmp')), '', at)).toBe('screen-mismatch')
      // Even where the draft were the gate's: the reset's prompt mark, after the key, is no buffer mark, so the text after the cursor
      // refuses as with no mark at all.
      expect(rule(raw + reset(suggest('ls -la', ' /tmp')), 'ls -la', at)).toBe('after-cursor-zsh')
      expect(rule(fresh() + reset(suggest('ls -la', ' /tmp')), 'ls -la', fresh().length)).toBe('after-cursor-zsh')
    })

    it('(3) a draft, Ctrl+C, a new prompt with a right prompt: allowed only on precmd\'s `;B;0;0`, refused where a theme removed the hook', () => {
      const raw = fresh() + 'echo hi' + bm(7, 7)
      const at = raw.length
      const after = (precmd: boolean): string => raw + '^C\r\n' + fresh(precmd) + rprompt(23)
      expect(rule(after(true), '', at)).toBeNull()
      expect(rule(after(false), '', at)).toBe('after-cursor-zsh')
      // bash keeps its rule: a mark before the prompt's counts for nothing there.
      expect(rule(after(true), '', at, 'bash')).toBe('after-cursor')
      // An older prompt's `;B;0;0`, before the key, counts for nothing.
      expect(rule(fresh() + rprompt(23), '', fresh().length)).toBe('after-cursor-zsh')
    })

    it('(4) typeahead while a command runs: refused until a buffer mark since the key says the line; an older line\'s mark never counts', () => {
      // 'sleep 1' entered (its accepted mark); the gate's keys go out while it runs.
      const running = fresh() + 'sleep 1' + bm(7, 7) + ACCEPT_MARK + '\r\n'
      const at = running.length
      expect(rule(running, 'echo hi', at)).toBe('accepted-after-prompt')
      // The command done: precmd's `;B;0;0` and the new prompt, the typeahead not read yet: the line is not the draft.
      expect(rule(running + fresh(), 'echo hi', at)).toBe('screen-mismatch')
      // zle reads it: its mark, the line, a suggestion after it.
      expect(rule(running + fresh() + bm(7, 7) + suggest('echo hi', ' there'), 'echo hi', at)).toBeNull()
      // A mark at or after the key but with the line it describes taken after it (an accepted mark), and no precmd mark since: refused.
      const taken = fresh() + 'echo hi' + bm(7, 7) + ACCEPT_MARK + '\r\nhi\r\n' + fresh(false) + suggest('echo hi', ' there')
      expect(rule(taken, 'echo hi', 0)).toBe('after-cursor-zsh')
      // The same with a continuation mark after it (the line went on at PS2, then Ctrl+C), no precmd mark since: refused.
      const continued = fresh() + 'echo hi' + bm(7, 7) + '\r\n> ' + CONT_MARK + '^C\r\n' + fresh(false) + suggest('echo hi', ' there')
      expect(rule(continued, 'echo hi', 0)).toBe('after-cursor-zsh')
    })

    it('(5) a `;B;0;0` under another nonce is void: the new prompt\'s right prompt refuses as with none', () => {
      const nonce = '0123456789abcdef'.repeat(2)
      const kept = (precmd: string): { raw: string; at: number } => {
        const f = createPromptMarkFilter(nonce)
        const head = f.push(REPORT + PROMPT + `${E}]7378;${nonce};H\x07` + 'echo hi' + `${E}]7378;${nonce};B;7;7\x07`)
        return { raw: head + f.push('^C\r\n' + REPORT + precmd + PROMPT + `${E}]7378;${nonce};H\x07` + rprompt(23)) + f.flush(), at: head.length }
      }
      const genuine = kept(`${E}]7378;${nonce};B;0;0\x07`)
      expect(rule(genuine.raw, '', genuine.at)).toBeNull()
      for (const forged of [`${E}]7378;${'e'.repeat(32)};B;0;0\x07`, `${E}]7378;;B;0;0\x07`, `${E}]7378;B;0;0\x07`, `${E}]7378;${nonce.slice(0, 31)};B;0;0\x07`]) {
        const k = kept(forged)
        expect(k.raw, JSON.stringify(forged)).not.toContain(BUF_MARK_HEAD + ';B;0;0')
        expect(rule(k.raw, '', k.at), JSON.stringify(forged)).toBe('after-cursor-zsh')
      }
    })

    it('the gate\'s own draft survives a reset-prompt in zsh (typed stays the line), and a new prompt empties it only on zsh\'s `;B;0;0`', async () => {
      const ZSH_ECHO = (key: string, raw: string): string => {
        if (key === LINE_CLEAR.posix) return raw + bm(0, 0) + `\r${E}[22C${E}[K`
        const line = (raw.match(/([a-z ]*)$/) ?? ['', ''])[1] + key
        return raw + bm(line.length, line.length) + key
      }
      // zsh: 'echo' typed, the reset after it (once its echo is there), then ' hi': the gate's draft is still 'echo', so ' hi' goes and it is 'echo hi'.
      let resets = 1
      const p = probe(fresh(), { cols, rows: 10, shell: 'zsh', alone: () => true, onWrite: ZSH_ECHO, onSleep: (raw) => (resets > 0 && raw.endsWith('echo') && resets-- > 0 ? raw + reset('echo') : raw) })
      const gate = gateOf(p.io)
      expect(await gate.write('shell', 'echo')).toBe(true)
      expect(await gate.write('shell', ' hi')).toBe(true)
      expect(gate.typed).toBe('echo hi')
      expect(p.keys).toEqual(['echo', ' hi'])
      // bash, the same output: as before, a prompt mark since the key is a new prompt, its line taken as empty, so ' hi' is refused.
      resets = 1
      const q = probe(fresh(), { cols, rows: 10, shell: 'bash', alone: () => true, onWrite: ZSH_ECHO, onSleep: (raw) => (resets > 0 && raw.endsWith('echo') && resets-- > 0 ? raw + reset('echo') : raw) })
      const g2 = gateOf(q.io)
      expect(await g2.write('shell', 'echo')).toBe(true)
      expect(await g2.write('shell', ' hi')).toBe(false)
      expect(g2.lastRefusal).toBe('screen-mismatch')
      // zsh: the line the gate typed taken by something else (a program that read it), then a new prompt. With precmd's `;B;0;0` the
      // gate's draft is empty and its next key goes; with the hook removed it is not, and the key is refused (the line is not the draft).
      for (const precmd of [true, false]) {
        let once = 1
        const r = probe(fresh(), { cols, rows: 10, shell: 'zsh', alone: () => true, onWrite: ZSH_ECHO, onSleep: (raw) => (once > 0 && raw.endsWith('echo') && once-- > 0 ? raw + '\r\n' + fresh(precmd) : raw) })
        const g3 = gateOf(r.io)
        expect(await g3.write('shell', 'echo')).toBe(true)
        expect(await g3.write('shell', 'ls'), String(precmd)).toBe(precmd)
        expect(g3.typed, String(precmd)).toBe(precmd ? 'ls' : 'echo')
      }
    })

    it('the gate\'s draft in zsh: an older `;B;0;0` before the key never empties it, nor one since the key with the line taken after it', async () => {
      // zsh echoing keys with no buffer mark of its own since (zle not redrawn yet): the only `;B;0;0` is the prompt's, from before the key.
      const p = probe(fresh(), { cols, rows: 10, shell: 'zsh', alone: () => true, onWrite: (key, raw) => raw + key })
      const gate = gateOf(p.io)
      expect(await gate.write('shell', 'a')).toBe(true)
      expect(gate.typed).toBe('a')
      expect(await gate.write('shell', 'b')).toBe(true)
      expect(gate.typed).toBe('ab')
      expect(p.keys).toEqual(['a', 'b'])
      // A `;B;0;0` since the key, then the line taken (an accepted mark) and a new prompt with no precmd mark: the draft stays, so the
      // next key is refused (the line is not the draft).
      const q = probe(fresh(), { cols, rows: 10, shell: 'zsh', alone: () => true, onWrite: (key, raw) => raw + key + bm(0, 0) + ACCEPT_MARK + '\r\n' + fresh(false) })
      const g2 = gateOf(q.io)
      expect(await g2.write('shell', 'a')).toBe(true)
      expect(g2.typed).toBe('a')
      expect(await g2.write('shell', 'b')).toBe(false)
      expect(g2.lastRefusal).toBe('screen-mismatch')
      expect(q.keys).toEqual(['a'])
    })
  })

  it('a buffer mark forged in program output (another nonce, none, the kept head itself) is void, and the suggestion is refused (option (b))', () => {
    const nonce = '0123456789abcdef'.repeat(2)
    const DIM = `${E}[2m`
    const OFF = `${E}[0m`
    const probeText = ACCOUNT_LINE.slice(0, 16)
    // What main keeps: the shell's output through its filter.
    const kept = (b: string): string => {
      const f = createPromptMarkFilter(nonce)
      return f.push(REPORT + 'runner@host project % ' + `${E}]7378;${nonce};H\x07` + b + `${probeText}${DIM}${ACCOUNT_LINE.slice(16)}${OFF}${E}[1;39H`) + f.flush()
    }
    const rule = (raw: string): string | null => promptRule(probe(raw, { cols: 40, rows: 10 }).io, 'probe', 0, probeText, 0)
    expect(rule(kept(`${E}]7378;${nonce};B;16;16\x07`))).toBeNull()
    for (const forged of [`${E}]7378;${'e'.repeat(32)};B;16;16\x07`, `${E}]7378;;B;16;16\x07`, `${E}]7378;B;16;16\x07`, `${BUF_MARK_HEAD};B;16;16\x07`,
      `${E}]7378;${nonce.slice(0, 31)};B;16;16\x07`, `${E}]7378;${nonce};B;16;16x\x07`]) {
      const raw = kept(forged)
      expect(raw, JSON.stringify(forged)).not.toContain(BUF_MARK_HEAD)
      expect(rule(raw), JSON.stringify(forged)).toBe('after-cursor')
    }
  })

  it('a gate typing at zsh with a suggestion after the cursor: every key goes out with the buffer mark before each redraw; without it, after-cursor (option (b))', async () => {
    const DIM = `${E}[2m`
    const OFF = `${E}[0m`
    const history = 'claude --resume ' + NEW_ID
    const typing = 'claude --res'
    for (const marked of [true, false]) {
      let line = ''
      // zsh's redraw of each key: its buffer mark, the key, the rest of the history's line dim, the cursor put back to the line's end.
      const p = probe(prompted('% '), {
        alone: () => true,
        onWrite: (key, raw) => {
          line += key
          const rest = history.startsWith(line) ? history.slice(line.length) : ''
          const len = [...line].length
          return raw + (marked ? `${BUF_MARK_HEAD};B;${len};${len}\x07` : '') + key + (rest ? `${DIM}${rest}${OFF}${E}[${rest.length}D` : '')
        },
      })
      const gate = gateOf(p.io)
      const went: boolean[] = []
      for (const ch of typing) went.push(await gate.write('shell', ch))
      if (marked) {
        expect(went.every(Boolean)).toBe(true)
        expect(p.keys.join('')).toBe(typing)
        expect(gate.typed).toBe(typing)
      } else {
        // The first key, at an empty line, goes; the second meets the suggestion the first drew.
        expect(went).toEqual([true, ...Array(typing.length - 1).fill(false)])
        expect(p.keys).toEqual(['c'])
        expect(gate.lastRefusal).toBe('after-cursor')
      }
    }
  })

  it('typeAtPrompt: a probe refused at a suggestion with no buffer mark gets no take-back, not even asked of the gate, and the card says what was left (option (b))', async () => {
    const DIM = `${E}[2m`
    const OFF = `${E}[0m`
    const LINE = 'claude --resume ' + NEW_ID
    // The refusal names the shell the gate knows (afterCursorFor), so the card gives that shell's way out; each is one a take-back meets.
    const shells: Array<[ShellKind | null | undefined, string]> = [
      [undefined, 'after-cursor'], [null, 'after-cursor'], ['bash', 'after-cursor'], ['unknown', 'after-cursor'], ['zsh', 'after-cursor-zsh'],
      ['fish', 'after-cursor-fish'], ['pwsh', 'after-cursor-pwsh'], ['powershell', 'after-cursor-pwsh'],
    ]
    for (const [shell, code] of shells) {
      const p = probe(prompted('% '), {
        alone: () => true,
        onWrite: (key, raw) => {
          if (key === LINE_CLEAR.posix) return raw
          const rest = LINE.startsWith(key) ? LINE.slice(key.length) : ''
          return raw + key + (rest ? `${DIM}${rest}${OFF}${E}[${rest.length}D` : '')
        },
      })
      const io: SwitchIO = shell === undefined ? p.io : { ...p.io, shell: () => shell }
      const gate = gateOf(io)
      const asked: string[] = []
      const counted: SwitchGate = {
        write: (kind, data, opts) => { asked.push(data); return gate.write(kind, data, opts) },
        proveLaunch: (until) => gate.proveLaunch(until),
        get wrote() { return gate.wrote }, get lastAt() { return gate.lastAt }, get lastRefusal() { return gate.lastRefusal },
        get typed() { return gate.typed }, get left() { return gate.left },
      }
      const r = await typeAtPrompt(io, 'probe', 'posix', LINE, 0, Infinity, false, counted, {})
      expect(r, String(shell)).toEqual({ outcome: 'unauthorized', refusal: code, left: LINE.slice(0, ECHO_PROBE_CHARS) })
      // The probe went; its take-back (Backspaces, never a line clear: 1.63.4) met the suggestion the probe drew, so nothing more
      // was typed.
      expect(p.keys, String(shell)).toEqual([LINE.slice(0, ECHO_PROBE_CHARS)])
      expect(p.keys.join('')).not.toContain('\x7f')
      // A second take-back would meet the same refusal (TAKE_BACK_FUTILE): the gate is not asked for one, so it is not waited out again.
      expect(asked, String(shell)).toEqual([LINE.slice(0, ECHO_PROBE_CHARS), '\x7f'.repeat(ECHO_PROBE_CHARS)])
    }
  })

  it('afterCursorFor: zsh, fish and PowerShell each get their own after-cursor, every other shell the plain one (the lead\'s copy)', () => {
    expect(afterCursorFor('zsh')).toBe('after-cursor-zsh')
    expect(afterCursorFor('fish')).toBe('after-cursor-fish')
    expect(afterCursorFor('pwsh')).toBe('after-cursor-pwsh')
    expect(afterCursorFor('powershell')).toBe('after-cursor-pwsh')
    for (const other of ['bash', 'cmd', 'unknown', null, undefined] as const) expect(afterCursorFor(other), String(other)).toBe('after-cursor')
  })

  it('macOS and Linux (H6-3): the screen from the mark to the cursor one logical line ending in the draft; an accepted mark vetoes', async () => {
    const narrow = (raw: string, cols = 40): SwitchIO => probe(raw, { cols, rows: 10 }).io
    const rule = (raw: string, draft: string | null = '', cols = 40): string | null => promptRule(narrow(raw, cols), 'probe', 0, draft)
    const long = 'p'.repeat(57) + ' $ '
    // bash 3.2's readline: a prompt longer than the pane, a line feed where a row fills, then the line typed, wrapped again.
    const typed = 'echo ' + 'x'.repeat(50)
    const drawn = REPORT + long.slice(0, 40) + '\r\n' + long.slice(40) + HOOKED_MARK + typed.slice(0, 20) + '\r\n' + typed.slice(20)
    // Typed by no one the gate knows of: not the draft (H7-1 (c)). And a line feed after a full row is no wrap (H7-1 (d), Opus R6 L3).
    expect(rule(drawn)).toBe('screen-mismatch')
    expect(rule(drawn, typed)).toBe('screen-mismatch')
    // The prompt and the line autowrapped by the terminal itself: one logical line, exactly the draft.
    expect(rule(REPORT + long + HOOKED_MARK + typed, typed)).toBeNull()
    expect(rule(REPORT + long + HOOKED_MARK + typed, typed.slice(0, -1))).toBe('screen-mismatch')
    // A row break that is no wrap (the row above not full): a line entered.
    expect(rule(REPORT + HOOKED_MARK + '$ ls\r\nfile')).toBe('screen-mismatch')
    // The draft must end the line.
    expect(rule(REPORT + '$ ' + HOOKED_MARK + 'claude', 'claude')).toBeNull()
    expect(rule(REPORT + '$ ' + HOOKED_MARK + 'claud', 'claude')).toBe('screen-mismatch')
    // bash before 4.4 (macOS's own /bin/bash, HOLD-C R8 HC-8): its plain mark never says when it takes a line, so nothing is typed at it,
    // whatever the screen shows.
    expect(rule(REPORT + '$ ' + PROMPT_MARK + 'claude', 'claude')).toBe('no-hook')
    expect(rule(REPORT + '$ ' + PROMPT_MARK)).toBe('no-hook')
    // The mark ends the prompt: what follows it is the line, so a mark ahead of the prompt's text reads that text as typed.
    expect(rule(REPORT + HOOKED_MARK + '$ claude', 'claude')).toBe('screen-mismatch')
    // An accepted mark after the latest prompt mark refuses, whatever the screen shows.
    expect(rule(REPORT + HOOKED_MARK + '$ ' + ACCEPT_MARK)).toBe('accepted-after-prompt')
    expect(rule(REPORT + '$ ' + HOOKED_MARK + ACCEPT_MARK + '\r\n$ ' + HOOKED_MARK)).toBeNull()
    // lineEntered: an accepted mark the filter and the output both show; or no longer one logical line; or the mark gone.
    expect(lineEntered(probe(REPORT + HOOKED_MARK + '$ claude\r\n' + ACCEPT_MARK).io, 'probe')).toBe(true)
    expect(lineEntered(probe(REPORT + HOOKED_MARK + '$ claude\r\n' + FRAME).io, 'probe')).toBe(true)
    expect(lineEntered(probe(REPORT + HOOKED_MARK + '$ claude').io, 'probe')).toBe(false)
    expect(lineEntered(probe('', { marks: { marks: 1, entered: true, hooked: true, continuation: false } }).io, 'probe')).toBe(true)
    expect(lineEntered({ ...probe('', { marks: { marks: 1, entered: true, hooked: true, continuation: false } }).io, output: () => null }, 'probe')).toBe(true)
    expect(lineEntered(probe(REPORT + PROMPT_MARK, { marks: { marks: 0, entered: false, hooked: false, continuation: false } }).io, 'probe')).toBeNull()
    expect(lineEntered(probe(REPORT + PROMPT_MARK, { marks: null }).io, 'probe')).toBeNull()
    // The gate's own echo keeps its key's check: a draft typed in two writes.
    const p = probe(WAITING, { alone: () => true, onWrite: (key, raw) => (key === '\x7f' ? raw.slice(0, -1) : raw + key.replace(/[\x00-\x1f]/g, '')) })
    const gate = gateOf(p.io)
    expect(await gate.write('shell', LINE_CLEAR.posix)).toBe(true)
    expect(await gate.write('shell', 'claude')).toBe(true)
    expect(await gate.write('shell', ' --x')).toBe(true)
    // A Backspace takes one character off the draft; a key the shell did not echo leaves the screen short of it.
    expect(await gate.write('shell', '\x7f')).toBe(true)
    expect(await gate.write('shell', 'y')).toBe(true)
    expect(p.keys).toEqual([LINE_CLEAR.posix, 'claude', ' --x', '\x7f', 'y'])
    const q = probe(WAITING, { alone: () => true })
    const g2 = gateOf(q.io)
    expect(await g2.write('shell', 'abc')).toBe(true)
    expect(await g2.write('shell', 'd')).toBe(false)
    expect(g2.lastRefusal).toBe('screen-mismatch')
    expect(q.keys).toEqual(['abc'])
  })

  it('bash before 4.4 (HOLD-C R8 HC-8): its plain mark lets no key go (no-hook, said), and a switch or an agy step refuses up front', async () => {
    // macOS's own /bin/bash 3.2 at its prompt, and the agent up over it: its marks plain, printed from PROMPT_COMMAND.
    const OLD = REPORT + '$ ' + PROMPT_MARK
    expect(shellUnhooked(probe(OLD).io, 'probe')).toBe(true)
    expect(shellUnhooked(probe(OLD + LIVE).io, 'probe')).toBe(true)
    // A hooked shell, a shell with no verified mark, an IO with no mark state: not this.
    expect(shellUnhooked(probe(MARKED).io, 'probe')).toBe(false)
    expect(shellUnhooked(probe(REPORT + '$ ').io, 'probe')).toBe(false)
    expect(shellUnhooked(probe(OLD, { marks: null }).io, 'probe')).toBe(false)
    expect(shellUnhooked(probe(OLD, { marks: { marks: 0, entered: false, hooked: false, continuation: false } }).io, 'probe')).toBe(false)
    const { promptState: _none, ...noState } = probe(OLD).io
    expect(shellUnhooked(noState as SwitchIO, 'probe')).toBe(false)
    // The latest mark is what counts: a hooked one after a plain one (bash upgraded and started again over it) is no refusal.
    expect(shellUnhooked(probe(OLD + '\r\n' + MARKED).io, 'probe')).toBe(false)
    expect(markLatest(probe(OLD).io, 'probe', 0)).toBe(false)
    // Every key refused with the reason said, the OS's word either way, nothing written.
    for (const [kind, raw, alone] of [['shell', OLD, true], ['agent', OLD + LIVE, false]] as const) {
      const lines: string[] = []
      const p = probe(raw, { alone: () => alone })
      const gate = gateOf({ ...p.io, log: (l) => lines.push(l) })
      expect(await gate.write(kind, kind === 'shell' ? LINE_CLEAR.posix : ESC)).toBe(false)
      expect(gate.lastRefusal).toBe('no-hook')
      expect(lines).toEqual([`[switch gate] probe: ${kind} key refused: no-hook`])
      expect(p.keys).toEqual([])
    }
    // The switch and both agy steps: refused before anything, the reason the card gives, nothing typed.
    for (const assumeExited of [false, true]) {
      const p = probe(OLD + LIVE, { alone: () => false })
      expect(await switchOf(p.io, 'claude', { at: 0, commands: ['claude'] }, assumeExited)).toEqual({ kind: 'refused', why: NO_HOOK_WHY })
      expect(p.keys).toEqual([])
    }
    for (const step of ['exit', 'resume'] as const) {
      const p = probe(OLD + LIVE, { alone: () => false })
      expect(await runAgyStep({ terminalId: 'probe', targetId: 'g2', shellType: 'gitbash', step }, { io: p.io, start: { at: 0, commands: ['agy'] }, env: {}, record: () => {} }))
        .toEqual({ kind: 'refused', why: NO_HOOK_WHY })
      expect(p.keys).toEqual([])
    }
    // The words: what the shell is, and what to do (zsh or bash 4.4 and later). The exact copy is pinned in accountSwitchCopy.test.ts.
    for (const words of [NO_HOOK_WHY, REFUSAL_SAYS['no-hook']!]) {
      expect(words).toContain('bash before 4.4')
      expect(words).toContain('/bin/bash')
      expect(words).toContain('zsh, bash 4.4 or later')
    }
    expect(NO_HOOK_WHY.endsWith('.')).toBe(false)
    expect(REFUSAL_SAYS['no-hook']!.endsWith('again with Zsh.')).toBe(true)
  })

  it('a mark followed by the agent\'s drawing, or a wipe, is not latest', () => {
    const before = MARKED + '$ '
    expect(markLatest(at(before + 'claude\r\n' + MARKED + 'user@host:~$ claude\r\n' + FRAME + '\r\n' + FOOTER + '\r\nmore\r\nrows'), 'probe', before.length)).toBe(false)
    expect(markLatest(at(before + 'claude\r\n' + MARKED + WIPE + '$ '), 'probe', before.length)).toBe(false)
    expect(markLatest(at(before + 'claude\r\n' + MARKED + `${E}c` + '$ '), 'probe', before.length)).toBe(false)
    expect(markLatest(at(before + 'claude\r\n' + MARKED + '$ '), 'probe', null)).toBe(false)
    expect(markLatest({ ...at(''), output: () => null }, 'probe', 0)).toBe(false)
    expect(afterMark(at('no mark'), 'probe', 0)).toBeNull()
    // No buffer (a terminal gone): no line after a mark.
    expect(afterMark({ ...at(MARKED + '$ '), output: () => null }, 'probe', 0)).toBeNull()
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
    const p = probe(REPORT + 'user@host:~$ ', { alone: () => true, onSleep: (raw, now) => (now === 100 ? raw + HOOKED_MARK : raw) })
    expect(await gateOf(p.io).write('shell', LINE_CLEAR.posix)).toBe(true)
    // The mark came at 100; the quiet spell runs from the output's last change (H7-1 (e)).
    expect(p.io.now()).toBe(100 + QUIET_MS)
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
    const echo = (key: string, raw: string): string => raw + key.replace(/[\x00-\x1f]/g, '')
    const p = probe(WAITING, { alone: () => true, onWrite: echo })
    const gate = gateOf(p.io, { record: (r) => records.push(r) })
    expect(await gate.write('shell', 'claude')).toBe(true)
    expect(await gate.write('shell', '\r', { launch: { line: 'claude' } })).toBe(true)
    expect(records).toEqual([{ line: 'claude' }])
    expect(gate.lastAt).toBe((WAITING + 'claude').length)
    expect(markLatest(p.io, 'probe', 0)).toBe(true)
    expect(await gate.write('shell', 'x')).toBe(false)
    // A key without the launch records nothing.
    expect(records).toHaveLength(1)
    // The new agent's shell prompting after the launch: its mark counts.
    let exited = false
    const q = probe(WAITING, { alone: () => true, onWrite: echo, onSleep: (raw) => (exited && !raw.endsWith(HOOKED_MARK) ? raw + '\r\nbye\r\n' + prompted('$ ') : raw) })
    const g2 = gateOf(q.io, { record: () => {} })
    expect(await g2.write('shell', 'claude')).toBe(true)
    expect(await g2.write('shell', '\r', { launch: {} })).toBe(true)
    exited = true
    expect(await g2.write('shell', LINE_CLEAR.posix)).toBe(true)
    expect(q.keys).toEqual(['claude', '\r', LINE_CLEAR.posix])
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
    lastRefusal: null,
    typed: '',
    left: '',
    async proveLaunch(): Promise<void> {},
    async write(_kind: string, data: string): Promise<boolean> {
      g.asked++
      if (g.wrote >= n) return false
      g.lastAt = io.end(id)
      io.write(id, data)
      g.wrote++
      // What the gate's keys left typed, as switchGate.ts keeps it (gate.left, H8-6).
      g.left = nextDraft(g.left, data)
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
    // A live agent's box is typed at only after the switch typed the agent's exit into it (runAccountSwitch's agentHadUntil): every
    // write before that went to the agent's box, not the shell's line (lineHeld, 1.63.4). Without that word the same line is held,
    // and not one key goes out.
    const had = (t: FakeTerminal): number | undefined => (over.start === 'idle' ? t.io().end('t1') : undefined)
    if (over.start === 'idle') {
      const blind = new FakeTerminal(claude(over))
      const none = allowing(blind.io(), 't1', Infinity)
      expect((await typeAtPrompt(blind.io(), 't1', 'posix', LINE, 0, Infinity, sacrifice, none, {})).outcome).toBe('held')
      expect(blind.writes).toEqual([])
      expect(none.asked).toBe(0)
    }
    const all = allowing(open.io(), 't1', Infinity)
    expect((await typeAtPrompt(open.io(), 't1', 'posix', LINE, 0, Infinity, sacrifice, all, {}, had(open))).outcome).toBe(full)
    for (let n = 0; n < all.wrote; n++) {
      const t = new FakeTerminal(claude(over))
      const gate = allowing(t.io(), 't1', n)
      expect((await typeAtPrompt(t.io(), 't1', 'posix', LINE, 0, Infinity, sacrifice, gate, {}, had(t))).outcome, `key ${n}`).toBe('unauthorized')
      expect(t.writes, `key ${n}`).toHaveLength(n)
    }
  })

  it('take-back with user text (H8-6): the probe in a live agent box, the user typing after it, gets no clear; the card says what was left', async () => {
    const t = new FakeTerminal(claude({ start: 'idle' }))
    const io = t.io()
    const gate = allowing(io, 't1', Infinity)
    // The user types into the box as the probe lands: the box no longer holds exactly what the gate typed.
    const typing: SwitchGate & { asked: number } = { ...gate, async write(kind: string, data: string) { const ok = await gate.write(kind, data); io.write('t1', 'mine'); return ok } } as never
    Object.defineProperty(typing, 'left', { get: () => gate.left })
    Object.defineProperty(typing, 'wrote', { get: () => gate.wrote })
    // Typed after the switch typed the agent's exit into its box (agentHadUntil), as the rows above.
    const r = await typeAtPrompt(io, 't1', 'posix', LINE, 0, Infinity, false, typing, {}, io.end('t1'))
    expect(r.outcome).toBe('unauthorized')
    expect(r.left).toBe(gate.left)
    expect(gate.left).not.toBe('')
    expect(t.writes).not.toContain(CLEAR_BOX_KEYS)
    // Without the user's text the same probe is taken back (the it.each above: agent-alive).
  })

  it('typeIntoBox: a box not shown empty is withheld with no key at all, even where the gate would allow every one (H8-6)', async () => {
    const t = new FakeTerminal(claude({ start: 'idle' }))
    const io = t.io()
    // A box not shown empty (here no rows at all): what is in it may be the user's, and is never cleared.
    const drafted = { ...look(io, 't1'), lines: [] }
    const gate = allowing(io, 't1', Infinity)
    expect(await typeIntoBox(io, 't1', '/exit', drafted, gate)).toBe('withheld')
    expect(t.writes).toEqual([])
    expect(gate.asked).toBe(0)
  })

  // HOLD-C R8 backfill (accountSwitch.ts boxHoldsExactly :609-616, takeBackFromBox :621-624): text never shown in the box is taken back
  // with the clear only where the box holds exactly what the gate's keys left there (gate.left), every other row blank; anything else in
  // the box, or no box, or nothing the gate left, gets no key.
  it('typeIntoBox: what was never shown is cleared only where the box holds exactly what the gate left (H8-6)', async () => {
    const BOX = (rows: string[]): string => 'claude\r\n' + 'Claude Code\r\n' + RULE + '\r\n' + rows.join('\r\n') + '\r\n' + RULE + '\r\n' + FOOTER
    const cases: Array<[string, string, string, boolean]> = [
      ['exactly what the gate left', 'x/exit', BOX(['❯ x/exit']), true],
      ['it, a blank row under it', 'x/exit', BOX(['❯ x/exit', '  ']), true],
      ['it, the user\'s text on a row under it', 'x/exit', BOX(['❯ x/exit', '  mine']), false],
      ['it and more on its row', 'x/exit', BOX(['❯ x/exit more']), false],
      ['no box: the shell\'s prompt', 'x/exit', prompted('$ ') + 'x/exit', false],
      ['nothing the gate left, the box empty', '', BOX(['❯ ']), false],
    ]
    for (const [name, left, after, cleared] of cases) {
      let raw = BOX(['❯ '])
      let now = 0
      const io: SwitchIO = {
        output: () => ({ raw, end: raw.length }), outputFrom: (_id, at) => raw.slice(Math.max(0, at)), end: () => raw.length,
        size: () => ({ cols: 120, rows: 30 }), sleep: async (ms) => { now += ms }, now: () => now,
      }
      const keys: string[] = []
      const gate = { left, write: async (_kind: string, d: string) => { keys.push(d); if (d === '/exit') raw = after; return true } }
      expect(await typeIntoBox(io, 't1', '/exit', look(io, 't1'), gate), name).toBe('not-shown')
      expect(keys, name).toEqual(cleared ? ['/exit', CLEAR_BOX_KEYS] : ['/exit'])
    }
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
    expect(outcome).toEqual({ kind: 'unknown-exit', osSees: true, refusal: 'no-os' })
    expect(t.writes).toEqual([])
  })

  it('agy: its /exit refused at the first key is unknown-exit, nothing typed', async () => {
    const script: TermScript = { agent: 'agy', family: 'posix', start: 'idle', exit: 'hint' }
    const { outcome, t } = await refusedAtFirstKey((io) => {
      _resetSwitchLocksForTest()
      return runAgyStep({ terminalId: 't1', targetId: 'g2', shellType: 'gitbash', step: 'exit' }, { io, start: { at: 0, commands: ['agy'], seenUpAt: 0 }, env: {}, record: () => {} })
    }, script)
    expect(outcome).toEqual({ kind: 'unknown-exit', refusal: 'no-os' })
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
    expect(await runAgyStep({ terminalId: 't1', targetId: 'g2', shellType: 'gitbash', step: 'exit' }, { io, start, env: {}, record: () => {} })).toEqual({ kind: 'unknown-exit', refusal: 'no-os' })
    expect(t.writes).toEqual([])
    // agy gone, the shell's mark latest: the OS's "only the shell" lets the first key out, then can't tell.
    const g = new FakeTerminal({ agent: 'agy', family: 'posix', start: 'gone-quiet', exit: 'hint' })
    const gb = g.io()
    const gio = arm({ ...gb, inputHolder: (id: string) => (g.writes.length === 0 ? gb.inputHolder!(id) : Promise.resolve(null)) })
    const r = await runAgyStep({ terminalId: 't1', targetId: 'g2', shellType: 'gitbash', step: 'resume', conversationId: null }, { io: gio, start: { at: g.launchedAt, commands: [g.launchLine()], seenUpAt: 0 }, env: {}, record: () => {} })
    // What that key left on the line is said on the card (H7-6), its take-back refused with the rest.
    expect(r).toEqual({ kind: 'not-resumed', why: 'the line never showed in the terminal, so nothing was entered. Termpolis left this typed and not entered: "agy". Remove it before you type there' })
    expect(g.writes).toEqual(['agy'])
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
    expect(await switchOf(p.io, 'claude', { at: (REPORT + '$ ').length, commands: ['claude'] }, true)).toEqual({ kind: 'unknown-exit', refusal: 'mark-stale' })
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

  it('state(): verified prompt marks, BEL or ST, counted; only an accepted mark after the latest is a line entered (HOLD-C R6)', () => {
    const st = `${E}]7378;${nonce}${E}\\`
    const accepted = `${E}]7378;${nonce};C\x07`
    const f = createPromptMarkFilter(nonce)
    expect(f.state()).toEqual({ marks: 0, entered: false, hooked: false, continuation: false })
    // Before any mark, nothing is entered, an accepted mark included.
    f.push('banner\r\n' + accepted)
    expect(f.state()).toEqual({ marks: 0, entered: false, hooked: false, continuation: false })
    expect(f.push('$ ' + st)).toBe('$ ' + PROMPT_MARK_ST)
    expect(PROMPT_MARK_ST).toHaveLength(PROMPT_MARK.length + 1)
    expect(f.state()).toEqual({ marks: 1, entered: false, hooked: false, continuation: false })
    // Line feeds and a 133;C are read for nothing (ConPTY's order, readline's wraps).
    f.push('ls\r\n' + `${E}]133;C\x07`)
    expect(f.state().entered).toBe(false)
    expect(f.push(accepted)).toBe(ACCEPT_MARK)
    expect(ACCEPT_MARK).toHaveLength(accepted.length)
    expect(f.state()).toEqual({ marks: 1, entered: true, hooked: false, continuation: false })
    // A hooked prompt mark: counted, nothing entered at it yet.
    expect(f.push(`${E}]7378;${nonce};H\x07`)).toBe(HOOKED_MARK)
    expect(f.state()).toEqual({ marks: 2, entered: false, hooked: true, continuation: false })
    // A forged mark, or a forged accepted mark, neither counts nor enters.
    f.push(`${E}]7378;${'e'.repeat(32)}\x07` + `${E}]7378;${'e'.repeat(32)};C\x07` + ACCEPT_MARK)
    expect(f.state()).toEqual({ marks: 2, entered: false, hooked: true, continuation: false })
    f.push(accepted)
    expect(f.state().entered).toBe(true)
    // A hooked mark carrying its prompt's last line (ConPTY, H7-1), ended by ST: the same length out, counted, hooked.
    const tailed = `${E}]7378;${nonce};H;PS C:\\Users\\a b> ${E}\\`
    const out = f.push('PS C:\\Users\\a b> ' + tailed)
    expect(out).toBe('PS C:\\Users\\a b> ' + PROMPT_MARK_HEAD + ';H;PS C:\\Users\\a b> ' + `${E}\\`)
    expect(out).toHaveLength(('PS C:\\Users\\a b> ' + tailed).length)
    expect(f.state()).toEqual({ marks: 3, entered: false, hooked: true, continuation: false })
    // A continuation mark after it: the shell waits for the rest of the line (H7-2); the accepted mark of the whole line ends the wait.
    expect(f.push(`${E}]7378;${nonce};2\x07`)).toBe(CONT_MARK)
    expect(f.state()).toEqual({ marks: 3, entered: false, hooked: true, continuation: true })
    f.push(accepted)
    expect(f.state()).toEqual({ marks: 3, entered: true, hooked: true, continuation: false })
    // A new prompt ends it too; a forged continuation mark (another nonce) is void and counts for nothing.
    f.push(`${E}]7378;${nonce};2\x07` + `${E}]7378;${nonce};H\x07`)
    expect(f.state()).toEqual({ marks: 4, entered: false, hooked: true, continuation: false })
    expect(f.push(`${E}]7378;${'e'.repeat(32)};2\x07`)).toContain(`${E}]7379;`)
    expect(f.state().continuation).toBe(false)
    // A copy: what the caller does with it leaves the filter as it was.
    const s1 = f.state()
    s1.entered = true
    expect(f.state().entered).toBe(false)
  })

  it('a mark\'s suffix: ";H", ";H;" and a prompt line with no control character, ";C" or ";2"; anything else is void, split over chunks or not', () => {
    // cmd's old folder mark (";P;") is void since R7 H7-3: cmd's marks authorize nothing.
    for (const bad of [';X', ';HH', ';C;', ';P;', ';P', ';Px', ';P;C:\\x', `;H;a${'\x01'}b`, ';2;', ';22', ';h', ';c', 'H', ';HBx', ';HBB', ';Hb', ';BH', `;HB;a${'\x01'}b`]) {
      const g = createPromptMarkFilter(nonce)
      expect(g.push(`${E}]7378;${nonce}${bad}\x07`) + g.flush(), JSON.stringify(bad)).toContain(`${E}]7379;`)
      expect(g.state().marks, JSON.stringify(bad)).toBe(0)
    }
    for (const good of [';H\x07', ';C\x07', ';2\x07', `;H;PS D:\\x y> ${E}\\`, ';H;\x07', ';HB\x07', `;HB;PS D:\\x y> ${E}\\`, ';HB;\x07']) {
      const text = 'a' + `${E}]7378;${nonce}${good}` + 'b'
      for (let cut = 0; cut <= text.length; cut++) {
        const g = createPromptMarkFilter(nonce)
        const out = g.push(text.slice(0, cut)) + g.push(text.slice(cut)) + g.flush()
        expect(out, JSON.stringify(good) + ' cut ' + cut).not.toContain(`${E}]7379;`)
        expect(out).toHaveLength(text.length)
      }
    }
    // A prompt line's mark cut at the chunk's end is held while it may still end, and voided once it can no longer be one.
    const h = createPromptMarkFilter(nonce)
    expect(h.push(`>${E}]7378;${nonce};H;C:\\re`)).toBe('>')
    expect(h.push(`po>${E}\\`)).toBe(PROMPT_MARK_HEAD + ';H;C:\\repo>' + `${E}\\`)
    const k = createPromptMarkFilter(nonce)
    expect(k.push(`${E}]7378;${nonce};Q`)).toContain(`${E}]7379;`)
    for (const open of [';Xyzw', ';P;C:', `;H;a${'\x01'}bc`, ';HBxy', `;HB;a${'\x01'}bc`]) {
      const g = createPromptMarkFilter(nonce)
      expect(g.push(`${E}]7378;${nonce}${open}`), JSON.stringify(open)).toContain(`${E}]7379;`)
    }
    const n = createPromptMarkFilter(nonce)
    expect(n.push(`${E}]7378;${nonce}`.slice(0, 5) + 'zz')).not.toContain(PROMPT_MARK_HEAD)
  })

  it('lastPromptMark reads a prompt line\'s mark to its BEL or ST, whichever comes first; a cut one gives no line (H7-1)', () => {
    const H = PROMPT_MARK_HEAD
    const bel = `${H};H;PS C:\\a> \x07`
    expect(lastPromptMark('x' + bel)).toEqual({ at: 1, len: bel.length, hooked: true, buffer: false, tail: 'PS C:\\a> ' })
    expect(lastPromptMark(bel + `b${E}\\`)).toEqual({ at: 0, len: bel.length, hooked: true, buffer: false, tail: 'PS C:\\a> ' })
    const st = `${H};H;C:\\a>${E}\\`
    expect(lastPromptMark(st + 'b\x07')).toEqual({ at: 0, len: st.length, hooked: true, buffer: false, tail: 'C:\\a>' })
    expect(lastPromptMark(`${H};H;C:\\a`)).toEqual({ at: 0, len: H.length + 2, hooked: true, buffer: false, tail: null })
    expect(lastPromptMark(`${H};H;\x07`)).toEqual({ at: 0, len: H.length + 4, hooked: true, buffer: false, tail: '' })
    expect(lastPromptMark(`${H};H\x07`)).toEqual({ at: 0, len: H.length + 3, hooked: true, buffer: false, tail: null })
    expect(lastPromptMark(`${H}\x07`)).toEqual({ at: 0, len: H.length + 1, hooked: false, buffer: false, tail: null })
    expect(lastPromptMark(H)).toEqual({ at: 0, len: H.length, hooked: false, buffer: false, tail: null })
    // ";HB": PowerShell's line reader answers the buffer chord (HOLD-C R8 key-handler slice), with its prompt line or without.
    expect(lastPromptMark(`${H};HB\x07`)).toEqual({ at: 0, len: H.length + 4, hooked: true, buffer: true, tail: null })
    expect(lastPromptMark(`x${H};HB;PS> \x07`)).toEqual({ at: 1, len: H.length + 9, hooked: true, buffer: true, tail: 'PS> ' })
    expect(lastPromptMark(`${H};HB;C:\\a`)).toEqual({ at: 0, len: H.length + 3, hooked: true, buffer: true, tail: null })
    expect(lastPromptMark(`${H};HB\x07` + 'x' + `${H};H\x07`)).toMatchObject({ hooked: true, buffer: false })
    expect(lastPromptMark('no mark')).toBeNull()
  })

  // HOLD-C R8 option (b): zsh's buffer mark, `<nonce>;B;<cursor>;<length>`. Trusted as the other marks are: this nonce only, rewritten to
  // the same length, no state changed and heard by no onMark (agentProof.ts counts prompts and accepted lines, never redraws).
  it('a buffer mark: this nonce\'s ";B;<cursor>;<length>", BEL or ST, kept the same length under BUF_MARK_HEAD; no state, no onMark', () => {
    const heard: string[] = []
    const f = createPromptMarkFilter(nonce, (k) => heard.push(k))
    for (const term of ['\x07', `${E}\\`]) {
      const b = `${E}]7378;${nonce};B;16;123456${term}`
      const out = f.push('a' + b + 'b')
      expect(out).toBe('a' + BUF_MARK_HEAD + ';B;16;123456' + term + 'b')
      expect(out).toHaveLength(b.length + 2)
    }
    expect(BUF_MARK_HEAD).toHaveLength(PROMPT_MARK_HEAD.length)
    expect(BUF_MARK_HEAD.slice(7)).toBe('b'.repeat(PROMPT_NONCE_CHARS))
    expect(f.state()).toEqual({ marks: 0, entered: false, hooked: false, continuation: false })
    expect(heard).toEqual([])
    // At a prompt, an accepted line after it: the buffer mark changes neither.
    f.push(`${E}]7378;${nonce};H\x07`)
    expect(f.push(`${E}]7378;${nonce};B;0;0\x07`)).toBe(BUF_MARK_HEAD + ';B;0;0\x07')
    expect(f.state()).toEqual({ marks: 1, entered: false, hooked: true, continuation: false })
    f.push(`${E}]7378;${nonce};C\x07` + `${E}]7378;${nonce};B;3;3\x07`)
    expect(f.state()).toEqual({ marks: 1, entered: true, hooked: true, continuation: false })
    f.push(`${E}]7378;${nonce};2\x07` + `${E}]7378;${nonce};B;3;3\x07`)
    expect(f.state().continuation).toBe(true)
    expect(heard).toEqual(['prompt', 'accepted', 'continuation'])
    // Malformed: void, and no buffer mark kept.
    for (const bad of [';B', ';B;', ';B;5', ';B;5;', ';B;a;1', ';B;1;a', ';B;1234567;1', ';B;1;1234567', ';B;1;2;3', ';b;1;2', ';B;-1;2', ';B;1;2x', ';B ;1;2', ';B;;2', ';B;1;', ';BB;1;2']) {
      const g = createPromptMarkFilter(nonce)
      const out = g.push(`${E}]7378;${nonce}${bad}\x07`) + g.flush()
      expect(out, JSON.stringify(bad)).toContain(`${E}]7379;`)
      expect(out, JSON.stringify(bad)).not.toContain(BUF_MARK_HEAD)
      expect(g.state().marks, JSON.stringify(bad)).toBe(0)
    }
    // Forged: another nonce, a cut one, none, the kept head itself.
    for (const forged of [`${E}]7378;${'e'.repeat(32)};B;1;1\x07`, `${E}]7378;${nonce.slice(1)};B;1;1\x07`, `${E}]7378;;B;1;1\x07`, `${E}]7378;B;1;1\x07`, BUF_MARK_HEAD + ';B;1;1\x07']) {
      const g = createPromptMarkFilter(nonce)
      const out = g.push(forged) + g.flush()
      expect(out, JSON.stringify(forged)).not.toContain(BUF_MARK_HEAD)
      expect(lastBufferMark(out), JSON.stringify(forged)).toBeNull()
    }
    // A shell given no nonce: void.
    const z = createPromptMarkFilter(null)
    expect(z.push(`${E}]7378;${nonce};B;1;1\x07`)).not.toContain(BUF_MARK_HEAD)
  })

  it('a buffer mark split over chunks at any cut is read whole; a cut one is held while it may still be one, then voided', () => {
    const text = 'x' + `${E}]7378;${nonce};B;12;345\x07` + 'y'
    for (let cut = 0; cut <= text.length; cut++) {
      for (let cut2 = cut; cut2 <= text.length; cut2 += 3) {
        const f = createPromptMarkFilter(nonce)
        expect(f.push(text.slice(0, cut)) + f.push(text.slice(cut, cut2)) + f.push(text.slice(cut2)) + f.flush(), `${cut} ${cut2}`).toBe('x' + BUF_MARK_HEAD + ';B;12;345\x07y')
      }
    }
    for (const open of [';', ';B', ';B;', ';B;12', ';B;12;', ';B;123456;654321']) {
      const h = createPromptMarkFilter(nonce)
      expect(h.push('z' + `${E}]7378;${nonce}${open}`), JSON.stringify(open)).toBe('z')
      expect(h.flush(), JSON.stringify(open)).toContain(`${E}]7379;`)
    }
    for (const open of [';Bx', ';B;a', ';B;1234567', ';B;1;1234567', ';B;1;2;', ';B;;;']) {
      const g = createPromptMarkFilter(nonce)
      expect(g.push(`${E}]7378;${nonce}${open}`), JSON.stringify(open)).toContain(`${E}]7379;`)
    }
  })

  it('no forged sequence, in any chunking, comes out as a buffer mark (seeded)', () => {
    const rnd = mulberry32(7380)
    const pieces = [`${E}]7378;`, nonce.slice(0, 8), nonce, 'b'.repeat(32), ';B;1;2', ';B;', '12', ';', '\x07', `${E}\\`, 'text', BUF_MARK_HEAD.slice(0, 10), BUF_MARK_HEAD]
    for (let seed = 0; seed < 300; seed++) {
      let s = ''
      const n = 1 + Math.floor(rnd() * 8)
      for (let i = 0; i < n; i++) s += pieces[Math.floor(rnd() * pieces.length)]
      if (s.includes(`${E}]7378;${nonce};B`)) continue
      const f = createPromptMarkFilter(nonce)
      let out = ''
      let i = 0
      while (i < s.length) {
        const step = 1 + Math.floor(rnd() * 12)
        out += f.push(s.slice(i, i + step))
        i += step
      }
      out += f.flush()
      expect(out.includes(BUF_MARK_HEAD), JSON.stringify(s)).toBe(false)
    }
  })

  it('lastBufferMark reads the latest buffer mark\'s cursor and length to its BEL or ST; a cut or malformed latest one is none', () => {
    const H = BUF_MARK_HEAD
    expect(lastBufferMark('x' + H + ';B;3;4\x07')).toEqual({ at: 1, cursor: 3, length: 4 })
    expect(lastBufferMark(H + `;B;123456;654321${E}\\`)).toEqual({ at: 0, cursor: 123456, length: 654321 })
    expect(lastBufferMark(H + ';B;1;1\x07' + H + ';B;2;20\x07')).toEqual({ at: H.length + 7, cursor: 2, length: 20 })
    expect(lastBufferMark(H + ';B;1;1\x07' + H + ';B;2;')).toBeNull()
    expect(lastBufferMark(H + ';B;2;2')).toBeNull()
    expect(lastBufferMark(H + ';B;1234567;1\x07')).toBeNull()
    expect(lastBufferMark(H + ';B;1;2;3\x07')).toBeNull()
    expect(lastBufferMark(H + `;B;1;2${E}x`)).toBeNull()
    expect(lastBufferMark(PROMPT_MARK_HEAD + ';B;1;2\x07')).toBeNull()
    expect(lastBufferMark('no mark')).toBeNull()
  })
})

// The switch modules: every source file in src/main that takes the switch's terminal IO. Each reaches a user's terminal only through
// switchGate's one write (H4-1).
describe('static: no byte reaches a user\'s terminal except through the gate', () => {
  const MAIN = join(__dirname, '../../src/main')
  /** Source with its comments taken out. */
  // Line ends as LF: a Windows checkout may hold the file with CRLF ends, and the patterns below span lines.
  const code = (file: string): string => readFileSync(join(MAIN, file), 'utf8').replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')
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

  it('switchGate.ts holds the one write of the switch, and the buffer chord\'s, each made only after every check (H5-3, H5-5)', () => {
    const src = code('switchGate.ts')
    expect(src).not.toMatch(/\bio\s*\??\.\s*write\b/)
    // Two writes and no more: a key's, and the buffer chord's (the key-handler slice), each named here.
    expect([...src.matchAll(/\bwriter!\(/g)]).toHaveLength(2)
    expect([...src.matchAll(/\bwriter!\(id, data\)/g)]).toHaveLength(1)
    // The chord's keys alone, sent only after the lease's check, in the turn it passes, with nothing awaited between.
    expect([...src.matchAll(/\bwriter!\(id, BUFFER_CHORD_KEYS\)/g)]).toHaveLength(1)
    expect([...src.matchAll(/\n\s*const now = rule\(\)\n\s*if \(now !== 'after-cursor-pwsh'\) return now\n\s*if \(!chordOffered\(\)\) return now\n\s*const held = mayWrite\(\)\n\s*if \(held !== null\) return held\n\s*const at = io\.end\(id\)\n\s*writer!\(id, BUFFER_CHORD_KEYS\)\n/g)]).toHaveLength(1)
    // The write is `put`'s, and `put` is called only as the last of a key's checks, in the turn they pass.
    expect([...src.matchAll(/\bput\(\)/g)]).toHaveLength(2)
    expect([...src.matchAll(/const veto = mayWrite\(\)\n\s*return veto === null \? put\(\) : refuse\(/g)]).toHaveLength(1)
    expect([...src.matchAll(/const veto = rule\(\) \?\? mayWrite\(\)\n\s*if \(veto !== null\) return refuse\('shell', veto\)\n\s*return put\(\)/g)]).toHaveLength(1)
    expect(src.indexOf('writer!(id, data)')).toBeGreaterThan(src.indexOf('const put = (): true => {'))
    // The writer is read from the armed IO in one place, by the symbol only this file holds.
    expect([...src.matchAll(/\[WRITER\]/g)]).toHaveLength(2)
  })

  it('Opus R5 6b: an armed IO has no write member, and only a gate over an armed IO can write', async () => {
    const p = probe(prompted('$ '), { alone: () => true })
    expect('write' in p.io).toBe(false)
    expect(Object.keys(p.io)).not.toContain('write')
    // @ts-expect-error SwitchIO has no write member (H5-5): a module given one can't type into the terminal.
    expect(p.io.write).toBeUndefined()
    // A copy made by spread keeps the writer for the gate.
    expect(await gateOf({ ...p.io }).write('shell', 'x')).toBe(true)
    expect(p.keys).toEqual(['x'])
    // An IO never armed (its write a plain member): the gate has no writer, and writes nothing, its checks all passing.
    const plain = probe(prompted('$ '), { alone: () => true })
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
  /** The line at the shell's prompt, as the shell holds it. */
  line: () => string
  /** zsh worlds: the reset-prompts drawn, and those drawn over a line that held a draft. */
  resets: { all: number; onDraft: number }
}

const NONCE = 'c'.repeat(PROMPT_NONCE_CHARS)
const GENUINE = `${E}]7378;${NONCE}\x07`
/** The same nonce's prompt mark from a shell that says when it takes a line (bash 4.4 and later, zsh, fish, PowerShell with PSReadLine),
 *  and its accepted mark, printed as the shell takes one (bash's PS0). */
const GENUINE_HOOKED = `${E}]7378;${NONCE};H\x07`
const GENUINE_ACCEPT = `${E}]7378;${NONCE};C\x07`

/** A seeded world: the agent, its shell, the OS's answers. `marks` is the integrated shell's kind (HOLD-C R8 HC-8): `hooked` ends each
 *  prompt with a `;H` mark and prints an accepted mark for each line it takes; `unhooked` (bash before 4.4, macOS's own /bin/bash)
 *  prints only a plain mark, ahead of its prompt, from PROMPT_COMMAND. `zsh` (HOLD-C R8 P1) is `hooked` as zsh is: precmd's `;B;0;0`
 *  before each prompt, line-pre-redraw's buffer mark before each redraw of the line, and, at random sleeps, powerlevel10k's reset-prompt:
 *  the prompt and its mark drawn again over the line, with no buffer mark after them. */
function world(seed: number, marks: 'hooked' | 'unhooked' | 'zsh' = 'hooked'): World {
  const rnd = mulberry32(seed * 7919 + 1)
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]
  const integrated = rnd() < 0.7
  const osKind: OsKind = pick(['fresh', 'fresh', 'late', 'null', 'flaky', 'none', 'noisy'] as const)
  const windows = rnd() < 0.3
  const filter = createPromptMarkFilter(integrated ? NONCE : null)
  let raw = ''
  let seq = 0
  const emit = (s: string): void => { const t = filter.push(s); if (t) { raw += t; seq++ } }
  // The prompt, its verified mark ending it (HOLD-C R5); the line typed at it, as the shell shows it.
  let line = ''
  let promptRow = ''
  const zsh = marks === 'zsh'
  /** zsh's buffer mark (its cursor and length, here always the line's end), under the world's nonce. */
  const bufMark = (n: number): string => (zsh && integrated ? `${E}]7378;${NONCE};B;${n};${n}\x07` : '')
  const resets = { all: 0, onDraft: 0 }
  const shellPrompt = (): string => {
    line = ''
    const text = pick(['user@host:~$ ', 'host% ', '╭─ me ~/r\r\n╰─❯ ', 'PS C:\\repo> '])
    promptRow = text.split('\r\n').pop() ?? text
    if (!integrated) return text
    return marks === 'unhooked' ? REPORT + GENUINE + text : REPORT + bufMark(0) + text + GENUINE_HOOKED
  }
  // The shell takes a line: a hooked shell (zsh is one) says so.
  const accepted = (): void => { if (integrated && marks !== 'unhooked') emit(GENUINE_ACCEPT) }
  const noise = (): string => pick([
    `${OSC133}nested$ `, `${OSC633}nested$ `, `${REPORT}nested$ `, `${E}]7378;${'d'.repeat(32)}\x07`, `${E}]7378;${'d'.repeat(32)};H\x07`, PROMPT_MARK, HOOKED_MARK, ACCEPT_MARK, GENUINE.slice(0, 9),
    'building...\r\n', LIMIT_MENU.join('\r\n') + '\r\n', `${E}]133;B\x07`, '✻ Thinking… (2s · esc to interrupt)\r\n',
  ])
  let truth: Truth = 'agent'
  let box = ''
  const agentRedraw = (): void => emit(WIPE + 'Claude Code\r\n' + RULE + '\r\n❯ ' + box + '\r\n' + RULE + '\r\n' + FOOTER)
  // The agent's launch, then what it printed.
  emit(shellPrompt())
  // The user's launch line, its Enter pressed once "claude" was echoed: the last write main records for the terminal (shellLine.ts),
  // which records none of a switch's own (lineHeld, 1.63.4).
  const launchEnterAt = raw.length + 'claude'.length
  emit('claude\r\n')
  accepted()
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
  const holderFor = (t: Truth): InputHolder => (t === 'shell' ? { shell: true } : windows ? { shell: false, pids: [SHELL_PID, AGENT_PID], own: 1 } : agentInForeground('claude'))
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
    lastWrite: () => ({ at: launchEnterAt, enter: true }),
    size: () => ({ cols: 80, rows: 24 }),
    sleep: async (ms) => {
      now += ms
      sleeps++
      if (sleeps === exitAtSleep) exitNow()
      if (truth === 'agent' && rnd() < 0.05) emit(noise())
      // zsh's reset-prompt (p10k's git segment answered): the prompt's row drawn again, its mark, the line; no buffer mark.
      if (zsh && integrated && truth === 'shell' && rnd() < 0.2) {
        resets.all++
        if (line !== '') resets.onDraft++
        emit(`\r${E}[0m${E}[J[git:main] ${promptRow}${GENUINE_HOOKED}${line}`)
      }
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
        const entered = line
        line = ''
        emit('\r\n')
        accepted()
        if (/claude --/.test(entered)) { truth = 'agent'; box = ''; agentRedraw(); return }
        emit(shellPrompt())
        return
      }
      // readline's ^E^U: the line wiped from the screen (zsh's mark first: the line is empty).
      if (key === LINE_CLEAR.posix) {
        emit(bufMark(0) + (line !== '' ? '\b'.repeat(line.length) + `${E}[K` : ''))
        line = ''
        return
      }
      const shown = key.replace(/[\x00-\x1f\x7f]/g, '')
      line += shown
      emit(bufMark(line.length) + shown)
    },
    promptState: () => (integrated ? filter.state() : null),
    // As terminalManager's terminalShellKind says it, in zsh worlds only (the other worlds' shells name none, as before).
    ...(zsh ? { shell: () => 'zsh' as const } : {}),
    // The agent's pid, as its MCP server reports it (H7-5).
    agentProof: () => proofViewOf([AGENT_CLAIM]),
    // Present, as main's is, and never the gate's word (Codex R4 4): a program present is not a program holding the input.
    shellAlone: async () => truth === 'shell',
    ...(osKind === 'none' ? {} : {
      inputHolder: async () => {
        asks++
        const before = seq
        // Output while it is asked, drawing nothing on the line (a colour reset).
        if (osKind === 'noisy' && rnd() < 0.5) emit(`${E}[0m`)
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
  return { io: arm(wiring), truth: () => truth, violations, keys, start, wrote, osKind, integrated, line: () => line, resets }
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
        lease: heldLease(), atFoot: () => agentAtFoot(look(w.io, 't'), 'claude'),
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

  it('a shell that never says when it takes a line (bash before 4.4) gets no key at all: the gate and whole switches, over 300 seeded worlds (HOLD-C R8 HC-8)', async () => {
    let unhooked = 0
    for (let seed = 0; seed < 150; seed++) {
      const w = world(seed + 20_000, 'unhooked')
      const rnd = mulberry32(seed + 2)
      const gate = switchGate<object>(w.io, 't', {
        ...(rnd() < 0.8 ? { start: w.start } : {}), os: { known: false }, record: () => {},
        lease: heldLease(), atFoot: () => agentAtFoot(look(w.io, 't'), 'claude'),
      })
      for (let i = 0; i < 6; i++) {
        const kind = rnd() < 0.5 ? 'agent' : 'shell'
        await gate.write(kind, kind === 'agent' ? (rnd() < 0.5 ? ESC : CLEAR_BOX_KEYS) : (rnd() < 0.5 ? LINE_CLEAR.posix : 'x'))
        await w.io.sleep(50)
      }
      expect(w.violations, `seed ${seed}`).toEqual([])
      expect(w.keys, `seed ${seed}`).toEqual([])
      expect(gate.wrote, `seed ${seed}`).toBe(0)
    }
    for (let seed = 0; seed < 150; seed++) {
      _resetSwitchLocksForTest()
      const w = world(seed + 30_000, 'unhooked')
      const rnd = mulberry32(seed + 3)
      const outcome = await runAccountSwitch({ terminalId: 't', targetId: TARGET.id, shellType: 'gitbash', ...(rnd() < 0.3 ? { assumeExited: true } : {}) }, {
        io: w.io, agent: 'claude', ...(rnd() < 0.85 ? { start: w.start } : {}), target: TARGET, newSessionId: () => NEW_ID, record: () => {},
      })
      expect(w.violations, `seed ${seed}`).toEqual([])
      expect(w.keys, `seed ${seed}: ${JSON.stringify(w.keys)}`).toEqual([])
      // Said before anything is typed, on the card (HC-8 condition 1): never a silent no-op.
      if (w.integrated) {
        expect(outcome, `seed ${seed}`).toEqual({ kind: 'refused', why: NO_HOOK_WHY })
        unhooked++
      }
    }
    // Not vacuous: most worlds' shells are integrated, so most switches meet the unhooked shell.
    expect(unhooked).toBeGreaterThan(60)
  }, 240_000)

  it('zsh, its reset-prompts and precmd marks (HOLD-C R8 P1): the gate (its draft always the shell\'s line) and whole switches, over 300 seeded worlds', async () => {
    const total = { shell: 0, agent: 0, resets: 0, onDraft: 0, typedAfterReset: 0 }
    for (let seed = 0; seed < 150; seed++) {
      const w = world(seed + 40_000, 'zsh')
      const rnd = mulberry32(seed + 4)
      const gate = switchGate<object>(w.io, 't', {
        ...(rnd() < 0.8 ? { start: w.start } : {}), os: { known: false }, record: () => {},
        lease: heldLease(), atFoot: () => agentAtFoot(look(w.io, 't'), 'claude'),
      })
      for (let i = 0; i < 8; i++) {
        const kind = rnd() < 0.4 ? 'agent' : 'shell'
        const data = kind === 'agent' ? (rnd() < 0.5 ? ESC : CLEAR_BOX_KEYS) : pick3(rnd, [LINE_CLEAR.posix, 'x', 'echo'])
        const resetsBefore = w.resets.onDraft
        const ok = await gate.write(kind, data)
        if (ok && kind === 'shell' && w.resets.onDraft > 0 && resetsBefore === w.resets.onDraft) total.typedAfterReset++
        // The invariant P1 keeps: what the gate holds as its draft is the shell's line, reset-prompts or not.
        expect(gate.typed, `seed ${seed}, step ${i}`).toBe(w.line())
        await w.io.sleep(50)
        expect(gate.typed, `seed ${seed}, step ${i}, after a sleep`).toBe(w.line())
      }
      expect(w.violations, `seed ${seed}`).toEqual([])
      expect(gate.wrote, `seed ${seed}`).toBe(w.wrote.agent + w.wrote.shell)
      total.shell += w.wrote.shell
      total.agent += w.wrote.agent
      total.resets += w.resets.all
      total.onDraft += w.resets.onDraft
      if (w.osKind === 'none' || w.osKind === 'null' || !w.integrated) expect(w.keys, `seed ${seed}`).toEqual([])
    }
    // Not vacuous: shell keys typed in zsh worlds, reset-prompts drawn over a draft, and keys typed after one.
    expect(total.shell).toBeGreaterThan(50)
    expect(total.agent).toBeGreaterThan(20)
    expect(total.resets).toBeGreaterThan(50)
    expect(total.onDraft).toBeGreaterThan(10)
    expect(total.typedAfterReset).toBeGreaterThan(5)
    let onTarget = 0
    let switchedResets = 0
    for (let seed = 0; seed < 150; seed++) {
      _resetSwitchLocksForTest()
      const w = world(seed + 50_000, 'zsh')
      const rnd = mulberry32(seed + 5)
      const outcome = await runAccountSwitch({ terminalId: 't', targetId: TARGET.id, shellType: 'zsh', ...(rnd() < 0.3 ? { assumeExited: true } : {}) }, {
        io: w.io, agent: 'claude', ...(rnd() < 0.85 ? { start: w.start } : {}), target: TARGET, newSessionId: () => NEW_ID, record: () => {},
      })
      expect(w.violations, `seed ${seed}: ${JSON.stringify(w.keys)}`).toEqual([])
      if (outcome.kind === 'switched' || outcome.kind === 'fresh') {
        onTarget++
        switchedResets += w.resets.onDraft
      }
      if (outcome.kind === 'unknown-exit') expect(w.keys, `seed ${seed}`).toEqual([])
    }
    expect(onTarget).toBeGreaterThan(10)
    // And switches ran to the end through a reset-prompt over the line they were typing.
    expect(switchedResets).toBeGreaterThan(0)
  }, 240_000)
})

/** One of `xs`, by `rnd`. */
function pick3<T>(rnd: () => number, xs: readonly T[]): T {
  return xs[Math.floor(rnd() * xs.length)]
}

// HOLD-C R8, the key-handler slice: PSReadLine 2.2 and later draws a prediction after the cursor that the screen can't tell from the line,
// so where the prompt mark offers it (`;HB`), the gate asks PSReadLine itself with the buffer chord, under a shell key's own checks, and
// reads its answer, a buffer mark, as zsh's. The lead's conditions: never a key on a timeout (4); an answer counts under the nonce only
// (3); it never shows where the prompt marks don't, and an answer from before the last key never counts, on a remount too (2).
describe('PowerShell\'s buffer chord (HOLD-C R8 key-handler slice)', () => {
  const DIM = `${E}[2m`
  const OFF = `${E}[0m`
  const HISTORY = 'claude --resume ' + NEW_ID
  const TYPING = 'claude --res'
  const NONCE_HEX = '0123456789abcdef'.repeat(2)
  /** A prompt whose mark offers the chord: PSReadLine's handler is Termpolis's (shellIntegration.ts POWERSHELL_INTEGRATION_SCRIPT). */
  const OFFERED = PROMPT_MARK_HEAD + ';HB\x07'
  const bm = (cursor: number, length: number): string => `${BUF_MARK_HEAD};B;${cursor};${length}\x07`
  /** PSReadLine's true answer for `line`: the cursor at its end. */
  const told = (line: string): string => bm([...line].length, [...line].length)
  /** PSReadLine typing at a prediction from its history: each key drawn, the rest of the history's line dim after it, the cursor put
   *  back; the chord answered with what `answer` gives for the line (null: never), the line unchanged. */
  const pwsh = (answer: ((line: string) => string) | null, opts: Parameters<typeof probe>[1] = {}, initial = REPORT + 'PS> ' + OFFERED): Probe => {
    let line = ''
    return probe(initial, {
      alone: () => true,
      shell: 'pwsh',
      ...opts,
      onWrite: (key, raw) => {
        if (key === BUFFER_CHORD_KEYS) return answer === null ? raw : raw + answer(line)
        line += key
        const rest = HISTORY.startsWith(line) ? HISTORY.slice(line.length) : ''
        return raw + key + (rest ? `${DIM}${rest}${OFF}${E}[${rest.length}D` : '')
      },
    })
  }
  const typeAll = async (gate: SwitchGate, text: string): Promise<boolean[]> => {
    const went: boolean[] = []
    for (const ch of text) went.push(await gate.write('shell', ch))
    return went
  }

  it('the chord before each key a prediction follows, each key going on PSReadLine\'s answer; the chord is no key of the switch\'s', async () => {
    for (const shell of ['pwsh', 'powershell'] as const) {
      const p = pwsh(told, { shell })
      const gate = gateOf(p.io)
      expect(await typeAll(gate, TYPING), shell).toEqual(Array(TYPING.length).fill(true))
      // The first key, at an empty line, goes as it is; every later one meets the prediction the one before drew.
      expect(p.keys, shell).toEqual([...TYPING].flatMap((ch, i) => (i === 0 ? [ch] : [BUFFER_CHORD_KEYS, ch])))
      // The chord leaves no draft and counts as no key written.
      expect(gate.typed, shell).toBe(TYPING)
      expect(gate.wrote, shell).toBe(TYPING.length)
    }
  })

  it('no answer within the prompt report\'s ceiling (MARK_WAIT_MS): \'no-buffer-report\', the chord sent once, nothing typed after it (condition 4)', async () => {
    let sentAt = -1
    let p!: Probe
    p = pwsh(() => {
      sentAt = p.wiring.now()
      return ''
    })
    const gate = gateOf(p.io)
    expect(await typeAll(gate, 'cl')).toEqual([true, false])
    expect(gate.lastRefusal).toBe('no-buffer-report')
    expect(p.keys).toEqual(['c', BUFFER_CHORD_KEYS])
    expect(gate.typed).toBe('c')
    expect(gate.wrote).toBe(1)
    expect(sentAt).toBeGreaterThanOrEqual(0)
    expect(p.wiring.now() - sentAt).toBeGreaterThan(0)
    expect(p.wiring.now() - sentAt).toBeLessThanOrEqual(MARK_WAIT_MS)
  })

  it('the lease\'s deadline or the lease let go while the answer is waited for: no key, and the card\'s word for which (condition 4)', async () => {
    // The deadline: the card says what the key waited on.
    let deadline = Infinity
    let q!: Probe
    q = pwsh(() => {
      deadline = q.wiring.now() + 120
      return ''
    })
    const lease: GateLease = { held: () => true, get deadline() { return deadline }, wrote: 0 }
    const qgate = gateOf(q.io, { lease })
    expect(await typeAll(qgate, 'cl')).toEqual([true, false])
    expect(qgate.lastRefusal).toBe('no-buffer-report')
    expect(q.keys).toEqual(['c', BUFFER_CHORD_KEYS])
    expect(q.wiring.now()).toBeLessThanOrEqual(deadline)
    // Let go: its own word.
    let held = true
    const r = pwsh(() => {
      held = false
      return ''
    })
    const rgate = gateOf(r.io, { lease: { held: () => held, deadline: Infinity, wrote: 0 } })
    expect(await typeAll(rgate, 'cl')).toEqual([true, false])
    expect(rgate.lastRefusal).toBe('lease')
    expect(r.keys).toEqual(['c', BUFFER_CHORD_KEYS])
  })

  it('the chord goes only in the turn every check passes: the lease let go while the OS was asked sends none', async () => {
    let held = true
    let p!: Probe
    p = pwsh(told, {
      onAsk: (raw) => {
        if (p.keys.length === 1) held = false
        return raw
      },
    })
    const gate = gateOf(p.io, { lease: { held: () => held, deadline: Infinity, wrote: 0 } })
    expect(await typeAll(gate, 'cl')).toEqual([true, false])
    expect(gate.lastRefusal).toBe('lease')
    expect(p.keys).toEqual(['c'])
  })

  it('the OS seeing a program as the chord would go: \'os-program\', no chord; output while the OS was asked: asked again, the chord once', async () => {
    let p!: Probe
    p = pwsh(told, { holder: async () => (p.keys.length === 0 ? { shell: true } : agentInForeground('claude')) })
    const gate = gateOf(p.io)
    expect(await typeAll(gate, 'cl')).toEqual([true, false])
    expect(gate.lastRefusal).toBe('os-program')
    expect(p.keys).toEqual(['c'])
    // A title set while the OS was asked (it draws nothing): that try is void, the next one sends the chord.
    let titled = false
    let q!: Probe
    let qAsks = 0
    q = pwsh(told, {
      onAsk: (raw) => {
        if (q.keys.length !== 1) return raw
        qAsks++
        if (titled) return raw
        titled = true
        return raw + `${E}]0;title\x07`
      },
    })
    const qgate = gateOf(q.io)
    expect(await typeAll(qgate, 'cl')).toEqual([true, true])
    expect(titled).toBe(true)
    expect(q.keys).toEqual(['c', BUFFER_CHORD_KEYS, 'l'])
    // Asked again: the OS is asked once more before the chord than where nothing came while it was asked (HOLD-C R8 mutant k13).
    let still!: Probe
    let stillAsks = 0
    still = pwsh(told, { onAsk: (raw) => { if (still.keys.length === 1) stillAsks++; return raw } })
    expect(await typeAll(gateOf(still.io), 'cl')).toEqual([true, true])
    expect(still.keys).toEqual(['c', BUFFER_CHORD_KEYS, 'l'])
    expect(stillAsks).toBeGreaterThan(0)
    expect(qAsks).toBe(stillAsks + 1)
  })

  it('an answer that is not the draft\'s end: \'screen-mismatch\', and nothing typed', async () => {
    for (const [cursor, length] of [[0, 1], [1, 2], [2, 2], [0, 0]]) {
      const p = pwsh(() => bm(cursor, length))
      const gate = gateOf(p.io)
      expect(await typeAll(gate, 'cl'), `${cursor};${length}`).toEqual([true, false])
      expect(gate.lastRefusal, `${cursor};${length}`).toBe('screen-mismatch')
      expect(p.keys, `${cursor};${length}`).toEqual(['c', BUFFER_CHORD_KEYS])
    }
  })

  it('a forged answer is none: another nonce, none, or the kept head printed by a program, all voided by the filter (condition 3)', async () => {
    const forged = [
      `${E}]7378;${'e'.repeat(PROMPT_NONCE_CHARS)};B;1;1\x07`, `${E}]7378;;B;1;1\x07`, `${E}]7378;B;1;1\x07`,
      `${E}]7378;${NONCE_HEX.slice(1)};B;1;1\x07`, `${E}]7378;${NONCE_HEX}x;B;1;1\x07`, bm(1, 1),
    ]
    for (const f of forged) {
      // What main's buffer holds of it: the filter's output, the same filter and nonce the prompt marks go through.
      const g = createPromptMarkFilter(NONCE_HEX)
      const kept = g.push(f) + g.flush()
      expect(kept, JSON.stringify(f)).not.toContain(BUF_MARK_HEAD)
      expect(lastBufferMark(kept), JSON.stringify(f)).toBeNull()
      const p = pwsh(() => kept)
      const gate = gateOf(p.io)
      expect(await typeAll(gate, 'cl'), JSON.stringify(f)).toEqual([true, false])
      expect(gate.lastRefusal, JSON.stringify(f)).toBe('no-buffer-report')
      expect(p.keys, JSON.stringify(f)).toEqual(['c', BUFFER_CHORD_KEYS])
    }
    // The true answer, through the same filter: kept, and it is the one the gate goes on.
    const g = createPromptMarkFilter(NONCE_HEX)
    const real = g.push(`${E}]7378;${NONCE_HEX};B;1;1\x07`) + g.flush()
    expect(real).toBe(bm(1, 1))
  })

  // HOLD-C R8 backfill (switchGate.ts askLine :397, :404-407, :429; chordOffered :377; answeredSince :382).
  it('the OS unable to tell at every try before the chord: \'no-os\', no chord, the OS asked FRESH_TRIES times (askLine :404-407, :429)', async () => {
    let p!: Probe
    let asks = 0
    p = pwsh(told, {
      holder: async () => {
        if (p.keys.length === 0) return { shell: true }
        asks++
        return null
      },
    })
    const gate = gateOf(p.io)
    expect(await typeAll(gate, 'cl')).toEqual([true, false])
    expect(gate.lastRefusal).toBe('no-os')
    expect(p.keys).toEqual(['c'])
    expect(asks).toBe(FRESH_TRIES)
  })

  it('the lease let go once a key is out: the next key\'s chord never goes, and the OS is not asked for it (askLine :397)', async () => {
    let p!: Probe
    let asked = 0
    p = pwsh(told, { onAsk: (raw) => { if (p.keys.length > 0) asked++; return raw } })
    const gate = gateOf(p.io, { lease: { held: () => p.keys.length === 0, deadline: Infinity, wrote: 0 } })
    expect(await typeAll(gate, 'cl')).toEqual([true, false])
    expect(gate.lastRefusal).toBe('lease')
    expect(p.keys).toEqual(['c'])
    expect(asked).toBe(0)
  })

  it('the buffer gone as the offer is read (a terminal closed): no offer, no chord, the OS not asked, the key refused (chordOffered :377)', async () => {
    let p!: Probe
    let asked = 0
    p = pwsh(told, { onAsk: (raw) => { if (p.keys.length > 0) asked++; return raw } })
    const read = p.io.output
    // The next key reads the buffer for its draft and its rule, then for the offer: from that third read on, there is none.
    let reads = 0
    p.io.output = (id) => (p.keys.length > 0 && ++reads >= 3 ? null : read(id))
    const gate = gateOf(p.io)
    expect(await typeAll(gate, 'cl')).toEqual([true, false])
    expect(gate.lastRefusal).toBe('mark-stale')
    expect(p.keys).toEqual(['c'])
    expect(asked).toBe(0)
  })

  it('the buffer gone once the chord is out: no answer read, \'no-buffer-report\', nothing typed after the chord (answeredSince :382)', async () => {
    const p = pwsh(told)
    const read = p.io.output
    p.io.output = (id) => (p.keys.includes(BUFFER_CHORD_KEYS) ? null : read(id))
    const gate = gateOf(p.io)
    expect(await typeAll(gate, 'cl')).toEqual([true, false])
    expect(gate.lastRefusal).toBe('no-buffer-report')
    expect(p.keys).toEqual(['c', BUFFER_CHORD_KEYS])
  })

  it('no chord where the prompt doesn\'t offer it, at a shell that is not PowerShell, or after a line taken (a pwsh the person started)', async () => {
    // ";H": no handler of Termpolis's (PSReadLine before 2.2, CLM, a binding of the person's own): the refusal as before.
    const rows: Array<[ShellKind, string, string]> = [
      ['pwsh', HOOKED_MARK, 'after-cursor-pwsh'], ['powershell', HOOKED_MARK, 'after-cursor-pwsh'],
      ['zsh', OFFERED, 'after-cursor-zsh'], ['fish', OFFERED, 'after-cursor-fish'], ['bash', OFFERED, 'after-cursor'],
    ]
    for (const [shell, mark, code] of rows) {
      const p = pwsh(told, { shell }, REPORT + 'PS> ' + mark)
      const gate = gateOf(p.io)
      expect(await typeAll(gate, 'cl'), `${shell} ${JSON.stringify(mark)}`).toEqual([true, false])
      expect(gate.lastRefusal, shell).toBe(code)
      expect(p.keys, shell).toEqual(['c'])
    }
    // An accepted mark after the offering prompt: the line went to a program (a nested pwsh draws a prompt with no mark of ours).
    const q = pwsh(told, {}, REPORT + 'PS> ' + OFFERED + 'pwsh' + ACCEPT_MARK + '\r\nPS> ')
    const qgate = gateOf(q.io)
    expect(await qgate.write('shell', 'c')).toBe(false)
    expect(qgate.lastRefusal).toBe('accepted-after-prompt')
    expect(q.keys).toEqual([])
  })

  it('the answer never shows: not on the screen, in xterm\'s rows or scrollback, nor in any text the prompt marks are stripped from (condition 2)', async () => {
    const g = createPromptMarkFilter(NONCE_HEX)
    const out = g.push(`PS> ${E}]7378;${NONCE_HEX};HB;PS> \x07echo tpchord${E}]7378;${NONCE_HEX};B;12;12\x07z\r\n`) + g.flush()
    expect(out).toContain(BUF_MARK_HEAD + ';B;12;12\x07')
    expect(lastPromptMark(out)).toMatchObject({ hooked: true, buffer: true, tail: 'PS> ' })
    const shown = 'PS> echo tpchordz'
    // Main's own screen (switchGate's screenAt, mcpServer's, the phone's flattened rows are drawn the same way).
    expect(screenOf(out, { cols: 80, rows: 5 }).lines()[0]).toBe(shown)
    // The app's emulator: the row goes up into the scrollback as it was drawn.
    const term = new HeadlessTerminal({ cols: 80, rows: 3, allowProposedApi: true, scrollback: 100 })
    await new Promise<void>((resolve) => term.write(out + 'a\r\nb\r\nc\r\nd\r\n', resolve))
    const buf = term.buffer.active
    const rows: string[] = []
    for (let i = 0; i < buf.length; i++) rows.push((buf.getLine(i)?.translateToString(true) ?? '').trimEnd())
    const scrolled = buf.viewportY
    term.dispose()
    expect(scrolled).toBeGreaterThan(0)
    expect(rows[0]).toBe(shown)
    expect(rows.join('\n')).not.toMatch(/7378|;B;|b{8}/)
    const strips: Array<[string, (s: string) => string]> = [['plain', plain], ['exportTerminal stripAnsi', stripAnsi], ['signInText', signInText]]
    for (const [name, strip] of strips) {
      const text = strip(out)
      expect(text, name).toContain('echo tpchordz')
      expect(text, name).not.toMatch(/7378|;B;|\x1b|b{8}/)
    }
  })

  it('a remount reads main\'s buffer and adds nothing to it: an answer from before the last key stays stale at its absolute offset (condition 2)', () => {
    const buffers: OutputBuffers = new Map()
    const CAP = 600
    const add = (d: string): number => {
      appendOutput(buffers, 't', d, CAP)
      return buffers.get('t')!.total
    }
    // Enough output first that the window has moved on: its offsets are the stream's, not the window's.
    add('x\r\n'.repeat(400))
    add(REPORT + 'PS> ' + OFFERED)
    add('c' + `${DIM}laude${OFF}${E}[5D`)
    // An answer that agrees with the draft to come, printed before 'l' went out: it says nothing of the line now.
    add(told('cl'))
    const lAt = add('')
    add('l' + `${DIM}aude${OFF}${E}[4D`)
    const total = add('')
    expect(total).toBeGreaterThan(CAP)
    // A remount (TerminalPane): it reads the window and its preamble, and replays them into the renderer's emulator; main's buffer is unchanged.
    readOutputFrom(buffers, 't', 0)
    replayPreamble(buffers, 't', 0)
    expect(readOutput(buffers, 't').length).toBeLessThanOrEqual(CAP)
    expect(add('')).toBe(total)
    const io = {
      output: () => ({ raw: readOutput(buffers, 't'), end: buffers.get('t')!.total }),
      size: () => ({ cols: 120, rows: 30 }),
      shell: () => 'pwsh' as const,
    } as unknown as SwitchIO
    expect(promptRule(io, 't', 0, 'cl', lAt)).toBe('after-cursor-pwsh')
    // Counted from where the key went out, as the window held it, it would be taken: the stale answer is the draft's end.
    expect(promptRule(io, 't', 0, 'cl', 0)).toBeNull()
    add(told('cl'))
    expect(promptRule(io, 't', 0, 'cl', lAt)).toBeNull()
  })

  it('an answer counts only for the chord it follows: an earlier one, or one a new prompt came after, is none (condition 2)', async () => {
    // The first chord answered, the second not: the first answer, still after the prompt mark, says nothing of the second.
    let n = 0
    const p = pwsh((line) => (n++ === 0 ? told(line) : ''))
    const gate = gateOf(p.io)
    expect(await typeAll(gate, 'cla')).toEqual([true, true, false])
    expect(gate.lastRefusal).toBe('no-buffer-report')
    expect(p.keys).toEqual(['c', BUFFER_CHORD_KEYS, 'l', BUFFER_CHORD_KEYS])
    // An answer with a prompt drawn after it: the line it describes is gone, so it is waited past.
    const q = pwsh((line) => told(line) + '\r\nPS> ' + OFFERED)
    const qgate = gateOf(q.io)
    expect(await typeAll(qgate, 'cl')).toEqual([true, false])
    expect(qgate.lastRefusal).toBe('no-buffer-report')
    expect(q.keys).toEqual(['c', BUFFER_CHORD_KEYS])
  })

  it('the chord goes only while the prompt still offers it and the prediction is still there, read again after output during the ask', async () => {
    // A prompt drawn while the OS was asked whose mark no longer offers it (";H"), its line empty with a prediction after the cursor: the
    // new prompt empties the gate's draft, so all that differs is the prediction, the refusal as before ('after-cursor-pwsh'), no chord.
    let redrawn = false
    let p!: Probe
    p = pwsh(told, {
      onAsk: (raw) => {
        if (p.keys.length !== 1 || redrawn) return raw
        redrawn = true
        return raw + '\r\nPS> ' + HOOKED_MARK + `${DIM}${HISTORY}${OFF}${E}[${HISTORY.length}D`
      },
    })
    const gate = gateOf(p.io)
    expect(await typeAll(gate, 'cl')).toEqual([true, false])
    expect(redrawn).toBe(true)
    expect(gate.lastRefusal).toBe('after-cursor-pwsh')
    expect(p.keys).toEqual(['c'])
    // The prediction erased while the OS was asked: nothing after the cursor, so no chord; the key goes.
    let erased = false
    let q!: Probe
    q = pwsh(told, {
      onAsk: (raw) => {
        if (q.keys.length !== 1 || erased) return raw
        erased = true
        return raw + `${E}[K`
      },
    })
    const qgate = gateOf(q.io)
    expect(await typeAll(qgate, 'cl')).toEqual([true, true])
    expect(erased).toBe(true)
    expect(q.keys).toEqual(['c', 'l'])
  })

  it('pin: a fresh prompt mark drawn after the gate\'s key while the OS was asked, the key on its line again: the draft is emptied, so the line is not the gate\'s, \'screen-mismatch\', no chord', async () => {
    let redrawn = false
    let p!: Probe
    p = pwsh(told, {
      onAsk: (raw) => {
        if (p.keys.length !== 1 || redrawn) return raw
        redrawn = true
        const rest = HISTORY.slice(1)
        return raw + '\r\nPS> ' + HOOKED_MARK + 'c' + `${DIM}${rest}${OFF}${E}[${rest.length}D`
      },
    })
    const gate = gateOf(p.io)
    expect(await typeAll(gate, 'cl')).toEqual([true, false])
    expect(redrawn).toBe(true)
    expect(gate.lastRefusal).toBe('screen-mismatch')
    expect(p.keys).toEqual(['c'])
    expect(gate.typed).toBe('')
    expect(gate.wrote).toBe(1)
  })

  it('a prediction the prompt offers to report on is asked about at once, not waited out for the prompt report\'s ceiling first', async () => {
    let sentAt = -1
    let p!: Probe
    p = pwsh((line) => {
      sentAt = p.wiring.now()
      return told(line)
    })
    const gate = gateOf(p.io)
    expect(await gate.write('shell', 'c')).toBe(true)
    const before = p.wiring.now()
    expect(await gate.write('shell', 'l')).toBe(true)
    expect(sentAt).toBeGreaterThanOrEqual(before)
    // The quiet spell (QUIET_MS) and no more: no wait for a mark that would never come.
    expect(sentAt - before).toBeLessThan(MARK_WAIT_MS)
  })

  it('typeAtPrompt: a probe whose chord went unanswered gets no take-back, not even asked of the gate (TAKE_BACK_FUTILE)', async () => {
    const p = probe(REPORT + 'PS> ' + OFFERED, {
      alone: () => true,
      shell: 'pwsh',
      onWrite: (key, raw) => {
        if (key === LINE_CLEAR.posix || key === BUFFER_CHORD_KEYS) return raw
        const rest = HISTORY.startsWith(key) ? HISTORY.slice(key.length) : ''
        return raw + key + (rest ? `${DIM}${rest}${OFF}${E}[${rest.length}D` : '')
      },
    })
    const gate = gateOf(p.io)
    const asked: string[] = []
    const counted: SwitchGate = {
      write: (kind, data, opts) => { asked.push(data); return gate.write(kind, data, opts) },
      proveLaunch: (until) => gate.proveLaunch(until),
      get wrote() { return gate.wrote }, get lastAt() { return gate.lastAt }, get lastRefusal() { return gate.lastRefusal },
      get typed() { return gate.typed }, get left() { return gate.left },
    }
    const r = await typeAtPrompt(p.io, 'probe', 'posix', HISTORY, 0, Infinity, false, counted, {})
    expect(r).toEqual({ outcome: 'unauthorized', refusal: 'no-buffer-report', left: HISTORY.slice(0, ECHO_PROBE_CHARS) })
    // The probe went, then the chord for its take-back (Backspaces, never a line clear: 1.63.4), unanswered; a second take-back would
    // only send it again.
    expect(p.keys).toEqual([HISTORY.slice(0, ECHO_PROBE_CHARS), BUFFER_CHORD_KEYS])
    expect(asked).toEqual([HISTORY.slice(0, ECHO_PROBE_CHARS), '\x7f'.repeat(ECHO_PROBE_CHARS)])
  })

  it('typeAtPrompt: the rest of the line refused for no answer to its chord gets no take-back either: \'no-buffer-report\' is futile for any key (TAKE_BACK_FUTILE)', async () => {
    // The Enter, a fresh prompt that offers the chord, the first part typed at it with a prediction after it; the rest of the line
    // then needs the chord, which PowerShell never answers. The key refused is no take-back, so only TAKE_BACK_FUTILE keeps a
    // take-back from being asked of the gate: it would meet the same unanswered chord (HOLD-C R8 mutant k18).
    let line = ''
    const p = probe(REPORT + 'PS> ' + OFFERED, {
      alone: () => true,
      shell: 'pwsh',
      onWrite: (key, raw) => {
        if (key === BUFFER_CHORD_KEYS) return raw
        if (key === '\r') {
          line = ''
          return raw + '\r\n' + REPORT + 'PS> ' + OFFERED
        }
        line += key
        const rest = HISTORY.startsWith(line) ? HISTORY.slice(line.length) : ''
        return raw + key + (rest ? `${DIM}${rest}${OFF}${E}[${rest.length}D` : '')
      },
    })
    const gate = gateOf(p.io)
    const asked: string[] = []
    const counted: SwitchGate = {
      write: (kind, data, opts) => { asked.push(data); return gate.write(kind, data, opts) },
      proveLaunch: (until) => gate.proveLaunch(until),
      get wrote() { return gate.wrote }, get lastAt() { return gate.lastAt }, get lastRefusal() { return gate.lastRefusal },
      get typed() { return gate.typed }, get left() { return gate.left },
    }
    const first = HISTORY.slice(0, ECHO_PROBE_CHARS)
    const r = await typeAtPrompt(p.io, 'probe', 'posix', HISTORY, 0, Infinity, true, counted, {})
    expect(r).toMatchObject({ outcome: 'unauthorized', refusal: 'no-buffer-report' })
    expect(p.keys).toEqual(['\r', first, BUFFER_CHORD_KEYS])
    expect(asked).toEqual(['\r', first, HISTORY.slice(ECHO_PROBE_CHARS)])
  })
})

// HOLD-C R8 backfill (switchGate.ts atContinuation :283, typedNow :327): what the gate goes on where the buffer holds no prompt mark,
// or is gone.
describe('HOLD-C R8: the gate where the buffer holds no mark, or none at all', () => {
  it('an agent key at a line not entered, no prompt mark in the buffer: main\'s word on the continuation prompt names the refusal (atContinuation :283)', async () => {
    for (const continuation of [true, false]) {
      const p = probe(LIVE, { holder: async () => agentInForeground('claude'), marks: { marks: 1, entered: false, hooked: true, continuation } })
      const gate = gateOf(p.io)
      expect(await gate.write('agent', ESC), String(continuation)).toBe(false)
      expect(gate.lastRefusal, String(continuation)).toBe(continuation ? 'continuation' : 'not-entered')
      expect(p.keys, String(continuation)).toEqual([])
    }
  })

  it('an agent key at a line not entered, the buffer gone (a terminal closed): main\'s word on the continuation prompt names the refusal (atContinuation :282)', async () => {
    for (const continuation of [true, false]) {
      const p = probe(LIVE, { holder: async () => agentInForeground('claude'), marks: { marks: 1, entered: false, hooked: true, continuation } })
      p.io.output = () => null
      const gate = gateOf(p.io)
      expect(await gate.write('agent', ESC), String(continuation)).toBe(false)
      expect(gate.lastRefusal, String(continuation)).toBe(continuation ? 'continuation' : 'not-entered')
      expect(p.keys, String(continuation)).toEqual([])
    }
  })

  it('the gate\'s draft with the buffer gone (a terminal closed): what its keys left, never an empty line (typedNow :327)', async () => {
    const p = probe(prompted('$ '), { alone: () => true, onWrite: (key, raw) => raw + key })
    const gate = gateOf(p.io)
    expect(await gate.write('shell', 'a')).toBe(true)
    p.io.output = () => null
    expect(gate.typed).toBe('a')
    expect(gate.left).toBe('a')
  })

  // HOLD-C R8 (switchGate.ts left :560, typedNow): what the gate's shell key left is no longer the gate's once the shell's verified
  // prompt is drawn after it (the line taken or cleared): the gate has left nothing, at the prompt or in an agent's box, which
  // accountSwitch.ts inTheBox :868 counts on (no clear, nothing named left on the card). Before that prompt, the key is what it left.
  it('the shell\'s verified prompt after the gate\'s key: the gate has left nothing (left :560)', async () => {
    let reprompt = false
    const p = probe(prompted('$ '), {
      alone: () => true,
      onWrite: (key, raw) => raw + key,
      onSleep: (raw) => {
        if (!reprompt) return raw
        reprompt = false
        return raw + '\r\n' + prompted('$ ')
      },
    })
    const gate = gateOf(p.io)
    expect(await gate.write('shell', 'a')).toBe(true)
    expect(gate.typed).toBe('a')
    expect(gate.left).toBe('a')
    reprompt = true
    await p.wiring.sleep(1)
    expect(gate.typed).toBe('')
    expect(gate.left).toBe('')
  })
})
