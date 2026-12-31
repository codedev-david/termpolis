import { describe, it, expect } from 'vitest'
import { isNewerWorld, migrateWorld, validateWorld, WORLD_MIGRATIONS, WORLD_VERSION } from '../../src/shared/world/validate'
import minDoc from './fixtures/world.min.json'

type Any = any
const fresh = (): Any => JSON.parse(JSON.stringify(minDoc))
const errorsOf = (doc: unknown): string[] => {
  const r = validateWorld(doc)
  if (r.ok) throw new Error('expected failure')
  return r.errors
}
const claim = (): Any => ({ text: 't', state: 'observed', evidence: [{ kind: 'file', ref: 'a/b.ts' }] })

describe('validateWorld', () => {
  it('accepts the minimal fixture', () => {
    const r = validateWorld(fresh())
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.doc.buildings).toHaveLength(2)
  })

  it('keeps a valid count of files too large to read and removes a bad count', () => {
    const kept = validateWorld({ ...fresh(), filesTooLarge: 2 })
    expect(kept.ok && kept.doc.filesTooLarge).toBe(2)
    const cleaned = validateWorld({ ...fresh(), filesTooLarge: -1 })
    expect(cleaned.ok).toBe(true)
    expect(cleaned.ok && cleaned.doc).not.toHaveProperty('filesTooLarge')
  })

  it('keeps well-formed possible bottlenecks and leaves out the whole field otherwise, never the world', () => {
    const id = fresh().buildings[0].id
    const good = { id: 'hub:x', kind: 'hub', parts: [id], text: 't', evidence: [{ kind: 'file', ref: 'a/b.ts:3' }] }
    const read = (bottlenecks: unknown): Any => {
      const r = validateWorld({ ...fresh(), bottlenecks }) as Any
      expect(r.ok).toBe(true)
      return r.doc.bottlenecks
    }
    expect(read({ list: [good], more: 2 })).toEqual({ list: [good], more: 2 })
    expect(read({ list: [], more: 0 })).toEqual({ list: [], more: 0 })
    const bad: unknown[] = [null, 'x', { list: 'x', more: 0 }, { list: [], more: -1 }, { list: [null], more: 0 }, { list: Array(500).fill(good), more: 0 }]
    for (const over of [{ id: 1 }, { kind: 'slow' }, { parts: [] }, { parts: ['nobody'] }, { text: 5 }, { evidence: 'x' }, { evidence: [{ kind: 'file', ref: '../../out.ts' }] }, { evidence: [{ kind: 'memory', ref: 'a.ts' }] }]) {
      bad.push({ list: [{ ...good, ...over }], more: 0 })
    }
    for (const b of bad) expect(read(b)).toBeUndefined()
  })

  it('runtimeHandSet is kept only as a list of strings', () => {
    const kept = validateWorld({ ...fresh(), runtimeHandSet: ['b1'] })
    expect(kept.ok && kept.doc.runtimeHandSet).toEqual(['b1'])
    for (const junk of [5, 'b1', [1], {}]) {
      const r = validateWorld({ ...fresh(), runtimeHandSet: junk })
      expect(r.ok && 'runtimeHandSet' in r.doc).toBe(false)
    }
    const both = validateWorld({ ...fresh(), runtimeHandSet: 7, labelTokens: 'x' })
    expect(both.ok && ('runtimeHandSet' in both.doc || 'labelTokens' in both.doc)).toBe(false)
  })

  it("a building's growth is optional: absent loads, a whole one is kept, a malformed one is dropped", () => {
    const none = validateWorld(fresh())
    expect(none.ok && 'growth' in none.doc.buildings[0]).toBe(false)
    const growth = { start: 'family', seed: 'terminal', folder: 'src/main', merged: 5, mergedFiles: 2, folded: 14, cap: 60 }
    const doc = fresh()
    doc.buildings[0].growth = growth
    doc.buildings[1].growth = { start: 'process', seed: 'main', folder: 'src/tool', merged: 0, mergedFiles: 0, reached: 260, inFolder: 4, folded: 0, cap: 60 }
    const kept = validateWorld(doc)
    expect(kept.ok && kept.doc.buildings.map((b) => b.growth)).toEqual([growth, doc.buildings[1].growth])
    const junk: unknown[] = [
      'big', null, [], { ...growth, start: 'magic' }, { ...growth, seed: 3 }, { ...growth, folder: 7 },
      { ...growth, merged: -1 }, { ...growth, folded: 1.5 }, { ...growth, cap: '60' }, { ...growth, mergedFiles: undefined },
      { ...growth, mergedFiles: -2 }, { ...growth, reached: 'many' }, { ...growth, inFolder: 0.5 }
    ]
    for (const g of junk) {
      const bad = fresh()
      bad.buildings[0].growth = g
      const r = validateWorld(bad)
      expect(r.ok).toBe(true)
      expect(r.ok && 'growth' in r.doc.buildings[0]).toBe(false)
    }
  })

  it("a line's twoWayStated is optional: absent loads, true is kept, anything else is dropped", () => {
    const doc = fresh()
    doc.edges[0].twoWayStated = true
    const kept = validateWorld(doc)
    expect(kept.ok && kept.doc.edges[0].twoWayStated).toBe(true)
    const none = validateWorld(fresh())
    expect(none.ok && 'twoWayStated' in none.doc.edges[0]).toBe(false)
    for (const junk of [false, 'yes', 1]) {
      const bad = fresh()
      bad.edges[0].twoWayStated = junk
      const r = validateWorld(bad)
      expect(r.ok).toBe(true)
      expect(r.ok && 'twoWayStated' in r.doc.edges[0]).toBe(false)
    }
  })

  it('filesCapped is optional: absent loads, a whole count is kept, junk is dropped', () => {
    const none = validateWorld(fresh())
    expect(none.ok && 'filesCapped' in none.doc).toBe(false)
    const kept = validateWorld({ ...fresh(), filesCapped: 20000 })
    expect(kept.ok && kept.doc.filesCapped).toBe(20000)
    for (const junk of ['20000', -1, 1.5, Number.NaN, null]) {
      const r = validateWorld({ ...fresh(), filesCapped: junk })
      expect(r.ok).toBe(true)
      expect(r.ok && 'filesCapped' in r.doc).toBe(false)
    }
  })

  it('nestedCapped is optional too: absent loads, a whole count is kept, junk is dropped and leaves the other counts', () => {
    expect(((r) => r.ok && 'nestedCapped' in r.doc)(validateWorld(fresh()))).toBe(false)
    const kept = validateWorld({ ...fresh(), nestedCapped: 20000 })
    expect(kept.ok && kept.doc.nestedCapped).toBe(20000)
    for (const junk of ['20000', -1, 2.5, null]) {
      const r = validateWorld({ ...fresh(), nestedCapped: junk, filesUnreadable: 1 })
      expect(r.ok).toBe(true)
      expect(r.ok && 'nestedCapped' in r.doc).toBe(false)
      expect(r.ok && r.doc.filesUnreadable).toBe(1)
    }
  })

  it('toolingFolders is optional: a whole count is kept, junk is dropped and leaves the other counts (review M-1)', () => {
    expect(((r) => r.ok && 'toolingFolders' in r.doc)(validateWorld(fresh()))).toBe(false)
    const kept = validateWorld({ ...fresh(), toolingFolders: 3 })
    expect(kept.ok && kept.doc.toolingFolders).toBe(3)
    for (const junk of ['3', -1, 2.5, null]) {
      const r = validateWorld({ ...fresh(), toolingFolders: junk, nestedCapped: 1 })
      expect(r.ok && 'toolingFolders' in r.doc).toBe(false)
      expect(r.ok && r.doc.nestedCapped).toBe(1)
    }
  })

  it('filesRead and filesListed (a listing read in part) are kept as whole counts, junk dropped alone', () => {
    const plain = validateWorld(fresh())
    expect(plain.ok && ('filesRead' in plain.doc || 'filesListed' in plain.doc || 'provisional' in plain.doc)).toBe(false)
    const kept = validateWorld({ ...fresh(), filesRead: 20000, filesListed: 50000 })
    expect(kept.ok && [kept.doc.filesRead, kept.doc.filesListed]).toEqual([20000, 50000])
    for (const junk of ['20000', -1, 2.5, null]) {
      const read = validateWorld({ ...fresh(), filesRead: junk, filesListed: 50000 })
      expect(read.ok && ['filesRead' in read.doc, read.doc.filesListed]).toEqual([false, 50000])
      const listed = validateWorld({ ...fresh(), filesRead: 20000, filesListed: junk })
      expect(listed.ok && [listed.doc.filesRead, 'filesListed' in listed.doc]).toEqual([20000, false])
    }
  })

  it('provisional (a first map from the listing) is kept only as true', () => {
    const kept = validateWorld({ ...fresh(), provisional: true })
    expect(kept.ok && kept.doc.provisional).toBe(true)
    for (const junk of [false, 'true', 1, null]) {
      const r = validateWorld({ ...fresh(), provisional: junk, filesCapped: 10 })
      expect(r.ok && ['provisional' in r.doc, r.doc.filesCapped]).toEqual([false, 10])
    }
  })

  it('filesUnreadable is optional too: a whole count is kept, junk is dropped', () => {
    expect(((r) => r.ok && 'filesUnreadable' in r.doc)(validateWorld(fresh()))).toBe(false)
    const kept = validateWorld({ ...fresh(), filesUnreadable: 3 })
    expect(kept.ok && kept.doc.filesUnreadable).toBe(3)
    for (const junk of ['3', -1, 0.5, null]) {
      const r = validateWorld({ ...fresh(), filesUnreadable: junk, filesCapped: 10 })
      expect(r.ok).toBe(true)
      expect(r.ok && 'filesUnreadable' in r.doc).toBe(false)
      expect(r.ok && r.doc.filesCapped).toBe(10)
    }
  })

  it('labelTokens is optional: absent loads, a number is kept, junk is dropped', () => {
    const none = validateWorld(fresh())
    expect(none.ok && 'labelTokens' in none.doc).toBe(false)
    const kept = validateWorld({ ...fresh(), labelTokens: 4200 })
    expect(kept.ok && kept.doc.labelTokens).toBe(4200)
    for (const junk of ['lots', NaN, null, {}]) {
      const r = validateWorld({ ...fresh(), labelTokens: junk })
      expect(r.ok).toBe(true)
      expect(r.ok && 'labelTokens' in r.doc).toBe(false)
    }
  })

  it('rejects non-objects', () => {
    for (const v of [null, undefined, 5, 'x', [], true]) expect(validateWorld(v).ok).toBe(false)
    expect(errorsOf(null)[0]).toMatch(/object/)
  })

  it('rejects wrong version and malformed top-level fields', () => {
    const d = fresh()
    d.version = 2
    d.projectKey = 3
    d.generatedAt = 'x'
    d.sourceRevision = { head: 1, dirty: 'no' }
    d.districts = {}
    d.buildings = 'x'
    d.edges = null
    d.externals = 1
    d.glossary = []
    d.cargo = null
    d.processes = []
    d.tours = {}
    d.layout = { seed: 'a', positions: [] }
    d.runtimeNames = 5
    d.layers = 5
    const e = errorsOf(d)
    for (const k of ['version must be 1', 'projectKey must be a string', 'generatedAt must be a number',
      'sourceRevision must be { head: string, dirty: boolean }', 'districts must be an array', 'buildings must be an array',
      'edges must be an array', 'externals must be an array', 'glossary must be an object', 'cargo must be an object',
      'processes must be an object', 'tours must be an array', 'layout.seed must be a number',
      'layout.positions must be an object', 'runtimeNames must be an object', 'layers must be an object']) {
      expect(e).toContain(k)
    }
  })

  it('rejects a missing sourceRevision, layout and layers', () => {
    const d = fresh()
    delete d.sourceRevision
    delete d.layout
    delete d.layers
    const e = errorsOf(d)
    expect(e).toContain('sourceRevision must be { head: string, dirty: boolean }')
    expect(e).toContain('layout must be an object')
    expect(e).toContain('layers must be an object')
  })

  it('flags dangling edge endpoints', () => {
    const d = fresh()
    d.edges[0].to = 'nope'
    d.edges[0].from = 'gone'
    const e = errorsOf(d)
    expect(e).toContain('edge e1: unknown to "nope"')
    expect(e).toContain('edge e1: unknown from "gone"')
  })

  it('accepts edges that point at externals', () => {
    const d = fresh()
    d.edges[0].to = 'x1'
    expect(validateWorld(d).ok).toBe(true)
  })

  it('flags tech ids missing from glossary', () => {
    const d = fresh()
    d.edges[0].tech = ['ghost1']
    d.buildings[0].stack = ['ghost2']
    d.buildings[0].floors[0].tech = ['ghost3']
    const e = errorsOf(d)
    expect(e).toContain('edge e1: tech "ghost1" not in glossary')
    expect(e).toContain('building b1: stack "ghost2" not in glossary')
    expect(e).toContain('building b1: floor "Window shell": tech "ghost3" not in glossary')
  })

  it('does not mistake inherited object keys for glossary entries', () => {
    const d = fresh()
    d.edges[0].tech = ['constructor']
    expect(errorsOf(d)).toContain('edge e1: tech "constructor" not in glossary')
  })

  it('flags unknown districts', () => {
    const d = fresh()
    d.buildings[0].districtId = 'zz'
    expect(errorsOf(d)).toContain('building b1: unknown districtId "zz"')
  })

  it('flags duplicate ids', () => {
    const d = fresh()
    d.buildings[1].id = 'b1'
    d.districts.push({ ...d.districts[0] })
    d.edges.push({ ...d.edges[0] })
    d.externals.push({ ...d.externals[0] })
    const e = errorsOf(d)
    expect(e).toContain('building b1: duplicate id')
    expect(e).toContain('district d1: duplicate id')
    expect(e).toContain('edge e1: duplicate id')
    expect(e).toContain('external x1: duplicate id')
  })

  it('flags buildings without a layout position', () => {
    const d = fresh()
    delete d.layout.positions.b2
    d.layout.positions.b1 = [1, 2]
    const e = errorsOf(d)
    expect(e).toContain('building b2: no layout position')
    expect(e).toContain('building b1: layout position must be [x, y, z]')
  })

  it('flags claims without evidence', () => {
    const d = fresh()
    d.buildings[0].how[0].evidence = []
    d.edges[0].why[0].evidence = []
    const e = errorsOf(d)
    expect(e).toContain('building b1: claim without evidence')
    expect(e).toContain('edge e1: claim without evidence')
  })

  it('flags malformed claims and evidence', () => {
    const d = fresh()
    d.buildings[0].how = [null, { text: 1, state: 'maybe', evidence: 'x' }]
    d.buildings[0].why = 'x'
    d.edges[0].how = [{ text: 't', state: 'observed', evidence: [null, { kind: 'bogus', ref: 3, excerpt: 4 }] }]
    const e = errorsOf(d)
    expect(e).toContain('building b1: claim is not an object')
    expect(e).toContain('building b1: claim text must be a string')
    expect(e).toContain('building b1: claim state "maybe" is invalid')
    expect(e).toContain('building b1: claim evidence must be an array')
    expect(e).toContain('building b1: why must be an array')
    expect(e).toContain('edge e1: evidence is not an object')
    expect(e).toContain('edge e1: evidence kind "bogus" is invalid')
    expect(e).toContain('edge e1: evidence ref must be a string')
    expect(e).toContain('edge e1: evidence excerpt must be a string')
  })

  it('rejects evidence refs that are absolute paths', () => {
    for (const ref of ['C:\\x', '/home/x', 'c:/x/y', '\\\\server\\share']) {
      const d = fresh()
      d.buildings[0].how[0].evidence[0].ref = ref
      expect(errorsOf(d).join('\n')).toContain('building b1: evidence ref "' + ref + '" must be repository-relative')
    }
  })

  it('rejects empty file refs but leaves other evidence kinds alone', () => {
    const d = fresh()
    d.buildings[0].how[0].evidence = [{ kind: 'file', ref: '' }]
    expect(errorsOf(d).join('\n')).toContain('must be repository-relative')
    const ok = fresh()
    ok.buildings[0].how[0].evidence = [{ kind: 'commit', ref: '/abc' }]
    expect(validateWorld(ok).ok).toBe(true)
  })

  it('flags non-object items in every list', () => {
    const d = fresh()
    d.districts = [5]
    d.buildings = [7]
    d.edges = [null]
    d.externals = [[]]
    d.tours = [1]
    d.layers = { plan: [3] }
    const e = errorsOf(d)
    for (const k of ['district', 'building', 'edge', 'external', 'tour', 'proposal']) expect(e).toContain(`${k} #0 is not an object`)
  })

  it('flags bad field types on districts, buildings, edges, externals and floors', () => {
    const d = fresh()
    d.districts[0].hue = 'red'
    d.districts[0].name = 1
    d.districts[0].subtitle = 1
    d.districts[0].members = 'x'
    d.buildings[0].name = 1
    d.buildings[0].techLabel = 1
    d.buildings[0].process = 1
    d.buildings[0].status = 'done'
    d.buildings[0].members = 1
    d.buildings[0].stack = 1
    d.buildings[0].floors = 1
    d.buildings[1].floors = [5, { name: 1, tech: 1, members: 1 }]
    d.edges[0].cargo = 1
    d.edges[0].label = 1
    d.edges[0].rate = 1
    d.edges[0].twoWay = 1
    d.edges[0].tech = 1
    d.externals[0].name = 1
    d.externals[0].kind = 'alien'
    d.externals[0].fog = 1
    const e = errorsOf(d)
    for (const k of ['district d1: hue must be a number', 'district d1: name must be a string',
      'district d1: subtitle must be a string', 'district d1: members must be an array of strings',
      'building b1: name must be a string', 'building b1: techLabel must be a string',
      'building b1: process must be a string', 'building b1: status "done" is invalid',
      'building b1: members must be an array of strings', 'building b1: stack must be an array of strings',
      'building b1: floors must be an array', 'building b2: floor #0 is not an object',
      'building b2: floor #1: name must be a string', 'building b2: floor #1: tech must be an array of strings',
      'building b2: floor #1: members must be an array of strings',
      'edge e1: cargo must be a string', 'edge e1: label must be a string', 'edge e1: rate must be a string',
      'edge e1: twoWay must be a boolean', 'edge e1: tech must be an array of strings',
      'external x1: name must be a string', 'external x1: kind "alien" is invalid', 'external x1: fog must be a boolean']) {
      expect(e).toContain(k)
    }
  })

  it('flags bad tours and steps', () => {
    const d = fresh()
    d.tours = [{ id: 1, title: 1, steps: 1 }, { id: 't2', title: 't', steps: [3, { ids: 'x', caption: 4 }] }]
    const e = errorsOf(d).join('\n')
    expect(e).toContain('tour #0: id must be a non-empty string')
    expect(e).toContain('tour #0: title must be a string')
    expect(e).toContain('tour #0: steps must be an array')
    expect(e).toContain('tour t2: step #0 is not an object')
    expect(e).toContain('tour t2: step #1: ids must be an array of strings')
    expect(e).toContain('tour t2: step #1: caption must be a string')
  })

  it('flags string-array fields with non-string entries', () => {
    const d = fresh()
    d.districts[0].members = [1]
    expect(errorsOf(d)).toContain('district d1: members must be an array of strings')
  })

  it('flags id fields that are not strings', () => {
    const d = fresh()
    d.districts[0].id = 3
    d.buildings[0].id = ''
    d.edges[0].id = 4
    d.externals[0].id = 5
    const e = errorsOf(d).join('\n')
    expect(e).toContain('district #0: id must be a non-empty string')
    expect(e).toContain('building #0: id must be a non-empty string')
    expect(e).toContain('edge #0: id must be a non-empty string')
    expect(e).toContain('external #0: id must be a non-empty string')
  })

  it('validates glossary, cargo, processes and runtimeNames shapes', () => {
    const d = fresh()
    d.glossary = { a: 1 }
    d.cargo = { c: { shape: 'cone', color: 1, label: 2 }, n: 5 }
    d.processes = { p: { label: 1, color: 2 }, q: 5 }
    d.runtimeNames = { r: 'x', s: [1] }
    const e = errorsOf(d).join('\n')
    expect(e).toContain('glossary "a" must be a string')
    expect(e).toContain('cargo "c": shape "cone" is invalid')
    expect(e).toContain('cargo "c": color must be a string')
    expect(e).toContain('cargo "c": label must be a string')
    expect(e).toContain('cargo "n" must be an object')
    expect(e).toContain('process "p": label must be a string')
    expect(e).toContain('process "p": color must be a string')
    expect(e).toContain('process "q" must be an object')
    expect(e).toContain('runtimeNames "r": value must be an array of strings')
    expect(e).toContain('runtimeNames "s": value must be an array of strings')
  })

  it('treats buildings, externals, districts and edges as one id namespace', () => {
    const d = fresh()
    d.externals[0].id = 'b1'
    d.districts[0].id = 'e1'
    d.buildings[0].districtId = 'e1'
    d.buildings[1].districtId = 'e1'
    const e = errorsOf(d)
    expect(e).toContain('external b1: duplicate id')
    expect(e).toContain('edge e1: duplicate id')
  })

  it('requires non-empty cargo and process to exist in their maps', () => {
    const d = fresh()
    d.edges[0].cargo = 'nope'
    d.buildings[0].process = 'ghost'
    const e = errorsOf(d)
    expect(e).toContain('edge e1: unknown cargo "nope"')
    expect(e).toContain('building b1: unknown process "ghost"')
    const ok = fresh()
    ok.edges[0].cargo = ''
    ok.buildings[0].process = ''
    expect(validateWorld(ok).ok).toBe(true)
  })

  it('rejects evidence refs with a parent-directory segment but not look-alikes', () => {
    for (const ref of ['../x.ts', 'a/../b.ts', 'a\\..\\b.ts', 'a/..']) {
      const d = fresh()
      d.buildings[0].how[0].evidence[0].ref = ref
      expect(errorsOf(d)).toContain('building b1: evidence ref "' + ref + '" must be repository-relative')
    }
    const ok = fresh()
    ok.buildings[0].how[0].evidence = [{ kind: 'file', ref: 'a/..b/c..d.ts' }, { kind: 'symbol', ref: 'x:foo' }]
    expect(validateWorld(ok).ok).toBe(true)
  })

  it('checks layout positions even when the seed is bad', () => {
    const d = fresh()
    d.layout.seed = 'x'
    delete d.layout.positions.b2
    const e = errorsOf(d)
    expect(e).toContain('layout.seed must be a number')
    expect(e).toContain('building b2: no layout position')
  })

  it('a layout round, when present, is a whole number of zero or more (round 2 N4)', () => {
    const d = fresh()
    d.layout.round = 2
    expect(validateWorld(d).ok).toBe(true)
    d.layout.round = 0
    expect(validateWorld(d).ok).toBe(true)
    for (const bad of ['1', -1, 1.5]) {
      d.layout.round = bad
      expect(errorsOf(d)).toContain('layout.round must be a whole number of zero or more')
    }
  })

  it('flags tour steps that point at unknown ids', () => {
    const d = fresh()
    d.tours = [{ id: 't1', title: 't', steps: [{ ids: ['b1', 'x1', 'd1', 'e1', 'zz'], caption: 'c' }] }]
    expect(errorsOf(d)).toEqual(['tour t1: step #0: unknown id "zz"'])
  })

  describe('plan proposals', () => {
    const proposal = (): Any => {
      const d = fresh()
      const b = JSON.parse(JSON.stringify(d.buildings[0]))
      b.id = 'p1b'
      b.status = 'proposed'
      d.layout.positions.p1b = [3, 0, 3]
      d.layers.plan = [{
        id: 'p1', title: 'Add cache', summary: [claim()],
        buildings: [b],
        edges: [{ ...d.edges[0], id: 'pe1', from: 'b1', to: 'p1b' }]
      }]
      return d
    }

    it('accepts a well-formed proposal', () => {
      expect(validateWorld(proposal()).ok).toBe(true)
    })

    it('needs layout positions and status proposed', () => {
      const d = proposal()
      delete d.layout.positions.p1b
      d.layers.plan[0].buildings[0].status = 'built'
      const e = errorsOf(d)
      expect(e).toContain('proposal p1: building p1b: no layout position')
      expect(e).toContain('proposal p1: building p1b: status must be "proposed"')
    })

    it('flags unknown edge targets and duplicate proposal ids', () => {
      const d = proposal()
      d.layers.plan[0].edges[0].to = 'nope'
      d.layers.plan.push(JSON.parse(JSON.stringify(d.layers.plan[0])))
      const e = errorsOf(d)
      expect(e).toContain('proposal p1: edge pe1: unknown to "nope"')
      expect(e).toContain('proposal p1: duplicate id')
    })

    it('flags bad proposal fields and a non-array plan', () => {
      const d = proposal()
      d.layers.plan[0].title = 1
      d.layers.plan[0].summary = 'x'
      d.layers.plan[0].buildings = 'x'
      d.layers.plan[0].edges = 'x'
      d.layers.plan[0].id = ''
      const e = errorsOf(d)
      expect(e).toContain('proposal #0: id must be a non-empty string')
      expect(e).toContain('proposal #0: title must be a string')
      expect(e).toContain('proposal #0: summary must be an array')
      expect(e).toContain('proposal #0: buildings must be an array')
      expect(e).toContain('proposal #0: edges must be an array')
      const d2 = fresh()
      d2.layers.plan = 'x'
      expect(errorsOf(d2)).toContain('layers.plan must be an array')
    })
  })

describe('linked design overlay', () => {
  const linkedDoc = (over: Any = {}): Any => {
    const d = fresh()
    d.layout.positions.pm = [9, 0, 9]
    const pm = { ...d.buildings[0], id: 'pm', status: 'proposed', districtId: '', members: [] }
    d.layers.plan = [{ id: 'design:x', title: 'Linked design', summary: [], buildings: [pm], edges: [], ...over }]
    return d
  }

  it('lets a planned building sit outside every district, but not a built one', () => {
    expect(validateWorld(linkedDoc()).ok).toBe(true)
    const d = fresh()
    d.buildings[0].districtId = ''
    expect(errorsOf(d)).toContain('building b1: unknown districtId ""')
  })

  it('accepts a well-formed reconcile and rejects a broken one', () => {
    expect(validateWorld(linkedDoc({ reconcile: { matched: { a: 'b1' }, missing: ['m'], extra: ['b2'], planAt: 3 } })).ok).toBe(true)
    const bad = [null, [], { matched: [], missing: [], extra: [], planAt: 1 }, { matched: { a: 1 }, missing: [], extra: [], planAt: 1 },
      { matched: {}, missing: 'm', extra: [], planAt: 1 }, { matched: {}, missing: [2], extra: [], planAt: 1 },
      { matched: {}, missing: [], extra: {}, planAt: 1 }, { matched: {}, missing: [], extra: [3], planAt: 1 },
      { matched: {}, missing: [], extra: [], planAt: '1' }]
    for (const reconcile of bad) {
      expect(errorsOf(linkedDoc({ reconcile }))).toContain('proposal design:x: reconcile must be { matched, missing, extra, planAt } with optional changed')
    }
    const base = { matched: {}, missing: [], extra: [], planAt: 1 }
    expect(validateWorld(linkedDoc({ reconcile: { ...base, changed: ['b1'] } })).ok).toBe(true)
    for (const extra of [{ changed: 'b1' }, { changed: [1] }]) {
      expect(validateWorld(linkedDoc({ reconcile: { ...base, ...extra } })).ok).toBe(false)
    }
  })

  it('accepts removes as an array of ids and rejects anything else', () => {
    expect(validateWorld(linkedDoc({ removes: ['b1'] })).ok).toBe(true)
    for (const removes of ['b1', [1]]) {
      expect(errorsOf(linkedDoc({ removes }))).toContain('proposal design:x: removes must be an array of ids')
    }
  })
})
})

