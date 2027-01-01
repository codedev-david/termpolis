// The cloud snapshot over the map (src/shared/world/cloud.ts): pure, never changes the stored world, never guesses a match.
import { describe, it, expect } from 'vitest'
import { callText, cloudLineText, cloudOf, cloudRows, cloudShown, matchCloud, requestsText, whenText, withCloud, type CloudApp, type CloudService, type CloudSnapshot } from '../../src/shared/world/cloud'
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
const snap = (over: Partial<CloudSnapshot> = {}): CloudSnapshot => ({ cloud: 'azure', at: 5, services: [], apps: [], problems: [], ...over })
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

  it('ignores the names of a part the map no longer has', () => {
    const doc = { ...world(), runtimeNames: { gone: ['shop-old'] } }
    expect(matchCloud(doc, snap({ apps: [app('shop-old')] }))).toEqual({ parts: {}, unmatched: { apps: ['shop-old'], services: [] } })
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
    expect(Math.hypot(x, z)).toBeGreaterThan(50) // beyond the farthest part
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

  const placed = (got: WorldDoc, name: string): [number, number] => {
    const [x, , z] = got.layout.positions[`cloud:/x/${name}`]!
    return [x, z]
  }
  const away = (a: [number, number], b: [number, number]): number => Math.hypot(a[0] - b[0], a[1] - b[1])

  it('stands a service beside the part that calls it most, so its line is short', () => {
    const apps = [app('shop-api', { calls: [call('q', 5)] }), app('shop-jobs', { calls: [call('q', 900), call('db', 7)] })]
    const got = withCloud(world(), snap({ apps, services: [service('q'), service('db'), service('unused')] }))
    for (const name of ['q', 'db']) expect(away(placed(got, name), [30, 40])).toBeLessThan(45)
    expect(away(placed(got, 'unused'), [30, 40])).toBeGreaterThan(90) // no part calls it: at the back, out of the way
    // How busy it is moves nothing: the next read shows the same map.
    const busier = [app('shop-api', { calls: [call('q', 5)] }), app('shop-jobs', { calls: [call('q', 901), call('db', 70000)] })]
    expect(withCloud(world(), snap({ apps: busier, services: [service('q'), service('db'), service('unused')] })).layout).toEqual(got.layout)
  })

  it('never stands a service on another thing, also when there is no room near the parts', () => {
    const doc = world()
    const ring = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`e${i}`, [80 * Math.cos(i / 20 * 6.2832), 4, 80 * Math.sin(i / 20 * 6.2832)]]))
    doc.layout = { ...doc.layout, positions: { ...doc.layout.positions, ...ring } as typeof doc.layout.positions }
    const services = Array.from({ length: 24 }, (_, i) => service(`s${i}`))
    const got = withCloud(doc, snap({ services }))
    const all = Object.entries(got.layout.positions)
    const near = all.flatMap(([id, p], i) => !id.startsWith('cloud:') ? [] : all.filter((_, k) => k !== i).map(([, q]) => away([p[0], p[2]], [q[0], q[2]])))
    expect(Math.min(...near)).toBeGreaterThanOrEqual(16)
  })

  it('makes the same picture from the same snapshot', () => {
    const s = snap({ apps: [app('shop-api', { calls: [call('shop-db')] })], services: [service('shop-db'), service('b')] })
    expect(withCloud(world(), s)).toEqual(withCloud(world(), s))
  })

  it('orders equally busy services by name, whatever order they came in, and keeps two of one name', () => {
    const got = withCloud(world(), snap({ services: [service('b'), service('a'), service('c'), service('a', { id: '/y/a' })] }))
    expect(got.externals.slice(1).map((x) => x.id)).toEqual(['cloud:/x/a', 'cloud:/y/a', 'cloud:/x/b', 'cloud:/x/c'])
  })

  it('draws no line to a service there was no room for', () => {
    const services = Array.from({ length: 25 }, (_, i) => service(`s${String(i).padStart(2, '0')}`))
    // 24 busier ones leave no room for s24, which is called least.
    const calls = services.map((s, i) => call(s.name, 1000 - i))
    const got = withCloud(world(), snap({ services, apps: [app('shop-api', { calls })] }))
    expect(got.edges.filter((e) => e.id.startsWith('cloud:'))).toHaveLength(24)
    expect(got.edges.some((e) => e.to === 'cloud:/x/s24')).toBe(false)
  })

  it('measures a two-way line whichever end calls', () => {
    const doc = { ...world(), edges: [{ ...edge('web>api', 'web', 'api'), twoWay: true }] }
    const got = withCloud(doc, snap({ apps: [app('shop-api', { calls: [call('shop-web')] })] }))
    expect((got.layers.live as Record<string, unknown>)['web>api']).toEqual({ rate: 20, latencyMs: 40 })
    expect(got.edges).toHaveLength(1)
  })
})

