import { describe, expect, it } from 'vitest'
import { actionsFor, actionBlock, extractiveText, MAX_SPOKEN_PARTS } from '../../../src/shared/brain/extractive'
import { citedFacts, gatherFacts, MAX_FACTS_PER_PART, Labels } from '../../../src/shared/brain/facts'
import { cut, promptFacts, answerSchema, userPrompt, SYSTEM_PROMPT } from '../../../src/shared/brain/prompt'
import { BRAIN_MAX_FACT_CHARS, BRAIN_PROMPT_TOKENS, MODEL, BRAIN_CREDIT } from '../../../src/shared/brain/config'
import { arcsOf, bestRoute, edgeWeight, lineNeighbours, MAX_HOPS, sourceBuildings } from '../../../src/shared/brain/route'
import { estimateTokens } from '../../../src/shared/world/tokens'
import type { AskHit } from '../../../src/shared/world/askIndex'
import { labelledWorld } from '../../fixtures/world/docWorlds'
import { chainWorld, tieWorld } from '../../fixtures/brain/commandWorlds'
import { readFileSync } from 'fs'
import { join } from 'path'

const hit = (id: string, kind: AskHit['kind'], name = id): AskHit => ({ id, kind, name, first: '' })

describe('gatherFacts', () => {
  it('labels cited claims and shares a label between claims of the same evidence', () => {
    const doc = chainWorld()
    const g = gatherFacts(doc, [hit('svc', 'building'), hit('repo', 'building')])
    expect(g.parts.map((p) => p.name)).toEqual(['Orders service', 'Order repository'])
    expect(g.parts[0].facts[0]).toMatchObject({ label: 'E1', kind: 'how' })
    expect(g.labels.E1).toEqual({ kind: 'file', ref: 'src/svc.ts' })
    expect(g.labels.E2).toEqual({ kind: 'file', ref: 'src/repo.ts' })
    expect(citedFacts(g).map((c) => c.fact.label)).toEqual(['E1', 'E2'])
  })

  it('takes a how then a why, and at most MAX_FACTS_PER_PART', () => {
    const doc = chainWorld()
    const ev = (n: string) => ({ kind: 'file' as const, ref: n })
    doc.buildings[1].how = [{ text: 'How one.', state: 'observed', evidence: [ev('a')] }, { text: 'How two.', state: 'observed', evidence: [ev('b')] }]
    doc.buildings[1].why = [{ text: 'Why one.', state: 'observed', evidence: [ev('a')] }]
    const [p] = gatherFacts(doc, [hit('svc', 'building')]).parts
    expect(p.facts.map((f) => f.text)).toEqual(['How one.', 'Why one.'])
    expect(p.facts).toHaveLength(MAX_FACTS_PER_PART)
    expect(p.facts[1].label).toBe(p.facts[0].label)
  })

  it('falls back to an uncited claim, or nothing', () => {
    const doc = chainWorld()
    doc.buildings[1].how = [{ text: 'An  uncited\n claim.', state: 'observed', evidence: [] }]
    doc.buildings[2].how = [{ text: '   ', state: 'observed', evidence: [] }]
    doc.buildings[2].why = []
    const g = gatherFacts(doc, [hit('svc', 'building'), hit('repo', 'building')])
    expect(g.parts).toHaveLength(1)
    expect(g.parts[0].facts).toEqual([{ label: null, kind: 'about', text: 'An uncited claim.' }])
    expect(citedFacts(g)).toEqual([])
  })

  it('speaks of lines, outside parts, terms and tours, and skips what is gone', () => {
    const doc = labelledWorld()
    doc.glossary = { React: 'The library that builds the screens.', Empty: '  ' }
    const lineId = doc.edges[0].id
    const ext = doc.externals[0]
    const tour = doc.tours[0]
    const g = gatherFacts(doc, [hit(lineId, 'line'), hit(ext.id, 'external'), hit('tech:React', 'term', 'React'), hit('tech:Empty', 'term', 'Empty'), hit('tech:Missing', 'term'), hit(tour.id, 'tour'), hit('gone', 'building')])
    const by = (k: string) => g.parts.find((p) => p.kind === k)
    expect(by('line')?.name).toContain(' to ')
    expect(by('external')?.facts[0].text).toContain('is outside this project')
    expect(by('term')?.facts[0].text).toBe('React: The library that builds the screens.')
    expect(by('tour')?.facts[0].text).toBe(tour.steps[0].caption)
    expect(g.parts.filter((p) => p.kind === 'term')).toHaveLength(1)
  })

  it('a tour with no caption has nothing to say', () => {
    const doc = chainWorld()
    doc.tours = [{ id: 't', title: 'Tour', steps: [] }]
    expect(gatherFacts(doc, [hit('t', 'tour')]).parts).toEqual([])
    doc.tours = [{ id: 't', title: 'Tour', steps: [{ ids: ['svc'], caption: ' ' }] }]
    expect(gatherFacts(doc, [hit('t', 'tour')]).parts).toEqual([])
  })

  it('describes an outside part by its kind', () => {
    const doc = chainWorld()
    doc.externals = [{ id: 'x1', name: 'Disk', kind: 'files', fog: false }, { id: 'x2', name: 'Stripe', kind: 'provider', fog: false }]
    const g = gatherFacts(doc, [hit('x1', 'external'), hit('x2', 'external')])
    expect(g.parts.map((p) => p.facts[0].text)).toEqual(['Disk is outside this project: files.', 'Stripe is outside this project: a provider.'])
  })

  it('Labels gives one label per piece of evidence', () => {
    const l = new Labels()
    expect(l.of({ kind: 'file', ref: 'a' })).toBe('E1')
    expect(l.of({ kind: 'file', ref: 'b' })).toBe('E2')
    expect(l.of({ kind: 'file', ref: 'a' })).toBe('E1')
  })
})

