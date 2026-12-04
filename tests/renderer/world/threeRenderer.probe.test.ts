// threeRenderer's TEST ONLY probe surface for the painted check (OPENDIFF P, Amendment A): holdLoops holds the looping
// motions and the opening turn at one phase, loopState reads that phase, setBloom draws without bloom, and backdrop says
// where the ground grid, the stars, the dust and the layers fall on the canvas. Only the e2e world probe calls them.
import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { createThreeRenderer } from '../../../src/renderer/src/world/engine/threeRenderer'
import { atRatio, boxBatches, boxCanvas, cameraOf, DEFAULT_OPTS, emptyText, gpu, orb, packetBatches, rendererOf, sceneOf, smallCity, withHarness } from './threeHarness'

vi.mock('three', async (orig) => ({ ...(await orig<typeof import('three')>()), WebGLRenderer: (await import('./threeHarness')).FakeWebGLRenderer }))
vi.mock('three/examples/jsm/postprocessing/EffectComposer.js', async () => ({ EffectComposer: (await import('./threeHarness')).FakeEffectComposer }))
vi.mock('three/examples/jsm/postprocessing/RenderPass.js', async () => ({ RenderPass: (await import('./threeHarness')).FakeRenderPass }))
vi.mock('three/examples/jsm/postprocessing/UnrealBloomPass.js', async () => ({ UnrealBloomPass: (await import('./threeHarness')).FakeUnrealBloomPass }))
vi.mock('three/examples/jsm/postprocessing/OutputPass.js', async () => ({ OutputPass: (await import('./threeHarness')).FakeOutputPass }))
// Counts the camera controls' updates: timedUpdate wraps OrbitControls' update once, when the renderer is built.
const controlUpdates = vi.hoisted(() => ({ n: 0 }))
vi.mock('../../../src/renderer/src/world/engine/timedDamping', async (orig) => {
  const real = await orig<typeof import('../../../src/renderer/src/world/engine/timedDamping')>()
  return {
    ...real,
    timedUpdate: (...a: Parameters<typeof real.timedUpdate>): void => {
      real.timedUpdate(...a)
      const update = a[0].update
      a[0].update = (...args: never[]): boolean => { controlUpdates.n++; return update.apply(a[0], args) }
    },
  }
})

const h = withHarness()

/** A city drawn and turning: the clock's first frame, then frames with time passing (the opening turn and the loops run). */
const opened = (city = smallCity()): ReturnType<typeof createThreeRenderer> => {
  const r = createThreeRenderer(h.host, DEFAULT_OPTS)
  r.draw(city, emptyText(), false)
  h.frames.step()
  h.frames.run(10, 20)
  return r
}
const dustOf = (): THREE.Points => sceneOf().children.filter((c) => c instanceof THREE.Points)[1] as THREE.Points

describe('holdLoops (the painted check shoots at one loop phase)', () => {
  it('held, frames with time passing leave the loop clock, the dust and the turn exactly where they were', () => {
    const r = opened()
    r.holdLoops(true)
    h.frames.run(2, 20) // the hold's own frame, and one after it
    const s0 = r.loopState()
    const cam0 = r.getCamera()
    expect(s0.held).toBe(true)
    expect(s0.dustY).toBe(dustOf().geometry.getAttribute('position').getY(0))
    h.frames.run(10, 20)
    r.requestFrame()
    h.frames.run(5, 50)
    expect(r.loopState()).toEqual(s0)
    expect(r.getCamera()).toEqual(cam0) // the camera is held with them, to the last bit
    expect(dustOf().geometry.getAttribute('position').getY(0)).toBe(s0.dustY)
    r.dispose()
  })

  it('unheld (the red: a hold that holds nothing), the same frames move the clock, the dust and the turn', () => {
    const r = opened()
    const s0 = r.loopState()
    expect(s0.held).toBe(false)
    h.frames.run(10, 20)
    const s1 = r.loopState()
    expect(s1.loopTime).toBeGreaterThan(s0.loopTime)
    expect(s1.dustY).not.toBe(s0.dustY)
    expect(s1.turnAngle).not.toBe(s0.turnAngle)
    r.dispose()
  })

  it('released, they go on from where they were held (the release check: the clock moves on the next frames)', () => {
    const r = opened()
    r.holdLoops(true)
    h.frames.run(2, 20)
    const held = r.loopState()
    r.holdLoops(false)
    h.frames.run(5, 20)
    const s = r.loopState()
    expect(s.held).toBe(false)
    expect(s.loopTime).toBeGreaterThan(held.loopTime)
    expect(s.loopTime - held.loopTime).toBeLessThanOrEqual(5 * 0.02 + 1e-9) // on from the held phase, no jump
    expect(s.turnAngle).not.toBe(held.turnAngle)
    r.dispose()
  })

  it('the same hold twice changes nothing, and a disposed renderer ignores it', () => {
    const r = opened()
    r.holdLoops(false) // already unheld
    expect(r.loopState().held).toBe(false)
    r.holdLoops(true)
    r.holdLoops(true)
    expect(r.loopState().held).toBe(true)
    r.dispose()
    r.holdLoops(false)
    expect(r.loopState().held).toBe(true)
  })

  it('a hold over reduced motion: released, the turn stays off (reduced motion still holds it)', () => {
    const r = createThreeRenderer(h.host, { ...DEFAULT_OPTS, reducedMotion: true })
    r.draw(smallCity(), emptyText(), false)
    h.frames.step()
    r.holdLoops(true)
    r.holdLoops(false)
    const s0 = r.loopState()
    h.frames.run(10, 20)
    expect(r.loopState()).toEqual(s0)
    r.dispose()
  })
})

