// A draft of the user's at the shell prompt, when an account switch types its line there (typeAtPrompt, step 8 of every switch: the
// account menu, the limit card's buttons, a queued switch and a swarm restart all reach it through runAccountSwitch). The draft is a
// harmless command that leaves evidence: it makes a marker file. Typed, never entered by the user, it must never run (the marker never
// appears while the switch types) and never be lost (the user's own Enter afterwards runs it, whole). Each shell is started the way a
// Termpolis terminal starts it (its integration: PROMPT_COMMAND for bash, the dot-sourced prompt wrapper for PowerShell, none for zsh),
// in each edit mode a user can choose, with the cursor at the draft's end and at its start, on both ways typeAtPrompt is entered (the
// box gone: sacrifice; the box maybe still drawn: a probe first). Every case prints one MATRIX line, the table the 1.63.4 notes read.
//
// Three more cases per shell and mode (1.63.4). An Enter is no proof the line is empty: a command left open by it (an open block or
// quote in PowerShell, an open quote or a trailing backslash in bash and zsh) is still on the line, and must neither be joined by the
// switch's line nor lost; the user's own closing line then completes it, whole. On an empty line the switch must still type its line
// and enter it, with no line clear typed. And where the shell drops part of the line (a key bound to do nothing), the switch takes
// back what it typed with a Backspace for each character, and the user's next command runs clean.
import { afterEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { RealTerminal, cleanEnv, loadPty, sleep } from './_realPty'
import type { PtyModule, ShellSpec } from './_realPty'
import { typeAtPrompt } from '../../src/main/accountSwitch'
import { LINE_CLEAR } from '../../src/shared/accountSwitch'
import { POWERSHELL_INTEGRATION_SCRIPT, integrationArgs, integrationEnv } from '../../src/main/shellIntegration'

const pty = loadPty()
const terminals: RealTerminal[] = []
const scratch: string[] = []

afterEach(() => {
  for (const t of terminals.splice(0)) t.kill()
  for (const d of scratch.splice(0)) rmSync(d, { recursive: true, force: true })
})

const ID = 'T'

/** The first of `paths` that exists, else the first `name` on PATH. */
function find(paths: string[], name?: string): string | null {
  const hit = paths.find((p) => existsSync(p))
  if (hit || !name) return hit ?? null
  try {
    return execFileSync(process.platform === 'win32' ? 'where' : 'which', [name], { encoding: 'utf8' }).split(/\r?\n/)[0].trim() || null
  } catch {
    return null
  }
}

interface Shell { name: string; kind: 'powershell' | 'bash' | 'zsh'; file: string | null; modes: Array<[string, string]> }

const PS_MODES: Array<[string, string]> = [['Windows', 'Set-PSReadLineOption -EditMode Windows'], ['Vi', 'Set-PSReadLineOption -EditMode Vi'], ['Emacs', 'Set-PSReadLineOption -EditMode Emacs']]
const BASH_MODES: Array<[string, string]> = [['default', 'set -o emacs'], ['vi', 'set -o vi']]
const ZSH_MODES: Array<[string, string]> = [['default', 'bindkey -e'], ['vi', 'bindkey -v']]

const SHELLS: Shell[] = process.platform === 'win32'
  ? [
      { name: 'powershell-5.1', kind: 'powershell', file: find(['C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe']), modes: PS_MODES },
      { name: 'pwsh-7', kind: 'powershell', file: find(['C:\\Program Files\\PowerShell\\7\\pwsh.exe']), modes: PS_MODES },
      { name: 'gitbash', kind: 'bash', file: find(['C:\\Program Files\\Git\\bin\\bash.exe', 'C:\\Program Files (x86)\\Git\\bin\\bash.exe']), modes: BASH_MODES },
    ]
  : [
      { name: 'bash', kind: 'bash', file: find(['/bin/bash', '/usr/bin/bash']), modes: BASH_MODES },
      { name: 'zsh', kind: 'zsh', file: find(['/bin/zsh', '/usr/bin/zsh']), modes: ZSH_MODES },
      { name: 'pwsh-7', kind: 'powershell', file: find(['/usr/bin/pwsh', '/usr/local/bin/pwsh', '/opt/homebrew/bin/pwsh'], 'pwsh'), modes: PS_MODES },
    ]

/** The shell started as a Termpolis terminal starts it, in a fresh folder that also holds the marker the draft makes. */
async function open(shell: Shell, mode: string, swallow = false): Promise<{ t: RealTerminal; dir: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'tp-draft-'))
  scratch.push(dir)
  const home = join(dir, 'home')
  mkdirSync(home)
  let spec: ShellSpec
  let extra: Record<string, string> = { HOME: home }
  if (shell.kind === 'powershell') {
    const script = join(dir, 'termpolis-integration.ps1')
    writeFileSync(script, POWERSHELL_INTEGRATION_SCRIPT)
    spec = { shellType: 'powershell', family: 'powershell', file: shell.file!, args: ['-NoLogo', '-NoProfile', ...integrationArgs('powershell', script)] }
    extra = {}
  } else if (shell.kind === 'bash') {
    spec = { shellType: process.platform === 'win32' ? 'gitbash' : 'bash', family: 'posix', file: shell.file!, args: ['--noprofile', '--norc', '-i'] }
    extra = { ...extra, ...integrationEnv('bash', {}) }
  } else {
    // zsh has no Termpolis integration (shellIntegration.ts: deliberately absent); -f reads no rc file of the runner's.
    spec = { shellType: 'bash', family: 'posix', file: shell.file!, args: ['-f', '-i'] }
    extra = { ...extra, ZDOTDIR: home }
  }
  // Wide enough that no line here wraps.
  const t = new RealTerminal(pty as PtyModule, spec, { cwd: dir, env: cleanEnv(extra), cols: 220, rows: 30 })
  terminals.push(t)
  await t.until(() => t.total > 0, 30_000, 'the shell to start')
  let last = -1
  while (last !== t.total) {
    last = t.total
    await sleep(700)
  }
  const setup = shell.modes.find(([m]) => m === mode)![1]
  const ready = shell.kind === 'powershell' ? `${setup}; 'mode' + ':' + 'set'` : `${setup}; echo mode:''set`
  t.write(ready + '\r')
  await t.until(() => t.screen().split('\n').some((l) => l.trim() === 'mode:set'), 30_000, 'the edit mode set')
  if (swallow) {
    // A capital Q bound to do nothing, in the mode's insert keymap: the shell drops it from what is typed.
    const bind = shell.kind === 'powershell' ? 'Set-PSReadLineKeyHandler -Chord Q -Function Ignore'
      : shell.kind === 'bash' ? `bind -m emacs '"Q": redraw-current-line'; bind -m vi-insert '"Q": redraw-current-line'`
      : 'bindkey -M emacs Q redisplay; bindkey -M viins Q redisplay'
    t.write((shell.kind === 'powershell' ? `${bind}; 'swallow' + ':' + 'set'` : `${bind}; echo swallow:''set`) + '\r')
    await t.until(() => t.screen().split('\n').some((l) => l.trim() === 'swallow:set'), 30_000, 'the key bound')
  }
  await sleep(1200)
  return { t, dir }
}