describe('claims and name states', () => {
  it('fills claims [] and nameState observed on a world saved before them', () => {
    const old = fresh()
    for (const b of old.buildings) { delete b.claims; delete b.nameState }
    for (const e of old.edges) delete e.claims
    for (const d of old.districts) delete d.nameState
    const v = validateWorld(old)
    expect(v.ok).toBe(true)
    if (!v.ok) return
    expect(v.doc.buildings.map((b) => [b.claims, b.nameState])).toEqual([[[], 'observed'], [[], 'observed']])
    expect(v.doc.edges[0].claims).toEqual([])
    expect(v.doc.districts[0].nameState).toBe('observed')
  })

  it('keeps claims and an inferred name state, and accepts person evidence', () => {
    const doc = fresh()
    doc.buildings[0].claims = [{ text: 'ok', state: 'verified', evidence: [{ kind: 'person', ref: 'confirmed in Lumopolis' }] }]
    doc.buildings[0].nameState = 'inferred'
    doc.districts[0].nameState = 'inferred'
    const v = validateWorld(doc)
    expect(v.ok).toBe(true)
    if (v.ok) expect(v.doc.buildings[0].claims[0].evidence[0].kind).toBe('person')
  })

  it('rejects an unknown name state and a claim without evidence', () => {
    const a = fresh(); a.buildings[0].nameState = 'guessed'
    expect(errorsOf(a).join(' ')).toContain('nameState "guessed" is invalid')
    const b = fresh(); b.edges[0].claims = [{ text: 't', state: 'observed', evidence: [] }]
    expect(errorsOf(b).length).toBeGreaterThan(0)
  })
})

