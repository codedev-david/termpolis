// @vitest-environment jsdom
import React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, it, expect, vi } from 'vitest'
import { CodeGraphPanel } from '../../src/renderer/src/components/Memory/CodeGraphPanel'

type Api = Record<string, ReturnType<typeof vi.fn>>

function setApi(overrides: Partial<Api> = {}): Api {
  const sym = (name: string) => ({ id: `a#${name}@1`, name, kind: 'function', file: '/repo/a.ts', startLine: 1, endLine: 5, lang: 'ts' })
  const api: Api = {
    codeGraphStats: vi.fn().mockResolvedValue({ success: true, data: { files: 10, symbols: 42, edges: 99 } }),
    codeGraphSearch: vi.fn().mockResolvedValue({ success: true, data: [sym('foo')] }),
    codeGraphExplore: vi.fn().mockResolvedValue({
      success: true,
      data: { symbol: sym('foo'), source: 'function foo() { return bar() }', callers: [{ name: 'caller1' }], callees: [{ name: 'bar' }] },
    }),
    codeGraphImpact: vi.fn().mockResolvedValue({ success: true, data: [{ name: 'x' }, { name: 'y' }] }),
    codeGraphBuild: vi.fn().mockResolvedValue({ success: true, data: { files: 12, symbols: 50, edges: 120 } }),
    gitFindRoot: vi.fn().mockResolvedValue({ success: true, data: '/repo' }),
    ...overrides,
  }
  ;(window as unknown as { termpolis: Api }).termpolis = api
  return api
}

