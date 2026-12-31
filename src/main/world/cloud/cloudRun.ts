// Runs one command of the person's own cloud CLI for the cloud layer. Only a command the cloud's closed list made is run; it
// runs in the background host (procClient.ts), without a shell, outside the project folder, and its own words are never
// passed on: they can hold account names and ids.
import type { ProcOptions } from '../../procHost'
import type { ProcOutcome } from '../../procClient'

export type CloudErrorKind = 'not-installed' | 'too-old' | 'signed-out' | 'no-access' | 'not-found' | 'busy' | 'timeout' | 'cancelled' | 'too-much' | 'bad-output' | 'failed'
export class CloudError extends Error {
  constructor(readonly kind: CloudErrorKind, message: string = kind) {
    super(message)
    this.name = 'CloudError'
  }
}

/** `plain`: it prints words, not JSON. */
export interface CloudCommand { readonly id: string; readonly args: readonly string[]; readonly plain?: true }
export interface CloudProgram { bin: string; args: string[] }
export interface CloudRunDeps {
  find: () => Promise<CloudProgram | null>
  exec: (bin: string, args: string[], opts: ProcOptions, signal?: AbortSignal) => Promise<ProcOutcome>
  /** A folder of Termpolis's own, never the project. */
  cwd: () => string
}
/** What makes one cloud's CLI its own: its closed list, its settings, and the kinds its error words stand for, first match first. */
export interface CloudCli<C extends CloudCommand> {
  isListed: (c: C) => boolean
  env: Record<string, string>
  words: readonly (readonly [RegExp, CloudErrorKind])[]
}
export interface CloudRunner<C extends CloudCommand = CloudCommand> { run(cmd: C, signal?: AbortSignal): Promise<unknown> }

const TIMEOUT_MS = 60_000
const MAX_OUTPUT = 2 * 1024 * 1024
const AT_ONCE = 3

/** What went wrong, from the exit and from the CLI's own words, which go no further than this. */
function kindOf(out: ProcOutcome, words: CloudCli<CloudCommand>['words']): CloudErrorKind {
  const code = out.error?.code
  if (code === 'ENOENT') return 'not-installed'
  if (code === 'ABORT_ERR') return 'cancelled'
  if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return 'too-much'
  if (out.error?.killed) return 'timeout'
  return words.find(([said]) => said.test(out.stderr))?.[1] ?? 'failed'
}

export function createCloudRunner<C extends CloudCommand>(deps: CloudRunDeps, cli: CloudCli<C>): CloudRunner<C> {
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
      if (!cli.isListed(cmd)) throw new Error('That command is not on the list Lumopolis may run')
      await turn()
      try {
        if (signal?.aborted) throw new CloudError('cancelled')
        const program = await deps.find()
        if (!program) throw new CloudError('not-installed')
        const out = await deps
          .exec(program.bin, [...program.args, ...cmd.args], { cwd: deps.cwd(), timeout: TIMEOUT_MS, maxBuffer: MAX_OUTPUT, tree: true, addEnv: cli.env }, signal)
          .catch(() => { throw new CloudError('failed') })
        if (out.error) throw new CloudError(kindOf(out, cli.words))
        if (cmd.plain) return out.stdout
        try { return JSON.parse(out.stdout) as unknown } catch { throw new CloudError('bad-output') }
      } finally {
        done()
      }
    },
  }
}
