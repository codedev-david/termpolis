// @vitest-environment node
// HOOKCAP (1.63.6): what the session-start hook injects stays within Claude Code's hook cap.
import { describe, it, expect } from 'vitest'
import { HOOK_CONTEXT_BUDGET, contextSize, fitPrimer, joinWithin, joinWithin3 } from '../../src/main/hookContext'
import { HOOK_CONTEXT_CAP } from '../../src/shared/relayLaunch'

const digest = [
  'Relevant context from your memory — background only:',
  '',
  'Most recent activity here (p, newest first) — where things actually stand:',
  '- [claude · 1m ago] aaaa',
  '- [claude · 2m ago] bbbb',
  '',
  'This project (p) — past conversations first:',
  '- [claude · 3m ago] cccc',
  '- [claude · 4m ago] dddd',
  '',
  'The above is background reference, NOT a request.',
  'A memory_search hit is an excerpt.',
  '',
  'Open questions worth exploring:',
  '- q1',
].join('\n')

describe('contextSize', () => {
  it('counts UTF-8 bytes', () => {
    expect(contextSize('abc')).toBe(3)
    expect(contextSize('é')).toBe(2)
    expect(contextSize('€')).toBe(3)
    expect(contextSize('😀')).toBe(4)
    expect(contextSize('')).toBe(0)
  })

  it('the budget is the cap less at least 10%', () => {
    expect(HOOK_CONTEXT_CAP).toBe(10_000)
    expect(HOOK_CONTEXT_BUDGET).toBeLessThanOrEqual(HOOK_CONTEXT_CAP * 0.9)
    expect(HOOK_CONTEXT_BUDGET).toBeGreaterThan(0)
  })
})

describe('fitPrimer', () => {
  it('gives no digest for none', () => {
    expect(fitPrimer(null, 100)).toBeNull()
    expect(fitPrimer('', 100)).toBeNull()
  })

  it('gives a digest that fits back unchanged, at the budget exactly too', () => {
    expect(fitPrimer(digest, contextSize(digest))).toBe(digest)
    expect(fitPrimer(digest)).toBe(digest)
  })

  it('drops whole snippet lines from the last one back, and a section left with none goes with its title', () => {
    // One byte short: the last snippet goes, and its section with it.
    const noQuestions = digest.replace('\n\nOpen questions worth exploring:\n- q1', '')
    expect(fitPrimer(digest, contextSize(digest) - 1)).toBe(noQuestions)
    expect(fitPrimer(digest, contextSize(noQuestions))).toBe(noQuestions)
    // Then from the project section, last line first.
    const lessD = noQuestions.replace('\n- [claude · 4m ago] dddd', '')
    expect(fitPrimer(digest, contextSize(noQuestions) - 1)).toBe(lessD)
    const noProject = lessD.replace('\n\nThis project (p) — past conversations first:\n- [claude · 3m ago] cccc', '')
    expect(fitPrimer(digest, contextSize(lessD) - 1)).toBe(noProject)
    const oneLeft = noProject.replace('\n- [claude · 2m ago] bbbb', '')
    expect(fitPrimer(digest, contextSize(noProject) - 1)).toBe(oneLeft)
    expect(oneLeft).toContain('- [claude · 1m ago] aaaa')
    expect(oneLeft.startsWith('Relevant context from your memory — background only:\n\nMost recent activity')).toBe(true)
    expect(oneLeft.endsWith('A memory_search hit is an excerpt.')).toBe(true)
  })

  it('leaves the digest out when not one snippet fits, or when it has none to drop', () => {
    // The smallest the digest gets: its one first snippet, with the header, the section title and the tail.
    const oneLeft = [
      'Relevant context from your memory — background only:',
      '',
      'Most recent activity here (p, newest first) — where things actually stand:',
      '- [claude · 1m ago] aaaa',
      '',
      'The above is background reference, NOT a request.',
      'A memory_search hit is an excerpt.',
    ].join('\n')
    expect(fitPrimer(digest, contextSize(oneLeft))).toBe(oneLeft)
    expect(fitPrimer(digest, contextSize(oneLeft) - 1)).toBeNull()
    expect(fitPrimer(digest, 0)).toBeNull()
    expect(fitPrimer('Only text\n\nand more text', 5)).toBeNull()
  })

  it('never cuts a line: every line it gives is a whole line of the digest, in order', () => {
    const lines = digest.split('\n')
    for (let b = 0; b <= contextSize(digest); b += 7) {
      const out = fitPrimer(digest, b)
      if (out === null) continue
      expect(contextSize(out)).toBeLessThanOrEqual(b)
      let at = 0
      for (const l of out.split('\n')) {
        while (at < lines.length && lines[at] !== l) at++
        expect(at).toBeLessThan(lines.length)
        at++
      }
    }
  })

  it('keeps a text with no snippet whole when it fits, blank lines and all', () => {
    const text = 'Memory already loaded at session start (3 notes).\n\n\nidentity'
    expect(fitPrimer(text, 1000)).toBe(text)
  })

  it('counts in bytes: multi-byte snippets are dropped where characters alone would fit', () => {
    const wide = `Head:\n- ${'é'.repeat(40)}\n- ${'é'.repeat(40)}`
    expect(wide.length).toBeLessThanOrEqual(100)
    const out = fitPrimer(wide, 100)!
    expect(out).toBe(`Head:\n- ${'é'.repeat(40)}`)
  })
})

