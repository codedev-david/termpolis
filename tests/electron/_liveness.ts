// The liveness probe the real-process tests (*.process.test.ts) wait on, in one place (OF-43).
import { execFileSync } from 'child_process'
import { readFileSync } from 'fs'

/**
 * Whether `pid` is a running process. A zombie still answers kill(pid, 0) until it is reaped (macOS answers 0 for one on
 * purpose, per POSIX), but it is already dead, so its state is read first on every POSIX system: Linux from /proc, macOS
 * and the BSDs from ps. EPERM means it runs as someone else.
 */
export function isAlive(pid: number): boolean {
  if (process.platform === 'linux') {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
      if (stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3) === 'Z') return false
    } catch { /* no such process: kill() below says so */ }
  } else if (process.platform !== 'win32') {
    try {
      if (execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8', timeout: 10_000 }).trim().startsWith('Z')) return false
    } catch { /* ps exits 1 for no such process: kill() below says so */ }
  }
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}
