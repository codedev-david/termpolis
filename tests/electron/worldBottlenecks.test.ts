import { describe, expect, it } from 'vitest'
import { findBottlenecks, MAX_BOTTLENECKS, type BottleneckInput } from '../../src/main/world/bottlenecks'
import type { LoopCall } from '../../src/main/world/loopCalls'

/** One file per part, `a` holding `a.ts`; links as `a>b`. */
function input(parts: string[], links: string[], loops: Record<string, LoopCall[]> = {}): BottleneckInput {
  const imports: Record<string, string[]> = {}
  for (const l of links) {
    const [from, to] = l.split('>')
    ;(imports[`${from}.ts`] ??= []).push(`${to}.ts`)
  }
  return { buildings: parts.map((id) => ({ id, name: id.toUpperCase(), members: [`${id}.ts`] })), importsOf: (f) => imports[f] ?? [], loopsOf: (f) => loops[f] ?? [] }
}
const names = (n: number): string[] => Array.from({ length: n }, (_, i) => `p${String(i).padStart(3, '0')}`)
const kinds = (i: BottleneckInput): string[] => findBottlenecks(i).list.map((b) => `${b.kind}:${b.parts.join(',')}`)

describe('findBottlenecks', () => {
  it('finds nothing in a tidy project', () => {
    expect(findBottlenecks(input(['a', 'b', 'c'], ['a>b', 'b>c', 'a>c']))).toEqual({ list: [], more: 0 })
  })
  it('names a call in a loop with its file and line', () => {
    const got = findBottlenecks(input(['a'], [], { 'a.ts': [{ kind: 'database', call: 'db.query', line: 7, loopLine: 5 }] })).list
    expect(got).toHaveLength(1)
    expect(got[0]).toMatchObject({ kind: 'loop-call', parts: ['a'], evidence: [{ kind: 'file', ref: 'a.ts:7' }] })
    expect(got[0].text).toBe('A database call, db.query, may run once for every item of the loop on line 5.')
  })
  it('says a loop once, however many calls it makes, the busiest loop first', () => {
    const db = (call: string, line: number, loopLine: number): LoopCall => ({ kind: 'database', call, line, loopLine })
    const got = findBottlenecks(
      input(['a'], [], {
        'a.ts': [db('one', 2, 1), db('repo.get', 12, 10), db('save', 13, 10), db('save', 15, 10), { ...db('save', 16, 10), via: 40 }, db('drop', 17, 10), { kind: 'web', call: 'fetch', line: 14, loopLine: 10 }]
      })
    ).list
    expect(got.map((b) => b.text)).toEqual([
      'Each item of the loop on line 10 may make up to 5 database calls: repo.get, save, drop.',
      'A database call, one, may run once for every item of the loop on line 1.',
      'A web call, fetch, may run once for every item of the loop on line 10.'
    ])
    expect(got[0].evidence.map((e) => e.ref)).toEqual(['a.ts:12', 'a.ts:13', 'a.ts:15', 'a.ts:16', 'a.ts:40', 'a.ts:17'])
    expect(new Set(got.map((b) => b.id)).size).toBe(3)
  })
  it('finds a ring, each once, with the import behind every step', () => {
    const got = findBottlenecks(input(['a', 'b', 'c', 'd'], ['a>b', 'b>c', 'c>a', 'c>d'])).list
    expect(got.map((b) => [b.kind, b.parts])).toEqual([['cycle', ['a', 'b', 'c']]])
    expect(got[0].evidence.map((e) => e.ref)).toEqual(['a.ts', 'b.ts', 'c.ts'])
  })
  it('does not take a link inside one part for a ring', () => {
    const i = input(['a'], [])
    i.buildings[0].members = ['x.ts', 'y.ts']
    expect(kinds({ ...i, importsOf: (f) => (f === 'x.ts' ? ['y.ts'] : ['x.ts']) })).toEqual([])
  })
  it('finds a part far more depended on than the rest', () => {
    const ps = names(20)
    expect(kinds(input([...ps, 'hub'], ps.map((p) => `${p}>hub`)))).toEqual(['hub:hub'])
  })
  it('does not call a part heavily used in a small project', () => {
    expect(kinds(input(['a', 'b', 'c', 'd', 'hub'], ['a>hub', 'b>hub', 'c>hub', 'd>hub']))).toEqual([])
  })
  it('does not call every part a hub when all are used alike', () => {
    const ps = names(12)
    const all = ps.flatMap((a, i) => ps.slice(i + 1).map((b) => `${a}>${b}`))
    expect(kinds(input(ps, all)).filter((k) => k.startsWith('hub')).length).toBeLessThanOrEqual(1)
  })
  it('finds the longest chain, and not a short one', () => {
    const ps = names(9)
    const chain = ps.slice(1).map((p, i) => `${ps[i]}>${p}`)
    expect(kinds(input(ps, chain))).toEqual([`chain:${ps.join(',')}`])
    expect(kinds(input(ps.slice(0, 5), chain.slice(0, 4)))).toEqual([])
  })
  it('counts a ring as one step of a chain, and ends', () => {
    expect(kinds(input(['a', 'b', 'c'], ['a>b', 'b>a', 'b>c']))).toEqual(['cycle:a,b'])
  })
  it('gives the same answer whatever order the parts come in', () => {
    const ps = names(12)
    const links = [...ps.map((p) => `${p}>hub`), ...ps.slice(1).map((p, i) => `${ps[i]}>${p}`), 'p003>p001']
    const one = findBottlenecks(input([...ps, 'hub'], links))
    const two = findBottlenecks(input(['hub', ...[...ps].reverse()], [...links].reverse()))
    expect(two).toEqual(one)
    expect(new Set(one.list.map((b) => b.id)).size).toBe(one.list.length)
  })
  it('keeps to a cap and counts the rest', () => {
    const ps = names(60)
    const loops = Object.fromEntries(ps.map((p) => [`${p}.ts`, [{ kind: 'web' as const, call: 'fetch', line: 2, loopLine: 1 }]]))
    const got = findBottlenecks(input(ps, [], loops))
    expect(got.list).toHaveLength(MAX_BOTTLENECKS)
    expect(got.more).toBe(60 - MAX_BOTTLENECKS)
  })
  it('is quick on a large project', () => {
    const ps = names(3000)
    const links = ps.flatMap((p, i) => [1, 2, 7].map((d) => `${p}>${ps[(i + d) % 3000]}`))
    const t = performance.now()
    findBottlenecks(input(ps, links))
    findBottlenecks(input(ps, ps.slice(1).map((p, i) => `${ps[i]}>${p}`)))
    expect(performance.now() - t).toBeLessThan(2_000)
  })

  it('names the first file that makes a link when several do', () => {
    const buildings = [{ id: 'a', name: 'A', members: ['a2.ts', 'a1.ts'] }, { id: 'b', name: 'B', members: ['b.ts'] }]
    const got = findBottlenecks({ buildings, importsOf: (f) => (f === 'b.ts' ? ['a1.ts'] : ['b.ts']), loopsOf: () => [] }).list
    expect(got.map((b) => b.evidence.map((e) => e.ref))).toEqual([['a1.ts', 'b.ts']])
  })
  it('names six calls of a loop and counts the others', () => {
    const calls = names(8).map((call, i): LoopCall => ({ kind: 'web', call, line: i + 2, loopLine: 1 }))
    expect(findBottlenecks(input(['a'], [], { 'a.ts': calls })).list[0].text).toBe('Each item of the loop on line 1 may make up to 8 web calls: p000, p001, p002, p003, p004, p005 and 2 more.')
  })
  it('lists the larger ring first, and equal ones by name', () => {
    expect(kinds(input(['a', 'b', 'c', 'd', 'x', 'y', 'z'], ['c>d', 'd>c', 'a>b', 'b>a', 'x>y', 'y>z', 'z>x']))).toEqual(['cycle:x,y,z', 'cycle:a,b', 'cycle:c,d'])
  })
  it('lists the part most depended on first, and equal ones by name', () => {
    const ps = names(20)
    const links = ps.flatMap((p, i) => [`${p}>hub2`, `${p}>hub1`, ...(i === 0 ? [] : [`${p}>few`])])
    expect(kinds(input([...ps, 'few', 'hub2', 'hub1'], links))).toEqual(['hub:hub1', 'hub:hub2', 'hub:few'])
  })
  it('finds nothing in a map without parts', () => {
    expect(findBottlenecks(input([], []))).toEqual({ list: [], more: 0 })
  })

  it('names the file of a hub that most parts use, and claims only what a link can prove', () => {
    const ps = names(10)
    const i = input([...ps, 'hub'], [])
    i.buildings[10].members = ['m/kinds.ts', 'm/pay.ts']
    const [hub] = findBottlenecks({ ...i, importsOf: (f) => (f === 'p000.ts' ? ['m/pay.ts'] : f.startsWith('p') ? ['m/kinds.ts', 'm/pay.ts'].slice(0, f < 'p004' ? 2 : 1) : []) }).list
    expect(hub.text).toBe('10 of the 10 other parts depend on HUB, so a change here can reach them all. Its most used file is kinds.ts, used by 9 of them.')
    expect(hub.evidence.map((e) => e.ref)).toEqual(['m/kinds.ts', 'p000.ts', 'p001.ts', 'p002.ts', 'p003.ts', 'p004.ts'])
    expect(findBottlenecks({ ...i, importsOf: (f) => (f.startsWith('p') ? ['m/pay.ts', 'm/kinds.ts'] : []) }).list[0].evidence[0].ref).toBe('m/kinds.ts')
  })
  it('says which link of a ring the fewest files make', () => {
    const i = input(['a', 'b'], [])
    i.buildings[0].members = ['a1.ts', 'a2.ts']
    const [ring] = findBottlenecks({ ...i, importsOf: (f) => (f === 'b.ts' ? ['a1.ts', 'a2.ts'] : ['b.ts']) }).list
    expect(ring.text).toBe('These parts depend on each other in a circle: A, B. The thinnest link is B to A, made by 1 file.')
    const [even] = findBottlenecks({ ...i, buildings: [i.buildings[0], { id: 'b', name: 'B', members: ['b.ts', 'c.ts'] }], importsOf: (f) => (f < 'b' ? ['b.ts'] : ['a1.ts']) }).list
    expect(even.text).toContain('The thinnest link is A to B, made by 2 files.')
  })
  it('says a change, not a delay, runs along a chain', () => {
    const ps = names(8)
    expect(findBottlenecks(input(ps, ps.slice(1).map((p, i) => `${ps[i]}>${p}`))).list[0].text).toBe('8 parts each depend on the next, from P000 to P007: a change at the end can reach the start.')
  })
})
