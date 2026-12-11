// LOOK-A2.1 (Round 16, M6): which world a renderer may restyle in place (restylable). An allow-list: a building's look
// between solid, amber and fog (and into or out of the fog from any look, OF-35), its ring and its heat may differ; every other difference of the model or the text, a
// field nobody adds until next year included, is a world drawn anew. Each class of difference a restyle may not take is
// its own case here, and each returns false (threeRenderer.restyle.test.ts shows the renderer then changes nothing, and
// createWorldViewer.test.ts that the viewer then draws the world anew).
import { describe, expect, it } from 'vitest'
import { deepEqual, restylable } from '../../../src/renderer/src/world/engine/restyleCheck'
import type { Look, SceneBuilding, SceneModel } from '../../../src/renderer/src/world/engine/sceneModel'
import type { SceneText } from '../../../src/renderer/src/world/engine/threeRenderer'

const bldg = (id: string, over: Partial<SceneBuilding> = {}): SceneBuilding =>
  ({ id, pos: [0, 0, 0], floors: 2, height: 6, look: 'solid', ring: false, outline: false, heat: 0, ...over })

/** Two districts, four buildings (one under a process shell, one tagged), two lines and an orb. */
function model(): SceneModel {
  return {
    districts: [{ id: 'd1', pos: [0, 0, 0], radius: 20, hue: 200, label: 'D1' }, { id: 'd2', pos: [60, 0, 0], radius: 16, hue: 40, label: 'D2' }],
    buildings: [
      bldg('a', { pos: [-6, 0, 0], floors: 3, height: 9, ring: true }),
      bldg('b', { pos: [6, 0, 4], look: 'amber', processShell: 'p1' }),
      bldg('c', { pos: [60, 0, 0], floors: 1, height: 4, look: 'fog', heat: 0.4, tag: 'v2' }),
      bldg('d', { pos: [0, 0, -8], outline: true }),
    ],
    conduits: [
      { id: 'e1', from: [-6, 9, 0], to: [6, 6, 4], ctrl: [0, 17, 2], dashed: false, width: 0.3, color: '#60a5fa', cargo: 'memory' },
      { id: 'e2', from: [6, 6, 4], to: [30, 2, 40], ctrl: [18, 14, 22], dashed: true, width: 0.3, color: '#60a5fa', cargo: 'memory' },
    ],
    orbs: [{ id: 'x', pos: [30, 0, 40], fog: false }],
  }
}

function text(): SceneText {
  return {
    labels: { a: 'Alpha', b: 'Beta', c: 'Gamma', d: 'Delta', x: 'External' }, floors: { a: ['a0', 'a1', 'a2'] }, districts: { d1: 'first' },
    edges: { e1: 'calls' }, processes: { p1: { label: 'worker', color: '#22c55e' } }, cargoShapes: { memory: 'cube' }, importance: { a: 2, b: 1 },
  }
}

/** `model()` with `change` applied to a copy. */
function changed(change: (m: SceneModel) => void): SceneModel {
  const m = JSON.parse(JSON.stringify(model())) as SceneModel
  change(m)
  return m
}
const at = (m: SceneModel, id: string): SceneBuilding => m.buildings.find((b) => b.id === id) as SceneBuilding

describe('restylable: what a restyle may change', () => {
  it('the same world, and one whose buildings differ only in look (solid, amber, fog), ring and heat, are restylable', () => {
    expect(restylable(model(), model(), text(), text())).toBe(true)
    const looks: Look[] = ['solid', 'amber', 'fog']
    for (const from of looks) {
      for (const to of looks) {
        const prev = changed((m) => { at(m, 'd').look = from })
        const next = changed((m) => { at(m, 'd').look = to })
        expect(restylable(prev, next, text(), text()), `${from} to ${to}`).toBe(true)
      }
    }
    // OF-35: into or out of the fog from any look, a planned (wire) or removed (fading) part's too.
    for (const other of ['solid', 'amber', 'wire', 'fading'] as const) {
      const prev = changed((m) => { at(m, 'd').look = other })
      const next = changed((m) => { at(m, 'd').look = 'fog' })
      expect(restylable(prev, next, text(), text()), `${other} to fog`).toBe(true)
      expect(restylable(next, prev, text(), text()), `fog to ${other}`).toBe(true)
    }
    const all = changed((m) => {
      at(m, 'a').ring = false
      at(m, 'a').look = 'fog'
      at(m, 'b').ring = true
      at(m, 'b').look = 'solid'
      at(m, 'c').heat = 0.9
      at(m, 'c').look = 'amber'
      at(m, 'd').heat = 0.1
    })
    expect(restylable(model(), all, text(), text())).toBe(true)
    expect(restylable(all, model(), text(), text())).toBe(true)
  })
})

