import { describe, it, expect, vi, afterEach } from 'vitest'
import { anyWebglAnswer, anyWebglNow, askAnyWebglAgain, askHardwareWebgl, asksInWorker, forgetHardwareWebgl, HARDWARE_WEBGL_DEADLINE_MS, hardwareWebglNow, hasHardwareWebgl, probeRenderer, probeWebgl, resetHardwareWebglForTests, warmHardwareWebgl, watchAnyWebgl, watchHardwareWebgl, WEBGL_GIVE_UP_MS } from '../../src/renderer/src/lib/webglSupport'

/**
 * Builds a fake WebGL2 context. `loseContext` is the assertion target for the leak fix:
 * the probe must hand its context back rather than leaving it live until GC.
 */
function fakeGl(opts: { renderer?: string | null; noDebugExt?: boolean; noLoseExt?: boolean; lost?: boolean } = {}) {
  const loseContext = vi.fn()
  const gl = {
    isContextLost: vi.fn(() => opts.lost ?? false),
    getExtension: vi.fn((name: string) => {
      if (name === 'WEBGL_debug_renderer_info') return opts.noDebugExt ? null : { UNMASKED_RENDERER_WEBGL: 37446 }
      if (name === 'WEBGL_lose_context') return opts.noLoseExt ? null : { loseContext }
      return null
    }),
    getParameter: vi.fn(() => opts.renderer ?? 'NVIDIA GeForce RTX 4080'),
  }
  return { gl, loseContext }
}

function stubContext(gl: unknown) {
  return vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => gl) as any)
}

afterEach(() => { vi.restoreAllMocks(); resetHardwareWebglForTests(); vi.useRealTimers() })

describe('hasHardwareWebgl', () => {
  it('accepts a real GPU renderer', () => {
    const { gl } = fakeGl({ renderer: 'ANGLE (NVIDIA GeForce RTX 4080 Direct3D11 vs_5_0 ps_5_0)' })
    stubContext(gl)
    expect(hasHardwareWebgl()).toBe(true)
  })

  it.each([
    ['SwiftShader', 'Google SwiftShader'],
    ['llvmpipe', 'Mesa/X.org llvmpipe (LLVM 15.0.7, 256 bits)'],
    ['softpipe', 'Mesa softpipe'],
    ['ANGLE software', 'ANGLE (Software Adapter Direct3D11)'],
    ['Microsoft Basic Render', 'Microsoft Basic Render Driver'],
  ])('rejects the %s software rasterizer', (_label, renderer) => {
    const { gl } = fakeGl({ renderer })
    stubContext(gl)
    expect(hasHardwareWebgl()).toBe(false)
  })

  it('treats a host with no debug extension as hardware, preserving shipped behaviour', () => {
    const { gl } = fakeGl({ noDebugExt: true })
    stubContext(gl)
    expect(hasHardwareWebgl()).toBe(true)
  })

  it('returns false when the host has no WebGL2 at all', () => {
    stubContext(null)
    expect(hasHardwareWebgl()).toBe(false)
  })

  it('returns false when getContext throws', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => {
      throw new Error('getContext blew up')
    }) as any)
    expect(hasHardwareWebgl()).toBe(false)
  })

  // The leak this module exists to prevent: browsers cap live WebGL contexts and evict the
  // oldest, so a probe context left alive can push a real terminal's renderer out and drop
  // that pane to the slow DOM renderer mid-session.
  it('releases the probe context on the hardware path', () => {
    const { gl, loseContext } = fakeGl({ renderer: 'NVIDIA GeForce RTX 4080' })
    stubContext(gl)
    hasHardwareWebgl()
    expect(loseContext).toHaveBeenCalledTimes(1)
  })

  it('releases the probe context on the software-rasterizer path too', () => {
    const { gl, loseContext } = fakeGl({ renderer: 'Google SwiftShader' })
    stubContext(gl)
    hasHardwareWebgl()
    expect(loseContext).toHaveBeenCalledTimes(1)
  })

  it('still answers when the host cannot release the context', () => {
    const { gl } = fakeGl({ renderer: 'NVIDIA GeForce RTX 4080', noLoseExt: true })
    stubContext(gl)
    expect(hasHardwareWebgl()).toBe(true)
  })

  // BUILDFLAKE: every terminal pane probed at mount, and each probe is a context made on the main thread with a
  // dozen round trips to the GPU process. With the GPU busy (software GL drawing the map) that was 2.5 to 4.6 s with
  // the page frozen, right as Build it opened its agent's terminal. The answer holds for the page: one probe.
  it('makes one context for the page: later probes answer from the first', () => {
    const { gl, loseContext } = fakeGl({ renderer: 'NVIDIA GeForce RTX 4080' })
    const spy = stubContext(gl)
    expect(hasHardwareWebgl()).toBe(true)
    expect(hasHardwareWebgl()).toBe(true)
    expect(hasHardwareWebgl()).toBe(true)
    expect(spy).toHaveBeenCalledTimes(1)
    expect(loseContext).toHaveBeenCalledTimes(1)
  })

  it('keeps a software answer for the page too', () => {
    const spy = stubContext(fakeGl({ renderer: 'Google SwiftShader' }).gl)
    expect(hasHardwareWebgl()).toBe(false)
    expect(hasHardwareWebgl()).toBe(false)
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it('probes again after forgetHardwareWebgl', () => {
    const spy = stubContext(fakeGl({ renderer: 'NVIDIA GeForce RTX 4080' }).gl)
    expect(hasHardwareWebgl()).toBe(true)
    spy.mockImplementation((() => fakeGl({ renderer: 'Google SwiftShader' }).gl) as any)
    forgetHardwareWebgl()
    expect(hasHardwareWebgl()).toBe(false)
    expect(spy).toHaveBeenCalledTimes(2)
  })

  // A lost context anywhere in the page (a terminal's, the map's) can mean the GPU process restarted, perhaps in
  // software, where the WebGL addon crashes: the next pane asks again.
  it('probes again once any canvas in the page loses its context', () => {
    const spy = stubContext(fakeGl({ renderer: 'NVIDIA GeForce RTX 4080' }).gl)
    expect(hasHardwareWebgl()).toBe(true)
    const canvas = document.createElement('canvas')
    document.body.appendChild(canvas)
    try {
      canvas.dispatchEvent(new Event('webglcontextlost'))
    } finally {
      canvas.remove()
    }
    spy.mockImplementation((() => fakeGl({ renderer: 'Google SwiftShader' }).gl) as any)
    expect(hasHardwareWebgl()).toBe(false)
    expect(spy).toHaveBeenCalledTimes(2)
  })

  it('does not keep an answer it got without a context: no WebGL2, or getContext throwing', () => {
    const spy = stubContext(null)
    expect(hasHardwareWebgl()).toBe(false)
    spy.mockImplementation((() => { throw new Error('getContext blew up') }) as any)
    expect(hasHardwareWebgl()).toBe(false)
    spy.mockImplementation((() => fakeGl({ renderer: 'NVIDIA GeForce RTX 4080' }).gl) as any)
    expect(hasHardwareWebgl()).toBe(true)
    expect(spy).toHaveBeenCalledTimes(3)
  })
})

