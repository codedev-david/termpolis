// TERMQUERY: the list of queries the pane swallows and the model answers, pinned against xterm's own reply sites. An
// xterm that starts answering something new (a new triggerDataEvent that is not typing) fails here until the list
// says who answers it; one whose handlers move fails here too.
import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import {
  ANSWERED_CSI, ANSWERED_DCS, ANSWERED_OSC_COLORS, COLOR_REPLY_METHOD, MOUSE_TRACKERS, NOT_ANSWERED_BY_MODEL,
  colorReply, defaultAnsi, isAnswerPalette, oscColorSets, parseHexColor, resolvePalette, swallowQueries,
  swallowsMouseDecset, type QueryId,
} from '../../src/shared/terminalQueries'
import { MOUSE_TRACKING_MODES } from '../../src/renderer/src/lib/mouseMode'
import { TERMINAL_THEMES } from '../../src/renderer/src/themes/terminalThemes'

const XTERM = join(process.cwd(), 'node_modules', '@xterm', 'xterm')
const src = (f: string): string => readFileSync(join(XTERM, 'src', f), 'utf8')
const METHOD = /^ {2}(?:public |private |protected )?(?:async )?([_A-Za-z]\w*)\(/

/** Every method of `file` holding a triggerDataEvent that is not user input (`, true)`): xterm's reply sites. */
function replySites(file: string): Set<string> {
  const lines = src(file).split('\n')
  const out = new Set<string>()
  lines.forEach((l, i) => {
    if (!l.includes('triggerDataEvent(') || /,\s*true\)/.test(l) || l.includes('public triggerDataEvent')) return
    for (let j = i; j >= 0; j--) {
      const m = METHOD.exec(lines[j])
      if (m) { out.add(m[1]); return }
    }
  })
  return out
}

const idText = (id: QueryId): string => JSON.stringify({ prefix: id.prefix ?? '', intermediates: id.intermediates ?? '', final: id.final })

