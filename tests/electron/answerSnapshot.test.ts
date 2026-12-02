// answerSnapshot: an answering model's state, taken and put back (src/main/answerSnapshot.ts).
//
// The seeded property test at the end is the round-trip proof the module's header points to: after any program, a
// model rebuilt from a snapshot and given what came after it, muted, ends in the original's exact state and answers
// every query as the original does. On a failure it prints the seed and the shrunk program; ANSWER_SNAPSHOT_SEED reruns
// a seed.

import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { Terminal } from '@xterm/headless'
import {
  APPLY_STEP_CELLS, SNAPSHOT_XTERM_VERSION, applySnapshot, charsToIdle, isTermSnapshot, parserIdle, snapshotOf, snapshotPrelude,
  snapshotSteps,
} from '../../src/main/answerSnapshot'
import { type AnswererSnapshot, type TerminalAnswerer, createTerminalAnswerer } from '../../src/main/terminalAnswerer'
import { type AnswerPalette, colorReply, resolvePalette } from '../../src/shared/terminalQueries'

const E = '\x1b'
const ST = `${E}\\`

const plain = (cols = 80, rows = 24): Terminal => new Terminal({ cols, rows, scrollback: 0, allowProposedApi: true })
const write = (t: Terminal, data: string): Promise<void> => new Promise((resolve) => t.write(data, resolve))
const snapOf = (a: TerminalAnswerer): Promise<AnswererSnapshot | null> => new Promise((resolve) => a.snapshot(resolve))

describe('answerSnapshot: the xterm it was written against', () => {
  it('is the installed @xterm/headless', () => {
    const main = createRequire(import.meta.url).resolve('@xterm/headless')
    const pkg = JSON.parse(readFileSync(join(dirname(main), '..', 'package.json'), 'utf8')) as { version: string }
    expect(pkg.version, 'another @xterm/headless is installed: check every internal read and write in ' +
      'src/main/answerSnapshot.ts against it, then set SNAPSHOT_XTERM_VERSION there').toBe(SNAPSHOT_XTERM_VERSION)
  })
})

describe('answerSnapshot: where the parser is between sequences', () => {
  it('is idle when fresh, and from there one unit settles any held surrogate half', () => {
    const t = plain()
    expect(parserIdle(t)).toBe(true)
    expect(charsToIdle(t, '')).toBe(0)
    expect(charsToIdle(t, 'abc')).toBe(1)
    t.dispose()
  })

  it('is not idle while it holds the first half of a surrogate pair, though the parser is at ground', async () => {
    const t = plain()
    await write(t, 'a\ud83d')
    expect(parserIdle(t)).toBe(false)
    expect(charsToIdle(t, '\ude00b')).toBe(1)
    await write(t, '\ude00')
    expect(parserIdle(t)).toBe(true)
    const whole = plain()
    await write(whole, 'a\ud83d\ude00')
    expect(t.buffer.active.cursorX).toBe(whole.buffer.active.cursorX) // the pair printed as one character
    whole.dispose()
    t.dispose()
  })

  it('a snapshot asked between the halves of a pair is taken after the pair, and a model rebuilt from it prints it', async () => {
    const outA: string[] = []
    const outB: string[] = []
    const A = createTerminalAnswerer({ cols: 40, rows: 10, write: (s) => outA.push(s) })
    A.feed('a\ud83d')
    const pending = snapOf(A)
    A.feed('\ude00b')
    const snap = await pending
    await A.flushed()
    expect([snap?.offset, snap?.term.normal.x]).toEqual([3, 3])
    const B = createTerminalAnswerer({ cols: 1, rows: 1, write: (s) => outB.push(s), restore: structuredClone(snap as AnswererSnapshot) })
    B.feed('b')
    for (const m of [A, B]) m.feed(`${E}[6n`)
    await Promise.all([A.flushed(), B.flushed()])
    expect([outA, outB]).toEqual([[`${E}[1;5R`], [`${E}[1;5R`]])
    A.dispose()
    B.dispose()
  })

  const PREFIXES = ['', `${E}]11;`, `${E}P$q`, `${E}[1;`, E, `${E}(`, '\ud83d', `${E}]0;x\ud83d`, `${E}_apc`, `${E}Pq#1`, `${E}_x\ud83d`]
  // A surrogate pair is one character to the parser; a half on its own, or a high half before a unit that is no low half,
  // is not one, and neither is a code unit past the high halves; a high half at the very end waits for what follows.
  const REST = [
    'abc', '?\x07rest', `r${ST}tail`, '\ude00x', ST, `5n${E}[6n`, '\x18', '\x1a', 'x'.repeat(10), '',
    '\ud83d\ude00\x07', '\ud83dz\x07', '\ud83d\ue000\x07', '\ue000\x07', '\ud83d',
  ]

  it('pumping by charsToIdle stops at the first idle point, never past it', async () => {
    const wrong: Array<[string, string, number, number]> = []
    for (const p of PREFIXES) {
      for (const c of REST) {
        // Where writing one unit at a time first finds the parser idle (-1: never).
        const ref = plain()
        await write(ref, p)
        let first = parserIdle(ref) ? 0 : -1
        for (let i = 0; first < 0 && i < c.length; i++) {
          await write(ref, c[i])
          if (parserIdle(ref)) first = i + 1
        }
        // The pump: up to where the parser could next be idle, then look.
        const t = plain()
        await write(t, p)
        let at = 0
        while (!parserIdle(t) && at < c.length) {
          const n = Math.max(1, charsToIdle(t, c.slice(at)))
          await write(t, c.slice(at, at + n))
          at += n
        }
        const stopped = parserIdle(t) ? at : -1
        if (stopped !== first) wrong.push([p, c, stopped, first])
        ref.dispose()
        t.dispose()
      }
    }
    // Every case that went wrong, at once: [prefix, rest, where the pump stopped, the first idle point].
    expect(wrong).toEqual([])
  })

  // Where xterm goes by its table, charsToIdle names the very unit, not just one at or before it: the parser never sees a
  // BOM, sees a high half only with the unit after it (in the same write or a later one), and sees that unit as it is.
  const EXACT: [string, string, number][] = [
    [`${E}_a`, '\ufeff\x18', 2], [`${E}_a`, '\ud83dz', 2], [`${E}_a`, '\ud800z', 2], [`${E}_a`, '\udbffz', 2],
    [`${E}_a`, '\ud7ffz', 1], [`${E}_a`, '\udc00z', 1], [`${E}_a`, '\ud83d\ude00z', 2], [`${E}_a\ud83d`, 'zz', 1],
    [`${E}_a\ud83d`, '\ufeffz', 1], [`${E}]0;\ud83d`, '\x07z', 1], [`${E}]0;\ud83d`, 'a\x90\x07\x07', 4],
    [`${E}]0;`, '\ud83d\ud83d\x07z', 3],
  ]

  it('charsToIdle names the very unit that hands the parser its way to ground', async () => {
    // Each [prefix, data, xterm's first idle point, charsToIdle's], all at once.
    const got: Array<[string, string, number, number]> = []
    for (const [p, c] of EXACT) {
      // Where writing one unit at a time first finds the parser idle (never: all of it).
      const ref = plain()
      await write(ref, p)
      let first = c.length
      for (let i = 0; i < c.length; i++) {
        await write(ref, c[i])
        if (parserIdle(ref)) { first = i + 1; break }
      }
      const t = plain()
      await write(t, p)
      got.push([p, c, first, charsToIdle(t, c)])
      ref.dispose()
      t.dispose()
    }
    expect(got).toEqual(EXACT.map(([p, c, n]) => [p, c, n, n]))
  })
})

