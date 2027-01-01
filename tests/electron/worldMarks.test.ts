// Where the map shows trouble (src/shared/world/marks.ts): which parts, services and lines get a sign, what it says, and in what order.
import { describe, it, expect } from 'vitest'
import { marksOf, MARKS_SHOWN } from '../../src/shared/world/marks'
import { withCloud, type CloudApp, type CloudService, type CloudSnapshot } from '../../src/shared/world/cloud'
import type { Bottleneck, Building, WorldDoc, WorldEdge } from '../../src/shared/world/types'

const building = (id: string): Building => ({ id, districtId: 'd', name: id.toUpperCase(), techLabel: '', process: 'node', floors: [], stack: [], how: [], why: [], status: 'built', members: [], claims: [], nameState: 'verified' } as unknown as Building)
const edge = (id: string, from: string, to: string, twoWay = false): WorldEdge => ({ id, from, to, cargo: 'code', label: '', how: [], tech: [], why: [], rate: '', twoWay, claims: [] })
const world = (over: Partial<WorldDoc> = {}): WorldDoc => ({
  version: 1, projectKey: 'p', generatedAt: 1, sourceRevision: { head: 'h', dirty: false },
  districts: [], buildings: [building('api'), building('jobs'), building('web')], edges: [edge('web>api', 'web', 'api')], externals: [],
  glossary: {}, cargo: {}, processes: {}, tours: [], layout: { seed: 1, positions: { api: [0, 0, 0], jobs: [30, 0, 40], web: [0, 0, 5] } } as unknown as WorldDoc['layout'],
  runtimeNames: { api: ['api'], jobs: ['jobs'], web: ['web'] }, layers: { plan: [] }, ...over,
})
const app = (name: string, over: Partial<CloudApp> = {}): CloudApp => ({ name, requests: 1000, failed: 0, p95Ms: 100, operations: [], calls: [], errors: [], ...over })
const service = (name: string, over: Partial<CloudService> = {}): CloudService => ({ id: `/x/${name}`, name, kind: 'Web app', region: 'eastus', state: 'up', ...over })
const snap = (over: Partial<CloudSnapshot> = {}): CloudSnapshot => ({ cloud: 'azure', at: 5, services: [], apps: [], problems: [], ...over })
const marks = (over: Partial<CloudSnapshot>, doc = world()) => marksOf(withCloud(doc, snap(over)), false)
const finding = (id: string, kind: Bottleneck['kind'], parts: string[]): Bottleneck => ({ id, kind, parts, text: '', evidence: [] })
const call = (target: string, over = {}) => ({ target, kind: 'HTTP', count: 1000, failed: 0, p95Ms: 40, ...over })

