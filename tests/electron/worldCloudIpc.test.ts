// The cloud layer's IPC: off until the person turns it on, answers in plain words, one refresh a world, and a snapshot that
// lives only in memory.
import { describe, it, expect, vi } from 'vitest'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CLOUD_WORDS, registerWorldCloudIpc } from '../../src/main/world/cloud/cloudIpc'
import { CloudError } from '../../src/main/world/cloud/azRun'
import type { AzCommand } from '../../src/main/world/cloud/azCommands'
import { createWorldSettings } from '../../src/main/world/worldSettings'

const SUB = '00000000-1111-2222-3333-444444444444'
const PLACE = { subscription: SUB, groups: ['shop-rg'] }
type Run = (c: AzCommand, signal?: AbortSignal) => Promise<unknown>
const empty: Run = async (c) => (c.id === 'resources' || c.id === 'accounts' || c.id === 'groups' ? [] : { more: false, items: [] })

async function setup(run: Run = empty, on = true) {
  const file = join(await mkdtemp(join(tmpdir(), 'cloud-')), 'world-settings.json')
  const settings = createWorldSettings(file)
  const ran = vi.fn(run)
  const handlers = new Map<string, (e: unknown, a?: unknown) => unknown>()
  const snapshotOf = registerWorldCloudIpc({ handle: (c, l) => { handlers.set(c, l) } }, { az: { run: ran }, settings, keyOf: (r) => r.toLowerCase(), now: () => 7 })
  const call = (c: string, a?: unknown) => handlers.get(`world:cloud-${c}`)!(null, a) as Promise<{ success: boolean; data?: never; error?: string }>
  if (on) await call('on', { on: true })
  return { call, ran, settings, file, snapshotOf }
}

