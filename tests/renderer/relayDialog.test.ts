// AUTORELAY (1.63.6, RELAYDIALOG): whether the fresh session's screen ends on one of Claude Code's select dialogs.
// The frames are Claude Code 2.1.336's own, as T4 saw them (tests/fixtures/relayDialogFrames.json says where each came
// from); the raw trust frame goes through the relay's own reader. The negatives are Claude's ordinary output.
import { describe, it, expect } from 'vitest'
import { relayDialogShown } from '../../src/renderer/src/lib/relayDialog'
import { stripAnsi } from '../../src/renderer/src/lib/exportTerminal'
import { cursorMovesAsText } from '../../src/renderer/src/lib/ptyText'
import FRAMES from '../fixtures/relayDialogFrames.json'

/** What the relay's output reader gives for raw terminal output (modelRelaunch.ts terminalRelaunchIo.outputSince). */
const read = (raw: string): string => stripAnsi(cursorMovesAsText(raw))

describe('relayDialogShown: the real dialogs', () => {
  it("the autocompact notice (T4 run 3): no number on its rows, footer 'Enter to confirm · Esc to close'", () => {
    expect(FRAMES.autocompact).toContain('❯Apply(allmodels)')
    expect(FRAMES.autocompact).not.toMatch(/❯\s*\d/)
    expect(relayDialogShown(FRAMES.autocompact)).toBe(true)
  })

  it("the autocompact notice with '>' for the pointer (a terminal not judged Unicode-capable)", () => {
    const ascii = FRAMES.autocompact.replace(/❯/g, '>')
    expect(ascii).not.toContain('❯')
    expect(relayDialogShown(ascii)).toBe(true)
  })

  it("the fullscreen renderer offer (T4 run 2): '❯1.Yes,tryit', footer 'Enter to confirm · Esc to cancel'", () => {
    expect(relayDialogShown(FRAMES.renderer)).toBe(true)
    expect(relayDialogShown(FRAMES.renderer.replace(/❯/g, '>'))).toBe(true)
  })

  it("the trust dialog, raw, through the relay's reader: the terminal's query replies after the footer don't hide it", () => {
    const text = read(FRAMES.trustRaw)
    expect(text).toMatch(/^\s*Enter to confirm · Esc to cancel/m)
    expect(text).toMatch(/^\s*❯ No, exit/m)
    // stripAnsi leaves "\x1b[>0q" as ">0q", a line that starts like a pointer row: below the footer it never counts.
    expect(text).toContain('>0q')
    expect(relayDialogShown(text)).toBe(true)
    expect(relayDialogShown(read(FRAMES.trustRaw.replace(/❯/g, '>')))).toBe(true)
  })

  it('a dialog read with the text before it: the old session, the launch line, the new header', () => {
    expect(relayDialogShown(`${'output\n'.repeat(400)}$ claude "Carry on"\n${FRAMES.renderer}`)).toBe(true)
  })
})

describe('relayDialogShown: no dialog', () => {
  it('a closed dialog followed by the prompt box Claude Code draws after it', () => {
    expect(relayDialogShown(FRAMES.autocompact + FRAMES.promptBox)).toBe(false)
    expect(relayDialogShown(FRAMES.renderer + FRAMES.promptBox)).toBe(false)
    expect(relayDialogShown(read(FRAMES.trustRaw) + FRAMES.promptBox)).toBe(false)
  })

  it("/usage: a '❯ /usage' row, but its footer is '←/→ to switch · Esc to close'", () => {
    expect(FRAMES.usage).toContain('❯ /usage')
    expect(relayDialogShown(FRAMES.usage)).toBe(false)
  })

  it("Claude's reply with a '> ' quote line and 'Esc to cancel' in prose, far from the end", () => {
    const reply = [
      '⏺ The dialog reads:',
      '',
      '  > Do you trust the files in this folder?',
      '',
      '  Press Esc to cancel, or Enter to confirm, when it asks.',
      ...Array.from({ length: 30 }, (_, i) => `  Step ${i + 1}: run the tests again and read the log.`),
      '',
      '❯ ',
      '',
      '⏵⏵ bypass permissions on (shift+tab to cycle)',
    ].join('\n')
    expect(relayDialogShown(reply)).toBe(false)
  })

  it("a '> ' quote line within 12 lines of a sentence that says 'Enter to confirm' mid-line, at the end", () => {
    const reply = [
      '⏺ Claude Code asks first:',
      '  > Yes, I trust this folder',
      '  > No, exit',
      '  It then waits: press Enter to confirm the choice, or Esc to cancel.',
      '  Then Enter to confirm is all it needs.',
    ].join('\n')
    expect(relayDialogShown(reply)).toBe(false)
  })

  it('a footer with no pointer row above it, or a pointer row too far above it', () => {
    expect(relayDialogShown('Pick one\n  1. Yes\n  2. No\nEnter to confirm · Esc to cancel')).toBe(false)
    expect(relayDialogShown(`❯ 1. Yes\n${'row\n'.repeat(13)}Enter to confirm · Esc to cancel`)).toBe(false)
    expect(relayDialogShown(`❯ 1. Yes\n${'row\n'.repeat(11)}Enter to confirm · Esc to cancel`)).toBe(true)
  })

  it('a footer that is no longer among the last four lines drawn', () => {
    const dialog = '❯ 1. Yes\n  2. No\nEnter to confirm · Esc to cancel\n'
    expect(relayDialogShown(`${dialog}a\nb\nc\n`)).toBe(true)
    expect(relayDialogShown(`${dialog}a\nb\nc\nd\n`)).toBe(false)
  })

  it('nothing to read', () => {
    for (const t of [null, undefined, '', '   \n\n']) expect(relayDialogShown(t)).toBe(false)
  })
})
