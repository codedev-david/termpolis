import type { BridgeLink } from './protocol'
import { isSecureRelayUrl } from './relayUrl'

/** What every link code starts with.
 *
 *  It is what keeps the two kinds of code apart. The phone's scanner parses JSON
 *  and nothing else, so a code that starts with this can never pair a phone; and
 *  `parseLinkCode` refuses anything without it, so a phone QR pasted into the
 *  link box is refused here rather than half-accepted by the desktop it names. */
export const LINK_CODE_PREFIX = 'termpolis-link:'

/** How long a link offer stays valid: five minutes, not the phone's ninety
 *  seconds. A phone scans a QR on the screen in front of it; a link code has to
 *  be carried from one computer to another -- pasted into a chat, dropped in a
 *  shared folder, or typed. */
export const LINK_OFFER_TTL_MS = 5 * 60_000

/** Longest text `parseLinkCode` will look at. A real code is a few hundred
 *  characters; anything far past that is a paste of something else, and it is
 *  refused on its length rather than decoded and handed to JSON.parse. */
const MAX_LINK_CODE_CHARS = 4096

/** The offer a link code carries -- the same five fields as the phone's QR. */
export interface LinkOffer {
  /** The QR envelope version, deliberately not `PROTOCOL_VERSION`. */
  v: 1
  relayUrl: string
  pairingId: string
  desktopPublicKey: string
  oneTimeSecret: string
}

const PAIRING_ID_RE = /^[0-9a-f]{32}$/
const KEY_RE = /^[0-9a-f]{64}$/
const DEVICE_ID_RE = /^[0-9a-f]{16}$/
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/

function isHex(value: unknown, re: RegExp): value is string {
  return typeof value === 'string' && re.test(value)
}

/** The QR payload, as text a person can carry: prefix + base64url(utf8).
 *
 *  base64url rather than base64 because `+`, `/` and `=` are exactly the
 *  characters chat apps and URL bars rewrite. Shared with the browser code
 *  (`webCode.ts`), which differs only in its prefix. */
export function encodeOfferCode(prefix: string, qrPayloadJson: string): string {
  return prefix + Buffer.from(qrPayloadJson, 'utf8').toString('base64url')
}

/** Read a pasted code that starts with `prefix`, or return `null`.
 *
 *  `null` rather than a throw because the input is whatever the user pasted.
 *  Validated exactly as the phone validates a scanned QR (`mobile/src/wire/qr.ts`)
 *  -- the two describe the same offer -- except that the relay may also be
 *  plain `ws:` on loopback (`isSecureRelayUrl`).
 *
 *  Whitespace anywhere is ignored: a code that crossed a chat window can come
 *  back wrapped, and base64url has no whitespace of its own to lose. */
export function parseOfferCode(prefix: string, text: string): LinkOffer | null {
  if (typeof text !== 'string' || text.length > MAX_LINK_CODE_CHARS) return null
  const trimmed = text.trim()
  if (!trimmed.startsWith(prefix)) return null
  const body = trimmed.slice(prefix.length).replace(/\s+/g, '')
  // Checked before decoding: Node's base64url decoder skips characters it does
  // not know rather than refusing them, so a mangled code would otherwise decode
  // to something that is merely wrong.
  if (!BASE64URL_RE.test(body)) return null

  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
  const { v, relayUrl, pairingId, desktopPublicKey, oneTimeSecret } = parsed as Record<
    string,
    unknown
  >
  if (v !== 1) return null
  if (!isSecureRelayUrl(relayUrl)) return null
  if (!isHex(pairingId, PAIRING_ID_RE)) return null
  if (!isHex(desktopPublicKey, KEY_RE)) return null
  if (!isHex(oneTimeSecret, KEY_RE)) return null
  // Rebuilt field by field, so nothing a future desktop adds reaches the bridge
  // unvalidated.
  return { v: 1, relayUrl, pairingId, desktopPublicKey, oneTimeSecret }
}

/** A link code: the offer, behind the link prefix. */
export function encodeLinkCode(qrPayloadJson: string): string {
  return encodeOfferCode(LINK_CODE_PREFIX, qrPayloadJson)
}

/** Read a pasted link code, or return `null` (see `parseOfferCode`). */
export function parseLinkCode(text: string): LinkOffer | null {
  return parseOfferCode(LINK_CODE_PREFIX, text)
}

/** Whether a joined link, as main hands it down, is safe to dial.
 *
 *  The keys in it reach the curve library inside a relay socket's message
 *  handler, where a throw is an uncaught exception that takes the bridge down --
 *  so a malformed record is refused at the door instead. */
export function isBridgeLink(value: unknown): value is BridgeLink {
  if (typeof value !== 'object' || value === null) return false
  const l = value as Record<string, unknown>
  return (
    isHex(l.id, DEVICE_ID_RE) &&
    isHex(l.hostPublicKey, KEY_RE) &&
    isSecureRelayUrl(l.relayUrl) &&
    isHex(l.sessionRoomId, PAIRING_ID_RE) &&
    isHex(l.secretKey, KEY_RE)
  )
}
