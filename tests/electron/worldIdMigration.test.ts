import { describe, expect, it } from 'vitest'
import type { Building, Claim, District, External, Proposal, WorldDoc, WorldEdge } from '../../src/shared/world/types'
import { edgeId, type Grouping } from '../../src/main/world/group'
import { absorbedIds, copyClaims, idRenames, renameClaims, renameDoc } from '../../src/main/world/idMigration'

const orbKey = (x: Pick<External, 'kind' | 'name'>): string => `${x.kind}\0${x.name}`
const B = (id: string, districtId: string, members: string[]): Building => ({ id, districtId, members }) as unknown as Building
const D = (id: string, members: string[]): District => ({ id, members }) as unknown as District
const X = (id: string, name: string, kind: External['kind'] = 'service'): External => ({ id, name, kind, fog: false })
const E = (from: string, to: string, label = ''): WorldEdge => ({ id: edgeId({ from, to }), from, to, label }) as unknown as WorldEdge

function doc(parts: { buildings?: Building[]; districts?: District[]; edges?: WorldEdge[]; externals?: External[] } = {}): WorldDoc {
  return {
    version: 1,
    projectKey: 'k',
    generatedAt: 1,
    sourceRevision: { head: '', dirty: false },
    districts: parts.districts ?? [],
    buildings: parts.buildings ?? [],
    edges: parts.edges ?? [],
    externals: parts.externals ?? [],
    glossary: {},
    cargo: {},
    processes: {},
    tours: [],
    layout: { seed: 1, positions: {} },
    runtimeNames: {},
    layers: { plan: [] }
  } as WorldDoc
}

function grouping(buildings: { id: string; districtId: string; members: string[] }[], edges: { from: string; to: string }[] = []): Grouping {
  const ds = [...new Set(buildings.map((b) => b.districtId))]
  return {
    districts: ds.map((id) => ({ id, name: id, members: buildings.filter((b) => b.districtId === id).map((b) => b.id) })),
    buildings: buildings.map((b) => ({ ...b, name: b.id, process: '', boundaries: [] })) as unknown as Grouping['buildings'],
    edges: edges.map((e) => ({ ...e, via: [] })) as unknown as Grouping['edges']
  }
}
const noExt = { externals: [], edges: [] }