describe('validateWorld dropBadItems (a stored world loads without its bad items, C14)', () => {
  const lenient = (doc: unknown): ReturnType<typeof validateWorld> => validateWorld(doc, { dropBadItems: true })

  it('a clean world validates the same either way and lists nothing dropped', () => {
    const strict = validateWorld(fresh())
    const loose = lenient(fresh())
    expect(loose).toEqual(strict)
    expect(loose.ok && 'dropped' in loose).toBe(false)
  })

  it('drops a bad claim (its own fields or its evidence) and keeps the rest of the doc exactly', () => {
    const d = fresh()
    d.buildings[0].how.push({ text: 1, state: 'observed', evidence: [{ kind: 'file', ref: 'a.ts' }] })
    d.buildings[0].why.unshift({ text: 't', state: 'observed', evidence: [{ kind: 'file', ref: '/abs/path.ts' }] })
    d.edges[0].claims.push('not a claim')
    const copy = JSON.parse(JSON.stringify(d))
    const r = lenient(d)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.dropped).toEqual([{ kind: 'claim', index: 1 }, { kind: 'claim', index: 0 }, { kind: 'claim', index: 0 }])
    expect(r.doc).toEqual((validateWorld(fresh()) as { doc: unknown }).doc)
    // strict mode still fails the same doc as before
    expect(errorsOf(copy)).toEqual([
      'building b1: claim text must be a string', 'building b1: evidence ref "/abs/path.ts" must be repository-relative', 'edge e1: claim is not an object'
    ])
  })

  it('drops a bad tour step, a tour it empties, and a bad tour, keeping the tours that are fine', () => {
    const d = fresh()
    d.tours = [
      { id: 't1', title: 'First look', steps: [{ ids: ['b1'], caption: 'c' }, { ids: ['gone'], caption: 'c' }] },
      { id: 't2', title: 't', steps: [{ ids: ['gone'], caption: 'c' }] },
      { id: 't3', title: 1, steps: [] },
      7,
      { id: 't4', title: 'none stored', steps: [] }
    ]
    const r = lenient(d)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.doc.tours).toEqual([
      { id: 't1', title: 'First look', steps: [{ ids: ['b1'], caption: 'c' }] },
      { id: 't4', title: 'none stored', steps: [] }
    ])
    expect(r.dropped).toEqual([
      { kind: 'tour step', index: 1 }, { kind: 'tour step', index: 0 }, { kind: 'tour', index: 1 }, { kind: 'tour', index: 2 }, { kind: 'tour', index: 3 }
    ])
  })

  it('a dropped tour gives its id back, but not an id a kept tour holds', () => {
    const d = fresh()
    d.tours = [
      { id: 'a', title: 1, steps: [] },
      { id: 'a', title: 'second a', steps: [] },
      { id: 'b', title: 'kept b', steps: [] },
      { id: 'b', title: 'dup b', steps: [] }
    ]
    const r = lenient(d)
    expect(r.ok && r.doc.tours.map((t) => t.title)).toEqual(['second a', 'kept b'])
    expect(r.ok && r.dropped).toEqual([{ kind: 'tour', index: 0 }, { kind: 'tour', index: 3 }])
  })

  it('anything outside claims, tours and tour steps still fails the whole doc', () => {
    const d = fresh()
    d.buildings[0].status = 'nope'
    d.tours = [7]
    const r = lenient(d)
    expect(r.ok).toBe(false)
    const bad = fresh()
    bad.tours = 'x'
    expect(lenient(bad)).toEqual({ ok: false, errors: ['tours must be an array'] })
  })
})

