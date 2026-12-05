// HOOKCAP (1.63.6): the context the memory hook gives a Claude session at start must fit Claude Code's hook cap.
//
// Claude Code 2.1.336 gives a session a hook's additionalContext whole only up to 10,000 UTF-16 code units (its Oke
// = 1e4, applied per hook output). Past that the session gets a 2 KB preview and a file path instead, so the end of
// the text, where the relay's end marker and nonce sit, never reaches it. Termpolis keeps what it injects at session
// start within HOOK_CONTEXT_BUDGET (shared/relayLaunch.ts), counted in UTF-8 bytes: never fewer than the code units
// the cap counts, with 10% to spare.
//
// The handoff note goes first and whole (relayHandoff.ts refuses a note that would not fit on its own). The memory
// digest goes after it only as far as there is room: it loses whole snippet lines from its end, a section left with
// no snippet goes with its title, and a digest left with no snippet is left out. Nothing is cut mid-line.
import { HOOK_CONTEXT_BUDGET } from '../shared/relayLaunch'

export { HOOK_CONTEXT_BUDGET }

/** The size the hook budget is counted in: UTF-8 bytes. */
export function contextSize(text: string): number {
  return Buffer.byteLength(text, 'utf8')
}

/** A digest line that holds one snippet (contextPrimer.ts renderLine, and the competence and question blocks). */
const isSnippet = (line: string): boolean => line.startsWith('- ')

/**
 * The digest within `budget`: whole snippet lines dropped from the last one back, a section that loses its last
 * snippet dropped with its title, the rest of the text unchanged. Null when no snippet fits.
 */
export function fitPrimer(primer: string | null, budget: number = HOOK_CONTEXT_BUDGET): string | null {
  if (!primer) return null
  if (contextSize(primer) <= budget) return primer
  // Sections are the blank-line-separated parts; a section with snippets is a title line and its snippets.
  const sections = primer.split('\n\n').map((part) => part.split('\n'))
  const render = (): string => sections.filter((s) => s.length > 0).map((s) => s.join('\n')).join('\n\n')
  for (let i = sections.length - 1; i >= 0; i--) {
    const lines = sections[i]
    if (!lines.some(isSnippet)) continue
    while (lines.some(isSnippet)) {
      lines.splice(lines.map(isSnippet).lastIndexOf(true), 1)
      if (!lines.some(isSnippet)) lines.length = 0
      if (!sections.some((s) => s.some(isSnippet))) return null
      const text = render()
      if (contextSize(text) <= budget) return text
    }
  }
  return null
}

/** The handoff, whole and first, then as much of the digest as fits in what is left of `budget`. */
export function joinWithin(handoff: string, primer: string | null, budget: number = HOOK_CONTEXT_BUDGET): string {
  // No room (or less than none) leaves the digest out: fitPrimer finds no snippet that fits.
  const rest = fitPrimer(primer, budget - contextSize(handoff) - contextSize('\n\n'))
  return rest ? `${handoff}\n\n${rest}` : handoff
}

/**
 * LEANMODE (1.64.0): the handoff whole and first, then the lean rule whole if it fits after it, then as much of the
 * digest as fits in what is left of `budget`, each after a blank line. The rule is never cut: it comes whole or not
 * at all, and never at the handoff's cost. With no rule this is joinWithin; with neither, fitPrimer.
 */
export function joinWithin3(handoff: string | null, lean: string | null, primer: string | null, budget: number = HOOK_CONTEXT_BUDGET): string | null {
  const head: string[] = []
  let used = 0
  if (handoff) {
    head.push(handoff)
    used += contextSize(handoff)
  }
  if (lean) {
    const add = (head.length ? contextSize('\n\n') : 0) + contextSize(lean)
    if (used + add <= budget) {
      head.push(lean)
      used += add
    }
  }
  if (!head.length) return fitPrimer(primer, budget)
  const out = head.join('\n\n')
  const rest = fitPrimer(primer, budget - used - contextSize('\n\n'))
  return rest ? `${out}\n\n${rest}` : out
}
