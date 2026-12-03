// Which terminals' output main pushes to the renderer as `terminal:data` events (1.54.5, plan package P9).
//
// Main used to push EVERY chunk of EVERY terminal, whether or not anything in the renderer listened: a hidden swarm
// worker, which has no pane at all, cost a structured clone, an IPC message, a context-bridge crossing for each
// mounted pane and a handler run for every chunk it printed. The renderer now says what it listens to:
//
//   terminal:subscribe    { id, epoch }    a pane for this terminal is mounted
//   terminal:subscribe    { all, epoch }   something wants EVERY terminal's output (a launch waiting for its shell to go quiet)
//   terminal:unsubscribe  { id | all, epoch }
//
// and a chunk goes out only if something listens for it. What routing never changes: the chunk is appended to the
// terminal's output buffer BEFORE this is asked (a pane that mounts later replays it; the phone pump and MCP
// read_output read the same buffer), and the output still counts as activity. A pane announces itself BEFORE it asks
// for its replay and the two messages travel in order, so output produced between the two is in the replay.
//
// FAILS OPEN, every way it can:
//   * until a renderer page has announced anything, main sends everything (a window without the new preload, a unit
//     test with no renderer at all);
//   * the first GRACE_CHUNKS chunks of a terminal nobody has announced are sent anyway (a launch's announcement that it
//     listens to everything lags the shell's first output by a round trip);
//   * `epoch` is the page's load time: a reloaded page announces under a newer one and starts from nothing, and a
//     message from the page it replaced (an older epoch, however late) is ignored. The app never reloads its own page, so
//     this only matters to a developer's Ctrl+R (a wall clock stepped back by more than the time between two loads would
//     make that reload's announcements look old: the kill switch below is the way out);
//   * a window main is not tracking is sent everything;
//   * ANY malformed announcement, and a page that announces more than MAX_LISTENED_IDS terminals at once (no real window
//     holds that many panes: such a page is broken), turns routing off for the rest of the process: the one thing that
//     must never happen is a pane that is not sent its output, so a message that cannot be understood is never guessed at;
//   * TERMPOLIS_TERMINAL_DATA_ROUTING=0 in the environment turns it off at start.

import { registerTypingTraceSource } from './typingTrace'
import { ep, epOn } from './echoPathDiag'

export interface TerminalDataTarget {
  webContents: { id?: number; send: (channel: string, ...args: unknown[]) => void }
}

export interface RoutingStats {
  /** terminal:data events handed to a window. */
  sent: number
  /** Chunks not sent because nothing listens for their terminal. */
  skipped: number
  /** Terminals a pane listens to now. */
  ids: number
  /** True while routing filters (a page announced, nothing was malformed, the kill switch is off). */
  armed: boolean
  /** True while something listens to every terminal. */
  all: boolean
  /** Terminals remembered for the grace (bounded). */
  graced: number
}

export interface TerminalDataRouting {
  /** An announcement from `sender`'s page: `on` = subscribe, otherwise unsubscribe. */
  note: (sender: number | undefined, msg: unknown, on: boolean) => void
  /** Hand a chunk to the window, if anything there listens for it. Returns whether it was sent. */
  send: (target: TerminalDataTarget | null | undefined, id: string, data: string, end?: number) => boolean
  stats: () => RoutingStats
  /** Forget every announcement (and any malformed one): back to sending everything. */
  reset: () => void
}

/** A terminal id is a uuid or a short name; anything longer is not one. */
const MAX_ID_LENGTH = 512

/** More terminals than this announced at once and routing gives up (see above). The app caps its own terminals far below it. */
export const MAX_LISTENED_IDS = 4096

/**
 * The first chunks of a terminal nothing has announced are sent anyway. A launch subscribes to every terminal a moment after
 * the shell it started begins to speak, and main reads that announcement a round trip later (longer while main is busy): the
 * shell's first output (a cmd.exe banner and prompt come in one chunk within milliseconds of the spawn) must not fall into
 * that gap, or the launch waits out its 4 s ceiling instead of seeing the shell go quiet. 64 chunks cover any shell's
 * start-up; after them a swarm worker nobody watches costs the renderer nothing.
 */
export const GRACE_CHUNKS = 64
/** Terminals remembered for the grace; the oldest are forgotten (they would only get their 64 chunks again). */
const MAX_GRACED_IDS = 1024

interface Listening {
  epoch: number
  sender: number | undefined
  ids: Set<string>
  all: boolean
}

interface Announcement {
  epoch: number
  id: string | null
  all: boolean
}

function parse(msg: unknown): Announcement | null {
  if (typeof msg !== 'object' || msg === null) return null
  const { id, all, epoch } = msg as { id?: unknown; all?: unknown; epoch?: unknown }
  if (typeof epoch !== 'number' || !Number.isFinite(epoch)) return null
  if (all === true && id === undefined) return { epoch, id: null, all: true }
  if (typeof id === 'string' && id.length > 0 && id.length <= MAX_ID_LENGTH && all === undefined) return { epoch, id, all: false }
  return null
}

