// The Cloud popup and the hook behind it: nothing is asked of the cloud before a click, a late answer never lands on
// another world, and every error says what to do.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { CloudPanel } from '../../../src/renderer/src/components/World/CloudPanel'
import { useWorldCloud } from '../../../src/renderer/src/components/World/useWorldCloud'
import type { CloudApp, CloudChoices, CloudInfo, CloudService, CloudSnapshot } from '../../../src/shared/world/cloud'
import type { WorldDoc } from '../../../src/shared/world/types'
import { minimal } from './helpers'

const service = (name: string, over: Partial<CloudService> = {}): CloudService => ({ id: `/x/${name}`, name, kind: 'Web app', region: 'eastus', state: 'up', ...over })
const app = (name: string): CloudApp => ({ name, requests: 14400, failed: 0, p95Ms: 20, operations: [], calls: [], errors: [] })
const snap = (over: Partial<CloudSnapshot> = {}): CloudSnapshot => ({ cloud: 'azure', at: Date.now(), services: [], apps: [], problems: [], ...over })
const clouds = (azure: boolean, aws = false): Pick<CloudInfo, 'clouds'> => ({ clouds: [
  { id: 'azure', on: azure, commands: [{ command: 'az account list', why: 'Lists your subscriptions' }] },
  { id: 'aws', on: aws, commands: [{ command: 'aws configure list-profiles', why: 'Lists the profiles' }] },
] })
const choices = (over: Partial<CloudChoices> = {}): CloudChoices => ({ accounts: [{ id: 's1', name: 'S' }], regions: [], region: '', groups: [], problems: [], ...over })
const info = (over: Partial<CloudInfo> = {}): CloudInfo => ({ ...clouds(true), place: null, snapshot: null, busy: null, ...over })
const ok = <T,>(data: T) => ({ success: true, data })
const fail = (error: string) => ({ success: false, error })
const later = <T,>() => { let done!: (v: T) => void; const p = new Promise<T>((r) => { done = r }); return { p, done } }

let api: Record<string, ReturnType<typeof vi.fn>>
const bridge = (over: Record<string, unknown> = {}): void => {
  api = {
    worldCloudInfo: vi.fn(async () => ok(info())),
    worldCloudOn: vi.fn(async (_cloud: string, on: boolean) => ok(on)),
    worldCloudChoices: vi.fn(async ({ account }: { account?: string }) => ok(choices({ accounts: [{ id: 's1', name: 'Shop test' }, { id: 's2', name: 'Shop live' }], groups: account ? [`${account}-a`, `${account}-b`] : [] }))),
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
  beforeEach(() => bridge({ worldCloudInfo: vi.fn(async () => ok(info(clouds(false)))) }))
  it('says what it does, lists every command, warns about a work computer, and asks the cloud nothing', async () => {
    await mount()
    expect(at('world-cloud-panel')).toHaveTextContent('only reads')
    expect(at('world-cloud-commands')).toHaveTextContent('az account list')
    expect(at('world-cloud-commands')).toHaveTextContent('Lists your subscriptions')
    // One press away, so the first thing read is what it does and the button is in sight, not a page of commands.
    expect(at('world-cloud-commands')).not.toBeVisible()
    await act(async () => { fireEvent.click(screen.getByText(/^See the .*commands? it runs/)) })
    expect(at('world-cloud-commands')).toBeVisible()
    expect(at('world-cloud-panel')).toHaveTextContent('work computer')
    expect(at('world-cloud-panel')).toHaveTextContent('When you ask the map a question, what fits it goes to your agent')
    expect(api.worldCloudChoices).not.toHaveBeenCalled()
    expect(api.worldCloudRefresh).not.toHaveBeenCalled()
  })
  it('Turn on runs no command by itself: the places to choose from are only listed when asked for', async () => {
    await mount()
    await click('world-cloud-on')
    expect(api.worldCloudOn).toHaveBeenCalledWith('azure', true)
    expect(api.worldCloudChoices).not.toHaveBeenCalled()
    expect(api.worldCloudRefresh).not.toHaveBeenCalled()
    await click('world-cloud-choose')
    expect(at('world-cloud-account')).toBeInTheDocument()
  })
})