describe('answerSnapshot: what a snapshot is', () => {
  it('puts back only the DEC modes it gives as booleans: one missing or malformed keeps the fresh model\'s', async () => {
    const t = plain(10, 3)
    await write(t, `${E}[?6h${E}[?7l${E}[?1h`)
    const s = snapshotOf(t)
    t.dispose()
    expect([s.dec.origin, s.dec.wraparound, s.dec.applicationCursorKeys]).toEqual([true, false, true])
    delete s.dec.origin
    ;(s.dec as Record<string, unknown>).wraparound = 'yes'
    const fresh = plain(10, 3)
    await write(fresh, snapshotPrelude(s))
    applySnapshot(fresh, s)
    const got = snapshotOf(fresh).dec
    fresh.dispose()
    expect([got.origin, got.wraparound, got.applicationCursorKeys]).toEqual([false, true, true])
  })

  it('rejects every malformed field', async () => {
    const t = plain(10, 3)
    await write(t, 'ab')
    const good = snapshotOf(t)
    t.dispose()
    expect(isTermSnapshot(good)).toBe(true)
    for (const bad of [null, 5, 'x', []]) expect(isTermSnapshot(bad)).toBe(false)
    type S = ReturnType<typeof snapshotOf>
    type B = S['normal']
    const top: Array<(s: S) => void> = [
      (s) => { s.cols = 0 }, (s) => { s.rows = 0 }, (s) => { s.cols = 1.5 },
      (s) => { (s as { alt: unknown }).alt = 1 },
      (s) => { (s as { normal: unknown }).normal = null }, (s) => { (s as { altBuffer: unknown }).altBuffer = {} },
      (s) => { (s as { dec: unknown }).dec = null }, (s) => { (s as { insert: unknown }).insert = 1 },
      (s) => { (s as { cursorHidden: unknown }).cursorHidden = 1 }, (s) => { (s as { convertEol: unknown }).convertEol = 1 },
      (s) => { (s as { cursorStyle: unknown }).cursorStyle = 'beam' }, (s) => { (s as { cursorBlink: unknown }).cursorBlink = 1 },
      (s) => { (s as { mouseProtocol: unknown }).mouseProtocol = 5 }, (s) => { (s as { mouseEncoding: unknown }).mouseEncoding = 5 },
      (s) => { s.fg = 1.5 }, (s) => { (s as { bg: unknown }).bg = 'x' }, (s) => { (s as { join: unknown }).join = null },
      (s) => { (s as { charset: unknown }).charset = [] }, (s) => { (s as { charset: unknown }).charset = { a: 1 } },
      (s) => { (s as { charset: unknown }).charset = 'x' },
      (s) => { (s as { charsets: unknown }).charsets = {} }, (s) => { s.charsets = [null, null, null] },
      (s) => { (s as { charsets: unknown[] }).charsets = [null, null, null, 5] },
      (s) => { s.glevel = 4 }, (s) => { s.glevel = -1 },
    ]
    const buf: Array<(b: B) => void> = [
      (b) => { (b as { rows: unknown }).rows = {} }, (b) => { (b as { tabs: unknown }).tabs = {} },
      (b) => { b.base = 0.5 }, (b) => { b.disp = -1 }, (b) => { b.disp = 1; b.base = 0 },
      (b) => { b.base = b.rows.length + 1 }, (b) => { b.max = 0 }, (b) => { b.max = 1.5 },
      (b) => { b.rows.push({ wrapped: false, runs: [] }); b.max = b.rows.length - 1 }, (b) => { b.x = 1.5 }, (b) => { (b as { y: unknown }).y = undefined }, (b) => { b.top = 0.5 }, (b) => { b.bottom = NaN },
      (b) => { b.savedX = 0.5 }, (b) => { b.savedY = 0.5 }, (b) => { b.savedFg = 0.5 }, (b) => { b.savedBg = 0.5 },
      (b) => { (b.rows as unknown[])[0] = null }, (b) => { (b.rows[0] as { wrapped: unknown }).wrapped = 1 },
      (b) => { (b.rows[0] as { runs: unknown }).runs = {} },
      (b) => { (b.rows[0].runs as unknown[])[0] = [0, ['a', 'b'], '11'] },
      (b) => { b.rows[0].runs[0][0] = -1 }, (b) => { b.rows[0].runs[0][0] = 1.5 },
      (b) => { (b.rows[0].runs[0] as unknown[])[1] = 'ab' }, (b) => { (b.rows[0].runs[0][1] as unknown[])[0] = 1 },
      (b) => { (b.rows[0].runs[0] as unknown[])[2] = 11 }, (b) => { b.rows[0].runs[0][2] = '1' },
      (b) => { b.rows[0].runs[0][2] = '13' }, (b) => { b.rows[0].runs[0][3] = 2 },
      (b) => { (b.tabs as unknown[]).push('a') }, (b) => { (b as { savedCharset: unknown }).savedCharset = [] },
    ]
    expect(good.normal.rows[0].runs[0]).toEqual([0, ['a', 'b'], '11', 0])
    for (const [i, f] of top.entries()) {
      const s = structuredClone(good)
      f(s)
      expect(isTermSnapshot(s), `top-level case ${i}`).toBe(false)
    }
    for (const [i, f] of buf.entries()) {
      for (const which of ['normal', 'altBuffer'] as const) {
        const s = structuredClone(good)
        if (which === 'altBuffer') s.altBuffer = structuredClone(s.normal)
        f(s[which])
        expect(isTermSnapshot(s), `buffer case ${i} in ${which}`).toBe(false)
      }
    }
    // A charset is a map of strings; one in the saved cursor too.
    const ok = structuredClone(good)
    ok.charset = { q: '─' }
    ok.charsets = [{ q: '─' }, null, null, null]
    ok.normal.savedCharset = { q: '─' }
    expect(isTermSnapshot(ok)).toBe(true)
  })

  it("carries scrollback up to the model's limit, wrap flags and where the screen starts included", async () => {
    const opts = { cols: 4, rows: 3, scrollback: 10, allowProposedApi: true }
    const t = new Terminal(opts)
    await write(t, 'a\r\nbbbbbb\r\nc\r\nd\r\ne')
    const s = snapshotOf(t)
    t.dispose()
    expect(s.normal.rows.map((r) => r.wrapped)).toEqual([false, false, true, false, false, false])
    expect([s.normal.base, s.normal.disp, s.normal.y]).toEqual([3, 3, 2])
    const u = new Terminal(opts)
    applySnapshot(u, s)
    expect(snapshotOf(u)).toEqual(s)
    // One whose screen starts past its last line gets blank lines to a full screen from there.
    s.normal.rows = s.normal.rows.slice(0, 4)
    const v = new Terminal(opts)
    applySnapshot(v, s)
    const got = snapshotOf(v).normal
    expect([got.rows.length, got.base, got.disp]).toEqual([6, 3, 3])
    expect(got.rows.slice(0, 4)).toEqual(s.normal.rows)
    expect(got.rows.slice(4).every((r) => !r.wrapped && r.runs.length === 0)).toBe(true)
    u.dispose()
    v.dispose()
  })

  it('keeps the limit a model once taller has, and the lines above its screen that a taller resize brings back', async () => {
    // xterm lowers a buffer's limit on a shorter resize only while it holds lines: the closed alternate screen keeps 8.
    const t = plain(10, 8)
    t.resize(10, 3)
    await write(t, `${E}[?1049hl1\r\nl2\r\nl3\r\nl4\r\nl5\r\nl6\r\nl7\r\nl8`)
    const s = snapshotOf(t)
    expect([s.normal.max, s.altBuffer.max, s.altBuffer.rows.length, s.altBuffer.base, s.altBuffer.y]).toEqual([3, 8, 8, 5, 2])
    const u = plain(10, 3)
    await write(u, snapshotPrelude(s))
    applySnapshot(u, s)
    expect(snapshotOf(u)).toEqual(s)
    for (const m of [t, u]) m.resize(10, 8)
    expect(snapshotOf(u)).toEqual(snapshotOf(t))
    expect([snapshotOf(u).altBuffer.base, snapshotOf(u).altBuffer.y]).toEqual([0, 7])
    t.dispose()
    u.dispose()
  })

  it("keeps the lines xterm's reflow leaves above a screen with no scrollback", async () => {
    const t = plain(42, 13)
    await write(t, `${E}#8`)
    t.resize(7, 23)
    const s = snapshotOf(t)
    t.dispose()
    expect([s.normal.rows.length, s.normal.base, s.normal.disp]).toEqual([23, 1, 1])
    const u = plain(7, 23)
    applySnapshot(u, s)
    expect(snapshotOf(u)).toEqual(s)
    u.dispose()
  })

  it('opens with the alternate screen only when that is the active one', async () => {
    const t = plain(10, 3)
    expect(snapshotPrelude(snapshotOf(t))).toBe('')
    await write(t, `${E}[?1049h`)
    expect(snapshotPrelude(snapshotOf(t))).toBe(`${E}[?1047h`)
    t.dispose()
  })

  it('puts a crafted snapshot into a model up to the limit it gives, and keeps mouse names it does not know out', async () => {
    const big = plain(10, 6)
    await write(big, 'r0\r\nr1\r\nr2\r\nr3\r\nr4\r\nr5')
    const s = snapshotOf(big)
    big.dispose()
    s.normal.base = 6 // a screen from the last line on: no more lines than the limit, 6
    s.altBuffer.rows = structuredClone(s.normal.rows) // the alternate screen is not active: it has no lines to take them
    s.mouseProtocol = 'BOGUS'
    s.mouseEncoding = 'BOGUS'
    const small = plain(10, 3)
    await write(small, snapshotPrelude(s))
    expect(() => applySnapshot(small, s)).not.toThrow()
    const got = snapshotOf(small)
    small.dispose()
    expect([got.normal.rows, got.normal.base, got.normal.max]).toEqual([s.normal.rows, 6, 6])
    expect(got.altBuffer.rows).toEqual([])
    expect([got.mouseProtocol, got.mouseEncoding]).toEqual(['NONE', 'DEFAULT'])
    // A limit below the lines a buffer already has is not taken: xterm would keep the lines past it.
    s.normal = { ...s.normal, rows: s.normal.rows.slice(0, 2), base: 0, max: 2 }
    const three = plain(10, 3)
    applySnapshot(three, s)
    expect([snapshotOf(three).normal.rows.length, snapshotOf(three).normal.max]).toEqual([3, 3])
    three.dispose()
  })
})