describe("loopState's paced: the software pace's own hold, as the last frame drawn read it (the e2e release check)", () => {
  const SWIFTSHADER = 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)'
  const frames = (r: ReturnType<typeof createThreeRenderer>): number => r.drawnCounts().frames
  const settle = (): void => { for (let k = 0; k < 2000 && h.frames.pending() > 0; k++) h.frames.step() }

  it('on a GPU no frame is paced: released, the next frame moves the clock', () => {
    const r = opened()
    r.holdLoops(true)
    h.frames.run(2, 20)
    const s0 = r.loopState()
    expect(s0.paced).toBe(false)
    r.holdLoops(false)
    const n = frames(r)
    for (let k = 0; k < 100 && frames(r) === n; k++) h.frames.step()
    expect(frames(r)).toBe(n + 1)
    expect(r.loopState()).toMatchObject({ held: false, paced: false })
    expect(r.loopState().loopTime).toBeGreaterThan(s0.loopTime)
    r.dispose()
  })

  /**
   * Screen frames one at a time until `stop`: each frame drawn moves the clock exactly when it was not paced, and
   * between frames loopState stays what the last frame left (paced too, whatever the pace does meanwhile). `wakeLoop`:
   * a change wakes a sleeping loop.
   */
  const walk = (r: ReturnType<typeof createThreeRenderer>, stop: (drawn: boolean) => boolean, wakeLoop = true): void => {
    let n = frames(r)
    let last = r.loopState()
    for (let k = 0; k < 1000; k++) {
      if (wakeLoop && h.frames.pending() === 0) r.setHovered(k % 2 ? 'a' : null)
      h.frames.step()
      const s = r.loopState()
      const drawn = frames(r) !== n
      if (!drawn) expect(s).toEqual(last)
      else {
        expect(frames(r)).toBe(n + 1)
        expect(s.loopTime !== last.loopTime).toBe(!s.paced)
        n = frames(r)
        last = s
      }
      if (stop(drawn)) return
    }
    throw new Error('walk: stop never came')
  }

  it('in software too dear, the release frame is paced and the clock stands; a cheap frame lets go and the clock moves; a dear one holds again, read at the next frame', () => {
    gpu.gpuName = SWIFTSHADER
    gpu.fences.on = true
    gpu.fences.signalAfter = 600
    const r = createThreeRenderer(h.host, DEFAULT_OPTS)
    boxCanvas(r.canvas, 800, 600)
    r.draw(smallCity(), emptyText(), false)
    // No opening turn: a pace hold that stops the turn draws a frame of its own (setPace), and this test wants the
    // hold that comes with no frame drawn, where only the frame's own read of `paced` stays false.
    void r.flyTo({ pos: [10, 50, 60], target: [0, 0, 0] }, true)
    settle()
    expect(r.motionState().loopsHeld).toBe(true) // softwareLoopPace holds them
    r.holdLoops(true)
    settle()
    const t0 = r.loopState().loopTime
    // The release check's frame: released, the pace still holds them.
    r.holdLoops(false)
    walk(r, (drawn) => drawn)
    expect(r.loopState()).toMatchObject({ held: false, paced: true, loopTime: t0 })
    // Cheap again: the pace lets go, and the first frame drawn free moves the clock.
    gpu.fences.signalAfter = 40
    walk(r, (drawn) => drawn && !r.loopState().paced)
    expect(r.loopState().loopTime).toBeGreaterThan(t0)
    // Looping alone for a while (the hover's eases and the wake's settle frames over), then dear again: the pace holds
    // after its second dear frame and the loop sleeps without drawing (WINFRAME), while paced still says what the last
    // frame read (free): read live, it would say held for a frame that moved the clock.
    let free = 0
    walk(r, (drawn) => drawn && ++free >= 30, false)
    gpu.fences.signalAfter = 600
    let flipDrew = true
    walk(r, (drawn) => { flipDrew = drawn; return r.motionState().loopsHeld }, false)
    expect(flipDrew).toBe(false)
    expect(h.frames.pending()).toBe(0)
    expect(r.loopState().paced).toBe(false)
    const t1 = r.loopState().loopTime
    walk(r, (drawn) => drawn) // a change's frame: paced, the clock standing
    expect(r.loopState()).toMatchObject({ paced: true, loopTime: t1 })
    r.dispose()
  })
})

