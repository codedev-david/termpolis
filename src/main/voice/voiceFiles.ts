// Where the natural voice's files are. They ship inside the installer (resources/models/<VOICE_DIR_NAME>, the place
// the embedder's model is found), so nothing is fetched when the app runs; in a checkout they sit in resources/models.

import * as path from 'node:path'

export const VOICE_DIR_NAME = 'piper-libritts-high'
export const VOICE_MODEL_FILE = 'en-us-libritts-high.onnx'
export const VOICE_CONFIG_FILE = 'en-us-libritts-high.onnx.json'
export const VOICE_DICT_FILE = 'cmudict.dict'

export interface VoiceFiles { modelPath: string; configPath: string; dictPath: string }

/** Threads for the model: half the computer's, between 2 and 8 (measured: 8 beats 4 on a 22-thread laptop, more adds nothing). */
export function voiceThreads(cpuCount: number): number {
  return Math.max(2, Math.min(8, Math.floor((Number.isFinite(cpuCount) ? cpuCount : 4) / 2)))
}

/** The first folder (installed, then the checkout's) that holds all three files, or null: the system voice reads instead. */
export async function resolveVoiceFiles(
  env: { resourcesPath?: string; cwd: string },
  exists: (p: string) => Promise<boolean>,
): Promise<VoiceFiles | null> {
  const dirs: string[] = []
  if (env.resourcesPath) dirs.push(path.join(env.resourcesPath, 'models', VOICE_DIR_NAME))
  dirs.push(path.join(env.cwd, 'resources', 'models', VOICE_DIR_NAME))
  for (const dir of dirs) {
    const files = {
      modelPath: path.join(dir, VOICE_MODEL_FILE),
      configPath: path.join(dir, VOICE_CONFIG_FILE),
      dictPath: path.join(dir, VOICE_DICT_FILE),
    }
    if ((await exists(files.modelPath)) && (await exists(files.configPath)) && (await exists(files.dictPath))) return files
  }
  return null
}
