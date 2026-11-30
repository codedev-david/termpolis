// Whether the Constrained Language Mode proof (stuckProcessesLockdownProof.test.ts) may lock this machine down.
//
// The proof sets the machine's __PSLockdownPolicy, which puts EVERY PowerShell that starts while it is set into
// Constrained Language Mode. On a developer's PC that would lock down their own shells, so it runs only on a
// GitHub-hosted runner (a throwaway VM) and only when the workflow step that runs it alone says so:
//
//   * 'run'    Windows, GitHub Actions, a GitHub-hosted runner, and TERMPOLIS_LOCKDOWN_PROOF=1;
//   * 'refuse' the same runner otherwise, in Tests or the release gate (which runs Tests), or with the opt-in set to
//              anything but 1: the file is in a run that was not meant to carry it (it must run in its own vitest
//              process, see test.yml), so it fails loudly instead of passing silently;
//   * 'skip'   anywhere else: a developer's machine (with or without the opt-in), a self-hosted runner, macOS, Linux,
//              and a hand-dispatched run of the Unit run workflow (unit-run.yml) that set no opt-in at all, so a plain
//              whole-suite dispatch there never fails by design (it proves nothing about lockdown either; Tests does).
//              That run is told by the workflow file GitHub says it runs (GITHUB_WORKFLOW_REF) and the dispatch event,
//              never by the workflow's name, which any workflow can take.

export const LOCKDOWN_OPT_IN = 'TERMPOLIS_LOCKDOWN_PROOF'
/** The hand-dispatched workflow, which carries every test file and sets no opt-in. It lives on main only. */
export const HAND_RUN_WORKFLOW_FILE = '.github/workflows/unit-run.yml'
/** GITHUB_WORKFLOW_REF of a run of that file: `<owner>/<repo>/.github/workflows/unit-run.yml@<ref>`. */
export const HAND_RUN_REF = /^[\w.-]+\/[\w.-]+\/\.github\/workflows\/unit-run\.yml@/

export type LockdownGate = 'run' | 'refuse' | 'skip'

const hostedWindows = (env: Record<string, string | undefined>, platform: string): boolean =>
  platform === 'win32' && env.GITHUB_ACTIONS === 'true' && env.RUNNER_ENVIRONMENT === 'github-hosted'

export function lockdownProofGate(env: Record<string, string | undefined>, platform: string): LockdownGate {
  if (!hostedWindows(env, platform)) return 'skip'
  if (env[LOCKDOWN_OPT_IN] === '1') return 'run'
  const handRun =
    HAND_RUN_REF.test(env.GITHUB_WORKFLOW_REF ?? '') && env.GITHUB_EVENT_NAME === 'workflow_dispatch' && env[LOCKDOWN_OPT_IN] === undefined
  return handRun ? 'skip' : 'refuse'
}

/** What the proof prints when it skips, so a skipped proof can never be read as one that ran. Null when it does not skip. */
export function lockdownSkipNote(env: Record<string, string | undefined>, platform: string): string | null {
  if (lockdownProofGate(env, platform) !== 'skip') return null
  if (hostedWindows(env, platform)) return 'lockdown proof skipped: Unit run without opt-in'
  return 'lockdown proof skipped: not a GitHub-hosted Windows runner'
}

/** reg.exe's own words for a value that is not there ("ERROR: The system was unable to find ..."). */
export const REG_NOT_FOUND = 'unable to find the specified registry key or value'

/**
 * Whether `reg query` of the lockdown policy says it is still set. A query that succeeded found it; one that failed is
 * 'absent' only when reg said, in its own words, that there is no such value. Any other failure (access denied, no
 * reg.exe, a syntax error) proves nothing and is 'unknown', which the proof treats as still set.
 */
export function regPolicyState(r: { failed: boolean; stdout: string; stderr: string }): 'present' | 'absent' | 'unknown' {
  if (!r.failed) return 'present'
  return `${r.stdout}\n${r.stderr}`.toLowerCase().includes(REG_NOT_FOUND) ? 'absent' : 'unknown'
}
