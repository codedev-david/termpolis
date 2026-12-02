// MACTYPE: the echo nudge (src/renderer/src/lib/echoNudge.ts), with the installed @xterm/xterm.
//
// xterm 5.5.0 parses a write synchronously only when it is the first write after user input: a one-shot flag
// (WriteBuffer._didUserInput, set by CoreService.onUserInput). Any other write waits behind setTimeout, which
// Blink holds until the next frame. When the echo of key 1 is written after key 2's keydown, that echo spends
// the flag key 2 set, and key 2's own echo waits for a timer. The nudge gives each real key back its one
// synchronous parse.

import { describe, it, expect, vi, afterEach } from 'vitest'
import { Terminal } from '@xterm/xterm'
import { createEchoNudge, readUserInputHook, NUDGE_MAX_CHARS, NUDGE_WINDOW_MS } from '../../src/renderer/src/lib/echoNudge'

const terms: Terminal[] = []

afterEach(() => {
  for (const t of terms.splice(0)) t.dispose()
  vi.useRealTimers()
  window.localStorage.removeItem('termpolis.echoNudge')
  delete (globalThis as { termpolisTestFlags?: unknown }).termpolisTestFlags
  delete (window as unknown as { __termpolis_echo_nudge?: unknown }).__termpolis_echo_nudge
  delete (window as unknown as { __termpolis_echo_nudge_outcomes?: unknown }).__termpolis_echo_nudge_outcomes
})

/** A real xterm (not opened: parsing needs no DOM) and a nudge wired the way TerminalPane wires it. */
function rig() {
  vi.useFakeTimers()
  const term = new Terminal({ cols: 80, rows: 24, allowProposedApi: true })
  terms.push(term)
  let t = 1_000
  const nudge = createEchoNudge(term, { now: () => t, isTrusted: () => true, enabled: () => true })
  term.onData((d) => nudge.data(d))
  /** A real key: the pane's key handler hands the keydown on, then xterm sends the key as user input. */
  const key = (ch: string): void => {
    nudge.keyDown(new KeyboardEvent('keydown', { key: ch }))
    term.input(ch, true)
  }
  /** The pane's live-output write. */
  const write = (chunk: string, nudged = true): ReturnType<typeof vi.fn> => {
    const cb = vi.fn()
    if (nudged) nudge.beforeWrite(chunk)
    term.write(chunk, cb)
    return cb
  }
  return { term, nudge, key, write, advance: (ms: number) => { t += ms } }
}

describe('echoNudge: the second key of an overlap is parsed at once (MACTYPE red test)', () => {
  it('CONTROL: without the nudge, echo 2 waits for a timer tick (the mechanism this fixes)', () => {
    const r = rig()
    r.key('1')
    r.key('2') // key 2 goes down before echo 1 is written
    const cb1 = r.write('1', false)
    expect(cb1).toHaveBeenCalledTimes(1) // the first write after user input: parsed synchronously
    const cb2 = r.write('2', false)
    expect(cb2).not.toHaveBeenCalled() // the flag went to echo 1: echo 2 is behind setTimeout
    vi.advanceTimersByTime(0)
    expect(cb2).toHaveBeenCalledTimes(1)
  })

  it('with the nudge, echo 2 is parsed synchronously, before any timer tick', () => {
    const r = rig()
    r.key('1')
    r.key('2')
    const cb1 = r.write('1')
    expect(cb1).toHaveBeenCalledTimes(1)
    const cb2 = r.write('2')
    expect(cb2).toHaveBeenCalledTimes(1)
    expect(r.nudge.calls).toBe(2)
  })

  it('with the nudge, a third write for two keys still waits for its timer', () => {
    const r = rig()
    r.key('1')
    r.key('2')
    r.write('1')
    r.write('2')
    const cb3 = r.write('3')
    expect(cb3).not.toHaveBeenCalled()
    vi.advanceTimersByTime(0)
    expect(cb3).toHaveBeenCalledTimes(1)
  })
})

describe('echoNudge: the real xterm still has the hook this uses', () => {
  it('@xterm/xterm: _core._writeBuffer.handleUserInput exists, and after it the next write parses synchronously', () => {
    vi.useFakeTimers()
    const term = new Terminal({ cols: 80, rows: 24, allowProposedApi: true })
    terms.push(term)
    const buffer = (term as unknown as { _core: { _writeBuffer: { handleUserInput: unknown } } })._core._writeBuffer
    expect(typeof buffer.handleUserInput).toBe('function')
    const plain = vi.fn()
    term.write('a', plain)
    expect(plain).not.toHaveBeenCalled() // CONTROL: a write with no user input before it waits for a timer
    vi.advanceTimersByTime(0)
    expect(plain).toHaveBeenCalledTimes(1)
    const hook = readUserInputHook(term)
    expect(hook).not.toBeNull()
    hook!()
    const nudged = vi.fn()
    term.write('b', nudged)
    expect(nudged).toHaveBeenCalledTimes(1)
  })

  it('NEGATIVE CONTROL: anything without that exact hook reads as null, and a throwing field is not a crash', () => {
    const hostile = {
      get _core(): never {
        throw new Error('no')
      },
    }
    const cases: unknown[] = [
      null,
      undefined,
      42,
      {},
      { _core: {} },
      { _core: { _writeBuffer: {} } },
      { _core: { _writeBuffer: { handleUserInput: 1 } } },
      hostile,
    ]
    for (const c of cases) expect(readUserInputHook(c)).toBeNull()
  })
})

