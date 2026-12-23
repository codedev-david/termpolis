// @vitest-environment node
// Hand control's tracker: the GPU-then-CPU choice, the mirrored landmarks, and the worker's messages (no worker, no model).
import { describe, expect, it, vi } from 'vitest'
import { createTrackerCore, linkWithoutHolding, mirror, type RawLandmarker } from '../../../src/renderer/src/lib/hand/trackerCore'
import { BROKEN_AFTER, createWorkerHost, type FromWorker } from '../../../src/renderer/src/lib/hand/trackerProtocol'

const pt = (x: number) => ({ x, y: 0.25, z: -0.1 })
const raw = (hands = [[pt(0.2), pt(0.9)]]): RawLandmarker & { close: ReturnType<typeof vi.fn> } => ({ detectForVideo: vi.fn(() => ({ landmarks: hands })), close: vi.fn() })

describe('trackerCore', () => {
  it('mirrors x about the middle of the picture and keeps y and z', () => {
    expect(mirror([[pt(0.2), pt(0.9)]])).toEqual([[{ x: 0.8, y: 0.25, z: -0.1 }, { x: expect.closeTo(0.1, 6), y: 0.25, z: -0.1 }]])
  })

  it('uses the GPU when it makes one, and detects mirrored', async () => {
    const lm = raw()
    const make = vi.fn(async () => lm)
    const core = await createTrackerCore(make)
    expect(core.delegate).toBe('GPU')
    expect(make).toHaveBeenCalledTimes(1)
    expect(core.detect('img', 5)[0][0].x).toBeCloseTo(0.8)
    expect(lm.detectForVideo).toHaveBeenCalledWith('img', 5)
    core.close()
    expect(lm.close).toHaveBeenCalled()
  })

  it('asks for the CPU first where the graphics are drawn in software: there the "GPU" is every processor at once', async () => {
    const asked: string[] = []
    const make = async (d: string) => { asked.push(d); if (asked.length === 3) throw new Error('no CPU build'); return raw() }
    expect((await createTrackerCore(make, true)).delegate).toBe('CPU')
    expect((await createTrackerCore(make, false)).delegate).toBe('GPU')
    expect((await createTrackerCore(make, true)).delegate).toBe('GPU')
    expect(asked).toEqual(['CPU', 'GPU', 'CPU', 'GPU'])
  })

  it('falls back to the CPU when the GPU will not, and throws when neither will', async () => {
    const lm = raw()
    const make = vi.fn(async (d: string) => { if (d === 'GPU') throw new Error('no gpu'); return lm })
    expect((await createTrackerCore(make)).delegate).toBe('CPU')
    await expect(createTrackerCore(async () => { throw new Error('none') })).rejects.toThrow('none')
  })
})

describe('linkWithoutHolding', () => {
  /** A context whose programs are ready after `after` looks. */
  const setup = (after: number, extension = true) => {
    const did: string[] = []
    let looks = 0
    const gl = {
      linkProgram: (p: object) => { did.push(`link ${(p as { name: string }).name}`) },
      getExtension: (name: string) => (extension && name === 'KHR_parallel_shader_compile' ? { COMPLETION_STATUS_KHR: 7 } : null),
      flush: () => { did.push('flush') },
      getProgramParameter: (_p: object, what: number) => { expect(what).toBe(7); return ++looks > after },
    }
    let naps = 0
    linkWithoutHolding(gl, () => { naps++ })
    return { gl, did, naps: () => naps }
  }

  it('looks and naps until the program is made, so the map can draw between the looks', () => {
    const s = setup(3)
    s.gl.linkProgram({ name: 'a' })
    expect(s.did).toEqual(['link a', 'flush'])
    expect(s.naps()).toBe(3)
  })

  it('only links where the graphics cannot say when a program is made', () => {
    const s = setup(3, false)
    s.gl.linkProgram({ name: 'a' })
    expect(s.did).toEqual(['link a'])
    expect(s.naps()).toBe(0)
  })

  it('gives up waiting on a program that is never made (the graphics process died)', () => {
    const s = setup(Infinity)
    s.gl.linkProgram({ name: 'a' })
    expect(s.naps()).toBeGreaterThan(100)
  })
})

