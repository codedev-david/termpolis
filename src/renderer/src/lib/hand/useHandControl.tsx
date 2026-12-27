// Hand control in the Lumopolis pane: the toolbar toggle (`button`) and what shows over the map (`overlay`: the
// camera-on indicator with its off button, the legend, the pointing cursor, plain-words errors, and, behind a hidden flag,
// the tuning panel). One hook, so WorldView adds two lines and the controller, the camera and the worker live here.
//
// The rules it keeps:
//  - Off unless Settings ▸ Lumopolis ▸ Hand control is on (`setting`); with it off there is no toggle at all.
//  - The toggle is the person's click: never turned on by the pane, a saved view or a world opening.
//  - Anything that takes the pane away (the setting off, the map closing, the page hidden or closing) ends the camera.
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import { createHandController, IDLE_UI, type HandController, type HandUi } from './handController'
import { HAND_LEGEND, HAND_PRIVACY_COPY } from './handEvents'
import { handDebugOn } from './handDebug'
import { realHandDeps } from './handRuntime'
import type { RecognizerConfig } from './recognizer'
import { HAND_PANEL_WIDTH_PX } from '../../components/World/worldPane'

type MapViewer = { gestureMove(d: { yaw: number; pitch: number; panX: number; panY: number; dolly: number }): void; resetView(): void }

export interface UseHandControl {
  /** The toolbar toggle; undefined while the setting is off. */
  button: ReactNode
  /**
   * What is drawn over the map (indicator, legend, cursor, tuning); null while off. The panel sits `bottom` px above the
   * map's bottom edge (worldPane handPanelBottom); `brief` leaves out the how-to, where there is no room for it.
   */
  overlay: (bottom: number, brief: boolean) => ReactNode
}

const btn = 'text-xs px-2 py-1 rounded border border-[#3c3c3c] hover:bg-[#37373d] inline-flex items-center gap-1.5'
const TUNING: ReadonlyArray<{ key: keyof RecognizerConfig; step: number }> = [
  { key: 'pinchOn', step: 0.01 }, { key: 'pinchOff', step: 0.01 }, { key: 'extOn', step: 0.02 }, { key: 'extOff', step: 0.02 },
  { key: 'engageMs', step: 10 }, { key: 'dwellMs', step: 25 }, { key: 'rotateDead', step: 0.005 }, { key: 'panDead', step: 0.005 },
]

