// The extractive answer (package BRAIN): the retrieved parts' own claims, said as the cards say them, each cited.
// It is what an answer falls back to whenever the model's phrasing is missing, late or rejected, and it is the
// answer when the model is not installed. Nothing in it is generated. Pure and ES2020.
import type { WorldAction, WorldDoc } from '../world/types'
import { BRAIN_MAX_WORDS } from './config'
import type { Gathered, PartFacts } from './facts'
import { cut } from './prompt'

const sentence = (s: string): string => { const t = s.replace(/\s+/g, ' ').trim(); return /[.!?]$/.test(t) ? t : `${t}.` }

/** The most parts one extractive answer speaks of. */
export const MAX_SPOKEN_PARTS = 2
/** The longest one spoken fact is, in characters (about 25 words). */
export const SPOKEN_FACT_CHARS = 160

/** The extractive text, with `[E<n>]` markers on the facts that carry evidence, within the spoken-length cap, and the parts it speaks of. */
export function extractiveText(g: Gathered): { text: string; parts: PartFacts[] } {
  const out: string[] = []
  const spoken: PartFacts[] = []
  let used = 0
  for (const p of g.parts.slice(0, MAX_SPOKEN_PARTS)) {
    const f = p.facts[0]
    const line = `**${p.name}**: ${sentence(cut(f.text, SPOKEN_FACT_CHARS))}`
    const n = line.split(/\s+/).length
    // The first part always speaks; the next only when it still fits a spoken answer.
    if (out.length > 0 && used + n > BRAIN_MAX_WORDS + 10) break
    used += n
    spoken.push(p)
    out.push(f.label ? `${line} [${f.label}]` : line)
  }
  return { text: out.join('\n'), parts: spoken }
}

/** The steps that show an answer in the world, from the parts it speaks of (never from the model): buildings are focused, lines played. */
export function actionsFor(doc: WorldDoc, parts: PartFacts[]): WorldAction[] {
  const buildings = new Set(doc.buildings.map((b) => b.id))
  const focus: string[] = []
  const flow: string[] = []
  for (const p of parts) {
    if (p.kind === 'building' && buildings.has(p.id)) { if (focus.indexOf(p.id) < 0) focus.push(p.id) }
    else if (p.kind === 'line') {
      const e = doc.edges.find((x) => x.id === p.id)
      if (!e) continue
      flow.push(e.id)
      for (const end of [e.from, e.to]) if (buildings.has(end) && focus.indexOf(end) < 0) focus.push(end)
    }
  }
  const actions: WorldAction[] = []
  if (focus.length > 0) actions.push({ type: 'focus', ids: focus })
  if (flow.length > 0) actions.push({ type: 'flow', edgeIds: flow })
  return actions
}

/** The fenced block parseAnswer reads, or nothing for no steps. */
export const actionBlock = (actions: WorldAction[]): string =>
  actions.length === 0 ? '' : `\n\`\`\`world-actions\n${JSON.stringify(actions)}\n\`\`\``
