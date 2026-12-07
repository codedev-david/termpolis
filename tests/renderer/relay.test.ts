// v1.55.0 Task 10: the relay hands a session on through a memory handoff note.
import { describe, it, expect } from 'vitest'
import { HANDOFF_PROMPT, HANDOFF_WAIT_MS, SHORTEN_PROMPT, handoffIdFrom, relayLaunchLine, requestHandoff, claudeLaunchIn, launchFromHandoff, resumeLine, resumeOld, quitClaude, HINT_POLL_MS, HINT_WAIT_MS, RECHECK_MS, BANNER_QUIET_MS, BANNER_QUIET_BUSY_MS, type RelayIO } from '../../src/renderer/src/lib/relay'
import { RELAY_FIRST_PROMPT, RELAY_NOTE_MAX_CHARS } from '../../src/shared/relayLaunch'
import { EXIT_CEILING_MS, EXIT_POLL_MS, PROMPT_SETTLE_MS } from '../../src/shared/agentExit'

const ID = 'mem-1762600000000-3-a1b2c3'
const NONCE = 'a1'.repeat(16)
const TICKET = { nonce: NONCE, family: 'posix' as const }
const FIRST = `"${RELAY_FIRST_PROMPT}"`
let t0 = 0

/** A fake terminal: a clock that moves with every sleep, scripted output and shellAlone answers. */
function fakeIo(opts: { output?: (polls: number) => string; alone?: Array<boolean | null>; aborted?: () => boolean; busy?: boolean | null } = {}): RelayIO & { writes: string[] } {
  let t = 0
  let polls = 0
  const alone = [...(opts.alone ?? [])]
  const writes: string[] = []
  return {
    writes,
    write: (d) => { writes.push(d) },
    sleep: async (ms) => { t += ms },
    now: () => t,
    outputMark: async () => 100,
    outputSince: async () => opts.output?.(++polls) ?? '',
    shellAlone: async () => (alone.length > 1 ? alone.shift()! : alone[0] ?? null),
    aborted: opts.aborted,
    backgroundWork: async () => (opts.busy === undefined ? false : opts.busy),
  }
}

describe('handoffIdFrom', () => {
  it('AUTORELAY: finds the id when the spinner word is drawn straight after it, and never a longer hex run', () => {
    expect(handoffIdFrom(`${ID}Bloviating…`)).toBe(ID)
    expect(handoffIdFrom(`${ID}0`)).toBeNull()
    expect(handoffIdFrom(`${ID}abc`)).toBeNull()
  })

  it('takes the last memory id in the output, through ANSI colour', () => {
    expect(handoffIdFrom(`saw mem-1700000000000-1-ffffff earlier\n\x1b[32m${ID}\x1b[0m`)).toBe(ID)
    expect(handoffIdFrom('no id here')).toBeNull()
    expect(handoffIdFrom(null)).toBeNull()
  })
})

