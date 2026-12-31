// Finding and running `az` for the cloud layer: never a shell, never a program in the project, only listed commands.
import { describe, it, expect, vi } from 'vitest'
import { createAzRunner, findAz } from '../../src/main/world/cloud/azRun'
import { CloudError, type CloudRunDeps } from '../../src/main/world/cloud/cloudRun'
import { azAccounts, azGroups } from '../../src/main/world/cloud/azCommands'

const has = (...files: string[]) => async (f: string): Promise<void> => { if (!files.includes(f)) throw new Error('ENOENT') }
const WBIN = 'C:\\Program Files\\Microsoft SDKs\\Azure\\CLI2\\wbin'
const PY = 'C:\\Program Files\\Microsoft SDKs\\Azure\\CLI2\\python.exe'

describe('findAz', () => {
  it('on Windows starts the Python program beside az.cmd, so no shell reads the arguments', async () => {
    expect(await findAz({ PATH: `C:\\Windows;${WBIN}` }, 'win32', has(`${WBIN}\\az.cmd`, PY), 'C:\\repo')).toEqual({ bin: PY, args: ['-IBm', 'azure.cli'] })
  })
  it('on Windows without that program finds nothing, rather than run the .cmd', async () => {
    expect(await findAz({ PATH: WBIN }, 'win32', has(`${WBIN}\\az.cmd`))).toBeNull()
  })
  it('on macOS and Linux runs az by its full path', async () => {
    expect(await findAz({ PATH: '/usr/bin:/opt/homebrew/bin' }, 'darwin', has('/opt/homebrew/bin/az'))).toEqual({ bin: '/opt/homebrew/bin/az', args: [] })
  })
  it('never takes one from the project folder or a relative one', async () => {
    expect(await findAz({ PATH: '/repo:.:bin' }, 'linux', async () => undefined, '/repo')).toBeNull()
    expect(await findAz({ PATH: 'C:\\repo\\wbin;.' }, 'win32', async () => undefined, 'C:\\repo\\wbin')).toBeNull()
  })
})

const deps = (over: Partial<CloudRunDeps> = {}): CloudRunDeps => ({
  find: async () => ({ bin: '/usr/bin/az', args: [] }), cwd: () => '/data',
  exec: vi.fn(async () => ({ stdout: '{"ok":1}', stderr: '' })), ...over,
})
const failing = (stderr: string, error: object = { message: 'Command failed', code: 1 }): Partial<CloudRunDeps> => ({ exec: async () => ({ stdout: '', stderr, error: error as never }) })
const kindOf = (p: Promise<unknown>): Promise<string> => p.then(() => 'ok', (e: unknown) => (e instanceof CloudError ? e.kind : `not a CloudError: ${String(e)}`))

describe('createAzRunner', () => {
  it('runs a listed command with its limits, outside the project, and gives back its JSON', async () => {
    const d = deps()
    const signal = new AbortController().signal
    expect(await createAzRunner(d).run(azAccounts(), signal)).toEqual({ ok: 1 })
    expect(d.exec).toHaveBeenCalledWith('/usr/bin/az', [...azAccounts().args], expect.objectContaining({ cwd: '/data', timeout: 60_000, maxBuffer: 2 * 1024 * 1024, tree: true }), signal)
  })

  it('refuses anything that did not come from the list, and starts nothing', async () => {
    const d = deps()
    await expect(createAzRunner(d).run({ id: 'accounts', args: ['vm', 'delete'] })).rejects.toThrow(/not on the list/i)
    expect(d.exec).not.toHaveBeenCalled()
  })

  it('tells the CLI to send no usage data and to install nothing by itself', async () => {
    const d = deps()
    await createAzRunner(d).run(azAccounts())
    expect(vi.mocked(d.exec).mock.calls[0]![2].addEnv).toEqual({ AZURE_CORE_COLLECT_TELEMETRY: 'no', AZURE_EXTENSION_USE_DYNAMIC_INSTALL: 'no', AZURE_CORE_NO_COLOR: 'yes', AZURE_CORE_LOGIN_EXPERIENCE_V2: 'off' })
  })

  it('runs three at a time', async () => {
    let now = 0, most = 0
    const r = createAzRunner(deps({ exec: async () => { most = Math.max(most, ++now); await new Promise((f) => setTimeout(f, 5)); now--; return { stdout: '1', stderr: '' } } }))
    await Promise.all(Array.from({ length: 9 }, () => r.run(azAccounts())))
    expect(most).toBe(3)
  })

  it('goes on after a failure', async () => {
    let n = 0
    const r = createAzRunner(deps({ exec: async () => { if (++n <= 5) throw new Error('host gone'); return { stdout: '1', stderr: '' } } }))
    const got = await Promise.all(Array.from({ length: 7 }, () => kindOf(r.run(azAccounts()))))
    expect(got).toEqual(['failed', 'failed', 'failed', 'failed', 'failed', 'ok', 'ok'])
  })

  it('starts nothing that was cancelled while it waited its turn', async () => {
    const c = new AbortController()
    let finish = (): void => undefined
    const held = new Promise<void>((f) => { finish = f })
    const exec = vi.fn(async () => { await held; return { stdout: '1', stderr: '' } })
    const r = createAzRunner(deps({ exec }))
    const runs = Array.from({ length: 5 }, () => kindOf(r.run(azAccounts(), c.signal)))
    await vi.waitFor(() => expect(exec).toHaveBeenCalledTimes(3))
    c.abort()
    finish()
    expect((await Promise.all(runs)).slice(3)).toEqual(['cancelled', 'cancelled'])
    expect(exec).toHaveBeenCalledTimes(3)
  })

  it.each([
    ['not-installed', { find: async () => null }],
    ['not-installed', failing('', { message: 'spawn ENOENT', code: 'ENOENT' })],
    ['signed-out', failing("ERROR: Please run 'az login' to setup account.")],
    ['signed-out', failing('ERROR: AADSTS700082: The refresh has expired due to inactivity.')],
    ['no-access', failing('ERROR: (AuthorizationFailed) The client does not have authorization to perform action')],
    ['no-access', failing('ERROR: Forbidden({"error":{"code":"InsufficientAccessError"}})')],
    ['not-found', failing('ERROR: (ResourceGroupNotFound) Resource group could not be found.')],
    ['busy', failing('ERROR: Too Many Requests({"error":{"code":"TooManyRequests"}})')],
    ['timeout', failing('', { message: 'timed out after 60000ms', killed: true, signal: 'SIGTERM' })],
    ['cancelled', failing('', { message: 'cancelled', code: 'ABORT_ERR' })],
    ['too-much', failing('', { message: 'stdout maxBuffer length exceeded', code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' })],
    ['failed', failing('ERROR: something else')],
    ['bad-output', { exec: async () => ({ stdout: 'not json', stderr: '' }) }],
  ] as [string, Partial<CloudRunDeps>][])('says %s', async (kind, over) => {
    expect(await kindOf(createAzRunner(deps(over)).run(azGroups('00000000-1111-2222-3333-444444444444')))).toBe(kind)
  })

  it('never repeats what the CLI printed: it can hold account names and ids', async () => {
    const e = await createAzRunner(deps(failing('ERROR: (AuthorizationFailed) client someone@example.com id 123'))).run(azAccounts()).catch((x: Error) => x)
    expect((e as Error).message).not.toMatch(/someone|123/)
  })
})
