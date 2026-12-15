// @vitest-environment node
//
// agy's switch-all, a terminal's two steps (src/main/agySwitch.ts), against a mock agy drawn as agy
// 1.4.3 draws itself (_switchTerminal.ts; its strings from agy's own program file, agy-signin.md).
// The real agy never runs here: a sign-out would sign David out of agy everywhere. The sign-in
// itself runs in main's hidden session (signInSession.test.ts). What it pins:
//   - agy exits only while live and at its input, with /exit; never Ctrl+C (which also stops a
//     turn) or Ctrl+D; a turn at work is waited for, never stopped;
//   - the same conversation resumes by its exact id, the exit's;
//   - a step Termpolis can't drive says why and types nothing more: no command handed to the user.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { AGY_ENV_AUTH, agyEnvAuth, runAgyStep as runAgyStepRaw, shownEmail } from '../../src/main/agySwitch'
import { LINE_HELD_WHY, LOCK_MS, POLL_MS, _resetSwitchLocksForTest, locks, relaunchLockReason } from '../../src/main/accountSwitch'
import { RELAUNCH_HELD } from '../../src/shared/accountSwitch'
import type { SwitchIO } from '../../src/main/accountSwitch'
import type { AgyStepRequest } from '../../src/shared/accountSwitch'
import { HOOKED_MARK } from '../../src/main/shellIntegration'
import { FakeTerminal, ID, keys, arm } from './_switchTerminal'
import type { TermScript } from './_switchTerminal'
// The IO a switch is given is armed, as main's is (accountsIpc.ts): its writer only the gate reaches (HOLD-C R5 H5-5).
const runAgyStep: typeof runAgyStepRaw = (req, ctx) => runAgyStepRaw(req, { ...ctx, io: arm(ctx.io) })

const agy = (over: Partial<TermScript> = {}): TermScript => ({ agent: 'agy', family: 'posix', start: 'idle', exit: 'hint', ...over })

function step(t: FakeTerminal, req: Partial<AgyStepRequest>, env: Record<string, string> = {}) {
  const recorded: unknown[] = []
  const p = runAgyStep(
    { terminalId: 't1', targetId: 'g2', shellType: 'gitbash', step: 'exit', ...req },
    // seenUpAt: main's record of the start once agy was seen running (limitLook), what lets the OS's "only the shell" count (F4).
    { io: t.io(), start: { at: t.launchedAt, commands: [t.launchLine()], seenUpAt: 0 }, env, record: (r) => recorded.push(r) },
  )
  return { p, recorded }
}

beforeEach(() => _resetSwitchLocksForTest())


// The card's sentences for the gate's refusal (REFUSAL_SAYS, HOLD-C R7 H7-6), after a step's why.
const SCREEN_MISMATCH = 'The shell\'s line doesn\'t show exactly what Termpolis typed (it holds other text, text after the cursor, or not all of it). Clear the line, then press Try again'
const CMD_UNSUPPORTED = 'Termpolis never types into Command Prompt. Quit the agent yourself, or open a new terminal in PowerShell or Git Bash'

