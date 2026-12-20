/** base64url (RFC 4648 section 5), written out rather than leaning on `atob`:
 *  the same function runs in the page, in Node tests and in the build, and the
 *  decoder has to refuse what it does not understand instead of skipping it. */
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
const CHARSET_RE = /^[A-Za-z0-9_-]+$/

const LOOKUP: Record<string, number> = {}
for (let i = 0; i < ALPHABET.length; i++) LOOKUP[ALPHABET.charAt(i)] = i

/** Unpadded base64url of `bytes`. */
export function base64urlEncode(bytes: Uint8Array): string {
  let out = ''
  let acc = 0
  let bits = 0
  for (const byte of bytes) {
    acc = (acc << 8) | byte
    bits += 8
    while (bits >= 6) {
      bits -= 6
      out += ALPHABET.charAt((acc >> bits) & 63)
    }
    acc &= (1 << bits) - 1
  }
  if (bits > 0) out += ALPHABET.charAt((acc << (6 - bits)) & 63)
  return out
}

/** The bytes behind `text`, or null when it is not base64url. The charset is
 *  checked first, and padding is refused: the desktop never writes any. */
export function base64urlDecode(text: string): Uint8Array | null {
  if (!CHARSET_RE.test(text)) return null
  // One leftover character carries six bits, which is not a whole byte.
  if (text.length % 4 === 1) return null
  const out = new Uint8Array(Math.floor((text.length * 3) / 4))
  let acc = 0
  let bits = 0
  let at = 0
  for (let i = 0; i < text.length; i++) {
    acc = (acc << 6) | (LOOKUP[text.charAt(i)] as number)
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out[at++] = (acc >> bits) & 0xff
      acc &= (1 << bits) - 1
    }
  }
  return out
}
