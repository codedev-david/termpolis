// @vitest-environment node
//
// HOLD-C R7 (signoff-decisions.md '## HOLD-C R7 convergence ruling', H7-7): every probe of Codex's round 5 (holdc-codex-review.md
// '## Round 5', /tmp/hc5/tests/probe/hold-c-round5.test.ts and hold-c-round5-real.test.ts) and Opus's round 6 M1 and L1-L5
// (holdc-review.md '## Round 6'), rebuilt here by name, each as the gate now answers it. With them: the continuation marks (H7-2), the
// proof of who holds the input (H7-5), the quiet spell and the deadline (H7-1 (e)), and fixtures with systemd's OSC 3008 interleaved
// with OSC 133 and 633 around the shell's own marks.
import { describe, it, expect } from 'vitest'
import { ACCEPT_MARK, CONT_MARK, HOOKED_MARK, PROMPT_MARK, PROMPT_MARK_HEAD, PROMPT_NONCE_ENV, createPromptMarkFilter, integrationEnv } from '../../src/main/shellIntegration'
import { MARK_WAIT_MS, PROVE_MS, PROVE_POLL_MS, QUIET_MS, SETTLE_MAX_MS, holds, lineEntered, promptRule, switchGate } from '../../src/main/switchGate'
import type { GateLease, GateOptions, SwitchGate } from '../../src/main/switchGate'
import type { SwitchIO, SwitchWiring } from '../../src/main/accountSwitch'
import type { InputHolder } from '../../src/main/shellAlone'
import type { PromptState } from '../../src/main/shellIntegration'
import { AGENT_PID, arm, promptStateOf } from './_switchTerminal'

const E = '\x1b'
const REPORT = `${E}]7;file://host/tmp/project\x07`
const SHELL: InputHolder = { shell: true }
/** A hooked mark carrying the last line of its prompt (ConPTY: PowerShell, Git Bash, H7-1). */
const hooked = (tail: string): string => PROMPT_MARK_HEAD + ';H;' + tail + '\x07'

interface Probe {
  io: SwitchIO
  keys: string[]
  raw: () => string
  /** Appends output, as the terminal printing it. */
  print: (s: string) => void
  asks: () => number
  notes: number[][]
}

interface ProbeOpts {
  onWrite?: (key: string, raw: string) => string
  holder?: () => InputHolder | null
  onAsk?: (raw: string) => string
  onSleep?: (raw: string, now: number) => string
  cols?: number
  conpty?: boolean
  shell?: string
  marks?: PromptState | null
  proofs?: number[]
}

/** A terminal printing `initial`, as the switch's IO sees it (switchGate.test.ts probe, with what these probes need). */
function probe(initial: string, opts: ProbeOpts = {}): Probe {
  let raw = initial
  let now = 0
  let asks = 0
  const keys: string[] = []
  const notes: number[][] = []
  const wiring: SwitchWiring = {
    output: () => ({ raw, end: raw.length }),
    outputFrom: (_id, at) => raw.slice(Math.max(0, at)),
    end: () => raw.length,
    size: () => ({ cols: opts.cols ?? 120, rows: 30 }),
    write: (_id, key) => {
      keys.push(key)
      if (opts.onWrite) raw = opts.onWrite(key, raw)
    },
    sleep: async (ms) => {
      now += ms
      if (opts.onSleep) raw = opts.onSleep(raw, now)
    },
    now: () => now,
    inputHolder: async () => {
      asks++
      if (opts.onAsk) raw = opts.onAsk(raw)
      return opts.holder ? opts.holder() : SHELL
    },
    promptState: () => (opts.marks !== undefined ? opts.marks : promptStateOf(raw)),
    agentPids: () => opts.proofs ?? [AGENT_PID],
    noteAgentPids: (_id, pids) => { notes.push(pids) },
    ...(opts.conpty ? { conpty: true } : {}),
    ...(opts.shell ? { shell: () => opts.shell as never } : {}),
  }
  return { io: arm(wiring), keys, raw: () => raw, print: (s) => { raw += s }, asks: () => asks, notes }
}