describe('a cloud that sees only a sample of the calls, and not every request', () => {
  const aws = (over: Partial<CloudSnapshot> = {}): CloudSnapshot => snap({ cloud: 'aws', ...over })
  const call = (target: string, over: object = {}) => ({ target, kind: 'HTTP', count: 1200, failed: 2, p95Ms: 40, ...over })
  const unmeasured = (name: string, over: Partial<CloudApp> = {}): CloudApp => app(name, { requests: 0, failed: 0, p95Ms: 0, unmeasured: true, ...over })
  const TRACED = '1,200 calls traced in the last 24 hours, 2 of them failed. 95 % of those took 40 ms or less.'

  it('says its calls were traced, by X-Ray, and never makes a rate of them', () => {
    const got = withCloud(world(), aws({ apps: [app('shop-api', { calls: [call('shop-db')] }), app('shop-web', { calls: [call('shop-api')] })], services: [service('shop-db')] }))
    const line = got.edges.find((e) => e.id === 'cloud:api>cloud:/x/shop-db')!
    expect(line.rate).toBe('1,200 traced')
    expect(line.how).toEqual([{ text: TRACED, state: 'verified', evidence: [{ kind: 'metric', ref: 'AWS X-Ray: shop-api' }] }])
    expect((got.layers.live as Record<string, unknown>)[line.id]).toEqual({ latencyMs: 40 })
    expect((got.layers.live as Record<string, unknown>)['web>api']).toEqual({ latencyMs: 40 })
    expect(cloudLineText(got, 'web>api')).toBe(TRACED)
  })
  it('tells one call from many', () => {
    expect(callText('aws', call('x', { count: 1, failed: 0 }))).toBe('1 call traced in the last 24 hours. 95 % of those took 40 ms or less.')
    expect(callText('azure', call('x', { count: 28800, failed: 0 }))).toBe('20 calls a minute. 95 % took 40 ms or less.')
  })
  it('gives a part whose requests were not measured no rate, and says so instead of none', () => {
    const got = withCloud(world(), aws({ apps: [unmeasured('shop-api', { calls: [call('shop-db')] })], services: [service('shop-db')] }))
    expect(got.layers.live).toEqual({ 'cloud:api>cloud:/x/shop-db': { latencyMs: 40 } })
    expect(requestsText(unmeasured('x'))).toBe('Its requests were not measured.')
    const rows = cloudRows(world(), aws({ apps: [unmeasured('shop-api')], services: [service('shop-api', { kind: 'ECS service' })] }))
    expect(rows[0]).toMatchObject({ status: 'up', text: 'ECS service, eastus. Its requests were not measured.' })
    expect(cloudRows(world(), aws({ apps: [unmeasured('shop-api')] }))[0]).toMatchObject({ status: 'unknown', text: 'Its requests were not measured.' })
  })
  it('adds up only what was measured when a part is several services', () => {
    const doc = { ...world(), runtimeNames: { api: ['shop-api', 'shop-worker'] } }
    const s = aws({ apps: [unmeasured('shop-worker'), app('shop-api', { failed: 0 })] })
    expect(cloudRows(doc, s)[0]!.text).toBe('10 requests a minute. 95 % took 800 ms or less.')
    expect(withCloud(doc, s).layers.live).toEqual({ api: { rate: 10, latencyMs: 800 } })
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

  it('knows nothing of a service that is not in the snapshot', () => {
    expect(cloudOf(world(), snap({ services: [service('shop-db')] }), 'cloud:/x/other')).toBeNull()
  })
})

describe('the snapshot stays beside the world it is drawn over', () => {
  const s = snap({ apps: [app('shop-api')] })
  it('is remembered for the drawn world, and for no other', () => {
    const doc = world(), got = withCloud(doc, s)
    expect(cloudShown(got)).toBe(s)
    expect(cloudShown(doc)).toBeNull()
    expect(cloudShown({ ...got })).toBeNull()
  })
  it('cannot be saved or exported with the world: nothing of it is in the world itself but the drawn numbers', () => {
    const got = withCloud(world(), snap({ apps: [app('shop-api', { errors: [{ type: 'SecretError', count: 3 }], operations: [{ name: 'GET /private', count: 1, failed: 0, p95Ms: 1 }] })] }))
    expect(JSON.stringify(got)).not.toMatch(/SecretError|private/)
  })
  it('is there for the cards even when it adds nothing to the picture', () => {
    const doc = world(), only = snap({ services: [service('shop-api')] })
    const got = withCloud(doc, only)
    expect(got).not.toBe(doc)
    expect(got).toEqual(doc)
    expect(cloudShown(got)).toBe(only)
  })
})

describe('cloudRows', () => {
  it('lists worst first: down, failing, slow, then the rest by how busy they are', () => {
    const doc = world()
    const rows = cloudRows(doc, snap({
      apps: [app('shop-api', { failed: 0, p95Ms: 20 }), app('shop-jobs', { failed: 1440, p95Ms: 20 }), app('shop-web', { failed: 0, p95Ms: 2500 }), app('busy', { requests: 99999, failed: 0, p95Ms: 3 })],
      services: [service('shop-db', { state: 'down' }), service('shop-api')],
    }))
    expect(rows.map((r) => [r.names[0], r.status, r.open, r.matched])).toEqual([
      ['shop-db', 'down', 'cloud:/x/shop-db', false],
      ['shop-jobs', 'failing', 'jobs', true],
      ['shop-web', 'slow', 'web', true],
      ['busy', 'up', null, false],
      ['shop-api', 'up', 'api', true],
    ])
    expect(rows[1]!.text).toBe('10 requests a minute, 10 % failed. 95 % took 20 ms or less.')
    expect(rows[0]!.text).toBe('Web app, eastus')
  })
  it('counts a failed last deploy and a service with problems as failing, and says so', () => {
    const rows = cloudRows(world(), snap({ services: [service('a', { deployFailed: true }), service('b', { state: 'degraded' }), service('c', { state: 'stopped' }), service('d', { state: 'unknown' })] }))
    expect(rows.map((r) => [r.names[0], r.status])).toEqual([['a', 'failing'], ['b', 'failing'], ['c', 'stopped'], ['d', 'unknown']])
    expect(rows[0]!.text).toContain('The last deploy failed.')
  })
  it('gives the names in the cloud that a part goes by, once each, and the part\'s own in the code', () => {
    const doc = { ...world(), runtimeNames: { api: ['shop-api', 'shop-worker'], jobs: ['jobs'] } }
    const rows = cloudRows(doc, snap({ apps: [app('shop-api'), app('jobs')], services: [service('Shop-API'), service('shop-worker'), service('shop-db')] }))
    expect(rows.map((r) => [r.part, r.names]).sort()).toEqual([[null, ['shop-db']], ['api', ['Shop-API', 'shop-worker']], ['jobs', ['jobs']]])
  })
  it('gives no card to open for a service the map had no room for', () => {
    const services = Array.from({ length: 25 }, (_, i) => service(`s${String(i).padStart(2, '0')}`))
    const rows = cloudRows(world(), snap({ services }))
    expect(rows.filter((r) => r.open === null).map((r) => r.names[0])).toEqual(['s24'])
  })
  it('does not call an app without a request healthy or failing', () => {
    const rows = cloudRows(world(), snap({ apps: [app('shop-api', { requests: 0, failed: 0, p95Ms: 0 })] }))
    expect(rows[0]).toMatchObject({ status: 'unknown', text: 'No requests in the last 24 hours.' })
  })

  it('says that an app logs errors, ahead of a slow one and behind a failing one', () => {
    const errors = [{ type: 'A', count: 1200 }, { type: 'B', count: 34 }]
    const rows = cloudRows(world(), snap({ apps: [app('slow', { p95Ms: 2000, requests: 90000 }), app('logs', { errors, p95Ms: 2000 }), app('fails', { failed: 7200, errors }), app('one', { errors: [{ type: 'A', count: 1 }], requests: 10, failed: 0 })] }))
    expect(rows.map((r) => [r.names[0], r.status])).toEqual([['fails', 'failing'], ['logs', 'errors'], ['one', 'errors'], ['slow', 'slow']])
    expect(rows[1]!.text).toMatch(/ms or less\. 1,234 errors\.$/)
    expect(rows[2]!.text).toMatch(/ 1 error\.$/)
  })
  it('does not round a few failures down to none', () => {
    expect(cloudRows(world(), snap({ apps: [app('shop-api', { failed: 1 })] }))[0]!.text).toContain(', under 1 % failed.')
  })
  it('keeps two lines of one name', () => {
    expect(cloudRows(world(), snap({ apps: [app('same', { requests: 0, failed: 0 })], services: [service('same')] })).map((r) => r.key)).toEqual(['cloud:/x/same', 'app:same'])
  })
})

describe('whenText', () => {
  const at = new Date(2026, 11, 30, 14, 5).getTime()
  it('is the time today, and the day with it otherwise', () => {
    expect(whenText(at, at + 60_000)).toBe('14:05')
    expect(whenText(at, at + 86_400_000)).toBe('30 Dec, 14:05')
    expect(whenText(at, new Date(2027, 11, 30, 15).getTime())).toBe('30 Dec 2026, 14:05')
  })
})

describe('cloudLineText', () => {
  it('says what was measured on a line of the code, and nothing for one that was not measured', () => {
    const calls = [{ target: 'shop-api', kind: 'HTTP', count: 28800, failed: 0, p95Ms: 40 }]
    const doc = withCloud({ ...world(), edges: [edge('web>api', 'web', 'api'), edge('web>jobs', 'web', 'jobs')] }, snap({ apps: [app('shop-web', { calls })] }))
    expect(cloudLineText(doc, 'web>api')).toBe('20 calls a minute. 95 % took 40 ms or less.')
    expect(cloudLineText(doc, 'web>jobs')).toBeNull()
    // Services alone measure no line at all.
    expect(cloudLineText(withCloud(world(), snap({ services: [service('shop-api')] })), 'web>api')).toBeNull()
  })
})