describe('exit: agy out of the terminal, by its own /exit', () => {
  it('exits the live agy with /exit, entered once its box shows it, and reads its conversation\'s id', async () => {
    const t = new FakeTerminal(agy())
    expect(await step(t, {}).p).toEqual({ kind: 'exited', conversationId: ID })
    expect(t.writes).toEqual(['/exit', '\r'])
    expect(keys(t)).not.toMatch(/[\u0003\u0004]/)
    expect(t.sentPrompts).toEqual([])
    expect(relaunchLockReason('t1', t.clock)).toBeNull()
  })

  // SW2-9: a pane whose user quit agy by hand has no agy to move to the new sign-in, so it says it was gone already, and the
  // sheet leaves it as it is: agy is not started there after the sign-in change (a hint on screen would have named a
  // conversation to resume, a bare `agy` a new one).
  it('types nothing to an agy already gone, says it was gone, and names the conversation its hint on screen holds', async () => {
    const t = new FakeTerminal(agy({ start: 'gone-hint' }))
    expect(await step(t, {}).p).toEqual({ kind: 'exited', conversationId: ID, alreadyGone: true })
    expect(t.writes).toEqual([])
  })

  it('names no conversation when agy left no hint: gone by its prompt, or exited printing none', async () => {
    expect(await step(new FakeTerminal(agy({ start: 'gone-quiet' })), {}).p).toEqual({ kind: 'exited', conversationId: null, alreadyGone: true })
    // Exited by Termpolis's own /exit, printing none: it was running, so it is no "already gone".
    expect(await step(new FakeTerminal(agy({ exit: 'no-hint' })), {}).p).toEqual({ kind: 'exited', conversationId: null })
  })

  it('waits for a turn at work, and for a question agy asks: nothing is typed', async () => {
    for (const start of ['busy', 'question'] as const) {
      const t = new FakeTerminal(agy({ start }))
      expect(await step(t, {}).p).toEqual({ kind: 'busy' })
      expect(t.writes).toEqual([])
    }
  })

  it('asks the user when it can\'t tell whether agy runs, and takes their word with its hint', async () => {
    // No word from the OS (HOLD-C R3: with it, the OS's word decides, not the user's).
    const t = new FakeTerminal(agy({ start: 'blank', os: 'none' }))
    expect(await step(t, {}).p).toEqual({ kind: 'unknown-exit' })
    expect(t.writes).toEqual([])
    expect(await step(t, { assumeExited: true }).p).toEqual({ kind: 'exited', conversationId: null })
    const hinted = new FakeTerminal(agy({ start: 'gone-hint', os: 'none' }))
    expect(await step(hinted, { assumeExited: true }).p).toEqual({ kind: 'exited', conversationId: ID })
  })

  it('says why when /exit can\'t be typed or isn\'t confirmed, and types nothing more', async () => {
    const noEcho = new FakeTerminal(agy({ exit: 'no-echo' }))
    expect(await step(noEcho, {}).p).toEqual({ kind: 'not-exited', why: 'Termpolis couldn\'t type /exit into agy\'s input, so it typed nothing more' })
    const ignores = new FakeTerminal(agy({ exit: 'ignore' }))
    expect(await step(ignores, {}).p).toEqual({ kind: 'not-exited', why: 'agy didn\'t confirm it exited, so Termpolis typed nothing more' })
    expect(ignores.writes).toEqual(['/exit', '\r'])
  })

  // UI2-7 (1): the loop below walks the list itself, so a name dropped from it would drop out of the test as well.
  it('names both the variables agy signs in from', () => {
    expect([...AGY_ENV_AUTH]).toEqual(['GEMINI_API_KEY', 'AGY_ADC_AUTH'])
    expect(agyEnvAuth({ AGY_ADC_AUTH: 'x' })).toBe('AGY_ADC_AUTH')
    expect(agyEnvAuth({ GEMINI_API_KEY: 'x', AGY_ADC_AUTH: 'x' })).toBe('GEMINI_API_KEY')
    expect(agyEnvAuth({})).toBeNull()
  })

  it('refuses, before anything is typed, where agy signs in from the environment, by the name only', async () => {
    for (const name of AGY_ENV_AUTH) {
      const t = new FakeTerminal(agy())
      const out = await step(t, {}, { [name]: 'a'.repeat(40) }).p
      expect(out).toEqual({ kind: 'refused', why: `agy signs in with ${name} from the environment here, so switching its sign-in changes nothing: change ${name} instead` })
      expect(JSON.stringify(out)).not.toContain('aaaa')
      expect(t.writes).toEqual([])
    }
    expect(agyEnvAuth({ GEMINI_API_KEY: '' })).toBeNull()
  })

  it('refuses a shell it can\'t type into, a terminal another switch holds, and an error, unlocking after', async () => {
    const t = new FakeTerminal(agy())
    expect(await step(t, { shellType: 'nushell' }).p).toEqual({ kind: 'refused', why: 'Termpolis can\'t type into this terminal\'s shell' })
    locks.set('t1', { until: t.clock + 60_000, kind: 'account' })
    expect(await step(t, {}).p).toEqual({ kind: 'refused', why: 'a switch is already running in this terminal' })
    _resetSwitchLocksForTest()
    const broken = runAgyStep({ terminalId: 't1', targetId: 'g2', shellType: 'gitbash', step: 'exit' }, { io: { ...t.io(), write: () => { throw new Error('the PTY is gone') } }, env: {}, record: () => undefined })
    expect(await broken).toEqual({ kind: 'refused', why: 'the PTY is gone' })
    const odd = runAgyStep({ terminalId: 't1', targetId: 'g2', shellType: 'gitbash', step: 'exit' }, { io: { ...t.io(), write: () => { throw 'odd' } }, env: {}, record: () => undefined })
    expect(await odd).toEqual({ kind: 'refused', why: 'odd' })
    expect(relaunchLockReason('t1', t.clock)).toBeNull()
  })
})