describe('the camera controls under the hold', () => {
  it('unheld, every frame drawn updates the controls once (the turn and the glide); held, no frame does', () => {
    const r = opened()
    const at = (): [number, number] => [controlUpdates.n, r.drawnCounts().frames]
    const [u0, f0] = at()
    h.frames.run(10, 20)
    const [u1, f1] = at()
    expect(f1 - f0).toBeGreaterThan(0)
    expect(u1 - u0).toBe(f1 - f0)
    r.holdLoops(true) // spends the turn's glide: one update of its own
    const [u2, f2] = at()
    r.requestFrame()
    h.frames.run(5, 20)
    const [u3, f3] = at()
    expect(f3 - f2).toBeGreaterThan(0) // frames were drawn while held
    expect(u3 - u2).toBe(0) // and none updated the controls: nothing creeps the camera
    r.holdLoops(false)
    const [u4, f4] = at()
    h.frames.run(5, 20)
    const [u5, f5] = at()
    expect(f5 - f4).toBeGreaterThan(0)
    expect(u5 - u4).toBe(f5 - f4)
    r.dispose()
  })
})

describe('setBloom (the painted check proves its shot is the shipped frame by drawing one without bloom)', () => {
  it('off and on switch the bloom pass, and a composer built while off is built without it', () => {
    const r = opened()
    const bloom = gpu.bloomPasses[gpu.bloomPasses.length - 1]
    expect(bloom.enabled).toBe(true)
    r.setBloom(false)
    expect(bloom.enabled).toBe(false)
    r.setTier('flat') // no composer
    expect(() => r.setBloom(false)).not.toThrow()
    r.setTier('high') // a new composer: still without bloom
    const rebuilt = gpu.bloomPasses[gpu.bloomPasses.length - 1]
    expect(rebuilt).not.toBe(bloom)
    expect(rebuilt.enabled).toBe(false)
    r.setBloom(true)
    expect(rebuilt.enabled).toBe(true)
    r.dispose()
    r.setBloom(false)
    expect(rebuilt.enabled).toBe(true)
  })
})

