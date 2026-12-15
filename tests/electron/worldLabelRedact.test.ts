// Privacy audit B1: what Lumopolis sends to the model, and keeps in the stored map as evidence, passes the
// same secret scanner the memory write path uses. A key sits in a file excerpt, in a commit / doc / memory
// line from the context hook, and in a line-only batch: none of it may reach the prompt or the evidence.
//
// The key is built from repeated characters on purpose (rule-shaped, entropy-poor), so push protection
// does not block this file.
import { describe, expect, it, vi } from 'vitest'
import { labelWorld, type LabelDeps } from '../../src/main/world/label'
import { edgeId, type GroupBuilding, type Grouping } from '../../src/main/world/group'
import { redactKeepingLines, scanText } from '../../src/main/secretScan'

const KEY = 'AKIA' + 'A'.repeat(16)
const cite = (value: unknown, ev = 'E1'): { value: unknown; evidence: string[] } => ({ value, evidence: [ev] })

const bld = (id: string, files: string[]): GroupBuilding => ({ id, districtId: 'd1', name: `${id}-name`, members: files, process: 'main', boundaries: [] })
const oneBuilding = (): Grouping => ({ districts: [{ id: 'd1', name: 'Alpha', members: ['a'] }], buildings: [bld('a', ['src/a.ts'])], edges: [] })

const buildingsIn = (p: string): string[] => [...p.matchAll(/^- "([a-z]\w*)": /gm)].map((m) => m[1])
const edgesIn = (p: string): string[] => [...p.matchAll(/^- "(e-[^"]+)": /gm)].map((m) => m[1])
/** Describes every building and line a prompt lists, citing E1 and E2 where they exist, so the evidence is stored. */
const describeEvery = (p: string): string =>
  JSON.stringify({
    district: { name: cite('Named') },
    buildings: Object.fromEntries(buildingsIn(p).map((id) => [id, { how: [{ text: `${id} works`, evidence: ['E1'] }, { text: `${id} also`, evidence: ['E2'] }] }])),
    edges: Object.fromEntries(edgesIn(p).map((id) => [id, { how: [{ text: `${id} carries`, evidence: ['E1'] }] }]))
  })

function mkDeps(over: Partial<LabelDeps> = {}): LabelDeps {
  const store = new Map<string, string>()
  return {
    llm: async () => '{}',
    now: () => 0,
    cache: { get: async (h) => store.get(h) ?? null, set: async (h, v) => void store.set(h, v) },
    excerpt: async (f) => `code of ${f}`,
    ...over
  }
}

describe('Lumopolis labelling redacts secrets (privacy audit B1)', () => {
  it('a key in a file excerpt reaches neither the prompt nor the stored evidence', async () => {
    const llm = vi.fn(async (p: string) => describeEvery(p))
    const l = await labelWorld(oneBuilding(), mkDeps({ llm, excerpt: async () => `const awsKey = '${KEY}'\nexport const x = 1` }))
    const prompts = llm.mock.calls.map((c) => c[0])
    expect(prompts.length).toBeGreaterThan(0)
    for (const p of prompts) expect(p).not.toContain(KEY)
    expect(prompts.some((p) => p.includes('[REDACTED:aws_access_key]'))).toBe(true)
    const stored = JSON.stringify(l)
    expect(stored).not.toContain(KEY)
    expect(stored).toContain('[REDACTED:aws_access_key]')
  })

  it('a key the length cap would cut in half is redacted first, not after the cut', async () => {
    const llm = vi.fn(async (p: string) => describeEvery(p))
    const l = await labelWorld(oneBuilding(), mkDeps({ llm, maxExcerptChars: 20, excerpt: async () => `${'x'.repeat(5)} ${KEY} ${'y'.repeat(50)}` }))
    for (const [p] of llm.mock.calls) expect(p).not.toContain(KEY.slice(0, 10))
    expect(JSON.stringify(l)).not.toContain(KEY.slice(0, 10))
  })

  it('a key in a commit, doc or memory line from the context hook is redacted too', async () => {
    const llm = vi.fn(async (p: string) => describeEvery(p))
    const context = async (): Promise<{ kind: 'commit' | 'file' | 'memory'; ref: string; excerpt: string }[]> => [
      { kind: 'commit', ref: 'abc1234', excerpt: `rotate ${KEY} now` },
      { kind: 'memory', ref: 'mem-1', excerpt: `we stored ${KEY}` }
    ]
    const l = await labelWorld(oneBuilding(), mkDeps({ llm, context }))
    for (const [p] of llm.mock.calls) expect(p).not.toContain(KEY)
    const stored = JSON.stringify(l)
    expect(stored).not.toContain(KEY)
    expect(stored).toContain('rotate [REDACTED:aws_access_key] now')
  })

  it('a key in a line-only batch excerpt is redacted', async () => {
    const targets = Array.from({ length: 29 }, (_, i) => bld(`t${String(i).padStart(2, '0')}`, [`src/t${i}.ts`]))
    const g: Grouping = {
      districts: [{ id: 'd1', name: 'D', members: [] }],
      buildings: [bld('a', ['src/a.ts']), ...targets],
      edges: targets.map((t) => ({ from: 'a', to: t.id, via: [] }))
    }
    const llm = vi.fn(async (p: string) => describeEvery(p))
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    try {
      const l = await labelWorld(g, mkDeps({ llm, excerpt: async () => `token = '${KEY}'` }))
      const lineOnly = llm.mock.calls.map((c) => c[0]).filter((p) => buildingsIn(p).length === 0 && edgesIn(p).length > 0)
      expect(lineOnly.length).toBeGreaterThan(0)
      for (const [p] of llm.mock.calls) expect(p).not.toContain(KEY)
      expect(JSON.stringify(l)).not.toContain(KEY)
      expect(l.edges[edgeId(g.edges[10])].how[0].evidence[0].excerpt).toContain('[REDACTED:aws_access_key]')
    } finally {
      info.mockRestore()
    }
  })

  it('an excerpt with no secret is untouched', async () => {
    const llm = vi.fn(async (p: string) => describeEvery(p))
    const l = await labelWorld(oneBuilding(), mkDeps({ llm, excerpt: async () => 'export const answer = 42' }))
    expect(JSON.stringify(l)).toContain('export const answer = 42')
  })
})

describe('redactKeepingLines (privacy audit B1)', () => {
  it('redacts as scanText does and keeps every line break of a multi-line match', () => {
    expect(redactKeepingLines('')).toBe('')
    expect(redactKeepingLines(undefined as unknown as string)).toBe('')
    expect(redactKeepingLines('no secret here')).toBe('no secret here')
    expect(redactKeepingLines(`a ${KEY} b`)).toBe(scanText(`a ${KEY} b`).redacted)
    const pem = ['-----BEGIN ' + 'PRIVATE KEY-----', 'B'.repeat(64), 'B'.repeat(64), '-----END ' + 'PRIVATE KEY-----', 'after'].join('\r\n')
    const out = redactKeepingLines(pem).split(/\r?\n/)
    expect(out).toHaveLength(5)
    expect(out[0]).toBe('[REDACTED:private_key]')
    expect(out[4]).toBe('after')
  })
})
