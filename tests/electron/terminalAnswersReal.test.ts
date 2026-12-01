// TERMQUERY, on a real pty (ConPTY on Windows): a program that asks its terminal something gets exactly one answer per
// question, with no pane anywhere, through both places a model lives: the pty host (every terminal on Windows) and the
// answer host (a pty in main: every terminal on Linux and macOS). XTWINOPS gets none, as before.
//
// The program is a node child in raw mode that asks each question in turn and records every byte that comes back, to a
// file (not its stdout: ConPTY re-renders that). It counts replies itself, so an answer ConPTY makes on its own (conhost
// answers some queries) and one of ours would both count: two is a failure, not a pass.
//
// A third run with no model at all is the control: what the program gets with nobody but the OS answering. Its table is
// printed beside the others; on Linux and macOS it must be all zeros (the counts above it are the models', not the OS's).
// node-pty that will not load FAILS here, never skips: no silent false green.
import { afterAll, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { loadPty, machineScale, sleep } from './_realPty'
import { createPtyHostHandler, type HostedPty, type PtyHostReply } from '../../src/main/ptyHost'
import { createTerminalAnswerer } from '../../src/main/terminalAnswerer'
import { createAnswerHostHandler, type AnswerHostReply } from '../../src/main/answerHost'
import { _resetAnswerHostClientForTests, openAnswers, setAnswerHostSpawner, type AnswerHostTransport } from '../../src/main/answerHostClient'

const pty = loadPty()
const E = '\x1b'

/** [name, query, the reply's pattern, how many replies the program must get]. */
const QUERIES: Array<[string, string, string, number]> = [
  ['DA1', `${E}[c`, '\\x1b\\[\\?[\\d;]*c', 1],
  ['DA2', `${E}[>c`, '\\x1b\\[>[\\d;]*c', 1],
  ['DSR 5', `${E}[5n`, '\\x1b\\[0n', 1],
  ['CPR', `${E}[6n`, '\\x1b\\[\\d+;\\d+R', 1],
  ['DECXCPR', `${E}[?6n`, '\\x1b\\[\\?\\d+;\\d+R', 1],
  ['DECRQM private', `${E}[?25$p`, '\\x1b\\[\\?25;\\d\\$y', 1],
  ['DECRQM ansi', `${E}[4$p`, '\\x1b\\[4;\\d\\$y', 1],
  ['DECRQSS', `${E}P$qr${E}\\`, '\\x1bP[01]\\$r', 1],
  ['OSC 10', `${E}]10;?${E}\\`, '\\x1b\\]10;rgb:', 1],
  ['OSC 11', `${E}]11;?${E}\\`, '\\x1b\\]11;rgb:', 1],
  ['OSC 4', `${E}]4;1;?${E}\\`, '\\x1b\\]4;1;rgb:', 1],
  ['XTWINOPS 18t', `${E}[18t`, '\\x1b\\[8;\\d+;\\d+t', 0],
  ['XTWINOPS 14t', `${E}[14t`, '\\x1b\\[4;\\d+;\\d+t', 0],
]

/** The program: raw mode, then each question, a wait, and what came back, hex, to the result file. */
const CHILD = `
const fs = require('fs')
const [qFile, outFile, waitMs] = process.argv.slice(2)
const qs = JSON.parse(fs.readFileSync(qFile, 'utf8'))
let buf = ''
if (process.stdin.isTTY) process.stdin.setRawMode(true)
process.stdin.on('data', (d) => { buf += d.toString('latin1') })
process.stdin.resume()
const got = {}
const run = async () => {
  await new Promise((r) => setTimeout(r, 800))
  buf = ''
  for (const [name, seq] of qs) {
    process.stdout.write(seq)
    await new Promise((r) => setTimeout(r, Number(waitMs)))
    got[name] = Buffer.from(buf, 'latin1').toString('hex')
    buf = ''
  }
  fs.writeFileSync(outFile, JSON.stringify(got))
  process.stdout.write('done\\r\\n')
  setTimeout(() => process.exit(0), 200)
}
run()
`

const dir = mkdtempSync(join(tmpdir(), 'tq-real-'))
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })
writeFileSync(join(dir, 'child.cjs'), CHILD, 'utf8')
writeFileSync(join(dir, 'queries.json'), JSON.stringify(QUERIES.map(([n, q]) => [n, q])), 'utf8')