describe('backdrop (what the painted check must not take for background)', () => {
  it('the canvas and its buffer, the grid lines, a disc per star and per drawn dust point, and the layers', () => {
    const r = opened()
    r.holdLoops(true)
    h.frames.run(2, 20)
    const b = r.backdrop()
    const gl = rendererOf().getContext()
    expect(b.css).toEqual([800, 600])
    expect(b.buffer).toEqual([gl.drawingBufferWidth, gl.drawingBufferHeight])
    expect(b.lines.length).toBeGreaterThan(0)
    const stars = (sceneOf().children.filter((c) => c instanceof THREE.Points)[0] as THREE.Points).geometry.getAttribute('position').count
    // Every star and every drawn dust point is in front of the camera's near plane at the overview (none behind it).
    expect(b.discs.length).toBeLessThanOrEqual(stars + dustOf().geometry.drawRange.count)
    expect(b.discs.length).toBeGreaterThan(dustOf().geometry.drawRange.count)
    expect(b.boxes.length + (b.all ? 1 : 0)).toBeGreaterThan(0)
    for (const d of b.discs) expect(d[2]).toBeGreaterThan(0)
    r.dispose()
  })

  it('before the first draw (a viewer made, its world still loading) there is no ground grid: no lines', () => {
    const r = createThreeRenderer(h.host, DEFAULT_OPTS)
    const b = r.backdrop()
    expect(b.css).toEqual([800, 600])
    expect(b.lines).toEqual([])
    r.draw(smallCity(), emptyText(), false)
    h.frames.step()
    expect(r.backdrop().lines.length).toBeGreaterThan(0)
    r.dispose()
  })

  it('no dust where the tier draws none (flat)', () => {
    const r = opened()
    const withDust = r.backdrop().discs.length
    r.setTier('flat')
    h.frames.run(2, 20)
    expect(r.backdrop().discs.length).toBeLessThan(withDust)
    r.dispose()
  })
})

