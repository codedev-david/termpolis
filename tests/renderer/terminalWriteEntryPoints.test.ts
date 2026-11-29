// FLAKES R3 (FR3-4): every place the page writes to a terminal, and whether that write is a person's input. A write
// through window.termpolis.typeToTerminal is tagged origin 'user' and main counts it as typing, so the world compile
// gives way to it; a write through writeToTerminal is untagged and never counts. The ruling: every user-initiated
// input path is tagged, every program path untagged. This test lists every reference to either call in the renderer
// with its tag and the reason, and fails when a reference is added, removed or moved between the two, so a new write
// path has to choose.
//
// The line it draws: tagged when the bytes are what the person typed, pasted, dropped, dictated or picked as their
// own text (a key, a macro or template they wrote, a completion or fix they took, a command typed into the palette);
// untagged when Termpolis composes or answers (agent launches, primers, handoff and diff prompts, the model switcher's
// command and its keyed relaunch, second opinions, swarm prompt dismissals, mouse reports, the conductor). The pane's
// own xterm data goes through the echo trace, which tags it by where it came from (src/renderer/src/lib/inputOrigin.ts).

import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

type Tag = 'user' | 'program' | 'origin'
interface Entry { file: string; call: 'writeToTerminal' | 'typeToTerminal'; count: number; tag: Tag; why: string }

const ENTRY_POINTS: Entry[] = [
  { file: 'App.tsx', call: 'typeToTerminal', count: 2, tag: 'user', why: "the global custom macro (the ruling's App.tsx:615), and a command the person typed into the palette (run_command)" },
  { file: 'App.tsx', call: 'writeToTerminal', count: 2, tag: 'program', why: "the swarm's prompt dismissals for its agents (two sites)" },
  { file: 'components/Accounts/LimitCard.tsx', call: 'writeToTerminal', count: 2, tag: 'program', why: "the account relaunch's writes, keyed to main's hold or not" },
  { file: 'components/ChangesPanel/FileDiffModal.tsx', call: 'writeToTerminal', count: 1, tag: 'program', why: 'a prompt Termpolis builds from a diff hunk for the agent' },
  { file: 'components/CommandPalette/CommandPalette.tsx', call: 'typeToTerminal', count: 1, tag: 'user', why: "the person's own template, picked in the palette" },
  { file: 'components/Memory/Memory.tsx', call: 'writeToTerminal', count: 1, tag: 'program', why: 'a memory primer Termpolis builds' },
  { file: 'components/PastAISessions/PastAISessions.tsx', call: 'writeToTerminal', count: 4, tag: 'program', why: 'agent launch and resume lines and the handoff prompt Termpolis composes' },
  { file: 'components/PromptTemplates/PromptTemplates.tsx', call: 'typeToTerminal', count: 1, tag: 'user', why: "the person's own template" },
  { file: 'components/TerminalPane/TerminalPane.tsx', call: 'typeToTerminal', count: 4, tag: 'user', why: "the pane's key handler (Shift+Enter and the like), the in-pane macro, a drop's paths, and a command fix the person accepted" },
  { file: 'components/TerminalPane/TerminalPane.tsx', call: 'writeToTerminal', count: 11, tag: 'program', why: "second opinion results (3), click and wheel mouse reports (2), the agent handoff, the model switcher's keyed relaunch (4) and its /model command" },
  { file: 'hooks/useAutoPrimer.ts', call: 'writeToTerminal', count: 3, tag: 'program', why: "the auto-primer (its guard, the primer and the Enter)" },
  { file: 'hooks/useCompletionDropdown.ts', call: 'typeToTerminal', count: 2, tag: 'user', why: 'a completion the person took, by click or by key' },
  { file: 'hooks/useVoiceInput.ts', call: 'typeToTerminal', count: 1, tag: 'user', why: 'voice dictation' },
  { file: 'lib/agentLaunch.ts', call: 'writeToTerminal', count: 1, tag: 'program', why: 'agent launch lines' },
  { file: 'lib/aiProfiles.ts', call: 'writeToTerminal', count: 2, tag: 'program', why: "an AI profile's launch (its guard and the write)" },
  { file: 'lib/conductorManager.ts', call: 'writeToTerminal', count: 4, tag: 'program', why: "the conductor's probes and run commands" },
  { file: 'lib/echoTrace.ts', call: 'typeToTerminal', count: 1, tag: 'origin', why: "the pane's xterm data the pane's origin calls a person's (keys, paste, IME)" },
  { file: 'lib/echoTrace.ts', call: 'writeToTerminal', count: 2, tag: 'origin', why: "the pane's other xterm data: focus and mouse reports, answers (the injected writer and the default)" },
  { file: 'lib/intervention.ts', call: 'writeToTerminal', count: 2, tag: 'program', why: 'an intervention in an agent (its guard and the write)' },
]

