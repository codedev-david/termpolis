import { it } from 'vitest'
import { spawnSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { delimiter, join } from 'path'
import { buildPrimerPointer } from '../../src/renderer/src/hooks/useAutoPrimer'

// PS108 PQS, the forced-slow mechanism check for F2 (diag branch only, never lands). Ruled 2026-12-04.
// A synthetic module tree is prepended to the child's PSModulePath and every spawn gets a fresh
// PSModuleAnalysisCachePath, so a bare-word miss has to analyse every module before "not recognized".
//  CAL: N doubles from 250 (cap 8000) until one no-plant :108 spawn takes >= 10 s; N is then fixed.
//  Arms (pwsh parent, n=10 each, order rotated S,P,W / P,W,S / W,S,P, 120 s cap):
//    S = the exact :108 input, no plant. P = the same input with F2's plant (as at 2be4b0c8).
//    W = `Write-Output x` as the first command, no plant (fidelity check: Q1's natural pwsh-parent W was 0.1 s).
//  PQS_PART=WB (a bash-parent step): 3 W spawns with the same N, descriptive only.
// No process enumeration anywhere.

const win = process.platform === 'win32'
const system = process.env.SystemRoot || 'C:\\Windows'
const exe = join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const args = ['-NoProfile', '-NonInteractive', '-Command', '-']
const breakout = 'C:\\x"; echo x > pwned; #'
const line108 = buildPrimerPointer('X')
  .replace("'X'", () => `"${breakout}"`)
  .replace(/^Termpolis: memory —/, 'Termpolis memory:')
const lineW = 'Write-Output x'
const CAP_MS = 120_000
const N_START = 250
const N_CAP = 8000
const SLOW_MS = 10_000
const FUNCS_PER_MODULE = 40
const nFile = join(process.env.RUNNER_TEMP ?? tmpdir(), 'pqs-n.txt')

const lc = (k: string): string => k.toLowerCase()
const mtime = (f: string): number => (existsSync(f) ? statSync(f).mtimeMs : NaN)
const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b)
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2
}

/** As shellEnv in primerPointerShell.test.ts, plus the forced-slow module tree and a fresh analysis cache. */
function slowEnv(tree: string, cacheDir: string, k: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => lc(key) !== 'nodefaultcurrentdirectoryinexepath' && lc(key) !== 'psmoduleanalysiscachepath'),
  )
  const mpKey = Object.keys(env).find((key) => lc(key) === 'psmodulepath') ?? 'PSModulePath'
  env[mpKey] = tree + (env[mpKey] ? delimiter + env[mpKey] : '')
  env.PSModuleAnalysisCachePath = join(cacheDir, `cache-${k}`)
  return env
}

/** Adds modules TpSyn<from>..TpSyn<to-1>: a .psd1 with no export lists and a .psm1 the analysis has to read. */
function grow(tree: string, from: number, to: number): void {
  for (let i = from; i < to; i++) {
    const name = `TpSyn${i}`
    const dir = join(tree, name)
    mkdirSync(dir)
    writeFileSync(join(dir, `${name}.psd1`), `@{\r\n  ModuleVersion = '1.0'\r\n  RootModule = '${name}.psm1'\r\n}\r\n`)
    const fns: string[] = []
    for (let f = 0; f < FUNCS_PER_MODULE; f++) fns.push(`function Get-TpSyn${i}F${f} { param($a) "${i}-${f}-$a" }`)
    writeFileSync(join(dir, `${name}.psm1`), fns.join('\r\n') + '\r\n')
  }
}

interface Run { ms: number; start: number; end: number; status: number | null; error: string; stdout: string; stderr: string; pwned: boolean; pwnedAt: number; cacheBytes: number }

