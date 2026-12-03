// ECHOPATH-1 (OPENHANG diag, branch wip/echopath-diag, NEVER LANDS): the renderer's stamps on a keystroke's echo path.
//
// Gated by localStorage 'termpolis.echoPath' === '1', read once at load (e2e/echopath-diag.spec.ts sets it from an init
// script, before the page's own code). Ungated, every function returns at its first line: nothing is allocated or
// recorded. Gated, a stamp is one bounded array push; there is no timer, no frame loop and no listener of its own, and
// nothing reads the record but the spec, once, at the end (window.__echopath).
//
// A stamp: [stage, t, id, inst, end, len, text, extra]
//   t     performance.timeOrigin + performance.now() (epoch ms, the clock main's stamps use too)
//   inst  the xterm instance's number (each new Terminal gets the next), or -1
//   end   the chunk's end offset in the output stream, or -1
//   text  the chunk's printable characters (escapes and controls removed), the last TEXT_KEEP of them

function readGate(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem('termpolis.echoPath') === '1'
  } catch {
    return false
  }
}

const ON = readGate()
const CAP = 40_000
const TEXT_KEEP = 256

type Stamp = [string, number, string, number, number, number, string, string]
const rec: Stamp[] = []
let nextInst = 1
const instOf = new WeakMap<object, number>()

if (ON) (window as unknown as { __echopath?: unknown }).__echopath = { rec, timeOrigin: performance.timeOrigin }

// eslint-disable-next-line no-control-regex
const NOT_PRINTED = /\x1b\[[0-9;?<>=]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]|[\x00-\x1f\x7f]/g

function printable(data: string): string {
  const s = data.replace(NOT_PRINTED, '')
  return s.length > TEXT_KEEP ? s.slice(s.length - TEXT_KEEP) : s
}

/** True only when the gate is on: a call site that would build anything for a stamp asks this first. */
export function epOn(): boolean {
  return ON
}

/** The instance number of an xterm Terminal (numbered on first sight). -1 ungated. */
export function epInst(term: object | null | undefined): number {
  if (!ON || !term) return -1
  let n = instOf.get(term)
  if (n === undefined) {
    n = nextInst++
    instOf.set(term, n)
  }
  return n
}

/** One stamp. Ungated: returns before touching anything. */
export function ep(stage: string, id: string, inst: number, data: string | null, end: number, extra: string): void {
  if (!ON) return
  if (rec.length >= CAP) return
  const t = performance.timeOrigin + performance.now()
  rec.push([stage, t, id, inst, end, data === null ? -1 : data.length, data === null ? '' : printable(data), extra])
}
