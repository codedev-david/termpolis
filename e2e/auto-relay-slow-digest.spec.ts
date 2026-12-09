/**
 * RELAYE2E B2 (AUTORELAY): the handoff note reaches the new session even when the memory digest is slow.
 *
 * The note is claimed once, at the new session's SessionStart, by the memory hook's memory_primer call. The hook waits
 * 5 s for its answer (memory-primer-hook.cjs TIMEOUT_MS), and that answer also carries the session-start digest, which
 * is built from a memory search. On a large store or a cold embedder the search takes longer than that: the hook gives up,
 * Claude Code records no context, and the claimed note is gone (relay-log: claimed, then cancelled receipt-claimed).
 *
 * Here the real memory process holds every memorySearch answer back 7 s (e2e/mocks/memory-host-delay.mjs, through the
 * TERMPOLIS_TEST_MEMORY_HOST_PATH seam) while the relay's nonce is pending; the note itself (memoryNoteById) answers at
 * once. Expected: the new session's SessionStart context holds the note, whole, with its end marker and the nonce; the
 * receipt is read (done); no failure banner was ever shown.
 */
import { test, expect } from '@playwright/test'
import path from 'path'
import fs from 'fs'
import os from 'os'
import { openRelayRig, expectNoteBeforeFirstPrompt, type RelayRig, type LogLine } from './helpers/relayDialogRig'
import { watchBadge, errorBanners, expectHandoffDelivered, startupContext } from './helpers/relayWatch'

const DIGEST_DELAY_MS = 7_000

test.describe.serial('B2: a session-start digest slower than the hook waits (real app, real hook, mock Claude)', () => {
  let rig: RelayRig
  let current: LogLine
  let delayDir = ''
  let delayFile = ''
  const held = (): Array<{ fn: string; askedAt: number; heldMs: number }> => {
    try { return fs.readFileSync(`${delayFile}.log`, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) } catch { return [] }
  }

  test.beforeAll(async () => {
    delayDir = fs.mkdtempSync(path.join(os.tmpdir(), 'termpolis-relay-delay-'))
    delayFile = path.join(delayDir, 'search-delay-ms')
    rig = await openRelayRig({
      TERMPOLIS_TEST_MEMORY_HOST_PATH: path.resolve('e2e', 'mocks', 'memory-host-delay.mjs'),
      TERMPOLIS_TEST_MEMORY_REAL_HOST: path.resolve('out', 'main', 'memoryHost.js'),
      TERMPOLIS_TEST_MEMORY_DELAY_FILE: delayFile,
    })
  })

  test.afterAll(async () => {
    await rig.close()
    try { fs.rmSync(delayDir, { recursive: true, force: true }) } catch { /* temp */ }
  })

  test('Claude is running by hand in a connected terminal', async () => {
    test.setTimeout(120_000)
    current = await rig.ready()
  })

  test('the note reaches the new session though the digest takes 7 s', async () => {
    test.setTimeout(420_000)
    const chip = () => rig.page.getByTestId('model-relay-chip')
    await expect(chip()).toHaveCount(0)
    await watchBadge(rig.page)
    fs.writeFileSync(delayFile, String(DIGEST_DELAY_MS))

    await rig.typeLine('/compact-e2e')
    await expect(chip()).toHaveAttribute('data-phase', 'countdown', { timeout: 45_000 })
    await expect.poll(() => rig.starts().length, { timeout: 180_000 }).toBe(2)
    const fresh = rig.starts()[1]
    await expect.poll(() => rig.logLines().filter((l) => l.ev === 'hook' && l.event === 'SessionStart').length, { timeout: 60_000 }).toBeGreaterThanOrEqual(3)
    await expect.poll(() => startupContext(rig, fresh.sid!), { timeout: 30_000 }).not.toBeNull()
    expect(fresh.nonce).toMatch(/^[A-Za-z0-9]{16,64}$/)

    // The scenario really ran: the memory process held a search past the hook's 5 s while the new session started.
    const startedAt = (rig.logLines().find((l) => l.ev === 'start' && l.sid === fresh.sid) as any).at as number
    expect(held().filter((h) => h.fn === 'memorySearch' && h.askedAt >= startedAt - 1_000 && h.heldMs > 5_000).length,
      'no memory search was held while the new session started (is the delaying memory process running?)').toBeGreaterThan(0)

    expectHandoffDelivered(rig, fresh, current.sid!)
    await expect(chip()).toHaveAttribute('data-phase', 'done', { timeout: 120_000 })
    expectNoteBeforeFirstPrompt(rig, fresh, current.sid!)
    expect(await errorBanners(rig.page)).toEqual([])
    expect(rig.logLines().filter((l) => l.ev === 'error')).toEqual([])
  })
})
