import { describe, it, expect } from 'vitest'
import { spawnSync } from 'child_process'
import { existsSync } from 'fs'
import { delimiter, join } from 'path'
import {
  detectShellKind,
  integrationArgs,
  integrationLaunch,
  integrationEnv,
  integrationDisabled,
  needsScriptFile,
  POWERSHELL_INTEGRATION_SCRIPT,
  INTEGRATION_MARKER,
  DISABLE_FLAG,
  BASH_FUNCTION_ENV,
  BASH_LUMOPOLIS_FUNCTION,
  CMD_LUMOPOLIS_MACROS,
  CMD_MACROS_ENV,
  INTEGRATION_FILES,
  BASH_RCFILE,
  BASH_LOGIN_ENV,
  FISH_DATA_DIR,
  FISH_VENDOR_FILE,
  FISH_VENDOR_SCRIPT,
  FISH_XDG_ENV,
  XDG_DATA_DIRS_DEFAULT,
  integrationFile,
  integrationFileSet,
  LUMOPOLIS_USAGE,
  ZSH_USER_ZDOTDIR_ENV,
  ZSH_ZSHENV,
  ZSH_ZPROFILE,
  ZSH_ZSHRC,
  ZSH_ZLOGIN,
  ZSH_LUMOPOLIS_FUNCTION,
  FISH_INTEGRATION_SCRIPT,
  lumopolisWay,
  BUFFER_CHORD,
  BUFFER_CHORD_KEYS,
} from '../../src/main/shellIntegration'
import { LUMOPOLIS_READY_SEQUENCE } from '../../src/shared/world/lumopolisCommand'

describe('detectShellKind', () => {
  it('identifies each shell from a full path', () => {
    expect(detectShellKind('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')).toBe('powershell')
    expect(detectShellKind('C:\\Program Files\\PowerShell\\7\\pwsh.exe')).toBe('pwsh')
    expect(detectShellKind('C:\\Windows\\System32\\cmd.exe')).toBe('cmd')
    expect(detectShellKind('C:\\Program Files\\Git\\bin\\bash.exe')).toBe('bash')
    expect(detectShellKind('/usr/bin/zsh')).toBe('zsh')
    expect(detectShellKind('/usr/local/bin/fish')).toBe('fish')
  })

  it('identifies a bare command name', () => {
    expect(detectShellKind('bash')).toBe('bash')
    expect(detectShellKind('pwsh')).toBe('pwsh')
  })

  it('a path ending in a separator has no shell name', () => {
    expect(detectShellKind('C:\\Program Files\\Git\\bin\\')).toBe('unknown')
    expect(detectShellKind('/')).toBe('unknown')
  })

  it('treats sh as bash for prompt-hook purposes', () => {
    // dash ignores PROMPT_COMMAND rather than erroring, so this is safe.
    expect(detectShellKind('/bin/sh')).toBe('bash')
  })

  it('is case-insensitive about the executable name', () => {
    expect(detectShellKind('C:\\WINDOWS\\SYSTEM32\\CMD.EXE')).toBe('cmd')
  })

  it('returns unknown for an unrecognised or empty executable', () => {
    expect(detectShellKind('/usr/bin/nu')).toBe('unknown')
    expect(detectShellKind('')).toBe('unknown')
  })
})

describe('integrationArgs', () => {
  it('dot-sources the wrapper for the PowerShell family, with no profile of its own (the wrapper runs them, HOLD-C R8 H8-5), and keeps the session open', () => {
    expect(integrationArgs('powershell', 'C:\\scripts\\si.ps1'))
      .toEqual(['-NoProfile', '-NoExit', '-Command', ". 'C:\\scripts\\si.ps1'"])
    expect(integrationArgs('pwsh', '/tmp/si.ps1'))
      .toEqual(['-NoProfile', '-NoExit', '-Command', ". '/tmp/si.ps1'"])
  })

  it("escapes a single quote in the script path by doubling it", () => {
    expect(integrationArgs('powershell', "C:\\Users\\o'brien\\si.ps1"))
      .toEqual(['-NoProfile', '-NoExit', '-Command', ". 'C:\\Users\\o''brien\\si.ps1'"])
  })

  it("loads cmd's lumopolis macro with doskey, the file named through the environment (no quotes in argv)", () => {
    expect(integrationArgs('cmd', 'C:\\Users\\a b\\termpolis-lumopolis.doskey')).toEqual(['/k', 'doskey', '/macrofile=%TERMPOLIS_LUMOPOLIS_MACROS%'])
    expect(integrationArgs('cmd', null)).toEqual([])
  })

  it('adds nothing for shells integrated through the environment', () => {
    for (const kind of ['zsh', 'unknown'] as const) {
      expect(integrationArgs(kind, '/tmp/si.ps1')).toEqual([])
    }
  })

  it('bash reads its rcfile in place of ~/.bashrc (HOLD-C R8 H8-5), a Windows path with forward slashes', () => {
    expect(integrationArgs('bash', '/home/a/.config/Termpolis/termpolis-bash.rc')).toEqual(['--rcfile', '/home/a/.config/Termpolis/termpolis-bash.rc'])
    expect(integrationArgs('bash', 'C:\\Users\\a b\\termpolis-bash.rc')).toEqual(['--rcfile', 'C:/Users/a b/termpolis-bash.rc'])
    expect(integrationArgs('bash', null)).toEqual([])
  })

  it('adds nothing when no script was written', () => {
    expect(integrationArgs('powershell', null)).toEqual([])
    expect(integrationArgs('fish', null)).toEqual([])
  })

  it('fish sources its file with --init-command, which runs after config.fish; quotes and backslashes escaped', () => {
    expect(integrationArgs('fish', '/home/a/.config/Termpolis/termpolis-integration.fish'))
      .toEqual(['--init-command', "builtin source '/home/a/.config/Termpolis/termpolis-integration.fish'"])
    expect(integrationArgs('fish', "/home/o'neil/x\\y/termpolis-integration.fish"))
      .toEqual(['--init-command', "builtin source '/home/o\\'neil/x\\\\y/termpolis-integration.fish'"])
    // A Windows data folder (fish under MSYS2/Cygwin) is handed over with forward slashes.
    expect(integrationArgs('fish', 'C:\\Users\\a\\AppData\\Roaming\\Termpolis\\termpolis-integration.fish'))
      .toEqual(['--init-command', "builtin source 'C:/Users/a/AppData/Roaming/Termpolis/termpolis-integration.fish'"])
  })
})

