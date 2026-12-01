// DIAG (wip/drag-diag only, never merged): what a long frame of the divider drag does. A trace of the drag (the page's
// main thread and the GPU process), the long animation frames in full, and the app's dg:* measures, summarized per long
// frame and saved (gzipped, trimmed to the drag) beside the test's results.
import fs from 'fs'
import zlib from 'zlib'
import type { CDPSession } from '@playwright/test'

export const DIAG_CATS = ['toplevel', 'devtools.timeline', 'blink.user_timing', 'gpu', 'cc', 'viz', 'v8.execute']

type Ev = { name: string; cat: string; ph: string; ts: number; dur?: number; tdur?: number; pid: number; tid: number; args?: Record<string, unknown>; id?: string; id2?: unknown }
export type Loaf = { start: number; dur: number; renderStart: number; styleAndLayoutStart: number; blocking: number; firstUI: number; scripts: Array<{ start: number; dur: number; type: string; invoker: string; src: string; fn: string; forced: number; pause: number }> }
export type Measure = { name: string; start: number; dur: number }

export async function startTrace(cdp: CDPSession): Promise<{ stop(): Promise<Ev[]> }> {
  const evs: Ev[] = []
  const onData = (e: { value: unknown[] }): void => { evs.push(...(e.value as Ev[])) }
  cdp.on('Tracing.dataCollected', onData as never)
  const done = new Promise<void>((resolve) => cdp.once('Tracing.tracingComplete', () => resolve()))
  await cdp.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: DIAG_CATS, recordMode: 'recordContinuously' } } as never)
  return {
    async stop() {
      await cdp.send('Tracing.end')
      await done
      cdp.off('Tracing.dataCollected', onData as never)
      return evs
    },
  }
}

const label = (e: Ev): string => {
  const d = (e.args?.data ?? e.args?.beginData ?? {}) as Record<string, unknown>
  const bits: string[] = [e.name]
  if (d.functionName) bits.push(String(d.functionName))
  if (d.type) bits.push(String(d.type))
  if (d.url) bits.push(`${String(d.url).split('/').pop()}:${String(d.lineNumber ?? '')}`)
  if (e.name === 'Layout' && e.args?.beginData) bits.push(`dirty ${(e.args.beginData as Record<string, unknown>).dirtyObjects}/${(e.args.beginData as Record<string, unknown>).totalObjects}`)
  if (e.name === 'UpdateLayoutTree' && d.elementCount !== undefined) bits.push(`els ${String(d.elementCount)}`)
  return bits.join(' ').slice(0, 110)
}

/**
 * Per long frame (>= minMs): its phases from the long animation frame, the dg:* measures in it, the main thread's trace
 * events in it (>= 2 ms, nested, with thread time), and the GPU process's long events in it.
 */
