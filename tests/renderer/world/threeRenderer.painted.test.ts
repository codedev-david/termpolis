// threeRenderer: the painted check's mask and loop hold (look spec §5.3 item 4; LEAD ruling 12-11 (1), the exact mask;
// TEST ONLY, in threeRenderer). coverage() reads back the pixels the scene draws on, exactly (drawn over black, then over
// white), so the check never reads a pixel the frame draws; holdLoops holds the looping motions, the opening turn and the
// camera so two shots are taken at one phase; setBloom draws them without the glow.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { coverageBits, createThreeRenderer, type Coverage, type ThreeRenderer } from '../../../src/renderer/src/world/engine/threeRenderer'
import { boxCanvas, DEFAULT_OPTS, FakeWebGLRenderer, gpu, sceneOf, smallCity, smallText, withHarness } from './threeHarness'

vi.mock('three', async (orig) => ({ ...(await orig<typeof import('three')>()), WebGLRenderer: (await import('./threeHarness')).FakeWebGLRenderer }))
vi.mock('three/examples/jsm/postprocessing/EffectComposer.js', async () => ({ EffectComposer: (await import('./threeHarness')).FakeEffectComposer }))
vi.mock('three/examples/jsm/postprocessing/RenderPass.js', async () => ({ RenderPass: (await import('./threeHarness')).FakeRenderPass }))
vi.mock('three/examples/jsm/postprocessing/UnrealBloomPass.js', async () => ({ UnrealBloomPass: (await import('./threeHarness')).FakeUnrealBloomPass }))
vi.mock('three/examples/jsm/postprocessing/OutputPass.js', async () => ({ OutputPass: (await import('./threeHarness')).FakeOutputPass }))

const h = withHarness()

/** The covered pixels of a coverage, as indices y * width + x (y from the top). */
function coveredOf(c: Coverage): number[] {
  const bytes = Buffer.from(c.bits, 'base64')
  const out: number[] = []
  for (let i = 0; i < c.buffer[0] * c.buffer[1]; i++) if ((bytes[i >> 3] >> (i & 7)) & 1) out.push(i)
  expect(bytes.length).toBe(Math.ceil((c.buffer[0] * c.buffer[1]) / 8))
  return out
}

describe('coverageBits', () => {
  /** A `w` x `h` read-back (RGBA, rows from the bottom) of `rgb`, with `set` pixels ([x, y], y from the top) changed. */
  const read = (w: number, h: number, rgb: number, set: Array<[number, number, number[]]> = []): Uint8Array => {
    const px = new Uint8Array(w * h * 4)
    for (let i = 0; i < w * h; i++) px.set([rgb, rgb, rgb, 255], i * 4)
    for (const [x, y, v] of set) px.set(v, ((h - 1 - y) * w + x) * 4)
    return px
  }

  it('covers a pixel read other than black over black, or other than white over white, however faint; rows top first', () => {
    // (0, 0) top left lit over black; (2, 0) top right a level short of white over white; (1, 1) its blue 1 over black.
    const black = read(3, 2, 0, [[0, 0, [9, 9, 9, 255]], [1, 1, [0, 0, 1, 255]]])
    const white = read(3, 2, 255, [[2, 0, [254, 255, 255, 255]]])
    const c: Coverage = { css: [3, 2], buffer: [3, 2], bits: coverageBits(black, white, 3, 2) }
    expect(coveredOf(c)).toEqual([0, 2, 4])
  })

  it('reads no alpha: a pixel black over black and white over white is free whatever its alpha', () => {
    const black = read(2, 1, 0, [[0, 0, [0, 0, 0, 0]]])
    const white = read(2, 1, 255, [[0, 0, [255, 255, 255, 7]]])
    expect(coveredOf({ css: [2, 1], buffer: [2, 1], bits: coverageBits(black, white, 2, 1) })).toEqual([])
  })

  it('refuses read-backs of another size than the buffer', () => {
    expect(() => coverageBits(new Uint8Array(4), new Uint8Array(8), 2, 1)).toThrow(/8 bytes/)
  })
})

