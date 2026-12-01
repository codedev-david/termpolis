// HOLD-C R8 diagnostic (wip only, never batch): does a modified F12 written to a ConPTY reach a PSReadLine key handler, and does
// GetBufferState there leave out the inline and the list prediction drawn after the cursor? Run on the runner's PSReadLine and on the
// versions Windows 10 ships or that first drew predictions: 1.2 (Windows 10 1507-1803 inbox), 2.0.0 (1809+ inbox), 2.1.0 (first
// inline prediction), 2.2.0 (first ListView) and the Gallery's newest, each from the PowerShell Gallery's package, and the PSReadLine bundled
// with the runner's pwsh 7 under pwsh. Prints what it sees; asserts only that it ran.
import { describe, it, expect, afterAll } from 'vitest'
import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync } from 'fs'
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

/** The Gallery's package of version `v` ('latest': its newest), laid out as a module folder PSReadLine\<version>; the folder's root. */
function fetchVersion(v: string): { root: string; ver: string } {
  const root = mkdtempSync(join(tmpdir(), `psrl-${v}-`))
  const tmp = join(root, 'x')
  mkdirSync(tmp, { recursive: true })
  const zip = join(root, 'p.zip')
  const url = v === 'latest' ? 'https://www.powershellgallery.com/api/v2/package/PSReadLine' : `https://www.powershellgallery.com/api/v2/package/PSReadLine/${v}`
  execFileSync('powershell.exe', ['-NoProfile', '-Command',
    `$ProgressPreference='SilentlyContinue'; [Net.ServicePointManager]::SecurityProtocol = 'Tls12'; Invoke-WebRequest -UseBasicParsing -Uri '${url}' -OutFile '${zip}'; Expand-Archive -LiteralPath '${zip}' -DestinationPath '${tmp}' -Force`],
  { stdio: 'inherit', timeout: 120_000 })
  const ver = /ModuleVersion\s*=\s*'([^']+)'/.exec(readFileSync(join(tmp, 'PSReadLine.psd1'), 'utf8'))![1]
  console.log(`[${v}] the Gallery package's ModuleVersion: ${ver}`)
  mkdirSync(join(root, 'PSReadLine'), { recursive: true })
  renameSync(tmp, join(root, 'PSReadLine', ver))
  return { root, ver }
}

// 2.2.0 was never released (the Gallery answers its URL with its newest, v3 got 2.4.5): 2.2.2 is the first 2.2 release, the first with
// ListView.
const VERSIONS = ['runner', '1.2', '2.0.0', '2.1.0', '2.2.2', 'latest', 'pwsh7']
const PWSH = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'

