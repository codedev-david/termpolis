// @vitest-environment jsdom
import React from 'react'
import { render, screen, fireEvent, waitFor, act, cleanup } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { RemoteSettings } from '../../src/renderer/src/components/SettingsPane/RemoteSettings'
import type { RemoteEvent, RemoteStatusView } from '../../src/renderer/src/types'
import { DEFAULT_RELAY_URL } from '../../src/main/remoteBridge/protocol'

const ok = <T,>(data: T) => ({ success: true as const, data })
const fail = (error: string) => ({ success: false as const, error })

const device = (over: Record<string, unknown> = {}) => ({
  id: 'dev-1',
  label: 'Pixel',
  publicKey: 'b'.repeat(64),
  capabilities: { read: true, createTerminal: false, writeToTerminal: false, closeTerminal: false },
  pairedAt: Date.now() - 86_400_000,
  lastSeenAt: Date.now() - 5_000,
  attached: false,
  confirmed: true,
  platform: 'phone',
  ...over,
})

const statusView = (over: Record<string, unknown> = {}): RemoteStatusView =>
  ({
    enabled: false,
    running: false,
    relay: 'idle',
    disabled: false,
    relayUrl: DEFAULT_RELAY_URL,
    relayInsecure: false,
    relayReplaced: null,
    unattendedAgents: false,
    allowBrowserPairing: false,
    publicKey: 'a'.repeat(64),
    pairing: null,
    devices: [],
    keyStorage: 'keychain',
    keysUnencrypted: false,
    ...over,
  }) as RemoteStatusView

const offer = { qrPayload: JSON.stringify({ v: 2, pk: 'a'.repeat(64) }), expiresAt: Date.now() + 120_000 }

let api: Record<string, ReturnType<typeof vi.fn>>
let pushStatus: (s: RemoteStatusView) => void
let pushEvent: (e: RemoteEvent) => void
const offStatus = vi.fn()
const offEvent = vi.fn()

beforeEach(() => {
  offStatus.mockClear()
  offEvent.mockClear()
  api = {
    status: vi.fn().mockResolvedValue(ok(statusView())),
    setEnabled: vi.fn().mockResolvedValue(ok(statusView({ enabled: true, running: true }))),
    setRelayUrl: vi.fn().mockResolvedValue(ok(statusView())),
    beginPairing: vi.fn().mockResolvedValue(ok(statusView({ pairing: offer }))),
    cancelPairing: vi.fn().mockResolvedValue(ok(statusView())),
    revokeDevice: vi.fn().mockResolvedValue(ok(statusView())),
    setCapabilities: vi.fn().mockResolvedValue(ok(statusView({ devices: [device()] }))),
    verificationPhrase: vi.fn().mockResolvedValue(ok({ deviceId: 'dev-1', phrase: 'anchor basil cobra delta' })),
    confirmDevice: vi.fn().mockResolvedValue(ok(statusView({ devices: [device()] }))),
    setUnattendedAgents: vi.fn().mockResolvedValue(ok(statusView({ unattendedAgents: true }))),
    setAllowBrowser: vi.fn().mockResolvedValue(ok(statusView({ enabled: true, allowBrowserPairing: true }))),
    onStatus: vi.fn((cb: (s: RemoteStatusView) => void) => {
      pushStatus = cb
      return offStatus
    }),
    onEvent: vi.fn((cb: (e: RemoteEvent) => void) => {
      pushEvent = cb
      return offEvent
    }),
  }
  ;(window as unknown as { remote: unknown }).remote = api
})

afterEach(() => cleanup())

/** Render and wait out the initial `remote:status` round trip. */
async function mount(): Promise<void> {
  render(<RemoteSettings />)
  await waitFor(() => expect(screen.getByTestId('remote-enable')).toBeTruthy())
}