// Every query terminalAnswerer answers, none of which moves the cursor or changes a mode.
const QUERIES: string[] = [
  `${E}[6n`, `${E}[?6n`, `${E}[c`, `${E}[>c`, `${E}[5n`,
  ...[2, 4, 12, 20].map((m) => `${E}[${m}$p`),
  ...[1, 3, 6, 7, 8, 9, 12, 25, 45, 47, 66, 67, 1000, 1002, 1003, 1004, 1005, 1006, 1015, 1016, 1047, 1048, 1049, 2004]
    .map((m) => `${E}[?${m}$p`),
  ...['r', '"q', ' q', 'm', '"p'].map((s) => `${E}P$q${s}${ST}`),
  ...['10', '11', '12', '4;1', '4;200'].map((i) => `${E}]${i};?${ST}`),
]

const CUSTOM: AnswerPalette = resolvePalette({ foreground: '#a0b0c0', background: '#102030', cursor: '#ff00ff', red: '#123456' })
const PALETTES: AnswerPalette[] = [resolvePalette(null), CUSTOM]

/** Each query's answer, one query at a time. */
async function answersTo(a: TerminalAnswerer, out: string[], queries: string[]): Promise<string[]> {
  const got: string[] = []
  for (const q of queries) {
    out.length = 0
    a.feed(q)
    await a.flushed()
    got.push(out.join(''))
  }
  return got
}

