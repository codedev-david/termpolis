// Letters to sounds, with licences that fit Termpolis. The Piper voice wants espeak-style IPA, but the phonemizer it
// is trained with (espeak-ng) is GPL-3.0 and Termpolis is Apache-2.0, so the sounds come from CMUdict (Carnegie
// Mellon, BSD-style licence, shipped with its notice) mapped to the same IPA style, with a small rule set for words the
// dictionary does not hold. Pure: the dictionary is passed in as a Map, nothing is read from disk here.

export type PronDict = ReadonlyMap<string, readonly string[]>

/** Parses cmudict.dict ("word P1 P2 ..."; later variants "word(2) ..." are ignored; the first reading wins). */
export function parseCmuDict(text: string): Map<string, string[]> {
  const dict = new Map<string, string[]>()
  for (const line of text.split('\n')) {
    const sp = line.indexOf(' ')
    if (sp <= 0 || line.charCodeAt(0) === 59) continue // a blank line or a ";;;" comment
    const word = line.slice(0, sp)
    if (word.endsWith(')') || dict.has(word)) continue
    dict.set(word, line.slice(sp + 1).trim().split(/\s+/))
  }
  return dict
}

const VOWEL_IPA: Record<string, string> = {
  AA: 'ɑː', AE: 'æ', AH: 'ʌ', AO: 'ɔː', AW: 'aʊ', AY: 'aɪ', EH: 'ɛ', ER: 'ɜː', EY: 'eɪ', IH: 'ɪ', IY: 'iː',
  OW: 'oʊ', OY: 'ɔɪ', UH: 'ʊ', UW: 'uː',
}
const CONSONANT_IPA: Record<string, string> = {
  B: 'b', CH: 'tʃ', D: 'd', DH: 'ð', F: 'f', G: 'ɡ', HH: 'h', JH: 'dʒ', K: 'k', L: 'l', M: 'm', N: 'n', NG: 'ŋ', P: 'p',
  R: 'ɹ', S: 's', SH: 'ʃ', T: 't', TH: 'θ', V: 'v', W: 'w', Y: 'j', Z: 'z', ZH: 'ʒ',
}

interface Phone { sym: string; stress: number; vowel: boolean }
const parsePhone = (p: string): Phone => {
  const m = /^([A-Z]+)([0-2])?$/.exec(p)
  const sym = m ? m[1] : p
  return { sym, stress: m && m[2] ? Number(m[2]) : 0, vowel: sym in VOWEL_IPA }
}

/** CMUdict phones (ARPAbet with stress digits) as espeak-style IPA, stress mark before its vowel. */
export function arpabetToIpa(phones: readonly string[]): string {
  const ps = phones.map(parsePhone)
  let out = ''
  for (let i = 0; i < ps.length; i++) {
    const p = ps[i]
    const prev = ps[i - 1]
    const next = ps[i + 1]
    if (!p.vowel) {
      // A t or d between a vowel and an unstressed vowel is a quick tap ("water", "city").
      const tap = (p.sym === 'T' || p.sym === 'D') && prev?.vowel && next?.vowel && next.stress === 0
      out += tap ? 'ɾ' : (CONSONANT_IPA[p.sym] ?? '')
      continue
    }
    const mark = p.stress === 1 ? 'ˈ' : p.stress === 2 ? 'ˌ' : ''
    let v = VOWEL_IPA[p.sym]
    if (p.sym === 'AH' && p.stress === 0) v = 'ə'
    else if (p.sym === 'ER' && p.stress === 0) v = 'ɚ'
    else if (p.sym === 'AO' && next?.sym === 'R') v = 'oː'
    else if (p.sym === 'IY' && p.stress === 0 && !next) v = 'i'
    else if (p.sym === 'IH' && p.stress === 0 && next && (next.sym === 'D' || next.sym === 'Z') && i + 2 === ps.length) v = 'ᵻ'
    out += mark + v
  }
  return out
}

