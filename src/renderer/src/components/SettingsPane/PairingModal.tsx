import { useEffect, useMemo, useState } from 'react'
import { buildQrPath } from '../../lib/qrPath'
import type { RemotePairingView } from '../../types'
import { WEB_REMOTE_ONLY_ADDRESS, WEB_REMOTE_URL } from '../../../../shared/webRemote'

export interface PairedResult {
  /** Absent only in tests that predate the confirm step. Without it the modal
   *  cannot confirm, so it shows the words and leaves that to the device row. */
  deviceId?: string
  label: string
  /** Browser only: what the browser called itself in its hello, apart from `label`,
   *  which may be the name the user typed. Absent when it said nothing usable. */
  claimedLabel?: string
  phrase: string
  /** Browser only: how many seconds before the pairing the code was made. */
  codeAgeSeconds?: number
}

/** Where the desktop half of pairing stands (1.60). A phone is paired with no
 *  permissions at all until someone at this desktop says the words match. */
export type ConfirmState = 'waiting' | 'confirmed' | 'rejected'

export interface PairingModalProps {
  /** The live offer, or null once it has been spent or cancelled. */
  pairing: RemotePairingView | null
  /** Set the moment a phone completes the handshake. Takes precedence over the
   *  offer: the code is single-use, so there is nothing left to scan. */
  paired: PairedResult | null
  /** The desktop has been asked for a code and has not produced one yet. It is
   *  the difference between "not yet" and "too late", and only the caller knows
   *  which -- a null offer looks the same either way from in here. */
  awaiting: boolean
  /** The words match: the phone's permissions take effect. */
  onConfirm?(deviceId: string): void
  /** The words differ: the phone is removed. */
  onReject?(deviceId: string): void
  confirmState?: ConfirmState
  /** The dialog is for a browser: a code to paste rather than a QR to scan, and
   *  "browser" wherever the phone's would say "phone". */
  browser?: boolean
  onClose(): void
}

/** Modules of white margin around the code. Four is the spec minimum, and
 *  scanners genuinely fail without it. */
const QUIET = 4

function secondsLeft(expiresAt: number, now: number): number {
  return Math.max(0, Math.ceil((expiresAt - now) / 1000))
}

/** "12 seconds ago", "2 minutes ago". Whole units, because the point is to tell a
 *  code made a moment ago from one that has been lying around. */
function formatAge(seconds: number): string {
  if (seconds < 60) return `${seconds} second${seconds === 1 ? '' : 's'} ago`
  const minutes = Math.floor(seconds / 60)
  return `${minutes} minute${minutes === 1 ? '' : 's'} ago`
}

/** The most of a browser's own name the dialog shows. The browser chose it. */
const CLAIMED_NAME_MAX = 80