describe('idRenames', () => {
  it('moves a building and a district with the same files from an old-rule id to the new one', () => {
    const prev = doc({
      districts: [D('d-root', ['b-root']), D('d-src-a-b', ['b-src-a-b'])],
      buildings: [B('b-root', 'd-root', ['🚀.ts']), B('b-src-a-b', 'd-src-a-b', ['src/a-b/y.ts'])]
    })
    const g = grouping([
      { id: 'b-u123abc', districtId: 'd-root', members: ['🚀.ts'] },
      { id: 'b-src-a-b', districtId: 'd-src-a-b--afd7a8', members: ['src/a-b/y.ts'] }
    ])
    expect(Object.fromEntries(idRenames(prev, g, noExt, orbKey))).toEqual({ 'b-root': 'b-u123abc', 'd-src-a-b': 'd-src-a-b--afd7a8' })
  })

  it('moves an id between collision forms both ways, and a part whose plain name changed with the same files (FLOORSTAB)', () => {
    const prev = doc({
      buildings: [B('b-src-q--x-2', 'd', ['q/b/x.ts']), B('b-src-main--a', 'd', ['m/a.ts']), B('b-old-name', 'd', ['n.ts'])]
    })
    const g = grouping([
      { id: 'b-src-q--x--0a1b2c', districtId: 'd', members: ['q/b/x.ts'] },
      { id: 'b-src-main', districtId: 'd', members: ['m/a.ts'] },
      { id: 'b-new-name', districtId: 'd', members: ['n.ts'] }
    ])
    expect(Object.fromEntries(idRenames(prev, g, noExt, orbKey))).toEqual({
      'b-src-q--x-2': 'b-src-q--x--0a1b2c',
      'b-src-main--a': 'b-src-main',
      'b-old-name': 'b-new-name'
    })
  })

  it('pairs nothing when two vanished or two new parts share a key, or a vanished part has no match', () => {
    const prev = doc({ buildings: [B('b-root', 'd', ['a.ts']), B('b-root-2', 'd', ['a.ts']), B('b-gone-2', 'd', ['gone.ts']), B('b-x-2', 'd', ['x.ts'])] })
    const g = grouping([
      { id: 'b-u111111', districtId: 'd', members: ['a.ts'] },
      { id: 'b-x--aaaaaa', districtId: 'd', members: ['x.ts'] },
      { id: 'b-x--bbbbbb', districtId: 'd', members: ['x.ts'] }
    ])
    expect(idRenames(prev, g, noExt, orbKey).size).toBe(0)
  })

  it('moves an orb by kind and host, its lines by their ends, and a line to a split orb by its label', () => {
    const prev = doc({
      buildings: [B('b-a', 'd', ['a.ts']), B('b-z', 'd', ['z.ts']), B('b-k', 'd', ['k.ts'])],
      externals: [X('x-api-foo-com', 'api.foo.com'), X('x-claude', 'claude', 'agent'), X('x-', 'xn--wgv71a.jp')],
      edges: [
        E('b-a', 'x-api-foo-com', 'http-out api.foo.com'),
        E('b-z', 'x-api-foo-com', 'http-out api-foo.com'),
        E('b-z', 'x-claude', 'spawn claude'),
        E('b-k', 'x-', 'http-out xn--wgv71a.jp'),
        E('b-a', 'b-z'),
        E('b-k', 'x-api-foo-com', 'http-out nowhere.com')
      ]
    })
    const g = grouping(
      [
        { id: 'b-a', districtId: 'd', members: ['a.ts'] },
        { id: 'b-z', districtId: 'd', members: ['z.ts'] },
        { id: 'b-k', districtId: 'd', members: ['k.ts'] }
      ],
      [{ from: 'b-a', to: 'b-z' }]
    )
    const ext = {
      externals: [X('x-api-foo-com--aaaaaa', 'api.foo.com'), X('x-api-foo-com--bbbbbb', 'api-foo.com'), X('x-claude', 'claude', 'agent'), X('x-xn-wgv71a-jp', 'xn--wgv71a.jp')],
      edges: [
        E('b-a', 'x-api-foo-com--aaaaaa', 'http-out api.foo.com'),
        E('b-z', 'x-api-foo-com--bbbbbb', 'http-out api-foo.com'),
        E('b-z', 'x-claude', 'spawn claude'),
        E('b-k', 'x-xn-wgv71a-jp', 'http-out xn--wgv71a.jp')
      ]
    }
    expect(Object.fromEntries(idRenames(prev, g, ext, orbKey))).toEqual({
      'x-api-foo-com': 'x-api-foo-com--aaaaaa',
      'x-': 'x-xn-wgv71a-jp',
      [edgeId({ from: 'b-a', to: 'x-api-foo-com' })]: edgeId({ from: 'b-a', to: 'x-api-foo-com--aaaaaa' }),
      [edgeId({ from: 'b-z', to: 'x-api-foo-com' })]: edgeId({ from: 'b-z', to: 'x-api-foo-com--bbbbbb' }),
      [edgeId({ from: 'b-k', to: 'x-' })]: edgeId({ from: 'b-k', to: 'x-xn-wgv71a-jp' })
    })
  })

  it('does not move a line onto one the old doc already had', () => {
    const prev = doc({
      buildings: [B('b-root', 'd', ['a.ts']), B('b-q', 'd', ['q.ts'])],
      edges: [E('b-root', 'b-q'), E('b-u222222', 'b-q')]
    })
    const g = grouping(
      [
        { id: 'b-u222222', districtId: 'd', members: ['a.ts'] },
        { id: 'b-q', districtId: 'd', members: ['q.ts'] }
      ],
      [{ from: 'b-u222222', to: 'b-q' }]
    )
    expect(Object.fromEntries(idRenames(prev, g, noExt, orbKey))).toEqual({ 'b-root': 'b-u222222' })
  })
})