describe('resume: the conversation by its exact id', () => {
  async function exited(over: Partial<TermScript> = {}): Promise<FakeTerminal> {
    const t = new FakeTerminal(agy(over))
    await step(t, {}).p
    t.writes.length = 0
    return t
  }

  it('types agy --conversation=<id> at the prompt, entered once it shows there, and records the start', async () => {
    const t = await exited({ email: 'new.person@example.test' })
    const { p, recorded } = step(t, { step: 'resume', conversationId: ID })
    expect(await p).toEqual({ kind: 'resumed', fresh: false, conversationId: ID, shownEmail: 'new.person@example.test' })
    expect(t.ran).toContain(`agy --conversation=${ID}`)
    expect(recorded).toEqual([{ start: { at: expect.any(Number), commands: [`agy --conversation=${ID}`] } }])
    expect(keys(t)).not.toMatch(/[\u0003\u0004]/)
  })

  // OF-46: agy's exit is shown at once, the shell's answer to the Enter (its directory report, prompt and mark) a loaded machine's seconds
  // later. The line is judged once the shell has answered, not at the instant the resume step begins.
  it.each([1500, 4000, 11_000])('waits for a shell that answers agy\'s exit %i ms late, then types the line', async (shellAnswerLateMs) => {
    const t = await exited({ shellAnswerLateMs })
    const { p } = step(t, { step: 'resume', conversationId: ID })
    expect(await p).toEqual(expect.objectContaining({ kind: 'resumed', fresh: false, conversationId: ID }))
    expect(t.ran).toContain(`agy --conversation=${ID}`)
  })

  it('still types nothing where the shell never answers agy\'s exit', async () => {
    const t = await exited({ shellAnswerLateMs: 600_000 })
    const { p } = step(t, { step: 'resume', conversationId: ID })
    expect(await p).toEqual({ kind: 'not-resumed', why: LINE_HELD_WHY })
    expect(t.writes).toEqual([])
  })

  it('starts a new conversation with no id, and says so when agy found no such one', async () => {
    const none = await exited()
    expect(await step(none, { step: 'resume', conversationId: null }).p).toEqual(expect.objectContaining({ kind: 'resumed', fresh: true, conversationId: null }))
    expect(none.ran).toContain('agy')
    const lost = await exited({ relaunch: ['not-found'] })
    expect(await step(lost, { step: 'resume', conversationId: ID }).p).toEqual(expect.objectContaining({ kind: 'resumed', fresh: true, conversationId: null }))
  })

  it('shows no email agy\'s header didn\'t show', async () => {
    const t = await exited({ email: '' })
    expect(await step(t, { step: 'resume', conversationId: ID }).p).toEqual({ kind: 'resumed', fresh: false, conversationId: ID })
  })

  it('says why it didn\'t resume: the line never showed, agy still signed out, nothing came back, another shell', async () => {
    const dead = await exited({ shellDead: true })
    expect(await step(dead, { step: 'resume', conversationId: ID }).p).toEqual({ kind: 'not-resumed', why: `the line never showed in the terminal, so nothing was entered. ${SCREEN_MISMATCH}. Termpolis left this typed and not entered: "agy --conversati". Remove it before you type there` })
    const signedOut = await exited({ relaunch: ['sign-in'] })
    expect(await step(signedOut, { step: 'resume', conversationId: ID }).p).toEqual({ kind: 'not-resumed', why: 'agy shows its sign-in in the terminal: it isn\'t signed in' })
    const quiet = await exited({ relaunch: ['nothing'] })
    expect(await step(quiet, { step: 'resume', conversationId: ID }).p).toEqual({ kind: 'not-resumed', why: 'agy didn\'t come back within 30 seconds' })
  })

  // 1.63.4 design rule (lineHeld): a line not proven empty is held, and nothing at all is typed over it. A live agy means no prompt
  // has shown since the launch line's Enter, so the step refuses with LINE_HELD_WHY and types no key, into agy's box or anywhere.
  it('types nothing into an agy that is running in the terminal again: the shell\'s line is not proven empty (1.63.4)', async () => {
    const t = new FakeTerminal(agy())
    expect(await step(t, { step: 'resume', conversationId: ID }).p).toEqual({ kind: 'not-resumed', why: LINE_HELD_WHY })
    expect(t.writes).toEqual([])
    expect(t.sentPrompts).toEqual([])
  })
})

