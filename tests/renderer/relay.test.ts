// v1.55.0 Task 10: the relay hands a session on through a memory handoff note.
import { describe, it, expect } from 'vitest'
import { HANDOFF_PROMPT, HANDOFF_WAIT_MS, handoffIdFrom, relayLaunchLine, requestHandoff, claudeLaunchIn, launchFromHandoff, type RelayIO } from '../../src/renderer/src/lib/relay'

const ID = 'mem-1762600000000-3-a1b2c3'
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
  it('keeps the launch flags, sets the model and asks the new session to read the handoff first', () => {
    const line = relayLaunchLine('haiku', null, 'claude --permission-mode plan --model opus', ID)
    expect(line).toContain('--permission-mode plan')
    expect(line).toContain('--model haiku')
    expect(line).not.toContain('--model opus')
    expect(line.endsWith(`"Continue from handoff ${ID}: call memory_search for that id first, then carry on with its next step. If that id is not found, say so before doing anything else."`)).toBe(true)
  })

  it('1.63.3: the first prompt asks for the handoff by id, to carry on with its next step, and to say so when the id is not found, word for word', () => {
    const line = relayLaunchLine(null, null, 'claude', ID)
    expect(line).toBe(`claude "Continue from handoff ${ID}: call memory_search for that id first, then carry on with its next step. If that id is not found, say so before doing anything else."`)
  })

  it('1.63.3: the first prompt stays shell-safe in bash, PowerShell and cmd: no quote, $, backtick, ! or % inside it', () => {
    const line = relayLaunchLine('haiku', null, 'claude --permission-mode plan', ID)
    const prompt = /"([^"]*)"$/.exec(line)?.[1] ?? ''
    expect(prompt).toContain(ID)
    expect(prompt).toContain('carry on with its next step')
    expect(prompt).toContain('If that id is not found, say so before doing anything else.')
    for (const ch of ['"', "'", '$', '`', '!', '%', '^']) expect(prompt).not.toContain(ch)
    expect(line.split('"')).toHaveLength(3) // exactly one quoted argument
  })

  it('with no known model keeps the bare agent, and refuses a model that is not offered', () => {
    expect(relayLaunchLine(null, null, 'claude --model opus', ID).startsWith('claude "Continue')).toBe(true)
    expect(relayLaunchLine('nope' as never, null, 'claude', ID)).toBe('')
  })
})

describe('requestHandoff', () => {
  it('pastes the prompt, presses Enter on its own, and returns the id once it shows', async () => {
    const io = fakeIo({ output: (n) => (n < 3 ? 'thinking…' : `Saved. ${ID}`) })
    expect(await requestHandoff(io)).toEqual({ started: true, id: ID })
    expect(io.writes).toEqual([`\x1b[200~${HANDOFF_PROMPT}\x1b[201~`, '\r'])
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
    expect(await launchFromHandoff(io, ID, 'sonnet', null, 'claude --model opus')).toEqual({ started: true, id: ID })
    expect(io.writes.slice(0, 3)).toEqual(['\x03', '\x03', '\x03'])
    expect(io.writes[3]).toBe(`claude --model sonnet "Continue from handoff ${ID}: call memory_search for that id first, then carry on with its next step. If that id is not found, say so before doing anything else."\r`)
  })

  it('types nothing when the agent never quits, or the model cannot start', async () => {
    const stuck = fakeIo({ alone: [false] })
    const res = await launchFromHandoff(stuck, ID, 'sonnet', null, 'claude')
    expect(res).toEqual({ started: false, reason: expect.stringContaining(ID) })
    // Esc after the presses: Stay, if Claude's exit dialog is what held it.
    expect(stuck.writes).toEqual(['\x03', '\x03', '\x03', '\x1b'])
    const bad = fakeIo({ alone: [true] })
    expect((await launchFromHandoff(bad, ID, 'nope' as never, null, 'claude')).started).toBe(false)
    expect(bad.writes).toEqual([])
  })

  it('AUTORELAY: stops pressing once the OS says Claude has gone (two presses exit an idle prompt)', async () => {
    const io = fakeIo({ alone: [false, true] })
    expect(await launchFromHandoff(io, ID, null, null, 'claude')).toEqual({ started: true, id: ID })
    expect(io.writes.filter((w) => w === '\x03')).toHaveLength(2)
    expect(io.writes).toHaveLength(3)
  })

  it('AUTORELAY: unknown background work counts as busy, as does a probe that fails or is missing', async () => {
    for (const busy of [null, true]) {
      const io = fakeIo({ alone: [true], busy })
      expect(await launchFromHandoff(io, ID, null, null, 'claude')).toEqual({ started: false, reason: expect.stringMatching(/background work.*mem-/) })
      expect(io.writes).toEqual([])
    }
    const failing = { ...fakeIo({ alone: [true] }), backgroundWork: async (): Promise<boolean | null> => { throw new Error('gone') } }
    expect((await launchFromHandoff(failing, ID, null, null, 'claude')).started).toBe(false)
    expect(failing.writes).toEqual([])
    const missing = { ...fakeIo({ alone: [true] }), backgroundWork: undefined }
    expect((await launchFromHandoff(missing, ID, null, null, 'claude')).started).toBe(false)
    expect(missing.writes).toEqual([])
  })

  it('AUTORELAY: the exit dialog on screen stops the presses at once and is answered with Stay, and the reason names it', async () => {
    const io = fakeIo({ alone: [false], output: () => 'Background work is running · The following will stop when you exit: shell' })
    const res = await launchFromHandoff(io, ID, null, null, 'claude')
    expect(res).toEqual({ started: false, reason: expect.stringMatching(/background work running.*mem-/i) })
    expect(io.writes).toEqual(['\x03', '\x1b'])
  })

  it('AUTORELAY: output that cannot be read is not taken for the dialog', async () => {
    const io = { ...fakeIo({ alone: [false, false, false, true] }), outputSince: async (): Promise<string | null> => { throw new Error('gone') } }
    expect(await launchFromHandoff(io, ID, null, null, 'claude')).toEqual({ started: true, id: ID })
    const noMark = { ...fakeIo({ alone: [false, false, false, true] }), outputMark: async () => null, outputSince: async () => 'Background work is running' }
    expect(await launchFromHandoff(noMark, ID, null, null, 'claude')).toEqual({ started: true, id: ID })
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