const heldLease = (deadline = Infinity): GateLease => ({ held: () => true, deadline, wrote: 0 })
function gateOf(io: SwitchIO, opts: Partial<GateOptions<object>> = {}): SwitchGate {
  return switchGate(io, 'probe', { os: { known: false }, lease: heldLease(), atFoot: () => true, ...opts })
}
/** The terminal echoing what is typed, as a shell's line editor draws it. */
const echo = (key: string, raw: string): string => raw + key.replace(/[\x00-\x1f]/g, '')

describe('Codex R5 probes (hold-c-round5.test.ts), each refused by the one rule (H7-1)', () => {
  it(':35/:38 unowned prefix (Unix): text the person typed ahead of the gate\'s on the line: its Enter refused, screen-mismatch', async () => {
    const p = probe(REPORT + '$ ' + HOOKED_MARK)
    const gate = gateOf(p.io)
    expect(await gate.write('shell', 'claude')).toBe(true)
    p.print('echo USER; claude')
    expect(await gate.write('shell', '\r')).toBe(false)
    expect(p.keys).toEqual(['claude'])
    expect(gate.lastRefusal).toBe('screen-mismatch')
    expect(gate.left).toBe('claude')
  })

  it(':46 text right of the cursor (Unix): the line is not the gate\'s with the cursor at its end, screen-mismatch', async () => {
    const p = probe(REPORT + '$ ' + HOOKED_MARK)
    const gate = gateOf(p.io)
    expect(await gate.write('shell', 'claude')).toBe(true)
    p.print(`claude; echo USER${E}[11D`)
    expect(await gate.write('shell', '\r')).toBe(false)
    expect(p.keys).toEqual(['claude'])
    expect(gate.lastRefusal).toBe('screen-mismatch')
  })

  it(':52 a hard line feed after a full row, at bash\'s PS2: the continuation mark says the line is not entered (H7-2, Opus R6 L3)', () => {
    // bash now ends PS2 with its continuation mark: not entered, whatever the rows look like.
    const cont = probe(REPORT + '$ ' + PROMPT_MARK + '123456\r\n> ' + CONT_MARK, { cols: 8 })
    expect(lineEntered(cont.io, 'probe')).toBe(false)
    // With no continuation mark (no shell Termpolis starts prints PS2 without one), a line feed after a full row is a new line, never a
    // wrap (L3): the prompt's line is no longer one logical line, so it reads as entered, which only an agent key's veto ever asks.
    const plain = probe(REPORT + '$ ' + PROMPT_MARK + '123456\r\nPS2> ', { cols: 8 })
    expect(lineEntered(plain.io, 'probe')).toBe(true)
  })

  it(':58 the same screen: a shell key is refused, continuation with the mark and screen-mismatch without it', async () => {
    for (const [tail, why] of [['> ' + CONT_MARK, 'continuation'], ['PS2> ', 'screen-mismatch']] as const) {
      const p = probe(REPORT + '$ ' + PROMPT_MARK + '123456\r\n' + tail, { cols: 8 })
      const gate = gateOf(p.io)
      expect(await gate.write('shell', '\x05\x15')).toBe(false)
      expect(p.keys).toEqual([])
      expect(gate.lastRefusal).toBe(why)
    }
  })

  it(':66 PowerShell, type-ahead echoed after the gate\'s text (ConPTY): its Enter refused, screen-mismatch', async () => {
    const p = probe(REPORT + hooked('PS> ') + 'PS> ', { conpty: true })
    const gate = gateOf(p.io)
    expect(await gate.write('shell', 'claude')).toBe(true)
    p.print('claude; Write-Output USER')
    expect(await gate.write('shell', '\r')).toBe(false)
    expect(p.keys).toEqual(['claude'])
    expect(gate.lastRefusal).toBe('screen-mismatch')
  })

  it(':73 cmd\'s environment: no nonce in it, and none in PROMPT (H7-3, H7-4)', () => {
    const nonce = 'a'.repeat(32)
    const env = integrationEnv('cmd', {}, null, nonce)
    expect(env[PROMPT_NONCE_ENV]).toBeUndefined()
    expect(env.PROMPT).not.toContain(nonce)
    expect(env.PROMPT).not.toContain('7378')
  })

  it(':83 cmd, its prompt copied by a program (set /p): no key, cmd-unsupported; unknown as cmd, its marks are void anyway', async () => {
    const nonce = 'a'.repeat(32)
    const rendered = integrationEnv('cmd', {}, null, nonce).PROMPT.replace(/\$e/g, E).replace(/\$p/g, 'C:\\work').replace(/\$g/g, '>')
    const f = createPromptMarkFilter(null)
    const out = f.push(rendered + 'set /p value=\r\n' + rendered)
    for (const shell of ['cmd', undefined]) {
      const p = probe(out, { conpty: true, ...(shell ? { shell } : {}) })
      const gate = gateOf(p.io)
      expect(await gate.write('shell', '\x1b')).toBe(false)
      expect(p.keys).toEqual([])
      expect(gate.lastRefusal).toBe(shell ? 'cmd-unsupported' : 'mark-stale')
    }
  })

  it(':91 Windows, a program on the console that no proof names: no agent key, agent-unproven (H7-5)', async () => {
    const p = probe(REPORT + hooked('PS> ') + 'PS> ' + ACCEPT_MARK + '\r\nagent frame', { conpty: true, holder: () => ({ shell: false, pids: [10, 11], own: 1 }) })
    const gate = gateOf(p.io)
    expect(await gate.write('agent', '\x1b')).toBe(false)
    expect(p.keys).toEqual([])
    expect(gate.lastRefusal).toBe('agent-unproven')
  })

  it(':99 Unix, the shell\'s node child in the foreground that no proof names: no agent key, agent-unproven (H7-5)', async () => {
    const p = probe(REPORT + '$ ' + HOOKED_MARK + ACCEPT_MARK + '\r\nagent frame', { holder: () => ({ shell: false, child: true, comm: 'node', leader: 20, group: [20] }) })
    const gate = gateOf(p.io)
    expect(await gate.write('agent', '/exit')).toBe(false)
    expect(p.keys).toEqual([])
    expect(gate.lastRefusal).toBe('agent-unproven')
  })

  it(':109 cmd, a batch file\'s SET /P reading after a quiet spell: no key, cmd-unsupported (H7-3)', async () => {
    const rendered = integrationEnv('cmd', {}, null, 'b'.repeat(32)).PROMPT.replace(/\$e/g, E).replace(/\$p/g, 'C:\\work').replace(/\$g/g, '>')
    const p = probe(createPromptMarkFilter(null).push(rendered + 'batch.cmd\r\nC:\\work>'), { conpty: true, shell: 'cmd' })
    const gate = gateOf(p.io)
    expect(await gate.write('shell', '\r')).toBe(false)
    expect(p.keys).toEqual([])
    expect(gate.lastRefusal).toBe('cmd-unsupported')
  })

  it('(passed in R5, kept) PowerShell at Read-Host after an accepted line; PowerShell with no PSReadLine; a custom cmd prompt', async () => {
    for (const [raw, shell, why] of [
      [REPORT + hooked('PS> ') + 'PS> ' + ACCEPT_MARK + '\r\nRead-Host: ', undefined, 'accepted-after-prompt'],
      [REPORT + PROMPT_MARK + 'PS> ', undefined, 'no-hook'],
      ['CUSTOM> ' + PROMPT_MARK, 'cmd', 'cmd-unsupported'],
    ] as const) {
      const p = probe(raw, { conpty: true, ...(shell ? { shell } : {}) })
      const gate = gateOf(p.io)
      expect(await gate.write('shell', raw.includes('Read-Host') ? '\r' : '\x1b')).toBe(false)
      expect(p.keys).toEqual([])
      expect(gate.lastRefusal).toBe(why)
    }
  })

  it('hold-c-round5-real: text the person typed before the switch: the gate\'s first key is refused (strict whole line, Opus R6 L1)', async () => {
    // R5 expected ':' to go out and its Enter to be held; under R7 the line must be exactly what the gate typed, so nothing goes out.
    const p = probe(REPORT + '$ ' + HOOKED_MARK + 'echo USER-UNINTENDED; ')
    const gate = gateOf(p.io)
    expect(await gate.write('shell', ':')).toBe(false)
    expect(await gate.write('shell', '\r')).toBe(false)
    expect(p.keys).toEqual([])
    expect(gate.lastRefusal).toBe('screen-mismatch')
    expect(gate.left).toBe('')
  })
})

