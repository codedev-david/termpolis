import { describe, it, expect } from 'vitest'
import { WEB_CODE_PREFIX, WEB_OFFER_TTL_MS, encodeWebCode, parseWebCode } from '../../src/main/remoteBridge/webCode'
import { LINK_CODE_PREFIX, encodeLinkCode, parseLinkCode } from '../../src/main/remoteBridge/linkCode'
import { createPairingOffer } from '../../src/main/remoteBridge/pairing'
import { generateIdentity } from '../../src/main/remoteBridge/sealedChannel'
// The phone's own scanner. A browser code must never parse there: the prefix is
// what keeps a code meant for a browser from pairing a phone by accident.
import { parseQrPayload } from '../../mobile/src/wire/qr'

const desktop = generateIdentity()

/** The QR payload a desktop mints, as JSON: the exact input `encodeWebCode` wraps. */
function payload(over: Record<string, unknown> = {}): string {
  const offer = createPairingOffer({ relayUrl: 'wss://relay.test', desktopPublicKey: desktop.publicKey })
  return JSON.stringify({ ...JSON.parse(offer.qrPayload), ...over })
}

/** Wrap arbitrary text behind a valid prefix, so a test can hand the parser any body. */
const wrap = (text: string): string => WEB_CODE_PREFIX + Buffer.from(text, 'utf8').toString('base64url')

describe('browser pairing code', () => {
  it('round-trips the offer a desktop mints', () => {
    const json = payload()
    expect(parseWebCode(encodeWebCode(json))).toEqual(JSON.parse(json))
  })

  it('is the prefix and then base64url, so it survives being pasted anywhere', () => {
    const code = encodeWebCode(payload())
    expect(code.startsWith('termpolis-web:')).toBe(true)
    expect(code.slice(WEB_CODE_PREFIX.length)).toMatch(/^[A-Za-z0-9_-]+$/)
  })

  it('lives three minutes', () => {
    expect(WEB_OFFER_TTL_MS).toBe(3 * 60_000)
  })

  it('tolerates the whitespace a copy and paste picks up on the way', () => {
    const code = encodeWebCode(payload())
    const body = code.slice(WEB_CODE_PREFIX.length)
    const mangled = `\n  ${WEB_CODE_PREFIX}${body.slice(0, 40)}\r\n${body.slice(40, 90)} ${body.slice(90)}\t\n`
    expect(parseWebCode(mangled)).toEqual(parseWebCode(code))
  })

  it('is never taken for a phone QR, a link code, or the other way round', () => {
    const json = payload()
    const web = encodeWebCode(json)
    // The phone scanner reads JSON only.
    expect(parseQrPayload(web)).toBeNull()
    expect(parseQrPayload(json)).not.toBeNull()
    // The desktop link box refuses a browser code, and the browser refuses a link code.
    expect(parseLinkCode(web)).toBeNull()
    expect(parseWebCode(encodeLinkCode(json))).toBeNull()
    // A phone QR pasted into a browser is refused.
    expect(parseWebCode(json)).toBeNull()
    expect(WEB_CODE_PREFIX).not.toBe(LINK_CODE_PREFIX)
  })

  it('drops fields it does not know rather than passing them on', () => {
    const parsed = parseWebCode(encodeWebCode(payload({ extra: 'x', v: 1 })))
    expect(parsed).not.toBeNull()
    expect(Object.keys(parsed!).sort()).toEqual(['desktopPublicKey', 'oneTimeSecret', 'pairingId', 'relayUrl', 'v'])
  })

  it.each([
    ['nothing at all', ''],
    ['only the prefix', WEB_CODE_PREFIX],
    ['the prefix in the wrong case', 'Termpolis-Web:' + encodeWebCode(payload()).slice(WEB_CODE_PREFIX.length)],
    ['characters outside base64url', `${WEB_CODE_PREFIX}abc+/def==`],
    ['base64url that is not JSON', wrap('}{ not json')],
    ['JSON that is a list', wrap('[1,2,3]')],
    ['JSON null', wrap('null')],
    ['a JSON number', wrap('42')],
    ['a JSON string', wrap('"termpolis"')],
    ['a newer envelope version', wrap(payload({ v: 2 }))],
    ['a version spelled as a string', wrap(payload({ v: '1' }))],
    ['no version', wrap(payload({ v: undefined }))],
    ['a plain http relay', wrap(payload({ relayUrl: 'http://relay.test' }))],
    ['an https relay', wrap(payload({ relayUrl: 'https://relay.test' }))],
    ['an unencrypted relay out on the network', wrap(payload({ relayUrl: 'ws://relay.test' }))],
    ['a relay that is not a URL', wrap(payload({ relayUrl: 'relay.test' }))],
    ['a relay that is not a string', wrap(payload({ relayUrl: 7 }))],
    ['an upper-case pairing id', wrap(payload({ pairingId: 'A'.repeat(32) }))],
    ['a short pairing id', wrap(payload({ pairingId: 'a'.repeat(31) }))],
    ['a pairing id that is not a string', wrap(payload({ pairingId: 1 }))],
    ['a short desktop key', wrap(payload({ desktopPublicKey: 'a'.repeat(62) }))],
    ['a desktop key that is not hex', wrap(payload({ desktopPublicKey: 'g'.repeat(64) }))],
    ['a short one-time secret', wrap(payload({ oneTimeSecret: 'b'.repeat(63) }))],
    ['no one-time secret', wrap(payload({ oneTimeSecret: undefined }))],
  ])('refuses %s', (_label, text) => {
    expect(parseWebCode(text)).toBeNull()
  })

  it('refuses something that is not text at all', () => {
    expect(parseWebCode(42 as unknown as string)).toBeNull()
  })

  it('refuses a paste far longer than any code, without decoding it', () => {
    expect(parseWebCode(encodeWebCode(payload({ pad: 'x'.repeat(10_000) })))).toBeNull()
  })

  it.each(['ws://127.0.0.1:8787', 'ws://localhost:8787', 'ws://localhost'])(
    'accepts an unencrypted relay only on this machine: %s',
    (relayUrl) => {
      expect(parseWebCode(wrap(payload({ relayUrl })))?.relayUrl).toBe(relayUrl)
    },
  )
})
