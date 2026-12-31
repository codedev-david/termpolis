// Database and web calls made inside a loop, read from one file's text (bottleneck view design, check 1). A reader of
// shapes, not a parser: it can miss a call and it can name one that is fine, which is why the pane says "possible".
// One pass over the text whatever it holds. Pure: runs in the world's utility process beside the boundary detectors.

export interface LoopCall {
  kind: 'database' | 'web'
  /** The call as written, without its arguments: `db.query`. */
  call: string
  /** 1-based line of the call, and of the nearest loop around it. */
  line: number
  loopLine: number
  /** Set when the loop calls a function of this file that makes the call: the line it is made on. */
  via?: number
}

/** The most kept for one file. */
export const MAX_LOOP_CALLS = 20

const WEB = new RegExp(
  [
    String.raw`(?<![\w.$])fetch`,
    String.raw`\baxios(?:\.\w{1,20})?`,
    String.raw`\bhttps?\.(?:get|request|Get|Post|Head)`,
    String.raw`\b(?:requests|httpx)\.(?:get|post|put|patch|delete|head|request)`,
    String.raw`\b\w{1,40}\.(?:GetAsync|PostAsync|PutAsync|PatchAsync|DeleteAsync|SendAsync|GetStringAsync|GetFromJsonAsync|PostAsJsonAsync)`
  ].join('|')
)
const DATABASE = new RegExp(
  [
    String.raw`\bprisma\.\w{1,60}\.(?:find|create|update|upsert|delete|count|aggregate)\w{0,20}`,
    String.raw`\b(?:db|database|conn|connection|client|pool|tx|trx|cursor|cur|session|knex)\.(?:query|execute|executemany|executeQuery|executeUpdate|exec|Query|QueryRow|QueryContext|QueryRowContext|Exec|ExecContext)`,
    String.raw`\b(?:stmt|statement)\.(?:execute|executeQuery|executeUpdate|Query|QueryRow|Exec)`,
    String.raw`\b\w{0,40}(?:[Rr]epository|[Rr]epo)\.\w{1,60}`,
    String.raw`\b\w{1,40}\.(?:SaveChanges|SaveChangesAsync|ExecuteReader|ExecuteReaderAsync|ExecuteNonQuery|ExecuteNonQueryAsync|ExecuteScalar|ExecuteScalarAsync|FirstOrDefaultAsync|SingleOrDefaultAsync|ToListAsync|QueryAsync|QueryFirstAsync|QueryFirstOrDefaultAsync|QuerySingleAsync|QuerySingleOrDefaultAsync|QueryMultipleAsync|ExecuteAsync)`
  ].join('|')
)
const CALL = new RegExp(`(?:(${WEB.source})|(${DATABASE.source}))(?=(?:<[\\w.,? ]{1,80}>)?\\()`)
const CALLS = new RegExp(CALL.source, 'g')

const SCRIPT = /\.[cm]?[jt]sx?$/
const BRACES = /\.(?:[cm]?[jt]sx?|go|rs|java|cs|swift|kt)$/
const PYTHON = /\.py$/
/** Languages whose loops have no brackets around their header: `for x in xs {`. */
const BARE_HEADER = /\.(?:go|rs|swift)$/
const RUST = /\.rs$/

/** The text with comments and strings blanked, every offset and newline kept. */
function codeOnly(text: string, python: boolean, script: boolean): string {
  const n = text.length
  const parts: string[] = []
  let from = 0
  const blank = (a: number, b: number): void => {
    parts.push(text.slice(from, a), text.slice(a, b).replace(/[^\n]/g, ' '))
    from = b
  }
  const lineEnd = (i: number): number => {
    const e = text.indexOf('\n', i)
    return e < 0 ? n : e
  }
  let i = 0
  while (i < n) {
    const c = text[i]
    let end = 0
    if (python ? c === '#' : c === '/' && text[i + 1] === '/') end = lineEnd(i)
    else if (!python && c === '/' && text[i + 1] === '*') {
      const e = text.indexOf('*/', i + 2)
      end = e < 0 ? n : e + 2
    } else if (python && (c === '"' || c === "'") && text[i + 1] === c && text[i + 2] === c) {
      const e = text.indexOf(c.repeat(3), i + 3)
      end = e < 0 ? n : e + 3
    } else if (c === "'" && !python && !script) {
      // A character, not a string; Rust also opens a lifetime with it, which closes nothing.
      const e = text.indexOf("'", text[i + 1] === '\\' ? i + 3 : i + 2)
      if (e > 0 && e - i <= 10 && !(text[i + 1] !== '\\' && e - i > 3)) end = e + 1
    } else if (c === '"' || c === "'" || c === '`') {
      let j = i + 1
      while (j < n && text[j] !== c && (c === '`' || text[j] !== '\n')) j += text[j] === '\\' ? 2 : 1
      end = Math.min(n, text[j] === c ? j + 1 : j)
    }
    if (end > i) {
      blank(i, end)
      i = end
    } else i++
  }
  parts.push(text.slice(from))
  return parts.join('')
}