describe('idRenames with regrouped (ls11 carry-over)', () => {
  // The building-cap post-pass moved a.ts (the file that named b-a) into b-q: b-a comes back as b-c with its other files.
  const prev = doc({
    districts: [D('d', ['b-a', 'b-q'])],
    buildings: [B('b-a', 'd', ['a.ts', 'c.ts', 'e.ts']), B('b-q', 'd', ['q.ts'])],
    edges: [E('b-a', 'b-q')]
  })
  const g = grouping(
    [
      { id: 'b-c', districtId: 'd', members: ['c.ts', 'e.ts'] },
      { id: 'b-q', districtId: 'd', members: ['a.ts', 'q.ts'] }
    ],
    [{ from: 'b-c', to: 'b-q' }]
  )

  it('pairs a building whose anchor file moved out with the new id holding most of its files, and its line', () => {
    expect(Object.fromEntries(idRenames(prev, g, noExt, orbKey, undefined, { regrouped: true }))).toEqual({
      'b-a': 'b-c',
      [edgeId({ from: 'b-a', to: 'b-q' })]: edgeId({ from: 'b-c', to: 'b-q' })
    })
  })

  it('pairs by overlap only with the flag, where no new part holds a strict majority of an old one (FLOORSTAB majority rule)', () => {
    // The pass moved a.ts into b-p and p1.ts into b-c: b-c holds one file of b-a and one of b-p, so the majority rule pairs
    // nothing, and only a regroup pairs b-a (gone) with b-c (new), labelling b-c again.
    const half = doc({ buildings: [B('b-a', 'd', ['a.ts', 'c.ts']), B('b-p', 'd', ['p1.ts', 'p2.ts'])] })
    const gh = grouping([
      { id: 'b-c', districtId: 'd', members: ['c.ts', 'p1.ts'] },
      { id: 'b-p', districtId: 'd', members: ['a.ts', 'p2.ts'] }
    ])
    expect(idRenames(half, gh, noExt, orbKey).size).toBe(0)
    const relabel = new Set<string>()
    expect(Object.fromEntries(idRenames(half, gh, noExt, orbKey, relabel, { regrouped: true }))).toEqual({ 'b-a': 'b-c' })
    expect([...relabel]).toEqual(['b-c'])
  })

  it('is one to one: the old id sharing the most files wins the new id, a tie goes to the old id first in code-unit order', () => {
    const two = doc({
      buildings: [B('b-x', 'd', ['x1.ts', 'x2.ts', 's.ts']), B('b-y', 'd', ['y1.ts', 's2.ts']), B('b-w', 'd', ['w1.ts', 'w2.ts'])]
    })
    // b-x and b-y both feed b-n: b-x with 2 files takes it. b-v, b-w, b-x and b-y share one file each with b-k: b-x is
    // paired already, b-v sorts first and takes b-k, then b-w takes b-m (b-v's other match), and b-y has none left.
    const g2 = grouping([
      { id: 'b-n', districtId: 'd', members: ['x2.ts', 's.ts', 's2.ts'] },
      { id: 'b-m', districtId: 'd', members: ['w2.ts', 'v2.ts'] },
      { id: 'b-k', districtId: 'd', members: ['x1.ts', 'y1.ts', 'w1.ts', 'v1.ts'] }
    ])
    const withV = { ...two, buildings: [...two.buildings, B('b-v', 'd', ['v1.ts', 'v2.ts'])] }
    const r = Object.fromEntries(idRenames(withV, g2, noExt, orbKey, undefined, { regrouped: true }))
    expect(r['b-x']).toBe('b-n')
    expect(r['b-v']).toBe('b-k')
    expect(r['b-w']).toBe('b-m')
    expect(r['b-y']).toBeUndefined()
    expect(new Set(Object.values(r)).size).toBe(Object.keys(r).length)
  })

  it('pairs a district by its files the same way', () => {
    const pd = doc({ districts: [D('d-old', ['b-a'])], buildings: [B('b-a', 'd-old', ['a.ts', 'b.ts', 'c.ts'])] })
    const gd = grouping([{ id: 'b-a', districtId: 'd-new', members: ['a.ts', 'b.ts'] }, { id: 'b-z', districtId: 'd-z', members: ['c.ts'] }])
    expect(idRenames(pd, gd, noExt, orbKey, undefined, { regrouped: true }).get('d-old')).toBe('d-new')
  })
})