export function summarize(evs: Ev[], loafs: Loaf[], measures: Measure[], moves: number[], anchorName: string, anchorAt: number, minMs = 120): { lines: string[]; trimmed: Ev[] } {
  const lines: string[] = []
  const anchor = evs.find((e) => e.cat.includes('blink.user_timing') && e.name === anchorName && (e.ph === 'b' || e.ph === 'X' || e.ph === 'R' || e.ph === 'I' || e.ph === 'n'))
  if (!anchor) return { lines: [`diag: anchor ${anchorName} not in the trace (${evs.length} events)`], trimmed: [] }
  const off = anchor.ts / 1000 - anchorAt // trace ms = page ms + off
  const { pid, tid } = anchor
  const threads = new Map<string, string>()
  const procs = new Map<number, string>()
  for (const e of evs) {
    if (e.ph === 'M' && e.name === 'thread_name') threads.set(`${e.pid}:${e.tid}`, String((e.args as { name?: string })?.name))
    if (e.ph === 'M' && e.name === 'process_name') procs.set(e.pid, String((e.args as { name?: string })?.name))
  }
  // Complete events per thread (B/E paired into X).
  const complete: Ev[] = []
  const open = new Map<string, Ev[]>()
  for (const e of [...evs].sort((a, b) => a.ts - b.ts)) {
    if (e.ph === 'X' && typeof e.dur === 'number') complete.push(e)
    else if (e.ph === 'B') { const k = `${e.pid}:${e.tid}`; (open.get(k) ?? open.set(k, []).get(k) as Ev[]).push(e) }
    else if (e.ph === 'E') { const st = open.get(`${e.pid}:${e.tid}`); const b = st?.pop(); if (b) complete.push({ ...b, ph: 'X', dur: e.ts - b.ts, args: { ...(b.args ?? {}), ...(e.args ?? {}) } }) }
  }
  const main = complete.filter((e) => e.pid === pid && e.tid === tid).sort((a, b) => a.ts - b.ts || (b.dur ?? 0) - (a.dur ?? 0))
  const gpuPid = [...procs.entries()].find(([, n]) => /GPU/i.test(n))?.[0]
  const t0 = (moves[0] ?? anchorAt) - 500
  const t1 = (moves[moves.length - 1] ?? anchorAt) + 2000
  lines.push(`diag: main thread ${pid}:${tid} (${threads.get(`${pid}:${tid}`)}), gpu pid ${gpuPid} (${procs.get(gpuPid ?? -1)}), ${evs.length} events, ${loafs.length} long frames, ${measures.length} dg measures, ${moves.length} moves, page->trace +${off.toFixed(1)} ms`)
  /** The main thread's trace events from page time a to b (each at least minUs long), nested, at most cap of them. */
  const nested = (a: number, b: number, minUs: number, cap: number): void => {
    const s = (a + off) * 1000
    const e = (b + off) * 1000
    const inF = main.filter((x) => x.ts < e && x.ts + (x.dur as number) > s && (x.dur as number) >= minUs)
    const stack: Ev[] = []
    let n = 0
    for (const x of inF) {
      while (stack.length && stack[stack.length - 1].ts + (stack[stack.length - 1].dur as number) <= x.ts) stack.pop()
      const depth = stack.length
      stack.push(x)
      if (depth > 9 || n >= cap) continue
      n++
      lines.push(`diag:   ${'  '.repeat(depth)}${label(x)} @${(x.ts / 1000 - off - a).toFixed(0)}+${((x.dur as number) / 1000).toFixed(1)}${typeof x.tdur === 'number' ? ` cpu ${(x.tdur / 1000).toFixed(1)}` : ''} [${x.cat}]`)
    }
  }
  // Each slow resize (the app's own timing of one, 12 ms and over): its steps and what the main thread did in it.
  for (const r of measures.filter((m) => m.name === 'dg:resize' && m.dur >= 12)) {
    const steps = measures.filter((m) => m.name.startsWith('dg:rs-') && m.start >= r.start - 0.5 && m.start < r.start + r.dur)
    lines.push(`diag: RESIZE @${(r.start - (moves[0] ?? 0)).toFixed(0)} ${r.dur.toFixed(1)} ms: ${steps.map((m) => `${m.name.slice(6)} ${m.dur.toFixed(1)}`).join(', ')}`)
    nested(r.start, r.start + r.dur, 500, 30)
  }
  for (const f of loafs) {
    if (f.dur < minMs) continue
    const end = f.start + f.dur
    const mv = moves.filter((m) => m > f.start - 150 && m <= end).length
    const pre = (f.renderStart > 0 ? f.renderStart : end) - f.start
    const rs = f.renderStart > 0 ? (f.styleAndLayoutStart > 0 ? f.styleAndLayoutStart : end) - f.renderStart : 0
    const sl = f.styleAndLayoutStart > 0 ? end - f.styleAndLayoutStart : 0
    lines.push(`diag: LOAF @${(f.start - (moves[0] ?? 0)).toFixed(0)} (from 1st move) ${f.dur.toFixed(0)} ms: before rendering ${pre.toFixed(0)}, rendering scripts ${rs.toFixed(0)}, style+layout+paint ${sl.toFixed(0)}, blocking ${f.blocking.toFixed(0)}, moves within -150 ms ${mv}, scripts ${f.scripts.length}${f.scripts.length ? ': ' + f.scripts.map((s) => `${s.type} ${s.invoker} ${s.fn}@${s.src.split('/').pop()} ${s.dur.toFixed(0)} forced ${s.forced.toFixed(0)}`).join('; ').slice(0, 400) : ''}`)
    const ms = measures.filter((m) => m.start + m.dur > f.start && m.start < end && m.dur >= 1)
    if (ms.length) lines.push(`diag:   dg ${ms.map((m) => `${m.name} @${(m.start - f.start).toFixed(0)}+${m.dur.toFixed(1)}`).join(', ')}`)
    const s = (f.start + off) * 1000
    const e = (end + off) * 1000
    nested(f.start, end, 2000, 45)
    if (gpuPid !== undefined) {
      const g = complete.filter((x) => x.pid === gpuPid && x.ts < e && x.ts + (x.dur as number) > s && (x.dur as number) >= 15000)
        .sort((a, b) => (b.dur as number) - (a.dur as number)).slice(0, 8)
      if (g.length) lines.push(`diag:   gpu ${g.map((x) => `${threads.get(`${x.pid}:${x.tid}`) ?? x.tid}/${label(x)} @${(x.ts / 1000 - off - f.start).toFixed(0)}+${((x.dur as number) / 1000).toFixed(0)}`).join('; ')}`)
    }
  }
  const lo = (t0 + off) * 1000
  const hi = (t1 + off) * 1000
  const trimmed = evs.filter((x) => x.ph === 'M' || (x.ts >= lo && x.ts <= hi && (x.ph !== 'X' || (x.dur ?? 0) >= 300)))
  return { lines, trimmed }
}

