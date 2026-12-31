// The Cloud popup and the hook behind it: nothing is asked of the cloud before a click, a late answer never lands on
// another world, and every error says what to do.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { CloudPanel } from '../../../src/renderer/src/components/World/CloudPanel'
import { useWorldCloud } from '../../../src/renderer/src/components/World/useWorldCloud'
import type { CloudApp, CloudInfo, CloudService, CloudSnapshot } from '../../../src/shared/world/cloud'
import type { WorldDoc } from '../../../src/shared/world/types'
import { minimal } from './helpers'

const service = (name: string, over: Partial<CloudService> = {}): CloudService => ({ id: `/x/${name}`, name, kind: 'Web app', region: 'eastus', state: 'up', ...over })
const app = (name: string): CloudApp => ({ name, requests: 14400, failed: 0, p95Ms: 20, operations: [], calls: [], errors: [] })
const snap = (over: Partial<CloudSnapshot> = {}): CloudSnapshot => ({ at: Date.now(), services: [], apps: [], problems: [], ...over })
const info = (over: Partial<CloudInfo> = {}): CloudInfo => ({ on: true, commands: [{ command: 'az account list', why: 'Lists your subscriptions' }], place: null, snapshot: null, busy: false, ...over })
const ok = <T,>(data: T) => ({ success: true, data })
const fail = (error: string) => ({ success: false, error })
const later = <T,>() => { let done!: (v: T) => void; const p = new Promise<T>((r) => { done = r }); return { p, done } }

let api: Record<string, ReturnType<typeof vi.fn>>
const bridge = (over: Record<string, unknown> = {}): void => {
  api = {
    worldCloudInfo: vi.fn(async () => ok(info())),
    worldCloudOn: vi.fn(async (on: boolean) => ok(on)),
    worldCloudChoices: vi.fn(async (sub?: string) => ok({ subscriptions: [{ id: 's1', name: 'Shop test' }, { id: 's2', name: 'Shop live' }], groups: sub ? [`${sub}-a`, `${sub}-b`] : [] })),
    worldCloudRefresh: vi.fn(async () => ok(snap({ services: [service('shop-db')] }))),
    worldCloudCancel: vi.fn(async () => ok(true)),
    ...over,
  } as typeof api
  ;(window as unknown as { termpolis: unknown }).termpolis = api
}
const onOpen = vi.fn()
const shown = vi.fn()
function Host({ root, doc }: { root: string | null; doc: WorldDoc }): JSX.Element {
  const cloud = useWorldCloud(root)
  shown(cloud.snapshot)
  return <CloudPanel cloud={cloud} doc={doc} onOpen={onOpen} />
}
const doc = (): WorldDoc => ({ ...minimal(), runtimeNames: { b1: ['shop-api'] } })
const mount = async (root: string | null = '/repo') => { const r = render(<Host root={root} doc={doc()} />); await act(async () => {}); return r }
const at = (id: string): HTMLElement => screen.getByTestId(id)
const click = async (id: string): Promise<void> => { await act(async () => { fireEvent.click(at(id)) }) }
const lastShown = (): unknown => shown.mock.calls.at(-1)![0]

beforeEach(() => { vi.clearAllMocks(); bridge() })

describe('off', () => {
  beforeEach(() => bridge({ worldCloudInfo: vi.fn(async () => ok(info({ on: false }))) }))
  it('says what it does, lists every command, warns about a work computer, and asks the cloud nothing', async () => {
    await mount()
    expect(at('world-cloud-panel')).toHaveTextContent('only reads')
    expect(at('world-cloud-commands')).toHaveTextContent('az account list')
    expect(at('world-cloud-commands')).toHaveTextContent('Lists your subscriptions')
    expect(at('world-cloud-panel')).toHaveTextContent('work computer')
    expect(api.worldCloudChoices).not.toHaveBeenCalled()
    expect(api.worldCloudRefresh).not.toHaveBeenCalled()
  })
  it('Turn on runs no command by itself: the places to choose from are only listed when asked for', async () => {
    await mount()
    await click('world-cloud-on')
    expect(api.worldCloudOn).toHaveBeenCalledWith(true)
    expect(api.worldCloudChoices).not.toHaveBeenCalled()
    expect(api.worldCloudRefresh).not.toHaveBeenCalled()
    await click('world-cloud-choose')
    expect(at('world-cloud-subscription')).toBeInTheDocument()
  })
})

