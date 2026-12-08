import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { bootSplashOff, resolveAgentCommand, testDelay, tracesPromptParses } from '../../src/renderer/src/lib/testAgents'

describe('resolveAgentCommand', () => {
  const origEnv = process.env.TERMPOLIS_TEST_AGENTS
  afterEach(() => {
    if (origEnv === undefined) delete process.env.TERMPOLIS_TEST_AGENTS
    else process.env.TERMPOLIS_TEST_AGENTS = origEnv
  })
  beforeEach(() => {
    delete process.env.TERMPOLIS_TEST_AGENTS
  })

  it('returns input unchanged when env not set', () => {
    expect(resolveAgentCommand('claude')).toBe('claude')
    expect(resolveAgentCommand('some-unknown')).toBe('some-unknown')
  })

  it('maps known test commands when env is set', () => {
    process.env.TERMPOLIS_TEST_AGENTS = '1'
    expect(resolveAgentCommand('claude')).toContain('mock-claude')
    expect(resolveAgentCommand('codex')).toContain('mock-codex')
    expect(resolveAgentCommand('gemini')).toContain('mock-gemini')
    // What the Gemini profile actually types.
    expect(resolveAgentCommand('agy')).toContain('mock-gemini')
  })

  it('passes unknown commands through in test mode', () => {
    process.env.TERMPOLIS_TEST_AGENTS = '1'
    expect(resolveAgentCommand('mystery')).toBe('mystery')
  })
})

describe('testDelay', () => {
  const origEnv = process.env.TERMPOLIS_TEST_TIMING
  afterEach(() => {
    if (origEnv === undefined) delete process.env.TERMPOLIS_TEST_TIMING
    else process.env.TERMPOLIS_TEST_TIMING = origEnv
  })
  beforeEach(() => {
    delete process.env.TERMPOLIS_TEST_TIMING
  })

  it('returns unchanged when env not set', () => {
    expect(testDelay(1000)).toBe(1000)
  })

  it('scales down when env set with minimum of 50', () => {
    process.env.TERMPOLIS_TEST_TIMING = '1'
    expect(testDelay(1000)).toBe(100)
    expect(testDelay(10)).toBe(50) // floor at 50
  })
})

describe('preload bridge (renderer has no process.env of its own)', () => {
  afterEach(() => {
    delete (globalThis as any).termpolisTestFlags
  })

  it('reads the mock-agent switch off window.termpolisTestFlags', () => {
    ;(globalThis as any).termpolisTestFlags = { agents: true, timing: false }
    expect(resolveAgentCommand('claude')).toContain('mock-claude')
    expect(testDelay(1000)).toBe(1000)
  })

  it('reads the fast-timing switch off window.termpolisTestFlags', () => {
    ;(globalThis as any).termpolisTestFlags = { agents: false, timing: true }
    expect(testDelay(1000)).toBe(100)
    expect(resolveAgentCommand('claude')).toBe('claude')
  })

  it('takes the bridge over process.env when both are present', () => {
    process.env.TERMPOLIS_TEST_AGENTS = '1'
    ;(globalThis as any).termpolisTestFlags = { agents: false, timing: false }
    expect(resolveAgentCommand('claude')).toBe('claude')
    delete process.env.TERMPOLIS_TEST_AGENTS
  })

  it('reads the prompt-trace switch off the bridge, and only that one', () => {
    ;(globalThis as any).termpolisTestFlags = { agents: false, timing: false, promptTrace: true }
    expect(tracesPromptParses()).toBe(true)
    ;(globalThis as any).termpolisTestFlags = { agents: true, timing: true }
    expect(tracesPromptParses()).toBe(false)
  })
})

describe('tracesPromptParses', () => {
  const origEnv = process.env.TERMPOLIS_TEST_PROMPT_TRACE
  afterEach(() => {
    if (origEnv === undefined) delete process.env.TERMPOLIS_TEST_PROMPT_TRACE
    else process.env.TERMPOLIS_TEST_PROMPT_TRACE = origEnv
  })

  it('is off unless TERMPOLIS_TEST_PROMPT_TRACE=1', () => {
    delete process.env.TERMPOLIS_TEST_PROMPT_TRACE
    expect(tracesPromptParses()).toBe(false)
    process.env.TERMPOLIS_TEST_PROMPT_TRACE = '1'
    expect(tracesPromptParses()).toBe(true)
  })
})

describe('bootSplashOff (1.64.8)', () => {
  const origEnv = process.env.TERMPOLIS_TEST_NO_SPLASH
  afterEach(() => {
    delete (globalThis as any).termpolisTestFlags
    if (origEnv === undefined) delete process.env.TERMPOLIS_TEST_NO_SPLASH
    else process.env.TERMPOLIS_TEST_NO_SPLASH = origEnv
  })

  it('is off unless TERMPOLIS_TEST_NO_SPLASH=1: a real launch always shows the splash', () => {
    delete process.env.TERMPOLIS_TEST_NO_SPLASH
    expect(bootSplashOff()).toBe(false)
    process.env.TERMPOLIS_TEST_NO_SPLASH = '1'
    expect(bootSplashOff()).toBe(true)
  })

  it('reads the switch off window.termpolisTestFlags in the app, where there is no process', () => {
    process.env.TERMPOLIS_TEST_NO_SPLASH = '1'
    ;(globalThis as any).termpolisTestFlags = { agents: false, timing: false, promptTrace: false, noSplash: false }
    expect(bootSplashOff()).toBe(false)
    ;(globalThis as any).termpolisTestFlags = { agents: false, timing: false, promptTrace: false, noSplash: true }
    expect(bootSplashOff()).toBe(true)
  })
})
