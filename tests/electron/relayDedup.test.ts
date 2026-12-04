// @vitest-environment node
// KNOWN-LIMIT AR-DEDUP (AUTORELAY 1.63.6): memory stores a note once. A Claude that writes a handoff word for word the
// same as one it wrote before (a session resumed by Go back and relayed again) gets the first note's id back, with the
// first note's time. That note is older than the ask, so the relay refuses it as an older note and quits nothing.
// This pins the limit with the real memory store and the real relay service: it must never pass the old note on.
// Accepting such a note (tying the write to the asking terminal) is deferred to main after 1.63.6.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

vi.mock('../../src/main/telemetry', () => ({ recordSwarmError: vi.fn() }))

import { initSwarmMemory, memoryWrite, memoryNoteById, _resetForTests, _setEmbeddingsAvailable } from '../../src/main/swarmMemory'
import { createRelayService } from '../../src/main/relayService'

const NOTE = 'Handoff from session s-1. Goal: the e2e relay. Done: the first part. Next step: check the receipt. Files: e2e/auto-relay.spec.ts.'
// Real clock values: the relay takes only ids shaped mem-<10+ digit ms>-<seq>-<6 hex>, as memory writes them.
const T1 = 1_764_790_000_000
const T2 = T1 + 60_000
let tmpDir: string

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  tmpDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'relay-dedup-')))
  _resetForTests()
  initSwarmMemory(tmpDir)
  _setEmbeddingsAvailable(false)
})

afterEach(() => {
  _resetForTests()
  vi.useRealTimers()
  try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch { /* temp dir */ }
})

function relay() {
  const pending = path.join(tmpDir, 'pending')
  const svc = createRelayService({ dir: pending, noteById: async (id) => memoryNoteById(id), now: () => Date.now() })
  return { svc, pendingFiles: () => (fs.existsSync(pending) ? fs.readdirSync(pending) : []) }
}

describe('KNOWN-LIMIT AR-DEDUP: a handoff memory dedups to an older note', () => {
  it('the same words written again come back as the first note, and the relay refuses it as older with nothing pending', async () => {
    vi.setSystemTime(T1)
    const first = await memoryWrite({ agentId: 'claude', kind: 'note', content: NOTE })
    vi.setSystemTime(T2)
    const askedAt = Date.now()
    const again = await memoryWrite({ agentId: 'claude', kind: 'note', content: NOTE })
    expect(again.id).toBe(first.id)
    expect(again.ts).toBe(T1)
    const { svc, pendingFiles } = relay()
    expect(await svc.prepare('term-1', again.id, 'old-sid', askedAt)).toEqual({ ok: false, reason: 'old-note' })
    expect(pendingFiles()).toEqual([])
  })

  it('a handoff with new words is a new note written during the ask, and the relay takes it', async () => {
    vi.setSystemTime(T1)
    const first = await memoryWrite({ agentId: 'claude', kind: 'note', content: NOTE })
    vi.setSystemTime(T2)
    const askedAt = Date.now()
    const fresh = await memoryWrite({ agentId: 'claude', kind: 'note', content: `${NOTE} Written for ask 2 at ${new Date(T2).toISOString()}.` })
    expect(fresh.id).not.toBe(first.id)
    expect(fresh.ts).toBe(T2)
    const { svc, pendingFiles } = relay()
    expect(await svc.prepare('term-1', fresh.id, 'old-sid', askedAt)).toMatchObject({ ok: true })
    expect(pendingFiles()).toHaveLength(1)
  })
})
