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

/** Every call the patterns name, by the offset it starts at. */
function callsIn(code: string): Map<number, Call> {
  const out = new Map<number, Call>()
  for (const m of code.matchAll(CALLS)) out.set(m.index, m[1] !== undefined ? { kind: 'web', call: m[1] } : { kind: 'database', call: m[2] })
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
    if (to !== undefined) out.push({ name, at: m.index + m[0].indexOf(name), from, to })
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

/** A bracket still open. `loop`: the line of the nearest loop around what it holds, 0 for none. */
interface Open {
  char: string
  loop: number
  /** Set on the bracket holding a loop's header: that loop's line. */
  header: number
}

function inBraces(code: string, calls: Map<number, Call>): LoopCall[] {
  const out: LoopCall[] = []
  const stack: Open[] = []
  const open: Record<string, number> = { '(': 0, '[': 0, '{': 0 }
  let line = 1
  let loop = 0
  // A loop word was read and its body has not begun: the loop's line. `headed`: its (header) has closed.
  let pending = 0
  let headed = false
  // Inside a body with no braces: the loop to go back to at its end, and how deep it began.
  let bare: { outer: number; depth: number; begun: boolean } | null = null
  let perItem = 0
  const endBare = (): void => {
    if (bare) loop = bare.outer
    bare = null
  }
  for (let i = 0; i < code.length && out.length < MAX_LOOP_CALLS; i++) {
    const c = code[i]
    if (c === '\n') {
      line++
      if (bare?.begun && stack.length === bare.depth) endBare()
      continue
    }
    if (c === ' ' || c === '\t' || c === '\r') continue
    if (pending && headed && c !== '{') {
      bare = { outer: bare ? bare.outer : loop, depth: stack.length, begun: false }
      loop = pending
      pending = 0
      headed = false
    }
    if (bare) bare.begun = true
    if (c === '(' || c === '[' || c === '{') {
      const top: Open = { char: c, loop, header: 0 }
      if (c === '(' && pending && !headed) top.header = pending
      else if (c === '{' && pending) {
        loop = pending
        pending = 0
        headed = false
      } else if (c === '(' && perItem) loop = perItem
      perItem = 0
      stack.push(top)
      open[c]++
    } else if (CLOSES[c]) {
      const want = CLOSES[c]
      if (open[want] === 0) continue
      let top: Open
      do {
        top = stack.pop() as Open
        open[top.char]--
      } while (top.char !== want)
      if (bare && stack.length < bare.depth) bare = null
      loop = top.loop
      if (top.header) {
        pending = top.header
        headed = true
      }
    } else if (c === ';') {
      if (bare && stack.length === bare.depth) endBare()
      if (pending && !stack.some((o) => o.header === pending)) pending = 0
    } else if (/[A-Za-z_$]/.test(c)) {
      const call = calls.get(i)
      if (call && loop) out.push({ ...call, line, loopLine: loop })
      let j = i + 1
      while (j < code.length && /[\w$]/.test(code[j])) j++
      const word = code.slice(i, j)
      const dotted = code[i - 1] === '.'
      perItem = dotted && PER_ITEM.has(word) && code[j] === '(' ? line : 0
      if (!dotted && !pending && (word === 'for' || word === 'foreach' || word === 'while' || word === 'loop' || word === 'do')) {
        const next = /\S/.exec(code.slice(j, j + 40))?.[0] ?? ''
        // `do` and `loop` are loops only before their brace; an object's `for:` key is none.
        if (word === 'do' || word === 'loop' ? next === '{' : !':,=)};'.includes(next) || next === '') pending = line
      }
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
    if (header) loops.push({ indent, line: i + 1 })
  })
  return out
}

/** The database and web calls `text` makes inside a loop, in file order. A language it does not know has none. */
export function loopCalls(file: string, text: string): LoopCall[] {
  const python = PYTHON.test(file)
  if (!python && !BRACES.test(file)) return []
  // Most files name no such call: they cost one search.
  if (!CALL.test(text)) return []
  const code = codeOnly(text, python, SCRIPT.test(file))
  const calls = callsIn(code)
  if (calls.size === 0) return []
  withHelpers(code, calls, python ? functionsInPython(code) : functionsInBraces(code))
  return python ? inPython(code, calls) : inBraces(code, calls)
}