describe('relayLaunchLine', () => {
  it('keeps the launch flags, sets the model, and puts the nonce in the environment with the fixed first prompt', () => {
    const line = relayLaunchLine('haiku', null, 'claude --permission-mode plan --model opus', TICKET)
    expect(line).toContain('--permission-mode plan')
    expect(line).toContain('--model haiku')
    expect(line).not.toContain('--model opus')
    expect(line.startsWith(`TERMPOLIS_RELAY_NONCE=${NONCE} claude `)).toBe(true)
    expect(line.endsWith(FIRST)).toBe(true)
  })

  it('AUTORELAY: the first prompt is a fixed sentence with no memory id and no search', () => {
    expect(relayLaunchLine(null, null, 'claude', TICKET)).toBe(`TERMPOLIS_RELAY_NONCE=${NONCE} claude ${FIRST}`)
    expect(RELAY_FIRST_PROMPT).not.toMatch(/mem-|memory_search/)
  })

  it('AUTORELAY: PowerShell and cmd set the nonce for the launch and clear it after', () => {
    expect(relayLaunchLine(null, null, 'claude', { nonce: NONCE, family: 'powershell' }))
      .toBe(`$env:TERMPOLIS_RELAY_NONCE='${NONCE}'; claude ${FIRST}; Remove-Item Env:TERMPOLIS_RELAY_NONCE -ErrorAction SilentlyContinue`)
    expect(relayLaunchLine(null, null, 'claude', { nonce: NONCE, family: 'cmd' }))
      .toBe(`set TERMPOLIS_RELAY_NONCE=${NONCE}&& claude ${FIRST} & set TERMPOLIS_RELAY_NONCE=`)
  })

  it('the first prompt stays shell-safe in bash, PowerShell and cmd: no quote, $, backtick, ! or % inside it', () => {
    const line = relayLaunchLine('haiku', null, 'claude --permission-mode plan', TICKET)
    const prompt = /"([^"]*)"$/.exec(line)?.[1] ?? ''
    expect(prompt).toBe(RELAY_FIRST_PROMPT)
    for (const ch of ['"', "'", '$', '`', '!', '%', '^']) expect(prompt).not.toContain(ch)
    expect(line.split('"')).toHaveLength(3) // exactly one quoted argument
  })

  it('with no known model keeps the bare agent; refuses a model that is not offered, and a nonce that is not one', () => {
    expect(relayLaunchLine(null, null, 'claude --model opus --verbose', TICKET)).toBe(`TERMPOLIS_RELAY_NONCE=${NONCE} claude --verbose ${FIRST}`)
    expect(relayLaunchLine('nope' as never, null, 'claude', TICKET)).toBe('')
    expect(relayLaunchLine(null, null, 'claude', { nonce: 'x; rm -rf /', family: 'posix' })).toBe('')
  })
})

describe('resumeLine', () => {
  it('resumes the old session with the flags Claude was started with, and never a resume it carried', () => {
    expect(resumeLine('claude --permission-mode plan --resume older', 'abc-123')).toBe('claude --permission-mode plan --resume abc-123')
    expect(resumeLine(null, 'abc-123')).toBe('claude --resume abc-123')
  })

  it('on the model the relay used, when one is known; nothing for a model that is not offered', () => {
    const uuid = '0b0e0f2a-1c2d-4e5f-8a9b-0c1d2e3f4a5b'
    expect(resumeLine('claude --model opus --verbose', uuid, 'sonnet')).toBe(`claude --verbose --model sonnet --resume ${uuid}`)
    expect(resumeLine('claude', uuid, 'nope' as never)).toBe('')
  })

  it('types nothing for an id that is not a session id', () => {
    for (const bad of ['', 'a b', 'x;y', 'a'.repeat(129), '$(x)']) expect(resumeLine('claude', bad)).toBe('')
    expect(resumeLine('claude', 'a'.repeat(128))).toBe(`claude --resume ${'a'.repeat(128)}`)
  })
})

describe('requestHandoff', () => {
  it('pastes the prompt, presses Enter on its own, and returns the id once it shows', async () => {
    const io = fakeIo({ output: (n) => (n < 3 ? 'thinking…' : `Saved. ${ID}`) })
    expect(await requestHandoff(io)).toEqual({ started: true, id: ID })
    expect(io.writes).toEqual([`\x1b[200~${HANDOFF_PROMPT}\x1b[201~`, '\r'])
  })

  it('AUTORELAY: asks with the prompt it is given (the one request for a shorter note), which names the limit', async () => {
    const io = fakeIo({ output: () => `Saved. ${ID}` })
    expect(await requestHandoff(io, SHORTEN_PROMPT)).toEqual({ started: true, id: ID })
    expect(io.writes[0]).toBe(`\x1b[200~${SHORTEN_PROMPT}\x1b[201~`)
    expect(SHORTEN_PROMPT).toContain(String(RELAY_NOTE_MAX_CHARS))
  })

  it('relay aborts cleanly if no id appears: nothing is quit, and one line says why', async () => {
    const io = fakeIo({ output: () => 'still working' })
    const res = await requestHandoff(io)
    expect(res).toEqual({ started: false, reason: expect.stringContaining('keeps running') })
    expect(io.writes).not.toContain('\x03')
    expect(io.now!()).toBeGreaterThanOrEqual(HANDOFF_WAIT_MS)
  })

  it('stops when cancelled, and survives output that cannot be read', async () => {
    const io = fakeIo({ aborted: () => true })
    expect(await requestHandoff(io)).toEqual({ started: false, reason: expect.stringContaining('cancelled') })
    const broken = fakeIo()
    broken.outputMark = async () => { throw new Error('gone') }
    broken.outputSince = async () => { throw new Error('gone') }
    expect((await requestHandoff(broken)).started).toBe(false)
    const blind = fakeIo({ aborted: () => blind.writes.length > 1 && t0++ > 0 })
    delete blind.outputMark
    delete blind.outputSince
    expect((await requestHandoff(blind)).started).toBe(false)
    // No output mark: an older memory id in the buffer could pass for the handoff, so nothing is asked.
    const unmarked = fakeIo({ output: () => 'saved mem-old123 earlier' })
    unmarked.outputMark = async () => null
    expect(await requestHandoff(unmarked)).toEqual({ started: false, reason: expect.stringContaining("couldn't mark") })
    expect(unmarked.writes).toHaveLength(0)
  })
})

