// Where the small language model sits on disk, and how many threads it gets. The model is a build-time resource
// (fetched by the packaging step, never at run time), so "not installed" is a normal answer, not a fault.

import * as path from 'node:path'
import { BRAIN_THREADS, MODEL } from '../../shared/brain/config'

export interface BrainFiles { modelPath: string }

/** The first folder (installed, then the checkout's) that holds the model file, or null: answers then come from the person's agent. */
export async function resolveBrainFiles(
  env: { resourcesPath?: string; cwd: string },
  exists: (p: string) => Promise<boolean>,
): Promise<BrainFiles | null> {
  const dirs: string[] = []
  if (env.resourcesPath) dirs.push(path.join(env.resourcesPath, 'models', 'brain', MODEL.dir))
  dirs.push(path.join(env.cwd, 'resources', 'models', 'brain', MODEL.dir))
  for (const dir of dirs) {
    const modelPath = path.join(dir, MODEL.file)
    if (await exists(modelPath)) return { modelPath }
  }
  return null
}

/** The model's threads: the configured four, fewer on a computer that has fewer. */
export function brainThreads(cpuCount: number): number {
  const n = Number.isFinite(cpuCount) ? Math.floor(cpuCount) : BRAIN_THREADS
  return Math.max(1, Math.min(BRAIN_THREADS, n))
}
