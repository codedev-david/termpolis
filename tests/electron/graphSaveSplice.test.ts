// 1.63.5 red (a): two saves of one graph at once, through the real persistCodeGraph, on the real fs with nothing
// mocked, 25 rounds. Node's writeFile writes 512 KiB at a time; before 1.63.5 both saves wrote the one temp file
// `${target}.tmp`, so the file left behind could take each chunk from either save (5 of 25 rounds on macOS, 6 of 25 on
// Windows at release/1.63.x). The two texts here have the same length and differ only in one file's line numbers, so
// any such mix parses. A mix that loads is a graph that was never in memory: that is the red. graphSave.test.ts makes
// the same meeting happen every time, on every OS.
import { describe, it, expect, beforeEach, afterEach, afterAll } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { initCodeGraph, reindexFile, codeGraphStats, codeGraphReady, graphKeyForRoot, _resetCodeGraphForTests } from '../../src/main/codeGraph'

const N = 8000 // one-line functions f0000..f7999: about 1.6 MB of graph JSON, so three 512 KiB chunks and more
// A real folder: on main a load keeps a graph only once its paths are confined to its folder (WP6 W4-1).
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-splice-zz-'))
const ZZ = path.join(ROOT, 'zz.ts')
fs.writeFileSync(ZZ, '')
const key = graphKeyForRoot(ROOT)
afterAll(() => fs.rmSync(ROOT, { recursive: true, force: true }))
/** zz.ts pushed down by `k` lines: every symbol's startLine moves by k, and the text keeps its length. */
const zz = (k: number): string => '\n'.repeat(1000 + k) + Array.from({ length: N }, (_, j) => `export function f${String(j).padStart(4, '0')}() { return ${j % 10} }`).join('\n') + '\n'

// Always 25 rounds: red met a mix in as few as 1 of 25 rounds (ubuntu), so a run with fewer rounds is a smaller sample, and it
// fails. Measured without coverage in seven unit-run runs on 3 OSes (46698432279 to 46718355952, reds and greens), the
// slowest round took 34.8 s (macOS); in test.yml's whole-suite step (Tests 46730152055), with the rest of the suite running
// beside it, it took 37.9 s (ubuntu, 25 rounds in 655 s). So 25 rounds take at most 25 x 37.9 = 948 s. The rounds may take
// ROUNDS_MS, about twice that; a run that has not finished 25 by then fails and says how many it finished. The test's own
// limit is 120 s past ROUNDS_MS, for the round under way to end.
const ROUNDS = 25
const ROUNDS_MS = 1_800_000
// Under coverage a round took 130 to 281 s (coverage runs 46698487142, 46702785415, 46718368950), so 25 rounds would take one
// to two hours. The test skips itself when coverage is on, and runs where it is off: the macOS and ubuntu unit jobs, and on
// Windows a step of its own after the coverage step (test.yml, "Save-splice proof"). Vitest keeps its config on this global.
const coverageOn = (globalThis as { __vitest_worker__?: { config?: { coverage?: { enabled?: boolean } } } }).__vitest_worker__?.config?.coverage?.enabled === true

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-splice-'))
  _resetCodeGraphForTests()
})
afterEach(() => {
  _resetCodeGraphForTests()
  fs.rmSync(dir, { recursive: true, force: true })
})

describe.skipIf(coverageOn)('two saves of one graph at once, on the real fs', () => {
  it('pin: never leave a file that loads as a mix of the two', async () => {
    initCodeGraph(dir)
    await reindexFile(ZZ, zz(0), key)
    const names = fs.readdirSync(dir).filter((n) => /^code-graph-[0-9a-f]{16}\.json$/.test(n))
    expect(names).toHaveLength(1)
    const target = path.join(dir, names[0])
    const counts = { runs: 0, first: 0, second: 0, mixed: 0, unparsable: 0, loadedMixed: 0, bytes: 0 }
    const t0 = Date.now()
    for (let i = 0; i < ROUNDS && Date.now() - t0 < ROUNDS_MS; i++) {
      counts.runs++
      const one = reindexFile(ZZ, zz(1), key) // its text is made now, then written 512 KiB at a time
      const two = reindexFile(ZZ, zz(2), key) // the next save of the same graph, same length, other line numbers
      await Promise.all([one, two])
      const bytes = fs.readFileSync(target)
      counts.bytes = bytes.length
      let shifts: Set<number>
      let text = ''
      let per: number[] = []
      try {
        text = bytes.toString('utf8')
        const data = JSON.parse(text) as { symbols: Array<{ startLine: number }> }
        per = data.symbols.map((s, j) => s.startLine - j)
        shifts = new Set(per)
      } catch {
        counts.unparsable++
        continue
      }
      if (shifts.size === 1 && shifts.has(1002)) counts.first++
      else if (shifts.size === 1 && shifts.has(1003)) counts.second++
      else {
        counts.mixed++
        // the interleaving: each run of symbols from one save, with the byte offset of its first symbol and the
        // 512 KiB chunk it falls in (1002 = the first save's text, 1003 = the second's)
        const runs: Array<{ from: number; to: number; save: number; byte: number; chunk: number }> = []
        per.forEach((shift, j) => {
          const last = runs[runs.length - 1]
          if (last && last.save === shift) last.to = j
          else {
            const byte = Buffer.byteLength(text.slice(0, text.indexOf(`"f${String(j).padStart(4, '0')}"`)), 'utf8')
            runs.push({ from: j, to: j, save: shift, byte, chunk: Math.floor(byte / (512 * 1024)) })
          }
        })
        console.log('[wp6-splice-mix]', process.platform, 'round', i, JSON.stringify(runs))
        _resetCodeGraphForTests()
        initCodeGraph(dir) // what the app does at its next start
        await codeGraphReady()
        if (codeGraphStats(key).symbols === N) counts.loadedMixed++
      }
      console.log('[wp6-splice-round]', process.platform, i, Date.now() - t0, 'ms', JSON.stringify(counts))
    }
    console.log('[wp6-splice]', process.platform, JSON.stringify(counts))
    expect(counts.bytes).toBeGreaterThan(1024 * 1024)
    expect(
      { rounds: counts.runs, mixed: counts.mixed, loadedMixed: counts.loadedMixed },
      `rounds finished: ${counts.runs} of ${ROUNDS} in ${Date.now() - t0} ms`,
    ).toEqual({ rounds: ROUNDS, mixed: 0, loadedMixed: 0 })
  }, ROUNDS_MS + 120_000)
})
