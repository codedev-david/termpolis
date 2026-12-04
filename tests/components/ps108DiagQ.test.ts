import { it } from 'vitest'
import { spawnSync } from 'child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { buildPrimerPointer } from '../../src/renderer/src/hooks/useAutoPrimer'

// PS108 DIAG-Q (diag branch only, never lands): measurement only, descriptive. PQ_PARENT names the
// shell that started vitest (pwsh or bash); PQ_PARTS lists the parts to run (Q1, Q2, Q3).
// Every spawn: powershell.exe -NoProfile -NonInteractive -Command -, fresh tmp cwd, stdin.

const win = process.platform === 'win32'
const parent = process.env.PQ_PARENT ?? '?'
const parts = (process.env.PQ_PARTS ?? 'Q1 Q2 Q3').split(' ')
const system = process.env.SystemRoot || 'C:\\Windows'
const psHome = join(system, 'System32', 'WindowsPowerShell', 'v1.0')
const exe = join(psHome, 'powershell.exe')
const args = ['-NoProfile', '-NonInteractive', '-Command', '-']
const breakout = 'C:\\x"; echo x > pwned; #'
const line108 = buildPrimerPointer('X')
  .replace("'X'", () => `"${breakout}"`)
  .replace(/^Termpolis: memory —/, 'Termpolis memory:')
const userCache = join(process.env.LOCALAPPDATA ?? '', 'Microsoft', 'Windows', 'PowerShell', 'ModuleAnalysisCache')

const lc = (k: string): string => k.toLowerCase()
/** As shellEnv in primerPointerShell.test.ts: everything but NoDefaultCurrentDirectoryInExePath. */
const shellEnv = (): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(process.env).filter(([k]) => lc(k) !== 'nodefaultcurrentdirectoryinexepath'))
const withCache = (env: NodeJS.ProcessEnv, cacheFile: string | undefined): NodeJS.ProcessEnv => {
  const e = Object.fromEntries(Object.entries(env).filter(([k]) => lc(k) !== 'psmoduleanalysiscachepath'))
  if (cacheFile) e.PSModuleAnalysisCachePath = cacheFile
  return e
}
const fileInfo = (f: string): string => (existsSync(f) ? `${statSync(f).size}@${statSync(f).mtime.toISOString()}` : 'absent')
const keysLike = (env: NodeJS.ProcessEnv, name: string): string =>
  Object.keys(env).filter((k) => lc(k) === name).join('|') || 'none'

interface Run { ms: number; start: number; end: number; status: number | null; error: string; stdout: string; stderr: string; pwned: boolean }

