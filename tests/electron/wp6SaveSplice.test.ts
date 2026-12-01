// WP6 evidence only (not for merge), at release/1.63.x: two saves of one graph at once, through the real
// persistCodeGraph (shared `${target}.tmp`, real fs, nothing mocked). Node's writeFile writes 512 KiB at a
// time; both writers hold the one temp file open, so the file left behind can take each chunk from either
// save. The two texts here have the same length and differ only in one file's line numbers, so any such
// mix parses. A mix that loads is a graph that was never in memory: that is the red.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { initCodeGraph, reindexFile, codeGraphStats, graphKeyForRoot, _resetCodeGraphForTests } from '../../src/main/codeGraph'

const N = 8000 // one-line functions f0000..f7999: about 1.6 MB of graph JSON, so three 512 KiB chunks and more
const ROOT = path.join(path.sep, 'repos', 'zz')
const ZZ = path.join(ROOT, 'zz.ts')
const key = graphKeyForRoot(ROOT)
/** zz.ts pushed down by `k` lines: every symbol's startLine moves by k, and the text keeps its length. */
const zz = (k: number): string => '\n'.repeat(1000 + k) + Array.from({ length: N }, (_, j) => `export function f${String(j).padStart(4, '0')}() { return ${j % 10} }`).join('\n') + '\n'

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-splice-'))
  _resetCodeGraphForTests()
})
afterEach(() => {
  _resetCodeGraphForTests()
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('two saves of one graph at once (1.63.x save path)', () => {
  it('never leave a file that loads as a mix of the two', async () => {
    initCodeGraph(dir)
    await reindexFile(ZZ, zz(0), key)
    const names = fs.readdirSync(dir).filter((n) => /^code-graph-[0-9a-f]{16}\.json$/.test(n))
    expect(names).toHaveLength(1)
    const target = path.join(dir, names[0])
    const counts = { runs: 0, first: 0, second: 0, mixed: 0, unparsable: 0, loadedMixed: 0, bytes: 0 }
    const t0 = Date.now()
    for (let i = 0; i < 25 && Date.now() - t0 < 600_000; i++) { // 25 rounds, or as many as fit in 10 minutes
      counts.runs++
      const one = reindexFile(ZZ, zz(1), key) // its text is made now, then written 512 KiB at a time
      const two = reindexFile(ZZ, zz(2), key) // the next save of the same graph, same length, other line numbers
      await Promise.all([one, two])
      const bytes = fs.readFileSync(target)
      counts.bytes = bytes.length
      let shifts: Set<number>
      try {
        const data = JSON.parse(bytes.toString('utf8')) as { symbols: Array<{ startLine: number }> }
        shifts = new Set(data.symbols.map((s, j) => s.startLine - j))
      } catch {
        counts.unparsable++
        continue
      }
      if (shifts.size === 1 && shifts.has(1002)) counts.first++
      else if (shifts.size === 1 && shifts.has(1003)) counts.second++
      else {
        counts.mixed++
        _resetCodeGraphForTests()
        initCodeGraph(dir) // what the app does at its next start
        if (codeGraphStats(key).symbols === N) counts.loadedMixed++
      }
      console.log('[wp6-splice-round]', process.platform, i, Date.now() - t0, 'ms', JSON.stringify(counts))
    }
    console.log('[wp6-splice]', process.platform, JSON.stringify(counts))
    expect(counts.bytes).toBeGreaterThan(1024 * 1024)
    expect({ mixed: counts.mixed, loadedMixed: counts.loadedMixed }).toEqual({ mixed: 0, loadedMixed: 0 })
  }, 900_000)
})