describe('absorbedIds (ls11 carry-over)', () => {
  it('sends a building the pass emptied to the one that took most of its files, and its line to the line that is left', () => {
    const prev = doc({
      buildings: [B('b-a', 'd', ['a1.ts', 'a2.ts', 'a3.ts']), B('b-p', 'd', ['p.ts']), B('b-q', 'd', ['q.ts']), B('b-z', 'd', ['z.ts'])],
      edges: [E('b-a', 'b-z'), E('b-p', 'b-z')]
    })
    const g = grouping(
      [
        { id: 'b-p', districtId: 'd', members: ['p.ts', 'a1.ts'] },
        { id: 'b-q', districtId: 'd', members: ['q.ts', 'a2.ts', 'a3.ts'] },
        { id: 'b-z', districtId: 'd', members: ['z.ts'] }
      ],
      [{ from: 'b-q', to: 'b-z' }]
    )
    const renames = idRenames(prev, g, noExt, orbKey, undefined, { regrouped: true })
    expect(renames.size).toBe(0)
    expect(Object.fromEntries(absorbedIds(prev, g, renames))).toEqual({
      'b-a': 'b-q',
      [edgeId({ from: 'b-a', to: 'b-z' })]: edgeId({ from: 'b-q', to: 'b-z' })
    })
  })

  it('breaks a tie of files by the id first in code-unit order, and lists no id the renames already carry', () => {
    const prev = doc({ buildings: [B('b-a', 'd', ['a1.ts', 'a2.ts']), B('b-r', 'd', ['r.ts']), B('b-m', 'd', ['m.ts'])] })
    const g = grouping([
      { id: 'b-r', districtId: 'd', members: ['r.ts', 'a2.ts'] },
      { id: 'b-m', districtId: 'd', members: ['m.ts', 'a1.ts'] }
    ])
    expect(Object.fromEntries(absorbedIds(prev, g, new Map()))).toEqual({ 'b-a': 'b-m' })
    expect(absorbedIds(prev, g, new Map([['b-a', 'b-r']])).size).toBe(0)
  })

  it('counts only the files still there, sends none of a building whose files are all gone, and keeps no line that is gone', () => {
    // b-a lost a1.ts and its other two files went to b-q; every file of b-g was deleted. The line b-a to b-z would become
    // b-q to b-z, which the new grouping does not have.
    const prev = doc({
      buildings: [B('b-a', 'd', ['a1.ts', 'a2.ts', 'a3.ts']), B('b-g', 'd', ['g.ts']), B('b-q', 'd', ['q.ts']), B('b-z', 'd', ['z.ts'])],
      edges: [E('b-a', 'b-z'), E('b-g', 'b-z')]
    })
    const g = grouping([
      { id: 'b-q', districtId: 'd', members: ['q.ts', 'a2.ts', 'a3.ts'] },
      { id: 'b-z', districtId: 'd', members: ['z.ts'] }
    ])
    expect(Object.fromEntries(absorbedIds(prev, g, new Map()))).toEqual({ 'b-a': 'b-q' })
  })

  it('is empty when every old building is still there', () => {
    const prev = doc({ buildings: [B('b-a', 'd', ['a.ts'])] })
    expect(absorbedIds(prev, grouping([{ id: 'b-a', districtId: 'd', members: ['a.ts', 'b.ts'] }]), new Map()).size).toBe(0)
  })
})

describe('renameDoc', () => {
  const map = new Map([
    ['b-root', 'b-u1'],
    ['d-root', 'd-u1'],
    ['x-', 'x-n'],
    ['e-b-root--x-', 'e-b-u1--x-n']
  ])

  it('returns the doc itself for an empty map', () => {
    const d = doc()
    expect(renameDoc(d, new Map())).toBe(d)
  })

  it('renames parts, ends, positions, service names, hand-set ids and a design reconcile and removes', () => {
    const linked: Proposal = {
      id: 'design:1',
      title: '',
      summary: [],
      buildings: [],
      edges: [],
      reconcile: { matched: { 'p-a': 'b-root', 'p-b': 'b-other' }, missing: ['p-c'], extra: ['b-root'], changed: ['b-root'], planAt: 1 },
      removes: ['b-root']
    }
    const plain: Proposal = { id: 'p2', title: '', summary: [], buildings: [], edges: [] }
    const d = {
      ...doc({
        districts: [D('d-root', ['b-root', 'b-other'])],
        buildings: [B('b-root', 'd-root', ['a.ts']), B('b-other', 'd-root', ['o.ts'])],
        externals: [X('x-', 'h')],
        edges: [E('b-root', 'x-')]
      }),
      layout: { seed: 1, positions: { 'b-root': [1, 0, 1], 'x-': [2, 12, 2], 'b-other': [3, 0, 3] } },
      runtimeNames: { 'b-root': ['svc'] },
      runtimeHandSet: ['b-root'],
      layers: { plan: [linked, plain] }
    } as WorldDoc
    const out = renameDoc(d, map)
    expect(out.districts).toEqual([{ id: 'd-u1', members: ['b-u1', 'b-other'] }])
    expect(out.buildings.map((b) => [b.id, b.districtId])).toEqual([['b-u1', 'd-u1'], ['b-other', 'd-u1']])
    expect(out.externals).toEqual([X('x-n', 'h')])
    expect(out.edges.map((e) => [e.id, e.from, e.to])).toEqual([['e-b-u1--x-n', 'b-u1', 'x-n']])
    expect(out.layout.positions).toEqual({ 'b-u1': [1, 0, 1], 'x-n': [2, 12, 2], 'b-other': [3, 0, 3] })
    expect(out.runtimeNames).toEqual({ 'b-u1': ['svc'] })
    expect(out.runtimeHandSet).toEqual(['b-u1'])
    expect(out.layers.plan[0]).toMatchObject({
      reconcile: { matched: { 'p-a': 'b-u1', 'p-b': 'b-other' }, missing: ['p-c'], extra: ['b-u1'], changed: ['b-u1'], planAt: 1 },
      removes: ['b-u1']
    })
    expect(out.layers.plan[1]).toEqual(plain)
    // The input is left as it was.
    expect(d.buildings[0].id).toBe('b-root')
  })

  it('leaves a doc with no hand-set ids without them', () => {
    const out = renameDoc(doc({ buildings: [B('b-root', 'd', ['a.ts'])] }), map)
    expect(out).not.toHaveProperty('runtimeHandSet')
    expect(out.buildings[0].id).toBe('b-u1')
  })
})