describe('answerSnapshot: every answer that reads state reads it from the snapshot', () => {
  it('a model rebuilt from a rich state answers every query as the original, where a fresh one would not', async () => {
    const outA: string[] = []
    const A = createTerminalAnswerer({ cols: 60, rows: 24, palette: CUSTOM, appMouse: true, write: (s) => outA.push(s) })
    for (const part of [
      `${E}[?1h${E}[?6h${E}[?7l${E}[?45h${E}[?66h${E}[?1004h${E}[?2004h`, // DEC private modes
      `${E}[?1002h${E}[?1006h`, // mouse tracking and its encoding (programs may have the mouse)
      `${E}[?12h${E}[?25l${E}[4h${E}[20h${E}[5 q${E}[1"q`, // blink, hidden cursor, IRM, LNM, DECSCUSR, DECSCA
      `${E}[3;20r`, // margins, and origin mode makes CPR count from row 3
      `${E}[3g${E}[1;5H${E}H${E}[1;17H${E}H`, // tab stops at 5 and 17 only
      `${E}]11;rgb:12/34/56${ST}${E}]4;1;rgb:aa/bb/cc${ST}`, // colours the program set
      `${E}(0lqqk${E}[2;3H${E}7`, // line drawing, DECSC on the main screen
      `${E}[?1049h${E}[5;22r${E}[4;9Hwide 漢字${E}7${E}[2;2H`, // the alternate screen, its own margins, DECSC there too
    ]) A.feed(part)
    const snap = await snapOf(A)
    expect(snap).not.toBeNull()
    const outB: string[] = []
    const B = createTerminalAnswerer({ cols: 1, rows: 1, write: (s) => outB.push(s), restore: structuredClone(snap as AnswererSnapshot) })
    const outF: string[] = []
    const F = createTerminalAnswerer({ cols: 60, rows: 24, write: (s) => outF.push(s) })
    const a = await answersTo(A, outA, QUERIES)
    const b = await answersTo(B, outB, QUERIES)
    const f = await answersTo(F, outF, QUERIES)
    for (const m of [A, B, F]) m.dispose()
    expect(b).toEqual(a)
    expect(a.every((x) => x !== '')).toBe(true)
    const stateful = [
      `${E}[6n`, `${E}[?6n`, `${E}[4$p`, `${E}[20$p`,
      ...[1, 6, 7, 12, 25, 45, 47, 66, 1002, 1004, 1006, 1047, 1049, 2004].map((m) => `${E}[?${m}$p`),
      `${E}P$qr${ST}`, `${E}P$q"q${ST}`, `${E}P$q q${ST}`,
      ...['10', '11', '12', '4;1'].map((i) => `${E}]${i};?${ST}`),
    ]
    const differ = QUERIES.filter((_, i) => a[i] !== f[i])
    expect(differ).toEqual(QUERIES.filter((q) => stateful.includes(q)))
  })

  it('a snapshot of a full screen is small enough to send every 64 KiB', async () => {
    for (const [cols, rows] of [[80, 24], [200, 60]]) {
      const t = plain(cols, rows)
      await write(t, '漢x'.repeat((cols * rows) / 3) + 'y'.repeat(cols * rows - ((cols * rows) / 3) * 3))
      const bytes = Buffer.byteLength(JSON.stringify(snapshotOf(t)))
      t.dispose()
      console.log(`[answerSnapshot] snapshot of a full ${cols}x${rows} screen: ${bytes} bytes of JSON`)
      expect(bytes).toBeLessThan(cols * rows * 16)
    }
  })

  it('a big snapshot goes back in steps of at most APPLY_STEP_CELLS cells, to the same state as all at once', async () => {
    const [cols, rows] = [600, 200] // 120K cells a screen, both screens full; nothing clamps a terminal's size
    const t = plain(cols, rows)
    await write(t, `${E}[31m` + '漢x'.repeat(cols * rows / 3) + `${E}[?1049h` + 'a'.repeat(cols * rows - 1))
    const snap = snapshotOf(t)
    t.dispose()
    const fresh = async (): Promise<Terminal> => { const m = plain(cols, rows); await write(m, snapshotPrelude(snap)); return m }
    const whole = await fresh()
    applySnapshot(whole, structuredClone(snap))
    const stepped = await fresh()
    const proto = Object.getPrototypeOf((stepped as unknown as {
      _core: { _bufferService: { buffers: { normal: { lines: { get(y: number): object } } } } }
    })._core._bufferService.buffers.normal.lines.get(0)) as { setCellFromCodepoint: (...a: unknown[]) => void }
    const real = proto.setCellFromCodepoint
    let cells = 0
    proto.setCellFromCodepoint = function (...a: unknown[]) { cells++; real.apply(this, a) }
    const per: number[] = []
    const ms: number[] = []
    try {
      for (const step of snapshotSteps(stepped, structuredClone(snap))) {
        cells = 0
        const t0 = performance.now()
        step()
        ms.push(performance.now() - t0)
        per.push(cells)
      }
    } finally {
      proto.setCellFromCodepoint = real
    }
    const total = per.reduce((a, b) => a + b, 0)
    console.log(`[answerSnapshot] ${cols}x${rows} put back: ${total} cells in ${per.length} steps, the longest ` +
      `${Math.max(...ms).toFixed(1)} ms, all ${ms.reduce((a, b) => a + b, 0).toFixed(1)} ms`)
    expect(total).toBeGreaterThan(cols * rows)
    expect(Math.max(...per)).toBeLessThanOrEqual(APPLY_STEP_CELLS)
    expect(per.length).toBeGreaterThanOrEqual(Math.ceil(total / APPLY_STEP_CELLS))
    expect(snapshotOf(stepped)).toEqual(snapshotOf(whole))
    expect(snapshotOf(stepped)).toEqual(snap)
    whole.dispose()
    stepped.dispose()
  })

  it('a model rebuilt from a big snapshot sets it one step per xterm write, muted, then answers from it', async () => {
    const [cols, rows] = [600, 200]
    const A = createTerminalAnswerer({ cols, rows, write: () => undefined })
    A.feed('漢x'.repeat(cols * rows / 3) + `${E}[7;9H`)
    const snap = (await snapOf(A)) as AnswererSnapshot
    A.dispose()
    const steps = snapshotSteps(plain(cols, rows), snap.term).length
    expect(steps).toBeGreaterThan(Math.ceil(cols * rows / APPLY_STEP_CELLS))
    expect(steps).toBeGreaterThan(Math.ceil(cols * rows / (16 * 1024))) // the bound the design states, not the constant
    const spy = vi.spyOn(Terminal.prototype, 'write')
    const out: string[] = []
    try {
      const B = createTerminalAnswerer({ cols: 1, rows: 1, write: (d) => out.push(d), restore: structuredClone(snap) })
      await B.flushed()
      const writes = spy.mock.calls.length
      expect(writes).toBeGreaterThanOrEqual(steps) // each step its own write (the first shares the prelude's)
      B.feed(`${E}[6n`)
      await B.flushed()
      B.dispose()
    } finally {
      spy.mockRestore()
    }
    expect(out).toEqual([`${E}[7;9R`])
  })

  it('rebuilds and replays without a byte to the pty, then answers each live query once', async () => {
    const A = createTerminalAnswerer({ cols: 40, rows: 10, write: () => undefined })
    A.feed(`abc${E}[?25l`)
    const snap = await snapOf(A)
    A.dispose()
    const out: string[] = []
    const B = createTerminalAnswerer({ cols: 1, rows: 1, write: (s) => out.push(s), restore: structuredClone(snap as AnswererSnapshot) })
    B.seed(`${E}[6n${E}[c${E}]11;?${ST}${E}[?25$p`)
    B.resize(50, 12)
    B.seed(`${E}[5n`)
    await B.flushed()
    expect(out).toEqual([])
    B.feed(`${E}[6n${E}[c${E}]11;?${ST}${E}[?25$p`)
    await B.flushed()
    B.dispose()
    expect(out).toEqual([`${E}[1;4R`, `${E}[?1;2c`, colorReply('11', [0, 0, 0]), `${E}[?25;2$y`])
  })
})

