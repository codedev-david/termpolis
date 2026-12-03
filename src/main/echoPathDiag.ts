// ECHOPATH-1 (OPENHANG diag, branch wip/echopath-diag, NEVER LANDS): main's stamps on a keystroke's echo path.
//
// Gated by TERMPOLIS_ECHOPATH=1, read once at load. Ungated, every function here returns at its first line: nothing is
// allocated, sliced or recorded. Gated, each stamp is one bounded array push of numbers and short strings; there is no
// timer, no loop and no listener, and nothing reacts to what is recorded. The e2e spec (e2e/echopath-diag.spec.ts) reads
// the record once at the end through electronApp.evaluate(() => globalThis.__echopathMain).
//
// A stamp: [stage, t, id, end, len, text, extra]
//   t     performance.timeOrigin + performance.now() (epoch ms, the clock the renderer's stamps use too)
//   end   the chunk's end offset in the terminal's output stream, or -1
//   len   the chunk's length, or -1
//   text  the chunk's printable characters (escapes and controls removed), the last TEXT_KEEP of them
//   extra the stage's own detail (routing verdict, subscription state)

const ON = process.env.TERMPOLIS_ECHOPATH === '1'
const CAP = 20_000
const TEXT_KEEP = 256

type Stamp = [string, number, string, number, number, string, string]
const rec: Stamp[] = []

if (ON) (globalThis as unknown as { __echopathMain?: unknown }).__echopathMain = { rec, timeOrigin: performance.timeOrigin }

// CSI, OSC (BEL or ST), two-byte escapes, then any other control character.
// eslint-disable-next-line no-control-regex
const NOT_PRINTED = /\x1b\[[0-9;?<>=]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]|[\x00-\x1f\x7f]/g

function printable(data: string): string {
  const s = data.replace(NOT_PRINTED, '')
  return s.length > TEXT_KEEP ? s.slice(s.length - TEXT_KEEP) : s
}

/** True only under TERMPOLIS_ECHOPATH=1: a call site that would build a string for `extra` asks this first. */
export function epOn(): boolean {
  return ON
}

/** One stamp. Ungated: returns before touching `data`. */
export function ep(stage: string, id: string, data: string | null, end: number, extra: string): void {
  if (!ON) return
  if (rec.length >= CAP) return
  const t = performance.timeOrigin + performance.now()
  rec.push([stage, t, id, end, data === null ? -1 : data.length, data === null ? '' : printable(data), extra])
}
