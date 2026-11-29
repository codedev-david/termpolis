// FLAKES R3 (FR3-4): every place the page writes to a terminal, and whether that write is a person's input. A write
// through window.termpolis.typeToTerminal is tagged origin 'user' and main counts it as typing, so the world compile
// gives way to it; a write through writeToTerminal is untagged and never counts. The ruling: every user-initiated
// input path is tagged, every program path untagged. This test lists every call site of either call, and of xterm's
// paste, in the renderer, each as (file, enclosing function, call, tagged?) with the reason, read with the TypeScript
// compiler API (FLAKES R4, FR4-5; tests/renderer/writeSites.ts), so a site added, removed, moved to another function or
// swapped with another inside one file fails it, and a new write path has to choose. Destructured and bracket access
// count as sites.
//
// The line it draws: tagged when the bytes are what the person typed, pasted, dropped, dictated or picked as their
// own text (a key, a macro or template they wrote, a completion or fix they took, a command typed into the palette);
// untagged when Termpolis composes or answers (agent launches, primers, handoff and diff prompts, the model switcher's
// command and its keyed relaunch, second opinions, swarm prompt dismissals, mouse reports, the conductor). The pane's
// own xterm data goes through the echo trace, which tags it by where it came from (src/renderer/src/lib/inputOrigin.ts).

import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { writeSites, type Call, type Site } from './writeSites'

type Tag = 'user' | 'program' | 'origin'
interface Entry { file: string; fn: string; call: Call; n: number; tag: Tag; why: string }

