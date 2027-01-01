// Inspector cards as HTML strings. Every interpolated value is escaped (attributes too).
import type { Claim, Evidence, Tour, WorldDoc, WorldEdge } from '../../../../shared/world/types'
import { NOT_IN_DESIGN } from '../../../../shared/world/reconcile'
import { AI_NAME, BOTTLENECK_NOTE, BOTTLENECK_TITLE, BUILD_STATUS_TEXT as STATUS, bottlenecksOf, RUNS_IN_LABEL, CARD_HEADINGS, NO_WHY_YET, allBuildings, allEdges, direction, edgeFromCode, nodeName, notInDesign, evidenceText, serviceNames as serviceNamesOf, runsIn as runsInOf, sizeNote, type FloorsView } from '../../../../shared/world/cardFacts'
import { CLOUD_STATE_TEXT, CLOUD_STATUS_TEXT, callText, cloudLineText, cloudOf, cloudShown, cloudStatus, measuredText, requestsText, whenText, type CloudService, type CloudTiming } from '../../../../shared/world/cloud'
import { edgeItems, edgeSummary } from '../../../../shared/world/edgeText'
import { escapeHtml as esc } from './html'
import { safeColor } from '../../../../shared/world/safeColor'

export { escapeHtml } from './html'

const section = (title: string, body: string): string => `<h4>${esc(title)}</h4>${body}`

/**
 * The claims as a list, each with its state and a button per piece of evidence (the evidence rides in the
 * attribute as escaped JSON, so a click needs nothing but the DOM). An inferred claim can be confirmed.
 * `start` numbers the claims of a part across its lists. None yet (the model has not described this part)
 * reads as such, not as a blank.
 */
/** What an evidence button carries: kind and ref, and a test's source (where its result came from). */
const evidenceOf = (e: Evidence): Evidence =>
  e.kind === 'test' && typeof e.excerpt === 'string' ? { kind: e.kind, ref: e.ref, excerpt: e.excerpt } : { kind: e.kind, ref: e.ref }

/** `readOnly` (the exported page): no Confirm or Edit control, and each piece of evidence is plain text, not a button. */
export interface CardOptions { readOnly?: boolean }

/**
 * How a card is drawn: `plain`, evidence as text (the exported page); `fixed`, no Confirm or Edit, on the exported page
 * and on a world a newer Termpolis saved, which main refuses to change (WP3) though its evidence still opens.
 */
interface View { plain: boolean; fixed: boolean }
const viewOf = (doc: WorldDoc, opts: CardOptions): View => {
  const plain = opts.readOnly === true
  return { plain, fixed: plain || doc.savedByNewer === true }
}

function claims(list: Claim[], itemId: string, start: number, view: View, empty = '<p class="muted">Not described yet.</p>'): string {
  if (list.length === 0) return empty
  const rows = list.map((c, i) => {
    const ev = c.evidence.map((e) => view.plain
      ? `<span class="ev-ref">${esc(evidenceText(e))}</span>`
      : `<button class="ev" data-evidence="${esc(JSON.stringify(evidenceOf(e)))}">evidence</button>`).join(' ')
    const confirm = c.state === 'inferred' && !view.fixed ? ` <button class="confirm" data-confirm="${esc(itemId)}|${start + i}">Confirm</button>` : ''
    return `<li class="claim" data-state="${esc(c.state)}"><span class="ctext">${esc(c.text)}</span> <span class="state">${esc(c.state)}</span>${ev ? ` ${ev}` : ''}${confirm}</li>`
  })
  return `<ul class="claims">${rows.join('')}</ul>`
}

/** "What we know": the facts found beyond the descriptions (tests, code, a person's confirmation), only when there are some. */
const known = (b: { id: string; how: Claim[]; why: Claim[]; claims: Claim[] }, view: View): string =>
  b.claims.length ? section(CARD_HEADINGS.know, claims(b.claims, b.id, b.how.length + b.why.length, view)) : ''

/**
 * "Service names": what a part goes by while it runs. A building of the world has an Edit button (the
 * pane saves what is typed as an annotation); a planned building has no names to edit. Nothing when
 * there are none and none can be edited.
 */
function serviceNames(doc: WorldDoc, id: string, view: View): string {
  const { names, handSet } = serviceNamesOf(doc, id)
  const editable = !view.fixed && doc.buildings.some((x) => x.id === id)
  if (names.length === 0 && !editable) return '' // read-only: nothing to show when there are none
  const list = names.length ? `<span class="rtnames">${esc(names.join(', '))}</span>` : '<span class="muted">None yet</span>'
  const edit = editable ? ` <button class="edit-names" data-runtime-edit="${esc(id)}" data-names="${esc(names.join(', '))}">Edit</button>` : ''
  const by = handSet ? ' <span class="muted">edited by you</span>' : ''
  return section(CARD_HEADINGS.serviceNames, `<p>${list}${by}${edit}</p>`)
}

