import { describe, it, expect } from 'vitest'
import { TRUST_ACCEPT_SELECTED, compareVersions, claudeVersionOf, CLAUDE_CODE_VERIFIED, QUIT_HINT, EXIT_BANNER, BACKGROUND_DIALOG, UI_READY, SIGN_IN_SCREEN } from '../../src/shared/claudeScreenMarkers'

describe('claudeScreenMarkers (1.64.2)', () => {
  it('compares dotted versions', () => {
    expect(compareVersions('2.1.337', '2.1.337')).toBe(0)
    expect(compareVersions('2.1.338', '2.1.337')).toBe(1)
    expect(compareVersions('2.2.0', '2.10.0')).toBe(-1)
    expect(compareVersions('3', '2.9.9')).toBe(1)
    expect(compareVersions('2.1', '2.1.0')).toBe(0)
  })
  it('reads the version out of claude --version', () => {
    expect(claudeVersionOf('2.1.337 (Claude Code)\n')).toBe('2.1.337')
    expect(claudeVersionOf('not found')).toBeNull()
    expect(claudeVersionOf(CLAUDE_CODE_VERIFIED)).toBe(CLAUDE_CODE_VERIFIED)
  })
  it('matches the screen text as Claude draws it, word gaps lost or kept', () => {
    expect(QUIT_HINT.test('Press Ctrl-C again to exit')).toBe(true)
    expect(QUIT_HINT.test('PressCtrl-Cagaintoexit')).toBe(true)
    expect(EXIT_BANNER.test('Resume this session with:')).toBe(true)
    expect(EXIT_BANNER.test('Resumethissessionwith')).toBe(true)
    expect(BACKGROUND_DIALOG.test('Background work is running')).toBe(true)
    expect(UI_READY.test('? for shortcuts')).toBe(true)
    expect(SIGN_IN_SCREEN.test('Select login method:')).toBe(true)
  })
})

describe('TRUST_ACCEPT_SELECTED', () => {
  it('only when the highlighted trust option is a Yes', () => {
    expect(TRUST_ACCEPT_SELECTED.test(' \u276f No, exit\n   Yes, I trust this folder')).toBe(false)
    expect(TRUST_ACCEPT_SELECTED.test('   No, exit\n \u276f Yes, I trust this folder')).toBe(true)
    expect(TRUST_ACCEPT_SELECTED.test(' \u276f 1. Yes, proceed')).toBe(true)
  })
})

describe('UI_READY with a status line (2.1.337)', () => {
  it('sees the input box under its rule, not the trust screen', () => {
    const rule = '\u2500'.repeat(40)
    expect(UI_READY.test(`${rule}\n\u276f Try "how do I log an error?"\n${rule}`)).toBe(true)
    expect(UI_READY.test(` Security guide\n \u276f No, exit\n   Yes, I trust this folder`)).toBe(false)
  })
})
