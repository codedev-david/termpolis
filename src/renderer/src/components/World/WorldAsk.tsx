// Lumopolis ask bar: a question box with suggestions, a thinking indicator and the answer panel.
// The text is typed here or, when `voice` is supplied, spoken; answers can be read aloud (opt-in).
//
// Esc never reaches this component's own handlers: WorldView takes every Esc in the pane at window
// level. Through `link` it asks here first, so Esc stops the speech and cancels a running question
// (and leaves the camera alone) before it resets the view. `link` also tells WorldView when an answer
// is under way (thinking, its tour, its speech), so a newer world waits instead of wiping the answer.
// On a design world (root design:<id>) the bar changes the design instead ("Change the design…"):
// no suggestions, and the changed design goes back to the pane through `link.setDoc`.
// A conversation (lib/convo, useConvo): the Talk button, or "Hey Lumo" when it is on, opens the mic and listens until the
// person stops, asks, reads the answer aloud and listens again; talking over the reading stops it and takes the new question
// (barge-in). "What is this?" asks about the selected building. The ask flow below stays the brain; the conversation reads
// the answer itself, so the bar's own reading (Settings, Read answers aloud) stays quiet while a conversation runs.
// Width: the bar fills the slot WorldView puts it in (34rem, the pane less 24 px when narrower), so
// in a narrow pane the suggestion chips wrap and the input shrinks instead of running past the edge.
import { useEffect, useRef, useState, type PointerEvent } from 'react'
import type { WorldDoc } from '../../../../shared/world/types'
import type { WorldAskLink } from './WorldView'
import { WorldAnswerPanel } from './WorldAnswer'
import { formatTokens } from '../../../../shared/world/tokens'
import { spokenText } from '../../../../shared/world/answerMarkdown'
import { MAX_QUESTION_CHARS } from '../../../../shared/world/askLimits'
import { isDesignKey, useWorldAsk, type AskPlayer } from './useWorldAsk'
import { savedByNewerNotice } from './worldNotes'
import { useVoiceInput } from '../../hooks/useVoiceInput'
import { useTerminalStore } from '../../store/terminalStore'
import { tapOrHoldKeydownAction, tapOrHoldKeyupAction } from '../../lib/voice/voicePipeline'
import { pieceBudget, speechPieces } from '../../lib/convo/voiceAdapter'
import type { Brain } from '../../lib/convo/convoController'
import { useConvo, type UseConvo } from '../../hooks/useConvo'
import { useWakeWord } from '../../hooks/useWakeWord'
import { ConvoBar } from './ConvoBar'
import { naturalVoice } from '../../lib/voice/naturalVoice'

export interface WorldAskProps {
  viewer: AskPlayer | null
  /** The loaded world: chips open cards only for building and edge ids found in it. */
  doc?: WorldDoc | null
  /** The world's key: the project root it was drawn for (WorldView's resolved git root), or design:<id>. Empty: asking is off. */
  root: string
  /** `start` and `stop` (both) let the mic button take a hold as well as a tap; without them a click toggles. */
  voice?: { supported: boolean; listening: boolean; toggle: () => void; start?: () => void; stop?: () => void }
  /** WorldView's side of Esc and of world swaps; absent when the bar is used on its own. */
  link?: WorldAskLink
  /** The proposal selected in the toolbar; null or absent: none. A question carries it to the agent. */
  proposal?: string | null
  /** The pane gave way to Settings: nothing listens or speaks while its lights cannot be seen. */
  hidden?: boolean
}

const SUGGESTIONS = [
  'How does it all fit together?',
  'What happens when I press Enter in a terminal?',
  'Where is memory stored?',
  "What isn't tested?"
]

// Both voices stop together: the system voice's queue, and the natural voice's audio (which stops inside this call).
const stopSpeech = (): void => { window.speechSynthesis?.cancel(); naturalVoice().stop() }

