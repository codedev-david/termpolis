// OF25-D0 (never lands): this process's own threads on Linux, read from /proc/self/task (never another process).
// Each row: [tid, thread name, nice, utime+stime in clock ticks]. /proc/<pid>/task/<tid>/stat after the ')' that closes
// the name: field 3 (state) is index 0, so utime (14) is index 11, stime (15) index 12, nice (19) index 16.
// Anywhere but Linux, or on any read error, it answers [] / -1 and never throws.
import * as fs from 'fs'

export type Of25Task = [number, string, number, number]

export function of25ReadTasks(): Of25Task[] {
  if (process.platform !== 'linux') return []
  const out: Of25Task[] = []
  let names: string[] = []
  try { names = fs.readdirSync('/proc/self/task') } catch { return [] }
  for (const name of names) {
    try {
      const s = fs.readFileSync(`/proc/self/task/${name}/stat`, 'utf8')
      const r = s.lastIndexOf(')')
      const comm = s.slice(s.indexOf('(') + 1, r)
      const f = s.slice(r + 2).split(' ')
      out.push([Number(name), comm, Number(f[16]), Number(f[11]) + Number(f[12])])
    } catch { /* the thread ended between the list and the read */ }
  }
  return out
}

/** The calling thread's own tid (/proc/thread-self is a link to <pid>/task/<tid>), -1 where there is none. */
export function of25SelfTid(): number {
  if (process.platform !== 'linux') return -1
  try { return Number(fs.readlinkSync('/proc/thread-self').split('/').pop()) } catch { return -1 }
}
