// AUTORELAY (1.63.6) T4 finding, red first: Claude Code 2.1.336 on Linux draws the gap between two words
// as a cursor move to a column (CSI n G), not as a space. The raw window Termpolis reads turned only a
// cursor-forward (CSI n C) into a space and deleted every other cursor move, so on Linux and macOS the
// words of every screen ran together: "Backgroundworkisrunning", "Savedasmem-…", "Doyoutrustthefiles…".
// The matchers that read that text never fired there. The fixture is the real byte stream of 2.1.336
// starting in a Linux PTY (T4 probe, 2026-12-04); the other screens are drawn the same way.
import { describe, it, expect, beforeEach } from 'vitest'
import { requestHandoff, quitClaude, type RelayIO } from '../../src/renderer/src/lib/relay'
import { terminalRelaunchIo } from '../../src/renderer/src/lib/modelRelaunch'
import { detectDismissChar, replyToScreen, isAwaitingAnswer } from '../../src/renderer/src/lib/promptAutoDismiss'
import REAL from '../fixtures/claude-2.1.336-cha.json'

const ID = 'mem-1790000000000-1-abcdef'
const CTRL_C = '\x03'
const ESC = '\x1b'
const KEY_DOWN = '\x1b[B'

/** Draws `rows` the way Claude Code 2.1.336 does on Linux: each word placed at its column with CSI n G. */
function cha(rows: string[]): string {
  return rows.map((row) => {
    let out = ''
    let col = 1
    for (const m of row.matchAll(/( +)|([^ ]+)/g)) {
      if (m[1]) { col += m[1].length; continue }
      out += `\x1b[${col}G${m[2]}`
      col += [...m[2]].length
    }
    return out
  }).join('\r\r\n') + '\r\r\n'
}

/** A pane whose raw window is `screen` (what main's terminal:read-buffer returns), read from offset 0. */
function pane(screen: () => string, shellAlone: () => boolean = () => false) {
  ;(window as unknown as { termpolis: unknown }).termpolis = {
    readTerminalBuffer: async (_id: string, mark?: number) => {
      const all = screen()
      const from = mark ?? all.length
      return { success: true, data: { nextOffset: all.length, output: mark === undefined ? '' : all.slice(from), missed: 0 } }
    },
    terminalShellAlone: async () => ({ success: true, data: shellAlone() }),
  }
}

