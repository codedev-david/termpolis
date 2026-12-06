import React from 'react'
import { render, screen, within } from '@testing-library/react'
import { describe, it, expect } from 'vitest'
import {
  AGENT_INTEGRATION_WRITES,
  PRIMER_HOOK_DESCRIPTION,
  PROMPT_HOOK_DESCRIPTION,
  type AgentId,
  type AgentIntegrationStatus,
} from '../../src/shared/agentIntegration'
import { LEAN_CODEX_DESCRIPTION, LEAN_FILES_DESCRIPTION, LEAN_RULE_DESCRIPTION } from '../../src/shared/leanText'
import {
  AGENT_LABELS,
  AGENT_ORDER,
  AgentWritesList,
  homeFromStatus,
  tildify,
} from '../../src/renderer/src/components/AgentIntegration/AgentWritesList'

function status(over: Partial<AgentIntegrationStatus> = {}, home = 'C:\\Users\\me'): AgentIntegrationStatus {
  return {
    consent: null,
    legacyDetected: false,
    connected: false,
    primerHook: true,
    agents: {
      claude: { installed: true, configPath: `${home}\\.claude\\settings.json`, registered: false },
      codex: { installed: false, configPath: `${home}\\.codex\\config.toml`, registered: false },
      gemini: { installed: true, configPath: `${home}\\.gemini\\settings.json`, registered: false },
    },
    autoAllowedTools: [],
    trustedFolders: [],
    codexHomeTrusted: false,
    ...over,
  }
}

function group(id: AgentId) {
  return screen.getByTestId(`agent-writes-${id}`)
}