describe('launchFromHandoff', () => {
  it('startRelay launches with the routed model and the handoff id once the OS says the agent quit', async () => {
    const io = fakeIo({ alone: [false, false, false, true] })
    expect(await launchFromHandoff(io, ID, 'sonnet', null, 'claude --model opus', TICKET)).toEqual({ started: true, id: ID })
    expect(io.writes.slice(0, 3)).toEqual(['\x03', '\x03', '\x03'])
    expect(io.writes[3]).toBe(`TERMPOLIS_RELAY_NONCE=${NONCE} claude --model sonnet ${FIRST}\r`)
    expect(io.writes).toHaveLength(4)
  })

  it('types nothing when the agent never quits, or the model cannot start', async () => {
    const stuck = fakeIo({ alone: [false] })
    const res = await launchFromHandoff(stuck, ID, 'sonnet', null, 'claude', TICKET)
    expect(res).toEqual({ started: false, reason: expect.stringContaining("handoff is saved") })
    // Esc after the presses: Stay, if Claude's exit dialog is what held it.
    expect(stuck.writes).toEqual(['\x03', '\x03', '\x03', '\x1b'])
    const bad = fakeIo({ alone: [true] })
    expect((await launchFromHandoff(bad, ID, 'nope' as never, null, 'claude', TICKET)).started).toBe(false)
    expect(bad.writes).toEqual([])
  })

  it('AUTORELAY: stops pressing once the OS says Claude has gone (two presses exit an idle prompt)', async () => {
    const io = fakeIo({ alone: [false, true] })
    expect(await launchFromHandoff(io, ID, null, null, 'claude', TICKET)).toEqual({ started: true, id: ID })
    expect(io.writes.filter((w) => w === '\x03')).toHaveLength(2)
    expect(io.writes).toHaveLength(3)
  })

  it('AUTORELAY: unknown background work counts as busy, as does a probe that fails or is missing', async () => {
    for (const busy of [null, true]) {
      const io = fakeIo({ alone: [true], busy })
      expect(await launchFromHandoff(io, ID, null, null, 'claude', TICKET)).toEqual({ started: false, reason: expect.stringMatching(/background work.*handoff is saved/), busy: true })
      expect(io.writes).toEqual([])
    }
    const failing = { ...fakeIo({ alone: [true] }), backgroundWork: async (): Promise<boolean | null> => { throw new Error('gone') } }
    expect((await launchFromHandoff(failing, ID, null, null, 'claude', TICKET)).started).toBe(false)
    expect(failing.writes).toEqual([])
    const missing = { ...fakeIo({ alone: [true] }), backgroundWork: undefined }
    expect((await launchFromHandoff(missing, ID, null, null, 'claude', TICKET)).started).toBe(false)
    expect(missing.writes).toEqual([])
  })

  it('AUTORELAY: the exit dialog on screen stops the presses at once and is answered with Stay, and the reason names it', async () => {
    const io = fakeIo({ alone: [false], output: () => 'Background work is running · The following will stop when you exit: shell' })
    const res = await launchFromHandoff(io, ID, null, null, 'claude', TICKET)
    expect(res).toEqual({ started: false, reason: expect.stringMatching(/background work running.*handoff is saved/i), busy: true })
    expect(io.writes).toEqual(['\x03', '\x1b'])
  })

  it('AUTORELAY: output that cannot be read is not taken for the dialog', async () => {
    const io = { ...fakeIo({ alone: [false, false, false, true] }), outputSince: async (): Promise<string | null> => { throw new Error('gone') } }
    expect(await launchFromHandoff(io, ID, null, null, 'claude', TICKET)).toEqual({ started: true, id: ID })
    const noMark = { ...fakeIo({ alone: [false, false, false, true] }), outputMark: async () => null, outputSince: async () => 'Background work is running' }
    expect(await launchFromHandoff(noMark, ID, null, null, 'claude', TICKET)).toEqual({ started: true, id: ID })
  })
})

