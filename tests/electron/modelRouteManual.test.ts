// v1.64.6: a model picked by hand, the proxy's half. It behaves like a restart on that model: the effort the
// request asks for is kept, nothing is raised for struggling, and subagents that inherit the session's model move.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  planRequest, setRoute, routeTargetOf, setAgentAsker, _resetModelRouteForTests, ROUTE_HEADER, STRUGGLE_TWO,
  type AgentAsk, type ConvInfo,
} from '../../src/main/headroomProxy/modelRoute'

const TOOLS = '"tools":[{"name":"Bash","input_schema":{}}]'
const body = (model: string, effort?: string): string =>
  `{"model":"${model}","max_tokens":10,${TOOLS},"messages":[{"role":"user","content":"x"}]${effort ? `,"output_config":{"effort":"${effort}"}` : ''}}`
const H = { [ROUTE_HEADER]: 't', 'x-claude-code-session-id': 's1' }
const conv = (key: number, struggle = 0): ConvInfo => ({ key, task: 'grep the repo', continued: false, struggle, human: 0 })
const modelOf = (b: string): string => /"model":"([^"]+)"/.exec(b)![1]
const effortOf = (b: string): string | undefined => /"effort":"([^"]+)"/.exec(b)?.[1]

describe('modelRoute: a model picked by hand', () => {
  const ask = vi.fn<(q: AgentAsk) => void>()
  beforeEach(() => { _resetModelRouteForTests(); ask.mockReset(); setAgentAsker(ask) })
  afterEach(() => setAgentAsker(null))

  it('setRoute keeps manual only with a family', () => {
    setRoute('t', 'haiku', 'max', true, true)
    expect(routeTargetOf('t')).toEqual({ family: 'haiku', effort: null, manual: true })
    setRoute('t', null, null, true, true)
    expect(routeTargetOf('t')).toEqual({ family: null, effort: null })
  })

  it('a main request moves to the family and keeps its own effort, struggling or not', () => {
    setRoute('t', 'haiku', null, true, true)
    const p = planRequest(body('claude-opus-5-5', 'high'), H, conv(1, STRUGGLE_TWO))
    expect(p).toMatchObject({ main: true, asked: 'opus', used: 'haiku', effort: 'high' })
    expect(modelOf(p.body)).not.toContain('opus')
    expect(effortOf(p.body)).toBe('high')
    expect(p.escalated).toBeUndefined()
    // No effort asked: none is written.
    const q = planRequest(body('claude-opus-5-5'), H, conv(1))
    expect(effortOf(q.body)).toBeUndefined()
  })

  it('a router route (not manual) still moves to the family default effort', () => {
    setRoute('t', 'haiku', null, true)
    const p = planRequest(body('claude-opus-5-5', 'high'), H, conv(1))
    expect(p.used).toBe('haiku')
    expect(effortOf(p.body)).not.toBe('high')
  })

  it('a subagent on the session model moves with the pick; one naming its own model keeps it; main is not asked', () => {
    setRoute('t', 'haiku', null, true, true)
    expect(planRequest(body('claude-opus-5-5', 'high'), H, conv(1)).main).toBe(true)
    const inherit = planRequest(body('claude-opus-5-5', 'high'), H, conv(2))
    expect(inherit).toMatchObject({ main: false, agent: true, used: 'haiku' })
    expect(effortOf(inherit.body)).toBe('high')
    const own = planRequest(body('claude-sonnet-5-5'), H, conv(3))
    expect(own).toMatchObject({ agent: true, used: 'sonnet' })
    expect(own.body).toBe(body('claude-sonnet-5-5'))
    expect(ask).not.toHaveBeenCalled()
  })
})