/** Short words a speaker does not stress, as they are said in running speech. */
const FUNCTION_WORDS: Record<string, string> = {
  a: 'ɐ', an: 'ɐn', the: 'ðə', to: 'tə', of: 'ʌv', and: 'ænd', in: 'ɪn', is: 'ɪz', it: 'ɪt', its: 'ɪts', for: 'fɔːɹ',
  from: 'fɹʌm', you: 'juː', so: 'sˌoʊ', that: 'ðæt', at: 'æt', as: 'æz', are: 'ɑːɹ', was: 'wʌz', be: 'biː', or: 'ɔːɹ',
  your: 'jʊɹ', with: 'wɪð', on: 'ɑːn', this: 'ðɪs', if: 'ɪf', can: 'kæn', will: 'wɪl', do: 'duː', not: 'nɑːt',
}

const LETTER_NAMES: Record<string, string> = {
  a: 'eɪ', b: 'biː', c: 'siː', d: 'diː', e: 'iː', f: 'ɛf', g: 'dʒiː', h: 'eɪtʃ', i: 'aɪ', j: 'dʒeɪ', k: 'keɪ', l: 'ɛl',
  m: 'ɛm', n: 'ɛn', o: 'oʊ', p: 'piː', q: 'kjuː', r: 'ɑːɹ', s: 'ɛs', t: 'tiː', u: 'juː', v: 'viː', w: 'dʌbəljuː',
  x: 'ɛks', y: 'waɪ', z: 'ziː',
}
/** Each letter by its name, stressed: how an acronym or a word with no vowel is said ("api" is "eɪ piː aɪ"). */
export function spellWord(word: string): string {
  return [...word.toLowerCase()].filter((c) => c in LETTER_NAMES).map((c) => 'ˈ' + LETTER_NAMES[c]).join('')
}

// Simple spelling rules for a word the dictionary lacks: longest match first, one pass, no look-around.
const GRAPHEMES: Array<[string, string]> = [
  ['tch', 'tʃ'], ['igh', 'aɪ'], ['sch', 'sk'], ['tion', 'ʃən'], ['sion', 'ʒən'], ['ough', 'ʌf'],
  ['sh', 'ʃ'], ['ch', 'tʃ'], ['th', 'θ'], ['ph', 'f'], ['ck', 'k'], ['ng', 'ŋ'], ['qu', 'kw'], ['wh', 'w'], ['kn', 'n'],
  ['wr', 'ɹ'], ['gh', ''], ['ee', 'iː'], ['ea', 'iː'], ['oo', 'uː'], ['ai', 'eɪ'], ['ay', 'eɪ'], ['oa', 'oʊ'], ['ou', 'aʊ'],
  ['ow', 'oʊ'], ['oi', 'ɔɪ'], ['oy', 'ɔɪ'], ['au', 'ɔː'], ['aw', 'ɔː'], ['ie', 'iː'], ['er', 'ɚ'], ['ar', 'ɑːɹ'], ['or', 'ɔːɹ'],
  ['a', 'æ'], ['b', 'b'], ['c', 'k'], ['d', 'd'], ['e', 'ɛ'], ['f', 'f'], ['g', 'ɡ'], ['h', 'h'], ['i', 'ɪ'], ['j', 'dʒ'],
  ['k', 'k'], ['l', 'l'], ['m', 'm'], ['n', 'n'], ['o', 'ɑː'], ['p', 'p'], ['r', 'ɹ'], ['s', 's'], ['t', 't'], ['u', 'ʌ'],
  ['v', 'v'], ['w', 'w'], ['x', 'ks'], ['y', 'i'], ['z', 'z'],
]
const VOWEL_LETTERS = /[aeiouy]/

function graphemeWord(word: string): string {
  let out = ''
  let i = 0
  let stressed = false
  while (i < word.length) {
    // A trailing silent e is dropped ("name").
    if (word[i] === 'e' && i === word.length - 1 && i > 1 && VOWEL_LETTERS.test(word.slice(0, i))) break
    const hit = GRAPHEMES.find(([g]) => word.startsWith(g, i))
    if (!hit) { i++; continue }
    let sound = hit[1]
    if (!stressed && /[ɑæɛɪʌuoaɔəɚiː]/.test(sound)) { sound = 'ˈ' + sound; stressed = true }
    out += sound
    i += hit[0].length
  }
  return out
}