describe('launchFromHandoff: the mark for the new session (RELAYDIALOG)', () => {
  it('hands over where the output stands after the quit and just before the line, so the new screen is read apart from the old', async () => {
    const io = fakeIo({ alone: [false, true] })
    const seen: Array<{ mark: number | null; writes: number }> = []
    io.outputMark = async () => 100 + io.writes.length
    const marked = (mark: number | null): void => { seen.push({ mark, writes: io.writes.length }) }
    expect(await launchFromHandoff(io, ID, null, null, 'claude', { ...TICKET, marked })).toEqual({ started: true, id: ID })
    expect(io.writes).toEqual(['\x03', '\x03', `TERMPOLIS_RELAY_NONCE=${NONCE} claude ${FIRST}\r`])
    expect(seen).toEqual([{ mark: 102, writes: 2 }])
  })

  it('a mark that cannot be read is handed over as null; nothing is marked when the launch fails', async () => {
    const io = fakeIo({ alone: [true] })
    io.outputMark = async () => { throw new Error('gone') }
    const seen: Array<number | null> = []
    expect((await launchFromHandoff(io, ID, null, null, 'claude', { ...TICKET, marked: (m) => { seen.push(m) } })).started).toBe(true)
    expect(seen).toEqual([null])
    const stuck = fakeIo({ alone: [false] })
    const none: Array<number | null> = []
    expect((await launchFromHandoff(stuck, ID, null, null, 'claude', { ...TICKET, marked: (m) => { none.push(m) } })).started).toBe(false)
    expect(none).toEqual([])
  })

  it('quit: false (Claude already exited): nothing is pressed and nothing asked of the OS, only the line typed', async () => {
    let asked = 0
    const io = { ...fakeIo({ busy: true }), shellAlone: async () => { asked++; return false } }
    const seen: Array<number | null> = []
    expect(await launchFromHandoff(io, ID, null, null, 'claude', { ...TICKET, quit: false, marked: (m) => { seen.push(m) } })).toEqual({ started: true, id: ID })
    expect(io.writes).toEqual([`TERMPOLIS_RELAY_NONCE=${NONCE} claude ${FIRST}\r`])
    expect(asked).toBe(0)
    expect(seen).toEqual([100])
  })
})