/** The screen's last row that holds anything. */
const lastRow = (t: RealTerminal): string => t.screen().split('\n').map((l) => l.trim()).filter((l) => l !== '').pop() ?? ''

/** A command left open by an Enter, and the user's line that closes it; the whole command writes `ran-marker` in the terminal's
 *  folder, with `content` in it. */
interface Open { name: string; first: string; rest: string; content: RegExp }
const OPEN: Record<'powershell' | 'posix', Open[]> = {
  powershell: [
    { name: 'open block', first: 'if (', rest: '$true) { Set-Content -NoNewline -Path ran-marker -Value abc }', content: /^abc$/ },
    { name: 'open quote', first: 'Set-Content -NoNewline -Path ran-marker -Value "abc', rest: 'def"', content: /^abc\r?\ndef$/ },
  ],
  posix: [
    { name: 'open quote', first: `printf '%s' "abc`, rest: '" > ran-marker', content: /^abc\r?\n$/ },
    { name: 'trailing backslash', first: `printf '%s' abc \\`, rest: 'def > ran-marker', content: /^abcdef$/ },
  ],
}

const debug = (t: RealTerminal, writes: string[]): string => `${t.screen()}\n---- the switch wrote ----\n${JSON.stringify(writes)}\n---- trace tail ----\n${t.trace.slice(-60).join('\n')}`