describe('RemoteSettings', () => {
  it('says the feature is unavailable when the preload provides no remote API', async () => {
    // A renderer without the bridge used to throw out of the mount effect,
    // which took the whole Settings pane down with it.
    const saved = (window as unknown as { remote?: unknown }).remote
    delete (window as unknown as { remote?: unknown }).remote
    try {
      render(<RemoteSettings />)
      const note = await screen.findByTestId('remote-unavailable')
      expect(note.textContent).toContain('not available')
      expect(api.status).not.toHaveBeenCalled()
    } finally {
      ;(window as unknown as { remote?: unknown }).remote = saved
    }
  })

  it('says so when remote never started in this session', async () => {
    api.status.mockResolvedValue(fail('Remote access is not running in this session'))
    render(<RemoteSettings />)
    const note = await screen.findByTestId('remote-unavailable')
    expect(note.textContent).toContain('not running in this session')
  })

  it('renders the switch, the relay address, the key and the empty device note', async () => {
    await mount()
    expect((screen.getByTestId('remote-enable') as HTMLInputElement).checked).toBe(false)
    expect((screen.getByTestId('remote-relay-url') as HTMLInputElement).value).toBe(
      DEFAULT_RELAY_URL,
    )
    // Pinned to the constant the bridge actually dials. The placeholder used to
    // suggest `.../ws`, a path this relay does not serve, so a user who typed the
    // suggestion got an address that could never connect and no hint why.
    expect((screen.getByTestId('remote-relay-url') as HTMLInputElement).placeholder).toBe(
      DEFAULT_RELAY_URL,
    )
    expect(screen.getByTestId('remote-public-key').textContent).toBe('a'.repeat(64))
    expect(screen.getByTestId('remote-no-devices')).toBeTruthy()
    // Nothing to say about a connection while the feature is off.
    expect(screen.getByTestId('remote-running').textContent).toBe('')
  })

  it('turns remote on and adopts the status that comes back', async () => {
    api.setEnabled.mockResolvedValue(ok(statusView({ enabled: true, running: true, relay: 'online' })))
    await mount()
    fireEvent.click(screen.getByTestId('remote-enable'))
    await waitFor(() => expect(api.setEnabled).toHaveBeenCalledWith(true))
    await waitFor(() =>
      expect(screen.getByTestId('remote-running').textContent).toBe('(connected to the relay)'),
    )
  })

  it('never says connected while the bridge is only dialling', async () => {
    // `running` is the bridge process alone. It was all the label read, so a relay that refused
    // every dial showed "(connected to the relay)".
    api.status.mockResolvedValue(ok(statusView({ enabled: true, running: true, relay: 'connecting' })))
    await mount()
    const text = (): string | null => screen.getByTestId('remote-running').textContent
    expect(text()).toBe('(connecting to the relay…)')
    act(() => pushStatus(statusView({ enabled: true, running: true, relay: 'idle' })))
    expect(text()).toBe('(no phone paired yet)')
    act(() => pushStatus(statusView({ enabled: true, running: true, relay: 'online' })))
    expect(text()).toBe('(connected to the relay)')
  })

  it('turns remote off again', async () => {
    api.status.mockResolvedValue(ok(statusView({ enabled: true, running: false })))
    await mount()
    expect(screen.getByTestId('remote-running').textContent).toContain('not connected')
    api.setEnabled.mockResolvedValue(ok(statusView({ enabled: false })))
    fireEvent.click(screen.getByTestId('remote-enable'))
    await waitFor(() => expect(api.setEnabled).toHaveBeenCalledWith(false))
  })

  it('saves a relay address and then follows the saved value again', async () => {
    api.status.mockResolvedValue(ok(statusView()))
    await mount()
    const field = screen.getByTestId('remote-relay-url') as HTMLInputElement
    fireEvent.change(field, { target: { value: 'wss://relay.example/ws' } })
    expect(field.value).toBe('wss://relay.example/ws')
    api.setRelayUrl.mockResolvedValue(ok(statusView({ relayUrl: 'wss://relay.example/ws' })))
    fireEvent.click(screen.getByTestId('remote-relay-save'))
    await waitFor(() => expect(api.setRelayUrl).toHaveBeenCalledWith('wss://relay.example/ws'))
    await waitFor(() =>
      expect((screen.getByTestId('remote-relay-url') as HTMLInputElement).value).toBe(
        'wss://relay.example/ws',
      ),
    )
  })

  it('keeps the draft on screen when the address is refused', async () => {
    await mount()
    fireEvent.change(screen.getByTestId('remote-relay-url'), { target: { value: 'ws://relay.example/ws' } })
    api.setRelayUrl.mockResolvedValue(
      fail('Relay URL must be a wss:// address (ws:// only to this computer: localhost or 127.0.0.1).'),
    )
    fireEvent.click(screen.getByTestId('remote-relay-save'))
    const banner = await screen.findByTestId('remote-error')
    expect(banner.textContent).toContain('must be a wss:// address')
    // Reverting the field would hide what the user actually typed.
    expect((screen.getByTestId('remote-relay-url') as HTMLInputElement).value).toBe('ws://relay.example/ws')
  })

  it('says which addresses it takes, under the field', async () => {
    await mount()
    const hint = screen.getByTestId('remote-relay-hint').textContent
    expect(hint).toContain('wss://')
    expect(hint).toContain('localhost or 127.0.0.1')
  })

  it('warns while the saved relay is plain ws:// to another computer, and stays "not connected"', async () => {
    // Saved by an older version. It is kept but never dialled, so a paired phone
    // is not "on its way" -- and the warning must outlive any one error.
    api.status.mockResolvedValue(
      ok(
        statusView({
          enabled: true,
          running: true,
          relayUrl: 'ws://relay.example/ws',
          relayInsecure: true,
          devices: [device()],
        }),
      ),
    )
    await mount()
    const warning = screen.getByTestId('remote-relay-insecure')
    expect(warning.textContent).toContain('ws://relay.example/ws')
    expect(warning.textContent).toContain('not encrypted')
    expect(screen.getByTestId('remote-running').textContent).toBe('(not connected)')
    // An unrelated success does not clear it: it follows the address, not events.
    api.setEnabled.mockResolvedValue(ok(statusView({ relayUrl: 'ws://relay.example/ws', relayInsecure: true })))
    fireEvent.click(screen.getByTestId('remote-enable'))
    await waitFor(() => expect((screen.getByTestId('remote-enable') as HTMLInputElement).checked).toBe(false))
    expect(screen.getByTestId('remote-relay-insecure')).toBeTruthy()
  })

  it('goes back to the default relay from the warning in one click', async () => {
    api.status.mockResolvedValue(ok(statusView({ relayUrl: 'ws://relay.example/ws', relayInsecure: true })))
    api.setRelayUrl.mockResolvedValue(ok(statusView()))
    await mount()
    fireEvent.click(screen.getByTestId('remote-relay-use-default'))
    // The relay main dials when nothing is set, spelled the same on both sides.
    await waitFor(() => expect(api.setRelayUrl).toHaveBeenCalledWith(DEFAULT_RELAY_URL))
    await waitFor(() => expect(screen.queryByTestId('remote-relay-insecure')).toBeNull())
    expect((screen.getByTestId('remote-relay-url') as HTMLInputElement).value).toBe(DEFAULT_RELAY_URL)
  })

  it('shows no warning for a secure relay', async () => {
    await mount()
    expect(screen.queryByTestId('remote-relay-insecure')).toBeNull()
    expect(screen.queryByTestId('remote-relay-replaced')).toBeNull()
  })

  it('says a saved ws:// relay was replaced by the default (1.60)', async () => {
    api.status.mockResolvedValue(
      ok(statusView({ enabled: true, running: true, relay: 'online', relayReplaced: 'ws://relay.example/ws' })),
    )
    await mount()
    const note = screen.getByTestId('remote-relay-replaced')
    expect(note.textContent).toContain('ws://relay.example/ws')
    expect(note.textContent).toContain(DEFAULT_RELAY_URL)
    // The default relay is in use, so the phone is not cut off.
    expect(screen.getByTestId('remote-running').textContent).toBe('(connected to the relay)')
    api.setRelayUrl.mockResolvedValue(ok(statusView()))
    fireEvent.click(screen.getByTestId('remote-relay-keep-default'))
    await waitFor(() => expect(api.setRelayUrl).toHaveBeenCalledWith(DEFAULT_RELAY_URL))
    await waitFor(() => expect(screen.queryByTestId('remote-relay-replaced')).toBeNull())
  })
})