describe('integrationLaunch (HOLD-C R8: both terminalManager and the real-shell harness start shells with it)', () => {
  it('bash that would be a login shell loses --login, gets its rcfile, and is told to read the login files', () => {
    expect(integrationLaunch('bash', ['--login'], '/u/termpolis-bash.rc')).toEqual({ args: ['--rcfile', '/u/termpolis-bash.rc'], login: true })
    expect(integrationLaunch('bash', ['--login', '-i'], '/u/termpolis-bash.rc')).toEqual({ args: ['--rcfile', '/u/termpolis-bash.rc', '-i'], login: true })
  })

  it('bash that is no login shell keeps its arguments, gets its rcfile, and reads ~/.bashrc as before', () => {
    expect(integrationLaunch('bash', ['--noprofile', '-i'], '/u/termpolis-bash.rc')).toEqual({ args: ['--rcfile', '/u/termpolis-bash.rc', '--noprofile', '-i'], login: false })
  })

  // bash reads its long options only ahead of its first short one: `bash --noprofile -i --rcfile f` stops at once with
  // "--: invalid option", so the harness's bash never started (HOLD-C R8 green 46349155288, every real-PTY bash test on all three OSes).
  it('bash is given every long option ahead of its first short one, as bash requires', () => {
    for (const own of [['--noprofile', '-i'], ['--login', '-i'], ['-i'], ['--login'], []]) {
      const { args } = integrationLaunch('bash', own, '/u/termpolis-bash.rc')
      const firstShort = args.findIndex((a) => /^-[^-]/.test(a))
      const lastLong = args.reduce((n, a, i) => (a.startsWith('--') ? i : n), -1)
      expect(args).toContain('--rcfile')
      if (firstShort >= 0) expect(lastLong, args.join(' ')).toBeLessThan(firstShort)
    }
  })

  it('bash with no integration file keeps --login and gets nothing added', () => {
    expect(integrationLaunch('bash', ['--login'], null)).toEqual({ args: ['--login'], login: false })
  })

  it('every other shell keeps its own arguments, with its integration after them (bash alone takes its rcfile first), and is never a login rcfile', () => {
    expect(integrationLaunch('zsh', ['--login'], '/u/z/.zshrc')).toEqual({ args: ['--login', ...integrationArgs('zsh', '/u/z/.zshrc')], login: false })
    expect(integrationLaunch('powershell', [], 'C:\\s\\si.ps1')).toEqual({ args: integrationArgs('powershell', 'C:\\s\\si.ps1'), login: false })
    expect(integrationLaunch('cmd', [], null)).toEqual({ args: [], login: false })
    // With arguments of its own: PowerShell's -Command takes the rest of the line, so its own come first; fish's too.
    expect(integrationLaunch('pwsh', ['-NoLogo'], 'C:\s\si.ps1').args).toEqual(['-NoLogo', ...integrationArgs('pwsh', 'C:\s\si.ps1')])
    expect(integrationLaunch('fish', ['-l'], '/u/f.fish').args).toEqual(['-l', ...integrationArgs('fish', '/u/f.fish')])
  })
})

describe('integrationEnv', () => {
  it('gives bash a PROMPT_COMMAND that reports the directory over OSC 7', () => {
    const env = integrationEnv('bash')
    expect(env.PROMPT_COMMAND).toContain(']7;file://')
    expect(env.PROMPT_COMMAND).toContain('$PWD')
    // Through `builtin`, so an alias or function of the person's named printf cannot stop the report.
    // HOLD-C R4 (H4-3): the prompt mark's nonce taken from the environment at the first prompt, kept unexported. HOLD-C R5: the mark
    // ends PS1 (after the person's own command, which may set it), named by its variable, and is put there once. HOLD-C R6 (H6-3): bash
    // 4.4 and later print the accepted mark in PS0 as they take a line, and say so in the prompt mark (";H"); bash 3.2 has no PS0.
    const pc = env.PROMPT_COMMAND!
    const parts = [
      // HOLD-C R8 H8-5: the nonce is taken by the rcfile; at each prompt it is only out of the environment again and kept unexported.
      String.raw`builtin unset TERMPOLIS_PROMPT_NONCE; builtin export -n __termpolis_pn 2>/dev/null; `,
      String.raw`builtin printf '\033]7;file://%s%s\007' "${'$'}{HOSTNAME:-}" "$PWD"; `,
      // HOLD-C R8 HC-8: bash 4.4 and later only get the marks in their prompts. The prompt mark and (HOLD-C R7 H7-2) the continuation
      // mark, each naming the nonce's variable, never its value (H7-4).
      String.raw`__termpolis_ht=''; if (( BASH_VERSINFO[0] > 4 || (BASH_VERSINFO[0] == 4 && BASH_VERSINFO[1] >= 4) )); then __termpolis_ht=';H'; `,
      String.raw`__termpolis_ps='\[\e]7378;${'$'}{__termpolis_pn}${'$'}{__termpolis_ht}\a\]'; __termpolis_p2='\[\e]7378;${'$'}{__termpolis_pn};2\a\]'; `,
      String.raw`__termpolis_p0='\e]7378;${'$'}{__termpolis_pn};C\a'; `,
      String.raw`case "${'$'}{PS0-}" in *"$__termpolis_p0") ;; *) PS0="${'$'}{PS0-}$__termpolis_p0";; esac; `,
      String.raw`case "$PS1" in *"$__termpolis_ps") ;; *) PS1="$PS1$__termpolis_ps";; esac; `,
      String.raw`case "${'$'}{PS2-}" in *"$__termpolis_p2") ;; *) PS2="${'$'}{PS2-}$__termpolis_p2";; esac; `,
      // Under ConPTY only (msys, cygwin), the prompt's last line as drawn rides in the mark (R7 H7-1).
      String.raw`case "${'$'}{OSTYPE-}" in msys*|cygwin*) __termpolis_t="${'$'}{PS1%"$__termpolis_ps"}"; `,
      String.raw`eval '__termpolis_t="${'$'}{__termpolis_t@P}"'; `,
      String.raw`if [[ $__termpolis_t != *[[:cntrl:]]* ]] && (( ${'$'}{#__termpolis_t} <= 1000 )); then __termpolis_ht=";H;$__termpolis_t"; fi;; esac; `,
      // Older bash: a plain prompt mark from PROMPT_COMMAND, printed before the prompt is drawn, and nothing in PS1, PS2 or PS0.
      String.raw`else builtin printf '\033]7378;%s\007' "${'$'}{__termpolis_pn-}"; fi`,
    ]
    let at = -1
    for (const part of parts) {
      const i = pc.indexOf(part, at + 1)
      expect(i, part).toBeGreaterThan(at)
      at = i
    }
    expect(pc.endsWith(parts[parts.length - 1])).toBe(true)
  })

  it('ignores a blank custom PROMPT and falls back to the default', () => {
    expect(integrationEnv('cmd', { PROMPT: '   ' }).PROMPT).toBe('$e]133;A$e\\$e]9;9;$p$e\\$p$g$e]133;B$e\\')
  })

  it('HOLD-C R7 H7-3: cmd\'s prompt carries no prompt mark and no nonce, with one or without: PROMPT is every child\'s to read', () => {
    const n = 'ab'.repeat(16)
    expect(integrationEnv('cmd', {}, null, n).PROMPT).toBe('$e]133;A$e\\$e]9;9;$p$e\\$p$g$e]133;B$e\\')
    expect(integrationEnv('cmd', { PROMPT: '$t$g' }, null, n).PROMPT).toBe('$e]133;A$e\\$e]9;9;$p$e\\$t$g$e]133;B$e\\')
    for (const env of [integrationEnv('cmd', {}, null, n), integrationEnv('cmd', { PROMPT: ' $P$G ' }, null, n)]) {
      expect(JSON.stringify(env)).not.toContain(n)
      expect(env.PROMPT).not.toContain('7378')
    }
  })

  it('adds nothing for unknown shells, nor for zsh or fish without their files', () => {
    for (const kind of ['zsh', 'fish', 'unknown'] as const) {
      expect(integrationEnv(kind)).toEqual({})
    }
  })

  it("fish (HOLD-C R8 H8-5): XDG_DATA_DIRS leads to its vendor_conf.d file, the person's own value kept after it and beside it", () => {
    // None of the person's: the XDG default after Termpolis's folder, so fish still reads what is installed; nothing to put back.
    expect(integrationEnv('fish', {}, '/data/termpolis-integration.fish')).toEqual({ [INTEGRATION_MARKER]: '1', XDG_DATA_DIRS: `/data/${FISH_DATA_DIR}:${XDG_DATA_DIRS_DEFAULT}` })
    expect(integrationEnv('fish', { XDG_DATA_DIRS: '/opt/share:/usr/share' }, '/data/termpolis-integration.fish'))
      .toEqual({ [INTEGRATION_MARKER]: '1', XDG_DATA_DIRS: `/data/${FISH_DATA_DIR}:/opt/share:/usr/share`, [FISH_XDG_ENV]: '/opt/share:/usr/share' })
    // An empty one is still the person's, put back as it was.
    expect(integrationEnv('fish', { XDG_DATA_DIRS: '' }, '/data/termpolis-integration.fish'))
      .toEqual({ [INTEGRATION_MARKER]: '1', XDG_DATA_DIRS: `/data/${FISH_DATA_DIR}:${XDG_DATA_DIRS_DEFAULT}`, [FISH_XDG_ENV]: '' })
    // A Windows data folder (MSYS2's or Cygwin's fish, given no nonce): nothing.
    expect(integrationEnv('fish', {}, 'C:\\Users\\a\\termpolis-integration.fish')).toEqual({})
    expect(integrationEnv('fish', {}, 'C:/Users/a/termpolis-integration.fish')).toEqual({})
  })

  it("zsh: ZDOTDIR points at Termpolis's folder, and a ZDOTDIR of the person's own travels beside it", () => {
    // The folder travels once, in ZDOTDIR, for zsh to find the files. .zshenv never reads it back from there, because
    // zsh 5.9 rewrites ZDOTDIR's stored value in place as it opens $ZDOTDIR/.zshenv (getsparam_u in sourcehome): a
    // letter with a byte in zsh's meta range (ß, č, П) then reads back with that byte gone. It asks zsh for its own
    // file's folder instead (%x). No copy of the folder travels in the environment (#73 N4): when a system zshenv
    // points ZDOTDIR elsewhere, none of Termpolis's files run, and such a copy would stay set in that terminal.
    expect(integrationEnv('zsh', {}, '/home/a/.config/Termpolis/termpolis-zsh/.zshenv')).toEqual({
      ZDOTDIR: '/home/a/.config/Termpolis/termpolis-zsh',
      [INTEGRATION_MARKER]: '1',
    })
    expect(integrationEnv('zsh', { ZDOTDIR: '/home/a/.config/zsh' }, '/d/termpolis-zsh/.zshenv')).toEqual({
      ZDOTDIR: '/d/termpolis-zsh',
      [ZSH_USER_ZDOTDIR_ENV]: '/home/a/.config/zsh',
      [INTEGRATION_MARKER]: '1',
    })
    expect(ZSH_USER_ZDOTDIR_ENV).toBe('TERMPOLIS_USER_ZDOTDIR')
    // Inherited from a parent that was itself one of ours: not the person's, so not passed on as theirs.
    expect(integrationEnv('zsh', { ZDOTDIR: '/d/termpolis-zsh' }, '/d/termpolis-zsh/.zshenv')[ZSH_USER_ZDOTDIR_ENV]).toBeUndefined()
    // An empty ZDOTDIR means $HOME to zsh, the same as none.
    expect(integrationEnv('zsh', { ZDOTDIR: '' }, '/d/termpolis-zsh/.zshenv')[ZSH_USER_ZDOTDIR_ENV]).toBeUndefined()
    expect(integrationEnv('zsh', {}, 'C:\\Users\\a\\Termpolis\\termpolis-zsh\\.zshenv').ZDOTDIR).toBe('C:/Users/a/Termpolis/termpolis-zsh')
  })

  it('does not mutate the environment it was handed', () => {
    const existing = { PROMPT_COMMAND: 'history -a' }
    integrationEnv('bash', existing)
    expect(existing).toEqual({ PROMPT_COMMAND: 'history -a' })
  })

  it('defaults to an empty environment when none is supplied', () => {
    expect(integrationEnv('bash').PROMPT_COMMAND).toBeTruthy()
  })
})