describe('what could not be read', () => {
  it.each([
    ['timeout', 'Alarms: AWS took too long to answer.'], ['too-much', 'Alarms: there is too much of it to read at once.'],
    ['not-found', 'Alarms: AWS could not find it.'], ['busy', 'Alarms: AWS is answering too many requests right now.'],
  ])('%s is said in plain words', async (kind, words) => {
    bridge({ worldCloudInfo: vi.fn(async () => ok(info({ ...clouds(false, true), snapshot: snap({ cloud: 'aws', problems: [{ part: 'alarms', kind }] }) }))) })
    await mount()
    await click('world-cloud-tab-aws')
    expect(at('world-cloud-panel')).toHaveTextContent(words)
  })
})

describe('choosing where', () => {
  it('a subscription brings its groups; the chosen ones are read', async () => {
    await mount()
    expect(api.worldCloudChoices).not.toHaveBeenCalled() // on, but nothing runs before a click
    await click('world-cloud-choose')
    await act(async () => { fireEvent.change(at('world-cloud-account'), { target: { value: 's2' } }) })
    expect(api.worldCloudChoices).toHaveBeenLastCalledWith({ cloud: 'azure', account: 's2' })
    expect(at('world-cloud-read')).toBeDisabled()
    fireEvent.click(screen.getByLabelText('s2-b'))
    await click('world-cloud-read')
    expect(api.worldCloudRefresh).toHaveBeenCalledWith({ root: '/repo', cloud: 'azure', account: 's2', groups: ['s2-b'] })
    expect(at('world-cloud-panel')).toHaveTextContent('shop-db')
    expect(at('world-cloud-panel')).toHaveTextContent('s2-b')
    expect(screen.queryByTestId('world-cloud-account')).toBeNull()
  })
  it('stops at five groups', async () => {
    bridge({ worldCloudChoices: vi.fn(async () => ok(choices({ groups: ['a', 'b', 'c', 'd', 'e', 'f'] }))) })
    await mount()
    await click('world-cloud-choose')
    await act(async () => { fireEvent.change(at('world-cloud-account'), { target: { value: 's1' } }) })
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
    await act(async () => { fireEvent.change(at('world-cloud-account'), { target: { value: 's1' } }) })
    await act(async () => { fireEvent.change(at('world-cloud-account'), { target: { value: 's2' } }) })
    await act(async () => { slow.done(ok(choices({ accounts: [], groups: ['late'] }))) })
    expect(screen.queryByLabelText('late')).toBeNull()
    expect(screen.getByLabelText('s2-a')).toBeInTheDocument()
  })
  it('says so when there is nothing to choose, and shows an error as it came', async () => {
    bridge({ worldCloudChoices: vi.fn(async () => ok(choices({ accounts: [] }))) })
    await mount()
    await click('world-cloud-choose')
    expect(at('world-cloud-panel')).toHaveTextContent('no subscription')
    api.worldCloudChoices.mockResolvedValueOnce(fail('The Azure CLI is signed out.'))
    await click('world-cloud-choose')
    expect(screen.getByRole('alert')).toHaveTextContent('The Azure CLI is signed out.')
    expect(at('world-cloud-panel')).not.toHaveTextContent('no subscription')
  })
  it('a list that failed or was empty is asked for again with Try again, where it stopped', async () => {
    bridge({ worldCloudChoices: vi.fn(async () => fail('The Azure CLI is signed out.')) })
    await mount()
    expect(at('world-cloud-choose')).toHaveTextContent('Choose where to look')
    await click('world-cloud-choose')
    expect(at('world-cloud-choose')).toHaveTextContent('Try again')
    api.worldCloudChoices.mockResolvedValueOnce(ok(choices({ accounts: [] })))
    await click('world-cloud-choose')
    expect(at('world-cloud-choose')).toHaveTextContent('Try again')
    const slow = later<unknown>()
    api.worldCloudChoices.mockImplementationOnce(() => slow.p)
    await click('world-cloud-choose')
    expect(at('world-cloud-panel')).toHaveTextContent('Asking Azure')
    expect(at('world-cloud-panel')).not.toHaveTextContent('no subscription')
    await act(async () => { slow.done(ok(choices({ groups: [] }))) })
    expect(at('world-cloud-choose')).toHaveTextContent('Choose where to look')
    await act(async () => { fireEvent.change(at('world-cloud-account'), { target: { value: 's1' } }) })
    expect(at('world-cloud-choose')).toHaveTextContent('Try again')
    api.worldCloudChoices.mockResolvedValueOnce(ok(choices({ groups: ['a'] })))
    await click('world-cloud-choose')
    expect(api.worldCloudChoices).toHaveBeenLastCalledWith({ cloud: 'azure', account: 's1', region: undefined })
    expect(screen.getByLabelText('a')).toBeInTheDocument()
    expect(at('world-cloud-choose')).toHaveTextContent('Choose where to look')
  })

  it('a read that fails leaves what was ticked, to try again', async () => {
    const run = later<unknown>()
    bridge({ worldCloudRefresh: vi.fn(() => run.p) })
    await mount()
    await click('world-cloud-choose')
    await act(async () => { fireEvent.change(at('world-cloud-account'), { target: { value: 's1' } }) })
    fireEvent.click(screen.getByLabelText('s1-a'))
    await click('world-cloud-read')
    expect(screen.getByLabelText('s1-a')).toBeDisabled()
    await act(async () => { run.done(fail('Not now.')) })
    expect(screen.getByRole('alert')).toHaveTextContent('Not now.')
    expect(screen.getByLabelText('s1-a')).toBeChecked()
    expect(at('world-cloud-read')).toBeEnabled()
  })
  it('says it is asking until the first answer comes, and going back to none chosen lists no groups', async () => {
    const slow = later<unknown>()
    await mount()
    api.worldCloudChoices.mockImplementationOnce(() => slow.p)
    await click('world-cloud-choose')
    expect(at('world-cloud-panel')).toHaveTextContent('Asking Azure')
    expect(screen.queryByTestId('world-cloud-account')).toBeNull()
    await act(async () => { slow.done(ok(choices())) })
    api.worldCloudChoices.mockResolvedValueOnce(ok(choices()))
    await act(async () => { fireEvent.change(at('world-cloud-account'), { target: { value: 's1' } }) })
    expect(at('world-cloud-panel')).toHaveTextContent('This subscription has none you can read.')
    await act(async () => { fireEvent.change(at('world-cloud-account'), { target: { value: '' } }) })
    expect(api.worldCloudChoices).toHaveBeenLastCalledWith({ cloud: 'azure' })
    expect(screen.queryByTestId('world-cloud-read')).toBeNull()
  })
  it('Cancel goes back to what was read, and an answer still on its way is dropped', async () => {
    bridge({ worldCloudInfo: vi.fn(async () => ok(info({ place: { cloud: 'azure', account: 's1', groups: ['a', 'b'] }, snapshot: snap({ services: [service('old')] }) }))) })
    await mount()
    expect(at('world-cloud-panel')).toHaveTextContent('Resource groups: a, b')
    const slow = later<unknown>()
    api.worldCloudChoices.mockImplementationOnce(() => slow.p)
    await click('world-cloud-choose')
    expect(at('world-cloud-panel')).not.toHaveTextContent('old')
    await act(async () => { fireEvent.click(screen.getByText('Cancel')) })
    expect(at('world-cloud-panel')).toHaveTextContent('old')
    await act(async () => { slow.done(ok(choices())) })
    expect(screen.queryByTestId('world-cloud-account')).toBeNull()
  })
})

