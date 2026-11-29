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
import { ECHO_PROBE_CHARS, _resetSwitchLocksForTest, exitVetoed, livenessNow, look, runAccountSwitch, typeAtPrompt, typeIntoBox } from '../../src/main/accountSwitch'
import type { AgentStartRecord, OsMemo, SwitchContext, SwitchIO } from '../../src/main/accountSwitch'
import { runAgyStep } from '../../src/main/agySwitch'
import { noteEnteredLine } from '../../src/main/limitLook'
import type { LiveStart } from '../../src/main/limitLook'
import { promptLatest } from '../../src/main/mcpServer'
import { PROMPT_MARK, PROMPT_NONCE_CHARS, createPromptMarkFilter } from '../../src/main/shellIntegration'
import { FRESH_TRIES, MARK_WAIT_MS, afterMark, markFloor, markLatest, switchGate } from '../../src/main/switchGate'
import { CLEAR_BOX_KEYS, EXIT_COMMAND, LINE_CLEAR } from '../../src/shared/accountSwitch'
import type { SwitchOutcome } from '../../src/shared/accountSwitch'
import type { SwitchGate } from '../../src/main/switchGate'
import { FakeTerminal } from './_switchTerminal'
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
const NEW_ID = '00000000-0000-4000-8000-000000000000'
const TARGET: AgentAccount = { id: 'g2', agent: 'claude', label: 'work', profile: null, autoOffer: true, order: 1, connect: false, origin: 'label', links: [] }

interface Probe {
  io: SwitchIO
  keys: string[]
  raw: () => string
}

