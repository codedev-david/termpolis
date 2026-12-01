// The copy table for a switch refused in a shell that never says when it takes a line (HOLD-C R8 HC-8, HC-9): the lead's words,
// signed off in signoff-decisions.md ("HC-9 copy"), pinned word for word so they change only with a new sign-off.
import { describe, it, expect } from 'vitest'
import { NO_HOOK_WHY, REFUSAL_SAYS, refusalWords } from '../../src/shared/accountSwitch'
import { cardFor, endpoint } from '../../src/renderer/src/lib/accountSwitchRun'

const SIGNED_OFF_CARD = "Termpolis didn't switch: this shell doesn't tell Termpolis when it takes a line (bash before 4.4, such as macOS's /bin/bash, "
  + 'or PowerShell without PSReadLine), so nothing was typed. To switch now, quit the agent and start it again on the other account. '
  + 'To let Termpolis switch it for you, run the agent in zsh, bash 4.4 or later, or PowerShell with PSReadLine. On macOS the built-in '
  + 'agents already use zsh; for a profile you saved with Bash, remove it and add it again with Zsh.'
const SIGNED_OFF_WAY = 'To switch now, quit the agent and start it again on the other account. To let Termpolis switch it for you, run the agent in zsh, '
  + 'bash 4.4 or later, or PowerShell with PSReadLine. On macOS the built-in agents already use zsh; for a profile you saved with Bash, '
  + 'remove it and add it again with Zsh.'

describe('the no-hook copy (HOLD-C R8 HC-9 copy)', () => {
  const run = {
    agent: 'claude' as const,
    from: endpoint({ id: 'acc_a', agent: 'claude', label: 'personal' } as never),
    to: endpoint({ id: 'acc_b', agent: 'claude', label: 'codedev' } as never),
  }

  it('the card is the signed-off text, and says once that nothing was typed', () => {
    const card = cardFor({ kind: 'refused', why: NO_HOOK_WHY }, run, false)!
    expect(card.what).toBe(SIGNED_OFF_CARD)
    expect(card.now).toBe('')
    expect(`${card.what} ${card.now}`.match(/nothing was typed/gi)).toHaveLength(1)
  })

  it('a refusal mid-switch says the same way, after a card that says already that Termpolis typed nothing', () => {
    expect(REFUSAL_SAYS['no-hook']).toBe("This shell doesn't tell Termpolis when it takes a line (bash before 4.4, such as macOS's /bin/bash, "
      + `or PowerShell without PSReadLine). ${SIGNED_OFF_WAY}`)
    expect(refusalWords({ refusal: 'no-hook' })).toBe(REFUSAL_SAYS['no-hook'])
    expect(REFUSAL_SAYS['no-hook']).not.toMatch(/nothing/i)
    for (const kind of ['unknown-exit', 'exit-unconfirmed'] as const) {
      const card = cardFor({ kind, refusal: 'no-hook' }, run, false)!
      expect(card.what, kind).toMatch(/typed nothing/)
      expect(card.now, kind).toContain(SIGNED_OFF_WAY)
    }
  })

  it('any other refusal is still followed by "Nothing was typed."', () => {
    expect(cardFor({ kind: 'refused', why: 'a switch is already running in this terminal' }, run, false)!.now).toBe('Nothing was typed.')
  })
})

// HOLD-C R8 option (b), finding (a): text after the cursor no buffer mark accounts for. The lead's words (signoff-decisions.md, "after-cursor
// copy"): one body, then the way out for the shell the gate knows (switchGate.ts afterCursorFor), pinned word for word.
describe('the after-cursor copy (HOLD-C R8 option (b))', () => {
  const BODY = "Termpolis can't switch this agent: the shell is showing text after the cursor, such as a suggestion from your history, and "
    + "Termpolis can't tell whether it is part of the line. If you typed it, clear the line and press Try again. If it's a suggestion, quit "
    + 'the agent and start it again on the other account.'
  const WAY = {
    'after-cursor-zsh': 'To let Termpolis switch it for you, use zsh 5.3 or later on this computer.',
    'after-cursor-fish': 'To let Termpolis switch it for you, turn off autosuggestions (set -g fish_autosuggestion_enabled 0).',
    'after-cursor-pwsh': 'To let Termpolis switch it for you, turn off PSReadLine predictions (Set-PSReadLineOption -PredictionSource None).',
    'after-cursor': 'To let Termpolis switch it for you, turn off suggestions in this shell.',
  } as const
  const run = {
    agent: 'claude' as const,
    from: endpoint({ id: 'acc_a', agent: 'claude', label: 'personal' } as never),
    to: endpoint({ id: 'acc_b', agent: 'claude', label: 'codedev' } as never),
  }

  it.each(Object.entries(WAY) as Array<[keyof typeof WAY, string]>)('%s: the body, then its own way out', (code, way) => {
    expect(REFUSAL_SAYS[code]).toBe(`${BODY} ${way}`)
    expect(refusalWords({ refusal: code })).toBe(`${BODY} ${way}`)
    const card = cardFor({ kind: 'unknown-exit', refusal: code }, run, false)!
    expect(card.now).toContain(`${BODY} ${way}`)
    // Each card names its own shell's way out and no other's.
    for (const [other, w] of Object.entries(WAY)) if (other !== code) expect(card.now, other).not.toContain(w)
  })
})

// HOLD-C R8, the key-handler slice (the lead's condition 4): PowerShell offered to say what its line is and didn't answer within the prompt
// report's ceiling. The after-cursor family's words, PowerShell's way out, pinned word for word.
describe('the no-buffer-report copy (HOLD-C R8 key-handler slice)', () => {
  const SAYS = "Termpolis can't switch this agent: the shell is showing text after the cursor, such as a suggestion from your history, and "
    + "PowerShell didn't say in time whether it is part of the line. Press Try again. If it's refused again, quit the agent and start it again "
    + 'on the other account. To let Termpolis switch it for you, turn off PSReadLine predictions (Set-PSReadLineOption -PredictionSource None).'
  const run = {
    agent: 'claude' as const,
    from: endpoint({ id: 'acc_a', agent: 'claude', label: 'personal' } as never),
    to: endpoint({ id: 'acc_b', agent: 'claude', label: 'codedev' } as never),
  }

  it('says why the switch stopped and what to do, in the after-cursor family\'s words', () => {
    expect(REFUSAL_SAYS['no-buffer-report']).toBe(SAYS)
    expect(refusalWords({ refusal: 'no-buffer-report' })).toBe(SAYS)
    const card = cardFor({ kind: 'unknown-exit', refusal: 'no-buffer-report' }, run, false)!
    expect(card.now).toContain(SAYS)
    expect(REFUSAL_SAYS['no-buffer-report']).toContain(REFUSAL_SAYS['after-cursor-pwsh']!.slice(-100))
  })
})