describe('renameClaims', () => {
  const c = (text: string): Claim => ({ text, state: 'verified', evidence: [{ kind: 'person', ref: 'me' }] })

  it('returns the annotations themselves when the map names none of their ids', () => {
    const byItem = { 'b-a': [c('one')] }
    expect(renameClaims(byItem, new Map([['b-z', 'b-y']]))).toBe(byItem)
  })

  it('moves a renamed item after what its new id has, keeping a claim held under both once', () => {
    const out = renameClaims(
      { 'b-root': [c('old'), c('both')], 'b-u1': [c('both')], 'b-k': [c('kept')], 'b-x-2': [c('alone')] },
      new Map([['b-root', 'b-u1'], ['b-x-2', 'b-x--abcdef']])
    )
    expect({ ...out }).toEqual({ 'b-u1': [c('both'), c('old')], 'b-k': [c('kept')], 'b-x--abcdef': [c('alone')] })
  })
})

// WP5 fix I2: the store copies, so the old ids keep their claims until nothing reads them.
describe('copyClaims', () => {
  const c = (text: string): Claim => ({ text, state: 'verified', evidence: [{ kind: 'person', ref: 'me' }] })

  it('returns the annotations themselves when nothing needs copying', () => {
    const byItem = { 'b-a': [c('one')], 'b-b': [c('one')] }
    expect(copyClaims(byItem, new Map([['b-z', 'b-y']]))).toBe(byItem)
    expect(copyClaims(byItem, new Map([['b-a', 'b-b'], ['b-b', 'b-b']]))).toBe(byItem)
  })

  it('copies a renamed item after what its new id has, keeping a claim held under both once, and keeps the old id', () => {
    const byItem = { 'b-root': [c('old'), c('both')], 'b-u1': [c('both')], 'b-k': [c('kept')], 'b-x-2': [c('alone')] }
    const out = copyClaims(byItem, new Map([['b-root', 'b-u1'], ['b-x-2', 'b-x--abcdef']]))
    expect({ ...out }).toEqual({ ...byItem, 'b-u1': [c('both'), c('old')], 'b-x--abcdef': [c('alone')] })
    expect(byItem['b-u1']).toEqual([c('both')]) // the input is left as it was
  })
})

