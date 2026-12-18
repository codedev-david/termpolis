// The command layer (package BRAIN): phrases that ask the world to do something, answered with no model at all.
// "Zoom in on the checkout", "show me the orders service", "open the proxy", "reset" move the camera; "show the
// path this app takes to pass data to the database", "how does the proxy get to the cache", "what calls the
// repository" play a route over the lines the world records. Parts are found by name (the Ask index's own name
// fit), a concept such as "database" by the technology the buildings run on, and every route is the shortest path
// over the world's real lines. Nothing is invented: when a name fits more than one part, when a concept has no part,
// or when the world shows no route, the outcome is a hand-off to the person's own agent, with a plain reason.
// Pure and ES2020.
import { tokenize } from '../world/askIndex'
import type { Evidence, WorldAction, WorldDoc } from '../world/types'
import { Labels } from './facts'
import { bestRoute, lineNeighbours, sourceBuildings } from './route'
import type { HandoffReason } from './handoff'

export type CommandKind = 'focus' | 'highlight' | 'openCard' | 'reset' | 'flow' | 'neighbours'

export type CommandOutcome =
  | { type: 'none' }
  | { type: 'handoff'; reason: HandoffReason; note: string }
  | { type: 'answer'; command: CommandKind; raw: string; labels: Record<string, Evidence>; actions: WorldAction[] }

const NONE: CommandOutcome = { type: 'none' }

/** The most lines a "what calls X" answer plays at once. */
export const MAX_NEIGHBOUR_LINES = 12
/** The most part names a spoken caption lists. */
const MAX_NAMED = 6

// ---------------- the world's parts, by name ----------------
interface Node { id: string; name: string; kind: 'building' | 'external' | 'district'; toks: string[] }

const nodesOf = (doc: WorldDoc): Node[] => {
  const mk = (id: string, name: string, kind: Node['kind']): Node => ({ id, name, kind, toks: Array.from(new Set(tokenize(name))) })
  return [
    ...doc.buildings.map((b) => mk(b.id, b.name, 'building')),
    ...doc.externals.map((x) => mk(x.id, x.name, 'external')),
    ...doc.districts.map((d) => mk(d.id, d.name, 'district'))
  ].filter((n) => n.toks.length > 0)
}

interface Tok { t: string; i: number }
const tokensOf = (q: string): Tok[] => {
  const out: Tok[] = []
  q.normalize('NFC').split(/[^\p{L}\p{N}]+/u).filter((w) => w !== '').forEach((w, i) => { for (const t of tokenize(w)) out.push({ t, i }) })
  return out
}

/** Words of a command or a path question that name no part. */
const FILLER = new Set(('path route flow flows pass send get gets reach reaches call calls talk talks connect connects data request requests ' +
  'take takes goes go travel travels move show trace follow draw play highlight me system thing end way work works happen happens need ' +
  'feature service module component area section code folder page screen piece bit zoom focus open find look point bring pull take ' +
  'where please jarvis').split(' '))

/** A word for a kind of part, and the technologies its buildings run on. */
const CONCEPTS: Record<string, { label: string; techs: string[] }> = {
  database: { label: 'database', techs: ['sqlite', 'postgresql', 'postgres', 'mysql', 'mariadb', 'mongodb', 'sql server', 'dynamodb', 'cosmos db', 'oracle', 'firestore', 'cassandra', 'couchdb'] },
  db: { label: 'database', techs: ['sqlite', 'postgresql', 'postgres', 'mysql', 'mariadb', 'mongodb', 'sql server', 'dynamodb', 'cosmos db', 'oracle', 'firestore', 'cassandra', 'couchdb'] },
  datastore: { label: 'database', techs: ['sqlite', 'postgresql', 'postgres', 'mysql', 'mariadb', 'mongodb', 'sql server', 'dynamodb', 'cosmos db', 'oracle', 'firestore', 'cassandra', 'couchdb'] },
  cache: { label: 'cache', techs: ['redis', 'memcached'] },
  queue: { label: 'queue', techs: ['rabbitmq', 'kafka', 'sqs', 'service bus', 'bullmq'] }
}

interface Mention { pos: number; ids: string[]; names: string[]; label: string; set: boolean; concept: boolean }

const names = (doc: WorldDoc, ids: string[]): string[] => ids.map((id) => nodesOf(doc).find((n) => n.id === id)?.name ?? id)

