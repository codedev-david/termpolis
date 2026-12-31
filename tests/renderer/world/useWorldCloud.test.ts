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
})
