// When the native Job Object tests (winJob.process.test.ts, and the import-table half of winjobStatic.test.ts)
// must run. They start and end real processes and read the built addon, so they never run on the laptop; on
// Windows CI they must run, and FAIL when the addon is missing, never skip. The gate is GITHUB_ACTIONS, which
// the runner always sets to 'true'; CI is not used, because a workflow step can set CI to anything (or unset it)
// and that must not turn the native tests into a skip.
export function winjobNativeTestsRequired(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): boolean {
  return platform === 'win32' && env.GITHUB_ACTIONS === 'true'
}