// FLOORSTAB: a building whose files mostly stay but whose id moves (a new file re-anchored it) is the same part, so it
// keeps its id's state: floors, position, notes, names. It takes the previous building holding most of its surviving files,
// when that is more than half of them, that building's id is gone, and no other new building claimed it first.
describe('idRenames: a building that keeps most of its files under a new id (FLOORSTAB)', () => {
  const z = (n: number): string[] => Array.from({ length: n }, (_, i) => `src/zbig/f${i}.ts`)

  it('moves a building whose id changed when it gained a file to its new id', () => {
    const prev = doc({ buildings: [B('b-src-zbig', 'd', z(3)), B('b-m', 'd', ['src/m/a.ts'])] })
    const g = grouping([
      { id: 'b-src', districtId: 'd', members: [...z(3), 'src/zc/extra.ts'] },
      { id: 'b-m', districtId: 'd', members: ['src/m/a.ts'] }
    ])
    expect(Object.fromEntries(idRenames(prev, g, noExt, orbKey))).toEqual({ 'b-src-zbig': 'b-src' })
  })

  it('needs more than half of the surviving files: exactly half moves nothing', () => {
    const prev = doc({
      buildings: [B('b-p', 'd', ['a.ts', 'b.ts']), B('b-q', 'd', ['c.ts', 'd.ts']), B('b-r', 'd', ['e.ts', 'f.ts']), B('b-s', 'd', ['g.ts'])]
    })
    const g = grouping([
      { id: 'b-half', districtId: 'd', members: ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'new.ts'] },
      { id: 'b-most', districtId: 'd', members: ['e.ts', 'f.ts', 'g.ts'] }
    ])
    expect(Object.fromEntries(idRenames(prev, g, noExt, orbKey))).toEqual({ 'b-r': 'b-most' })
  })

  it('gives each previous id to one building only, the one that took most of its files', () => {
    const prev = doc({ buildings: [B('b-old', 'd', z(10))] })
    const g = grouping([
      { id: 'b-a', districtId: 'd', members: z(10).slice(0, 4) },
      { id: 'b-b', districtId: 'd', members: z(10).slice(4) }
    ])
    expect(Object.fromEntries(idRenames(prev, g, noExt, orbKey))).toEqual({ 'b-old': 'b-b' })
  })

  it('gives a previous id two new buildings take alike to the first of them, in whichever order they come', () => {
    const prev = doc({ buildings: [B('b-old', 'd', ['a.ts', 'b.ts', 'c.ts', 'd.ts'])] })
    const two = { id: 'b-two', districtId: 'd', members: ['c.ts', 'd.ts'] }
    const one = { id: 'b-one', districtId: 'd', members: ['a.ts', 'b.ts'] }
    for (const order of [[two, one], [one, two]]) {
      expect(Object.fromEntries(idRenames(prev, grouping(order), noExt, orbKey))).toEqual({ 'b-old': 'b-one' })
    }
  })

  it('moves a district whose id changed with most of its files, by the same rule', () => {
    const prev = doc({
      buildings: [B('b-x', 'd-src-y', ['src/x/f0.ts']), B('b-y', 'd-src-y', ['src/y/f0.ts', 'src/y/f1.ts']), B('b-a', 'd-src-a', ['src/a/f0.ts'])],
      districts: [D('d-src-y', ['b-x', 'b-y']), D('d-src-a', ['b-a'])]
    })
    const g = grouping([
      { id: 'b-x', districtId: 'd-src-x', members: ['src/x/f0.ts'] },
      { id: 'b-x2', districtId: 'd-src-x', members: ['src/x/f2.ts'] },
      { id: 'b-y', districtId: 'd-src-x', members: ['src/y/f0.ts', 'src/y/f1.ts'] },
      { id: 'b-a', districtId: 'd-src-a', members: ['src/a/f0.ts'] }
    ])
    expect(Object.fromEntries(idRenames(prev, g, noExt, orbKey))).toEqual({ 'd-src-y': 'd-src-x' })
  })

  it('never moves a building that is still there: a part split from it is a new part', () => {
    const prev = doc({ buildings: [B('b-p', 'd', ['a.ts', 'b.ts', 'c.ts', 'd.ts']), B('b-src-zbig', 'd', z(3))] })
    const g = grouping([
      { id: 'b-p', districtId: 'd', members: ['a.ts', 'b.ts'] },
      { id: 'b-split', districtId: 'd', members: ['c.ts', 'd.ts', 'e.ts'] },
      { id: 'b-src', districtId: 'd', members: [...z(3), 'x.ts'] }
    ])
    expect(Object.fromEntries(idRenames(prev, g, noExt, orbKey))).toEqual({ 'b-src-zbig': 'b-src' })
  })

  it('pairs the same files first, then the rest by most files, and moves the lines between moved ends', () => {
    const prev = doc({
      buildings: [B('b-x-2', 'd', ['x.ts']), B('b-src-zbig', 'd', z(3))],
      edges: [E('b-x-2', 'b-src-zbig')]
    })
    const g = grouping(
      [
        { id: 'b-x--0a1b2c', districtId: 'd', members: ['x.ts'] },
        { id: 'b-src', districtId: 'd', members: [...z(2), 'y.ts'] }
      ],
      [{ from: 'b-x--0a1b2c', to: 'b-src' }]
    )
    expect(Object.fromEntries(idRenames(prev, g, noExt, orbKey))).toEqual({
      'b-x-2': 'b-x--0a1b2c',
      'b-src-zbig': 'b-src',
      [edgeId({ from: 'b-x-2', to: 'b-src-zbig' })]: edgeId({ from: 'b-x--0a1b2c', to: 'b-src' })
    })
  })
})