describe('RemoteSettings unattended phone agents (1.60)', () => {
  it('is off by default and marked dangerous', async () => {
    await mount()
    const toggle = screen.getByTestId('remote-unattended-toggle') as HTMLInputElement
    expect(toggle.checked).toBe(false)
    const block = screen.getByTestId('remote-unattended')
    expect(block.textContent).toContain('Dangerous')
    const label = [...block.querySelectorAll('span')].find(
      (el) => el.textContent === 'Let agents started from a phone run unattended',
    )
    expect(label?.className).toContain('e5c07b')
  })

  it('asks once before turning on, and can be cancelled', async () => {
    await mount()
    fireEvent.click(screen.getByTestId('remote-unattended-toggle'))
    expect(screen.getByTestId('remote-unattended-confirm')).toBeTruthy()
    expect(api.setUnattendedAgents).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('remote-unattended-no'))
    expect(screen.queryByTestId('remote-unattended-confirm')).toBeNull()
    expect(api.setUnattendedAgents).not.toHaveBeenCalled()
  })

  it('turns on after the second click', async () => {
    await mount()
    fireEvent.click(screen.getByTestId('remote-unattended-toggle'))
    fireEvent.click(screen.getByTestId('remote-unattended-yes'))
    await waitFor(() => expect(api.setUnattendedAgents).toHaveBeenCalledWith(true))
    await waitFor(() =>
      expect((screen.getByTestId('remote-unattended-toggle') as HTMLInputElement).checked).toBe(true),
    )
    expect(screen.queryByTestId('remote-unattended-confirm')).toBeNull()
  })

  it('turns off in one click', async () => {
    api.status.mockResolvedValue(ok(statusView({ unattendedAgents: true })))
    api.setUnattendedAgents.mockResolvedValue(ok(statusView({ unattendedAgents: false })))
    await mount()
    fireEvent.click(screen.getByTestId('remote-unattended-toggle'))
    await waitFor(() => expect(api.setUnattendedAgents).toHaveBeenCalledWith(false))
    expect(screen.queryByTestId('remote-unattended-confirm')).toBeNull()
  })
})