// ---- the property test ----

type Rnd = () => number
type Item = { d: string } | { r: [number, number] } | { p: number } | { m: boolean } | { snap: true }
interface Init { cols: number; rows: number; p: number; m: boolean }

function mulberry32(seed: number): Rnd {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const int = (r: Rnd, lo: number, hi: number): number => lo + Math.floor(r() * (hi - lo + 1))
const pick = <T>(r: Rnd, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]
const hx = (r: Rnd): string => int(r, 0, 255).toString(16).padStart(2, '0')

const TEXT = ['hello', 'wörld ', '漢字', '😀', 'é', '́', '❤️', 'lqqk', ' ', 'ab\tcd']
const DEC = [1, 6, 7, 9, 12, 25, 45, 47, 66, 1000, 1002, 1003, 1004, 1005, 1006, 1015, 1016, 1047, 1048, 1049, 2004]
const TOKENS: Array<(r: Rnd) => string> = [
  (r) => pick(r, TEXT),
  (r) => 'x'.repeat(int(r, 1, 120)),
  (r) => pick(r, ['\r', '\n', '\b', '\t', '\x0b', '\x0c', '\x07', '\r\n']),
  (r) => `${E}[${int(r, 0, 30)};${int(r, 0, 130)}H`,
  (r) => `${E}[${int(r, 0, 40)}${pick(r, ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'd', 'e', 'a', '`'])}`,
  (r) => `${E}[${int(r, 0, 30)};${int(r, 0, 30)}r`,
  () => `${E}[r`,
  (r) => `${E}[?${pick(r, DEC)}${pick(r, ['h', 'l'])}`,
  (r) => `${E}[${pick(r, [4, 20])}${pick(r, ['h', 'l'])}`,
  (r) => `${E}[${int(r, 0, 6)} q`,
  (r) => `${E}[${pick(r, ['0', '1;31', '4:3', '58;5;3', '7', '38;2;1;2;3', '48;5;200', '22;24'])}m`,
  (r) => `${E}[${int(r, 0, 2)}"q`,
  (r) => pick(r, [`${E}7`, `${E}8`, `${E}[s`, `${E}[u`]),
  (r) => pick(r, [`${E}H`, `${E}[0g`, `${E}[3g`, `${E}[2I`, `${E}[Z`]),
  (r) => `${E}[${pick(r, ['', '?'])}${int(r, 0, 3)}${pick(r, ['J', 'K'])}`,
  (r) => `${E}[${int(r, 0, 12)}${pick(r, ['L', 'M', '@', 'P', 'X', 'S', 'T', 'b'])}`,
  (r) => pick(r, [`${E}M`, `${E}D`, `${E}E`]),
  (r) => `${E}]${pick(r, [`4;${int(r, 0, 255)}`, '10', '11', '12'])};rgb:${hx(r)}/${hx(r)}/${hx(r)}${pick(r, [ST, '\x07'])}`,
  (r) => pick(r, [`${E}]104\x07`, `${E}]104;3${ST}`, `${E}]110\x07`, `${E}]111${ST}`, `${E}]112\x07`]),
  (r) => `${E}]0;${'t'.repeat(int(r, 0, 3000))}\x07`,
  (r) => `${E}Pq${'#0;2;0;0;0#0~~@@vv-'.repeat(int(r, 1, 400))}${ST}`,
  (r) => pick(r, [`${E}[!p`, `${E}c`]),
  (r) => pick(r, [`${E}(0`, `${E}(B`, `${E})0`, `${E}(A`, `${E}*0`, `${E}+B`, '\x0e', '\x0f', `${E}n`, `${E}o`]),
  () => `${E}#8`,
  (r) => pick(r, [`${E}[14t`, `${E}[18t`, `${E}[22;0t`, `${E}[23;0t`, `${E}[8;10;40t`, `${E}[20t`]),
  (r) => pick(r, QUERIES),
]

/** DECSC on the main screen, then on the alternate one, which stays active. */
const altBlock = (r: Rnd): string =>
  `${E}[${int(r, 2, 9)};${int(r, 2, 9)}H${E}7${E}[?${pick(r, [47, 1047, 1049])}h${E}[${int(r, 2, 9)};${int(r, 2, 9)}H${E}7`

function program(r: Rnd): Item[] {
  const items: Item[] = []
  for (let n = int(r, 3, 14); n > 0; n--) {
    const k = r()
    if (k < 0.62) {
      let s = ''
      for (let j = int(r, 1, 10); j > 0; j--) s += (r() < 0.4 ? pick(r, TOKENS.slice(0, 3)) : pick(r, TOKENS))(r)
      // Cut anywhere, inside sequences and surrogate pairs too.
      for (let at = 0; at < s.length;) {
        const len = r() < 0.3 ? s.length - at : int(r, 1, Math.ceil((s.length - at) / 2))
        items.push({ d: s.slice(at, at + len) })
        at += len
      }
    } else if (k < 0.8) {
      items.push({ r: r() < 0.15 ? [pick(r, [0, -1, 1.5, 80]), pick(r, [24, 0, 2.5])] : [int(r, 2, 120), int(r, 1, 50)] })
    } else if (k < 0.9) {
      items.push({ p: int(r, 0, 1) })
    } else {
      items.push({ m: r() < 0.5 })
    }
  }
  const at = int(r, 0, items.length)
  const block: Item[] = r() < 0.3 ? [{ d: altBlock(r) }] : []
  // The last item ends any string left open, so the final state is at a point between sequences.
  return [...items.slice(0, at), ...block, { snap: true }, ...items.slice(at), { d: ST }]
}

const validResize = (it: Item): boolean =>
  'r' in it && it.r.every((n) => Number.isInteger(n) && n > 0)

function firstDiff(a: unknown, b: unknown, path = ''): string | null {
  if (Object.is(a, b)) return null
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    if (Array.isArray(a) !== Array.isArray(b)) return `${path}: an array and an object`
    const x = a as Record<string, unknown>
    const y = b as Record<string, unknown>
    for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) {
      const d = firstDiff(x[k], y[k], `${path}.${k}`)
      if (d) return d
    }
    return null
  }
  return `${path}: ${JSON.stringify(a)} against ${JSON.stringify(b)}`
}