// The OS's word on whether agy's process is gone (shellAlone.ts) has the last say here as in the
// account switch: the box it leaves on the screen proves nothing, and its goodbye can come at the
// start of its teardown or only at the end.
describe('exit: the OS has the last word on whether agy is gone', () => {
  it('waits out agy\'s teardown before it calls the exit done, and still reads the conversation', async () => {
    // The shell marks its prompts: agy's /exit needs its line entered at one (HOLD-C R5 H5-1W/U (b)).
    const t = new FakeTerminal(agy({ reports: true, os: 'tells', teardownMs: 7000 }))
    expect(await step(t, {}).p).toEqual({ kind: 'exited', conversationId: ID })
    expect(t.clock).toBeGreaterThanOrEqual(7000)
    expect(t.writes).toEqual(['/exit', '\r'])
  })

  it('waits on past the screen\'s 8 s for a goodbye that comes only at the end of a slow teardown', async () => {
    const t = new FakeTerminal(agy({ reports: true, os: 'tells', teardownMs: 12_000, hintAfterTeardown: true }))
    expect(await step(t, {}).p).toEqual({ kind: 'exited', conversationId: ID })
    // ...where without the OS nothing is typed at all: agy's box on the screen authorizes no /exit (HOLD-C R3, H3-1).
    const blind = new FakeTerminal(agy({ reports: false, os: 'none', teardownMs: 12_000, hintAfterTeardown: true }))
    expect(await step(blind, {}).p).toEqual({ kind: 'unknown-exit' })
    expect(blind.writes).toEqual([])
  })

  it('types no /exit to an agy the OS says is gone, though its last frame is still on the screen', async () => {
    const t = new FakeTerminal(agy({ start: 'gone-quiet', reports: false, os: 'tells' }))
    expect(await step(t, {}).p).toEqual({ kind: 'exited', conversationId: null, alreadyGone: true })
    expect(t.writes).toEqual([])
  })

  it('asks the OS before it takes the user\'s word: a program the OS sees vetoes assumeExited (HOLD-C R3, H3-3)', async () => {
    const t = new FakeTerminal(agy({ start: 'gone-hint', os: 'tells' }))
    expect(await step(t, { assumeExited: true }).p).toEqual({ kind: 'exited', conversationId: ID })
    expect(t.osAsked).toBeGreaterThan(0)
  })
})
describe('shownEmail: what agy\'s header shows, for display only', () => {
  it('reads an address in the first rows, and nothing below them', () => {
    expect(shownEmail(['  Antigravity CLI', '  someone@example.co.uk (Google AI Pro)'])).toBe('someone@example.co.uk')
    expect(shownEmail([...Array(10).fill(''), 'late@example.test'])).toBeNull()
    expect(shownEmail(['no address here'])).toBeNull()
  })
})