describe('refreshing', () => {
  const placed = { place: { cloud: 'azure', account: 's1', groups: ['shop'] } }
  beforeEach(() => bridge({ worldCloudInfo: vi.fn(async () => ok(info({ ...placed, snapshot: snap({ services: [service('old')] }) }))) }))

  it('shows what was read before, and Refresh asks the same place again', async () => {
    await mount()
    expect(at('world-cloud-panel')).toHaveTextContent('old')
    await click('world-cloud-refresh')
    expect(api.worldCloudRefresh).toHaveBeenCalledWith({ root: '/repo' })
    expect(at('world-cloud-panel')).toHaveTextContent('shop-db')
  })
  it('calls a part by its name in Azure, and says which part of the code that is', async () => {
    api.worldCloudRefresh.mockResolvedValueOnce(ok(snap({ apps: [app('shop-api')] })))
    await mount()
    await click('world-cloud-refresh')
    expect(at('world-cloud-go')).toHaveTextContent(/^shop-api.*In the code: Desktop app/)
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
      api.worldCloudInfo.mockResolvedValueOnce(ok(info({ ...placed, busy: 'azure' })))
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
    expect(api.worldCloudOn).toHaveBeenCalledWith('azure', false)
    await act(async () => { run.done(ok(snap({ services: [service('late')] }))) })
    expect(lastShown()).toBeNull()
    expect(at('world-cloud-on')).toBeInTheDocument()
  })
})