describe('the cloud layer over IPC', () => {
  it('is off at first, shows every command, and runs none until it is turned on', async () => {
    const { call, ran } = await setup(empty, false)
    const info = (await call('info', { root: 'C:/Shop' })).data as unknown as { on: boolean; commands: { command: string }[]; place: unknown; snapshot: unknown }
    expect(info).toMatchObject({ on: false, place: null, snapshot: null })
    expect(info.commands).toHaveLength(8)
    expect(info.commands.every((c) => c.command.startsWith('az '))).toBe(true)
    expect(await call('choices', {})).toEqual({ success: false, error: CLOUD_WORDS.off })
    expect(await call('refresh', { root: 'C:/Shop', ...PLACE })).toEqual({ success: false, error: CLOUD_WORDS.off })
    expect(ran).not.toHaveBeenCalled()
  })

  it.each([[{}], [{ on: 'true' }], [{ on: 1 }], [null]])('is not turned on by %j', async (arg) => {
    const { call, settings } = await setup(empty, false)
    expect((await call('on', arg)).success).toBe(false)
    expect(settings.get().worldCloud).toBe(false)
  })

  it('remembers the choice of groups for each world, and the snapshot until the app closes', async () => {
    const { call, settings, file } = await setup()
    expect((await call('refresh', { root: 'C:/Shop', ...PLACE })).data).toEqual({ at: 7, services: [], apps: [], problems: [] })
    expect((await call('info', { root: 'c:/shop' })).data).toMatchObject({ on: true, place: PLACE, snapshot: { at: 7 } })
    expect((await call('info', { root: 'C:/Other' })).data).toMatchObject({ place: null, snapshot: null })
    await settings.flush()
    const saved = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
    expect(saved).toMatchObject({ worldCloud: true, cloudPlaces: { 'c:/shop': PLACE } })
    expect(JSON.stringify(saved)).not.toContain('services')
  })

  it('refreshes a world it knows without being told where again', async () => {
    const { call, ran } = await setup()
    expect((await call('refresh', { root: 'C:/Shop' })).error).toBe(CLOUD_WORDS.where)
    await call('refresh', { root: 'C:/Shop', ...PLACE })
    ran.mockClear()
    expect((await call('refresh', { root: 'C:/Shop' })).success).toBe(true)
    expect(ran).toHaveBeenCalled()
  })

  it.each([
    [{ root: 'C:/Shop', subscription: 'x; del', groups: ['a'] }], [{ root: 'C:/Shop', subscription: SUB, groups: [] }], [{ root: 'C:/Shop', subscription: SUB, groups: ['a', 'b', 'c', 'd', 'e', 'f'] }],
    [{ root: 'C:/Shop', subscription: SUB, groups: ['a"b'] }], [{ root: 'C:/Shop', subscription: SUB, groups: [1] }], [{ root: '', ...PLACE }], [null],
  ])('refuses %j and remembers nothing', async (arg) => {
    const { call, ran, settings } = await setup()
    expect((await call('refresh', arg)).success).toBe(false)
    expect(ran).not.toHaveBeenCalled()
    expect(settings.get().cloudPlaces).toEqual({})
  })

  it('answers a failure in plain words, and keeps the last good snapshot', async () => {
    let fail = false
    const { call } = await setup(async (c) => { if (fail) throw new CloudError('signed-out', 'user@corp tenant 123'); return empty(c) })
    await call('refresh', { root: 'C:/Shop', ...PLACE })
    fail = true
    expect(await call('refresh', { root: 'C:/Shop' })).toEqual({ success: false, error: CLOUD_WORDS['signed-out'] })
    expect((await call('info', { root: 'C:/Shop' })).data).toMatchObject({ snapshot: { at: 7 } })
  })

  it('stops a refresh when asked, when another starts for the same world, and when it is turned off', async () => {
    const held: Run = (_c, signal) => new Promise((_go, no) => { const stop = (): void => no(new CloudError('cancelled')); if (signal?.aborted) stop(); else signal?.addEventListener('abort', stop) })
    const { call } = await setup(held)
    const one = call('refresh', { root: 'C:/Shop', ...PLACE })
    await new Promise((go) => setTimeout(go, 5))
    const two = call('refresh', { root: 'C:/Shop' })
    expect((await one).error).toBe(CLOUD_WORDS.cancelled)
    expect((await call('cancel', { root: 'C:/Shop' })).data).toBe(true)
    expect((await two).error).toBe(CLOUD_WORDS.cancelled)
    const three = call('refresh', { root: 'C:/Shop' })
    await new Promise((go) => setTimeout(go, 5))
    await call('on', { on: false })
    expect((await three).error).toBe(CLOUD_WORDS.cancelled)
    expect((await call('cancel', { root: 'C:/Shop' })).data).toBe(false)
  })

  it('forgets every snapshot when it is turned off', async () => {
    const { call, snapshotOf } = await setup()
    expect(snapshotOf('C:/Shop')).toBeNull()
    await call('refresh', { root: 'C:/Shop', ...PLACE })
    // What a question about this project carries, and no other project's.
    expect(snapshotOf('C:/Shop')).toMatchObject({ at: 7 })
    expect(snapshotOf('C:/Other')).toBeNull()
    await call('on', { on: false })
    expect(snapshotOf('C:/Shop')).toBeNull()
    await call('on', { on: true })
    expect((await call('info', { root: 'C:/Shop' })).data).toMatchObject({ place: PLACE, snapshot: null })
  })

  it('keeps nothing of a refresh that finishes after it was turned off', async () => {
    let go: () => void = () => undefined
    const gate = new Promise<void>((r) => { go = r })
    const { call } = await setup(async (c) => { await gate; return empty(c) })
    const late = call('refresh', { root: 'C:/Shop', ...PLACE })
    await new Promise((r) => setTimeout(r, 5))
    await call('on', { on: false })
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
    const subscriptions = [{ id: SUB, name: 'Shop' }]
    expect(await call('choices', {})).toEqual({ success: true, data: { subscriptions, groups: [] } })
    expect(ran.mock.calls.map(([c]) => c.id)).toEqual(['accounts'])
    expect(await call('choices', { subscription: SUB })).toEqual({ success: true, data: { subscriptions, groups: ['shop-rg'] } })
    boom = true
    expect(await call('choices', {})).toEqual({ success: false, error: CLOUD_WORDS.failed })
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
    expect(await load({ worldCloud: 'yes', cloudPlaces: [] })).toMatchObject({ worldCloud: false, cloudPlaces: {} })
    expect(await load({ worldCloud: true, cloudPlaces: { a: PLACE, b: { subscription: 1, groups: ['x'] }, c: { subscription: SUB, groups: 'x' }, d: null } })).toMatchObject({ worldCloud: true, cloudPlaces: { a: PLACE } })
  })
})
