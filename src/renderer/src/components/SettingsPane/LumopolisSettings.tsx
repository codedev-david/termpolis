// Settings ▸ Lumopolis: the agent Lumopolis runs on, "Describe parts with AI", "Read Lumopolis answers aloud" and "Show frame rate". They live in main
// (world-settings.json) because main's labeller reads it; this switch reads it on mount and writes
// it on click, optimistically, putting the old value back if the write fails. A read or a change that failed says so in
// its own words (M4), beside what failed; main has logged why.
import { useEffect, useState } from 'react'
import { FRAME_RATE_EVENT, WAKE_WORD_EVENT } from '../World/worldOpen'
import { WAKE_EXPLAIN, WAKE_MIC_BLOCKED, askMicrophonePermission } from '../../lib/convo/wakePermission'
import { naturalVoice } from '../../lib/voice/naturalVoice'
// Local copies of lib/hand/handEvents.ts's two constants. The World chunk must import nothing but the entry (scripts/verifyWorldChunk.cjs):
// a module shared by this pane and the World chunk would be built as a third chunk. tests/components/LumopolisSettings.test.tsx
// asserts both against handEvents, so they cannot drift.
const HAND_CONTROL_EVENT = 'termpolis:worldHandControl'
const HAND_PRIVACY_COPY = 'Hand control uses your camera to track your hand on this computer. Video is never recorded, stored or sent anywhere.'
import { BRAIN_CREDIT } from '../../../../shared/brain/config'

/** The credit line for the natural voice (also in NOTICE and in the voice's folder): CC BY 4.0 asks for it. */
export const VOICE_CREDIT = 'Voice: Piper (MIT licence), the en_US LibriTTS-R voice trained on LibriTTS (CC BY 4.0, Google and contributors). Pronunciations: CMU Pronouncing Dictionary (Carnegie Mellon University).'

/** SIGNED OFF 2026-11-27 (signoff-decisions.md) (M4): the settings could not be read; main's world:settings-get answers the same words. */
export const SETTINGS_LOAD_FAILED = "Lumopolis couldn't load its settings. Try again."
/** SIGNED OFF 2026-11-27 (signoff-decisions.md) (#65): a change did not go through and was put back; main's world:settings-set answers the same. */
export const SETTINGS_CHANGE_FAILED = "Lumopolis couldn't change that setting. Try again."

type Row = 'agent' | 'labelling' | 'speak' | 'local' | 'ci' | 'rate' | 'hand' | 'wake'

/** The line under a setting whose change did not go through. */
function ChangeFailed({ shown }: { shown: boolean }): JSX.Element | null {
  return shown ? <span role="alert" className="text-xs text-[#f48771]" data-testid="lumopolis-settings-failed">{SETTINGS_CHANGE_FAILED}</span> : null
}

type WorldAgent = 'claude' | 'codex' | 'gemini'
const AGENT_CHOICES: { id: WorldAgent; label: string }[] = [
  { id: 'claude', label: 'Claude Code' },
  { id: 'codex', label: 'Codex' },
  { id: 'gemini', label: 'Gemini CLI' },
]
const isWorldAgent = (v: unknown): v is WorldAgent => AGENT_CHOICES.some((c) => c.id === v)

