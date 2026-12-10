import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'

// A control byte in an e2e mock or spec is almost always a typo: a regex "\b" typed as a literal backspace made the
// mock's flow branch dead (world-ask 6d, found by DIAG-Y3). Only tab, LF and CR may stand in these files; write
// anything else as an escape (\x1b), which the source then spells out.
const E2E = path.resolve(__dirname, '..', '..', 'e2e')
const files = (): string[] => [
  ...fs.readdirSync(path.join(E2E, 'mocks')).filter((f) => f.endsWith('.cjs')).map((f) => path.join(E2E, 'mocks', f)),
  ...fs.readdirSync(E2E).filter((f) => f.endsWith('.spec.ts')).map((f) => path.join(E2E, f)),
]

/** The control bytes (anything under 0x20 but tab, LF, CR) in `data`, as `line:col 0xNN`. */
const controlBytes = (data: Buffer): string[] => {
  const out: string[] = []
  let line = 1
  let col = 1
  for (const b of data) {
    if (b === 10) { line++; col = 1; continue }
    if (b < 32 && b !== 9 && b !== 13) out.push(`${line}:${col} 0x${b.toString(16).padStart(2, '0')}`)
    col++
  }
  return out
}

describe('e2e mocks and specs hold no stray control bytes', () => {
  it('finds a backspace, an escape and a NUL, and passes tab, LF and CR', () => {
    expect(controlBytes(Buffer.from('a\tb\r\nc\x08d\n\x1be\x00'))).toEqual(['2:2 0x08', '3:1 0x1b', '3:3 0x00'])
    expect(controlBytes(Buffer.from('plain\t\r\n'))).toEqual([])
  })
  it('every e2e/mocks/*.cjs and e2e/*.spec.ts is clean', () => {
    const list = files()
    expect(list.length).toBeGreaterThan(20)
    const bad = list.flatMap((f) => controlBytes(fs.readFileSync(f)).map((c) => `${path.relative(E2E, f)} ${c}`))
    expect(bad).toEqual([])
  })
})
