// Nothing flashes faster than 3 Hz (look spec §7, plan Task 18; WCAG 2.3.1). Every periodic motion of the map, in the
// shaders (themes.ts, its Shaders section) and in the renderer's loop (threeRenderer.ts), takes its rate from a
// MOTION_HZ constant: this test reads them all, the fastest each can run included, and reads the two sources so a
// rate written as a bare number is caught.
import * as fs from 'node:fs'
import * as path from 'node:path'
import { describe, expect, it } from 'vitest'
import { DISC_FRAG, MOTION_HZ, SLAB_FRAG } from '../../../src/renderer/src/world/engine/themes'

const ENGINE = path.resolve(__dirname, '../../../src/renderer/src/world/engine')
const source = (file: string): string => fs.readFileSync(path.join(ENGINE, file), 'utf8')
const MAX_HZ = 3

describe('nothing flashes faster than 3 Hz', () => {
  it('every MOTION_HZ rate, at the fastest it runs, is over 0 and at most 3 Hz', () => {
    // The packets' and the fog's rates are their base; each one's own rate is that x a spread of up to 1.25 and 2.5.
    const fastest: Record<string, number> = { packetLap: MOTION_HZ.packetLap * 1.25, packetLapDashed: MOTION_HZ.packetLapDashed * 1.25, fogTurn: MOTION_HZ.fogTurn * 2.5 }
    for (const [name, hz] of Object.entries(MOTION_HZ)) {
      expect(hz, name).toBeGreaterThan(0)
      expect(fastest[name] ?? hz, name).toBeLessThanOrEqual(MAX_HZ)
    }
  })

  it('the loop\'s periodic motions keep their rates (radians a second, as before they were named)', () => {
    const TAU = Math.PI * 2
    expect([MOTION_HZ.sealTurn, MOTION_HZ.packetSpinX, MOTION_HZ.packetSpinY, MOTION_HZ.fogBob, MOTION_HZ.wirePulse, MOTION_HZ.selRingTurn, MOTION_HZ.slabScan].map((hz) => hz * TAU))
      .toEqual([0.8, 1, 1.3, 1, 2.2, 0.5, 2.2].map((r) => expect.closeTo(r, 12)))
    expect([MOTION_HZ.fadePulse, MOTION_HZ.flowDots, MOTION_HZ.slabBand, MOTION_HZ.packetLap, MOTION_HZ.packetLapDashed, MOTION_HZ.fogTurn * TAU]).toEqual([0.5, 0.35, 0.05, 0.11, 0.06, expect.closeTo(0.1, 12)])
  })

  it('every shader term that moves with time takes a MOTION_HZ rate', () => {
    const themes = source('themes.ts')
    const timed = themes.match(/uTime \*[^\n;]{0,40}/g) ?? []
    expect(timed.length).toBeGreaterThan(5)
    for (const term of timed) expect(term, term).toMatch(/^uTime \* (HOLO_TAU \* )?\$\{glf\(MOTION_HZ\./)
    // As compiled: the slab's scan and its band at their rates.
    expect(SLAB_FRAG).toContain(`uTime * HOLO_TAU * ${MOTION_HZ.slabScan}`)
    expect(SLAB_FRAG).toContain('mod(uTime * 4.0, 80.0)') // a band 80 high, crossed in 1 / slabBand = 20 s
    expect(DISC_FRAG).toContain(`uTime * ${MOTION_HZ.arcA}`)
  })

  it('every periodic motion in the renderer\'s loop takes a MOTION_HZ rate', () => {
    const renderer = source('threeRenderer.ts')
    // A turn by the frame's time, a wave of the clock, or a lap of a loop.
    const periodic = renderer.split('\n').filter((l) => /rotation\.[xyz] \+= m?dt|Math\.sin\(t\b|Math\.sin\(t \*|userData\.t \+ m?dt|u\.a \+= /.test(l))
    expect(periodic.length).toBeGreaterThanOrEqual(8)
    for (const line of periodic) expect(line.trim(), line.trim()).toMatch(/MOTION_HZ\.\w+|u\.sp \* mdt/)
    // The fog's and the packets' own rates come from MOTION_HZ where each is made.
    expect(renderer).toMatch(/sp: Math\.PI \* 2 \* MOTION_HZ\.fogTurn \*/)
    expect(renderer).toMatch(/sp: \(c\.dashed \? MOTION_HZ\.packetLapDashed : MOTION_HZ\.packetLap\) \*/)
  })
})