describe('the real 2.1.336 byte stream reads as words', () => {
  it('the fixture is what the probe captured: words placed by column, no spaces between them', () => {
    expect(REAL.claudeCode).toBe('2.1.336')
    expect((REAL.bytes.match(/\x1b\[\d+G/g) || []).length).toBe(93)
    expect(REAL.bytes).toContain('Welcome\x1b[9Gto\x1b[12GClaude\x1b[19GCode')
    // Screen text only: nothing from an account or a session.
    expect(REAL.bytes).not.toMatch(/@[a-z0-9-]+\.[a-z]|[0-9a-f]{8}-[0-9a-f]{4}-|mem-\d/i)
  })

  it("through the relay's output reader", async () => {
    let shown = ''
    pane(() => shown)
    const io = terminalRelaunchIo('t1')
    const mark = await io.outputMark!()
    shown = REAL.bytes
    const text = (await io.outputSince!(mark)) || ''
    expect(text).toContain('Welcome to Claude Code v2.1.336')
    expect(text).toContain("Let's get started.")
    expect(text).toContain('Choose the text style that looks best with your terminal')
  })

  it('through the prompt auto-dismisser: its theme picker is the one Enter answers', () => {
    expect(detectDismissChar(REAL.bytes, { agentName: 'claude' })).toBe('\r')
  })
})

describe('the "Background work is running" dialog drawn by column', () => {
  const DIALOG = cha([
    ' Background work is running',
    ' ❯ 1. Exit and stop tasks',
    '   2. Stay',
  ])

  it('is seen, so the quit stops pressing and answers Stay: busy, not stuck', async () => {
    // Background work Termpolis could not see coming: it started after the transcript check.
    let shown = 'prompt\r\n'
    const writes: string[] = []
    let presses = 0
    pane(() => shown)
    let t = 0
    const io: RelayIO = {
      ...terminalRelaunchIo('t1'),
      write: (d) => {
        writes.push(d)
        if (d === CTRL_C) {
          presses += 1
          shown += presses === 1 ? cha([' Press Ctrl-C again to exit']) : DIALOG
        }
      },
      sleep: async (ms) => { t += ms },
      now: () => t,
      backgroundWork: async () => false,
    }
    expect(await quitClaude(io)).toBe('busy')
    // No press after the dialog opened (a press there would land on its rows), and Stay, never Enter.
    expect(writes.filter((w) => w === CTRL_C)).toHaveLength(2)
    expect(writes[writes.length - 1]).toBe(ESC)
    expect(writes).not.toContain('\r')
  })
})

describe('a handoff id in a reply drawn by column', () => {
  let t = 0
  const ask = (screen: string) => {
    let shown = ''
    pane(() => shown)
    return requestHandoff({
      ...terminalRelaunchIo('t1'),
      write: (d) => { if (d === '\r') shown = screen },
      sleep: async (ms) => { t += ms },
      now: () => t,
    })
  }
  beforeEach(() => { t = 0 })

  it('is captured when the reply puts words before it', async () => {
    expect(await ask(cha([`● Saved the handoff as ${ID}`]))).toEqual({ started: true, id: ID })
  })

  it('is captured when a word that starts with a hex letter follows it', async () => {
    expect(await ask(cha([`● ${ID} done`]))).toEqual({ started: true, id: ID })
  })
})

describe('prompts drawn by column, in the prompt auto-dismisser', () => {
  // 2.1.x opens its trust dialog on "No, exit" (cancelFirst) with the indexes hidden.
  const TRUST = cha([
    ' Quick safety check: Is this a project you created or one you trust?',
    ' Do you trust the files in this folder?',
    '',
    ' ❯ No, exit',
    '   Yes, I trust this folder',
    '',
    ' Enter to confirm · Esc to cancel',
  ])
  // An MCP approval: none of its rows reads Yes or No, so only its words say it is waiting for the user.
  const MCP_APPROVAL = cha([
    ' New MCP server found in .mcp.json: tools',
    '',
    ' ❯ 1. Use this and all future MCP servers in this project',
    '   2. Use this MCP server',
    '   3. Continue without using this MCP server',
    '',
    ' Enter to confirm · Esc to reject',
  ])

  it('a trust prompt is recognised and, with consent, answered by walking to Yes', async () => {
    expect(detectDismissChar(TRUST, { agentName: 'claude', allowFolderTrust: true })).toBe(`${KEY_DOWN}\r`)
    expect(await replyToScreen(TRUST, 'claude', async () => true, async () => TRUST)).toBe(`${KEY_DOWN}\r`)
    expect(isAwaitingAnswer(TRUST)).toBe(true)
  })

  it('a trust prompt without consent is still left alone', async () => {
    expect(detectDismissChar(TRUST, { agentName: 'claude' })).toBeNull()
    expect(detectDismissChar(TRUST, { agentName: 'claude', allowFolderTrust: false })).toBeNull()
    expect(await replyToScreen(TRUST, 'claude', async () => false, async () => TRUST)).toBeNull()
  })

  it('an approval prompt is recognised as waiting for the user, and nothing answers it', async () => {
    expect(isAwaitingAnswer(MCP_APPROVAL)).toBe(true)
    expect(detectDismissChar(MCP_APPROVAL, { agentName: 'claude', allowFolderTrust: true })).toBeNull()
    expect(await replyToScreen(MCP_APPROVAL, 'claude', async () => true, async () => MCP_APPROVAL)).toBeNull()
  })
})
