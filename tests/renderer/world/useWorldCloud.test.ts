import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useWorldCloud } from '../../../src/renderer/src/components/World/useWorldCloud'
import type { CloudChoices, CloudInfo } from '../../../src/shared/world/cloud'

afterEach(() => { delete (window as { termpolis?: unknown }).termpolis })

const info0 = (azure: boolean, aws = false): Pick<CloudInfo, 'clouds'> => ({ clouds: [{ id: 'azure', on: azure, commands: [] }, { id: 'aws', on: aws, commands: [] }] })

describe('useWorldCloud', () => {
  it('another world never shows what was read for the one before, not even for one draw', async () => {
    const info = (root: string): CloudInfo => ({
      ...info0(true), place: null, busy: null,
      snapshot: { cloud: 'azure', at: root === '/a' ? 1 : 2, services: [], apps: [], problems: [] },
    })
    const worldCloudInfo = vi.fn(async (root: string) => ({ success: true, data: info(root) }))
    ;(window as { termpolis?: unknown }).termpolis = { worldCloudInfo }
    const drawn: string[] = []
    const h = renderHook(({ root }) => {
      const c = useWorldCloud(root)
      drawn.push(`${root} ${c.snapshot?.at ?? '-'} ${c.info === null ? '-' : 'info'}`)
      return c
    }, { initialProps: { root: '/a' } })
    await act(async () => {})
    expect(drawn.at(-1)).toBe('/a 1 info')
    h.rerender({ root: '/b' })
    await act(async () => {})
    expect(drawn.at(-1)).toBe('/b 2 info')
    expect(drawn.filter((d) => d.startsWith('/b 1'))).toEqual([])
  })

  const INFO: CloudInfo = { ...info0(false), place: null, busy: null, snapshot: null }
  const on = (h: { result: { current: { info: CloudInfo | null } } }) => h.result.current.info?.clouds.filter((c) => c.on).map((c) => c.id)
  const later = () => { let done!: (v: unknown) => void; const p = new Promise((r) => { done = r }); return { p, done } }
  const mount = async (api: Record<string, unknown>, root: string | null = '/a') => {
    ;(window as { termpolis?: unknown }).termpolis = { worldCloudInfo: vi.fn(async () => ({ success: true, data: INFO })), ...api }
    const h = renderHook((p: { root: string | null }) => useWorldCloud(p.root), { initialProps: { root } })
    await act(async () => {})
    return h
  }

  it('says something went wrong when a failure comes without words', async () => {
    const h = await mount({ worldCloudInfo: vi.fn(async () => ({ success: false })) })
    expect(h.result.current.error).toBe('That did not work. Try again.')
  })

  it('drops what comes in for a world no longer shown', async () => {
    const slow = later()
    const h = await mount({ worldCloudInfo: vi.fn((root: string) => (root === '/a' ? slow.p : Promise.resolve({ success: true, data: INFO }))) })
    h.rerender({ root: '/b' })
    await act(async () => { slow.done({ success: true, data: { ...INFO, ...info0(true) } }) })
    expect(h.result.current.of).toBe('/b')
    expect(on(h)).toEqual([])
  })

  it('uses only the last of two presses on Turn on and Turn off, and says when it failed', async () => {
    const slow = later()
    const worldCloudOn = vi.fn((_cloud: string, on: boolean): Promise<unknown> => (on ? slow.p : Promise.resolve({ success: true, data: on })))
    const h = await mount({ worldCloudOn })
    act(() => h.result.current.turn('azure', true))
    await act(async () => h.result.current.turn('azure', false))
    await act(async () => { slow.done({ success: true, data: true }) })
    expect(on(h)).toEqual([])
    worldCloudOn.mockResolvedValueOnce({ success: false, error: 'No.' })
    await act(async () => h.result.current.turn('azure', true))
    expect(h.result.current).toMatchObject({ error: 'No.' })
    expect(on(h)).toEqual([])
  })

  it('turning one cloud on right after the other turns both on, and turning one off keeps the picture of the other', async () => {
    const slow = later()
    const snapshot = { cloud: 'aws' as const, at: 3, services: [], apps: [], problems: [] }
    const h = await mount({ worldCloudInfo: vi.fn(async () => ({ success: true, data: { ...INFO, snapshot } })), worldCloudOn: vi.fn((cloud: string, v: boolean) => (cloud === 'azure' && v ? slow.p : Promise.resolve({ success: true, data: v }))) })
    expect(h.result.current.snapshot).toBeNull() // its cloud is off
    act(() => h.result.current.turn('azure', true))
    await act(async () => h.result.current.turn('aws', true))
    await act(async () => { slow.done({ success: true, data: true }) })
    expect(on(h)).toEqual(['azure', 'aws'])
    expect(h.result.current.snapshot).toEqual(snapshot)
    await act(async () => h.result.current.turn('azure', false))
    expect(h.result.current.snapshot).toEqual(snapshot)
    await act(async () => h.result.current.turn('aws', false))
    expect(h.result.current.info?.snapshot).toBeNull()
  })

  it('never offers the groups of the account chosen before under the name of the one that could not be listed', async () => {
    const got = (account: string): CloudChoices => ({ accounts: [{ id: 'p1', name: 'p1' }, { id: 'p2', name: 'p2' }], regions: account ? ['us-east-1', 'eu-west-1'] : [], region: account ? 'us-east-1' : '', groups: account ? ['stack/shop'] : [], problems: [] })
    const worldCloudChoices = vi.fn(async (a: { account?: string }): Promise<unknown> => ({ success: true, data: got(a.account ?? '') }))
    const h = await mount({ worldCloudChoices })
    await act(async () => h.result.current.choose('aws', 'p1'))
    expect(h.result.current).toMatchObject({ choosing: 'aws', account: 'p1', region: '', choices: { groups: ['stack/shop'] } })
    worldCloudChoices.mockResolvedValueOnce({ success: false, error: 'No.' })
    await act(async () => h.result.current.choose('aws', 'p1', 'eu-west-1'))
    expect(h.result.current).toMatchObject({ account: 'p1', region: 'eu-west-1', error: 'No.', choices: { regions: ['us-east-1', 'eu-west-1'], groups: [] } })
    worldCloudChoices.mockResolvedValueOnce({ success: false, error: 'No.' })
    await act(async () => h.result.current.choose('aws', 'p2'))
    expect(h.result.current).toMatchObject({ account: 'p2', region: '', choices: { accounts: got('').accounts, regions: [], region: '', groups: [] } })
    act(() => h.result.current.stopChoosing())
    expect(h.result.current).toMatchObject({ choosing: null, account: '', region: '', choices: null, error: null })
  })

  it('knows which cloud is being read, from the place asked for, the place known, or what is already running', async () => {
    const slow = later()
    const place = { cloud: 'azure' as const, account: 's1', groups: ['a'] }
    const h = await mount({ worldCloudInfo: vi.fn(async () => ({ success: true, data: { ...INFO, place } })), worldCloudRefresh: vi.fn(() => slow.p) })
    expect(h.result.current.reading).toBeNull()
    act(() => h.result.current.refresh())
    expect(h.result.current.reading).toBe('azure')
    act(() => h.result.current.refresh({ cloud: 'aws', account: 'p1', region: 'us-east-1', groups: ['stack/x'] }))
    expect(h.result.current.reading).toBe('aws')
    const other = await mount({ worldCloudInfo: vi.fn(async () => ({ success: true, data: { ...INFO, busy: 'aws' } })) })
    expect(other.result.current.reading).toBe('aws')
    other.unmount()
  })

  it('says why nothing is read when no place was ever chosen', async () => {
    const h = await mount({ worldCloudRefresh: vi.fn(async () => ({ success: false, error: 'Choose where to look first.' })) })
    act(() => h.result.current.refresh())
    expect(h.result.current.reading).toBeNull()
    await act(async () => {})
    expect(h.result.current).toMatchObject({ reading: null, error: 'Choose where to look first.' })
  })

  it('stays without facts when it is turned on before any came', async () => {
    const h = await mount({ worldCloudInfo: vi.fn(async () => ({ success: false, error: 'No.' })), worldCloudOn: vi.fn(async () => ({ success: true, data: true })) })
    await act(async () => h.result.current.turn('azure', true))
    expect(h.result.current).toMatchObject({ info: null, error: null })
  })

  it('asks nothing for a world with no folder', async () => {
    const api = { worldCloudRefresh: vi.fn(), worldCloudCancel: vi.fn() }
    const h = await mount(api, null)
    act(() => { h.result.current.refresh(); h.result.current.cancel() })
    expect(api.worldCloudRefresh).not.toHaveBeenCalled()
    expect(api.worldCloudCancel).not.toHaveBeenCalled()
    expect(h.result.current.reading).toBeNull()
  })
})
