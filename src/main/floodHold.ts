// Output that comes faster than it is read (2.0): what keeps it from piling up in the app's memory.
//
// A program that prints without end is read as fast as it writes, and whoever reads it after that (the pane's xterm, and
// on macOS and Linux the model that answers its queries) may be slower. What they had not got to was kept in memory
// with no bound: 45 s of `yes` in three terminals took 1-2 GB and a minute to come back. So a terminal whose readers are
// far behind is read a little later: its pty is paused for HOLD_MS at each chunk, the system's own pipe fills, and the
// program waits in its write, as it does on any slow terminal. Nothing is dropped.
//
// The pause ALWAYS ends by itself. No message has to arrive for a terminal to go on, so nothing that is lost, hung or
// wrong can stop one: at worst it is read slowly. And it is short, so what a program printed just before it ended is
// still read (node-pty closes the pty 200 ms after the exit on macOS and Linux, 1 s on Windows).

/** How long one hold lasts. */
export const HOLD_MS = 20

/** The part of node-pty's IPty a hold needs. */
export interface Pausable {
  pause?(): void
  resume?(): void
}

/** Reads this pty no further for HOLD_MS. */
export function holdBriefly(p: Pausable): void {
  if (!p.pause || !p.resume) return
  try { p.pause() } catch { return /* closed */ }
  setTimeout(() => { try { p.resume!() } catch { /* closed meanwhile */ } }, HOLD_MS)
}
