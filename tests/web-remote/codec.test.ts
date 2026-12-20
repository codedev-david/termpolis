// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { base64urlDecode, base64urlEncode } from '../../web-remote/src/core/base64url'
import {
  ALLOWED_RELAY_HOST,
  isAllowedRelay,
  parseWebCode,
  WEB_CODE_PREFIX,
  WEB_OFFER_TTL_MS,
} from '../../web-remote/src/core/webCode'
import { checkNewPassphrase, MIN_PASSPHRASE_LENGTH } from '../../web-remote/src/core/passphrase'
import { needsAttention, statusLabel } from '../../web-remote/src/core/status'
import { describeBrowser } from '../../web-remote/src/core/deviceName'

const text = (s: string): Uint8Array => new TextEncoder().encode(s)

describe('base64url', () => {
  it('round trips every length, with no padding and only url-safe characters', () => {
    for (let n = 0; n < 40; n++) {
      const bytes = new Uint8Array(n).map((_, i) => (i * 37 + n * 11) & 0xff)
      const encoded = base64urlEncode(bytes)
      expect(encoded).toMatch(/^[A-Za-z0-9_-]*$/)
      expect(Array.from(base64urlDecode(encoded) ?? [])).toEqual(Array.from(bytes))
    }
  })

  it('uses - and _ where base64 uses + and /', () => {
    expect(base64urlEncode(new Uint8Array([0xfb, 0xff, 0xbf]))).toBe('-_-_')
  })

  it('matches the standard test vectors', () => {
    expect(base64urlEncode(text('f'))).toBe('Zg')
    expect(base64urlEncode(text('fo'))).toBe('Zm8')
    expect(base64urlEncode(text('foo'))).toBe('Zm9v')
    expect(new TextDecoder().decode(base64urlDecode('Zm9vYg') ?? new Uint8Array())).toBe('foob')
  })

  it('refuses text that is not base64url', () => {
    expect(base64urlDecode('')).toBeNull()
    expect(base64urlDecode('Zm9v+')).toBeNull()
    expect(base64urlDecode('Zm9v/')).toBeNull()
    expect(base64urlDecode('Zg==')).toBeNull()
    expect(base64urlDecode('Zm 9v')).toBeNull()
  })

  it('refuses a length that no byte string can encode to', () => {
    expect(base64urlDecode('Z')).toBeNull()
    expect(base64urlDecode('Zm9vY')).toBeNull()
  })
})

const GOOD = {
  v: 1,
  relayUrl: 'wss://relay.termpolis.com',
  pairingId: '0123456789abcdef0123456789abcdef',
  desktopPublicKey: '7b4e909bbe7ffe44c465a220037d608ee35897d31ef972f07f74892cb0f73f13',
  oneTimeSecret: 'aa'.repeat(32),
}
const code = (offer: unknown): string =>
  WEB_CODE_PREFIX + base64urlEncode(text(typeof offer === 'string' ? offer : JSON.stringify(offer)))

describe('parseWebCode', () => {
  it('accepts a code made from the five-field offer', () => {
    expect(parseWebCode(code(GOOD))).toEqual(GOOD)
  })

  it('ignores whitespace around it and inside it, as a wrapped chat message would add', () => {
    const c = code(GOOD)
    const wrapped = `  \n${c.slice(0, 30)}\r\n  ${c.slice(30, 90)}\t${c.slice(90)}\n`
    expect(parseWebCode(wrapped)).toEqual(GOOD)
  })

  it('refuses anything that is not a string', () => {
    expect(parseWebCode(undefined)).toBeNull()
    expect(parseWebCode(42)).toBeNull()
    expect(parseWebCode(null)).toBeNull()
  })

  it('refuses a paste longer than 4096 characters', () => {
    expect(parseWebCode(code(GOOD) + 'A'.repeat(4100))).toBeNull()
  })

  it('refuses other kinds of code: no prefix, a link code, a phone QR', () => {
    expect(parseWebCode(JSON.stringify(GOOD))).toBeNull()
    expect(parseWebCode('termpolis-link:' + base64urlEncode(text(JSON.stringify(GOOD))))).toBeNull()
    expect(parseWebCode(base64urlEncode(text(JSON.stringify(GOOD))))).toBeNull()
    expect(parseWebCode('')).toBeNull()
  })

  it('refuses a body that is not base64url', () => {
    expect(parseWebCode(WEB_CODE_PREFIX + 'not*base64')).toBeNull()
    expect(parseWebCode(WEB_CODE_PREFIX)).toBeNull()
  })

  it('refuses a body that decodes to bytes that are not valid UTF-8', () => {
    expect(parseWebCode(WEB_CODE_PREFIX + base64urlEncode(new Uint8Array([0xff, 0xfe, 0xfd, 0xfc])))).toBeNull()
  })

  it('refuses JSON that is not the offer: wrong version, ws relay, bad hex, missing field, not JSON', () => {
    expect(parseWebCode(code({ ...GOOD, v: 2 }))).toBeNull()
    expect(parseWebCode(code({ ...GOOD, relayUrl: 'ws://relay.termpolis.com' }))).toBeNull()
    expect(parseWebCode(code({ ...GOOD, pairingId: 'xyz' }))).toBeNull()
    expect(parseWebCode(code({ ...GOOD, desktopPublicKey: 'AB'.repeat(32) }))).toBeNull()
    expect(parseWebCode(code({ ...GOOD, oneTimeSecret: 'aa'.repeat(31) }))).toBeNull()
    const missing: Record<string, unknown> = { ...GOOD }
    delete missing.oneTimeSecret
    expect(parseWebCode(code(missing))).toBeNull()
    expect(parseWebCode(code('{nope'))).toBeNull()
    expect(parseWebCode(code('[1,2]'))).toBeNull()
  })

  it('says the offer lives three minutes', () => {
    expect(WEB_OFFER_TTL_MS).toBe(180_000)
  })
})