function formatCountdown(seconds: number): string {
  const m = Math.floor(seconds / 60)
  const s = seconds % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

/**
 * The pairing dialog: a code to scan, then the safety words to compare.
 *
 * Four states and no fifth. A spent or expired offer shows why rather than a QR
 * that would simply be refused, "asking the desktop" is kept distinct from
 * "expired" because a null offer means both and only the caller knows which, and
 * the safety phrase sits under the code with the instruction to read it against
 * the phone -- a safety number nobody compares is decoration.
 */
export function PairingModal({
  pairing,
  paired,
  awaiting,
  onConfirm,
  onReject,
  confirmState = 'waiting',
  browser = false,
  onClose,
}: PairingModalProps): JSX.Element {
  const [now, setNow] = useState(() => Date.now())
  const [copied, setCopied] = useState(false)
  const [copiedAddress, setCopiedAddress] = useState(false)

  useEffect(() => {
    // Only while a live offer is on screen: nothing else here is time-dependent,
    // and a modal parked on the safety phrase should not tick for as long as the
    // user leaves it open.
    if (!pairing || paired) return
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [pairing, paired])

  // A browser's offer has no QR: its code is text only.
  const qr = useMemo(() => (pairing && !browser ? buildQrPath(pairing.qrPayload) : null), [pairing, browser])
  const noun = browser ? 'browser' : 'phone'

  const remaining = pairing ? secondsLeft(pairing.expiresAt, now) : 0
  // Narrowed rather than a boolean flag, so the branches below can read the
  // payload without a non-null assertion or a fallback that cannot happen.
  const live = pairing && remaining > 0 ? pairing : null

  // The text a phone can paste when its camera is off. Always offered, not only
  // when the code is too long to draw: the phone's own "camera denied" screen
  // tells the user to look for it here.
  const copyPairingText = async (text: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
    } catch {
      // Clipboard refused. The text is still on screen to select by hand.
      setCopied(false)
    }
  }

  const copyAddress = async (text: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedAddress(true)
    } catch {
      setCopiedAddress(false)
    }
  }

  return (
    <div
      className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 animate-fadeIn"
      data-testid="pairing-modal"
    >
      <div className="bg-[#252526] rounded-lg shadow-xl border border-[#3c3c3c] w-[420px] max-h-[88vh] overflow-y-auto">
        <div className="flex items-center justify-between px-4 py-3 border-b border-[#3c3c3c]">
          <h2 className="text-sm font-semibold flex items-center gap-2 text-[#e0e0e0]">
            Pair a {noun}
            {browser && (
              <span
                data-testid="pairing-beta"
                className="text-[10px] uppercase tracking-wide px-1.5 py-0.5 rounded border border-[#4a4a4a] text-[#9ca3af] font-normal"
              >
                Beta
              </span>
            )}
          </h2>
          <button
            onClick={onClose}
            aria-label="Close"
            data-testid="pairing-close"
            className="text-[#9ca3af] hover:text-white text-lg px-1"
          >
            ×
          </button>
        </div>

        <div className="p-4 flex flex-col gap-3">
          {paired ? (
            <div className="flex flex-col gap-3" data-testid="pairing-paired">
              <p className="text-sm text-[#7ee2a3]">
                {paired.label} is paired.
              </p>
              {browser && (
                <div
                  data-testid="pairing-claimed"
                  className="text-xs text-[#9ca3af] border border-[#3c3c3c] rounded px-3 py-2 flex flex-col gap-1"
                >
                  <span>
                    {paired.claimedLabel ? (
                      <>
                        The browser calls itself{' '}
                        <bdi data-testid="pairing-claimed-name" className="text-[#e0e0e0]">
                          {paired.claimedLabel.length > CLAIMED_NAME_MAX
                            ? `${paired.claimedLabel.slice(0, CLAIMED_NAME_MAX)}…`
                            : paired.claimedLabel}
                        </bdi>{' '}
                        (as reported by the browser, so it proves nothing).
                      </>
                    ) : (
                      <span data-testid="pairing-claimed-name">
                        The browser did not say what it is.
                      </span>
                    )}
                  </span>
                  {paired.codeAgeSeconds !== undefined && (
                    <span data-testid="pairing-code-age">
                      This code was made {formatAge(paired.codeAgeSeconds)}.
                    </span>
                  )}
                </div>
              )}
              <p className="text-xs text-[#9ca3af]">
                Compare these words with the ones on your {noun}. If they match, nobody is sitting in the
                middle of the connection. If they do not, revoke the device and pair again.
              </p>
              <div
                data-testid="pairing-phrase"
                className="font-mono text-sm text-[#e0e0e0] bg-[#1e1e1e] border border-[#3c3c3c] rounded px-3 py-2 select-all"
              >
                {paired.phrase}
              </div>
              {paired.deviceId && confirmState === 'waiting' && (
                <div className="flex flex-col gap-2" data-testid="pairing-confirm">
                  <p className="text-xs text-[#e5c07b]">
                    The {noun} can do nothing until you confirm the words match.
                  </p>
                  <div className="flex gap-2">
                    <button
                      data-testid="pairing-words-match"
                      onClick={() => onConfirm?.(paired.deviceId as string)}
                      className="px-3 py-1.5 text-xs rounded bg-[#2d7d46] hover:bg-[#35914f] text-white"
                    >
                      The words match
                    </button>
                    <button
                      data-testid="pairing-words-differ"
                      onClick={() => onReject?.(paired.deviceId as string)}
                      className="px-3 py-1.5 text-xs rounded bg-[#a33] hover:bg-[#c44] text-white"
                    >
                      They don&apos;t match
                    </button>
                  </div>
                </div>
              )}
              {confirmState === 'confirmed' && (
                <p data-testid="pairing-confirmed" className="text-xs text-[#7ee2a3]">
                  Confirmed. The {noun} can now do what you allowed.
                </p>
              )}
              {confirmState === 'rejected' && (
                <p data-testid="pairing-rejected" className="text-xs text-[#f28b82]">
                  The {noun} was removed. Pair again and compare the new words.
                </p>
              )}
            </div>
          ) : live && browser ? (
            <div className="flex flex-col gap-3" data-testid="pairing-browser">
              <p className="text-xs text-[#9ca3af]">
                Open Termpolis Remote in your browser and paste this code. It works once, and only while
                the countdown is running.
              </p>
              <div
                data-testid="pairing-web-address"
                className="flex flex-col gap-1 border border-[#3c3c3c] rounded px-3 py-2"
              >
                <div className="flex gap-2 items-center">
                  <span
                    data-testid="pairing-web-address-value"
                    className="flex-1 font-mono text-sm text-[#e0e0e0] select-all"
                  >
                    {WEB_REMOTE_URL}
                  </span>
                  <button
                    data-testid="pairing-copy-address"
                    onClick={() => void copyAddress(WEB_REMOTE_URL)}
                    className="px-2 py-1 text-xs rounded bg-[#3c3c3c] hover:bg-[#4a4a4a] text-[#e0e0e0] whitespace-nowrap"
                  >
                    {copiedAddress ? 'Copied' : 'Copy address'}
                  </button>
                </div>
                <span className="text-xs text-[#e5c07b]">{WEB_REMOTE_ONLY_ADDRESS}</span>
              </div>
              <div data-testid="pairing-countdown" className="text-xs text-[#9ca3af]">
                Expires in {formatCountdown(remaining)}
              </div>
              <div className="flex gap-2 items-start">
                <div
                  data-testid="pairing-text-value"
                  className="flex-1 font-mono text-[10px] leading-tight break-all text-[#d4d4d4] bg-[#1e1e1e] border border-[#3c3c3c] rounded px-2 py-1 select-all max-h-24 overflow-y-auto"
                >
                  {live.webCode ?? ''}
                </div>
                <button
                  data-testid="pairing-copy"
                  onClick={() => void copyPairingText(live.webCode ?? '')}
                  className="px-2 py-1 text-xs rounded bg-[#3c3c3c] hover:bg-[#4a4a4a] text-[#e0e0e0] whitespace-nowrap"
                >
                  {copied ? 'Copied' : 'Copy'}
                </button>
              </div>
            </div>
          ) : live && qr ? (
            <div className="flex flex-col items-center gap-3">
              <p className="text-xs text-[#9ca3af] self-start">
                Open Termpolis Remote on your phone and scan this code. It works once, and only while the
                countdown is running.
              </p>
              <svg
                data-testid="pairing-qr"
                role="img"
                aria-label="Pairing QR code"
                width={264}
                height={264}
                viewBox={`${-QUIET} ${-QUIET} ${qr.size + QUIET * 2} ${qr.size + QUIET * 2}`}
                shapeRendering="crispEdges"
                className="rounded bg-white p-0"
              >
                <rect
                  x={-QUIET}
                  y={-QUIET}
                  width={qr.size + QUIET * 2}
                  height={qr.size + QUIET * 2}
                  fill="#ffffff"
                />
                <path d={qr.d} fill="#000000" />
              </svg>
              <div data-testid="pairing-countdown" className="text-xs text-[#9ca3af]">
                Expires in {formatCountdown(remaining)}
              </div>
              <div className="self-stretch flex flex-col gap-1" data-testid="pairing-text">
                <div className="text-[11px] text-[#6b7280]">
                  Camera off? Copy this pairing text and paste it into the phone.
                </div>
                <div className="flex gap-2 items-start">
                  <div
                    data-testid="pairing-text-value"
                    className="flex-1 font-mono text-[9px] leading-tight break-all text-[#9ca3af] bg-[#1e1e1e] border border-[#3c3c3c] rounded px-2 py-1 select-all max-h-16 overflow-y-auto"
                  >
                    {live.qrPayload}
                  </div>
                  <button
                    data-testid="pairing-copy"
                    onClick={() => void copyPairingText(live.qrPayload)}
                    className="px-2 py-1 text-xs rounded bg-[#3c3c3c] hover:bg-[#4a4a4a] text-[#e0e0e0] whitespace-nowrap"
                  >
                    {copied ? 'Copied' : 'Copy'}
                  </button>
                </div>
              </div>
            </div>
          ) : live ? (
            <div className="flex flex-col gap-2" data-testid="pairing-qr-fallback">
              <p className="text-xs text-[#e5c07b]">
                This code is too long to draw. Copy it and paste it into the phone instead.
              </p>
              <textarea
                readOnly
                value={live.qrPayload}
                className="font-mono text-[10px] h-24 bg-[#1e1e1e] text-[#d4d4d4] border border-[#3c3c3c] rounded p-2"
              />
              <button
                data-testid="pairing-copy"
                onClick={() => void copyPairingText(live.qrPayload)}
                className="self-start px-2 py-1 text-xs rounded bg-[#3c3c3c] hover:bg-[#4a4a4a] text-[#e0e0e0]"
              >
                {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
          ) : awaiting ? (
            <div className="flex flex-col gap-2" data-testid="pairing-waiting">
              <p className="text-sm text-[#9ca3af]">Asking the desktop for a code...</p>
              <p className="text-xs text-[#9ca3af]">
                The code is minted inside the remote bridge, not here, so it arrives a moment after
                the dialog does.
              </p>
            </div>
          ) : (
            <div className="flex flex-col gap-2" data-testid="pairing-expired">
              <p className="text-sm text-[#e5c07b]">This pairing code has expired.</p>
              <p className="text-xs text-[#9ca3af]">
                Close this and choose Pair a {browser ? 'browser' : 'device'} again to get a
                fresh one.
              </p>
            </div>
          )}
        </div>

        <div className="flex justify-end px-4 py-3 border-t border-[#3c3c3c]">
          <button
            onClick={onClose}
            data-testid="pairing-dismiss"
            className="px-4 py-1.5 text-sm rounded bg-[#0078d4] hover:bg-[#106ebe] text-white"
          >
            {paired ? 'Done' : live && browser ? 'Cancel' : 'Close'}
          </button>
        </div>
      </div>
    </div>
  )
}
