// HOLD-C R8 diagnostic (wip only, never batch): does a modified F12 written to a ConPTY reach a PSReadLine key handler, and does
// GetBufferState there leave out the inline or list prediction drawn after the cursor? Prints what it sees; asserts only the probe ran.
import { describe, it, expect, afterAll } from 'vitest'
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { RealTerminal, cleanEnv, loadPty, shellsHere, sleep } from './_realPty'
import type { PtyModule } from './_realPty'

const pty = loadPty()
const ps = shellsHere().find((s) => s.shellType === 'powershell')
const terms: RealTerminal[] = []
afterAll(() => { for (const t of terms) t.kill() })

const OSC = /\x1b\]7399;B;([^;\x07]*);(\d+);(\d+)\x07/g
const marks = (t: RealTerminal, from: number): string[] => [...t.raw.slice(Math.max(0, t.raw.length - (t.total - from))).matchAll(OSC)].map((m) => `${m[1]}:${m[2]}:${m[3]}`)

describe.runIf(process.platform === 'win32' && pty && ps)('PSReadLine buffer query under ConPTY (probe)', () => {
  it('reports, per chord and per view, what GetBufferState says', async () => {
    const t = new RealTerminal(pty as PtyModule, ps!, { cwd: mkdtempSync(`${tmpdir()}/psrl-probe-`), env: cleanEnv({}) })
    terms.push(t)
    await t.until(() => t.total > 0, 30_000, 'start')
    await sleep(3000)
    const run = async (cmd: string, tag: string) => {
      t.write(`${cmd}; '${tag}' + ':' + 'done'\r`)
      await t.until(() => t.screen().includes(`${tag}:done`), 30_000, tag)
      await sleep(600)
    }
    const handler = (name: string) => `{ $l = $null; $c = $null; [Microsoft.PowerShell.PSConsoleReadLine]::GetBufferState([ref]$l, [ref]$c); [Console]::Write("$([char]27)]7399;B;${name};$c;$($l.Length)$([char]7)") }`
    await run(`Set-PSReadLineKeyHandler -Chord 'Ctrl+Alt+Shift+F12' -ScriptBlock ${handler('cas12')}`, 'k1')
    await run(`Set-PSReadLineKeyHandler -Chord 'Ctrl+Shift+F12' -ScriptBlock ${handler('cs12')}`, 'k2')
    await run(`Set-PSReadLineKeyHandler -Chord 'Shift+F12' -ScriptBlock ${handler('s12')}`, 'k3')
    await run(`'psrl:' + (Get-Module PSReadLine).Version + ':' + (Get-PSReadLineOption).PredictionSource + ':' + (Get-PSReadLineOption).PredictionViewStyle + ':' + [Environment]::OSVersion.Version.Build + ':' + ((Get-PSReadLineOption).InlinePredictionColor -replace [char]27, 'ESC')`, 'ver')
    console.log('VERSION LINE', t.screen().split('\n').filter((l) => l.includes('psrl:')).join(' | '))
    await run(`Write-Output probe-ghost-line-xyz`, 'seed')
    const cases: Array<[string, string, string]> = [
      ['plain', 'abc', ''],
      ['home', 'abc', '\x1b[H'],
      ['ghost', 'Write-Out', ''],
    ]
    const keys: Array<[string, string]> = [['cas12', '\x1b[24;8~'], ['cs12', '\x1b[24;6~'], ['s12', '\x1b[24;2~']]
    for (const [name, text, move] of cases) {
      for (const [kn, key] of keys) {
        t.write(text + move)
        await sleep(1500)
        const at = t.total
        const shown = t.screen().split('\n').filter((l) => l.includes(text.slice(0, 5))).slice(-1)[0]
        t.write(key)
        await sleep(1500)
        const raw = JSON.stringify(t.raw.slice(Math.max(0, t.raw.length - (t.total - at)))).slice(0, 400)
        console.log(`CASE ${name} key ${kn}: marks=${JSON.stringify(marks(t, at))} shown=${JSON.stringify(shown)} rawAfterKey=${raw}`)
        // Back to an empty line: End, then as many backspaces as typed (no Esc, no Ctrl+C: a probe of what edits nothing).
        t.write('\x1b[F' + '\x7f'.repeat(text.length + 4))
        await sleep(800)
      }
    }
    await run(`Set-PSReadLineOption -PredictionViewStyle ListView`, 'list')
    t.write('probe-gh')
    await sleep(1500)
    const at = t.total
    t.write('\x1b[24;8~')
    await sleep(1500)
    console.log(`CASE list key cas12: marks=${JSON.stringify(marks(t, at))} screen=${JSON.stringify(t.screen().split('\n').slice(-8))}`)
    t.write('\x7f'.repeat(12))
    await sleep(800)
    expect(t.total).toBeGreaterThan(0)
  }, 180_000)
})