/** What comes after (offset, ops) in the program's stream, walked as answerHostClient walks its journal. */
function after(items: Item[], offset: number, ops: number): Item[] | string {
  let o = 0
  let n = 0
  let i = 0
  const head: Item[] = []
  for (; i < items.length && (o < offset || n < ops); i++) {
    const it = items[i]
    if ('d' in it) {
      const k = Math.min(it.d.length, offset - o)
      if (k <= 0) return `output at ${o} before the snapshot's ops (${n} of ${ops}) were reached`
      o += k
      if (k < it.d.length) { head.push({ d: it.d.slice(k) }); i++; break }
    } else {
      if (n >= ops) return `an op at ${n} before the snapshot's output (${o} of ${offset}) was reached`
      n++
    }
  }
  if (o !== offset || n !== ops) return `the snapshot (${offset}, ${ops}) is past the program (${o}, ${n})`
  return [...head, ...items.slice(i)]
}

/** Every step a query or a change, none of which the program could have hidden from the snapshot. */
const SUITE: Array<string | [number, number]> = [
  ...QUERIES,
  `${E}8${E}[6n`, `\t${E}[6n`, `${E}[3b${E}[6n`, `\b${E}[6n`, `${E}[?1049l${E}[6n${E}[?1049$p`, `${E}[?2J${E}[6n`,
  [10, 5], `${E}[6n`, [150, 60], `${E}[6n${E}[?6n`,
  `${'y'.repeat(200)}${E}[6n`, `${'\n'.repeat(30)}${E}[6n`, `${`${E}M`.repeat(30)}${E}[6n`,
]

