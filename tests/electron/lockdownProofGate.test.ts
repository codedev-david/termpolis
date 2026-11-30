import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import { HAND_RUN_WORKFLOW, LOCKDOWN_OPT_IN, lockdownProofGate, lockdownSkipNote } from './lockdownProofGate'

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

  it('says why it skipped, and says nothing when it runs or refuses', () => {
    expect(lockdownSkipNote({ ...hosted, GITHUB_WORKFLOW: 'Unit run' }, 'win32')).toBe('lockdown proof skipped: Unit run without opt-in')
    expect(lockdownSkipNote({}, 'win32')).toBe('lockdown proof skipped: not a GitHub-hosted Windows runner')
    expect(lockdownSkipNote({ ...hosted, GITHUB_WORKFLOW: 'Unit run' }, 'linux')).toBe('lockdown proof skipped: not a GitHub-hosted Windows runner')
    expect(lockdownSkipNote({ ...hosted, GITHUB_WORKFLOW: 'Unit run', TERMPOLIS_LOCKDOWN_PROOF: '1' }, 'win32')).toBeNull()
    expect(lockdownSkipNote({ ...hosted, GITHUB_WORKFLOW: 'Tests' }, 'win32')).toBeNull()
  })

  // unit-run.yml lives on main only; a release branch's tests are dispatched through main's copy. So the name is
  // pinned against the file where it is checked out, and against the running workflow wherever unit-run.yml runs
  // the tests: renaming the workflow fails here instead of quietly turning the skip into a refusal.
  it('names the hand-dispatched workflow exactly as unit-run.yml does', () => {
    const file = path.join(process.cwd(), '.github', 'workflows', 'unit-run.yml')
    let checked = 0
    if (existsSync(file)) {
      expect(/^name:\s*['"]?(.+?)['"]?\s*$/m.exec(readFileSync(file, 'utf8'))?.[1]).toBe(HAND_RUN_WORKFLOW)
      checked++
    }
    if ((process.env.GITHUB_WORKFLOW_REF ?? '').includes('/.github/workflows/unit-run.yml@')) {
      expect(process.env.GITHUB_WORKFLOW).toBe(HAND_RUN_WORKFLOW)
      checked++
    }
    console.log(`[lockdown-gate] the Unit run name was checked ${checked} way(s)${checked ? '' : ': no unit-run.yml here and not run by it'}`)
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
