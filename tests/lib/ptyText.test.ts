import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import { cursorMovesAsText } from '../../src/renderer/src/lib/ptyText'

describe('cursorMovesAsText', () => {
  it('turns every move along the row into one gap: cursor forward, cursor to a column, and HPA', () => {
    expect(cursorMovesAsText('a\x1b[Cb\x1b[3Cc')).toBe('a b c')
    expect(cursorMovesAsText('Welcome\x1b[9Gto\x1b[12GClaude\x1b[G!')).toBe('Welcome to Claude !')
    expect(cursorMovesAsText('a\x1b[7`b\x1b[`c')).toBe('a b c')
  })

  it('turns a jump to a row and column into a line break, whatever its parameters', () => {
    expect(cursorMovesAsText('a\x1b[Hb\x1b[5;1Hc\x1b[2;30fd\x1b[;fe')).toBe('a\nb\nc\nd\ne')
  })

  it('leaves every other escape for the caller to strip', () => {
    const rest = '\x1b[2K\x1b[1A\x1b[38;5;81mx\x1b[0m\x1b[?25l\x1b]0;t\x07\x1b[2d\x1b[1E'
    expect(cursorMovesAsText(rest)).toBe(rest)
    expect(cursorMovesAsText('plain text')).toBe('plain text')
  })
})

/** The final command of each CSI regex literal in `code`: the letters it rewrites (its last class, or its last char). */
function csiFinals(code: string): string[] {
  return [...code.matchAll(/\/\\x1b\\\[([^/\n]*)\/g/g)].flatMap((m) => m[1].split('|').map((alt) => {
    const cls = /\[([^\]]*)\]\)?$/.exec(alt)
    return cls ? cls[1] : alt.slice(-1)
  }))
}

describe('one helper for both readers', () => {
  const src = (f: string) => fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'renderer', 'src', 'lib', f), 'utf8')

  it('the guard sees the private rewrites both files had before', () => {
    expect(csiFinals(String.raw`.replace(/\x1b\[\d*C/g, ' ').replace(/\x1b\[\d*(?:;\d*)?[Hf]/g, '\n')`)).toEqual(['C', 'Hf'])
    expect(csiFinals(String.raw`.replace(/\x1b\[[0-9;]*[Hf]|\x1b\[[0-9]*[dEF]/g, '\n').replace(/\x1b\[[0-9]*C/g, ' ')`)).toEqual(['Hf', 'dEF', 'C'])
  })

  it.each(['modelRelaunch.ts', 'promptAutoDismiss.ts'])('%s uses ptyText and rewrites no row move of its own', (file) => {
    const code = src(file)
    expect(code).toContain("import { cursorMovesAsText } from './ptyText'")
    expect(code).toMatch(/cursorMovesAsText\(/)
    // A private rewrite of C, G, ` or H/f is how the two drifted apart: only ptyText.ts may hold one.
    // (A strip-everything class such as [A-Za-z] names no move, so it is not one.)
    for (const finals of csiFinals(code)) expect(finals).not.toMatch(/[CG`Hf]/)
  })
})
