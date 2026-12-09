// v1.64.6 on MODELHOME: a model picked in a pane's Model menu, the proxy's half (modelRoute.setPick). Each request
// is taken as asking for the pick, as after a restart on it; routing then works from there.
import { describe, it, expect, beforeEach } from 'vitest'
import {
  planRequest, setRoute, setAgentRoute, setPick, pickOf, noteRefused, _resetModelRouteForTests, ROUTE_HEADER, STRUGGLE_TWO,
  type ConvInfo,
} from '../../src/main/headroomProxy/modelRoute'

const TOOLS = '"tools":[{"name":"Bash","input_schema":{}}]'
const body = (model: string, effort?: string): string =>
  `{"model":"${model}","max_tokens":10,${TOOLS},"messages":[{"role":"user","content":"x"}]${effort ? `,"output_config":{"effort":"${effort}"}` : ''}}`
const H = { [ROUTE_HEADER]: 't', 'x-claude-code-session-id': 's1' }
const conv = (key: number, struggle = 0): ConvInfo => ({ key, task: 'grep the repo', continued: false, struggle, human: 0 })
const modelOf = (b: string): string => /"model":"([^"]+)"/.exec(b)![1]
const effortOf = (b: string): string | undefined => /"effort":"([^"]+)"/.exec(b)?.[1]

describe('modelRoute: a model picked by hand', () => {
  beforeEach(() => _resetModelRouteForTests())

  it('setPick takes opus, sonnet or haiku for a valid terminal; anything else lets it go', () => {
    setPick('t', 'haiku')
    expect(pickOf('t')).toBe('haiku')
    setPick('t', 'fable')
    expect(pickOf('t')).toBeUndefined()
    setPick('t', 'sonnet')
    setPick('t', null)
    expect(pickOf('t')).toBeUndefined()
    setPick('bad id!', 'haiku')
    setPick(7, 'haiku')
    expect(pickOf('bad id!')).toBeUndefined()
  })

  it('a pick alone (router off) moves the main conversation, keeps its effort and never raises it', () => {
    setPick('t', 'haiku')
    const p = planRequest(body('claude-opus-5-5', 'high'), H, conv(1, STRUGGLE_TWO))
    expect(p).toMatchObject({ main: true, asked: 'opus', used: 'haiku', effort: 'high', modelChanged: true })
    expect(modelOf(p.body)).toContain('haiku')
    expect(effortOf(p.body)).toBe('high')
    expect(p.escalated).toBeUndefined()
    // No effort asked: none is written.
    expect(effortOf(planRequest(body('claude-opus-5-5'), H, conv(1)).body)).toBeUndefined()
  })

  it('a subagent on the session model moves with the pick; one naming its own model keeps it', () => {
    setPick('t', 'haiku')
    expect(planRequest(body('claude-opus-5-5'), H, conv(1)).main).toBe(true)
    expect(planRequest(body('claude-opus-5-5'), H, conv(2))).toMatchObject({ main: false, agent: true, used: 'haiku' })
    const own = planRequest(body('claude-sonnet-5-5'), H, conv(3))
    expect(own).toMatchObject({ agent: true, used: 'sonnet' })
    expect(own.body).toBe(body('claude-sonnet-5-5'))
  })

  it('a session on a model a pick leaves alone (fable) runs as it asks', () => {
    setPick('t', 'haiku')
    const p = planRequest(body('claude-fable-5-2'), H, conv(1))
    expect(p.used).toBe('fable')
    expect(p.body).toBe(body('claude-fable-5-2'))
  })

  it('a step down is measured against the pick, not the model the session asks for', () => {
    setPick('t', 'sonnet')
    // Haiku is below the picked Sonnet: the step runs.
    setRoute('t', 'haiku', 'low', true, true)
    expect(planRequest(body('claude-opus-5-5'), H, conv(1)).used).toBe('haiku')
    // A step "down" to Opus would be above the pick: the request runs on the pick.
    setRoute('t', 'opus', null, true, true)
    expect(planRequest(body('claude-opus-5-5'), H, conv(1)).used).toBe('sonnet')
    // Routed with nothing to change: the pick.
    setRoute('t', null, null, true)
    expect(planRequest(body('claude-opus-5-5'), H, conv(1)).used).toBe('sonnet')
  })

  it('nothing routed before a pick runs above it: an Auto route, a subagent route (review of 1.64.6, #1 and #3)', () => {
    expect(planRequest(body('claude-opus-5-5'), H, conv(1)).main).toBe(true)
    setRoute('t', 'opus', null, true) // an Auto pane's route
    setAgentRoute('t', 2, 'sonnet', null)
    setAgentRoute('t', 3, 'haiku', 'low')
    expect(planRequest(body('claude-opus-5-5'), H, conv(2)).used).toBe('sonnet')
    setPick('t', 'haiku')
    expect(planRequest(body('claude-opus-5-5'), H, conv(1))).toMatchObject({ main: true, used: 'haiku' })
    const agent = planRequest(body('claude-opus-5-5', 'high'), H, conv(2))
    expect(agent).toMatchObject({ agent: true, used: 'haiku', effort: 'high' })
    expect(agent.escalated).toBeUndefined()
    // A route at or below the pick still runs.
    setPick('t', 'sonnet')
    expect(planRequest(body('claude-opus-5-5'), H, conv(3))).toMatchObject({ agent: true, used: 'haiku' })
  })

  it('a refused pick is let go: the session runs on the model it asks for', () => {
    setPick('t', 'haiku')
    expect(planRequest(body('claude-opus-5-5'), H, conv(1)).used).toBe('haiku')
    noteRefused('t', 'haiku')
    expect(pickOf('t')).toBeUndefined()
    // Picked again, it stays refused for this terminal.
    setPick('t', 'haiku')
    const p = planRequest(body('claude-opus-5-5'), H, conv(1))
    expect(p.used).toBe('opus')
    expect(p.body).toBe(body('claude-opus-5-5'))
  })
})