describe('choosing where', () => {
  it('a subscription brings its groups; the chosen ones are read', async () => {
    await mount()
    expect(api.worldCloudChoices).not.toHaveBeenCalled() // on, but nothing runs before a click
    await click('world-cloud-choose')
    await act(async () => { fireEvent.change(at('world-cloud-subscription'), { target: { value: 's2' } }) })
    expect(api.worldCloudChoices).toHaveBeenLastCalledWith('s2')
    expect(at('world-cloud-read')).toBeDisabled()
    fireEvent.click(screen.getByLabelText('s2-b'))
    await click('world-cloud-read')
    expect(api.worldCloudRefresh).toHaveBeenCalledWith({ root: '/repo', subscription: 's2', groups: ['s2-b'] })
    expect(at('world-cloud-panel')).toHaveTextContent('shop-db')
    expect(at('world-cloud-panel')).toHaveTextContent('s2-b')
    expect(screen.queryByTestId('world-cloud-subscription')).toBeNull()
  })
  it('stops at five groups', async () => {
    bridge({ worldCloudChoices: vi.fn(async () => ok({ subscriptions: [{ id: 's1', name: 'S' }], groups: ['a', 'b', 'c', 'd', 'e', 'f'] })) })
    await mount()
    await click('world-cloud-choose')
    await act(async () => { fireEvent.change(at('world-cloud-subscription'), { target: { value: 's1' } }) })
    for (const g of ['a', 'b', 'c', 'd', 'e']) fireEvent.click(screen.getByLabelText(g))
    expect(screen.getByLabelText('f')).toBeDisabled()
    fireEvent.click(screen.getByLabelText('a'))
    expect(screen.getByLabelText('f')).toBeEnabled()
  })
  it('the answer for a subscription no longer chosen is dropped', async () => {
    const slow = later<unknown>()
    await mount()
    await click('world-cloud-choose')
    api.worldCloudChoices.mockImplementationOnce(() => slow.p)
    await act(async () => { fireEvent.change(at('world-cloud-subscription'), { target: { value: 's1' } }) })
    await act(async () => { fireEvent.change(at('world-cloud-subscription'), { target: { value: 's2' } }) })
    await act(async () => { slow.done(ok({ subscriptions: [], groups: ['late'] })) })
    expect(screen.queryByLabelText('late')).toBeNull()
    expect(screen.getByLabelText('s2-a')).toBeInTheDocument()
  })
  it('says so when there is nothing to choose, and shows an error as it came', async () => {
    bridge({ worldCloudChoices: vi.fn(async () => ok({ subscriptions: [], groups: [] })) })
    await mount()
    await click('world-cloud-choose')
    expect(at('world-cloud-panel')).toHaveTextContent('no subscription')
    api.worldCloudChoices.mockResolvedValueOnce(fail('The Azure CLI is signed out.'))
    await click('world-cloud-choose')
    expect(screen.getByRole('alert')).toHaveTextContent('The Azure CLI is signed out.')
  })

  it('says it is asking until the first answer comes, and going back to none chosen lists no groups', async () => {
    const slow = later<unknown>()
    await mount()
    api.worldCloudChoices.mockImplementationOnce(() => slow.p)
    await click('world-cloud-choose')
    expect(at('world-cloud-panel')).toHaveTextContent('Asking Azure')
    expect(screen.queryByTestId('world-cloud-subscription')).toBeNull()
    await act(async () => { slow.done(ok({ subscriptions: [{ id: 's1', name: 'S' }], groups: [] })) })
    api.worldCloudChoices.mockResolvedValueOnce(ok({ subscriptions: [{ id: 's1', name: 'S' }], groups: [] }))
    await act(async () => { fireEvent.change(at('world-cloud-subscription'), { target: { value: 's1' } }) })
    expect(at('world-cloud-panel')).toHaveTextContent('This subscription has none you can read.')
    await act(async () => { fireEvent.change(at('world-cloud-subscription'), { target: { value: '' } }) })
    expect(api.worldCloudChoices).toHaveBeenLastCalledWith(undefined)
    expect(screen.queryByTestId('world-cloud-read')).toBeNull()
  })
  it('Cancel goes back to what was read, and an answer still on its way is dropped', async () => {
    bridge({ worldCloudInfo: vi.fn(async () => ok(info({ place: { subscription: 's1', groups: ['a', 'b'] }, snapshot: snap({ services: [service('old')] }) }))) })
    await mount()
    expect(at('world-cloud-panel')).toHaveTextContent('Resource groups: a, b')
    const slow = later<unknown>()
    api.worldCloudChoices.mockImplementationOnce(() => slow.p)
    await click('world-cloud-choose')
    expect(at('world-cloud-panel')).not.toHaveTextContent('old')
    await act(async () => { fireEvent.click(screen.getByText('Cancel')) })
    expect(at('world-cloud-panel')).toHaveTextContent('old')
    await act(async () => { slow.done(ok({ subscriptions: [{ id: 's1', name: 'S' }], groups: [] })) })
    expect(screen.queryByTestId('world-cloud-subscription')).toBeNull()
  })
})

