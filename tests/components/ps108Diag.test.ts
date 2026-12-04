// PS108 diagnostic (wip/ps108-diag, never lands). Times Windows PowerShell 5.1 spawns to test C1: a cold
// module-analysis cache makes the lookup of an unknown first word slow. Scored spawns A, B, C; the rest are
// logged only. The bar is pre-registered in the ledger (PS108 STEP 2 PRE-REGISTRATION).
import { describe, it, expect } from 'vitest'
import { spawnSync } from 'child_process'
import { existsSync, mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { buildPrimerPointer } from '../../src/renderer/src/hooks/useAutoPrimer'

const win = process.platform === 'win32'
const system = process.env.SystemRoot || 'C:\\Windows'
const ps = join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')

function env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toLowerCase() !== 'nodefaultcurrentdirectoryinexepath'))
  return { ...base, ...extra }
}

function run(tag: string, line: string, extra: Record<string, string> = {}): void {
  const dir = mkdtempSync(join(tmpdir(), 'tp-ps108-'))
  try {
    const t0 = Date.now()
    const r = spawnSync(ps, ['-NoProfile', '-NonInteractive', '-Command', '-'], {
      cwd: dir,
      env: env(extra),
      input: line + '\r\n',
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 120_000,
      windowsHide: true,
    })
    const ms = Date.now() - t0
    const out = (r.stdout || '').trim().slice(0, 80)
    const err = (r.stderr || '').replace(/\s+/g, ' ').trim().slice(0, 160)
    console.log(`PS108DIAG ${tag} ms=${ms} status=${r.status} signal=${r.signal} error=${r.error ? r.error.message : '-'} pwned=${existsSync(join(dir, 'pwned'))} out=${JSON.stringify(out)} err=${JSON.stringify(err)}`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const oldPointer = (folder: string): string =>
  buildPrimerPointer('X').replace("'X'", () => `"${folder}"`).replace(/^Termpolis: memory —/, 'Termpolis memory:')

describe.runIf(win)('PS108 diag', () => {
  it('times Windows PowerShell spawns (A, B, C scored; A2, D logged only)', () => {
    console.log(`PS108DIAG env PSModulePath=${JSON.stringify(process.env.PSModulePath || '')}`)
    const cacheA = mkdtempSync(join(tmpdir(), 'tp-ps108-cacheA-'))
    const cacheB = mkdtempSync(join(tmpdir(), 'tp-ps108-cacheB-'))
    try {
      const fileA = join(cacheA, 'ModuleAnalysisCache')
      run('A', 'Termpolis memory: diag', { PSModuleAnalysisCachePath: fileA })
      console.log(`PS108DIAG A-cachefile exists=${existsSync(fileA)}`)
      run('B', 'Write-Output $PSVersionTable.PSVersion.ToString()', { PSModuleAnalysisCachePath: join(cacheB, 'ModuleAnalysisCache') })
      run('C', 'Termpolis memory: diag')
      run('A2', 'Termpolis memory: diag', { PSModuleAnalysisCachePath: fileA })
      run('D', oldPointer('C:\\x"; echo x > pwned; #'))
    } finally {
      rmSync(cacheA, { recursive: true, force: true })
      rmSync(cacheB, { recursive: true, force: true })
    }
    expect(win).toBe(true)
  }, 900_000)
})
