import { describe, expect, it } from 'vitest'
import { runCommand, type CommandOutcome } from '../../../src/shared/brain/commands'
import { parseAnswer } from '../../../src/shared/world/answerProtocol'
import { chainWorld, tieWorld, twoDatabaseWorld } from '../../fixtures/brain/commandWorlds'

const answer = (o: CommandOutcome): Extract<CommandOutcome, { type: 'answer' }> => {
  expect(o.type).toBe('answer')
  return o as Extract<CommandOutcome, { type: 'answer' }>
}

describe('reset phrases', () => {
  it.each(['reset', 'Reset!', 'go back', 'zoom out', 'show me the whole world', 'please reset the view', 'can you go back'])('%s resets', (q) => {
    const a = answer(runCommand(chainWorld(), q))
    expect(a.command).toBe('reset')
    expect(a.actions).toEqual([{ type: 'reset' }])
  })
})

describe('focus phrases', () => {
  it.each([
    ['zoom in on the orders service', 'svc'],
    ['Zoom in on Orders service', 'svc'],
    ['show me the order repository', 'repo'],
    ['take me to the web screen', 'web'],
    ['go to the orders store', 'db'],
    ['where is the report builder?', 'rep'],
    ['focus on the repository feature', 'repo']
  ])('%s focuses %s', (q, id) => {
    const a = answer(runCommand(chainWorld(), q))
    expect(a.command).toBe('focus')
    expect(a.actions).toEqual([{ type: 'focus', ids: [id] }])
  })

  it('highlights and opens', () => {
    expect(answer(runCommand(chainWorld(), 'highlight the order repository')).actions).toEqual([{ type: 'highlight', ids: ['repo'] }])
    expect(answer(runCommand(chainWorld(), 'open the orders service')).actions).toEqual([{ type: 'focus', ids: ['svc'] }, { type: 'openCard', id: 'svc' }])
  })

  it('focuses a district by its name', () => {
    expect(answer(runCommand(chainWorld(), 'zoom in on core')).actions).toEqual([{ type: 'focus', ids: ['d1'] }])
  })

  it('says a first fact of the part, cited', () => {
    const a = answer(runCommand(chainWorld(), 'zoom in on the orders service'))
    const p = parseAnswer(a.raw, chainWorld(), a.labels)
    expect(p.text).toContain('Orders service does its own work')
    expect(p.evidence.length).toBe(1)
    expect(p.dropped).toBe(0)
  })

  it('leaves questions and unknown targets to the ordinary path', () => {
    for (const q of ['show me how the orders service works', 'show me', 'open a ticket for the printer', 'zoom in on the weather', 'what does the orders service do', '', 'tell me about the repository'])
      expect(runCommand(chainWorld(), q)).toEqual({ type: 'none' })
  })

  it('hands a name that fits two parts to the agent, naming them', () => {
    const doc = chainWorld()
    doc.buildings.push({ ...doc.buildings[1], id: 'svc2', name: 'Orders service' })
    const o = runCommand(doc, 'zoom in on the orders service')
    expect(o).toMatchObject({ type: 'handoff', reason: 'ambiguous' })
    expect((o as { note: string }).note).toContain('Orders service, Orders service')
  })

  it('an empty world is no command', () => {
    const doc = chainWorld()
    doc.buildings = []
    expect(runCommand(doc, 'reset')).toEqual({ type: 'none' })
  })
})