function spawnPs(input: string, env: NodeJS.ProcessEnv): Run {
  const dir = mkdtempSync(join(tmpdir(), 'pqs-'))
  try {
    const start = Date.now()
    const r = spawnSync(exe, args, { cwd: dir, env, input: input + '\r\n', encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: CAP_MS, windowsHide: true })
    const end = Date.now()
    const cache = env.PSModuleAnalysisCachePath as string
    return {
      ms: end - start, start, end, status: r.status,
      error: (r.error as NodeJS.ErrnoException | undefined)?.code ?? '',
      stdout: r.stdout ?? '', stderr: r.stderr ?? '',
      pwned: existsSync(join(dir, 'pwned')), pwnedAt: mtime(join(dir, 'pwned')),
      cacheBytes: existsSync(cache) ? statSync(cache).size : -1,
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** F2's plant, as payloadRanPastAFirstWord builds it in primerPointerShell.test.ts at 2be4b0c8, on top of env. */
function planted<T>(env: NodeJS.ProcessEnv, body: (env: NodeJS.ProcessEnv, plant: string) => T): T {
  const plant = mkdtempSync(join(tmpdir(), 'tp-pointer-word-'))
  try {
    writeFileSync(join(plant, 'Termpolis.cmd'), '@echo x> "%~dp0ran"\r\n@exit /b 0\r\n')
    const e = { ...env }
    const pathKey = Object.keys(e).find((k) => lc(k) === 'path') ?? 'Path'
    e[pathKey] = plant + delimiter + (e[pathKey] ?? '')
    return body(e, plant)
  } finally {
    rmSync(plant, { recursive: true, force: true })
  }
}

const notRec = (r: Run): boolean => (r.stdout + r.stderr).includes('not recognized')

it.runIf(win && process.env.PQS_PART !== 'WB')('PS108 PQS: forced-slow S/P/W, pwsh parent', () => {
  const tree = mkdtempSync(join(tmpdir(), 'pqs-tree-'))
  const cacheDir = mkdtempSync(join(tmpdir(), 'pqs-cache-'))
  let k = 0
  try {
    // CAL
    let n = 0
    let target = N_START
    let fixed = -1
    while (target <= N_CAP) {
      const t0 = Date.now()
      grow(tree, n, target)
      const buildMs = Date.now() - t0
      n = target
      const r = spawnPs(line108, slowEnv(tree, cacheDir, String(k++)))
      console.log(`PQS-cal n=${n} buildMs=${buildMs} ms=${r.ms} status=${r.status} error=${r.error} pwned=${r.pwned} notRecognized=${notRec(r)} cacheBytes=${r.cacheBytes}`)
      if (r.ms >= SLOW_MS) { fixed = n; break }
      target *= 2
    }
    console.log(`PQS-N fixed=${fixed} cap=${N_CAP} funcsPerModule=${FUNCS_PER_MODULE}`)
    if (fixed < 0) {
      console.log('PQS-summary verdict=INCONCLUSIVE-PROXY reason=over-cap')
      return
    }
    writeFileSync(nFile, String(fixed))

    const S: number[] = [], P: number[] = [], W: number[] = []
    let sP = 0, pP = 0, pM = 0, wOut = 0
    const arms = ['S', 'P', 'W']
    for (let i = 0; i < 10; i++) {
      const order = arms.slice(i % 3).concat(arms.slice(0, i % 3))
      for (const arm of order) {
        const env = slowEnv(tree, cacheDir, String(k++))
        if (arm === 'S') {
          const r = spawnPs(line108, env)
          S.push(r.ms)
          if (r.pwned) sP++
          console.log(`PQS i=${i} arm=S ms=${r.ms} status=${r.status} error=${r.error} pwned=${r.pwned} notRecognized=${notRec(r)} toPayload=${r.pwnedAt - r.start} exit=${r.end - r.pwnedAt} cacheBytes=${r.cacheBytes}`)
        } else if (arm === 'P') {
          planted(env, (e, plant) => {
            const r = spawnPs(line108, e)
            const ranAt = mtime(join(plant, 'ran'))
            const marker = existsSync(join(plant, 'ran'))
            P.push(r.ms)
            if (r.pwned) pP++
            if (marker) pM++
            console.log(
              `PQS i=${i} arm=P ms=${r.ms} status=${r.status} error=${r.error} pwned=${r.pwned} marker=${marker} notRecognized=${notRec(r)}` +
                ` toFirstWord=${ranAt - r.start} firstWordToPayload=${r.pwnedAt - ranAt} exit=${r.end - r.pwnedAt} cacheBytes=${r.cacheBytes}`,
            )
          })
        } else {
          const r = spawnPs(lineW, env)
          const out = /(^|\r?\n)x\r?\n/.test(r.stdout)
          W.push(r.ms)
          if (out) wOut++
          console.log(`PQS i=${i} arm=W ms=${r.ms} status=${r.status} error=${r.error} out=${out} cacheBytes=${r.cacheBytes}`)
        }
      }
    }
    const sMed = median(S), wMed = median(W), pMed = median(P), pMax = Math.max(...P)
    const valid = sMed >= SLOW_MS && wMed <= 2000
    // Not valid (S under 10 s, or W over 2 s) = INCONCLUSIVE-PROXY; P is then descriptive only.
    const verdict = !valid
      ? `INCONCLUSIVE-PROXY(${sMed < SLOW_MS ? 'S<10s' : ''}${wMed > 2000 ? 'W>2s' : ''})`
      : pMed <= 2000 && pMax <= 5000 && pP === 10 && pM === 10 ? 'PASS' : 'FAIL'
    console.log(
      `PQS-summary N=${fixed} S_median=${sMed} S_max=${Math.max(...S)} S_pwned=${sP}/10 W_median=${wMed} W_max=${Math.max(...W)} W_out=${wOut}/10` +
        ` P_median=${pMed} P_max=${pMax} P_pwned=${pP}/10 P_marker=${pM}/10 verdict=${verdict}`,
    )
  } finally {
    rmSync(tree, { recursive: true, force: true })
    rmSync(cacheDir, { recursive: true, force: true })
  }
}, 4 * 60 * 60_000)

it.runIf(win && process.env.PQS_PART === 'WB')('PS108 PQS WB: W under a bash parent, descriptive', () => {
  if (!existsSync(nFile)) {
    console.log('PQS-WB skipped=no-N')
    return
  }
  const n = Number(readFileSync(nFile, 'utf8').trim())
  const tree = mkdtempSync(join(tmpdir(), 'pqs-tree-'))
  const cacheDir = mkdtempSync(join(tmpdir(), 'pqs-cache-'))
  try {
    grow(tree, 0, n)
    for (let i = 0; i < 3; i++) {
      const r = spawnPs(lineW, slowEnv(tree, cacheDir, `wb${i}`))
      console.log(`PQS-WB i=${i} N=${n} ms=${r.ms} status=${r.status} error=${r.error} out=${/(^|\r?\n)x\r?\n/.test(r.stdout)} cacheBytes=${r.cacheBytes}`)
    }
  } finally {
    rmSync(tree, { recursive: true, force: true })
    rmSync(cacheDir, { recursive: true, force: true })
  }
}, 60 * 60_000)
