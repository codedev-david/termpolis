// Who holds a terminal's input, proven (HOLD-C R7 H7-5, R8 H8-1, H8-3, H8-7): the account switch types a key to an agent only where
// both of its bracketing answers from the OS name the same single pid, proven to be that agent, as the holder. A name the OS shows
// proves nothing (a pager, an editor, another node program). A pid is proven one of two ways, kept here per terminal as claims:
//
//   (i)  the Termpolis MCP server the agent started says so: its adapter posts the TERMPOLIS_TERMINAL_ID it inherited, the per-spawn
//        value it inherited with it (TERMPOLIS_TERMINAL_SPAWN, random for each spawn of the shell: a terminal id is not a secret), and
//        its parent's pid (mcpServer.ts POST /mcp/agent, stdio-adapter.cjs announceAgent). Main checks the value, then asks the OS
//        (announceClaim): on macOS and Linux the pid must be a descendant of the terminal's shell on its tty, and its start time is kept
//        with it (ps lstart), so a later process given the same pid is not it; on Windows, which shows no parents, the pid must have
//        joined the console since the shell was last seen alone there (the baseline), and the console as it stood then is kept.
//   (ii) the switch's own gated launch Enter, on macOS and Linux only: the shell's child that came to lead the foreground group right
//        after it, before any prompt (switchGate.ts proveLaunch, launchClaim).
//
// A claim ends at the shell's next verified prompt, at the terminal's close, and at any answer from the OS that shows its pid gone (or,
// on macOS and Linux, started at another time). Nothing here reads another process's command line.
import type { InputHolder, PsRow } from './shellAlone'

/** The environment variable a terminal's shell is spawned with its per-spawn value in (terminalManager.ts), which an announce repeats. */
export const TERMINAL_SPAWN_ENV = 'TERMPOLIS_TERMINAL_SPAWN'

/** How many claims a terminal keeps, newest last. */
export const AGENT_CLAIMS_MAX = 4

/** One proven pid: `start` its start time (macOS and Linux), `snapshot` the console as the announce found it (Windows). */
export interface AgentClaim { pid: number; start?: string; snapshot?: number[] }

/** What the gate weighs an answer against: the live claims, and (Windows) the console as it stood with the shell alone at the prompt
 *  the running command was entered at (null where none was seen there, or no command was entered since). */
export interface ProofView { claims: AgentClaim[]; baseline: number[] | null }

/** Where a terminal's proof stood as an ask of the OS began: the prompt it was at (each verified prompt mark is a new epoch), and
 *  whether a line had been accepted there yet. */
export interface ProofToken { epoch: number; accepted: boolean }

interface State {
  spawn: string | null
  epoch: number
  claims: AgentClaim[]
  /** The console seen with the shell alone at the current prompt (Windows). */
  shellSet: number[] | null
  accepted: boolean
}

/** Per terminal, from its spawn (registerSpawn) to its close (clearAgentProof): a terminal not spawned here has none, and nothing is
 *  ever kept for it. */
const states = new Map<string, State>()

const validPid = (pid: unknown): pid is number => typeof pid === 'number' && Number.isSafeInteger(pid) && pid > 0

/** A terminal's shell was spawned with `spawn` as its per-spawn value: the one an announce from it must carry. */
export function registerSpawn(id: string, spawn: string): void {
  states.set(id, { spawn, epoch: 0, claims: [], shellSet: null, accepted: false })
}

/** Whether `spawn` is the value `id`'s shell was spawned with. */
export function spawnMatches(id: string, spawn: unknown): boolean {
  const s = states.get(id)
  return !!s && s.spawn !== null && typeof spawn === 'string' && spawn.length > 0 && spawn === s.spawn
}

/** Forgets everything kept for `id`: its terminal ended. */
export function clearAgentProof(id: string): void {
  states.delete(id)
}

