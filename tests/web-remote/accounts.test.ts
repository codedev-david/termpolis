import { describe, expect, it } from 'vitest'
import {
  ACCOUNTS_UNAVAILABLE,
  accountTag,
  accountsFor,
  canStartAgent,
  chosenAccount,
  nameWithAccount,
  parseAccounts,
  pickerState,
} from '../../web-remote/src/core/accounts'

const LIST = [
  { accountId: 'c-personal', label: 'personal', agent: 'claude' },
  { accountId: 'c-work', label: 'work', agent: 'claude' },
  { accountId: 'x-default', label: 'Default account', agent: 'codex' },
]

describe('parseAccounts', () => {
  it('reads a bare list and a list inside an accounts field', () => {
    expect(parseAccounts(LIST)).toEqual(LIST)
    expect(parseAccounts({ accounts: LIST })).toEqual(LIST)
  })

  it('is null when the answer is not a list', () => {
    expect(parseAccounts(null)).toBeNull()
    expect(parseAccounts('x')).toBeNull()
    expect(parseAccounts({})).toBeNull()
    expect(parseAccounts({ accounts: 'x' })).toBeNull()
  })

  it('drops rows it could not launch under and labels a bare row by its id', () => {
    expect(
      parseAccounts([
        null,
        'x',
        { label: 'no id', agent: 'claude' },
        { accountId: '', label: 'empty id', agent: 'claude' },
        { accountId: 'a', label: 'no agent' },
        { accountId: 'b', agent: 'claude' },
        { accountId: 'c', label: '', agent: 'codex' },
        { accountId: 'd', label: 5, agent: 'codex' },
      ]),
    ).toEqual([
      { accountId: 'b', label: 'b', agent: 'claude' },
      { accountId: 'c', label: 'c', agent: 'codex' },
      { accountId: 'd', label: 'd', agent: 'codex' },
    ])
  })
})

describe('the account picker', () => {
  it('lists only the accounts of the chosen agent', () => {
    expect(accountsFor(LIST, 'claude').map((a) => a.label)).toEqual(['personal', 'work'])
    expect(accountsFor(LIST, 'gemini')).toEqual([])
  })

  it('keeps the Start button disabled until an offered account is chosen', () => {
    expect(canStartAgent(LIST, 'claude', '')).toBe(false)
    expect(canStartAgent(LIST, 'claude', 'not-offered')).toBe(false)
    expect(canStartAgent(LIST, 'claude', 'x-default')).toBe(false) // offered for another agent
    expect(canStartAgent(null, 'claude', 'c-work')).toBe(false)
    expect(canStartAgent(LIST, 'claude', 'c-work')).toBe(true)
    expect(canStartAgent(LIST, 'codex', 'x-default')).toBe(true)
  })

  it('names the chosen account, or none', () => {
    expect(chosenAccount(LIST, 'claude', 'c-work')?.label).toBe('work')
    expect(chosenAccount(LIST, 'claude', '')).toBeNull()
    expect(chosenAccount(null, 'claude', 'c-work')).toBeNull()
  })

  it('never falls back to a default: no list, a failed list or an agent with no accounts all mean unavailable', () => {
    expect(pickerState(undefined, 'claude')).toBe('loading')
    expect(pickerState(null, 'claude')).toBe('unavailable')
    expect(pickerState([], 'claude')).toBe('unavailable')
    expect(pickerState(LIST, 'gemini')).toBe('unavailable')
    expect(pickerState(LIST, 'claude')).toBe('choose')
    expect(ACCOUNTS_UNAVAILABLE).toContain("Couldn't load your accounts, so this can't start an AI terminal safely.")
    expect(ACCOUNTS_UNAVAILABLE).toContain('plain terminal')
  })

  it('tags a terminal with the agent and account, such as "Claude: work"', () => {
    expect(accountTag('claude', 'work')).toBe('Claude: work')
    expect(accountTag('codex', 'a')).toBe('Codex: a')
    expect(accountTag('gemini', 'b')).toBe('Gemini: b')
    expect(accountTag('other', 'c')).toBe('other: c')
  })
})

describe('nameWithAccount', () => {
  it('adds the account only when the desktop has not already put it in the name', () => {
    expect(nameWithAccount('shell', null)).toBe('shell')
    expect(nameWithAccount('Claude (work) \u00b7 repo', 'Claude: work')).toBe('Claude (work) \u00b7 repo')
    expect(nameWithAccount('claude', 'Claude: work')).toBe('claude (Claude: work)')
  })
})
