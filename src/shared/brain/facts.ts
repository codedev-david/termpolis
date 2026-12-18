// The facts a retrieved part says, each with the evidence label it is cited by (package BRAIN). A fact is one claim
// of the part (how it works, why it is built so), the same text the card shows; the label is `E<n>` for the claim's
// first piece of evidence, the same labels askContext and parseAnswer use, so a cited answer shows the same chips.
// Nothing here is the model's: the facts, their labels and their order all come from the world. Pure and ES2020.
import type { AskHit, AskKind } from '../world/askIndex'
import { nodeName } from '../world/cardFacts'
import type { Claim, Evidence, WorldDoc } from '../world/types'

export interface Fact {
  /** `E<n>`, or null for a fact the world gives no evidence for (it can be said, never cited). */
  label: string | null
  kind: 'how' | 'why' | 'about'
  text: string
}

export interface PartFacts { id: string; kind: AskKind; name: string; facts: Fact[] }

export interface Gathered {
  parts: PartFacts[]
  /** Every label used, to the evidence it stands for. */
  labels: Record<string, Evidence>
}

/** The most facts one part gives. */
export const MAX_FACTS_PER_PART = 2

export class Labels {
  readonly labels: Record<string, Evidence> = {}
  private readonly byKey = new Map<string, string>()
  of(e: Evidence): string {
    const key = `${e.kind}\u0000${e.ref}`
    let l = this.byKey.get(key)
    if (l === undefined) {
      l = `E${this.byKey.size + 1}`
      this.byKey.set(key, l)
      this.labels[l] = { kind: e.kind, ref: e.ref }
    }
    return l
  }
}

const flat = (s: string): string => s.replace(/\s+/g, ' ').trim()

/** The part's claims worth saying: one how and one why that carry evidence first, then more of either; else the first claim, uncited. */
function claimFacts(how: Claim[], why: Claim[], labels: Labels): Fact[] {
  const cited = (kind: 'how' | 'why', list: Claim[]): Fact[] =>
    list.filter((c) => c.evidence.length > 0 && flat(c.text) !== '').map((c) => ({ label: labels.of(c.evidence[0]), kind, text: flat(c.text) }))
  const hows = cited('how', how)
  const whys = cited('why', why)
  const picked = [hows[0], whys[0], ...hows.slice(1), ...whys.slice(1)].filter((f): f is Fact => f !== undefined).slice(0, MAX_FACTS_PER_PART)
  if (picked.length > 0) return picked
  const any = [...how, ...why].find((c) => flat(c.text) !== '')
  return any ? [{ label: null, kind: 'about', text: flat(any.text) }] : []
}

/** The facts of the hits, in the hits' order. A hit that is no longer in the world is left out. */
export function gatherFacts(doc: WorldDoc, hits: AskHit[]): Gathered {
  const labels = new Labels()
  const parts: PartFacts[] = []
  for (const h of hits) {
    const b = doc.buildings.find((x) => x.id === h.id)
    if (b) { parts.push({ id: b.id, kind: 'building', name: b.name, facts: claimFacts(b.how, b.why, labels) }); continue }
    const e = doc.edges.find((x) => x.id === h.id)
    if (e) { parts.push({ id: e.id, kind: 'line', name: `${nodeName(doc, e.from)} to ${nodeName(doc, e.to)}`, facts: claimFacts(e.how, e.why, labels) }); continue }
    const x = doc.externals.find((y) => y.id === h.id)
    if (x) { parts.push({ id: x.id, kind: 'external', name: x.name, facts: [{ label: null, kind: 'about', text: `${x.name} is outside this project: ${x.kind === 'files' ? 'files' : `a ${x.kind}`}.` }] }); continue }
    if (h.kind === 'term' && h.id.startsWith('tech:')) {
      const meaning = doc.glossary[h.id.slice('tech:'.length)]
      if (typeof meaning === 'string' && flat(meaning) !== '') parts.push({ id: h.id, kind: 'term', name: h.name, facts: [{ label: null, kind: 'about', text: `${h.name}: ${flat(meaning)}` }] })
      continue
    }
    const t = doc.tours.find((y) => y.id === h.id)
    if (t) parts.push({ id: t.id, kind: 'tour', name: t.title, facts: t.steps.length > 0 && flat(t.steps[0].caption) !== '' ? [{ label: null, kind: 'about', text: flat(t.steps[0].caption) }] : [] })
  }
  return { parts: parts.filter((p) => p.facts.length > 0), labels: labels.labels }
}

/** Every fact that can be cited, in order. */
export const citedFacts = (g: Gathered): { part: PartFacts; fact: Fact }[] =>
  g.parts.flatMap((part) => part.facts.filter((f) => f.label !== null).map((fact) => ({ part, fact })))