export function useHandControl(args: { setting: boolean; viewer: MapViewer | null; host: RefObject<HTMLElement | null> }): UseHandControl {
  const { setting, viewer, host } = args
  const [ui, setUi] = useState<HandUi>(IDLE_UI)
  const viewerRef = useRef(viewer)
  viewerRef.current = viewer
  const controller: HandController = useMemo(
    () => createHandController(realHandDeps({ viewer: () => viewerRef.current, host: () => host.current, onUi: setUi })),
    [host],
  )
  // The camera ends with anything that takes hand control away from the person.
  useEffect(() => { if (!setting || viewer === null) controller.stop() }, [setting, viewer, controller])
  useEffect(() => {
    const away = (): void => { controller.stop() }
    const hidden = (): void => { if (document.visibilityState === 'hidden') controller.stop() }
    document.addEventListener('visibilitychange', hidden)
    window.addEventListener('pagehide', away)
    // Minimised, hidden, locked or asleep: main says so. The page is never throttled, so it stays "visible" through all of them.
    const offShown = window.windowControls?.onShown?.((shown) => { if (!shown) away() })
    return () => {
      offShown?.()
      document.removeEventListener('visibilitychange', hidden)
      window.removeEventListener('pagehide', away)
      controller.stop()
    }
  }, [controller])

  const on = ui.status === 'on'
  const starting = ui.status === 'starting'
  const toggle = (): void => { if (ui.status === 'off') void controller.start(); else controller.stop() }
  const debug = handDebugOn()

  const button = setting ? (
    <button
      type="button"
      role="switch"
      aria-checked={on || starting}
      data-testid="world-hand"
      className={`${btn} ${on || starting ? 'bg-[#094771] text-white border-[#0078d4]' : 'text-[#cccccc]'}`}
      title={HAND_PRIVACY_COPY}
      onClick={toggle}
    >
      <i className="fa-solid fa-hand" aria-hidden="true" />
      Hand control
      {(on || starting) && <span data-testid="world-hand-dot" aria-hidden="true" style={{ width: 8, height: 8, borderRadius: 4, background: on ? '#f87171' : '#fbbf24' }} />}
      {on && <span className="sr-only">camera on</span>}
    </button>
  ) : undefined

  const overlay = (bottom: number, brief: boolean): ReactNode => !setting ? null : (
    <>
      {on && ui.cursor !== null && (
        <div style={{ display: 'contents' }} aria-hidden="true">
          <div
            data-testid="world-hand-cursor"
            style={{
              position: 'absolute', left: `${ui.cursor.x * 100}%`, top: `${ui.cursor.y * 100}%`, width: 22, height: 22, marginLeft: -11, marginTop: -11, zIndex: 3, pointerEvents: 'none',
              borderRadius: '50%', border: `2px solid ${ui.dwell > 0 ? '#fbbf24' : '#4fc1ff'}`, transform: `scale(${1 + ui.dwell * 0.5})`,
            }}
          />
        </div>
      )}
      {(on || starting || ui.error !== null) && (
        <div
          data-testid="world-hand-panel"
          data-map-panel
          className="text-xs text-[#cccccc] rounded border border-[#3c3c3c] p-2 flex flex-col gap-1"
          style={{ position: 'absolute', left: 8, bottom, zIndex: 4, background: 'rgba(37,37,38,0.92)', maxWidth: HAND_PANEL_WIDTH_PX, maxHeight: `calc(100% - ${bottom + 8}px)`, overflowY: 'auto' }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-semibold text-white" role="status">
              <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: 4, background: on ? '#f87171' : '#6b7280' }} />
              {on ? 'Camera on' : starting ? 'Starting the camera' : 'Camera off'}
            </span>
            <button type="button" data-testid="world-hand-off" className="px-1.5 py-0.5 rounded border border-[#3c3c3c] hover:bg-[#37373d]" onClick={() => controller.stop()}>
              {ui.error !== null ? 'Close' : 'Turn off'}
            </button>
          </div>
          {ui.error !== null && <p role="alert" data-testid="world-hand-error" className="text-[#fca5a5]">{ui.error}</p>}
          {on && (
            <>
              <p data-testid="world-hand-state" className="text-[#9ca3af]">
                {ui.paused ? 'Paused (fist). Show an open hand to carry on.' : ui.hands === 0 ? 'Hold a hand up to the camera.' : ui.op !== null ? `Doing: ${ui.op}` : 'Hand seen. Hold still to start.'}
              </p>
              {!brief && (
                <>
                  <ul className="m-0 p-0 list-none flex flex-col gap-0.5" data-testid="world-hand-legend">
                    {HAND_LEGEND.map((l) => <li key={l.shape}><span className="text-white">{l.shape}</span>: {l.does}</li>)}
                  </ul>
                  <p className="text-[#9ca3af]">{HAND_PRIVACY_COPY}</p>
                </>
              )}
            </>
          )}
          {on && debug && (
            <div data-testid="world-hand-debug" className="flex flex-col gap-1 border-t border-[#3c3c3c] pt-1">
              <svg width="160" height="120" viewBox="0 0 1 1" preserveAspectRatio="none" style={{ background: '#111', border: '1px solid #3c3c3c' }} aria-label="Landmarks">
                {ui.landmarks.map((hand, i) => hand.map((p, j) => <circle key={`${i}-${j}`} cx={p.x} cy={p.y} r={0.012} fill={i === 0 ? '#4fc1ff' : '#fbbf24'} />))}
              </svg>
              <div data-testid="world-hand-stats">{ui.delegate ?? '?'} · {ui.fps.toFixed(1)} fps · {ui.trackMs.toFixed(0)} ms · {ui.poses.join(', ') || 'no hand'}</div>
              <div className="grid grid-cols-2 gap-1">
                {TUNING.map((t) => (
                  <label key={t.key} className="flex items-center justify-between gap-1">{t.key}
                    <input
                      type="number"
                      step={t.step}
                      defaultValue={controller.recognizer.config[t.key] as number}
                      aria-label={t.key}
                      className="w-16 px-1 rounded border border-[#3c3c3c] bg-[#1e1e1e]"
                      onChange={(e) => { const v = e.target.valueAsNumber; if (Number.isFinite(v)) (controller.recognizer.config as unknown as Record<string, number>)[t.key] = v }}
                    />
                  </label>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </>
  )
  return { button, overlay }
}
