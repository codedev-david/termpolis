// The e2e world specs fail a test whose renderer console shows React's update-depth error (OF-39 G1 addition, LEAD
// 12-11 06:23:17Z): a loop React gives up on is logged, not thrown, so a passing test hid it. reactLoopLines is the
// match rendererLog.ts applies to the recorded lines.
import { describe, expect, it } from 'vitest'
import { reactLoopLines } from '../../e2e/helpers/reactLoop'

describe('reactLoopLines', () => {
  it("finds the development message, the minified #185 and the older decoder's link", () => {
    const hit = [
      '+12.001s console.error: Maximum update depth exceeded. This can happen when a component repeatedly calls setState inside componentWillUpdate or componentDidUpdate. (index.js:1)',
      '+12.002s pageerror: Error: Minified React error #185; visit https://react.dev/errors/185 for the full message or use the non-minified dev environment for full errors and additional helpful warnings.',
      '+12.003s console.error: Uncaught Error: https://react.dev/errors/185',
      '+12.004s console.error: see https://reactjs.org/docs/error-decoder.html?invariant=185 for the full message',
      '+12.005s console.warn: Warning: Maximum update depth exceeded. This can happen when a component calls setState inside useEffect',
    ]
    expect(reactLoopLines(hit)).toEqual(hit)
  })

  it('passes other errors, other numbers and ordinary lines', () => {
    const miss = [
      '+1.000s console.log: world ready',
      '+1.001s console.error: Minified React error #18; visit https://react.dev/errors/18',
      '+1.002s console.error: Minified React error #1850; visit https://react.dev/errors/1850',
      '+1.003s console.error: https://reactjs.org/docs/error-decoder.html?invariant=1851',
      '+1.004s console.log: the camera reached its maximum depth',
      '+1.005s console.log: update depth 3',
    ]
    expect(reactLoopLines(miss)).toEqual([])
  })

  it('keeps the order and only the matching lines of a mixed log', () => {
    expect(reactLoopLines(['a', '+2s console.error: Maximum update depth exceeded.', 'b', '+3s pageerror: Minified React error #185;'])).toEqual([
      '+2s console.error: Maximum update depth exceeded.',
      '+3s pageerror: Minified React error #185;',
    ])
  })
})