/** A bash to run PROMPT_COMMAND in: Git's on Windows (System32's bash.exe is WSL's), else the first on PATH. No process is started to find it. */
function anyBash(): string | null {
  if (process.platform === 'win32') {
    for (const p of ['C:\\Program Files\\Git\\bin\\bash.exe', 'C:\\Program Files\\Git\\usr\\bin\\bash.exe']) if (existsSync(p)) return p
    return null
  }
  for (const dir of (process.env.PATH ?? '').split(delimiter)) if (dir && existsSync(join(dir, 'bash'))) return join(dir, 'bash')
  return null
}

// HOLD-C R8 HC-8 (signoff-decisions.md): bash before 4.4 (macOS's own /bin/bash is 3.2) gets no marks in PS1, PS2 or PS0, since its
// readline miscounts a wrapped prompt's invisible characters and draws the cursor too far right (world-view test 5 on macOS). It prints a
// plain prompt mark from PROMPT_COMMAND instead, which says no ";H", so the switch gate refuses there ('no-hook'). BASH_VERSINFO is
// read-only, so PROMPT_COMMAND is run (twice: two prompts) with its name swapped for a variable the test sets: only the version differs.
describe('bash\'s prompt marks by version (HOLD-C R8 HC-8)', () => {
  const bash = anyBash()
  const NONCE = '0123456789abcdef0123456789abcdef'
  const ESC_MARK = '\x1b]7378;'
  it('a bash is here to run it (CI fails rather than skips)', () => {
    if (process.env.CI) expect(bash, 'bash on this runner').toBeTruthy()
  })
  const run = (major: number, minor: number): { out: string; ps1: string; ps2: string; ps0: string; ht: string } => {
    const pc = integrationEnv('bash').PROMPT_COMMAND!.split('BASH_VERSINFO').join('__tp_vi')
    const script = `__tp_vi=(${major} ${minor} 0); __termpolis_pn=${NONCE}; PS1='$ '; PS2='> '; unset PS0; OSTYPE=linux-gnu\n${pc}\n${pc}\n` +
      `builtin printf '\\n<PS1=%s|END\\n<PS2=%s|END\\n<PS0=%s|END\\n<HT=%s|END\\n' "$PS1" "$PS2" "\${PS0-unset}" "$__termpolis_ht"\n`
    const r = spawnSync(bash!, ['--norc', '--noprofile', '-s'], { input: script, encoding: 'utf8', env: { ...process.env, BASH_ENV: '', ENV: '' } })
    const out = r.stdout ?? ''
    const field = (k: string): string => out.match(new RegExp(`<${k}=([\\s\\S]*?)\\|END`))?.[1] ?? `(no ${k}: ${JSON.stringify(out)} ${r.stderr})`
    return { out: out.slice(0, out.indexOf('\n<PS1=')), ps1: field('PS1'), ps2: field('PS2'), ps0: field('PS0'), ht: field('HT') }
  }
  for (const [major, minor] of [[3, 2], [4, 3]] as const) {
    it.skipIf(!bash)(`bash ${major}.${minor}: nothing in PS1, PS2 or PS0, and a plain prompt mark printed before each prompt`, () => {
      const r = run(major, minor)
      expect(r.ps1).toBe('$ ')
      expect(r.ps2).toBe('> ')
      expect(r.ps0).toBe('unset')
      expect(r.ht).toBe('')
      expect(r.out.split(ESC_MARK).length - 1, JSON.stringify(r.out)).toBe(2)
      expect(r.out.endsWith(`${ESC_MARK}${NONCE}\x07`), JSON.stringify(r.out)).toBe(true)
    })
  }
  for (const [major, minor] of [[4, 4], [5, 0], [5, 2]] as const) {
    it.skipIf(!bash)(`bash ${major}.${minor}: the prompt mark ends PS1, the continuation mark PS2, the accepted mark PS0, each once over two prompts; none printed`, () => {
      const r = run(major, minor)
      expect(r.ps1).toBe(String.raw`$ \[\e]7378;${'$'}{__termpolis_pn}${'$'}{__termpolis_ht}\a\]`)
      expect(r.ps2).toBe(String.raw`> \[\e]7378;${'$'}{__termpolis_pn};2\a\]`)
      expect(r.ps0).toBe(String.raw`\e]7378;${'$'}{__termpolis_pn};C\a`)
      expect(r.ht).toBe(';H')
      expect(r.out.includes(ESC_MARK), JSON.stringify(r.out)).toBe(false)
    })
  }
})

