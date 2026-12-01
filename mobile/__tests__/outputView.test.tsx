import { render, screen } from '@testing-library/react-native'

import OutputView from '../src/components/OutputView'

/** The escape byte itself, built rather than typed so the source stays ASCII. */
const ESC = String.fromCharCode(27)

function tree(): string {
  return JSON.stringify(screen.toJSON())
}

describe('OutputView', () => {
  it('renders plain text as it arrived', async () => {
    await render(<OutputView text="hello world" />)
    expect(screen.getByText('hello world')).toBeTruthy()
  })

  it('renders nothing at all for empty scrollback', async () => {
    await render(<OutputView text="" />)
    expect(screen.getByTestId('output-view')).toBeTruthy()
    expect(screen.queryByTestId('output-segment-0')).toBeNull()
  })

  it('turns a colour sequence into a styled run, not into visible bytes', async () => {
    await render(<OutputView text={`${ESC}[31mred${ESC}[0m plain`} />)
    expect(tree()).not.toContain(ESC)
    expect(tree()).toContain('#cd3131')
    expect(screen.getByText('red')).toBeTruthy()
    expect(screen.getByText(' plain')).toBeTruthy()
  })

  it('keeps each run separate so a style cannot bleed past its reset', async () => {
    await render(<OutputView text={`${ESC}[31mred${ESC}[0m plain`} />)
    const red = screen.getByTestId('output-segment-0')
    const plain = screen.getByTestId('output-segment-1')
    expect(JSON.stringify(red.props.style)).toContain('#cd3131')
    expect(JSON.stringify(plain.props.style)).not.toContain('#cd3131')
  })

  it('carries bold and underline through as text style, not as markup', async () => {
    await render(<OutputView text={`${ESC}[1mbold${ESC}[0m${ESC}[4munder`} />)
    expect(JSON.stringify(screen.getByTestId('output-segment-0').props.style)).toContain('bold')
    expect(JSON.stringify(screen.getByTestId('output-segment-1').props.style)).toContain(
      'underline',
    )
  })

  it('drops a cursor move rather than approximating it', async () => {
    // The renderer is deliberately not an emulator: a phone view is a
    // scrollback, so there is no cell to address. What matters here is that the
    // sequence never reaches the screen as text.
    await render(<OutputView text={`${ESC}[2Jcleared`} />)
    expect(tree()).not.toContain(ESC)
    expect(tree()).not.toContain('[2J')
    expect(screen.getByText('cleared')).toBeTruthy()
  })

  it('is monospaced, because column alignment is most of what output means', async () => {
    await render(<OutputView text="a b" />)
    // Jest runs as iOS, where the family must be a real font: `monospace` is
    // Android-only and iOS silently draws it in the proportional system font.
    const style = JSON.stringify(screen.getByTestId('output-row-0').props.style)
    expect(style).toContain('"fontFamily":"Menlo"')
    expect(style).not.toContain('monospace')
  })

  it('re-renders when the scrollback grows', async () => {
    const view = await render(<OutputView text="first" />)
    await view.rerender(<OutputView text="first second" />)
    expect(screen.getByText('first second')).toBeTruthy()
    expect(screen.queryByText('first')).toBeNull()
  })
})

describe('OutputView -- the desktop grid, not a paragraph', () => {
  it('gives every row of the desktop grid a row of its own', async () => {
    await render(<OutputView text={'one\ntwo\nthree'} />)
    expect(screen.getByTestId('output-row-0')).toBeTruthy()
    expect(screen.getByTestId('output-row-2')).toBeTruthy()
    expect(screen.queryByTestId('output-row-3')).toBeNull()
  })

  it('never re-wraps a row to the phone width', async () => {
    // This is the whole bug: the desktop drew one input-box border across its
    // own width, the phone reflowed it as prose, and nine dashed rules came out
    // where the desktop has one. A row stays one row and the grid scrolls
    // sideways instead.
    const rule = '-'.repeat(148)
    await render(<OutputView text={rule} />)
    expect(screen.getByTestId('output-row-0').props.numberOfLines).toBe(1)
    expect(screen.queryByTestId('output-row-1')).toBeNull()
    expect(screen.getByTestId('output-scroll').props.horizontal).toBe(true)
  })

  it('keeps a blank row blank rather than closing the gap', async () => {
    // The vertical space an agent leaves between its status line and its input
    // box is part of the screen. Dropping empty rows makes the phone a
    // different layout, which is the thing being fixed.
    await render(<OutputView text={'top\n\nbottom'} />)
    expect(screen.getByTestId('output-row-1')).toBeTruthy()
    expect(screen.getByText('bottom')).toBeTruthy()
  })

  it('does not add a blank row for the newline that ended the last one', async () => {
    await render(<OutputView text={'done\n'} />)
    expect(screen.queryByTestId('output-row-1')).toBeNull()
  })

  it('splits a styled run that straddles a newline, keeping its style', async () => {
    await render(<OutputView text={`${ESC}[31mred one\nred two`} />)
    expect(JSON.stringify(screen.getByTestId('output-segment-0').props.style)).toContain('#cd3131')
    expect(JSON.stringify(screen.getByTestId('output-segment-1').props.style)).toContain('#cd3131')
    expect(screen.getByText('red two')).toBeTruthy()
  })
})

describe('OutputView -- the styles agents actually use', () => {
  it('carries italic through as text style', async () => {
    await render(<OutputView text={`${ESC}[3mitalic${ESC}[0m plain`} />)
    const italic = screen.getByTestId('output-segment-0')
    const plain = screen.getByTestId('output-segment-1')
    expect(JSON.stringify(italic.props.style)).toContain('italic')
    expect(JSON.stringify(plain.props.style)).not.toContain('"fontStyle":"italic"')
  })

  it('renders dim as reduced opacity, not as a different colour', async () => {
    // Agents write their own reasoning dim and their answer bright. Dropping the
    // distinction makes the two indistinguishable on the phone.
    await render(<OutputView text={`${ESC}[2mdim${ESC}[0m plain`} />)
    const dim = screen.getByTestId('output-segment-0')
    const plain = screen.getByTestId('output-segment-1')
    expect(JSON.stringify(dim.props.style)).toContain('"opacity":0.6')
    expect(JSON.stringify(plain.props.style)).toContain('"opacity":1')
  })
})
