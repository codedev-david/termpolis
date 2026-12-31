// Finds and runs the person's own AWS CLI for the cloud layer (cloudRun.ts): only a command awsCommands.ts made.
import { commandOnPath } from '../../binPath'
import { isListed, type AwsCommand } from './awsCommands'
import { createCloudRunner, type CloudProgram, type CloudRunDeps, type CloudRunner } from './cloudRun'

/** Where `aws` is, looked for only in the PATH folders fixed on disk and never in `cwd`. On Windows only aws.exe, which
 *  version 2 installs: a .cmd file would need a shell. */
export async function findAws(env: Readonly<Record<string, string | undefined>>, platform: NodeJS.Platform, runnable: (file: string) => Promise<unknown>, cwd?: string): Promise<CloudProgram | null> {
  const bin = await commandOnPath('aws', env, platform, runnable, cwd)
  return bin ? { bin, args: [] } : null
}

export const createAwsRunner = (deps: CloudRunDeps): CloudRunner<AwsCommand> => createCloudRunner(deps, {
  isListed,
  env: { AWS_PAGER: '', AWS_CLI_AUTO_PROMPT: 'off' },
  words: [
    [/Unknown options|Invalid choice/i, 'too-old'],
    // Before 'not-found': a missing sign-in "does not exist" too.
    [/Unable to locate credentials|SSO Token|SSO session|Token has expired|Token for .* does not exist|ExpiredToken|InvalidClientTokenId|UnrecognizedClient|AuthFailure|SignatureDoesNotMatch/i, 'signed-out'],
    [/AccessDenied|UnauthorizedOperation|not authorized|AuthorizationError|ForbiddenException/i, 'no-access'],
    [/does not exist|not ?found|could not be found/i, 'not-found'],
    [/Throttl|TooManyRequests|Rate exceeded|RequestLimitExceeded/i, 'busy'],
  ],
})