describe('RemoteSettings pairing', () => {
  it('opens the modal with the offer the bridge just minted', async () => {
    await mount()
    fireEvent.change(screen.getByTestId('remote-pair-label'), { target: { value: 'Work phone' } })
    fireEvent.click(screen.getByTestId('remote-pair-button'))
    await waitFor(() =>
      expect(api.beginPairing).toHaveBeenCalledWith('Work phone', {
        read: false,
        createTerminal: false,
        writeToTerminal: false,
        closeTerminal: false,
      }),
    )
    expect(await screen.findByTestId('pairing-qr')).toBeTruthy()
  })

  it('offers nothing ticked before a code is asked for (1.60)', async () => {
    // Read used to be pre-ticked and live from the scan. Nothing is granted
    // without a deliberate tick now, and nothing ticked applies before the
    // words are confirmed.
    await mount()
    for (const key of ['read', 'createTerminal', 'writeToTerminal', 'closeTerminal']) {
      expect((screen.getByTestId(`remote-pair-cap-${key}`) as HTMLInputElement).checked).toBe(false)
    }
  })

  it('pairs with exactly the boxes that are ticked', async () => {
    await mount()
    fireEvent.click(screen.getByTestId('remote-pair-cap-read'))
    fireEvent.click(screen.getByTestId('remote-pair-cap-createTerminal'))
    fireEvent.click(screen.getByTestId('remote-pair-cap-writeToTerminal'))
    fireEvent.click(screen.getByTestId('remote-pair-button'))
    await waitFor(() =>
      expect(api.beginPairing).toHaveBeenCalledWith('', {
        read: true,
        createTerminal: true,
        writeToTerminal: true,
        closeTerminal: false,
      }),
    )
  })

  it('lets a box be ticked and unticked again before pairing', async () => {
    await mount()
    const read = screen.getByTestId('remote-pair-cap-read') as HTMLInputElement
    fireEvent.click(read)
    expect(read.checked).toBe(true)
    fireEvent.click(read)
    expect(read.checked).toBe(false)
    fireEvent.click(screen.getByTestId('remote-pair-cap-closeTerminal'))
    fireEvent.click(screen.getByTestId('remote-pair-cap-closeTerminal'))
    fireEvent.click(screen.getByTestId('remote-pair-button'))
    await waitFor(() =>
      expect(api.beginPairing).toHaveBeenCalledWith('', {
        read: false,
        createTerminal: false,
        writeToTerminal: false,
        closeTerminal: false,
      }),
    )
  })

  it('warns in amber on the one capability that hands over a keyboard', async () => {
    await mount()
    const group = screen.getByTestId('remote-pair-capabilities')
    expect(group.textContent).toContain('bypasses the command checks')
    const danger = [...group.querySelectorAll('span')].find(
      (el) => el.textContent === 'Type into terminals',
    )
    expect(danger?.className).toContain('e5c07b')
  })

  it('marks Start terminals as sensitive too (1.60)', async () => {
    await mount()
    const group = screen.getByTestId('remote-pair-capabilities')
    const start = [...group.querySelectorAll('span')].find((el) => el.textContent === 'Start terminals')
    expect(start?.className).toContain('e5c07b')
    expect(group.textContent).toContain('asks before it acts')
    expect(group.textContent).toContain('None of these apply until you confirm')
  })

  it('confirms the phone from the modal when the words match (1.60)', async () => {
    await mount()
    fireEvent.click(screen.getByTestId('remote-pair-button'))
    await waitFor(() => expect(api.beginPairing).toHaveBeenCalled())
    act(() => pushEvent({ kind: 'paired', deviceId: 'dev-1', label: 'Pixel' }))
    fireEvent.click(await screen.findByTestId('pairing-words-match'))
    await waitFor(() => expect(api.confirmDevice).toHaveBeenCalledWith('dev-1'))
    expect(await screen.findByTestId('pairing-confirmed')).toBeTruthy()
    expect(screen.queryByTestId('pairing-confirm')).toBeNull()
    expect(api.revokeDevice).not.toHaveBeenCalled()
  })

  it('stays on the question when the confirm is refused', async () => {
    api.confirmDevice.mockResolvedValue(fail('That device is not paired with this desktop'))
    await mount()
    fireEvent.click(screen.getByTestId('remote-pair-button'))
    await waitFor(() => expect(api.beginPairing).toHaveBeenCalled())
    act(() => pushEvent({ kind: 'paired', deviceId: 'dev-1', label: 'Pixel' }))
    fireEvent.click(await screen.findByTestId('pairing-words-match'))
    expect((await screen.findByTestId('remote-error')).textContent).toContain('not paired')
    expect(screen.queryByTestId('pairing-confirmed')).toBeNull()
    expect(screen.getByTestId('pairing-confirm')).toBeTruthy()
  })

  it('removes the phone from the modal when the words differ', async () => {
    await mount()
    fireEvent.click(screen.getByTestId('remote-pair-button'))
    await waitFor(() => expect(api.beginPairing).toHaveBeenCalled())
    act(() => pushEvent({ kind: 'paired', deviceId: 'dev-1', label: 'Pixel' }))
    fireEvent.click(await screen.findByTestId('pairing-words-differ'))
    await waitFor(() => expect(api.revokeDevice).toHaveBeenCalledWith('dev-1'))
    expect(await screen.findByTestId('pairing-rejected')).toBeTruthy()
    expect(api.confirmDevice).not.toHaveBeenCalled()
  })

  it('keeps the question open when the removal is refused', async () => {
    api.revokeDevice.mockResolvedValue(fail('Remote access is not running in this session'))
    await mount()
    fireEvent.click(screen.getByTestId('remote-pair-button'))
    await waitFor(() => expect(api.beginPairing).toHaveBeenCalled())
    act(() => pushEvent({ kind: 'paired', deviceId: 'dev-1', label: 'Pixel' }))
    fireEvent.click(await screen.findByTestId('pairing-words-differ'))
    await screen.findByTestId('remote-error')
    expect(screen.queryByTestId('pairing-rejected')).toBeNull()
  })

  it('shows the safety words once a phone completes the handshake', async () => {
    await mount()
    fireEvent.click(screen.getByTestId('remote-pair-button'))
    await waitFor(() => expect(api.beginPairing).toHaveBeenCalled())
    act(() => pushEvent({ kind: 'paired', deviceId: 'dev-1', label: 'Pixel' }))
    const phrase = await screen.findByTestId('pairing-phrase')
    expect(phrase.textContent).toBe('anchor basil cobra delta')
    expect(api.verificationPhrase).toHaveBeenCalledWith('dev-1')
  })

  it('does not withdraw a code that has already been spent', async () => {
    await mount()
    fireEvent.click(screen.getByTestId('remote-pair-button'))
    await waitFor(() => expect(api.beginPairing).toHaveBeenCalled())
    act(() => pushEvent({ kind: 'paired', deviceId: 'dev-1', label: 'Pixel' }))
    await screen.findByTestId('pairing-phrase')
    fireEvent.click(screen.getByTestId('pairing-dismiss'))
    await waitFor(() => expect(screen.queryByTestId('pairing-modal')).toBeNull())
    expect(api.cancelPairing).not.toHaveBeenCalled()
  })

  it('withdraws an offer nobody used', async () => {
    await mount()
    fireEvent.click(screen.getByTestId('remote-pair-button'))
    await screen.findByTestId('pairing-qr')
    fireEvent.click(screen.getByTestId('pairing-dismiss'))
    await waitFor(() => expect(api.cancelPairing).toHaveBeenCalled())
  })

  it('leaves the modal shut when a paired event arrives with no name', async () => {
    api.verificationPhrase.mockResolvedValue(fail('That device is not paired with this desktop'))
    await mount()
    fireEvent.click(screen.getByTestId('remote-pair-button'))
    await screen.findByTestId('pairing-qr')
    act(() => pushEvent({ kind: 'paired', deviceId: 'dev-1' }))
    // The phrase lookup lost a race with a revoke: show the code, not a lie.
    await waitFor(() => expect(api.verificationPhrase).toHaveBeenCalledWith('dev-1'))
    expect(screen.queryByTestId('pairing-phrase')).toBeNull()
  })

  it('refuses to open the modal when the bridge is not running', async () => {
    // With remote off, `beginPairing` reaches a `handle?.postMessage` that
    // discards it. The modal used to open anyway and then settle on "this
    // pairing code has expired" -- a false diagnosis with no way out of it,
    // since pairing again produces exactly the same message.
    api.beginPairing.mockResolvedValue(fail('Remote access is off. Switch on "Allow phones to connect" first.'))
    await mount()
    fireEvent.click(screen.getByTestId('remote-pair-button'))

    await waitFor(() => expect(api.beginPairing).toHaveBeenCalled())
    expect(screen.queryByTestId('pairing-modal')).toBeNull()
    expect((await screen.findByTestId('remote-error')).textContent).toContain(
      'Allow phones to connect',
    )
  })

  it('waits visibly for the code instead of announcing an expiry', async () => {
    // `remote:begin-pairing` returns the status as it stands, which is before
    // the forked bridge has answered -- so the first render after a SUCCESSFUL
    // request always has a null offer. It must not read as expiry.
    api.beginPairing.mockResolvedValue(ok(statusView({ enabled: true, running: true })))
    await mount()
    fireEvent.click(screen.getByTestId('remote-pair-button'))

    expect(await screen.findByTestId('pairing-waiting')).toBeTruthy()
    expect(screen.queryByTestId('pairing-expired')).toBeNull()

    act(() => pushStatus(statusView({ enabled: true, running: true, pairing: offer })))
    expect(await screen.findByTestId('pairing-qr')).toBeTruthy()
    expect(screen.queryByTestId('pairing-waiting')).toBeNull()
  })

  it('asks for the code again cleanly after closing a waiting modal', async () => {
    // The waiting flag has to be cleared on close, or the next dialog opens
    // already believing a code is on its way and never shows the expiry state.
    api.beginPairing.mockResolvedValue(ok(statusView({ enabled: true, running: true })))
    await mount()
    fireEvent.click(screen.getByTestId('remote-pair-button'))
    expect(await screen.findByTestId('pairing-waiting')).toBeTruthy()

    fireEvent.click(screen.getByTestId('pairing-close'))
    await waitFor(() => expect(screen.queryByTestId('pairing-modal')).toBeNull())
    expect(api.cancelPairing).toHaveBeenCalled()
  })
})

