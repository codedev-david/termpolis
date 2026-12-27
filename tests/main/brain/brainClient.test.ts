import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createBrainClient, NOT_INSTALLED, START_FAILED, type BrainTransport } from '../../../src/main/brain/brainClient'
import type { BrainHostIn, BrainHostOut } from '../../../src/shared/brain/protocol'
import type { PhraseRequest } from '../../../src/shared/brain/prompt'

class Fake implements BrainTransport {
  sent: BrainHostIn[] = []
  killed = false
  private onMsg: (m: BrainHostOut) => void = () => {}
  private onGone: (code: number) => void = () => {}
  postMessage(m: BrainHostIn): void { this.sent.push(m) }
  onMessage(cb: (m: BrainHostOut) => void): void { this.onMsg = cb }
  onExit(cb: (code: number) => void): void { this.onGone = cb }
  kill(): void { this.killed = true }
  say(m: BrainHostOut): void { this.onMsg(m) }
  die(): void { this.onGone(1) }
}

const REQ: PhraseRequest = { system: 's', user: 'u', schema: { type: 'object', properties: { answer: { type: 'string', maxLength: 10 }, cites: { type: 'array', items: { type: 'string', enum: ['E1'] }, minItems: 1, maxItems: 4 } }, required: ['answer', 'cites'] } as never, maxTokens: 50 }

