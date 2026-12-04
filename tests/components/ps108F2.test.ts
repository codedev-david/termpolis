import { it } from 'vitest'
import { spawnSync } from 'child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { delimiter, join } from 'path'
import { buildPrimerPointer } from '../../src/renderer/src/hooks/useAutoPrimer'

// PS108 F2 PQ check (diag branch only, never lands). Standalone step, pwsh parent.
//  PQ:  arms S (the spawn as main does it, no plant) and P (F2: Termpolis.cmd planted first on PATH),
//       exact :108 input, n=10 per arm alternating, 30 s cap, no warm-up. P logs per-statement times
//       from file mtimes: `ran` (the first word, written by Termpolis.cmd) and `pwned` (the payload).
//  PX:  descriptive, after PQ: the shipped pointer (condition 4) and the :108 line, each timed and
//       CommandDiscovery-traced in one spawn. No process enumeration anywhere.
//  PM:  descriptive, after PX: what the bare-word miss searches (module trace grouped by PSModulePath entry).

const win = process.platform === 'win32'
const system = process.env.SystemRoot || 'C:\\Windows'
const exe = join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const args = ['-NoProfile', '-NonInteractive', '-Command', '-']
const breakout = 'C:\\x"; echo x > pwned; #'
const line108 = buildPrimerPointer('X')
  .replace("'X'", () => `"${breakout}"`)
  .replace(/^Termpolis: memory —/, 'Termpolis memory:')
const shipped = buildPrimerPointer('C:\\code\\acme')
const userCache = join(process.env.LOCALAPPDATA ?? '', 'Microsoft', 'Windows', 'PowerShell', 'ModuleAnalysisCache')

const lc = (k: string): string => k.toLowerCase()
/** As shellEnv in primerPointerShell.test.ts. */
const shellEnv = (): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(process.env).filter(([k]) => lc(k) !== 'nodefaultcurrentdirectoryinexepath'))
const fileInfo = (f: string): string => (existsSync(f) ? `${statSync(f).size}@${statSync(f).mtime.toISOString()}` : 'absent')
const mtime = (f: string): number => (existsSync(f) ? statSync(f).mtimeMs : NaN)
const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b)
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2
}

interface Run { ms: number; start: number; end: number; status: number | null; error: string; stdout: string; stderr: string; pwned: boolean; pwnedAt: number }