describe('isAllowedRelay', () => {
  it('allows only wss on the Termpolis relay host with no port', () => {
    expect(ALLOWED_RELAY_HOST).toBe('relay.termpolis.com')
    expect(isAllowedRelay('wss://relay.termpolis.com')).toBe(true)
    expect(isAllowedRelay('wss://relay.termpolis.com/')).toBe(true)
    expect(isAllowedRelay('wss://relay.termpolis.com:8443')).toBe(false)
    expect(isAllowedRelay('ws://relay.termpolis.com')).toBe(false)
    expect(isAllowedRelay('wss://evil.example')).toBe(false)
    expect(isAllowedRelay('wss://relay.termpolis.com.evil.example')).toBe(false)
    expect(isAllowedRelay('not a url')).toBe(false)
  })
})

describe('checkNewPassphrase', () => {
  it('accepts a long enough passphrase that matches its confirmation', () => {
    expect(checkNewPassphrase('correct horse battery', 'correct horse battery')).toBeNull()
  })

  it('refuses a short one, counting characters not UTF-16 units', () => {
    expect(checkNewPassphrase('short', 'short')).toContain(String(MIN_PASSPHRASE_LENGTH))
    const faces = Array.from({ length: MIN_PASSPHRASE_LENGTH }, (_, i) => String.fromCodePoint(0x1f600 + i * 3))
    const emoji = faces.slice(0, -1).join('')
    expect(checkNewPassphrase(emoji, emoji)).toContain(String(MIN_PASSPHRASE_LENGTH))
    const enough = faces.join('')
    expect(checkNewPassphrase(enough, enough)).toBeNull()
  })

  it('refuses a confirmation that differs', () => {
    expect(checkNewPassphrase('a long enough one', 'a long enough two')).toContain('match')
  })
})

describe('agent status words', () => {
  it('uses the phone wording', () => {
    expect(statusLabel('waiting_for_input')).toBe('Waiting for you')
    expect(statusLabel('starting')).toBe('Starting')
    expect(statusLabel('thinking')).toBe('Thinking')
    expect(statusLabel('working')).toBe('Working')
    expect(statusLabel('idle')).toBe('Idle')
    expect(statusLabel('errored')).toBe('Error')
    expect(statusLabel('completed')).toBe('Done')
    expect(statusLabel('blocked')).toBe('Blocked')
  })

  it('flags the states that want the person', () => {
    expect(needsAttention('waiting_for_input')).toBe(true)
    expect(needsAttention('errored')).toBe(true)
    expect(needsAttention('blocked')).toBe(true)
    expect(needsAttention('working')).toBe(false)
    expect(needsAttention('idle')).toBe(false)
  })
})

describe('describeBrowser', () => {
  const cases: [string, string][] = [
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36', 'Chrome on Windows'],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36 Edg/126.0', 'Edge on Windows'],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36 OPR/110.0', 'Opera on Windows'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15', 'Safari on macOS'],
    ['Mozilla/5.0 (X11; Linux x86_64; rv:127.0) Gecko/20100101 Firefox/127.0', 'Firefox on Linux'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Version/17.5 Mobile/15E148 Safari/604.1', 'Safari on iOS'],
    ['Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36', 'Chrome on Android'],
    ['Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 Chrome/126.0 Safari/537.36', 'Chrome on ChromeOS'],
    ['SomethingElse/1.0', 'Browser on a computer'],
  ]
  for (const [ua, expected] of cases) {
    it(`names ${expected}`, () => {
      expect(describeBrowser(ua)).toBe(expected)
    })
  }
})
