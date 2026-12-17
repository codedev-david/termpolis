import { describe, it, expect } from 'vitest'
import { digitsToWords, isReadable, normalizeText, numberWords, ordinalWords } from '../../src/shared/voice/normalize'

describe('numberWords', () => {
  it.each([
    [0, 'zero'],
    [7, 'seven'],
    [13, 'thirteen'],
    [40, 'forty'],
    [42, 'forty two'],
    [100, 'one hundred'],
    [305, 'three hundred five'],
    [1204, 'one thousand two hundred four'],
    [20000, 'twenty thousand'],
    [3_000_007, 'three million seven'],
    [2_500_000_000, 'two billion five hundred million'],
  ])('%i is %s', (n, words) => {
    expect(numberWords(n)).toBe(words)
  })
})

describe('digitsToWords', () => {
  it('reads a four-digit year in pairs', () => {
    expect(digitsToWords('2026')).toBe('twenty twenty six')
    expect(digitsToWords('1999')).toBe('nineteen ninety nine')
    expect(digitsToWords('1905')).toBe('nineteen oh five')
    expect(digitsToWords('2100')).toBe('two thousand one hundred')
    expect(digitsToWords('1900')).toBe('nineteen hundred')
  })
  it('reads other numbers as quantities', () => {
    expect(digitsToWords('1024')).toBe('one thousand twenty four')
    expect(digitsToWords('0')).toBe('zero')
    expect(digitsToWords('12')).toBe('twelve')
  })
  it('reads a leading zero and a very long number digit by digit', () => {
    expect(digitsToWords('007')).toBe('zero zero seven')
    expect(digitsToWords('1234567890123')).toBe('one two three four five six seven eight nine zero one two three')
  })
})

describe('ordinalWords', () => {
  it.each([
    ['1', 'first'],
    ['2', 'second'],
    ['3', 'third'],
    ['4', 'fourth'],
    ['5', 'fifth'],
    ['8', 'eighth'],
    ['9', 'ninth'],
    ['12', 'twelfth'],
    ['20', 'twentieth'],
    ['21', 'twenty first'],
    ['100', 'one hundredth'],
  ])('%s is %s', (digits, words) => {
    expect(ordinalWords(digits)).toBe(words)
  })
})

describe('isReadable', () => {
  it('accepts English and accented Latin text', () => {
    expect(isReadable('Hello there.')).toBe(true)
    expect(isReadable('Un café, s’il vous plaît')).toBe(true)
  })
  it('refuses text with no letters or mostly another script', () => {
    expect(isReadable('')).toBe(false)
    expect(isReadable('1234 ... !!!')).toBe(false)
    expect(isReadable('こんにちは世界')).toBe(false)
    expect(isReadable('ok こんにちは世界、こんにちは')).toBe(false)
  })
  it('accepts a mix where Latin letters are at least half', () => {
    expect(isReadable('The word 日本 means Japan')).toBe(true)
  })
})

describe('normalizeText', () => {
  it('leaves plain sentences alone, with their punctuation', () => {
    expect(normalizeText("It works. Doesn't it?")).toBe("It works. Doesn't it?")
  })
  it('drops accents', () => {
    expect(normalizeText('café résumé')).toBe('cafe resume')
  })
  it('says a web address as its host', () => {
    expect(normalizeText('See https://example.com/docs/page?x=1 now.')).toBe('See example dot com now.')
  })
  it('says money, percentages and thousands', () => {
    expect(normalizeText('It costs $1,250.50 now')).toBe('It costs one thousand two hundred fifty point fifty dollars now')
    expect(normalizeText('50% of 12,000')).toBe('fifty percent of twelve thousand')
    expect(normalizeText('about 1,250 files')).toBe('about one thousand two hundred fifty files')
    expect(normalizeText('id 1,234,567,890,123,456 ok')).toMatch(/^id one two three/)
  })
  it('says versions and decimals with "point"', () => {
    expect(normalizeText('Version 2.0.1 is out.')).toBe('Version two point zero point one is out.')
    expect(normalizeText('about 3.5 seconds')).toBe('about three point five seconds')
  })
  it('says a dot inside a name, keeps one that ends a sentence', () => {
    expect(normalizeText('Open index.ts and run it.')).toBe('Open index dot ts and run it.')
  })
  it('says symbols as words', () => {
    expect(normalizeText('src/main & a=b, c<d, e>f @ #1 + 2')).toBe('src slash main and a equals b, c less than d, e greater than f at number one plus two')
    expect(normalizeText('C:\\temp')).toBe('C: backslash temp')
  })
  it('splits camelCase and PascalCase and separates letters from digits', () => {
    expect(normalizeText('speakAnswers')).toBe('speak Answers')
    expect(normalizeText('HTTPServer')).toBe('HTTP Server')
    expect(normalizeText('abc123def')).toBe('abc one hundred twenty three def')
  })
  it('reads ordinals and years', () => {
    expect(normalizeText('On the 21st of March 2026')).toBe('On the twenty first of March twenty twenty six')
    expect(normalizeText('the 3rd and 12th')).toBe('the third and twelfth')
  })
  it('turns brackets and dashes into pauses', () => {
    expect(normalizeText('one (two) three')).toBe('one, two, three')
    expect(normalizeText('a - b')).toBe('a, b')
    expect(normalizeText('a — b')).toBe('a, b')
  })
  it('drops other characters and quote marks around words, keeps inner apostrophes', () => {
    expect(normalizeText("she said 'hello' *loudly* `now`")).toBe('she said hello loudly now')
    expect(normalizeText("don't")).toBe("don't")
  })
  it('cleans up doubled punctuation and spacing', () => {
    expect(normalizeText('wait , what ?.. yes ;; ok')).toBe('wait, what? yes; ok')
    expect(normalizeText('a,b')).toBe('a, b')
  })
  it('gives nothing for nothing', () => {
    expect(normalizeText('   ')).toBe('')
    expect(normalizeText('日本語')).toBe('')
  })
})
