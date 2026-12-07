// Launch speed (1.64.5): the persisted code graphs (David's: 20 files, 26 MB, 162,745 symbols, ~960 ms to load) were
// read and indexed in whenReady between creating the window and letting its page load, so the window sat blank
// for that long. At launch, initCodeGraph now only lists them; they load one file per turn after the first frame
// (loadCodeGraphInBackground), and any use of the graph before that finishes the load first, synchronously, so
// no query, build or save ever sees a half-loaded or doubled graph.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import {
  initCodeGraph,
  buildCodeGraph,
  codeSymbols,
  codeGraphStats,
  fileSymbols,
  loadCodeGraphInBackground,
  codeGraphFilesPending,
  ALL_REPOS,
  _resetCodeGraphForTests,
} from '../../src/main/codeGraph'
import { projectKeyOf } from '../../src/main/projectKey'

let dir: string
const LAUNCH = { defer: true } // how index.ts calls it at launch
const keyA = projectKeyOf('/repos/alpha')!
const keyB = projectKeyOf('/repos/beta')!
const aSrc = 'export function alpha() { return shared() }\nexport function shared() { return 1 }'
const bSrc = 'export function beta() { return shared() }\nexport function shared() { return 2 }'

async function buildRepo(key: string, file: string, src: string): Promise<void> {
  await buildCodeGraph({ listFiles: async () => [file], readFile: async () => src }, key)
}

/** Two repos' graphs persisted on disk, as a previous run leaves them, and this process's memory empty. */
async function persistTwoRepos(): Promise<void> {
  initCodeGraph(dir, LAUNCH)
  await buildRepo(keyA, '/repos/alpha/a.ts', aSrc)
  await buildRepo(keyB, '/repos/beta/b.ts', bSrc)
  _resetCodeGraphForTests()
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-lazy-'))
  _resetCodeGraphForTests()
})
afterEach(() => {
  _resetCodeGraphForTests()
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
})

describe('code graph load after the first paint', () => {
  it('initCodeGraph only lists the persisted graphs; the first query loads them all before answering', async () => {
    await persistTwoRepos()
    initCodeGraph(dir, LAUNCH)
    expect(codeGraphFilesPending()).toBe(2)
    expect(codeGraphStats(keyA).symbols).toBe(2)
    expect(codeGraphFilesPending()).toBe(0)
    expect(codeGraphStats(keyB).symbols).toBe(2)
  })

  it('every way in loads first: the union stats, a file outline and a symbol search', async () => {
    await persistTwoRepos()
    initCodeGraph(dir, LAUNCH)
    expect(codeGraphStats(ALL_REPOS).symbols).toBe(4)
    initCodeGraph(dir, LAUNCH)
    expect(fileSymbols('/repos/beta/b.ts').map((s) => s.name).sort()).toEqual(['beta', 'shared'])
    initCodeGraph(dir, LAUNCH)
    expect(codeSymbols('', 10, ALL_REPOS).map((s) => s.name).sort()).toEqual(['alpha', 'beta', 'shared', 'shared'])
  })

  it('the background load reads one file per turn, never inside the call that starts it', async () => {
    await persistTwoRepos()
    initCodeGraph(dir, LAUNCH)
    const loading = loadCodeGraphInBackground()
    expect(codeGraphFilesPending()).toBe(2) // nothing read yet: the caller (the paint handler) returns at once
    await loading
    expect(codeGraphFilesPending()).toBe(0)
    expect(codeGraphStats(ALL_REPOS)).toEqual({ files: 2, symbols: 4, edges: 2 })
  })

  it('a build while the background load runs keeps the new graph and loads nothing twice', async () => {
    await persistTwoRepos()
    initCodeGraph(dir, LAUNCH)
    const loading = loadCodeGraphInBackground()
    await buildRepo(keyA, '/repos/alpha/a.ts', 'export function gamma() { return 3 }')
    await loading
    expect(codeSymbols('', 10, keyA).map((s) => s.name)).toEqual(['gamma'])
    expect(codeGraphStats(keyB).symbols).toBe(2)
  })

  it('a reload (Memory import) during a background load stops the old load; the new one is not doubled', async () => {
    await persistTwoRepos()
    initCodeGraph(dir, LAUNCH)
    const first = loadCodeGraphInBackground()
    initCodeGraph(dir, LAUNCH)
    const second = loadCodeGraphInBackground()
    await Promise.all([first, second])
    expect(codeGraphStats(ALL_REPOS).symbols).toBe(4)
  })

  it('a corrupt or missing graph file is skipped, as before', async () => {
    await persistTwoRepos()
    fs.writeFileSync(path.join(dir, 'code-graph-aaaaaaaaaaaaaaaa.json'), '{ not json')
    initCodeGraph(dir, LAUNCH)
    fs.rmSync(path.join(dir, `code-graph-${keyB}.json`))
    await loadCodeGraphInBackground()
    expect(codeGraphStats(ALL_REPOS).symbols).toBe(2)
    expect(codeGraphFilesPending()).toBe(0)
  })

  it('a reload without defer (a Memory import) reads every graph at once, as before', async () => {
    await persistTwoRepos()
    initCodeGraph(dir)
    expect(codeGraphFilesPending()).toBe(0)
    expect(codeGraphStats(ALL_REPOS).symbols).toBe(4)
  })

  it('with no directory there is nothing to load', async () => {
    initCodeGraph(path.join(dir, 'missing'), LAUNCH)
    expect(codeGraphFilesPending()).toBe(0)
    await loadCodeGraphInBackground()
    expect(codeGraphStats().symbols).toBe(0)
  })
})