describe('extractive answer', () => {
  it('speaks the first fact of the top parts, cited', () => {
    const g = gatherFacts(chainWorld(), [hit('svc', 'building'), hit('repo', 'building'), hit('db', 'building')])
    const { text, parts } = extractiveText(g)
    expect(parts).toHaveLength(MAX_SPOKEN_PARTS)
    expect(text).toBe('**Orders service**: Orders service does its own work in the app. [E1]\n**Order repository**: Order repository does its own work in the app. [E2]')
  })
  it('leaves off a second part that would make it too long, and the marker of an uncited fact', () => {
    const doc = chainWorld()
    doc.buildings[1].how = [{ text: Array.from({ length: 80 }, () => 'a').join(' ') + '.', state: 'observed', evidence: [] }]
    const g = gatherFacts(doc, [hit('svc', 'building'), hit('repo', 'building')])
    const { text, parts } = extractiveText(g)
    expect(parts.map((p) => p.id)).toEqual(['svc'])
    expect(text).not.toContain('[E')
  })
  it('plays actions from the parts: buildings focused, lines played with their ends', () => {
    const doc = chainWorld()
    const g = gatherFacts(doc, [hit('svc', 'building'), hit('e-svc-repo', 'line'), hit('svc', 'building'), hit('gone', 'line')])
    expect(actionsFor(doc, g.parts)).toEqual([{ type: 'focus', ids: ['svc', 'repo'] }, { type: 'flow', edgeIds: ['e-svc-repo'] }])
    expect(actionsFor(doc, [])).toEqual([])
    expect(actionBlock([])).toBe('')
    expect(actionBlock([{ type: 'reset' }])).toContain('```world-actions')
    // a line whose edge is not in the doc is skipped
    expect(actionsFor(doc, [{ id: 'nope', kind: 'line', name: 'n', facts: [] }])).toEqual([])
  })
})

describe('prompt', () => {
  it('keeps the facts in the token budget, cited only, and cut to a sentence', () => {
    const doc = chainWorld()
    const long = 'Sentence one is here. ' + 'x'.repeat(400)
    doc.buildings[1].how = [{ text: long, state: 'observed', evidence: [{ kind: 'file', ref: 'q' }] }]
    const g = gatherFacts(doc, [hit('svc', 'building'), hit('repo', 'building')])
    const { facts, parts } = promptFacts(g)
    expect(facts[0].text).toBe('Sentence one is here.')
    expect(parts).toHaveLength(2)
    const small = promptFacts(g, 5)
    expect(small.facts).toEqual([])
    expect(small.parts).toEqual([])
    const total = estimateTokens(facts.map((f) => `[${f.label}] ${f.part}: ${f.text}\n`).join(''))
    expect(total).toBeLessThanOrEqual(BRAIN_PROMPT_TOKENS)
  })
  it('skips uncited facts', () => {
    const doc = chainWorld()
    doc.buildings[1].how = [{ text: 'No evidence.', state: 'observed', evidence: [] }]
    expect(promptFacts(gatherFacts(doc, [hit('svc', 'building')])).facts).toEqual([])
  })
  it('cuts at a word when there is no sentence end', () => {
    const c = cut('word '.repeat(100))
    expect(c.length).toBeLessThanOrEqual(BRAIN_MAX_FACT_CHARS + 1)
    expect(c.endsWith('.')).toBe(true)
    expect(cut('x'.repeat(300)).length).toBeLessThanOrEqual(BRAIN_MAX_FACT_CHARS + 1)
    expect(cut('short')).toBe('short')
  })
  it('writes the user message and the schema', () => {
    expect(userPrompt('  how   does it? ', [{ label: 'E1', part: 'P', text: 'T.' }])).toBe('FACTS\n[E1] P: T.\n\nQUESTION\nhow does it?')
    expect(answerSchema(['E1', 'E2']).properties.cites.items.enum).toEqual(['E1', 'E2'])
    // facts that share evidence share a label; the grammar lists it once
    expect(answerSchema(['E1', 'E2', 'E2']).properties.cites.items.enum).toEqual(['E1', 'E2'])
    expect(SYSTEM_PROMPT).toContain('FACTS')
  })
})

