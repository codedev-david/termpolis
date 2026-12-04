import { it } from 'vitest'
import { spawnSync } from 'child_process'
import { createHash } from 'crypto'
import { existsSync, mkdtempSync, rmSync, statSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { buildPrimerPointer } from '../../src/renderer/src/hooks/useAutoPrimer'

// PS108 condition 1 (diag branch only, never lands): a paired measurement of :108's bare-word spawn,
// each spawn with a fresh PSModuleAnalysisCachePath, without F1 (inherited PSModulePath) and with F1
// (PSModulePath = $PSHOME\Modules). Same exe, args, input, cwd shape, env filter and 30 s cap as :108.
// Logs one 'PS108Q' line per spawn; scored by ps108q.py, not here. Asserts nothing.

const win = process.platform === 'win32'
const system = process.env.SystemRoot || 'C:\\Windows'
const psHome = join(system, 'System32', 'WindowsPowerShell', 'v1.0')
const exe = join(psHome, 'powershell.exe')
const args = ['-NoProfile', '-NonInteractive', '-Command', '-']
const breakout = 'C:\\x"; echo x > pwned; #'
const line = buildPrimerPointer('X')
  .replace("'X'", () => `"${breakout}"`)
  .replace(/^Termpolis: memory —/, 'Termpolis memory:')

type Arm = 'noF1' | 'F1' | 'default'

function envFor(arm: Arm, cacheFile: string | undefined): NodeJS.ProcessEnv {
  const drop = (k: string): boolean =>
    k.toLowerCase() === 'nodefaultcurrentdirectoryinexepath' ||
    (cacheFile !== undefined && k.toLowerCase() === 'psmoduleanalysiscachepath') ||
    (arm === 'F1' && k.toLowerCase() === 'psmodulepath')
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !drop(k)))
  if (cacheFile !== undefined) env.PSModuleAnalysisCachePath = cacheFile
  if (arm === 'F1') env.PSModulePath = join(psHome, 'Modules')
  return env
}

const sha = (s: string | null | undefined): string => createHash('sha256').update(s ?? '').digest('hex').slice(0, 16)

function spawnOnce(tag: string, arm: Arm, input: string, fresh: boolean): { stdout: string; stderr: string } {
  const dir = mkdtempSync(join(tmpdir(), 'ps108q-'))
  const cacheDir = fresh ? mkdtempSync(join(tmpdir(), 'ps108qc-')) : undefined
  const cacheFile = cacheDir ? join(cacheDir, 'ModuleAnalysisCache') : undefined
  const t0 = performance.now()
  const r = spawnSync(exe, args, {
    cwd: dir,
    env: envFor(arm, cacheFile),
    input: input + '\r\n',
    encoding: 'utf8',
    timeout: 30_000,
    windowsHide: true,
  })
  const ms = Math.round(performance.now() - t0)
  const stdout = r.stdout ?? ''
  const stderr = r.stderr ?? ''
  const cache = cacheFile && existsSync(cacheFile) ? statSync(cacheFile).size : -1
  console.log(
    `${tag} arm=${arm} ms=${ms} status=${r.status} signal=${r.signal} error=${(r.error as NodeJS.ErrnoException | undefined)?.code ?? ''}` +
      ` pwned=${existsSync(join(dir, 'pwned'))} notRecognized=${stderr.includes('is not recognized')}` +
      ` out=${sha(stdout)} err=${sha(stderr)} outLen=${stdout.length} errLen=${stderr.length} cache=${cache}`,
  )
  rmSync(dir, { recursive: true, force: true })
  if (cacheDir) rmSync(cacheDir, { recursive: true, force: true })
  return { stdout, stderr }
}

it.skipIf(!win)('PS108 condition 1: paired bare-word spawn, fresh analysis cache, without and with F1', () => {
  // Warm-up, discarded: the job's first Windows PowerShell launch, a known cmdlet, default env and cache.
  spawnOnce('PS108Q-warm', 'default', 'Write-Output 1', false)
  const shown = new Set<Arm>()
  for (let pair = 0; pair < 12; pair++) {
    const order: Arm[] = pair % 2 === 0 ? ['noF1', 'F1'] : ['F1', 'noF1']
    for (const arm of order) {
      const { stderr } = spawnOnce(`PS108Q pair=${pair}`, arm, line, true)
      if (!shown.has(arm)) {
        shown.add(arm)
        console.log(`PS108Q-err arm=${arm} text=${JSON.stringify(stderr)}`)
      }
    }
  }
  // Unscored: the module path each arm's PowerShell actually sees, and where echo and Out-File resolve.
  const probe = '$env:PSModulePath; (Get-Command Out-File).Source; (Get-Command echo).Definition'
  for (const arm of ['noF1', 'F1'] as Arm[]) {
    const { stdout } = spawnOnce('PS108Q-envprobe', arm, probe, true)
    console.log(`PS108Q-env arm=${arm} text=${JSON.stringify(stdout)}`)
  }
}, 900_000)