describe('Opus R6 M1 and L1-L5', () => {
  it('M1: Git Bash (ConPTY) at PS2: `for x in 1; do` entered, every shell key refused; `done` returns to a prompt where the rule holds', async () => {
    const PROMPT = '\r\n$ '
    const p = probe(REPORT + hooked('$ ') + PROMPT + 'for x in 1; do\r\n' + CONT_MARK + '> ', { conpty: true, onWrite: echo })
    const gate = gateOf(p.io)
    for (const key of ['claude', '\x05\x15', '\r']) expect(await gate.write('shell', key)).toBe(false)
    expect(p.keys).toEqual([])
    expect(gate.lastRefusal).toBe('continuation')
    // Refused at once, the OS never asked: nothing waits on a continuation.
    expect(p.asks()).toBe(0)
    // The person types `done`: bash takes the whole loop, runs it, and prints its prompt again.
    p.print('done\r\n' + ACCEPT_MARK + REPORT + hooked('$ ') + PROMPT)
    expect(await gate.write('shell', 'claude')).toBe(true)
    expect(await gate.write('shell', '\r')).toBe(true)
    expect(p.keys).toEqual(['claude', '\r'])
  })

  it('L1: the line equals the draft exactly: a character more or less on either side is no match', () => {
    const rule = (line: string, draft: string): string | null => promptRule(probe(REPORT + '$ ' + PROMPT_MARK + line).io, 'probe', 0, draft)
    expect(rule('claude', 'claude')).toBeNull()
    for (const line of ['xclaude', 'claudex', 'claud', 'laude', ' claude', 'claude ']) expect(rule(line, 'claude'), line).toBe('screen-mismatch')
    expect(rule('', '')).toBeNull()
    expect(rule(' ', '')).toBe('screen-mismatch')
  })

  it('L2: the latest mark gone from the window: main\'s filter says whether a line was entered (hooked or ConPTY)', () => {
    const far = 'x'.repeat(50) + '\r\n'
    const st = (entered: boolean, hooked: boolean, continuation = false): PromptState => ({ marks: 3, entered, hooked, continuation })
    expect(lineEntered(probe(far, { marks: st(true, true) }).io, 'probe')).toBe(true)
    expect(lineEntered(probe(far, { marks: st(false, true) }).io, 'probe')).toBe(false)
    expect(lineEntered(probe(far, { marks: st(true, true, true) }).io, 'probe')).toBe(false)
    expect(lineEntered(probe(far, { marks: st(false, false), conpty: true }).io, 'probe')).toBe(false)
    expect(lineEntered(probe(far, { marks: st(true, false), conpty: true }).io, 'probe')).toBe(true)
    // An unhooked Unix shell (bash 3.2) that far past its mark: taken as entered.
    expect(lineEntered(probe(far, { marks: st(false, false) }).io, 'probe')).toBe(true)
    // No marks at all: nothing to say.
    expect(lineEntered(probe(far, { marks: { marks: 0, entered: false, hooked: false, continuation: false } }).io, 'probe')).toBeNull()
  })

  it('L3: rows join only through a real autowrap: a full row then CR LF is two lines; a full row then more text is one', () => {
    const rule = (raw: string, draft: string): string | null => promptRule(probe(raw, { cols: 8 }).io, 'probe', 0, draft)
    expect(rule(REPORT + '$ ' + PROMPT_MARK + '1234567890', '1234567890')).toBeNull()
    expect(rule(REPORT + '$ ' + PROMPT_MARK + '123456\r\n7890', '1234567890')).toBe('screen-mismatch')
    expect(rule(REPORT + '$ ' + PROMPT_MARK + '123456\r\n7890', '123456')).toBe('screen-mismatch')
  })

  // The real-PTY runs (a32de506) on macOS and Ubuntu: zsh's ZLE, a line filling its row to the last column, draws its margin as a space
  // that wraps, a carriage return and an erase from the new row's first cell, which clears that row's wrap flag as xterm's does
  // (terminalScreen.test.ts 'wrap flags'). The rows are not joined by a real autowrap, so the gate's Enter is refused, never typed on a
  // guess; the same line one cell shorter is one logical line and its Enter is written.
  it('L3: zsh\'s margin redraw after a full row is no real autowrap, so the Enter is refused', async () => {
    const line = 'for' + ' '.repeat(25) + 'x in 1; do'
    for (const [margin, want] of [[` \r${E}[K`, false], ['', true]] as const) {
      const typed = margin ? line : line.slice(1)
      const p = probe(REPORT + '$ ' + HOOKED_MARK, { cols: 40, onWrite: (key, raw) => raw + (key === '\r' ? '' : key + margin) })
      const gate = gateOf(p.io)
      expect(await gate.write('shell', typed)).toBe(true)
      expect(await gate.write('shell', '\r')).toBe(want)
      expect(gate.lastRefusal).toBe(want ? null : 'screen-mismatch')
      expect(p.keys).toEqual(want ? [typed, '\r'] : [typed])
    }
  })

  // bash 3.2 on macOS (the real-PTY run's bytes): readline breaks a prompt wider than the pane with a line feed of its own and moves
  // the cursor on over the mark's bytes, so the screen is not one logical line ending at the cursor and the gate types nothing there.
  it('L3: bash 3.2\'s long prompt broken by readline\'s own line feed: the gate types nothing', async () => {
    const p = probe(REPORT + `${E}[?1034h${'p'.repeat(40)}\r\n\r${'p'.repeat(17)} $ ` + PROMPT_MARK + `${E}[C`.repeat(40), { cols: 40 })
    expect(promptRule(p.io, 'probe', 0, '')).toBe('screen-mismatch')
    const gate = gateOf(p.io)
    expect(await gate.write('shell', 'echo R7')).toBe(false)
    expect(gate.lastRefusal).toBe('screen-mismatch')
    expect(p.keys).toEqual([])
  })

  it('L4: a refusal is the gate\'s lastRefusal, said with each refused key; a key written clears it', async () => {
    const lines: string[] = []
    const p = probe(REPORT + '$ ' + PROMPT_MARK + 'typed by the person')
    const gate = gateOf({ ...p.io, log: (l: string) => lines.push(l) } as SwitchIO)
    expect(await gate.write('shell', 'x')).toBe(false)
    expect(gate.lastRefusal).toBe('screen-mismatch')
    expect(lines).toEqual(['[switch gate] probe: shell key refused: screen-mismatch'])
    // The card's sentence for it is accountSwitch.test.ts 'The card says why' and agySwitch.test.ts REFUSAL_SAYS (H7-6).
    const q = probe(REPORT + '$ ' + PROMPT_MARK)
    const g2 = gateOf(q.io)
    expect(await g2.write('agent', '\x1b')).toBe(false)
    expect(g2.lastRefusal).not.toBeNull()
    expect(await g2.write('shell', 'x')).toBe(true)
    expect(g2.lastRefusal).toBeNull()
  })

  it('L5: zsh\'s prompt names the nonce\'s variable and never holds the nonce (shellIntegration.test.ts has the files themselves)', () => {
    const nonce = 'f'.repeat(32)
    for (const kind of ['bash', 'zsh', 'fish', 'powershell'] as const) {
      const env = integrationEnv(kind, {}, '/tmp/x/.zshrc', nonce)
      for (const [k, v] of Object.entries(env)) expect(v, `${kind} ${k}`).not.toContain(nonce)
    }
  })
})