const P = 'components/TerminalPane/TerminalPane.tsx'
const ENTRY_POINTS: Entry[] = [
  { file: 'App.tsx', fn: 'App > useEffect() > handler', call: 'typeToTerminal', n: 1, tag: 'user', why: "the global custom macro (the ruling's App.tsx:615)" },
  { file: 'App.tsx', fn: 'App > handleCommandPaletteAction', call: 'typeToTerminal', n: 1, tag: 'user', why: 'a command the person typed into the palette (run_command)' },
  { file: 'App.tsx', fn: 'App > useEffect() > setInterval()', call: 'writeToTerminal', n: 2, tag: 'program', why: "the swarm's prompt dismissals for its agents (two sites)" },
  { file: 'components/Accounts/LimitCard.tsx', fn: 'Card > toModel > write', call: 'writeToTerminal', n: 2, tag: 'program', why: "the account relaunch's writes, keyed to main's hold or not" },
  { file: 'components/ChangesPanel/FileDiffModal.tsx', fn: 'FileDiffModal > sendToTerminal', call: 'writeToTerminal', n: 1, tag: 'program', why: 'a prompt Termpolis builds from a diff hunk for the agent' },
  { file: 'components/CommandPalette/CommandPalette.tsx', fn: 'CommandPalette > executeMatch', call: 'typeToTerminal', n: 1, tag: 'user', why: "the person's own template, picked in the palette" },
  { file: 'components/Memory/Memory.tsx', fn: 'Memory > injectPrimer', call: 'writeToTerminal', n: 1, tag: 'program', why: 'a memory primer Termpolis builds' },
  { file: 'components/PastAISessions/PastAISessions.tsx', fn: 'typeLaunch', call: 'writeToTerminal', n: 1, tag: 'program', why: 'an agent launch line' },
  { file: 'components/PastAISessions/PastAISessions.tsx', fn: 'PastAISessions > resumeInActiveShell', call: 'writeToTerminal', n: 1, tag: 'program', why: 'an agent resume line' },
  { file: 'components/PastAISessions/PastAISessions.tsx', fn: 'PastAISessions > handoff', call: 'writeToTerminal', n: 1, tag: 'program', why: 'the handoff launch Termpolis composes' },
  { file: 'components/PastAISessions/PastAISessions.tsx', fn: 'PastAISessions > handoff > setTimeout() > setTimeout()', call: 'writeToTerminal', n: 1, tag: 'program', why: 'the handoff prompt Termpolis composes' },
  { file: 'components/PromptTemplates/PromptTemplates.tsx', fn: 'PromptTemplates > handleInsert', call: 'typeToTerminal', n: 1, tag: 'user', why: "the person's own template" },
  { file: P, fn: 'TerminalPaneInner > useEffect() > attachCustomKeyEventHandler()', call: 'typeToTerminal', n: 2, tag: 'user', why: "the pane's key handler (Shift+Enter and the like) and the in-pane macro" },
  { file: P, fn: 'TerminalPaneInner > useEffect() > attachCustomKeyEventHandler() > then() > during()', call: 'paste', n: 2, tag: 'user', why: "a paste by key, replayed in the pane's origin once the clipboard answers" },
  { file: P, fn: 'TerminalPaneInner > onClick > then() > during()', call: 'paste', n: 1, tag: 'user', why: "a paste from the pane's context menu, replayed in its origin once the clipboard answers" },
  { file: P, fn: 'TerminalPaneInner > onDrop', call: 'typeToTerminal', n: 1, tag: 'user', why: "a drop's paths" },
  { file: P, fn: 'TerminalPaneInner > onAccept', call: 'typeToTerminal', n: 1, tag: 'user', why: 'a command fix the person accepted' },
  { file: P, fn: 'TerminalPaneInner > handleSecondOpinion', call: 'writeToTerminal', n: 3, tag: 'program', why: 'second opinion results' },
  { file: P, fn: 'TerminalPaneInner > handleTerminalMouseUp', call: 'writeToTerminal', n: 1, tag: 'program', why: 'a click mouse report' },
  { file: P, fn: 'TerminalPaneInner > useEffect() > attachCustomWheelEventHandler()', call: 'writeToTerminal', n: 1, tag: 'program', why: 'a wheel mouse report' },
  { file: P, fn: 'TerminalPaneInner > startRelay > (iife) > write', call: 'writeToTerminal', n: 3, tag: 'program', why: 'the agent handoff (its request and its keyed relaunch)' },
  { file: P, fn: 'TerminalPaneInner > (iife) > pick > write', call: 'writeToTerminal', n: 2, tag: 'program', why: "the model switcher's keyed relaunch" },
  { file: P, fn: 'TerminalPaneInner > (iife) > pick', call: 'writeToTerminal', n: 1, tag: 'program', why: "the model switcher's /model command" },
  { file: 'hooks/useAutoPrimer.ts', fn: 'injectAutoPrimer', call: 'writeToTerminal', n: 3, tag: 'program', why: 'the auto-primer (its guard, the primer and the Enter)' },
  { file: 'hooks/useCompletionDropdown.ts', fn: 'useCompletionDropdown > acceptSuggestion', call: 'typeToTerminal', n: 1, tag: 'user', why: 'a completion the person took by click' },
  { file: 'hooks/useCompletionDropdown.ts', fn: 'useCompletionDropdown > handleDropdownKeyIntercept > then()', call: 'typeToTerminal', n: 1, tag: 'user', why: 'a completion the person took by key' },
  { file: 'hooks/useVoiceInput.ts', fn: 'useVoiceInput > inject', call: 'typeToTerminal', n: 1, tag: 'user', why: 'voice dictation' },
  { file: 'lib/agentLaunch.ts', fn: 'launchAgents > (anonymous)', call: 'writeToTerminal', n: 1, tag: 'program', why: 'agent launch lines' },
  { file: 'lib/aiProfiles.ts', fn: 'launchAgentProfileSteps > writeIfAlive', call: 'writeToTerminal', n: 2, tag: 'program', why: "an AI profile's launch (its guard and the write)" },
  { file: 'lib/conductorManager.ts', fn: 'startConductor', call: 'writeToTerminal', n: 1, tag: 'program', why: "the conductor's start" },
  { file: 'lib/conductorManager.ts', fn: 'waitForAuth', call: 'writeToTerminal', n: 1, tag: 'program', why: "the conductor's sign-in probe" },
  { file: 'lib/conductorManager.ts', fn: 'sendTask', call: 'writeToTerminal', n: 1, tag: 'program', why: "the conductor's run command" },
  { file: 'lib/conductorManager.ts', fn: 'relaunchConductor', call: 'writeToTerminal', n: 1, tag: 'program', why: "the conductor's relaunch" },
  { file: 'lib/echoTrace.ts', fn: 'createEchoTrace > (anonymous)', call: 'typeToTerminal', n: 1, tag: 'origin', why: "the pane's xterm data the pane's origin calls a person's (keys, paste, IME)" },
  { file: 'lib/echoTrace.ts', fn: 'createEchoTrace > (anonymous)', call: 'writeToTerminal', n: 1, tag: 'origin', why: "the pane's other xterm data: focus and mouse reports, answers" },
  { file: 'lib/echoTrace.ts', fn: 'createEchoTrace', call: 'writeToTerminal', n: 1, tag: 'origin', why: "the injected writer's default, for the pane's other xterm data" },
  { file: 'lib/intervention.ts', fn: 'sendIntervention', call: 'writeToTerminal', n: 2, tag: 'program', why: 'an intervention in an agent (its guard and the write)' },
]

const RENDERER = join(__dirname, '..', '..', 'src', 'renderer', 'src')

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = join(dir, d.name)
    if (d.isDirectory()) return sources(p)
    return /\.tsx?$/.test(d.name) ? [p] : []
  })
}

const keyOf = (s: { file: string; fn: string; call: Call; tagged: boolean }): string => `${s.file} | ${s.fn} | ${s.call} | ${s.tagged ? 'tagged' : 'untagged'}`

/** Every write site in the renderer, counted by (file, enclosing function, call, tagged?). */
function sites(): Record<string, number> {
  const found: Record<string, number> = {}
  for (const p of sources(RENDERER)) {
    const file = relative(RENDERER, p).split(sep).join('/')
    for (const s of writeSites(file, readFileSync(p, 'utf8'))) found[keyOf(s)] = (found[keyOf(s)] ?? 0) + 1
  }
  return found
}

const listed = (): Record<string, number> => {
  const out: Record<string, number> = {}
  for (const e of ENTRY_POINTS) out[keyOf({ ...e, tagged: e.call === 'paste' ? e.tag === 'user' : e.call === 'typeToTerminal' })] = e.n
  return out
}

