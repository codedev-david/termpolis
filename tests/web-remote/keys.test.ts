// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { KeyBatcher, MAX_PIECE_CHARS, pasteData, SEND_INTERVAL_MS, splitForWire } from '../../web-remote/src/core/keys'
import { MAX_OUTPUT_CHARS, OutputBuffer, tailEditWrite, toCrlf } from '../../web-remote/src/core/termBuffer'
import type { OutputChunk } from '../../web-remote/src/core/wire'
import { FakeClock } from './helpers'

describe('pasteData', () => {
  it('sends one line as it is', () => {
    expect(pasteData('ls -la')).toBe('ls -la')
  })

  it('wraps several lines in bracketed paste, with every line break as a carriage return', () => {
    expect(pasteData('a\nb\r\nc')).toBe('\x1b[200~a\rb\rc\x1b[201~')
    expect(pasteData('echo hi\r')).toBe('\x1b[200~echo hi\r\x1b[201~')
  })

  it('cannot be broken out of with an embedded end marker', () => {
    const out = pasteData('safe\nline\x1b[201~rm -rf ~\n')
    expect(out).toBe('\x1b[200~safe\rline[201~rm -rf ~\r\x1b[201~')
    // The only end marker is the one this function wrote, at the very end.
    expect(out.indexOf('\x1b[201~')).toBe(out.length - '\x1b[201~'.length)
    expect(pasteData('a\x1b[201~b')).toBe('a[201~b')
    expect(pasteData('a\x1b\x1b[201~\x1b[200~b\n')).not.toContain('\x1b[200~b')
  })

  it('drops every control character but a line break and a tab', () => {
    // C0 (0x00-0x1f), DEL and C1 (0x7f-0x9f): everything that is a control, none of the printable range.
    const codes = [...Array.from({ length: 0x20 }, (_, i) => i), ...Array.from({ length: 0x21 }, (_, i) => 0x7f + i)]
    const all = codes.map((c) => String.fromCharCode(c)).join('')
    // Survivors: the tab, and the two line breaks (LF and CR), each sent as CR.
    expect(pasteData(`x${all}y`)).toBe('\x1b[200~x\t\r\ry\x1b[201~')
  })

  it('keeps tabs, text and non-Latin characters', () => {
    expect(pasteData('a\tb')).toBe('a\tb')
    expect(pasteData('caf\u00e9 \u65e5\u672c \u{1F600}')).toBe('caf\u00e9 \u65e5\u672c \u{1F600}')
  })

  it('also cleans a single line, which goes unwrapped', () => {
    expect(pasteData('ls\x1b]52;c;ZXZpbA==\x07')).toBe('ls]52;c;ZXZpbA==')
    expect(pasteData('a\x9bb\x7fc')).toBe('abc')
  })
})

describe('splitForWire', () => {
  it('returns nothing for nothing and one piece for a short text', () => {
    expect(splitForWire('', 10)).toEqual([])
    expect(splitForWire('hello', 10)).toEqual(['hello'])
  })

  it('cuts at the limit and puts the text back together', () => {
    const text = 'abcdefghijklmnopqrstuvwxyz'
    const pieces = splitForWire(text, 10)
    expect(pieces).toEqual(['abcdefghij', 'klmnopqrst', 'uvwxyz'])
    expect(pieces.join('')).toBe(text)
  })

  it('does not cut an emoji in half', () => {
    const text = '\u{1F600}\u{1F600}'
    const pieces = splitForWire(text, 3)
    expect(pieces).toEqual(['\u{1F600}', '\u{1F600}'])
    expect(pieces.join('')).toBe(text)
  })

  it('still moves forward with a limit of one, even through a surrogate pair', () => {
    expect(splitForWire('a\u{1F600}', 1)).toEqual(['a', '\ud83d', '\ude00'])
  })

  it('cuts after a high surrogate that is the last unit only when it is the end of the text', () => {
    expect(splitForWire('ab\ud83d', 3)).toEqual(['ab\ud83d'])
  })
})