/** A term whose hook only counts; it must be called on its buffer. */
function fakeTerm(onCall?: () => void) {
  const buffer = {
    calls: 0,
    handleUserInput(this: { calls: number }): void {
      if (onCall) onCall()
      this.calls++
    },
  }
  return { _core: { _writeBuffer: buffer }, buffer }
}

/** A nudge on a fake term, with a clock the test sets. */
function rule(opts: { hook?: () => void; term?: unknown } = {}) {
  const ft = fakeTerm(opts.hook)
  let t = 10_000
  const nudge = createEchoNudge(opts.term ?? ft, { now: () => t, isTrusted: () => true, enabled: () => true })
  const down = (ch = 'a'): void => nudge.keyDown(new KeyboardEvent('keydown', { key: ch }))
  const key = (ch = 'a'): void => {
    down(ch)
    nudge.data(ch)
  }
  return { nudge, key, down, calls: () => ft.buffer.calls, at: (ms: number) => { t = ms } }
}

describe('echoNudge: one synchronous parse per real key, and only for a small chunk soon after it', () => {
  it('a key earns one nudge: the first small write spends it, the second does not get one', () => {
    const r = rule()
    r.key()
    r.nudge.beforeWrite('a')
    r.nudge.beforeWrite('b')
    expect(r.calls()).toBe(1)
    expect(r.nudge.calls).toBe(1)
  })

  it('no key, no nudge', () => {
    const r = rule()
    r.nudge.beforeWrite('a')
    expect(r.calls()).toBe(0)
  })

  it('two keys in a row earn two', () => {
    const r = rule()
    r.key('1')
    r.key('2')
    r.nudge.beforeWrite('1')
    r.nudge.beforeWrite('2')
    r.nudge.beforeWrite('3')
    expect(r.calls()).toBe(2)
  })

  it(`a chunk of ${NUDGE_MAX_CHARS} chars is nudged; one of ${NUDGE_MAX_CHARS + 1} is not, and keeps the credit for the next`, () => {
    expect(NUDGE_MAX_CHARS).toBe(256)
    const r = rule()
    r.key()
    r.nudge.beforeWrite('x'.repeat(NUDGE_MAX_CHARS + 1))
    expect(r.calls()).toBe(0)
    r.nudge.beforeWrite('x'.repeat(NUDGE_MAX_CHARS))
    expect(r.calls()).toBe(1)
  })

  it(`a write ${NUDGE_WINDOW_MS} ms after the key is nudged; ${NUDGE_WINDOW_MS + 1} ms after is not`, () => {
    expect(NUDGE_WINDOW_MS).toBe(250)
    for (const [gap, want] of [[NUDGE_WINDOW_MS, 1], [NUDGE_WINDOW_MS + 1, 0]] as const) {
      const r = rule()
      r.at(0)
      r.key()
      r.at(gap)
      r.nudge.beforeWrite('a')
      expect(r.calls(), `gap ${gap}`).toBe(want)
    }
  })

  it(`data ${NUDGE_WINDOW_MS} ms after its keydown earns a credit; ${NUDGE_WINDOW_MS + 1} ms after does not`, () => {
    for (const [gap, want] of [[NUDGE_WINDOW_MS, 1], [NUDGE_WINDOW_MS + 1, 0]] as const) {
      const r = rule()
      r.at(0)
      r.down()
      r.at(gap)
      r.nudge.data('a')
      r.nudge.beforeWrite('a')
      expect(r.calls(), `gap ${gap}`).toBe(want)
    }
  })

  it(`credits older than ${NUDGE_WINDOW_MS} ms are gone: a key after that starts the count at one`, () => {
    const r = rule()
    r.at(0)
    r.key()
    r.at(NUDGE_WINDOW_MS + 1)
    r.key()
    for (let i = 0; i < 3; i++) r.nudge.beforeWrite('a')
    expect(r.calls()).toBe(1)
  })

  it(`two keys exactly ${NUDGE_WINDOW_MS} ms apart keep both credits`, () => {
    const r = rule()
    r.at(0)
    r.key()
    r.at(NUDGE_WINDOW_MS)
    r.key()
    for (let i = 0; i < 3; i++) r.nudge.beforeWrite('a')
    expect(r.calls()).toBe(2)
  })

  it('a credit that ran out is not spent by a late write, and the next key starts again at one', () => {
    const r = rule()
    r.at(0)
    r.key()
    r.key()
    r.at(NUDGE_WINDOW_MS + 1)
    r.nudge.beforeWrite('a')
    expect(r.calls()).toBe(0)
    r.key()
    for (let i = 0; i < 3; i++) r.nudge.beforeWrite('a')
    expect(r.calls()).toBe(1)
  })

  it('one keydown earns one credit, however much data follows it', () => {
    const r = rule()
    r.down()
    r.nudge.data('a')
    r.nudge.data('b')
    for (let i = 0; i < 3; i++) r.nudge.beforeWrite('a')
    expect(r.calls()).toBe(1)
  })

  it('data with no keydown in front of it (a paste) earns nothing', () => {
    const r = rule()
    r.nudge.data('pasted text')
    r.nudge.beforeWrite('pasted text')
    expect(r.calls()).toBe(0)
  })

  it('a terminal reply after a keydown earns nothing, and leaves the keydown for its own data', () => {
    const r = rule()
    r.down()
    r.nudge.data('\u001b[I') // a focus report: xterm answering, not the user
    r.nudge.beforeWrite('x')
    expect(r.calls()).toBe(0)
    r.nudge.data('a')
    r.nudge.beforeWrite('a')
    expect(r.calls()).toBe(1)
  })

  it('a keyup earns nothing', () => {
    const r = rule()
    r.nudge.keyDown(new KeyboardEvent('keyup', { key: 'a' }))
    r.nudge.data('a')
    r.nudge.beforeWrite('a')
    expect(r.calls()).toBe(0)
  })

  it.each(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock'])('a %s keydown by itself earns nothing', (k) => {
    const r = rule()
    r.down(k)
    r.nudge.data('a')
    r.nudge.beforeWrite('a')
    expect(r.calls()).toBe(0)
  })

  it('a key that is not a modifier, with a modifier held (Ctrl+C), earns one', () => {
    const r = rule()
    r.nudge.keyDown(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true }))
    r.nudge.data('\u0003')
    r.nudge.beforeWrite('^C')
    expect(r.calls()).toBe(1)
  })

  it('by default only a trusted event counts: a synthetic KeyboardEvent earns nothing', () => {
    const ft = fakeTerm()
    const nudge = createEchoNudge(ft, { now: () => 0, enabled: () => true })
    const e = new KeyboardEvent('keydown', { key: 'a' })
    expect(e.isTrusted).toBe(false)
    nudge.keyDown(e)
    nudge.data('a')
    nudge.beforeWrite('a')
    expect(ft.buffer.calls).toBe(0)
  })

  it('the trust check gets the event itself', () => {
    const ft = fakeTerm()
    const seen: KeyboardEvent[] = []
    const nudge = createEchoNudge(ft, { now: () => 0, enabled: () => true, isTrusted: (e) => (seen.push(e), false) })
    const e = new KeyboardEvent('keydown', { key: 'a' })
    nudge.keyDown(e)
    nudge.data('a')
    nudge.beforeWrite('a')
    expect(seen).toEqual([e])
    expect(ft.buffer.calls).toBe(0)
  })

  it('by default the clock is performance.now and the switch is on: a key and its echo at once are nudged', () => {
    const ft = fakeTerm()
    const nudge = createEchoNudge(ft, { isTrusted: () => true })
    nudge.keyDown(new KeyboardEvent('keydown', { key: 'a' }))
    nudge.data('a')
    nudge.beforeWrite('a')
    expect(ft.buffer.calls).toBe(1)
  })

  it('by default the clock really is performance.now: a write 251 ms after the key gets no nudge, one 250 ms after does', () => {
    let t = 1_000
    const spy = vi.spyOn(performance, 'now').mockImplementation(() => t)
    try {
      const late = fakeTerm()
      const n1 = createEchoNudge(late, { isTrusted: () => true })
      n1.keyDown(new KeyboardEvent('keydown', { key: 'a' }))
      n1.data('a')
      t = 1_251
      n1.beforeWrite('a')
      expect(late.buffer.calls).toBe(0)
      t = 2_000
      const onTime = fakeTerm()
      const n2 = createEchoNudge(onTime, { isTrusted: () => true })
      n2.keyDown(new KeyboardEvent('keydown', { key: 'a' }))
      n2.data('a')
      t = 2_250
      n2.beforeWrite('a')
      expect(onTime.buffer.calls).toBe(1)
    } finally {
      spy.mockRestore()
    }
  })

  it("the switch: localStorage 'termpolis.echoNudge' = '0' stops it, read at each write, and the credit waits", () => {
    const ft = fakeTerm()
    const nudge = createEchoNudge(ft, { now: () => 0, isTrusted: () => true })
    nudge.keyDown(new KeyboardEvent('keydown', { key: 'a' }))
    nudge.data('a')
    window.localStorage.setItem('termpolis.echoNudge', '0')
    nudge.beforeWrite('a')
    expect(ft.buffer.calls).toBe(0)
    window.localStorage.removeItem('termpolis.echoNudge')
    nudge.beforeWrite('a')
    expect(ft.buffer.calls).toBe(1)
  })

  it('a term with no hook: nothing is thrown, and the credit counts as missing, not as a call or a failure', () => {
    const r = rule({ term: {} })
    r.nudge.beforeWrite('a') // no credit: no outcome at all
    expect([r.nudge.calls, r.nudge.missing, r.nudge.failed]).toEqual([0, 0, 0])
    r.key()
    expect(() => r.nudge.beforeWrite('a')).not.toThrow()
    expect([r.nudge.calls, r.nudge.missing, r.nudge.failed]).toEqual([0, 1, 0])
  })

  it('a hook that throws: nothing is thrown, and it counts as failed, not as a call', () => {
    const r = rule({
      hook: () => {
        throw new Error('moved')
      },
    })
    r.key()
    expect(() => r.nudge.beforeWrite('a')).not.toThrow()
    expect([r.nudge.calls, r.nudge.missing, r.nudge.failed]).toEqual([0, 0, 1])
  })

  it('a hook that runs counts as a call only', () => {
    const r = rule()
    r.key()
    r.nudge.beforeWrite('a')
    expect([r.nudge.calls, r.nudge.missing, r.nudge.failed]).toEqual([1, 0, 0])
  })

  it('NEGATIVE CONTROL: with the e2e flag off (a normal run), the counter is never put on window', () => {
    const w = window as unknown as { __termpolis_echo_nudge?: unknown }
    delete w.__termpolis_echo_nudge
    ;(globalThis as { termpolisTestFlags?: unknown }).termpolisTestFlags = { agents: false, timing: false, promptTrace: false, worldProbe: false, echoNudgeProbe: false, worldHang: false }
    const r = rule()
    r.key()
    r.nudge.beforeWrite('a')
    expect(r.nudge.calls).toBe(1)
    expect('__termpolis_echo_nudge' in window).toBe(false)
    expect('__termpolis_echo_nudge_outcomes' in window).toBe(false)
    delete (globalThis as { termpolisTestFlags?: unknown }).termpolisTestFlags
    rule() // and with no flags at all (no bridge, no env), neither
    expect('__termpolis_echo_nudge' in window).toBe(false)
    expect('__termpolis_echo_nudge_outcomes' in window).toBe(false)
  })

  it('window.__termpolis_echo_nudge() counts the nudges of every pane, under the e2e flag', () => {
    ;(globalThis as { termpolisTestFlags?: unknown }).termpolisTestFlags = { echoNudgeProbe: true }
    const a = rule()
    const b = rule()
    const total = (): number => (window as unknown as { __termpolis_echo_nudge: () => number }).__termpolis_echo_nudge()
    const before = total()
    a.key()
    a.nudge.beforeWrite('a')
    b.key()
    b.nudge.beforeWrite('b')
    expect(total() - before).toBe(2)
    expect(a.nudge.calls).toBe(1)
    expect(b.nudge.calls).toBe(1)
  })

  it('window.__termpolis_echo_nudge_outcomes() keeps calls, missing and failed apart across panes, under the e2e flag', () => {
    ;(globalThis as { termpolisTestFlags?: unknown }).termpolisTestFlags = { echoNudgeProbe: true }
    type O = { calls: number; missing: number; failed: number }
    const ok = rule()
    const none = rule({ term: {} })
    const bad = rule({
      hook: () => {
        throw new Error('changed')
      },
    })
    const w = window as unknown as { __termpolis_echo_nudge: () => number; __termpolis_echo_nudge_outcomes: () => O }
    const before = w.__termpolis_echo_nudge_outcomes()
    for (const r of [ok, none, bad]) {
      r.key()
      r.nudge.beforeWrite('a')
    }
    none.key()
    none.nudge.beforeWrite('b')
    const after = w.__termpolis_echo_nudge_outcomes()
    expect({ calls: after.calls - before.calls, missing: after.missing - before.missing, failed: after.failed - before.failed }).toEqual({
      calls: 1,
      missing: 2,
      failed: 1,
    })
    expect(w.__termpolis_echo_nudge()).toBe(after.calls)
    after.calls = -1 // a copy: the reader cannot change the counts
    expect(w.__termpolis_echo_nudge_outcomes().calls).toBe(before.calls + 1)
  })
})
