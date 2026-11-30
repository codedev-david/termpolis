import { existsSync } from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import {
  HAND_RUN_REF,
  HAND_RUN_WORKFLOW_FILE,
  LOCKDOWN_OPT_IN,
  REG_NOT_FOUND,
  lockdownProofGate,
  lockdownSkipNote,
  regPolicyState,
} from './lockdownProofGate'

const hosted = { GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted' }
/** What a hand-dispatched Unit run sets: its own workflow file, and the dispatch event. */
const UNIT = {
  ...hosted,
  GITHUB_WORKFLOW_REF: 'codedev-david/termpolis/.github/workflows/unit-run.yml@refs/heads/main',
  GITHUB_EVENT_NAME: 'workflow_dispatch',
}

describe('lockdownProofGate: the Constrained Language Mode proof locks down only a GitHub-hosted runner that asked', () => {
  it('runs on a GitHub-hosted Windows runner whose step opted in', () => {
    expect(LOCKDOWN_OPT_IN).toBe('TERMPOLIS_LOCKDOWN_PROOF')
    expect(lockdownProofGate({ ...hosted, TERMPOLIS_LOCKDOWN_PROOF: '1' }, 'win32')).toBe('run')
    expect(lockdownProofGate({ ...UNIT, TERMPOLIS_LOCKDOWN_PROOF: '1' }, 'win32')).toBe('run')
  })

  it('fails loudly on a GitHub-hosted Windows runner without the opt-in', () => {
    expect(lockdownProofGate(hosted, 'win32')).toBe('refuse')
    for (const v of ['true', '', '0', ' 1', '1 ', 'yes']) expect(lockdownProofGate({ ...hosted, TERMPOLIS_LOCKDOWN_PROOF: v }, 'win32'), v).toBe('refuse')
    // Tests, and the release gate that calls it (a called workflow reports its caller's file).
    const tests = { ...hosted, GITHUB_WORKFLOW: 'Tests', GITHUB_WORKFLOW_REF: 'codedev-david/termpolis/.github/workflows/test.yml@refs/heads/main' }
    expect(lockdownProofGate({ ...tests, GITHUB_EVENT_NAME: 'push' }, 'win32')).toBe('refuse')
    expect(lockdownProofGate({ ...tests, GITHUB_EVENT_NAME: 'workflow_dispatch' }, 'win32')).toBe('refuse')
    expect(lockdownProofGate({ ...hosted, GITHUB_WORKFLOW_REF: 'codedev-david/termpolis/.github/workflows/release.yml@refs/tags/v1.63.3', GITHUB_EVENT_NAME: 'push' }, 'win32')).toBe('refuse')
  })

  it('skips only in a hand-dispatched run of unit-run.yml that set no opt-in at all', () => {
    expect(HAND_RUN_WORKFLOW_FILE).toBe('.github/workflows/unit-run.yml')
    expect(lockdownProofGate(UNIT, 'win32')).toBe('skip')
    expect(lockdownProofGate({ ...UNIT, GITHUB_WORKFLOW_REF: 'someone/fork/.github/workflows/unit-run.yml@refs/pull/9/merge' }, 'win32')).toBe('skip')
  })

  it('refuses anything that only looks like the hand-dispatched run', () => {
    const refuse = (env: Record<string, string | undefined>, why: string): void => {
      expect(lockdownProofGate(env, 'win32'), why).toBe('refuse')
    }
    refuse({ ...UNIT, GITHUB_EVENT_NAME: 'push' }, 'a push')
    refuse({ ...UNIT, GITHUB_EVENT_NAME: 'workflow_call' }, 'a call')
    refuse({ ...UNIT, GITHUB_EVENT_NAME: undefined }, 'no event')
    for (const v of ['', '0', 'true', 'false', ' ']) refuse({ ...UNIT, TERMPOLIS_LOCKDOWN_PROOF: v }, `opt-in ${JSON.stringify(v)}`)
    for (const ref of [
      'o/r/x/.github/workflows/unit-run.yml@refs/heads/main',
      'o/r/.github/workflows/unit-run.yml.bak@refs/heads/main',
      'o/r/.github/workflows/unit-run.yaml@refs/heads/main',
      'o/r/.github/workflows/my-unit-run.yml@refs/heads/main',
      'o/r/.github/workflows/unit-run.yml',
      '/.github/workflows/unit-run.yml@refs/heads/main',
      'o/.github/workflows/unit-run.yml@refs/heads/main',
      ' o/r/.github/workflows/unit-run.yml@refs/heads/main',
      '',
    ]) {
      refuse({ ...UNIT, GITHUB_WORKFLOW_REF: ref }, ref)
    }
    refuse({ ...UNIT, GITHUB_WORKFLOW_REF: undefined }, 'no workflow ref')
    // The workflow's name alone is not enough: any workflow can call itself "Unit run".
    refuse({ ...hosted, GITHUB_WORKFLOW: 'Unit run', GITHUB_EVENT_NAME: 'workflow_dispatch' }, 'the name alone')
  })

  it('says why it skipped, and says nothing when it runs or refuses', () => {
    expect(lockdownSkipNote(UNIT, 'win32')).toBe('lockdown proof skipped: Unit run without opt-in')
    expect(lockdownSkipNote({}, 'win32')).toBe('lockdown proof skipped: not a GitHub-hosted Windows runner')
    expect(lockdownSkipNote(UNIT, 'linux')).toBe('lockdown proof skipped: not a GitHub-hosted Windows runner')
    expect(lockdownSkipNote({ ...UNIT, TERMPOLIS_LOCKDOWN_PROOF: '1' }, 'win32')).toBeNull()
    expect(lockdownSkipNote({ ...UNIT, TERMPOLIS_LOCKDOWN_PROOF: '' }, 'win32')).toBeNull()
    expect(lockdownSkipNote(hosted, 'win32')).toBeNull()
  })

  // unit-run.yml lives on main only; a release branch's tests are dispatched through main's copy. So the file is pinned
  // where it is checked out, and the pattern against the running workflow wherever unit-run.yml runs the tests: moving
  // or renaming the workflow fails here instead of quietly turning the skip into a refusal.
  it('names the hand-dispatched workflow by the file it runs from', () => {
    expect(HAND_RUN_REF.test(`codedev-david/termpolis/${HAND_RUN_WORKFLOW_FILE}@refs/heads/main`)).toBe(true)
    let checked = 0
    if (existsSync(path.join(process.cwd(), HAND_RUN_WORKFLOW_FILE))) checked++
    const ref = process.env.GITHUB_WORKFLOW_REF ?? ''
    if (ref.includes('/.github/workflows/unit-run.yml@')) {
      expect(HAND_RUN_REF.test(ref)).toBe(true)
      expect(process.env.GITHUB_EVENT_NAME).toBe('workflow_dispatch')
      checked++
    }
    console.log(`[lockdown-gate] the Unit run workflow was checked ${checked} way(s)${checked ? '' : ': no unit-run.yml here and not run by it'}`)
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

// R4 (Codex R3 MED): after the proof, the policy counts as gone only when reg query says, in its own words, that there is
// no such value. A query that failed for any other reason (access, a missing reg.exe) proves nothing.
describe('regPolicyState: is the lockdown policy still set?', () => {
  it('is present when reg query found it', () => {
    const out = '\r\nHKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment\r\n    __PSLockdownPolicy    REG_SZ    4\r\n\r\n'
    expect(regPolicyState({ failed: false, stdout: out, stderr: '' })).toBe('present')
  })

  it('is absent only when reg query failed saying the value is not there', () => {
    expect(REG_NOT_FOUND).toBe('unable to find the specified registry key or value')
    const msg = 'ERROR: The system was unable to find the specified registry key or value.\r\n'
    expect(regPolicyState({ failed: true, stdout: '', stderr: msg })).toBe('absent')
    expect(regPolicyState({ failed: true, stdout: msg, stderr: '' })).toBe('absent')
    expect(regPolicyState({ failed: true, stdout: '', stderr: msg.toUpperCase() })).toBe('absent')
  })

  it('is unknown when reg query failed for any other reason', () => {
    for (const stderr of ['ERROR: Access is denied.\r\n', '', 'spawn reg.exe ENOENT', 'ERROR: Invalid syntax.\r\nType "REG QUERY /?" for usage.\r\n']) {
      expect(regPolicyState({ failed: true, stdout: '', stderr }), stderr).toBe('unknown')
    }
    // Saying it found nothing is not a failure: exit 0 means the value is there.
    expect(regPolicyState({ failed: false, stdout: msg(), stderr: '' })).toBe('present')
  })
})

function msg(): string {
  return 'ERROR: The system was unable to find the specified registry key or value.'
}
