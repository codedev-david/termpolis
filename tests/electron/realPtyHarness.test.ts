// The real-shell tests' harness (_realPty.ts) starts each shell the way Termpolis's terminals do (terminalManager.ts): both build a
// shell's start with integrationLaunch, so a change to how bash is started reaches the tests too. HOLD-C R8: the harness kept giving
// bash --norc and the nonce in its environment after terminalManager moved the nonce into bash's rcfile (H8-5), so its bash printed
// marks no filter verified, and every real-PTY switch was refused (mark-stale, run 46338002429).
import { describe, it, expect } from 'vitest'
import { existsSync, mkdtempSync, readFileSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import { bashesHere, cleanEnv, loadPty, RealTerminal, shellsHere } from './_realPty'
import type { PtyModule, ShellSpec } from './_realPty'
import { BASH_LOGIN_ENV, BASH_RCFILE, PROMPT_NONCE_ENV, integrationEnv, integrationFile, integrationFileSet, integrationLaunch } from '../../src/main/shellIntegration'

const RC = integrationFile('bash')!.name

/** What the harness hands node-pty for `spec`, read from a pty that starts nothing, and the rcfile it wrote. */
function started(spec: ShellSpec): { args: string[]; env: Record<string, string>; dir: string; rc: string | null } {
  const spawned: { args: string[]; env: Record<string, string> }[] = []
  const on: { exit?: (e: { exitCode: number }) => void } = {}
  const fake: PtyModule = {
    spawn: (_file, args, opts) => {
      spawned.push({ args: args as string[], env: opts.env as Record<string, string> })
      return { pid: 0, onData: () => {}, onExit: (cb) => { on.exit = cb }, write: () => {}, kill: () => {} }
    },
  }
  const t = new RealTerminal(fake, spec, { cwd: process.cwd(), env: { PATH: '/nowhere', PROMPT_COMMAND: 'their_own' } })
  const dir = (t as unknown as { dir: string }).dir
  const rc = existsSync(join(dir, RC)) ? readFileSync(join(dir, RC), 'utf8') : null
  // Exited, so kill() only removes its folder: it signals nothing.
  on.exit?.({ exitCode: 0 })
  t.kill()
  expect(spawned).toHaveLength(1)
  return { ...spawned[0], dir, rc }
}

const bash = (args: string[]): ShellSpec => ({ shellType: 'bash', family: 'posix', file: '/bin/bash', args })

describe('the real-shell harness starts bash as terminalManager does (HOLD-C R8)', () => {
  it.each([
    ['as the harness gives it', ['--noprofile', '-i']],
    ['as a login shell', ['--login', '-i']],
  ])('bash %s: integrationLaunch\'s arguments, its rcfile on disk, and the nonce in the environment for the rcfile to take', (_, args) => {
    const s = started(bash(args))
    const want = integrationLaunch('bash', args, join(s.dir, RC))
    expect(s.args).toEqual(want.args)
    expect(s.args).toContain('--rcfile')
    expect(s.args).not.toContain('--norc')
    expect(s.rc).toBe(BASH_RCFILE)
    expect(s.env[PROMPT_NONCE_ENV]).toMatch(/^[0-9a-f]{32}$/)
    expect(s.env[BASH_LOGIN_ENV] === '1').toBe(want.login)
    // The host's own PROMPT_COMMAND is replaced by Termpolis's, not chained: a test's shell is the same on every machine.
    expect(s.env.PROMPT_COMMAND).not.toContain('their_own')
  })

  // HOLD-C R8 HC-8/HC-9: macOS's terminals are zsh, and its 3.2 bash gets no switch, so the harness runs zsh there, as terminalManager.ts
  // starts it: its four start-up files in one folder that ZDOTDIR names, --login, and the nonce in the environment for .zshenv to take.
  it('zsh: integrationLaunch\'s arguments, every start-up file on disk in the folder ZDOTDIR names, and the nonce in the environment', () => {
    const file = integrationFile('zsh')!
    const spawned: { args: string[]; env: Record<string, string> }[] = []
    const on: { exit?: (e: { exitCode: number }) => void } = {}
    const fake: PtyModule = {
      spawn: (_file, args, opts) => {
        spawned.push({ args: args as string[], env: opts.env as Record<string, string> })
        return { pid: 0, onData: () => {}, onExit: (cb) => { on.exit = cb }, write: () => {}, kill: () => {} }
      },
    }
    const t = new RealTerminal(fake, { shellType: 'zsh', family: 'posix', file: '/bin/zsh', args: ['--login'] }, { cwd: process.cwd(), env: { PATH: '/nowhere' } })
    const path = join((t as unknown as { dir: string }).dir, file.name)
    const set = integrationFileSet(file, path)
    // Read while the terminal lives: its kill removes its folder.
    const onDisk = set.map((f) => ({ dir: dirname(f.path), content: existsSync(f.path) ? readFileSync(f.path, 'utf8') : null }))
    on.exit?.({ exitCode: 0 })
    t.kill()
    expect(spawned).toHaveLength(1)
    const s = spawned[0]
    expect(s.args).toEqual(integrationLaunch('zsh', ['--login'], path).args)
    expect(s.args).not.toContain('--rcfile')
    expect(set.length).toBeGreaterThan(1)
    expect(onDisk).toEqual(set.map((f) => ({ dir: dirname(path), content: f.content })))
    expect(s.env.ZDOTDIR).toBeTruthy()
    expect(s.env.ZDOTDIR).toBe(integrationEnv('zsh', {}, path).ZDOTDIR)
    // Ubuntu's global compinit question is the runner's, not Termpolis's (real-pty 46371806036).
    expect(s.env.skip_global_compinit).toBe('1')
    expect(s.env[PROMPT_NONCE_ENV]).toMatch(/^[0-9a-f]{32}$/)
  })

  it.runIf(process.platform === 'darwin')('macOS: the harness runs zsh, and a bash only when it says when it takes a line', () => {
    const posix = shellsHere().filter((s) => s.family === 'posix')
    expect(posix[0]).toMatchObject({ shellType: 'zsh', file: '/bin/zsh', args: ['--login'] })
    for (const spec of posix.slice(1)) expect(spec.shellType).toBe('bash')
  })

  it.runIf(process.platform === 'linux')('Linux: the harness runs its bash, and its zsh where one is installed (HOLD-C R8 ruling 3)', () => {
    const posix = shellsHere().filter((s) => s.family === 'posix')
    expect(posix[0]).toMatchObject({ shellType: 'bash' })
    const zsh = ['/usr/bin/zsh', '/bin/zsh'].find((f) => existsSync(f))
    expect(posix.slice(1)).toEqual(zsh ? [{ shellType: 'zsh', family: 'posix', file: zsh, args: ['--login'] }] : [])
  })

  it('no bash this machine\'s harness runs is given --norc, which would keep it from reading the rcfile', () => {
    for (const spec of shellsHere().filter((s) => s.family === 'posix')) expect(spec.args).not.toContain('--norc')
  })

  it('terminalManager.ts and the harness build a shell\'s start only through integrationLaunch', () => {
    // Line ends as LF: a Windows checkout may hold the files with CRLF ends.
    const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n')
    const main = read('../../src/main/terminalManager.ts')
    const harness = read('./_realPty.ts')
    for (const src of [main, harness]) {
      expect(src).toMatch(/integrationLaunch\(/)
      expect(src).not.toMatch(/integrationArgs\(/)
    }
    expect(main).toMatch(/const args = launch\.args\n/)
    expect(harness).toMatch(/args = launch\.args\n/)
  })

  // HOLD-C R8 (the lead's ruling on the cmd case): the harness's io says the shell's kind as main's does (index.ts: terminalShellKind,
  // detectShellKind of the executable), so a cmd pane is refused as cmd-unsupported before any wait, never as mark-stale after one.
  it('the harness\'s io names the shell as main does: cmd is cmd, Git Bash and sh are bash, zsh zsh, PowerShell its own', () => {
    // Exited at once, so the terminal's kill asks nothing of the OS (it only removes its folder).
    const fake: PtyModule = { spawn: () => ({ pid: 0, onData: () => {}, onExit: (cb) => cb({ exitCode: 0 }), write: () => {}, kill: () => {} }) }
    const kindOf = (spec: ShellSpec): unknown => {
      const t = new RealTerminal(fake, spec, { cwd: process.cwd(), env: { PATH: '/nowhere' }, bare: true })
      try { return t.io().shell?.('t') } finally { t.kill() }
    }
    expect(kindOf({ shellType: 'cmd', family: 'cmd', file: 'C:\\Windows\\System32\\cmd.exe', args: [] })).toBe('cmd')
    expect(kindOf({ shellType: 'gitbash', family: 'posix', file: 'C:\\Program Files\\Git\\bin\\bash.exe', args: ['--login'] })).toBe('bash')
    expect(kindOf({ shellType: 'bash', family: 'posix', file: '/bin/bash', args: [] })).toBe('bash')
    expect(kindOf({ shellType: 'zsh', family: 'posix', file: '/bin/zsh', args: ['--login'] })).toBe('zsh')
    expect(kindOf({ shellType: 'powershell', family: 'powershell', file: 'C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', args: [] })).toBe('powershell')
    expect(kindOf({ shellType: 'powershell', family: 'powershell', file: 'pwsh.exe', args: [] })).toBe('pwsh')
  })
})

// The tests above read what the harness hands node-pty and compare it with integrationLaunch's own output, so they cannot tell when
// that output is a command line bash refuses: 7fd82571 gave bash `--noprofile -i --rcfile <file>`, bash stopped at "--: invalid option",
// and every real-PTY bash test failed on all three OSes (green 46349155288) while these stayed green. This one starts each posix shell the
// harness runs here, with the harness's exact argv on a real node-pty, and asks the shell to prove it started as a terminal of
// Termpolis's does: alive, and printing prompt marks the nonce filter verifies (hooked ones from bash 4.4 on). It runs in the Real-PTY
// job on every OS (real-pty-shells.yml); on CI a missing node-pty or bash fails it, never skips it.
describe('the harness\'s exact argv starts a real bash (HOLD-C R8)', () => {
  const pty = loadPty()
  // The harness's posix shells (zsh on macOS) and this machine's bash, whether or not the switch cases run it (macOS's 3.2).
  const posix = [...shellsHere().filter((s) => s.family === 'posix'), ...(process.platform === 'win32' ? [] : bashesHere())]
    .filter((s, i, all) => all.findIndex((o) => o.file === s.file) === i)
  const ci = !!process.env.CI

  it('CI has node-pty and a posix shell to start', () => {
    if (!ci) return
    expect(pty, 'node-pty did not load').not.toBeNull()
    expect(posix.length, 'no bash found').toBeGreaterThan(0)
  })

  it.skipIf(!pty || posix.length === 0)('each posix shell, started with the harness\'s argv, is alive and prints verified prompt marks', async () => {
    for (const spec of posix) {
      const argv: string[][] = []
      const recording: PtyModule = { spawn: (file, args, opts) => { argv.push(args as string[]); return pty!.spawn(file, args, opts) } }
      const home = mkdtempSync(join(tmpdir(), 'termpolis-argv-'))
      const t = new RealTerminal(recording, spec, { cwd: home, env: cleanEnv({ HOME: home, USERPROFILE: home }) })
      try {
        const state = (): { marks: number; hooked: boolean } | null => t.io().promptState?.() ?? null
        await t.until(() => (state()?.marks ?? 0) > 0 || t.exitCode !== null, 30_000, `${spec.file} ${argv[0]?.join(' ')}: a verified prompt mark`)
        const said = `${spec.file} ${argv[0].join(' ')}\n${t.screen()}`
        expect(argv).toHaveLength(1)
        expect(t.exitCode, said).toBeNull()
        expect(t.raw, said).not.toMatch(/invalid option/)
        expect(state()!.marks, said).toBeGreaterThan(0)
        if (spec.shellType === 'zsh') {
          // zsh's integration comes by ZDOTDIR, not argv; it says when it takes a line (preexec) in every version.
          expect(argv[0]).not.toContain('--rcfile')
          expect(state()!.hooked, said).toBe(true)
          continue
        }
        expect(argv[0]).toContain('--rcfile')
        const [major, minor] = execFileSync(spec.file, ['-c', 'echo "${BASH_VERSINFO[0]} ${BASH_VERSINFO[1]}"'], { encoding: 'utf8' }).trim().split(' ').map(Number)
        if (major > 4 || (major === 4 && minor >= 4)) expect(state()!.hooked, said).toBe(true)
      } finally {
        t.kill()
      }
    }
  }, 120_000)
})