const env = (): Record<string, string> => {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (typeof v === 'string') out[k] = v
  return out
}

interface Spawned { onData(cb: (d: string) => void): void; onExit(cb: (e: { exitCode: number }) => void): void; write(d: string): void }

/** Runs the program on a real pty; `wire` hooks a model to it. Returns how many replies of each kind it got. */
async function ask(label: string, wire: (spawn: () => Spawned) => Spawned): Promise<Record<string, { count: number; raw: string }>> {
  const out = join(dir, `${label.replace(/\W+/g, '-')}.json`)
  const waitMs = Math.round(700 * await machineScale())
  const p = wire(() => pty!.spawn(process.execPath, [join(dir, 'child.cjs'), join(dir, 'queries.json'), out, String(waitMs)], {
    name: 'xterm-256color', cols: 80, rows: 24, cwd: dir, env: env(),
  }) as unknown as Spawned)
  let exited = false
  p.onExit(() => { exited = true })
  const until = Date.now() + 20_000 + QUERIES.length * waitMs * 2
  while (!exited && Date.now() < until) await sleep(100)
  expect(existsSync(out), `${label}: the program wrote no result (exited: ${exited})`).toBe(true)
  const got = JSON.parse(readFileSync(out, 'utf8')) as Record<string, string>
  const counts: Record<string, { count: number; raw: string }> = {}
  for (const [name, , pattern] of QUERIES) {
    const raw = Buffer.from(got[name] ?? '', 'hex').toString('latin1')
    counts[name] = { count: (raw.match(new RegExp(pattern, 'g')) ?? []).length, raw }
  }
  return counts
}

const table = (label: string, c: Record<string, { count: number; raw: string }>): string =>
  [`${label} (${process.platform}):`, ...QUERIES.map(([n, , , want]) => `  ${n.padEnd(16)} got ${c[n].count} want ${want}  ${JSON.stringify(c[n].raw)}`)].join('\n')

describe('every query a program asks on a real pty is answered exactly once, with no pane', () => {
  it('node-pty is on this runner (a missing one fails here, never skips)', () => {
    expect(pty, 'node-pty did not load').not.toBeNull()
  })

  it.skipIf(!pty)('through the pty host (where every Windows terminal lives)', async () => {
    const posts: PtyHostReply[] = []
    let made: Spawned | null = null
    const counts = await ask('ptyhost', (spawn) => {
      const host = createPtyHostHandler(() => { made = spawn(); return made as unknown as HostedPty }, (r) => posts.push(r), { answers: createTerminalAnswerer })
      host.handle({ kind: 'spawn', key: 1, file: 'node', args: [], opts: { name: 'xterm-256color', cols: 80, rows: 24, cwd: dir, env: {} } })
      return made!
    })
    console.log(table('pty host', counts))
    for (const [n, , , want] of QUERIES) expect(counts[n].count, `${n}: ${JSON.stringify(counts[n].raw)}`).toBe(want)
  }, 120_000)

  it.skipIf(!pty)('through the answer host (where every Linux and macOS terminal lives, and a Windows one in main)', async () => {
    _resetAnswerHostClientForTests()
    let onMsg: ((m: AnswerHostReply) => void) | null = null
    const handler = createAnswerHostHandler(createTerminalAnswerer, (r) => onMsg?.(r))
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
      console.log(table('answer host', counts))
      for (const [n, , , want] of QUERIES) expect(counts[n].count, `${n}: ${JSON.stringify(counts[n].raw)}`).toBe(want)
    } finally {
      _resetAnswerHostClientForTests()
    }
  }, 120_000)

  it.skipIf(!pty)('control: with no model, what the program gets is only what the OS answers (nothing, off Windows)', async () => {
    const counts = await ask('control', (spawn) => spawn())
    console.log(table('no model (control)', counts))
    if (process.platform !== 'win32') for (const [n] of QUERIES) expect(counts[n].count, n).toBe(0)
  }, 120_000)
})