function setup(over: { files?: () => Promise<{ modelPath: string } | null>; spawn?: () => BrainTransport } = {}) {
  const hosts: Fake[] = []
  const client = createBrainClient({
    spawn: over.spawn ?? (() => { const h = new Fake(); hosts.push(h); return h }),
    files: over.files ?? (async () => ({ modelPath: 'm.gguf' })),
    threads: () => 4,
    contextSize: 1024,
    startTimeoutMs: 1000,
    answerTimeoutMs: 500,
    readyWaitMs: 300,
    idleMs: 5000,
    maxStartFailures: 3,
  })
  return { client, hosts }
}
const tick = async (): Promise<void> => { for (let i = 0; i < 6; i++) await Promise.resolve() }
async function ready(s: ReturnType<typeof setup>): Promise<Fake> {
  const p = s.client.warm()
  await tick()
  const h = s.hosts[s.hosts.length - 1]
  h.say({ type: 'ready' })
  await p
  return h
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('brainClient', () => {
  it('starts nothing until asked, then starts one host and sends it the model and threads', async () => {
    const s = setup()
    expect(s.client.status()).toEqual({ state: 'off', installed: false })
    expect(s.hosts).toHaveLength(0)
    const h = await ready(s)
    expect(h.sent[0]).toEqual({ type: 'init', modelPath: 'm.gguf', threads: 4, contextSize: 1024 })
    expect(s.client.status()).toEqual({ state: 'ready', installed: true })
    expect(await s.client.warm()).toMatchObject({ state: 'ready' })
    expect(s.hosts).toHaveLength(1)
  })

  it('shares one start between callers', async () => {
    const s = setup()
    const a = s.client.warm()
    const b = s.client.warm()
    await tick()
    s.hosts[0].say({ type: 'ready' })
    expect(await a).toEqual(await b)
    expect(s.hosts).toHaveLength(1)
  })

  it('says not installed, once, and does not look again', async () => {
    const files = vi.fn(async () => null)
    const s = setup({ files })
    expect(await s.client.warm()).toEqual({ state: 'unavailable', reason: NOT_INSTALLED, installed: false })
    await s.client.warm()
    expect(files).toHaveBeenCalledTimes(1)
    expect(await s.client.installed()).toBe(false)
    expect(files).toHaveBeenCalledTimes(2)
  })

  it('treats a files lookup that throws at once like one that rejects: not installed', async () => {
    const s = setup({ files: () => { throw new Error('no app path') } })
    expect(await s.client.installed()).toBe(false)
  })

  it('reports whether the model is in this copy without starting it', async () => {
    const s = setup()
    expect(await s.client.installed()).toBe(true)
    expect(await s.client.installed()).toBe(true)
    expect(s.hosts).toHaveLength(0)
    expect((await setup({ files: async () => { throw new Error('x') } }).client.installed())).toBe(false)
  })

  it('gives up on a host that cannot start, a few times', async () => {
    const s = setup({ spawn: () => { throw new Error('no fork') } })
    for (let i = 0; i < 3; i++) expect(await s.client.warm()).toMatchObject({ state: 'unavailable', reason: START_FAILED })
    const spawn = vi.fn(() => { throw new Error('no fork') })
    const t = setup({ spawn })
    for (let i = 0; i < 5; i++) await t.client.warm()
    expect(spawn).toHaveBeenCalledTimes(3)
  })

  it('treats a files lookup that fails as a failed start', async () => {
    const s = setup({ files: async () => { throw new Error('disk') } })
    expect(await s.client.warm()).toMatchObject({ state: 'unavailable', reason: START_FAILED })
  })

  it('times out a start, kills the host and may try again', async () => {
    const s = setup()
    const p = s.client.warm()
    await tick()
    vi.advanceTimersByTime(1001)
    expect(await p).toMatchObject({ state: 'unavailable', reason: START_FAILED })
    expect(s.hosts[0].killed).toBe(true)
    const q = s.client.warm()
    await tick()
    expect(s.hosts).toHaveLength(2)
    s.hosts[1].say({ type: 'ready' })
    expect(await q).toMatchObject({ state: 'ready' })
  })

  it('fails a start the host reports an error for, or exits during', async () => {
    const s = setup()
    const p = s.client.warm()
    await tick()
    s.hosts[0].say({ type: 'error', message: 'bad file' })
    expect(await p).toMatchObject({ state: 'unavailable', reason: START_FAILED })
    const t = setup()
    const q = t.client.warm()
    await tick()
    t.hosts[0].die()
    expect(await q).toMatchObject({ state: 'unavailable' })
  })

  it('ignores a message from a host that was replaced, and an empty message', async () => {
    const s = setup()
    const h = await ready(s)
    h.say(undefined as never)
    s.client.release()
    h.say({ type: 'result', id: 1, text: 'late' })
    expect(s.client.status().state).toBe('off')
  })

  it('phrases an answer: sends the request, returns the host text', async () => {
    const s = setup()
    const h = await ready(s)
    const p = s.client.phrase(REQ)
    await tick()
    expect(h.sent[1]).toMatchObject({ type: 'phrase', id: 1, system: 's', user: 'u', maxTokens: 50 })
    h.say({ type: 'result', id: 1, text: '{"answer":"x"}' })
    expect(await p).toBe('{"answer":"x"}')
  })

  it('starts the host for a question, waiting for it', async () => {
    const s = setup()
    const p = s.client.phrase(REQ)
    await tick()
    s.hosts[0].say({ type: 'ready' })
    await tick()
    s.hosts[0].say({ type: 'result', id: 1, text: 'ok' })
    expect(await p).toBe('ok')
  })

  it('gives up waiting for a host still loading, so the plain answer is shown', async () => {
    const s = setup()
    const p = s.client.phrase(REQ)
    const caught = p.catch((e: Error) => e)
    await tick()
    vi.advanceTimersByTime(301)
    expect((await caught as Error).name).toBe('BrainUnavailable')
    // the host keeps loading; the next question uses it
    s.hosts[0].say({ type: 'ready' })
    await tick()
    const q = s.client.phrase(REQ)
    await tick()
    s.hosts[0].say({ type: 'result', id: 1, text: 'next' })
    expect(await q).toBe('next')
  })

  it('refuses at once when there is no model', async () => {
    const s = setup({ files: async () => null })
    await expect(s.client.phrase(REQ)).rejects.toMatchObject({ name: 'BrainUnavailable', message: NOT_INSTALLED })
  })

  it('times out a slow phrasing, tells the host to stop, and stays ready', async () => {
    const s = setup()
    const h = await ready(s)
    const p = s.client.phrase(REQ)
    const caught = p.catch((e: Error) => e)
    await tick()
    vi.advanceTimersByTime(501)
    expect((await caught as Error).name).toBe('BrainTimeout')
    expect(h.sent[h.sent.length - 1]).toEqual({ type: 'cancel', id: 1 })
    expect(s.client.status().state).toBe('ready')
  })

  it('rejects a phrasing the host reports an error for, and one for another id is ignored', async () => {
    const s = setup()
    const h = await ready(s)
    const p = s.client.phrase(REQ)
    const caught = p.catch((e: Error) => e)
    await tick()
    h.say({ type: 'error', id: 99, message: 'other' })
    h.say({ type: 'result', id: 99, text: 'other' })
    h.say({ type: 'error', id: 1, message: 'out of memory' })
    expect(await caught).toMatchObject({ name: 'BrainFault', message: 'out of memory' })
  })

  it('rejects the phrasing in flight when the host dies, and starts again later', async () => {
    const s = setup()
    const h = await ready(s)
    const p = s.client.phrase(REQ)
    const caught = p.catch((e: Error) => e)
    await tick()
    h.die()
    expect((await caught as Error).name).toBe('BrainFault')
    expect(s.client.status().state).toBe('off')
    h.die()
    const q = s.client.warm()
    await tick()
    expect(s.hosts).toHaveLength(2)
    s.hosts[1].say({ type: 'ready' })
    expect(await q).toMatchObject({ state: 'ready' })
  })

  it('a newer question replaces one still running', async () => {
    const s = setup()
    const h = await ready(s)
    const first = s.client.phrase(REQ).catch((e: Error) => e)
    await tick()
    const second = s.client.phrase(REQ)
    await tick()
    expect((await first as Error).name).toBe('BrainStopped')
    h.say({ type: 'result', id: 2, text: 'two' })
    expect(await second).toBe('two')
  })

  it('cancel gives up the phrasing in flight, and does nothing when there is none', async () => {
    const s = setup()
    const h = await ready(s)
    s.client.cancel()
    const p = s.client.phrase(REQ)
    const caught = p.catch((e: Error) => e)
    await tick()
    s.client.cancel()
    expect((await caught as Error).name).toBe('BrainStopped')
    expect(h.sent.filter((m) => m.type === 'cancel')).toEqual([{ type: 'cancel', id: 1 }])
  })

  it('rejects when the host cannot be written to', async () => {
    const s = setup()
    const h = await ready(s)
    h.postMessage = () => { throw new Error('closed') }
    await expect(s.client.phrase(REQ)).rejects.toMatchObject({ name: 'BrainFault' })
    s.client.cancel()
  })

  it('ends the host after the idle time, and not while a question is waiting', async () => {
    const s = setup()
    const h = await ready(s)
    const p = s.client.phrase(REQ)
    await tick()
    h.say({ type: 'result', id: 1, text: 'ok' })
    await p
    vi.advanceTimersByTime(4000)
    expect(h.killed).toBe(false)
    vi.advanceTimersByTime(1500)
    expect(h.killed).toBe(true)
    expect(s.client.status().state).toBe('off')
  })

  it('ends a host that got ready and was never asked anything', async () => {
    const s = setup()
    const h = await ready(s)
    vi.advanceTimersByTime(4000)
    expect(h.killed).toBe(false)
    vi.advanceTimersByTime(1500)
    expect(h.killed).toBe(true)
    expect(s.client.status().state).toBe('off')
  })

  it('an idle timer that fires during a question leaves the host alone', async () => {
    const s = setup()
    const h = await ready(s)
    const first = s.client.phrase(REQ)
    await tick()
    h.say({ type: 'result', id: 1, text: 'ok' })
    await first
    const second = s.client.phrase(REQ)
    await tick()
    vi.advanceTimersByTime(499)
    h.say({ type: 'result', id: 2, text: 'ok' })
    await second
    expect(h.killed).toBe(false)
  })

  it('release ends the host and a question in flight, and a start in flight', async () => {
    const s = setup()
    const h = await ready(s)
    const p = s.client.phrase(REQ).catch((e: Error) => e)
    await tick()
    s.client.release()
    expect((await p as Error).name).toBe('BrainStopped')
    expect(h.killed).toBe(true)
    const t = setup()
    const q = t.client.warm()
    await tick()
    t.client.release()
    expect(await q).toMatchObject({ state: 'off' })
    expect(t.hosts[0].killed).toBe(true)
    // the host that was told to stop loading says ready late: nothing happens
    t.hosts[0].say({ type: 'ready' })
    expect(t.client.status().state).toBe('off')
  })

  it('a kill that throws is not fatal', async () => {
    const s = setup()
    const h = await ready(s)
    h.kill = () => { throw new Error('gone') }
    expect(() => s.client.release()).not.toThrow()
    const t = setup()
    const p = t.client.warm()
    await tick()
    t.hosts[0].kill = () => { throw new Error('gone') }
    vi.advanceTimersByTime(1001)
    expect(await p).toMatchObject({ state: 'unavailable' })
  })
})
