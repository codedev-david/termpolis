// v1.64.6 on MODELHOME: a model picked in a Claude pane's Model menu runs through the proxy, with no restart, when
// the proxy can do it (messageRouter.pickModel). The pick is the pane's home, as after a restart on it.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  _resetMessageRouterForTests, configureRouter, setRouterMode, registerTerminal, forgetTerminal, setTerminalHome,
  pickModel, noteProxyResult, routePrompt, type RouterDeps,
} from '../../src/main/messageRouter'
import type { ClassifyResult } from '../../src/main/routerModel'

const vote = (label: string, confidence = 0.9): ClassifyResult => ({ cls: { label, confidence, topSim: 0.9 }, ms: 3 }) as ClassifyResult
function deps(over: Partial<RouterDeps> = {}) {
  const d = {
    classify: vi.fn(async () => vote('haiku')),
    setRoute: vi.fn(),
    setAgentRoute: vi.fn(),
    setPick: vi.fn(),
    pinRefused: vi.fn(),
    notify: vi.fn(),
    now: () => 1_000_000,
    ...over,
  }
  configureRouter(d as RouterDeps)
  return d
}
const seen = (terminal: string, model: string, extra: Record<string, unknown> = {}) =>
  noteProxyResult({ terminal, main: true, model, usage: { input_tokens: 10, cache_read_input_tokens: 20_000 }, ...extra }, 1_000_000)
const QUICK = 'what does git stash pop do'