interface Outcome { fail: string | null; mid: boolean; around: boolean; altSaved: boolean }

async function runProgram(init: Init, items: Item[]): Promise<Outcome> {
  const made: TerminalAnswerer[] = []
  const model = (out: string[], restore?: AnswererSnapshot): TerminalAnswerer => {
    const a = createTerminalAnswerer({
      cols: init.cols, rows: init.rows, palette: PALETTES[init.p], appMouse: init.m, write: (s) => out.push(s), restore,
    })
    made.push(a)
    return a
  }
  const apply = (a: TerminalAnswerer, it: Item, live: boolean): void => {
    if ('d' in it) { if (live) a.feed(it.d); else a.seed(it.d) } else if ('r' in it) a.resize(it.r[0], it.r[1])
    else if ('p' in it) a.setPalette(PALETTES[it.p])
    else if ('m' in it) a.setAppMouse(it.m)
  }
  const out: Outcome = { fail: null, mid: false, around: false, altSaved: false }
  try {
    const outA: string[] = []
    const outC: string[] = []
    const A = model(outA) // snapshotted at the mark
    const C = model(outC) // never snapshotted: what A must still be
    let asked: Promise<AnswererSnapshot | null> | null = null
    let markOffset = 0
    let markOps = 0
    let fed = 0
    let ops = 0
    const stream: Item[] = []
    for (const it of items) {
      if ('snap' in it) { markOffset = fed; markOps = ops; asked = snapOf(A); continue }
      stream.push(it)
      apply(A, it, true)
      apply(C, it, true)
      if ('d' in it) fed += it.d.length
      else ops++
    }
    const snap = await asked
    if (!snap) return { ...out, fail: 'no snapshot' }
    if (snap.offset < markOffset || snap.ops < markOps) return { ...out, fail: `snapshot (${snap.offset}, ${snap.ops}) before its mark (${markOffset}, ${markOps})` }
    const mark = items.findIndex((it) => 'snap' in it)
    out.mid = snap.offset > markOffset
    out.around = items.slice(0, mark).some(validResize) && items.slice(mark).some(validResize)
    out.altSaved = snap.term.alt && (snap.term.normal.savedX + snap.term.normal.savedY > 0) &&
      (snap.term.altBuffer.savedX + snap.term.altBuffer.savedY > 0)
    const [finalA, finalC] = await Promise.all([snapOf(A), snapOf(C)])
    const dC = firstDiff(finalA, finalC, 'final A/C') ?? firstDiff(outA, outC, 'answers A/C')
    if (dC) return { ...out, fail: dC }

    // Rebuilt and asked straight away: the snapshot itself.
    const out0: string[] = []
    const B0 = model(out0, structuredClone(snap))
    const d0 = firstDiff(await snapOf(B0), snap, 'rebuilt')
    if (d0) return { ...out, fail: d0 }

    // Rebuilt, then everything after the snapshot replayed: not a byte to the pty, and A's exact final state.
    const rest = after(stream, snap.offset, snap.ops)
    if (typeof rest === 'string') return { ...out, fail: rest }
    const outB: string[] = []
    const B = model(outB, structuredClone(snap))
    for (const it of rest) apply(B, it, false)
    await B.flushed()
    if (outB.length) return { ...out, fail: `the replay wrote ${JSON.stringify(outB)}` }
    const dB = firstDiff(await snapOf(B), finalA, 'replayed')
    if (dB) return { ...out, fail: dB }

    // And from there, every query answered as A answers it. The suite goes to both at once, as a pty hands output over:
    // each parse waits on a timer in xterm, and a timer step by step costs 16 ms a step on Windows, minutes a run.
    outA.length = 0
    outB.length = 0
    for (const m of [A, B]) {
      for (const step of SUITE) {
        if (typeof step === 'string') m.feed(step)
        else m.resize(step[0], step[1])
      }
    }
    await Promise.all([A.flushed(), B.flushed()])
    const d = firstDiff(outB, outA, 'answers to the suite')
    if (d) return { ...out, fail: d }
    if (outA.length < QUERIES.length) return { ...out, fail: `the suite got ${outA.length} answers, fewer than its queries` }
    return out
  } catch (e) {
    return { ...out, fail: `threw: ${(e as Error).stack ?? String(e)}` }
  } finally {
    for (const m of made) m.dispose()
  }
}

