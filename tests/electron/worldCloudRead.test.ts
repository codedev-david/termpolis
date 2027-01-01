// The cloud layer's reader: what the listed commands print becomes one CloudSnapshot. The outputs here have the shapes
// Microsoft documents for each command after its --query; no live cloud is asked.
import { describe, it, expect } from 'vitest'
import { azureCloud } from '../../src/main/world/cloud/azRead'
import { CloudError } from '../../src/main/world/cloud/cloudRun'
import type { AzCommand, AzCommandId } from '../../src/main/world/cloud/azCommands'

const SUB = '00000000-1111-2222-3333-444444444444'
const AI = 'aaaaaaaa-1111-2222-3333-444444444444'
const rid = (type: string, name: string, g = 'shop-rg'): string => `/subscriptions/${SUB}/resourceGroups/${g}/providers/${type}/${name}`
const COLUMNS = ['part', 'role', 'name', 'kind', 'n', 'bad', 'p95', 'last']
const page = (items: unknown[], more = false): unknown => ({ more, items })

const GOOD: Partial<Record<AzCommandId, unknown>> = {
  resources: [
    { id: rid('Microsoft.Web/sites', 'shop-api'), name: 'shop-api', type: 'Microsoft.Web/sites', kind: 'app,linux', location: 'eastus' },
    { id: rid('Microsoft.Web/sites', 'shop-jobs'), name: 'shop-jobs', type: 'Microsoft.Web/sites', kind: 'functionapp', location: 'eastus' },
    { id: rid('Microsoft.Sql/servers', 'shop-db'), name: 'shop-db', type: 'Microsoft.Sql/servers', kind: 'v12.0', location: 'eastus' },
    { id: rid('Microsoft.Network/networkInterfaces', 'nic1'), name: 'nic1', type: 'Microsoft.Network/networkInterfaces', kind: null, location: 'eastus' },
    { id: rid('Microsoft.Contoso/widgetBoxes', 'w'), name: 'w', type: 'Microsoft.Contoso/widgetBoxes', kind: null, location: 'westus' },
  ],
  health: page([
    { id: `${rid('Microsoft.Web/sites', 'SHOP-API').toLowerCase()}/providers/Microsoft.ResourceHealth/availabilityStatuses/current`, state: 'Available', since: '2026-12-01T00:00:00Z' },
    { id: `${rid('Microsoft.Sql/servers', 'shop-db')}/providers/Microsoft.ResourceHealth/availabilityStatuses/current`, state: 'Unavailable', since: '2026-12-30T10:00:00Z' },
  ]),
  sites: page([{ id: rid('Microsoft.Web/sites', 'shop-api'), name: 'shop-api', kind: 'app,linux', state: 'Running' }, { id: rid('Microsoft.Web/sites', 'shop-jobs'), name: 'shop-jobs', kind: 'functionapp', state: 'Stopped' }]),
  deployments: page([{ at: '2026-12-28T09:00:00Z', status: 4, active: false }, { at: '2026-12-29T09:00:00Z', status: 3, active: false }, { at: null, status: 1, active: false }]),
  insights: page([{ id: rid('Microsoft.Insights/components', 'shop-ai'), name: 'shop-ai', appId: AI }]),
  performance: { columns: COLUMNS, rows: [
    ['role', 'shop-api', '', '', 14400, 144, 850.4, null],
    ['operation', 'shop-api', 'GET /orders', '', 400, 4, 2100, null],
    ['call', 'shop-api', 'shop-db.database.windows.net | orders', 'SQL', 28800, 2, 40, null],
    ['error', 'shop-api', 'System.TimeoutException', '', 12, null, null, '2026-12-30T12:00:00Z'],
  ] },
}
type Answers = Partial<Record<AzCommandId, unknown>>
const runner = (answers: Answers): { run: (c: AzCommand) => Promise<unknown>; ran: AzCommand[] } => {
  const ran: AzCommand[] = []
  return { ran, run: async (c) => { ran.push(c); const a = answers[c.id]; if (a instanceof Error) throw a; return a } }
}
const read = (over: Answers = {}, groups = ['shop-rg']) => {
  const r = runner({ ...GOOD, ...over })
  return { r, got: azureCloud(r).read({ cloud: 'azure', account: SUB, groups }, () => 1000) }
}
const by = <T extends { name: string }>(list: T[], name: string): T => list.find((s) => s.name === name)!

