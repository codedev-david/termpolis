// @vitest-environment node
// LEANMODE (1.64.0): the texts lean mode ships. They are frozen once their hashes are in LEAN_SHIPPED_HASHES:
// a change to any of them is a new version (v2), with its hash added, never an edit in place.
import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import {
  LEAN_AUDIT_TEXT, LEAN_FILE_MARKER, LEAN_FILES, LEAN_REVIEW_TEXT, LEAN_RULE, LEAN_RULE_MARK, LEAN_RULE_MAX_BYTES,
  LEAN_RULE_SHA256, LEAN_SHIPPED_HASHES, LEAN_SKILL_TEXT,
} from '../../src/shared/leanText'
import { HOOK_CONTEXT_BUDGET, contextSize } from '../../src/main/hookContext'
import { endMarker, injectedText } from '../../src/main/relayHandoff'
import { RELAY_NOTE_MAX_CHARS } from '../../src/shared/relayLaunch'
import { isShellSafeInstruction } from '../../src/shared/agentIntegration'

const sha = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex')
const bytes = (s: string): number => Buffer.byteLength(s, 'utf8')

// Measured from design section 8 (each file is its lines joined with \n and a final \n; the rule has none).
const PINS = {
  rule: { bytes: 587, sha256: '3ef8b3b792566d33f115f2e7a859700ce07be99ef94366d1c31833640bf418ea' },
  skill: { bytes: 2102, sha256: '85327095849c44857d71a8e4c48d93d91e380e44ff067800b19d9e9ee69994b0' },
  review: { bytes: 1646, sha256: '75263ef8779d3c244b84024f435a6917368c91499834181de8bfc289f15e84e0' },
  audit: { bytes: 1614, sha256: '436726749d7e1e4bc9cee11bb27a7cb38f34623ce6f7fc8501060cc7e036e8cf' },
}

describe('the always-on rule', () => {
  it('is one shell-safe line, starts with the mark and stays within its byte limit', () => {
    expect(LEAN_RULE_MARK).toBe('Lean mode (on in Termpolis):')
    expect(LEAN_RULE.startsWith(LEAN_RULE_MARK)).toBe(true)
    expect(LEAN_RULE_MAX_BYTES).toBe(600)
    expect(bytes(LEAN_RULE)).toBeLessThanOrEqual(LEAN_RULE_MAX_BYTES)
    expect(LEAN_RULE).not.toContain('\n')
    expect(LEAN_RULE).toBe(LEAN_RULE.trim())
    expect(isShellSafeInstruction(LEAN_RULE)).toBe(true)
    // The narrow alphabet: it goes into Codex's command line as well.
    expect(LEAN_RULE).toMatch(/^[A-Za-z0-9 .,:;()_/-]+$/)
  })

  it('is the frozen text: its size and sha256 are pinned', () => {
    expect(bytes(LEAN_RULE)).toBe(PINS.rule.bytes)
    expect(sha(LEAN_RULE)).toBe(PINS.rule.sha256)
    expect(LEAN_RULE_SHA256).toBe(PINS.rule.sha256)
  })

  it('carries every principle: read first, the ladder, never cut, one test, batching, memory and the closing list', () => {
    const r = LEAN_RULE.toLowerCase()
    for (const p of [
      'read and trace the real code first',
      'not needed', 'already in this codebase', 'standard library', 'platform feature', 'installed dependency', 'one line',
      'never cut validation, error handling, security or accessibility',
      'one small test',
      'batch reads and edits',
      'search termpolis memory',
      'list what you skipped or did not verify',
    ]) expect(r, p).toContain(p)
  })

  it('fits the hook budget after the longest handoff the relay injects (HOOKCAP sum)', () => {
    const note = `Handoff note. ${'Files: src/main/parser.ts and its tests. '.repeat(400)}`.slice(0, RELAY_NOTE_MAX_CHARS - 1) + '.'
    const handoff = injectedText({ note, marker: endMarker(note), nonce: 'e'.repeat(32) })
    // handoff, a blank line, the rule, a blank line before whatever digest still fits
    expect(contextSize(handoff) + 2 + contextSize(LEAN_RULE) + 2).toBeLessThanOrEqual(HOOK_CONTEXT_BUDGET)
    expect(HOOK_CONTEXT_BUDGET).toBe(9000)
  })
})

