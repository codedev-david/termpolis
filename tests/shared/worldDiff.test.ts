import { describe, expect, it } from 'vitest'
import { diffSummary, diffWorlds, riseIds, RISE_CAP, sameParts, type WorldDiff } from '../../src/shared/world/diff'
import type { Building, Proposal, WorldDoc } from '../../src/shared/world/types'
import minDoc from './fixtures/world.min.json'
import grownDoc from './fixtures/world.grown.json'
import { validateWorld } from '../../src/shared/world/validate'

const copy = (d: unknown): WorldDoc => JSON.parse(JSON.stringify(d)) as WorldDoc
const base = (): WorldDoc => copy(minDoc)
const bldg = (doc: WorldDoc, id: string, over: Partial<Building> = {}): Building =>
  ({ ...doc.buildings[0], id, name: id, ...over }) as Building

/** A linked design proposal (one carrying reconcile), as compile appends it. */
const linked = (matched: Record<string, string>, missing: string[]): Proposal =>
  ({ id: 'design:p1', title: 'Plan', summary: [], buildings: [], edges: [], reconcile: { matched, missing, extra: [], planAt: 1 } })

const empty: WorldDiff = { added: [], removed: [], changed: [], turnedSolid: [] }

describe('diffWorlds', () => {
  it('diff detects added/removed/changed/turnedSolid', () => {
    const prev = base()
    prev.buildings.push(bldg(prev, 'gone'), bldg(prev, 'same'), bldg(prev, 'floors'), bldg(prev, 'status'))
    prev.layers.plan.push(linked({ 'p-a': 'b1' }, ['p-pay', 'p-auth']))
    const next = base()
    next.buildings.push(
      bldg(next, 'same'),
      bldg(next, 'floors', { floors: [{ name: 'Other', tech: [], members: [] }] }),
      bldg(next, 'status', { status: 'gap' }),
      bldg(next, 'pay'), // new, and it fills the plan's missing p-pay
      bldg(next, 'new2'),
    )
    next.buildings[0] = { ...next.buildings[0], members: ['src/main/index.ts', 'src/main/extra.ts'] } // b1: members
    // p-pay was missing and is matched now; p-a was already matched; p-gone names no built building.
    next.layers.plan.push(linked({ 'p-a': 'b1', 'p-pay': 'pay', 'p-auth': 'nope' }, []))
    expect(diffWorlds(prev, next)).toEqual({
      added: ['pay', 'new2'],
      removed: ['gone'],
      changed: ['b1', 'floors', 'status'],
      turnedSolid: ['pay'],
    })
  })

  it('a building already there that a plan part now matches turns solid without being added', () => {
    const prev = base()
    prev.layers.plan.push(linked({}, ['p-mem']))
    const next = base()
    next.layers.plan.push(linked({ 'p-mem': 'b2' }, []))
    expect(diffWorlds(prev, next)).toEqual({ ...empty, turnedSolid: ['b2'] })
  })

  it('nothing turns solid without a linked design on either side', () => {
    const plain: Proposal = { id: 'p', title: 'P', summary: [], buildings: [], edges: [] }
    const prev = base()
    prev.layers.plan.push(plain)
    const next = base()
    next.layers.plan.push(linked({ 'p-mem': 'b2' }, []))
    expect(diffWorlds(prev, next).turnedSolid).toEqual([])
    const prev2 = base()
    prev2.layers.plan.push(linked({}, ['p-mem']))
    expect(diffWorlds(prev2, base()).turnedSolid).toEqual([])
  })

  it('null prev → everything added', () => {
    const next = base()
    next.layers.plan.push(linked({ 'p-mem': 'b2' }, []))
    expect(diffWorlds(null, next)).toEqual({ ...empty, added: ['b1', 'b2'] })
  })

  it('the same world gives an empty diff (member order counts; only buildings are compared)', () => {
    const next = base()
    next.edges = []
    next.districts[0].name = 'Renamed'
    expect(diffWorlds(base(), next)).toEqual(empty)
    const reordered = base()
    reordered.buildings[0].members = ['b', 'a']
    const prev = base()
    prev.buildings[0].members = ['a', 'b']
    expect(diffWorlds(prev, reordered).changed).toEqual(['b1'])
  })

  it('fixture B is fixture A plus two buildings', () => {
    const a = validateWorld(minDoc)
    const b = validateWorld(grownDoc)
    expect(a.ok && b.ok).toBe(true)
    expect(diffWorlds(copy(minDoc), copy(grownDoc))).toEqual({ ...empty, added: ['b3', 'b4'] })
  })
})

