// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  checkNewPassphrase,
  generatePassphrase,
  GENERATED_WORDS,
  MIN_PASSPHRASE_LENGTH,
  RECOMMENDED_PASSPHRASE_LENGTH,
  passphraseStrength,
  randomBelow,
  weakReason,
} from '../../web-remote/src/core/passphrase'
import { WORDLIST } from '../../web-remote/src/core/wordlist'

/** A source of "random" bytes that plays back the 32-bit numbers it is given. */
function playback(values: number[]): (n: number) => Uint8Array {
  let at = 0
  return (n) => {
    expect(n).toBe(4)
    const v = values[at]
    at += 1
    if (v === undefined) throw new Error('ran out of numbers')
    return Uint8Array.from([(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255])
  }
}

describe('the length rule', () => {
  it('asks for at least 8 characters', () => {
    expect(MIN_PASSPHRASE_LENGTH).toBe(8)
    expect(RECOMMENDED_PASSPHRASE_LENGTH).toBe(12)
    expect(checkNewPassphrase('sevench', 'sevench')).toContain('8')
    expect(checkNewPassphrase('eightch!', 'eightch!')).toBeNull()
    expect(checkNewPassphrase('tenletters', 'tenletters')).toBeNull()
  })

  it('takes digits alone, as long as they are not a run or a repeat', () => {
    expect(checkNewPassphrase('83920174', '83920174')).toBeNull()
    expect(checkNewPassphrase('4071936285', '4071936285')).toBeNull()
    expect(checkNewPassphrase('8392017', '8392017')).toContain('8')
    for (const easy of ['12345678', '87654321', '11111111', '12121212', '11223344', '12344321']) {
      expect(checkNewPassphrase(easy, easy), easy).not.toBeNull()
    }
  })

  it('refuses the commonest eight-character passwords', () => {
    for (const common of ['password', 'Password1', 'iloveyou', 'sunshine', 'abc12345', 'qwerty12', 'termpolis']) {
      expect(checkNewPassphrase(common, common), common).toContain('common')
    }
  })
})

describe('refusing the commonest, same and sequential passphrases', () => {
  it.each([
    'password1234',
    'Password-1234',
    'pass word pass word',
    'iloveyouiloveyou',
    'correct horse battery staple',
    'qwertyuiop12',
    '1q2w3e4r5t6y',
  ])('refuses the common one %s', (text) => {
    expect(checkNewPassphrase(text, text)).toContain('common')
  })

  it.each(['aaaaaaaaaaaa', '111111111111', ' '.repeat(13), '\u{1F600}'.repeat(12)])(
    'refuses a single repeated character (%#)',
    (text) => {
      expect(weakReason(text)).not.toBeNull()
      expect(checkNewPassphrase(text, text)).not.toBeNull()
    },
  )

  it('refuses a short pattern repeated', () => {
    expect(weakReason('abcabcabcabc')).toContain('pattern')
    expect(weakReason('12121212121212')).toContain('pattern')
    expect(weakReason('xyxyxyxyxyxy')).toContain('pattern')
  })

  it('refuses runs of keys in order, up or down, and across a wrap', () => {
    for (const run of ['abcdefghijkl', 'lkjihgfedcba', '123456789012', '9876543210987', 'qwertyuiopas', 'asdfghjklzxc']) {
      expect(weakReason(run), run).toContain('in order')
    }
    // Any single step sequence, outside the lists too.
    expect(weakReason('\u0430\u0431\u0432\u0433\u0434\u0435\u0436\u0437\u0438\u0439\u043a\u043b')).not.toBeNull()
  })

  it('lets ordinary words through', () => {
    for (const ok of ['correct horse battery', 'blue-river-stone-glow-mint', 'My dog Rex eats 3 apples', 'abcde fghij klmno xyz']) {
      expect(weakReason(ok), ok).toBeNull()
    }
  })

  it('checks the lists before it checks the confirmation', () => {
    expect(checkNewPassphrase('password1234', 'something else')).toContain('common')
    expect(checkNewPassphrase('blue river stone glow', 'blue river stone')).toContain('match')
  })
})

describe('the strength hint', () => {
  it('says nothing for nothing, and how far short a short one falls', () => {
    expect(passphraseStrength('')).toEqual({ level: 'empty', text: '' })
    expect(passphraseStrength('abc')).toEqual({ level: 'weak', text: 'Too short: 3 of 8 characters.' })
  })

  it('allows 8 to 11 characters but says plainly that they are short', () => {
    for (const short of ['83920174', 'blue fox 7', 'river-stone']) {
      const hint = passphraseStrength(short)
      expect(hint.level, short).toBe('fair')
      expect(hint.text, short).toContain('short')
      expect(hint.text, short).toContain('12')
    }
    expect(passphraseStrength('12345678').level).toBe('weak')
  })

  it('calls a listed passphrase weak even when it is long enough', () => {
    expect(passphraseStrength('password1234').level).toBe('weak')
    expect(passphraseStrength('aaaaaaaaaaaaaaaaaaaaaaaa').level).toBe('weak')
  })

  it('grades the rest by length and by how many words it holds', () => {
    expect(passphraseStrength('my dog is rex').level).toBe('fair')
    expect(passphraseStrength('my dog is called rex').level).toBe('good')
    expect(passphraseStrength('blue-river-stone-glow-mint').level).toBe('strong')
    // Five short words, as the button can make them (19 characters): strong all the same.
    expect(passphraseStrength('ant-bee-cow-dog-elk').level).toBe('strong')
    // Four short words stay good.
    expect(passphraseStrength('ant-bee-cow-dog-x').level).toBe('good')
    // Long, but one word: not called strong.
    expect(passphraseStrength('supercalifragilisticexpialidocious').level).toBe('good')
  })
})

describe('the word list', () => {
  it('holds plain lowercase words, no two alike, enough for five to carry about 50 bits', () => {
    expect(new Set(WORDLIST).size).toBe(WORDLIST.length)
    for (const word of WORDLIST) expect(word).toMatch(/^[a-z]{3,8}$/)
    expect(WORDLIST.length).toBeGreaterThanOrEqual(1024)
    expect(GENERATED_WORDS * Math.log2(WORDLIST.length)).toBeGreaterThan(50)
  })
})

describe('randomBelow', () => {
  it('maps a number below the limit to its remainder', () => {
    expect(randomBelow(playback([0]), 10)).toBe(0)
    expect(randomBelow(playback([4294967289]), 10)).toBe(9)
    expect(randomBelow(playback([7]), 1)).toBe(0)
  })

  it('throws away the numbers that would favour the low results, and draws again', () => {
    // 2^32 = 4294967296; with bound 10 the usable span ends at 4294967290.
    const bound = 10
    const limit = 4294967296 - (4294967296 % bound)
    expect(limit).toBe(4294967290)
    expect(randomBelow(playback([limit - 1]), bound)).toBe((limit - 1) % bound)
    // The six numbers from 4294967290 up are refused; the next draw is used.
    expect(randomBelow(playback([limit, 4294967295, 12345]), bound)).toBe(5)
  })

  it('is uniform over a full sweep of one cycle', () => {
    const counts = new Array<number>(7).fill(0)
    const bound = 7
    for (let v = 0; v < 700; v += 1) counts[randomBelow(playback([v]), bound)] += 1
    expect(counts).toEqual(new Array<number>(7).fill(100))
  })

  it('refuses a bound it cannot serve', () => {
    for (const bad of [0, -1, 1.5, 4294967297]) {
      expect(() => randomBelow(playback([0]), bad)).toThrow(RangeError)
    }
  })
})

describe('generatePassphrase', () => {
  it('joins five words from the list with hyphens, one draw each', () => {
    const picks = [0, 1, WORDLIST.length - 1, WORDLIST.length, 12345]
    const out = generatePassphrase(playback(picks))
    expect(out.split('-')).toEqual(picks.map((v) => WORDLIST[v % WORDLIST.length]))
    expect(out.split('-')).toHaveLength(GENERATED_WORDS)
  })

  it('is acceptable to the page, and reads as strong', () => {
    const real = (n: number): Uint8Array => crypto.getRandomValues(new Uint8Array(n))
    for (let i = 0; i < 20; i += 1) {
      const text = generatePassphrase(real)
      expect(checkNewPassphrase(text, text)).toBeNull()
      expect(passphraseStrength(text).level).toBe('strong')
    }
  })

  it('differs from one call to the next', () => {
    const real = (n: number): Uint8Array => crypto.getRandomValues(new Uint8Array(n))
    expect(generatePassphrase(real)).not.toBe(generatePassphrase(real))
  })
})
