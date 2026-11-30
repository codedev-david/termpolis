// The scan's default runner on main (PORT163, bringing 1.63.3's Cancel onto main).
//
// On release/1.63.x a scan's Cancel reached its commands through an abort signal that the proc client honoured for
// any exec. Main's proc client honours a signal only for a `tree` run: the host ends the run's whole tree and then
// answers it cancelled (procClient's "cancelling a tree exec" tests). So the scan's default runner asks for a tree
// run whenever it has a signal, and runs a command exactly as before when it has none.
import { describe, it, expect, vi, beforeEach } from 'vitest'

const H = vi.hoisted(() => ({ exec: vi.fn() }))
vi.mock('../../src/main/procClient', () => ({ execCaptureOffThread: H.exec }))

import { scanRunner, takeProcessSnapshot } from '../../src/main/stuckProcesses'

describe('the scan\'s default runner (PORT163): a cancellable scan runs its commands as tree runs', () => {
  beforeEach(() => {
    H.exec.mockReset()
    H.exec.mockResolvedValue({ stdout: 'out', stderr: '' })
  })

  it('with a signal, asks the proc client for a tree run with that signal, and leaves the caller\'s options alone', async () => {
    const ctl = new AbortController()
    const opts = { timeout: 5, maxBuffer: 7 }
    await expect(scanRunner('ps', ['-A'], opts, ctl.signal)).resolves.toEqual({ stdout: 'out', stderr: '' })
    expect(H.exec.mock.calls).toEqual([['ps', ['-A'], { timeout: 5, maxBuffer: 7, tree: true }, ctl.signal]])
    expect(opts).toEqual({ timeout: 5, maxBuffer: 7 })
  })

  it('without a signal, runs the command as before: no tree and no signal', async () => {
    await scanRunner('ps', ['-A'], { timeout: 5 })
    expect(H.exec.mock.calls).toEqual([['ps', ['-A'], { timeout: 5 }]])
  })

  it('is the runner a scan uses when it is given none: every command gets the tree and the scan\'s signal', async () => {
    H.exec.mockResolvedValue({ stdout: '', stderr: '', error: { message: 'no ps here' } })
    const ctl = new AbortController()
    await expect(takeProcessSnapshot({ platform: 'linux', signal: ctl.signal })).rejects.toThrow('Could not list processes: no ps here')
    expect(H.exec).toHaveBeenCalledTimes(3)
    for (const call of H.exec.mock.calls) {
      expect(call[2]).toMatchObject({ tree: true })
      expect(call[3]).toBe(ctl.signal)
    }
  })
})