// Each case one class of difference the restyle may not take. The model's own cases each change one thing; restylable
// is asked both ways round, since a restyle runs from whichever world was drawn.
const notRestylable: Array<[string, (m: SceneModel) => void, ((m: SceneModel) => void)?]> = [
  // ids and order
  ['a building\'s id', (m) => { at(m, 'b').id = 'b2' }],
  ['the buildings\' order', (m) => { m.buildings.reverse() }],
  ['two buildings swapped', (m) => { const [a, b] = m.buildings; m.buildings[0] = b; m.buildings[1] = a }],
  ['a building added', (m) => { m.buildings.push(bldg('n', { pos: [9, 0, 9] })) }],
  ['a building gone', (m) => { m.buildings.pop() }],
  // its parts and place
  ['a building\'s floors', (m) => { at(m, 'a').floors = 4 }],
  ['a building\'s height', (m) => { at(m, 'a').height = 12 }],
  ['a building\'s place', (m) => { at(m, 'a').pos = [-6, 0, 0.5] }],
  ['a building\'s outline', (m) => { at(m, 'a').outline = true }],
  ['a building\'s process shell', (m) => { at(m, 'b').processShell = 'p2' }],
  ['a building\'s process shell gone', (m) => { delete at(m, 'b').processShell }],
  ['a building\'s tag', (m) => { at(m, 'c').tag = 'v3' }],
  // the looks a restyle never draws but into or out of the fog: a planned (wire) part, a removed (fading) one
  ['a planned building turned solid', (m) => { at(m, 'a').look = 'wire' }, (m) => { at(m, 'a').look = 'solid' }],
  ['a fading building turned amber', (m) => { at(m, 'a').look = 'fading' }, (m) => { at(m, 'a').look = 'amber' }],
  ['a planned building turned fading', (m) => { at(m, 'a').look = 'wire' }, (m) => { at(m, 'a').look = 'fading' }],
  ['a solid building turned wire', (m) => { at(m, 'a').look = 'wire' }],
  ['an amber building turned wire', (m) => { at(m, 'b').look = 'wire' }],
  ['a solid building turned fading', (m) => { at(m, 'a').look = 'fading' }],
  ['an amber building turned fading', (m) => { at(m, 'b').look = 'fading' }],
  // the lines, districts and orbs
  ['a line\'s colour', (m) => { m.conduits[0].color = '#f59e0b' }],
  ['a line\'s end', (m) => { m.conduits[0].to = [6, 6, 5] }],
  ['a line dashed', (m) => { m.conduits[0].dashed = true }],
  ['a line added', (m) => { m.conduits.push({ ...m.conduits[0], id: 'e3' }) }],
  ['a line gone', (m) => { m.conduits.pop() }],
  ['the lines\' order', (m) => { m.conduits.reverse() }],
  ['a district\'s hue', (m) => { m.districts[0].hue = 210 }],
  ['a district gone', (m) => { m.districts.pop() }],
  ['an orb fogged', (m) => { m.orbs[0].fog = true }],
  ['an orb moved', (m) => { m.orbs[0].pos = [31, 0, 40] }],
  // fields nobody adds until next year
  ['a new field on a building', (m) => { Object.assign(at(m, 'a'), { glowNext: 1 }) }],
  ['a new field on a building, undefined', (m) => { Object.assign(at(m, 'a'), { glowNext: undefined }) }],
  ['a new field on a line', (m) => { Object.assign(m.conduits[0], { speed: 2 }) }],
  ['a new field on a district', (m) => { Object.assign(m.districts[0], { badge: 'x' }) }],
  ['a new field on the model', (m) => { Object.assign(m, { weather: 'rain' }) }],
]

describe('restylable: every other difference is a world drawn anew', () => {
  // A case with two changes compares the world after the first with the world after the second.
  it.each(notRestylable)('%s', (_what, change, from) => {
    const prev = from ? changed(change) : model()
    const next = changed(from ?? change)
    expect(restylable(prev, next, text(), text())).toBe(false)
    expect(restylable(next, prev, text(), text())).toBe(false)
  })

  it.each<[string, (t: SceneText) => void]>([
    ['a caption', (t) => { t.labels.a = 'Alpha 2' }],
    ['a floor caption', (t) => { t.floors.a = ['a0', 'a1', 'top'] }],
    ['a line\'s caption', (t) => { t.edges.e1 = 'reads' }],
    ['a process', (t) => { t.processes.p1 = { label: 'worker', color: '#ef4444' } }],
    ['a line\'s importance', (t) => { t.importance.b = 2 }],
    ['a new field on the text', (t) => { Object.assign(t, { hints: {} }) }],
  ])('the text: %s', (_what, change) => {
    const next = text()
    change(next)
    expect(restylable(model(), model(), text(), next)).toBe(false)
    expect(restylable(model(), model(), next, text())).toBe(false)
  })
})

describe('deepEqual', () => {
  it('compares values, own keys and arrays in order', () => {
    expect(deepEqual(1, 1)).toBe(true)
    expect(deepEqual(NaN, NaN)).toBe(true)
    expect(deepEqual(0, -0)).toBe(false)
    expect(deepEqual('a', 'a')).toBe(true)
    expect(deepEqual(null, null)).toBe(true)
    expect(deepEqual(null, {})).toBe(false)
    expect(deepEqual({}, null)).toBe(false)
    expect(deepEqual(1, '1')).toBe(false)
    expect(deepEqual({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toBe(true)
    expect(deepEqual({ a: [1, { b: 2 }] }, { a: [1, { b: 3 }] })).toBe(false)
    expect(deepEqual([1, 2], [2, 1])).toBe(false)
    expect(deepEqual([1, 2], [1, 2, 3])).toBe(false)
    expect(deepEqual([1], { 0: 1 })).toBe(false)
    expect(deepEqual({ 0: 1 }, [1])).toBe(false)
    expect(deepEqual({ a: 1 }, { b: 1 })).toBe(false)
    expect(deepEqual({ a: undefined }, { b: undefined })).toBe(false)
    expect(deepEqual({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true)
    expect(deepEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false)
  })
})
