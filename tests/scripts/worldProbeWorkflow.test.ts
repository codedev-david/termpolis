import { describe, it, expect } from 'vitest'
import * as fs from 'node:fs'
import * as nodePath from 'node:path'

// The OF-3 capture (e2e/helpers/worldProbe.ts) is on in one place only: the macOS Lumopolis job's world step in
// test.yml. Nothing in e2e/ turns it on, so no other job, soak or local run captures.

const FLAG = 'TERMPOLIS_E2E_OF3_CAPTURE'
const root = process.cwd()
const read = (rel: string): string => fs.readFileSync(nodePath.join(root, rel), 'utf8')

function filesUnder(rel: string, ext: RegExp): string[] {
  const out: string[] = []
  const walk = (at: string): void => {
    for (const e of fs.readdirSync(nodePath.join(root, at), { withFileTypes: true })) {
      const r = `${at}/${e.name}`
      if (e.isDirectory()) walk(r)
      else if (ext.test(e.name)) out.push(r)
    }
  }
  walk(rel)
  return out
}

/** The lines of one job in a workflow: from its key to the next job's. */
function job(yml: string, name: string): string {
  // A Windows checkout has CRLF line ends, so a line is matched without its \r.
  const lines = yml.split(/\r?\n/)
  const start = lines.indexOf(`  ${name}:`)
  expect(start, `no job ${name}`).toBeGreaterThan(-1)
  const end = lines.findIndex((l, i) => i > start && /^ {2}[A-Za-z0-9_-]+:\s*$/.test(l))
  return lines.slice(start, end === -1 ? undefined : end).join('\n')
}

describe('where the OF-3 capture is on', () => {
  it('once in all the workflows: in test.yml, in e2e-lumopolis-macos, on its world step', () => {
    const hits = filesUnder('.github/workflows', /\.ya?ml$/).flatMap((f) => read(f).split('\n').filter((l) => l.includes(FLAG)).map((l) => [f, l.trim()]))
    expect(hits).toEqual([['.github/workflows/test.yml', `${FLAG}: '1'`]])
    const mac = job(read('.github/workflows/test.yml'), 'e2e-lumopolis-macos')
    const at = mac.indexOf('- name: Lumopolis world specs (macOS)')
    expect(at).toBeGreaterThan(-1)
    const next = mac.indexOf('- name:', at + 1)
    const step = mac.slice(at, next === -1 ? undefined : next)
    expect(step).toContain(`${FLAG}: '1'`)
    expect(step).toContain('npx playwright test e2e/world')
  })

  it('its files are uploaded from that job, whatever the result', () => {
    const mac = job(read('.github/workflows/test.yml'), 'e2e-lumopolis-macos')
    const at = mac.indexOf('name: world-probe-macos')
    expect(at).toBeGreaterThan(-1)
    const step = mac.slice(mac.lastIndexOf('- name:', at), mac.indexOf('- name:', at))
    expect(step).toContain('if: ${{ !cancelled() }}')
    expect(step).toContain('path: test-results/world-probe/')
    expect(step).toContain('if-no-files-found: ignore')
    expect(step).toContain('retention-days: 7')
  })

  it('nothing in e2e/ turns it on: the launch helpers never name it, and no file sets it', () => {
    for (const f of ['e2e/helpers/world.ts', 'e2e/helpers/launch.ts']) expect(read(f), f).not.toContain(FLAG)
    const sets = new RegExp(`${FLAG}['"]?\\s*:\\s*['"]|process\\.env\\.${FLAG}\\s*=[^=]|\\[['"]${FLAG}['"]\\]\\s*=[^=]`)
    const setters = filesUnder('e2e', /\.[cm]?[jt]sx?$/).filter((f) => sets.test(read(f)))
    expect(setters).toEqual([])
  })
})
