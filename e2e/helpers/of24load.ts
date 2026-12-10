/**
 * OF24-LOAD (diagnostic, not for main): does outside load CAUSE world-view test 5's slow typing on a macOS CI runner?
 *
 * OF24-PS-R3 found the slow executions on 3-core runners with more outside load and less CPU for the app. This adds a
 * known outside load: two detached `node -e "for(;;){}"` busy loops, children of the Playwright worker (so outside the
 * app's process tree; the ps sampler lists them as node(pid) among the others), started before test 5 and stopped after
 * its report. It runs only on a macOS GitHub Actions runner, or anywhere with OF24_LOAD_FORCE=1 for a local check;
 * then its lines say "(FORCED)". Stopping never throws, and the loops are also stopped if the worker exits.
 */
import { spawn } from 'child_process'

export type Of24Load = { stop: () => void }

const onCi = (): boolean => process.platform === 'darwin' && process.env.GITHUB_ACTIONS === 'true'
export const of24LoadWanted = (): boolean => onCi() || process.env.OF24_LOAD_FORCE === '1'

export function startOf24Load(count = 2): Of24Load {
  const tag = onCi() ? '' : ' (FORCED)'
  const t0 = Date.now()
  const pids: number[] = []
  for (let i = 0; i < count; i++) {
    const child = spawn(process.execPath, ['-e', 'for(;;){}'], { detached: true, stdio: 'ignore' })
    child.unref()
    if (child.pid) pids.push(child.pid)
  }
  let stopped = false
  const kill = (): number => {
    let n = 0
    for (const pid of pids) {
      try { process.kill(pid); n++ } catch { /* already gone */ }
    }
    return n
  }
  const onExit = (): void => { if (!stopped) kill() }
  process.once('exit', onExit)
  console.log(`[typing while compiling, load]${tag} started ${pids.length} of ${count} busy loops (pids ${pids.join(', ') || 'none'})`)
  return {
    stop: () => {
      if (stopped) return
      stopped = true
      process.removeListener('exit', onExit)
      const n = kill()
      console.log(`[typing while compiling, load]${tag} stopped ${n} of ${pids.length} busy loops after ${((Date.now() - t0) / 1000).toFixed(1)} s`)
    },
  }
}