async function runWithin(init: Init, items: Item[], ms = 20_000): Promise<Outcome> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<Outcome>((resolve) => {
    timer = setTimeout(() => resolve({ fail: 'timed out', mid: false, around: false, altSaved: false }), ms)
  })
  try {
    return await Promise.race([runProgram(init, items), late])
  } finally {
    clearTimeout(timer)
  }
}

/** The smallest program found, by deleting items and halving output, that still fails the same way. */
async function shrink(init: Init, items: Item[], fail: string): Promise<{ items: Item[]; fail: string }> {
  let best = items
  let msg = fail
  const timedOut = fail === 'timed out'
  let budget = 400
  for (let progress = true; progress && budget > 0;) {
    progress = false
    // The mark and the closing ST stay.
    for (let i = 0; i < best.length - 1 && !progress && budget > 0; i++) {
      const it = best[i]
      if ('snap' in it) continue
      const tries: Item[][] = [best.filter((_, j) => j !== i)]
      if ('d' in it && it.d.length > 1) {
        const h = it.d.length >> 1
        tries.push(best.map((x, j) => (j === i ? { d: it.d.slice(0, h) } : x)))
        tries.push(best.map((x, j) => (j === i ? { d: it.d.slice(h) } : x)))
      }
      for (const t of tries) {
        budget--
        const o = await runWithin(init, t)
        if (o.fail && (o.fail === 'timed out') === timedOut) { best = t; msg = o.fail; progress = true; break }
      }
    }
  }
  return { items: best, fail: msg }
}

describe('answerSnapshot: the round trip, after any program (seeded property test)', () => {
  it('200 programs: rebuilt from the snapshot plus what followed, a model is the original and answers as it', async () => {
    const seed = Number(process.env.ANSWER_SNAPSHOT_SEED ?? 20261201)
    const r = mulberry32(seed)
    const tally = { mid: 0, around: 0, altSaved: 0 }
    for (let i = 0; i < 200; i++) {
      const init: Init = { cols: int(r, 20, 100), rows: int(r, 5, 40), p: int(r, 0, 1), m: r() < 0.5 }
      const items = program(r)
      const o = await runWithin(init, items)
      if (o.fail) {
        const s = await shrink(init, items, o.fail)
        const report = `program ${i} of seed ${seed} failed: ${s.fail}\nshrunk program: ${JSON.stringify({ init, items: s.items })}`
        console.error(`[answerSnapshot] ${report}`)
        throw new Error(report)
      }
      if (o.mid) tally.mid++
      if (o.around) tally.around++
      if (o.altSaved) tally.altSaved++
    }
    console.log(`[answerSnapshot] seed ${seed}: 200 programs passed; ${tally.mid} marks inside a sequence, ` +
      `${tally.around} with valid resizes before and after the mark, ${tally.altSaved} snapshotted on the alternate ` +
      'screen with DECSC in both buffers')
    expect(tally.mid).toBeGreaterThanOrEqual(20)
    expect(tally.around).toBeGreaterThanOrEqual(20)
    expect(tally.altSaved).toBeGreaterThanOrEqual(10)
  }, 300_000)
})
