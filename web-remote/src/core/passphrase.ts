import { WORDLIST } from './wordlist'

/** The shortest passphrase that can lock the keys held in this browser. The
 *  passphrase is the only thing between a copy of the browser's storage and the
 *  pairing keys, and the key stretching only slows guessing. Eight characters,
 *  digits alone included, is the floor David chose (2026-12-21) so a PIN-like
 *  passphrase is possible: under Argon2id at 64 MiB, eight random digits hold out
 *  for hours to days against one graphics card with a copy of the
 *  vault. The strength hint says so for anything shorter than
 *  `RECOMMENDED_PASSPHRASE_LENGTH`, and the page can make five random words. */
export const MIN_PASSPHRASE_LENGTH = 8

/** The length the hint stops calling a passphrase short. */
export const RECOMMENDED_PASSPHRASE_LENGTH = 12

/** Words per generated passphrase. Five from a list of about 1,400 is about 52
 *  bits: out of reach of a guesser who has a copy of the vault and a fast
 *  graphics card for years, and still five words a person can read out. */
export const GENERATED_WORDS = 5

/** The commonest passphrases and passwords that are long enough to pass the
 *  length rule, written in the plain form `plain()` reduces everything to. A
 *  short list on purpose: it catches the guesses that come first, and the length
 *  rule and the hint carry the rest. */
const COMMON = new Set([
  'password',
  'password1',
  'password12',
  'password123',
  'passw0rd',
  'iloveyou',
  'iloveyou1',
  'sunshine',
  'princess',
  'football',
  'baseball',
  'superman',
  'trustno1',
  'letmein1',
  'welcome1',
  'welcome123',
  'changeme',
  'abc12345',
  'abcd1234',
  'admin123',
  'admin1234',
  'qwerty12',
  'qwerty123',
  '1qaz2wsx',
  '11223344',
  '12344321',
  '11112222',
  'termpolis',
  'termpolis1',
  'termpolis123',
  'passwordpassword',
  'password1234',
  'password12345',
  'password123456',
  'password123456789',
  'passw0rdpassw0rd',
  'p4ssw0rdp4ssw0rd',
  'iloveyouiloveyou',
  'iloveyou1234',
  'iloveyou123456',
  'letmeinletmein',
  'letmein123456',
  'welcome123456',
  'welcomewelcome',
  'administrator',
  'administrator1',
  'administrator123',
  'adminadminadmin',
  'qwertyuiop12',
  'qwerty123456',
  'qwertyqwerty',
  'qwertyuiopasdf',
  'qwertyuiopasdfghjkl',
  'asdfghjkl1234',
  'zxcvbnmasdfgh',
  '1q2w3e4r5t6y',
  '1q2w3e4r5t6y7u',
  '1qaz2wsx3edc',
  '1qaz2wsx3edc4rfv',
  'q1w2e3r4t5y6',
  'abc123abc123',
  'abcd1234abcd',
  'trustno1trustno1',
  'monkeymonkey',
  'dragondragon',
  'footballfootball',
  'baseballbaseball',
  'superman123456',
  'changemechangeme',
  'changeme1234',
  'changeme123456',
  'correcthorsebatterystaple',
  'thequickbrownfox',
  'thequickbrownfoxjumpsoverthelazydog',
  'mypassphrase',
  'mypassword1234',
  'mypassword123',
  'mysecretpassword',
  'thisismypassword',
  'thisismypassphrase',
  'thisisapassword',
  'thisisapassphrase',
  'termpolis12345',
  'termpolisremote',
  'termpolis1234',
  'termpolistermpolis',
])

/** Runs a keyboard or the alphabet follows, for the "this is a sequence" check.
 *  The digit and letter runs are doubled so a run may wrap past 9 to 0 or z to a. */
const RUNS = [
  'abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz',
  '12345678901234567890',
  'qwertyuiopasdfghjklzxcvbnm',
  'qazwsxedcrfvtgbyhnujmikolp',
  '1q2w3e4r5t6y7u8i9o0p',
  'q1w2e3r4t5y6u7i8o9p0',
]

/** Lower case, with everything that is not a letter or a digit taken out, so
 *  "Pass Word-1234" and "password1234" read the same. */
function plain(passphrase: string): string {
  return passphrase.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
}

function isAllSame(text: string): boolean {
  const chars = [...text]
  return chars.length > 1 && chars.every((c) => c === chars[0])
}

/** One short unit, repeated: "abcabcabcabc", "1212121212121". */
function isRepeatedUnit(text: string): boolean {
  const chars = [...text]
  for (let unit = 1; unit <= 4; unit += 1) {
    if (chars.length < unit * 3) break
    if (chars.every((c, i) => c === chars[i % unit])) return true
  }
  return false
}

