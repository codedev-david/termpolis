// The cloud snapshot over the map (src/shared/world/cloud.ts): pure, never changes the stored world, never guesses a match.
import { describe, it, expect } from 'vitest'
import { cloudOf, matchCloud, withCloud, type CloudApp, type CloudService, type CloudSnapshot } from '../../src/shared/world/cloud'
import type { Building, WorldDoc, WorldEdge } from '../../src/shared/world/types'

const building = (id: string): Building => ({ id, districtId: 'd', name: id, techLabel: '', process: 'node', floors: [], stack: [], how: [], why: [], status: 'built', members: [], claims: [], nameState: 'observed' })
const edge = (id: string, from: string, to: string): WorldEdge => ({ id, from, to, cargo: 'code', label: '', how: [], tech: [], why: [], rate: '', twoWay: false, claims: [] })
const world = (): WorldDoc => ({
  version: 1, projectKey: 'p', generatedAt: 1, sourceRevision: { head: 'h', dirty: false },
  districts: [], buildings: [building('api'), building('jobs'), building('web')], edges: [edge('web>api', 'web', 'api')], externals: [{ id: 'x', name: 'x', kind: 'provider', fog: false }],
  glossary: {}, cargo: {}, processes: {}, tours: [], layout: { seed: 1, positions: { api: [0, 0, 0], jobs: [30, 0, 40], web: [0, 0, 5], x: [90, 12, 0] } } as unknown as WorldDoc['layout'],
  runtimeNames: { api: ['Shop-API'], jobs: ['shop-jobs', 'shared'], web: ['shop-web', 'shared'] }, layers: { plan: [] },
})
const app = (name: string, over: Partial<CloudApp> = {}): CloudApp => ({ name, requests: 14400, failed: 144, p95Ms: 800, operations: [], calls: [], errors: [], ...over })
const service = (name: string, over: Partial<CloudService> = {}): CloudService => ({ id: `/x/${name}`, name, kind: 'Web app', region: 'eastus', state: 'up', ...over })
const snap = (over: Partial<CloudSnapshot> = {}): CloudSnapshot => ({ at: 5, services: [], apps: [], problems: [], ...over })
const freeze = <T>(o: T): T => { if (o && typeof o === 'object') { Object.values(o).forEach(freeze); Object.freeze(o) } return o }

describe('matchCloud', () => {
  it('matches by a part\'s service names, ignoring case, and lists the rest', () => {
    const m = matchCloud(world(), snap({ apps: [app('shop-api'), app('other')], services: [service('SHOP-JOBS'), service('shop-db')] }))
    expect(m.parts).toEqual({ api: { apps: ['shop-api'], services: [] }, jobs: { apps: [], services: ['/x/SHOP-JOBS'] } })
    expect(m.unmatched).toEqual({ apps: ['other'], services: ['/x/shop-db'] })
  })
  it('does not choose between two parts with the same name', () => {
    expect(matchCloud(world(), snap({ apps: [app('shared')] }))).toEqual({ parts: {}, unmatched: { apps: ['shared'], services: [] } })
  })
  it('is not fooled by names every object has', () => {
    expect(matchCloud(world(), snap({ apps: [app('constructor'), app('__proto__')] })).parts).toEqual({})
  })
})

