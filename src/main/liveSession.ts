// What the window's page holds now, kept for the page after it. A page loaded again (its process died, or "Reload app")
// starts from session:load, and the saved session is a second behind and leaves out every hidden terminal: a swarm's
// terminals, and one opened just before, ran on with no window showing them. In memory only: a launch still starts clean.

import type { SessionData } from './types'

/** What a page noted: every terminal it holds, and its swarm, which main only hands on. */
export interface LivePage {
  terminals: Array<{ id: string }>
  [more: string]: unknown
}

/** What `mcp:terminal-created` carries. */
export interface CreatedTerminal {
  id: string
  name: string
  shell: string
  cwd: string
  remote?: boolean
  agentCommand?: string
  agentAccountId?: string
}

export type RestoredSession = SessionData & { live?: { page: LivePage | null; created: CreatedTerminal[] } }

export interface LiveSession {
  /** The page says what it holds now. */
  note(page: LivePage): void
  /** An agent or a phone opened a terminal: it is handed on until a page has noted it. */
  created(terminal: CreatedTerminal): void
  /** A terminal the page asked for has started, and is the page's to show. */
  opened(id: string): void
  /** The stored session as the page asking for it is to have it. */
  restore(stored: SessionData, running: (id: string) => boolean): RestoredSession
  /** The running terminals the page before had asked for and never showed: nobody would see them. Named once. */
  takeLost(running: (id: string) => boolean): string[]
  /** How many pages took over from another. */
  reloads(): number
}

export function createLiveSession(): LiveSession {
  let page: LivePage | null = null
  let reloads = 0
  const held = new Map<string, CreatedTerminal>()
  const unshown = new Set<string>()
  let lost: string[] = []
  return {
    note(next) {
      if (!Array.isArray(next?.terminals)) return
      page = next
      for (const { id } of next.terminals) {
        held.delete(id)
        unshown.delete(id)
      }
    },
    created(terminal) {
      held.set(terminal.id, terminal)
    },
    opened(id) {
      unshown.add(id)
    },
    restore(stored, running) {
      for (const id of held.keys()) if (!running(id)) held.delete(id)
      if (page) {
        reloads++
        lost = [...unshown]
        unshown.clear()
      }
      if (!page && held.size === 0) return stored
      const terminals = page ? (page.terminals.filter((t) => running(t.id)) as SessionData['terminals']) : stored.terminals
      return { ...stored, terminals, live: { page, created: [...held.values()] } }
    },
    takeLost(running) {
      const ids = lost.filter(running)
      lost = []
      return ids
    },
    reloads: () => reloads,
  }
}