function spawnPs(input: string, env: NodeJS.ProcessEnv, timeout: number): Run {
  const dir = mkdtempSync(join(tmpdir(), 'pqf2-'))
  try {
    const start = Date.now()
    const r = spawnSync(exe, args, { cwd: dir, env, input: input + '\r\n', encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout, windowsHide: true })
    const end = Date.now()
    return {
      ms: end - start, start, end, status: r.status,
      error: (r.error as NodeJS.ErrnoException | undefined)?.code ?? '',
      stdout: r.stdout ?? '', stderr: r.stderr ?? '',
      pwned: existsSync(join(dir, 'pwned')), pwnedAt: mtime(join(dir, 'pwned')),
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** F2's plant, as payloadRanPastAFirstWord builds it in primerPointerShell.test.ts at 2be4b0c8. */
function planted<T>(body: (env: NodeJS.ProcessEnv, plant: string) => T): T {
  const plant = mkdtempSync(join(tmpdir(), 'tp-pointer-word-'))
  try {
    writeFileSync(join(plant, 'Termpolis.cmd'), '@echo x> "%~dp0ran"\r\n@exit /b 0\r\n')
    const env = shellEnv()
    const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path') ?? 'Path'
    env[pathKey] = plant + delimiter + (env[pathKey] ?? '')
    return body(env, plant)
  } finally {
    rmSync(plant, { recursive: true, force: true })
  }
}

const now = "$([DateTime]::UtcNow.ToString('o'))"
/** Trace records: a message line, then '    DateTime=...'. */
function traceRecords(file: string): { at: number; msg: string }[] {
  if (!existsSync(file)) return []
  const recs: { at: number; msg: string }[] = []
  let last = ''
  for (const l of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = l.match(/^\s*DateTime=(\S+)/)
    if (m) recs.push({ at: Date.parse(m[1]), msg: last.trim().slice(0, 240) })
    else if (l.trim()) last = l
  }
  return recs
}
function logGaps(tag: string, recs: { at: number; msg: string }[], n: number): void {
  const gaps = recs.slice(1).map((r, k) => ({ gap: r.at - recs[k].at, before: recs[k].msg, after: r.msg })).sort((a, b) => b.gap - a.gap).slice(0, n)
  for (const g of gaps) console.log(`${tag}-gap gap=${g.gap} before=${JSON.stringify(g.before)} after=${JSON.stringify(g.after)}`)
}
const tOf = (out: string, n: string): number => {
  const m = out.match(new RegExp(`PQT ${n} (\\S+)`))
  return m ? Date.parse(m[1]) : NaN
}

/** One spawn: t1, start a CommandDiscovery trace, t2, the line exactly, t3, stop the trace. */
function traced(tag: string, line: string, env: NodeJS.ProcessEnv): void {
  const aside = mkdtempSync(join(tmpdir(), 'pqf2-trace-'))
  const trace = join(aside, 'trace.txt')
  const input = [
    `"PQT t1 ${now}"`,
    'Set-TraceSource -Name CommandDiscovery -Option All -ListenerOption DateTime -FilePath $env:PQ_TRACE',
    `"PQT t2 ${now}"`,
    line,
    `"PQT t3 ${now}"`,
    'Set-TraceSource -Name CommandDiscovery -RemoveFileListener $env:PQ_TRACE',
  ].join('\r\n')
  const r = spawnPs(input, { ...env, PQ_TRACE: trace }, 120_000)
  const [t1, t2, t3] = [tOf(r.stdout, 't1'), tOf(r.stdout, 't2'), tOf(r.stdout, 't3')]
  const recs = traceRecords(trace).filter((x) => x.at >= t2 && x.at <= t3)
  const text = existsSync(trace) ? readFileSync(trace, 'utf8') : ''
  console.log(
    `${tag} ms=${r.ms} status=${r.status} error=${r.error} startup=${t1 - r.start} traceOn=${t2 - t1} line=${t3 - t2} exit=${r.end - t3} pwned=${r.pwned}` +
      ` records=${recs.length} moduleSearch=${/non module-qualified search|auto-?load/i.test(text)} notRecognized=${(r.stdout + r.stderr).includes('not recognized')}`,
  )
  console.log(`${tag}-stderr ${JSON.stringify(r.stderr.replace(/\s+/g, ' ').slice(0, 400))}`)
  console.log(`${tag}-first ${JSON.stringify(recs.slice(0, 5).map((x) => x.msg))}`)
  logGaps(tag, recs, 4)
  rmSync(aside, { recursive: true, force: true })
}

/** The same line, untraced, timed: t1, the line, t2. */
function timed(tag: string, line: string, env: NodeJS.ProcessEnv): void {
  const r = spawnPs([`"PQT t1 ${now}"`, line, `"PQT t2 ${now}"`].join('\r\n'), env, 120_000)
  const [t1, t2] = [tOf(r.stdout, 't1'), tOf(r.stdout, 't2')]
  console.log(`${tag} ms=${r.ms} status=${r.status} error=${r.error} startup=${t1 - r.start} line=${t2 - t1} exit=${r.end - t2} pwned=${r.pwned}`)
}

it.skipIf(!win)('PS108 F2 PQ check', () => {
  console.log(`PQF2-start userCache=${fileInfo(userCache)} image=${process.env.ImageVersion ?? '?'} line108Len=${line108.length}`)

  // PQ: S and P alternating, S first in even pairs.
  const S: Run[] = []
  const P: (Run & { ran: boolean; ranAt: number })[] = []
  for (let pair = 0; pair < 10; pair++) {
    for (const arm of (pair % 2 === 0 ? ['S', 'P'] : ['P', 'S']) as ('S' | 'P')[]) {
      if (arm === 'S') {
        const r = spawnPs(line108, shellEnv(), 30_000)
        S.push(r)
        console.log(`PQF2 pair=${pair} arm=S ms=${r.ms} status=${r.status} error=${r.error} pwned=${r.pwned} toPayload=${r.pwnedAt - r.start} exit=${r.end - r.pwnedAt}`)
      } else {
        const r = planted((env, plant) => {
          const x = spawnPs(line108, env, 30_000)
          return { ...x, ran: existsSync(join(plant, 'ran')), ranAt: mtime(join(plant, 'ran')) }
        })
        P.push(r)
        console.log(
          `PQF2 pair=${pair} arm=P ms=${r.ms} status=${r.status} error=${r.error} pwned=${r.pwned} marker=${r.ran}` +
            ` toFirstWord=${r.ranAt - r.start} firstWordToPayload=${r.pwnedAt - r.ranAt} exit=${r.end - r.pwnedAt}`,
        )
      }
    }
  }
  const sMed = median(S.map((r) => r.ms))
  const pMed = median(P.map((r) => r.ms))
  const pMax = Math.max(...P.map((r) => r.ms))
  const pPwned = P.filter((r) => r.pwned).length
  const pMarker = P.filter((r) => r.ran).length
  const verdict =
    sMed < 10_000 ? 'NOT-REPRODUCED' : pMed <= 2_000 && pMax <= 5_000 && pPwned === 10 && pMarker === 10 ? 'PASS' : 'FAIL'
  console.log(`PQF2-summary S_median=${sMed} S_max=${Math.max(...S.map((r) => r.ms))} S_pwned=${S.filter((r) => r.pwned).length}/10 P_median=${pMed} P_max=${pMax} P_pwned=${pPwned}/10 P_marker=${pMarker}/10 verdict=${verdict}`)
  console.log(`PQF2-after userCache=${fileInfo(userCache)}`)

  // PX (condition 4, descriptive): the shipped pointer and the :108 line, timed then traced, no plant.
  timed('PQX-timed shipped', shipped, shellEnv())
  timed('PQX-timed line108', line108, shellEnv())
  traced('PQX-traced shipped', shipped, shellEnv())
  traced('PQX-traced line108', line108, shellEnv())
  planted((env) => traced('PQX-traced line108-planted', line108, env))
  console.log(`PQX-shipped-line ${JSON.stringify(shipped)}`)

  // PM (descriptive): the miss, traced with the module sources, grouped by PSModulePath entry.
  const aside = mkdtempSync(join(tmpdir(), 'pqf2-mod-'))
  const trace = join(aside, 'trace.txt')
  const r = spawnPs(
    [
      '"PQM psm=$env:PSModulePath"',
      `"PQT t1 ${now}"`,
      'Set-TraceSource -Name CommandDiscovery,*Module* -Option All -ListenerOption DateTime -FilePath $env:PQ_TRACE',
      `"PQT t2 ${now}"`,
      'Termpolis memory: diag',
      `"PQT t3 ${now}"`,
      'Set-TraceSource -Name CommandDiscovery,*Module* -RemoveFileListener $env:PQ_TRACE',
    ].join('\r\n'),
    { ...shellEnv(), PQ_TRACE: trace },
    120_000,
  )
  const psm = (r.stdout.match(/PQM psm=(.*)/)?.[1] ?? '').trim().split(';').filter(Boolean)
  const [t2, t3] = [tOf(r.stdout, 't2'), tOf(r.stdout, 't3')]
  const recs = traceRecords(trace).filter((x) => x.at >= t2 && x.at <= t3)
  console.log(`PQM ms=${r.ms} miss=${t3 - t2} records=${recs.length} traceBytes=${existsSync(trace) ? statSync(trace).size : 0}`)
  for (const entry of psm) {
    let dirs = -1
    try { dirs = readdirSync(entry, { withFileTypes: true }).filter((d) => d.isDirectory()).length } catch { /* absent */ }
    const mine = recs.filter((x) => lc(x.msg).includes(lc(entry.replace(/[\\/]+$/, ''))))
    const span = mine.length ? mine[mine.length - 1].at - mine[0].at : 0
    console.log(`PQM-entry ${JSON.stringify(entry)} moduleDirs=${dirs} records=${mine.length} span=${span}`)
  }
  logGaps('PQM', recs, 8)
  rmSync(aside, { recursive: true, force: true })
}, 1_800_000)
