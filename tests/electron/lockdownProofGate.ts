// Whether the Constrained Language Mode proof (stuckProcessesLockdownProof.test.ts) may lock this machine down.
//
// The proof sets the machine's __PSLockdownPolicy, which puts EVERY PowerShell that starts while it is set into
// Constrained Language Mode. On a developer's PC that would lock down their own shells, so it runs only on a
// GitHub-hosted runner (a throwaway VM) and only when the workflow step that runs it alone says so:
//
//   * 'run'    Windows, GitHub Actions, a GitHub-hosted runner, and TERMPOLIS_LOCKDOWN_PROOF=1;
//   * 'refuse' the same runner without the opt-in, in Tests or the release gate (which runs Tests): the file is in a
//              run that was not meant to carry it (it must run in its own vitest process, see test.yml), so it fails
//              loudly instead of passing silently;
//   * 'skip'   anywhere else: a developer's machine (with or without the opt-in), a self-hosted runner, macOS, Linux,
//              and the hand-dispatched Unit run workflow without the opt-in, so a plain whole-suite dispatch there
//              never fails by design (it proves nothing about lockdown either; Tests does).

export const LOCKDOWN_OPT_IN = 'TERMPOLIS_LOCKDOWN_PROOF'
/** The hand-dispatched workflow (unit-run.yml), which carries every test file and sets no opt-in. */
export const HAND_RUN_WORKFLOW = 'Unit run'

export type LockdownGate = 'run' | 'refuse' | 'skip'

export function lockdownProofGate(env: Record<string, string | undefined>, platform: string): LockdownGate {
  if (platform !== 'win32' || env.GITHUB_ACTIONS !== 'true' || env.RUNNER_ENVIRONMENT !== 'github-hosted') return 'skip'
  if (env[LOCKDOWN_OPT_IN] === '1') return 'run'
  return env.GITHUB_WORKFLOW === HAND_RUN_WORKFLOW ? 'skip' : 'refuse'
}

/** What the proof prints when it skips, so a skipped proof can never be read as one that ran. Null when it does not skip. */
export function lockdownSkipNote(env: Record<string, string | undefined>, platform: string): string | null {
  if (lockdownProofGate(env, platform) !== 'skip') return null
  if (platform === 'win32' && env.GITHUB_ACTIONS === 'true' && env.RUNNER_ENVIRONMENT === 'github-hosted') {
    return 'lockdown proof skipped: Unit run without opt-in'
  }
  return 'lockdown proof skipped: not a GitHub-hosted Windows runner'
}
