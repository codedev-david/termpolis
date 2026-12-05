/**
 * The one place a raw PTY window's cursor moves become text, for every reader that matches words in it
 * (the relay's output reader in modelRelaunch.ts and the prompt auto-dismisser), so the two cannot drift
 * apart again.
 *
 * A TUI that paints by position sends no space between two words and no newline between two rows: it
 * moves the cursor. Deleting those moves glues the words together, and every matcher after it misses.
 * - A move along the row is a gap: cursor forward (CSI n C), cursor to a column (CSI n G, which is how
 *   Claude Code 2.1.336 draws every word gap on Linux and macOS) and the same move by its other name
 *   (CSI n `, HPA).
 * - A jump to a row and column (CSI row;col H, or f) starts new text: a line break, or what is drawn
 *   there runs into what came before (Claude's spinner word straight after its reply).
 *
 * Only these moves are rewritten; the caller still strips every other escape sequence its own way.
 */
export function cursorMovesAsText(raw: string): string {
  return raw.replace(/\x1b\[[0-9;]*[Hf]/g, '\n').replace(/\x1b\[[0-9]*[CG`]/g, ' ')
}
