/**
 * The numbers a pane gives the compiles it waits on (FLAKES R3, FR3-1). Main carries a compile's number on that run's
 * progress and messages, so a pane shows the run it waits on and no other. One counter for the window, so two panes
 * never share a number, and it starts at random for each load of the page (FLAKES R4, FR4-1, Opus L2): a run asked for
 * before a reload never carries a number this load gives. It starts below 2^48, so it stays a safe whole number.
 */
let lastAsk = ((r: Uint32Array): number => (r[0] % 0x10000) * 0x100000000 + r[1])(crypto.getRandomValues(new Uint32Array(2)))

/** The next number for a compile a pane waits on. */
export const nextAsk = (): number => ++lastAsk