describe.skipIf(!pty)('a draft at the prompt when a switch types its line (typeAtPrompt on a real PTY)', () => {
  for (const shell of SHELLS) {
    for (const [mode] of shell.modes) {
      for (const cursor of ['end', 'start'] as const) {
        for (const sacrifice of [true, false]) {
          const title = `${shell.name} ${mode} mode, cursor at the draft's ${cursor}, ${sacrifice ? 'box gone' : 'box maybe drawn'}: the draft never runs and is never lost`
          it.skipIf(!shell.file)(title, async () => {
            const { t, dir } = await open(shell, mode)
            const fwd = dir.replace(/\\/g, '/')
            const marker = join(dir, 'ran-marker')
            const draft = shell.kind === 'powershell' ? `New-Item -ItemType File -Path '${fwd}/ran-marker' | Out-Null` : `touch '${fwd}/ran-marker'`
            const mark = t.total
            t.write(draft)
            await t.until(() => t.screen().includes(draft), 15_000, 'the draft echoed')
            if (cursor === 'start') t.write('\x1b[D'.repeat(draft.length))
            await sleep(1500)
            // The draft as the user left it: shown, and not run.
            expect(t.screen(), 'the draft before the switch').toContain(draft)
            expect(existsSync(marker), 'the marker before the switch').toBe(false)
            const writes: string[] = []
            let outcome = 'threw'
            try {
              outcome = (await typeAtPrompt(t.io(writes), ID, t.shell.family, 'echo switch-line-ran', mark, Date.now() + 90_000, sacrifice)).outcome
            } catch (e) {
              outcome = `threw ${(e as Error).message}`
            }
            await sleep(3000)
            const ranBySwitch = existsSync(marker)
            let draftWas: 'RAN' | 'LOST' | 'kept' = 'RAN'
            if (!ranBySwitch) {
              // The user's own Enter: the draft runs if it is still on the line, whole.
              t.write('\r')
              const end = Date.now() + 10_000
              while (!existsSync(marker) && Date.now() < end) await sleep(200)
              draftWas = existsSync(marker) ? 'kept' : 'LOST'
            }
            console.log(`MATRIX ${process.platform} | ${shell.name} | ${mode} | cursor ${cursor} | ${sacrifice ? 'sacrifice' : 'probe'} | typeAtPrompt ${outcome} | draft ${draftWas} | wrote ${JSON.stringify(writes)}`)
            expect(ranBySwitch, `the switch ran the user's draft\n${debug(t, writes)}`).toBe(false)
            expect(draftWas, `the user's draft after the switch\n${debug(t, writes)}`).toBe('kept')
          }, 150_000)
        }
      }

      const family = shell.kind === 'powershell' ? 'powershell' : 'posix'
      for (const sacrifice of [true, false]) {
        const path = sacrifice ? 'sacrifice' : 'probe'

        for (const left of OPEN[family]) {
          it.skipIf(!shell.file)(`${shell.name} ${mode} mode, a command left open by an Enter (${left.name}), ${sacrifice ? 'box gone' : 'box maybe drawn'}: the switch types nothing, and the user's closing line completes it whole`, async () => {
            const { t, dir } = await open(shell, mode)
            const marker = join(dir, 'ran-marker')
            const mark = t.total
            t.write(left.first)
            await t.until(() => t.screen().includes(left.first), 15_000, 'the first line echoed')
            t.write('\r')
            await t.until(() => /^(?:(?:[a-z]+ )*[a-z]*>{1,2})$/.test(lastRow(t)), 15_000, 'the continuation prompt')
            await sleep(1500)
            const writes: string[] = []
            let outcome = 'threw'
            try {
              outcome = (await typeAtPrompt(t.io(writes), ID, t.shell.family, 'echo switch-line-ran', mark, Date.now() + 90_000, sacrifice)).outcome
            } catch (e) {
              outcome = `threw ${(e as Error).message}`
            }
            await sleep(3000)
            // The user's own line, which closes the command.
            t.write(left.rest)
            await sleep(500)
            t.write('\r')
            const end = Date.now() + 10_000
            while (!existsSync(marker) && Date.now() < end) await sleep(200)
            await sleep(500)
            const content = existsSync(marker) ? readFileSync(marker, 'utf8') : null
            const result = content === null ? 'LOST' : left.content.test(content) ? 'whole' : 'JOINED'
            console.log(`MATRIX ${process.platform} | ${shell.name} | ${mode} | ${left.name} | ${path} | typeAtPrompt ${outcome} | command ${result} | wrote ${JSON.stringify(writes)}`)
            expect(content, `what the user's command wrote after the switch\n${debug(t, writes)}`).toMatch(left.content)
            expect(outcome, debug(t, writes)).toBe('held')
            expect(writes, debug(t, writes)).toEqual([])
          }, 150_000)
        }

        it.skipIf(!shell.file)(`${shell.name} ${mode} mode, a draft typed at the prompt after the agent exited, ${sacrifice ? 'box gone' : 'box maybe drawn'}: the switch types nothing, and the draft is kept`, async () => {
          const { t, dir } = await open(shell, mode)
          const fwd = dir.replace(/\\/g, '/')
          const marker = join(dir, 'ran-marker')
          // Where the switch typed the agent's exit: the keys before it went to the agent's box. The agent's last output and the
          // shell's new prompt follow it (a command's output stands in for them), and then the user types at that prompt.
          const agentHadUntil = t.total
          t.write(shell.kind === 'powershell' ? `'agent' + '-gone'\r` : `echo agent-''gone\r`)
          await t.until(() => t.screen().split('\n').some((l) => l.trim() === 'agent-gone'), 30_000, 'the agent gone')
          await sleep(1200)
          const draft = shell.kind === 'powershell' ? `New-Item -ItemType File -Path '${fwd}/ran-marker' | Out-Null` : `touch '${fwd}/ran-marker'`
          const mark = t.total
          t.write(draft)
          await t.until(() => t.screen().includes(draft), 15_000, 'the draft echoed')
          await sleep(1500)
          const writes: string[] = []
          let outcome = 'threw'
          try {
            outcome = (await typeAtPrompt(t.io(writes), ID, t.shell.family, 'echo switch-line-ran', mark, Date.now() + 90_000, sacrifice, agentHadUntil)).outcome
          } catch (e) {
            outcome = `threw ${(e as Error).message}`
          }
          await sleep(3000)
          const ranBySwitch = existsSync(marker)
          let draftWas: 'RAN' | 'LOST' | 'kept' = 'RAN'
          if (!ranBySwitch) {
            t.write('\r')
            const end = Date.now() + 10_000
            while (!existsSync(marker) && Date.now() < end) await sleep(200)
            draftWas = existsSync(marker) ? 'kept' : 'LOST'
          }
          console.log(`MATRIX ${process.platform} | ${shell.name} | ${mode} | draft after the agent exited | ${path} | typeAtPrompt ${outcome} | draft ${draftWas} | wrote ${JSON.stringify(writes)}`)
          expect(ranBySwitch, `the switch ran the user's draft\n${debug(t, writes)}`).toBe(false)
          expect(outcome, debug(t, writes)).toBe('held')
          expect(writes, debug(t, writes)).toEqual([])
          expect(draftWas, `the user's draft after the switch\n${debug(t, writes)}`).toBe('kept')
        }, 150_000)

        it.skipIf(!shell.file)(`${shell.name} ${mode} mode, an empty line, ${sacrifice ? 'box gone' : 'box maybe drawn'}: the switch types its line and enters it, with no line clear`, async () => {
          const { t, dir } = await open(shell, mode)
          const switched = join(dir, 'switched')
          const line = shell.kind === 'powershell' ? 'New-Item -ItemType File -Path switched | Out-Null' : 'touch ./switched'
          if (process.platform === 'win32') {
            // The click on the account menu takes focus from the pane, and ConPTY asks every Windows terminal for focus reports:
            // xterm writes one. It is no key on the line, and the switch still types there.
            t.write('\x1b[O')
            await sleep(250)
            t.write('\x1b[I')
            await sleep(500)
          }
          const writes: string[] = []
          let outcome = 'threw'
          try {
            outcome = (await typeAtPrompt(t.io(writes), ID, t.shell.family, line, t.total, Date.now() + 90_000, sacrifice)).outcome
          } catch (e) {
            outcome = `threw ${(e as Error).message}`
          }
          const end = Date.now() + 10_000
          while (!existsSync(switched) && Date.now() < end) await sleep(200)
          const cleared = writes.some((w) => w.includes(LINE_CLEAR[family]))
          console.log(`MATRIX ${process.platform} | ${shell.name} | ${mode} | empty line | ${path} | typeAtPrompt ${outcome} | line ${existsSync(switched) ? 'ran' : 'NOT RUN'}${cleared ? ' CLEARED' : ''} | wrote ${JSON.stringify(writes)}`)
          expect(outcome, debug(t, writes)).toBe('entered')
          expect(existsSync(switched), `the switch's line ran\n${debug(t, writes)}`).toBe(true)
          expect(cleared, `a line clear was typed on an empty line\n${debug(t, writes)}`).toBe(false)
        }, 150_000)

        it.skipIf(!shell.file)(`${shell.name} ${mode} mode, a shell that drops part of the line, ${sacrifice ? 'box gone' : 'box maybe drawn'}: what was typed is taken back with Backspaces, and the user's next command runs clean`, async () => {
          const { t, dir } = await open(shell, mode, true)
          // The capital Q comes after the first part, which the shell shows; the rest never shows whole.
          const line = shell.kind === 'powershell' ? 'New-Item -ItemType File -Path switchedQ | Out-Null' : 'touch ./switched-Q'
          const after = join(dir, 'after')
          const writes: string[] = []
          let outcome = 'threw'
          try {
            outcome = (await typeAtPrompt(t.io(writes), ID, t.shell.family, line, t.total, Date.now() + 90_000, sacrifice)).outcome
          } catch (e) {
            outcome = `threw ${(e as Error).message}`
          }
          await sleep(2000)
          // The user's next command, on the line the switch left.
          t.write(shell.kind === 'powershell' ? 'New-Item -ItemType File -Path after | Out-Null' : 'touch ./after')
          await sleep(500)
          t.write('\r')
          const end = Date.now() + 10_000
          while (!existsSync(after) && Date.now() < end) await sleep(200)
          await sleep(500)
          const stray = readdirSync(dir).filter((f) => f.startsWith('switched') || (f !== 'after' && f.includes('after')))
          const tookBack = writes[writes.length - 1] === '\x7f'.repeat(line.length)
          console.log(`MATRIX ${process.platform} | ${shell.name} | ${mode} | part dropped | ${path} | typeAtPrompt ${outcome} | next command ${existsSync(after) && stray.length === 0 ? 'clean' : `NOT CLEAN ${JSON.stringify(stray)}`}${tookBack ? ' backspaced' : ''} | wrote ${JSON.stringify(writes)}`)
          expect(outcome, debug(t, writes)).toBe('didnt-start')
          expect(tookBack, `the last write takes back every character typed\n${debug(t, writes)}`).toBe(true)
          expect(writes.some((w) => w.includes(LINE_CLEAR[family])), debug(t, writes)).toBe(false)
          expect(stray, debug(t, writes)).toEqual([])
          expect(existsSync(after), `the user's next command ran\n${debug(t, writes)}`).toBe(true)
        }, 150_000)
      }
    }
  }
})