function chips(doc: WorldDoc, techs: string[]): string {
  return techs.map((t) => `<button type="button" class="chip" data-tech="${esc(t)}" title="${esc(doc.glossary[t] ?? '')}">${esc(t)}</button>`).join('')
}

// A chip and a link are buttons (they open a card in place, they go to no address), so Tab reaches each and Enter
// and Space press it (A11Y Y3); the card's CSS draws them as a pill and as dotted link text.
const nodeLink = (doc: WorldDoc, id: string): string => `<button type="button" class="lnk link-node" data-node="${esc(id)}">${esc(nodeName(doc, id))}</button>`
const edgeLink = (e: WorldEdge): string => `<button type="button" class="lnk link-edge" data-edge="${esc(e.id)}">${esc(edgeSummary(e.label))}</button>`
/** The small colour square of a line's cargo, as in the legend. Only a hex colour reaches the style attribute. */
const swatch = (doc: WorldDoc, e: WorldEdge): string => {
  const c = doc.cargo[e.cargo]
  return c ? `<span class="cargo" style="background:${safeColor(c.color)}"></span>` : ''
}

function edgeList(doc: WorldDoc, edges: WorldEdge[], dir: 'from' | 'to'): string {
  const rows = edges.map((e) => `<li>${swatch(doc, e)}${edgeLink(e)} <span class="muted">${dir}</span> ${nodeLink(doc, e[dir])}</li>`)
  return `<ul>${rows.join('')}</ul>`
}

/** "Possible bottlenecks" of a part: each opens its own card. Nothing when no finding names the part. */
function bottlenecks(doc: WorldDoc, id: string): string {
  const { list, more } = bottlenecksOf(doc, id)
  if (list.length === 0) return ''
  const rows = list.map((b) => `<li><button type="button" class="lnk" data-bottleneck="${esc(b.id)}">${esc(BOTTLENECK_TITLE[b.kind])}</button> <span class="muted">${esc(b.text)}</span></li>`)
  return section(CARD_HEADINGS.bottlenecks, `<ul>${rows.join('')}</ul>${more ? `<p class="muted">${esc(more)}</p>` : ''}`)
}

const CLOUD_LINES = 5
/** "In the cloud": what the last refresh said about a part or a service beside the map. Nothing when no refresh is shown, or
 *  it said nothing about this one. */
function cloud(doc: WorldDoc, id: string): string {
  const snap = cloudShown(doc)
  const c = snap && cloudOf(doc, snap, id)
  if (!snap || !c) return ''
  const now = Date.now()
  const muted = (text: string): string => `<p class="muted">${esc(text)}</p>`
  const list = <T,>(title: string, rows: T[], line: (r: T) => [string, string]): string => rows.length === 0 ? ''
    : `<p>${esc(title)}</p><ul>${rows.slice(0, CLOUD_LINES).map(line).map(([name, about]) => `<li>${esc(name)} <span class="muted">${esc(about)}</span></li>`).join('')}</ul>${rows.length > CLOUD_LINES ? muted(`and ${rows.length - CLOUD_LINES} more`) : ''}`
  const timing = (t: CloudTiming): string => measuredText(t, 'times')
  const deployed = (at: number): string => { const w = whenText(at, now); return `Last deployed ${w.includes(',') ? '' : 'today, '}${w}.` }
  // A service that runs may still be failing at what it does: then its own app says so.
  const tag = (s: CloudService): [string, string] => {
    if (s.state !== 'up') return [s.state, CLOUD_STATE_TEXT[s.state]]
    const status = cloudStatus([s], c.services.length === 1 ? c.apps : c.apps.filter((a) => a.name.toLowerCase() === s.name.toLowerCase()))
    return [status, CLOUD_STATUS_TEXT[status]]
  }
  const services = c.services.map((s) => { const [cls, word] = tag(s); return `<p><b>${esc(s.name)}</b> <span class="tag cloud-${esc(cls)}">${esc(word)}</span></p>`
    + muted([s.kind, s.region].filter(Boolean).join(', '))
    + (s.deployedAt ? muted(deployed(s.deployedAt) + (s.deployFailed ? ' That deploy failed.' : '')) : s.deployFailed ? muted('The last deploy failed.') : '') })
  const apps = c.apps.map((a) => (c.apps.length > 1 ? `<p><b>${esc(a.name)}</b></p>` : '')
    + `<p>${esc(requestsText(a))}</p>`
    + list('Slowest work', a.operations, (o) => [o.name, timing(o)])
    + list('Slowest calls to others', a.calls, (o) => [o.target, callText(snap.cloud, o, 'times')])
    + list('Errors', a.errors, (e) => [e.type, `${e.count.toLocaleString('en-US')} ${e.count === 1 ? 'time' : 'times'}${e.last ? `, last ${whenText(e.last, now)}` : ''}`]))
  return section(CARD_HEADINGS.cloud, services.join('') + apps.join('') + muted(`${c.apps.length > 0 ? 'The last 24 hours, as' : 'As'} of ${whenText(snap.at, now)}.`))
}

