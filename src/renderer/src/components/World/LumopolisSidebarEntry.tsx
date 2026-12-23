// The sidebar's labelled way into Lumopolis: the globe and the word, with a New badge until Lumopolis has
// been opened once, and under it a one-time hint that names every way in. Both are remembered in the
// Lumopolis settings (worldSettings.ts: worldOpened, worldHintDismissed), not in this browser's storage,
// so they stay gone across updates and profiles. Nothing shows until the settings have answered, so a
// returning user never sees the badge flash. Small and engine-free: the sidebar is in App's main chunk.
// "or type lumopolis" is said only where typing it works (#29): main answers for the active terminal
// (world:terminal-typable), and a terminal answered no (a zsh whose Termpolis .zshrc never ran) gets the hint without
// those words. With no terminal, while main has not answered, or when it cannot say, the whole hint shows: every
// shell Termpolis integrates has the command. A no is asked again when that terminal prints the zsh ready mark
// (LUMOPOLIS_READY_EVENT): a .zshrc slower than main waits is answered no, then has the command at its first prompt.
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTerminalStore } from '../../store/terminalStore'
import { LUMOPOLIS_READY_EVENT, openLumopolis, WORLD_OPENED_EVENT } from './worldOpen'

export const LUMOPOLIS_HINT = 'Lumopolis: see any project as a 3D city. Open it here, click the globe on a terminal, or type lumopolis.'
/** The hint for an active terminal where typing lumopolis does not work (#29). SIGNED OFF 2026-11-27 (signoff-decisions.md). */
export const LUMOPOLIS_HINT_UNTYPED = 'Lumopolis: see any project as a 3D city. Open it here, or click the globe on a terminal.'

interface Flags { opened: boolean; dismissed: boolean }

