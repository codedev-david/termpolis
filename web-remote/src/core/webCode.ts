import { utf8Decode } from '../../../mobile/src/wire/bytes'
import { parseQrPayload, type QrPayload } from '../../../mobile/src/wire/qr'
import { base64urlDecode } from './base64url'

/** What every browser pairing code starts with. Mirrors `WEB_CODE_PREFIX` in
 *  src/main/remoteBridge/webCode.ts: the two ends must agree on it byte for byte. */
export const WEB_CODE_PREFIX = 'termpolis-web:'

/** How long the desktop honours a browser code (3 minutes). Shown to the person
 *  as a hint; the desktop is the one that enforces it. */
export const WEB_OFFER_TTL_MS = 3 * 60_000

/** Same ceiling as the desktop's link codes. A real code is about 330 characters,
 *  so this only refuses a paste of something else entirely. */
const MAX_WEB_CODE_CHARS = 4096

/** The offer inside a pairing code pasted from the desktop, or null when it is
 *  not one.
 *
 *  The body is the phone's QR payload (the same five fields, validated by the
 *  phone's own `parseQrPayload`: version 1, a wss relay, hex ids and keys)
 *  behind the `termpolis-web:` prefix. Link codes and phone QR text are refused
 *  here on purpose, so a code meant for another kind of device never half-works.
 *
 *  Whitespace anywhere in the body is ignored: a code that crossed a chat window
 *  comes back wrapped. */
export function parseWebCode(text: unknown): QrPayload | null {
  if (typeof text !== 'string' || text.length > MAX_WEB_CODE_CHARS) return null
  const trimmed = text.trim()
  if (!trimmed.startsWith(WEB_CODE_PREFIX)) return null
  const bytes = base64urlDecode(trimmed.slice(WEB_CODE_PREFIX.length).replace(/\s+/g, ''))
  if (bytes === null) return null
  let json: string
  try {
    json = utf8Decode(bytes)
  } catch {
    return null
  }
  return parseQrPayload(json)
}

/** The one relay this page may talk to. The page's CSP (`connect-src`) says the
 *  same thing, so a code naming any other relay could never connect: better to
 *  say so before the code is spent. */
export const ALLOWED_RELAY_HOST = 'relay.termpolis.com'

export function isAllowedRelay(relayUrl: string): boolean {
  try {
    const url = new URL(relayUrl)
    return url.protocol === 'wss:' && url.hostname === ALLOWED_RELAY_HOST && url.port === ''
  } catch {
    return false
  }
}
