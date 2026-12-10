// scripts/perfWorld.cjs (npm run perf:world, plan Task 20): its options, the file it writes, and one run per tier with
// the GPU on (TERMPOLIS_PERF_HW=1), or High alone in software, each tier's numbers kept and a failed tier marked.
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
// @ts-expect-error -- untyped CJS script
import { main, outName, parseArgs, readResults, runEnv, TIERS } from '../../scripts/perfWorld.cjs'

const dirs: string[] = []
const tmp = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'perf-world-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

describe('parseArgs', () => {
  it('runs High, Low and Flat with the GPU on and a build, by default', () => {
    expect(parseArgs(['--machine', 'arc-laptop'])).toEqual({ machine: 'arc-laptop', tiers: TIERS, software: false, build: true })
    expect(TIERS).toEqual(['high', 'low', 'flat'])
  })
  it('takes tiers, --no-build, and --software at High only', () => {
    expect(parseArgs(['--machine', 'm', '--tiers', 'low, flat', '--no-build'])).toMatchObject({ tiers: ['low', 'flat'], build: false })
    expect(parseArgs(['--machine', 'm', '--software'])).toMatchObject({ software: true, tiers: ['high'] })
    expect(parseArgs(['--machine', 'm', '--software', '--tiers', 'high'])).toMatchObject({ software: true, tiers: ['high'] })
    expect(parseArgs(['--machine', 'm', '--software', '--tiers', 'low']).error).toMatch(/High only/)
  })
  it('asks for a machine name of letters, digits and dashes, and refuses what it does not know', () => {
    expect(parseArgs([]).error).toMatch(/--machine <name> is required/)
    expect(parseArgs(['--machine']).error).toMatch(/needs a value/)
    expect(parseArgs(['--machine', '--software']).error).toMatch(/needs a value/)
    expect(parseArgs(['--machine', '../x']).error).toMatch(/letters, digits and dashes/)
    expect(parseArgs(['--machine', 'm', '--tiers', 'ultra']).error).toMatch(/not ultra/)
    expect(parseArgs(['--machine', 'm', '--tiers', ',']).error).toMatch(/not nothing/)
    expect(parseArgs(['--machine', 'm', '--gpu']).error).toBe('unknown argument --gpu')
  })
})

describe('the file and the run', () => {
  const date = new Date('2026-12-21T10:00:00Z')
  it('names the file by machine and day, software marked', () => {
    expect(outName('Arc-Laptop', date, false)).toBe(path.join('docs', 'perf', 'lumopolis', 'arc-laptop-2026-12-21.json'))
    expect(outName('arc', date, true)).toBe(path.join('docs', 'perf', 'lumopolis', 'arc-2026-12-21-software.json'))
  })
  it('sets the tier and the prebuilt app, and TERMPOLIS_PERF_HW only with the GPU on', () => {
    expect(runEnv({ A: '1' }, 'low', false)).toEqual({ A: '1', TERMPOLIS_PERF_TIER: 'low', TERMPOLIS_E2E_PREBUILT: '1', TERMPOLIS_PERF_HW: '1' })
    expect(runEnv({ TERMPOLIS_PERF_HW: '1' }, 'high', true)).toEqual({ TERMPOLIS_PERF_TIER: 'high', TERMPOLIS_E2E_PREBUILT: '1' })
  })
  it('reads the orbit results, none when the folder is missing', () => {
    const d = tmp()
    expect(readResults(path.join(d, 'none'))).toEqual([])
    fs.writeFileSync(path.join(d, 'b.json'), '{"p95":9}')
    fs.writeFileSync(path.join(d, 'a.json'), '{"p95":7}')
    fs.writeFileSync(path.join(d, 'note.txt'), 'x')
    expect(readResults(d)).toEqual([{ file: 'a.json', p95: 7 }, { file: 'b.json', p95: 9 }])
  })

  it('builds once, runs each tier with no retry, keeps every tier\'s numbers and exits 1 on a failed tier', () => {
    const root = tmp()
    const calls: Array<{ args: string[]; tier?: string; hw?: string }> = []
    const lines: string[] = []
    const run = (_cmd: string, args: string[], env: Record<string, string | undefined>): number => {
      calls.push({ args, tier: env.TERMPOLIS_PERF_TIER, hw: env.TERMPOLIS_PERF_HW })
      if (args[0] !== 'playwright') return 0
      const out = path.join(root, 'test-results', 'world-perf')
      fs.mkdirSync(out, { recursive: true })
      fs.writeFileSync(path.join(out, `windows-big-${env.TERMPOLIS_PERF_TIER}.json`), JSON.stringify({ tier: env.TERMPOLIS_PERF_TIER }))
      return env.TERMPOLIS_PERF_TIER === 'flat' ? 1 : 0
    }
    expect(main(['--machine', 'arc'], { run, root, now: date, log: (l: string) => lines.push(l) })).toBe(1)
    expect(calls.map((c) => c.args.join(' '))).toEqual([
      'electron-vite build',
      ...TIERS.map(() => 'playwright test e2e/world-perf.spec.ts --retries=0 --workers=1'),
    ])
    expect(calls.slice(1).map((c) => [c.tier, c.hw])).toEqual([['high', '1'], ['low', '1'], ['flat', '1']])
    const written = JSON.parse(fs.readFileSync(path.join(root, outName('arc', date, false)), 'utf8'))
    expect(written).toMatchObject({ machine: 'arc', mode: 'hardware', date: date.toISOString() })
    expect(written.runs.map((r: { tier: string; passed: boolean; results: Array<{ tier: string }> }) => [r.tier, r.passed, r.results.map((x) => x.tier)])).toEqual([
      ['high', true, ['high']],
      ['low', true, ['high', 'low']],
      ['flat', false, ['flat', 'high', 'low']],
    ])
    expect(lines.at(-1)).toMatch(/wrote .*arc-2026-12-21\.json; failed: flat$/)
  })

  it('in software runs High with no GPU switch and no build when asked, and stops on a bad option or a failed build', () => {
    const root = tmp()
    const calls: Array<string | undefined> = []
    const run = (_c: string, _a: string[], env: Record<string, string | undefined>): number => { calls.push(env.TERMPOLIS_PERF_HW); return 0 }
    expect(main(['--machine', 'arc', '--software', '--no-build'], { run, root, now: date, log: () => undefined })).toBe(0)
    expect(calls).toEqual([undefined])
    expect(JSON.parse(fs.readFileSync(path.join(root, outName('arc', date, true)), 'utf8'))).toMatchObject({ mode: 'software', runs: [{ tier: 'high', passed: true, results: [] }] })
    const lines: string[] = []
    expect(main([], { run, root, log: (l: string) => lines.push(l) })).toBe(2)
    expect(main(['--machine', 'arc'], { run: () => 1, root, log: (l: string) => lines.push(l) })).toBe(1)
    expect(lines).toEqual(['perf:world: --machine <name> is required (e.g. --machine arc-laptop)', 'perf:world: the build failed'])
  })
})
