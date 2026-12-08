import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  _resetMessageRouterForTests, configureRouter, setRouterMode, registerTerminal, pinTerminal, pickModel,
  noteProxyResult, routePrompt, type RouterDeps,
} from '../../src/main/messageRouter'

// v1.64.6: a model picked by hand runs through the proxy route, with no restart, when the proxy can do it.
function deps(over: Partial<RouterDeps> = {}) {
  const d = {
    classify: vi.fn(async () => ({ cls: { label: 'haiku', confidence: 0.9, topSim: 0.9 }, ms: 3 })),
    setRoute: vi.fn(),
    notify: vi.fn(),
    pinRefused: vi.fn(),
    now: () => 1_000_000,
    ...over,
  } as unknown as RouterDeps & { setRoute: ReturnType<typeof vi.fn>; pinRefused: ReturnType<typeof vi.fn>; classify: ReturnType<typeof vi.fn> }
  configureRouter(d)
  return d
}
const seen = (terminal: string, model: string, extra = {}) =>
  noteProxyResult({ terminal, main: true, model, usage: { input_tokens: 10, cache_read_input_tokens: 20_000 }, ...extra } as never, 1_000_000)

describe('messageRouter.pickModel', () => {
  beforeEach(() => _resetMessageRouterForTests())

  it('refuses without deps, a ready proxy, a valid id or a route family', () => {
    registerTerminal('t1', true)
    seen('t1', 'sonnet')
    expect(pickModel('t1', 'opus', true)).toBe(false) // no deps
    const d = deps()
    expect(pickModel('t1', 'opus', false)).toBe(false)
    expect(pickModel(42, 'opus', true)).toBe(false)
    expect(pickModel('t1', 'fable', true)).toBe(false)
    expect(pickModel('t1', 7, true)).toBe(false)
    expect(pickModel('nope', 'opus', true)).toBe(false) // not registered through the proxy
    expect(d.setRoute).not.toHaveBeenCalled()
  })

  it('refuses a pane the proxy has not seen on a model it rewrites, a Codex pane, or a family the API refused', () => {
    const d = deps()
    registerTerminal('t1', false)
    expect(pickModel('t1', 'opus', true)).toBe(false) // no main request yet (or started on fable)
    registerTerminal('c1', false, true)
    seen('c1', 'sonnet')
    expect(pickModel('c1', 'opus', true)).toBe(false)
    registerTerminal('t2', false)
    seen('t2', 'sonnet', { refused: 'opus' })
    expect(pickModel('t2', 'opus', true)).toBe(false)
    expect(d.setRoute).not.toHaveBeenCalled()
  })

  it('pins the pane on the family, and the router leaves it alone after', async () => {
    const d = deps()
    registerTerminal('t1', true)
    seen('t1', 'sonnet')
    expect(pickModel('t1', 'opus', true)).toBe(true)
    expect(d.setRoute).toHaveBeenLastCalledWith('t1', { family: 'opus', effort: null, manual: true })
    d.setRoute.mockClear()
    expect(await routePrompt('t1', 'fix the failing terminalManager test')).toBeNull()
    expect(d.setRoute).not.toHaveBeenCalled()
  })

  it('holds through router mode off; a pin from the picker lets it go', () => {
    const d = deps()
    registerTerminal('t1', true)
    registerTerminal('t2', true)
    seen('t1', 'sonnet')
    pickModel('t1', 'haiku', true)
    d.setRoute.mockClear()
    setRouterMode('off')
    expect(d.setRoute).toHaveBeenCalledTimes(1)
    expect(d.setRoute).toHaveBeenCalledWith('t2', null)
    d.setRoute.mockClear()
    pinTerminal('t1', false) // unpinning a hand-picked model releases its route too
    expect(d.setRoute).toHaveBeenCalledWith('t1', null)
    d.setRoute.mockClear()
    pinTerminal('t1', false) // nothing held: no route to clear
    expect(d.setRoute).not.toHaveBeenCalled()
    pickModel('t1', 'opus', true)
    pinTerminal('t1') // a restart switch pins and clears the proxy route
    expect(d.setRoute).toHaveBeenLastCalledWith('t1', null)
  })

  it('a refusal of the hand-picked family tells the pane once; another family does not', () => {
    const d = deps()
    registerTerminal('t1', true)
    seen('t1', 'sonnet')
    pickModel('t1', 'opus', true)
    seen('t1', 'sonnet', { refused: 'haiku' })
    expect(d.pinRefused).not.toHaveBeenCalled()
    seen('t1', 'sonnet', { refused: 'opus' })
    expect(d.pinRefused).toHaveBeenCalledWith('t1', 'opus')
    seen('t1', 'sonnet', { refused: 'opus' })
    expect(d.pinRefused).toHaveBeenCalledTimes(1)
    expect(pickModel('t1', 'opus', true)).toBe(false)
  })

  it('a refusal without a pinRefused callback does not throw', () => {
    deps({ pinRefused: undefined })
    registerTerminal('t1', true)
    seen('t1', 'sonnet')
    pickModel('t1', 'opus', true)
    expect(() => seen('t1', 'sonnet', { refused: 'opus' })).not.toThrow()
  })

  it('a new launch in the pane drops the hand-picked model and its proxy route', () => {
    const d = deps()
    registerTerminal('t1', false)
    seen('t1', 'sonnet')
    pickModel('t1', 'opus', true)
    d.setRoute.mockClear()
    registerTerminal('t1', false)
    expect(d.setRoute).toHaveBeenCalledWith('t1', null)
    d.setRoute.mockClear()
    registerTerminal('t1', false) // nothing held
    expect(d.setRoute).not.toHaveBeenCalled()
  })

  it('a session seen on a model the proxy leaves alone (fable) cannot be picked for there', () => {
    deps()
    registerTerminal('t1', false)
    seen('t1', 'sonnet')
    seen('t1', 'fable')
    expect(pickModel('t1', 'opus', true)).toBe(false)
    seen('t1', 'sonnet')
    noteProxyResult({ terminal: 't1', main: true } as never) // no model named: what was known stands
    expect(pickModel('t1', 'opus', true)).toBe(true)
  })

  it('a restart switch forgets the model the proxy last saw, until the new session is heard from', () => {
    deps()
    registerTerminal('t1', false)
    seen('t1', 'sonnet')
    pinTerminal('t1')
    expect(pickModel('t1', 'opus', true)).toBe(false)
    seen('t1', 'haiku')
    expect(pickModel('t1', 'opus', true)).toBe(true)
  })
})