describe('integrationDisabled', () => {
  it('is off by default', () => {
    expect(integrationDisabled({})).toBe(false)
  })

  it('treats explicit falsey values as not disabled', () => {
    expect(integrationDisabled({ [DISABLE_FLAG]: '0' })).toBe(false)
    expect(integrationDisabled({ [DISABLE_FLAG]: 'false' })).toBe(false)
    expect(integrationDisabled({ [DISABLE_FLAG]: 'FALSE' })).toBe(false)
    expect(integrationDisabled({ [DISABLE_FLAG]: '' })).toBe(false)
  })

  it('treats any other value as disabled', () => {
    expect(integrationDisabled({ [DISABLE_FLAG]: '1' })).toBe(true)
    expect(integrationDisabled({ [DISABLE_FLAG]: 'yes' })).toBe(true)
  })

  it('reads process.env when no environment is supplied', () => {
    expect(typeof integrationDisabled()).toBe('boolean')
  })
})

describe('needsScriptFile', () => {
  it('is true for every known shell (bash reads its rcfile since HOLD-C R8 H8-5), false for unknown ones', () => {
    for (const kind of ['powershell', 'pwsh', 'cmd', 'zsh', 'fish', 'bash'] as const) {
      expect(needsScriptFile(kind)).toBe(true)
    }
    for (const kind of ['unknown'] as const) {
      expect(needsScriptFile(kind)).toBe(false)
    }
  })

  it('names each file: the PowerShell script and the doskey macros', () => {
    expect(integrationFile('powershell')).toBe(INTEGRATION_FILES.powershell)
    expect(integrationFile('pwsh')).toEqual({ name: 'termpolis-shell-integration.ps1', content: POWERSHELL_INTEGRATION_SCRIPT })
    expect(integrationFile('cmd')).toEqual({ name: 'termpolis-lumopolis.doskey', content: CMD_LUMOPOLIS_MACROS })
    expect(integrationFile('zsh')).toBe(INTEGRATION_FILES.zsh)
    expect(integrationFile('fish')).toEqual({
      name: 'termpolis-integration.fish',
      content: FISH_INTEGRATION_SCRIPT,
      siblings: [{ name: FISH_VENDOR_FILE, content: FISH_VENDOR_SCRIPT }],
    })
    expect(FISH_VENDOR_FILE).toBe('termpolis-fish/fish/vendor_conf.d/termpolis-prompt-nonce.fish')
    expect(integrationFile('bash')).toEqual({ name: 'termpolis-bash.rc', content: BASH_RCFILE })
  })

  it("zsh's four start-up files live together in Termpolis's own folder, .zshenv first", () => {
    const z = INTEGRATION_FILES.zsh
    expect(z.name).toBe('termpolis-zsh/.zshenv')
    expect(z.content).toBe(ZSH_ZSHENV)
    expect(z.siblings).toEqual([
      { name: '.zprofile', content: ZSH_ZPROFILE },
      { name: '.zshrc', content: ZSH_ZSHRC },
      { name: '.zlogin', content: ZSH_ZLOGIN },
    ])
  })

  it('integrationFileSet: the file at its path, each sibling beside it, on either separator', () => {
    expect(integrationFileSet(INTEGRATION_FILES.cmd, 'C:\\d\\termpolis-lumopolis.doskey')).toEqual([
      { path: 'C:\\d\\termpolis-lumopolis.doskey', content: CMD_LUMOPOLIS_MACROS },
    ])
    expect(integrationFileSet(INTEGRATION_FILES.zsh, '/u/termpolis-zsh/.zshenv').map((f) => f.path)).toEqual([
      '/u/termpolis-zsh/.zshenv', '/u/termpolis-zsh/.zprofile', '/u/termpolis-zsh/.zshrc', '/u/termpolis-zsh/.zlogin',
    ])
    expect(integrationFileSet(INTEGRATION_FILES.zsh, 'C:\\u\\termpolis-zsh\\.zshenv')[3]).toEqual({ path: 'C:\\u\\termpolis-zsh\\.zlogin', content: ZSH_ZLOGIN })
  })
})

describe('POWERSHELL_INTEGRATION_SCRIPT', () => {
  it('reads the prompt mark\'s nonce once into script scope and takes it out of the environment, so nothing it starts inherits it (H7-4)', () => {
    expect(POWERSHELL_INTEGRATION_SCRIPT).toContain('$script:__termpolis_pn = $env:TERMPOLIS_PROMPT_NONCE\n  Remove-Item Env:TERMPOLIS_PROMPT_NONCE -ErrorAction SilentlyContinue\n')
    expect(POWERSHELL_INTEGRATION_SCRIPT).not.toContain('$global:__termpolis_pn')
  })

  it('guards against wrapping the prompt twice', () => {
    // A nested PowerShell inside an integrated one would otherwise emit the
    // sequence once per nesting level, every prompt.
    expect(POWERSHELL_INTEGRATION_SCRIPT).toContain('$global:__termpolis_wrapped')
  })

  it('emits OSC 9;9 with the real filesystem path', () => {
    // ProviderPath, not $PWD: inside a PSDrive $PWD is not openable.
    expect(POWERSHELL_INTEGRATION_SCRIPT).toContain(']9;9;')
    expect(POWERSHELL_INTEGRATION_SCRIPT).toContain('(Get-Location).ProviderPath')
  })

  it("calls through to the user's own prompt and survives it throwing", () => {
    expect(POWERSHELL_INTEGRATION_SCRIPT).toContain('__termpolis_inner_prompt')
    expect(POWERSHELL_INTEGRATION_SCRIPT).toMatch(/catch/)
  })
})