export function WorldAsk({ viewer, doc, root, voice: voiceOverride, link, proposal, hidden = false }: WorldAskProps): JSX.Element {
  const { ask, cancel, retry, replay, dismiss, stop, state, answer, cited, revealed, error, playing, cost, noMemory, answerer } = useWorldAsk(viewer, root, link?.setDoc, proposal ?? undefined, link?.whenComplete, link?.confirmRemoval, link?.dropRemoval)
  const design = isDesignKey(root)
  const [text, setText] = useState('')
  const [speaking, setSpeaking] = useState(false)
  /** The reading under way: a hush moves it on first, so an end event from an older reading changes nothing. */
  const speechGen = useRef(0)
  /** Ends a piece the engine never ends, so `speaking` (and a newer world held off by it) always clears (T6). */
  const watchdog = useRef<ReturnType<typeof setTimeout> | null>(null)
  const hush = (): void => {
    speechGen.current++
    if (watchdog.current !== null) clearTimeout(watchdog.current)
    watchdog.current = null
    stopSpeech()
    setSpeaking(false)
  }
  const inputRef = useRef<HTMLInputElement>(null)
  /** The focus goes back to the field after a cancel or a close, so the next question can be typed at once (U11). */
  const refocus = (): void => { inputRef.current?.focus() }
  const rootRef = useRef(root)
  rootRef.current = root
  /** The world the mic was listening for; a transcript that lands once the pane shows another one is dropped (U2). */
  const micRoot = useRef<string | null>(null)
  // A spoken question fills the box and is asked straight away; nothing reaches a terminal.
  // The push-to-talk hotkey is deliberately not wired here: the terminal owns it at window level.
  const convoRef = useRef<UseConvo | null>(null)
  const mic = useVoiceInput(null, false, {
    onTranscript: (t) => {
      if (micRoot.current !== null && micRoot.current !== rootRef.current) return
      // A conversation is listening for this question: it asks it (and reads the answer) itself.
      if (convoRef.current !== null && convoRef.current.now() !== 'idle') { convoRef.current.heard(t); return }
      // Asked like a typed question: the capture and the cap's notice go with it (M8), so the notice never stays
      // under the answer. Called once the hook has delivered, so nothing of this capture is left to drop.
      hush(); dropMicRef.current(); setText(t); ask(t)
    },
  })
  const micListening = mic.status === 'listening'
  // Drops a capture and what it heard: on Esc, a typed question, a spoken one, a different project, a close and
  // unmount, so a late transcript never asks over what the person did since (T8).
  const dropMic = mic.cancel
  // The 5-minute cap's note: shown quietly, not as an error.
  const micNotice = mic.notice
  const dropMicRef = useRef(dropMic)
  dropMicRef.current = dropMic
  useEffect(() => () => dropMicRef.current(), [root])
  // The on-device answerer starts when a world's ask box opens and ends when it closes (main starts nothing at launch and
  // does nothing here while "Answer on this computer" is off or the model is not part of this copy).
  useEffect(() => {
    if (!root) return undefined
    const bridge = window.termpolis
    void Promise.resolve(bridge.brainWarm?.()).catch(() => undefined)
    return () => { void Promise.resolve(bridge.brainRelease?.()).catch(() => undefined) }
  }, [root])
  // Taken as the capture starts only: a root change while it listens must not move it to the new world.
  useEffect(() => { if (micListening) micRoot.current = rootRef.current }, [micListening])
  // A mic still listening when the pane moves to another world is stopped; what it heard is then dropped above.
  const stopListening = useRef(mic.stop)
  stopListening.current = mic.stop
  const listeningRef = useRef(micListening)
  listeningRef.current = micListening
  useEffect(() => {
    if (listeningRef.current && micRoot.current !== root) stopListening.current()
  }, [root])
  const micSupported = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia
  const voice = voiceOverride ?? { supported: micSupported, listening: mic.status === 'listening', toggle: mic.toggle, start: mic.start, stop: mic.stop }
  // Tap or hold (the default): a hold records until release, a tap starts and the next tap stops. In the
  // other modes, and where the voice has no start and stop, a click toggles.
  const pushToTalk = useTerminalStore((s) => s.voiceSettings.pushToTalkMode)
  const startMic = voice.start
  const stopMic = voice.stop
  const hold = pushToTalk === 'tapOrHold' && !!startMic && !!stopMic
  /** When the press in progress began (null: none). */
  const pressAt = useRef<number | null>(null)
  const onMicDown = (e: PointerEvent<HTMLButtonElement>): void => {
    if (!hold || e.button !== 0) return
    const act = tapOrHoldKeydownAction({ listening: voice.listening, pressActive: pressAt.current !== null, repeat: false })
    if (act === 'none') return
    if (act === 'stop') { (stopMic as () => void)(); return }
    // A release outside the button still ends the press.
    e.currentTarget.setPointerCapture?.(e.pointerId)
    pressAt.current = Date.now()
    ;(startMic as () => void)()
  }
  const onMicUp = (): void => {
    if (pressAt.current === null) return
    const heldMs = Date.now() - pressAt.current
    pressAt.current = null
    if (tapOrHoldKeyupAction({ pressActive: true, heldMs }) === 'stop') (stopMic as () => void)()
  }
  /** A press that cannot end with a release (the gesture was taken, or the button went off): the mic stops,
   *  however short the press, so it never stays live hands-free. */
  const endPress = (): void => {
    if (pressAt.current === null) return
    pressAt.current = null
    ;(stopMic as () => void)()
  }
  const endPressRef = useRef(endPress)
  endPressRef.current = endPress
  const transcribing = !voiceOverride && mic.status === 'transcribing'
  const [speak, setSpeak] = useState(false)

  // The conversation's brain is this ask flow: a question goes in, and the answer's words (or its failure) come out once
  // the flow reaches 'answered' or 'error'.
  const waiting = useRef<{ resolve: (a: { text: string }) => void; reject: (e: Error) => void } | null>(null)
  const brain: Brain = {
    answer: (q) => new Promise((resolve, reject) => {
      waiting.current?.reject(new Error('replaced'))
      waiting.current = { resolve, reject }
      hush()
      if (!ask(q)) { waiting.current = null; reject(new Error('not taken')) }
    }),
    // Only a question the conversation asked: one typed before "Hey Lumo" was heard goes on to its answer.
    cancel: () => {
      if (waiting.current === null) return
      waiting.current = null
      cancel()
    },
  }
  useEffect(() => {
    const w = waiting.current
    if (!w) return
    if (state === 'answered' && answer) { waiting.current = null; w.resolve({ text: spokenText(answer.text) }) }
    else if (state === 'error') { waiting.current = null; w.reject(new Error(String(error))) }
  }, [state, answer, error])
  const convo = useConvo({
    brain,
    capture: { start: () => { void mic.start() }, stop: () => { void mic.stop() }, cancel: () => mic.cancel() },
    selection: () => viewer?.getSelection?.() ?? [],
    doc: () => doc,
  })
  convoRef.current = convo
  const convoIdle = convo.phase === 'idle'
  // The question's capture ended with nothing to ask (nothing heard, or it failed and says why): the conversation hears of it.
  useEffect(() => {
    if (convo.phase === 'thinking' && (mic.status === 'idle' || mic.status === 'error')) convo.heard(null, mic.status === 'error')
  }, [convo.phase, mic.status]) // eslint-disable-line react-hooks/exhaustive-deps
  // Another project: the conversation ends and its microphone closes.
  useEffect(() => () => convoRef.current?.stop(), [root])

  useEffect(() => {
    let live = true
    window.termpolis.worldSettingsGet?.()
      ?.then((res) => {
        if (!live || !res.success) return
        const on = res.data.worldSpeakAnswers === true
        setSpeak(on)
        // "Speak answers" is on: the natural voice starts now, so it is ready by the first answer (a few seconds).
        if (on) void naturalVoice().prepare()
      })
      ?.catch(() => undefined)
    // The refs themselves, not their values: the cleanup must see the reading under way at unmount.
    const gen = speechGen
    const dog = watchdog
    return () => {
      live = false
      gen.current++
      if (dog.current !== null) clearTimeout(dog.current)
      stopSpeech()
      // The world closed: the natural voice's process (about 600 MB) ends with it.
      naturalVoice().release()
    }
  }, [])

  // Read the answer aloud once, with the [E<n>] markers left out, piece by piece (T6).
  const spoken = useRef<unknown>(null)
  const hushRef = useRef(hush)
  hushRef.current = hush
  // A different project, or the app hidden (minimised, another window on top), stops the speech at once. The
  // hush moves the reading on before the engine is told, so an end the cancel fires cannot start the next piece (T7).
  useEffect(() => () => hushRef.current(), [root])
  // Main says when the window is minimised, hidden, locked or asleep: the page is never throttled, so it stays "visible".
  const awayRef = useRef(false)
  useEffect(() => {
    const leave = (): void => { hushRef.current(); convoRef.current?.stop(); dropMicRef.current() }
    const away = (): void => { if (document.visibilityState === 'hidden') leave() }
    document.addEventListener('visibilitychange', away)
    const offShown = window.windowControls?.onShown?.((shown) => { awayRef.current = !shown; if (!shown) leave() })
    return () => { document.removeEventListener('visibilitychange', away); offShown?.() }
  }, [])
  useEffect(() => { if (hidden) { hushRef.current(); convoRef.current?.stop(); dropMicRef.current() } }, [hidden])
  const hiddenRef = useRef(hidden)
  hiddenRef.current = hidden
  useEffect(() => {
    if (!speak || state !== 'answered' || !answer || spoken.current === answer) return
    spoken.current = answer
    // A conversation reads its own answers.
    if (convoRef.current !== null && convoRef.current.now() !== 'idle') return
    // An answer that lands while the app is hidden is shown, never read: hidden stops speech, so it starts none either,
    // and coming back does not read it late (T7).
    if (document.visibilityState === 'hidden' || awayRef.current || hiddenRef.current) return
    const synth = window.speechSynthesis
    const nv = naturalVoice()
    // The natural voice (on this computer, bundled) reads when it is ready; the system voice reads when it is not, and
    // when the natural one cannot read this answer.
    const natural = nv.isNaturalVoiceReady()
    if (!synth && !natural) return
    const line = spokenText(answer.text)
    const pieces = speechPieces(line)
    if (pieces.length === 0) return
    const gen = ++speechGen.current
    /** Ends this reading, unless a newer one (or a hush) has taken over. */
    const end = (): void => { if (speechGen.current === gen) hushRef.current() }
    /** The system voice reads the pieces one after another. */
    const readWithSystem = (engine: SpeechSynthesis): void => {
      let at = -1
      const say = (i: number): void => {
        if (speechGen.current !== gen || i !== at + 1) return
        at = i
        if (watchdog.current !== null) clearTimeout(watchdog.current)
        watchdog.current = null
        if (i === pieces.length) { setSpeaking(false); return }
        try {
          // A missing voice or a busy engine throws here; the answer then stays on show unread.
          const u = new SpeechSynthesisUtterance(pieces[i])
          u.onend = () => say(i + 1)
          u.onerror = end
          watchdog.current = setTimeout(end, pieceBudget(pieces[i]))
          engine.speak(u)
        } catch {
          end()
        }
      }
      say(0)
    }
    setSpeaking(true)
    if (!natural) { readWithSystem(synth as SpeechSynthesis); return }
    void nv.speak(line, { onEnd: () => { if (speechGen.current === gen) setSpeaking(false) } }).then((ok) => {
      // Hushed or replaced while the first words were on their way: nothing more to do.
      if (ok || speechGen.current !== gen) return
      if (synth) readWithSystem(synth)
      else end()
    })
  }, [speak, state, answer])

  // Esc from WorldView: used (true) when it stopped the speech, the answer's tour or a running question. All
  // three stop together, speech on or off, so the camera is left where the tour put it (T4).
  const onEscape = useRef<(() => boolean) | null>(null)
  onEscape.current = () => {
    const micBusy = mic.status === 'listening' || mic.status === 'transcribing'
    const used = state === 'thinking' || speaking || playing || micBusy || convo.now() !== 'idle'
    convo.stop()
    hush()
    stop()
    cancel()
    dropMic()
    if (used) refocus()
    return used
  }
  useEffect(() => {
    if (!link) return
    link.onEscape(() => (onEscape.current as () => boolean)())
    return () => link.onEscape(null)
  }, [link])

  // An answer under way: WorldView holds a newer world until it is over.
  const busy = state === 'thinking' || playing || speaking || !convoIdle
  useEffect(() => { link?.setBusy(busy) }, [link, busy])
  useEffect(() => () => link?.setBusy(false), [link])

  // A question that is not taken (blank once cleaned, or over the limit) keeps its draft (U9).
  const submit = (q: string): void => {
    if (q.trim() === '') return
    // Typed during a conversation: it is that conversation's next question.
    if (convoRef.current !== null && convoRef.current.now() !== 'idle') { dropMic(); convoRef.current.typed(q); setText(''); return }
    hush()
    dropMic()
    // The selection already goes to the agent with a typed question (useWorldAsk), so "What is this?" needs nothing more here.
    if (!ask(q)) return
    setText('')
    // Put away while nobody used it: it starts again while the answer is made.
    if (speak) void naturalVoice().prepare()
  }

  // What a screen reader hears: each sentence once, as it is revealed, without markers or markdown (U10).
  // A replay of the same answer reveals nothing new, so it says nothing again.
  const [heard, setHeard] = useState('')
  const said = useRef<{ answer: unknown; count: number }>({ answer: null, count: 0 })
  useEffect(() => {
    if (state !== 'answered' || !answer) {
      said.current = { answer: null, count: 0 }
      setHeard('')
      return
    }
    if (said.current.answer !== answer) said.current = { answer, count: 0 }
    if (revealed <= said.current.count) return
    setHeard(answer.sentences.slice(said.current.count, revealed).map((s) => spokenText(s.text)).join(' '))
    said.current.count = revealed
  }, [state, answer, revealed])

  /**
   * The id a cited part has now (ls11, ruling 4): a regroup that landed after the answer may have taken the part away,
   * and the pane knows which part took it over. Without the pane, or for a part it still has, the id as cited.
   */
  const currentId = (id: string): string => link?.currentId?.(id) ?? id

  // A design a newer Termpolis saved since it opened: main refused a change or a yes for it (DSN Round 1, item 6). The
  // box goes off for that design from then on, and the pane is told once, so its cards lose Confirm and Edit too.
  const [newerAt, setNewerAt] = useState<string | null>(null)
  const refusedAsNewer = design && error === savedByNewerNotice()
  useEffect(() => {
    if (!refusedAsNewer || newerAt === root) return
    setNewerAt(root)
    link?.readOnly?.()
  }, [refusedAsNewer, newerAt, root, link])
  // A design a newer Termpolis saved is read-only: main refuses every change to it, so none is asked for (WP3).
  const disabled = root === '' || (viewer === null && !design) || (design && (doc?.savedByNewer === true || newerAt === root))
  const placeholder = design ? 'Change the design…' : 'Ask about this project…'
  // A disabled button gets no release, so a press in progress ends here rather than firing late.
  useEffect(() => { if (disabled) endPressRef.current() }, [disabled])
  // "Hey Lumo" (Settings, off by default): the microphone is open only while the setting is on, this map is in view and no
  // conversation runs; the light below says so. Hearing it starts a conversation, as Talk does.
  const wake = useWakeWord({
    allowed: !disabled && !hidden,
    convoIdle,
    onWake: () => { hush(); dropMic(); convo.start() },
  })
  /** Talk: begins a conversation, or ends the one running. */
  const talk = (): void => {
    if (convo.now() !== 'idle') { convo.stop(); return }
    hush()
    dropMic()
    convo.start()
  }

  return (
    <div className="flex flex-col items-center gap-2 w-full" data-testid="world-ask">
      <p className="sr-only" aria-live="polite" data-testid="world-ask-live">{heard}</p>
      {/* The one status region of the ask bar, there from the start so a screen reader reads each change (M8):
          Thinking while a question runs, else the cap's notice, else nothing. What shows below is for the eye. */}
      <ConvoBar phase={convo.phase} notice={convo.notice} wakeListening={wake.listening} onStop={() => { convo.stop(); refocus() }} />
      <p role="status" className="sr-only" data-testid="world-ask-status">{state === 'thinking' ? 'Thinking…' : micNotice ?? ''}</p>
      {state === 'thinking' && (
        <div className="flex items-center gap-2">
          <div aria-hidden="true" data-testid="world-ask-thinking" className="motion-safe:animate-pulse rounded bg-[#252526] border border-[#3c3c3c] px-3 py-1.5 text-xs text-[#9ca3af]">
            Thinking…
          </div>
          <button
            type="button"
            onClick={() => { hush(); cancel(); refocus() }}
            className="text-xs px-2 py-1 rounded border border-[#3c3c3c] bg-[#252526] text-[#d4d4d4] hover:bg-[#2a2d2e]"
          >
            Cancel
          </button>
        </div>
      )}
      {state === 'answered' && answer && (
        <WorldAnswerPanel
          answer={answer}
          cited={cited}
          revealed={revealed}
          noMemory={noMemory}
          isPart={(id) => {
            const now = currentId(id)
            return !!doc && (doc.buildings.some((b) => b.id === now) || doc.edges.some((e) => e.id === now))
          }}
          onClose={() => { hush(); dropMic(); dismiss(); refocus() }}
          onReplay={replay}
          partName={(id) => {
            const now = currentId(id)
            return doc?.buildings.find((b) => b.id === now)?.name ?? doc?.edges.find((e) => e.id === now)?.label
          }}
          onOpenPart={(id, highlight) => {
            const ids = [...new Set(highlight.map(currentId))]
            // Open the part first: opening a card moves the focus, so the highlight follows it.
            void Promise.resolve(viewer?.apply({ type: 'openCard', id: currentId(id) }))
              .then(() => (ids.length > 0 ? viewer?.apply({ type: 'highlight', ids }) : undefined))
              .catch(() => undefined)
          }}
        />
      )}
      {state === 'error' && (
        <div className="w-full rounded border border-[#3c3c3c] bg-[#252526] text-sm text-[#d4d4d4] p-3 flex items-center gap-2" role="alert">
          <span className="flex-1 min-w-0 break-words">{error}</span>
          <button type="button" onClick={retry} className="text-xs px-2 py-1 rounded border border-[#3c3c3c] hover:bg-[#2a2d2e]">Retry</button>
          <button type="button" aria-label="Close answer" onClick={() => { hush(); dropMic(); dismiss(); refocus() }} className="text-[#9ca3af] hover:text-white px-1">&times;</button>
        </div>
      )}
      {!design && text === '' && state === 'idle' && (
        <div className="flex flex-wrap justify-center gap-1.5 max-w-full" data-testid="world-ask-chips">
          {SUGGESTIONS.map((s) => (
            <button
              key={s}
              type="button"
              disabled={disabled}
              onClick={() => submit(s)}
              className="max-w-full text-xs px-2 py-1 rounded-full border border-[#3c3c3c] bg-[#252526] text-[#d4d4d4] hover:bg-[#2a2d2e] disabled:opacity-50"
            >
              {s}
            </button>
          ))}
        </div>
      )}
      {/* The field draws no ring of its own: the pane's ring goes round the row while the field or the mic has the focus (A11Y Y6, worldChrome). */}
      <div className="flex items-center gap-1.5 rounded border border-[#3c3c3c] bg-[#252526] px-2 py-1.5 w-full" data-world-ring="within" data-testid="world-ask-row">
        <input
          ref={inputRef}
          value={text}
          disabled={disabled}
          maxLength={MAX_QUESTION_CHARS}
          placeholder={placeholder}
          aria-label={placeholder}
          onChange={(e) => setText(e.target.value)}
          // Enter that ends an IME composition (isComposing, or keyCode 229 where that is missing) only picks the
          // characters; Shift+Enter does nothing (U7).
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return
            submit(text)
          }}
          className="flex-1 min-w-0 bg-transparent outline-none text-sm text-[#d4d4d4] placeholder:text-[#9ca3af] disabled:opacity-50"
        />
        {voice?.supported && (
          <button
            type="button"
            aria-label={voice.listening ? 'Stop listening' : 'Ask by voice'}
            onPointerDown={onMicDown}
            onPointerUp={onMicUp}
            onPointerCancel={endPress}
            // A mouse or touch press is handled above; a click with no pointer (Enter or Space) still toggles.
            onClick={(e) => { if (!hold || e.detail === 0) voice.toggle() }}
            disabled={disabled}
            className={`px-1.5 ${voice.listening ? 'text-[#f14c4c]' : 'text-[#9ca3af] hover:text-white'}${transcribing ? ' motion-safe:animate-pulse' : ''}`}
          >
            <i className="fa-solid fa-microphone" aria-hidden="true"></i>
          </button>
        )}
        {voice?.supported && (
          <button
            type="button"
            aria-label={convoIdle ? 'Talk with Lumopolis' : 'Stop the conversation'}
            aria-pressed={!convoIdle}
            onClick={talk}
            disabled={disabled}
            data-testid="world-ask-talk"
            className={`px-1.5 ${convoIdle ? 'text-[#9ca3af] hover:text-white' : 'rounded bg-[#37373d] text-white'} disabled:opacity-50`}
          >
            <i className="fa-solid fa-comments" aria-hidden="true"></i>
          </button>
        )}
        <button
          type="button"
          aria-label="Ask"
          disabled={disabled}
          onClick={() => submit(text)}
          className="px-1.5 text-[#9ca3af] hover:text-white disabled:opacity-50"
        >
          <i className="fa-solid fa-paper-plane" aria-hidden="true"></i>
        </button>
      </div>
      {state === 'answered' && cost && (
        <div className="max-w-full text-center text-xs leading-snug text-[#9ca3af]" data-testid="world-ask-cost">
          This answer: {formatTokens(cost.answer)} · this session: {formatTokens(cost.session)}
        </div>
      )}
      {state === 'answered' && answerer && (
        <div className="max-w-full text-center text-xs leading-snug text-[#9ca3af]" data-testid="world-ask-answerer">
          {answerer.by === 'local' ? 'Answered on this computer' : answerer.why ? `Answered by your agent: ${answerer.why}` : 'Answered by your agent'}
        </div>
      )}
      {mic.errorMsg && (
        <div role="alert" className="max-w-full text-xs text-[#f48771]">{mic.errorMsg}</div>
      )}
      {micNotice && <div aria-hidden="true" data-testid="world-ask-notice" className="max-w-full text-xs text-[#9ca3af]">{micNotice}</div>}
    </div>
  )
}