describe('what agy was started with comes back with it (carryForSwitch)', () => {
  it('resumes with the terminal\'s model and its other options, as it was started', async () => {
    const t = new FakeTerminal(agy({ launch: 'agy --model gemini-4-argon --add-dir ../lib' }))
    expect(await step(t, {}).p).toEqual({ kind: 'exited', conversationId: ID })
    t.writes.length = 0
    const out = await step(t, { step: 'resume', conversationId: ID }).p
    expect(out.kind).toBe('resumed')
    expect(t.ran).toContain(`agy --model gemini-4-argon --add-dir ../lib --conversation=${ID}`)
  })

  it('records the line it typed as the start, so the next switch repeats the same options', async () => {
    const t = new FakeTerminal(agy({ launch: 'agy --model gemini-4-argon' }))
    await step(t, {}).p
    const { p, recorded } = step(t, { step: 'resume', conversationId: ID })
    await p
    expect(recorded).toContainEqual({ start: { at: expect.any(Number), commands: [`agy --model gemini-4-argon --conversation=${ID}`] } })
  })

  it('refuses a start it cannot repeat before it exits agy: nothing is typed', async () => {
    const t = new FakeTerminal(agy({ launch: 'agy "summarize the repo"' }))
    const out = await step(t, {}).p
    expect(out.kind).toBe('refused')
    expect((out as { why: string }).why).toMatch(/^agy was started with options it cannot repeat/)
    expect(t.writes).toEqual([])
    expect(relaunchLockReason('t1', t.clock)).toBeNull()
  })

  it('refuses at the resume too, when the start it knows is one it cannot repeat, and types nothing', async () => {
    const t = new FakeTerminal(agy({ launch: 'agy --model gemini-4-argon' }))
    await step(t, {}).p
    t.writes.length = 0
    const out = await runAgyStep(
      { terminalId: 't1', targetId: 'g2', shellType: 'gitbash', step: 'resume', conversationId: ID },
      { io: t.io(), start: { at: t.launchedAt, commands: ['agy "a prompt"'] }, env: {}, record: () => undefined },
    )
    expect(out.kind).toBe('refused')
    expect(t.writes).toEqual([])
  })
})

describe('agy: the terminal is held for every key a step types', () => {
  it('holds it at each write of the exit step and of the resume step, and lets it go after', async () => {
    const t = new FakeTerminal(agy())
    const heldAt: Array<string | null> = []
    const io = t.io()
    const write = io.write
    io.write = (id: string, data: string) => { heldAt.push(relaunchLockReason(id, io.now())); write(id, data) }
    const exit = await runAgyStep(
      { terminalId: 't1', targetId: 'g2', shellType: 'gitbash', step: 'exit' },
      { io, start: { at: t.launchedAt, commands: [t.launchLine()] }, env: {}, record: () => undefined },
    )
    expect(exit.kind).toBe('exited')
    expect(heldAt.length).toBeGreaterThan(0)
    expect(heldAt.every((r) => r !== null)).toBe(true)
    expect(relaunchLockReason('t1', io.now())).toBeNull()
    heldAt.length = 0
    const resume = await runAgyStep(
      { terminalId: 't1', targetId: 'g2', shellType: 'gitbash', step: 'resume', conversationId: ID },
      { io, start: { at: t.launchedAt, commands: [t.launchLine()] }, env: {}, record: () => undefined },
    )
    expect(resume.kind).toBe('resumed')
    expect(heldAt.length).toBeGreaterThan(0)
    expect(heldAt.every((r) => r !== null)).toBe(true)
    expect(relaunchLockReason('t1', io.now())).toBeNull()
  })

  it('refuses a step while another holds the terminal, typing nothing', async () => {
    const t = new FakeTerminal(agy())
    locks.set('t1', { until: t.clock + 60_000, kind: 'account' })
    const out = await runAgyStep(
      { terminalId: 't1', targetId: 'g2', shellType: 'gitbash', step: 'exit' },
      { io: t.io(), start: { at: t.launchedAt, commands: [t.launchLine()] }, env: {}, record: () => undefined },
    )
    expect(out).toEqual({ kind: 'refused', why: 'a switch is already running in this terminal' })
    expect(t.writes).toEqual([])
  })

  it('waits for a prompt being sent, and refuses with its words once it outlives its time, typing nothing (H5-4)', async () => {
    const t = new FakeTerminal(agy())
    const send = Symbol('submit')
    locks.set('t1', { until: t.clock + 2 * POLL_MS, kind: 'submit', owner: send })
    const out = await step(t, {}).p
    expect(out).toEqual({ kind: 'refused', why: RELAUNCH_HELD.submit })
    expect(t.writes).toEqual([])
    expect(locks.get('t1')!.owner).toBe(send)
  })
})

