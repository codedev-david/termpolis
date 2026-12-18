// "Hey Lumo" in the page: while the setting is on, a map is in view, the window can be seen and no conversation is under
// way, the microphone is open and its sound goes to main's local detector (80 ms frames, nothing kept). Every other time
// it is closed: the setting off, the map closed, Termpolis hidden, minimised or locked, or a conversation (which has its own
// microphone). `listening` is what the "Listening for Hey Lumo" light follows: true only while the microphone really is open.
import { useEffect, useRef, useState } from 'react'
import { createWakeCapture, type WakeCapture } from '../lib/convo/wakeCapture'
import { WAKE_WORD_EVENT } from '../components/World/worldOpen'

export interface WakeWordOptions {
  /** A map is in view and asking is on (not a root-less or disabled bar). */
  allowed: boolean
  /** No conversation is under way: it has its own microphone while it is. */
  convoIdle: boolean
  /** "Hey Lumo" was heard. */
  onWake: () => void
}

/** The pane that holds the microphone: with two maps open, one listens, so two streams never mix their frames. */
let holder: object | null = null

export function useWakeWord({ allowed, convoIdle, onWake }: WakeWordOptions): { listening: boolean } {
  const [setting, setSetting] = useState(false)
  const [shown, setShown] = useState(true)
  const [visible, setVisible] = useState(() => typeof document === 'undefined' || document.visibilityState !== 'hidden')
  const [listening, setListening] = useState(false)
  const wakeRef = useRef(onWake)
  wakeRef.current = onWake
  const capture = useRef<WakeCapture | null>(null)
  const token = useRef<object>({})

  // The setting: read once, then followed live from Settings.
  useEffect(() => {
    let live = true
    window.termpolis.worldSettingsGet?.()
      ?.then((res) => { if (live && res.success) setSetting(res.data.worldWakeWord === true) })
      ?.catch(() => undefined)
    const onChange = (e: Event): void => setSetting((e as CustomEvent<boolean>).detail === true)
    window.addEventListener(WAKE_WORD_EVENT, onChange)
    return () => { live = false; window.removeEventListener(WAKE_WORD_EVENT, onChange) }
  }, [])
  // Whether anyone can see the window (main also closes its own gate on hide, minimise, lock and sleep).
  useEffect(() => window.windowControls?.onShown?.(setShown), [])
  useEffect(() => {
    const onVis = (): void => setVisible(document.visibilityState !== 'hidden')
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [])

  const active = setting && allowed && convoIdle && shown && visible
  useEffect(() => {
    if (!active) return
    const me = token.current
    if (holder !== null && holder !== me) return
    holder = me
    let live = true
    if (capture.current === null) capture.current = createWakeCapture({ send: (f) => window.termpolis.wakeFrame?.(f) })
    const cap = capture.current
    void cap.open().then((ok) => { if (live) setListening(ok) })
    const unsub = window.termpolis.onWakeDetected?.(() => { if (live) wakeRef.current() })
    return () => {
      live = false
      unsub?.()
      cap.close()
      window.termpolis.wakeStop?.()
      if (holder === me) holder = null
      setListening(false)
    }
  }, [active])

  return { listening: active && listening }
}
