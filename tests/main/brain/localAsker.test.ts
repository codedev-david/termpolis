import { describe, it, expect, vi } from 'vitest'
import { createLocalAsker, DEFAULT_WARM_DELAY_MS, type LocalAskerDeps } from '../../../src/main/brain/localAsker'
import { emptyCounters } from '../../../src/shared/brain/protocol'
import type { AskRequest, AskResult } from '../../../src/shared/world/types'
import { summarize } from '../../../src/main/world/askContext'
import { citedLabels } from '../../../src/main/world/askRunner'
import { HOST_STOPPED_MESSAGE } from '../../../src/main/world/hostStopped'
import { chainWorld } from '../../fixtures/brain/commandWorlds'

const req = (question: string, askId = 'a1'): AskRequest => ({ askId, root: 'C:/repo', question, selection: [], cameraRegion: [], summary: '' })
const agentAnswer = (askId: string): AskResult => ({ askId, ok: true, answer: { text: 'agent said', evidence: [], actions: [], dropped: 0 } as never, summary: 's', cited: {}, tokens: 120 })

function setupAsker(over: Partial<LocalAskerDeps> & { phrase?: (r: unknown) => Promise<string>; doc?: unknown } = {}) {
  const doc = over.doc === undefined ? chainWorld() : over.doc
  const inner = { ask: vi.fn(async (r: AskRequest) => agentAnswer(r.askId)), cancel: vi.fn() }
  const brain = {
    installed: vi.fn(async () => true),
    phrase: vi.fn(over.phrase ?? (async () => { throw Object.assign(new Error('no'), { name: 'BrainUnavailable' }) })),
    cancel: vi.fn(),
  }
  const counters = emptyCounters()
  const log = vi.fn()
  const get = vi.fn(async (..._args: unknown[]) => doc as never)
  const asker = createLocalAsker({ inner, client: { get } as never, enabled: () => true, brain, counters, summarize, citedLabels, log, ...over })
  return { asker, inner, brain, counters, log, get }
}

const setup = setupAsker