describe('continuation marks (H7-2): the latest a continuation mark, every shell key refused at once', () => {
  const cases: Array<[string, string]> = [
    ['a loop', 'for x in 1 2; do\r\n'],
    ['a quote', 'echo "open\r\n'],
    ['a heredoc', 'cat <<EOF\r\n'],
    ['a loop after a full row', 'for x in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24 25 26 27 28; do\r\n'],
  ]
  it.each(cases)('%s (Unix and ConPTY)', async (_name, line) => {
    for (const conpty of [false, true]) {
      const head = conpty ? REPORT + hooked('$ ') + '$ ' : REPORT + '$ ' + HOOKED_MARK
      const p = probe(head + line + '> ' + CONT_MARK, { conpty, cols: 40 })
      const gate = gateOf(p.io)
      expect(await gate.write('shell', '\x05\x15')).toBe(false)
      expect(gate.lastRefusal).toBe('continuation')
      expect(p.asks()).toBe(0)
      expect(p.io.now()).toBe(0)
      // An agent key too: the line is not entered.
      const a = probe(head + line + '> ' + CONT_MARK, { conpty, cols: 40, holder: () => ({ shell: false, pids: [AGENT_PID], own: 1, group: [AGENT_PID] }) })
      const ag = gateOf(a.io)
      expect(await ag.write('agent', '\x1b')).toBe(false)
      expect(ag.lastRefusal).toBe('continuation')
      expect([...p.keys, ...a.keys]).toEqual([])
    }
  })
  it('a second line at PS2, then the accepted mark of the whole: the continuation is over', () => {
    const p = probe(REPORT + '$ ' + HOOKED_MARK + 'for x in 1; do\r\n> ' + CONT_MARK + 'echo $x\r\n> ' + CONT_MARK + 'done\r\n' + ACCEPT_MARK + '1\r\n')
    expect(lineEntered(p.io, 'probe')).toBe(true)
    expect(promptRule(p.io, 'probe', 0, '')).toBe('accepted-after-prompt')
  })
})

