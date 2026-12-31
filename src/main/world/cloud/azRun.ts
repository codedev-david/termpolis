// Finds and runs the person's own Azure CLI for the cloud layer (cloudRun.ts): only a command azCommands.ts made.
import { win32 } from 'node:path'
import { commandOnPath, fixedDirs } from '../../binPath'
import { isListed, type AzCommand } from './azCommands'
import { createCloudRunner, type CloudProgram, type CloudRunDeps, type CloudRunner } from './cloudRun'

/** Where `az` is, looked for only in the PATH folders fixed on disk and never in `cwd`. On Windows it is a .cmd file, which
 *  needs a shell to read its arguments, so the Python program it would start is started directly; without it, null. */
export async function findAz(env: Readonly<Record<string, string | undefined>>, platform: NodeJS.Platform, runnable: (file: string) => Promise<unknown>, cwd?: string): Promise<CloudProgram | null> {
  if (platform !== 'win32') {
    const bin = await commandOnPath('az', env, platform, runnable, cwd)
    return bin ? { bin, args: [] } : null
  }
  const there = (f: string): Promise<boolean> => runnable(f).then(() => true, () => false)
  for (const dir of fixedDirs(env, true, cwd)) {
    if (!(await there(win32.join(dir, 'az.cmd')))) continue
    const python = win32.join(dir, '..', 'python.exe')
    if (await there(python)) return { bin: python, args: ['-IBm', 'azure.cli'] }
  }
  return null
}

export const createAzRunner = (deps: CloudRunDeps): CloudRunner<AzCommand> => createCloudRunner(deps, {
  isListed,
  env: { AZURE_CORE_COLLECT_TELEMETRY: 'no', AZURE_EXTENSION_USE_DYNAMIC_INSTALL: 'no', AZURE_CORE_NO_COLOR: 'yes', AZURE_CORE_LOGIN_EXPERIENCE_V2: 'off' },
  words: [
    [/az login|AADSTS\d|InteractionRequired/i, 'signed-out'],
    [/AuthorizationFailed|Forbidden|InsufficientAccess|does not have authorization/i, 'no-access'],
    [/NotFound|could not be found|Not Found/i, 'not-found'],
    [/TooManyRequests|Too Many Requests/i, 'busy'],
  ],
})