describe('local asker', () => {
  it('plays a command with no model and no agent', async () => {
    const { asker, inner, brain, counters } = setup()
    const res = await asker.ask(req('zoom in on the orders service'))
    expect(res).toMatchObject({ ok: true, answeredBy: 'local', tokens: 0 })
    expect((res as { answer: { actions: unknown[] } }).answer.actions.length).toBeGreaterThan(0)
    expect(inner.ask).not.toHaveBeenCalled()
    expect(brain.phrase).not.toHaveBeenCalled()
    expect(counters.command).toBe(1)
  })

  it('answers a plain question from the map when the model is not available (extractive), citing parts', async () => {
    const { asker, inner, counters } = setup()
    const res = await asker.ask(req('how does the orders service save orders'))
    expect(res).toMatchObject({ ok: true, answeredBy: 'local', tokens: 0 })
    expect(Object.keys((res as { cited: object }).cited).length).toBeGreaterThan(0)
    expect(inner.ask).not.toHaveBeenCalled()
    expect(counters.extractive).toBe(1)
  })

  it('uses the model phrasing when it passes the checks', async () => {
    const phrase = vi.fn(async () => JSON.stringify({ answer: 'The Orders service saves orders through the Order repository.', cites: ['E1'] }))
    const { asker, counters } = setup({ phrase })
    const res = await asker.ask(req('how does the orders service save orders'))
    expect(res).toMatchObject({ ok: true, answeredBy: 'local' })
    expect((res as { answer: { text: string } }).answer.text).toContain('saves orders')
    expect(counters.model).toBe(1)
  })

  it('hands what it cannot answer to the agent, with the reason in plain words', async () => {
    const { asker, inner, counters } = setup()
    const res = await asker.ask(req('fix the orders service'))
    expect(inner.ask).toHaveBeenCalledTimes(1)
    expect(res).toMatchObject({ ok: true, answeredBy: 'agent', tokens: 120 })
    expect(typeof (res as { handoff: string }).handoff).toBe('string')
    expect(counters.handoff).toBe(1)
  })

  it('does not touch an agent failure', async () => {
    const { asker, inner } = setup()
    inner.ask.mockResolvedValueOnce({ askId: 'a1', ok: false, error: 'agent down' })
    expect(await asker.ask(req('fix the orders service'))).toEqual({ askId: 'a1', ok: false, error: 'agent down' })
  })

  it('passes everything to the agent, unchanged, when the setting is off or the model is not in this copy', async () => {
    const off = setup({ enabled: () => false })
    expect(await off.asker.ask(req('zoom in on the orders service'))).toMatchObject({ ok: true, tokens: 120 })
    expect((await off.asker.ask(req('zoom in on the orders service'))) as object).not.toHaveProperty('answeredBy')
    const absent = setup()
    absent.brain.installed.mockResolvedValue(false)
    expect(await absent.asker.ask(req('how does it work'))).not.toHaveProperty('answeredBy')
    expect(absent.get).not.toHaveBeenCalled()
  })

  it('lets the agent answer when the map is not there yet or will not load', async () => {
    const none = setup({ doc: null })
    expect(await none.asker.ask(req('how does it work'))).toMatchObject({ ok: true, tokens: 120 })
    const broken = setup()
    broken.get.mockRejectedValue(new Error('x'))
    expect(await broken.asker.ask(req('how does it work'))).toMatchObject({ ok: true, tokens: 120 })
    expect(broken.log).toHaveBeenCalledWith('[brain] the map did not load: x')
    broken.get.mockRejectedValue('no disk')
    await broken.asker.ask(req('how does it work'))
    expect(broken.log).toHaveBeenLastCalledWith('[brain] the map did not load: no disk')
    vi.useFakeTimers()
    const slow = setup({ getTimeoutMs: 20 })
    slow.get.mockImplementation(() => new Promise(() => undefined))
    const p = slow.asker.ask(req('how does it work'))
    await vi.advanceTimersByTimeAsync(30)
    expect(await p).toMatchObject({ ok: true, tokens: 120 })
    expect(slow.log).toHaveBeenCalledWith('[brain] the map did not load in 20 ms')
    vi.useRealTimers()
  })

  it('loads the map once more when its host stopped under the question, and answers it here', async () => {
    const { asker, inner, get } = setup()
    get.mockRejectedValueOnce(new Error(HOST_STOPPED_MESSAGE))
    expect(await asker.ask(req('how does the orders service save orders'))).toMatchObject({ ok: true, answeredBy: 'local', tokens: 0 })
    expect(get).toHaveBeenCalledTimes(2)
    expect(inner.ask).not.toHaveBeenCalled()
  })

  it('tries once more, not for ever, and only when the host stopped', async () => {
    const dead = setup()
    dead.get.mockRejectedValue(new Error(HOST_STOPPED_MESSAGE))
    expect(await dead.asker.ask(req('how does it work'))).toMatchObject({ ok: true, tokens: 120 })
    expect(dead.get).toHaveBeenCalledTimes(2)
    const broken = setup()
    broken.get.mockRejectedValue(new Error('x'))
    await broken.asker.ask(req('how does it work'))
    expect(broken.get).toHaveBeenCalledTimes(1)
  })

  it('passes the question on, without a toast, when the local answer throws', async () => {
    const { asker, inner, log } = setup({ doc: { not: 'a world' } })
    const res = await asker.ask(req('how does the orders service save orders'))
    expect(res).toMatchObject({ ok: true, tokens: 120 })
    expect(inner.ask).toHaveBeenCalled()
    expect(log).toHaveBeenCalled()
  })

  it('a cancel straight after the ask is seen even before the map has loaded', async () => {
    const { asker, get } = setup()
    get.mockImplementationOnce(() => new Promise(() => undefined))
    const p = asker.ask(req('how does it work', 'c0'))
    asker.cancel('c0')
    expect(await p).toMatchObject({ ok: false, cancelled: true })
  })

  it('a load stopped by a cancel is not reported as a failure', async () => {
    const { asker, get, log } = setup()
    // Cancelled before the load began: the client refuses at once.
    get.mockImplementation(async (_root: string, o: { signal: AbortSignal }) => { o.signal.throwIfAborted(); return null })
    const p = asker.ask(req('how does it work', 'stop'))
    asker.cancel('stop')
    expect(await p).toMatchObject({ ok: false, cancelled: true })
    expect(log).not.toHaveBeenCalled()
  })

  it('refuses a second run of the same askId', async () => {
    const { asker, get } = setup()
    let release: (v: unknown) => void = () => undefined
    get.mockImplementationOnce(() => new Promise((r) => { release = r }) as never)
    const first = asker.ask(req('zoom in on the orders service', 'dup'))
    await expect(asker.ask(req('x', 'dup'))).rejects.toThrow('already running')
    release(chainWorld())
    await first
  })

  it('cancel stops the brain and the agent, and a cancelled ask answers cancelled', async () => {
    const { asker, inner, brain, get } = setup()
    let release: (v: unknown) => void = () => undefined
    get.mockImplementationOnce(() => new Promise((r) => { release = r }) as never)
    const p = asker.ask(req('how does it work', 'c1'))
    await vi.waitFor(() => expect(get).toHaveBeenCalled())
    asker.cancel('c1')
    release(chainWorld())
    expect(await p).toMatchObject({ ok: false, cancelled: true })
    expect(brain.cancel).toHaveBeenCalled()
    expect(inner.cancel).toHaveBeenCalledWith('c1')
    asker.cancel('unknown')
    expect(brain.cancel).toHaveBeenCalledTimes(1)
  })

  it('cancelled while the by-meaning scores are awaited', async () => {
    let release: (v: unknown) => void = () => undefined
    const smart = { warm: vi.fn(), scores: vi.fn(() => new Promise((r) => { release = r })) }
    const { asker } = setup({ smart: smart as never })
    const p = asker.ask(req('how does the orders service save orders', 'c2'))
    await vi.waitFor(() => expect(smart.scores).toHaveBeenCalled())
    asker.cancel('c2')
    release(undefined)
    expect(await p).toMatchObject({ ok: false, cancelled: true })
  })

  it('cancelled while the model phrases', async () => {
    let release: (v: string) => void = () => undefined
    const { asker } = setup({ phrase: () => new Promise<string>((r) => { release = r }) })
    const p = asker.ask(req('how does the orders service save orders', 'c3'))
    await vi.waitFor(() => expect(release).not.toBe(undefined))
    await new Promise((r) => setTimeout(r, 20))
    asker.cancel('c3')
    release('')
    expect(await p).toMatchObject({ ok: false, cancelled: true })
  })

  it('reuses the index of an unchanged world', async () => {
    const { asker, get } = setup()
    await asker.ask(req('zoom in on the orders service', 'r1'))
    await asker.ask(req('zoom in on the orders service', 'r2'))
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('warm starts the by-meaning vectors only when on, installed and the map loads', async () => {
    const smart = { warm: vi.fn(), scores: vi.fn() }
    const setup = (over: Parameters<typeof setupAsker>[0] = {}) => setupAsker({ warmDelayMs: 0, ...over })
    const a = setup({ smart: smart as never })
    a.asker.warm('C:/repo')
    await vi.waitFor(() => expect(smart.warm).toHaveBeenCalledTimes(1))
    const off = setup({ smart: smart as never, enabled: () => false })
    off.asker.warm('C:/repo')
    const noSmart = setup()
    noSmart.asker.warm('C:/repo')
    const absent = setup({ smart: smart as never })
    absent.brain.installed.mockResolvedValue(false)
    absent.asker.warm('C:/repo')
    const noDoc = setup({ smart: smart as never, doc: null })
    noDoc.asker.warm('C:/repo')
    await new Promise((r) => setTimeout(r, 30))
    expect(smart.warm).toHaveBeenCalledTimes(1)
  })

  it('warm waits until the map has had time to open, once for however many opens, for the last one opened', async () => {
    vi.useFakeTimers()
    try {
      const smart = { warm: vi.fn(), scores: vi.fn() }
      const { asker, get } = setupAsker({ smart: smart as never })
      asker.warm('C:/one')
      await vi.advanceTimersByTimeAsync(DEFAULT_WARM_DELAY_MS - 1)
      asker.warm('C:/two')
      expect(get).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(get).toHaveBeenCalledTimes(1)
      expect(get.mock.calls[0]).toEqual(['C:/two', expect.anything()])
      expect(smart.warm).toHaveBeenCalledTimes(1)
      asker.warm('C:/one')
      await vi.advanceTimersByTimeAsync(DEFAULT_WARM_DELAY_MS)
      expect(smart.warm).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })
})
