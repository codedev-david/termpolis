/**
 * How long a stop counts against Termpolis in the freeze test.
 *
 * With the memory completely full, the system makes every program wait for it: a nearly empty program, Termpolis not even
 * started, stood still for up to 31 s on Windows, 7.7 s on a Mac and 4.5 s on Linux (2027-01-02). So while the memory is full, only
 * the time the stopped process itself worked counts. A freeze of Termpolis's own shows there: of two 6 s ones made on
 * purpose, 4.3 s and more was worked; of the computer's own stops, the longest 62 s, 1.3 s at most. Every other stop counts in
 * full, and what has no reading is not excused.
 */
export interface Stop { at: number; ms: number }
export interface Stretch { from: number; to: number }
/** Seconds of processor time used since each process started; null when the system did not say. */
export interface Work { at: number; main: number | null; window: number | null }

export function judgedMs(stop: Stop, who: 'main' | 'window', full: Stretch[], work: Work[]): number {
  const start = stop.at - stop.ms
  let counted = stop.ms
  for (const f of full) {
    const from = Math.max(start, f.from), to = Math.min(stop.at, f.to)
    if (to <= from) continue
    const before = work.filter((w) => w.at <= from).at(-1)?.[who]
    const after = work.find((w) => w.at >= to)?.[who]
    if (before == null || after == null || after < before) return stop.ms
    counted += Math.min(to - from, 1000 * (after - before)) - (to - from)
  }
  return counted
}
