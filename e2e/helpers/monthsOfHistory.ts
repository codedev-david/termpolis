import fs from 'fs'
import path from 'path'

export const SESSIONS = 2_132
const PROJECTS = 198
const COMMANDS = 9_090
export const LONG_TURNS = 40_000

const turn = (role: 'user' | 'assistant', text: string, cwd: string, at: number): string =>
  JSON.stringify({ type: role, sessionId: 's', cwd, timestamp: new Date(at).toISOString(), message: { role, content: role === 'user' ? text : [{ type: 'text', text }] } })

/**
 * Months of use, as big as David's own on 2026-12-22: `home`'s Claude Code sessions (SESSIONS short ones, and one of LONG_TURNS
 * turns in `project`) and `userData`'s command history. For e2e/history-freeze.spec.ts and e2e/world-everything-freeze.spec.ts.
 */
export function seedMonthsOfHistory({ home, project, userData }: { home: string; project: string; userData: string }): void {
  const now = Date.now()
  const root = path.join(home, '.claude', 'projects')
  for (let p = 0; p < PROJECTS; p++) fs.mkdirSync(path.join(root, `-work-project-${p}`), { recursive: true })
  for (let i = 0; i < SESSIONS; i++) {
    const cwd = `/work/project-${i % PROJECTS}`
    const at = now - (i + 60) * 60_000
    const file = path.join(root, `-work-project-${i % PROJECTS}`, `session-${i}.jsonl`)
    fs.writeFileSync(file, `${turn('user', `please look at item number ${i}.`, cwd, at)}\n${turn('assistant', 'Done.', cwd, at)}\n`)
    fs.utimesSync(file, at / 1000, at / 1000)
  }
  // The long one: Claude Code's folder name for the project, as the app works it out (every character but a letter or digit is "-").
  const cwd = fs.realpathSync(project)
  const dir = path.join(root, cwd.replace(/[^a-zA-Z0-9]/g, '-'))
  fs.mkdirSync(dir, { recursive: true })
  const lines = Array.from({ length: LONG_TURNS }, (_, i) => turn(i % 2 ? 'assistant' : 'user', `${i === 0 ? 'zebra crossing ' : ''}${'words of a long talk '.repeat(100)}`, cwd, now - LONG_TURNS + i))
  fs.writeFileSync(path.join(dir, 'long.jsonl'), `${lines.join('\n')}\n`)

  const history: Record<string, unknown[]> = {}
  for (let i = 0; i < COMMANDS; i++) {
    const terminalId = `old-${i % 558}`
    ;(history[terminalId] ??= []).push({ terminalId, terminalName: `Terminal ${i % 558}`, command: `echo line ${i} of the seeded history`, timestamp: now - i * 1_000 })
  }
  fs.writeFileSync(path.join(userData, 'history.json'), JSON.stringify(history))
}