describe("backdrop's layer boxes hold everything the layers draw (OPENDIFF build, condition 1)", () => {
  /**
   * What three r160 draws, written apart from the code under test: an object none of whose ancestors (itself included)
   * is hidden, on the camera's layers, that is a mesh, a line, points or a sprite, with a visible material (or, for an
   * array, a geometry group whose material is there and visible).
   */
  const drawn = (o: THREE.Object3D, cam: THREE.Camera): boolean => {
    for (let p: THREE.Object3D | null = o; p; p = p.parent) if (!p.visible) return false
    if (!o.layers.test(cam.layers)) return false
    const m = o as THREE.Mesh
    if (!(m.isMesh || (o as THREE.Line).isLine || (o as THREE.Points).isPoints || (o as THREE.Sprite).isSprite)) return false
    const look = m.material as THREE.Material | THREE.Material[]
    return Array.isArray(look) ? m.geometry.groups.some((g) => look[g.materialIndex as number]?.visible === true) : look.visible
  }

  /** The drawn meshes and lines with vertices on both sides of the near plane (what makes a backdrop all), for a message. */
  const through = (cam: THREE.Camera & { near: number }): string[] => {
    const out: string[] = []
    for (const layer of sceneOf().children.filter((c) => (c as THREE.Group).isGroup)) {
      layer.traverse((o) => {
        if (!drawn(o, cam) || (o as THREE.Points).isPoints || (o as THREE.Sprite).isSprite) return
        const pos = (o as THREE.Mesh).geometry.getAttribute('position')
        const im = o as THREE.InstancedMesh
        const at = new THREE.Matrix4()
        let n = 0
        for (let k = 0; k < (im.isInstancedMesh ? im.count : 1); k++) {
          if (im.isInstancedMesh) { im.getMatrixAt(k, at); at.premultiply(o.matrixWorld) } else at.copy(o.matrixWorld)
          let behind = 0
          for (let i = 0; i < pos.count; i++) if (-new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(at).applyMatrix4(cam.matrixWorldInverse).z <= cam.near) behind++
          if (behind > 0 && behind < pos.count) n++
        }
        if (n) out.push(`${o.type} ${o.name || '-'} in ${o.parent?.name || o.parent?.type || '-'} x${n}`)
      })
    }
    return out
  }

  /**
   * Straight down onto the fitted overview's target at `ratio` of its distance, through the product's own flyTo (its
   * OrbitControls clamp a pose to their pitch, 0 to PI * 0.495, and distance limits). The camera stands a hair off the
   * vertical (1e-3 of its height), as the controls keep it. Returns what was asked.
   */
  const topDown = (r: ReturnType<typeof createThreeRenderer>, frames: typeof h.frames, ratio: number): { target: [number, number, number]; dist: number; up: number } => {
    void r.overview(true)
    const { pos, target } = r.getCamera()
    const up = Math.hypot(pos[0] - target[0], pos[1] - target[1], pos[2] - target[2]) * ratio
    void r.flyTo({ pos: [target[0] + up * 1e-3, target[1] + up, target[2]], target }, true)
    frames.step()
    return { target, dist: Math.hypot(up * 1e-3, up), up }
  }

  /**
   * At the overview the city is drawn as district slabs, with no box batches; nearer, its blocks and floors are box-batch
   * instances. So the check runs at poses from the overview to the floors tier (a fresh renderer each), and must have
   * checked box-batch instances and packets somewhere. A pose whose backdrop covers all (a mesh through the near plane)
   * holds every point by definition: it is recorded and skipped, never counted. Every tier must have at least one counted
   * pose, the opening view and the fitted overview among them, so a run that skips every pose (or every pose of a tier)
   * fails. On the overview's slanted line of sight the floors poses reach through the near plane (OPENDIFF diag dG), so the
   * floors tier is counted straight down (topDown), a pose the product's own controls reach and keep.
   */
  it('every vertex of every drawn mesh, line, instance and sprite corner in front of the camera falls in a box, at each tier', () => {
    let checked = 0
    let sprites = 0
    let boxVertices = 0
    let packetVertices = 0
    const missed: string[] = []
    const tiers: string[] = []
    const counted = new Set<string>()
    const cams: Record<string, string> = {}
    // the opening camera; the fitted overview (overview(true), the view users land on); the overview's line of sight at
    // 0.5 (buildings), 0.3 and 0.2 (floors); straight down at 0.2 (floors)
    const poses: Array<[string, number, 'open' | 'fit' | 'slant' | 'top']> = [['opening', 1, 'open'], ['overview', 1, 'fit'], ['0.5', 0.5, 'slant'], ['0.3', 0.3, 'slant'], ['0.2', 0.2, 'slant'], ['top 0.2', 0.2, 'top']]
    for (const [name, ratio, how] of poses) {
      const city = smallCity()
      city.orbs = [orb('x', [30, 0, 40], true)] // an unknown external in its fog: sprites
      const r = opened(city)
      if (how === 'top') {
        const asked = topDown(r, h.frames, ratio)
        // the product's controls kept the pose (a clamp of their pitch or distance limits would move it)
        const c = r.getCamera()
        c.target.forEach((x, i) => expect(x).toBeCloseTo(asked.target[i], 6))
        expect(Math.hypot(c.pos[0] - c.target[0], c.pos[1] - c.target[1], c.pos[2] - c.target[2])).toBeCloseTo(asked.dist, 6)
        expect(c.pos[1] - c.target[1]).toBeCloseTo(asked.up, 6)
      } else if (how !== 'open') atRatio(r, h.frames, ratio)
      r.holdLoops(true)
      h.frames.run(2, 20)
      const b = r.backdrop()
      const cam = cameraOf()
      const [w, ht] = b.css
      const tier = r.drawnCounts().tier
      cams[how] = JSON.stringify(r.getCamera())
      tiers.push(`${name}: ${tier}${b.all ? ` (all: skipped; through the near plane: ${through(cam).join(', ')})` : ''}`)
      // nothing at the opening view or the fitted overview reaches past the near plane: not vacuous
      if (how === 'open' || how === 'fit') expect(b.all, tiers.join(' | ')).toBe(false)
      if (b.all) { r.dispose(); continue }
      counted.add(how === 'open' || how === 'fit' ? `${name} ${tier}` : tier)
      const css = (v: THREE.Vector3): [number, number] => { const q = v.clone().project(cam); return [(q.x + 1) / 2 * w, (1 - q.y) / 2 * ht] }
      const front = (v: THREE.Vector3): boolean => -v.clone().applyMatrix4(cam.matrixWorldInverse).z > cam.near
      const held = (p: [number, number]): boolean => b.boxes.some((x) => p[0] >= x[0] - 1e-6 && p[0] <= x[2] + 1e-6 && p[1] >= x[1] - 1e-6 && p[1] <= x[3] + 1e-6)
      const check = (o: THREE.Object3D, v: THREE.Vector3): boolean => {
        if (!front(v)) return false
        checked++
        const p = css(v)
        if (!held(p)) missed.push(`${name}: ${o.type} ${o.name} at ${p.map((x) => x.toFixed(2))}`)
        return true
      }
      const layers = sceneOf().children.filter((c) => (c as THREE.Group).isGroup)
      expect(layers).toHaveLength(3) // world, changeLayer, batchLayer
      for (const layer of layers) {
        layer.traverse((o) => {
          if (!drawn(o, cam) || (o as THREE.Points).isPoints) return // points are discs (their own test)
          const pos = (o as THREE.Mesh).geometry.getAttribute('position')
          if ((o as THREE.Sprite).isSprite) {
            // sprite.glsl r160 :15-35, written out: the centre in view space plus each corner turned by the rotation.
            const sp = o as THREE.Sprite
            sprites++
            const mv = new THREE.Vector3().setFromMatrixPosition(sp.matrixWorld).applyMatrix4(cam.matrixWorldInverse)
            if (-mv.z <= cam.near) return
            const e = sp.matrixWorld.elements
            const sx = Math.hypot(e[0], e[1], e[2]), sy = Math.hypot(e[4], e[5], e[6])
            const rot = sp.material.rotation
            for (let i = 0; i < pos.count; i++) {
              const ax = (pos.getX(i) - (sp.center.x - 0.5)) * sx, ay = (pos.getY(i) - (sp.center.y - 0.5)) * sy
              const q = new THREE.Vector3(mv.x + Math.cos(rot) * ax - Math.sin(rot) * ay, mv.y + Math.sin(rot) * ax + Math.cos(rot) * ay, mv.z).applyMatrix4(cam.projectionMatrix)
              checked++
              const p: [number, number] = [(q.x + 1) / 2 * w, (1 - q.y) / 2 * ht]
              if (!held(p)) missed.push(`${name}: Sprite corner at ${p.map((x) => x.toFixed(2))}`)
            }
            return
          }
          const im = o as THREE.InstancedMesh
          const isBox = im.isInstancedMesh === true && im.geometry.attributes.lineColor !== undefined // as boxBatches tells them
          const at = new THREE.Matrix4()
          const runs = im.isInstancedMesh ? im.count : 1
          for (let k = 0; k < runs; k++) {
            if (im.isInstancedMesh) { im.getMatrixAt(k, at); at.premultiply(o.matrixWorld) } // r160 getMatrixAt returns nothing
            else at.copy(o.matrixWorld)
            for (let i = 0; i < pos.count; i++) {
              const counted = check(o, new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(at))
              if (counted && isBox) boxVertices++
              if (counted && im.isInstancedMesh && !isBox) packetVertices++
            }
          }
        })
      }
      r.dispose()
    }
    // at least one counted (not skipped) pose per tier, the opening view and the fitted overview counted; the poses seen,
    // whole, are the message
    expect([...counted].sort(), tiers.join(' | ')).toEqual(['buildings', 'floors', 'opening districts', 'overview districts'])
    expect(cams.fit, 'the fitted overview is not the opening camera').not.toBe(cams.open)
    expect(missed).toEqual([])
    expect(checked).toBeGreaterThan(0)
    expect(sprites).toBeGreaterThan(0) // the city's fog
    // box batches (the nearer tiers) and packets were both checked; the tiers seen are in the message if not
    expect({ boxes: boxVertices > 0, packets: packetVertices > 0 }, tiers.join(' | ')).toEqual({ boxes: true, packets: true })
  })
})