describe('marksOf: the cloud', () => {
  it('marks nothing when nothing was read, and nothing that is well', () => {
    expect(marksOf(world(), false)).toEqual([])
    expect(marks({ apps: [app('api')], services: [service('jobs'), service('web', { state: 'stopped' }), service('db', { state: 'unknown' })] })).toEqual([])
  })

  it('says how many errors a part logged, and marks it red', () => {
    expect(marks({ apps: [app('api', { errors: [{ type: 'A', count: 1200 }, { type: 'B', count: 34 }] })] })).toEqual([{ id: 'api', name: 'api', level: 'bad', text: '1,234 errors' }])
    expect(marks({ apps: [app('api', { errors: [{ type: 'A', count: 1 }] })] })[0]!.text).toBe('1 error')
  })

  it('calls a part by its name in the cloud, and by the first of several', () => {
    const doc = world({ runtimeNames: { api: ['shop-api', 'shop-jobs'], web: ['shop-web'] } })
    const apps = [app('shop-api', { p95Ms: 2000, calls: [call('db', { failed: 500 })] }), app('shop-jobs'), app('shop-web', { calls: [call('shop-api', { failed: 500 })] })]
    expect(marks({ apps, services: [service('db')] }, doc).map((m) => m.name).sort()).toEqual(['shop-api +1', 'shop-api +1 → db', 'shop-web → shop-api +1'])
  })

  it('says what is wrong, the two worst things at most', () => {
    expect(marks({ services: [service('api', { state: 'down', deployFailed: true })] })[0]).toMatchObject({ level: 'bad', text: 'Down · Last deploy failed' })
    expect(marks({ services: [service('api', { state: 'degraded' })] })[0]).toMatchObject({ level: 'bad', text: 'Having problems' })
    expect(marks({ apps: [app('api', { failed: 120, p95Ms: 2340, errors: [{ type: 'A', count: 14 }] })] })[0]).toMatchObject({ level: 'bad', text: '12 % failing · 14 errors' })
  })

  it('marks a slow part amber, with its time', () => {
    expect(marks({ apps: [app('api', { p95Ms: 2340 })] })).toEqual([{ id: 'api', name: 'api', level: 'warn', text: 'Slow: 2.3 s' }])
  })

  it('leaves a few failed Azure requests alone (a missing page is one), but shows the server errors AWS counts', () => {
    const apps = [app('api', { failed: 25 })]
    expect(marks({ apps })).toEqual([])
    expect(marks({ cloud: 'aws', apps })).toEqual([{ id: 'api', name: 'api', level: 'warn', text: '25 failed' }])
  })

  it('marks a cloud service beside the map, and not one that has no place on it', () => {
    expect(marks({ services: [service('db', { state: 'down' })], apps: [app('elsewhere', { errors: [{ type: 'A', count: 3 }] })] })).toEqual([{ id: 'cloud:/x/db', name: 'db', level: 'bad', text: 'Down' }])
  })

  it('marks a line whose calls fail or are slow', () => {
    const line = (cloud: 'azure' | 'aws', over: object) => marks({ cloud, apps: [app('web', { calls: [call('api', over)] })] })
    expect(line('azure', { failed: 120 })).toEqual([{ id: 'web>api', name: 'web → API', level: 'bad', text: '12 % of calls failed' }])
    expect(line('azure', { p95Ms: 1500 })).toEqual([{ id: 'web>api', name: 'web → API', level: 'warn', text: 'Slow calls: 1.5 s' }])
    expect(line('azure', { failed: 120, p95Ms: 1500 })[0]!.text).toBe('12 % of calls failed · Slow calls: 1.5 s')
    expect(line('azure', { failed: 49 })).toEqual([])
    expect(line('azure', { count: 0, failed: 0 })).toEqual([])
    // X-Ray sees a sample: its own numbers, never a share.
    expect(line('aws', { count: 40, failed: 3 })[0]!.text).toBe('3 of 40 traced calls failed')
  })

  it('a two-way line keeps the worse of its two ways', () => {
    const doc = world({ edges: [edge('both', 'web', 'api', true)] })
    const bad = { calls: [call('api', { failed: 500 })] }, slow = { calls: [call('web', { p95Ms: 3000 })] }
    for (const apps of [[app('web', bad), app('api', slow)], [app('api', slow), app('web', bad)]]) {
      expect(marks({ apps }, doc)).toEqual([{ id: 'both', name: 'web ↔ api', level: 'bad', text: '50 % of calls failed' }])
    }
    expect((withCloud(doc, snap({ apps: [app('web', bad), app('api', { calls: [call('web')] })] })).layers.live as Record<string, unknown>).both).toMatchObject({ trouble: 'bad' })
  })

  it('puts the worst first and shows so many at most', () => {
    const many = Array.from({ length: MARKS_SHOWN + 5 }, (_, i) => `p${String(i).padStart(2, '0')}`)
    const doc = world({ buildings: many.map(building), runtimeNames: Object.fromEntries(many.map((n) => [n, [n]])) })
    const got = marks({ apps: many.map((n, i) => app(n, i === 28 ? { errors: [{ type: 'A', count: 1 }] } : { p95Ms: 2000 })) }, doc)
    expect(got).toHaveLength(MARKS_SHOWN)
    expect(got[0]).toMatchObject({ id: 'p28', level: 'bad' })
  })
})

describe('marksOf: possible bottlenecks', () => {
  const doc = world({ bottlenecks: { list: [finding('1', 'loop-call', ['api']), finding('2', 'hub', ['api']), finding('3', 'cycle', ['jobs', 'web']), finding('4', 'hub', ['gone'])], more: 0 } as WorldDoc['bottlenecks'] })

  it('shows them only while they are asked for, each part once, under its worst finding', () => {
    expect(marksOf(doc, false)).toEqual([])
    expect(marksOf(doc, true)).toEqual([
      { id: 'api', name: 'API', level: 'hint', text: 'Possible: call in a loop' },
      { id: 'jobs', name: 'JOBS', level: 'hint', text: 'Possible: circular dependency' },
      { id: 'web', name: 'WEB', level: 'hint', text: 'Possible: circular dependency' },
    ])
    expect(marksOf(world(), true)).toEqual([])
  })

  it('a part the cloud marks too has one sign that says both', () => {
    const got = marksOf(withCloud(doc, snap({ apps: [app('api', { errors: [{ type: 'A', count: 14 }] })] })), true)
    expect(got[0]).toEqual({ id: 'api', name: 'api', level: 'bad', text: '14 errors · Possible: call in a loop' })
    expect(got.filter((m) => m.id === 'api')).toHaveLength(1)
  })
})
