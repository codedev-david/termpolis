// memoryCorrectionStore.ts
//
// Persistence for the correction overlay. The log is the on-disk truth and the in-memory
// overlay is always a replay of it (`overlayFromLog`), which is what makes a correction
// survive a restart, a resync, and a rebuild of the index it corrects.
//
// JSONL, matching the memory store it shadows: corrections have to survive the same
// cross-machine sync as the memories they annotate, and an append-only line format is
// the only shape that merges without a conflict resolver.

import { existsSync, mkdirSync, readFileSync } from 'fs'
import { offMainFiles } from './offMainFiles'
import { join } from 'path'
import {
  applyCorrection,
  revokeCorrection,
  overlayFromLog,
  emptyOverlay,
  correctionStats,
  correctionFor,
  applyOverlayToRecall,
  type Correction,
  type CorrectionOverlay,
  type CorrectionInput,
  applyOverlayToEntries,
  type RecallCandidate,
  type CorrectableEntry,
} from './memoryCorrection'
import { withoutCandidates } from './lessonSubstance'

let dir: string | null = null
let overlay: CorrectionOverlay = emptyOverlay()

function logPath(): string {
  return join(dir as string, 'memory-corrections.jsonl')
}

export function initMemoryCorrections(userDataPath: string): void {
  if (!userDataPath || typeof userDataPath !== 'string') throw new Error('initMemoryCorrections: userDataPath required')
  dir = userDataPath
  try {
    mkdirSync(dir, { recursive: true })
  } catch {
    /* degrade to in-memory */
  }
  overlay = emptyOverlay()
  try {
    if (!existsSync(logPath())) return
    const log: Correction[] = []
    for (const line of readFileSync(logPath(), 'utf8').split('\n')) {
      const trimmed = line.trim()
      if (!trimmed) continue
      try {
        log.push(JSON.parse(trimmed) as Correction)
      } catch {
        // One corrupt line must not discard every correction after it — a truncated
        // final write during a crash is the common case and costs exactly one entry.
        continue
      }
    }
    overlay = overlayFromLog(log)
  } catch {
    overlay = emptyOverlay()
  }
}

function append(correction: Correction): void {
  if (!dir) return
  try {
    void offMainFiles.append(logPath(), `${JSON.stringify(correction)}\n`).catch(() => { /* best effort */ })
  } catch {
    /* best effort; the in-memory overlay still applies this session */
  }
}

export function correctMemory(input: CorrectionInput): { ok: boolean; error?: string; correction?: Correction } {
  const result = applyCorrection(overlay, input)
  if (result.ok && result.correction) append(result.correction)
  return result
}

export function revokeMemoryCorrection(id: string): { ok: boolean; error?: string } {
  const result = revokeCorrection(overlay, id)
  if (result.ok && result.correction) append(result.correction)
  return { ok: result.ok, ...(result.error ? { error: result.error } : {}) }
}

/** Filter/annotate a ranked recall list. Called on the read path so a corrected memory
 *  stops reaching agents immediately, without waiting for a re-index.
 *
 *  Also where a lesson the substance gate stored but held back (the `candidate` tag, lessonSubstance.ts)
 *  is kept from an agent: this and applyEntryCorrections are the two doors every agent-facing read
 *  path already goes through, and that lesson needs no correction on file to be hidden. */
export function applyCorrections<T extends RecallCandidate>(candidates: T[]): ReturnType<typeof applyOverlayToRecall<T>> {
  return applyOverlayToRecall(overlay, withoutCandidates(candidates))
}

/** Same overlay, for the read paths that hand back stored memories rather than a ranking
 *  (`memory_list`, `memory_related`, `memory_graph`, `memory_pool`, `memory_anticipate`,
 *  `memory_primer`). A correction binds to the MEMORY, so every one of them has to honour
 *  it — a retracted fact reaching an agent through a different tool is the bug. Held-back
 *  lessons are dropped here for the same reason (see applyCorrections). */
export function applyEntryCorrections<T extends CorrectableEntry>(rows: T[]): ReturnType<typeof applyOverlayToEntries<T>> {
  return applyOverlayToEntries(overlay, withoutCandidates(rows))
}

export function correctionForMemory(id: string): Correction | null {
  return correctionFor(overlay, id)
}

/** Every memory with a live correction on file (retract, amend or demote). */
export function correctedMemoryIds(): string[] {
  return [...overlay.byId.keys()]
}

export function memoryCorrectionStats(): ReturnType<typeof correctionStats> {
  return correctionStats(overlay)
}

/**
 * Close the store: forget the folder and the overlay, and resolve once the corrections asked for so far are on disk.
 * A correction is appended on the thread pool (offMainFiles), so one asked for just before the close may still be in
 * flight; the close waits for it, and a caller that removes or reuses the folder after it never races that write.
 */
export function resetMemoryCorrections(): Promise<void> {
  const was = dir
  dir = null
  overlay = emptyOverlay()
  return was ? offMainFiles.idleUnder(join(was, 'memory-corrections.jsonl')) : Promise.resolve()
}
