// "Hey Lumo" over IPC. The page streams 80 ms frames of 16 kHz audio while its microphone is open and the setting is on;
// main hands each to the gate (manager.ts), which drops it unless the setting is on. Nothing is written or logged.
//   wake:frame  (renderer -> main)  one frame
//   wake:stop   (renderer -> main)  the microphone closed
//   wake:detected / wake:state  (main -> renderer)  the phrase was heard / the detector's state
import * as fs from 'fs'
import * as path from 'path'
import { createWakeWord, type WakeWord, type WakeState, type WakeWorkerHandle } from './wakeManager'

// Where the "Hey Lumo" models are. They ship inside the installer (resources/models/wake, copied to
// <resources>/models/wake): nothing is downloaded when the app runs. In development the repo's folder is used.
export const WAKE_MODEL_FILES: readonly string[] = ['melspectrogram.onnx', 'embedding_model.onnx', 'hey_lumo.onnx']

const complete = (dir: string): boolean => WAKE_MODEL_FILES.every((f) => fs.existsSync(path.join(dir, f)))

/** The folder holding all three models, or null when one is missing. `resources` and `cwd` are parameters for the tests. */
export function resolveWakeModelDir(resources: string | undefined = process.resourcesPath, cwd: string = process.cwd()): string | null {
  const candidates: string[] = []
  if (resources) candidates.push(path.join(resources, 'models', 'wake'))
  candidates.push(path.join(cwd, 'resources', 'models', 'wake'))
  for (const c of candidates) {
    try { if (complete(c)) return c } catch { /* next */ }
  }
  return null
}

export interface WakeIpcMain { on(channel: string, listener: (event: unknown, ...args: unknown[]) => void): unknown }
export interface WakeIpcWindow { isDestroyed(): boolean; webContents: { send(channel: string, ...args: unknown[]): void } }

export interface WakeIpcDeps {
  enabled: () => boolean
  spawn: () => WakeWorkerHandle | null
  win: () => WakeIpcWindow | null | undefined
}

/** Registers the two listeners. Returns the gate, so main can close it when the screen locks or the window hides. */
export function registerWakeIpc(ipc: WakeIpcMain, d: WakeIpcDeps): WakeWord {
  const send = (channel: string, ...args: unknown[]): void => {
    const w = d.win()
    if (w && !w.isDestroyed()) w.webContents.send(channel, ...args)
  }
  const wake = createWakeWord({
    enabled: d.enabled,
    spawn: d.spawn,
    onDetected: () => send('wake:detected'),
    onState: (s: WakeState) => send('wake:state', s),
  })
  ipc.on('wake:frame', (_e, frame) => { wake.feed(frame) })
  ipc.on('wake:stop', () => { wake.stop() })
  return wake
}