describe('createWorkerHost', () => {
  const setup = (make = async () => raw()) => {
    const sent: FromWorker[] = []
    let t = 0
    const host = createWorkerHost((m) => sent.push(m), make, () => (t += 7))
    return { sent, host }
  }
  const bitmap = () => ({ close: vi.fn() })

  it('says ready with the delegate after init', async () => {
    const { sent, host } = setup()
    await host.handle({ type: 'init' })
    expect(sent).toEqual([{ type: 'ready', delegate: 'GPU' }])
  })

  it('hands on whether the graphics are drawn in software', async () => {
    const said: FromWorker[] = []
    await createWorkerHost((m) => said.push(m), async () => raw(), () => 0, () => true).handle({ type: 'init' })
    expect(said).toEqual([{ type: 'ready', delegate: 'CPU' }])
  })

  it('says failed with the reason when no landmarker can be made (an Error or a bare value)', async () => {
    const a = setup(async () => { throw new Error('no wasm') })
    await a.host.handle({ type: 'init' })
    expect(a.sent).toEqual([{ type: 'failed', reason: 'no wasm' }])
    const b = setup(async () => { throw 'plain' })
    await b.host.handle({ type: 'init' })
    expect(b.sent).toEqual([{ type: 'failed', reason: 'plain' }])
  })

  it('answers a frame with the hands and the time it took, and lets the picture go', async () => {
    const { sent, host } = setup()
    await host.handle({ type: 'init' })
    const bm = bitmap()
    await host.handle({ type: 'frame', bitmap: bm, t: 40 })
    expect(bm.close).toHaveBeenCalledTimes(1)
    const msg = sent[1] as Extract<FromWorker, { type: 'hands' }>
    expect(msg.type).toBe('hands')
    expect(msg.t).toBe(40)
    expect(msg.ms).toBe(7)
    expect(msg.hands[0][0].x).toBeCloseTo(0.8)
  })

  it('answers with no hands when there is no tracker yet, or the landmarker throws', async () => {
    const early = setup()
    const bm1 = bitmap()
    await early.host.handle({ type: 'frame', bitmap: bm1, t: 1 })
    expect(early.sent).toEqual([{ type: 'hands', t: 1, hands: [], ms: 7 }])
    expect(bm1.close).toHaveBeenCalled()

    const bad = raw()
    bad.detectForVideo = vi.fn(() => { throw new Error('bad frame') })
    const s = setup(async () => bad)
    await s.host.handle({ type: 'init' })
    const bm2 = bitmap()
    await s.host.handle({ type: 'frame', bitmap: bm2, t: 2 })
    expect(s.sent[1]).toMatchObject({ type: 'hands', t: 2, hands: [] })
    expect(bm2.close).toHaveBeenCalled()
  })

  it('says failed once the landmarker throws on BROKEN_AFTER pictures in a row (a graphics reset); one good picture starts the count again', async () => {
    const lm = raw()
    const said: FromWorker[] = []
    const host = createWorkerHost((m) => said.push(m), async () => lm, () => 0)
    await host.handle({ type: 'init' })
    const good = lm.detectForVideo
    const frames = async (n: number): Promise<void> => { for (let i = 0; i < n; i++) await host.handle({ type: 'frame', bitmap: { close: () => undefined }, t: i }) }
    const failed = (): number => said.filter((m) => m.type === 'failed').length
    lm.detectForVideo = () => { throw new Error('context lost') }
    await frames(BROKEN_AFTER - 1)
    lm.detectForVideo = good
    await frames(1)
    lm.detectForVideo = () => { throw new Error('context lost') }
    await frames(BROKEN_AFTER - 1)
    expect(failed()).toBe(0)
    await frames(1)
    expect(said.at(-1)).toEqual({ type: 'failed', reason: 'context lost' })
    expect(failed()).toBe(1)
  })

  it('closes the landmarker on close, and a close with none is harmless', async () => {
    const lm = raw()
    const s = setup(async () => lm)
    await s.host.handle({ type: 'close' })
    await s.host.handle({ type: 'init' })
    await s.host.handle({ type: 'close' })
    expect(lm.close).toHaveBeenCalledTimes(1)
    const bm = bitmap()
    await s.host.handle({ type: 'frame', bitmap: bm, t: 3 })
    expect(s.sent[s.sent.length - 1]).toMatchObject({ type: 'hands', hands: [] })
  })
})