export function LumopolisSettings(): JSX.Element {
  // ON by default, as in main: only a stored `false` turns it off.
  const [labelling, setLabelling] = useState(true)
  // OFF by default, as in main: only a stored `true` turns it on.
  const [speak, setSpeak] = useState(false)
  // ON by default, as in main: only a stored `false` turns it off. Reading CI runs the `gh` command,
  // which uses its stored GitHub login.
  const [ci, setCi] = useState(true)
  // ON by default, as in main: only a stored `false` turns it off. It has no effect when this copy has no model (brainInstalled false).
  const [local, setLocal] = useState(true)
  // Whether the small answering model is part of this copy; null until main has said.
  const [brainInstalled, setBrainInstalled] = useState<boolean | null>(null)
  const [agent, setAgent] = useState<WorldAgent>('claude')
  // "Hey Lumo": OFF by default, as in main. Turning it on first explains it and asks the system for the microphone.
  const [wake, setWakeState] = useState(false)
  const [explaining, setExplaining] = useState(false)
  const [wakeBlocked, setWakeBlocked] = useState(false)
  const setWake = (v: boolean): void => {
    setWakeState(v)
    window.dispatchEvent(new CustomEvent(WAKE_WORD_EVENT, { detail: v }))
  }
  // The settings could not be read: they show their defaults, with a line to read them again.
  const [loadFailed, setLoadFailed] = useState(false)
  // Bumped by Try again, to read the settings again.
  const [reads, setReads] = useState(0)
  // The setting whose last change did not go through, said beside it until a change goes through.
  const [failedRow, setFailedRow] = useState<Row | null>(null)
  // OFF by default, as in main: only a stored `true` turns it on. An open map hears each change at once.
  const [rate, setRateState] = useState(false)
  const setRate = (v: boolean): void => {
    setRateState(v)
    window.dispatchEvent(new CustomEvent(FRAME_RATE_EVENT, { detail: v }))
  }
  // OFF by default, as in main: only a stored `true` turns it on. An open map shows or hides its hand control toggle at once.
  const [hand, setHandState] = useState(false)
  const setHand = (v: boolean): void => {
    setHandState(v)
    window.dispatchEvent(new CustomEvent(HAND_CONTROL_EVENT, { detail: v }))
  }

  useEffect(() => {
    let live = true
    const failed = (): void => { if (live) setLoadFailed(true) }
    window.termpolis.worldSettingsGet?.()
      ?.then((res) => {
        if (!live) return
        if (!res.success) { failed(); return }
        setLabelling(res.data.worldLabelling); setSpeak(res.data.worldSpeakAnswers === true); setLocal(res.data.worldAnswerLocal !== false); setWakeState(res.data.worldWakeWord === true); setCi(res.data.worldCiResults !== false); setRateState(res.data.showFrameRate === true); setHandState(res.data.handControl === true); if (isWorldAgent(res.data.worldAgent)) setAgent(res.data.worldAgent)
      })
      ?.catch(failed)
    window.termpolis.brainStatus?.()
      ?.then((res) => { if (live && res.success) setBrainInstalled(res.data.installed) })
      ?.catch(() => undefined)
    return () => { live = false }
  }, [reads])

  const retryLoad = (): void => { setLoadFailed(false); setReads((n) => n + 1) }

  /** Writes one change: `took` keeps what main stored and says whether it did; a refusal or a throw calls `revert`. */
  const change = (row: Row, patch: Parameters<NonNullable<typeof window.termpolis.worldSettingsSet>>[0], revert: () => void, took: (data: { worldLabelling: boolean; worldSpeakAnswers?: boolean; worldAnswerLocal?: boolean; worldWakeWord?: boolean; worldCiResults?: boolean; showFrameRate?: boolean; handControl?: boolean; worldAgent?: string }) => boolean): void => {
    setFailedRow(null)
    const back = (): void => { revert(); setFailedRow(row) }
    window.termpolis.worldSettingsSet?.(patch)
      ?.then((res) => { if (!res.success || !took(res.data)) back() })
      ?.catch(back)
  }

  const toggle = (): void => {
    const prev = labelling
    setLabelling(!prev)
    change('labelling', { worldLabelling: !prev }, () => setLabelling(prev), (d) => { setLabelling(d.worldLabelling); return true })
  }

  const toggleSpeak = (): void => {
    const prev = speak
    setSpeak(!prev)
    change('speak', { worldSpeakAnswers: !prev }, () => setSpeak(prev), (d) => { setSpeak(d.worldSpeakAnswers === true); return true })
    // On: the natural voice starts now, so it is ready by the first answer. Off: its process ends.
    if (prev) naturalVoice().release()
    else void naturalVoice().prepare()
  }

  const toggleLocal = (): void => {
    const prev = local
    setLocal(!prev)
    change('local', { worldAnswerLocal: !prev }, () => setLocal(prev), (d) => { setLocal(d.worldAnswerLocal !== false); return true })
    // Off: the answering model's process ends now. On: it starts with the next question.
    if (prev) void Promise.resolve(window.termpolis.brainRelease?.()).catch(() => undefined)
  }

  const toggleWake = (): void => {
    setWakeBlocked(false)
    if (wake) {
      setWake(false)
      change('wake', { worldWakeWord: false }, () => setWake(true), (d) => { setWake(d.worldWakeWord === true); return true })
    } else {
      setExplaining((v) => !v)
    }
  }

  /** "Allow the microphone": the system asks once, and only a yes turns the setting on. The test stream is closed at once. */
  const allowWake = (): void => {
    setWakeBlocked(false)
    void askMicrophonePermission().then((ok) => {
      if (!ok) { setWakeBlocked(true); return }
      setExplaining(false)
      setWake(true)
      change('wake', { worldWakeWord: true }, () => setWake(false), (d) => { setWake(d.worldWakeWord === true); return true })
    })
  }

  const toggleCi = (): void => {
    const prev = ci
    setCi(!prev)
    change('ci', { worldCiResults: !prev }, () => setCi(prev), (d) => { setCi(d.worldCiResults !== false); return true })
  }

  const toggleRate = (): void => {
    const prev = rate
    setRate(!prev)
    change('rate', { showFrameRate: !prev }, () => setRate(prev), (d) => { setRate(d.showFrameRate === true); return true })
  }

  const toggleHand = (): void => {
    const prev = hand
    setHand(!prev)
    change('hand', { handControl: !prev }, () => setHand(prev), (d) => { setHand(d.handControl === true); return true })
  }

  const chooseAgent = (next: string): void => {
    if (!isWorldAgent(next)) return
    const prev = agent
    setAgent(next)
    change('agent', { worldAgent: next }, () => setAgent(prev), (d) => {
      if (!isWorldAgent(d.worldAgent)) return false
      setAgent(d.worldAgent)
      return true
    })
  }

  return (
    <div className="flex flex-col gap-2" data-testid="lumopolis-settings-list">
      {loadFailed && (
        <div role="alert" className="flex items-center gap-2 text-xs text-[#f48771]" data-testid="lumopolis-settings-load-failed">
          <span>{SETTINGS_LOAD_FAILED}</span>
          <button
            type="button"
            onClick={retryLoad}
            className="px-2 py-0.5 rounded bg-[#0078d4] hover:bg-[#106ebe] text-white"
          >Try again</button>
        </div>
      )}
      <p className="text-xs text-[#9ca3af] leading-relaxed" data-testid="lumopolis-cost-note">
        Describing parts and asking questions use tokens on your own agent account. Lumopolis shows an estimate after each one.
      </p>
      <div className="flex items-start gap-3 p-3 border border-[#3c3c3c] rounded bg-[#252526]" data-testid="lumopolis-agent-settings">
        <div className="flex flex-col gap-1">
          <label htmlFor="settings-world-agent" className="text-sm font-medium">
            <i className="fa-solid fa-robot text-[#4fc1ff] mr-1.5" aria-hidden="true"></i>
            Lumopolis agent
          </label>
          <span className="text-xs text-[#9ca3af] leading-relaxed">
            The agent that answers your questions, drafts designs and describes parts. It uses its model from Settings, Default Models, and goes through the same token saving and memory as your terminals.
          </span>
          <select
            id="settings-world-agent"
            data-testid="settings-world-agent"
            value={agent}
            onChange={(e) => chooseAgent(e.target.value)}
            className="mt-1 w-48 px-2 py-1 text-sm bg-[#1e1e1e] border border-[#3c3c3c] rounded"
          >
            {AGENT_CHOICES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
          {agent === 'gemini' && (
            <span className="text-xs text-[#d7ba7d]" data-testid="lumopolis-gemini-note">Gemini: not compressed (no proxy route)</span>
          )}
          <ChangeFailed shown={failedRow === 'agent'} />
        </div>
      </div>
      <div className="flex items-start gap-3 p-3 border border-[#3c3c3c] rounded bg-[#252526]" data-testid="lumopolis-settings">
        <button
          onClick={toggle}
          role="switch"
          aria-checked={labelling}
          aria-label="Toggle describing Lumopolis parts with AI"
          data-testid="settings-world-labelling-toggle"
          className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors mt-0.5 flex-shrink-0 ${
            labelling ? 'bg-[#0078d4]' : 'bg-[#555]'
          }`}
        >
          <span className={`inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform ${
            labelling ? 'translate-x-5' : 'translate-x-0.5'
          }`} />
        </button>
        <div className="flex flex-col gap-0.5">
          <span className="text-sm font-medium">
            <i className="fa-solid fa-earth-americas text-[#4fc1ff] mr-1.5" aria-hidden="true"></i>
            Lumopolis: Describe parts with AI (uses your agent&apos;s cheapest model)
          </span>
          <span className="text-xs text-[#9ca3af] leading-relaxed">
            Names and explains the districts, buildings and connections on your project&apos;s Lumopolis
            map in plain words. Turn it off and the map still draws, with names taken from the code.
          </span>
          <ChangeFailed shown={failedRow === 'labelling'} />
        </div>
      </div>
      <div className="flex items-start gap-3 p-3 border border-[#3c3c3c] rounded bg-[#252526]" data-testid="lumopolis-speak-settings">
        <button
          onClick={toggleSpeak}
          role="switch"
          aria-checked={speak}
          aria-label="Toggle reading Lumopolis answers aloud"
          data-testid="settings-world-speak-toggle"
          className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors mt-0.5 flex-shrink-0 ${
            speak ? 'bg-[#0078d4]' : 'bg-[#555]'
          }`}
        >
          <span className={`inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform ${
            speak ? 'translate-x-5' : 'translate-x-0.5'
          }`} />
        </button>
        <div className="flex flex-col gap-0.5">
          <span className="text-sm font-medium">
            <i className="fa-solid fa-volume-high text-[#4fc1ff] mr-1.5" aria-hidden="true"></i>
            Read Lumopolis answers aloud
          </span>
          <span className="text-xs text-[#9ca3af] leading-relaxed">
            When you ask Lumopolis a question, speak the answer in a natural voice. The voice is part of Termpolis and runs
            on your computer, so nothing is sent anywhere and it works offline. If it is not ready yet, your computer&apos;s
            own voice reads the answer. Off by default.
          </span>
          <span className="text-xs text-[#6b7280] leading-relaxed" data-testid="lumopolis-voice-credit">
            {VOICE_CREDIT}
          </span>
          <ChangeFailed shown={failedRow === 'speak'} />
        </div>
      </div>
      <div className="flex items-start gap-3 p-3 border border-[#3c3c3c] rounded bg-[#252526]" data-testid="lumopolis-local-settings">
        <button
          onClick={toggleLocal}
          role="switch"
          aria-checked={local}
          aria-label="Toggle answering on this computer"
          data-testid="settings-world-local-toggle"
          className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors mt-0.5 flex-shrink-0 ${
            local ? 'bg-[#0078d4]' : 'bg-[#555]'
          }`}
        >
          <span className={`inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform ${
            local ? 'translate-x-5' : 'translate-x-0.5'
          }`} />
        </button>
        <div className="flex flex-col gap-0.5">
          <span className="text-sm font-medium">
            <i className="fa-solid fa-microchip text-[#4fc1ff] mr-1.5" aria-hidden="true"></i>
            Answer on this computer
          </span>
          <span className="text-xs text-[#9ca3af] leading-relaxed">
            Lumopolis answers what it can from your project&apos;s map with a small model built into Termpolis. It stays
            on this computer: nothing is sent anywhere, and it works offline. Questions that ask for a change, or that the
            map cannot answer, still go to your agent, and each answer says which one wrote it. On by default.
          </span>
          {brainInstalled === false && (
            <span className="text-xs text-[#9ca3af] leading-relaxed" data-testid="lumopolis-local-missing">
              The small model is not part of this copy of Termpolis, so your agent answers for now.
            </span>
          )}
          <span className="text-xs text-[#6b7280] leading-relaxed" data-testid="lumopolis-local-credit">
            {BRAIN_CREDIT}
          </span>
          <ChangeFailed shown={failedRow === 'local'} />
        </div>
      </div>
      <div className="flex items-start gap-3 p-3 border border-[#3c3c3c] rounded bg-[#252526]" data-testid="lumopolis-wake-settings">
        <button
          onClick={toggleWake}
          role="switch"
          aria-checked={wake}
          aria-label="Toggle listening for Hey Lumo"
          data-testid="settings-world-wake-toggle"
          className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors mt-0.5 flex-shrink-0 ${
            wake ? 'bg-[#0078d4]' : 'bg-[#555]'
          }`}
        >
          <span className={`inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform ${
            wake ? 'translate-x-5' : 'translate-x-0.5'
          }`} />
        </button>
        <div className="flex flex-col gap-1">
          <span className="text-sm font-medium">
            <i className="fa-solid fa-microphone-lines text-[#4fc1ff] mr-1.5" aria-hidden="true"></i>
            Say &quot;Hey Lumo&quot; to ask
          </span>
          <span className="text-xs text-[#9ca3af] leading-relaxed">
            Ask Lumopolis a question without touching the keyboard: say &quot;Hey Lumo&quot;, then ask. Off by default.
          </span>
          {explaining && !wake && (
            <div className="flex flex-col gap-2 mt-1 p-2 rounded border border-[#3c3c3c] bg-[#1e1e1e]" data-testid="lumopolis-wake-explain">
              {WAKE_EXPLAIN.map((line) => <p key={line} className="text-xs text-[#d4d4d4] leading-relaxed">{line}</p>)}
              <div className="flex gap-2">
                <button type="button" onClick={allowWake} data-testid="lumopolis-wake-allow" className="px-2 py-1 text-xs rounded bg-[#0078d4] hover:bg-[#106ebe] text-white">Allow the microphone and turn on</button>
                <button type="button" onClick={() => { setExplaining(false); setWakeBlocked(false) }} data-testid="lumopolis-wake-not-now" className="px-2 py-1 text-xs rounded border border-[#3c3c3c] hover:bg-[#2a2d2e]">Not now</button>
              </div>
              {wakeBlocked && <span role="alert" className="text-xs text-[#f48771]" data-testid="lumopolis-wake-blocked">{WAKE_MIC_BLOCKED}</span>}
            </div>
          )}
          <ChangeFailed shown={failedRow === 'wake'} />
        </div>
      </div>
      <div className="flex items-start gap-3 p-3 border border-[#3c3c3c] rounded bg-[#252526]" data-testid="lumopolis-ci-settings">
        <button
          onClick={toggleCi}
          role="switch"
          aria-checked={ci}
          aria-label="Toggle reading CI results with GitHub CLI"
          data-testid="settings-world-ci-toggle"
          className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors mt-0.5 flex-shrink-0 ${
            ci ? 'bg-[#0078d4]' : 'bg-[#555]'
          }`}
        >
          <span className={`inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform ${
            ci ? 'translate-x-5' : 'translate-x-0.5'
          }`} />
        </button>
        <div className="flex flex-col gap-0.5">
          <span className="text-sm font-medium">
            <i className="fa-solid fa-circle-check text-[#4fc1ff] mr-1.5" aria-hidden="true"></i>
            Read CI results with GitHub CLI
          </span>
          <span className="text-xs text-[#9ca3af] leading-relaxed">
            Lumopolis runs the <code>gh</code> command to read your project&apos;s latest CI result, so a part whose tests
            passed there shows as verified. <code>gh</code> uses the GitHub login it already has. It runs only for a project with a
            GitHub remote, when <code>gh</code> is installed. On by default; turn it off and Lumopolis never runs <code>gh</code>.
          </span>
          <ChangeFailed shown={failedRow === 'ci'} />
        </div>
      </div>
      <div className="flex items-start gap-3 p-3 border border-[#3c3c3c] rounded bg-[#252526]" data-testid="lumopolis-frame-rate-settings">
        <button
          onClick={toggleRate}
          role="switch"
          aria-checked={rate}
          // SIGNED OFF 2026-11-27 (signoff-decisions.md) (look A1): the switch's name for a screen reader.
          aria-label="Show frame rate"
          data-testid="settings-world-frame-rate-toggle"
          className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors mt-0.5 flex-shrink-0 ${
            rate ? 'bg-[#0078d4]' : 'bg-[#555]'
          }`}
        >
          <span className={`inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform ${
            rate ? 'translate-x-5' : 'translate-x-0.5'
          }`} />
        </button>
        <div className="flex flex-col gap-0.5">
          <span className="text-sm font-medium">
            <i className="fa-solid fa-gauge-high text-[#4fc1ff] mr-1.5" aria-hidden="true"></i>
            Show frame rate
          </span>
          {/* SIGNED OFF 2026-11-27 (signoff-decisions.md) (look A1): the frame-rate setting's description. */}
          <span className="text-xs text-[#9ca3af] leading-relaxed">
            Shows how smoothly the 3D map draws in a corner of the pane: frames per second, the slow-frame time and the
            graphics level. Off by default.
          </span>
          <ChangeFailed shown={failedRow === 'rate'} />
        </div>
      </div>
      <div className="flex items-start gap-3 p-3 border border-[#3c3c3c] rounded bg-[#252526]" data-testid="lumopolis-hand-settings">
        <button
          onClick={toggleHand}
          role="switch"
          aria-checked={hand}
          aria-label="Hand control"
          data-testid="settings-world-hand-toggle"
          className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors mt-0.5 flex-shrink-0 ${
            hand ? 'bg-[#0078d4]' : 'bg-[#555]'
          }`}
        >
          <span className={`inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform ${
            hand ? 'translate-x-5' : 'translate-x-0.5'
          }`} />
        </button>
        <div className="flex flex-col gap-0.5">
          <span className="text-sm font-medium">
            <i className="fa-solid fa-hand text-[#4fc1ff] mr-1.5" aria-hidden="true"></i>
            Hand control
          </span>
          <span className="text-xs text-[#9ca3af] leading-relaxed" data-testid="lumopolis-hand-privacy">{HAND_PRIVACY_COPY}</span>
          <span className="text-xs text-[#9ca3af] leading-relaxed">
            Off by default. Turning it on adds a Hand control button to the Lumopolis toolbar; the camera starts only when you press that
            button, and stops when you press it again, turn this off or leave the pane.
          </span>
          <ChangeFailed shown={failedRow === 'hand'} />
        </div>
      </div>
    </div>
  )
}