describe('held, the batches stand still: the boxes the painted check reads stay where its shots are taken (condition 2)', () => {
  const matrices = (): number[][] => [...packetBatches(sceneOf()), ...boxBatches(sceneOf())].map((im) => Array.from(im.instanceMatrix.array))

  it('held, frames with time passing leave every packet and box instance matrix as it was, to the bit', () => {
    const r = opened()
    atRatio(r, h.frames, 0.5) // the buildings tier: blocks are box-batch instances (at the overview there are none)
    r.holdLoops(true)
    h.frames.run(2, 20)
    expect(packetBatches(sceneOf()).reduce((n, im) => n + im.count, 0)).toBeGreaterThan(0)
    expect(boxBatches(sceneOf()).reduce((n, im) => n + im.count, 0)).toBeGreaterThan(0)
    const m0 = matrices()
    h.frames.run(10, 20)
    r.requestFrame()
    h.frames.run(5, 50)
    expect(matrices()).toEqual(m0)
    r.dispose()
  })

  it('unheld (the control), the same frames move the packets', () => {
    const r = opened()
    atRatio(r, h.frames, 0.5)
    h.frames.run(2, 20)
    const p0 = packetBatches(sceneOf()).map((im) => Array.from(im.instanceMatrix.array))
    h.frames.run(10, 20)
    r.requestFrame()
    h.frames.run(5, 50)
    expect(packetBatches(sceneOf()).map((im) => Array.from(im.instanceMatrix.array))).not.toEqual(p0)
    r.dispose()
  })
})
