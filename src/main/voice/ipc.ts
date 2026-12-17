// The natural voice's IPC (main process). `ipc` is a parameter, so this module never imports Electron.
//   voice:status               → ok(VoiceStatus)   (off | starting | ready | unavailable, with a plain reason)
//   voice:warm                 → ok(VoiceStatus)   (starts the voice if it is not running; resolves when ready or failed)
//   voice:speak { id, text, voice? } → ok(boolean)  (false: not ready, the window reads with the system voice;
//                                      true: audio follows as voice:event pushes)
//   voice:stop  { id? }        → ok(true)          (the speech stops at once; no more audio for it reaches the window)
//   voice:release              → ok(true)          (the voice's process ends; it starts again on the next warm)
//   voice:event                (webContents.send)  state changes, 16-bit audio pieces, done, error
import { err, ok } from '../ipcResult'
import { parseSpeakArgs } from '../../shared/voice/protocol'
import type { VoiceClient } from './voiceClient'

export interface VoiceIpcMain {
  handle(channel: string, listener: (event: unknown, args?: unknown) => unknown): void
}

export const BAD_SPEAK_MESSAGE = 'There is nothing to say.'

export function registerVoiceIpc(ipc: VoiceIpcMain, client: VoiceClient): void {
  ipc.handle('voice:status', () => ok(client.status()))
  ipc.handle('voice:warm', async () => ok(await client.warm()))
  ipc.handle('voice:speak', (_event, args) => {
    const req = parseSpeakArgs(args)
    if (!req) return err(BAD_SPEAK_MESSAGE)
    return ok(client.speak(req.id, req.text, req.voice))
  })
  ipc.handle('voice:stop', (_event, args) => {
    const id = args && typeof args === 'object' ? (args as { id?: unknown }).id : undefined
    client.stop(typeof id === 'number' && Number.isInteger(id) ? id : undefined)
    return ok(true)
  })
  ipc.handle('voice:release', () => {
    client.release()
    return ok(true)
  })
}
