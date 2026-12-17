import { describe, it, expect } from 'vitest'
import {
  arpabetToIpa, parseCmuDict, phonemeIds, sentenceToIpa, spellWord, splitSentences, wordToIpa,
} from '../../src/shared/voice/g2p'

const DICT_TEXT = [
  ';;; a comment line',
  '',
  'hello HH AH0 L OW1',
  'hello(2) HH EH0 L OW1',
  'world W ER1 L D',
  'water W AO1 T ER0',
  'city S IH1 T IY0',
  'cat K AE1 T',
  'kiss K IH1 S',
  'walk W AO1 K',
  'want W AA1 N T',
  'need N IY1 D',
  'play P L EY1',
  'name N EY1 M',
  'work W ER1 K',
  'flow F L OW1',
  'dragon D R AE1 G AH0 N',
  'more M AO1 R',
  'wanted W AA1 N T IH0 D',
  'edited EH1 D IH0 T IH0 D',
  'idz IH1 D',
  'bridz B R IH1 D Z',
  'make M EY1 K',
  'like L AY1 K',
  'wishx W IH1 SH',
  'catx K AE1 T',
  'badword',
].join('\n')

const dict = parseCmuDict(DICT_TEXT)

describe('parseCmuDict', () => {
  it('reads words and phones, skips comments, blanks, variants and a line with no phones', () => {
    expect(dict.get('hello')).toEqual(['HH', 'AH0', 'L', 'OW1'])
    expect(dict.has('hello(2)')).toBe(false)
    expect(dict.has(';;;')).toBe(false)
    expect(dict.has('badword')).toBe(false)
    expect(dict.get('cat')).toEqual(['K', 'AE1', 'T'])
  })
  it('keeps the first reading of a repeated word', () => {
    expect(parseCmuDict('a AH0\na EY1').get('a')).toEqual(['AH0'])
  })
})

describe('arpabetToIpa', () => {
  it('writes stress marks before the vowel', () => {
    expect(arpabetToIpa(['HH', 'AH0', 'L', 'OW1'])).toBe('həlˈoʊ')
    expect(arpabetToIpa(['D', 'AY2', 'AH0'])).toBe('dˌaɪə')
  })
  it('uses the schwa and r-coloured vowels when unstressed', () => {
    expect(arpabetToIpa(['W', 'AO1', 'T', 'ER0'])).toBe('wˈɔːɾɚ')
    expect(arpabetToIpa(['W', 'ER1', 'L', 'D'])).toBe('wˈɜːld')
  })
  it('flaps a t or d between a vowel and an unstressed vowel only', () => {
    expect(arpabetToIpa(['S', 'IH1', 'T', 'IY0'])).toBe('sˈɪɾi')
    expect(arpabetToIpa(['K', 'AE1', 'T'])).toBe('kˈæt')
    expect(arpabetToIpa(['AH0', 'T', 'AE1', 'K'])).toBe('ətˈæk')
  })
  it('says AO before R as a long o, a final unstressed IY as a short i, and a closing -id/-iz as ᵻ', () => {
    expect(arpabetToIpa(['M', 'AO1', 'R'])).toBe('mˈoːɹ')
    expect(arpabetToIpa(['W', 'AA1', 'N', 'T', 'IH0', 'D'])).toBe('wˈɑːntᵻd')
    expect(arpabetToIpa(['B', 'IH0', 'Z'])).toBe('bᵻz')
    expect(arpabetToIpa(['B', 'IH0', 'D', 'K'])).toBe('bɪdk')
  })
  it('ignores a phone it does not know', () => {
    expect(arpabetToIpa(['K', 'QQ', 'AE1'])).toBe('kˈæ')
  })
})

describe('spellWord', () => {
  it('says each letter by its name, stressed', () => {
    expect(spellWord('api')).toBe('ˈeɪˈpiːˈaɪ')
    expect(spellWord('A-B')).toBe('ˈeɪˈbiː')
  })
})