/** Where `id`'s proof stands now, for an ask of the OS about to begin. A terminal not spawned here gets a token no state ever matches. */
export function proofToken(id: string): ProofToken {
  const s = states.get(id)
  return s ? { epoch: s.epoch, accepted: s.accepted } : { epoch: -1, accepted: false }
}

/** The shell printed a verified prompt mark: every claim ends, and the console's baseline with them (H8-3 (d), H8-7 (d)). */
const T = (m: string): void => { try { console.log(`[proof trace] ${Date.now()} ${m}`) } catch { /* wip */ } }
export function promptSeen(id: string): void {
  const s = states.get(id)
  T(`${id} prompt epoch=${s?.epoch}`)
  if (!s) return
  s.epoch++
  s.claims = []
  s.shellSet = null
  s.accepted = false
}

/** The shell printed a verified accepted mark: a line was entered at the current prompt, and its baseline now stands (H8-7 (a)). */
export function acceptedSeen(id: string): void {
  const s = states.get(id)
  T(`${id} accepted epoch=${s?.epoch}`)
  if (s) s.accepted = true
}

/** Whether a claim's process is the one `h` shows: present, and on macOS and Linux started at the same time. */
function alive(c: AgentClaim, h: InputHolder): boolean {
  if (h.rows) {
    const row = h.rows.find((r) => r.pid === c.pid)
    return !!row && row.start !== undefined && row.start === c.start
  }
  return h.pids?.includes(c.pid) === true
}

/** Whether `h` shows the shell alone on its console (Windows), the shell `shellPid` among what is there. */
const aloneOnConsole = (h: InputHolder, shellPid: number): h is InputHolder & { pids: number[]; own: number } =>
  h.shell && !!h.pids && h.own !== undefined && h.pids.includes(shellPid) && h.pids.length <= h.own

/** An answer from the OS about `id`, asked at `token`: claims it shows gone end; on Windows, an answer with the shell alone, asked at
 *  the current prompt before a line was accepted there, is that prompt's baseline. */
export function observeHolder(id: string, token: ProofToken, h: InputHolder | null, shellPid: number): void {
  if (!h) return
  const s = states.get(id)
  if (!s) return
  if (h.rows || h.pids) s.claims = s.claims.filter((c) => alive(c, h))
  T(`${id} observe tok=${token.epoch}/${token.accepted} s=${s.epoch}/${s.accepted} shell=${h.shell} pids=${JSON.stringify(h.pids)} own=${h.own} shellPid=${shellPid}`)
  if (!h.rows && token.epoch === s.epoch && !token.accepted && aloneOnConsole(h, shellPid)) { s.shellSet = [...h.pids]; T(`${id} baseline set ${JSON.stringify(s.shellSet)}`) }
}

/** Windows (HOLD-C R8 H8-7 (e)): whether `id`'s current prompt has its reading with the shell alone and no line was accepted there yet,
 *  so a line typed now is weighed against that baseline once it is accepted. */
export function baselineReady(id: string): boolean {
  const s = states.get(id)
  return !!s && !s.accepted && s.shellSet !== null
}

/** The claims and the baseline the gate weighs `id`'s answers against. */
export function proofView(id: string): ProofView {
  const s = states.get(id)
  if (!s) return { claims: [], baseline: null }
  return { claims: s.claims.map((c) => ({ ...c, ...(c.snapshot ? { snapshot: [...c.snapshot] } : {}) })), baseline: s.accepted && s.shellSet ? [...s.shellSet] : null }
}

function addClaim(s: State, claim: AgentClaim): void {
  s.claims = [...s.claims.filter((c) => c.pid !== claim.pid), claim].slice(-AGENT_CLAIMS_MAX)
}

/** The ancestors of `pid` in `rows`, nearest first, as far as the rows go (a ppid loop ends it). */
function ancestors(rows: readonly PsRow[], pid: number): number[] {
  const out: number[] = []
  let at = rows.find((r) => r.pid === pid)
  while (at && !out.includes(at.ppid) && at.ppid !== pid) {
    out.push(at.ppid)
    const up = at.ppid
    at = rows.find((r) => r.pid === up)
  }
  return out
}