/** The parts a concept word stands for: those named for it, else those that run on one of its technologies. */
function conceptParts(doc: WorldDoc, key: string, nodes: Node[]): string[] {
  const c = CONCEPTS[key]
  const word = tokenize(key)[0] ?? key
  const named = nodes.filter((n) => n.kind !== 'district' && (n.toks.includes(word) || n.toks.includes(tokenize(c.label)[0])))
  if (named.length > 0) return named.map((n) => n.id)
  return doc.buildings
    .filter((b) => [b.techLabel, ...b.stack].some((t) => c.techs.includes(t.toLowerCase())))
    .map((b) => b.id)
}

/** Every part, set or concept the question names, in the order it names them. */
function mentionsOf(doc: WorldDoc, toks: Tok[]): Mention[] {
  const nodes = nodesOf(doc)
  const claimed = new Set<number>()
  const out: Mention[] = []
  // 1. A part whose whole name the question says (the longest names first, so "token proxy" is not read as "proxy").
  const groups = new Map<string, Node[]>()
  for (const n of nodes) { const k = [...n.toks].sort().join(' '); const g = groups.get(k); if (g) g.push(n); else groups.set(k, [n]) }
  const ordered = Array.from(groups.values()).sort((a, b) => b[0].toks.length - a[0].toks.length)
  for (const g of ordered) {
    const slots: number[] = []
    for (const t of g[0].toks) {
      const at = toks.findIndex((x, k) => x.t === t && !claimed.has(k) && slots.indexOf(k) < 0)
      if (at < 0) break
      slots.push(at)
    }
    if (slots.length !== g[0].toks.length) continue
    const words = slots.map((k) => toks[k].i)
    if (Math.max(...words) - Math.min(...words) > g[0].toks.length + 1) continue
    slots.forEach((k) => claimed.add(k))
    const set = g.length === 1 && g[0].kind === 'district'
    out.push({ pos: Math.min(...words), ids: set ? doc.buildings.filter((b) => b.districtId === g[0].id).map((b) => b.id) : g.map((n) => n.id), names: g.map((n) => n.name), label: g[0].name, set, concept: false })
  }
  // 2. A concept word ("database").
  toks.forEach((x, k) => {
    if (claimed.has(k) || CONCEPTS[x.t] === undefined) return
    claimed.add(k)
    const ids = conceptParts(doc, x.t, nodes)
    out.push({ pos: x.i, ids, names: names(doc, ids), label: CONCEPTS[x.t].label, set: false, concept: true })
  })
  // 3. A run of words that is part of a name ("session" for "Session store service").
  let run: number[] = []
  const flush = (): void => {
    if (run.length === 0) return
    const words = run.map((k) => toks[k].t)
    const fits = (w: string[]): Node[] => nodes.filter((n) => w.every((t) => n.toks.includes(t)))
    let hit = fits(words)
    let used = run
    if (hit.length === 0 && run.length > 1) {
      for (const k of run) { const h = fits([toks[k].t]); if (h.length > 0) { hit = h; used = [k]; break } }
    }
    if (hit.length > 0) {
      used.forEach((k) => claimed.add(k))
      const set = hit.length === 1 && hit[0].kind === 'district'
      out.push({ pos: toks[used[0]].i, ids: set ? doc.buildings.filter((b) => b.districtId === hit[0].id).map((b) => b.id) : hit.map((n) => n.id), names: hit.map((n) => n.name), label: used.map((k) => toks[k].t).join(' '), set, concept: false })
    }
    run = []
  }
  toks.forEach((x, k) => {
    if (claimed.has(k) || FILLER.has(x.t) || (run.length > 0 && x.i - toks[run[run.length - 1]].i > 1)) flush()
    if (!claimed.has(k) && !FILLER.has(x.t)) run.push(k)
  })
  flush()
  return out.sort((a, b) => a.pos - b.pos)
}