// HOLD-C R8, the key-handler slice: the handler that answers the buffer chord, and the rules the lead set for it, each pinned on its own.
// Their behaviour runs for real in the chord rows of tests/electron/accountsChooserE2eMock.test.ts (Windows PowerShell 5.1 and pwsh 7).
describe('POWERSHELL_INTEGRATION_SCRIPT: the buffer chord handler (HOLD-C R8 key-handler slice)', () => {
  const S = POWERSHELL_INTEGRATION_SCRIPT
  const at = (text: string): number => {
    const i = S.indexOf(text)
    expect(i, text).toBeGreaterThanOrEqual(0)
    return i
  }
  const BIND = `Set-PSReadLineKeyHandler -Chord '${BUFFER_CHORD}' -BriefDescription TermpolisBuffer`

  it('the chord is xterm\'s Ctrl+Alt+Shift+F12, its parts compared sorted and in lower case', () => {
    expect(BUFFER_CHORD).toBe('Ctrl+Alt+Shift+F12')
    expect(BUFFER_CHORD_KEYS).toBe('\x1b[24;8~')
    expect(S).toContain("-join '+') -eq 'alt+ctrl+f12+shift') { return \"$($k.Function)\" }")
    expect(S).toContain('foreach ($k in @(Get-PSReadLineKeyHandler -Bound -ErrorAction Ignore))')
  })

  it('registered once, here only: in full language, with PSReadLine\'s line reader and both its commands, and nothing bound to the chord', () => {
    expect(S.split('Set-PSReadLineKeyHandler -Chord').length - 1).toBe(1)
    const gate = at("if ($ExecutionContext.SessionState.LanguageMode -eq 'FullLanguage' -and (Test-Path Function:\\PSConsoleHostReadLine) -and\n" +
      '        (Get-Command Set-PSReadLineKeyHandler -ErrorAction Ignore) -and (Get-Command Get-PSReadLineKeyHandler -ErrorAction Ignore)) {')
    const free = at('if ($null -eq (__termpolis_chord_owner)) {')
    const bind = at(BIND)
    expect(gate).toBeLessThan(free)
    expect(free).toBeLessThan(bind)
    // After PSReadLine's line reader is wrapped (the accepted marks), so ";HB" is only ever said with ";H".
    expect(at('function global:PSConsoleHostReadLine')).toBeLessThan(gate)
    for (const other of [BASH_RCFILE, ZSH_ZSHRC, ZSH_ZSHENV, ZSH_ZPROFILE, ZSH_ZLOGIN, FISH_INTEGRATION_SCRIPT, FISH_VENDOR_SCRIPT, CMD_LUMOPOLIS_MACROS]) {
      expect(other).not.toMatch(/F12|PSReadLineKeyHandler|__termpolis_bk|;HB/)
    }
  })

  it('never takes the person\'s binding: nothing removed, and the chord bound only while no handler has it', () => {
    expect(S).not.toMatch(/Remove-PSReadLineKeyHandler/)
    expect(S.slice(at('if ($null -eq (__termpolis_chord_owner)) {'), at(BIND))).toBe('if ($null -eq (__termpolis_chord_owner)) {\n        ')
  })

  it('reports only: the handler reads the line and writes the buffer mark under the prompt marks\' nonce, and changes nothing', () => {
    const block = S.slice(at(BIND), at("$global:__termpolis_bk = (__termpolis_chord_owner) -eq 'TermpolisBuffer'"))
    expect(block).toContain('[Microsoft.PowerShell.PSConsoleReadLine]::GetBufferState([ref]$l, [ref]$c)')
    expect(block).toContain('[Console]::Write("$([char]27)]7378;$script:__termpolis_pn;B;$c;$($l.Length)$([char]7)")')
    expect(block.match(/PSConsoleReadLine\]::\w+/g)).toEqual(['PSConsoleReadLine]::GetBufferState'])
    expect(block).not.toMatch(/Insert|Replace|Delete|Revert|Accept|SetCursor|Undo|Kill|Clear/)
  })

  it('the prompt mark says ";HB" only while the chord is still the handler\'s, its $Error trimmed back; anything wrong refuses (no ";HB")', () => {
    expect(S).toContain("try { if ((__termpolis_chord_owner) -eq 'TermpolisBuffer') { $h = ';HB' } } catch { }")
    expect(S.split("$h = ';HB'").length - 1).toBe(1)
    expect(at('if ($global:__termpolis_bk) {')).toBeLessThan(at("$h = ';HB'"))
    expect(S).toContain('while ($global:Error.Count -gt $en) { $global:Error.RemoveAt(0) }')
    expect(S).toContain('$h = "$h;$t"')
    // The registration's own: off until proven, off on any throw, $Error back to its count, its variable gone.
    expect(at('$global:__termpolis_bk = $false\n  $__termpolis_en = $global:Error.Count')).toBeLessThan(at(BIND))
    expect(S).toContain('} catch { $global:__termpolis_bk = $false }\n  while ($global:Error.Count -gt $__termpolis_en) { $global:Error.RemoveAt(0) }\n' +
      '  Remove-Variable __termpolis_en -ErrorAction SilentlyContinue\n')
    // No program runs in it: $LASTEXITCODE is never set by it.
    expect(S.slice(at('$global:__termpolis_bk = $false'), at('Remove-Variable __termpolis_en'))).not.toMatch(/LASTEXITCODE|&\s*\$|Start-Process|\.exe/)
  })
})


