/**
 * React's update-depth error in a renderer log line (OF-39 G1 addition): a component that sets state on every render
 * until React gives up. The development build says "Maximum update depth exceeded"; the production build throws
 * "Minified React error #185" with a link to react.dev/errors/185 (older builds linked the error decoder with
 * invariant=185). React logs it rather than failing the page, so a test that passed hid it; rendererLog.ts fails such a
 * test with the lines this finds.
 */
const REACT_LOOP = /Maximum update depth exceeded|Minified React error #185(?!\d)|react\.dev\/errors\/185(?!\d)|error-decoder\.html\?invariant=185(?!\d)/

/** The lines of `lines` that show React's update-depth error, in order. */
export function reactLoopLines(lines: readonly string[]): string[] {
  return lines.filter((l) => REACT_LOOP.test(l))
}