describe.runIf(process.platform === 'win32' && !!pty && !!ps)('PSReadLine buffer query under ConPTY (probe)', () => {
  for (const v of VERSIONS) {
    it(`PSReadLine ${v}: what GetBufferState says per chord and view`, async () => {
      const base = cleanEnv({})
      // pwsh 7 with its own bundled PSReadLine, its defaults untouched; Windows PowerShell 5.1 otherwise, a Gallery version first on its path.
      const shell = v === 'pwsh7' ? { ...ps!, file: PWSH, args: ['-NoLogo', '-NoProfile'] } : ps!
      if (v === 'pwsh7' && !existsSync(PWSH)) throw new Error('no pwsh 7 on the runner at ' + PWSH)
      // In v3 every Windows PowerShell case loaded the inbox 2.0.0: the module path is now set under the key the environment already has (a
      // second key of other casing may lose to it), and a case whose loaded PSReadLine is not the version asked for fails.
      const got = v === 'runner' || v === 'pwsh7' ? null : fetchVersion(v)
      const key = Object.keys(base).find((k) => k.toLowerCase() === 'psmodulepath') ?? 'PSModulePath'
      const env = got ? { ...base, [key]: `${got.root};${base[key] ?? ''}` } : base
      const t = new RealTerminal(pty as PtyModule, shell, { cwd: mkdtempSync(join(tmpdir(), 'psrl-probe-')), env })
      terms.push(t)
      await t.until(() => t.total > 0, 30_000, 'start')
      await sleep(3000)
      const run = async (cmd: string, tag: string) => {
        t.write(`${cmd}; '${tag}' + ':' + 'done'\r`)
        await t.until(() => t.screen().includes(`${tag}:done`), 30_000, tag)
        await sleep(600)
      }
      const log = (s: string) => console.log(`[${v}] ${s}`)
      await run(`'psrl:' + (Get-Module PSReadLine).Version + ':' + (Get-Module PSReadLine).ModuleBase + ':build ' + [Environment]::OSVersion.Version.Build + ':ps ' + $PSVersionTable.PSVersion`, 'ver')
      // What a line printed, not the run's own ':done' tag line (v3 logged the tag line in place of the value).
      const out = (p: string): string => t.screen().split('\n').filter((l) => l.startsWith(p) && !l.endsWith(':done')).slice(-1).join('')
      const verLine = out('psrl:')
      log('VERSION ' + verLine)
      if (got) expect(verLine, 'the PSReadLine loaded').toMatch(new RegExp(`^psrl:${got.ver.replace(/\./g, '\\.')}:`))
      await run(`'f12:' + ((Get-PSReadLineKeyHandler -Bound | Where-Object { $_.Key -match 'F12' } | ForEach-Object { $_.Key + '=' + $_.Function }) -join ',')`, 'bound')
      log('BOUND F12 ' + out('f12:'))
      await run(`try { $o = Get-PSReadLineOption; 'dflt:' + $o.PredictionSource + ':' + $o.PredictionViewStyle } catch { 'dflt:none' }`, 'dflt')
      log('DEFAULTS ' + out('dflt:'))
      await run(`try { Set-PSReadLineOption -PredictionSource History -ErrorAction Stop; 'pred:on' } catch { 'pred:none ' + $_.Exception.GetType().Name }`, 'pred')
      log('PREDICTION ' + out('pred:'))
      const handler = (name: string) => `{ $l = $null; $c = $null; [Microsoft.PowerShell.PSConsoleReadLine]::GetBufferState([ref]$l, [ref]$c); [Console]::Write("$([char]27)]7399;B;${name};$c;$($l.Length)$([char]7)") }`
      await run(`Set-PSReadLineKeyHandler -Chord 'Ctrl+Alt+Shift+F12' -ScriptBlock ${handler('cas12')}`, 'k1')
      await run(`Set-PSReadLineKeyHandler -Chord 'Ctrl+Shift+F12' -ScriptBlock ${handler('cs12')}`, 'k2')
      await run(`Write-Output probe-ghost-line-xyz`, 'seed')
      const cases: Array<[string, string, string]> = [['plain', 'abc', ''], ['home', 'abc', '\x1b[H'], ['inline', 'Write-Out', '']]
      const keys: Array<[string, string]> = [['cas12', '\x1b[24;8~'], ['cs12', '\x1b[24;6~']]
      for (const [name, text, move] of cases) {
        for (const [kn, key] of keys) {
          // What the shell drew for the typed text: the grey rest of an inline prediction, where one was drawn.
          const typedAt = t.total
          t.write(text + move)
          await sleep(1500)
          const drawnAfterTyping = JSON.stringify(since(t, typedAt)).slice(0, 400)
          const shown = t.screen().split('\n').filter((l) => l.includes(text.slice(0, 5))).slice(-1)[0]
          const at = t.total
          t.write(key)
          await sleep(1500)
          log(`CASE ${name} key ${kn}: marks=${JSON.stringify(marks(t, at))} shown=${JSON.stringify(shown)} rawAfterKey=${JSON.stringify(since(t, at)).slice(0, 300)} drawnAfterTyping=${drawnAfterTyping}`)
          t.write('\x1b[F' + '\x7f'.repeat(text.length + 4))
          await sleep(800)
        }
      }
      await run(`try { Set-PSReadLineOption -PredictionViewStyle ListView -ErrorAction Stop; 'list:on' } catch { 'list:none ' + $_.Exception.GetType().Name }`, 'list')
      log('LISTVIEW ' + out('list:'))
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
