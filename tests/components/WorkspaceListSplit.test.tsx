// 1.65.0 review: opening a saved workspace in split view rebuilds the layout from its terminals. It
// used to keep the old layout, which named the terminals just closed, so split view stayed blank.
import React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../../src/renderer/src/lib/homedir', () => ({ getHomedir: vi.fn().mockResolvedValue('/home/user') }))
vi.mock('../../src/renderer/src/lib/agentLaunch', async importOriginal => ({
  ...(await importOriginal<typeof import('../../src/renderer/src/lib/agentLaunch')>()),
  launchAgents: vi.fn(),
}))

import { WorkspaceList } from '../../src/renderer/src/components/Sidebar/WorkspaceList'
import { useTerminalStore, buildPaneTree } from '../../src/renderer/src/store/terminalStore'
import type { PaneNode } from '../../src/renderer/src/types'

const initial = useTerminalStore.getState()
const leaves = (n: PaneNode | null): string[] =>
  !n ? [] : n.type === 'terminal' ? [n.terminalId] : [...leaves(n.children[0]), ...leaves(n.children[1])]
const ws = {
  id: 'w1', name: 'Two Repos',
  terminals: [
    { name: 'C', color: '#f00', shellType: 'bash', cwd: '/c', fontSize: 14, theme: 'dark', fontFamily: 'monospace' },
    { name: 'D', color: '#0f0', shellType: 'bash', cwd: '/d', fontSize: 14, theme: 'dark', fontFamily: 'monospace' },
  ],
}
const old = { id: 'old', name: 'Old', color: '#fff', shellType: 'bash' as const, cwd: '/', fontSize: 14, theme: 'dark', fontFamily: 'monospace' }

beforeEach(() => {
  useTerminalStore.setState(initial, true)
  ;(window as any).termpolis = {
    createTerminal: vi.fn().mockResolvedValue({ success: true }),
    killTerminal: vi.fn().mockResolvedValue({ success: true }),
  }
})

async function open(viewMode: 'split' | 'tabs') {
  useTerminalStore.setState({ workspaces: [ws] as any, terminals: [old], viewMode, paneTree: viewMode === 'split' ? buildPaneTree(['old']) : null })
  render(<WorkspaceList />)
  fireEvent.click(screen.getByText('Two Repos'))
  await waitFor(() => expect(useTerminalStore.getState().terminals.map(t => t.name)).toEqual(['C', 'D']))
}

describe('opening a workspace (1.65.0)', () => {
  it('in split view, the layout is the workspace terminals in list order', async () => {
    await open('split')
    const { terminals, paneTree } = useTerminalStore.getState()
    expect(leaves(paneTree)).toEqual(terminals.map(t => t.id))
    // and a drag in the list then moves the panes too
    useTerminalStore.getState().moveTerminal(terminals[0].id, 1)
    expect(leaves(useTerminalStore.getState().paneTree)).toEqual([terminals[1].id, terminals[0].id])
  })

  it('in tab view, no layout is kept', async () => {
    await open('tabs')
    expect(useTerminalStore.getState().paneTree).toBeNull()
  })
})