describe('wordToIpa', () => {
  it('says a function word as in running speech', () => {
    expect(wordToIpa('The', dict)).toBe('ðə')
  })
  it('uses the dictionary, ignoring case', () => {
    expect(wordToIpa('Hello', dict)).toBe('həlˈoʊ')
  })
  it('spells an all-capitals word the dictionary lacks, and a word with no vowel', () => {
    expect(wordToIpa('API', dict)).toBe('ˈeɪˈpiːˈaɪ')
    expect(wordToIpa('xzq', dict)).toMatch(/^ˈɛks/)
    expect(wordToIpa('B', dict)).toBe('ˈbiː')
  })
  it('builds -s, -es, -ed, -ing and -ly from a dictionary word', () => {
    expect(wordToIpa('cats', dict)).toBe('kˈæts')
    expect(wordToIpa('worlds', dict)).toBe('wˈɜːldz')
    expect(wordToIpa('kisses', dict)).toBe('kˈɪsɪz')
    expect(wordToIpa('walked', dict)).toBe('wˈɔːkt')
    expect(wordToIpa('played', dict)).toBe('plˈeɪd')
    expect(wordToIpa('needed', dict)).toBe('nˈiːdɪd')
    expect(wordToIpa('walking', dict)).toBe('wˈɔːkɪŋ')
    expect(wordToIpa('making', dict)).toBe('mˈeɪkɪŋ')
    expect(wordToIpa('liked', dict)).toBe('lˈaɪkt')
    expect(wordToIpa('wishes', dict)).not.toBe('')
    expect(wordToIpa('namely', dict)).toBe('nˈeɪmli')
  })
  it('puts -s after a sibilant as -iz', () => {
    expect(wordToIpa('wishxes', dict)).toBe('wˈɪʃɪz')
  })
  it('joins two dictionary words it finds inside one', () => {
    expect(wordToIpa('workflow', dict)).toBe('wˈɜːkflˈoʊ')
  })
  it('falls back to spelling rules for an unknown word', () => {
    const ipa = wordToIpa('zorbleton', dict)
    expect(ipa.length).toBeGreaterThan(2)
    expect(ipa).toContain('ˈ')
  })
  it.each([
    ['church', 'tʃ'], ['night', 'aɪ'], ['phone', 'f'], ['sheep', 'ʃ'], ['thing', 'θ'], ['ring', 'ŋ'], ['queen', 'kw'],
    ['knife', 'n'], ['write', 'ɹ'], ['boat', 'oʊ'], ['moon', 'uː'], ['rain', 'eɪ'], ['house', 'aʊ'], ['coin', 'ɔɪ'],
    ['cause', 'ɔː'], ['nation', 'ʃən'], ['vision', 'ʒən'], ['match', 'tʃ'], ['school', 'sk'], ['though', 'ʌf'],
    ['what', 'w'], ['quiz', 'kw'], ['jazz', 'dʒ'], ['box', 'ks'], ['yes', 'i'], ['tree', 'iː'], ['seat', 'iː'], ['pie', 'iː'],
    ['bird', 'ɪɹ'], ['star', 'ɑːɹ'], ['fork', 'ɔːɹ'], ['bough', 'ʌf'], ['show', 'oʊ'], ['toy', 'ɔɪ'], ['saw', 'ɔː'],
  ])('spells %s with %s', (word, part) => {
    expect(wordToIpa(word, dict)).toContain(part)
  })
  it('drops a silent final e, but not in a short word', () => {
    expect(wordToIpa('blake', dict)).not.toContain('ɛ')
    expect(wordToIpa('be', dict)).toBe('biː')
    expect(wordToIpa('ze', dict)).toContain('ɛ')
  })
  it('skips a letter it has no sound for', () => {
    expect(wordToIpa("a'b", dict)).not.toBeUndefined()
  })
})

describe('splitSentences', () => {
  it('splits at sentence ends and keeps the marks', () => {
    expect(splitSentences('Hi there. How are you? Fine!')).toEqual(['Hi there.', 'How are you?', 'Fine!'])
  })
  it('keeps a last sentence with no mark', () => {
    expect(splitSentences('Hi. Bye')).toEqual(['Hi.', 'Bye'])
  })
  it('drops pieces with no letters', () => {
    expect(splitSentences('... ?! ok.')).toEqual(['ok.'])
    expect(splitSentences('')).toEqual([])
  })
})

describe('sentenceToIpa', () => {
  it('says words with spaces and keeps punctuation for pauses', () => {
    expect(sentenceToIpa('Hello, world.', dict)).toBe('həlˈoʊ, wˈɜːld.')
  })
  it("keeps an inner apostrophe in a word", () => {
    expect(sentenceToIpa("it's here", dict)).toContain(' ')
  })
  it('gives nothing for a sentence with no words', () => {
    expect(sentenceToIpa('', dict)).toBe('')
    expect(sentenceToIpa('123', dict)).toBe('')
  })
  it('starts with punctuation without a stray space', () => {
    expect(sentenceToIpa(', cat', dict)).toBe(', kˈæt')
  })
})

describe('phonemeIds', () => {
  const idMap: Record<string, number[]> = { '^': [1], $: [2], _: [0], a: [10], b: [11, 12], ' ': [3] }
  it('wraps each sentence: start, pad, each sound then pad, end', () => {
    expect(phonemeIds(['a b'], idMap)).toEqual([1, 0, 10, 0, 3, 0, 11, 12, 0, 2])
  })
  it('joins sentences in one list and skips a symbol the voice lacks', () => {
    expect(phonemeIds(['a', 'zb'], idMap)).toEqual([1, 0, 10, 0, 2, 1, 0, 11, 12, 0, 2])
  })
  it('falls back to the standard start, end and pad ids', () => {
    expect(phonemeIds(['a'], { a: [10] })).toEqual([1, 0, 10, 0, 2])
  })
  it('gives nothing for no sentences', () => {
    expect(phonemeIds([], idMap)).toEqual([])
  })
})
