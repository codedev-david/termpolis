// A plain click leaves xterm a selection start with no length. When the pane is then narrower than the column of the
// click, xterm 5.5 reads that as a selection running onto the next row, and says so to nobody: the pane held its
// output behind text no one had selected. Real xterm, opened in jsdom.
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest'
import { Terminal } from '@xterm/xterm'
import { dropFalseSelections } from '../../src/shared/falseSelection'

const realMatchMedia = (window as { matchMedia?: unknown }).matchMedia
beforeAll(() => {
  // xterm's open() asks for matchMedia, which jsdom does not have.
  ;(window as unknown as { matchMedia: unknown }).matchMedia = () => ({
    matches: false, addEventListener: () => undefined, removeEventListener: () => undefined,
    addListener: () => undefined, removeListener: () => undefined,
  })
})
afterAll(() => { (window as unknown as { matchMedia: unknown }).matchMedia = realMatchMedia })

const opened: Terminal[] = []
afterEach(() => {
  while (opened.length) opened.pop()!.dispose()
  document.body.innerHTML = ''
})

async function open(): Promise<Terminal> {
  const term = new Terminal({ cols: 80, rows: 24, allowProposedApi: true })
  term.open(document.body.appendChild(document.createElement('div')))
  opened.push(term)
  await new Promise<void>((done) => term.write('some words on the first row of this terminal\r\n', done))
  return term
}

/** What xterm keeps of a click: its place, and no length (SelectionService._handleSingleClick). */
function click(term: Terminal, col: number): void {
  const model = (term as unknown as { _core: { _selectionService: { _model: { selectionStart?: [number, number]; selectionStartLength: number } } } })
    ._core._selectionService._model
  model.selectionStart = [col, 0]
  model.selectionStartLength = 0
}

describe('dropFalseSelections', () => {
  it('xterm still makes a selection of a click when the pane gets narrower (when this fails, the helper can go)', async () => {
    const term = await open()
    click(term, 36)
    expect(term.hasSelection()).toBe(false)
    term.resize(30, 24)
    expect(term.hasSelection()).toBe(true)
  })

  it('takes it away', async () => {
    const term = await open()
    dropFalseSelections(term)
    click(term, 36)
    term.resize(30, 24)
    expect(term.hasSelection()).toBe(false)
  })

  it('leaves a selection the user made', async () => {
    const term = await open()
    dropFalseSelections(term)
    term.select(0, 0, 10)
    term.resize(30, 24)
    expect(term.getSelection()).toBe('some words')
  })

  it('takes a false one away after a real one has been given up', async () => {
    const term = await open()
    dropFalseSelections(term)
    term.select(0, 0, 10)
    term.clearSelection()
    click(term, 36)
    term.resize(30, 24)
    expect(term.hasSelection()).toBe(false)
  })

  it('stops when disposed', async () => {
    const term = await open()
    dropFalseSelections(term).dispose()
    click(term, 36)
    term.resize(30, 24)
    expect(term.hasSelection()).toBe(true)
  })
})