/** A terminal whose output is `initial`; `onWrite` answers a key with output, `alone` is the OS's word (absent: it has none). */
function probe(initial: string, opts: { onWrite?: (key: string, raw: string) => string; alone?: (fresh?: boolean) => boolean | null; cols?: number; rows?: number } = {}): Probe {
  let raw = initial
  let now = 0
  const keys: string[] = []
  const io: SwitchIO = {
    output: () => ({ raw, end: raw.length }),
    outputFrom: (_id, at) => raw.slice(at),
    end: () => raw.length,
    size: () => ({ cols: opts.cols ?? 120, rows: opts.rows ?? 30 }),
    write: (_id, key) => {
      keys.push(key)
      if (opts.onWrite) raw = opts.onWrite(key, raw)
    },
    sleep: async (ms) => { now += ms },
    now: () => now,
    ...(opts.alone ? { shellAlone: async (_id: string, fresh?: boolean) => opts.alone!(fresh) } : {}),
  }
  return { io, keys, raw: () => raw }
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
    const p = probe(before + 'claude\r\n' + LIMIT_MENU.join('\r\n') + '\r\n' + MARKED + '  user@host:~$ ')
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
  it('F1: a two-line prompt after this shell\'s mark is the latest thing, and the switch types at it', async () => {
    const before = MARKED + '$ '
    const p = probe(before + 'claude\r\n' + FRAME + '\r\n' + MARKED + 'user@host ~/repo\r\n❯ ')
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
    const p = probe(before + 'claude\r\n' + LIMIT_MENU.join('\r\n') + '\r\n' + MARKED + '╭─ user@host ~/repo\r\n╰─❯ ')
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

  it('an agent key: only on the OS\'s fresh "running", never on a prompt reported or marked since the step began', async () => {
    const p = probe(LIVE, { alone: () => false })
    const gate = switchGate(p.io, 'probe', { start: { at: 0, commands: ['claude'] }, os: { known: false } })
    expect(await gate.write('agent', ESC)).toBe(true)
    expect(gate.wrote).toBe(1)
    // A prompt report since the step began vetoes it.
    const r = probe(LIVE, { alone: () => false })
    const g2 = switchGate(r.io, 'probe', { os: { known: false } })
    r.io.write = (() => { const w = r.io.write; return (id: string, k: string) => w(id, k) })()
    const reported = probe(LIVE + '\r\n' + REPORT + '$ ', { alone: () => false })
    const g3 = switchGate(reported.io, 'probe', { os: { known: false } })
    expect(await g3.write('agent', ESC, { since: LIVE.length })).toBe(false)
    expect(reported.keys).toEqual([])
    // A verified mark latest vetoes it too, and one anywhere since the step began.
    const marked = probe(LIVE + '\r\n' + MARKED + '$ ', { alone: () => false })
    expect(await switchGate(marked.io, 'probe', { os: { known: false } }).write('agent', ESC)).toBe(false)
    const markedEarlier = probe(LIVE + '\r\n' + PROMPT_MARK + FRAME + '\r\n' + FOOTER, { alone: () => false })
    expect(await switchGate(markedEarlier.io, 'probe', { os: { known: false } }).write('agent', ESC, { since: LIVE.length })).toBe(false)
    // "Only the shell", or no answer: no agent key.
    for (const alone of [true, null]) {
      const q = probe(LIVE, { alone: () => alone })
      expect(await switchGate(q.io, 'probe', { os: { known: false } }).write('agent', ESC)).toBe(false)
      expect(q.keys).toEqual([])
    }
    expect(await switchGate(at(LIVE), 'probe', { os: { known: false } }).write('agent', ESC)).toBe(false)
    expect(g2.wrote).toBe(0)
  })

  it('an answer given while output arrived is no answer: asked again, up to FRESH_TRIES times (H4-2)', async () => {
    let asks = 0
    let raw = LIVE
    const io: SwitchIO = { ...probe('').io, output: () => ({ raw, end: raw.length }), outputFrom: (_id, from) => raw.slice(from), end: () => raw.length, write: () => {} }
    io.shellAlone = async () => { asks++; raw += '.'; return false }
    expect(await switchGate(io, 'probe', { os: { known: false } }).write('agent', ESC)).toBe(false)
    expect(asks).toBe(FRESH_TRIES)
    // Quiet on the third ask: that answer counts.
    asks = 0
    io.shellAlone = async () => { asks++; if (asks < 3) raw += '.'; return false }
    expect(await switchGate(io, 'probe', { os: { known: false } }).write('agent', ESC)).toBe(true)
    // A null (a hiccup) is asked again too; a rejected ask is a null.
    asks = 0
    io.shellAlone = async () => { asks++; return asks < 2 ? null : false }
    expect(await switchGate(io, 'probe', { os: { known: false } }).write('agent', ESC)).toBe(true)
    expect(asks).toBe(2)
    io.shellAlone = async () => { throw new Error('helper gone') }
    expect(await switchGate(io, 'probe', { os: { known: false } }).write('agent', ESC)).toBe(false)
  })

  it('every ask is a fresh one: the gate never takes the Windows helper\'s cached answer (H4-2)', async () => {
    const fresh: Array<boolean | undefined> = []
    const p = probe(LIVE, { alone: (f) => { fresh.push(f); return false } })
    await switchGate(p.io, 'probe', { os: { known: false } }).write('agent', ESC)
    expect(fresh).toEqual([true])
  })

  it('a shell key: this shell\'s mark latest since the start, or the OS\'s fresh "only the shell" once the agent was seen', async () => {
    const before = MARKED + '$ '
    const raw = before + LIVE + '\r\nGoodbye!\r\n' + MARKED + 'user@host:~$ '
    // The mark, with a start recorded: no OS needed.
    expect(await switchGate(at(raw), 'probe', { start: { at: before.length, commands: ['claude'] }, os: { known: false } }).write('shell', LINE_CLEAR.posix)).toBe(true)
    // With no start: the mark (maybe the one the agent started at) needs the OS's "only the shell" as well.
    expect(await switchGate(at(raw), 'probe', { os: { known: false } }).write('shell', LINE_CLEAR.posix)).toBe(false)
    expect(await switchGate(probe(raw, { alone: () => true }).io, 'probe', { os: { known: false } }).write('shell', LINE_CLEAR.posix)).toBe(true)
    // No mark: the OS's "only the shell", once the agent was seen running (F4).
    const bare = LIVE + '\r\nGoodbye!\r\n' + REPORT + 'user@host:~$ '
    expect(await switchGate(probe(bare, { alone: () => true }).io, 'probe', { start: { at: 0, commands: ['claude'] }, os: { known: false } }).write('shell', '\r')).toBe(false)
    expect(await switchGate(probe(bare, { alone: () => true }).io, 'probe', { start: { at: 0, commands: ['claude'], seenUpAt: 0 }, os: { known: false } }).write('shell', '\r')).toBe(true)
    expect(await switchGate(probe(bare, { alone: () => true }).io, 'probe', { start: { at: 0, commands: ['claude'] }, os: { known: true } }).write('shell', '\r')).toBe(true)
    // The OS seeing a program, or no answer: no shell key without the mark.
    for (const alone of [false, null]) expect(await switchGate(probe(bare, { alone: () => alone }).io, 'probe', { start: { at: 0, commands: ['claude'], seenUpAt: 0 }, os: { known: false } }).write('shell', '\r')).toBe(false)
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
    expect(markLatest(unsized, 'probe', 0, [{ at: 1e9, n: 100 }])).toBe(true)
    expect(markLatest(unsized, 'probe', 0)).toBe(true)
  })

  it('what the gate typed at the prompt keeps the mark latest, in the rows it takes', async () => {
    const before = MARKED + '$ '
    const p = probe(before + 'claude\r\nGoodbye!\r\n' + MARKED + '$ ', { onWrite: (key, raw) => raw + key.replace(/[\x00-\x1f]/g, ''), cols: 20, rows: 30 })
    const gate = switchGate(p.io, 'probe', { start: { at: before.length, commands: ['claude'] }, os: { known: false } })
    const line = 'claude --model opus --session-id ' + NEW_ID
    expect(await gate.write('shell', line)).toBe(true)
    // Its echo wraps over rows the prompt alone would not take: still the prompt, with what was typed at it.
    expect(await gate.write('shell', '\r')).toBe(true)
    // Output not typed by the gate, as many rows again, is not.
    const q = probe(before + 'claude\r\nGoodbye!\r\n' + MARKED + '$ ' + line, { cols: 20, rows: 30 })
    expect(await switchGate(q.io, 'probe', { start: { at: before.length, commands: ['claude'] }, os: { known: false } }).write('shell', '\r')).toBe(false)
  })

  it('where this shell marks its prompts, a shell key waits a moment for its next mark (report and mark in two reads)', async () => {
    const before = MARKED + '$ '
    let raw = before + 'claude\r\n' + FRAME + '\r\n' + REPORT
    let slept = 0
    const base = probe('').io
    const io: SwitchIO = { ...base, output: () => ({ raw, end: raw.length }), outputFrom: (_id, f) => raw.slice(f), end: () => raw.length, write: () => {}, sleep: async (ms) => { slept += ms; if (slept >= 200) raw += PROMPT_MARK + '$ ' } }
    expect(await switchGate(io, 'probe', { start: { at: before.length, commands: ['claude'] }, os: { known: false } }).write('shell', '\r')).toBe(true)
    expect(slept).toBe(200)
    // It never comes: the wait ends at MARK_WAIT_MS, refused.
    raw = before + 'claude\r\n' + FRAME + '\r\n' + REPORT
    slept = -Infinity
    const io2: SwitchIO = { ...io, sleep: async (ms) => { slept = Math.max(slept, 0) + ms } }
    expect(await switchGate(io2, 'probe', { start: { at: before.length, commands: ['claude'] }, os: { known: false } }).write('shell', '\r')).toBe(false)
    expect(slept).toBe(MARK_WAIT_MS)
    // A shell that never marked a prompt is not waited for.
    let waited = 0
    const plain = { ...probe('claude\r\n' + FRAME).io, sleep: async (ms: number) => { waited += ms } }
    expect(await switchGate(plain, 'probe', { start: { at: 0, commands: ['claude'] }, os: { known: false } }).write('shell', '\r')).toBe(false)
    expect(waited).toBe(0)
  })

  it('the launch Enter records the launch, and only once it is written (H4-6); marks count from it after', async () => {
    const before = MARKED + '$ '
    const records: object[] = []
    const p = probe(before + 'claude\r\nGoodbye!\r\n' + MARKED + '$ ', { onWrite: (key, raw) => (key === '\r' ? raw + '\r\n' + FRAME + '\r\n' + FOOTER : raw + key), alone: () => true })
    const gate = switchGate<object>(p.io, 'probe', { start: { at: before.length, commands: ['claude'] }, os: { known: false }, record: (r) => records.push(r) })
    expect(await gate.write('shell', 'claude', { launch: { line: 'claude' } })).toBe(true)
    expect(records).toEqual([{ line: 'claude' }])
    const launchAt = gate.lastAt
    expect(launchAt).toBe(p.raw().length - 'claude'.length)
    // After the launch, the mark before it no longer counts, and the OS's "only the shell" counts only once the new agent was seen.
    expect(await gate.write('shell', '\r')).toBe(false)
    gate.sawLaunched!()
    expect(await gate.write('shell', '\r')).toBe(true)
    // A refused launch records nothing.
    const refused: object[] = []
    const q = probe(LIVE)
    expect(await switchGate<object>(q.io, 'probe', { os: { known: false }, record: (r) => refused.push(r) }).write('shell', 'claude', { launch: { line: 'claude' } })).toBe(false)
    expect(refused).toEqual([])
  })

  it('after a launch, the OS saying a program runs is the new agent seen', async () => {
    const answers: boolean[] = [false, true]
    const p = probe(MARKED + '$ ', { onWrite: (key, raw) => raw + key, alone: () => answers.shift() ?? true })
    const os: OsMemo = { known: false }
    const gate = switchGate<object>(p.io, 'probe', { start: { at: 0, commands: ['claude'], prompted: true }, os, record: () => {} })
    expect(await gate.write('shell', 'x', { launch: {} })).toBe(true)
    // The launch went out on the mark alone (no ask). The new agent's "running" answer (an agent key's ask, which it authorizes), then
    // its "only the shell": a shell key again, the new agent having been seen.
    expect(await gate.write('agent', ESC)).toBe(true)
    expect(os.runs).toBe(1)
    expect(await gate.write('shell', '\r')).toBe(true)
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

  // The OS answers "the agent runs" until the ask the gate makes right before the first key, then can't tell: that key is refused.
  async function refusedAtFirstKey(go: (io: SwitchIO) => Promise<unknown>, script: TermScript): Promise<{ outcome: unknown; t: FakeTerminal }> {
    const probeT = new FakeTerminal(script)
    const pb = probeT.io()
    let asks = 0
    let atWrite = -1
    await go({ ...pb, shellAlone: async () => { asks++; return false }, write: (id, d) => { if (atWrite < 0) atWrite = asks; pb.write(id, d) } })
    expect(atWrite).toBeGreaterThan(0)
    const t = new FakeTerminal(script)
    const base = t.io()
    let n = 0
    const outcome = await go({ ...base, shellAlone: async () => (n++ < atWrite - 1 ? false : null) })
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
    const t = new FakeTerminal({ agent: 'codex', family: 'powershell', start: 'idle', exit: 'hint', marks: false, relaunch: ['not-found', 'box'] })
    const base = t.io()
    // The OS answers until the first relaunch, then can no longer tell for the gate's fresh asks.
    const io: SwitchIO = { ...base, shellAlone: async (id, fresh) => (fresh === true && t.relaunches >= 1 ? null : base.shellAlone!(id, fresh)) }
    const outcome = await runAccountSwitch({ terminalId: 't1', targetId: TARGET.id, shellType: 'powershell' }, {
      io, agent: 'codex', start: { at: t.launchedAt, commands: [t.launchLine()], seenUpAt: 0 }, target: { ...TARGET, agent: 'codex' }, newSessionId: () => NEW_ID, record: () => {},
    })
    expect(outcome).toEqual(expect.objectContaining({ kind: 'exit-unconfirmed', relaunched: true }))
    expect(t.relaunches).toBe(1)
  })

  it('agy: its /exit refused before any key is unknown-exit; Resume refused after its first key is not-resumed', async () => {
    const t = new FakeTerminal({ agent: 'agy', family: 'posix', start: 'idle', exit: 'hint' })
    const base = t.io()
    // The OS's cached read sees agy running; its fresh one can't tell.
    const io: SwitchIO = { ...base, shellAlone: async (id, fresh) => (fresh === true ? null : base.shellAlone!(id, fresh)) }
    const start = { at: t.launchedAt, commands: [t.launchLine()], seenUpAt: 0 }
    expect(await runAgyStep({ terminalId: 't1', targetId: 'g2', shellType: 'gitbash', step: 'exit' }, { io, start, env: {}, record: () => {} })).toEqual({ kind: 'unknown-exit' })
    expect(t.writes).toEqual([])
    // agy gone, the shell not marking its prompts: the OS's fresh "only the shell" lets the probe out, then can't tell.
    const g = new FakeTerminal({ agent: 'agy', family: 'posix', start: 'gone-quiet', exit: 'hint', marks: false })
    const gb = g.io()
    let fresh = 0
    const gio: SwitchIO = { ...gb, shellAlone: async (id, f) => (f === true ? (fresh++ === 0 ? true : null) : gb.shellAlone!(id, f)) }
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
    // Nor by another name: no `write` taken off the IO, nor the IO's method read by key.
    expect(src).not.toMatch(/\{\s*[^}]*\bwrite\b[^}]*\}\s*=\s*io\b/)
    expect(src).not.toMatch(/\[\s*['"`]write['"`]\s*\]/)
  })

  it('switchGate.ts holds the one write of the switch, after its authorization', () => {
    const src = code('switchGate.ts')
    expect([...src.matchAll(/\bio\.write\(/g)]).toHaveLength(1)
    expect(src.indexOf('io.write(')).toBeGreaterThan(src.indexOf('if (!(await authorized('))
  })

  // The sign-in session types into its own hidden PTY, which no user types in and no shell runs in: the agent it started is all that
  // can take a key (signInSession.ts ownPtyGate). Its own PTY writes (`s.pty.write`, the hidden screen's `s.screen.write`) are that
  // session's; its one write through a switch IO is the own-PTY gate's.
  it('signInSession.ts writes a switch IO only in its own-PTY gate', () => {
    const src = code('signInSession.ts')
    const calls = [...src.matchAll(/\bio\.write\(/g)]
    expect(calls).toHaveLength(1)
    const gateAt = src.indexOf('function ownPtyGate(')
    expect(gateAt).toBeGreaterThan(-1)
    expect(calls[0].index).toBeGreaterThan(gateAt)
    expect(calls[0].index).toBeLessThan(src.indexOf('\n}', gateAt))
  })

  it('the launch record changes only through the gate (H4-6): no switch module calls its record itself', () => {
    for (const file of ['accountSwitch.ts', 'agySwitch.ts']) expect(code(file)).not.toMatch(/\brecord\s*\(/)
    expect([...code('switchGate.ts').matchAll(/\brecord\s*\(/g)]).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------------------------------------------------------------------
// Seeded property tests. A terminal whose truth is known (the agent runs, or only the shell), its output passed through main's mark
// filter with its own nonce, the agent printing anything (nested shells' OSC 7/133/633, forged marks, its frame, menus), the OS answering
// fresh, stale (to a cached read), null, flaky or not at all, and output arriving during an ask. The invariant: every key written is
// written while the truth matches its kind, and every agent key follows a fresh "running" asked after the last output and the last write.

type Truth = 'agent' | 'shell'
type OsKind = 'fresh' | 'stale' | 'null' | 'flaky' | 'none' | 'noisy'

interface World {
  io: SwitchIO
  truth: () => Truth
  violations: string[]
  keys: string[]
  start: AgentStartRecord
}

const NONCE = 'c'.repeat(PROMPT_NONCE_CHARS)
const GENUINE = `${E}]7378;${NONCE}\x07`

function world(seed: number): World {
  const rnd = mulberry32(seed * 7919 + 1)
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]
  const integrated = rnd() < 0.7
  const osKind: OsKind = pick(['fresh', 'fresh', 'stale', 'null', 'flaky', 'none', 'noisy'] as const)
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
  let snapshot: boolean = truth === 'shell'
  let asks = 0
  let lastFreshRunning = -1
  let lastWriteSeq = -1
  let writeCount = 0
  const keys: string[] = []
  const violations: string[] = []
  let prevKey = ''
  const io: SwitchIO = {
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
      writeCount++
      const isAgentKey = key === ESC || key === EXIT_COMMAND.claude || key === CLEAR_BOX_KEYS || (key === '\r' && prevKey === EXIT_COMMAND.claude)
      if (isAgentKey) {
        if (truth !== 'agent') violations.push(`agent key ${JSON.stringify(key)} to the shell`)
        else if (lastFreshRunning < 0 || lastFreshRunning < lastWriteSeq) violations.push(`agent key ${JSON.stringify(key)} without a fresh "running"`)
      } else if (truth !== 'shell') violations.push(`shell key ${JSON.stringify(key)} to the agent`)
      lastWriteSeq = seq + writeCount * 1e6
      lastFreshRunning = -1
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
    ...(osKind === 'none' ? {} : {
      shellAlone: async (_id: string, fresh?: boolean) => {
        asks++
        const before = seq
        if (osKind === 'noisy' && rnd() < 0.5) emit('.')
        let answer: boolean | null
        if (osKind === 'null') answer = null
        else if (osKind === 'flaky' && asks % 3 === 0) answer = null
        else if (osKind === 'stale' && fresh !== true) answer = snapshot
        else answer = truth === 'shell'
        if (fresh === true) snapshot = truth === 'shell'
        if (fresh === true && answer === false && seq === before) lastFreshRunning = seq + writeCount * 1e6
        return answer
      },
    }),
  }
  return { io, truth: () => truth, violations, keys, start }
}

describe('property: no byte reaches the pty without a fresh authorizer of its kind', () => {
  it('the gate itself, over 400 seeded worlds and random keys of both kinds', async () => {
    for (let seed = 0; seed < 400; seed++) {
      const w = world(seed)
      const rnd = mulberry32(seed)
      const gate = switchGate<object>(w.io, 't', { ...(rnd() < 0.8 ? { start: w.start } : {}), os: { known: false }, record: () => {} })
      for (let i = 0; i < 6; i++) {
        const kind = rnd() < 0.5 ? 'agent' : 'shell'
        const data = kind === 'agent' ? (rnd() < 0.5 ? ESC : CLEAR_BOX_KEYS) : (rnd() < 0.5 ? LINE_CLEAR.posix : 'x')
        await gate.write(kind, data)
        await w.io.sleep(50)
      }
      expect(w.violations, `seed ${seed}`).toEqual([])
    }
  })

  it('whole switches ("It has exited" or not), over 300 seeded worlds', async () => {
    for (let seed = 0; seed < 300; seed++) {
      _resetSwitchLocksForTest()
      const w = world(seed + 10_000)
      const rnd = mulberry32(seed + 1)
      await runAccountSwitch({ terminalId: 't', targetId: TARGET.id, shellType: 'gitbash', ...(rnd() < 0.3 ? { assumeExited: true } : {}) }, {
        io: w.io, agent: 'claude', ...(rnd() < 0.85 ? { start: w.start } : {}), target: TARGET, newSessionId: () => NEW_ID, record: () => {},
      })
      expect(w.violations, `seed ${seed}: ${JSON.stringify(w.keys)}`).toEqual([])
    }
  }, 240_000)
})