describe('what was read', () => {
  const show = (s: CloudSnapshot) => { bridge({ worldCloudInfo: vi.fn(async () => ok(info({ place: { cloud: 'azure', account: 's1', groups: ['shop'] }, snapshot: s }))) }); return mount() }
  it('lists worst first, in words as well as colour, and a line opens its card', async () => {
    await show(snap({ services: [service('shop-api'), service('shop-db', { state: 'down' })], apps: [app('unknown-app')] }))
    const rows = screen.getAllByTestId('world-cloud-go')
    expect(rows.map((r) => r.textContent)).toEqual([expect.stringContaining('shop-dbDown'), 'shop-apiUpIn the code: Desktop appWeb app, eastus'])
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

describe('two clouds', () => {
  const AWS = { cloud: 'aws' as const, account: 'shop-ro', region: 'us-east-1', groups: ['stack/shop', 'group/web'] }
  const tab = (): string[] => ['azure', 'aws'].filter((c) => at(`world-cloud-tab-${c}`).getAttribute('aria-pressed') === 'true')
  const profiles = vi.fn(async ({ account, region }: { account?: string; region?: string }) => ok(choices({
    accounts: [{ id: 'shop-ro', name: 'shop-ro' }, { id: 'other', name: 'other' }],
    ...(account ? { regions: ['us-east-1', 'eu-west-1'], region: region ?? 'us-east-1', groups: [`stack/shop-${region ?? 'us-east-1'}`, 'group/web'] } : {}),
  })))
  const pick = async (id: string, value: string): Promise<void> => { await act(async () => { fireEvent.change(at(id), { target: { value } }) }) }

  it('AWS has its own words, its own commands and its own Turn on, and says that AWS charges for it', async () => {
    bridge({ worldCloudInfo: vi.fn(async () => ok(info(clouds(false)))) })
    await mount()
    expect(tab()).toEqual(['azure'])
    await click('world-cloud-tab-aws')
    expect(tab()).toEqual(['aws'])
    const t = at('world-cloud-panel')
    expect(t).toHaveTextContent('Shows the AWS services around this app')
    expect(t).toHaveTextContent('charges')
    expect(t).toHaveTextContent('the AWS CLI opens your saved AWS sign-in')
    expect(at('world-cloud-commands')).toHaveTextContent('aws configure list-profiles')
    expect(at('world-cloud-commands')).not.toHaveTextContent('az account list')
    await click('world-cloud-on')
    expect(api.worldCloudOn).toHaveBeenCalledWith('aws', true)
    expect(tab()).toEqual(['aws'])
    expect(at('world-cloud-choose')).toBeInTheDocument()
    await click('world-cloud-tab-azure')
    expect(at('world-cloud-on')).toBeInTheDocument()
  })

  it('a profile brings its region and what is in it, another region brings its own, and the chosen are read', async () => {
    bridge({ worldCloudInfo: vi.fn(async () => ok(info(clouds(false, true)))), worldCloudChoices: profiles, worldCloudRefresh: vi.fn(async () => ok(snap({ cloud: 'aws', services: [service('shop-api')], apps: [app('shop-api')] }))) })
    await mount()
    expect(tab()).toEqual(['aws']) // the one that is on
    await click('world-cloud-choose')
    expect(api.worldCloudChoices).toHaveBeenLastCalledWith({ cloud: 'aws' })
    expect(screen.getByLabelText('Profile')).toBe(at('world-cloud-account'))
    expect(screen.queryByTestId('world-cloud-region')).toBeNull()
    await pick('world-cloud-account', 'shop-ro')
    expect(at('world-cloud-region')).toHaveValue('us-east-1')
    fireEvent.click(screen.getByLabelText('shop-us-east-1 (stack)'))
    await pick('world-cloud-region', '')
    expect(api.worldCloudChoices).toHaveBeenLastCalledWith({ cloud: 'aws', account: 'shop-ro' })
    expect(at('world-cloud-region')).toHaveValue('us-east-1') // no choice is the profile's own
    await pick('world-cloud-region', 'eu-west-1')
    expect(api.worldCloudChoices).toHaveBeenLastCalledWith({ cloud: 'aws', account: 'shop-ro', region: 'eu-west-1' })
    expect(at('world-cloud-read')).toBeDisabled() // what was ticked in the other region is not carried over
    fireEvent.click(screen.getByLabelText('shop-eu-west-1 (stack)'))
    fireEvent.click(screen.getByLabelText('web (resource group)'))
    await click('world-cloud-read')
    expect(api.worldCloudRefresh).toHaveBeenCalledWith({ root: '/repo', cloud: 'aws', account: 'shop-ro', region: 'eu-west-1', groups: ['stack/shop-eu-west-1', 'group/web'] })
    expect(at('world-cloud-panel')).toHaveTextContent('Profile shop-ro, eu-west-1: shop-eu-west-1 (stack), web (resource group)')
    expect(at('world-cloud-go')).toHaveTextContent(/^shop-api.*In the code: Desktop app/)
  })

  it('a profile with no region of its own asks for one first', async () => {
    bridge({ worldCloudInfo: vi.fn(async () => ok(info(clouds(false, true)))), worldCloudChoices: vi.fn(async () => ok(choices({ regions: ['us-east-1'] }))) })
    await mount()
    await click('world-cloud-choose')
    await pick('world-cloud-account', 's1')
    expect(at('world-cloud-region')).toHaveValue('')
    expect(at('world-cloud-panel')).not.toHaveTextContent('none you can read')
    expect(at('world-cloud-read')).toBeDisabled()
  })

  it('says what was missing from the list, what a profile lacks, and that there is no profile', async () => {
    bridge({ worldCloudInfo: vi.fn(async () => ok(info(clouds(false, true)))), worldCloudChoices: vi.fn(async () => ok(choices({ regions: ['us-east-1'], region: 'us-east-1', problems: [{ part: 'groups', kind: 'no-access' }] }))) })
    await mount()
    await click('world-cloud-choose')
    await pick('world-cloud-account', 's1')
    expect(at('world-cloud-panel')).toHaveTextContent('The list of resource groups: your account may not read it.')
    expect(at('world-cloud-panel')).toHaveTextContent('This region has none you can read.')
    api.worldCloudChoices.mockResolvedValueOnce(ok(choices({ accounts: [] })))
    await click('world-cloud-choose')
    expect(at('world-cloud-panel')).toHaveTextContent('The AWS CLI has no profile on this computer. Set one up in a terminal with "aws configure sso" or "aws configure", then try again.')
  })

  it('a list that could not be read is not called empty', async () => {
    await mount()
    await click('world-cloud-choose')
    api.worldCloudChoices.mockResolvedValueOnce(fail('Not now.'))
    await pick('world-cloud-account', 's1')
    expect(screen.getByRole('alert')).toHaveTextContent('Not now.')
    expect(at('world-cloud-panel')).not.toHaveTextContent('none you can read')
  })

  it('what was read is shown under its own cloud; the other one says the map would change', async () => {
    bridge({ worldCloudInfo: vi.fn(async () => ok(info({ ...clouds(true, true), place: AWS, snapshot: snap({ cloud: 'aws', services: [service('old')], problems: [{ part: 'calls', kind: 'busy' }] }) }))) })
    await mount()
    expect(tab()).toEqual(['aws'])
    expect(at('world-cloud-panel')).toHaveTextContent('Calls between the services: AWS is answering too many requests right now.')
    expect(at('world-cloud-panel')).toHaveTextContent('old')
    await click('world-cloud-tab-azure')
    expect(at('world-cloud-panel')).not.toHaveTextContent('old')
    expect(screen.queryByTestId('world-cloud-refresh')).toBeNull()
    expect(at('world-cloud-panel')).toHaveTextContent('The map shows AWS now. Reading Azure takes its place.')
    await click('world-cloud-choose')
    await click('world-cloud-tab-aws')
    expect(screen.queryByTestId('world-cloud-account')).toBeNull() // choosing in Azure ended
    expect(at('world-cloud-panel')).toHaveTextContent('old')
  })

  it('stays with the cloud being read until it is done', async () => {
    const run = later<unknown>()
    bridge({ worldCloudInfo: vi.fn(async () => ok(info({ ...clouds(true, true), place: AWS }))), worldCloudRefresh: vi.fn(() => run.p) })
    await mount()
    await click('world-cloud-refresh')
    expect(at('world-cloud-panel')).toHaveTextContent('Reading AWS…')
    expect(at('world-cloud-tab-azure')).toBeDisabled()
    await act(async () => { run.done(ok(snap({ cloud: 'aws' }))) })
    expect(at('world-cloud-tab-azure')).toBeEnabled()
  })

  it('turning off the one shown keeps it in view, though the other is on', async () => {
    bridge({ worldCloudInfo: vi.fn(async () => ok(info(clouds(true, true)))) })
    await mount()
    await click('world-cloud-off')
    expect(tab()).toEqual(['azure'])
    expect(at('world-cloud-on')).toBeInTheDocument()
  })
})

it('a world with no folder asks nothing', async () => {
  await mount(null)
  expect(api.worldCloudInfo).not.toHaveBeenCalled()
  await waitFor(() => expect(lastShown()).toBeNull())
})