describe('quitClaude', () => {
  it('AUTORELAY: exited once the OS says only the shell is left', async () => {
    const io = fakeIo({ alone: [false, true] })
    expect(await quitClaude(io)).toBe('exited')
    expect(io.writes).toEqual(['\x03', '\x03'])
  })

  it('AUTORELAY: busy, with nothing pressed, while background work is open or unknown', async () => {
    for (const busy of [true, null]) {
      const io = fakeIo({ alone: [true], busy })
      expect(await quitClaude(io)).toBe('busy')
      expect(io.writes).toEqual([])
    }
  })

  it('AUTORELAY: busy when the exit dialog shows (answered with Stay); stuck when Claude simply never exits', async () => {
    const dialog = fakeIo({ alone: [false], output: () => 'Background work is running' })
    expect(await quitClaude(dialog)).toBe('busy')
    expect(dialog.writes).toEqual(['\x03', '\x1b'])
    // answered at the first look at the screen after the press (GOBACKRACE: the screen is read every HINT_POLL_MS,
    // not after a fixed gap), with no wait for an exit the dialog is holding back
    expect(dialog.now?.()).toBe(HINT_POLL_MS)
    const stuck = fakeIo({ alone: [false] })
    expect(await quitClaude(stuck)).toBe('stuck')
    expect(stuck.writes).toEqual(['\x03', '\x03', '\x03', '\x1b'])
  })

  it('AUTORELAY: an IO that cannot read output since a mark sees no dialog, and the OS decides', async () => {
    const io = fakeIo({ alone: [false, true], output: () => 'Background work is running' })
    delete (io as Partial<RelayIO>).outputSince
    expect(await quitClaude(io)).toBe('exited')
    expect(io.writes).toEqual(['\x03', '\x03'])
  })

  it('AUTORELAY: an OS that cannot say whether Claude is gone never counts as an exit', async () => {
    const io = fakeIo({ alone: [null] })
    expect(await quitClaude(io)).toBe('stuck')
    expect(io.writes).toEqual(['\x03', '\x03', '\x03', '\x1b'])
  })
})

/**
 * GOBACKRACE (K-w 47570303014): Claude Code 2.1.336's quit, as measured. Ctrl+C draws "Press Ctrl-C again to exit" and a
 * second press within 800 ms exits; mid-turn the first press only interrupts. The process then tears down for `lag`
 * ms (4 to 11 s were measured) before the OS sees only the shell, and every key pressed from the exiting press on
 * lands in the shell. Each shellAlone answer costs `cost` ms (about 1 s on Windows). `dialogOnExit`: background work
 * started after the check, so the exiting press opens Claude's exit dialog instead of exiting.
 */
function claudeSim(o: { lag?: number; cost?: number; midTurn?: boolean; dialogOnExit?: boolean } = {}) {
  let t = 0
  const lag = o.lag ?? 0
  const cost = o.cost ?? 0
  let midTurn = !!o.midTurn
  let hintAt: number | null = null
  let exitAt: number | null = null
  let exitPressAt: number | null = null
  let shown = ''
  const writes: string[] = []
  const strays: string[] = []
  const io: RelayIO = {
    write: (d) => {
      writes.push(d)
      if (exitAt !== null) { if (d === '\x03' || d === '\x1b') strays.push(d); return }
      if (d !== '\x03') return
      if (midTurn) { midTurn = false; return }
      if (hintAt !== null && t - hintAt <= 800) {
        exitPressAt = t
        if (o.dialogOnExit) { shown += '\r\n Background work is running · 1. Exit and stop tasks 2. Stay\r\n'; return }
        exitAt = t
        return
      }
      hintAt = t
      shown += '\r\n  \x1b[2mPress Ctrl-C again to exit\x1b[22m\r\n'
    },
    sleep: async (ms) => { t += ms },
    now: () => t,
    outputMark: async () => 0,
    outputSince: async () => shown,
    shellAlone: async () => { t += cost; return exitAt !== null && t >= exitAt + lag },
    backgroundWork: async () => false,
  }
  return { io, writes, strays, now: () => t, exitPressAt: () => exitPressAt }
}