describe('withCloud', () => {
  const call = (target: string, count = 28800) => ({ target, kind: 'HTTP', count, failed: 2, p95Ms: 40 })

  it('gives a measured part its rate a minute and its slow time, and leaves the world it was given alone', () => {
    const doc = freeze(world())
    const got = withCloud(doc, freeze(snap({ apps: [app('shop-api')] })))
    expect(got.layers.live).toEqual({ api: { rate: 10, latencyMs: 800 } })
    expect(got.buildings).toBe(doc.buildings)
    expect(got.externals).toBe(doc.externals)
  })

  it('returns the same world when the snapshot has nothing for the map', () => {
    const doc = world()
    expect(withCloud(doc, null)).toBe(doc)
    expect(withCloud(doc, snap())).toBe(doc)
  })

  it('draws a service a part calls as an orb outside the map, with a measured line to it', () => {
    const doc = world()
    const got = withCloud(doc, snap({ apps: [app('shop-api', { calls: [call('shop-db.database.windows.net')] })], services: [service('shop-db', { kind: 'SQL server' })] }))
    const orb = got.externals.find((x) => x.name === 'shop-db')!
    expect(orb).toEqual({ id: 'cloud:/x/shop-db', name: 'shop-db', kind: 'service', fog: false })
    const [x, , z] = got.layout.positions[orb.id]!
    expect(Math.hypot(x, z)).toBeGreaterThan(90)
    const line = got.edges.find((e) => e.to === orb.id)!
    expect(line).toMatchObject({ from: 'api', cargo: 'cloud', rate: '20 a minute', twoWay: false })
    expect(line.how).toEqual([{ text: 'Called 28,800 times in the last 24 hours, 2 of them failed. 95 % took 40 ms or less.', state: 'verified', evidence: [{ kind: 'metric', ref: 'Application Insights: shop-api' }] }])
    expect(got.cargo.cloud?.label).toBe('Measured calls')
    expect((got.layers.live as Record<string, unknown>)[line.id]).toEqual({ rate: 20, latencyMs: 40 })
  })

  it('measures the line already there when one part calls another, and adds one when the code did not show it', () => {
    const doc = world()
    const got = withCloud(doc, snap({ apps: [app('shop-web', { calls: [call('shop-api.azurewebsites.net')] }), app('shop-api', { calls: [call('shop-jobs')] })], services: [service('shop-api')] }))
    expect((got.layers.live as Record<string, unknown>)['web>api']).toEqual({ rate: 20, latencyMs: 40 })
    expect(got.edges.filter((e) => e.from === 'web')).toHaveLength(1)
    expect(got.edges.find((e) => e.from === 'api' && e.to === 'jobs')).toBeTruthy()
    expect(got.externals).toHaveLength(1)
  })

  it('draws no line for a target it cannot name, nor from a part to itself', () => {
    const got = withCloud(world(), snap({ apps: [app('shop-api', { calls: [call('api.stripe.com'), call('shop-api')] })] }))
    expect(got.edges).toHaveLength(1)
  })

  it('draws at most 24 services, the busiest first, then by name', () => {
    const services = Array.from({ length: 40 }, (_, i) => service(`s${String(i).padStart(2, '0')}`))
    const got = withCloud(world(), snap({ services, apps: [app('shop-api', { calls: [call('s39.blob.core.windows.net')] })] }))
    const names = got.externals.filter((x) => x.id.startsWith('cloud:')).map((x) => x.name)
    expect(names).toHaveLength(24)
    expect(names[0]).toBe('s39')
    expect(names[1]).toBe('s00')
  })

  it('makes the same picture from the same snapshot', () => {
    const s = snap({ apps: [app('shop-api', { calls: [call('shop-db')] })], services: [service('shop-db'), service('b')] })
    expect(withCloud(world(), s)).toEqual(withCloud(world(), s))
  })
})

describe('cloudOf', () => {
  it('gathers what a card shows about one part, its slowest and most frequent first', () => {
    const s = snap({ services: [service('shop-api', { deployedAt: 9 })], apps: [app('shop-api', { operations: [{ name: 'a', count: 1, failed: 0, p95Ms: 5 }, { name: 'b', count: 1, failed: 0, p95Ms: 50 }], errors: [{ type: 'E1', count: 1 }, { type: 'E2', count: 9 }] })] })
    const c = cloudOf(world(), s, 'api')!
    expect(c.services.map((x) => x.name)).toEqual(['shop-api'])
    expect(c.apps[0]!.operations.map((o) => o.name)).toEqual(['b', 'a'])
    expect(c.apps[0]!.errors.map((e) => e.type)).toEqual(['E2', 'E1'])
    expect(cloudOf(world(), s, 'web')).toBeNull()
  })
  it('knows an orb it drew', () => {
    expect(cloudOf(world(), snap({ services: [service('shop-db')] }), 'cloud:/x/shop-db')!.services[0]!.name).toBe('shop-db')
  })
})