describe('AgentWritesList', () => {
  // The list is what onboarding, the one-time review and Settings show of what connecting does. Since 1.55.0 it also lets Termpolis
  // READ Claude Code's saved notes, for an install that was connected before and is never asked again as well as a new one, so the
  // place the user is told what connecting does has to say so.
  it('says that connected agents also let Termpolis read the notes Claude Code saves, where, and where to turn it off', () => {
    render(<AgentWritesList />)
    const note = screen.getByTestId('agent-reads-note')
    expect(note).toBeVisible() // a disclosure that is in the page but hidden from the person reading it is not one
    expect(note.textContent).toContain('also lets Termpolis read Claude Code’s saved notes')
    expect(note.textContent).toContain('for each project')
    expect(note.textContent).toContain('~/.claude/projects/')
    // What the copies become, and who can then read them: the exposure the user is agreeing to, not a detail of how it works.
    expect(note.textContent).toContain('keep a copy in its memory')
    expect(note.textContent).toContain('Codex and Gemini can find them too')
    expect(note.textContent).toContain('Nothing is written back into Claude’s folders')
    expect(note.textContent).toContain('Settings')
    expect(note.textContent).toContain('Memory & Learning')
  })

  it('says it once, after the agents, with or without a status', () => {
    const { container, rerender } = render(<AgentWritesList />)
    expect(screen.getAllByTestId('agent-reads-note')).toHaveLength(1)
    rerender(<AgentWritesList status={status()} />)
    expect(screen.getAllByTestId('agent-reads-note')).toHaveLength(1)
    const list = screen.getByTestId('agent-writes-list')
    expect(list.lastElementChild).toBe(screen.getByTestId('agent-reads-note'))
    expect(container).toBeTruthy()
  })

  it('lists every write main makes, word for word, grouped per agent in a fixed order', () => {
    render(<AgentWritesList />)
    const groups = within(screen.getByTestId('agent-writes-list')).getAllByTestId(/^agent-writes-(claude|codex|gemini)$/)
    expect(groups.map(g => g.dataset.testid)).toEqual(AGENT_ORDER.map(id => `agent-writes-${id}`))
    for (const id of AGENT_ORDER) {
      const g = group(id)
      expect(g).toHaveTextContent(AGENT_LABELS[id])
      const items = within(g).getAllByRole('listitem').map(li => li.textContent)
      const expected = [...AGENT_INTEGRATION_WRITES[id]]
      if (id === 'claude') expected.push(`Optional: ${PRIMER_HOOK_DESCRIPTION}`, `Optional: ${PROMPT_HOOK_DESCRIPTION}`)
      // Lean mode is on by default (1.64.1), so before the user agrees the list says what it adds.
      if (id === 'claude') expected.push(LEAN_RULE_DESCRIPTION, LEAN_FILES_DESCRIPTION)
      if (id === 'codex') expected.push(LEAN_CODEX_DESCRIPTION)
      expect(items).toEqual(expected)
    }
    expect(AGENT_LABELS).toEqual({ claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini / Antigravity CLI' })
  })

  it('names the SessionStart hook once, under Claude Code', () => {
    render(<AgentWritesList />)
    const hook = screen.getByTestId('agent-writes-hook')
    expect(hook.textContent).toBe(`Optional: ${PRIMER_HOOK_DESCRIPTION}`)
    expect(group('claude')).toContainElement(hook)
  })

  it('says nothing about installs or paths without a status', () => {
    const { rerender } = render(<AgentWritesList />)
    expect(screen.queryByTestId('agent-writes-claude-installed')).toBeNull()
    expect(screen.queryByTestId('agent-writes-claude-path')).toBeNull()
    rerender(<AgentWritesList status={null} />)
    expect(screen.queryByTestId('agent-writes-codex-installed')).toBeNull()
    expect(screen.queryByTestId('agent-writes-gemini-path')).toBeNull()
  })

  it('shows which agents are installed and where each config lives, with home as ~', () => {
    render(<AgentWritesList status={status()} />)
    const claude = screen.getByTestId('agent-writes-claude-installed')
    expect(claude).toHaveTextContent('Installed')
    expect(claude.className).toContain('text-[#7ee2a3]')
    const codex = screen.getByTestId('agent-writes-codex-installed')
    expect(codex).toHaveTextContent('Not installed: nothing is written for it')
    expect(codex.className).toContain('text-[#9ca3af]')
    expect(screen.getByTestId('agent-writes-claude-path').textContent).toBe('~\\.claude\\settings.json')
    expect(screen.getByTestId('agent-writes-codex-path').textContent).toBe('~\\.codex\\config.toml')
    expect(screen.getByTestId('agent-writes-gemini-path').textContent).toBe('~\\.gemini\\settings.json')
  })

  it('leaves out a path main could not work out, and shows full paths when home is unknown', () => {
    const s = status()
    s.agents.codex.configPath = ''
    s.agents.gemini.configPath = ''
    s.agents.claude.configPath = '/home/me/.claude/settings.json'
    render(<AgentWritesList status={s} />)
    expect(screen.queryByTestId('agent-writes-codex-path')).toBeNull()
    expect(screen.queryByTestId('agent-writes-gemini-path')).toBeNull()
    expect(screen.getByTestId('agent-writes-claude-path').textContent).toBe('/home/me/.claude/settings.json')
  })
})

describe('homeFromStatus', () => {
  it('reads home off the Gemini config path, on either kind of separator', () => {
    expect(homeFromStatus(status())).toBe('C:\\Users\\me')
    const posix = status()
    posix.agents.gemini.configPath = '/home/me/.gemini/settings.json'
    expect(homeFromStatus(posix)).toBe('/home/me')
  })

  it('is null when the path is empty, has no home before it, or is not where main keeps it', () => {
    const s = status()
    s.agents.gemini.configPath = ''
    expect(homeFromStatus(s)).toBeNull()
    s.agents.gemini.configPath = '/.gemini/settings.json'
    expect(homeFromStatus(s)).toBeNull()
    s.agents.gemini.configPath = '/home/me/gemini/settings.json'
    expect(homeFromStatus(s)).toBeNull()
  })
})

describe('tildify', () => {
  it('shortens home, and paths inside it, to ~', () => {
    expect(tildify('/home/me', '/home/me')).toBe('~')
    expect(tildify('/home/me/.codex/config.toml', '/home/me')).toBe('~/.codex/config.toml')
    expect(tildify('C:\\Users\\me\\.codex\\config.toml', 'C:\\Users\\me')).toBe('~\\.codex\\config.toml')
  })

  it('leaves everything else alone', () => {
    expect(tildify('/home/me/x', null)).toBe('/home/me/x')
    expect(tildify('/home/me/x', '')).toBe('/home/me/x')
    expect(tildify('/opt/me/x', '/home/me')).toBe('/opt/me/x')
    // A sibling folder that merely starts with the same letters is not inside home.
    expect(tildify('/home/meadow/x', '/home/me')).toBe('/home/meadow/x')
  })
})
