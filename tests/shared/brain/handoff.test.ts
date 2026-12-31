import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { askKind, HANDOFF_WORDS, routeOf, UNKNOWN_SHARE } from '../../../src/shared/brain/handoff'
import { buildIndex, retrieve, KEYWORD_FLOOR, type Retrieval } from '../../../src/shared/brain/retrieve'
import { gatherFacts } from '../../../src/shared/brain/facts'
import { validateWorld } from '../../../src/shared/world/validate'

const dir = join(__dirname, '..', '..', 'fixtures', 'world')
const world = () => {
  const c = validateWorld(JSON.parse(readFileSync(join(dir, 'termpolis.world.json'), 'utf8')))
  if (!c.ok) throw new Error(c.errors.join('; '))
  return c.doc
}

describe('askKind', () => {
  it.each([
    ['add a button to the settings page', 'change'],
    ['Can you please fix the proxy', 'change'],
    ['could you rename the memory host', 'change'],
    ['how do I fix the proxy', 'change'],
    ['how would we add a cache here', 'change'],
    ['refactor the terminal host', 'change'],
    ['help me migrate to postgres', 'change'],
    ['why is the build failing', 'diagnosis'],
    ['why does the proxy keep crashing', 'diagnosis'],
    ['what is wrong with the relay', 'diagnosis'],
    ['the terminal is not working', 'diagnosis'],
    ['where may this app be slow?', 'speed'],
    ['which part is the slowest', 'speed'],
    ['show me the bottlenecks', 'speed'],
    ['any performance problems in checkout?', 'speed'],
    ['what is the latency of the payment calls', 'speed'],
    ['which part has the most errors', 'speed'],
    ['who wrote the proxy', 'history'],
    ['when was the memory host added', 'history'],
    ['what was the last commit', 'history'],
    ['is the build green', 'live'],
    ['what is the status of the pipeline', 'live'],
    ['how many users do we have', 'live'],
    ['is shop-db down?', 'live'],
    ['which services are down', 'live'],
    ['is the checkout service healthy?', 'live'],
    ['is anything unhealthy', 'live'],
    ['what is deployed?', 'live'],
    ['is the api deployed in Azure', 'live'],
    ['what is running in AWS?', 'live'],
    ['what runs in the cloud', 'live'],
    ['which cloud services does this app use', 'live'],
    ['which requests failed today', 'live'],
    ['how many errors did checkout have', 'speed'],
    ['how many exceptions did checkout have', 'live'],
    ['how many calls failed in the last 24 hours', 'live']
  ])('%s goes to the agent as %s', (q, kind) => expect(askKind(q)).toBe(kind))

  it.each([
    'how does the token proxy work',
    'why was the memory host built this way',
    'what draws the 3D city',
    'show me the terminal host',
    'where do the terminal shells actually run',
    'what makes the proxy fast',
    'explain how the app is built',
    'which part talks to Azure',
    'what does the AWS client do',
    'how is the cloud panel drawn',
    'how does the drop-down menu work',
    'how is the app shut down',
    'what handles errors',
    'how does the deploy script work',
    'where are failed requests retried'
  ])('%s is world content', (q) => expect(askKind(q)).toBeNull())
})

const retrieval = (over: Partial<Retrieval> = {}): Retrieval => ({
  hits: [{ id: 'b', kind: 'building', name: 'B', first: '' }], topKeyword: 5, topName: 0, words: 4, missing: 0, missingWords: [], confident: true, ...over
})

describe('routeOf', () => {
  it('answers locally when the map has it', () => expect(routeOf('how does the proxy work', retrieval(), true)).toEqual({ route: 'local' }))
  it('puts the ask kind first', () => expect(routeOf('fix the proxy', retrieval(), true)).toEqual({ route: 'agent', reason: 'change' }))
  it('hands off no hits, and no confidence', () => {
    expect(routeOf('what is the weather', retrieval({ hits: [], confident: false }), false)).toEqual({ route: 'agent', reason: 'not-found' })
    expect(routeOf('what is the weather', retrieval({ confident: false }), true)).toEqual({ route: 'agent', reason: 'not-found' })
  })
  it('hands off when half the words are not in the map', () => {
    expect(routeOf('tell me about frobnicating widgets', retrieval({ words: 4, missing: 4 * UNKNOWN_SHARE }), true)).toEqual({ route: 'agent', reason: 'unknown-word' })
    expect(routeOf('tell me about the proxy widgets', retrieval({ words: 4, missing: 1 }), true)).toEqual({ route: 'local' })
  })
  it('hands off a code-like name the map lacks, but not one it has', () => {
    for (const q of ['how does fooBarBaz.ts work', 'what is my_helper', 'what does run() do', 'what is in src/foo/bar.ts'])
      expect(routeOf(q, retrieval({ missing: 1 }), true)).toEqual({ route: 'agent', reason: 'unknown-word' })
    expect(routeOf('how does fooBarBaz.ts work', retrieval({ missing: 0 }), true)).toEqual({ route: 'local' })
  })
  it('hands off a part with nothing written down', () => expect(routeOf('what is the proxy', retrieval(), false)).toEqual({ route: 'agent', reason: 'no-facts' }))
  it('has plain words for every reason', () => {
    for (const w of Object.values(HANDOFF_WORDS)) expect(w).toMatch(/^[a-z]/)
    expect(Object.keys(HANDOFF_WORDS).length).toBe(11)
  })
})

describe('on the Termpolis world', () => {
  const doc = world()
  const index = buildIndex(doc)
  const decide = (q: string) => {
    const r = retrieve(index, q)
    return { r, route: routeOf(q, r, gatherFacts(doc, r.hits).parts.length > 0) }
  }

  it('answers the 15 fixture questions locally', () => {
    const qs = JSON.parse(readFileSync(join(dir, 'askQuestions.json'), 'utf8')) as { q: string }[]
    const wrong = qs.filter(({ q }) => decide(q).route.route !== 'local').map(({ q }) => q)
    expect(wrong).toEqual([])
  })

  it.each([
    ['what is the weather in Paris', 'not-found'],
    ['what is the capital of France', 'not-found'],
    ['why is the build failing', 'diagnosis'],
    ['add a button to the settings page', 'change'],
    ['how does fooBarBaz.ts work', 'unknown-word']
  ])('%s goes to the agent (%s)', (q, reason) => expect(decide(q).route).toEqual({ route: 'agent', reason }))

  it('reads a name as confident, and the floor is the keyword score of the weakest fixture question', () => {
    expect(decide('what does the token proxy do').r.topName).toBeGreaterThanOrEqual(1)
    expect(KEYWORD_FLOOR).toBeLessThan(4.8)
  })

  it('uses meaning scores when it is given them', () => {
    const q = 'what draws the 3D city'
    const smart = index.entries.map((e) => (e.id === 'b-lumo-pane' ? 1 : 0))
    expect(retrieve(index, q, smart).hits[0].id).toBe('b-lumo-pane')
    // scores of the wrong length are ignored
    expect(retrieve(index, q, [1]).hits.length).toBeGreaterThan(0)
  })
})