describe('CodeGraphPanel', () => {
  it('shows graph stats on mount', async () => {
    setApi()
    render(<CodeGraphPanel cwd="/repo/sub" />)
    await waitFor(() => expect(screen.getByTestId('code-graph-stats').textContent).toContain('42 symbols'))
  })

  it('searches, then explores a symbol — source, callers, callees, blast radius', async () => {
    const api = setApi()
    render(<CodeGraphPanel cwd="/repo/sub" />)
    fireEvent.change(screen.getByTestId('code-graph-search'), { target: { value: 'foo' } })
    fireEvent.click(screen.getByTestId('code-graph-search-btn'))
    await waitFor(() => screen.getByTestId('cg-sym-foo'))
    fireEvent.click(screen.getByTestId('cg-sym-foo'))
    await waitFor(() => screen.getByTestId('code-graph-detail'))
    expect(screen.getByTestId('code-graph-impact').textContent).toContain('2')
    expect(screen.getByTestId('code-graph-source').textContent).toContain('return bar()')
    expect(screen.getByTestId('code-graph-detail').textContent).toContain('bar') // callee
    expect(screen.getByTestId('code-graph-detail').textContent).toContain('caller1') // caller
    expect(api.codeGraphExplore).toHaveBeenCalledWith('foo')
    expect(api.codeGraphImpact).toHaveBeenCalledWith('foo')
  })

  // WP6 W5-2: a project still being indexed has no source to show yet, and the panel says so instead of showing none.
  it('says the project is still being indexed when Explore has no source for that reason', async () => {
    const sym = { id: 'a#foo@1', name: 'foo', kind: 'function', file: '/repo/a.ts', startLine: 1, endLine: 5, lang: 'ts' }
    setApi({ codeGraphExplore: vi.fn().mockResolvedValue({ success: true, data: { symbol: sym, source: '', callers: [], callees: [], indexing: true } }) })
    render(<CodeGraphPanel cwd="/repo/sub" />)
    fireEvent.change(screen.getByTestId('code-graph-search'), { target: { value: 'foo' } })
    fireEvent.click(screen.getByTestId('code-graph-search-btn'))
    await waitFor(() => screen.getByTestId('cg-sym-foo'))
    fireEvent.click(screen.getByTestId('cg-sym-foo'))
    await waitFor(() => screen.getByTestId('code-graph-detail'))
    expect(screen.getByTestId('code-graph-indexing').textContent).toContain('still being indexed')
    expect(screen.queryByTestId('code-graph-source')).toBeNull()
  })

  // WP6 W5-5: a project with no graph yet is answered with why, never with nothing as if the symbol were not there.
  it.each([
    ['indexing', 'Still being indexed.'],
    ['not-indexed', 'Not indexed yet. Open it in a terminal, then click Rebuild.'],
  ])('says why Explore has no answer when the project is %s', async (waiting, says) => {
    setApi({ codeGraphExplore: vi.fn().mockResolvedValue({ success: true, data: { waiting } }) })
    render(<CodeGraphPanel cwd="/repo/sub" />)
    fireEvent.change(screen.getByTestId('code-graph-search'), { target: { value: 'foo' } })
    fireEvent.click(screen.getByTestId('code-graph-search-btn'))
    await waitFor(() => screen.getByTestId('cg-sym-foo'))
    fireEvent.click(screen.getByTestId('cg-sym-foo'))
    await waitFor(() => expect(screen.getByTestId('code-graph-status').textContent).toBe(says))
    expect(screen.queryByTestId('code-graph-detail')).toBeNull()
  })

  // WP6 W5-3: a Rebuild refused because a folder differing only in letter case owns the project says so, never a count.
  it('a refused rebuild names the folder that owns the project, and shows no count', async () => {
    const api = setApi({
      codeGraphBuild: vi.fn().mockResolvedValue({ success: true, data: { files: 0, symbols: 0, edges: 0, caseVariantOf: 'repo' } }),
    })
    render(<CodeGraphPanel cwd="/Repo/sub" />)
    await waitFor(() => expect(screen.getByTestId('code-graph-stats').textContent).toContain('42 symbols'))
    fireEvent.click(screen.getByTestId('code-graph-rebuild'))
    await waitFor(() => expect(screen.getByTestId('code-graph-status').textContent)
      .toBe("Not rebuilt: this folder's name differs only in letter case from repo, which is already indexed."))
    expect(api.codeGraphBuild).toHaveBeenCalledWith('/repo')
    expect(screen.getByTestId('code-graph-stats').textContent).toContain('42 symbols')
    expect(screen.queryByTestId('code-graph-empty')).toBeNull()
  })

  it('an Explore that fails shows no symbol and no reason', async () => {
    const api = setApi({ codeGraphExplore: vi.fn().mockResolvedValue({ success: false, error: 'boom' }) })
    render(<CodeGraphPanel cwd="/repo/sub" />)
    fireEvent.change(screen.getByTestId('code-graph-search'), { target: { value: 'foo' } })
    fireEvent.click(screen.getByTestId('code-graph-search-btn'))
    await waitFor(() => screen.getByTestId('cg-sym-foo'))
    fireEvent.click(screen.getByTestId('cg-sym-foo'))
    await waitFor(() => expect(api.codeGraphImpact).toHaveBeenCalledWith('foo'))
    await new Promise((r) => setTimeout(r, 20))
    expect({ detail: screen.queryByTestId('code-graph-detail'), status: screen.queryByTestId('code-graph-status') }).toEqual({ detail: null, status: null })
  })

  it('a rebuild that fails says so, and keeps the count shown before', async () => {
    setApi({ codeGraphBuild: vi.fn().mockResolvedValue({ success: false, error: 'boom' }) })
    render(<CodeGraphPanel cwd="/repo/sub" />)
    await waitFor(() => expect(screen.getByTestId('code-graph-stats').textContent).toContain('42 symbols'))
    fireEvent.click(screen.getByTestId('code-graph-rebuild'))
    await waitFor(() => expect(screen.getByTestId('code-graph-status').textContent).toBe('Build failed.'))
    expect(screen.getByTestId('code-graph-stats').textContent).toContain('42 symbols')
  })

  it('rebuild resolves the git root from the cwd and re-indexes', async () => {
    const api = setApi()
    render(<CodeGraphPanel cwd="/repo/sub" />)
    fireEvent.click(screen.getByTestId('code-graph-rebuild'))
    await waitFor(() => expect(screen.getByTestId('code-graph-status').textContent).toContain('Indexed 50 symbols'))
    expect(api.gitFindRoot).toHaveBeenCalledWith('/repo/sub')
    expect(api.codeGraphBuild).toHaveBeenCalledWith('/repo')
  })

  it('rebuild says when the graph could not be saved (1.63.5)', async () => {
    setApi({ codeGraphBuild: vi.fn().mockResolvedValue({ success: true, data: { files: 12, symbols: 50, edges: 120, saveError: 'EACCES' } }) })
    render(<CodeGraphPanel cwd="/repo/sub" />)
    fireEvent.click(screen.getByTestId('code-graph-rebuild'))
    await waitFor(() => expect(screen.getByTestId('code-graph-status').textContent).toContain('Indexed 50 symbols'))
    expect(screen.getByTestId('code-graph-status').textContent).toBe(
      "Indexed 50 symbols across 12 files (120 edges). Couldn't save the code graph (EACCES). Searches use the current graph for now; it will be saved again on the next update.",
    )
  })

  it('pin: rebuild of a saved graph says only what it indexed', async () => {
    setApi()
    render(<CodeGraphPanel cwd="/repo/sub" />)
    fireEvent.click(screen.getByTestId('code-graph-rebuild'))
    await waitFor(() => expect(screen.getByTestId('code-graph-status').textContent).toContain('Indexed 50 symbols'))
    expect(screen.getByTestId('code-graph-status').textContent).toBe('Indexed 50 symbols across 12 files (120 edges).')
  })

  it('shows an empty state when the graph has no symbols yet', async () => {
    setApi({ codeGraphStats: vi.fn().mockResolvedValue({ success: true, data: { files: 0, symbols: 0, edges: 0 } }) })
    render(<CodeGraphPanel cwd="/repo" />)
    await waitFor(() => screen.getByTestId('code-graph-empty'))
  })

  it('rebuild outside a git repo prompts to open one, and does not build', async () => {
    const api = setApi({ gitFindRoot: vi.fn().mockResolvedValue({ success: false }) })
    render(<CodeGraphPanel cwd="/tmp/plain" />)
    fireEvent.click(screen.getByTestId('code-graph-rebuild'))
    await waitFor(() => expect(screen.getByTestId('code-graph-status').textContent).toContain('git repo'))
    expect(api.codeGraphBuild).not.toHaveBeenCalled()
  })

  it('Enter triggers search; an empty query clears results without a call', async () => {
    const api = setApi()
    render(<CodeGraphPanel cwd="/repo" />)
    const input = screen.getByTestId('code-graph-search')
    fireEvent.change(input, { target: { value: 'foo' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(api.codeGraphSearch).toHaveBeenCalledWith('foo', 30))
    api.codeGraphSearch.mockClear()
    fireEvent.change(input, { target: { value: '   ' } })
    fireEvent.click(screen.getByTestId('code-graph-search-btn'))
    expect(api.codeGraphSearch).not.toHaveBeenCalled()
  })

  it('handles a stats failure and a null explore gracefully', async () => {
    const api = setApi({
      codeGraphStats: vi.fn().mockRejectedValue(new Error('nope')),
      codeGraphExplore: vi.fn().mockResolvedValue({ success: true, data: null }),
    })
    render(<CodeGraphPanel cwd="/repo" />)
    expect(screen.getByTestId('code-graph-stats').textContent).toContain('…') // stats stayed unknown, no crash
    fireEvent.change(screen.getByTestId('code-graph-search'), { target: { value: 'foo' } })
    fireEvent.click(screen.getByTestId('code-graph-search-btn'))
    await waitFor(() => screen.getByTestId('cg-sym-foo'))
    fireEvent.click(screen.getByTestId('cg-sym-foo'))
    await waitFor(() => expect(api.codeGraphExplore).toHaveBeenCalled())
    expect(screen.queryByTestId('code-graph-detail')).toBeNull() // null explore → no detail
  })
})
