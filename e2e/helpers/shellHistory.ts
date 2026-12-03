/**
 * A scratch home for a spec's shells, so PowerShell's PSReadLine history is the spec's own and never the runner user's.
 *
 * PSReadLine keeps its history at <AppData>\Microsoft\Windows\PowerShell\PSReadLine\ConsoleHost_history.txt, and Windows
 * gives a process its AppData by expanding %USERPROFILE% from that process's environment (APPDATA alone does not move it).
 * A spec that launches the app with USERPROFILE set to a scratch home therefore gives every shell the app starts a
 * history file of the spec's own: seeded here before a terminal is opened, so what PSReadLine predicts does not depend
 * on which spec ran before on the machine, and no run writes into a person's own history.
 *
 * Windows only, as the specs that already move USERPROFILE do (conversation-ingest-watermark among them): HOME is not
 * moved elsewhere, since Chromium reads it before `ready`.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'

/** The scratch home's folder name starts with this, under os.tmpdir(). */
export const SCRATCH_HOME_PREFIX = 'tp-e2e-home-'

/** PSReadLine's history file under the home `home` (Windows PowerShell 5.1 and PowerShell 7 alike: the ConsoleHost). */
export function psReadLineHistoryPath(home: string): string {
  return path.join(home, 'AppData', 'Roaming', 'Microsoft', 'Windows', 'PowerShell', 'PSReadLine', 'ConsoleHost_history.txt')
}

const same = (a: string, b: string): boolean => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()

/**
 * Throws unless `home` is a scratch home made by makeScratchHome: a folder named SCRATCH_HOME_PREFIX* directly under
 * os.tmpdir(), that is not the runner user's home, and whose history file is not the user's own.
 */
export function assertScratchHome(home: string): void {
  const h = path.resolve(home)
  if (!same(path.dirname(h), os.tmpdir()) || !path.basename(h).startsWith(SCRATCH_HOME_PREFIX)) {
    throw new Error(`not a scratch home (want ${SCRATCH_HOME_PREFIX}* directly under ${os.tmpdir()}): ${home}`)
  }
  if (same(h, os.homedir())) throw new Error(`the scratch home is the user's own home: ${home}`)
  if (same(psReadLineHistoryPath(h), psReadLineHistoryPath(os.homedir()))) {
    throw new Error(`the scratch history is the user's own history file: ${psReadLineHistoryPath(h)}`)
  }
}

/** Makes a scratch home with its AppData folders (Windows hands out a known folder only once it exists). */
export function makeScratchHome(): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), SCRATCH_HOME_PREFIX))
  assertScratchHome(home)
  for (const d of [['AppData', 'Roaming'], ['AppData', 'Local']]) fs.mkdirSync(path.join(home, ...d), { recursive: true })
  return home
}

/** Writes the history file under the scratch home `home` as exactly `lines` (oldest first) and returns its size in bytes. */
export function seedShellHistory(home: string, lines: string[]): number {
  assertScratchHome(home)
  const file = psReadLineHistoryPath(home)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, lines.map((l) => `${l}\r\n`).join(''))
  return fs.statSync(file).size
}
