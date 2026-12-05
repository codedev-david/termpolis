// AUTORELAY (1.63.6, RELAYDIALOG): whether the fresh session's screen ends on one of Claude Code's select dialogs (a
// question it asks before or after the session starts: trust this folder, try the new renderer, the autocompact
// notice). The relay waits for the user's answer then; it never types into the dialog.
//
// Read from the text the relay's output reader gives (cursor moves already turned into gaps and line breaks, every
// other escape stripped). Every such dialog in Claude Code 2.1.336 ends on a footer line that STARTS "Enter to
// confirm" ("· Esc to cancel" or "· Esc to close" after it), with its rows above it and the cursor row starting with
// the pointer: "❯", or ">" where the terminal isn't judged Unicode-capable, and a number or not ("❯ 1. Yes, try it",
// "❯ Apply (all models)"). Prose almost never starts a line with "Enter to confirm", so a quoted "> " line in Claude's
// reply, or the words in a sentence, never count; the footer must also be among the last few lines drawn.

/** How far back the screen is read. */
const TAIL_CHARS = 3000
/** The footer must be among this many last non-blank lines (a terminal reply such as ">0q" can follow it). */
const FOOTER_WITHIN = 4
/** The cursor row must be within this many non-blank lines above the footer. */
const ROWS_ABOVE = 12

const FOOTER = /^\s*Enter\s*to\s*confirm\b/i
const CURSOR_ROW = /^\s*[❯›>]\s*(\d+\.\s*)?\S/

export function relayDialogShown(text: string | null | undefined): boolean {
  if (!text) return false
  const lines = text.slice(-TAIL_CHARS).split(/\r?\n|\r/).filter((l) => l.trim() !== '')
  for (let i = lines.length - 1; i >= 0 && i >= lines.length - FOOTER_WITHIN; i--) {
    if (!FOOTER.test(lines[i])) continue
    for (let j = i - 1; j >= 0 && j >= i - ROWS_ABOVE; j--) {
      if (CURSOR_ROW.test(lines[j])) return true
    }
  }
  return false
}