describe('savedByNewer, isNewerWorld and migrateWorld (C12, C13)', () => {
  it('savedByNewer is kept only as true', () => {
    const kept = validateWorld({ ...fresh(), savedByNewer: true })
    expect(kept.ok && kept.doc.savedByNewer).toBe(true)
    for (const junk of [false, 'true', 1, null]) {
      const r = validateWorld({ ...fresh(), savedByNewer: junk, filesCapped: 10 })
      expect(r.ok && ['savedByNewer' in r.doc, r.doc.filesCapped]).toEqual([false, 10])
    }
  })

  it('isNewerWorld is true only for an object with a whole version above this one', () => {
    expect(isNewerWorld({ version: WORLD_VERSION + 1 })).toBe(true)
    for (const doc of [{ version: WORLD_VERSION }, { version: 0 }, { version: 2.5 }, { version: '2' }, {}, null, [2], 'x']) {
      expect(isNewerWorld(doc)).toBe(false)
    }
  })

  it('migrateWorld leaves the current version, a newer one, a non-whole version and a non-object as they are', () => {
    const cur = fresh()
    expect(migrateWorld(cur)).toBe(cur)
    for (const doc of [{ version: 2 }, { version: 0.5 }, { version: 'x' }, {}, null, 'x', [1]]) expect(migrateWorld(doc)).toBe(doc)
  })

  it('migrateWorld walks an older doc up one version at a time and keeps its positions', () => {
    const migrations = {
      [-1]: (doc: Record<string, unknown>) => ({ ...doc, steps: ['-1'] }),
      0: (doc: Record<string, unknown>) => {
        const { spots, ...rest } = doc
        return { ...rest, layout: { seed: 7, positions: spots }, steps: [...(doc.steps as string[]), '0'] }
      }
    }
    const old = { version: -1, spots: { b1: [0, 0, 0], b2: [6, 0, 0] } }
    expect(migrateWorld(old, migrations)).toEqual({ version: 1, steps: ['-1', '0'], layout: { seed: 7, positions: old.spots } })
    // a gap in the path leaves the doc as it was, so validation rejects it
    const gap = { version: -2 }
    expect(migrateWorld(gap, migrations)).toBe(gap)
    expect(migrateWorld({ version: 0 })).toEqual({ version: 0 })
    expect(WORLD_MIGRATIONS).toEqual({})
  })
})

