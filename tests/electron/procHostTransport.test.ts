// procHostTransport (src/main/procHostTransport.ts): the only place a proc host is forked. P5 forks it in two roles,
// and the role travels in the fork's argv alone (procHost.procHostRoleFromArgv reads it back), so the argv and the
// serviceName each role gets are what decide which host lowers itself and which one serves console asks. The fork is
// recorded here, never made.

import { describe, it, expect, beforeEach, vi } from 'vitest'

const forks: Array<{ path: string; args: string[]; opts: Record<string, unknown> }> = []

vi.mock('electron', () => ({
  utilityProcess: {
    fork(path: string, args: string[], opts: Record<string, unknown>) {
      forks.push({ path, args, opts })
      return { pid: 4242, postMessage: vi.fn(), on: vi.fn(), kill: vi.fn() }
    },
  },
}))

import { createProcHostTransport } from '../../src/main/procHostTransport'
import { PROC_HOST_ASK_ARG, procHostRoleFromArgv } from '../../src/main/procHost'

beforeEach(() => { forks.length = 0 })

describe('createProcHostTransport forks each role with its own argv and name', () => {
  it('the ask host: the ask argument, which the host reads back as its role, and the name termpolis-proc-ask', () => {
    const t = createProcHostTransport('ask', '/x/procHost.js')
    expect(forks).toEqual([{ path: '/x/procHost.js', args: [PROC_HOST_ASK_ARG], opts: { serviceName: 'termpolis-proc-ask' } }])
    expect(procHostRoleFromArgv(['electron', 'procHost.js', ...forks[0].args])).toBe('ask')
    expect(t.pid).toBe(4242)
  })

  it('the background host: no argument, which the host reads back as background, and the name termpolis-proc', () => {
    createProcHostTransport('background', '/x/procHost.js')
    expect(forks).toEqual([{ path: '/x/procHost.js', args: [], opts: { serviceName: 'termpolis-proc' } }])
    expect(procHostRoleFromArgv(['electron', 'procHost.js', ...forks[0].args])).toBe('background')
  })

  it('a caller that names no role gets the background host (every pre-P5 caller)', () => {
    createProcHostTransport(undefined, '/x/procHost.js')
    expect(forks[0].args).toEqual([])
    expect(forks[0].opts).toEqual({ serviceName: 'termpolis-proc' })
  })
})