describe('riseIds', () => {
  it('is the unique union of added and turnedSolid, capped at 20', () => {
    expect(riseIds({ ...empty, added: ['a', 'b'], turnedSolid: ['b', 'c'], changed: ['z'] })).toEqual(['a', 'b', 'c'])
    const many = Array.from({ length: 30 }, (_, i) => `n${i}`)
    const ids = riseIds({ ...empty, added: many })
    expect(RISE_CAP).toBe(20)
    expect(ids).toEqual(many.slice(0, 20))
  })
})

describe('diffSummary', () => {
  it('reads like the brief', () => {
    expect(diffSummary({ ...empty, added: ['a', 'b'], turnedSolid: ['b', 'c'], changed: ['x', 'y'] })).toBe('+3 parts, 2 changed')
    expect(diffSummary({ ...empty, added: ['a', 'b'] })).toBe('+2 parts')
  })

  it('leaves out what is zero and never starts with a comma', () => {
    expect(diffSummary(empty)).toBe('')
    expect(diffSummary({ ...empty, changed: ['x'] })).toBe('1 changed')
    expect(diffSummary({ ...empty, removed: ['x', 'y'] })).toBe('2 removed')
    expect(diffSummary({ ...empty, changed: ['x'], removed: ['y'] })).toBe('1 changed, 1 removed')
    expect(diffSummary({ added: ['a'], removed: ['y'], changed: ['x'], turnedSolid: [] })).toBe('+1 part, 1 changed, 1 removed')
    expect(diffSummary({ ...empty, turnedSolid: ['t'] })).toBe('+1 part')
  })
})

