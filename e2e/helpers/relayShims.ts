/**
 * What the relay specs share about the mock Claude (e2e/mocks/mock-claude.cjs, MOCK_CLAUDE_RELAY mode), since 1.64.1
 * wrote the handoff note with a hidden fork of the session instead of typing a prompt into the pane.
 */
import path from 'path'
import type { Page } from '@playwright/test'

/** The app's PATH. Windows PowerShell refuses a .cmd shim for the fork, so a .ps1 one (test-shims/ps1) goes first there. */
export function relayPath(shimDir: string): string {
  const win = process.platform === 'win32'
  return [...(win ? [path.join(shimDir, 'ps1')] : []), shimDir, process.env.PATH ?? ''].join(win ? ';' : ':')
}

/** The writes to terminal `term` so far that typed the old handoff prompt (or its "shorter one" follow-up), or a memory_write ask. Always 0 now. */
export async function typedHandoffWrites(page: Page, term: string): Promise<number> {
  return page.evaluate(async (id) => {
    const r = await (window as any).termpolis.__testTerminalWrites()
    return ((r && r.data) || []).filter((w: any) => w.id === id && typeof w.data === 'string' && /memory_write|Write a handoff|Write a shorter one/.test(w.data)).length
  }, term)
}

/** The relay's handoff notes in memory (written by main, agentId termpolis-relay), newest first. */
export async function relayNotes(page: Page): Promise<Array<{ id: string; content: string; agentId?: string; kind?: string; tags?: string[] }>> {
  const r = await page.evaluate(() => (window as any).termpolis.memoryList({ agentId: 'termpolis-relay', limit: 100 }))
  return ((r && r.data) || []) as Array<{ id: string; content: string; agentId?: string; kind?: string; tags?: string[] }>
}

/** The content of handoff note `id`, or null when memory has none by that id. */
export async function relayNote(page: Page, id: string): Promise<string | null> {
  return (await relayNotes(page)).find((n) => n.id === id)?.content ?? null
}