describe('reading Azure', () => {
  it('lists the services with their state, last deploy and plain kind, leaving out plumbing', async () => {
    const snap = await read().got
    expect(snap.at).toBe(1000)
    expect(snap.services.map((s) => [s.name, s.kind, s.state])).toEqual([['shop-api', 'Web app', 'up'], ['shop-db', 'SQL server', 'down'], ['shop-jobs', 'Function app', 'stopped'], ['w', 'Widget boxes', 'unknown']])
    expect(by(snap.services, 'shop-api')).toMatchObject({ region: 'eastus', deployedAt: Date.parse('2026-12-29T09:00:00Z'), deployFailed: true })
    expect(by(snap.services, 'shop-db').deployedAt).toBeUndefined()
    expect(snap.problems).toEqual([])
  })

  it('reads requests, slow operations, calls and errors for each app', async () => {
    expect((await read().got).apps).toEqual([{
      name: 'shop-api', requests: 14400, failed: 144, p95Ms: 850,
      operations: [{ name: 'GET /orders', count: 400, failed: 4, p95Ms: 2100 }],
      calls: [{ target: 'shop-db.database.windows.net', kind: 'SQL', count: 28800, failed: 2, p95Ms: 40 }],
      errors: [{ type: 'System.TimeoutException', count: 12, last: Date.parse('2026-12-30T12:00:00Z') }],
    }])
  })

  it.each([['health'], ['sites'], ['deployments'], ['insights'], ['performance']] as [AzCommandId][])('without access to %s it shows the rest and says what is missing', async (id) => {
    const snap = await read({ [id]: new CloudError('no-access') }).got
    expect(snap.services).toHaveLength(4)
    expect(snap.problems).toEqual([{ part: id, kind: 'no-access' }])
  })

  it('fails when the services themselves cannot be listed', async () => {
    await expect(read({ resources: new CloudError('signed-out') }).got).rejects.toMatchObject({ kind: 'signed-out' })
  })

  it('stops at a cancel, wherever it falls', async () => {
    await expect(read({ health: new CloudError('cancelled') }).got).rejects.toMatchObject({ kind: 'cancelled' })
  })

  it('says when there was more than it read', async () => {
    const many = Array.from({ length: 600 }, (_, i) => ({ id: rid('Microsoft.Storage/storageAccounts', `s${i}`), name: `s${i}`, type: 'Microsoft.Storage/storageAccounts', kind: null, location: 'eastus' }))
    const snap = await read({ resources: many, health: page([], true) }).got
    expect(snap.services).toHaveLength(500)
    expect(snap.problems).toEqual([{ part: 'resources', kind: 'more' }, { part: 'health', kind: 'more' }])
  })

  it.each([[null], ['x'], [[null, 1, { id: 5 }]], [{ items: 'x' }], [{ columns: ['part'], rows: [[1], null, ['role']] }], [{ columns: COLUMNS, rows: [['role', null, null, null, 'NaN', {}, -1, 'x']] }]])('survives output of the wrong shape: %j', async (bad) => {
    const snap = await read({ resources: bad, health: bad, sites: bad, deployments: bad, insights: bad, performance: bad }).got
    expect(snap.services).toEqual([])
    expect(snap.apps).toEqual([])
  })

  it('adds up an app that two Application Insights both measure, and asks each only once', async () => {
    const { r, got } = read({}, ['shop-rg', 'other-rg'])
    const snap = await got
    expect(r.ran.filter((c) => c.id === 'performance')).toHaveLength(1)
    expect(snap.apps).toHaveLength(1)
    expect(snap.services).toHaveLength(4)
  })

  it('looks at no more than 30 apps and 5 Application Insights', async () => {
    const sites = page(Array.from({ length: 40 }, (_, i) => ({ id: rid('Microsoft.Web/sites', `a${i}`), name: `a${i}`, kind: 'app', state: 'Running' })))
    const insights = page(Array.from({ length: 9 }, (_, i) => ({ id: rid('Microsoft.Insights/components', `i${i}`), name: `i${i}`, appId: AI.replace(/^a/, String(i)) })))
    const { r, got } = read({ sites, insights })
    expect((await got).problems).toEqual([{ part: 'deployments', kind: 'more' }, { part: 'performance', kind: 'more' }])
    expect(r.ran.filter((c) => c.id === 'deployments')).toHaveLength(30)
    expect(r.ran.filter((c) => c.id === 'performance')).toHaveLength(5)
  })

  it('takes one to five groups', async () => {
    await expect(read({}, []).got).rejects.toThrow(/group/i)
    await expect(read({}, ['a', 'b', 'c', 'd', 'e', 'f']).got).rejects.toThrow(/group/i)
  })

  it('notes a failure it has no word for as a failure', async () => {
    expect((await read({ health: new Error('boom') }).got).problems).toEqual([{ part: 'health', kind: 'failed' }])
  })

  it('leaves the state unknown for a health word it does not know, and an app that is stopped stays stopped', async () => {
    const at = (type: string, name: string, state: string) => ({ id: `${rid(type, name)}/providers/Microsoft.ResourceHealth/availabilityStatuses/current`, state })
    // Health answers last here, so it would overwrite what the app itself said.
    const health = new Promise((go) => setTimeout(() => go(page([at('Microsoft.Sql/servers', 'shop-db', 'Unknown'), at('Microsoft.Web/sites', 'shop-jobs', 'Available')])), 20))
    const snap = await read({ health }).got
    expect(by(snap.services, 'shop-db').state).toBe('unknown')
    expect(by(snap.services, 'shop-jobs').state).toBe('stopped')
  })

  it('never puts a name the command list refuses into a command, and says that part is missing', async () => {
    const bad = 'x" & calc'
    const { r, got } = read({ sites: page([{ id: rid('Microsoft.Web/sites', bad), name: bad, state: 'Running' }]), insights: page([{ id: 'a', name: 'a', appId: bad }, { id: 'b', name: 'b' }]) })
    const snap = await got
    expect(snap.problems).toEqual([{ part: 'deployments', kind: 'failed' }, { part: 'performance', kind: 'failed' }])
    expect(r.ran.map((c) => c.id).filter((id) => id === 'deployments' || id === 'performance')).toEqual([])
    expect(snap.services).toHaveLength(4)
  })

  it('says nothing of failure when the last deploy went well', async () => {
    const api = by((await read({ deployments: page([{ at: '2026-12-29T09:00:00Z', status: 4 }]) }).got).services, 'shop-api')
    expect(api.deployedAt).toBe(Date.parse('2026-12-29T09:00:00Z'))
    expect(api.deployFailed).toBeUndefined()
  })

  it('skips rows it cannot use, and reads the others', async () => {
    const rows = [null, 'x', ['role', '', '', '', 5, 0, 1, null], ['role', 'idle', '', '', 0, 0, 0, null], ['new-thing', 'a', 'n', '', 3, 0, 1, null], ['error', 'a', 'Oops', '', 3, 0, 0, null]]
    expect((await read({ performance: { columns: COLUMNS, rows } }).got).apps).toEqual([{ name: 'a', requests: 0, failed: 0, p95Ms: 0, operations: [], calls: [], errors: [{ type: 'Oops', count: 3 }] }])
  })

  it('keeps two services of one name', async () => {
    const one = (g: string) => ({ id: rid('Microsoft.Storage/storageAccounts', 'same', g), name: 'same', type: 'Microsoft.Storage/storageAccounts', kind: null, location: 'eastus' })
    expect((await read({ resources: [one('a'), one('b')] }).got).services.map((s) => s.id)).toEqual([one('a').id.toLowerCase(), one('b').id.toLowerCase()])
  })
})

