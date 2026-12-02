// DIAGNOSTIC ONLY (never lands): what the TERMQUERY model costs per call and per byte, on each OS's runner.
import { describe, it } from 'vitest'
import v8 from 'v8'
import { performance } from 'perf_hooks'
import { Terminal } from '@xterm/headless'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { createTerminalAnswerer } from '../../src/main/terminalAnswerer'
import { openAnswers, setAnswerHostSpawner, _resetAnswerHostClientForTests } from '../../src/main/answerHostClient'

const E = '\x1b'
function block(n: number): string {
  let s = ''
  for (let i = 0; s.length < 65536; i++) {
    const k = (n * 131 + i) % 256
    switch (i % 6) {
      case 0: s += E + '[38;5;' + k + 'm' + 'colour line ' + n + '.' + i + ' ' + 'abcdefghij'.repeat(6) + E + '[0m\r\n'; break
      case 1: s += E + '[38;2;' + k + ';' + ((k * 7) % 256) + ';' + ((k * 13) % 256) + 'm' + 'x'.repeat(300) + E + '[0m\r\n'; break
      case 2: s += E + '[' + (1 + (k % 24)) + ';' + (1 + (k % 80)) + 'H' + E + '[1;4mcup ' + k + E + '[0m' + E + '[K'; break
      case 3: s += E + '[2A' + E + '[3C' + 'up' + E + '[2B\r\n'; break
      case 4: s += '\t' + 'tabbed\tcols\t' + k + ' ' + '─│é '.repeat(10) + '\r\n'; break
      default: s += E + '[48;5;' + k + 'm' + ' '.repeat(120) + E + '[49m\r\n'
    }
  }
  return s
}
const blocks: string[] = []
for (let n = 0; n < 16; n++) blocks.push(block(n))
const ALL = blocks.join('')

/** `mib` MiB of the mixed stream in chunks of `size` chars. */
function* chunks(mib: number, size: number): Generator<string> {
  const total = mib * 1024 * 1024
  let sent = 0
  let at = 0
  while (sent < total) {
    let c = ALL.slice(at, at + size)
    if (c.length < size) { at = 0; c += ALL.slice(0, size - c.length) }
    at = (at + size) % ALL.length
    sent += c.length
    yield c
  }
}

const MIB = 20
const out: Record<string, unknown> = {}

async function rawXterm(size: number, unicode: boolean): Promise<{ ms: number; parses: number; writes: number }> {
  const term = new Terminal({ cols: 120, rows: 30, scrollback: 0, allowProposedApi: true })
  if (unicode) { term.loadAddon(new Unicode11Addon()); term.unicode.activeVersion = '11' }
  const ih = (term as unknown as { _core: { _inputHandler: { parse: (d: string, p?: boolean) => unknown } } })._core._inputHandler
  const orig = ih.parse.bind(ih)
  let parses = 0
  ih.parse = (d, p) => { parses++; return orig(d, p) }
  let writes = 0
  const t0 = performance.now()
  for (const c of chunks(MIB, size)) { term.write(c); writes++ }
  await new Promise<void>((r) => term.write('', r))
  const ms = performance.now() - t0
  term.dispose()
  return { ms: Math.round(ms), parses, writes }
}

async function model(size: number, snapEvery: number): Promise<{ ms: number; snaps: number }> {
  const m = createTerminalAnswerer({ cols: 120, rows: 30, write: () => {} })
  let fed = 0
  let mark = 0
  let asking = false
  let snaps = 0
  const t0 = performance.now()
  for (const c of chunks(MIB, size)) {
    m.feed(c)
    fed += c.length
    if (snapEvery && !asking && fed - mark >= snapEvery) {
      asking = true
      mark = fed
      m.snapshot(() => { asking = false; snaps++ })
    }
    // Let the parser and the snapshot pump run between chunks now and then, as the event loop would.
    if (fed % (snapEvery || 65536) < size) await new Promise((r) => setImmediate(r))
  }
  await m.flushed()
  const ms = performance.now() - t0
  m.dispose()
  return { ms: Math.round(ms), snaps }
}

function mainSide(size: number, perFlush: number): { ms: number; posts: number; cloneMs: number } {
  _resetAnswerHostClientForTests()
  let posts = 0
  let cloneMs = 0
  let cb: ((m: { kind: string }) => void) | null = null
  const queued: Array<() => void> = []
  setAnswerHostSpawner(() => ({
    postMessage: (msg) => {
      posts++
      const t = performance.now()
      v8.serialize(msg)
      cloneMs += performance.now() - t
    },
    onMessage: (f) => { cb = f as never },
    onExit: () => {},
    kill: () => {},
  }), { schedule: (fn) => { queued.push(fn) } })
  const sink = openAnswers({ cols: 120, rows: 30, write: () => {} })
  ;(cb as unknown as (m: { kind: string }) => void)({ kind: 'ready' })
  let k = 0
  const t0 = performance.now()
  for (const c of chunks(MIB, size)) {
    sink.feed(c)
    if (++k % perFlush === 0) while (queued.length) queued.shift()!()
  }
  while (queued.length) queued.shift()!()
  const ms = performance.now() - t0
  sink.close()
  _resetAnswerHostClientForTests()
  return { ms: Math.round(ms), posts, cloneMs: Math.round(cloneMs) }
}

describe('TERMQUERY model cost (diagnostic)', () => {
  it('measures', async () => {
    out.os = process.platform
    out.mib = MIB
    for (const size of [1024, 4096, 16384, 65536]) {
      out[`xterm_u11_${size}`] = await rawXterm(size, true)
      out[`xterm_plain_${size}`] = await rawXterm(size, false)
    }
    for (const size of [1024, 16384, 65536]) {
      out[`model_nosnap_${size}`] = await model(size, 0)
      out[`model_snap64k_${size}`] = await model(size, 65536)
    }
    for (const size of [1024, 16384, 65536]) out[`main_${size}`] = mainSide(size, 4)
    // A second pass of the first, for the spread of one machine.
    out.xterm_u11_16384_again = await rawXterm(16384, true)
    console.log(`[termquery bench] ${JSON.stringify(out)}`)
  }, 900_000)
})
