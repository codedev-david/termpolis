// Point-and-ask: "what is this?" and "what does this connect to?" mean the building the person has selected (or pointed at,
// which the gesture package turns into a selection). Pure: the question, the selection ids the viewer reports and the
// world's names go in; the question the agent should be asked comes out.
import type { WorldDoc } from '../../../../shared/world/types'

export type Deictic =
  /** Not about a pointed-at thing: ask it as it is. */
  | { kind: 'pass' }
  /** About "this" and a part is selected: ask about it by name. */
  | { kind: 'resolved'; question: string; name: string }
  /** About "this" and nothing is selected: tell the person to point first. */
  | { kind: 'needs-target' }

/** "it" as the thing asked about: after a question verb or a preposition, and not "it all". */
const IT_ONLY = '(?<=\\b(?:is|does|do|did|are|can|will|about|to|with|from|of)\\s)it\\b(?!\\s+all\\b)'
const IT = '\\b(?:is|does|do|did|are|can|will|about|to|with|from|of)\\s+it\\b(?!\\s+all\\b)'
const NOUNS = 'one|building|part|thing|place|service|module|piece|box|block|district|line|connection|arrow'
/** Words after "this" that name something else than a pointed part ("this repo", "that file"). */
const NOT_POINTED = /\b(this|that|these|those)\s+(repo|repository|project|world|app|codebase|city|map|file|folder|test|bug|error|change|commit|branch|answer|question|time|week|year|release|version)\b/i
/** The pointed-at thing as a word: this, these, those, here, a bare "that" (not the conjunction), and "it" in a question about it. */
const DEICTIC = new RegExp(`\\b(this|these|those|here)\\b|\\bthat(\\s+(${NOUNS})\\b|\\s*[?.!]*$|\\s+(is|does|connects|talks|depends|calls|uses)\\b)|${IT}`, 'i')
/** One pass over the question, so a name that holds "it" or "this" is never changed again. */
const REPLACE = new RegExp(`\\b(?:this|that)\\s+(?:${NOUNS})\\b|\\b(this|that|these|those)\\b|\\b(here)\\b|(${IT_ONLY})`, 'gi')

/** The name of a building, an external or a district in the world (an edge is named by its two ends); the id when none. */
export function nameOfPart(doc: WorldDoc | null | undefined, id: string): string {
  if (!doc) return id
  const b = doc.buildings.find((x) => x.id === id)
  if (b) return b.name
  const x = doc.externals.find((e) => e.id === id)
  if (x) return x.name
  const d = doc.districts.find((e) => e.id === id) as { name?: string } | undefined
  if (d?.name) return d.name
  const e = doc.edges.find((ed) => ed.id === id)
  if (e) return `${nameOfPart(doc, e.from)} to ${nameOfPart(doc, e.to)}`
  return id
}

export function resolveDeictic(question: string, selection: readonly string[], doc?: WorldDoc | null): Deictic {
  const q = question.trim()
  if (q === '' || NOT_POINTED.test(q) || !DEICTIC.test(q)) return { kind: 'pass' }
  if (selection.length === 0) return { kind: 'needs-target' }
  const name = nameOfPart(doc, selection[0])
  const out = q.replace(REPLACE, (...g: unknown[]) => (g[2] ? `at "${name}"` : `"${name}"`))
  return { kind: 'resolved', question: out, name }
}

/** What is said when "this" was asked with nothing selected. */
export const POINT_FIRST = 'Click a building, then ask again. Or tell me its name.'