describe('the proof of who holds the input (H7-5)', () => {
  it('holds: a proven pid in the foreground group (Unix) or on the console (Windows); the shell, or a name, is no proof', () => {
    expect(holds({ shell: false, leader: 7, group: [7, AGENT_PID] }, [AGENT_PID])).toBe(true)
    expect(holds({ shell: false, pids: [10, AGENT_PID], own: 1 }, [AGENT_PID])).toBe(true)
    expect(holds({ shell: false, leader: AGENT_PID, comm: 'claude', child: true }, [AGENT_PID])).toBe(false)
    expect(holds({ shell: false, pids: [10, 11], own: 1 }, [AGENT_PID])).toBe(false)
    expect(holds({ shell: true, pids: [AGENT_PID] }, [AGENT_PID])).toBe(false)
    expect(holds({ shell: false, group: [AGENT_PID] }, [])).toBe(false)
    // The group is read before the console list where both are given.
    expect(holds({ shell: false, group: [1], pids: [AGENT_PID] }, [AGENT_PID])).toBe(false)
  })

  it('both bracketed answers must show it: a proven agent in one answer and another program in the other is refused', async () => {
    let n = 0
    const p = probe(REPORT + '$ ' + HOOKED_MARK + ACCEPT_MARK + '\r\nagent', { holder: () => (n++ % 2 === 0 ? { shell: false, group: [AGENT_PID] } : { shell: false, group: [99] }) })
    const gate = gateOf(p.io)
    expect(await gate.write('agent', '\x1b')).toBe(false)
    expect(gate.lastRefusal).toBe('agent-unproven')
    expect(p.keys).toEqual([])
  })

  it('proof (ii): after the gated launch Enter, the shell\'s own child leading the foreground is noted (Unix), and nothing else', async () => {
    for (const [after, noted] of [
      [{ shell: false, leader: 77, child: true, group: [77, 78] }, [[77, 78]]],
      [{ shell: false, leader: 77, child: false, group: [77] }, []],
    ] as Array<[InputHolder, number[][]]>) {
      let launched = false
      const p = probe(REPORT + '$ ' + HOOKED_MARK, { onWrite: (k, raw) => { if (k === '\r') launched = true; return echo(k, raw) }, holder: () => (launched ? after : SHELL) })
      const gate = gateOf(p.io, { record: () => {} })
      expect(await gate.write('shell', 'claude')).toBe(true)
      expect(await gate.write('shell', '\r', { launch: {} })).toBe(true)
      await gate.proveLaunch(Infinity)
      expect(p.notes).toEqual(noted)
    }
  })

  it('proof (ii) on Windows: the pids that came onto the console since the shell\'s answer at the launch Enter', async () => {
    let launched = false
    const p = probe(REPORT + hooked('$ ') + '$ ', { conpty: true, onWrite: (k, raw) => { if (k === '\r') launched = true; return echo(k, raw) }, holder: () => (launched ? { shell: false, pids: [10, 55], own: 1 } : { shell: true, pids: [10] }) })
    const gate = gateOf(p.io, { record: () => {} })
    expect(await gate.write('shell', 'claude')).toBe(true)
    expect(await gate.write('shell', '\r', { launch: {} })).toBe(true)
    await gate.proveLaunch(Infinity)
    expect(p.notes).toEqual([[55]])
  })

  it('proveLaunch: nothing with no launch, nothing past its deadline, and no longer than PROVE_MS', async () => {
    const p = probe(REPORT + '$ ' + HOOKED_MARK, { holder: () => ({ shell: false, leader: 5, child: true, group: [5] }) })
    await gateOf(p.io).proveLaunch(Infinity)
    expect(p.notes).toEqual([])
    expect(p.asks()).toBe(0)
    // A launch, the shell holding the input to the end: it looks every PROVE_POLL_MS until PROVE_MS, then gives up.
    const q = probe(REPORT + '$ ' + HOOKED_MARK, { onWrite: echo })
    const gate = gateOf(q.io, { record: () => {} })
    expect(await gate.write('shell', '\r', { launch: {} })).toBe(true)
    const from = q.io.now()
    await gate.proveLaunch(Infinity)
    expect(q.io.now() - from).toBe(PROVE_MS)
    expect(q.notes).toEqual([])
    const r = probe(REPORT + '$ ' + HOOKED_MARK, { onWrite: echo })
    const g3 = gateOf(r.io, { record: () => {} })
    expect(await g3.write('shell', '\r', { launch: {} })).toBe(true)
    await g3.proveLaunch(r.io.now() + 2 * PROVE_POLL_MS)
    expect(r.asks()).toBe(1 + 2)
  })
})

