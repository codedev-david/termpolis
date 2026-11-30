// Whether the Constrained Language Mode proof (stuckProcessesLockdownProof.test.ts) may lock this machine down.
//
// The proof sets the machine's __PSLockdownPolicy, which puts EVERY PowerShell that starts while it is set into
// Constrained Language Mode. On a developer's PC that would lock down their own shells, so it runs only on a
// GitHub-hosted runner (a throwaway VM) and only when the workflow step that runs it alone says so:
//
//   * 'run'    Windows, GitHub Actions, a GitHub-hosted runner, and TERMPOLIS_LOCKDOWN_PROOF=1;
//   * 'refuse' the same runner without the opt-in: the file is in a run that was not meant to carry it (it must run
//              in its own vitest process, see test.yml), so it fails loudly instead of passing silently;
//   * 'skip'   anywhere else: a developer's machine (with or without the opt-in), a self-hosted runner, macOS, Linux.

export const LOCKDOWN_OPT_IN = 'TERMPOLIS_LOCKDOWN_PROOF'

export type LockdownGate = 'run' | 'refuse' | 'skip'

export function lockdownProofGate(env: Record<string, string | undefined>, platform: string): LockdownGate {
  if (platform !== 'win32' || env.GITHUB_ACTIONS !== 'true' || env.RUNNER_ENVIRONMENT !== 'github-hosted') return 'skip'
  return env[LOCKDOWN_OPT_IN] === '1' ? 'run' : 'refuse'
}