describe('quitClaude: GOBACKRACE (no key once Claude is quitting, no fixed clock)', () => {
  it('GOBACKRACE: no Ctrl+C after the exiting press while Claude tears down for seconds, on a fast or a slow OS query', async () => {
    for (const cost of [0, 1_000]) {
      const sim = claudeSim({ lag: 4_000, cost })
      expect(await quitClaude(sim.io), `cost ${cost}`).toBe('exited')
      expect(sim.writes, `cost ${cost}`).toEqual(['\x03', '\x03'])
      expect(sim.strays, `cost ${cost}`).toEqual([])
    }
  })

  it('GOBACKRACE: mid-turn the first press only interrupts; the hint after the second brings the third, and nothing after it', async () => {
    for (const cost of [0, 1_000]) {
      const sim = claudeSim({ lag: 4_000, cost, midTurn: true })
      expect(await quitClaude(sim.io), `cost ${cost}`).toBe('exited')
      expect(sim.writes, `cost ${cost}`).toEqual(['\x03', '\x03', '\x03'])
      expect(sim.strays, `cost ${cost}`).toEqual([])
    }
  })

  it('GOBACKRACE: the resume line is typed only once the shell has stayed alone through the settle', async () => {
    const OLD = '0b0e0f2a-1c2d-4e5f-8a9b-0c1d2e3f4a5b'
    const io = fakeIo({ alone: [false, true, false, true] })
    const reads: Array<[number, boolean | null]> = []
    const alone = io.shellAlone!
    io.shellAlone = async () => { const v = await alone(); reads.push([io.now!(), v]); return v }
    let typedAt = -1
    const write = io.write
    io.write = (d) => { if (d.includes('--resume')) typedAt = io.now!(); write(d) }
    expect(await resumeOld(io, 'claude', OLD)).toEqual({ started: true })
    const seen = reads.filter(([t]) => t <= typedAt)
    const lastNotAlone = Math.max(-1, ...seen.filter(([, v]) => v !== true).map(([t]) => t))
    const held = seen.filter(([t, v]) => v === true && t > lastNotAlone)
    expect(held.length, JSON.stringify(reads)).toBeGreaterThanOrEqual(2)
    expect(held[held.length - 1][0] - held[0][0], JSON.stringify(reads)).toBeGreaterThanOrEqual(PROMPT_SETTLE_MS)
  })

  it('GOBACKRACE: a shell alone at one look but not at the settle look is no exit; the line waits for a hold through the settle', async () => {
    const OLD = '0b0e0f2a-1c2d-4e5f-8a9b-0c1d2e3f4a5b'
    const io = fakeIo({ alone: [false, true, true, false, true] })
    const reads: Array<[number, boolean | null]> = []
    const alone = io.shellAlone!
    io.shellAlone = async () => { const v = await alone(); reads.push([io.now!(), v]); return v }
    let typedAt = -1
    const write = io.write
    io.write = (d) => { if (d.includes('--resume')) typedAt = io.now!(); write(d) }
    expect(await resumeOld(io, 'claude', OLD)).toEqual({ started: true })
    expect(io.writes.filter((w) => w === ''), JSON.stringify(io.writes)).toHaveLength(2)
    const flip = reads.findIndex(([, v], i) => i > 0 && v === false && reads[i - 1][1] === true)
    expect(flip, JSON.stringify(reads)).toBeGreaterThan(0)
    expect(reads.filter(([t]) => t <= typedAt).length, JSON.stringify(reads)).toBeGreaterThan(flip + 2)
    expect(typedAt - reads[flip][0], JSON.stringify(reads)).toBeGreaterThanOrEqual(EXIT_POLL_MS + PROMPT_SETTLE_MS)
  })

  it('GOBACKRACE: the exit dialog that the exiting press opens is answered with Stay at the next look, not after the ceiling', async () => {
    for (const cost of [0, 1_000]) {
      const sim = claudeSim({ cost, dialogOnExit: true })
      expect(await quitClaude(sim.io), `cost ${cost}`).toBe('busy')
      expect(sim.writes, `cost ${cost}`).toEqual(['\x03', '\x03', '\x1b'])
      expect(sim.now() - sim.exitPressAt()!, `cost ${cost}`).toBeLessThanOrEqual(EXIT_POLL_MS)
    }
  })

  it('GOBACKRACE: a Claude that never exits is waited on for EXIT_CEILING_MS after the presses, no longer, then answered with Stay', async () => {
    const io = fakeIo({ alone: [false] })
    let lastPressAt = -1
    let escAt = -1
    const write = io.write
    io.write = (d) => { if (d === '\x03') lastPressAt = io.now!(); if (d === '\x1b') escAt = io.now!(); write(d) }
    expect(await quitClaude(io)).toBe('stuck')
    expect(io.writes).toEqual(['\x03', '\x03', '\x03', '\x1b'])
    // the last press is watched for its hint for HINT_WAIT_MS, then the exit is polled for EXIT_CEILING_MS
    expect(escAt - lastPressAt).toBeGreaterThanOrEqual(EXIT_CEILING_MS)
    expect(escAt - lastPressAt).toBeLessThanOrEqual(HINT_WAIT_MS + EXIT_CEILING_MS + EXIT_POLL_MS)
  })
})

