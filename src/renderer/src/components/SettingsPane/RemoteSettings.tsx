import { useEffect, useRef, useState } from 'react'
import type {
  RemoteCapabilities,
  RemoteDeviceView,
  RemoteEvent,
  RemoteStatusView,
} from '../../types'
import { PairingModal, type ConfirmState, type PairedResult } from './PairingModal'
import { KeyStorageBanner } from './KeyStorageBanner'
import { WEB_CODE_LIFETIME_MS } from '../../../../shared/webRemote'

interface CapabilityRow {
  key: keyof RemoteCapabilities
  label: string
  hint: string
  /** Rendered in amber with a warning: the capabilities that let a phone run
   *  something on this desktop. */
  danger?: boolean
}

/** Ordered least to most powerful, so the switch a user grants without thinking
 *  is the harmless one and the dangerous one is the last thing they read. */
const CAPABILITIES: CapabilityRow[] = [
  { key: 'read', label: 'Read terminal output', hint: 'See what is on screen and the scrollback behind it.' },
  {
    key: 'createTerminal',
    label: 'Start terminals',
    hint: 'Open a new shell or AI terminal on this desktop, in your home folder or another drive. An AI terminal asks before it acts unless you allow unattended agents below.',
    danger: true,
  },
  {
    key: 'writeToTerminal',
    label: 'Type into terminals',
    hint: 'Sends keystrokes straight to a running shell. This bypasses the command checks the AI terminals run behind, so anything the phone types runs as you.',
    danger: true,
  },
  { key: 'closeTerminal', label: 'Close terminals', hint: 'End a running terminal.' },
]

const NO_CAPABILITIES: RemoteCapabilities = {
  read: false,
  createTerminal: false,
  writeToTerminal: false,
  closeTerminal: false,
}

/** The four tick boxes, for a phone or for a browser. One component so the two
 *  groups cannot drift apart, with a prefix so each keeps its own test ids. */
function CapabilityBoxes({
  idPrefix,
  value,
  onToggle,
}: {
  idPrefix: string
  value: RemoteCapabilities
  onToggle(key: keyof RemoteCapabilities): void
}): JSX.Element {
  return (
    <>
      {CAPABILITIES.map((cap) => (
        <label key={cap.key} className="flex items-start gap-2 text-xs text-[#d4d4d4]">
          <input
            type="checkbox"
            data-testid={`${idPrefix}-${cap.key}`}
            checked={value[cap.key]}
            onChange={() => onToggle(cap.key)}
            className="mt-0.5"
          />
          <span>
            <span className={cap.danger ? 'text-[#e5c07b]' : ''}>{cap.label}</span>
            <span className="block text-[#6b7280]">{cap.hint}</span>
          </span>
        </label>
      ))}
    </>
  )
}