// BUILDFLAKE, part two: keeping the answer did nothing for the page's first pane (Build it's agent terminal, with the
// Lumopolis home opened first), and asking on the page's thread at start froze the launch instead (the command
// palette missed its 5 s twice in 32 tries, soak 46174111555). So the app asks in a worker, off the main thread.
class FakeWorker {
  static made: FakeWorker[] = []
  onmessage: ((e: MessageEvent) => void) | null = null
  onerror: ((e: Event) => void) | null = null
  terminate = vi.fn()
  constructor() { FakeWorker.made.push(this) }
  answer(data: unknown): void { this.onmessage?.({ data } as MessageEvent) }
  fail(): void { this.onerror?.(new Event('error')) }
}
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

describe('the probe worker', () => {
  afterEach(() => { FakeWorker.made = [] })

  it('warmHardwareWebgl asks the worker at once, keeps its answer, and makes no context on the page', async () => {
    const spy = stubContext(fakeGl({ renderer: 'NVIDIA GeForce RTX 4080' }).gl)
    warmHardwareWebgl(FakeWorker as unknown as new () => Worker)
    expect(FakeWorker.made).toHaveLength(1)
    expect(hardwareWebglNow()).toBeNull() // still asking: no second worker
    expect(FakeWorker.made).toHaveLength(1)
    FakeWorker.made[0].answer('ANGLE (Apple M2)')
    await flush()
    expect(FakeWorker.made[0].terminate).toHaveBeenCalled()
    expect(hardwareWebglNow()).toBe(true)
    expect(await askHardwareWebgl()).toBe(true)
    expect(FakeWorker.made).toHaveLength(1)
    expect(spy).not.toHaveBeenCalled()
  })

  it('a software answer is kept as false', async () => {
    warmHardwareWebgl(FakeWorker as unknown as new () => Worker)
    const asked = askHardwareWebgl()
    FakeWorker.made[0].answer('Google SwiftShader')
    expect(await asked).toBe(false)
    expect(hardwareWebglNow()).toBe(false)
  })

  // FLAKES R1 (FR-3): the answer holds for its generation, so no pane is left on the DOM while a later one retries
  // and gets the GPU (Codex webglSupport.ts:104).
  it('no context, a worker error, or a worker that cannot start is none, kept for the generation', async () => {
    warmHardwareWebgl(FakeWorker as unknown as new () => Worker)
    const first = askHardwareWebgl()
    FakeWorker.made[0].answer(null)
    expect(await first).toBe(false)
    expect(hardwareWebglNow()).toBe(false)
    expect(await askHardwareWebgl()).toBe(false)
    expect(FakeWorker.made).toHaveLength(1)
    forgetHardwareWebgl()
    const second = askHardwareWebgl()
    expect(FakeWorker.made).toHaveLength(2)
    FakeWorker.made[1].fail()
    expect(await second).toBe(false)
    expect(hardwareWebglNow()).toBe(false)
    expect(FakeWorker.made).toHaveLength(2)
    forgetHardwareWebgl()
    expect(hardwareWebglNow()).toBeNull()
    FakeWorker.made[2].answer('')
    expect(hardwareWebglNow()).toBe(true) // a hidden renderer counts as hardware
    resetHardwareWebglForTests()
    warmHardwareWebgl(class { constructor() { throw new Error('no workers here') } } as unknown as new () => Worker)
    expect(hardwareWebglNow()).toBe(false)
    expect(await askHardwareWebgl()).toBe(false)
  })

  it('a worker whose terminate throws still answers', async () => {
    warmHardwareWebgl(FakeWorker as unknown as new () => Worker)
    FakeWorker.made[0].terminate.mockImplementation(() => { throw new Error('gone') })
    FakeWorker.made[0].answer('NVIDIA')
    expect(await askHardwareWebgl()).toBe(true)
  })

  // Codex probe (webgl.test.ts): 'rejects a hardware answer invalidated before delivery'. A context lost while the
  // worker asks starts a new generation: the old worker's reply is ignored, and whoever waits gets the new answer.
  it("a reply from a generation a lost context ended is ignored; whoever waits gets the next generation's answer", async () => {
    warmHardwareWebgl(FakeWorker as unknown as new () => Worker)
    const answers: boolean[] = []
    void askHardwareWebgl().then((ok) => answers.push(ok))
    forgetHardwareWebgl()
    expect(FakeWorker.made[0].terminate).toHaveBeenCalled()
    expect(FakeWorker.made).toHaveLength(2) // asked again at once: someone waits
    FakeWorker.made[0].answer('NVIDIA')
    await flush()
    expect(answers).toEqual([])
    expect(hardwareWebglNow()).toBeNull()
    FakeWorker.made[1].answer('Google SwiftShader')
    await flush()
    expect(answers).toEqual([false])
    expect(hardwareWebglNow()).toBe(false)
    // Nobody waiting: a forget asks nothing until the next ask.
    forgetHardwareWebgl()
    expect(FakeWorker.made).toHaveLength(2)
    expect(hardwareWebglNow()).toBeNull()
    expect(FakeWorker.made).toHaveLength(3)
    // A reply its own generation already answered (an error, then a late message) changes nothing.
    FakeWorker.made[2].fail()
    FakeWorker.made[2].answer('NVIDIA')
    expect(hardwareWebglNow()).toBe(false)
  })

  // Codex probe: 'terminates a silent worker and settles its shared promise'. OPENHANG (OF-3): the deadline settles
  // the terminals' answer as none, but the worker goes on asking for the World. OF-34: a late SOFTWARE reply answers
  // only the World's question (a late hardware one upgrades the terminals: the OF-34 block below).
  it("a worker silent for the deadline: the terminals' answer is none; a late software reply answers only the World's question", async () => {
    vi.useFakeTimers()
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    warmHardwareWebgl(FakeWorker as unknown as new () => Worker)
    const asked = askHardwareWebgl()
    await vi.advanceTimersByTimeAsync(HARDWARE_WEBGL_DEADLINE_MS - 1)
    expect(hardwareWebglNow()).toBeNull()
    await vi.advanceTimersByTimeAsync(1)
    expect(await asked).toBe(false)
    expect(HARDWARE_WEBGL_DEADLINE_MS).toBe(3000)
    expect(info.mock.calls.map((c) => c[0])).toEqual(['[webgl] terminals render on the DOM (no answer in 3000 ms)'])
    expect(FakeWorker.made[0].terminate).not.toHaveBeenCalled()
    expect(anyWebglNow()).toBeNull()
    expect(FakeWorker.made).toHaveLength(1)
    FakeWorker.made[0].answer({ renderer: 'Google SwiftShader', any: true })
    expect(FakeWorker.made[0].terminate).toHaveBeenCalled()
    expect(hardwareWebglNow()).toBe(false)
    expect(anyWebglNow()).toBe(true)
    expect(info).toHaveBeenCalledTimes(1)
    expect(FakeWorker.made).toHaveLength(1)
  })

  // OF-34 (DSN, OF-25 W2 (1)(c)): a probe slower than the deadline (a held launch: an endpoint agent holding each new
  // process) kept none for the whole generation, so a machine with a real GPU stayed on the DOM renderer until a context
  // was lost. The deadline's none is provisional: the worker's own late answer, if hardware, upgrades the terminals,
  // once, for that generation. A none the worker gave (software GL, no WebGL2, an error, the give-up) is final as before.
  describe('OF-34: an answer after the deadline', () => {
    const pastDeadline = async (): Promise<{ info: ReturnType<typeof vi.spyOn>; seen: boolean[] }> => {
      vi.useFakeTimers()
      const info = vi.spyOn(console, 'info').mockImplementation(() => undefined)
      warmHardwareWebgl(FakeWorker as unknown as new () => Worker)
      const seen: boolean[] = []
      watchHardwareWebgl((hardware) => seen.push(hardware))
      await vi.advanceTimersByTimeAsync(HARDWARE_WEBGL_DEADLINE_MS)
      expect(seen).toEqual([false])
      expect(hardwareWebglNow()).toBe(false)
      return { info, seen }
    }

    it('a hardware one upgrades the terminals: every pane still watching is offered it, panes after find it kept, once', async () => {
      const { info, seen } = await pastDeadline()
      FakeWorker.made[0].answer({ renderer: 'ANGLE (NVIDIA GeForce RTX 4080)', any: true })
      expect(seen).toEqual([false, true])
      expect(hardwareWebglNow()).toBe(true)
      expect(await askHardwareWebgl()).toBe(true)
      expect(anyWebglNow()).toBe(true)
      expect(FakeWorker.made[0].terminate).toHaveBeenCalled()
      expect(info.mock.calls.map((c) => c[0])).toEqual([
        '[webgl] terminals render on the DOM (no answer in 3000 ms)',
        '[webgl] terminals render on the WebGL canvas (ANGLE (NVIDIA GeForce RTX 4080), answered after the 3000 ms deadline)',
      ])
      FakeWorker.made[0].answer({ renderer: 'NVIDIA', any: true }) // a second reply: nothing
      expect(seen).toEqual([false, true])
      expect(FakeWorker.made).toHaveLength(1)
      expect(vi.getTimerCount()).toBe(0)
    })

    it('a hidden renderer name late counts as hardware, as it does in time', async () => {
      const { seen } = await pastDeadline()
      FakeWorker.made[0].answer({ renderer: '', any: true })
      expect(seen).toEqual([false, true])
      expect(hardwareWebglNow()).toBe(true)
    })

    it.each([
      ['software GL', { renderer: 'Google SwiftShader', any: true }],
      ['Microsoft Basic Render', 'Microsoft Basic Render Driver'],
      ['no WebGL2 (WebGL1 only)', { renderer: null, any: true }],
      ['no WebGL at all (TERMPOLIS_DISABLE_GPU)', { renderer: null, any: false }],
      ['a worker error', 'error'],
    ])('%s after it leaves the terminals on the DOM, as before', async (_label, reply) => {
      const { info, seen } = await pastDeadline()
      if (reply === 'error') FakeWorker.made[0].fail()
      else FakeWorker.made[0].answer(reply)
      expect(seen).toEqual([false])
      expect(hardwareWebglNow()).toBe(false)
      expect(info).toHaveBeenCalledTimes(1)
    })

    it('a late reply from an older generation upgrades nothing; the new generation\'s own late one does', async () => {
      const { seen } = await pastDeadline()
      forgetHardwareWebgl() // a context lost in the page: a new generation, asked again for the watching pane
      expect(FakeWorker.made).toHaveLength(2)
      FakeWorker.made[0].answer({ renderer: 'NVIDIA', any: true })
      expect(seen).toEqual([false])
      expect(hardwareWebglNow()).toBeNull()
      await vi.advanceTimersByTimeAsync(HARDWARE_WEBGL_DEADLINE_MS)
      expect(seen).toEqual([false, false])
      FakeWorker.made[1].answer({ renderer: 'NVIDIA', any: true })
      expect(seen).toEqual([false, false, true])
      expect(hardwareWebglNow()).toBe(true)
    })

    it("a new generation answered in time is settled as in time: the old deadline's none is not carried over", async () => {
      const { seen } = await pastDeadline()
      forgetHardwareWebgl()
      FakeWorker.made[1].answer({ renderer: 'Google SwiftShader', any: true })
      expect(seen).toEqual([false, false])
      expect(hardwareWebglNow()).toBe(false)
    })

    it("a late none is final: the World's question asked again then, answered hardware, upgrades nothing", async () => {
      const { seen } = await pastDeadline()
      FakeWorker.made[0].answer({ renderer: 'Google SwiftShader', any: true })
      askAnyWebglAgain()
      expect(FakeWorker.made).toHaveLength(2)
      FakeWorker.made[1].answer({ renderer: 'NVIDIA', any: true })
      expect(seen).toEqual([false])
      expect(hardwareWebglNow()).toBe(false)
    })

    it('after the give-up nothing upgrades', async () => {
      const { seen } = await pastDeadline()
      await vi.advanceTimersByTimeAsync(WEBGL_GIVE_UP_MS - HARDWARE_WEBGL_DEADLINE_MS)
      expect(FakeWorker.made[0].terminate).toHaveBeenCalled()
      FakeWorker.made[0].answer({ renderer: 'NVIDIA', any: true })
      expect(seen).toEqual([false])
      expect(hardwareWebglNow()).toBe(false)
    })

    it("a none the worker gave is final: the World's question asked again, past its deadline, upgrades nothing", async () => {
      vi.useFakeTimers()
      vi.spyOn(console, 'info').mockImplementation(() => undefined)
      warmHardwareWebgl(FakeWorker as unknown as new () => Worker)
      const seen: boolean[] = []
      watchHardwareWebgl((hardware) => seen.push(hardware))
      FakeWorker.made[0].answer({ renderer: 'Google SwiftShader', any: true })
      expect(seen).toEqual([false])
      askAnyWebglAgain()
      expect(FakeWorker.made).toHaveLength(2)
      await vi.advanceTimersByTimeAsync(HARDWARE_WEBGL_DEADLINE_MS)
      FakeWorker.made[1].answer({ renderer: 'NVIDIA', any: true })
      expect(seen).toEqual([false])
      expect(hardwareWebglNow()).toBe(false)
      expect(anyWebglNow()).toBe(true)
    })
  })

  it('a worker silent until it is given up on is terminated, and there is no WebGL for the generation', async () => {
    vi.useFakeTimers()
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    warmHardwareWebgl(FakeWorker as unknown as new () => Worker)
    const seen: boolean[] = []
    watchAnyWebgl((any) => seen.push(any))
    await vi.advanceTimersByTimeAsync(WEBGL_GIVE_UP_MS - 1)
    expect(FakeWorker.made[0].terminate).not.toHaveBeenCalled()
    expect(seen).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(FakeWorker.made[0].terminate).toHaveBeenCalled()
    expect(seen).toEqual([false])
    expect(anyWebglNow()).toBe(false)
    expect(hardwareWebglNow()).toBe(false)
    expect(info.mock.calls.map((c) => c[0])).toContain(`[webgl] no answer from the GPU in ${WEBGL_GIVE_UP_MS} ms: no WebGL`)
    FakeWorker.made[0].answer({ renderer: 'NVIDIA', any: true })
    expect(anyWebglNow()).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('an answer in time clears the deadline', () => {
    vi.useFakeTimers()
    warmHardwareWebgl(FakeWorker as unknown as new () => Worker)
    FakeWorker.made[0].answer('NVIDIA')
    expect(vi.getTimerCount()).toBe(0)
    expect(hardwareWebglNow()).toBe(true)
  })

  // OPENHANG (OF-3): each ask's deadline and give-up first check that the ask is still the page's. An ask's end clears
  // both, so this shows what one that fires anyway (its clear lost) does: nothing, to whichever generation asks now.
  it("an ended ask's deadline and give-up that fire anyway change nothing for the next generation's ask", async () => {
    vi.useFakeTimers()
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    warmHardwareWebgl(FakeWorker as unknown as new () => Worker)
    const seen: boolean[] = []
    watchHardwareWebgl((hardware) => seen.push(hardware))
    vi.spyOn(globalThis, 'clearTimeout').mockImplementation(() => undefined)
    FakeWorker.made[0].answer({ renderer: 'NVIDIA', any: true })
    expect(seen).toEqual([true])
    await vi.advanceTimersByTimeAsync(1000)
    forgetHardwareWebgl()
    expect(FakeWorker.made).toHaveLength(2)
    // The first ask's deadline (t = 3000) finds the second asking: the second's answer is still to come.
    await vi.advanceTimersByTimeAsync(HARDWARE_WEBGL_DEADLINE_MS - 1000)
    expect(hardwareWebglNow()).toBeNull()
    expect(seen).toEqual([true])
    // The second ask's own deadline (t = 4000) does settle the terminals' answer.
    await vi.advanceTimersByTimeAsync(1000)
    expect(seen).toEqual([true, false])
    // The first ask's give-up (t = 300000) finds the second still asking for the World: its worker goes on.
    await vi.advanceTimersByTimeAsync(WEBGL_GIVE_UP_MS - HARDWARE_WEBGL_DEADLINE_MS - 1000)
    expect(FakeWorker.made[1].terminate).not.toHaveBeenCalled()
    expect(anyWebglNow()).toBeNull()
    expect(info.mock.calls.map((c) => c[0])).toEqual([
      '[webgl] terminals render on the WebGL canvas (NVIDIA)',
      '[webgl] terminals render on the DOM (no answer in 3000 ms)',
    ])
    FakeWorker.made[1].answer({ renderer: 'NVIDIA', any: true })
    expect(anyWebglNow()).toBe(true)
    expect(FakeWorker.made).toHaveLength(2)
  })

  // Codex probe: 'shows that a failed startup has no retry until another ask' (webglSupport.ts:46/:104/:124). Every
  // pane waiting when an answer comes is offered it, not only the panes that mount after.
  it('every pane waiting when the answer comes is offered it, again after a lost context, until it stops watching', () => {
    warmHardwareWebgl(FakeWorker as unknown as new () => Worker)
    const first: boolean[] = []
    const second: boolean[] = []
    const stopFirst = watchHardwareWebgl((ok) => first.push(ok))
    watchHardwareWebgl(() => { throw new Error('one pane broke') })
    watchHardwareWebgl((ok) => second.push(ok))
    expect(FakeWorker.made).toHaveLength(1) // the worker already asking: no second
    FakeWorker.made[0].fail()
    expect(first).toEqual([false])
    expect(second).toEqual([false])
    // A later pane gets the kept none and starts no worker of its own.
    expect(hardwareWebglNow()).toBe(false)
    expect(FakeWorker.made).toHaveLength(1)
    // A context lost in the page: panes still waiting are asked for again, and offered the new answer.
    forgetHardwareWebgl()
    expect(FakeWorker.made).toHaveLength(2)
    FakeWorker.made[1].answer('ANGLE (Apple M2)')
    expect(first).toEqual([false, true])
    expect(second).toEqual([false, true])
    stopFirst()
    forgetHardwareWebgl()
    FakeWorker.made[2].answer('NVIDIA')
    expect(first).toEqual([false, true])
    expect(second).toEqual([false, true, true])
  })

  it('logs one line per answer: what the terminals render on, and why', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    warmHardwareWebgl(FakeWorker as unknown as new () => Worker)
    FakeWorker.made[0].answer('ANGLE (Apple M2)')
    forgetHardwareWebgl()
    hardwareWebglNow()
    FakeWorker.made[1].answer('')
    forgetHardwareWebgl()
    hardwareWebglNow()
    FakeWorker.made[2].answer(null)
    forgetHardwareWebgl()
    hardwareWebglNow()
    FakeWorker.made[3].answer('Google SwiftShader')
    expect(info.mock.calls.map((c) => c[0])).toEqual([
      '[webgl] terminals render on the WebGL canvas (ANGLE (Apple M2))',
      '[webgl] terminals render on the WebGL canvas (renderer hidden)',
      '[webgl] terminals render on the DOM (no hardware context)',
      '[webgl] terminals render on the DOM (Google SwiftShader)'
    ])
  })

  it('with no worker given, watching starts nothing', () => {
    const seen: boolean[] = []
    const stop = watchHardwareWebgl((ok) => seen.push(ok))
    forgetHardwareWebgl()
    stop()
    expect(seen).toEqual([])
  })

  it("a canvas in the page losing its context drops the worker's answer too", async () => {
    warmHardwareWebgl(FakeWorker as unknown as new () => Worker)
    FakeWorker.made[0].answer('NVIDIA')
    await flush()
    const canvas = document.createElement('canvas')
    document.body.appendChild(canvas)
    canvas.dispatchEvent(new Event('webglcontextlost'))
    canvas.remove()
    expect(hardwareWebglNow()).toBeNull()
  })

  it('with no worker given, both asks probe on the page', async () => {
    const spy = stubContext(fakeGl({ renderer: 'NVIDIA GeForce RTX 4080' }).gl)
    expect(await askHardwareWebgl()).toBe(true)
    forgetHardwareWebgl()
    expect(hardwareWebglNow()).toBe(true)
    expect(spy).toHaveBeenCalledTimes(2)
  })
})

// OPENHANG (OF-3): the World's question, whether the page can make any WebGL context at all, is the worker's too.
describe("the World's question", () => {
  afterEach(() => { FakeWorker.made = [] })

  it('with no worker given, there is no answer and nothing is asked: the page asks on its own thread', () => {
    expect(asksInWorker()).toBe(false)
    expect(anyWebglNow()).toBeNull()
    askAnyWebglAgain()
    expect(FakeWorker.made).toHaveLength(0)
  })

  it('is answered by the same reply as the terminals, and kept', () => {
    warmHardwareWebgl(FakeWorker as unknown as new () => Worker)
    expect(asksInWorker()).toBe(true)
    expect(anyWebglNow()).toBeNull()
    expect(FakeWorker.made).toHaveLength(1)
    FakeWorker.made[0].answer({ renderer: 'Google SwiftShader', any: true })
    expect(anyWebglNow()).toBe(true) // software GL draws the World, not the terminals
    expect(hardwareWebglNow()).toBe(false)
    expect(FakeWorker.made).toHaveLength(1)
  })

  it("is still asked of the worker when the terminals' answer was kept on the page's own thread before a worker was given", () => {
    const spy = stubContext(fakeGl({ renderer: 'NVIDIA GeForce RTX 4080' }).gl)
    expect(hasHardwareWebgl()).toBe(true) // the terminals' answer is kept; the World's is not
    expect(anyWebglNow()).toBeNull()
    warmHardwareWebgl(FakeWorker as unknown as new () => Worker)
    expect(FakeWorker.made).toHaveLength(1)
    FakeWorker.made[0].answer({ renderer: 'NVIDIA', any: true })
    expect(anyWebglNow()).toBe(true)
    expect(hardwareWebglNow()).toBe(true)
    expect(spy).toHaveBeenCalledTimes(1) // the one main-thread probe, before the worker: none after it
  })

  it('reads each kind of reply: an older bare name, WebGL1 only, none, and anything else', () => {
    warmHardwareWebgl(FakeWorker as unknown as new () => Worker)
    FakeWorker.made[0].answer('NVIDIA')
    expect([hardwareWebglNow(), anyWebglNow()]).toEqual([true, true])
    forgetHardwareWebgl()
    anyWebglNow()
    FakeWorker.made[1].answer({ renderer: null, any: true })
    expect([hardwareWebglNow(), anyWebglNow()]).toEqual([false, true])
    forgetHardwareWebgl()
    anyWebglNow()
    FakeWorker.made[2].answer({ renderer: 7, any: 'yes' })
    expect([hardwareWebglNow(), anyWebglNow()]).toEqual([false, false])
    forgetHardwareWebgl()
    anyWebglNow()
    FakeWorker.made[3].answer(42)
    expect([hardwareWebglNow(), anyWebglNow()]).toEqual([false, false])
  })

  it('every watcher is offered the answer, a broken one does not stop the rest, and a lost context asks again', () => {
    warmHardwareWebgl(FakeWorker as unknown as new () => Worker)
    FakeWorker.made[0].answer({ renderer: null, any: false })
    const seen: boolean[] = []
    const stop = watchAnyWebgl((any) => seen.push(any))
    watchAnyWebgl(() => { throw new Error('one watcher broke') })
    expect(FakeWorker.made).toHaveLength(1) // both answers kept: nothing asked
    forgetHardwareWebgl()
    expect(FakeWorker.made).toHaveLength(2) // someone watches: asked again at once
    FakeWorker.made[1].answer({ renderer: 'ANGLE (Apple M2)', any: true })
    expect(seen).toEqual([true])
    stop()
    forgetHardwareWebgl()
    FakeWorker.made[2].answer({ renderer: null, any: false })
    expect(seen).toEqual([true])
  })

  it('askAnyWebglAgain asks afresh even with both answers kept, and leaves the kept terminals answer as it was', () => {
    warmHardwareWebgl(FakeWorker as unknown as new () => Worker)
    FakeWorker.made[0].answer({ renderer: null, any: false })
    const seen: boolean[] = []
    watchAnyWebgl((any) => seen.push(any))
    askAnyWebglAgain()
    expect(FakeWorker.made).toHaveLength(2)
    askAnyWebglAgain() // one asking already: no second
    expect(FakeWorker.made).toHaveLength(2)
    FakeWorker.made[1].answer({ renderer: 'NVIDIA', any: true })
    expect(seen).toEqual([true])
    expect(anyWebglNow()).toBe(true)
    expect(hardwareWebglNow()).toBe(false)
  })

  it('anyWebglAnswer gives the answer and when it came (e2e, OF-8); a lost context forgets both', () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(1234.5)
    expect(anyWebglAnswer()).toEqual({ any: null, atMs: null })
    warmHardwareWebgl(FakeWorker as unknown as new () => Worker)
    expect(anyWebglAnswer()).toEqual({ any: null, atMs: null })
    now.mockReturnValue(4321)
    FakeWorker.made[0].answer({ renderer: null, any: true })
    expect(anyWebglAnswer()).toEqual({ any: true, atMs: 4321 })
    forgetHardwareWebgl()
    expect(anyWebglAnswer()).toEqual({ any: null, atMs: null })
    anyWebglNow()
    now.mockReturnValue(9000)
    FakeWorker.made[1].answer({ renderer: null, any: false })
    expect(anyWebglAnswer()).toEqual({ any: false, atMs: 9000 })
  })
})

