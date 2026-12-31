// The cloud layer's IPC: off until the person turns it on, answers in plain words, one refresh a world, and a snapshot that
// lives only in memory.
import { describe, it, expect, vi } from 'vitest'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CLOUD_WORDS, registerWorldCloudIpc } from '../../src/main/world/cloud/cloudIpc'
import type { AwsCommand } from '../../src/main/world/cloud/awsCommands'
import { awsCloud } from '../../src/main/world/cloud/awsRead'
import type { AzCommand } from '../../src/main/world/cloud/azCommands'
import { azureCloud } from '../../src/main/world/cloud/azRead'
import { CloudError } from '../../src/main/world/cloud/cloudRun'
import { createWorldSettings } from '../../src/main/world/worldSettings'

const SUB = '00000000-1111-2222-3333-444444444444'
const PLACE = { cloud: 'azure', account: SUB, groups: ['shop-rg'] }
const AWS_PLACE = { cloud: 'aws', account: 'work', region: 'eu-west-1', groups: ['stack/shop'] }
const AZURE_WORDS = CLOUD_WORDS.azure, AWS_WORDS = CLOUD_WORDS.aws
type Run = (c: AzCommand, signal?: AbortSignal) => Promise<unknown>
const empty: Run = async (c) => (c.id === 'resources' || c.id === 'accounts' || c.id === 'groups' ? [] : { more: false, items: [] })
const emptyAws = async (c: AwsCommand, _signal?: AbortSignal): Promise<unknown> => (c.id === 'profiles' ? 'home\nwork\n' : c.id === 'region' ? 'eu-west-1\n' : ['stacks', 'stack', 'calls'].includes(c.id) ? [] : { more: false, items: [] })

async function setup(run: Run = empty, on = true, runAws: (c: AwsCommand, signal?: AbortSignal) => Promise<unknown> = emptyAws) {
  const file = join(await mkdtemp(join(tmpdir(), 'cloud-')), 'world-settings.json')
  const settings = createWorldSettings(file)
  const ran = vi.fn(run), ranAws = vi.fn(runAws)
  const handlers = new Map<string, (e: unknown, a?: unknown) => unknown>()
  const { snapshotOf, forget } = registerWorldCloudIpc({ handle: (c, l) => { handlers.set(c, l) } }, { clouds: { azure: azureCloud({ run: ran }), aws: awsCloud({ run: ranAws }) }, settings, keyOf: (r) => r.toLowerCase(), now: () => 7 })
  const call = (c: string, a?: unknown) => handlers.get(`world:cloud-${c}`)!(null, a) as Promise<{ success: boolean; data?: never; error?: string }>
  if (on) await call('on', { cloud: 'azure', on: true })
  return { call, ran, ranAws, settings, file, snapshotOf, forget }
}