function relativeTime(ts: number, now: number): string {
  if (!ts) return 'never'
  const secs = Math.max(0, Math.round((now - ts) / 1000))
  if (secs < 60) return 'just now'
  const mins = Math.round(secs / 60)
  if (mins < 60) return `${mins}m ago`
  const hours = Math.round(mins / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.round(hours / 24)}d ago`
}

/** The relay the bridge dials when none is set: `DEFAULT_RELAY_URL` in main,
 *  which the renderer cannot import. The tests hold the two to one spelling. */
const DEFAULT_RELAY = 'wss://relay.termpolis.com'

/** `running` is only the bridge process, up whatever the relay is doing --
 *  reading "connected" off it claimed a relay that refused every dial. A relay
 *  that is never dialled is not even connecting. */
function runningText(status: RemoteStatusView): string {
  if (!status.enabled) return ''
  // relayInsecure cannot be true since 1.60 (a saved ws:// relay is replaced
  // with the default on load), but a main that still reports it is believed.
  if (!status.running || status.relayInsecure) return '(not connected)'
  if (status.relay === 'online') return '(connected to the relay)'
  if (status.relay === 'connecting') return '(connecting to the relay…)'
  return '(no phone paired yet)'
}

type StatusResult = { success: true; data: RemoteStatusView } | { success: false; error: string }

/**
 * The Remote pane: the on/off switch, the relay address, pairing, and one row
 * per paired phone.
 *
 * Everything shown here comes from `remote:status`, which the main process
 * rebuilds field by field -- so nothing in this component can render a room id
 * or a secret key, because it is never handed one.
 */
export function RemoteSettings(): JSX.Element {
  const [status, setStatus] = useState<RemoteStatusView | null>(null)
  const [unavailable, setUnavailable] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  // null means "follow the saved value"; a string means the user is mid-edit.
  const [relayDraft, setRelayDraft] = useState<string | null>(null)
  const [label, setLabel] = useState('')
  // Chosen BEFORE the code is generated, so the phone is created with the grant
  // its owner meant to give. All off by default (1.60): nothing is granted
  // without a deliberate tick, and nothing ticked takes effect until the words
  // on both screens are confirmed to match.
  const [pendingCapabilities, setPendingCapabilities] = useState<RemoteCapabilities>({
    read: false,
    createTerminal: false,
    writeToTerminal: false,
    closeTerminal: false,
  })
  // A browser has its OWN choice, never the phone's. A browser is reached by an
  // address anyone could imitate, so what it may do starts at nothing every
  // time and is ticked on purpose, for that one pairing.
  const [browserCapabilities, setBrowserCapabilities] = useState<RemoteCapabilities>(NO_CAPABILITIES)
  // When the live offer expires, remembered so the confirm screen can say how long
  // ago the code was made even after the offer itself is spent.
  const offerExpiresRef = useRef<number | null>(null)
  const [modalOpen, setModalOpen] = useState(false)
  // The open dialog is for a browser, not a phone. A ref beside the state: the
  // event listener below is set up once and has to read the current value.
  const [browserModal, setBrowserModal] = useState(false)
  const browserModalRef = useRef(false)
  const [paired, setPaired] = useState<PairedResult | null>(null)
  const [confirmState, setConfirmState] = useState<ConfirmState>('waiting')
  // The unattended-agents switch asks once before it turns on.
  const [confirmUnattended, setConfirmUnattended] = useState(false)
  // True only between asking for a code and the bridge producing one. Without
  // it the modal cannot tell "no code yet" from "the code expired", and the
  // happy path flashes an expiry notice for the length of one round trip.
  const [awaitingCode, setAwaitingCode] = useState(false)
  const [confirmRevoke, setConfirmRevoke] = useState<string | null>(null)
  const [phrases, setPhrases] = useState<Record<string, string>>({})
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    // The preload defines it, but a renderer without it has to say so rather
    // than throw out of this effect and take the whole Settings pane with it.
    if (!window.remote) {
      setUnavailable('Remote is not available in this version of Termpolis.')
      return
    }
    let live = true
    void window.remote.status().then((res) => {
      if (!live) return
      if (res.success) setStatus(res.data)
      else setUnavailable(res.error)
    })
    const offStatus = window.remote.onStatus((next) => {
      setStatus(next)
      setUnavailable(null)
    })
    const offEvent = window.remote.onEvent((event: RemoteEvent) => {
      if (event.kind === 'error' && event.message) setError(event.message)
      if (event.kind === 'paired' && event.deviceId) {
        const deviceId = event.deviceId
        const name = event.label ?? (browserModalRef.current ? 'This browser' : 'This phone')
        const expires = offerExpiresRef.current
        const codeAgeSeconds =
          browserModalRef.current && expires !== null
            ? Math.max(0, Math.round((Date.now() - (expires - WEB_CODE_LIFETIME_MS)) / 1000))
            : undefined
        void window.remote.verificationPhrase(deviceId).then((res) => {
          // Cannot fail for a device that just paired -- the phrase is a pure
          // function of two public keys -- but a race with a revoke could, and a
          // modal claiming success with no words to compare is worse than none.
          if (res.success) {
            setConfirmState('waiting')
            setPaired({
              deviceId,
              label: name,
              phrase: res.data.phrase,
              ...(codeAgeSeconds !== undefined ? { codeAgeSeconds } : {}),
            })
          }
        })
      }
    })
    // Only drives the "last seen" column. One tick a minute, because the
    // rounding above cannot show anything finer than that anyway.
    const tick = setInterval(() => setNow(Date.now()), 60_000)
    return () => {
      live = false
      offStatus()
      offEvent()
      clearInterval(tick)
    }
  }, [])

  // The code has arrived (or the offer has since been spent); either way the
  // modal is no longer waiting on the bridge for one.
  useEffect(() => {
    if (status?.pairing) {
      setAwaitingCode(false)
      offerExpiresRef.current = status.pairing.expiresAt
    }
  }, [status?.pairing])

  const apply = (res: StatusResult): void => {
    if (res.success) {
      setStatus(res.data)
      setError(null)
    } else {
      setError(res.error)
    }
  }

  const toggleBrowserPairing = async (enabled: boolean): Promise<void> => {
    apply(await window.remote.setAllowBrowser(enabled))
  }

  const toggleEnabled = async (enabled: boolean): Promise<void> => {
    apply(await window.remote.setEnabled(enabled))
  }

  // The address is passed in rather than read from state: the button only
  // exists once `status` is loaded, so the caller can resolve "what the field
  // currently shows" without a fallback that stands for nothing.
  const saveRelay = async (value: string): Promise<void> => {
    const res = await window.remote.setRelayUrl(value)
    if (res.success) setRelayDraft(null)
    apply(res)
  }

  const startPairing = async (browser = false): Promise<void> => {
    setPaired(null)
    setConfirmState('waiting')
    const res = browser
      ? await window.remote.beginPairing(label, browserCapabilities, true)
      : await window.remote.beginPairing(label, pendingCapabilities)
    // Whatever happens next, the browser choice starts from nothing again.
    if (browser) setBrowserCapabilities(NO_CAPABILITIES)
    apply(res)
    // Opened only on success. A refused call means no code is coming, so a modal
    // that opened anyway could only tell the user something untrue -- and the
    // one thing it used to say, "this pairing code has expired", sends them
    // round the same loop forever instead of to the switch that is off.
    if (!res.success) return
    browserModalRef.current = browser
    setBrowserModal(browser)
    setAwaitingCode(true)
    setModalOpen(true)
  }

  const closeModal = async (): Promise<void> => {
    setModalOpen(false)
    setAwaitingCode(false)
    // Only if the offer went unused: cancelling after a successful pair would
    // ask the bridge to withdraw a code it has already spent.
    if (!paired) apply(await window.remote.cancelPairing())
    setPaired(null)
  }

  const toggleCapability = async (device: RemoteDeviceView, key: keyof RemoteCapabilities): Promise<void> => {
    // The whole object every time. The IPC handler validates all four flags and
    // rejects a partial payload outright, so a diff would simply be refused.
    const next: RemoteCapabilities = { ...device.capabilities, [key]: !device.capabilities[key] }
    apply(await window.remote.setCapabilities(device.id, next))
  }

  const revoke = async (deviceId: string): Promise<void> => {
    setConfirmRevoke(null)
    apply(await window.remote.revokeDevice(deviceId))
  }

  /** The words on both screens match. Only now does the phone's grant apply. */
  const confirmDevice = async (deviceId: string): Promise<boolean> => {
    const res = await window.remote.confirmDevice(deviceId)
    apply(res)
    return res.success
  }

  const confirmFromModal = async (deviceId: string): Promise<void> => {
    if (await confirmDevice(deviceId)) setConfirmState('confirmed')
  }

  const rejectFromModal = async (deviceId: string): Promise<void> => {
    const res = await window.remote.revokeDevice(deviceId)
    apply(res)
    if (res.success) setConfirmState('rejected')
  }

  const setUnattended = async (enabled: boolean): Promise<void> => {
    setConfirmUnattended(false)
    apply(await window.remote.setUnattendedAgents(enabled))
  }

  const encryptKeys = async (): Promise<void> => {
    apply(await window.remote.encryptKeys())
  }

  const startOver = async (): Promise<void> => {
    apply(await window.remote.startOver())
  }

  const showPhrase = async (deviceId: string): Promise<void> => {
    const res = await window.remote.verificationPhrase(deviceId)
    if (res.success) setPhrases((prev) => ({ ...prev, [deviceId]: res.data.phrase }))
    else setError(res.error)
  }

  if (unavailable) {
    return (
      <div className="settings-section" data-testid="remote-settings">
        <h2 className="text-sm font-semibold text-[#e0e0e0] mb-2">Remote</h2>
        <p className="text-xs text-[#e5c07b]" data-testid="remote-unavailable">
          {unavailable}
        </p>
      </div>
    )
  }

  if (!status) {
    return (
      <div className="settings-section" data-testid="remote-settings">
        <h2 className="text-sm font-semibold text-[#e0e0e0] mb-2">Remote</h2>
        <p className="text-xs text-[#9ca3af]">Loading…</p>
      </div>
    )
  }

  return (
    <div className="settings-section" data-testid="remote-settings">
      <h2 className="text-sm font-semibold text-[#e0e0e0] mb-1">Remote</h2>
      <p className="text-xs text-[#9ca3af] mb-4">
        Reach the terminals in this window from your phone. The relay only ever carries sealed
        bytes — your keys, your memory and your model account stay on this machine.
      </p>

      {status.disabled && (
        <div
          data-testid="remote-disabled-banner"
          className="text-xs text-[#e5c07b] border border-[#5a4a2d] bg-[#2a2419] rounded px-3 py-2 mb-3"
        >
          Remote access stopped itself after repeated crashes. Switch it off and on again to retry.
        </div>
      )}

      {error && (
        <div
          data-testid="remote-error"
          className="text-xs text-[#f28b82] border border-[#5a2d2d] bg-[#2a1919] rounded px-3 py-2 mb-3"
        >
          {error}
        </div>
      )}

      {/* A ws:// relay saved by an older version is not used: the default relay
          is dialled instead, and this says so until another address is saved. */}
      {status.relayReplaced && (
        <div
          data-testid="remote-relay-replaced"
          className="text-xs text-[#e5c07b] border border-[#5a4a2d] bg-[#2a2419] rounded px-3 py-2 mb-3 flex flex-col gap-2"
        >
          <span>
            The relay you saved, <span className="font-mono break-all">{status.relayReplaced}</span>, is not
            encrypted (ws://), so Termpolis no longer uses it. Your phones and linked computers now connect
            through the default relay, <span className="font-mono">{DEFAULT_RELAY}</span>. To use your own
            relay, save its wss:// address.
          </span>
          <button
            data-testid="remote-relay-keep-default"
            onClick={() => void saveRelay(DEFAULT_RELAY)}
            className="self-start px-3 py-1 text-xs rounded bg-[#3c3c3c] hover:bg-[#4a4a4a] text-[#e0e0e0]"
          >
            Keep the default relay
          </button>
        </div>
      )}

      {/* From an older main only: since 1.60 a ws:// relay never reaches the status. */}
      {status.relayInsecure && (
        <div
          data-testid="remote-relay-insecure"
          className="text-xs text-[#f28b82] border border-[#5a2d2d] bg-[#2a1919] rounded px-3 py-2 mb-3 flex flex-col gap-2"
        >
          <span>
            Termpolis no longer connects to <span className="font-mono break-all">{status.relayUrl}</span>.
            Plain ws:// is not encrypted, so anyone on the network between this computer and the relay
            could see when your devices connect and take their place in the relay before they do. Your
            phones, and computers that entered a code from this one, stay offline until you save a wss://
            address.
          </span>
          <button
            data-testid="remote-relay-use-default"
            onClick={() => void saveRelay(DEFAULT_RELAY)}
            className="self-start px-3 py-1 text-xs rounded bg-[#3c3c3c] hover:bg-[#4a4a4a] text-[#e0e0e0]"
          >
            Use the default relay
          </button>
        </div>
      )}

      <KeyStorageBanner view={status} pane="remote" onEncrypt={encryptKeys} onStartOver={startOver} />

      <label className="flex items-center gap-2 text-sm text-[#d4d4d4] mb-4">
        <input
          type="checkbox"
          data-testid="remote-enable"
          checked={status.enabled}
          onChange={(e) => void toggleEnabled(e.target.checked)}
        />
        <span>Allow phones to connect</span>
        <span className="text-xs text-[#9ca3af]" data-testid="remote-running">
          {runningText(status)}
        </span>
      </label>

      <div className="mb-4" data-testid="remote-browser">
        <label className="flex items-start gap-2 text-sm text-[#d4d4d4]">
          <input
            type="checkbox"
            data-testid="remote-browser-toggle"
            checked={status.allowBrowserPairing === true}
            // A browser rides the same bridge as a phone, so it cannot be
            // switched on while Remote itself is off.
            disabled={!status.enabled}
            onChange={(e) => void toggleBrowserPairing(e.target.checked)}
            className="mt-1"
          />
          <span>
            <span>Allow browser pairing</span>
            <span className="block text-xs text-[#6b7280]">
              Use a browser on another computer to reach this one. Only turn this on if you will use it.
              Browsers expire after 30 days unused.
            </span>
            {!status.enabled && (
              <span className="block text-xs text-[#6b7280]" data-testid="remote-browser-needs-remote">
                Switch on &quot;Allow phones to connect&quot; first: browsers use the same connection.
              </span>
            )}
          </span>
        </label>
      </div>

      <div className="mb-4">
        <div className="text-xs text-[#9ca3af] mb-1">Relay address</div>
        <div className="flex gap-2">
          <input
            type="text"
            data-testid="remote-relay-url"
            value={relayDraft ?? status.relayUrl}
            onChange={(e) => setRelayDraft(e.target.value)}
            // The DEFAULT relay, exactly as `DEFAULT_RELAY_URL` spells it. It used
            // to read `.../ws`, a path this relay does not serve -- so a user who
            // typed the suggestion verbatim got a relay that could never connect,
            // and no hint that the address was the reason.
            placeholder={DEFAULT_RELAY}
            className="flex-1 bg-[#2d2d2d] text-[#d4d4d4] border border-[#3c3c3c] rounded px-2 py-1 text-sm focus:outline-hidden"
          />
          <button
            data-testid="remote-relay-save"
            onClick={() => void saveRelay(relayDraft ?? status.relayUrl)}
            className="px-3 py-1 text-xs rounded bg-[#3c3c3c] hover:bg-[#4a4a4a] text-[#e0e0e0]"
          >
            Save
          </button>
        </div>
        <div data-testid="remote-relay-hint" className="text-xs text-[#6b7280] mt-1">
          A wss:// address. Plain ws:// works only for a relay on this computer (localhost or 127.0.0.1).
        </div>
      </div>

      <div className="mb-4" data-testid="remote-unattended">
        <label className="flex items-start gap-2 text-sm text-[#d4d4d4]">
          <input
            type="checkbox"
            data-testid="remote-unattended-toggle"
            checked={status.unattendedAgents === true}
            onChange={(e) => {
              if (e.target.checked) setConfirmUnattended(true)
              else void setUnattended(false)
            }}
            className="mt-1"
          />
          <span>
            <span className="text-[#e5c07b]">Let agents started from a phone run unattended</span>
            <span className="block text-xs text-[#6b7280]">
              Dangerous. Off by default. When off, an AI agent a phone starts asks before it edits files or
              runs commands, and you answer from the phone or here. When on, it starts with its approval
              prompts turned off and acts without asking.
            </span>
          </span>
        </label>
        {confirmUnattended && (
          <div
            data-testid="remote-unattended-confirm"
            className="mt-2 text-xs text-[#f28b82] border border-[#5a2d2d] bg-[#2a1919] rounded px-3 py-2 flex flex-col gap-2"
          >
            <span>
              Anyone holding a paired phone that may start terminals could then have an agent change files
              and run commands on this computer without asking. Turn it on?
            </span>
            <div className="flex gap-2">
              <button
                data-testid="remote-unattended-yes"
                onClick={() => void setUnattended(true)}
                className="px-3 py-1 text-xs rounded bg-[#a33] hover:bg-[#c44] text-white"
              >
                Turn on
              </button>
              <button
                data-testid="remote-unattended-no"
                onClick={() => setConfirmUnattended(false)}
                className="px-3 py-1 text-xs rounded bg-[#3c3c3c] hover:bg-[#4a4a4a] text-[#e0e0e0]"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="mb-4">
        <div className="text-xs text-[#9ca3af] mb-1">Pair a device</div>
        <div className="flex gap-2">
          <input
            type="text"
            data-testid="remote-pair-label"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="Phone"
            className="flex-1 bg-[#2d2d2d] text-[#d4d4d4] border border-[#3c3c3c] rounded px-2 py-1 text-sm focus:outline-hidden"
          />
          <button
            data-testid="remote-pair-button"
            onClick={() => void startPairing()}
            className="px-3 py-1 text-xs rounded bg-[#0078d4] hover:bg-[#106ebe] text-white"
          >
            Pair a device
          </button>
          {status.allowBrowserPairing === true && (
            <button
              data-testid="remote-pair-browser-button"
              onClick={() => void startPairing(true)}
              className="px-3 py-1 text-xs rounded bg-[#3c3c3c] hover:bg-[#4a4a4a] text-[#e0e0e0] whitespace-nowrap"
            >
              Pair a browser
            </button>
          )}
        </div>
        <div className="flex flex-col gap-1 mt-2" data-testid="remote-pair-capabilities">
          <div className="text-xs text-[#6b7280]">What this phone will be allowed to do:</div>
          <CapabilityBoxes
            idPrefix="remote-pair-cap"
            value={pendingCapabilities}
            onToggle={(key) => setPendingCapabilities((prev) => ({ ...prev, [key]: !prev[key] }))}
          />
          <div className="text-[#6b7280] text-xs">
            None of these apply until you confirm the safety words match. You can change any of them
            later, from the device&apos;s own row below.
          </div>
        </div>
        {status.allowBrowserPairing === true && (
          <div className="flex flex-col gap-1 mt-3" data-testid="remote-browser-capabilities">
            <div className="text-xs text-[#6b7280]">
              What the next browser will be allowed to do. Nothing, unless you tick it here:
            </div>
            <CapabilityBoxes
              idPrefix="remote-browser-cap"
              value={browserCapabilities}
              onToggle={(key) => setBrowserCapabilities((prev) => ({ ...prev, [key]: !prev[key] }))}
            />
            <div className="text-[#6b7280] text-xs">
              This is separate from the phone choice above and starts again at nothing for every browser.
              Nothing applies until you confirm the safety words match.
            </div>
          </div>
        )}
      </div>

      <div className="text-xs text-[#9ca3af] mb-2">Paired devices</div>
      {status.devices.length === 0 ? (
        <p className="text-xs text-[#6b7280] mb-4" data-testid="remote-no-devices">
          No phones are paired with this desktop.
        </p>
      ) : (
        <div className="flex flex-col gap-3 mb-4">
          {status.devices.map((device) => (
            <div
              key={device.id}
              data-testid={`remote-device-${device.id}`}
              className="border border-[#3c3c3c] rounded px-3 py-2 flex flex-col gap-2"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span
                    aria-hidden="true"
                    className={`inline-block w-2 h-2 rounded-full ${device.attached ? 'bg-[#7ee2a3]' : 'bg-[#4a4a4a]'}`}
                  />
                  <span className="text-sm text-[#e0e0e0]">{device.label}</span>
                  {device.platform === 'web' && (
                    <span
                      data-testid={`remote-browser-tag-${device.id}`}
                      className="text-[10px] px-1.5 py-0.5 rounded bg-[#2d2d2d] border border-[#3c3c3c] text-[#9ca3af]"
                    >
                      Browser
                    </span>
                  )}
                  <span className="text-xs text-[#6b7280]" data-testid={`remote-seen-${device.id}`}>
                    {device.attached ? 'connected' : `last seen ${relativeTime(device.lastSeenAt, now)}`}
                  </span>
                </div>
                {confirmRevoke === device.id ? (
                  <button
                    data-testid={`remote-revoke-confirm-${device.id}`}
                    onClick={() => void revoke(device.id)}
                    className="px-2 py-1 text-xs rounded bg-[#a33] hover:bg-[#c44] text-white"
                  >
                    Really revoke?
                  </button>
                ) : (
                  <button
                    data-testid={`remote-revoke-${device.id}`}
                    onClick={() => setConfirmRevoke(device.id)}
                    className="px-2 py-1 text-xs rounded bg-[#3c3c3c] hover:bg-[#4a4a4a] text-[#e0e0e0]"
                  >
                    Revoke
                  </button>
                )}
              </div>

              {device.confirmed === false && (
                <div
                  data-testid={`remote-unconfirmed-${device.id}`}
                  className="text-xs text-[#e5c07b] border border-[#5a4a2d] bg-[#2a2419] rounded px-2 py-2 flex flex-col gap-2"
                >
                  <span>
                    Not confirmed. This {device.platform === 'web' ? 'browser' : 'phone'} can do nothing until
                    you check that the safety words below match the ones on the{' '}
                    {device.platform === 'web' ? 'browser' : 'phone'}.
                  </span>
                  <div className="flex gap-2">
                    <button
                      data-testid={`remote-confirm-${device.id}`}
                      onClick={() => void confirmDevice(device.id)}
                      className="px-2 py-1 text-xs rounded bg-[#2d7d46] hover:bg-[#35914f] text-white"
                    >
                      The words match
                    </button>
                    <button
                      data-testid={`remote-reject-${device.id}`}
                      onClick={() => void revoke(device.id)}
                      className="px-2 py-1 text-xs rounded bg-[#a33] hover:bg-[#c44] text-white"
                    >
                      They don&apos;t match
                    </button>
                  </div>
                </div>
              )}

              <div className="flex flex-col gap-1">
                {CAPABILITIES.map((cap) => (
                  <label key={cap.key} className="flex items-start gap-2 text-xs text-[#d4d4d4]">
                    <input
                      type="checkbox"
                      data-testid={`remote-cap-${device.id}-${cap.key}`}
                      checked={device.capabilities[cap.key]}
                      onChange={() => void toggleCapability(device, cap.key)}
                      className="mt-0.5"
                    />
                    <span>
                      <span className={cap.danger ? 'text-[#e5c07b]' : ''}>{cap.label}</span>
                      <span className="block text-[#6b7280]">{cap.hint}</span>
                    </span>
                  </label>
                ))}
              </div>

              {phrases[device.id] ? (
                <div
                  data-testid={`remote-phrase-${device.id}`}
                  className="font-mono text-xs text-[#e0e0e0] bg-[#1e1e1e] border border-[#3c3c3c] rounded px-2 py-1 select-all"
                >
                  {phrases[device.id]}
                </div>
              ) : (
                <button
                  data-testid={`remote-show-phrase-${device.id}`}
                  onClick={() => void showPhrase(device.id)}
                  className="self-start text-xs text-[#4aa8d8] hover:text-[#6cc] underline"
                >
                  Show safety words
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {/* None while the keys are locked: the banner above says why. */}
      {status.publicKey && (
        <>
          <div className="text-xs text-[#9ca3af] mb-1">This desktop&apos;s public key</div>
          <div
            data-testid="remote-public-key"
            className="font-mono text-[10px] break-all text-[#6b7280] bg-[#1e1e1e] border border-[#3c3c3c] rounded px-2 py-1 select-all"
          >
            {status.publicKey}
          </div>
        </>
      )}

      {modalOpen && (
        <PairingModal
          pairing={status.pairing}
          paired={paired}
          awaiting={awaitingCode}
          confirmState={confirmState}
          browser={browserModal}
          onConfirm={(id) => void confirmFromModal(id)}
          onReject={(id) => void rejectFromModal(id)}
          onClose={() => void closeModal()}
        />
      )}
    </div>
  )
}
