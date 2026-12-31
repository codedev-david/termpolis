// Finds and runs the person's own Azure CLI for the cloud layer. Only a command azCommands.ts made is run; it runs in the
// background host (procClient.ts), without a shell, outside the project folder, and its own words are never passed on:
// they can hold account names and ids.
import { win32 } from 'node:path'
import { commandOnPath, fixedDirs } from '../../binPath'
import type { ProcOptions } from '../../procHost'
import type { ProcOutcome } from '../../procClient'
import { isListed, type AzCommand } from './azCommands'

export type CloudErrorKind = 'not-installed' | 'signed-out' | 'no-access' | 'not-found' | 'busy' | 'timeout' | 'cancelled' | 'too-much' | 'bad-output' | 'failed'
export class CloudError extends Error {
  constructor(readonly kind: CloudErrorKind, message: string = kind) {
    super(message)
    this.name = 'CloudError'
  }
}

export interface AzProgram { bin: string; args: string[] }

/** Where `az` is, looked for only in the PATH folders fixed on disk and never in `cwd`. On Windows it is a .cmd file, which
 *  needs a shell to read its arguments, so the Python program it would start is started directly; without it, null. */
export async function findAz(env: Readonly<Record<string, string | undefined>>, platform: NodeJS.Platform, runnable: (file: string) => Promise<unknown>, cwd?: string): Promise<AzProgram | null> {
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

export interface AzRunDeps {
  find: () => Promise<AzProgram | null>
  exec: (bin: string, args: string[], opts: ProcOptions, signal?: AbortSignal) => Promise<ProcOutcome>
  /** A folder of Termpolis's own, never the project. */
  cwd: () => string
}
export interface AzRunner { run(cmd: AzCommand, signal?: AbortSignal): Promise<unknown> }

const TIMEOUT_MS = 60_000
const MAX_OUTPUT = 2 * 1024 * 1024
const AT_ONCE = 3
const ENV = { AZURE_CORE_COLLECT_TELEMETRY: 'no', AZURE_EXTENSION_USE_DYNAMIC_INSTALL: 'no', AZURE_CORE_NO_COLOR: 'yes', AZURE_CORE_LOGIN_EXPERIENCE_V2: 'off' }

/** What went wrong, from the exit and from the CLI's own words, which go no further than this. */
function kindOf(out: ProcOutcome): CloudErrorKind {
  const code = out.error?.code
  if (code === 'ENOENT') return 'not-installed'
  if (code === 'ABORT_ERR') return 'cancelled'
  if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return 'too-much'
  if (out.error?.killed) return 'timeout'
  const said = out.stderr
  if (/az login|AADSTS\d|InteractionRequired/i.test(said)) return 'signed-out'
  if (/AuthorizationFailed|Forbidden|InsufficientAccess|does not have authorization/i.test(said)) return 'no-access'
  if (/NotFound|could not be found|Not Found/i.test(said)) return 'not-found'
  if (/TooManyRequests|Too Many Requests/i.test(said)) return 'busy'
  return 'failed'
}

export function createAzRunner(deps: AzRunDeps): AzRunner {
  let running = 0
  const waiting: (() => void)[] = []
  const turn = async (): Promise<void> => {
    if (running >= AT_ONCE) await new Promise<void>((go) => waiting.push(go))
    else running++
  }
  // A finished command hands its place straight to the next one, so the count never passes the limit.
  const done = (): void => { const next = waiting.shift(); if (next) next(); else running-- }

  return {
    async run(cmd, signal) {
      if (!isListed(cmd)) throw new Error('That command is not on the list Lumopolis may run')
      await turn()
      try {
        if (signal?.aborted) throw new CloudError('cancelled')
        const az = await deps.find()
        if (!az) throw new CloudError('not-installed')
        const out = await deps
          .exec(az.bin, [...az.args, ...cmd.args], { cwd: deps.cwd(), timeout: TIMEOUT_MS, maxBuffer: MAX_OUTPUT, tree: true, addEnv: ENV }, signal)
          .catch(() => { throw new CloudError('failed') })
        if (out.error) throw new CloudError(kindOf(out))
        try { return JSON.parse(out.stdout) as unknown } catch { throw new CloudError('bad-output') }
      } finally {
        done()
      }
    },
  }
}
