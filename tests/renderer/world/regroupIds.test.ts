// ls11, ruling 4: where each id a regroup took away went, so a saved view or an answer's chip can follow it.
import { describe, expect, it } from 'vitest'
import type { WorldDoc } from '../../../src/shared/world/types'
import { composeIdMaps, regroupIdMap, regroupTarget } from '../../../src/renderer/src/world/engine/regroupIds'
import { building, edge, minimal } from './helpers'

/**
 * b1 holds a and b, b2 holds c, d and f (both in d1), b3 holds e (alone in d2). Lines b1>b2, b2>x1, b3>b1 and b1>x1,
 * named the way the host names them (from>to).
 */
const before = (): WorldDoc => {
  const d = minimal()
  d.buildings = [
    building('b1', { districtId: 'd1', members: ['a.ts', 'b.ts'] }),
    building('b2', { districtId: 'd1', members: ['c.ts', 'd.ts', 'f.ts'] }),
    building('b3', { districtId: 'd2', members: ['e.ts'] }),
  ]
  d.districts = [
    { id: 'd1', name: 'One', subtitle: '', hue: 0, members: ['b1', 'b2'], nameState: 'observed' },
    { id: 'd2', name: 'Two', subtitle: '', hue: 0, members: ['b3'], nameState: 'observed' },
  ]
  d.edges = [edge('b1>b2', 'b1', 'b2'), edge('b2>x1', 'b2', 'x1'), edge('b3>b1', 'b3', 'b1'), edge('b1>x1', 'b1', 'x1')]
  return d
}
/** The regroup: c and f go to the new b5, d and e to b1. b2, b3 and d2 are gone; b5>x1 is not drawn. */
const after = (): WorldDoc => {
  const d = before()
  d.buildings = [
    building('b1', { districtId: 'd1', members: ['a.ts', 'b.ts', 'd.ts', 'e.ts'] }),
    building('b5', { districtId: 'd1', members: ['c.ts', 'f.ts'] }),
  ]
  d.districts = [{ id: 'd1', name: 'One', subtitle: '', hue: 0, members: ['b1', 'b5'], nameState: 'observed' }]
  d.edges = [edge('b1>b5', 'b1', 'b5'), edge('b1>x1', 'b1', 'x1')]
  return d
}

describe('regroupIds (ls11, ruling 4)', () => {
  it('regroupTarget keeps a part the regroup left, and sends one it took away to the part that took most of its files', () => {
    const b = before()
    const a = after()
    for (const id of ['b1', 'd1', 'x1', 'b1>x1']) expect(regroupTarget(b, a, id)).toBe(id)
    expect(regroupTarget(b, a, 'b2')).toBe('b5')
    expect(regroupTarget(b, a, 'b3')).toBe('b1')
    expect(regroupTarget(b, a, 'd2')).toBe('d1')
    expect(regroupTarget(b, a, 'nope')).toBeNull()
  })

  it('regroupTarget sends a line to the line between where its two ends went, only when the regroup draws it', () => {
    const b = before()
    const a = after()
    expect(regroupTarget(b, a, 'b1>b2')).toBe('b1>b5')
    // b5>x1 is not drawn, and b3>b1 now joins b1 to itself: neither line has a follower.
    expect(regroupTarget(b, a, 'b2>x1')).toBeNull()
    expect(regroupTarget(b, a, 'b3>b1')).toBeNull()
    // The same ends the other way round are another line.
    const flipped = after()
    flipped.edges = [edge('b5>b1', 'b5', 'b1')]
    expect(regroupTarget(b, flipped, 'b1>b2')).toBeNull()
  })

  it('regroupTarget gives a line no follower when one of its ends went nowhere', () => {
    // Every file of b2 is gone, so b2 has no follower and neither has either line drawn to it.
    const gone = after()
    gone.buildings = [building('b1', { districtId: 'd1', members: ['a.ts', 'b.ts', 'e.ts'] })]
    gone.edges = [edge('b1>x1', 'b1', 'x1')]
    expect(regroupTarget(before(), gone, 'b1>b2')).toBeNull()
    expect(regroupTarget(before(), gone, 'b2>x1')).toBeNull()
  })

  it('regroupIdMap holds every id the regroup took away that something took over, and nothing else', () => {
    expect(regroupIdMap(before(), after())).toEqual(new Map([['b2', 'b5'], ['b3', 'b1'], ['d2', 'd1'], ['b1>b2', 'b1>b5']]))
    expect(regroupIdMap(before(), before()).size).toBe(0)
  })

  it('composeIdMaps carries an id moved twice to where it went last, and keeps the ids only the second moved', () => {
    const older = new Map([['b2', 'b5'], ['b1>b2', 'b1>b5'], ['b3', 'b1']])
    const step = new Map([['b5', 'b6'], ['b1>b5', 'b1>b6'], ['b4', 'b1']])
    expect(composeIdMaps(older, step)).toEqual(new Map([
      ['b2', 'b6'], ['b1>b2', 'b1>b6'], ['b3', 'b1'], ['b5', 'b6'], ['b1>b5', 'b1>b6'], ['b4', 'b1'],
    ]))
    expect(composeIdMaps(new Map(), step)).toEqual(step)
    expect(composeIdMaps(older, new Map())).toEqual(older)
    // An id both maps name keeps where the older one sent it, carried on by the second.
    expect(composeIdMaps(new Map([['b2', 'b5']]), new Map([['b2', 'b9'], ['b5', 'b6']]))).toEqual(new Map([['b2', 'b6'], ['b5', 'b6']]))
  })
})