/** An adapter said `pid` is the agent in `id` (proof (i)), and `h` is the OS's answer asked at `token` since: the claim is kept where
 *  no prompt came since the ask began and the OS shows it that terminal's (macOS and Linux: a descendant of the shell `shellPid` on its
 *  tty, with a start time; Windows: on the console, absent from the baseline). True where it was kept. */
export function announceClaim(id: string, token: ProofToken, h: InputHolder | null, shellPid: number, pid: number): boolean {
  const s = states.get(id)
  T(`${id} announce pid=${pid} shellPid=${shellPid} tok=${token.epoch} s=${s?.epoch}/${s?.accepted} base=${JSON.stringify(s?.shellSet)} h=${JSON.stringify(h)}`)
  if (!s || !h || !validPid(pid) || pid === shellPid || token.epoch !== s.epoch) return false
  if (h.rows) {
    const row = h.rows.find((r) => r.pid === pid)
    if (!row || row.start === undefined || !ancestors(h.rows, pid).includes(shellPid)) return false
    addClaim(s, { pid, start: row.start })
    return true
  }
  const base = s.accepted ? s.shellSet : null
  if (!base || !h.pids || !h.pids.includes(pid) || base.includes(pid)) return false
  addClaim(s, { pid, snapshot: [...h.pids] })
  return true
}

/** The switch's launch Enter brought `h` (proof (ii), macOS and Linux): its foreground group's leader, the shell's own child, is the
 *  agent, if no prompt came since the ask began (`token`). True where it was kept. Windows shows no parents and gets none. */
export function launchClaim(id: string, token: ProofToken, h: InputHolder | null): boolean {
  const s = states.get(id)
  if (!s || !h || h.shell || !h.rows || token.epoch !== s.epoch || h.child !== true || !validPid(h.leader)) return false
  const row = h.rows.find((r) => r.pid === h.leader)
  if (!row || row.start === undefined) return false
  addClaim(s, { pid: row.pid, start: row.start })
  return true
}

/**
 * The one proven pid `h` shows holding the terminal's input, or null (H8-1, H8-7). The gate asks twice and needs both answers to name
 * the same pid.
 *
 * macOS and Linux: exactly one live claim (its row there, started at the claim's time) leads or is in the foreground group, and every
 * other process in that group is its ancestor or its descendant: nothing else in the group that could be reading the input.
 *
 * Windows: a baseline (the shell alone, at the prompt the command was entered at), exactly one live claim on the console, and nothing on
 * the console but the baseline's and what the claim's announce found there: a process that joined after the announce and is still
 * there refuses.
 */
export function provenHolder(h: InputHolder | null, view: ProofView | null | undefined): number | null {
  if (!h || h.shell || !view) return null
  if (h.rows) {
    const rows = h.rows
    if (h.fg === undefined) return null
    const group = rows.filter((r) => r.pgid === h.fg)
    const live = [...new Set(view.claims.filter((c) => alive(c, h)).map((c) => c.pid))].filter((p) => group.some((r) => r.pid === p))
    if (live.length !== 1) return null
    const pid = live[0]
    const up = ancestors(rows, pid)
    const ok = group.every((r) => r.pid === pid || up.includes(r.pid) || ancestors(rows, r.pid).includes(pid))
    return ok ? pid : null
  }
  const base = view.baseline
  if (!base || !h.pids) return null
  const pids = h.pids
  const live = [...new Set(view.claims.filter((c) => c.snapshot && pids.includes(c.pid)).map((c) => c.pid))]
  if (live.length !== 1) return null
  const claim = view.claims.filter((c) => c.pid === live[0] && c.snapshot).pop()!
  return pids.every((p) => base.includes(p) || claim.snapshot!.includes(p)) ? live[0] : null
}
