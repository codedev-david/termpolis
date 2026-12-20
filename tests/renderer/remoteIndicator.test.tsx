// @vitest-environment jsdom
import React from 'react'
import { render, screen, fireEvent, waitFor, act, cleanup } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { RemoteIndicator } from '../../src/renderer/src/components/TitleBar/RemoteIndicator'
import { consumePendingSettingsTab } from '../../src/renderer/src/lib/settingsNav'
import { useTerminalStore } from '../../src/renderer/src/store/terminalStore'
import type { LinkedStatusView, RemoteStatusView } from '../../src/renderer/src/types'

const ok = <T,>(data: T) => ({ success: true as const, data })

const device = (over: Record<string, unknown> = {}) => ({
  id: 'dev-1',
  label: 'Pixel',
  publicKey: 'b'.repeat(64),
  capabilities: { read: true, createTerminal: false, writeToTerminal: false, closeTerminal: false },
  pairedAt: 0,
  lastSeenAt: 0,
  attached: false,
  ...over,
})

const statusView = (devices: unknown[] = []): RemoteStatusView =>
  ({
    enabled: true,
    running: true,
    disabled: false,
    relayUrl: 'wss://relay.termpolis.com/ws',
    publicKey: 'a'.repeat(64),
    pairing: null,
    devices,
  }) as RemoteStatusView

let api: Record<string, ReturnType<typeof vi.fn>>
let linkedApi: Record<string, ReturnType<typeof vi.fn>>
let pushStatus: (s: RemoteStatusView) => void
let pushLinked: (s: LinkedStatusView) => void
const off = vi.fn()

const machine = (over: Record<string, unknown> = {}) => ({
  ref: 'device:m1',
  name: 'Office PC',
  online: false,
  confirmed: true,
  grants: {},
  linkedAt: 0,
  ...over,
})
const linkedView = (machines: unknown[] = []): LinkedStatusView => ({ machines }) as unknown as LinkedStatusView

beforeEach(() => {
  off.mockClear()
  consumePendingSettingsTab()
  useTerminalStore.setState({ showSettings: false })
  api = {
    status: vi.fn().mockResolvedValue(ok(statusView())),
    onStatus: vi.fn((cb: (s: RemoteStatusView) => void) => {
      pushStatus = cb
      return off
    }),
  }
  ;(window as unknown as { remote: unknown }).remote = api
  linkedApi = {
    status: vi.fn().mockResolvedValue(ok(linkedView())),
    onStatus: vi.fn((cb: (s: LinkedStatusView) => void) => {
      pushLinked = cb
      return off
    }),
  }
  ;(window as unknown as { linked: unknown }).linked = linkedApi
})

afterEach(() => cleanup())

describe('RemoteIndicator', () => {
  it('shows nothing while nothing is paired or linked', async () => {
    render(<RemoteIndicator />)
    await waitFor(() => expect(linkedApi.status).toHaveBeenCalled())
    expect(screen.queryByTestId('remote-indicator')).toBeNull()
  })

  it('shows a paired phone grey while it is away, green with a count while connected', async () => {
    api.status.mockResolvedValue(ok(statusView([device(), device({ id: 'b' })])))
    render(<RemoteIndicator />)
    const phone = await screen.findByTestId('remote-indicator-phone')
    expect(phone.getAttribute('data-online')).toBe('false')
    expect(phone.getAttribute('aria-label')).toBe('2 phones paired, none connected')
    expect(screen.queryByTestId('remote-indicator-phone-count')).toBeNull()
    act(() => pushStatus(statusView([device({ attached: true }), device({ id: 'b' })])))
    expect(phone.getAttribute('data-online')).toBe('true')
    expect(phone.getAttribute('aria-label')).toBe('1 phone connected')
    expect(screen.getByTestId('remote-indicator-phone-count').textContent).toBe('1')
    expect(screen.queryByTestId('remote-indicator-browser')).toBeNull()
    expect(screen.queryByTestId('remote-indicator-computer')).toBeNull()
  })

  it('shows browsers apart from phones', async () => {
    api.status.mockResolvedValue(
      ok(statusView([device({ platform: 'phone' }), device({ id: 'w1', platform: 'web', attached: true }), device({ id: 'w2', platform: 'web', attached: true })])),
    )
    render(<RemoteIndicator />)
    const browser = await screen.findByTestId('remote-indicator-browser')
    expect(browser.getAttribute('aria-label')).toBe('2 browsers connected')
    expect(screen.getByTestId('remote-indicator-phone').getAttribute('data-online')).toBe('false')
  })

  it('shows linked computers, green while one is online', async () => {
    linkedApi.status.mockResolvedValue(ok(linkedView([machine()])))
    render(<RemoteIndicator />)
    const computer = await screen.findByTestId('remote-indicator-computer')
    expect(computer.getAttribute('aria-label')).toBe('1 linked computer paired, none connected')
    act(() => pushLinked(linkedView([machine({ online: true }), machine({ ref: 'link:2', online: true })])))
    expect(computer.getAttribute('data-online')).toBe('true')
    expect(computer.getAttribute('aria-label')).toBe('2 linked computers connected')
    act(() => pushLinked(linkedView([])))
    expect(screen.queryByTestId('remote-indicator')).toBeNull()
  })

  it('opens Settings on the right tab', async () => {
    api.status.mockResolvedValue(ok(statusView([device({ attached: true })])))
    linkedApi.status.mockResolvedValue(ok(linkedView([machine()])))
    render(<RemoteIndicator />)
    fireEvent.click(await screen.findByTestId('remote-indicator-phone'))
    expect(useTerminalStore.getState().showSettings).toBe(true)
    expect(consumePendingSettingsTab()).toBe('remote')
    fireEvent.click(await screen.findByTestId('remote-indicator-computer'))
    expect(consumePendingSettingsTab()).toBe('linked')
  })

  it('unsubscribes from both on unmount', async () => {
    render(<RemoteIndicator />)
    await waitFor(() => expect(linkedApi.onStatus).toHaveBeenCalled())
    cleanup()
    expect(off).toHaveBeenCalledTimes(2)
  })

  it('renders nothing when this window has neither bridge', () => {
    delete (window as unknown as { remote?: unknown }).remote
    delete (window as unknown as { linked?: unknown }).linked
    render(<RemoteIndicator />)
    expect(screen.queryByTestId('remote-indicator')).toBeNull()
    expect(api.status).not.toHaveBeenCalled()
  })

  it('ignores a status the host could not answer', async () => {
    api.status.mockResolvedValue({ success: false, error: 'Remote access is not running' })
    render(<RemoteIndicator />)
    await waitFor(() => expect(api.status).toHaveBeenCalled())
    expect(screen.queryByTestId('remote-indicator')).toBeNull()
  })

  it('drops a status that lands after unmount', async () => {
    let settle: (v: unknown) => void = () => {}
    api.status.mockReturnValue(new Promise((r) => { settle = r }))
    render(<RemoteIndicator />)
    cleanup()
    await act(async () => {
      settle(ok(statusView([device({ attached: true })])))
      await Promise.resolve()
    })
    expect(screen.queryByTestId('remote-indicator')).toBeNull()
  })
})
