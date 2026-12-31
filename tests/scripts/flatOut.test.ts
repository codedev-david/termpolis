import { describe, expect, it } from 'vitest'
import { FlatOut, parsePs, seconds } from '../../e2e/helpers/flatOut'

/** `ps -A -o pid=,ppid=,time=,comm=` with the processor seconds given: the test runner (1) has the app (10), which has a shell (20) and its program (21). */
const ps = (s: { app?: number; shell?: number; program?: number; indexer?: number }, programsParent = 20): string => [
  '    1     0   0:01.00 /sbin/launchd',
  `   10     1   0:${(s.app ?? 0).toFixed(2)} /repo/Electron`,
  `   20    10   0:${(s.shell ?? 0).toFixed(2)} -zsh`,
  ...(s.program === undefined ? [] : [`   21 ${programsParent}   ${Math.floor(s.program / 60)}:${(s.program % 60).toFixed(2)} /usr/local/bin/node`]),
  `   30     1   ${Math.floor((s.indexer ?? 0) / 60)}:${((s.indexer ?? 0) % 60).toFixed(2)} /System/Library/mds stores`,
].join('\n')

describe('reading ps', () => {
  it('reads the processor time of macOS and of Linux', () => {
    expect(seconds('1:02.50')).toBe(62.5)
    expect(seconds('01:02:03')).toBe(3723)
    expect(seconds('2-01:00:00')).toBe(176_400)
  })
  it('reads each process, a name with a space in it whole, and leaves out what is not a process', () => {
    const all = parsePs(`${ps({ program: 5 })}\nnot a process\n`)
    expect(all.size).toBe(5)
    expect(all.get(30)).toEqual({ parent: 1, cpu: 0, name: 'mds stores' })
  })
})

describe('programs that run flat out', () => {
  const app = [10]
  it('names one the app started that took a whole processor for as long as is asked, and where it came from', () => {
    const f = new FlatOut(120_000)
    for (let s = 0; s <= 120; s += 10) f.sample(s * 1000, ps({ program: s }), app)
    expect(f.found()).toEqual([{ pid: 21, ours: true, seconds: 120, text: 'node (21), started by -zsh (20), started by Electron (10), used 100% of one processor for 120 s' }])
  })
  it('knows it for ours when its shell has gone and the system has taken it over', () => {
    const f = new FlatOut(120_000)
    f.sample(0, ps({ program: 0 }), app)
    for (let s = 10; s <= 130; s += 10) f.sample(s * 1000, ps({ program: s }, 1), app)
    expect(f.found().map((p) => [p.pid, p.ours])).toEqual([[21, true]])
  })
  it('tells what the computer does itself from what the app started', () => {
    const f = new FlatOut(120_000)
    for (let s = 0; s <= 120; s += 10) f.sample(s * 1000, ps({ indexer: s }), app)
    expect(f.found().map((p) => [p.pid, p.ours])).toEqual([[30, false]])
  })
  it('says nothing of the app itself, nor of one that rested in between', () => {
    const f = new FlatOut(120_000)
    let cpu = 0
    for (let s = 0; s <= 200; s += 10) {
      if (s !== 100) cpu += 10
      f.sample(s * 1000, ps({ app: Math.min(59, s), program: cpu }), app)
    }
    expect(f.found()).toEqual([])
  })
  it('does not take a new program with an old one\'s number for the old one', () => {
    const f = new FlatOut(20_000)
    f.sample(0, ps({ program: 50 }), app)
    f.sample(10_000, ps({ program: 60 }), app)
    f.sample(20_000, ps({ program: 1 }), app)
    f.sample(30_000, ps({ program: 11 }), app)
    expect(f.found()).toEqual([])
  })
})