describe('path and flow phrases', () => {
  const route = (q: string, doc = chainWorld(), selection: string[] = []) => answer(runCommand(doc, q, selection))

  it('David\'s example: the path this app takes to pass data to the database', () => {
    const a = route('show the path this app takes to pass data to the database')
    expect(a.command).toBe('flow')
    expect(a.actions).toEqual([{ type: 'focus', ids: ['web', 'db'] }, { type: 'flow', edgeIds: ['e-web-svc', 'e-svc-repo', 'e-repo-db'] }])
    const p = parseAnswer(a.raw, chainWorld(), a.labels)
    expect(p.dropped).toBe(0)
    expect(p.actions).toHaveLength(2)
    expect(p.text).toContain('Orders store')
    expect(p.text).toContain('Orders service')
    expect(p.text).toContain('3 steps')
    expect(p.evidence.length).toBeGreaterThan(0)
    expect(p.sentences.every((s) => s.actions.length > 0 || !/\[A\d\]/.test(s.text))).toBe(true)
  })

  it.each([
    'how does the orders service get to the orders store',
    'show the flow from the web screen to the order repository',
    'what is the route between the web screen and the database'
  ])('%s plays a route', (q) => {
    const a = route(q)
    expect(a.command).toBe('flow')
    expect(a.actions[1]).toMatchObject({ type: 'flow' })
  })

  it('resolves the concept by technology, and a part named for it first', () => {
    expect(route('path from the web screen to the database').actions[0]).toEqual({ type: 'focus', ids: ['web', 'db'] })
    const doc = chainWorld()
    doc.buildings.push({ ...doc.buildings[4], id: 'named-db', name: 'Database layer' })
    doc.edges.push({ ...doc.edges[2], id: 'e-repo-named', to: 'named-db' })
    expect(route('path from the web screen to the database', doc).actions[0]).toEqual({ type: 'focus', ids: ['web', 'named-db'] })
  })

  it('starts from the selection when there is one', () => {
    const a = route('how does this app get to the orders store', chainWorld(), ['svc'])
    expect(a.actions[1]).toEqual({ type: 'flow', edgeIds: ['e-svc-repo', 'e-repo-db'] })
  })

  it('takes the shortest route, then the one the world says more about', () => {
    const a = route('path from the orders service to the orders store', tieWorld())
    expect(a.actions[1]).toEqual({ type: 'flow', edgeIds: ['e-svc-repo', 'e-repo-db'] })
  })

  it('goes both ways over a two-way line', () => {
    const doc = chainWorld()
    doc.edges.forEach((e) => { e.twoWay = true })
    expect(route('how does the orders store get to the web screen', doc).command).toBe('flow')
    // and a one-way line is not walked backwards
    expect(runCommand(chainWorld(), 'how does the orders store get to the web screen')).toMatchObject({ type: 'handoff', reason: 'no-route' })
  })

  it('two databases: says so and hands off, naming both', () => {
    const o = runCommand(twoDatabaseWorld(), 'show the path this app takes to pass data to the database')
    expect(o).toMatchObject({ type: 'handoff', reason: 'ambiguous' })
    const note = (o as { note: string }).note
    expect(note).toContain('Orders store')
    expect(note).toContain('Audit log')
  })

  it('no route: says so and hands off, never invents a line', () => {
    const o = runCommand(chainWorld(), 'how does the web screen get to the report builder')
    expect(o).toEqual({ type: 'handoff', reason: 'no-route', note: 'the map shows no route from Web screen to Report builder' })
    expect(runCommand(chainWorld(), 'path from the orders store to the web screen')).toMatchObject({ type: 'handoff', reason: 'no-route' })
  })

  it('a concept the world has no part for is said plainly', () => {
    const doc = chainWorld()
    doc.buildings = doc.buildings.filter((b) => b.id !== 'db')
    doc.edges = doc.edges.filter((e) => e.id !== 'e-repo-db')
    const o = runCommand(doc, 'path from the web screen to the database')
    expect(o).toMatchObject({ type: 'handoff', reason: 'unclear' })
    expect((o as { note: string }).note).toContain('"database"')
  })

  it('same part at both ends is unclear', () => {
    expect(runCommand(chainWorld(), 'path from the orders store to the database')).toMatchObject({ type: 'handoff', reason: 'unclear' })
  })

  it('refuses a route longer than the cap', () => {
    const doc = chainWorld()
    for (let i = 0; i < 9; i++) {
      doc.buildings.push({ ...doc.buildings[0], id: `n${i}`, name: `Hop${i === 0 ? 'zero' : 'x'.repeat(i)}` })
    }
    doc.edges = [doc.edges[0]]
    const ids = ['web', ...Array.from({ length: 9 }, (_, i) => `n${i}`)]
    for (let i = 0; i + 1 < ids.length; i++) doc.edges.push({ ...doc.edges[0], id: `long${i}`, from: ids[i], to: ids[i + 1] })
    expect(runCommand(doc, 'path from the web screen to hopxxxxxxxx')).toMatchObject({ type: 'handoff', reason: 'no-route' })
  })
})

describe('neighbour phrases', () => {
  it('what calls X', () => {
    const a = answer(runCommand(chainWorld(), 'what calls the order repository'))
    expect(a.command).toBe('neighbours')
    expect(a.actions).toEqual([{ type: 'focus', ids: ['repo', 'svc'] }, { type: 'flow', edgeIds: ['e-svc-repo'] }])
    expect(parseAnswer(a.raw, chainWorld(), a.labels).text).toContain('**Orders service** sends data to **Order repository**')
  })

  it('what talks to the database', () => {
    const a = answer(runCommand(chainWorld(), 'what talks to the database?'))
    expect(a.actions[1]).toEqual({ type: 'flow', edgeIds: ['e-repo-db'] })
  })

  it('what does X call', () => {
    const a = answer(runCommand(twoDatabaseWorld(), 'what does the orders service call'))
    expect(a.actions[1]).toEqual({ type: 'flow', edgeIds: ['e-svc-repo', 'e-svc-audit'] })
  })

  it('what is connected to X goes both ways', () => {
    const a = answer(runCommand(chainWorld(), 'what is connected to the orders service'))
    expect(a.actions[1]).toEqual({ type: 'flow', edgeIds: ['e-web-svc', 'e-svc-repo'] })
  })

  it('nothing calls a part: no route, hand off', () => {
    expect(runCommand(chainWorld(), 'what calls the web screen')).toMatchObject({ type: 'handoff', reason: 'no-route' })
  })

  it('two databases are ambiguous here too', () => {
    expect(runCommand(twoDatabaseWorld(), 'what calls the database')).toMatchObject({ type: 'handoff', reason: 'ambiguous' })
  })
})
