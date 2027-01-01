// What the map puts a sign over: where the app fails, logs errors or is slow (read from the person's cloud), and, while the
// Bottlenecks list is open, where its code may be. Worked out from the world being drawn; nothing here is stored or exported.

import { BOTTLENECK_TITLE } from './cardFacts'
import { cloudRows, cloudShown, lineTroubles, type Trouble } from './cloud'
import type { WorldDoc } from './types'

/** `hint`: a possible bottleneck, which the code alone suggests. */
export type MarkLevel = Trouble['level'] | 'hint'
/** `id`: a part, a cloud service or a line of the map. `name`: what it is called; a line is called by its two ends. */
export interface WorldMark { id: string; name: string; level: MarkLevel; text: string }
export const MARK_COLORS: Record<MarkLevel, string> = { bad: '#ff5c6c', warn: '#ffb547', hint: '#c39bff' }
/** More signs than this hide the map they are about; the panel and the list hold them all. */
export const MARKS_SHOWN = 24

const RANK: Record<MarkLevel, number> = { bad: 0, warn: 1, hint: 2 }

/** The signs for a drawn world, worst first. */
export function marksOf(doc: WorldDoc, bottlenecks: boolean): WorldMark[] {
  const marks = new Map<string, WorldMark>()
  const snap = cloudShown(doc)
  const ends = new Map([...doc.buildings, ...doc.externals].map((x) => [x.id, x.name]))
  if (snap) for (const r of cloudRows(doc, snap)) {
    if (r.open === null) continue
    // A sign has room for one name: as the cloud calls it, so the signs, the panel and the cloud's own pages say the same.
    const name = `${r.names[0]}${r.names.length > 1 ? ` +${r.names.length - 1}` : ''}`
    ends.set(r.open, name)
    if (r.trouble) marks.set(r.open, { id: r.open, name, ...r.trouble })
  }
  const lines = new Map(doc.edges.map((e) => [e.id, `${ends.get(e.from)} ${e.twoWay ? '↔' : '→'} ${ends.get(e.to)}`]))
  for (const [id, t] of lineTroubles(doc)) marks.set(id, { id, name: lines.get(id)!, ...t })
  if (bottlenecks) {
    const names = new Map(doc.buildings.map((b) => [b.id, b.name]))
    const said = new Set<string>()
    for (const b of doc.bottlenecks?.list ?? []) for (const id of b.parts) {
      const name = names.get(id)
      if (name === undefined || said.has(id)) continue
      said.add(id)
      const text = `Possible: ${BOTTLENECK_TITLE[b.kind].toLowerCase()}`
      const mark = marks.get(id)
      marks.set(id, mark ? { ...mark, text: `${mark.text} · ${text}` } : { id, name, level: 'hint', text })
    }
  }
  return [...marks.values()].sort((a, z) => RANK[a.level] - RANK[z.level]).slice(0, MARKS_SHOWN)
}