// NOTESRENAME (D4): the files git or a content hash say moved (compile.ts renameDetect.ts) are read as their new paths on
// the old side, so a building whose every file moved pairs through the same majority rule a partly renamed one does.
describe('idRenames with moved files (NOTESRENAME)', () => {
  const prev = doc({
    districts: [D('d-src-util', ['b-src-util-foo']), D('d-src-api', ['b-src-api-server'])],
    buildings: [B('b-src-util-foo', 'd-src-util', ['src/util/foo.ts']), B('b-src-api-server', 'd-src-api', ['src/api/server.ts'])]
  })
  const moved = (pairs: Array<[string, string]>): { moved: ReadonlyMap<string, string> } => ({ moved: new Map(pairs) })

  it('pairs a building whose only file was renamed with the building that file is now, and labels it again', () => {
    const g = grouping([
      { id: 'b-src-util-bar', districtId: 'd-src-util', members: ['src/util/bar.ts'] },
      { id: 'b-src-api-server', districtId: 'd-src-api', members: ['src/api/server.ts'] }
    ])
    // The control: with no move told, the two ids share no file, so nothing is paired and the notes are lost.
    expect(idRenames(prev, g, noExt, orbKey).size).toBe(0)
    const relabel = new Set<string>()
    const got = idRenames(prev, g, noExt, orbKey, relabel, moved([['src/util/foo.ts', 'src/util/bar.ts']]))
    expect(Object.fromEntries(got)).toEqual({ 'b-src-util-foo': 'b-src-util-bar' })
    expect([...relabel]).toEqual(['b-src-util-bar'])
  })

  it('pairs through a move into another district, and leaves the district it left alone (an old id the new map still has)', () => {
    const g = grouping([
      { id: 'b-src-api-foo', districtId: 'd-src-api', members: ['src/api/foo.ts'] },
      { id: 'b-src-api-server', districtId: 'd-src-api', members: ['src/api/server.ts'] }
    ])
    const got = idRenames(prev, g, noExt, orbKey, undefined, moved([['src/util/foo.ts', 'src/api/foo.ts']]))
    expect(Object.fromEntries(got)).toEqual({ 'b-src-util-foo': 'b-src-api-foo' })
  })

  it('pairs a district whose folder was renamed, as it pairs the building', () => {
    const g = grouping([
      { id: 'b-src-tools-foo', districtId: 'd-src-tools', members: ['src/tools/foo.ts'] },
      { id: 'b-src-api-server', districtId: 'd-src-api', members: ['src/api/server.ts'] }
    ])
    const got = idRenames(prev, g, noExt, orbKey, undefined, moved([['src/util/foo.ts', 'src/tools/foo.ts']]))
    expect(Object.fromEntries(got)).toEqual({ 'b-src-util-foo': 'b-src-tools-foo', 'd-src-util': 'd-src-tools' })
  })

  it('renaming one file of a building of several gives the same answer with or without the move (the majority rule still wins)', () => {
    const many = doc({ districts: [D('d-s', ['b-s-a'])], buildings: [B('b-s-a', 'd-s', ['s/a.ts', 's/b.ts', 's/c.ts'])] })
    const g = grouping([{ id: 'b-s-b2', districtId: 'd-s', members: ['s/b2.ts', 's/b.ts', 's/c.ts'] }])
    const plain = idRenames(many, g, noExt, orbKey)
    expect(Object.fromEntries(plain)).toEqual({ 'b-s-a': 'b-s-b2' })
    expect(idRenames(many, g, noExt, orbKey, undefined, moved([['s/a.ts', 's/b2.ts']]))).toEqual(plain)
  })

  it('each of two renamed single-file buildings finds its own, and a map that sends two old files to one new file pairs neither', () => {
    const two = doc({ buildings: [B('b-a', 'd', ['a.ts']), B('b-b', 'd', ['b.ts'])] })
    const g = grouping([{ id: 'b-x', districtId: 'd', members: ['x.ts'] }, { id: 'b-y', districtId: 'd', members: ['y.ts'] }])
    expect(Object.fromEntries(idRenames(two, g, noExt, orbKey, undefined, moved([['a.ts', 'x.ts'], ['b.ts', 'y.ts']])))).toEqual({ 'b-a': 'b-x', 'b-b': 'b-y' })
    // Not one to one: both old files read as x.ts, so no building can claim it alone.
    expect(idRenames(two, g, noExt, orbKey, undefined, moved([['a.ts', 'x.ts'], ['b.ts', 'x.ts']])).size).toBe(0)
  })

  it('never gives two parts one new id, whatever the move map says (a tie pairs neither)', () => {
    const two = doc({ buildings: [B('b-a', 'd', ['a.ts']), B('b-b', 'd', ['b.ts'])] })
    const g = grouping([{ id: 'b-x', districtId: 'd', members: ['x.ts', 'y.ts'] }])
    const got = idRenames(two, g, noExt, orbKey, undefined, moved([['a.ts', 'x.ts'], ['b.ts', 'y.ts']]))
    // Two old parts each hold half of the new one: no strict majority, so neither takes its id (as without a move).
    expect(got.size).toBe(0)
  })

  it('a move that names a file no old building held changes nothing', () => {
    const g = grouping([
      { id: 'b-src-util-foo', districtId: 'd-src-util', members: ['src/util/foo.ts'] },
      { id: 'b-src-api-server', districtId: 'd-src-api', members: ['src/api/server.ts'] }
    ])
    expect(idRenames(prev, g, noExt, orbKey, undefined, moved([['nowhere.ts', 'src/util/foo.ts']])).size).toBe(0)
  })

  // A part's old id goes to ONE new part. When moved files split an old building between two new ones, both hold the same
  // number of its files; the one that kept files where they were takes the id (then the larger moved share, then the id order).
  describe('a tie the moved files make', () => {
    const split = doc({ buildings: [B('x-old', 'd', ['widget.ts', 'util.ts'])] })
    const pair = (...parts: Array<[string, string[]]>): Grouping => grouping(parts.map(([id, members]) => ({ id, districtId: 'd', members })))
    const target = (g: Grouping, o?: { moved: ReadonlyMap<string, string> }): Record<string, string> => Object.fromEntries(idRenames(split, g, noExt, orbKey, undefined, o))

    it('the building that kept a file in place wins over the one that only received a moved file, even when its id sorts later', () => {
      const g = pair(['a-gadget', ['gadget.ts']], ['z-util', ['util.ts']])
      const wid = { moved: new Map([['widget.ts', 'gadget.ts']]) }
      expect(target(g)).toEqual({ 'x-old': 'z-util' })
      expect(target(g, wid)).toEqual({ 'x-old': 'z-util' })
    })

    it('and the mirror: the one that kept the file wins when its id sorts first, so it is not just the later (or earlier) id', () => {
      const g = pair(['a-util', ['util.ts']], ['z-gadget', ['gadget.ts']])
      const wid = { moved: new Map([['widget.ts', 'gadget.ts']]) }
      expect(target(g)).toEqual({ 'x-old': 'a-util' })
      expect(target(g, wid)).toEqual({ 'x-old': 'a-util' })
    })

    it('when neither kept a file, the larger moved share wins: a part made only of moved files over one that also holds a new file', () => {
      const both = { moved: new Map([['widget.ts', 'gadget.ts'], ['util.ts', 'tool.ts']]) }
      expect(target(pair(['a-one', ['gadget.ts', 'extra.ts']], ['z-two', ['tool.ts']]), both)).toEqual({ 'x-old': 'z-two' })
      expect(target(pair(['a-two', ['tool.ts']], ['z-one', ['gadget.ts', 'extra.ts']]), both)).toEqual({ 'x-old': 'a-two' })
    })

    it('and with all of that equal, the lowest new id wins (the existing order)', () => {
      const both = { moved: new Map([['widget.ts', 'gadget.ts'], ['util.ts', 'tool.ts']]) }
      expect(target(pair(['z-one', ['gadget.ts']], ['a-two', ['tool.ts']]), both)).toEqual({ 'x-old': 'a-two' })
      expect(target(pair(['a-one', ['gadget.ts']], ['z-two', ['tool.ts']]), both)).toEqual({ 'x-old': 'a-one' })
    })

    it('kept files break a count tie, and the count still comes first', () => {
      const three = doc({ buildings: [B('x-old', 'd', ['a.ts', 'b.ts', 'c.ts', 'w.ts'])] })
      const g = pair(['m-moved', ['g1.ts', 'g2.ts']], ['n-kept', ['a.ts', 'b.ts']])
      const mv = { moved: new Map([['c.ts', 'g1.ts'], ['w.ts', 'g2.ts']]) }
      // Two files each: a tie on count; the kept pair wins.
      expect(Object.fromEntries(idRenames(three, g, noExt, orbKey, undefined, mv))).toEqual({ 'x-old': 'n-kept' })
      // Three moved files against one kept: the larger count wins, kept or not.
      const g2 = pair(['m-moved', ['g1.ts', 'g2.ts', 'g3.ts']], ['n-kept', ['a.ts']])
      const big = doc({ buildings: [B('x-old', 'd', ['a.ts', 'c.ts', 'w.ts', 'v.ts'])] })
      const mv2 = { moved: new Map([['c.ts', 'g1.ts'], ['w.ts', 'g2.ts'], ['v.ts', 'g3.ts']]) }
      expect(Object.fromEntries(idRenames(big, g2, noExt, orbKey, undefined, mv2))).toEqual({ 'x-old': 'm-moved' })
    })
  })
})
