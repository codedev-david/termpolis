import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useWorldCloud } from '../../../src/renderer/src/components/World/useWorldCloud'
import type { CloudInfo } from '../../../src/shared/world/cloud'

afterEach(() => { delete (window as { termpolis?: unknown }).termpolis })

describe('useWorldCloud', () => {
  it('another world never shows what was read for the one before, not even for one draw', async () => {
    const info = (root: string): CloudInfo => ({
      on: true, commands: [], place: null, busy: false,
      snapshot: { at: root === '/a' ? 1 : 2, services: [], apps: [], problems: [] },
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

  const INFO: CloudInfo = { on: false, commands: [], place: null, busy: false, snapshot: null }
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
    await act(async () => { slow.done({ success: true, data: { ...INFO, on: true } }) })
    expect(h.result.current).toMatchObject({ of: '/b', info: { on: false } })
  })

  it('uses only the last of two presses on Turn on and Turn off, and says when it failed', async () => {
    const slow = later()
    const worldCloudOn = vi.fn((on: boolean): Promise<unknown> => (on ? slow.p : Promise.resolve({ success: true, data: on })))
    const h = await mount({ worldCloudOn })
    act(() => h.result.current.turn(true))
    await act(async () => h.result.current.turn(false))
    await act(async () => { slow.done({ success: true, data: true }) })
    expect(h.result.current.info?.on).toBe(false)
    worldCloudOn.mockResolvedValueOnce({ success: false, error: 'No.' })
    await act(async () => h.result.current.turn(true))
    expect(h.result.current).toMatchObject({ error: 'No.', info: { on: false } })
  })

  it('stays without facts when it is turned on before any came', async () => {
    const h = await mount({ worldCloudInfo: vi.fn(async () => ({ success: false, error: 'No.' })), worldCloudOn: vi.fn(async () => ({ success: true, data: true })) })
    await act(async () => h.result.current.turn(true))
    expect(h.result.current).toMatchObject({ info: null, error: null })
  })

  it('asks nothing for a world with no folder', async () => {
    const api = { worldCloudRefresh: vi.fn(), worldCloudCancel: vi.fn() }
    const h = await mount(api, null)
    act(() => { h.result.current.refresh(); h.result.current.cancel() })
    expect(api.worldCloudRefresh).not.toHaveBeenCalled()
    expect(api.worldCloudCancel).not.toHaveBeenCalled()
    expect(h.result.current.busy).toBe(false)
  })
})
