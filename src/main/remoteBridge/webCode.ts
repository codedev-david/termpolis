import { WEB_CODE_LIFETIME_MS } from '../../shared/webRemote'
import { encodeOfferCode, parseOfferCode, type LinkOffer } from './linkCode'

/** What every browser pairing code starts with.
 *
 *  It keeps the three kinds of code apart. The phone's scanner parses JSON and
 *  nothing else, so a code that starts with this never pairs a phone; the link
 *  box on a desktop only accepts `termpolis-link:`, so it never links a
 *  computer; and `parseWebCode` refuses anything without this prefix, so a
 *  phone QR or a link code pasted into a browser is refused there. */
export const WEB_CODE_PREFIX = 'termpolis-web:'

/** How long a browser offer stays valid: three minutes. Longer than the phone's
 *  ninety seconds because the code is copied and pasted between two windows,
 *  not scanned, and short because it is a one-time key. It works once. */
export const WEB_OFFER_TTL_MS = WEB_CODE_LIFETIME_MS

/** The offer a browser code carries: the same five fields as the phone's QR. */
export type WebOffer = LinkOffer

/** A browser pairing code: the phone QR's offer, behind the web prefix. */
export function encodeWebCode(qrPayloadJson: string): string {
  return encodeOfferCode(WEB_CODE_PREFIX, qrPayloadJson)
}

/** Read a pasted browser pairing code, or return `null` (see `parseOfferCode`). */
export function parseWebCode(text: string): WebOffer | null {
  return parseOfferCode(WEB_CODE_PREFIX, text)
}