type Call = Pick<LoopCall, 'kind' | 'call' | 'via'>

/** A lookup table made in this file: `by_repo = {` (in Python alone; elsewhere braces can hold methods), `byRepo = new Map(`. */
const TABLE = /\b(\w{1,60})(?::[^=\n]{0,120})?[ \t]{0,4}=[ \t]{0,4}new (?:Map|Set|Dictionary|HashMap)\b/g
const PYTHON_TABLE = /\b(\w{1,60})(?::[^=\n]{0,120})?[ \t]{0,4}=[ \t]{0,4}(?:[{[]|(?:defaultdict|dict)\()/g

/** Every call the patterns name, by the offset it starts at. */
function callsIn(code: string, python: boolean): Map<number, Call> {
  const out = new Map<number, Call>()
  const tables = new Set(Array.from(code.matchAll(python ? PYTHON_TABLE : TABLE), (m) => m[1]))
  for (const m of code.matchAll(CALLS)) {
    if (m[1] !== undefined) out.set(m.index, { kind: 'web', call: m[1] })
    else if (!tables.has(m[2].split('.', 1)[0])) out.set(m.index, { kind: 'database', call: m[2] })
  }
  return out
}

/** A named function: where its name stands, and the stretch of text its body fills. */
interface Fn {
  name: string
  at: number
  from: number
  to: number
}

const NAMED = new RegExp(
  [
    String.raw`\b(?:function\*?|func|fun|fn)\s{1,4}(?:\([^()\n]{0,80}\)\s{0,4})?(\w+)`,
    String.raw`\b(?:const|let|var)\s{1,4}(\w+)\s{0,4}(?::[^=\n]{0,120})?=\s{0,4}(?:async\s{0,4})?(?:\([^()]{0,300}\)|\w{1,60})\s{0,4}(?::[^=\n{]{0,120})?=>`,
    String.raw`\b(\w+)\([^(){};]{0,400}\)\s{0,40}(?::[^;{}()=]{1,120}|=>)?(?=\s{0,40}\{)`
  ].join('|'),
  'g'
)
const NOT_NAMES = new Set(['if', 'for', 'foreach', 'while', 'switch', 'catch', 'using', 'lock', 'with', 'function', 'return', 'synchronized', 'fixed', 'match'])

function functionsInBraces(code: string): Fn[] {
  const ends = new Map<number, number>()
  const open: number[] = []
  for (let i = 0; i < code.length; i++) {
    if (code[i] === '{') open.push(i)
    else if (code[i] === '}' && open.length > 0) ends.set(open.pop() as number, i)
  }
  const out: Fn[] = []
  for (const m of code.matchAll(NAMED)) {
    const name = m[1] ?? m[2] ?? m[3]
    if (NOT_NAMES.has(name)) continue
    // The body opens after the name and what follows it, within a signature's length.
    const after = m[1] !== undefined ? code.slice(m.index + m[0].length, m.index + m[0].length + 600).search(/[{;]/) : code.slice(m.index + m[0].length, m.index + m[0].length + 60).search(/\S/)
    const from = m.index + m[0].length + after
    const to = after < 0 || code[from] !== '{' ? undefined : ends.get(from)
    if (to !== undefined) out.push({ name, at: m.index + (m[1] !== undefined ? m[0].length - name.length : m[0].indexOf(name)), from, to })
  }
  return out
}

function functionsInPython(code: string): Fn[] {
  const out: Fn[] = []
  const open: { fn: Fn; indent: number }[] = []
  let offset = 0
  for (const text of code.split('\n')) {
    const indent = text.search(/\S/)
    if (indent >= 0) {
      while (open.length > 0 && indent <= open[open.length - 1].indent) (open.pop() as { fn: Fn }).fn.to = offset
      const m = /^(?:async\s{1,4})?def\s{1,4}(\w+)/.exec(text.slice(indent, indent + 200))
      if (m) {
        const fn = { name: m[1], at: offset + indent + m[0].length - m[1].length, from: offset + indent, to: code.length }
        out.push(fn)
        open.push({ fn, indent })
      }
    }
    offset += text.length + 1
  }
  return out
}

/** Adds the calls to this file's own functions that make a database or web call themselves, one step deep. */
function withHelpers(code: string, calls: Map<number, Call>, fns: Fn[]): void {
  if (fns.length === 0) return
  const makes = new Map<string, Call>()
  const inside: Fn[] = []
  const sorted = [...fns].sort((a, b) => a.from - b.from)
  let next = 0
  let line = 1
  let seen = 0
  for (const [at, call] of calls) {
    for (; seen < at; seen++) if (code[seen] === '\n') line++
    while (next < sorted.length && sorted[next].from < at) inside.push(sorted[next++])
    while (inside.length > 0 && inside[inside.length - 1].to < at) inside.pop()
    const fn = inside[inside.length - 1]
    if (fn && !makes.has(fn.name)) makes.set(fn.name, { kind: call.kind, call: fn.name, via: line })
  }
  if (makes.size === 0) return
  const defined = new Set(fns.map((f) => f.at))
  const found: [number, Call][] = []
  for (const m of code.matchAll(/(?<![\w$.])(?:this\.|self\.)?([A-Za-z_]\w*)(?=\()/g)) {
    const call = makes.get(m[1])
    if (call && !calls.has(m.index) && !defined.has(m.index)) found.push([m.index, call])
  }
  const all = [...calls, ...found].sort((a, b) => a[0] - b[0])
  calls.clear()
  for (const [at, call] of all) calls.set(at, call)
}

const CLOSES: Record<string, string> = { ')': '(', ']': '[', '}': '{' }
const PER_ITEM = new Set(['map', 'forEach', 'flatMap', 'for_each'])
/** What is handed to these runs when something happens, not once per item. */
const LATER = new Set(['addEventListener', 'addListener', 'on', 'once'])

/** A name that counts tries or waits between them. A list of things to be retried is none. */
const TRIES = new RegExp(
  [
    String.raw`[Rr]etr(?:y|ies)(?!\w{0,20}(?:[Qq]ueue|[Ll]ist|[Ii]tems|[Jj]obs))|RETR(?:Y|IES)`,
    String.raw`[Aa]ttempt|ATTEMPT|\btries\b|[a-z_]Tries\b|\btry_?(?:[Cc]ount|[Ii]ndex|[Nn]um)`,
    String.raw`[Dd]elay(?!ed)|[Bb]ackoff`
  ].join('|')
)

/** Whether a loop makes one call again until it works, by its header: `while (!ok && tries < 3)`, `for attempt in range(3)`. */
function triesAgain(header: string): boolean {
  // Of `for (const job of retries)` only the item counts.
  const each = /\s(?:of|in|:|:=\s{0,4}range)\s/.exec(header)
  return TRIES.test(each ? header.slice(0, each.index) : header)
}

/** A loop's header, from the end of its word: what its brackets hold, or the text before its body. */
function headerAt(code: string, from: number, bareHeader: boolean): string {
  const rest = code.slice(from, from + 300)
  if (bareHeader) return rest.split('{', 1)[0]
  let depth = 0
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '(') depth++
    else if (rest[i] === ')' && --depth === 0) return rest.slice(0, i)
    else if (rest[i] === '{' && depth === 0) return '' // do { } has its condition at the end
  }
  return rest
}

/** A bracket still open, and what goes on again when it closes: the line of the nearest loop around it (0 for none), the
 *  loop whose body had not begun, and the loop to go back to after a body with no braces. */
interface Open {
  char: string
  loop: number
  pending: number
  after: number | null
  /** The loop whose body this bracket was taken to open, 0 for none. */
  body: number
}

/** Whether `word`, at `from` to `to`, starts a loop here. */
function startsLoop(code: string, word: string, from: number, to: number, bareHeader: boolean): boolean {
  if (word !== 'for' && word !== 'foreach' && word !== 'while' && word !== 'do' && word !== 'loop' && word !== 'repeat') return false
  // The end of `do { } while (x)` and `repeat { } while x`.
  if (word === 'while' && /\}[ \t]{0,20}$/.test(code.slice(Math.max(0, from - 21), from))) return false
  const rest = code.slice(to, to + 60)
  if (word === (bareHeader ? 'loop' : 'do') || (bareHeader && word === 'repeat')) return /^\s*\{/.test(rest)
  // A name or a label (`for: x`) and Rust's `for<'a>` are none; nor, where a header has brackets, is a word of a page's text.
  return bareHeader ? (word === 'for' || word === 'while') && /^\s*[^\s:,=)};<]/.test(rest) : /^\s*(?:await\s*)?\(/.test(rest)
}

function inBraces(code: string, calls: Map<number, Call>, bareHeader: boolean): LoopCall[] {
  const out: LoopCall[] = []
  const stack: Open[] = []
  const open: Record<string, number> = { '(': 0, '[': 0, '{': 0 }
  let line = 1
  let loop = 0
  // A loop word was read and its body has not begun: the loop's line. `headed`: its (header) has closed.
  let pending = 0
  let headed = false
  // Inside a body with no braces: the loop to go back to at its end.
  let after: number | null = null
  // What the next bracket holds runs in this loop: a callback run per item, or 0 for one that waits for a click. Null: no such callback.
  let callback: number | null = null
  const endBare = (): void => {
    if (after !== null) loop = after
    after = null
  }
  for (let i = 0; i < code.length && out.length < MAX_LOOP_CALLS; i++) {
    const c = code[i]
    if (c === '\n') {
      line++
      endBare()
      continue
    }
    if (c === ' ' || c === '\t' || c === '\r') continue
    if (headed && c !== '{') {
      after ??= loop
      loop = pending
      pending = 0
      headed = false
    }
    if (c === '(' || c === '[' || c === '{') {
      const body = c === '{' ? pending : 0
      stack.push({ char: c, loop, pending: body ? 0 : pending, after, body })
      if (body) loop = body
      else if (c !== '[' && callback !== null) loop = callback
      pending = 0
      headed = false
      after = null
      callback = null
      open[c]++
    } else if (CLOSES[c]) {
      const want = CLOSES[c]
      if (open[want] === 0) continue
      let top: Open
      do {
        top = stack.pop() as Open
        open[top.char]--
      } while (top.char !== want)
      loop = top.loop
      after = top.after
      // `range []int{1, 2} {`: those braces held a list, and the body is still to come.
      pending = bareHeader && top.body && /^[ \t]{0,20}\{/.test(code.slice(i + 1, i + 22)) ? top.body : top.pending
      headed = !bareHeader && pending > 0
    } else if (c === ';') {
      endBare()
    } else if (/[A-Za-z_$]/.test(c)) {
      const call = calls.get(i)
      if (call && loop) out.push({ ...call, line, loopLine: loop })
      let j = i + 1
      while (j < code.length && /[\w$]/.test(code[j])) j++
      const word = code.slice(i, j)
      const dotted = code[i - 1] === '.'
      callback = null
      if (dotted && code[j] === '(') callback = PER_ITEM.has(word) ? line : LATER.has(word) ? 0 : null
      else if (/^on[A-Z]/.test(word) && code.startsWith('={', j)) callback = 0
      if (!dotted && !pending && startsLoop(code, word, i, j, bareHeader) && !triesAgain(headerAt(code, j, bareHeader))) pending = line
      i = j - 1
    }
  }
  return out
}

function inPython(code: string, calls: Map<number, Call>): LoopCall[] {
  const out: LoopCall[] = []
  const loops: { indent: number; line: number }[] = []
  const byLine: { at: number; call: Call }[][] = []
  const lines = code.split('\n')
  const starts: number[] = []
  let offset = 0
  for (const l of lines) {
    starts.push(offset)
    byLine.push([])
    offset += l.length + 1
  }
  let row = 0
  for (const [at, call] of calls) {
    while (row + 1 < starts.length && starts[row + 1] <= at) row++
    byLine[row].push({ at: at - starts[row], call })
  }
  lines.forEach((text, i) => {
    const indent = text.search(/\S/)
    if (indent < 0) return
    while (loops.length > 0 && indent <= loops[loops.length - 1].indent) loops.pop()
    const header = /^(?:async\s+)?(?:for|while)\b/.test(text.slice(indent, indent + 40))
    const around = loops[loops.length - 1]?.line ?? 0
    // `[f(x) for x in xs]`: the call before the line's last `for` runs once per item.
    const forAt = byLine[i].length > 0 && !header ? text.lastIndexOf(' for ') : -1
    for (const { at, call } of byLine[i]) {
      const loopLine = at < forAt ? i + 1 : around
      if (loopLine && out.length < MAX_LOOP_CALLS) out.push({ ...call, line: i + 1, loopLine })
    }
    if (header && !triesAgain(text.split(':', 1)[0])) loops.push({ indent, line: i + 1 })
  })
  return out
}

/** The database and web calls `text` makes inside a loop, in file order. A language it does not know has none. */
export function loopCalls(file: string, text: string): LoopCall[] {
  const python = PYTHON.test(file)
  if (!python && !BRACES.test(file)) return []
  // Most files name no such call: they cost one search.
  if (!CALL.test(text)) return []
  let code = codeOnly(text, python, SCRIPT.test(file))
  // `impl Trait for Type {` is no loop.
  if (RUST.test(file)) code = code.replace(/\bimpl\b[^{};]{0,400}?\sfor(?=\s)/g, (m) => `${m.slice(0, -3)}   `)
  const calls = callsIn(code, python)
  if (calls.size === 0) return []
  withHelpers(code, calls, python ? functionsInPython(code) : functionsInBraces(code))
  return python ? inPython(code, calls) : inBraces(code, calls, BARE_HEADER.test(file))
}
