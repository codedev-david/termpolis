// TERMQUERY, on a real pty (ConPTY on Windows): a program that asks its terminal something gets exactly one answer per
// question, with no pane anywhere, through both places a model lives: the pty host (every terminal on Windows) and the
// answer host (a pty in main: every terminal on Linux and macOS). XTWINOPS gets none from a model, as before.
//
// The program is a node child in raw mode that asks each question in turn and records every byte that comes back, to a
// file (not its stdout: ConPTY re-renders that). It counts replies itself, so an answer ConPTY makes on its own and one
// of ours would both count: two is a failure, not a pass.
//
// On Windows, ConPTY is the authority on these queries. It answers some itself and swallows others, and those never
// reach the terminal behind it, the model included. A few it hands on (OSC 4, XTWINOPS 14t): the model sees them and
// answers as it does off Windows, and ConPTY drops any such reply whole, so the program gets nothing. The table below
// states ConPTY's exact behaviour per query, and on Windows each query asserts it: the replies the program gets are
// exactly ConPTY's (1 where it answers, 0 where it does not, and then not one stray byte), so the model adds none; a
// query ConPTY keeps never reaches the model, and one it hands on does.
//
// A third run with no model at all is the control: what the program gets with nobody but the OS answering. Off Windows
// it must be all zeros (the counts above it are the models'); on Windows it must be ConPTY's column, the same counts the
// runs with a model get. node-pty that will not load FAILS here, never skips: no silent false green.
import { afterAll, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { loadPty, machineScale, sleep } from './_realPty'
import { createPtyHostHandler, type HostedPty, type PtyHostReply } from '../../src/main/ptyHost'
import { type TerminalAnswerer, type TerminalAnswererOptions, createTerminalAnswerer } from '../../src/main/terminalAnswerer'
import { createAnswerHostHandler, type AnswerHostReply } from '../../src/main/answerHost'
import { _resetAnswerHostClientForTests, openAnswers, setAnswerHostSpawner, type AnswerHostTransport } from '../../src/main/answerHostClient'

const pty = loadPty()
const E = '\x1b'
const ST = E + String.fromCharCode(92)
const WIN = process.platform === 'win32'

/** What the program prints before its first question: the model's replies are counted from where it sees this. */
const MARK = 'TQ-QUERIES-START'

interface Query {
  name: string
  query: string
  /** The query as it would reach the terminal behind the pty. */
  asked: RegExp
  /** A reply to it. DECXCPR's page parameter is optional: xterm leaves it out, ConPTY sends it. */
  reply: RegExp
  /** Linux and macOS: the pty passes every query through, and the model is the one that answers. */
  posix: number
  /** Windows: the replies the program gets, all of them ConPTY's own; 0 where ConPTY does not answer it. */
  conpty: number
  /** Windows: ConPTY hands the query on to the terminal behind it (the model, which answers it as off Windows; ConPTY
   *  drops that reply). Otherwise ConPTY keeps it: the model never sees it. */
  passes: boolean
}

const QUERIES: Query[] = [
  { name: 'DA1', query: `${E}[c`, asked: /\x1b\[0?c/, reply: /\x1b\[\?[\d;]*c/g, posix: 1, conpty: 1, passes: false },
  { name: 'DA2', query: `${E}[>c`, asked: /\x1b\[>0?c/, reply: /\x1b\[>[\d;]*c/g, posix: 1, conpty: 1, passes: false },
  { name: 'DSR 5', query: `${E}[5n`, asked: /\x1b\[5n/, reply: /\x1b\[0n/g, posix: 1, conpty: 1, passes: false },
  { name: 'CPR', query: `${E}[6n`, asked: /\x1b\[6n/, reply: /\x1b\[\d+;\d+R/g, posix: 1, conpty: 1, passes: false },
  { name: 'DECXCPR', query: `${E}[?6n`, asked: /\x1b\[\?6n/, reply: /\x1b\[\?\d+;\d+(?:;\d+)?R/g, posix: 1, conpty: 1, passes: false },
  { name: 'DECRQM private', query: `${E}[?25$p`, asked: /\x1b\[\?25\$p/, reply: /\x1b\[\?25;\d\$y/g, posix: 1, conpty: 1, passes: false },
  { name: 'DECRQM ansi', query: `${E}[4$p`, asked: /\x1b\[4\$p/, reply: /\x1b\[4;\d\$y/g, posix: 1, conpty: 1, passes: false },
  { name: 'DECRQSS', query: `${E}P$qr${ST}`, asked: /\x1bP\$qr/, reply: /\x1bP[01]\$r/g, posix: 1, conpty: 1, passes: false },
  { name: 'OSC 10', query: `${E}]10;?${ST}`, asked: /\x1b\]10;/, reply: /\x1b\]10;rgb:/g, posix: 1, conpty: 0, passes: false },
  { name: 'OSC 11', query: `${E}]11;?${ST}`, asked: /\x1b\]11;/, reply: /\x1b\]11;rgb:/g, posix: 1, conpty: 0, passes: false },
  { name: 'OSC 4', query: `${E}]4;1;?${ST}`, asked: /\x1b\]4;/, reply: /\x1b\]4;1;rgb:/g, posix: 1, conpty: 0, passes: true },
  { name: 'XTWINOPS 18t', query: `${E}[18t`, asked: /\x1b\[18t/, reply: /\x1b\[8;\d+;\d+t/g, posix: 0, conpty: 1, passes: false },
  { name: 'XTWINOPS 14t', query: `${E}[14t`, asked: /\x1b\[14t/, reply: /\x1b\[4;\d+;\d+t/g, posix: 0, conpty: 0, passes: true },
]

/** The program: raw mode, then the mark, each question, a wait, and what came back, hex, to the result file. */
const CHILD = `
const fs = require('fs')
const [qFile, outFile, waitMs, mark] = process.argv.slice(2)
const qs = JSON.parse(fs.readFileSync(qFile, 'utf8'))
let buf = ''
if (process.stdin.isTTY) process.stdin.setRawMode(true)
process.stdin.on('data', (d) => { buf += d.toString('latin1') })
process.stdin.resume()
const got = {}
const run = async () => {
  await new Promise((r) => setTimeout(r, 800))
  buf = ''
  process.stdout.write(mark)
  for (const [name, seq] of qs) {
    process.stdout.write(seq)
    await new Promise((r) => setTimeout(r, Number(waitMs)))
    got[name] = Buffer.from(buf, 'latin1').toString('hex')
    buf = ''
  }
  fs.writeFileSync(outFile, JSON.stringify(got))
  process.stdout.write('done' + String.fromCharCode(13, 10))
  setTimeout(() => process.exit(0), 200)
}
run()
`

const dir = mkdtempSync(join(tmpdir(), 'tq-real-'))
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })
writeFileSync(join(dir, 'child.cjs'), CHILD, 'utf8')
writeFileSync(join(dir, 'queries.json'), JSON.stringify(QUERIES.map((q) => [q.name, q.query])), 'utf8')

const env = (): Record<string, string> => {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (typeof v === 'string') out[k] = v
  return out
}

interface Spawned { onData(cb: (d: string) => void): void; onExit(cb: (e: { exitCode: number }) => void): void; write(d: string): void }

/** Everything the model was fed, and every reply it wrote once the program's questions began. */
interface Seen { fed: string; wrote: string }

/** The real answerer, recording what it is fed and what it writes. */
function recording(seen: Seen): (o: TerminalAnswererOptions) => TerminalAnswerer {
  return (o) => {
    const m = createTerminalAnswerer({ ...o, write: (a) => { if (seen.fed.includes(MARK)) seen.wrote += a; o.write(a) } })
    return { ...m, feed: (d: string) => { seen.fed += d; m.feed(d) } }
  }
}

type Counts = Record<string, { count: number; raw: string }>

/** Runs the program on a real pty; `wire` hooks a model to it. Returns how many replies of each kind it got. */
async function ask(label: string, wire: (spawn: () => Spawned) => Spawned): Promise<Counts> {
  const out = join(dir, `${label.replace(/\W+/g, '-')}.json`)
  const waitMs = Math.round(700 * await machineScale())
  const p = wire(() => pty!.spawn(process.execPath, [join(dir, 'child.cjs'), join(dir, 'queries.json'), out, String(waitMs), MARK], {
    name: 'xterm-256color', cols: 80, rows: 24, cwd: dir, env: env(),
  }) as unknown as Spawned)
  let exited = false
  p.onExit(() => { exited = true })
  const until = Date.now() + 20_000 + QUERIES.length * waitMs * 2
  while (!exited && Date.now() < until) await sleep(100)
  expect(existsSync(out), `${label}: the program wrote no result (exited: ${exited})`).toBe(true)
  const got = JSON.parse(readFileSync(out, 'utf8')) as Record<string, string>
  const counts: Counts = {}
  for (const q of QUERIES) {
    const raw = Buffer.from(got[q.name] ?? '', 'hex').toString('latin1')
    counts[q.name] = { count: (raw.match(q.reply) ?? []).length, raw }
  }
  return counts
}

const want = (q: Query, model: boolean): number => (WIN ? q.conpty : model ? q.posix : 0)

const table = (label: string, c: Counts, seen?: Seen): string =>
  [`${label} (${process.platform}):`, ...QUERIES.map((q) => {
    const model = seen ? `  model got it ${q.asked.test(seen.fed)} want ${!WIN || q.passes}, wrote ${(seen.wrote.match(q.reply) ?? []).length}` : ''
    return `  ${q.name.padEnd(16)} got ${c[q.name].count} want ${want(q, !!seen)}${model}  ${JSON.stringify(c[q.name].raw)}`
  })].join('\n')

/** Every query, as the table states it for this OS: the program's replies, the model's, and what reached the model. */
function check(c: Counts, seen: Seen): void {
  expect(seen.fed.includes(MARK), 'the model never saw the program start asking').toBe(true)
  for (const q of QUERIES) {
    const why = `${q.name}: ${JSON.stringify(c[q.name].raw)}`
    expect(c[q.name].count, why).toBe(want(q, true))
    // On Windows, where ConPTY does not answer, the program gets nothing at all: a reply of the model's that ConPTY
    // dropped leaves no stray byte behind.
    if (WIN && q.conpty === 0) expect(c[q.name].raw, why).toBe('')
    // The model sees every query off Windows, and on Windows only the ones ConPTY hands on.
    const reaches = !WIN || q.passes
    expect(q.asked.test(seen.fed), `${q.name}: the model ${reaches ? 'never got it' : 'got it, yet ConPTY keeps it'}`).toBe(reaches)
    // What it sees it answers as off Windows; the program's replies, checked above, show what of that it got.
    expect((seen.wrote.match(q.reply) ?? []).length, `${q.name}: the model wrote ${JSON.stringify(seen.wrote)}`).toBe(reaches ? q.posix : 0)
  }
}

describe('every query a program asks on a real pty is answered exactly once, with no pane', () => {
  it('node-pty is on this runner (a missing one fails here, never skips)', () => {
    expect(pty, 'node-pty did not load').not.toBeNull()
  })

  it.skipIf(!pty)('through the pty host (where every Windows terminal lives)', async () => {
    const posts: PtyHostReply[] = []
    const seen: Seen = { fed: '', wrote: '' }
    let made: Spawned | null = null
    const counts = await ask('ptyhost', (spawn) => {
      const host = createPtyHostHandler(() => { made = spawn(); return made as unknown as HostedPty }, (r) => posts.push(r), { answers: recording(seen) })
      host.handle({ kind: 'spawn', key: 1, file: 'node', args: [], opts: { name: 'xterm-256color', cols: 80, rows: 24, cwd: dir, env: {} } })
      return made!
    })
    console.log(table('pty host', counts, seen))
    check(counts, seen)
  }, 120_000)

  it.skipIf(!pty)('through the answer host (where every Linux and macOS terminal lives, and a Windows one in main)', async () => {
    _resetAnswerHostClientForTests()
    const seen: Seen = { fed: '', wrote: '' }
    let onMsg: ((m: AnswerHostReply) => void) | null = null
    const handler = createAnswerHostHandler(recording(seen), (r) => onMsg?.(r))
    const transport: AnswerHostTransport = {
      // the wire is structured-clone, as utilityProcess's is
      postMessage: (m) => handler.handle(structuredClone(m)),
      onMessage: (cb) => { onMsg = cb; setTimeout(() => cb({ kind: 'ready' }), 0) },
      onExit: () => {},
      kill: () => {},
    }
    setAnswerHostSpawner(() => transport)
    try {
      const counts = await ask('answerhost', (spawn) => {
        const p = spawn()
        const sink = openAnswers({ cols: 80, rows: 24, write: (a) => p.write(a) })
        p.onData((d) => sink.feed(d))
        p.onExit(() => sink.close())
        return p
      })
      console.log(table('answer host', counts, seen))
      check(counts, seen)
    } finally {
      _resetAnswerHostClientForTests()
    }
  }, 120_000)

  it.skipIf(!pty)('control: with no model, what the program gets is only what the OS answers (nothing, off Windows)', async () => {
    const counts = await ask('control', (spawn) => spawn())
    console.log(table('no model (control)', counts))
    for (const q of QUERIES) expect(counts[q.name].count, `${q.name}: ${JSON.stringify(counts[q.name].raw)}`).toBe(want(q, false))
  }, 120_000)
})