// ---------------- phrasing ----------------
const clean = (question: string): string =>
  question.normalize('NFC').toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/[^\p{L}\p{N}' ]+/gu, ' ').replace(/\s+/g, ' ').trim()
    .replace(/^(?:(?:hey |ok |okay |so |now |please |jarvis )+)/, '')
    .replace(/^(?:(?:can|could|would|will) you(?: please)? |i(?:'d| would) like you to |i want you to |let'?s |go ahead and )/, '')
    .replace(/ please$/, '')

const RESET = /^(?:reset(?: (?:it|the (?:view|map|world|camera)|everything))?|go back|back|zoom out|start over|show (?:me )?(?:the )?(?:whole|entire|full|big) (?:world|map|picture|thing|app)|show (?:me )?everything|back to (?:the )?(?:start|overview|top|beginning)|clear(?: (?:it|the (?:view|map|screen)))?|show (?:me )?(?:the )?overview)$/
const FLOW_WORD = /\b(?:path|route|flow|flows|pass(?:es)? (?:the )?(?:data|a request|requests)?|(?:get|gets|go|goes|travel|travels|flow|flows|reach|reaches) (?:to|into)|send(?:s)? (?:the )?(?:data|a request|requests)?|reach(?:es)?|talk(?:s)? to|connect(?:s)? to)\b/
const BETWEEN = /\bfrom\b.+\b(?:to|into)\b|\bbetween\b.+\band\b/
const IMPLICIT_START = /\b(?:this|the|my|our) (?:app|application|system|project|codebase)\b|\bthe whole (?:app|system|thing)\b|\bdata (?:get|gets|go|goes|flow|flows|travel|travels|reach|reaches|end up)\b|\b(?:a|the) request (?:get|gets|go|goes|flow|flows|travel|travels|reach|reaches)\b/
const INCOMING = /\b(?:what|which|who)(?: \w+)? (?:calls?|talks? to|uses?|depends? on|reaches|connects? to|sends? (?:\w+ )?to|writes? to|feeds?|goes? into|go into|is connected to|are connected to|connects?)\b/
const OUTGOING = /\bwhat does\b/
const NEIGHBOUR_VERB = /\b(?:calls?|talks? to|uses?|depends? on|reaches|connects? to|connected to|sends? (?:\w+ )?to|writes? to|feeds?|goes? into|go into|linked to)\b/

const FOCUS_VERBS: { re: RegExp; command: 'focus' | 'highlight' | 'openCard' }[] = [
  { re: /^(?:zoom(?: in)?|move in|get closer) (?:on|to|onto|at|into)\s+/, command: 'focus' },
  { re: /^zoom(?: in)?\s+(?!on |to |into |out)/, command: 'focus' },
  { re: /^(?:focus(?: in)?(?: on)?|center(?: on)?|centre(?: on)?)\s+/, command: 'focus' },
  { re: /^(?:take me to|bring me to|go to|jump to|navigate to|head to|scroll to|fly to|show me where|where is|where's|where are|find|locate)\s+/, command: 'focus' },
  { re: /^(?:highlight|light up|mark|point (?:me )?(?:to|at))\s+/, command: 'highlight' },
  { re: /^(?:open|pull up|bring up|show me the card for|show the card for|open the card for|open up)\s+/, command: 'openCard' },
  { re: /^(?:show(?: me)?|look at|display|view)\s+/, command: 'focus' }
]
const QUESTION_LEAD = /^(?:(?:the )?(?:way|how|why|what|when|who|whether|which|if|that)\b|me how|me why|me what)/

const NOISE = /\b(?:feature|service|module|component|area|part|section|code|folder|page|screen|piece|bit|please|for me)\b/g
const squash = (s: string): string => s.replace(/\b(?:the|a|an|my|our|this|that|of)\b/g, ' ').replace(/\s+/g, ' ').trim()

// ---------------- the answer ----------------
const bold = (name: string): string => `**${name}**`
const joinNames = (list: string[]): string => {
  const shown = list.slice(0, MAX_NAMED).map(bold)
  const more = list.length - shown.length
  if (more > 0) shown.push(`${more} more`)
  return shown.length <= 1 ? (shown[0] ?? '') : `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`
}
const sentence = (s: string): string => { const t = s.replace(/\s+/g, ' ').trim(); return /[.!?]$/.test(t) ? t : `${t}.` }

const block = (actions: WorldAction[]): string => `\n\`\`\`world-actions\n${JSON.stringify(actions)}\n\`\`\``

const inWorld = (doc: WorldDoc, id: string): boolean => doc.buildings.some((b) => b.id === id) || doc.districts.some((d) => d.id === id)
const buildingIds = (doc: WorldDoc, ids: string[]): string[] => ids.filter((id) => doc.buildings.some((b) => b.id === id))

/** One cited fact of a building, said after its name ("Here is X. It does ... [E1]"). */
function aboutBuilding(doc: WorldDoc, id: string, labels: Labels): string {
  const b = doc.buildings.find((x) => x.id === id)
  if (!b) return ''
  const claim = b.how.find((c) => c.evidence.length > 0 && c.text.trim() !== '')
  return claim ? ` ${sentence(claim.text)} [${labels.of(claim.evidence[0])}]` : ''
}

const hand = (reason: HandoffReason, note: string): CommandOutcome => ({ type: 'handoff', reason, note })
const quoted = (m: Mention): string => `"${m.label}"`
const ambiguous = (m: Mention): CommandOutcome =>
  m.ids.length === 0
    ? hand('unclear', `the map has no part I can match to ${quoted(m)}`)
    : hand('ambiguous', `more than one part fits ${quoted(m)}: ${m.names.slice(0, MAX_NAMED).join(', ')}`)
const isOne = (m: Mention): boolean => m.set ? m.ids.length > 0 : m.ids.length === 1

function focusCommand(doc: WorldDoc, command: 'focus' | 'highlight' | 'openCard', target: string): CommandOutcome {
  const toks = tokensOf(target)
  if (toks.length === 0) return NONE
  const found = mentionsOf(doc, toks)
  // The whole target is one part. Words left over that are not a part's mean it is a question, not a command.
  if (found.length !== 1) return found.length === 0 ? NONE : hand('ambiguous', `I could not tell which part you meant: ${found.map(quoted).join(' or ')}`)
  const m = found[0]
  if (m.concept && m.ids.length === 0) return NONE
  if (m.ids.length === 0) return NONE
  if (m.set === false && m.ids.length > 1) return ambiguous(m)
  const labels = new Labels()
  const subject = m.names[0]
  const district = m.set ? doc.districts.find((d) => d.name === subject) : undefined
  const place = district ? district.id : m.ids[0]
  // An outside part is not on the map to focus.
  if (!inWorld(doc, place)) return hand('unclear', `${subject} is outside the project, so there is nothing to zoom to`)
  const actions: WorldAction[] = command === 'openCard' && doc.buildings.some((b) => b.id === place)
    ? [{ type: 'focus', ids: [place] }, { type: 'openCard', id: place }]
    : [{ type: command === 'highlight' ? 'highlight' : 'focus', ids: [place] }]
  const verb = command === 'highlight' ? 'Highlighting' : command === 'openCard' ? 'Opening' : 'Zooming in on'
  const raw = `${verb} ${bold(subject)}. [A1]${aboutBuilding(doc, place, labels)}${block(actions)}`
  return { type: 'answer', command, raw, labels: labels.labels, actions }
}

function neighbourCommand(doc: WorldDoc, m: Mention, dir: 'in' | 'out' | 'both'): CommandOutcome {
  if (!isOne(m) || m.set) return ambiguous(m)
  const id = m.ids[0]
  const lines = dir === 'both' ? [...lineNeighbours(doc, id, 'in'), ...lineNeighbours(doc, id, 'out')] : lineNeighbours(doc, id, dir)
  const seen = new Set<string>()
  const unique = lines.filter((l) => (seen.has(l.edgeId) ? false : (seen.add(l.edgeId), true))).slice(0, MAX_NEIGHBOUR_LINES)
  const target = m.names[0]
  if (unique.length === 0) return hand('no-route', `the map shows no ${dir === 'in' ? 'line into' : dir === 'out' ? 'line out of' : 'line to or from'} ${target}`)
  const others = Array.from(new Set(unique.map((l) => l.other)))
  const otherNames = names(doc, others)
  const labels = new Labels()
  const cites = unique.slice(0, 3).map((l) => doc.edges.find((e) => e.id === l.edgeId)).map((e) => e?.how.find((c) => c.evidence.length > 0)).filter((c) => c !== undefined).slice(0, 1)
    .map((c) => ` [${labels.of((c as { evidence: Evidence[] }).evidence[0])}]`).join('')
  const actions: WorldAction[] = [
    { type: 'focus', ids: buildingIds(doc, [id, ...others]) },
    { type: 'flow', edgeIds: unique.map((l) => l.edgeId) }
  ]
  const lead = dir === 'in' ? `${joinNames(otherNames)} ${others.length === 1 ? 'sends' : 'send'} data to ${bold(target)}.`
    : dir === 'out' ? `${bold(target)} sends data to ${joinNames(otherNames)}.`
    : `${bold(target)} is connected to ${joinNames(otherNames)}.`
  const raw = `${lead} [A1] [A2]${cites}${block(actions)}`
  return { type: 'answer', command: 'neighbours', raw, labels: labels.labels, actions }
}

function flowCommand(doc: WorldDoc, from: Mention | null, to: Mention, selection: string[]): CommandOutcome {
  let starts: string[]
  let fromName: string
  if (from) {
    if (!isOne(from)) return ambiguous(from)
    starts = from.ids
    fromName = from.set ? from.names[0] : from.names[0]
  } else {
    const picked = buildingIds(doc, selection)
    starts = picked.length > 0 ? picked : sourceBuildings(doc)
    fromName = picked.length > 0 ? names(doc, picked).join(' and ') : 'the app'
  }
  if (!isOne(to)) return ambiguous(to)
  const goals = to.ids
  const toName = to.names[0]
  if (starts.length === 0) return hand('unclear', 'the map has no part to start from')
  if (starts.every((s) => goals.indexOf(s) >= 0)) return hand('unclear', `${fromName} and ${toName} are the same part`)
  const route = bestRoute(doc, starts, goals)
  if (!route) return hand('no-route', `the map shows no route from ${fromName} to ${toName}`)
  const labels = new Labels()
  const via = route.nodes.map((id) => names(doc, [id])[0])
  const startName = from ? fromName : via[0]
  const middle = via.slice(1, -1)
  const cites: string[] = []
  for (const id of route.edgeIds) {
    const e = doc.edges.find((x) => x.id === id)
    const c = e?.how.find((k) => k.evidence.length > 0)
    if (c && cites.length < 2) cites.push(`[${labels.of(c.evidence[0])}]`)
  }
  const ends = buildingIds(doc, [route.nodes[0], route.nodes[route.nodes.length - 1]])
  const actions: WorldAction[] = [
    { type: 'focus', ids: ends.length > 0 ? ends : buildingIds(doc, route.nodes) },
    { type: 'flow', edgeIds: route.edgeIds }
  ]
  const hops = route.edgeIds.length
  const first = from ? `Here is how ${bold(startName)} reaches ${bold(toName)}. [A1]` : `Here is how the app reaches ${bold(toName)}, starting from ${bold(startName)}. [A1]`
  const second = hops === 1 ? `It is one step. [A2] ${cites.join(' ')}`.trim()
    : `It goes through ${joinNames(middle)}, in ${hops} steps. [A2] ${cites.join(' ')}`.trim()
  return { type: 'answer', command: 'flow', raw: `${first} ${second}${block(actions)}`, labels: labels.labels, actions }
}

/**
 * What a command phrase does, or `none` when the question is no command (it goes on to the ordinary answer path).
 * `selection` is the parts the person has picked in the world: "the path from here" starts there.
 */
export function runCommand(doc: WorldDoc, question: string, selection: string[] = []): CommandOutcome {
  const q = clean(question)
  if (q === '' || doc.buildings.length === 0) return NONE
  if (RESET.test(q)) return { type: 'answer', command: 'reset', raw: `Back to the whole world. [A1]${block([{ type: 'reset' }])}`, labels: {}, actions: [{ type: 'reset' }] }

  const toks = tokensOf(q)
  const mentions = mentionsOf(doc, toks)

  // "what calls X", "what does X call", "what is connected to X".
  if (mentions.length === 1 && (INCOMING.test(q) || OUTGOING.test(q)) && NEIGHBOUR_VERB.test(q)) {
    const dir = OUTGOING.test(q) ? 'out' : /\bconnected to\b|\blinked to\b/.test(q) ? 'both' : 'in'
    return neighbourCommand(doc, mentions[0], dir)
  }

  // "the path from A to B", "how does the proxy get to the database", "show the path this app takes to pass data to the database".
  const flowy = FLOW_WORD.test(q) || BETWEEN.test(q)
  if (flowy) {
    const implicit = IMPLICIT_START.test(q)
    if (mentions.length >= 2) return flowCommand(doc, mentions[0], mentions[mentions.length - 1], selection)
    if (mentions.length === 1 && implicit) return flowCommand(doc, null, mentions[0], selection)
  }

  // "zoom in on X", "show me X", "open X", "highlight X".
  for (const v of FOCUS_VERBS) {
    const m = v.re.exec(q)
    if (!m) continue
    const target = q.slice(m[0].length).trim()
    if (target === '' || QUESTION_LEAD.test(target)) return NONE
    const first = focusCommand(doc, v.command, target)
    if (first.type !== 'none') return first
    // Once more without words like "feature" and "service" ("zoom in on the checkout feature").
    const squashed = squash(target.replace(NOISE, ' '))
    return squashed !== '' && squashed !== squash(target) ? focusCommand(doc, v.command, squashed) : NONE
  }
  return NONE
}