describe('cargo and process colours (E5: only a hex colour reaches a style attribute)', () => {
  it('makes a colour outside the hex allowlist grey instead of failing the world, and leaves the input as it was', () => {
    const d = fresh()
    d.cargo.memory.color = 'red;display:none'
    d.cargo.extra = { shape: 'cube', color: '#ABC', label: 'Extra' }
    d.processes.main.color = 'url(x)'
    const before = JSON.parse(JSON.stringify(d))
    const r = validateWorld(d)
    if (!r.ok) throw new Error(r.errors.join('; '))
    expect(r.doc.cargo).toEqual({ memory: { shape: 'sphere', color: '#94a3b8', label: 'Memory' }, extra: { shape: 'cube', color: '#ABC', label: 'Extra' } })
    expect(r.doc.cargo.extra).toBe(d.cargo.extra)
    expect(r.doc.processes).toEqual({ main: { label: 'Main process', color: '#94a3b8' }, memory: { label: 'Memory host', color: '#44cc99' } })
    expect({ ...r.doc, cargo: before.cargo, processes: before.processes }).toEqual(before)
    expect(d).toEqual(before)
  })

  it('a world whose colours are all hex comes back as the same object, in either mode', () => {
    for (const color of ['#abc', '#a1b2c3', '#A1B2C3D4']) {
      const d = fresh()
      d.cargo.memory.color = color
      const r = validateWorld(d)
      expect(r.ok && r.doc).toBe(d)
      const loose = validateWorld(d, { dropBadItems: true })
      expect(loose.ok && loose.doc).toBe(d)
    }
  })

  it('only the map with a bad colour is copied, and the lenient load does the same', () => {
    const d = fresh()
    d.processes.memory.color = ''
    const r = validateWorld(d, { dropBadItems: true })
    if (!r.ok) throw new Error(r.errors.join('; '))
    expect(r.doc.cargo).toBe(d.cargo)
    expect(r.doc.processes.memory.color).toBe('#94a3b8')
    expect(r.doc.processes.main).toBe(d.processes.main)
    for (const bad of ['#12', '#123456789', 'rgb(0,0,0)', ' #abc', '#abc ', '#ggg', 'red']) {
      const x = fresh()
      x.cargo.memory.color = bad
      const out = validateWorld(x)
      expect(out.ok && out.doc.cargo.memory.color).toBe('#94a3b8')
    }
  })

  it('a colour that is not a string still fails the world, as before', () => {
    const d = fresh()
    d.cargo.memory.color = 7
    expect(errorsOf(d)).toContain('cargo "memory": color must be a string')
  })
})