describe('the skill and the two commands', () => {
  it('are the frozen texts: sizes and sha256 pinned', () => {
    expect([bytes(LEAN_SKILL_TEXT), sha(LEAN_SKILL_TEXT)]).toEqual([PINS.skill.bytes, PINS.skill.sha256])
    expect([bytes(LEAN_REVIEW_TEXT), sha(LEAN_REVIEW_TEXT)]).toEqual([PINS.review.bytes, PINS.review.sha256])
    expect([bytes(LEAN_AUDIT_TEXT), sha(LEAN_AUDIT_TEXT)]).toEqual([PINS.audit.bytes, PINS.audit.sha256])
  })

  it('each ends with the ownership marker on its own last line', () => {
    expect(LEAN_FILE_MARKER).toBe('<!-- termpolis-lean v1 -->')
    for (const t of [LEAN_SKILL_TEXT, LEAN_REVIEW_TEXT, LEAN_AUDIT_TEXT]) {
      expect(t.endsWith(`\n\n${LEAN_FILE_MARKER}\n`)).toBe(true)
      expect(t.split(LEAN_FILE_MARKER)).toHaveLength(2)
    }
  })

  it('the skill is named termpolis-lean and its frontmatter has a description', () => {
    expect(LEAN_SKILL_TEXT.startsWith('---\nname: termpolis-lean\ndescription: ')).toBe(true)
    const front = LEAN_SKILL_TEXT.split('\n---\n')[0]
    expect(front).not.toContain('disable-model-invocation')
  })

  it('the skill carries every principle', () => {
    const s = LEAN_SKILL_TEXT.toLowerCase()
    for (const p of [
      'read before you decide', 'memory_search', 'read in batches',
      'choose the least that works', 'standard library', 'already installs', 'a one-line change',
      'what is never cut', 'input validation', 'security', 'accessibility', 'at least one small test',
      'fewer turns', 'make related edits together',
      'what you skipped, what you did not verify',
    ]) expect(s, p).toContain(p)
  })

  it('the commands run only when typed, take $ARGUMENTS and never edit', () => {
    for (const t of [LEAN_REVIEW_TEXT, LEAN_AUDIT_TEXT]) {
      expect(t.startsWith('---\ndescription: ')).toBe(true)
      const front = t.slice(4, t.indexOf('\n---\n'))
      expect(front.split('\n')).toContain('disable-model-invocation: true')
      expect(front).toMatch(/\nargument-hint: "/)
      expect(t).toContain('$ARGUMENTS')
      expect(t).toContain('Do not edit anything; report only.')
    }
    expect(LEAN_REVIEW_TEXT.toLowerCase()).toContain('severity')
    expect(LEAN_AUDIT_TEXT).toContain('P0')
  })

  it('LEAN_FILES places each text under its config-relative path, forward slashes, never absolute', () => {
    expect(LEAN_FILES).toEqual([
      { rel: 'skills/termpolis-lean/SKILL.md', text: LEAN_SKILL_TEXT },
      { rel: 'commands/termpolis-lean-review.md', text: LEAN_REVIEW_TEXT },
      { rel: 'commands/termpolis-lean-audit.md', text: LEAN_AUDIT_TEXT },
    ])
  })

  it('LEAN_SHIPPED_HASHES holds the hash of every file text shipped, the current ones included', () => {
    for (const f of LEAN_FILES) expect(LEAN_SHIPPED_HASHES, f.rel).toContain(sha(f.text))
    for (const h of LEAN_SHIPPED_HASHES) expect(h).toMatch(/^[0-9a-f]{64}$/)
    expect(new Set(LEAN_SHIPPED_HASHES).size).toBe(LEAN_SHIPPED_HASHES.length)
    // The rule is not a file: its hash never makes a file "ours".
    expect(LEAN_SHIPPED_HASHES).not.toContain(PINS.rule.sha256)
  })
})