const VOICELESS_END = /[ptkfθ]$/
const SIBILANT_END = /(?:s|z|ʃ|ʒ|tʃ|dʒ)$/
const TD_END = /[td]$/

/** A word with a plain ending ("-s", "-ed", "-ing", "-ly") built from the dictionary reading of its base, or null. */
function suffixWord(word: string, dict: PronDict): string | null {
  const base = (b: string): string | null => {
    const ph = dict.get(b)
    return ph && b.length >= 2 ? arpabetToIpa(ph) : null
  }
  const tries: Array<[RegExp, string[], (b: string) => string | null, (ipa: string) => string]> = [
    [/ing$/, ['', 'e'], base, (b) => b + 'ɪŋ'],
    [/ly$/, [''], base, (b) => b + 'li'],
    [/ed$/, ['', 'e'], base, (b) => b + (TD_END.test(b) ? 'ɪd' : VOICELESS_END.test(b) ? 't' : 'd')],
    [/es$/, [''], base, (b) => b + 'ɪz'],
    [/s$/, [''], base, (b) => b + (SIBILANT_END.test(b) ? 'ɪz' : VOICELESS_END.test(b) ? 's' : 'z')],
  ]
  for (const [re, adds, lookup, build] of tries) {
    if (!re.test(word)) continue
    const stem = word.replace(re, '')
    for (const add of adds) {
      const ipa = lookup(stem + add)
      if (ipa) return build(ipa)
    }
  }
  return null
}

/** A word made of two dictionary words ("workflow"), each at least three letters, or null. */
function compoundWord(word: string, dict: PronDict): string | null {
  for (let i = word.length - 3; i >= 3; i--) {
    const a = dict.get(word.slice(0, i))
    const b = dict.get(word.slice(i))
    if (a && b) return arpabetToIpa(a) + arpabetToIpa(b)
  }
  return null
}

/** The sounds of one word (letters and inner apostrophes). `word` keeps its case so an acronym is spelled. */
export function wordToIpa(word: string, dict: PronDict): string {
  const w = word.toLowerCase()
  const fn = FUNCTION_WORDS[w]
  if (fn) return fn
  const ph = dict.get(w)
  if (ph) return arpabetToIpa(ph)
  if (word.length >= 2 && word === word.toUpperCase() && /^[A-Z]+$/.test(word)) return spellWord(w)
  if (!VOWEL_LETTERS.test(w)) return spellWord(w)
  return suffixWord(w, dict) ?? compoundWord(w, dict) ?? graphemeWord(w)
}

/** Splits text at sentence ends, keeping each end mark with its sentence: "Hi. Bye" is ["Hi.", "Bye"]. */
export function splitSentences(text: string): string[] {
  return (text.match(/[^.!?]+[.!?]*|[.!?]+/g) ?? []).map((s) => s.trim()).filter((s) => /[A-Za-z]/.test(s))
}

/** One sentence as IPA: words by `wordToIpa`, spaces between, the sentence's own punctuation kept for the voice's pauses. */
export function sentenceToIpa(sentence: string, dict: PronDict): string {
  const parts = sentence.match(/[A-Za-z]+(?:'[A-Za-z]+)*|[.,!?;:]/g) ?? []
  let out = ''
  for (const part of parts) {
    if (/^[.,!?;:]$/.test(part)) out += part
    else out += (out && !out.endsWith(' ') ? ' ' : '') + wordToIpa(part, dict)
  }
  return out
}

/** Piper's input ids for one or more sentences: ^ pad, each phoneme then pad, $ (symbols the voice lacks are skipped). */
export function phonemeIds(sentencesIpa: readonly string[], idMap: Readonly<Record<string, readonly number[]>>): number[] {
  const bos = idMap['^'] ?? [1]
  const eos = idMap.$ ?? [2]
  const pad = idMap._ ?? [0]
  const ids: number[] = []
  for (const ipa of sentencesIpa) {
    ids.push(...bos, ...pad)
    for (const ch of ipa) {
      const id = idMap[ch]
      if (id) ids.push(...id, ...pad)
    }
    ids.push(...eos)
  }
  return ids
}