export function LumopolisSidebarEntry(): JSX.Element {
  const [flags, setFlags] = useState<Flags | null>(null)
  const [showInfo, setShowInfo] = useState(false)
  useEffect(() => {
    let live = true
    // Through a promise, so a build without these settings (or a test's partial bridge) only shows nothing.
    Promise.resolve().then(() => window.termpolis.worldSettingsGet()).then(
      // Merged, not replaced: an open that lands before this answer stays an open (the answer was read before it).
      (res) => { if (live && res.success) setFlags((f) => ({ opened: res.data.worldOpened || !!f?.opened, dismissed: res.data.worldHintDismissed })) },
      () => undefined,
    )
    // The pane saves "opened" itself; this only hides the badge and the hint at once.
    const onOpened = (): void => setFlags((f) => ({ opened: true, dismissed: f ? f.dismissed : false }))
    window.addEventListener(WORLD_OPENED_EVENT, onOpened)
    return () => { live = false; window.removeEventListener(WORLD_OPENED_EVENT, onOpened) }
  }, [])

  const isNew = flags !== null && !flags.opened
  const hint = isNew && !(flags as Flags).dismissed

  // Main's answer for each terminal asked about while the hint shows: asked once, and only an answer is kept.
  const active = useTerminalStore((s) => s.activeTerminalId)
  const [typable, setTypable] = useState<Record<string, boolean>>({})
  const asked = useRef(new Set<string>())
  const toldNo = useRef(new Set<string>())
  // Each terminal's latest ask not yet answered (main could not say counts as not answered), numbered: only the answer to the
  // latest ask is kept, so an answer main worked out before a ready mark never lands over the one asked after it
  // (holdb-codex-review round 2).
  const pending = useRef(new Map<string, number>())
  const seq = useRef(0)
  const ask = useCallback((id: string): void => {
    const n = ++seq.current
    pending.current.set(id, n)
    // Through a promise, so a build or a test bridge without the call keeps the whole hint.
    Promise.resolve().then(() => window.termpolis.worldTerminalTypable(id)).then(
      (res) => {
        if (pending.current.get(id) !== n || !res.success) return
        pending.current.delete(id)
        if (res.data) toldNo.current.delete(id)
        else toldNo.current.add(id)
        setTypable((t) => ({ ...t, [id]: res.data }))
      },
      () => undefined,
    )
  }, [])
  useEffect(() => {
    if (!hint || active === null || asked.current.has(active)) return
    asked.current.add(active)
    ask(active)
  }, [hint, active, ask])
  // A no, or an ask main has not answered yet, asked again when that terminal's shell prints the ready mark (holdb-review M3).
  useEffect(() => {
    if (!hint) return
    const onReady = (e: Event): void => {
      const id = (e as CustomEvent<string>).detail
      if (toldNo.current.has(id) || pending.current.has(id)) ask(id)
    }
    window.addEventListener(LUMOPOLIS_READY_EVENT, onReady)
    return () => window.removeEventListener(LUMOPOLIS_READY_EVENT, onReady)
  }, [hint, ask])

  const dismiss = (): void => {
    setFlags((f) => ({ ...(f as Flags), dismissed: true })) // the hint only shows once the flags have answered
    Promise.resolve().then(() => window.termpolis.worldSettingsSet({ worldHintDismissed: true })).catch(() => undefined)
  }

  return (
    <div className="px-1.5 py-1.5">
      <div className="flex items-center">
        <button
          type="button"
          onClick={() => openLumopolis()}
          title="Open Lumopolis on the active terminal's project (Ctrl+Shift+R)"
          data-testid="sidebar-lumopolis-entry"
          className="flex-1 min-w-0 flex items-center gap-2 px-2 py-1.5 rounded text-sm text-[#d4d4d4] hover:text-white hover:bg-[#37373d]"
        >
          <i aria-hidden="true" className="fa-solid fa-earth-americas text-[#4fc1ff] w-4 text-center"></i>
          <span>Lumopolis</span>
          {isNew && (
            <span data-testid="sidebar-lumopolis-new" className="ml-auto rounded-full bg-[#0078d4] px-1.5 py-px text-[10px] font-semibold uppercase tracking-wide text-white">New</span>
          )}
        </button>
        {/* As beside Workspaces and Workflows, and in line with them: px-1.5 here and pr-1.5 on the button make their px-3. */}
        <button
          type="button"
          onClick={() => setShowInfo(true)}
          title="What is Lumopolis?"
          aria-label="What is Lumopolis?"
          data-testid="lumopolis-info"
          className="pl-2 pr-1.5 text-[#9ca3af] hover:text-[#22D3EE]"
        ><i aria-hidden="true" className="fa-solid fa-circle-info text-xs"></i></button>
      </div>
      {showInfo && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 animate-fadeIn">
          <div role="dialog" aria-modal="true" aria-label="Lumopolis" className="bg-[#252526] rounded-lg p-6 w-96 shadow-xl flex flex-col gap-4 border border-[#3c3c3c]">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold flex items-center gap-2">
                <i aria-hidden="true" className="fa-solid fa-earth-americas text-[#22D3EE]"></i>
                Lumopolis
              </h2>
              <button
                type="button"
                onClick={() => setShowInfo(false)}
                aria-label="Close"
                className="text-[#9ca3af] hover:text-white text-lg px-1"
              >&times;</button>
            </div>
            <p className="text-sm text-[#d4d4d4] leading-relaxed">
              Lumopolis turns any project into <strong>a 3D city you can explore</strong>: its parts are the
              buildings, and the lines between them show how they connect. Ask a question and it answers in
              plain words while it takes you to the parts it is talking about.
            </p>
            <div className="text-sm text-[#999] flex flex-col gap-2">
              <div className="flex items-start gap-2">
                <i aria-hidden="true" className="fa-solid fa-microphone text-[#A5D6A7] mt-0.5"></i>
                <span><strong>Ask</strong> — type or talk. You can also turn on &quot;Hey Lumo&quot;, spoken answers and hand control in Settings.</span>
              </div>
              <div className="flex items-start gap-2">
                <i aria-hidden="true" className="fa-solid fa-pen-ruler text-[#FFE082] mt-0.5"></i>
                <span><strong>Design</strong> — describe a new app, see it planned as a city, then have an agent build it.</span>
              </div>
              <div className="flex items-start gap-2">
                <i aria-hidden="true" className="fa-solid fa-folder-open text-[#22D3EE] mt-0.5"></i>
                <span><strong>Open</strong> — map the active terminal&apos;s project, any folder, or a git repository.</span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowInfo(false)}
              className="self-end px-4 py-1.5 text-sm rounded bg-[#0078d4] hover:bg-[#106ebe] text-white"
            >Got it</button>
          </div>
        </div>
      )}
      {hint && (
        <div role="note" data-testid="sidebar-lumopolis-hint" className="relative mt-1 rounded border border-[#0078d4]/60 bg-[#0078d4]/10 px-2.5 py-2 pr-7 text-xs leading-snug text-[#d4d4d4]">
          {/* Points up at the entry it describes. */}
          <span aria-hidden="true" className="absolute -top-1.5 left-4 h-3 w-3 rotate-45 border-l border-t border-[#0078d4]/60 bg-[#1f2d3a]"></span>
          {active !== null && typable[active] === false ? LUMOPOLIS_HINT_UNTYPED : LUMOPOLIS_HINT}
          <button
            type="button"
            onClick={dismiss}
            aria-label="Dismiss the Lumopolis hint"
            title="Dismiss"
            data-testid="sidebar-lumopolis-hint-dismiss"
            className="absolute right-1 top-1 rounded px-1 text-[#9ca3af] hover:text-white hover:bg-[#37373d]"
          ><i aria-hidden="true" className="fa-solid fa-xmark text-[11px]"></i></button>
        </div>
      )}
    </div>
  )
}
