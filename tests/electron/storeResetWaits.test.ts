// OF-1: a store test's teardown removed its temp folder while a write the store had put on the thread pool was still
// landing in it (ENOTEMPTY in fs.rmSync, run 46600268786, primerOrderStore on Ubuntu). Each test here holds the store's
// own write mid-flight, resets the store, and checks the reset resolves only once that write is on disk, so a folder
// removed after the reset stays removed.
import { afterEach, beforeEach, describe as describeOnce, expect, it, vi } from 'vitest'
// SOAK (FLAKES R13b, not for main): the chosen describe runs 50 times; a describe inside it runs once per copy.
let inSoak = false
const describe = (name: string, fn: () => void): void => {
  if (inSoak || !(true)) {
    describeOnce(name, fn)
    return
  }
  for (let k = 0; k < 50; k++) {
    describeOnce(`${name} #${k}`, () => {
      inSoak = true
      try { fn() } finally { inSoak = false }
    })
  }
}
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

// The memory audit appends through fs/promises on the thread pool: one gate in front of those appends. Each append that
// starts also wakes whoever waits for it (appendStarted): the wait is on that signal, never on a count of loop turns.
// Before its first append the audit stats its file for real on the thread pool (memoryAudit.ts), and under v8 coverage on
// Ubuntu that stat outlasted 200 turns (FLAKES R13b, run 46814807798).
const audit = vi.hoisted(() => ({
  gate: null as Promise<void> | null, started: 0,
  waiters: [] as Array<{ n: number; wake: () => void }>,
}))
vi.mock('fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('fs/promises')>()
  return {
    ...real,
    appendFile: async (...a: Parameters<typeof real.appendFile>): Promise<void> => {
      audit.started++
      for (const w of audit.waiters.filter((x) => audit.started >= x.n)) {
        audit.waiters.splice(audit.waiters.indexOf(w), 1)
        w.wake()
      }
      if (audit.gate) await audit.gate
      return real.appendFile(...a)
    },
  }
})
vi.mock('../../src/main/telemetry', () => ({ recordSwarmError: vi.fn() }))

import { _resetForTests, _setEmbeddingsAvailable, initSwarmMemory, memoryWrite } from '../../src/main/swarmMemory'
import { correctMemory, initMemoryCorrections, resetMemoryCorrections } from '../../src/main/memoryCorrectionStore'
import { offMainFiles } from '../../src/main/offMainFiles'

let tmp = ''
const releases: Array<() => void> = []
const hold = (): Promise<void> => new Promise<void>((r) => releases.push(r))

/** Whether `p` has settled after a few turns of the event loop. Used only to say a reset has NOT ended while its write is
 *  held, and a few turns are enough for that: a reset that does not wait for the held write ends with no file work of its
 *  own in between (it answers at once, or after the pending queue it no longer tracks), in microtasks and a turn or two. */
const settled = async (p: Promise<unknown>): Promise<boolean> => {
  let done = false
  void p.then(() => { done = true })
  for (let i = 0; i < 5; i++) await new Promise<void>((r) => setImmediate(r))
  return done
}

/** Resolves once `n` audit appends have started, on the append's own signal (see the fs/promises mock). Only the test
 *  timeout bounds the wait. */
const appendStarted = (n: number): Promise<void> => new Promise<void>((wake) => {
  if (audit.started >= n) wake()
  else audit.waiters.push({ n, wake })
})

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'store-reset-'))
  audit.gate = null
  audit.started = 0
  audit.waiters.length = 0
})

afterEach(async () => {
  for (const r of releases.splice(0)) r() // a failed test must not leave a write held
  audit.gate = null
  vi.restoreAllMocks()
  await offMainFiles.idle()
  await _resetForTests()
  await resetMemoryCorrections()
  fs.rmSync(tmp, { recursive: true, force: true })
})

describe('a store reset waits for the write it still has on the thread pool', () => {
  it('the correction store: the correction asked for just before the reset is on disk when it resolves, and nothing lands after the folder is removed', async () => {
    const real = fs.promises.appendFile.bind(fs.promises)
    let started = 0
    let startedOne: () => void = () => {}
    const first = new Promise<void>((r) => { startedOne = r })
    const gate = hold()
    vi.spyOn(fs.promises, 'appendFile').mockImplementation(async (...a: Parameters<typeof fs.promises.appendFile>) => {
      started++
      startedOne()
      await gate
      return real(...a)
    })
    initMemoryCorrections(tmp)
    expect(correctMemory({ id: 'm1', kind: 'demote', reason: 'it broke a fix', by: 'user' }).ok).toBe(true)
    await first // the append is on the thread pool now: on its own signal, not a count of loop turns
    expect(started).toBe(1)
    const closing = Promise.resolve(resetMemoryCorrections())
    expect(await settled(closing)).toBe(false)
    releases.shift()!()
    await closing
    expect(fs.readFileSync(path.join(tmp, 'memory-corrections.jsonl'), 'utf8')).toContain('"m1"')
    fs.rmSync(tmp, { recursive: true, force: true })
    await offMainFiles.idle()
    expect(fs.existsSync(tmp)).toBe(false)
  })

  it('the memory store: the audit line of a write asked for just before the reset is on disk when it resolves, and nothing lands after the folder is removed', async () => {
    initSwarmMemory(tmp)
    _setEmbeddingsAvailable(false)
    await offMainFiles.idle()
    audit.gate = hold()
    const before = audit.started
    await memoryWrite({ agentId: 'a', kind: 'decision', content: 'keep the audit line of this decision' })
    await appendStarted(before + 1) // its audit append is on the thread pool now: on its own signal, not a count of loop turns
    expect(audit.started).toBeGreaterThan(before)
    const closing = Promise.resolve(_resetForTests())
    expect(await settled(closing)).toBe(false)
    releases.shift()!()
    await closing
    expect(fs.readFileSync(path.join(tmp, 'memory-audit.jsonl'), 'utf8')).toContain('"write"')
    fs.rmSync(tmp, { recursive: true, force: true })
    await offMainFiles.idle()
    expect(fs.existsSync(tmp)).toBe(false)
  })
})
