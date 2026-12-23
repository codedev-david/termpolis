// 2.0.0-rc.10 froze ("Not Responding") when the embedding worker missed and Electron's main thread embedded instead. The router runs
// in main on every message sent to an agent, so a worker that misses must cost it the vote, never the window.
import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { _resetEmbedderForTests, _setBackendForTests, setWorkerSpawner } from '../../src/main/localEmbedder'
import { routerClassify, routerLearn } from '../../src/main/routerModel'

const dir = mkdtempSync(join(tmpdir(), 'tp-router-worker-'))
afterEach(() => { _resetEmbedderForTests(); rmSync(dir, { recursive: true, force: true }) })

it('a message is never embedded on the main thread, whatever becomes of the worker', async () => {
  const onMain = vi.fn(async (texts: string[]) => texts.map(() => [1, 0, 0]))
  _setBackendForTests(onMain)
  setWorkerSpawner(() => ({ embed: async (t) => [t.length, 1, 0] }))
  expect((await routerClassify(dir, 'fix the failing test')).cls).not.toBeNull() // the examples are read, and the vote works

  setWorkerSpawner(() => ({ embed: async () => null })) // it crashed
  expect((await routerClassify(dir, 'fix the failing test')).cls).toBeNull()
  setWorkerSpawner(null) // it never started
  expect((await routerClassify(dir, 'fix the failing test')).cls).toBeNull()
  expect(await routerLearn(dir, 'fix the failing test', 'haiku')).toBe(false)
  expect(onMain).not.toHaveBeenCalled()
})