describe('RemoteSettings devices', () => {
  it('sends all four flags when one is flipped', async () => {
    api.status.mockResolvedValue(ok(statusView({ devices: [device()] })))
    await mount()
    fireEvent.click(screen.getByTestId('remote-cap-dev-1-writeToTerminal'))
    await waitFor(() =>
      expect(api.setCapabilities).toHaveBeenCalledWith('dev-1', {
        read: true,
        createTerminal: false,
        writeToTerminal: true,
        closeTerminal: false,
      }),
    )
  })

  it('warns that typing bypasses the command checks', async () => {
    api.status.mockResolvedValue(ok(statusView({ devices: [device()] })))
    await mount()
    // Scoped to the device row: the same warning now also sits above the pair
    // button, where the grant is chosen before a code is minted.
    const row = screen.getByTestId('remote-device-dev-1')
    expect(row.textContent).toContain('bypasses the command checks')
  })

  it('shows the confirm step on a phone not confirmed yet (1.60)', async () => {
    api.status.mockResolvedValue(ok(statusView({ devices: [device({ confirmed: false })] })))
    await mount()
    expect(screen.getByTestId('remote-unconfirmed-dev-1').textContent).toContain('can do nothing')
    fireEvent.click(screen.getByTestId('remote-confirm-dev-1'))
    await waitFor(() => expect(api.confirmDevice).toHaveBeenCalledWith('dev-1'))
    await waitFor(() => expect(screen.queryByTestId('remote-unconfirmed-dev-1')).toBeNull())
  })

  it('removes an unconfirmed phone whose words differ', async () => {
    api.status.mockResolvedValue(ok(statusView({ devices: [device({ confirmed: false })] })))
    await mount()
    fireEvent.click(screen.getByTestId('remote-reject-dev-1'))
    await waitFor(() => expect(api.revokeDevice).toHaveBeenCalledWith('dev-1'))
  })

  it('shows no confirm step on a confirmed phone', async () => {
    api.status.mockResolvedValue(ok(statusView({ devices: [device()] })))
    await mount()
    expect(screen.queryByTestId('remote-unconfirmed-dev-1')).toBeNull()
  })

  it('takes two clicks to revoke', async () => {
    api.status.mockResolvedValue(ok(statusView({ devices: [device()] })))
    await mount()
    fireEvent.click(screen.getByTestId('remote-revoke-dev-1'))
    expect(api.revokeDevice).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('remote-revoke-confirm-dev-1'))
    await waitFor(() => expect(api.revokeDevice).toHaveBeenCalledWith('dev-1'))
  })

  it('shows a device safety phrase on demand', async () => {
    api.status.mockResolvedValue(ok(statusView({ devices: [device()] })))
    await mount()
    fireEvent.click(screen.getByTestId('remote-show-phrase-dev-1'))
    const phrase = await screen.findByTestId('remote-phrase-dev-1')
    expect(phrase.textContent).toBe('anchor basil cobra delta')
  })

  it('surfaces a failed phrase lookup', async () => {
    api.status.mockResolvedValue(ok(statusView({ devices: [device()] })))
    api.verificationPhrase.mockResolvedValue(fail('That device is not paired with this desktop'))
    await mount()
    fireEvent.click(screen.getByTestId('remote-show-phrase-dev-1'))
    expect((await screen.findByTestId('remote-error')).textContent).toContain('not paired')
  })

  it('words how long ago each device was seen', async () => {
    const now = Date.now()
    api.status.mockResolvedValue(
      ok(
        statusView({
          devices: [
            device({ id: 'a', attached: true }),
            device({ id: 'b', lastSeenAt: 0 }),
            device({ id: 'c', lastSeenAt: now - 5_000 }),
            device({ id: 'd', lastSeenAt: now - 300_000 }),
            device({ id: 'e', lastSeenAt: now - 3 * 3_600_000 }),
            device({ id: 'f', lastSeenAt: now - 4 * 86_400_000 }),
          ],
        }),
      ),
    )
    await mount()
    expect(screen.getByTestId('remote-seen-a').textContent).toBe('connected')
    expect(screen.getByTestId('remote-seen-b').textContent).toBe('last seen never')
    expect(screen.getByTestId('remote-seen-c').textContent).toBe('last seen just now')
    expect(screen.getByTestId('remote-seen-d').textContent).toBe('last seen 5m ago')
    expect(screen.getByTestId('remote-seen-e').textContent).toBe('last seen 3h ago')
    expect(screen.getByTestId('remote-seen-f').textContent).toBe('last seen 4d ago')
  })
})

