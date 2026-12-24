import { describe, it, expect, vi } from 'vitest'

// The background proc host is stubbed, so defaultExec can be checked without a process (the real spawn is covered by
// mnemeDistillerReal.test.ts). Nothing else in this file reaches it.
const PC = vi.hoisted(() => ({ exec: vi.fn(), start: vi.fn(async (name: string): Promise<{ bin: string; args: string[] } | null> => ({ bin: name, args: [] })) }))
vi.mock('../../src/main/procClient', () => ({ execCaptureOffThread: PC.exec }))
vi.mock('../../src/main/binPath', () => ({ programStart: PC.start }))

import { makeHeadlessDistiller, defaultExec, type ExecFn } from '../../src/main/mnemeDistiller'

// A typed fake for the injectable subprocess seam. NEVER spawns a real process —
// every test drives the distiller through this vi.fn so the headless `claude`
// CLI is never actually invoked (mirrors tests/electron/contextPrimer.test.ts).
function fakeExec(result: { stdout: string; code: number }) {
  return vi.fn(async (_cmd: string, _args: string[], _opts: { timeoutMs: number }) => result)
}

describe('mnemeDistiller — makeHeadlessDistiller', () => {
  it('happy path: returns trimmed stdout and shells out to `claude -p … --model haiku` with no tools', async () => {
    const exec = fakeExec({ stdout: '  Always add the tsconfig path alias for module resolution.  \n', code: 0 })
    const distiller = makeHeadlessDistiller({ exec })

    const prompt = 'Distill the reusable lesson from this episode.'
    const out = await distiller(prompt)

    // Returned value is the TRIMMED stdout.
    expect(out).toBe('Always add the tsconfig path alias for module resolution.')

    // The subprocess was invoked exactly once with the expected command + args.
    expect(exec).toHaveBeenCalledTimes(1)
    const [cmd, args, callOpts] = exec.mock.calls[0]
    expect(cmd).toBe('claude')
    expect(args).toContain('-p')
    expect(args).toContain(prompt) // the exact prompt is forwarded verbatim
    expect(args).toContain('--model')
    expect(args).toContain('haiku')
    // Text in, text out: no built-in tools, no MCP servers, so nothing ever needs approving
    // and the permission bypass it once ran with is gone.
    expect(args).not.toContain('--dangerously-skip-permissions')
    expect(args.some((a) => /dangerously|bypass|yolo|permission-mode/.test(a))).toBe(false)
    // Exact shape + order, and the default timeout.
    expect(args).toEqual(['-p', prompt, '--model', 'haiku', '--tools', '', '--strict-mcp-config'])
    expect(callOpts).toEqual({ timeoutMs: 60000 })
  })

  it('returns null on a non-zero exit code (child failed → no lesson)', async () => {
    const exec = fakeExec({ stdout: 'this output is ignored because the child failed', code: 1 })
    const distiller = makeHeadlessDistiller({ exec })
    expect(await distiller('prompt')).toBeNull()
  })

  it('returns null when stdout is empty', async () => {
    const exec = fakeExec({ stdout: '', code: 0 })
    const distiller = makeHeadlessDistiller({ exec })
    expect(await distiller('prompt')).toBeNull()
  })

  it('returns null when stdout is only whitespace', async () => {
    const exec = fakeExec({ stdout: '   \n\t  ', code: 0 })
    const distiller = makeHeadlessDistiller({ exec })
    expect(await distiller('prompt')).toBeNull()
  })

  it('returns null (never throws) when exec rejects — a flaky/absent model must not break reflection', async () => {
    const exec = vi.fn(async () => {
      throw new Error('spawn claude ENOENT')
    })
    const distiller = makeHeadlessDistiller({ exec: exec as unknown as ExecFn })
    await expect(distiller('prompt')).resolves.toBeNull()
  })

  it('passes custom bin, model, and timeoutMs through to exec', async () => {
    const exec = fakeExec({ stdout: 'ok', code: 0 })
    const distiller = makeHeadlessDistiller({
      exec,
      bin: '/usr/local/bin/claude',
      model: 'sonnet',
      timeoutMs: 5000,
    })

    const out = await distiller('hello')
    expect(out).toBe('ok')

    expect(exec).toHaveBeenCalledTimes(1)
    const [cmd, args, callOpts] = exec.mock.calls[0]
    expect(cmd).toBe('/usr/local/bin/claude')
    expect(args).toEqual(['-p', 'hello', '--model', 'sonnet', '--tools', '', '--strict-mcp-config'])
    expect(callOpts).toEqual({ timeoutMs: 5000 })
  })

  it("promptVia 'stdin': argv carries no prompt text and the prompt reaches exec as input", async () => {
    const exec = vi.fn(async (_cmd: string, _args: string[], _opts: { timeoutMs: number; input?: string }) => ({ stdout: ' label \n', code: 0 }))
    const prompt = 'Label this region.\nconst apiKey = readSettings()\n'
    const out = await makeHeadlessDistiller({ exec, model: 'sonnet', timeoutMs: 5000, promptVia: 'stdin' })(prompt)
    expect(out).toBe('label')
    const [cmd, args, callOpts] = exec.mock.calls[0]
    expect(cmd).toBe('claude')
    expect(args).toEqual(['-p', '--model', 'sonnet', '--tools', '', '--strict-mcp-config'])
    expect(args.some((a) => a.includes('Label this region') || a.includes('apiKey'))).toBe(false)
    expect(callOpts).toEqual({ timeoutMs: 5000, input: prompt })
  })

  it("the default (and an explicit promptVia 'argv') is unchanged: prompt in argv, no input", async () => {
    for (const promptVia of [undefined, 'argv' as const]) {
      const exec = fakeExec({ stdout: 'x', code: 0 })
      await makeHeadlessDistiller({ exec, ...(promptVia ? { promptVia } : {}) })('the prompt')
      const [, args, callOpts] = exec.mock.calls[0]
      expect(args).toEqual(['-p', 'the prompt', '--model', 'haiku', '--tools', '', '--strict-mcp-config'])
      expect(callOpts).toEqual({ timeoutMs: 60000 })
      expect('input' in callOpts).toBe(false)
    }
  })

  it('falls back to the real defaultExec when no exec is injected (constructs a distiller without spawning anything)', () => {
    // No opts → `opts.exec ?? defaultExec` selects the real wrapper and the
    // bin/model/timeout defaults are applied. We do NOT invoke the returned
    // function, so no real `claude` process is ever spawned.
    const distiller = makeHeadlessDistiller()
    expect(typeof distiller).toBe('function')
    // defaultExec is exported and is the real subprocess wrapper used as the fallback.
    expect(typeof defaultExec).toBe('function')
  })
})