const RENDERER = join(__dirname, '..', '..', 'src', 'renderer', 'src')
const REF = /(?:\.|\?\.)(writeToTerminal|typeToTerminal)\b/g

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = join(dir, d.name)
    if (d.isDirectory()) return sources(p)
    return /\.tsx?$/.test(d.name) ? [p] : []
  })
}

/** Every `.writeToTerminal` / `.typeToTerminal` reference outside a comment line, counted per file and call. */
function references(): Map<string, number> {
  const found = new Map<string, number>()
  for (const p of sources(RENDERER)) {
    const file = relative(RENDERER, p).split(sep).join('/')
    for (const line of readFileSync(p, 'utf8').split('\n')) {
      const t = line.trim()
      if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) continue
      for (const m of line.matchAll(REF)) {
        const k = `${file} ${m[1]}`
        found.set(k, (found.get(k) ?? 0) + 1)
      }
    }
  }
  return found
}

describe('terminal write entry points (FR3-4)', () => {
  it('lists every write the page makes to a terminal, each with its tag, so a new path must choose', () => {
    const listed = new Map(ENTRY_POINTS.map((e) => [`${e.file} ${e.call}`, e.count]))
    expect(Object.fromEntries(references())).toEqual(Object.fromEntries(listed))
  })

  it('tags agree with the call: typeToTerminal is a person\'s input, writeToTerminal a program\'s', () => {
    for (const e of ENTRY_POINTS) {
      if (e.tag === 'origin') expect(e.file, e.why).toBe('lib/echoTrace.ts')
      else expect(e.tag, `${e.file}: ${e.why}`).toBe(e.call === 'typeToTerminal' ? 'user' : 'program')
      expect(e.why.length).toBeGreaterThan(0)
    }
  })

  it("covers every path the ruling names as a person's: the global and in-pane macros, paste, drop and dictation", () => {
    const user = ENTRY_POINTS.filter((e) => e.tag !== 'program').map((e) => e.why).join(' | ')
    for (const named of ['global custom macro', 'in-pane macro', 'paste', "a drop's paths", 'voice dictation']) {
      expect(user).toContain(named)
    }
  })

  it("only the preload's typeToTerminal tags a write, and main reads the tag at its one write handler", () => {
    const preload = readFileSync(join(RENDERER, '..', '..', 'preload', 'index.ts'), 'utf8')
    expect(preload.match(/origin: 'user'/g)).toHaveLength(1)
    const typeAt = preload.indexOf('typeToTerminal:')
    const tagAt = preload.indexOf("origin: 'user'")
    expect(typeAt).toBeGreaterThan(-1)
    expect(tagAt).toBeGreaterThan(typeAt)
    expect(preload.indexOf('\n  },', typeAt)).toBeGreaterThan(tagAt) // inside typeToTerminal's body
    const main = readFileSync(join(RENDERER, '..', '..', 'main', 'index.ts'), 'utf8')
    expect(main.match(/origin === 'user'/g)).toHaveLength(1)
  })
})
