// HOLD-C R8 diagnostic (wip only, never batch): does a modified F12 written to a ConPTY reach a PSReadLine key handler, and does
// GetBufferState there leave out the inline and the list prediction drawn after the cursor? Run on the runner's PSReadLine and on the
// versions Windows 10 ships or that first drew predictions: 1.2 (Windows 10 1507-1803 inbox), 2.0.0 (1809+ inbox), 2.1.0 (first
// inline prediction), 2.2.0 (first ListView), each from the PowerShell Gallery's package. Prints what it sees; asserts only that it ran.
import { describe, it, expect, afterAll } from 'vitest'
import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { RealTerminal, cleanEnv, loadPty, shellsHere, sleep } from './_realPty'
import type { PtyModule } from './_realPty'

const pty = loadPty()
const ps = shellsHere().find((s) => s.shellType === 'powershell')
const terms: RealTerminal[] = []
afterAll(() => { for (const t of terms) t.kill() })

const OSC = /\x1b\]7399;B;([^;\x07]*);(\d+);(\d+)\x07/g
const since = (t: RealTerminal, from: number): string => t.raw.slice(Math.max(0, t.raw.length - (t.total - from)))
const marks = (t: RealTerminal, from: number): string[] => [...since(t, from).matchAll(OSC)].map((m) => `${m[1]}:${m[2]}:${m[3]}`)

function fetchVersion(v: string): string {
  const root = mkdtempSync(join(tmpdir(), `psrl-${v}-`))
  const dest = join(root, 'PSReadLine', v)
  mkdirSync(dest, { recursive: true })
  const zip = join(root, 'p.zip')
  execFileSync('powershell.exe', ['-NoProfile', '-Command',
    `$ProgressPreference='SilentlyContinue'; [Net.ServicePointManager]::SecurityProtocol = 'Tls12'; Invoke-WebRequest -UseBasicParsing -Uri 'https://www.powershellgallery.com/api/v2/package/PSReadLine/${v}' -OutFile '${zip}'; Expand-Archive -LiteralPath '${zip}' -DestinationPath '${dest}' -Force`],
  { stdio: 'inherit', timeout: 120_000 })
  return root
}

const VERSIONS = ['runner', '1.2', '2.0.0', '2.1.0', '2.2.0']

describe.runIf(process.platform === 'win32' && pty && ps)('PSReadLine buffer query under ConPTY (probe)', () => {
  for (const v of VERSIONS) {
    it(`PSReadLine ${v}: what GetBufferState says per chord and view`, async () => {
      const base = cleanEnv({})
      const env = v === 'runner' ? base : { ...base, PSModulePath: `${fetchVersion(v)};${base.PSModulePath ?? ''}` }
      const t = new RealTerminal(pty as PtyModule, ps!, { cwd: mkdtempSync(join(tmpdir(), 'psrl-probe-')), env })
      terms.push(t)
      await t.until(() => t.total > 0, 30_000, 'start')
      await sleep(3000)
      const run = async (cmd: string, tag: string) => {
        t.write(`${cmd}; '${tag}' + ':' + 'done'\r`)
        await t.until(() => t.screen().includes(`${tag}:done`), 30_000, tag)
        await sleep(600)
      }
      const log = (s: string) => console.log(`[${v}] ${s}`)
      await run(`'psrl:' + (Get-Module PSReadLine).Version + ':' + (Get-Module PSReadLine).ModuleBase + ':build ' + [Environment]::OSVersion.Version.Build`, 'ver')
      log('VERSION ' + t.screen().split('\n').filter((l) => l.includes('psrl:')).slice(-1).join(''))
      await run(`'f12:' + ((Get-PSReadLineKeyHandler -Bound | Where-Object { $_.Key -match 'F12' } | ForEach-Object { $_.Key + '=' + $_.Function }) -join ',')`, 'bound')
      log('BOUND F12 ' + t.screen().split('\n').filter((l) => l.startsWith('f12:')).slice(-1).join(''))
      await run(`try { Set-PSReadLineOption -PredictionSource History -ErrorAction Stop; 'pred:on' } catch { 'pred:none ' + $_.Exception.GetType().Name }`, 'pred')
      log('PREDICTION ' + t.screen().split('\n').filter((l) => l.startsWith('pred:')).slice(-1).join(''))
      const handler = (name: string) => `{ $l = $null; $c = $null; [Microsoft.PowerShell.PSConsoleReadLine]::GetBufferState([ref]$l, [ref]$c); [Console]::Write("$([char]27)]7399;B;${name};$c;$($l.Length)$([char]7)") }`
      await run(`Set-PSReadLineKeyHandler -Chord 'Ctrl+Alt+Shift+F12' -ScriptBlock ${handler('cas12')}`, 'k1')
      await run(`Set-PSReadLineKeyHandler -Chord 'Ctrl+Shift+F12' -ScriptBlock ${handler('cs12')}`, 'k2')
      await run(`Write-Output probe-ghost-line-xyz`, 'seed')
      const cases: Array<[string, string, string]> = [['plain', 'abc', ''], ['home', 'abc', '\x1b[H'], ['inline', 'Write-Out', '']]
      const keys: Array<[string, string]> = [['cas12', '\x1b[24;8~'], ['cs12', '\x1b[24;6~']]
      for (const [name, text, move] of cases) {
        for (const [kn, key] of keys) {
          t.write(text + move)
          await sleep(1500)
          const shown = t.screen().split('\n').filter((l) => l.includes(text.slice(0, 5))).slice(-1)[0]
          const at = t.total
          t.write(key)
          await sleep(1500)
          log(`CASE ${name} key ${kn}: marks=${JSON.stringify(marks(t, at))} shown=${JSON.stringify(shown)} rawAfterKey=${JSON.stringify(since(t, at)).slice(0, 300)}`)
          t.write('\x1b[F' + '\x7f'.repeat(text.length + 4))
          await sleep(800)
        }
      }
      await run(`try { Set-PSReadLineOption -PredictionViewStyle ListView -ErrorAction Stop; 'list:on' } catch { 'list:none ' + $_.Exception.GetType().Name }`, 'list')
      log('LISTVIEW ' + t.screen().split('\n').filter((l) => l.startsWith('list:')).slice(-1).join(''))
      t.write('probe-gh')
      await sleep(1500)
      const at = t.total
      t.write('\x1b[24;8~')
      await sleep(1500)
      log(`CASE list key cas12: marks=${JSON.stringify(marks(t, at))} screen=${JSON.stringify(t.screen().split('\n').slice(-8))}`)
      t.write('\x7f'.repeat(12))
      await sleep(800)
      expect(t.total).toBeGreaterThan(0)
    }, 240_000)
  }
})