describe('messageRouter.pickModel', () => {
  beforeEach(() => _resetMessageRouterForTests())

  it('cannot without a proxy to pick with, a ready proxy, a valid id or a pickable model', () => {
    registerTerminal('t1', false)
    seen('t1', 'opus')
    expect(pickModel('t1', 'sonnet', true)).toBe(false) // no deps
    const d = deps({ setPick: undefined })
    seen('t1', 'opus')
    expect(pickModel('t1', 'sonnet', true)).toBe(false)
    const e = deps()
    seen('t1', 'opus')
    expect(pickModel('t1', 'sonnet', false)).toBe(false)
    expect(pickModel(42, 'sonnet', true)).toBe(false)
    expect(pickModel('bad id!', 'sonnet', true)).toBe(false)
    expect(pickModel('nope', 'sonnet', true)).toBe(false)
    seen('t1', 'opus')
    expect(pickModel('t1', 'fable', true)).toBe(false)
    seen('t1', 'opus')
    expect(pickModel('t1', 7, true)).toBe(false)
    expect(d.setRoute).not.toHaveBeenCalled()
    expect(e.setPick).not.toHaveBeenCalled()
  })

  it('cannot for a session not seen on opus, sonnet or haiku, a Codex pane, or a model the API refused', () => {
    const d = deps()
    registerTerminal('t1', false)
    expect(pickModel('t1', 'sonnet', true)).toBe(false) // nothing seen yet
    seen('t1', 'fable')
    expect(pickModel('t1', 'sonnet', true)).toBe(false)
    registerTerminal('c1', false, true)
    seen('c1', 'opus')
    expect(pickModel('c1', 'sonnet', true)).toBe(false)
    registerTerminal('t2', false)
    seen('t2', 'opus', { refused: 'sonnet' })
    expect(pickModel('t2', 'sonnet', true)).toBe(false)
    expect(d.setPick).not.toHaveBeenCalled()
  })

  it('runs the pick in the proxy and makes it the home: a simple message steps down from it', async () => {
    const d = deps()
    registerTerminal('t1', false)
    seen('t1', 'opus')
    expect(pickModel('t1', 'sonnet', true)).toBe(true)
    expect(d.setPick).toHaveBeenLastCalledWith('t1', 'sonnet')
    const e = await routePrompt({ terminalId: 't1', prompt: QUICK })
    expect(e).toMatchObject({ model: 'haiku', switched: true })
    expect(d.setRoute).toHaveBeenLastCalledWith('t1', { family: 'haiku', effort: 'low', down: true })
    // The proxy reports the session's own model as asked: the home stays the pick.
    seen('t1', 'haiku', { asked: 'opus' })
    d.classify.mockResolvedValueOnce(vote('opus'))
    expect(await routePrompt({ terminalId: 't1', prompt: 'think hard about the architecture of the sync engine' }))
      .toMatchObject({ model: 'sonnet', reason: 'home' })
  })

  it('a pick ends a step down in force', async () => {
    const d = deps()
    registerTerminal('t1', false)
    setTerminalHome('t1', 'opus')
    await routePrompt({ terminalId: 't1', prompt: QUICK })
    seen('t1', 'haiku', { asked: 'opus' })
    d.setRoute.mockClear()
    expect(pickModel('t1', 'sonnet', true)).toBe(true)
    expect(d.setRoute).toHaveBeenCalledWith('t1', { family: null, effort: null })
  })

  it('a pick that cannot run lets go of the earlier one, so it cannot rewrite the restarted session', () => {
    const d = deps()
    registerTerminal('t1', false)
    seen('t1', 'opus')
    pickModel('t1', 'sonnet', true)
    expect(pickModel('t1', 'fable', true)).toBe(false)
    expect(d.setPick).toHaveBeenLastCalledWith('t1', null)
    // What was seen is of the session before the restart.
    expect(pickModel('t1', 'sonnet', true)).toBe(false)
    seen('t1', 'opus')
    expect(pickModel('t1', 'sonnet', true)).toBe(true)
  })

  it('a pick on an Auto pane ends the Auto route in force; so does a restart home (review of 1.64.6, #1)', async () => {
    const d = deps({ classify: vi.fn(async () => vote('opus')) })
    registerTerminal('a1', true)
    seen('a1', 'sonnet')
    await routePrompt({ terminalId: 'a1', prompt: 'think hard about the architecture of the sync engine' })
    expect(d.setRoute.mock.calls.at(-1)?.[1]).toMatchObject({ family: 'opus' })
    d.setRoute.mockClear()
    expect(pickModel('a1', 'haiku', true)).toBe(true)
    expect(d.setRoute).toHaveBeenCalledWith('a1', { family: null, effort: null })
    registerTerminal('a2', true)
    seen('a2', 'sonnet')
    await routePrompt({ terminalId: 'a2', prompt: 'think hard about the architecture of the sync engine' })
    d.setRoute.mockClear()
    setTerminalHome('a2', 'haiku')
    expect(d.setRoute).toHaveBeenCalledWith('a2', { family: null, effort: null })
  })

  it('a pick that cannot run lets go of the home the earlier pick set: it is learned from the session again (review #2)', async () => {
    const d = deps({ classify: vi.fn(async () => vote('opus')) })
    registerTerminal('t1', false)
    seen('t1', 'opus')
    expect(pickModel('t1', 'haiku', true)).toBe(true)
    expect(pickModel('t1', 'fable', true)).toBe(false) // and the restart never happens
    seen('t1', 'opus')
    const e = await routePrompt({ terminalId: 't1', prompt: 'think hard about the architecture of the sync engine' })
    expect(e).toMatchObject({ model: 'opus' })
    expect(e).not.toMatchObject({ home: 'haiku' })
    expect(d.setPick).toHaveBeenLastCalledWith('t1', null)
  })

  it('holds through router mode off; a restart home, a new launch or a closed pane lets it go', () => {
    const d = deps()
    registerTerminal('t1', false)
    seen('t1', 'opus')
    pickModel('t1', 'haiku', true)
    d.setPick.mockClear()
    setRouterMode('off')
    expect(d.setPick).not.toHaveBeenCalled()
    setTerminalHome('t1', 'sonnet')
    expect(d.setPick).toHaveBeenLastCalledWith('t1', null)
    expect(pickModel('t1', 'haiku', true)).toBe(false) // nothing seen of the restarted session
    seen('t1', 'sonnet')
    pickModel('t1', 'haiku', true)
    d.setPick.mockClear()
    registerTerminal('t1', false)
    expect(d.setPick).toHaveBeenLastCalledWith('t1', null)
    seen('t1', 'sonnet')
    pickModel('t1', 'haiku', true)
    d.setPick.mockClear()
    forgetTerminal('t1')
    expect(d.setPick).toHaveBeenLastCalledWith('t1', null)
    d.setPick.mockClear()
    registerTerminal('t2', false)
    forgetTerminal('t2') // nothing picked
    expect(d.setPick).not.toHaveBeenCalled()
  })

  it('a refusal of the picked model tells the pane once and the home is learned again', async () => {
    const d = deps()
    registerTerminal('t1', false)
    seen('t1', 'opus')
    pickModel('t1', 'haiku', true)
    seen('t1', 'opus', { refused: 'sonnet' })
    expect(d.pinRefused).not.toHaveBeenCalled()
    seen('t1', 'opus', { refused: 'haiku' })
    expect(d.pinRefused).toHaveBeenCalledWith('t1', 'haiku')
    seen('t1', 'opus', { refused: 'haiku' })
    expect(d.pinRefused).toHaveBeenCalledTimes(1)
    expect(pickModel('t1', 'haiku', true)).toBe(false)
    // Home is Opus again, as the session asks: an unsure message runs there.
    d.classify.mockResolvedValueOnce(null as unknown as ClassifyResult)
    expect(await routePrompt({ terminalId: 't1', prompt: 'rename foo to bar' })).toMatchObject({ model: 'opus' })
  })

  it('a refusal without a pinRefused callback does not throw', () => {
    deps({ pinRefused: undefined })
    registerTerminal('t1', false)
    seen('t1', 'opus')
    pickModel('t1', 'haiku', true)
    expect(() => seen('t1', 'opus', { refused: 'haiku' })).not.toThrow()
  })
})
