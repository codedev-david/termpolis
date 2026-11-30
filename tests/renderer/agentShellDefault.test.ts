// The shell a built-in agent starts in (HOLD-C R8 HC-9). On macOS "bash" is /bin/bash 3.2, which never says when it takes a line,
// so the account switch refuses every switch of an agent running in it (HC-8). The built-in profiles, the Welcome screen and the
// launch shortcuts therefore start their agent in zsh on macOS, as macOS's own login shell has been since Catalina. Other systems keep
// bash (Git Bash on Windows for the sidebar, PowerShell for the Welcome screen and shortcuts, as before), and a profile the user saved
// with a shell of its own keeps that shell.
import { describe, it, expect, afterEach } from 'vitest'
import { AGENT_SHELL, DEFAULT_AI_PROFILES, agentShellType, resolveShellType, welcomeShellType } from '../../src/renderer/src/lib/aiProfiles'
import type { ShellInfo } from '../../src/renderer/src/types'

const MAC: ShellInfo[] = [
  { type: 'zsh', label: 'Zsh', executable: '/bin/zsh' },
  { type: 'bash', label: 'Bash', executable: '/bin/bash' },
]
const LINUX: ShellInfo[] = [
  { type: 'bash', label: 'Bash', executable: '/bin/bash' },
  { type: 'zsh', label: 'Zsh', executable: '/usr/bin/zsh' },
]
const WIN: ShellInfo[] = [
  { type: 'powershell', label: 'PowerShell', executable: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe' },
  { type: 'cmd', label: 'Command Prompt', executable: 'C:\\Windows\\System32\\cmd.exe' },
  { type: 'gitbash', label: 'Git Bash', executable: 'C:\\Program Files\\Git\\bin\\bash.exe' },
]

const original = navigator.platform
const on = (platform: string): void => { Object.defineProperty(navigator, 'platform', { value: platform, configurable: true }) }
afterEach(() => on(original))

describe('the shell a built-in agent starts in (HOLD-C R8 HC-9)', () => {
  it('is zsh on macOS for every built-in profile, never macOS\'s own bash 3.2', () => {
    on('MacIntel')
    for (const p of DEFAULT_AI_PROFILES) expect(resolveShellType(p.shell, MAC), p.id).toBe('zsh')
  })

  it('is zsh on macOS before the shell list has landed (zsh is on every macOS Termpolis runs on), bash only where zsh is missing', () => {
    on('MacIntel')
    expect(agentShellType([])).toBe('zsh')
    expect(agentShellType(MAC.filter((s) => s.type !== 'zsh'))).toBe('bash')
  })

  it('is bash elsewhere, as before: Git Bash on Windows, then plain bash, then the first shell there is', () => {
    on('Linux x86_64')
    for (const p of DEFAULT_AI_PROFILES) expect(resolveShellType(p.shell, LINUX), p.id).toBe('bash')
    on('Win32')
    for (const p of DEFAULT_AI_PROFILES) expect(resolveShellType(p.shell, WIN), p.id).toBe('gitbash')
    // The old default, a profile shell of "bash", resolved the same: Git Bash where it is, else the first shell there is.
    expect(resolveShellType(AGENT_SHELL, WIN.filter((s) => s.type !== 'gitbash'))).toBe(resolveShellType('bash', WIN.filter((s) => s.type !== 'gitbash')))
    expect(agentShellType([])).toBe('bash')
  })

  it('is never what a saved profile asked for in so many words: a profile saved with bash keeps bash on macOS', () => {
    on('MacIntel')
    expect(resolveShellType('bash', MAC)).toBe('bash')
    expect(resolveShellType('powershell', [...MAC, { type: 'powershell', label: 'PowerShell', executable: '/opt/homebrew/bin/pwsh' }])).toBe('powershell')
  })

  it('the Welcome screen and the launch shortcuts start theirs the same way: zsh on macOS, bash on Linux, PowerShell on Windows as before', () => {
    on('MacIntel')
    expect(welcomeShellType(MAC)).toBe('zsh')
    expect(welcomeShellType([])).toBe('zsh')
    on('Linux x86_64')
    expect(welcomeShellType(LINUX)).toBe('bash')
    expect(welcomeShellType([])).toBe('bash')
    on('Win32')
    expect(welcomeShellType(WIN)).toBe('powershell')
  })
})