describe('agy: the step\'s deadline (H5-4, H5-6)', () => {
  afterEach(() => vi.useRealTimers())

  async function exited(): Promise<FakeTerminal> {
    const t = new FakeTerminal(agy())
    await step(t, {}).p
    t.writes.length = 0
    return t
  }

  it('an OS answer that outlives the lock: no key typed, so the outcome is unknown, and the lease is let go', async () => {
    const t = await exited()
    vi.useFakeTimers()
    const io = t.io()
    io.inputHolder = () => new Promise(() => {})
    const run = runAgyStep({ terminalId: 't1', targetId: 'g2', shellType: 'gitbash', step: 'resume', conversationId: ID },
      { io, start: { at: t.launchedAt, commands: [t.launchLine()] }, env: {}, record: () => undefined })
    await vi.advanceTimersByTimeAsync(LOCK_MS)
    expect(await run).toEqual({ kind: 'unknown-exit' })
    expect(t.writes).toEqual([])
    expect(locks.get('t1')).toBeUndefined()
  })

  it('a key typed, then the deadline: the step\'s own outcome, never "as you left it"', async () => {
    const t = new FakeTerminal(agy())
    vi.useFakeTimers()
    const io = t.io()
    const holder = io.inputHolder!
    let asks = 0
    // The OS answers for the first key (its bracketed pair), then never again.
    io.inputHolder = (id) => (++asks <= 2 ? holder(id) : new Promise(() => {}))
    const run = runAgyStep({ terminalId: 't1', targetId: 'g2', shellType: 'gitbash', step: 'exit' },
      { io, start: { at: t.launchedAt, commands: [t.launchLine()], seenUpAt: 0 }, env: {}, record: () => undefined })
    await vi.advanceTimersByTimeAsync(LOCK_MS)
    const out = await run
    expect(t.writes.length).toBeGreaterThan(0)
    expect(out).toEqual({ kind: 'not-exited', why: 'agy didn\'t confirm it exited, so Termpolis typed nothing more' })
    expect(locks.get('t1')).toBeUndefined()
  })

  it('a resume the gate refuses with no key typed, the OS unable to answer after: unknown, not "agy is running"', async () => {
    const t = await exited()
    const io = t.io()
    io.inputHolder = () => Promise.reject(new Error('the OS could not be asked'))
    const out = await runAgyStep({ terminalId: 't1', targetId: 'g2', shellType: 'gitbash', step: 'resume', conversationId: ID },
      { io, start: { at: t.launchedAt, commands: [t.launchLine()] }, env: {}, record: () => undefined })
    expect(out).toEqual({ kind: 'unknown-exit', refusal: 'no-os' })
    expect(t.writes).toEqual([])
  })
})