// It runs by itself after a session ends, so main must not be the one to start it: a held start freezes the window.
describe('mnemeDistiller — defaultExec asks the background proc host', () => {
  it('sends the call with its deadline, main\'s environment and its input, and returns what was printed', async () => {
    PC.exec.mockResolvedValueOnce({ stdout: 'a lesson', stderr: '' })
    expect(await defaultExec('claude', ['-p'], { timeoutMs: 10, input: 'the prompt' })).toEqual({ stdout: 'a lesson', code: 0 })
    expect(PC.exec).toHaveBeenCalledWith('claude', ['-p'], { timeout: 10, maxBuffer: 8 * 1024 * 1024, env: process.env, input: 'the prompt' })
    PC.exec.mockResolvedValueOnce({ stdout: '', stderr: '' })
    await defaultExec('claude', ['-p'], { timeoutMs: 10 })
    expect(PC.exec.mock.calls.at(-1)![2]).not.toHaveProperty('input')
  })

  it.each([
    ['its exit code', { stdout: 'x', stderr: '', error: { message: 'exit', code: 3 } }, { stdout: 'x', code: 3 }],
    ['1 for a start that failed', { stdout: '', stderr: '', error: { message: 'no such file', code: 'ENOENT' } }, { stdout: '', code: 1 }],
  ])('a failure is %s', async (_what, outcome, expected) => {
    PC.exec.mockResolvedValueOnce(outcome)
    expect(await defaultExec('claude', [], { timeoutMs: 10 })).toEqual(expected)
  })

  it('starts what an npm install of the CLI runs, not its .cmd', async () => {
    PC.start.mockResolvedValueOnce({ bin: 'C:\\nodejs\\node.exe', args: ['C:\\npm\\cli.js'] })
    PC.exec.mockResolvedValueOnce({ stdout: 'a lesson', stderr: '' })
    expect(await defaultExec('claude', ['-p'], { timeoutMs: 10 })).toEqual({ stdout: 'a lesson', code: 0 })
    expect(PC.start).toHaveBeenLastCalledWith('claude', process.env, process.cwd())
    expect(PC.exec.mock.calls.at(-1)!.slice(0, 2)).toEqual(['C:\\nodejs\\node.exe', ['C:\\npm\\cli.js', '-p']])
  })

  it('starts nothing when the CLI is not installed', async () => {
    PC.exec.mockClear()
    PC.start.mockResolvedValueOnce(null)
    expect(await defaultExec('claude', ['-p'], { timeoutMs: 10 })).toEqual({ stdout: '', code: 1 })
    expect(PC.exec).not.toHaveBeenCalled()
  })

  it('never rejects: a host that died is a failed run', async () => {
    PC.exec.mockRejectedValueOnce(new Error('proc host exited'))
    expect(await defaultExec('claude', [], { timeoutMs: 10 })).toEqual({ stdout: '', code: 1 })
  })
})