describe('resumeOld (Go back)', () => {
  const OLD = '0b0e0f2a-1c2d-4e5f-8a9b-0c1d2e3f4a5b'

  it('quits the fresh session and resumes the old one with its flags and model', async () => {
    const io = fakeIo({ alone: [false, true] })
    expect(await resumeOld(io, 'claude --permission-mode plan', OLD, 'sonnet')).toEqual({ started: true })
    expect(io.writes).toEqual(['\x03', '\x03', `claude --permission-mode plan --model sonnet --resume ${OLD}\r`])
    const bare = fakeIo({ alone: [true] })
    expect(await resumeOld(bare, null, OLD)).toEqual({ started: true })
    expect(bare.writes.at(-1)).toBe(`claude --resume ${OLD}\r`)
  })

  it('types nothing for an id it cannot type, and nothing after a quit that did not happen', async () => {
    const bad = fakeIo({ alone: [true] })
    expect(await resumeOld(bad, 'claude', 'x;y')).toEqual({ started: false, reason: expect.stringContaining("can't be typed") })
    expect(bad.writes).toEqual([])
    const busy = fakeIo({ alone: [true], busy: true })
    expect(await resumeOld(busy, 'claude', OLD)).toEqual({ started: false, reason: expect.stringContaining('background work') })
    expect(busy.writes).toEqual([])
    const stuck = fakeIo({ alone: [false] })
    expect(await resumeOld(stuck, 'claude', OLD)).toEqual({ started: false, reason: expect.stringContaining('did not quit') })
    expect(stuck.writes.some((w) => w.includes('--resume'))).toBe(false)
  })
})

describe('claudeLaunchIn (v1.59.0: a Claude typed by hand)', () => {
  it.each([
    ['claude', 'claude'],
    ['claude --dangerously-skip-permissions', 'claude --dangerously-skip-permissions'],
    ['claude "fix the build"', 'claude "fix the build"'],
    ["claude 'fix it'", "claude 'fix it'"],
    ['cd api && claude --verbose', 'claude --verbose'],
    ['$env:CLAUDE_CONFIG_DIR="C:\p"; claude --verbose', 'claude --verbose'],
  ])('%s starts Claude as %s', (line, command) => {
    expect(claudeLaunchIn(line)).toBe(command)
  })

  it('an inline account prefix the shell will not keep clears the recorded line', () => {
    expect(claudeLaunchIn('CLAUDE_CONFIG_DIR=~/.claude-work claude')).toBeNull()
    expect(claudeLaunchIn('FOO=1 npx claude')).toBeNull()
  })

  it.each(['claude keeps timing out, why?', 'ls -la', 'git commit -m "claude"', 'X=1 make'])('%s says nothing', (line) => {
    expect(claudeLaunchIn(line)).toBeUndefined()
  })
})