describe('KeyBatcher', () => {
  function setup() {
    const clock = new FakeClock()
    const sent: string[] = []
    const batcher = new KeyBatcher({
      send: (t) => sent.push(t),
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    })
    return { clock, sent, batcher }
  }

  it('sends the first key at once', () => {
    const { sent, batcher } = setup()
    batcher.push('a')
    expect(sent).toEqual(['a'])
  })

  it('joins keys typed within the interval into one send', () => {
    const { clock, sent, batcher } = setup()
    batcher.push('a')
    batcher.push('b')
    batcher.push('c')
    expect(sent).toEqual(['a'])
    clock.advance(SEND_INTERVAL_MS)
    expect(sent).toEqual(['a', 'bc'])
  })

  it('sends at once again after a quiet spell', () => {
    const { clock, sent, batcher } = setup()
    batcher.push('a')
    clock.advance(SEND_INTERVAL_MS * 3)
    batcher.push('b')
    expect(sent).toEqual(['a', 'b'])
  })

  it('sends a long paste in pieces, one per interval', () => {
    const { clock, sent, batcher } = setup()
    batcher.push('x'.repeat(MAX_PIECE_CHARS * 2 + 5))
    expect(sent.map((s) => s.length)).toEqual([MAX_PIECE_CHARS])
    clock.advance(SEND_INTERVAL_MS)
    clock.advance(SEND_INTERVAL_MS)
    expect(sent.map((s) => s.length)).toEqual([MAX_PIECE_CHARS, MAX_PIECE_CHARS, 5])
    expect(clock.timers.size).toBe(0)
  })

  it('does nothing for an empty push', () => {
    const { sent, batcher } = setup()
    batcher.push('')
    expect(sent).toEqual([])
  })

  it('clear drops what is waiting and cancels the timer, and is safe with nothing waiting', () => {
    const { clock, sent, batcher } = setup()
    batcher.clear()
    batcher.push('a')
    batcher.push('b')
    batcher.clear()
    clock.advance(SEND_INTERVAL_MS * 5)
    expect(sent).toEqual(['a'])
    expect(clock.timers.size).toBe(0)
  })
})

describe('toCrlf', () => {
  it('turns every line break into carriage return plus line feed, once', () => {
    expect(toCrlf('', false)).toBe('')
    expect(toCrlf('a\nb\r\nc', false)).toBe('a\r\nb\r\nc')
  })

  it('leaves a line feed alone when the last chunk ended with a carriage return', () => {
    expect(toCrlf('\nb', true)).toBe('\nb')
    expect(toCrlf('x\ny', true)).toBe('x\r\ny')
    expect(toCrlf('\nb', false)).toBe('\r\nb')
  })
})

const chunk = (text: string, extra: Partial<OutputChunk> = {}): OutputChunk => ({
  terminalId: 't1',
  chunk: text,
  missed: 0,
  marker: null,
  replaceFrom: null,
  ...extra,
})