// Every version of `lumopolis` prints the exact sequence of src/shared/world/lumopolisCommand.ts, from the nonce in
// TERMPOLIS_LUMOPOLIS_NONCE, and checks the folder with the shell's own built-ins first. Each was also run for real
// (Git Bash, Windows PowerShell 5.1 and cmd through node-pty; zsh and fish in shellIntegrationSpawn.test.ts).
describe('the lumopolis command in each shell', () => {
  const USAGE = 'usage: lumopolis [folder] - maps a folder in Lumopolis, this one by default'
  const NO_SUCH = 'if [[ "$p" == *$\'\\a\'* || ! -d "$p" ]]; then builtin printf \'lumopolis: no such folder: %s\\n\' "${1:-.}" >&2; builtin return 1; fi'
  const PRINT = String.raw`builtin printf '\033]7377;lumopolis;%s;%s\007' "$TERMPOLIS_LUMOPOLIS_NONCE" "$p"`

  it('one usage line for every shell', () => {
    expect(LUMOPOLIS_USAGE).toBe(USAGE)
  })

  it('bash: a function body with only built-ins: -h, the folder made absolute, refused unless a folder, then the sequence', () => {
    const f = BASH_LUMOPOLIS_FUNCTION
    expect(f.startsWith('() { builtin local p="${1:-.}"; ')).toBe(true)
    expect(f).toContain(`if builtin [ "$p" = -h ] || builtin [ "$p" = --help ]; then builtin printf '%s\\n' '${USAGE}'; builtin return 0; fi`)
    // Only a drive with a separator after it is absolute (C:\x, C:/x); C:foo is relative to the drive, so relative here.
    expect(f).toContain(String.raw`case "$p" in /*|[A-Za-z]:[\\/]*) ;; *) p="$PWD/$p" ;; esac`)
    // A BEL in a folder name would end the sequence early, so such a name is refused like a missing one.
    expect(f).toContain(NO_SUCH)
    expect(f).toContain(PRINT)
    expect(f.endsWith('; }')).toBe(true)
    expect(f.indexOf('-h ]')).toBeLessThan(f.indexOf('case'))
    expect(f.indexOf('no such folder')).toBeLessThan(f.indexOf('7377'))
    // zsh parses this after the person's .zshrc, so an alias or function of theirs named printf, local, [ or return
    // must not reach inside it: every one is called through `builtin`.
    expect(f.match(/(?:^|[;{]|then|\|\|) *(?:(?:printf|local|return)\b|\[ )/g)).toBeNull()
    expect(f.match(/builtin (?:printf|local|\[|return)/g)).toHaveLength(8)
  })

  it('zsh: the same body as bash, defined by name', () => {
    expect(ZSH_LUMOPOLIS_FUNCTION).toBe(`function lumopolis ${BASH_LUMOPOLIS_FUNCTION.slice(3)}`)
  })

  it("PowerShell: defined inside the once-only block, never over a lumopolis of the person's own, with -h", () => {
    const s = POWERSHELL_INTEGRATION_SCRIPT
    expect(s).toContain(String.raw`if (-not (Test-Path Function:\lumopolis)) {`)
    expect(s).toContain('function global:lumopolis {')
    expect(s).toContain("param([string]$Path = '.', [Alias('h')][switch]$Help)")
    expect(s).toContain(`if ($Help -or $Path -eq '--help') { Write-Host '${USAGE}'; return }`)
    expect(s).toContain('GetUnresolvedProviderPathFromPSPath($Path)')
    expect(s).toContain('[System.IO.Directory]::Exists($full)')
    expect(s).toContain('Write-Host "lumopolis: no such folder: $Path"')
    expect(s).toContain('[Console]::Write("$([char]27)]7377;lumopolis;$env:TERMPOLIS_LUMOPOLIS_NONCE;$full$([char]7)")')
    expect(s.indexOf('$Help -or')).toBeLessThan(s.indexOf('GetUnresolvedProviderPathFromPSPath'))
    expect(s.indexOf('function global:lumopolis')).toBeLessThan(s.lastIndexOf('}'))
  })

  it('cmd: one doskey macro; the whole argument is one folder, wildcards refused, nothing left set', () => {
    // Two commands: the first keeps the raw arguments (quotes and all) in a variable; the second clears it and, in
    // the same line, reads it with the quotes stripped. for /f takes the text as one string (no globbing), and its
    // variables expand after cmd has parsed the line, so a folder named "x (86)" or "a & b" cannot break the parse.
    // The inner for /f splits on * and ?: when the first piece is not the whole, there was a wildcard.
    const O = '<nul set /p "=\x1b]7377;lumopolis;%TERMPOLIS_LUMOPOLIS_NONCE%;'
    const N = 'lumopolis: no such folder: %~I'
    expect(CMD_LUMOPOLIS_MACROS).toBe(
      'lumopolis=@set __termpolis_lumo= $*$T@set __termpolis_lumo=& ' +
      'for /f "tokens=*" %I in ("%__termpolis_lumo:"=%") do @for /f "delims=*?" %J in ("x%~I") do ' +
      `@if "%~I"=="" (${O}%CD%\x07") ` +
      `else if "%~I"=="-h" (echo ${USAGE}) ` +
      `else if "%~I"=="--help" (echo ${USAGE}) ` +
      `else if not "%J"=="x%~I" (echo ${N}) ` +
      String.raw`else if exist "%~fI\" ` + `(${O}%~fI\x07") ` +
      `else echo ${N}\r\n`,
    )
    expect(CMD_LUMOPOLIS_MACROS.split('\r\n')).toHaveLength(2) // one macro
  })

  it('no version starts a program or reaches the network', () => {
    for (const text of [BASH_LUMOPOLIS_FUNCTION, CMD_LUMOPOLIS_MACROS, POWERSHELL_INTEGRATION_SCRIPT, ZSH_ZSHENV, ZSH_ZPROFILE, ZSH_ZSHRC, ZSH_ZLOGIN, FISH_INTEGRATION_SCRIPT]) {
      expect(text).not.toMatch(/Start-Process|Invoke-WebRequest|Invoke-Expression|curl|wget|\bstart\b|\.exe|\bexec\b|pgrep|\beval\b/i)
    }
    for (const text of [BASH_LUMOPOLIS_FUNCTION, ZSH_ZSHENV, ZSH_ZPROFILE, ZSH_ZSHRC, ZSH_ZLOGIN, FISH_INTEGRATION_SCRIPT]) {
      expect(text).not.toMatch(/\bps\b/)
    }
  })
})

// zsh reads $ZDOTDIR/.zshenv, .zprofile (login), .zshrc (interactive), .zlogin (login), in that order. Termpolis
// points ZDOTDIR at its own folder; each of its files puts the person's ZDOTDIR back, runs the person's file of the
// same name, then (if zsh will read another) points ZDOTDIR at Termpolis's again. The person's .zshrc runs with their
// own ZDOTDIR in place, and after start-up ZDOTDIR is theirs again, so a later `exec zsh` behaves as before.
describe('zsh start-up files', () => {
  const RESTORE = 'if [[ -n "${__termpolis_user_zdotdir-}" ]]; then ZDOTDIR="$__termpolis_user_zdotdir"; else builtin unset ZDOTDIR; fi'
  const source = (f: string): string => `if [[ -r "\${ZDOTDIR:-$HOME}/${f}" ]]; then builtin source "\${ZDOTDIR:-$HOME}/${f}"; fi`
  const HANDBACK = '__termpolis_user_zdotdir="${ZDOTDIR-}"; ZDOTDIR="$__termpolis_zdotdir"'
  const DONE = 'builtin unset __termpolis_zdotdir __termpolis_user_zdotdir'
  const inOrder = (text: string, parts: string[]): void => {
    let at = -1
    for (const part of parts) {
      const i = text.indexOf(part, at + 1)
      expect(i, `${JSON.stringify(part)} after position ${at}`).toBeGreaterThan(at)
      at = i
    }
  }

  it(".zshenv: remembers Termpolis's folder, takes the person's ZDOTDIR from the environment, runs their .zshenv", () => {
    expect(ZSH_ZSHENV).not.toContain('TERMPOLIS_ZSH_DIR')
    inOrder(ZSH_ZSHENV, [
      // The folder of this very file, never $ZDOTDIR (see the integrationEnv test): zsh has already rewritten that.
      // %x under a locale that is not UTF-8 prints ß as \M-C\M-^_ unless print_eight_bit is on: on for that line only.
      'if [[ -o printeightbit ]]; then __termpolis_zdotdir="${${(%):-%x}:h}"; ' +
        'else builtin setopt printeightbit; __termpolis_zdotdir="${${(%):-%x}:h}"; builtin unsetopt printeightbit; fi',
      '__termpolis_user_zdotdir="${TERMPOLIS_USER_ZDOTDIR-}"',
      'builtin unset TERMPOLIS_USER_ZDOTDIR',
      RESTORE,
      source('.zshenv'),
      // Only a shell that will read more start-up files (and has not switched them off) is handed back.
      `if [[ -o rcs ]] && [[ -o interactive || -o login ]]; then ${HANDBACK}; else ${DONE}; fi`,
    ])
  })

  it(".zprofile: the person's .zprofile with their ZDOTDIR, then handed back", () => {
    inOrder(ZSH_ZPROFILE, [RESTORE, source('.zprofile'), HANDBACK])
  })

  it(".zshrc: the person's .zshrc first, then the prompt hook and lumopolis added beside theirs", () => {
    inOrder(ZSH_ZSHRC, [
      RESTORE,
      // macOS's /etc/zshrc runs first and points HISTFILE into whatever ZDOTDIR is then (Termpolis's): put it back.
      'if [[ "${HISTFILE-}" == "$__termpolis_zdotdir/.zsh_history" ]]; then HISTFILE="${ZDOTDIR:-$HOME}/.zsh_history"; fi',
      source('.zshrc'),
      `if [[ -o login ]]; then ${HANDBACK}; else ${DONE}; fi`,
      // The report, then Termpolis's ready mark (#29): this file ran to its end, so lumopolis is defined here.
      // The prompt mark (HOLD-C R5) put back at the end of PS1 at every prompt, once; it says ";H": zsh has preexec (HOLD-C R6 H6-3).
      // The continuation mark (HOLD-C R7 H7-2) ends PS2 the same way. Both name the nonce's variable, read under prompt_subst as the
      // prompt is drawn (H7-4, Opus R6 L5): the nonce itself is never in PS1 or PS2.
      String.raw`function __termpolis_report_cwd { builtin printf '\033]7;file://%s%s\007\033]7377;ready\007' "${'$'}{HOST-}" "$PWD"; builtin setopt prompt_subst; ` +
        String.raw`builtin local __termpolis_m=$'%{\e]7378;''${'$'}{__termpolis_pn-}'$';H\a%}'; PS1="${'$'}{PS1%"$__termpolis_m"}$__termpolis_m"; ` +
        String.raw`builtin local __termpolis_m2=$'%{\e]7378;''${'$'}{__termpolis_pn-}'$';2\a%}'; PS2="${'$'}{PS2%"$__termpolis_m2"}$__termpolis_m2"; }`,
      // The accepted mark, printed as zsh takes a line to run it.
      String.raw`function __termpolis_accepted { builtin printf '\033]7378;%s;C\007' "${'$'}{__termpolis_pn-}"; }`,
      'builtin autoload -Uz add-zsh-hook',
      'if ! add-zsh-hook precmd __termpolis_report_cwd 2>/dev/null; then precmd_functions+=(__termpolis_report_cwd); fi',
      'if ! add-zsh-hook preexec __termpolis_accepted 2>/dev/null; then preexec_functions+=(__termpolis_accepted); fi',
      // The buffer mark (HOLD-C R8 option (b)), printed before each redraw of the line, from a widget added beside the person's.
      String.raw`function __termpolis_buffer { builtin printf '\033]7378;%s;B;%d;%d\007' "${'$'}{__termpolis_pn-}" "$CURSOR" "${'$'}{#BUFFER}"; }`,
      // HOLD-C R8 P1 (the lead's ruling): before each new prompt, the same mark saying the line is empty, `;B;0;0`, from precmd; added
      // only where the buffer mark's widget was, so a zsh with no buffer mark prints neither.
      String.raw`function __termpolis_line_empty { builtin printf '\033]7378;%s;B;0;0\007' "${'$'}{__termpolis_pn-}"; }`,
      'if [[ -n ${__termpolis_pn-} ]] && builtin autoload -Uz add-zle-hook-widget 2>/dev/null; then builtin zle -N zle-termpolis-buffer __termpolis_buffer 2>/dev/null && add-zle-hook-widget line-pre-redraw zle-termpolis-buffer 2>/dev/null && { add-zsh-hook precmd __termpolis_line_empty 2>/dev/null || precmd_functions+=(__termpolis_line_empty); }; fi',
      `if ! builtin typeset -f lumopolis >/dev/null 2>&1; then ${ZSH_LUMOPOLIS_FUNCTION}; fi`,
    ])
    // The buffer mark's hook costs nothing noticeable (the lead's condition 2): one builtin printf, no fork, no command substitution, no
    // other command; it is added with add-zle-hook-widget, never by defining zle-line-pre-redraw, so the person's own still runs; and only
    // where this terminal has a nonce.
    const buffer = ZSH_ZSHRC.split('\n').filter((l) => l.includes('__termpolis_buffer'))
    expect(buffer).toHaveLength(2)
    const body = buffer[0].slice(buffer[0].indexOf('{') + 1, buffer[0].lastIndexOf('}'))
    expect(body).not.toMatch(/\$\(|`|\$\[|<\(|>\(|\|/)
    // One command: its quoted format (whose own semicolons are the mark's) and quoted arguments set aside, no `;` is left in it.
    expect(body.replace(/'[^']*'|"[^"]*"/g, '').split(';').filter((c) => c.trim() !== '')).toHaveLength(1)
    expect(body.trim().startsWith('builtin printf ')).toBe(true)
    expect(buffer[1]).toMatch(/^if \[\[ -n \$\{__termpolis_pn-\} \]\] && builtin autoload -Uz add-zle-hook-widget 2>\/dev\/null; then /)
    // precmd's empty-line mark: the same one builtin printf, `;B;0;0` under the nonce's variable, and the only line that defines it.
    const empty = ZSH_ZSHRC.split('\n').filter((l) => l.startsWith('function __termpolis_line_empty '))
    expect(empty).toHaveLength(1)
    const emptyBody = empty[0].slice(empty[0].indexOf('{') + 1, empty[0].lastIndexOf('}'))
    expect(emptyBody).not.toMatch(/\$\(|`|\$\[|<\(|>\(|\|/)
    expect(emptyBody.replace(/'[^']*'|"[^"]*"/g, '').split(';').filter((c) => c.trim() !== '')).toHaveLength(1)
    // zsh ends a one-line function's last command with `;` before its `}`.
    expect(emptyBody.trim()).toBe(String.raw`builtin printf '\033]7378;%s;B;0;0\007' "${'$'}{__termpolis_pn-}";`)
    // Registered once, with the widget, never on its own line (where add-zle-hook-widget is missing it is not added).
    expect(ZSH_ZSHRC.split('\n').filter((l) => l.includes('precmd __termpolis_line_empty'))).toEqual([buffer[1]])
    expect(ZSH_ZSHRC).not.toContain('zle-line-pre-redraw')
    expect(ZSH_ZSHRC).not.toMatch(/zle -N line-pre-redraw/)
    // Appended to, never replacing, a precmd of the person's (oh-my-zsh, powerlevel10k, starship).
    expect(ZSH_ZSHRC).not.toMatch(/precmd\s*\(\)|precmd_functions=\(/)
  })

  it(".zlogin: the person's .zlogin with their ZDOTDIR, then nothing of Termpolis's left behind", () => {
    inOrder(ZSH_ZLOGIN, [RESTORE, source('.zlogin'), DONE])
    expect(ZSH_ZLOGIN).not.toContain(HANDBACK)
  })

  it('every file ends in success, so a missing file of the person never fails start-up', () => {
    for (const f of [ZSH_ZSHENV, ZSH_ZPROFILE, ZSH_ZSHRC, ZSH_ZLOGIN]) expect(f.trimEnd().endsWith('\nbuiltin true')).toBe(true)
  })
})

describe('the fish integration file', () => {
  const f = FISH_INTEGRATION_SCRIPT
  it('loads once, and reports the folder before every prompt with the same OSC 7 as bash', () => {
    expect(f).toContain('if not builtin set -q __termpolis_wrapped')
    expect(f).toContain('builtin set -g __termpolis_wrapped 1')
    expect(f).toContain('function __termpolis_report_cwd --on-event fish_prompt')
    expect(f).toContain(String.raw`builtin printf '\e]7;file://%s%s\a' "$hostname" "$PWD"`)
    // The prompt mark (HOLD-C R5) ends the prompt: the person's own prompt kept under another name, then the mark.
    expect(f).toContain('builtin functions -c fish_prompt __termpolis_user_prompt')
    expect(f).toContain(String.raw`        builtin printf '\e]7378;%s;H\a' "$__termpolis_pn"` + '\n    end')
    // The accepted mark (HOLD-C R6 H6-3), as fish takes a line to run it.
    expect(f).toContain('function __termpolis_accepted --on-event fish_preexec\n' + String.raw`        builtin printf '\e]7378;%s;C\a' "$__termpolis_pn"`)
    // The prompt mark's nonce was taken by the vendor_conf.d file before config.fish (HOLD-C R8 H8-5); a fish that never read that file
    // has none (its marks void), and the environment's copy goes.
    expect(f).toContain("if not builtin set -q __termpolis_pn\n        builtin set -gu __termpolis_pn ''\n    end\n    builtin set -e TERMPOLIS_PROMPT_NONCE")
    expect(f).not.toContain('"$TERMPOLIS_PROMPT_NONCE"')
    // The continuation mark (HOLD-C R7 H7-2): fish prints it from its Enter binding when the line is not done.
    expect(f).toContain(String.raw`builtin printf '\e]7378;%s;2\a' "$__termpolis_pn"`)
  })

  it('lumopolis: never over one of the person\'s own; -h; made absolute; refused unless a folder; then the sequence', () => {
    const parts = [
      'if not builtin functions -q lumopolis',
      'function lumopolis',
      'builtin set -l arg .',
      'if builtin set -q argv[1]; and builtin test -n "$argv[1]"',
      'builtin set arg $argv[1]',
      'if builtin contains -- $arg -h --help',
      `builtin printf '%s\\n' '${LUMOPOLIS_USAGE}'`,
      'builtin return 0',
      'builtin set -l p $arg',
      String.raw`if not builtin string match -qr -- '^(/|[A-Za-z]:[/\x5c])' $p`,
      'builtin set p "$PWD/$p"',
      String.raw`if builtin string match -q -- '*'\a'*' $p; or not builtin test -d $p`,
      String.raw`builtin printf 'lumopolis: no such folder: %s\n' $arg >&2`,
      'builtin return 1',
      String.raw`builtin printf '\e]7377;lumopolis;%s;%s\a' "$TERMPOLIS_LUMOPOLIS_NONCE" $p`,
    ]
    let at = -1
    for (const part of parts) {
      const i = f.indexOf(part, at + 1)
      expect(i, part).toBeGreaterThan(at)
      at = i
    }
  })

  // #45. config.fish runs before this file, so a function of the person's named after a builtin (contains, functions,
  // printf, source; fish 3.7 refuses set, test, string and return as names) would run in its place. Every builtin it calls
  // goes through `builtin`. fish's keywords (if, not, and, or, function, end) cannot be shadowed.
  it("calls every builtin through `builtin`, so a function of the person's with the same name never runs instead", () => {
    const names = ['set', 'functions', 'test', 'contains', 'string', 'return', 'printf', 'source', 'count', 'echo']
    // A command starts a line, or follows if, not, and, or, a ';' or a '|'.
    const re = new RegExp(String.raw`(?:^\s*|\b(?:if|not|and|or)\s+|[;|]\s*)(${names.join('|')})\b`, 'g')
    const bare: string[] = []
    for (const line of f.split('\n')) {
      if (line.trimStart().startsWith('#')) continue
      for (let m = re.exec(line); m; m = re.exec(line)) bare.push(`${m[1]}: ${line.trim()}`)
    }
    expect(bare).toEqual([])
    expect(f.match(/\bbuiltin (?:set|functions|test|contains|string|return|printf)\b/g)!.length).toBeGreaterThanOrEqual(15)
  })
})

// #29. Whether typing lumopolis works in a shell Termpolis started: bash takes it from the environment and the PowerShell
// family, cmd and fish from the file they are started with, so each has it whenever its file was written. zsh's comes from
// the .zshrc in Termpolis's ZDOTDIR, which a system zshenv that sets ZDOTDIR keeps from running: only the ready mark that
// file prints says it ran. Any other program gets nothing.
describe('lumopolisWay (#29)', () => {
  it('bash has lumopolis from its environment, file or no file', () => {
    expect(lumopolisWay('bash', null)).toBe('defined')
    expect(lumopolisWay('bash', '/x')).toBe('defined')
  })

  it('the PowerShell family, cmd and fish have it from their file, and not without one', () => {
    for (const kind of ['powershell', 'pwsh', 'cmd', 'fish'] as const) {
      expect(lumopolisWay(kind, '/d/file')).toBe('defined')
      expect(lumopolisWay(kind, null)).toBe('none')
    }
  })

  it('zsh says so with its ready mark, and has nothing without its files; any other program has nothing', () => {
    expect(lumopolisWay('zsh', '/d/termpolis-zsh/.zshenv')).toBe('reports')
    expect(lumopolisWay('zsh', null)).toBe('none')
    expect(lumopolisWay('unknown', '/x')).toBe('none')
  })

  it("the ready mark is the zsh prompt hook's own, printed with each report", () => {
    expect(LUMOPOLIS_READY_SEQUENCE).toBe('\x1b]7377;ready\x07')
    const hook = ZSH_ZSHRC.split('\n').find((l) => l.startsWith('function __termpolis_report_cwd'))!
    expect(hook).toContain(String.raw`\033]7377;ready\007`)
  })
})

describe("fish's vendor_conf.d file (HOLD-C R8 H8-5)", () => {
  it('takes the nonce into a global never exported, out of the environment, and puts XDG_DATA_DIRS back as fish was given it', () => {
    expect(FISH_VENDOR_SCRIPT).toBe([
      '# Termpolis shell integration for fish, written by Termpolis on each run.',
      'if not builtin set -q __termpolis_pn',
      '    builtin set -gu __termpolis_pn "$TERMPOLIS_PROMPT_NONCE"',
      'end',
      'builtin set -e TERMPOLIS_PROMPT_NONCE',
      `if builtin set -q ${FISH_XDG_ENV}`,
      `    builtin set -gx XDG_DATA_DIRS "$${FISH_XDG_ENV}"`,
      `    builtin set -e ${FISH_XDG_ENV}`,
      'else',
      '    builtin set -e XDG_DATA_DIRS',
      'end',
      '',
    ].join('\n'))
  })
})

describe("bash's rcfile (HOLD-C R8 H8-5)", () => {
  it('takes the nonce out of the environment first, then reads the login files or ~/.bashrc as bash would have', () => {
    const lines = BASH_RCFILE.split('\n')
    expect(lines[1]).toBe('__termpolis_pn="${TERMPOLIS_PROMPT_NONCE-}"; builtin unset TERMPOLIS_PROMPT_NONCE; builtin export -n __termpolis_pn 2>/dev/null')
    expect(BASH_RCFILE).toContain(`if [ -n "\${${BASH_LOGIN_ENV}-}" ]; then\n  builtin unset ${BASH_LOGIN_ENV}\n  if [ -r /etc/profile ]; then builtin source /etc/profile; fi`)
    expect(BASH_RCFILE).toContain('  if [ -r ~/.bash_profile ]; then builtin source ~/.bash_profile\n  elif [ -r ~/.bash_login ]; then builtin source ~/.bash_login\n  elif [ -r ~/.profile ]; then builtin source ~/.profile\n  fi')
    expect(BASH_RCFILE).toContain('elif [ -r ~/.bashrc ]; then\n  builtin source ~/.bashrc\nfi\n__termpolis_hook=')
    // PROMPT_COMMAND as Termpolis set it is kept before their files run, and its report and marks go on the end of one they changed.
    expect(lines[2]).toBe('__termpolis_pc="${PROMPT_COMMAND-}"')
    expect(BASH_RCFILE).toContain('{ PROMPT_COMMAND="${PROMPT_COMMAND-}"$\'\\n\'"$__termpolis_hook"; } 2>/dev/null')
    expect(BASH_RCFILE.endsWith('builtin unset __termpolis_pc __termpolis_hook\nbuiltin true\n')).toBe(true)
    expect(BASH_LOGIN_ENV).toBe('TERMPOLIS_BASH_LOGIN')
  })
})