describe('the quiet spell and the deadline (H7-1 (e))', () => {
  it('output on every poll: the quiet spell never comes, refused unsettled after SETTLE_MAX_MS, the OS never asked', async () => {
    const p = probe(REPORT + '$ ' + PROMPT_MARK, { onSleep: (raw) => raw + `${E}[0m` })
    const gate = gateOf(p.io)
    expect(await gate.write('shell', 'x')).toBe(false)
    expect(gate.lastRefusal).toBe('unsettled')
    expect(p.asks()).toBe(0)
    expect(p.io.now()).toBeGreaterThanOrEqual(SETTLE_MAX_MS)
    expect(p.io.now()).toBeLessThan(SETTLE_MAX_MS + 100)
  })

  it('a quiet spell is QUIET_MS from the last output, and no more', async () => {
    const p = probe(REPORT + '$ ' + PROMPT_MARK, { onSleep: (raw, now) => (now <= 100 ? raw + `${E}[0m` : raw) })
    const gate = gateOf(p.io)
    expect(await gate.write('shell', 'x')).toBe(true)
    expect(p.io.now()).toBe(100 + QUIET_MS)
  })

  it('no wait outlasts the lease: the mark\'s wait and the quiet spell end at its deadline, the key refused with what it waited on', async () => {
    const stale = probe(REPORT + '$ ' + PROMPT_MARK + 'other text')
    const g1 = gateOf(stale.io, { lease: heldLease(120) })
    expect(await g1.write('shell', 'x')).toBe(false)
    expect(g1.lastRefusal).toBe('screen-mismatch')
    expect(stale.io.now()).toBe(120)
    expect(MARK_WAIT_MS).toBeGreaterThan(120)
    const noisy = probe(REPORT + '$ ' + PROMPT_MARK, { onSleep: (raw) => raw + `${E}[0m` })
    const g2 = gateOf(noisy.io, { lease: heldLease(120) })
    expect(await g2.write('shell', 'x')).toBe(false)
    expect(g2.lastRefusal).toBe('deadline')
    expect(noisy.io.now()).toBe(120)
  })
})