// SW3-2, MODELS-R3-2: the resume step types the conversation's line after minutes of sign-in, in a terminal anything may have happened to.
// Where agy runs again (the user started it by hand), a sacrificial Enter submits the draft in its box and Esc declines a dialog of its
// own, so the receiver of a key is not taken to be the shell until the first part of the line shows there.
describe('resume: no key goes to an agy that may be running in the terminal before the line shows at the shell (SW3-2)', () => {
  const DRAFT = 'delete the build folder and push'

  describe.each([['powershell'], ['cmd'], ['posix']] as const)('(%s)', (family) => {
    // HOLD-C R4 (H4-1) and 1.63.4: the shell's line is not proven empty (the launch line's Enter had no prompt after it, the agent
    // took it), so no key at all goes out, the first part of the line included. In cmd the gate refuses every key, the lasting
    // reason the card says, so a held line is not said there.
    it('submits no draft of a live agy, and types nothing into its box: the shell\'s line is not proven empty (1.63.4)', async () => {
      const t = new FakeTerminal(agy({ family }))
      t.box = DRAFT
      const out = await step(t, { step: 'resume', conversationId: ID, shellType: family === 'posix' ? 'gitbash' : family }).p
      expect(out).toEqual({ kind: 'not-resumed', why: family === 'cmd' ? `agy is running in this terminal again. ${CMD_UNSUPPORTED}` : LINE_HELD_WHY })
      expect(t.sentPrompts).toEqual([])
      expect(t.writes).toEqual([])
      expect(t.box).toBe(DRAFT)
      // With no OS to ask either, still nothing is typed: the line is held all the same, and cmd still gets no key.
      const blind = new FakeTerminal(agy({ family, os: 'none' }))
      blind.box = DRAFT
      expect(await step(blind, { step: 'resume', conversationId: ID, shellType: family === 'posix' ? 'gitbash' : family }).p).toEqual(
        family === 'cmd' ? { kind: 'unknown-exit', refusal: 'cmd-unsupported' } : { kind: 'not-resumed', why: LINE_HELD_WHY },
      )
      expect(blind.writes).toEqual([])
      expect(blind.box).toBe(DRAFT)
    })

    it('declines no dialog of a live agy with Esc: a question it asks stays unanswered', async () => {
      const t = new FakeTerminal(agy({ family, start: 'question', exit: 'no-echo' }))
      const out = await step(t, { step: 'resume', conversationId: ID, shellType: family === 'posix' ? 'gitbash' : family }).p
      expect(out.kind).toBe('not-resumed')
      expect(t.agentState).toBe('question')
      expect(t.writes).not.toContain('\x1b')
      expect(t.writes).not.toContain('\r')
      expect(t.sentPrompts).toEqual([])
    })

    it('still resumes where the shell is back: the first part shows there, is taken back with Backspaces, and the line typed from the start', async () => {
      const t = new FakeTerminal(agy({ family }))
      await step(t, { shellType: family === 'posix' ? 'gitbash' : family }).p
      t.writes.length = 0
      const out = await step(t, { step: 'resume', conversationId: ID, shellType: family === 'posix' ? 'gitbash' : family }).p
      // cmd gets no key at all (HOLD-C R7 H7-3), and the card says so.
      if (family === 'cmd') {
        expect(out).toMatchObject({ kind: 'not-resumed', why: expect.stringContaining(CMD_UNSUPPORTED) })
        expect(t.writes).toEqual([])
        return
      }
      expect(out).toMatchObject({ kind: 'resumed', fresh: false, conversationId: ID })
      expect(t.ran).toContain(`agy --conversation=${ID}`)
      expect(t.writes[0]).toHaveLength(16)
      expect(t.writes[1]).toBe('\x7f'.repeat(16))
      expect(t.writes).not.toContain('\x1b')
    })
  })
})