/** A finding's own card: what was found, the parts it names, and the places in the code to look. '' when the world no longer has it. */
export function bottleneckCard(doc: WorldDoc, id: string): string {
  const b = doc.bottlenecks?.list.find((x) => x.id === id)
  if (!b) return ''
  const look = b.evidence.map((e) => `<li class="claim"><span class="ctext">${esc(e.ref)}</span> <button class="ev" data-evidence="${esc(JSON.stringify(evidenceOf(e)))}">evidence</button></li>`)
  return `<h3>${esc(BOTTLENECK_TITLE[b.kind])}</h3><p class="status"><span class="tag">Possible bottleneck</span></p>`
    + `<p>${esc(b.text)}</p><p class="muted">${esc(BOTTLENECK_NOTE)}</p>`
    + section(CARD_HEADINGS.parts, `<ul>${b.parts.map((p) => `<li>${nodeLink(doc, p)}</li>`).join('')}</ul>`)
    + (look.length ? section(CARD_HEADINGS.whereToLook, `<ul class="claims">${look.join('')}</ul>`) : '')
}

/** `floors` is how the reader can open the floors: only the 3D city opens them on a double-click. */
export function buildingCard(doc: WorldDoc, id: string, floors: FloorsView = 'none', opts: CardOptions = {}): string {
  const view = viewOf(doc, opts)
  const b = allBuildings(doc).find((x) => x.id === id)
  if (!b) {
    const x = doc.externals.find((e) => e.id === id)
    const measured = x ? cloud(doc, id) : ''
    if (x && measured) return `<h3>${esc(x.name)}</h3>${measured}`
    return x ? `<h3>${esc(x.name)}</h3><span class="tag status-external">Outside the project</span>${section(CARD_HEADINGS.whatItIs, `<p>${esc(x.kind)}${x.fog ? ' · not fully known' : ''}</p>`)}` : ''
  }
  const edges = allEdges(doc)
  const ins = edges.filter((e) => e.to === id)
  const outs = edges.filter((e) => e.from === id)
  // A part with no technology of its own is just its name: no dangling separator.
  const parts = b.floors.map((f) => `<li><b>${esc(f.name)}</b>${f.tech.length ? ` <span class="muted">· ${esc(f.tech.join(', '))}</span>` : ''}</li>`).join('')
  // A built building the project's linked design does not have.
  const tag = notInDesign(doc, id) ? ` <span class="tag">${esc(NOT_IN_DESIGN)}</span>` : ''
  // As the prototype's inspector: the name, its technology, a status pill, then the process box
  // (left out when the code shows no process for this part, rather than an empty "Runs in:").
  const runsIn = runsInOf(doc, b)
  const aiName = b.nameState === 'inferred' ? ` <span class="muted">${AI_NAME}</span>` : ''
  const big = sizeNote(doc, b, floors)
  return `<h3>${esc(b.name)}${aiName}</h3>${b.techLabel ? `<p class="muted">${esc(b.techLabel)}</p>` : ''}`
    + `<p class="status"><span class="tag status-${esc(b.status)}">${esc(STATUS[b.status])}</span>${tag}</p>`
    + (runsIn.trim() ? `<div class="proc">${esc(RUNS_IN_LABEL)} <b>${esc(runsIn)}</b></div>` : '')
    + section(CARD_HEADINGS.whatItDoes, claims(b.how, b.id, 0, view))
    + (parts ? section(CARD_HEADINGS.inside, `<ul>${parts}</ul>`) : '')
    + (big ? section(CARD_HEADINGS.whyBig, `<p>${esc(big)}</p>`) : '')
    + (b.stack.length ? section(CARD_HEADINGS.technology, `<div>${chips(doc, b.stack)}</div>`) : '')
    + cloud(doc, id)
    + bottlenecks(doc, id)
    + section(CARD_HEADINGS.whyBuilt, claims(b.why, b.id, b.how.length, view))
    + serviceNames(doc, id, view)
    + known(b, view)
    + (ins.length ? section(CARD_HEADINGS.comesIn, edgeList(doc, ins, 'from')) : '')
    + (outs.length ? section(CARD_HEADINGS.goesOut, edgeList(doc, outs, 'to')) : '')
}

