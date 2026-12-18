// Hand control's camera, main side (WP-GESTURE). The camera is off for every page until the person turns hand control
// on from the 3D map's toolbar. This module is the only way the main-process camera flag (permissionPolicy.ts
// setGestureCamera) goes on, and it lets it on only when ALL of these hold:
//   - the asking page is the Termpolis window's own main frame (not a frame inside it, not another window);
//   - Settings ▸ Lumopolis ▸ Hand control is on (the persisted `handControl` setting);
//   - on macOS, the system's camera permission is granted (or the person grants it at the system prompt now).
// It goes off again on the renderer's own request, when the setting is turned off, when the window starts another
// navigation (a reload), when its renderer process is gone, and when the window is destroyed. The flag only gates NEW
// camera requests (the permission handlers); the renderer stops its own tracks and its worker (lib/hand/handControl.ts).
// The module never imports Electron: every Electron piece comes in as a dependency, so the tests use fakes.
import { err, ok } from './ipcResult'

export const HAND_CAMERA_CHANNEL = 'world:hand-camera'

/** Words shown to the person, plain and without blame. */
export const HAND_CAMERA_WORDS = {
  refused: 'Hand control could not start the camera from here.',
  settingOff: 'Hand control is off. Turn it on in Settings, Lumopolis, then try again.',
  osDenied: "Your computer is not letting Termpolis use the camera. Allow it in your system's camera privacy settings, then try again.",
  osFailed: 'Hand control could not check the camera permission. Try again.'
} as const

export interface HandControlDeps {
  /** The persisted Settings switch (worldSettings handControl). */
  setting: () => boolean
  /** Whether `sender` is the Termpolis window's own page (the same test the permission policy uses). */
  isAppContents: (sender: unknown) => boolean
  /** permissionPolicy.setGestureCamera. */
  setCamera: (on: boolean) => void
  /** macOS: systemPreferences.askForMediaAccess('camera'); resolves true elsewhere and when already granted. */
  askOs: () => Promise<boolean>
}

export interface HandControlIpcMain {
  handle(channel: string, listener: (event: unknown, args?: unknown) => unknown): void
}

interface InvokeEvent { sender?: unknown; senderFrame?: { parent?: unknown } | null }

/** Registers `world:hand-camera` ({ on: boolean }). Answers { success, data: { on } } or an error with plain words. */
export function registerHandControlIpc(ipc: HandControlIpcMain, deps: HandControlDeps): void {
  ipc.handle(HAND_CAMERA_CHANNEL, async (event: unknown, args?: unknown) => {
    const wantOn = !!args && typeof args === 'object' && (args as { on?: unknown }).on === true
    if (!wantOn) {
      deps.setCamera(false)
      return ok({ on: false })
    }
    // Anything but a yes leaves the flag off: a refusal never keeps an earlier grant alive.
    deps.setCamera(false)
    const e = (event ?? {}) as InvokeEvent
    if (!deps.isAppContents(e.sender) || (e.senderFrame && e.senderFrame.parent)) return err(HAND_CAMERA_WORDS.refused)
    if (!deps.setting()) return err(HAND_CAMERA_WORDS.settingOff)
    let allowed: boolean
    try {
      allowed = await deps.askOs()
    } catch {
      return err(HAND_CAMERA_WORDS.osFailed)
    }
    if (!allowed) return err(HAND_CAMERA_WORDS.osDenied)
    // The person may have turned the switch off while the system prompt was open.
    if (!deps.setting()) return err(HAND_CAMERA_WORDS.settingOff)
    deps.setCamera(true)
    return ok({ on: true })
  })
}

/** The part of a settings store this wraps. */
interface SettingsStoreLike<T extends { handControl: boolean }> {
  get(): T
  set(patch: Partial<T>): T
}

/** A settings store whose `set` turns the camera flag off the moment the handControl setting is off. */
export function withHandControlGate<S extends SettingsStoreLike<{ handControl: boolean }>>(store: S, setCamera: (on: boolean) => void): S {
  return {
    ...store,
    set(patch: Parameters<S['set']>[0]) {
      const next = store.set(patch)
      if (!next.handControl) setCamera(false)
      return next
    }
  } as S
}

/** The few webContents events used here. */
export interface HandControlWebContents {
  on(event: string, listener: (...args: unknown[]) => void): unknown
}

/** Turns the camera flag off when the window's page navigates away or goes away. */
export function dropCameraOnLeave(wc: HandControlWebContents, setCamera: (on: boolean) => void): void {
  if (typeof wc?.on !== 'function') return // like appPage.track: a window without events has nothing to listen to
  // did-start-navigation (event, url, isInPlace, isMainFrame): a main-frame navigation that is not in the same document.
  wc.on('did-start-navigation', (_event: unknown, _url: unknown, isInPlace: unknown, isMainFrame: unknown) => {
    if (isMainFrame === true && isInPlace !== true) setCamera(false)
  })
  wc.on('render-process-gone', () => setCamera(false))
  wc.on('destroyed', () => setCamera(false))
}