describe('the renderer: coverage, holdLoops, loopState and setBloom', () => {
  /** A high-quality renderer (bloom, stars, dust) at 800 x 600, in motion, with smallCity drawn and a frame shown. */
  function made(): ThreeRenderer {
    const r = createThreeRenderer(h.host, { ...DEFAULT_OPTS, quality: 'high', reducedMotion: false })
    boxCanvas(r.canvas, 800, 600)
    r.draw(smallCity(), smallText(), false)
    h.frames.step()
    return r
  }

  it('coverage(): the scene drawn over black, then white, to the canvas, cleared; read back exactly; the frame drawn again; nothing woken', () => {
    const r = made()
    h.frames.run(10)
    const fake = gpu.renderers[0]
    const proto = FakeWebGLRenderer.prototype as unknown as Record<string, unknown>
    // The composer leaves its own target bound: coverage() draws to the canvas (null) and puts it back.
    const composerTarget = { composer: true }
    let current: unknown = composerTarget
    const targets: unknown[] = []
    proto.getRenderTarget = vi.fn(() => current)
    proto.setRenderTarget = vi.fn((t: unknown) => { targets.push(t); current = t })
    try {
      fake.autoClear = false
      const background = sceneOf().background
      const gl = fake.getContext()
      const [bw, bh] = [gl.drawingBufferWidth, gl.drawingBufferHeight]
      gpu.covered = [[0, 0], [bw - 1, bh - 1], [5, 3]]
      const drawn = r.drawnCounts().frames
      const pending = h.frames.pending()
      const renders = fake.backgrounds.length
      const composed = gpu.composers[0].renders
      const c = r.coverage()
      expect(c.css).toEqual([800, 600])
      expect(c.buffer).toEqual([bw, bh])
      expect(coveredOf(c)).toEqual([0, 3 * bw + 5, bh * bw - 1])
      // Two draws of the scene, over black and over white, cleared, to the canvas; then the shown frame, through the composer.
      expect(fake.backgrounds.slice(renders)).toEqual([
        { background: 0x000000, autoClear: true },
        { background: 0xffffff, autoClear: true },
        { background: (background as { getHex(): number }).getHex(), autoClear: false },
      ])
      expect(targets).toEqual([null, composerTarget])
      expect(gpu.composers[0].renders).toBe(composed + 1)
      // Put back as it was: the background (the same colour), the target, autoClear; no frame counted, nothing woken.
      expect(sceneOf().background).toBe(background)
      expect(current).toBe(composerTarget)
      expect(fake.autoClear).toBe(false)
      expect(r.drawnCounts().frames).toBe(drawn)
      expect(h.frames.pending()).toBe(pending)
      // Nothing drawn on: every pixel free.
      gpu.covered = []
      expect(coveredOf(r.coverage())).toEqual([])
    } finally {
      delete proto.getRenderTarget
      delete proto.setRenderTarget
    }
    r.dispose()
  })

  it('coverage() on a tier with no composer (Flat): the scene drawn over black, then white, and the shown frame drawn again straight to the canvas, not through a composer', () => {
    const r = made()
    r.setTier('flat')
    h.frames.step()
    const fake = gpu.renderers[0]
    fake.autoClear = false
    const background = sceneOf().background
    const composed = gpu.composers[0].renders
    const renders = fake.backgrounds.length
    gpu.covered = [[1, 1]]
    const proto = FakeWebGLRenderer.prototype as unknown as Record<string, unknown>
    let current: unknown = null
    proto.getRenderTarget = vi.fn(() => current)
    proto.setRenderTarget = vi.fn((t: unknown) => { current = t })
    let c: Coverage
    try {
      c = r.coverage()
    } finally {
      delete proto.getRenderTarget
      delete proto.setRenderTarget
    }
    expect(coveredOf(c)).toEqual([c.buffer[0] + 1])
    expect(fake.backgrounds.slice(renders)).toEqual([
      { background: 0x000000, autoClear: true },
      { background: 0xffffff, autoClear: true },
      { background: (background as { getHex(): number }).getHex(), autoClear: false },
    ])
    expect(gpu.composers[0].renders).toBe(composed)
    expect(sceneOf().background).toBe(background)
    expect(fake.autoClear).toBe(false)
    r.dispose()
  })

  it('holds the looping clock, the dust, the opening turn and the camera where they stand, and lets them go on', () => {
    const r = made()
    h.frames.run(20)
    const moving = r.loopState()
    expect(moving).toMatchObject({ held: false, paced: false })
    h.frames.run(20)
    expect(r.loopState().loopTime).toBeGreaterThan(moving.loopTime)
    r.holdLoops(true)
    h.frames.step()
    const held = r.loopState()
    const cam = r.getCamera()
    expect([...cam.pos, ...cam.target].every(Number.isFinite)).toBe(true)
    expect(held.held).toBe(true)
    // Held, the loop goes to sleep (the painted check waits for it to stop drawing): nothing turns or loops on.
    h.frames.run(120)
    expect(h.frames.pending()).toBe(0)
    // Drawn every frame while held (the painted check asks for its frames): nothing moves, not by a last bit.
    const drawn = r.drawnCounts().frames
    for (let i = 0; i < 120; i++) { r.requestFrame(); h.frames.step() }
    expect(r.drawnCounts().frames - drawn).toBe(120)
    expect(r.loopState()).toEqual(held)
    expect(r.getCamera()).toEqual(cam)
    r.holdLoops(false)
    h.frames.run(20)
    const after = r.loopState()
    expect(after.held).toBe(false)
    expect(after.loopTime).toBeGreaterThan(held.loopTime)
    expect(after.turnAngle).not.toBe(held.turnAngle)
    r.dispose()
  })

  it('holds a hand\'s glide where it stands too, the frame loop\'s controls update held, and lets it glide on', () => {
    const r = made()
    const canvas = r.canvas
    // OrbitControls turns by the drag over the canvas's box: jsdom lays out nothing, so it is given one.
    Object.defineProperty(canvas, 'clientWidth', { configurable: true, value: 800 })
    Object.defineProperty(canvas, 'clientHeight', { configurable: true, value: 600 })
    canvas.setPointerCapture = (): void => {}
    canvas.releasePointerCapture = (): void => {}
    canvas.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, button: 0, clientX: 100, clientY: 100, pointerType: 'mouse', bubbles: true }))
    canvas.ownerDocument.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 260, clientY: 140, pointerType: 'mouse', bubbles: true }))
    canvas.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 260, clientY: 140, pointerType: 'mouse', bubbles: true }))
    canvas.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, button: 0, clientX: 260, clientY: 140, pointerType: 'mouse', bubbles: true }))
    h.frames.step()
    const gliding = r.getCamera()
    h.frames.step()
    expect(r.getCamera()).not.toEqual(gliding) // the drag's glide is under way
    r.holdLoops(true)
    h.frames.step()
    const cam = r.getCamera()
    expect([...cam.pos, ...cam.target].every(Number.isFinite)).toBe(true)
    for (let i = 0; i < 60; i++) { r.requestFrame(); h.frames.step() }
    expect(r.getCamera()).toEqual(cam)
    r.holdLoops(false)
    h.frames.step()
    expect(r.getCamera()).not.toEqual(cam) // what was left of the glide is spent after the hold, not lost
    r.dispose()
  })

  it('draws without the bloom while set off, on a composer built later too, and with it again', () => {
    const r = made()
    expect(gpu.bloomPasses[0].enabled).not.toBe(false)
    r.setBloom(false)
    expect(gpu.bloomPasses[0].enabled).toBe(false)
    expect(r.motionState().bloom).toBe(true) // the tier's bloom: only the frames go without it
    // A composer built again (Flat has none): its bloom is off too.
    r.setTier('flat')
    r.setTier('high')
    h.frames.step()
    expect(gpu.bloomPasses).toHaveLength(2)
    expect(gpu.bloomPasses[gpu.bloomPasses.length - 1].enabled).toBe(false)
    r.setBloom(true)
    expect(gpu.bloomPasses[gpu.bloomPasses.length - 1].enabled).toBe(true)
    r.dispose()
  })

  it('static: no product code calls the painted check\'s switches; only the renderer, the viewer and the e2e probe call them', () => {
    const root = join(__dirname, '../../../src')
    const files: string[] = []
    const walk = (dir: string): void => {
      for (const d of readdirSync(dir, { withFileTypes: true })) {
        if (d.isDirectory()) walk(join(dir, d.name))
        else if (/\.(ts|tsx|js|jsx|mts|cts)$/.test(d.name)) files.push(join(dir, d.name))
      }
    }
    walk(root)
    const found = new Set<string>()
    for (const f of files) {
      if (/\.(holdLoops|loopState|setBloom|coverage|lineReach)\(|\bcoverageBits\(/.test(readFileSync(f, 'utf8'))) found.add(f.slice(root.length + 1).split('\\').join('/'))
    }
    expect([...found].sort()).toEqual(['renderer/src/components/World/WorldView.tsx', 'renderer/src/world/engine/createWorldViewer.ts', 'renderer/src/world/engine/threeRenderer.ts'])
  })
})