export function edgeCard(doc: WorldDoc, id: string, opts: CardOptions = {}): string {
  const view = viewOf(doc, opts)
  const e = allEdges(doc).find((x) => x.id === id)
  if (!e) return ''
  const cargo = doc.cargo[e.cargo]
  // The title is the line's short summary; the card lists what it carries in full.
  const title = edgeSummary(e.label)
  const items = edgeItems(e.label)
  const carries = items
    ? section(CARD_HEADINGS.carries, `<ul>${items.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>`)
    : title !== e.label.trim() ? `<p>${esc(e.label)}</p>` : ''
  // Which way it runs, right under its ends; the half of the sentence about the line back opens that line.
  const d = direction(doc, e)
  const measured = cloudLineText(doc, id)
  const back = d.reverseId !== undefined ? `<button type="button" class="lnk link-edge" data-edge="${esc(d.reverseId)}">${esc(d.link)}</button>` : esc(d.link)
  return `<h3>${esc(title)}</h3><p class="muted">${nodeLink(doc, e.from)} → ${nodeLink(doc, e.to)}</p>`
    + section(CARD_HEADINGS.direction, `<p>${esc(d.before)}${back}${esc(d.after)}</p>`)
    + carries
    + section(CARD_HEADINGS.travels, `<p>${swatch(doc, e)}${esc(cargo ? cargo.label : e.cargo)}</p>`)
    // A line no model described still says what the code shows.
    + section(CARD_HEADINGS.howTravels, claims(e.how, e.id, 0, view, `<p>${esc(edgeFromCode(doc, e))}</p>`))
    + (e.tech.length ? section(CARD_HEADINGS.technology, `<div>${chips(doc, e.tech)}</div>`) : '')
    + section(CARD_HEADINGS.whyDone, claims(e.why, e.id, e.how.length, view, `<p class="muted">${NO_WHY_YET}</p>`))
    + known(e, view)
    + (measured ? section(CARD_HEADINGS.cloud, `<p>${esc(measured)}</p>`) : '')
    + (e.rate ? section(CARD_HEADINGS.howOften, `<p>${esc(e.rate)}</p>`) : '')
}

/** Ids of the buildings and edges that use a technology (a building's stack or floors, or an edge's tech list). */
export function usesTech(doc: WorldDoc, techId: string): string[] {
  const out: string[] = []
  for (const b of allBuildings(doc)) {
    if (b.stack.includes(techId) || b.floors.some((f) => f.tech.includes(techId))) out.push(b.id)
  }
  for (const e of allEdges(doc)) if (e.tech.includes(techId)) out.push(e.id)
  return out
}

export function techCard(doc: WorldDoc, techId: string): string {
  const used = new Set(usesTech(doc, techId))
  const nodes = allBuildings(doc).filter((b) => used.has(b.id))
  const edges = allEdges(doc).filter((e) => used.has(e.id))
  const nodeRows = nodes.map((b) => `<li>${nodeLink(doc, b.id)}</li>`).join('')
  const edgeRows = edges.map((e) => `<li>${edgeLink(e)} <span class="muted">${esc(nodeName(doc, e.from))} → ${esc(nodeName(doc, e.to))}</span></li>`).join('')
  return `<h3>${esc(techId)}</h3><p>${esc(doc.glossary[techId] ?? '')}</p>`
    + (nodes.length ? section(CARD_HEADINGS.usedInside, `<ul>${nodeRows}</ul>`) : '')
    + (edges.length ? section(CARD_HEADINGS.carriesConnections, `<ul>${edgeRows}</ul>`) : '')
}

/** A tour as a card, for the 2D map (the 3D city plays it instead): its title over its captions in order. */
export const tourCard = (t: Tour): string =>
  `<h3>${esc(t.title)}</h3><ol>${t.steps.map((s) => `<li>${esc(s.caption)}</li>`).join('')}</ol>`

/** A tour's stop as a screen reader hears it: its place among the stops on the map, and its caption (T5). */
export interface TourStop { n: number; of: number; caption: string }
// SIGNED OFF 2026-11-27 (signoff-decisions.md) (A11Y #55): the words a screen reader says at each tour stop.
export const tourStopText = (s: TourStop): string => `Stop ${s.n} of ${s.of}: ${s.caption}`