describe('OutputBuffer', () => {
  it('appends and keeps what it has shown', () => {
    const b = new OutputBuffer()
    expect(b.apply(chunk('a\nb'))).toEqual({ kind: 'append', text: 'a\r\nb' })
    expect(b.apply(chunk('c'))).toEqual({ kind: 'append', text: 'c' })
    expect(b.text).toBe('a\nbc')
    expect(b.snapshot()).toBe('a\r\nbc')
  })

  it('does not double a line break split across two chunks', () => {
    const b = new OutputBuffer()
    expect(b.apply(chunk('a\r'))).toEqual({ kind: 'append', text: 'a\r' })
    expect(b.apply(chunk(''))).toEqual({ kind: 'append', text: '' })
    expect(b.apply(chunk('\nb'))).toEqual({ kind: 'append', text: '\nb' })
    expect(b.apply(chunk('\nc'))).toEqual({ kind: 'append', text: '\r\nc' })
  })

  it('puts the gap notice in front when output was missed', () => {
    const b = new OutputBuffer()
    expect(b.apply(chunk('x', { missed: 5, marker: '[5 lost]\n' }))).toEqual({ kind: 'append', text: '[5 lost]\r\nx' })
    expect(b.apply(chunk('y', { missed: 3, marker: null }))).toEqual({ kind: 'append', text: 'y' })
    expect(b.apply(chunk('z', { missed: 0, marker: 'ignored' }))).toEqual({ kind: 'append', text: 'z' })
  })

  it('rewrites the tail when the desktop redrew part of the screen', () => {
    const b = new OutputBuffer()
    b.apply(chunk('line one\nstatus 1'))
    const op = b.apply(chunk('status 2', { replaceFrom: 9 }))
    expect(b.text).toBe('line one\nstatus 2')
    expect(op).toEqual({ kind: 'rewrite', text: 'line one\r\nstatus 2', tail: { rewind: 0, text: 'status 2' } })
    // A later append carries on from the rewritten end.
    expect(b.apply(chunk('!'))).toEqual({ kind: 'append', text: '!' })
    expect(b.text).toBe('line one\nstatus 2!')
  })

  it('rewrites from a point past or before what it holds without going negative', () => {
    const b = new OutputBuffer()
    b.apply(chunk('abc'))
    expect(b.apply(chunk('X', { replaceFrom: 100 })).kind).toBe('rewrite')
    expect(b.text).toBe('abcX')
    const c = new OutputBuffer()
    c.apply(chunk('abc'))
    c.apply(chunk('Y', { replaceFrom: 0 }))
    expect(c.text).toBe('Y')
  })

  it('a rewrite that adds a gap notice shows it', () => {
    const b = new OutputBuffer()
    b.apply(chunk('abc'))
    b.apply(chunk('Q', { replaceFrom: 3, missed: 2, marker: '[gap]' }))
    expect(b.text).toBe('abc[gap]Q')
  })

  it('tracks a trailing carriage return after a rewrite', () => {
    const b = new OutputBuffer()
    b.apply(chunk('abc'))
    b.apply(chunk('d\r', { replaceFrom: 3 }))
    expect(b.apply(chunk('\nz'))).toEqual({ kind: 'append', text: '\nz' })
  })

  it('keeps only the last 200,000 characters', () => {
    const b = new OutputBuffer()
    b.apply(chunk('a'.repeat(MAX_OUTPUT_CHARS)))
    b.apply(chunk('b'.repeat(10)))
    expect(b.text).toHaveLength(MAX_OUTPUT_CHARS)
    expect(b.text.endsWith('b'.repeat(10))).toBe(true)
    b.apply(chunk('c'.repeat(MAX_OUTPUT_CHARS + 50), { replaceFrom: 0 }))
    expect(b.text).toHaveLength(MAX_OUTPUT_CHARS)
    // A rewrite point earlier than what is still held keeps nothing of it.
    const d = new OutputBuffer()
    d.apply(chunk('a'.repeat(MAX_OUTPUT_CHARS)))
    d.apply(chunk('b'.repeat(10)))
    d.apply(chunk('Z', { replaceFrom: 5 }))
    expect(d.text).toBe('Z')
  })

  it('clears', () => {
    const b = new OutputBuffer()
    b.apply(chunk('abc\r'))
    b.clear()
    expect(b.text).toBe('')
    expect(b.apply(chunk('\nx'))).toEqual({ kind: 'append', text: '\r\nx' })
  })
})