function spawnPs(input: string, env: NodeJS.ProcessEnv, timeout: number): Run {
  const dir = mkdtempSync(join(tmpdir(), 'pqq-'))
  try {
    const start = Date.now()
    const r = spawnSync(exe, args, { cwd: dir, env, input: input + '\r\n', encoding: 'utf8', timeout, windowsHide: true })
    const end = Date.now()
    return {
      ms: end - start, start, end, status: r.status,
      error: (r.error as NodeJS.ErrnoException | undefined)?.code ?? '',
      stdout: r.stdout ?? '', stderr: r.stderr ?? '', pwned: existsSync(join(dir, 'pwned')),
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const now = "$([DateTime]::UtcNow.ToString('o'))"
const envLines = [
  `"PQE psm=$env:PSModulePath"`,
  `"PQE pathn=$(($env:Path -split ';').Count) psmn=$(($env:PSModulePath -split ';').Count)"`,
]

/** Q1: one process: startup (t1), a known cmdlet (t2), the bare word (t3), then exit. */
function q1(arm: 'traced' | 'plain', i: number): void {
  const aside = mkdtempSync(join(tmpdir(), 'pqq-aside-'))
  const cacheFile = join(aside, 'ModuleAnalysisCache')
  const trace = join(aside, 'trace.txt')
  const bare =
    arm === 'traced'
      ? `try { Trace-Command -Name CommandDiscovery -ListenerOption DateTime -FilePath $env:PQ_TRACE -Expression { Termpolis memory: diag } } catch { "PQT caught $($_.FullyQualifiedErrorId)" }`
      : 'Termpolis memory: diag'
  const input = [`"PQT t1 ${now}"`, ...envLines, `Write-Output known | Out-Null; "PQT t2 ${now}"`, bare, `"PQT t3 ${now}"`].join('\r\n')
  const env = { ...withCache(shellEnv(), cacheFile), PQ_TRACE: trace }
  const r = spawnPs(input, env, 120_000)
  const t = (n: string): number => {
    const m = r.stdout.match(new RegExp(`PQT ${n} (\\S+)`))
    return m ? Date.parse(m[1]) : NaN
  }
  const [t1, t2, t3] = [t('t1'), t('t2'), t('t3')]
  console.log(
    `PQQ1 parent=${parent} arm=${arm} i=${i} ms=${r.ms} status=${r.status} error=${r.error} startup=${t1 - r.start} known=${t2 - t1}` +
      ` bare=${t3 - t2} exit=${r.end - t3} cache=${fileInfo(cacheFile)} notRecognized=${(r.stdout + r.stderr).includes('not recognized') || r.stdout.includes('CommandNotFound')}`,
  )
  console.log(`PQQ1-env parent=${parent} arm=${arm} i=${i} ${JSON.stringify(r.stdout.split(/\r?\n/).filter((l) => l.startsWith('PQE') || l.startsWith('PQT caught')))}`)
  if (arm === 'traced' && existsSync(trace)) {
    // Each record: a message line, then '    DateTime=...'. Report the count, span, and the 6 largest gaps.
    const lines = readFileSync(trace, 'utf8').split(/\r?\n/)
    const recs: { at: number; msg: string }[] = []
    let last = ''
    for (const l of lines) {
      const m = l.match(/^\s*DateTime=(\S+)/)
      if (m) recs.push({ at: Date.parse(m[1]), msg: last.trim().slice(0, 200) })
      else if (l.trim()) last = l
    }
    const gaps = recs.slice(1).map((r2, k) => ({ gap: r2.at - recs[k].at, before: recs[k].msg, after: r2.msg })).sort((a, b) => b.gap - a.gap).slice(0, 6)
    console.log(`PQQ1-trace parent=${parent} i=${i} records=${recs.length} lines=${lines.length} first=${recs[0] ? recs[0].at - t2 : 'n/a'} last=${recs.length ? t3 - recs[recs.length - 1].at : 'n/a'} (ms after t2 / before t3)`)
    console.log(`PQQ1-trace-first parent=${parent} i=${i} ${JSON.stringify(recs.slice(0, 4).map((x) => x.msg))}`)
    for (const g of gaps) console.log(`PQQ1-gap parent=${parent} i=${i} gap=${g.gap} before=${JSON.stringify(g.before)} after=${JSON.stringify(g.after)}`)
  } else if (arm === 'traced') console.log(`PQQ1-trace parent=${parent} i=${i} trace file absent`)
  rmSync(aside, { recursive: true, force: true })
}

it.skipIf(!win)(`PS108 DIAG-Q under ${parent}`, () => {
  console.log(`PQQ-start parent=${parent} parts=${parts.join(',')} userCache=${fileInfo(userCache)}`)
  // Discarded warm-up: the first Windows PowerShell launch of this step, a known cmdlet, default env.
  const w = spawnPs('Write-Output 1', shellEnv(), 120_000)
  console.log(`PQQ-warm parent=${parent} ms=${w.ms} status=${w.status}`)

  if (parts.includes('Q2')) {
    // Q2: the env object Node is given, then what the child sees, for the inherited env and for F1's.
    console.log(`PQQ2-node parent=${parent} process.env PSModulePath keys=${keysLike(process.env, 'psmodulepath')} Path keys=${keysLike(process.env, 'path')} shellEnv PSModulePath keys=${keysLike(shellEnv(), 'psmodulepath')} Path keys=${keysLike(shellEnv(), 'path')} pathn=${(process.env.Path ?? process.env.PATH ?? '').split(';').length}`)
    const f1 = Object.fromEntries(Object.entries(shellEnv()).filter(([k]) => !['psmodulepath', 'psmoduleanalysiscachepath'].includes(lc(k))))
    const f1aside = mkdtempSync(join(tmpdir(), 'pqq-f1-'))
    f1.PSModuleAnalysisCachePath = join(f1aside, 'ModuleAnalysisCache')
    f1.PSModulePath = join(psHome, 'Modules')
    for (const [arm, env] of [['inherited', shellEnv()], ['F1', f1]] as [string, NodeJS.ProcessEnv][]) {
      const r = spawnPs(envLines.join('\r\n'), env, 120_000)
      console.log(`PQQ2 parent=${parent} arm=${arm} ms=${r.ms} keys=${keysLike(env, 'psmodulepath')} ${JSON.stringify(r.stdout.split(/\r?\n/).filter((l) => l.startsWith('PQE')))}`)
    }
    rmSync(f1aside, { recursive: true, force: true })
  }

  if (parts.includes('Q1')) {
    for (let i = 0; i < 3; i++) {
      for (const arm of (i % 2 === 0 ? ['traced', 'plain'] : ['plain', 'traced']) as ('traced' | 'plain')[]) q1(arm, i)
    }
  }

  if (parts.includes('Q3')) {
    // Q3: warm default cache vs warm private cache, the exact :108 input, inherited PSModulePath.
    const priv = mkdtempSync(join(tmpdir(), 'pqq-private-'))
    const privFile = join(priv, 'ModuleAnalysisCache')
    const d0 = spawnPs(line108, withCache(shellEnv(), undefined), 120_000)
    console.log(`PQQ3-warm arm=default ms=${d0.ms} status=${d0.status} error=${d0.error} pwned=${d0.pwned} userCache=${fileInfo(userCache)}`)
    const p0 = spawnPs(line108, withCache(shellEnv(), privFile), 120_000)
    console.log(`PQQ3-warm arm=private ms=${p0.ms} status=${p0.status} error=${p0.error} pwned=${p0.pwned} privCache=${fileInfo(privFile)}`)
    for (let pair = 0; pair < 10; pair++) {
      for (const arm of (pair % 2 === 0 ? ['default', 'private'] : ['private', 'default']) as ('default' | 'private')[]) {
        const r = spawnPs(line108, withCache(shellEnv(), arm === 'private' ? privFile : undefined), 30_000)
        console.log(`PQQ3 pair=${pair} arm=${arm} ms=${r.ms} status=${r.status} error=${r.error} pwned=${r.pwned} cache=${fileInfo(arm === 'private' ? privFile : userCache)}`)
      }
    }
    rmSync(priv, { recursive: true, force: true })
  }
}, 1_800_000)
