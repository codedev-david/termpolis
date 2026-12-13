import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { exposesEchoNudgeProbe, exposesWebglProbe, exposesWorldProbe, hangsWorldLoad, holdsLaunchIntro, resolveAgentCommand, testDelay, tracesPromptParses } from '../../src/renderer/src/lib/testAgents'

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

  it('reads the world-probe switch off the bridge, and only that one', () => {
    ;(globalThis as any).termpolisTestFlags = { agents: false, timing: false, promptTrace: false, worldProbe: true }
    expect(exposesWorldProbe()).toBe(true)
    expect(tracesPromptParses()).toBe(false)
    ;(globalThis as any).termpolisTestFlags = { agents: true, timing: true, promptTrace: true }
    expect(exposesWorldProbe()).toBe(false)
  })

  it('reads the echo-nudge-probe switch off the bridge, and only that one', () => {
    ;(globalThis as any).termpolisTestFlags = { agents: false, timing: false, promptTrace: false, worldProbe: false, echoNudgeProbe: true }
    expect(exposesEchoNudgeProbe()).toBe(true)
    expect(exposesWorldProbe()).toBe(false)
    ;(globalThis as any).termpolisTestFlags = { agents: true, timing: true, promptTrace: true, worldProbe: true, worldHang: true }
    expect(exposesEchoNudgeProbe()).toBe(false)
  })

  it('the echo-nudge probe is off unless TERMPOLIS_TEST_ECHO_NUDGE_PROBE=1', () => {
    delete (globalThis as any).termpolisTestFlags
    const saved = process.env.TERMPOLIS_TEST_ECHO_NUDGE_PROBE
    try {
      delete process.env.TERMPOLIS_TEST_ECHO_NUDGE_PROBE
      expect(exposesEchoNudgeProbe()).toBe(false)
      process.env.TERMPOLIS_TEST_ECHO_NUDGE_PROBE = '1'
      expect(exposesEchoNudgeProbe()).toBe(true)
    } finally {
      if (saved === undefined) delete process.env.TERMPOLIS_TEST_ECHO_NUDGE_PROBE
      else process.env.TERMPOLIS_TEST_ECHO_NUDGE_PROBE = saved
    }
  })
})

describe('holdsLaunchIntro', () => {
  const origEnv = process.env.TERMPOLIS_TEST_INTRO_HOLD
  afterEach(() => {
    delete (globalThis as any).termpolisTestFlags
    if (origEnv === undefined) delete process.env.TERMPOLIS_TEST_INTRO_HOLD
    else process.env.TERMPOLIS_TEST_INTRO_HOLD = origEnv
  })

  it('reads the intro-hold switch off the bridge, and only that one', () => {
    ;(globalThis as any).termpolisTestFlags = { agents: false, timing: false, promptTrace: false, worldProbe: false, introHold: true }
    expect(holdsLaunchIntro()).toBe(true)
    expect(hangsWorldLoad()).toBe(false)
    ;(globalThis as any).termpolisTestFlags = { agents: true, timing: true, promptTrace: true, worldProbe: true, worldHang: true }
    expect(holdsLaunchIntro()).toBe(false)
  })

  it('is off unless TERMPOLIS_TEST_INTRO_HOLD=1', () => {
    delete process.env.TERMPOLIS_TEST_INTRO_HOLD
    expect(holdsLaunchIntro()).toBe(false)
    process.env.TERMPOLIS_TEST_INTRO_HOLD = '1'
    expect(holdsLaunchIntro()).toBe(true)
  })
})

describe('hangsWorldLoad', () => {
  const origEnv = process.env.TERMPOLIS_TEST_WORLD_HANG
  afterEach(() => {
    delete (globalThis as any).termpolisTestFlags
    if (origEnv === undefined) delete process.env.TERMPOLIS_TEST_WORLD_HANG
    else process.env.TERMPOLIS_TEST_WORLD_HANG = origEnv
  })

  it('reads the world-hang switch off the bridge, and only that one', () => {
    ;(globalThis as any).termpolisTestFlags = { agents: false, timing: false, promptTrace: false, worldProbe: false, worldHang: true }
    expect(hangsWorldLoad()).toBe(true)
    expect(exposesWorldProbe()).toBe(false)
    ;(globalThis as any).termpolisTestFlags = { agents: true, timing: true, promptTrace: true, worldProbe: true }
    expect(hangsWorldLoad()).toBe(false)
  })

  it('is off unless TERMPOLIS_TEST_WORLD_HANG=1', () => {
    delete process.env.TERMPOLIS_TEST_WORLD_HANG
    expect(hangsWorldLoad()).toBe(false)
    process.env.TERMPOLIS_TEST_WORLD_HANG = '1'
    expect(hangsWorldLoad()).toBe(true)
  })

  it('reads the WebGL-probe switch off the bridge, and only that one', () => {
    ;(globalThis as any).termpolisTestFlags = { agents: false, timing: false, promptTrace: false, worldProbe: false, webglProbe: true }
    expect(exposesWebglProbe()).toBe(true)
    expect(exposesWorldProbe()).toBe(false)
    ;(globalThis as any).termpolisTestFlags = { agents: true, timing: true, promptTrace: true, worldProbe: true, webglProbe: false }
    expect(exposesWebglProbe()).toBe(false)
  })
})

describe('exposesWebglProbe', () => {
  const origEnv = process.env.TERMPOLIS_TEST_WEBGL_PROBE
  afterEach(() => {
    if (origEnv === undefined) delete process.env.TERMPOLIS_TEST_WEBGL_PROBE
    else process.env.TERMPOLIS_TEST_WEBGL_PROBE = origEnv
  })

  it('is off unless TERMPOLIS_TEST_WEBGL_PROBE=1', () => {
    delete process.env.TERMPOLIS_TEST_WEBGL_PROBE
    expect(exposesWebglProbe()).toBe(false)
    process.env.TERMPOLIS_TEST_WEBGL_PROBE = '1'
    expect(exposesWebglProbe()).toBe(true)
  })
})

describe('exposesWorldProbe', () => {
  const origEnv = process.env.TERMPOLIS_TEST_WORLD_PROBE
  afterEach(() => {
    if (origEnv === undefined) delete process.env.TERMPOLIS_TEST_WORLD_PROBE
    else process.env.TERMPOLIS_TEST_WORLD_PROBE = origEnv
  })

  it('is off unless TERMPOLIS_TEST_WORLD_PROBE=1', () => {
    delete process.env.TERMPOLIS_TEST_WORLD_PROBE
    expect(exposesWorldProbe()).toBe(false)
    process.env.TERMPOLIS_TEST_WORLD_PROBE = '1'
    expect(exposesWorldProbe()).toBe(true)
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