describe('route', () => {
  it('weighs lines by what the world says about them', () => {
    const doc = chainWorld()
    expect(edgeWeight(doc.edges[0])).toBe(1)
  })
  it('finds the shortest route, preferring the better described one on a tie', () => {
    expect(bestRoute(tieWorld(), ['svc'], ['db'])?.edgeIds).toEqual(['e-svc-repo', 'e-repo-db'])
    expect(bestRoute(chainWorld(), ['web'], ['db'])).toEqual({ nodes: ['web', 'svc', 'repo', 'db'], edgeIds: ['e-web-svc', 'e-svc-repo', 'e-repo-db'] })
  })
  it('breaks a full tie by line id', () => {
    const doc = chainWorld()
    doc.edges = [
      { ...doc.edges[0], id: 'zz', from: 'web', to: 'repo' },
      { ...doc.edges[0], id: 'aa', from: 'web', to: 'svc' },
      { ...doc.edges[0], id: 'ab', from: 'svc', to: 'repo' },
      { ...doc.edges[0], id: 'cc', from: 'repo', to: 'db' }
    ]
    expect(bestRoute(doc, ['web'], ['db'])?.edgeIds).toEqual(['zz', 'cc'])
    doc.edges[0].how = []
    doc.edges[0].claims = []
    expect(bestRoute(doc, ['web'], ['db'])?.edgeIds).toEqual(['zz', 'cc'])
  })
  it('has no route for unreachable, too long, same ends or no ends', () => {
    expect(bestRoute(chainWorld(), ['db'], ['web'])).toBeNull()
    expect(bestRoute(chainWorld(), ['web'], ['rep'])).toBeNull()
    expect(bestRoute(chainWorld(), ['web'], ['web'])).toBeNull()
    expect(bestRoute(chainWorld(), [], ['web'])).toBeNull()
    expect(bestRoute(chainWorld(), ['web'], [])).toBeNull()
    expect(bestRoute(chainWorld(), ['web'], ['db'], 2)).toBeNull()
    expect(MAX_HOPS).toBe(8)
  })
  it('walks a two-way line either way, and lists neighbours', () => {
    const doc = chainWorld()
    doc.edges[2].twoWay = true
    expect(bestRoute(doc, ['db'], ['repo'])?.edgeIds).toEqual(['e-repo-db'])
    expect(arcsOf(doc).get('db')).toHaveLength(1)
    expect(lineNeighbours(doc, 'db', 'in')).toEqual([{ edgeId: 'e-repo-db', other: 'repo' }])
    expect(lineNeighbours(doc, 'db', 'out')).toEqual([{ edgeId: 'e-repo-db', other: 'repo' }])
    expect(lineNeighbours(doc, 'repo', 'in')).toEqual([{ edgeId: 'e-svc-repo', other: 'svc' }, { edgeId: 'e-repo-db', other: 'db' }])
    expect(lineNeighbours(chainWorld(), 'svc', 'out')).toEqual([{ edgeId: 'e-svc-repo', other: 'repo' }])
  })
  it('names the buildings nothing feeds', () => {
    expect(sourceBuildings(chainWorld())).toEqual(['web', 'rep'])
    const loop = chainWorld()
    loop.edges.push({ ...loop.edges[0], id: 'back1', from: 'db', to: 'web' }, { ...loop.edges[0], id: 'back2', from: 'db', to: 'rep' })
    expect(sourceBuildings(loop)).toEqual(['web', 'svc', 'repo', 'db', 'rep'])
  })
  it('limits the number of routes it weighs', () => {
    // 10 layers of 2 parts: 1024 shortest routes, only the cap is weighed, and a route is still found.
    const doc = chainWorld()
    doc.buildings = []
    doc.edges = []
    const layer = (i: number) => [`l${i}a`, `l${i}b`]
    const b = chainWorld().buildings[0]
    for (let i = 0; i < 6; i++) for (const id of layer(i)) doc.buildings.push({ ...b, id, name: id })
    doc.buildings.push({ ...b, id: 'start', name: 'start' }, { ...b, id: 'end', name: 'end' })
    const e = chainWorld().edges[0]
    for (const id of layer(0)) doc.edges.push({ ...e, id: `s-${id}`, from: 'start', to: id })
    for (let i = 0; i < 5; i++) for (const f of layer(i)) for (const t of layer(i + 1)) doc.edges.push({ ...e, id: `${f}-${t}`, from: f, to: t })
    for (const id of layer(5)) doc.edges.push({ ...e, id: `${id}-e`, from: id, to: 'end' })
    expect(bestRoute(doc, ['start'], ['end'])?.edgeIds).toHaveLength(7)
  })
})

describe('model config', () => {
  it('matches scripts/brain-model.json, which the download script reads', () => {
    const json = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', 'scripts', 'brain-model.json'), 'utf8')) as Record<string, unknown>
    expect(json).toEqual(MODEL)
    expect(BRAIN_CREDIT).toBe(MODEL.credit)
    expect(MODEL.credit).toContain('SmolLM2')
    expect(MODEL.minBytes).toBeLessThan(MODEL.bytes)
    expect(MODEL.maxBytes).toBeGreaterThan(MODEL.bytes)
  })
})