describe('RemoteSettings live updates', () => {
  it('explains the crash-loop stop', async () => {
    api.status.mockResolvedValue(ok(statusView({ enabled: true, disabled: true })))
    await mount()
    expect(screen.getByTestId('remote-disabled-banner').textContent).toContain(
      'stopped itself after repeated crashes',
    )
  })

  it('surfaces an error the bridge reported', async () => {
    await mount()
    act(() => pushEvent({ kind: 'error', message: 'relay refused the connection' }))
    expect(screen.getByTestId('remote-error').textContent).toContain('relay refused the connection')
  })

  it('ignores an error event with no message', async () => {
    await mount()
    act(() => pushEvent({ kind: 'error' }))
    expect(screen.queryByTestId('remote-error')).toBeNull()
  })

  it('redraws from a pushed status', async () => {
    await mount()
    act(() => pushStatus(statusView({ enabled: true, running: true, devices: [device()] })))
    expect((screen.getByTestId('remote-enable') as HTMLInputElement).checked).toBe(true)
    expect(screen.getByTestId('remote-device-dev-1')).toBeTruthy()
    expect(screen.queryByTestId('remote-no-devices')).toBeNull()
  })

  it('unsubscribes on unmount', async () => {
    render(<RemoteSettings />)
    await waitFor(() => expect(screen.getByTestId('remote-enable')).toBeTruthy())
    cleanup()
    expect(offStatus).toHaveBeenCalledTimes(1)
    expect(offEvent).toHaveBeenCalledTimes(1)
  })

  it('drops a status that lands after unmount', async () => {
    let settle: (v: unknown) => void = () => {}
    api.status.mockReturnValue(new Promise((r) => { settle = r }))
    render(<RemoteSettings />)
    cleanup()
    await act(async () => {
      settle(ok(statusView({ enabled: true })))
      await Promise.resolve()
    })
    // Nothing to assert on screen -- the point is that React logs no update
    // on an unmounted component, which the `live` flag is there to prevent.
    expect(offStatus).toHaveBeenCalledTimes(1)
  })
})