export function createTerminalDataRouting(opts: { enabled?: boolean } = {}): TerminalDataRouting {
  const enabled = opts.enabled !== false
  let listening: Listening | null = null
  let poisoned = false
  let sent = 0
  let skipped = 0
  /** Grace chunks used per terminal; GRACE_CHUNKS means used up (an announced id is marked so). Insertion order = recency of update. */
  const graced = new Map<string, number>()

  const wants = (sender: number | undefined, id: string): boolean => {
    if (!enabled || poisoned || listening === null) return true
    if (listening.sender !== sender) return true
    return listening.all || listening.ids.has(id)
  }

  /** Record how much of a terminal's grace is used, and forget the terminal that was updated longest ago past the bound. */
  const remember = (id: string, used: number): void => {
    graced.delete(id)
    graced.set(id, used)
    if (graced.size > MAX_GRACED_IDS) graced.delete(graced.keys().next().value as string)
  }

  /** Spend one of the terminal's grace chunks, if it has any left. */
  const spendGrace = (id: string): boolean => {
    const used = graced.get(id) ?? 0
    if (used >= GRACE_CHUNKS) return false
    remember(id, used + 1)
    return true
  }

  /** ECHOPATH-1 only (called under epOn()): the router's state for terminal `id`, as one short string. */
  const epState = (id: string): string =>
    `armed=${enabled && !poisoned && listening !== null ? 1 : 0} sub=${listening?.ids.has(id) ? 1 : 0} all=${listening?.all ? 1 : 0}` +
    ` grace=${graced.get(id) ?? 0} epoch=${listening?.epoch ?? -1} ids=${listening?.ids.size ?? 0}`

  const noteInner = (sender: number | undefined, msg: unknown, on: boolean): void => {
      if (!enabled || poisoned) return
      const a = parse(msg)
      if (a === null) {
        poisoned = true
        listening = null
        return
      }
      if (listening === null || listening.sender !== sender || a.epoch > listening.epoch) {
        // Only a subscribe starts tracking: an unsubscribe from a page nobody tracks (the old page's cleanup, after the
        // new page announced and was then forgotten) must not arm a router with nothing in it.
        if (!on) return
        listening = { epoch: a.epoch, sender, ids: new Set(), all: false }
      } else if (a.epoch < listening.epoch) {
        return // the page that was replaced
      }
      if (a.all) {
        listening.all = on
      } else {
        const id = a.id as string
        // A terminal the page has spoken of has no grace left: it is listened to, or it was and is not any more.
        remember(id, GRACE_CHUNKS)
        if (on) listening.ids.add(id)
        else listening.ids.delete(id)
        if (listening.ids.size > MAX_LISTENED_IDS) {
          poisoned = true
          listening = null
        }
      }
  }

  return {
    note(sender, msg, on) {
      noteInner(sender, msg, on)
      if (epOn()) {
        const m = (typeof msg === 'object' && msg !== null ? msg : {}) as { id?: unknown; all?: unknown; epoch?: unknown }
        const id = typeof m.id === 'string' ? m.id : m.all === true ? '*' : '?'
        ep(on ? 'sub' : 'unsub', id, null, -1, `sender=${String(sender)} msgEpoch=${String(m.epoch)} ` + epState(id))
      }
    },
    send(target, id, data, end) {
      if (!target) return false
      const { webContents } = target
      const want = wants(webContents.id, id)
      if (!want && !spendGrace(id)) {
        skipped++
        if (epOn()) ep('2', id, data, end ?? -1, 'skipped ' + epState(id))
        return false
      }
      webContents.send('terminal:data', id, data, end)
      sent++
      if (epOn()) ep('2', id, data, end ?? -1, (want ? 'sent ' : 'sent-grace ') + epState(id))
      return true
    },
    stats: () => ({
      sent,
      skipped,
      ids: listening?.ids.size ?? 0,
      armed: enabled && !poisoned && listening !== null,
      all: listening?.all ?? false,
      graced: graced.size,
    }),
    reset() {
      listening = null
      poisoned = false
      graced.clear()
    },
  }
}

/** The process-wide router every PTY pump sends through. */
export const terminalDataRouting: TerminalDataRouting = createTerminalDataRouting({
  enabled: process.env.TERMPOLIS_TERMINAL_DATA_ROUTING !== '0',
})

/** A PTY chunk, to the window, if anything in it listens for the terminal. Same arguments the direct send had. */
export function sendTerminalData(
  target: TerminalDataTarget | null | undefined,
  id: string,
  data: string,
  end?: number,
): boolean {
  return terminalDataRouting.send(target, id, data, end)
}

type AnnouncementHandler = (event: { sender?: { id?: number } } | undefined, msg: unknown) => void

export function registerTerminalDataRouting(
  ipc: { on: (channel: string, listener: AnnouncementHandler) => unknown },
  routing: TerminalDataRouting = terminalDataRouting,
): void {
  ipc.on('terminal:subscribe', (e, msg) => routing.note(e?.sender?.id, msg, true))
  ipc.on('terminal:unsubscribe', (e, msg) => routing.note(e?.sender?.id, msg, false))
  // The typing trace (and the diagnostics that carry it) shows what routing did, in numbers only: how many chunks were pushed to
  // the renderer and how many were not, since start; whether it is filtering (armed) and how many terminals a pane listens to.
  registerTypingTraceSource('terminalData', () => {
    const s = routing.stats()
    return { sent: s.sent, skipped: s.skipped, ids: s.ids, armed: s.armed ? 1 : 0, all: s.all ? 1 : 0, graced: s.graced }
  })
}