describe('the query list is xterm\'s', () => {
  it('xterm and the headless xterm the model runs are the same version (the model answers what the pane did)', () => {
    const v = (p: string): string => JSON.parse(readFileSync(join(process.cwd(), 'node_modules', '@xterm', p, 'package.json'), 'utf8')).version
    expect(v('headless')).toBe(v('xterm'))
  })

  it('every reply site of xterm is answered by the model or listed as nobody\'s, and nothing else is listed', () => {
    const sites = new Set([...replySites('common/InputHandler.ts'), ...replySites('browser/Terminal.ts')])
    const listed = new Set([...ANSWERED_CSI, ...ANSWERED_DCS].map((q) => q.method).concat(COLOR_REPLY_METHOD, ...NOT_ANSWERED_BY_MODEL))
    expect([...sites].sort()).toEqual([...listed].sort())
  })

  it('each answered CSI and DCS query is registered by xterm with that id, for that method', () => {
    const ih = src('common/InputHandler.ts')
    const reg = /this\._parser\.register(Csi|Dcs)Handler\((\{[^}]*\}),[^\n]*?this\.(\w+)\(/g
    const found = new Map<string, Set<string>>()
    for (const m of ih.matchAll(reg)) {
      const field = (k: string): string | undefined => new RegExp(`${k}: '([^']*)'`).exec(m[2])?.[1]
      const id: QueryId = { final: field('final')! }
      if (field('prefix') !== undefined) id.prefix = field('prefix')
      if (field('intermediates') !== undefined) id.intermediates = field('intermediates')
      const key = `${m[1]}:${m[3]}`
      if (!found.has(key)) found.set(key, new Set())
      found.get(key)!.add(idText(id))
    }
    for (const q of ANSWERED_CSI) expect(found.get(`Csi:${q.method}`), q.name).toContain(idText(q.id))
    for (const q of ANSWERED_DCS) expect(found.get(`Dcs:${q.method}`), q.name).toContain(idText(q.id))
    // and every registration of an answering method is in the list
    const listed = new Set([...ANSWERED_CSI.map((q) => `Csi:${q.method}:${idText(q.id)}`), ...ANSWERED_DCS.map((q) => `Dcs:${q.method}:${idText(q.id)}`)])
    for (const [key, ids] of found) {
      if (![...ANSWERED_CSI, ...ANSWERED_DCS].some((q) => key.endsWith(`:${q.method}`))) continue
      for (const id of ids) expect(listed, key).toContain(`${key}:${id}`)
    }
  })

  it('the OSC colours are xterm\'s setOrReport handlers', () => {
    const ih = src('common/InputHandler.ts')
    const reporting = [...ih.matchAll(/registerOscHandler\((\d+), new OscHandler\(data => this\.setOrReport\w*\(/g)].map((m) => Number(m[1]))
    expect(reporting.sort((a, b) => a - b)).toEqual([...ANSWERED_OSC_COLORS])
  })

  it('XTWINOPS stays unanswered: neither the pane\'s options nor the model turn windowOptions on', () => {
    for (const f of ['src/renderer/src/lib/terminalOptions.ts', 'src/main/terminalAnswerer.ts']) {
      expect(readFileSync(join(process.cwd(), f), 'utf8'), f).not.toMatch(/windowOptions/)
    }
  })

  it('the mouse trackers are mouseMode\'s', () => {
    expect([...MOUSE_TRACKERS].sort()).toEqual([...MOUSE_TRACKING_MODES].sort())
  })

  it('every theme\'s colours are hex, the one form the palette reads', () => {
    const keys = ['foreground', 'background', 'cursor', 'black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
      'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite'] as const
    for (const [id, { theme }] of Object.entries(TERMINAL_THEMES)) {
      for (const k of keys) {
        const v = (theme as Record<string, string | undefined>)[k]
        if (v !== undefined) expect(parseHexColor(v), `${id}.${k} = ${v}`).not.toBeNull()
      }
    }
  })
})

describe('swallowsMouseDecset', () => {
  it('swallows a set holding any tracker, only with app mouse control off', () => {
    expect(swallowsMouseDecset([1000], false)).toBe(true)
    expect(swallowsMouseDecset([25, [1003]], false)).toBe(true)
    expect(swallowsMouseDecset([25, 1006], false)).toBe(false)
    expect(swallowsMouseDecset([1002], true)).toBe(false)
  })
})

describe('oscColorSets', () => {
  it('a sequence with no query is left to xterm', () => {
    expect(oscColorSets(11, '#000000')).toBeNull()
    expect(oscColorSets(4, '1;#ff0000')).toBeNull()
  })
  it('a pure query applies nothing', () => {
    expect(oscColorSets(11, '?')).toEqual([])
    expect(oscColorSets(4, '1;?;2;?')).toEqual([])
  })
  it('the sets beside a query are applied alone', () => {
    expect(oscColorSets(4, '1;?;2;#fff;3')).toEqual([`${'\x1b'}]4;2;#fff${'\x1b'}\\`])
    expect(oscColorSets(10, '#123456;?;#abcdef')).toEqual(['\x1b]10;#123456\x1b\\', '\x1b]12;#abcdef\x1b\\'])
    // past the cursor (12) there is no next special colour
    expect(oscColorSets(12, '?;#000000')).toEqual([])
    expect(oscColorSets(11, '#111111;?;#222222')).toEqual(['\x1b]11;#111111\x1b\\'])
  })
})

describe('swallowQueries', () => {
  it('registers every query and applies only the sets', () => {
    const csi: QueryId[] = []
    const dcs: QueryId[] = []
    const osc = new Map<number, (d: string) => boolean>()
    const csiCbs: Array<(p: (number | number[])[]) => boolean> = []
    const dcsCbs: Array<(d: string, p: (number | number[])[]) => boolean> = []
    const parser = {
      registerCsiHandler: vi.fn((id: QueryId, cb: (p: (number | number[])[]) => boolean) => { csi.push(id); csiCbs.push(cb); return { dispose: vi.fn() } }),
      registerDcsHandler: vi.fn((id: QueryId, cb: (d: string, p: (number | number[])[]) => boolean) => { dcs.push(id); dcsCbs.push(cb); return { dispose: vi.fn() } }),
      registerOscHandler: vi.fn((ident: number, cb: (d: string) => boolean) => { osc.set(ident, cb); return { dispose: vi.fn() } }),
    }
    const apply = vi.fn()
    const ds = swallowQueries(parser, apply)
    expect(ds).toHaveLength(ANSWERED_CSI.length + ANSWERED_DCS.length + ANSWERED_OSC_COLORS.length)
    expect(csi).toEqual(ANSWERED_CSI.map((q) => q.id))
    expect(dcs).toEqual(ANSWERED_DCS.map((q) => q.id))
    expect([...osc.keys()]).toEqual([...ANSWERED_OSC_COLORS])
    for (const cb of csiCbs) expect(cb([])).toBe(true)
    for (const cb of dcsCbs) expect(cb('r', [])).toBe(true)
    expect(osc.get(11)!('#000000')).toBe(false)
    expect(apply).not.toHaveBeenCalled()
    expect(osc.get(11)!('?')).toBe(true)
    expect(apply).not.toHaveBeenCalled()
    expect(osc.get(4)!('1;#ff0000;2;?')).toBe(true)
    expect(apply).toHaveBeenCalledWith('\x1b]4;1;#ff0000\x1b\\')
  })
})

describe('colours', () => {
  it('parseHexColor reads the four hex forms and nothing else', () => {
    expect(parseHexColor('#abc')).toEqual([0xaa, 0xbb, 0xcc])
    expect(parseHexColor('#abcd')).toEqual([0xaa, 0xbb, 0xcc])
    expect(parseHexColor(' #A0B1C2 ')).toEqual([0xa0, 0xb1, 0xc2])
    expect(parseHexColor('#a0b1c2ff')).toEqual([0xa0, 0xb1, 0xc2])
    for (const bad of [undefined, '', '#', '#ab', '#abcde', '#abcdefa', 'rgb(1,2,3)', 'abc', '#ggg']) expect(parseHexColor(bad), String(bad)).toBeNull()
  })

  it('defaultAnsi is xterm\'s 256: its 16, the cube and the greys', () => {
    const a = defaultAnsi()
    expect(a).toHaveLength(256)
    expect(a[0]).toEqual([0x2e, 0x34, 0x36])
    expect(a[15]).toEqual([0xee, 0xee, 0xec])
    expect(a[16]).toEqual([0, 0, 0])
    expect(a[17]).toEqual([0, 0, 0x5f])
    expect(a[16 + 36]).toEqual([0x5f, 0, 0])
    expect(a[231]).toEqual([0xff, 0xff, 0xff])
    expect(a[232]).toEqual([8, 8, 8])
    expect(a[255]).toEqual([238, 238, 238])
    // a fresh copy each time
    a[0][0] = 1
    expect(defaultAnsi()[0][0]).toBe(0x2e)
  })

  it('resolvePalette takes each colour from the theme, or xterm\'s default', () => {
    const d = resolvePalette(null)
    expect(d.foreground).toEqual([0xff, 0xff, 0xff])
    expect(d.background).toEqual([0, 0, 0])
    expect(d.cursor).toEqual([0xff, 0xff, 0xff])
    expect(d.ansi).toEqual(defaultAnsi())
    expect(resolvePalette(undefined)).toEqual(d)
    const p = resolvePalette({ foreground: '#010203', background: 'nope', cursor: '#040506', red: '#ff0000', brightWhite: '#fefefe', extendedAnsi: ['#111111', 'bad'] })
    expect(p.foreground).toEqual([1, 2, 3])
    expect(p.background).toEqual([0, 0, 0])
    expect(p.cursor).toEqual([4, 5, 6])
    expect(p.ansi[1]).toEqual([0xff, 0, 0])
    expect(p.ansi[15]).toEqual([0xfe, 0xfe, 0xfe])
    expect(p.ansi[16]).toEqual([0x11, 0x11, 0x11])
    expect(p.ansi[17]).toEqual(defaultAnsi()[17])
    expect(p.ansi[0]).toEqual(defaultAnsi()[0])
    // at most 240 extended
    const many = resolvePalette({ extendedAnsi: Array(300).fill('#222222') })
    expect(many.ansi).toHaveLength(256)
    expect(many.ansi[255]).toEqual([0x22, 0x22, 0x22])
    // the default is not shared between palettes
    d.foreground[0] = 9
    expect(resolvePalette(null).foreground[0]).toBe(0xff)
  })

  it('isAnswerPalette accepts exactly what resolvePalette makes', () => {
    const ok = resolvePalette(null)
    expect(isAnswerPalette(ok)).toBe(true)
    expect(isAnswerPalette(JSON.parse(JSON.stringify(ok)))).toBe(true)
    for (const bad of [
      null, undefined, 1, 'x',
      { ...ok, foreground: [1, 2] },
      { ...ok, background: [1, 2, 256] },
      { ...ok, cursor: [1, 2, -1] },
      { ...ok, cursor: [1, 2, 1.5] },
      { ...ok, foreground: 'red' },
      { ...ok, ansi: ok.ansi.slice(1) },
      { ...ok, ansi: 'x' },
      { ...ok, ansi: [...ok.ansi.slice(1), [0, 0]] },
    ]) expect(isAnswerPalette(bad), JSON.stringify(bad)?.slice(0, 60)).toBe(false)
  })

  it('colorReply is browser xterm\'s answer, 16 bits a channel', () => {
    expect(colorReply('11', [0x12, 0x0a, 0xff])).toBe('\x1b]11;rgb:1212/0a0a/ffff\x1b\\')
    expect(colorReply('4;1', [0, 0, 0])).toBe('\x1b]4;1;rgb:0000/0000/0000\x1b\\')
  })
})