/** Every letter one more or one less than the last ("abcdefghijkl", "987654321098"). */
function isStepSequence(text: string): boolean {
  const codes = [...text].map((c) => c.codePointAt(0) as number)
  if (codes.length < 4) return false
  const step = (codes[1] as number) - (codes[0] as number)
  if (step !== 1 && step !== -1) return false
  return codes.every((c, i) => i === 0 || c - (codes[i - 1] as number) === step)
}

function isKeyboardRun(text: string): boolean {
  if (text.length < 6) return false
  return RUNS.some((run) => run.includes(text) || [...run].reverse().join('').includes(text))
}

/** Why this passphrase is too easy to guess, or null when it is not on the lists. */
export function weakReason(passphrase: string): string | null {
  // A passphrase of nothing but symbols or emoji has no letters to reduce to.
  const text = plain(passphrase) || passphrase.normalize('NFKC')
  if (COMMON.has(text)) return 'That is one of the most common passphrases. Choose something of your own.'
  if (isAllSame(text)) return 'That is one character repeated. Choose something of your own.'
  if (isRepeatedUnit(text)) return 'That is a short pattern repeated. Choose something of your own.'
  if (isStepSequence(text) || isKeyboardRun(text)) {
    return 'That is a run of keys in order, which is among the first things tried. Choose something of your own.'
  }
  return null
}

/** Why a new passphrase is not acceptable, or null when it is. */
export function checkNewPassphrase(passphrase: string, confirmation: string): string | null {
  if ([...passphrase].length < MIN_PASSPHRASE_LENGTH) {
    return `Use at least ${MIN_PASSPHRASE_LENGTH} characters. Five random words are safest, and the button below can make them for you.`
  }
  const weak = weakReason(passphrase)
  if (weak !== null) return weak
  if (passphrase !== confirmation) return 'The two passphrases do not match.'
  return null
}

export type StrengthLevel = 'empty' | 'weak' | 'fair' | 'good' | 'strong'

export interface Strength {
  level: StrengthLevel
  /** One plain sentence for the person typing. */
  text: string
}

/** A rough hint while someone types. It cannot know how a passphrase was chosen,
 *  so it looks only at what it can see: length, whether it is on the short list
 *  of things tried first, and how many separate words it holds. */
export function passphraseStrength(passphrase: string): Strength {
  const length = [...passphrase].length
  if (length === 0) return { level: 'empty', text: '' }
  if (length < MIN_PASSPHRASE_LENGTH) {
    return { level: 'weak', text: `Too short: ${length} of ${MIN_PASSPHRASE_LENGTH} characters.` }
  }
  if (weakReason(passphrase) !== null) {
    return { level: 'weak', text: 'Weak: this is among the first things anyone would try.' }
  }
  if (length < RECOMMENDED_PASSPHRASE_LENGTH) {
    return {
      level: 'fair',
      text: `Allowed, but short: anyone with a copy of this browser's data could guess it within hours or days. ${RECOMMENDED_PASSPHRASE_LENGTH} or more characters, or random words, are much safer.`,
    }
  }
  const words = passphrase.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3).length
  // Five words is what the page's own button makes, about 52 bits from the list
  // however few letters they have, so five short words are as strong as five long ones.
  if (words >= GENERATED_WORDS || (length >= 24 && words >= 4)) {
    return { level: 'strong', text: 'Strong, if you chose the words at random.' }
  }
  if (length >= 16) return { level: 'good', text: 'Good. More words make it stronger.' }
  return { level: 'fair', text: 'Fair. Add another word or two to make it stronger.' }
}

/** A random number below `bound`, with no lean towards any value. Takes a
 *  32-bit random number at a time and throws away the few that would make some
 *  results likelier than others (rejection sampling), instead of using a plain
 *  remainder, which favours the low values whenever `bound` does not divide 2^32. */
export function randomBelow(randomBytes: (n: number) => Uint8Array, bound: number): number {
  if (!Number.isInteger(bound) || bound < 1 || bound > 4294967296) throw new RangeError('bad bound')
  const span = 4294967296
  const limit = span - (span % bound)
  for (;;) {
    const b = randomBytes(4)
    const value = ((b[0] as number) * 16777216 + ((b[1] as number) << 16) + ((b[2] as number) << 8) + (b[3] as number))
    if (value < limit) return value % bound
  }
}

/** `GENERATED_WORDS` words chosen at random from the bundled list, joined with
 *  hyphens ("apple-river-stone-glow-mint"). `randomBytes` is
 *  crypto.getRandomValues in the page. */
export function generatePassphrase(randomBytes: (n: number) => Uint8Array): string {
  const words: string[] = []
  for (let i = 0; i < GENERATED_WORDS; i += 1) {
    words.push(WORDLIST[randomBelow(randomBytes, WORDLIST.length)] as string)
  }
  return words.join('-')
}