// MODELS-R3-4: Claude Code's and Codex's switch hand every wait the lock it holds the terminal under; agy's resume step did not, so a
// very slow shell's typing could outlast the lock and leave the terminal free while a line was half typed.
describe('resume: no wait outlasts the lock the step holds the terminal under (MODELS-R3-4)', () => {
  const LINE = `agy --conversation=${ID}`
  const PROBE = LINE.slice(0, 16)
  const REST = LINE.slice(16)

  /** A shell that reports nothing, reads at once and draws what it was sent late, setting its title every 4 s meanwhile (output that draws
   *  nothing on the line, which must end with what was typed, HOLD-C R6 H6-3): the first part
   *  `probeMs[0]` after it was typed (the probe-first look at where it lands) and `probeMs[1]` the second time (the ordinary steps), and
   *  the rest `restMs` after that (never, when it is Infinity). agy itself never comes back. */
  function slowest(probeMs: [number, number], restMs: number) {
    let now = 0
    // The shell's own verified prompt mark (HOLD-C R4, H4-3), and an OS that sees only the shell: the gate's word for each key.
    let raw = `me@host MINGW64 /c/repo\r\n$ ${HOOKED_MARK}`
    let probes = 0
    // What the line shows of what was typed since its prompt. A take-back (a Backspace for each character, 1.63.4) is read in turn,
    // after any echo still to be drawn, and takes that many characters off the line, as readline does; the gate counts on it.
    let shown = 0
    const later: Array<{ at: number; text: string; typed?: true; back?: number }> = []
    const settle = (): void => {
      later.sort((a, b) => a.at - b.at)
      while (later.length > 0 && later[0].at <= now) {
        const l = later.shift()!
        if (l.back !== undefined) {
          const n = Math.min(l.back, shown)
          raw += '\b'.repeat(n) + '\x1b[K'
          shown -= n
          continue
        }
        raw += l.text
        shown = l.typed ? shown + l.text.length : l.text.includes(HOOKED_MARK) ? 0 : shown
      }
    }
    const echo = (d: string, after: number): void => {
      for (let t = 4000; t < after && t < 200_000; t += 4000) later.push({ at: now + t, text: '\x1b]0;.\x07' })
      if (after !== Infinity) later.push({ at: now + after, text: d, typed: true })
    }
    const io: SwitchIO = {
      lastWrite: () => null,
      output: () => { settle(); return { raw, end: raw.length } },
      outputFrom: (_id, from) => { settle(); return raw.slice(Math.min(from, raw.length)) },
      end: () => { settle(); return raw.length },
      size: () => ({ cols: 120, rows: 30 }),
      write: (_id, d) => {
        settle()
        if (d === '\r') later.push({ at: now + 30, text: `\r\n$ ${HOOKED_MARK}` })
        else if (/^\x7f+$/.test(d)) later.push({ at: Math.max(now, ...later.filter((l) => l.typed).map((l) => l.at)), text: '', back: d.length })
        else if (d === PROBE) echo(d, probeMs[Math.min(probes++, 1)])
        else if (d === REST) echo(d, restMs)
      },
      sleep: async (ms) => { now += ms },
      now: () => now,
      shellAlone: async () => true,
      inputHolder: async () => ({ shell: true }),
    }
    return { io, clock: () => now }
  }

  const resume = (s: ReturnType<typeof slowest>) => runAgyStep(
    { terminalId: 't1', targetId: 'g2', shellType: 'gitbash', step: 'resume', conversationId: ID },
    { io: s.io, env: {}, record: () => undefined },
  )

  it('ends the typing at the lock, not after it, and lets the terminal go', async () => {
    const s = slowest([5000, 29_000], Infinity)
    expect(await resume(s)).toEqual({ kind: 'not-resumed', why: `the line never showed in the terminal, so nothing was entered. ${SCREEN_MISMATCH}. Termpolis left this typed and not entered: "${LINE}". Remove it before you type there` })
    expect(s.clock()).toBeLessThanOrEqual(LOCK_MS)
    expect(relaunchLockReason('t1', s.clock())).toBeNull()
  })

  it('ends the wait for agy at the lock too, though the Enter went in late: 30 s after it would be past it', async () => {
    // The first look shows the first part 5 s in (the shell is at its prompt), the ordinary steps then take 29 s to show it and 62 s more
    // to show the rest: the Enter at about 98 s, and 30 s after it is 128 s, past the lock.
    const s = slowest([5000, 29_000], 62_000)
    expect(await resume(s)).toEqual({ kind: 'not-resumed', why: 'agy didn\'t come back within 30 seconds' })
    expect(s.clock()).toBeGreaterThan(97_000)
    expect(s.clock()).toBeLessThanOrEqual(LOCK_MS)
    expect(relaunchLockReason('t1', s.clock())).toBeNull()
  })
})

// HOLD-C R1 F2: a record of agy typed over an agent never seen ended (limitLook.ts noteEnteredLine): the line may have gone into the agent
// before, so the exit step types nothing without the user's word, and with it names no conversation, not even a hint's on screen.
describe('exit: a record typed over one never seen ended (HOLD-C R1 F2)', () => {
  it('types nothing without the user\'s word, and with it names no conversation', async () => {
    const t = new FakeTerminal(agy({ start: 'gone-hint' }))
    const over = { at: t.launchedAt, commands: ['agy'], unsure: true as const, overUnended: true as const }
    const run = (req: Partial<AgyStepRequest>) => runAgyStep({ terminalId: 't1', targetId: 'g2', shellType: 'gitbash', step: 'exit', ...req }, { io: t.io(), start: over, env: {}, record: () => {} })
    expect(await run({})).toEqual({ kind: 'unknown-exit' })
    expect(t.writes).toEqual([])
    expect(await run({ assumeExited: true })).toEqual({ kind: 'exited', conversationId: null })
  })
})