describe('OSC 3008 (systemd context tracking) interleaved with OSC 133 and 633 around the shell\'s marks', () => {
  const nonce = 'd'.repeat(32)
  const ctx = (s: string): string => `${E}]3008;${s}${E}\\`
  it('passes through the filter untouched, counts nothing, and reads as nothing on the screen', async () => {
    const f = createPromptMarkFilter(nonce)
    const prompt = ctx('start=1;type=shell') + `${E}]133;A\x07` + `${E}]633;A\x07` + '$ ' + `${E}]133;B\x07` + `${E}]7378;${nonce};H\x07` + `${E}]633;B\x07` + ctx('end=1')
    const out = f.push(REPORT + prompt)
    expect(out).toContain(ctx('start=1;type=shell'))
    expect(out).toContain(ctx('end=1'))
    expect(out).toContain(HOOKED_MARK)
    expect(f.state()).toEqual({ marks: 1, entered: false, hooked: true, continuation: false })
    const p = probe(out, { onWrite: echo })
    const gate = gateOf(p.io)
    expect(await gate.write('shell', 'claude')).toBe(true)
    // The line taken, with 3008 and 633 C around the accepted mark: entered.
    const taken = f.push('\r\n' + ctx('start=2;type=command') + `${E}]633;C\x07` + `${E}]7378;${nonce};C\x07` + `${E}]133;C\x07`)
    p.print(taken)
    expect(f.state().entered).toBe(true)
    expect(promptRule(p.io, 'probe', 0, 'claude')).toBe('accepted-after-prompt')
    // A 3008 carrying a 7378 under another nonce is no mark: its ESC ends the 3008 for a terminal too, and the filter voids the 7378.
    const forged = f.push(ctx(`x=${E}]7378;${'e'.repeat(32)};H\x07`))
    expect(f.state().marks).toBe(1)
    expect(forged).not.toContain(PROMPT_MARK_HEAD)
    expect(forged).toContain(`${E}]7379;`)
  })
  // The bytes bash 5.3 printed on david-linux (systemd 257's 80-systemd-osc-context.sh): an ST-ended 3008 between the echoed line and the
  // accepted mark, and the line's own output after it. Whole or a byte at a time, the filter passes the output on and reads the line as
  // taken (the real-PTY test's "no the line running" was its own look at a stale copy, never the filter).
  it('bash 5.3 under systemd 257: an ST-ended 3008 before the accepted mark, whole or a byte at a time', async () => {
    const line = `echo ${'x'.repeat(30)} R6-"wr"; read R6v; echo R6-"done" "$R6v"`
    const raw = `${E}]7;file://david-linux/tmp/tp\x07` + ctx('start=85cb;type=shell;pid=449466;cwd=/tmp/tp') + `${E}[?2004h${'p'.repeat(57)} $ ` +
      `${E}]7378;${nonce};H\x07${line}\r\n${E}[?2004l\r` + ctx('start=7da4;type=command;cwd=/tmp/tp') + `${E}]7378;${nonce};C\x07${'x'.repeat(30)} R6-wr\r\n`
    for (const chunks of [[raw], Array.from(raw)]) {
      const f = createPromptMarkFilter(nonce)
      const out = chunks.map((c) => f.push(c)).join('')
      expect(out).toContain(`${'x'.repeat(30)} R6-wr\r\n`)
      expect(out).toContain(ctx('start=7da4;type=command;cwd=/tmp/tp'))
      expect(out).not.toContain(nonce)
      expect(f.state()).toEqual({ marks: 1, entered: true, hooked: true, continuation: false })
      const p = probe(out, { cols: 40 })
      expect(lineEntered(p.io, 'probe')).toBe(true)
      expect(promptRule(p.io, 'probe', 0, '')).toBe('accepted-after-prompt')
      expect(await gateOf(p.io).write('shell', 'R7\r')).toBe(false)
      expect(p.keys).toEqual([])
    }
  })
  it('ConPTY: a 3008 between the hooked mark and the prompt it paints changes nothing', () => {
    const p = probe(REPORT + hooked('PS C:\\x> ') + ctx('start=3;type=shell') + `${E}]633;A\x07` + 'PS C:\\x> ' + ctx('end=3'), { conpty: true })
    expect(promptRule(p.io, 'probe', 0, '')).toBeNull()
    expect(promptRule(p.io, 'probe', 0, 'x')).toBe('screen-mismatch')
  })
})
