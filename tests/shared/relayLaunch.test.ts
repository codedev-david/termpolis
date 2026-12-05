import { describe, it, expect } from 'vitest'
import { RELAY_NONCE_ENV, relayNonceLine } from '../../src/shared/relayLaunch'

const N = '0123456789abcdefABCDEF0123456789'

describe('relayNonceLine', () => {
  it('names the variable the memory hook reads', () => {
    expect(RELAY_NONCE_ENV).toBe('TERMPOLIS_RELAY_NONCE')
  })

  it('scopes the nonce to the one command in bash, zsh and Git Bash', () => {
    expect(relayNonceLine('posix', N, 'claude --model opus "Carry on."')).toBe(`TERMPOLIS_RELAY_NONCE=${N} claude --model opus "Carry on."`)
  })

  it('sets it in PowerShell and clears it once Claude exits', () => {
    expect(relayNonceLine('powershell', N, 'claude')).toBe(`$env:TERMPOLIS_RELAY_NONCE='${N}'; claude; Remove-Item Env:TERMPOLIS_RELAY_NONCE -ErrorAction SilentlyContinue`)
  })

  it('sets it in cmd with no space before the && and clears it once Claude exits', () => {
    expect(relayNonceLine('cmd', N, 'claude')).toBe(`set TERMPOLIS_RELAY_NONCE=${N}&& claude & set TERMPOLIS_RELAY_NONCE=`)
  })

  it('trims the command', () => {
    expect(relayNonceLine('posix', N, '  claude  ')).toBe(`TERMPOLIS_RELAY_NONCE=${N} claude`)
  })

  it('refuses a nonce that is not 16 to 64 letters and digits', () => {
    for (const bad of ['', 'a'.repeat(15), 'a'.repeat(65), `${N.slice(1)}-`, `${N.slice(1)} `, `${N.slice(1)}'`, `${N.slice(1)}$`, `${N.slice(1)}%`, `x\n${N}`, `${N}\ny`]) {
      for (const f of ['posix', 'powershell', 'cmd'] as const) expect(relayNonceLine(f, bad, 'claude')).toBeNull()
    }
    expect(relayNonceLine('posix', 'a'.repeat(16), 'claude')).toBe(`TERMPOLIS_RELAY_NONCE=${'a'.repeat(16)} claude`)
    expect(relayNonceLine('posix', 'Z'.repeat(64), 'claude')).toBe(`TERMPOLIS_RELAY_NONCE=${'Z'.repeat(64)} claude`)
  })

  it('refuses an empty command or one with a control character', () => {
    for (const bad of ['', '   ', 'claude\r', 'claude\nrm x', 'claude\x1b[A', 'claude\x7f', 'claude\x00']) expect(relayNonceLine('posix', N, bad)).toBeNull()
  })
})