describe('probeWebgl', () => {
  it('asks WebGL2 first, and with none, whether WebGL1 can be made; every context is handed back', () => {
    const two = fakeGl({ renderer: 'Apple M2' })
    const kinds: string[] = []
    expect(probeWebgl((kind) => { kinds.push(kind); return two.gl as never })).toEqual({ renderer: 'Apple M2', any: true })
    expect(kinds).toEqual(['webgl2'])
    expect(two.loseContext).toHaveBeenCalledTimes(1)
    const one = fakeGl({ renderer: 'Mesa' })
    kinds.length = 0
    expect(probeWebgl((kind) => { kinds.push(kind); return kind === 'webgl' ? one.gl as never : null })).toEqual({ renderer: null, any: true })
    expect(kinds).toEqual(['webgl2', 'webgl'])
    expect(one.loseContext).toHaveBeenCalledTimes(1)
    expect(probeWebgl(() => null)).toEqual({ renderer: null, any: false })
    expect(probeWebgl(() => { throw new Error('no') })).toEqual({ renderer: null, any: false })
  })
})

describe('outside a page', () => {
  afterEach(() => { vi.unstubAllGlobals() })
  it('is false with no document, and keeps nothing', () => {
    vi.stubGlobal('document', undefined)
    expect(hasHardwareWebgl()).toBe(false)
    vi.unstubAllGlobals()
    stubContext(fakeGl({ renderer: 'NVIDIA' }).gl)
    expect(hasHardwareWebgl()).toBe(true)
  })
})

