import { afterEach, describe, expect, it, vi } from 'vitest'
import * as fs from 'node:fs'
import * as nodePath from 'node:path'
import { layoutSignature, movers, rigLook, rigRest, sameRun, steady, type RigLook } from '../../e2e/helpers/layoutAudit'

// world-responsive's still() settles on steady() with rigRest as its `rest` (OPENDIFF (b) v2): a sample counts only
// when the camera is at rest, that is no flight and the last frame presented at the camera's pose.
// Damping (the camera easing after a move, no flight) is left to the identical-sample step: each eased frame moves the
// camera, so the layout sampled differs and the run of identical samples starts again.

const cam = (x: number): { pos: number[]; target: number[] } => ({ pos: [x, 40, x], target: [0, 0, 0] })
const look = (o: Partial<RigLook>): RigLook => ({ flying: false, camera: cam(10), drawn: cam(10), ...o })

describe('rigRest: the camera is at rest', () => {
  it('when the rig is idle and the last frame drawn shows the camera where it is', () => {
    expect(rigRest(look({}))).toBeNull()
  })

  it('not while the rig flies, even with the last frame at the camera (frames held back mid-flight)', () => {
    expect(rigRest(look({ flying: true }))).toBe('the camera is flying')
  })

  it('not before a frame was drawn', () => {
    expect(rigRest(look({ drawn: null }))).toBe('no frame drawn yet')
  })

  it("not while the last frame drawn is at another position or looks at another point than the camera's", () => {
    expect(rigRest(look({ drawn: cam(11) }))).toBe("the last frame drawn is not at the camera's pose")
    expect(rigRest(look({ drawn: { pos: cam(10).pos, target: [0, 0, 1] } }))).toBe("the last frame drawn is not at the camera's pose")
    expect(rigRest(look({ drawn: { pos: [10, 40], target: [0, 0, 0] } }))).toBe("the last frame drawn is not at the camera's pose")
    // Either side shorter: a camera read with fewer coordinates than the frame's is not the same pose.
    expect(rigRest(look({ camera: { pos: [10, 40], target: [0, 0, 0] } }))).toBe("the last frame drawn is not at the camera's pose")
  })

  it('with no probe up or no 3D camera (2D): nothing to wait for', () => {
    expect(rigRest(null)).toBeNull()
    expect(rigRest(look({ camera: null, flying: true, drawn: null }))).toBeNull()
  })
})

describe('rigLook reads the world probe', () => {
  afterEach(() => { delete (window as unknown as { __termpolis_world?: unknown }).__termpolis_world })

  it('null with no probe up', () => {
    expect(rigLook()).toBeNull()
  })

  it('the flight, the camera now and the camera of the last frame presented', () => {
    ;(window as unknown as { __termpolis_world: unknown }).__termpolis_world = {
      drawn: () => ({ visual: { flight: { active: true } }, drawnCamera: cam(3) }),
      cameraState: () => cam(4),
    }
    expect(rigLook()).toEqual({ flying: true, camera: cam(4), drawn: cam(3) })
  })

  it('null while the 3D map is hidden (the 2D map), its look again once it shows (OPENDIFF B7)', () => {
    ;(window as unknown as { __termpolis_world: unknown }).__termpolis_world = {
      drawn: () => ({ visual: { flight: { active: false } }, drawnCamera: cam(3) }),
      cameraState: () => cam(4),
    }
    const host = document.createElement('div')
    host.setAttribute('data-testid', 'world-canvas-host')
    document.body.appendChild(host)
    try {
      host.style.visibility = 'hidden'
      expect(rigLook()).toBeNull()
      // Shown again, a camera where no frame was drawn is not at rest: only the hidden map is skipped.
      host.style.visibility = 'visible'
      expect(rigLook()).toEqual({ flying: false, camera: cam(4), drawn: cam(3) })
      expect(rigRest(rigLook())).toBe("the last frame drawn is not at the camera's pose")
    } finally {
      host.remove()
    }
  })
})

describe('sameRun: samples in a row that held still', () => {
  const at = (signature: string, rest: string | null = null): { signature: string; rest: string | null } => ({ signature, rest })
  it('one more for the same layout, both samples at rest', () => {
    expect(sameRun(at('A'), at('A'), 2)).toBe(3)
  })
  it('none when the layout changed', () => {
    expect(sameRun(at('A'), at('B'), 2)).toBe(0)
  })
  it('none when either sample was taken with the camera not at rest', () => {
    expect(sameRun(at('A', 'the camera is flying'), at('A'), 2)).toBe(0)
    expect(sameRun(at('A'), at('A', 'the camera is flying'), 2)).toBe(0)
  })
})

describe('steady with a rest check (copy 3 of OPENDIFF (b) v2, replayed)', () => {
  afterEach(() => { vi.useRealTimers() })

  // Copy 3's 3840x2160 default-pane ask: "320ms same, 605ms moved, 888ms same, 1172ms same, 1454ms same" with the rig
  // flying the whole time (its frames held back on the software fence), which still() took as settled.
  const COPY3 = ['A', 'A', 'B', 'B', 'B', 'B']
  const page = (signatures: string[]): Parameters<typeof steady>[0] => {
    let i = 0
    const evaluate = async (fn: unknown): Promise<unknown> => {
      if (fn === layoutSignature) return signatures[Math.min(i++, signatures.length - 1)]
      if (fn === movers) return []
      throw new Error('unexpected evaluate')
    }
    return { evaluate } as unknown as Parameters<typeof steady>[0]
  }
  const run = async (signatures: string[], rest?: () => Promise<string | null>, timeout = 3000): Promise<{ settled: boolean; log: string[] }> => {
    vi.useFakeTimers()
    const log: string[] = []
    const settled = steady(page(signatures), null, timeout, log, undefined, rest)
    await vi.advanceTimersByTimeAsync(timeout + 1000)
    return { settled: await settled, log }
  }

  it('without one, the layout alone settles on copy 3 mid-flight (the old still())', async () => {
    expect((await run(COPY3)).settled).toBe(true)
  })

  it('with the camera flying throughout, copy 3 never settles, and each sample says why', async () => {
    const r = await run(COPY3, async () => 'the camera is flying')
    expect(r.settled).toBe(false)
    expect(r.log.slice(0, 5)).toEqual(['250ms same (the camera is flying)', '500ms moved (the camera is flying)', '750ms same (the camera is flying)', '1000ms same (the camera is flying)', '1250ms same (the camera is flying)'])
  })

  it('once the flight has landed and its last pose is drawn, it settles on four samples at rest', async () => {
    let asked = 0
    // At rest from the fourth ask (the first sample before the loop is the first ask).
    const r = await run(COPY3, async () => (++asked >= 4 ? null : 'the camera is flying'))
    expect(r.settled).toBe(true)
    expect(r.log).toEqual(['250ms same (the camera is flying)', '500ms moved (the camera is flying)', '750ms same', '1000ms same', '1250ms same', '1500ms same'])
  })
})

describe("world-responsive's still()", () => {
  it("settles on steady() with the camera at rest (rigRest of the probe's rigLook)", () => {
    const spec = fs.readFileSync(nodePath.join(process.cwd(), 'e2e/world-responsive.spec.ts'), 'utf8')
    const body = spec.slice(spec.indexOf('async function still(')).split(/\r?\n\}\r?\n/)[0]
    expect(body).toContain('const rest = async (): Promise<string | null> => rigRest(await page.evaluate(rigLook))')
    expect(body).toMatch(/await steady\(page, PANE, [^\n]*, log, undefined, rest\)/)
  })
})