describe('choosing in Azure', () => {
  const NONE = { regions: [], region: '', problems: [] }

  it('lists enabled subscriptions, the default first, then the groups of the chosen one', async () => {
    const r = runner({ accounts: [{ id: SUB, name: 'B', isDefault: false, state: 'Enabled' }, { id: AI, name: 'C', isDefault: true, state: 'Enabled' }, { id: 'x', name: 'Old', isDefault: false, state: 'Disabled' }], groups: [{ name: 'z-rg', location: 'eastus' }, { name: 'a-rg', location: 'eastus' }] })
    expect(await azureCloud(r).choices()).toEqual({ ...NONE, accounts: [{ id: AI, name: 'C' }, { id: SUB, name: 'B' }], groups: [] })
    expect(await azureCloud(r).choices(SUB)).toEqual({ ...NONE, accounts: [{ id: AI, name: 'C' }, { id: SUB, name: 'B' }], groups: ['a-rg', 'z-rg'] })
  })

  it('an empty list is how the CLI says it is signed out; one with none enabled is an account without a subscription', async () => {
    await expect(azureCloud(runner({ accounts: [] })).choices()).rejects.toMatchObject({ name: 'CloudError', kind: 'signed-out' })
    expect(await azureCloud(runner({ accounts: [{ id: 'x', name: 'Old', isDefault: true, state: 'Disabled' }] })).choices()).toEqual({ ...NONE, accounts: [], groups: [] })
  })

  it('lists subscriptions by name when none is the default', async () => {
    const one = (id: string, name: string) => ({ id, name, isDefault: false, state: 'Enabled' })
    expect((await azureCloud(runner({ accounts: [one('2', 'B'), one('1', 'A'), one('3', 'C')] })).choices()).accounts.map((s) => s.name)).toEqual(['A', 'B', 'C'])
  })
})