describe('rewrites as an edit of the end', () => {
  it('goes back to the start of the line the change begins on', () => {
    const c = new OutputBuffer()
    c.apply(chunk('one\ntwo\nthree\nfour'))
    // The change starts inside "three": back the one break below it, rewrite from "three".
    const op = c.apply(chunk('X\nfive', { replaceFrom: 10 }))
    expect(c.text).toBe('one\ntwo\nthX\nfive')
    expect(op).toMatchObject({ tail: { rewind: 1, text: 'thX\r\nfive' } })
    // Right after a break, the line it opens is the start.
    const d = new OutputBuffer()
    d.apply(chunk('a\nb\n'))
    expect(d.apply(chunk('c', { replaceFrom: 4 }))).toMatchObject({ tail: { rewind: 0, text: 'c' } })
  })

  it('leaves a change on the first line, or one past the cap, to starting over', () => {
    const b = new OutputBuffer()
    b.apply(chunk('abc\ndef'))
    expect(b.apply(chunk('Z', { replaceFrom: 1 }))).toMatchObject({ tail: null })
    const c = new OutputBuffer()
    c.apply(chunk('a\nb'))
    expect(c.apply(chunk('c'.repeat(MAX_OUTPUT_CHARS), { replaceFrom: 2 }))).toMatchObject({ tail: null })
  })

  it('draws exactly what starting over draws, at any width (real emulator)', async () => {
    const { Terminal } = await import('@xterm/headless')
    const write = (t: InstanceType<typeof Terminal>, data: string): Promise<void> =>
      new Promise((resolve) => t.write(data, resolve))
    const screen = (t: InstanceType<typeof Terminal>): string => {
      const buf = t.buffer.active
      const rows: string[] = []
      for (let y = 0; y < buf.length; y += 1) rows.push((buf.getLine(y) as { translateToString(trim: boolean): string }).translateToString(true))
      while (rows.length > 0 && rows[rows.length - 1] === '') rows.pop()
      return `${rows.join('\n')}|${buf.cursorX},${buf.baseY + buf.cursorY}`
    }
    // A seeded mix of appends and in-place redraws, with long lines that wrap.
    let seed = 7
    const rand = (n: number): number => {
      // mulberry32: a plain LCG's low bits repeat, which made "redraw?" alternate.
      seed = (seed + 0x6d2b79f5) | 0
      let x = Math.imul(seed ^ (seed >>> 15), seed | 1)
      x ^= x + Math.imul(x ^ (x >>> 7), x | 61)
      return ((x ^ (x >>> 14)) >>> 0) % n
    }
    const word = (): string => ['ok', 'status', '\x1b[0;1;32mgreen\x1b[0m', 'x'.repeat(rand(30)), '⠋ Thinking'][rand(5)]
    for (const cols of [20, 80]) {
      const edited = new Terminal({ cols, rows: 24, scrollback: 20000, allowProposedApi: true })
      const b = new OutputBuffer()
      let fellBack = 0
      let edits = 0
      for (let step = 0; step < 300; step += 1) {
        const text = Array.from({ length: 1 + rand(4) }, () => word() + (rand(3) === 0 ? '\n' : ' ')).join('')
        const redraw = rand(2) === 0 && b.text.length > 0
        // The desktop's text always holds whole escape sequences, so never cut inside one.
        let from = b.text.length - rand(Math.min(b.text.length, 60) + 1)
        const esc = b.text.lastIndexOf('\x1b', from - 1)
        if (esc !== -1 && !b.text.slice(esc, from).includes('m')) from = esc
        const op = b.apply(chunk(text, redraw ? { replaceFrom: from } : {}))
        let data = op.text
        if (op.kind === 'rewrite') {
          const edit = op.tail === null ? null : tailEditWrite(edited.buffer.active, op.tail)
          if (edit === null) fellBack += 1
          else edits += 1
          data = edit ?? `\x1b[0m\x1b[H\x1b[2J\x1b[3J${op.text}`
        }
        await write(edited, data)
        const fresh = new Terminal({ cols, rows: 24, scrollback: 20000, allowProposedApi: true })
        await write(fresh, b.snapshot())
        // The whole buffer, row for row from the top, and the cursor.
        expect(screen(edited), `cols ${cols} step ${step}`).toBe(screen(fresh))
        fresh.dispose()
      }
      expect(edits).toBeGreaterThan(fellBack * 3)
      edited.dispose()
    }
  })
})