describe('RemoteSettings clock and defaults', () => {
  it('re-saves the address already on screen when nothing was typed', async () => {
    await mount()
    fireEvent.click(screen.getByTestId('remote-relay-save'))
    // Not the empty string: an untouched field still shows a real address, and
    // sending "" would ask the host to clear the relay the user is using.
    await waitFor(() =>
      expect(api.setRelayUrl).toHaveBeenCalledWith(DEFAULT_RELAY_URL),
    )
  })

  it('refreshes the last-seen column once a minute', async () => {
    vi.useFakeTimers()
    try {
      const base = Date.now()
      api.status.mockResolvedValue(
        ok(statusView({ devices: [device({ id: 'a', lastSeenAt: base - 5_000 })] })),
      )
      render(<RemoteSettings />)
      await act(async () => {
        await Promise.resolve()
      })
      expect(screen.getByTestId('remote-seen-a').textContent).toBe('last seen just now')
      act(() => {
        vi.advanceTimersByTime(120_000)
      })
      expect(screen.getByTestId('remote-seen-a').textContent).toBe('last seen 2m ago')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('RemoteSettings: the keys', () => {
  const locked = (over: Record<string, unknown> = {}) =>
    statusView({ keyStorage: 'locked', keyLockReason: 'no-keychain', publicKey: null, ...over })

  it('says nothing while the keys are sealed by a keychain', async () => {
    await mount()
    expect(screen.queryByTestId('remote-keys-warning')).toBeNull()
  })

  it('locked: says why and that nothing changed, shows no public key, and starts over only on a second click', async () => {
    api.status.mockResolvedValue(ok(locked()))
    api.startOver = vi.fn().mockResolvedValue(ok(statusView({ publicKey: 'c'.repeat(64) })))
    await mount()
    const banner = screen.getByTestId('remote-keys-warning')
    expect(banner.getAttribute('data-keys')).toBe('locked')
    expect(banner.textContent).toContain('Your keyring is locked or not running')
    expect(banner.textContent).toContain('Nothing was changed')
    // No identity to show, and no blank box standing for one.
    expect(screen.queryByTestId('remote-public-key')).toBeNull()

    // The first click only says what it costs.
    fireEvent.click(screen.getByTestId('remote-keys-start-over'))
    expect(api.startOver).not.toHaveBeenCalled()
    expect(banner.textContent).toContain('has to pair again')
    fireEvent.click(screen.getByTestId('remote-keys-start-over-cancel'))
    expect(screen.queryByTestId('remote-keys-start-over-confirm')).toBeNull()

    fireEvent.click(screen.getByTestId('remote-keys-start-over'))
    fireEvent.click(screen.getByTestId('remote-keys-start-over-confirm'))
    await waitFor(() => expect(api.startOver).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.queryByTestId('remote-keys-warning')).toBeNull())
    expect(screen.getByTestId('remote-public-key').textContent).toBe('c'.repeat(64))
  })

  it.each([
    ['unwrap-failed', 'password reset'],
    ['unreadable', "can't read the files"],
    [undefined, "can't open the keys"],
  ])('locked (%s) says what would bring the keys back', async (reason, words) => {
    api.status.mockResolvedValue(ok(locked({ keyLockReason: reason })))
    await mount()
    expect(screen.getByTestId('remote-keys-warning').textContent).toContain(words)
  })

  it('a Start over that fails says why, and the lock stays', async () => {
    api.status.mockResolvedValue(ok(locked({ keyLockReason: 'unreadable' })))
    api.startOver = vi.fn().mockResolvedValue(fail("Termpolis couldn't start over, so nothing was changed: EISDIR"))
    await mount()
    fireEvent.click(screen.getByTestId('remote-keys-start-over'))
    fireEvent.click(screen.getByTestId('remote-keys-start-over-confirm'))
    await waitFor(() => expect(screen.getByTestId('remote-error').textContent).toContain("couldn't start over"))
    expect(screen.getByTestId('remote-keys-warning').getAttribute('data-keys')).toBe('locked')
    // Back to the first step, ready to try again.
    expect(screen.getByTestId('remote-keys-start-over')).toBeTruthy()
  })

  it('plaintext: warns, with the store Electron reports as small print, and offers nothing to press', async () => {
    api.status.mockResolvedValue(ok(statusView({ keyStorage: 'plaintext', keyBackend: 'basic_text' })))
    await mount()
    const banner = screen.getByTestId('remote-keys-warning')
    expect(banner.getAttribute('data-keys')).toBe('plaintext')
    expect(banner.textContent).toContain('saved unencrypted')
    expect(screen.getByTestId('remote-keys-backend').textContent).toContain('basic_text')
    // There is no keychain to seal them with.
    expect(screen.queryByTestId('remote-keys-encrypt')).toBeNull()
  })

  it('plaintext with no store named has no small print', async () => {
    api.status.mockResolvedValue(ok(statusView({ keyStorage: 'plaintext' })))
    await mount()
    expect(screen.getByTestId('remote-keys-warning')).toBeTruthy()
    expect(screen.queryByTestId('remote-keys-backend')).toBeNull()
  })

  it('keys saved in the clear with a keychain here: Encrypt keys now, and the banner goes', async () => {
    api.status.mockResolvedValue(ok(statusView({ keysUnencrypted: true })))
    api.encryptKeys = vi.fn().mockResolvedValue(ok(statusView()))
    await mount()
    expect(screen.getByTestId('remote-keys-warning').getAttribute('data-keys')).toBe('unencrypted')
    fireEvent.click(screen.getByTestId('remote-keys-encrypt'))
    await waitFor(() => expect(api.encryptKeys).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.queryByTestId('remote-keys-warning')).toBeNull())
  })
})

describe('RemoteSettings browsers', () => {
  const none = { read: false, createTerminal: false, writeToTerminal: false, closeTerminal: false }
  const browserOffer = { qrPayload: '', expiresAt: Date.now() + 180_000, webCode: 'termpolis-web:' + 'Q'.repeat(200) }
  const on = (over: Record<string, unknown> = {}): RemoteStatusView =>
    statusView({ enabled: true, running: true, allowBrowserPairing: true, ...over })

  it('is off by default, says what it is for, and offers no browser button', async () => {
    await mount()
    expect((screen.getByTestId('remote-browser-toggle') as HTMLInputElement).checked).toBe(false)
    expect(screen.getByTestId('remote-browser').textContent).toContain(
      'Use a browser on another computer to reach this one. Only turn this on if you will use it.',
    )
    expect(screen.getByTestId('remote-browser').textContent).toContain('Browsers expire after 30 days unused.')
    expect(screen.queryByTestId('remote-pair-browser-button')).toBeNull()
    expect(screen.getByTestId('remote-pair-capabilities').textContent).toContain('What this phone will be allowed to do')
  })

  it('cannot be switched on while Remote itself is off, and says why', async () => {
    await mount()
    expect((screen.getByTestId('remote-browser-toggle') as HTMLInputElement).disabled).toBe(true)
    expect(screen.getByTestId('remote-browser-needs-remote')).toBeTruthy()
  })

  it('switches on and adopts the status that comes back', async () => {
    api.status.mockResolvedValue(ok(statusView({ enabled: true, running: true })))
    await mount()
    expect((screen.getByTestId('remote-browser-toggle') as HTMLInputElement).disabled).toBe(false)
    expect(screen.queryByTestId('remote-browser-needs-remote')).toBeNull()
    fireEvent.click(screen.getByTestId('remote-browser-toggle'))
    await waitFor(() => expect(api.setAllowBrowser).toHaveBeenCalledWith(true))
    expect(await screen.findByTestId('remote-pair-browser-button')).toBeTruthy()
    // The phone's group still speaks of phones only; a browser has its own, below it.
    expect(screen.getByTestId('remote-pair-capabilities').textContent).toContain('What this phone will be allowed to do')
    expect(screen.getByTestId('remote-pair-capabilities').textContent).not.toContain('browser')
    expect(screen.getByTestId('remote-browser-capabilities').textContent).toContain('Nothing, unless you tick it here')
  })

  it('switches off again', async () => {
    api.status.mockResolvedValue(ok(on()))
    api.setAllowBrowser.mockResolvedValue(ok(statusView({ enabled: true, running: true })))
    await mount()
    fireEvent.click(screen.getByTestId('remote-browser-toggle'))
    await waitFor(() => expect(api.setAllowBrowser).toHaveBeenCalledWith(false))
    await waitFor(() => expect(screen.queryByTestId('remote-pair-browser-button')).toBeNull())
  })

  it('pairs a browser: asks for a browser code and shows it as text', async () => {
    api.status.mockResolvedValue(ok(on()))
    api.beginPairing.mockResolvedValue(ok(on({ pairing: browserOffer })))
    await mount()
    fireEvent.change(screen.getByTestId('remote-pair-label'), { target: { value: 'Desk' } })
    fireEvent.click(screen.getByTestId('remote-pair-browser-button'))
    await waitFor(() => expect(api.beginPairing).toHaveBeenCalledWith('Desk', none, true))
    expect(await screen.findByTestId('pairing-browser')).toBeTruthy()
    expect(screen.getByTestId('pairing-text-value').textContent).toBe(browserOffer.webCode)
    expect(screen.queryByTestId('pairing-qr')).toBeNull()
  })

  it('keeps a browser grant of its own: all off, never the phone ticks', async () => {
    api.status.mockResolvedValue(ok(on()))
    api.beginPairing.mockResolvedValue(ok(on({ pairing: browserOffer })))
    await mount()
    for (const key of ['read', 'createTerminal', 'writeToTerminal', 'closeTerminal']) {
      expect((screen.getByTestId(`remote-browser-cap-${key}`) as HTMLInputElement).checked).toBe(false)
    }
    // Ticking the phone's boxes does not tick the browser's.
    fireEvent.click(screen.getByTestId('remote-pair-cap-read'))
    fireEvent.click(screen.getByTestId('remote-pair-cap-writeToTerminal'))
    expect((screen.getByTestId('remote-browser-cap-read') as HTMLInputElement).checked).toBe(false)
    fireEvent.click(screen.getByTestId('remote-pair-browser-button'))
    await waitFor(() => expect(api.beginPairing).toHaveBeenCalledWith('', none, true))
    // And the phone's choice is untouched by the browser pairing.
    expect((screen.getByTestId('remote-pair-cap-read') as HTMLInputElement).checked).toBe(true)
    expect((screen.getByTestId('remote-pair-cap-writeToTerminal') as HTMLInputElement).checked).toBe(true)
  })

  it('sends what was ticked for the browser, then starts again at nothing', async () => {
    api.status.mockResolvedValue(ok(on()))
    api.beginPairing.mockResolvedValue(ok(on({ pairing: browserOffer })))
    await mount()
    fireEvent.click(screen.getByTestId('remote-browser-cap-read'))
    fireEvent.click(screen.getByTestId('remote-browser-cap-closeTerminal'))
    fireEvent.click(screen.getByTestId('remote-pair-browser-button'))
    await waitFor(() =>
      expect(api.beginPairing).toHaveBeenCalledWith('', { ...none, read: true, closeTerminal: true }, true),
    )
    await screen.findByTestId('pairing-browser')
    expect((screen.getByTestId('remote-browser-cap-read') as HTMLInputElement).checked).toBe(false)
    expect((screen.getByTestId('remote-browser-cap-closeTerminal') as HTMLInputElement).checked).toBe(false)
    // The phone's choice never carried into it, and the browser's never carries out.
    fireEvent.click(screen.getByTestId('pairing-dismiss'))
    fireEvent.click(screen.getByTestId('remote-pair-button'))
    await waitFor(() => expect(api.beginPairing).toHaveBeenLastCalledWith('', none))
  })

  it('offers no browser tick boxes while browser pairing is off', async () => {
    await mount()
    expect(screen.queryByTestId('remote-browser-capabilities')).toBeNull()
  })

  it('shows the real address, and what the browser called itself and how old the code is, at the words', async () => {
    api.status.mockResolvedValue(ok(on()))
    api.beginPairing.mockResolvedValue(ok(on({ pairing: { ...browserOffer, expiresAt: Date.now() + 150_000 } })))
    await mount()
    fireEvent.click(screen.getByTestId('remote-pair-browser-button'))
    await screen.findByTestId('pairing-browser')
    expect(screen.getByTestId('pairing-web-address-value').textContent).toBe('https://remote.termpolis.com')
    act(() => pushEvent({ kind: 'paired', deviceId: 'dev-1', label: 'Chrome on Windows' }))
    await screen.findByTestId('pairing-paired')
    expect(screen.getByTestId('pairing-claimed-name').textContent).toBe('Chrome on Windows')
    // 150 s left of 180 s: the code is 30 s old.
    expect(screen.getByTestId('pairing-code-age').textContent).toMatch(/This code was made (29|30|31|32) seconds ago/)
  })

  it('a phone pairing shows no browser details', async () => {
    api.status.mockResolvedValue(ok(on()))
    api.beginPairing.mockResolvedValue(ok(on({ pairing: offer })))
    await mount()
    fireEvent.click(screen.getByTestId('remote-pair-button'))
    await screen.findByTestId('pairing-qr')
    act(() => pushEvent({ kind: 'paired', deviceId: 'dev-1', label: 'Pixel' }))
    await screen.findByTestId('pairing-paired')
    expect(screen.queryByTestId('pairing-claimed')).toBeNull()
  })

  it('a phone pairing never sends the browser flag', async () => {
    api.status.mockResolvedValue(ok(on()))
    await mount()
    fireEvent.click(screen.getByTestId('remote-pair-button'))
    await waitFor(() => expect(api.beginPairing).toHaveBeenCalledWith('', none))
    expect(api.beginPairing.mock.calls[0]).toHaveLength(2)
  })

  it('does not open the dialog when the desktop refuses the browser code', async () => {
    api.status.mockResolvedValue(ok(on()))
    api.beginPairing.mockResolvedValue(fail('Browser pairing is off.'))
    await mount()
    fireEvent.click(screen.getByTestId('remote-pair-browser-button'))
    expect((await screen.findByTestId('remote-error')).textContent).toContain('Browser pairing is off')
    expect(screen.queryByTestId('pairing-modal')).toBeNull()
  })

  it('names a browser that pairs without a label, and asks for the words in browser terms', async () => {
    api.status.mockResolvedValue(ok(on()))
    api.beginPairing.mockResolvedValue(ok(on({ pairing: browserOffer })))
    await mount()
    fireEvent.click(screen.getByTestId('remote-pair-browser-button'))
    await screen.findByTestId('pairing-browser')
    act(() => pushEvent({ kind: 'paired', deviceId: 'dev-1' }))
    expect((await screen.findByTestId('pairing-paired')).textContent).toContain('This browser is paired')
    expect(screen.getByTestId('pairing-confirm').textContent).toContain('The browser can do nothing')
  })

  it('a phone that pairs after a browser dialog was closed is a phone again', async () => {
    api.status.mockResolvedValue(ok(on()))
    api.beginPairing
      .mockResolvedValueOnce(ok(on({ pairing: browserOffer })))
      .mockResolvedValueOnce(ok(on({ pairing: offer })))
    await mount()
    fireEvent.click(screen.getByTestId('remote-pair-browser-button'))
    await screen.findByTestId('pairing-browser')
    fireEvent.click(screen.getByTestId('pairing-dismiss'))
    await waitFor(() => expect(screen.queryByTestId('pairing-modal')).toBeNull())
    fireEvent.click(screen.getByTestId('remote-pair-button'))
    await screen.findByTestId('pairing-qr')
    act(() => pushEvent({ kind: 'paired', deviceId: 'dev-1' }))
    expect((await screen.findByTestId('pairing-paired')).textContent).toContain('This phone is paired')
  })

  it('tags a paired browser and words the unconfirmed notice for it', async () => {
    api.status.mockResolvedValue(
      ok(on({ devices: [device({ id: 'web-1', label: 'Chrome on Windows', platform: 'web', confirmed: false })] })),
    )
    await mount()
    expect(screen.getByTestId('remote-browser-tag-web-1').textContent).toBe('Browser')
    expect(screen.getByTestId('remote-unconfirmed-web-1').textContent).toContain('This browser can do nothing')
    expect(screen.getByTestId('remote-unconfirmed-web-1').textContent).toContain('the ones on the browser')
    expect(screen.getByTestId('remote-revoke-web-1')).toBeTruthy()
  })

  it('tags no browser on a phone', async () => {
    api.status.mockResolvedValue(ok(on({ devices: [device({ confirmed: false })] })))
    await mount()
    expect(screen.queryByTestId('remote-browser-tag-dev-1')).toBeNull()
    expect(screen.getByTestId('remote-unconfirmed-dev-1').textContent).toContain('This phone can do nothing')
  })
})
