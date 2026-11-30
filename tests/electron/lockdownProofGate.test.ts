import { describe, it, expect } from 'vitest'
import { HAND_RUN_WORKFLOW, LOCKDOWN_OPT_IN, lockdownProofGate } from './lockdownProofGate'

const hosted = { GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted' }

describe('lockdownProofGate: the Constrained Language Mode proof locks down only a GitHub-hosted runner that asked', () => {
  it('runs on a GitHub-hosted Windows runner whose step opted in', () => {
    expect(LOCKDOWN_OPT_IN).toBe('TERMPOLIS_LOCKDOWN_PROOF')
    expect(lockdownProofGate({ ...hosted, TERMPOLIS_LOCKDOWN_PROOF: '1' }, 'win32')).toBe('run')
  })

  it('fails loudly on a GitHub-hosted Windows runner without the opt-in', () => {
    expect(lockdownProofGate(hosted, 'win32')).toBe('refuse')
    expect(lockdownProofGate({ ...hosted, TERMPOLIS_LOCKDOWN_PROOF: 'true' }, 'win32')).toBe('refuse')
    expect(lockdownProofGate({ ...hosted, TERMPOLIS_LOCKDOWN_PROOF: '' }, 'win32')).toBe('refuse')
    // Tests, and the release gate that calls it (a called workflow reports its caller's name).
    expect(lockdownProofGate({ ...hosted, GITHUB_WORKFLOW: 'Tests' }, 'win32')).toBe('refuse')
    expect(lockdownProofGate({ ...hosted, GITHUB_WORKFLOW: 'Release' }, 'win32')).toBe('refuse')
    expect(lockdownProofGate({ ...hosted, GITHUB_WORKFLOW: 'unit run' }, 'win32')).toBe('refuse')
  })

  it('skips in a plain hand-dispatched Unit run, which carries the whole suite and no opt-in, and runs there when opted in', () => {
    expect(HAND_RUN_WORKFLOW).toBe('Unit run')
    expect(lockdownProofGate({ ...hosted, GITHUB_WORKFLOW: 'Unit run' }, 'win32')).toBe('skip')
    expect(lockdownProofGate({ ...hosted, GITHUB_WORKFLOW: 'Unit run', TERMPOLIS_LOCKDOWN_PROOF: '1' }, 'win32')).toBe('run')
  })

  it('never touches a developer machine, even one that sets the opt-in', () => {
    expect(lockdownProofGate({}, 'win32')).toBe('skip')
    expect(lockdownProofGate({ TERMPOLIS_LOCKDOWN_PROOF: '1' }, 'win32')).toBe('skip')
    expect(lockdownProofGate({ RUNNER_ENVIRONMENT: 'github-hosted', TERMPOLIS_LOCKDOWN_PROOF: '1' }, 'win32')).toBe('skip')
    expect(lockdownProofGate({ GITHUB_ACTIONS: '1', RUNNER_ENVIRONMENT: 'github-hosted', TERMPOLIS_LOCKDOWN_PROOF: '1' }, 'win32')).toBe('skip')
  })

  it('never touches a self-hosted runner, or one that does not say what it is', () => {
    expect(lockdownProofGate({ GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'self-hosted', TERMPOLIS_LOCKDOWN_PROOF: '1' }, 'win32')).toBe('skip')
    expect(lockdownProofGate({ GITHUB_ACTIONS: 'true', TERMPOLIS_LOCKDOWN_PROOF: '1' }, 'win32')).toBe('skip')
  })

  it('skips on macOS and Linux, where there is no Windows PowerShell to lock', () => {
    expect(lockdownProofGate({ ...hosted, TERMPOLIS_LOCKDOWN_PROOF: '1' }, 'darwin')).toBe('skip')
    expect(lockdownProofGate({ ...hosted, TERMPOLIS_LOCKDOWN_PROOF: '1' }, 'linux')).toBe('skip')
  })
})
