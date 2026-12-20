import type { RemoteAgent } from './wire'

/** Which agent account an AI terminal runs under (for example Claude personal,
 *  Claude work). David keeps the usage on each account apart, so the browser never
 *  picks one for the person: the choice is explicit, every time, and it is the
 *  desktop's own list that says what can be chosen. The page shows labels only. */

export interface AccountOption {
  accountId: string
  label: string
  agent: string
}

/** What the page says when it cannot get the list. It never falls back to the
 *  desktop's default account, because that would spend the wrong account's usage. */
export const ACCOUNTS_UNAVAILABLE =
  "Couldn't load your accounts, so this can't start an AI terminal safely. You can open a plain terminal instead."

const AGENT_NAMES: Record<string, string> = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini' }

/** Reads the desktop's `listAccounts` answer. The rows may come bare or inside an
 *  `accounts` field; a row without an id is dropped (it could not be launched
 *  under), and a row without a label is shown by its id. Returns null when the
 *  answer is not a list at all. */
export function parseAccounts(data: unknown): AccountOption[] | null {
  let rows: unknown = data
  if (rows !== null && typeof rows === 'object' && !Array.isArray(rows)) {
    rows = (rows as { accounts?: unknown }).accounts
  }
  if (!Array.isArray(rows)) return null
  const out: AccountOption[] = []
  for (const row of rows) {
    if (row === null || typeof row !== 'object') continue
    const r = row as { accountId?: unknown; label?: unknown; agent?: unknown }
    if (typeof r.accountId !== 'string' || r.accountId === '' || typeof r.agent !== 'string') continue
    out.push({
      accountId: r.accountId,
      label: typeof r.label === 'string' && r.label !== '' ? r.label : r.accountId,
      agent: r.agent,
    })
  }
  return out
}

/** The accounts the desktop offers for one agent. */
export function accountsFor(accounts: AccountOption[], agent: string): AccountOption[] {
  return accounts.filter((a) => a.agent === agent)
}

/** The account a choice names, or null when nothing is chosen or the choice is not
 *  one the desktop offered for this agent. */
export function chosenAccount(accounts: AccountOption[] | null, agent: string, accountId: string): AccountOption | null {
  if (accounts === null || accountId === '') return null
  return accountsFor(accounts, agent).find((a) => a.accountId === accountId) ?? null
}

/** Whether the Start button may be pressed. Only a real, offered choice enables it. */
export function canStartAgent(accounts: AccountOption[] | null, agent: string, accountId: string): boolean {
  return chosenAccount(accounts, agent, accountId) !== null
}

/** What the picker shows: still loading, nothing to choose from (the message above
 *  applies), or a list to choose from. */
export function pickerState(
  accounts: AccountOption[] | null | undefined,
  agent: string,
): 'loading' | 'unavailable' | 'choose' {
  if (accounts === undefined) return 'loading'
  if (accounts === null || accountsFor(accounts, agent).length === 0) return 'unavailable'
  return 'choose'
}

/** The tag kept on a terminal this page started, such as "Claude: work". */
export function accountTag(agent: RemoteAgent | string, label: string): string {
  return `${AGENT_NAMES[agent] ?? agent}: ${label}`
}

/** The terminal's name with its account beside it. The desktop already writes the
 *  account into the name of a terminal started with one ("Claude (work) · repo"),
 *  so the tag is added only when the name does not carry it. */
export function nameWithAccount(name: string, tag: string | null): string {
  if (tag === null) return name
  const label = tag.slice(tag.indexOf(': ') + 2)
  return name.includes(`(${label})`) ? name : `${name} (${tag})`
}