describe('the cloud layer over IPC', () => {
  it('is off at first, shows every command, and runs none until it is turned on', async () => {
    const { call, ran, ranAws } = await setup(empty, false)
    const info = (await call('info', { root: 'C:/Shop' })).data as unknown as { clouds: { id: string; on: boolean; commands: { command: string }[] }[]; place: unknown; snapshot: unknown }
    expect(info).toMatchObject({ clouds: [{ id: 'azure', on: false }, { id: 'aws', on: false }], place: null, snapshot: null })
    expect(info.clouds.map((c) => c.commands.length)).toEqual([8, 12])
    expect(info.clouds.map((c) => [...new Set(c.commands.map((x) => x.command.split(' ')[0]))])).toEqual([['az'], ['aws']])
    expect(await call('choices', { cloud: 'azure' })).toEqual({ success: false, error: AZURE_WORDS.off })
    expect(await call('choices', { cloud: 'aws' })).toEqual({ success: false, error: AWS_WORDS.off })
    expect(await call('refresh', { root: 'C:/Shop', ...PLACE })).toEqual({ success: false, error: AZURE_WORDS.off })
    expect(await call('refresh', { root: 'C:/Shop', ...AWS_PLACE })).toEqual({ success: false, error: AWS_WORDS.off })
    expect(ran).not.toHaveBeenCalled()
    expect(ranAws).not.toHaveBeenCalled()
  })

  it.each([[{}], [{ cloud: 'azure', on: 'true' }], [{ cloud: 'azure', on: 1 }], [{ on: true }], [{ cloud: 'gcp', on: true }], [{ cloud: ['azure'], on: true }], [null]])('is not turned on by %j', async (arg) => {
    const { call, settings } = await setup(empty, false)
    expect((await call('on', arg)).success).toBe(false)
    expect(settings.get().worldClouds).toEqual([])
  })

  it('remembers the choice of groups for each world, and the snapshot until the app closes', async () => {
    const { call, settings, file } = await setup()
    expect((await call('refresh', { root: 'C:/Shop', ...PLACE })).data).toEqual({ cloud: 'azure', at: 7, services: [], apps: [], problems: [] })
    expect((await call('info', { root: 'c:/shop' })).data).toMatchObject({ clouds: [{ on: true }, { on: false }], place: PLACE, snapshot: { at: 7 } })
    expect((await call('info', { root: 'C:/Other' })).data).toMatchObject({ place: null, snapshot: null })
    await settings.flush()
    const saved = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
    expect(saved).toMatchObject({ worldClouds: ['azure'], cloudPlaces: { 'c:/shop': PLACE } })
    expect(JSON.stringify(saved)).not.toContain('services')
  })

  it('refreshes a world it knows without being told where again', async () => {
    const { call, ran } = await setup()
    expect((await call('refresh', { root: 'C:/Shop' })).error).toBe('Choose where to look first.')
    await call('refresh', { root: 'C:/Shop', ...PLACE })
    ran.mockClear()
    expect((await call('refresh', { root: 'C:/Shop' })).success).toBe(true)
    expect(ran).toHaveBeenCalled()
  })

  const at = (over: object): object => ({ root: 'C:/Shop', ...PLACE, ...over }), atAws = (over: object): object => ({ root: 'C:/Shop', ...AWS_PLACE, ...over })
  it.each([
    [at({ account: 'x; del' })], [at({ account: undefined })], [at({ groups: [] })], [at({ groups: ['a', 'b', 'c', 'd', 'e', 'f'] })], [at({ groups: 'shop-rg' })], [at({ groups: ['a"b'] })], [at({ groups: [1] })], [at({ root: '' })], [at({ cloud: 'gcp' })], [at({ cloud: undefined })], [null],
    [atAws({ region: undefined })], [atAws({ region: 7 })], [atAws({ region: 'eu-west-1 --debug' })], [atAws({ account: '--debug' })], [atAws({ groups: ['shop'] })], [atAws({ groups: ['stack/a b'] })], [atAws({ groups: [1] })],
  ])('refuses %j and remembers nothing', async (arg) => {
    const { call, ran, ranAws, settings } = await setup()
    await call('on', { cloud: 'aws', on: true })
    const cloud = (arg as { cloud?: string } | null)?.cloud, known = cloud === 'azure' || cloud === 'aws' ? CLOUD_WORDS[cloud].where : undefined
    const { success, error } = await call('refresh', arg)
    expect(success).toBe(false)
    if (known && (arg as { root: string }).root) expect(error).toBe(known)
    expect(ran).not.toHaveBeenCalled()
    expect(ranAws).not.toHaveBeenCalled()
    expect(settings.get().cloudPlaces).toEqual({})
  })

  it('answers a failure in plain words, and keeps the last good snapshot', async () => {
    let fail = false
    const { call } = await setup(async (c) => { if (fail) throw new CloudError('signed-out', 'user@corp tenant 123'); return empty(c) })
    await call('refresh', { root: 'C:/Shop', ...PLACE })
    fail = true
    expect(await call('refresh', { root: 'C:/Shop' })).toEqual({ success: false, error: AZURE_WORDS['signed-out'] })
    expect((await call('info', { root: 'C:/Shop' })).data).toMatchObject({ snapshot: { at: 7 } })
  })

  it('goes on with the place that was read when reading another one fails: its picture and its name stay together', async () => {
    let fail = false
    const { call, ran } = await setup(async (c) => { if (fail) throw new CloudError('no-access'); return empty(c) })
    await call('refresh', { root: 'C:/Shop', ...PLACE })
    fail = true
    expect((await call('refresh', { root: 'C:/Shop', ...PLACE, groups: ['secret-rg'] })).error).toBe(AZURE_WORDS['no-access'])
    expect((await call('info', { root: 'C:/Shop' })).data).toMatchObject({ place: PLACE, snapshot: { at: 7 }, busy: null })
    fail = false
    ran.mockClear()
    expect((await call('refresh', { root: 'C:/Shop' })).success).toBe(true)
    expect(JSON.stringify(ran.mock.calls)).not.toContain('secret-rg')
  })

  it('stops a refresh when asked, when another starts for the same world, and when it is turned off', async () => {
    const held: Run = (_c, signal) => new Promise((_go, no) => { const stop = (): void => no(new CloudError('cancelled')); if (signal?.aborted) stop(); else signal?.addEventListener('abort', stop) })
    const { call } = await setup(held)
    const one = call('refresh', { root: 'C:/Shop', ...PLACE })
    await new Promise((go) => setTimeout(go, 5))
    const two = call('refresh', { root: 'C:/Shop', ...PLACE })
    expect((await one).error).toBe(AZURE_WORDS.cancelled)
    expect((await call('cancel', { root: 'C:/Shop' })).data).toBe(true)
    expect((await two).error).toBe(AZURE_WORDS.cancelled)
    const three = call('refresh', { root: 'C:/Shop', ...PLACE })
    await new Promise((go) => setTimeout(go, 5))
    await call('on', { cloud: 'azure', on: false })
    expect((await three).error).toBe(AZURE_WORDS.cancelled)
    expect((await call('cancel', { root: 'C:/Shop' })).data).toBe(false)
  })

  it('forgets every snapshot when it is turned off', async () => {
    const { call, snapshotOf } = await setup()
    expect(snapshotOf('C:/Shop')).toBeNull()
    await call('refresh', { root: 'C:/Shop', ...PLACE })
    // What a question about this project carries, and no other project's.
    expect(snapshotOf('C:/Shop')).toMatchObject({ at: 7 })
    expect(snapshotOf('C:/Other')).toBeNull()
    await call('on', { cloud: 'azure', on: false })
    expect(snapshotOf('C:/Shop')).toBeNull()
    await call('on', { cloud: 'azure', on: true })
    expect((await call('info', { root: 'C:/Shop' })).data).toMatchObject({ place: PLACE, snapshot: null })
  })

  it('keeps nothing of a refresh that finishes after it was turned off', async () => {
    let go: () => void = () => undefined
    const gate = new Promise<void>((r) => { go = r })
    const { call } = await setup(async (c) => { await gate; return empty(c) })
    const late = call('refresh', { root: 'C:/Shop', ...PLACE })
    await new Promise((r) => setTimeout(r, 5))
    await call('on', { cloud: 'azure', on: false })
    go()
    expect((await late).success).toBe(false)
    expect((await call('info', { root: 'C:/Shop' })).data).toMatchObject({ snapshot: null })
  })

  it('gives the choices, asks for groups only once a subscription is chosen, and answers a failure in its own words', async () => {
    let boom = false
    const { call, ran } = await setup(async (c) => {
      if (boom) throw new Error('secret detail')
      return c.id === 'accounts' ? [{ id: SUB, name: 'Shop', isDefault: true, state: 'Enabled' }] : [{ name: 'shop-rg' }]
    })
    const rest = { accounts: [{ id: SUB, name: 'Shop' }], regions: [], region: '', problems: [] }
    expect(await call('choices', { cloud: 'azure' })).toEqual({ success: true, data: { ...rest, groups: [] } })
    expect(ran.mock.calls.map(([c]) => c.id)).toEqual(['accounts'])
    expect(await call('choices', { cloud: 'azure', account: SUB })).toEqual({ success: true, data: { ...rest, groups: ['shop-rg'] } })
    boom = true
    expect(await call('choices', { cloud: 'azure' })).toEqual({ success: false, error: AZURE_WORDS.failed })
    expect((await call('choices', {})).success).toBe(false)
  })

  it('reads AWS once that is turned on: its choices, its place, and its own words', async () => {
    let signedOut = false
    const { call, ran, ranAws, snapshotOf } = await setup(empty, false, async (c) => { if (signedOut) throw new CloudError('signed-out', 'account 123'); return emptyAws(c) })
    await call('on', { cloud: 'aws', on: true })
    const profiles = [{ id: 'home', name: 'home' }, { id: 'work', name: 'work' }]
    expect((await call('choices', { cloud: 'aws' })).data).toMatchObject({ accounts: profiles, regions: [], groups: [] })
    expect((await call('choices', { cloud: 'aws', account: 'work' })).data).toMatchObject({ region: 'eu-west-1' })
    expect((await call('choices', { cloud: 'aws', account: 'work', region: 'us-east-1' })).data).toMatchObject({ region: 'us-east-1' })
    expect((await call('refresh', { root: 'C:/Shop', ...AWS_PLACE, extra: 1 })).data).toMatchObject({ cloud: 'aws', at: 7 })
    expect((await call('info', { root: 'C:/Shop' })).data).toMatchObject({ clouds: [{ on: false }, { on: true }], place: AWS_PLACE, snapshot: { cloud: 'aws' } })
    signedOut = true
    expect(await call('refresh', { root: 'C:/Shop' })).toEqual({ success: false, error: AWS_WORDS['signed-out'] })
    expect(snapshotOf('C:/Shop')).toMatchObject({ cloud: 'aws' })
    expect(ran).not.toHaveBeenCalled()
    expect(ranAws).toHaveBeenCalled()
  })

  it('turning one cloud off leaves the other as it was', async () => {
    const held = (_c: AwsCommand, signal?: AbortSignal): Promise<unknown> => new Promise((_go, no) => signal?.addEventListener('abort', () => no(new CloudError('cancelled'))))
    const { call, snapshotOf, settings } = await setup(empty, true, held)
    await call('on', { cloud: 'aws', on: true })
    await call('refresh', { root: 'C:/Shop', ...PLACE })
    const reading = call('refresh', { root: 'C:/Other', ...AWS_PLACE })
    await new Promise((r) => setTimeout(r, 5))
    await call('on', { cloud: 'azure', on: false })
    expect(settings.get().worldClouds).toEqual(['aws'])
    expect(snapshotOf('C:/Shop')).toBeNull()
    expect((await call('refresh', { root: 'C:/Shop' })).error).toBe(AZURE_WORDS.off)
    expect((await call('info', { root: 'C:/Other' })).data).toMatchObject({ busy: 'aws' })
    await call('on', { cloud: 'aws', on: false })
    expect((await reading).error).toBe(AWS_WORDS.cancelled)
    await call('on', { cloud: 'azure', on: true })
    await call('refresh', { root: 'C:/Shop', ...PLACE })
    await call('on', { cloud: 'aws', on: false })
    expect(snapshotOf('C:/Shop')).toMatchObject({ cloud: 'azure' })
  })

  it('forgets a world that is removed: its place, its picture and what is being read for it, and no other world\'s', async () => {
    let hold = false
    const held: Run = (c, signal) => (hold ? new Promise((_go, no) => signal?.addEventListener('abort', () => no(new CloudError('cancelled')))) : empty(c))
    const { call, snapshotOf, forget, settings } = await setup(held)
    await call('refresh', { root: 'C:/Shop', ...PLACE })
    await call('refresh', { root: 'C:/Other', ...PLACE })
    hold = true
    const reading = call('refresh', { root: 'C:/Shop' })
    await new Promise((r) => setTimeout(r, 5))
    await forget('c:/shop')
    expect((await reading).error).toBe(AZURE_WORDS.cancelled)
    expect(snapshotOf('C:/Shop')).toBeNull()
    expect((await call('info', { root: 'C:/Shop' })).data).toMatchObject({ place: null, snapshot: null, busy: null })
    expect(snapshotOf('C:/Other')).not.toBeNull()
    expect(Object.keys(settings.get().cloudPlaces)).toEqual(['c:/other'])
    await forget('never/read')
    expect(Object.keys(settings.get().cloudPlaces)).toEqual(['c:/other'])
  })

  it('needs to be told which world', async () => {
    const { call } = await setup()
    expect(await call('info', {})).toEqual({ success: false, error: 'root required' })
    expect(await call('cancel', {})).toEqual({ success: true, data: false })
  })

  it('holds the last eight snapshots', async () => {
    const { call, snapshotOf } = await setup()
    for (let i = 0; i < 9; i++) await call('refresh', { root: `C:/w${i}`, ...PLACE })
    expect(snapshotOf('C:/w0')).toBeNull()
    expect(snapshotOf('C:/w1')).toMatchObject({ at: 7 })
    expect(snapshotOf('C:/w8')).toMatchObject({ at: 7 })
  })
})

describe('the cloud settings on disk', () => {
  const load = async (raw: unknown) => {
    const file = join(await mkdtemp(join(tmpdir(), 'cloud-')), 's.json')
    await writeFile(file, JSON.stringify(raw))
    const s = createWorldSettings(file)
    await s.ready()
    return s.get()
  }
  it('reads as off unless it is literally on, and drops places of the wrong shape', async () => {
    expect(await load({ worldClouds: 'azure', cloudPlaces: [] })).toMatchObject({ worldClouds: [], cloudPlaces: {} })
    expect(await load({ worldClouds: ['aws', 'gcp', 1, 'azure', 'aws'] })).toMatchObject({ worldClouds: ['azure', 'aws'] })
    expect(await load({ cloudPlaces: { a: PLACE, b: { ...PLACE, account: 1 }, c: { ...PLACE, groups: 'x' }, d: null, e: { ...PLACE, cloud: 'gcp' }, f: { ...AWS_PLACE, region: 1 }, g: AWS_PLACE, h: { ...PLACE, groups: [1] } } })).toEqual(expect.objectContaining({ worldClouds: [], cloudPlaces: { a: PLACE, g: AWS_PLACE } }))
  })
})