describe('quitClaude: background work is asked about again before every press (1.64.1, fix D)', () => {
  it('work that starts after the first press (the hint is showing) gets no exiting press: busy, and Claude keeps running', async () => {
    const sim = claudeSim()
    const answers = [false, true]
    let asked = 0
    sim.io.backgroundWork = async () => answers[Math.min(asked++, answers.length - 1)]
    expect(await quitClaude(sim.io)).toBe('busy')
    expect(sim.writes.filter((w) => w === '\x03')).toHaveLength(1)
    expect(sim.exitPressAt()).toBeNull()
    expect(asked).toBe(2)
  })

  it('mid-turn: the press that interrupted is not followed by another once work is open', async () => {
    const sim = claudeSim({ midTurn: true })
    let asked = 0
    sim.io.backgroundWork = async () => (asked++ === 0 ? false : true)
    expect(await quitClaude(sim.io)).toBe('busy')
    expect(sim.writes.filter((w) => w === '\x03')).toHaveLength(1)
  })

  it('an answer that cannot be read (null, a throw, no probe) before a later press counts as busy', async () => {
    for (const later of [async () => null, async () => { throw new Error('gone') }] as Array<() => Promise<boolean | null>>) {
      const sim = claudeSim()
      let asked = 0
      sim.io.backgroundWork = async () => (asked++ === 0 ? false : later())
      expect(await quitClaude(sim.io)).toBe('busy')
      expect(sim.writes.filter((w) => w === '\x03')).toHaveLength(1)
    }
  })

  it('an answer slower than RECHECK_MS before the exiting press counts as busy (the hint window is ~800 ms)', async () => {
    const sim = claudeSim()
    let asked = 0
    sim.io.backgroundWork = async () => {
      if (asked++ === 0) return false
      return new Promise<boolean>((r) => setTimeout(() => r(false), RECHECK_MS + 200))
    }
    expect(await quitClaude(sim.io)).toBe('busy')
    expect(sim.writes.filter((w) => w === '\x03')).toHaveLength(1)
  })

  it('with no work at any look, the quit runs as before and asks once per press', async () => {
    const sim = claudeSim()
    let asked = 0
    sim.io.backgroundWork = async () => { asked++; return false }
    expect(await quitClaude(sim.io)).toBe('exited')
    expect(sim.writes.filter((w) => w === '\x03')).toHaveLength(2)
    expect(asked).toBe(2)
  })
})

describe('quitClaude: the exit banner proves the exit where the OS cannot (1.64.2)', () => {
  const BANNER = '\nResume this session with:\nclaude --resume 6b64a9f9-1438-4d9d-b2df-1eb0298ae15f\n'
  // The screen stops changing once the banner is up: a mark that holds still.
  const withBanner = (alone: Array<boolean | null>, banner = BANNER): RelayIO & { writes: string[] } => {
    const io = fakeIo({ alone, output: () => banner })
    io.outputMark = async () => 500
    return io
  }

  it('the OS cannot tell: exited once the banner has been on a quiet screen for BANNER_QUIET_MS', async () => {
    const io = withBanner([null])
    expect(await quitClaude(io)).toBe('exited')
    expect(io.writes).toEqual(['\x03'])
  })

  it('the OS says something else still runs (a leftover MCP or hook process): exited after the longer quiet, never sooner', async () => {
    const io = withBanner([false])
    const at = io.now!
    expect(await quitClaude(io)).toBe('exited')
    expect(at()).toBeGreaterThanOrEqual(BANNER_QUIET_BUSY_MS)
    expect(BANNER_QUIET_BUSY_MS).toBeGreaterThan(BANNER_QUIET_MS)
    expect(io.writes).toEqual(['\x03'])
  })

  it('a screen that keeps changing after the banner is not quiet: stuck, as before', async () => {
    const io = withBanner([null])
    let m = 0
    io.outputMark = async () => 500 + (m += 1)
    expect(await quitClaude(io)).toBe('stuck')
  })

  it('no banner on the screen: stuck whatever the quiet', async () => {
    for (const alone of [null, false]) expect(await quitClaude(withBanner([alone], 'still working...'))).toBe('stuck')
  })

  it('an unreadable mark is never quiet', async () => {
    const io = withBanner([null])
    io.outputMark = async () => { throw new Error('gone') }
    // the first read (before any press) is the mark the screen is read from; with none, nothing counts as the banner
    expect(await quitClaude(io)).toBe('stuck')
  })

  it('the exit dialog still wins over a banner', async () => {
    const io = withBanner([null], `${BANNER}Background work is running`)
    expect(await quitClaude(io)).toBe('busy')
  })
})
