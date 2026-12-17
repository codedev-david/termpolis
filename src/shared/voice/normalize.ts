// The words a voice reads. An answer's text holds numbers, paths, code words and symbols that a voice cannot say as
// they are; this turns them into plain words (numbers spelled out, a dot said as "dot", camelCase split) and leaves
// the punctuation that gives the voice its pauses (. , ! ? ; :). Pure: no I/O, no clock. Used by the voice host.

const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
  'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen']
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety']
const SCALES: Array<[number, string]> = [[1e9, 'billion'], [1e6, 'million'], [1e3, 'thousand']]
/** Digit strings longer than this are read digit by digit (a phone number, a hash), never as a quantity. */
const MAX_QUANTITY_DIGITS = 12

const below100 = (n: number): string => (n < 20 ? ONES[n] : TENS[Math.floor(n / 10)] + (n % 10 ? ' ' + ONES[n % 10] : ''))
const below1000 = (n: number): string => {
  const h = Math.floor(n / 100)
  const r = n % 100
  return [h ? ONES[h] + ' hundred' : '', r ? below100(r) : ''].filter(Boolean).join(' ')
}

/** A whole number (0 up to a trillion, not included) in words: 1204 is "one thousand two hundred four". */
export function numberWords(n: number): string {
  if (n < 1000) return n === 0 ? 'zero' : below1000(n)
  const parts: string[] = []
  let rest = n
  for (const [size, name] of SCALES) {
    const k = Math.floor(rest / size)
    if (k > 0) { parts.push(below1000(k) + ' ' + name); rest -= k * size }
  }
  if (rest > 0) parts.push(below1000(rest))
  return parts.join(' ')
}

/** Each digit as a word: "007" is "zero zero seven". */
const digitWords = (digits: string): string => [...digits].map((d) => ONES[Number(d)]).join(' ')

/** A year read in pairs ("twenty twenty six"), for 1100-1999 and 2010-2099; any other number is null. */
function yearWords(n: number): string | null {
  if (!((n >= 1100 && n <= 1999) || (n >= 2010 && n <= 2099))) return null
  const hi = Math.floor(n / 100)
  const lo = n % 100
  return below100(hi) + ' ' + (lo === 0 ? 'hundred' : lo < 10 ? 'oh ' + ONES[lo] : below100(lo))
}

/** A string of digits as the words a person says for it. */
export function digitsToWords(digits: string): string {
  if (digits.length > MAX_QUANTITY_DIGITS || (digits.length > 1 && digits.startsWith('0'))) return digitWords(digits)
  const n = Number(digits)
  return (digits.length === 4 ? yearWords(n) : null) ?? numberWords(n)
}

const ORDINAL_WORD: Record<string, string> = { one: 'first', two: 'second', three: 'third', five: 'fifth', eight: 'eighth', nine: 'ninth', twelve: 'twelfth' }
/** "21" as "twenty first": the cardinal's last word turned into its ordinal. */
export function ordinalWords(digits: string): string {
  const words = digitsToWords(digits).split(' ')
  const last = words[words.length - 1]
  words[words.length - 1] = ORDINAL_WORD[last] ?? (last.endsWith('y') ? last.slice(0, -1) + 'ieth' : last + 'th')
  return words.join(' ')
}

/** A host name's dots said as "dot": the part of a web address that is worth hearing. */
function urlWords(url: string): string {
  const host = url.replace(/^[a-z]+:\/\//i, '').split(/[/?#]/)[0]
  return host.replace(/\./g, ' dot ')
}

/** Latin letters kept, accents dropped (é is e); any other script is removed, since this voice does not read it. */
const plainLetters = (s: string): string => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '')

/** Whether this voice can read the text: it holds Latin words, and they are most of its letters (else the OS voice reads it). */
export function isReadable(text: string): boolean {
  const letters = text.match(/\p{L}/gu) ?? []
  if (letters.length === 0) return false
  const latin = plainLetters(text).match(/[A-Za-z]/g) ?? []
  return latin.length * 2 >= letters.length
}

/** The text as plain words with its sentence punctuation kept, ready for the phonemizer. */
export function normalizeText(text: string): string {
  let t = plainLetters(text)
  t = t.replace(/\bhttps?:\/\/[^\s)]+/gi, (u) => ' ' + urlWords(u) + ' ')
  // Money, then versions and decimals ("2.0.1" is "two point zero point one").
  t = t.replace(/\$(\d[\d,]*(?:\.\d+)?)/g, (_, n: string) => n + ' dollars')
  // A number with thousands commas is said as a quantity, never as a year ("1,250" is not "twelve fifty").
  t = t.replace(/\d{1,3}(?:,\d{3})+(?:\.\d+)?/g, (v) => {
    const [whole, frac] = v.replace(/,/g, '').split('.')
    const words = whole.length > MAX_QUANTITY_DIGITS ? digitWords(whole) : numberWords(Number(whole))
    return frac === undefined ? words : words + ' point ' + digitsToWords(frac)
  })
  // Versions and decimals ("2.0.1" is "two point zero point one").
  t = t.replace(/\d+(?:\.\d+)+/g, (v) => v.split('.').map((p) => digitsToWords(p)).join(' point '))
  // A dot inside a name ("index.ts") is said; a dot that ends a sentence stays.
  t = t.replace(/(?<=[A-Za-z0-9])\.(?=[A-Za-z])/g, ' dot ')
  t = t.replace(/\//g, ' slash ').replace(/\\/g, ' backslash ')
  t = t.replace(/&/g, ' and ').replace(/%/g, ' percent ').replace(/\+/g, ' plus ').replace(/=+/g, ' equals ')
  t = t.replace(/</g, ' less than ').replace(/>/g, ' greater than ').replace(/@/g, ' at ').replace(/#/g, ' number ')
  // camelCase and PascalCase split into words; a letter and a digit that touch are two words.
  t = t.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
  t = t.replace(/(\d+)(st|nd|rd|th)\b/gi, (_, n: string) => ordinalWords(n) + ' ')
  t = t.replace(/([A-Za-z])(\d)/g, '$1 $2').replace(/(\d)([A-Za-z])/g, '$1 $2')
  t = t.replace(/\d+/g, (d) => digitsToWords(d))
  // Brackets and dashes become a short pause; anything else that is not a letter, an apostrophe or sentence punctuation, a space.
  t = t.replace(/[()[\]{}]|\s[-\u2013\u2014]+\s|\u2014/g, ', ')
  t = t.replace(/[^A-Za-z'.,!?;:\s]/g, ' ')
  // An apostrophe is kept only inside a word ("don't"); a quote mark around one is dropped.
  t = t.replace(/(^|[^A-Za-z])'+|'+(?=[^A-Za-z]|$)/g, '$1 ')
  t = t.replace(/\s+([.,!?;:])/g, '$1').replace(/([.,!?;:])(?:\s*[.,;:])+/g, '$1').replace(/([.,!?;:])(?=[A-Za-z])/g, '$1 ')
  return t.replace(/\s+/g, ' ').trim()
}