describe('refreshing', () => {
  const placed = { place: { subscription: 's1', groups: ['shop'] } }
  beforeEach(() => bridge({ worldCloudInfo: vi.fn(async () => ok(info({ ...placed, snapshot: snap({ services: [service('old')] }) }))) }))

  it('shows what was read before, and Refresh asks the same place again', async () => {
    await mount()
    expect(at('world-cloud-panel')).toHaveTextContent('old')
    await click('world-cloud-refresh')
    expect(api.worldCloudRefresh).toHaveBeenCalledWith({ root: '/repo' })
    expect(at('world-cloud-panel')).toHaveTextContent('shop-db')
  })
  it('says which Azure name a part was matched by', async () => {
    api.worldCloudRefresh.mockResolvedValueOnce(ok(snap({ apps: [app('shop-api')] })))
    await mount()
    await click('world-cloud-refresh')
    expect(at('world-cloud-go')).toHaveTextContent('In Azure: shop-api')
  })
  it('can be stopped, and keeps what was read before when it fails', async () => {
    const run = later<unknown>()
    api.worldCloudRefresh.mockImplementationOnce(() => run.p)
    await mount()
    await click('world-cloud-refresh')
    expect(screen.queryByTestId('world-cloud-refresh')).toBeNull()
    await click('world-cloud-stop')
    expect(api.worldCloudCancel).toHaveBeenCalledWith('/repo')
    await act(async () => { run.done(fail('Stopped.')) })
    expect(at('world-cloud-panel')).toHaveTextContent('Stopped.')
    expect(at('world-cloud-panel')).toHaveTextContent('old')
    expect(at('world-cloud-refresh')).toBeInTheDocument()
  })
  it('a call that breaks is an error, not a refresh that never ends', async () => {
    api.worldCloudRefresh.mockRejectedValueOnce(new Error('gone'))
    await mount()
    await click('world-cloud-refresh')
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(at('world-cloud-refresh')).toBeInTheDocument()
  })
  it('an answer for the world that was open before never lands on this one', async () => {
    const run = later<unknown>()
    api.worldCloudRefresh.mockImplementationOnce(() => run.p)
    const r = await mount()
    await click('world-cloud-refresh')
    api.worldCloudInfo.mockResolvedValue(ok(info()))
    r.rerender(<Host root="/other" doc={doc()} />)
    await act(async () => {})
    expect(lastShown()).toBeNull()
    await act(async () => { run.done(ok(snap({ services: [service('late')] }))) })
    expect(lastShown()).toBeNull()
    expect(at('world-cloud-choose')).toBeInTheDocument()
  })
  it('a refresh still running when the pane is opened again is waited for', async () => {
    vi.useFakeTimers()
    try {
      api.worldCloudInfo.mockResolvedValueOnce(ok(info({ ...placed, busy: true })))
      render(<Host root="/repo" doc={doc()} />)
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })
      expect(at('world-cloud-stop')).toBeInTheDocument()
      await act(async () => { await vi.advanceTimersByTimeAsync(2500) })
      expect(at('world-cloud-refresh')).toBeInTheDocument()
      expect(at('world-cloud-panel')).toHaveTextContent('old')
      const n = api.worldCloudInfo.mock.calls.length
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
      expect(api.worldCloudInfo.mock.calls.length).toBe(n)
    } finally { vi.useRealTimers() }
  })
  it('Turn off takes what was read off the map, and a late answer does not bring it back', async () => {
    const run = later<unknown>()
    api.worldCloudRefresh.mockImplementationOnce(() => run.p)
    await mount()
    await click('world-cloud-refresh')
    await click('world-cloud-off')
    expect(api.worldCloudOn).toHaveBeenCalledWith(false)
    await act(async () => { run.done(ok(snap({ services: [service('late')] }))) })
    expect(lastShown()).toBeNull()
    expect(at('world-cloud-on')).toBeInTheDocument()
  })
})

describe('what was read', () => {
  const show = (s: CloudSnapshot) => { bridge({ worldCloudInfo: vi.fn(async () => ok(info({ place: { subscription: 's1', groups: ['shop'] }, snapshot: s }))) }); return mount() }
  it('lists worst first, in words as well as colour, and a line opens its card', async () => {
    await show(snap({ services: [service('shop-api'), service('shop-db', { state: 'down' })], apps: [app('unknown-app')] }))
    const rows = screen.getAllByTestId('world-cloud-go')
    expect(rows.map((r) => r.textContent)).toEqual([expect.stringContaining('shop-dbDown'), expect.stringContaining('Desktop appUp')])
    fireEvent.click(rows[0]!)
    expect(onOpen).toHaveBeenCalledWith('cloud:/x/shop-db')
    // Not on the map: there is no card to open, so it is not a button; how to match it is said once.
    expect(at('world-cloud-panel')).toHaveTextContent('unknown-app')
    expect(at('world-cloud-unmatched')).toHaveTextContent('Service names')
  })
  it('says what could not be read and why, and when nothing was found', async () => {
    await show(snap({ problems: [{ part: 'health', kind: 'no-access' }, { part: 'resources', kind: 'more' }, { part: 'new-thing', kind: 'new-kind' }] }))
    const t = at('world-cloud-panel')
    expect(t).toHaveTextContent('Whether the services are up: your account may not read it.')
    expect(t).toHaveTextContent('The list of services: there is more than is shown.')
    expect(t).toHaveTextContent('Part of the answer: it could not be read.')
    expect(t).toHaveTextContent('Nothing was found there.')
  })
})

it('a world with no folder asks nothing', async () => {
  await mount(null)
  expect(api.worldCloudInfo).not.toHaveBeenCalled()
  await waitFor(() => expect(lastShown()).toBeNull())
})
