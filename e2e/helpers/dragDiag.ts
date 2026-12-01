// DIAG (wip/drag-diag-a21 only, never merged): the renderer's program log (threeRenderer's progDiff and its material
// hooks) as lines.

/** DIAG: one record of the renderer's program log. */
export type Prog = { t: number; op: string; where?: string; id?: number; k?: string; phase?: string; mat?: string; uuid?: string; version?: number; obj?: string; shader?: string; programsHeld?: number; first?: boolean; changed?: string[] | null; defines?: string; born?: { t: number; phase: string; stack: string } | null; stack?: string; from?: string; to?: string }

/** DIAG: the program log as lines, times from `origin` (page time). */
export function progLines(ps: Prog[], origin: number): string[] {
  const at = (t: number): string => (t - origin).toFixed(0)
  const top = (s: string | undefined, n: number): string => (s || '').split(' | ').slice(0, n).join(' | ')
  const out: string[] = []
  let born = 0
  for (const p of ps) {
    if (p.op === 'made' || p.op === 'released') out.push(`diag: PROG ${p.op} @${at(p.t)} at ${p.where} #${p.id} ${p.k}`)
    else if (p.op === 'build') out.push(`diag: BUILD @${at(p.t)} phase ${p.phase} mat ${p.mat} v${p.version} shader ${p.shader} held ${p.programsHeld} obj ${p.obj} ${p.first ? 'FIRST' : `CHANGED ${(p.changed || []).join('; ')}`} defines ${String(p.defines).slice(0, 200)}${p.born ? ` BORN @${at(p.born.t)} in ${p.born.phase}: ${top(p.born.stack, 10)}` : ''} STACK ${top(p.stack, 14)}`)
    else if (p.op === 'free') out.push(`diag: FREE @${at(p.t)} phase ${p.phase} mat ${p.mat} ${p.uuid} STACK ${top(p.stack, 10)}`)
    else if (p.op === 'born') { if (++born <= 60) out.push(`diag: BORN @${at(p.t)} phase ${p.phase} mat ${p.mat} ${p.uuid} STACK ${top(p.stack, 10)}`) }
    else if (p.op === 'tier') out.push(`diag: TIER @${at(p.t)} ${p.from} -> ${p.to}`)
  }
  if (born > 60) out.push(`diag: BORN ... ${born} in all`)
  return out
}
