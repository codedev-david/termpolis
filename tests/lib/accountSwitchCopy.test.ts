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
