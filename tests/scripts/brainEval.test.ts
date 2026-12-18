// The eval harness for the answer model (scripts/brain-eval): the pack builder and the command section run with no model,
// so they are checked here on the fixture worlds. run-pack.mjs and score.py are run by hand on real weights (Linux).
import { execFileSync } from 'child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const ROOT = resolve(__dirname, '..', '..')
const EVAL = join(ROOT, 'scripts', 'brain-eval')
let dir: string

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'brain-eval-'))
  const questions = join(dir, 'q.txt')
  writeFileSync(questions, '# a comment\nhow does the orders service save orders\n\nzoom in on the orders service\nfix the orders service\n')
  execFileSync('node', [join(EVAL, 'build-pack.mjs'), '--out', join(dir, 'pack'), '--questions', questions], { encoding: 'utf8' })
}, 60_000)
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('brain eval pack', () => {
  const read = (name: string) => readFileSync(join(dir, 'pack', name), 'utf8')

  it('routes each question as the app does and carries the exact request for the ones the model phrases', () => {
    const rows = read('pack.jsonl').trim().split('\n').map((l) => JSON.parse(l))
    expect(rows.map((r) => [r.question, r.route])).toEqual([
      ['how does the orders service save orders', 'model'],
      ['zoom in on the orders service', 'command'],
      ['fix the orders service', 'agent']
    ])
    const model = rows[0]
    expect(model.request.user).toContain('QUESTION\nhow does the orders service save orders')
    expect(model.request.schema.required).toEqual(['answer', 'cites'])
    expect(model.facts.length).toBeGreaterThan(0)
    expect(model.request.schema.properties.cites.items.enum).toEqual([...new Set(model.facts.map((f: { label: string }) => f.label))])
    expect(rows[2]).toMatchObject({ reason: 'change' })
  })

  it('ships the world, the bundle and the command cases beside the pack', () => {
    expect(JSON.parse(read('world.json')).buildings.length).toBeGreaterThan(0)
    expect(read('brain-eval.bundle.mjs')).toContain('validateAnswer')
    expect(JSON.parse(read('commands.json')).length).toBeGreaterThan(10)
  })

  it('passes every command case on the fixture worlds (no model)', () => {
    const out = execFileSync('node', [join(EVAL, 'run-commands.mjs'), '--pack', join(dir, 'pack')], { encoding: 'utf8' })
    expect(out).toMatch(/commands: (\d+)\/\1 pass/)
    const results = JSON.parse(read('commands-results.json')) as { pass: boolean }[]
    expect(results.every((r) => r.pass)).toBe(true)
  })
})
