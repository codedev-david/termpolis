/**
 * RELAYE2E: what the RELAYE2E specs (auto-relay-agents, auto-relay-slow-digest, auto-relay-standdown) watch on top of
 * relayDialogRig.ts: every state the relay badge passed through (a failure banner shown for a moment counts), and the
 * session-start context the relayed session got.
 */
import { expect, type Page } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { randomUUID } from 'crypto'
import type { RelayRig, LogLine } from './relayDialogRig'

export type Shown = { phase: string; text: string; at: number }

/** Records every badge state from now on, polled every 50 ms in the page (the badge's phases each last far longer). */
export async function watchBadge(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as any
    if (w.__relayShown) return
    w.__relayShown = []
    let last = ''
    setInterval(() => {
      const chip = document.querySelector('[data-testid="model-relay-chip"]')
      const phase = chip ? chip.getAttribute('data-phase') || '' : '(none)'
      const text = chip ? (chip.querySelector('[data-testid="model-relay-text"]')?.textContent || '') : ''
      const key = `${phase}|${text}`
      if (key !== last) {
        last = key
        w.__relayShown.push({ phase, text, at: Date.now() })
      }
    }, 50)
  })
}

export async function badgeShown(page: Page): Promise<Shown[]> {
  return page.evaluate(() => ((window as any).__relayShown || []) as Shown[])
}

/** The banners that say something went wrong: a failure, or the red "no automatic fresh session" one. */
export const ERROR_PHASES = new Set(['failed', 'not-ready'])

export async function errorBanners(page: Page): Promise<Shown[]> {
  return (await badgeShown(page)).filter((s) => ERROR_PHASES.has(s.phase))
}

/** The context the session's SessionStart hook (source startup) gave it, as Claude Code recorded it. */
export function startupContext(rig: RelayRig, sid: string): string | null {
  const lines = rig.transcript(sid)
  const att = lines.find((l) => l.type === 'attachment' && l.attachment?.type === 'hook_additional_context' && l.attachment?.hookName === 'SessionStart:startup')
  return att ? (att.attachment.content as string[]).join('\n') : null
}

/** The relayed session's note, whole: the old session's handoff, its end marker, and this session's nonce. */
export function expectHandoffDelivered(rig: RelayRig, fresh: LogLine, fromSid: string): void {
  const ctx = startupContext(rig, fresh.sid!)
  expect(ctx, `the SessionStart hook of ${fresh.sid} recorded no context`).not.toBeNull()
  expect(ctx!, 'the relayed session started without its handoff note').toContain(`Handoff from session ${fromSid}. Goal: the e2e relay.`)
  expect(ctx!).toMatch(/\[termpolis-handoff-end [0-9a-f]{16}\]/)
  expect(ctx!).toContain(`relay ${fresh.nonce}`)
}

/** Appends lines to session `sid`'s transcript the way Claude Code writes them (its own session id, cwd, time, uuid). */
export function appendTranscript(rig: RelayRig, sid: string, lines: Array<Record<string, unknown>>): void {
  const file = path.join(rig.relayDir, `${sid}.jsonl`)
  const cwd = rig.transcript(sid)[0]?.cwd ?? process.cwd()
  const text = lines.map((o) => JSON.stringify({ sessionId: sid, cwd, timestamp: new Date().toISOString(), uuid: randomUUID(), ...o })).join('\n') + '\n'
  fs.appendFileSync(file, text)
}