export function saveTrace(file: string, evs: Ev[]): void {
  fs.writeFileSync(file, zlib.gzipSync(Buffer.from(JSON.stringify({ traceEvents: evs }))))
}

/** DIAG: one record of the renderer's program log (threeRenderer's progDiff and its material hooks). */
export type Prog = { t: number; op: string; where?: string; id?: number; k?: string; phase?: string; mat?: string; uuid?: string; version?: number; obj?: string; shader?: string; programsHeld?: number; first?: boolean; changed?: string[] | null; defines?: string; born?: { t: number; phase: string; stack: string } | null; stack?: string; from?: string; to?: string }

/** DIAG: the program log as lines, times from `origin` (page time). */
export function progLines(ps: Prog[], origin: number): string[] {
  const at = (t: number): string => (t - origin).toFixed(0)
  const top = (s: string | undefined, n: number): string => (s ?? '').split(' | ').slice(0, n).join(' | ')
  const out: string[] = []
  let born = 0
  for (const p of ps) {
    if (p.op === 'made' || p.op === 'released') out.push(`diag: PROG ${p.op} @${at(p.t)} at ${p.where} #${p.id} ${p.k}`)
    else if (p.op === 'build') out.push(`diag: BUILD @${at(p.t)} phase ${p.phase} mat ${p.mat} v${p.version} shader ${p.shader} held ${p.programsHeld} obj ${p.obj} ${p.first ? 'FIRST' : `CHANGED ${(p.changed ?? []).join('; ')}`} defines ${String(p.defines).slice(0, 200)}${p.born ? ` BORN @${at(p.born.t)} in ${p.born.phase}: ${top(p.born.stack, 10)}` : ''} STACK ${top(p.stack, 14)}`)
    else if (p.op === 'free') out.push(`diag: FREE @${at(p.t)} phase ${p.phase} mat ${p.mat} ${p.uuid} STACK ${top(p.stack, 10)}`)
    else if (p.op === 'born') { if (++born <= 60) out.push(`diag: BORN @${at(p.t)} phase ${p.phase} mat ${p.mat} ${p.uuid} STACK ${top(p.stack, 10)}`) }
    else if (p.op === 'tier') out.push(`diag: TIER @${at(p.t)} ${p.from} -> ${p.to}`)
  }
  if (born > 60) out.push(`diag: BORN ... ${born} in all`)
  return out
}