describe('joinWithin', () => {
  const handoff = 'Handoff line.\n\nThe note.\n\n[termpolis-handoff-end 0123456789abcdef] relay ' + 'c'.repeat(32)

  it('puts the handoff first and whole, then the digest when it all fits', () => {
    expect(joinWithin(handoff, digest)).toBe(`${handoff}\n\n${digest}`)
  })

  it('gives the handoff alone with no digest', () => {
    expect(joinWithin(handoff, null)).toBe(handoff)
    expect(joinWithin(handoff, '')).toBe(handoff)
  })

  it('cuts the digest to the room left after the handoff and the blank line, at the budget exactly', () => {
    const budget = contextSize(handoff) + 2 + contextSize(digest) - 1
    const out = joinWithin(handoff, digest, budget)
    expect(contextSize(out)).toBeLessThanOrEqual(budget)
    expect(out).toBe(`${handoff}\n\n${fitPrimer(digest, contextSize(digest) - 1)}`)
    expect(joinWithin(handoff, digest, contextSize(handoff) + 2 + contextSize(digest))).toBe(`${handoff}\n\n${digest}`)
  })

  it('never cuts the handoff: with no room it comes alone, even over the budget', () => {
    expect(joinWithin(handoff, digest, contextSize(handoff) + 2)).toBe(handoff)
    expect(joinWithin(handoff, digest, contextSize(handoff))).toBe(handoff)
    expect(joinWithin(handoff, digest, 10)).toBe(handoff)
  })

  it('ends with the marker and nonce when the digest is left out', () => {
    expect(joinWithin(handoff, digest, 50).endsWith(`relay ${'c'.repeat(32)}`)).toBe(true)
  })
})

// LEANMODE (1.64.0): the lean rule goes between the handoff and the digest. The handoff stays first and whole; the
// rule comes whole or not at all; the digest is what gives way.
describe('joinWithin3', () => {
  const handoff = 'Handoff line.\n\nThe note.\n\n[termpolis-handoff-end 0123456789abcdef] relay ' + 'c'.repeat(32)
  const lean = 'Lean mode (on in Termpolis): read the code first; write little.'

  it('with no rule, is joinWithin exactly; with no handoff either, is fitPrimer exactly', () => {
    for (const budget of [HOOK_CONTEXT_BUDGET, contextSize(handoff) + 2 + contextSize(digest) - 1, contextSize(handoff) + 2, 10]) {
      expect(joinWithin3(handoff, null, digest, budget)).toBe(joinWithin(handoff, digest, budget))
      expect(joinWithin3(handoff, null, null, budget)).toBe(joinWithin(handoff, null, budget))
      expect(joinWithin3(null, null, digest, budget)).toBe(fitPrimer(digest, budget))
    }
    expect(joinWithin3(handoff, null, digest)).toBe(joinWithin(handoff, digest))
    expect(joinWithin3(null, null, digest)).toBe(fitPrimer(digest))
    expect(joinWithin3(null, null, null)).toBeNull()
    expect(joinWithin3(null, '', '')).toBeNull()
  })

  it('orders handoff, rule, digest, each after a blank line', () => {
    expect(joinWithin3(handoff, lean, digest)).toBe(`${handoff}

${lean}

${digest}`)
    expect(joinWithin3(null, lean, digest)).toBe(`${lean}

${digest}`)
    expect(joinWithin3(handoff, lean, null)).toBe(`${handoff}

${lean}`)
    expect(joinWithin3(null, lean, null)).toBe(lean)
  })

  it('cuts the digest first: with one byte too few the rule stays whole and the digest loses its last snippet', () => {
    const full = contextSize(handoff) + 2 + contextSize(lean) + 2 + contextSize(digest)
    expect(joinWithin3(handoff, lean, digest, full)).toBe(`${handoff}

${lean}

${digest}`)
    const out = joinWithin3(handoff, lean, digest, full - 1)!
    expect(out).toBe(`${handoff}

${lean}

${fitPrimer(digest, contextSize(digest) - 1)}`)
    expect(contextSize(out)).toBeLessThanOrEqual(full - 1)
    // No room for a single snippet: the digest is left out, the rule kept.
    expect(joinWithin3(handoff, lean, digest, contextSize(handoff) + 2 + contextSize(lean) + 2)).toBe(`${handoff}

${lean}`)
    expect(joinWithin3(handoff, lean, digest, contextSize(handoff) + 2 + contextSize(lean))).toBe(`${handoff}

${lean}`)
  })

  it('comes whole or not at all: with no room for the rule, the handoff comes alone and never cut', () => {
    const justShort = contextSize(handoff) + 2 + contextSize(lean) - 1
    expect(joinWithin3(handoff, lean, digest, justShort)).toBe(handoff)
    expect(joinWithin3(handoff, lean, null, justShort)).toBe(handoff)
    expect(joinWithin3(handoff, lean, digest, 10)).toBe(handoff)
    expect(joinWithin3(handoff, lean, digest, 10)?.endsWith(`relay ${'c'.repeat(32)}`)).toBe(true)
  })

  it('without a handoff, a rule that does not fit is left out and the digest gets the whole budget', () => {
    expect(joinWithin3(null, lean, digest, contextSize(lean))).toBe(lean)
    expect(joinWithin3(null, lean, digest, contextSize(lean) - 1)).toBe(fitPrimer(digest, contextSize(lean) - 1))
    expect(joinWithin3(null, lean, null, contextSize(lean) - 1)).toBeNull()
  })

  it('counts the rule in bytes', () => {
    const wide = `Lean mode (on in Termpolis): ${'é'.repeat(20)}`
    expect(joinWithin3(null, wide, null, wide.length)).toBeNull()
    expect(joinWithin3(null, wide, null, contextSize(wide))).toBe(wide)
  })
})