describe('terminal write entry points (FR3-4, FR4-5)', () => {
  it('lists every call site that writes to a terminal, each with its enclosing function and tag, so a new path must choose', () => {
    expect(sites()).toEqual(listed())
  })

  it("tags agree with the call: typeToTerminal and a paste in the pane's origin are a person's input, writeToTerminal a program's", () => {
    for (const e of ENTRY_POINTS) {
      if (e.tag === 'origin') expect(e.file, e.why).toBe('lib/echoTrace.ts')
      else if (e.call === 'paste') expect(e.tag, `${e.file}: ${e.why}`).toBe('user')
      else expect(e.tag, `${e.file}: ${e.why}`).toBe(e.call === 'typeToTerminal' ? 'user' : 'program')
      expect(e.why.length).toBeGreaterThan(0)
    }
  })

  it("every paste in TerminalPane.tsx runs inside the pane's origin.during (Opus R4 L4)", () => {
    const pastes = writeSites(P, readFileSync(join(RENDERER, ...P.split('/')), 'utf8')).filter((s) => s.call === 'paste')
    expect(pastes.length).toBeGreaterThan(0)
    for (const s of pastes) expect(s, s.fn).toMatchObject({ tagged: true })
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

// The reader itself (FR4-5): it finds a site however the call is reached, names the function around it, and tells a
// swap inside one file from no change.
describe('writeSites, the static reader', () => {
  const one = (src: string, file = 'x.ts'): Array<Omit<Site, 'file'>> => writeSites(file, src).map(({ file: _f, ...rest }) => rest)

  it('finds `.`, `?.`, bracket and destructured access, a renamed binding included', () => {
    expect(one(`
      function a() { window.termpolis.writeToTerminal('t', 'x') }
      const b = () => window.termpolis?.typeToTerminal('t', 'x')
      function c() { window.termpolis['writeToTerminal']('t', 'x') }
      function d() { const { typeToTerminal } = window.termpolis; typeToTerminal('t', 'x') }
      function e() { const { writeToTerminal: w } = window.termpolis; w('t', 'x') }
      function f() { const { 'typeToTerminal': q } = window.termpolis; q('t', 'x') }
      function g() { const { [k]: dyn, other } = window.termpolis; window.termpolis[name]('t') }
    `)).toEqual([
      { fn: 'a', call: 'writeToTerminal', tagged: false },
      { fn: 'b', call: 'typeToTerminal', tagged: true },
      { fn: 'c', call: 'writeToTerminal', tagged: false },
      { fn: 'd', call: 'typeToTerminal', tagged: true },
      { fn: 'e', call: 'writeToTerminal', tagged: false },
      { fn: 'f', call: 'typeToTerminal', tagged: true },
    ])
  })

  it('names each enclosing function by its declaration, variable, property, assignment, hook, callee or JSX attribute (functions only, not the literal around them)', () => {
    expect(one(`
      class K { m() { t.writeToTerminal() } get g() { return t.writeToTerminal() } set s(v) { t.writeToTerminal() } constructor() { t.writeToTerminal() } p = () => t.writeToTerminal() }
      const o = { q: () => t.writeToTerminal(), r: function () { t.writeToTerminal() } }
      let z; z = () => t.writeToTerminal()
      const cb = useCallback(() => t.writeToTerminal(), [])
      const memo = useMemo((() => t.writeToTerminal()) as F, [])
      useEffect(() => t.writeToTerminal())
      new Promise(function () { t.writeToTerminal() })
      ;(() => t.writeToTerminal())()
      const v = <div onClick={() => t.writeToTerminal()} />
      const n = [() => t.writeToTerminal()]
      t.writeToTerminal()
    `, 'x.tsx').map((s) => s.fn)).toEqual([
      'm', 'g', 's', 'constructor', 'p',
      'q', 'r', 'z', 'cb', 'memo', 'useEffect()', 'Promise()', '(iife)', 'onClick', '(anonymous)', '(module)',
    ])
  })

  it("tags a paste only inside the pane's origin.during, and tells a swap inside one file", () => {
    expect(one(`
      function a() { void read().then((t) => origin.during(() => term.paste(t))) }
      function b() { inputOriginRef.current?.during(function () { term.paste(t) }) }
      function c() { term.paste(t) }
      function d() { other.during(() => term.paste(t)) }
      function e() { origin.during(run, () => {}); term.paste(t) }
    `)).toEqual([
      { fn: 'a > then() > during()', call: 'paste', tagged: true },
      { fn: 'b > during()', call: 'paste', tagged: true },
      { fn: 'c', call: 'paste', tagged: false },
      { fn: 'd > during()', call: 'paste', tagged: false },
      { fn: 'e', call: 'paste', tagged: false },
    ])
    const before = one('function a() { w.typeToTerminal() }\nfunction b() { w.writeToTerminal() }')
    const swapped = one('function a() { w.writeToTerminal() }\nfunction b() { w.typeToTerminal() }')
    expect(swapped).not.toEqual(before) // the same count of each call, each at the other site
  })
})