describe('probeRenderer', () => {
  it("names the renderer, '' when hidden, null with no context or a throw, and hands the context back", () => {
    const { gl, loseContext } = fakeGl({ renderer: 'Apple M2' })
    expect(probeRenderer(() => gl as never)).toBe('Apple M2')
    expect(loseContext).toHaveBeenCalledTimes(1)
    // Codex probe: 'does not classify an already lost context as hardware'. Lost before it is asked: none, and its
    // renderer never read.
    const lost = fakeGl({ renderer: 'NVIDIA', lost: true })
    expect(probeRenderer(() => lost.gl as never)).toBeNull()
    expect(lost.gl.getParameter).not.toHaveBeenCalled()
    expect(probeRenderer(() => fakeGl({ noDebugExt: true }).gl as never)).toBe('')
    expect(probeRenderer(() => null)).toBeNull()
    expect(probeRenderer(() => { throw new Error('no') })).toBeNull()
  })
})

describe('webglProbe.worker', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.resetModules() })

  it('posts the renderer an OffscreenCanvas context names, and that a context could be made', async () => {
    const { gl } = fakeGl({ renderer: 'Google SwiftShader' })
    const getContext = vi.fn(() => gl)
    vi.stubGlobal('OffscreenCanvas', class { getContext = getContext })
    const post = vi.fn()
    vi.stubGlobal('postMessage', post)
    await import('../../src/renderer/src/lib/webglProbe.worker')
    expect(getContext).toHaveBeenCalledWith('webgl2')
    expect(post).toHaveBeenCalledWith({ renderer: 'Google SwiftShader', any: true })
  })

  it('with WebGL1 only, posts no renderer but that a context could be made', async () => {
    const { gl } = fakeGl({ renderer: 'Mesa' })
    const getContext = vi.fn((kind: string) => (kind === 'webgl' ? gl : null))
    vi.stubGlobal('OffscreenCanvas', class { getContext = getContext })
    const post = vi.fn()
    vi.stubGlobal('postMessage', post)
    await import('../../src/renderer/src/lib/webglProbe.worker')
    expect(getContext.mock.calls.map((c) => c[0])).toEqual(['webgl2', 'webgl'])
    expect(post).toHaveBeenCalledWith({ renderer: null, any: true })
  })

  it('posts none with no OffscreenCanvas in the worker', async () => {
    vi.stubGlobal('OffscreenCanvas', undefined)
    const post = vi.fn()
    vi.stubGlobal('postMessage', post)
    await import('../../src/renderer/src/lib/webglProbe.worker')
    expect(post).toHaveBeenCalledWith({ renderer: null, any: false })
  })
})