// WP4b fix round 1, M6: a late CI answer changes the test status of the parts and nothing else. The viewer restyles
// such a world in place only when its parts really are the same ones, standing in the same places.
describe('sameParts', () => {
  it('two worlds that differ only in test status (statuses, claims, when made) have the same parts', () => {
    const before = copy(grownDoc)
    const after = copy(grownDoc)
    after.generatedAt += 1
    after.buildings[0].status = after.buildings[0].status === 'verified' ? 'gap' : 'verified'
    after.buildings[0].claims = [{ text: 'Its tests passed.', state: 'verified', evidence: [] }]
    expect(sameParts(before, after)).toBe(true)
    expect(diffWorlds(before, after).changed).toEqual([after.buildings[0].id])
  })

  it('any other change of part, place or project is not the same parts', () => {
    const changes: Array<[string, (d: WorldDoc) => void]> = [
      ['project', (d) => { d.projectKey = 'other' }],
      ['a part added', (d) => { d.buildings.push(bldg(d, 'nb')) }],
      ['a part gone', (d) => { d.buildings.pop() }],
      ['its members', (d) => { d.buildings[0].members = [...d.buildings[0].members, 'x.ts'] }],
      ['its floors', (d) => { d.buildings[0].floors = [] }],
      ['its district', (d) => { d.buildings[0].districtId = 'elsewhere' }],
      ['a district', (d) => { d.districts[0].members = [] }],
      ['a place', (d) => { const id = Object.keys(d.layout.positions)[0]; d.layout.positions[id] = [99, 0, 99] }],
      ['a Re-layout', (d) => { d.layout.round = (d.layout.round ?? 0) + 1 }],
      ['a line', (d) => { d.edges.push({ ...d.edges[0], id: 'ne' }) }],
      ['a line moved', (d) => { d.edges[0] = { ...d.edges[0], to: 'elsewhere' } }],
      ['an outside part', (d) => { d.externals.push({ id: 'nx', name: 'nx', kind: 'service', fog: false }) }]
    ]
    for (const [what, change] of changes) {
      const after = copy(grownDoc)
      change(after)
      expect(sameParts(copy(grownDoc), after), what).toBe(false)
    }
  })

  // LOOK-A2.1 (r3): the late CI world was taken for another world because its layout listed the same positions in
  // another order. A compile that adds a part writes the kept places first and the new one after them (layoutWorld);
  // the status-only recompile after it keeps every place, so it writes them all in id order. The parts, and every list
  // of them, are compared as sets keyed by id: only what stands where counts, never the order a compile wrote it in.
  /** The grown world with a second district, a building of two files, a second line and a second outside part. */
  const wider = (): WorldDoc => {
    const d = copy(grownDoc)
    d.districts.push({ ...d.districts[0], id: 'd2', members: ['b5', 'b6'] })
    const b5Files = ['src/b5/a.ts', 'src/b5/b.ts']
    d.buildings.push(
      bldg(d, 'b5', { districtId: 'd2', members: b5Files, floors: [{ name: 'Ground', tech: ['ts'], members: [...b5Files] }] }),
      bldg(d, 'b6', { districtId: 'd2', members: ['src/b6.ts'] })
    )
    d.edges.push({ ...d.edges[0], id: 'e2', from: 'b5', to: 'b6' })
    d.externals.push({ id: 'x2', name: 'Codex', kind: 'agent', fog: false })
    d.layout.positions = { ...d.layout.positions, d2: [70, 0, 0], b5: [72, 0, 3], b6: [66, 0, -2], x1: [90, 2, 0], x2: [-90, 2, 0] }
    return d
  }
  const reversedKeys = <T>(r: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(r).reverse())

  it('the same places written in another order are the same parts (the late CI world, r3)', () => {
    const before = wider()
    const after = wider()
    after.layout = { ...after.layout, positions: reversedKeys(after.layout.positions) }
    expect(Object.keys(after.layout.positions)).not.toEqual(Object.keys(before.layout.positions))
    expect(sameParts(before, after)).toBe(true)
  })

  it('every list of parts in another order is the same parts: districts, buildings, lines, outside parts and members', () => {
    const reorders: Array<[string, (d: WorldDoc) => void]> = [
      ['districts', (d) => { d.districts.reverse() }],
      ['a district\'s members', (d) => { d.districts[1].members.reverse() }],
      ['buildings', (d) => { d.buildings.reverse() }],
      ['a building\'s members', (d) => { d.buildings[4].members.reverse() }],
      ['a floor\'s members', (d) => { d.buildings[4].floors[0].members.reverse() }],
      ['a floor written in another key order', (d) => { const f = d.buildings[4].floors[0]; d.buildings[4].floors[0] = { members: f.members, tech: f.tech, name: f.name } }],
      ['lines', (d) => { d.edges.reverse() }],
      ['outside parts', (d) => { d.externals.reverse() }]
    ]
    for (const [what, reorder] of reorders) {
      const after = wider()
      reorder(after)
      expect(JSON.stringify(after), what).not.toBe(JSON.stringify(wider()))
      expect(sameParts(wider(), after), what).toBe(true)
    }
  })

  it('pin: a part moved, however little, is not the same parts, in whatever order the places are written', () => {
    for (const id of ['b5', 'd2', 'x2']) {
      const after = wider()
      const [x, y, z] = after.layout.positions[id]
      after.layout = { ...after.layout, positions: reversedKeys({ ...after.layout.positions, [id]: [x + 0.01, y, z] }) }
      expect(sameParts(wider(), after), id).toBe(false)
    }
  })

  it('pin: a building\'s floors are compared in order, bottom floor first: floors swapped are another building', () => {
    const before = wider()
    before.buildings[0].floors = [{ name: 'Ground', tech: [], members: ['src/main/index.ts'] }, { name: 'Top', tech: [], members: ['src/main/top.ts'] }]
    const after = copy(before)
    after.buildings[0].floors.reverse()
    expect(sameParts(before, after)).toBe(false)
  })
})
