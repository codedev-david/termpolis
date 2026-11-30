// HOLD-C R8 option (b), the lead's condition 5: zsh-autosuggestions, the plugin that draws the rest of a line from the history after the
// cursor (POSTDISPLAY, dim), on a real PTY in a real zsh with Termpolis's integration, and the real switch engine switching a mock Claude
// Code there twice over: the buffer mark (shellIntegration.ts, ZLE's CURSOR and #BUFFER before each redraw) is zsh's word that the line
// ends at the cursor, so the suggestion no longer stops the switch. With the plugin's default config, a custom highlight style and its
// async mode. Real text after the cursor is still refused; a zsh with no buffer mark (no add-zle-hook-widget: before 5.3) still refuses
// the suggestion, as 'after-cursor-zsh'; a line-pre-redraw widget of the person's own still runs beside the mark's (condition 2).
// And powerlevel10k's way (the lead's finding (b)): gitstatus answers on a file descriptor zle watches (zle -F), and its handler calls
// `zle .reset-prompt` and `zle -R`, which can land after the switch's last key; the 'p10k' variant does exactly that after each draft.
// The plugin is a clone at a pinned commit (real-pty-shells.yml: v0.7.1, e52ee8ca), named by TERMPOLIS_ZSH_AUTOSUGGEST; where the
// workflow says it is there (TERMPOLIS_ZSH_AUTOSUGGEST_REQUIRED) and it is not, the file fails, never skips.
import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { randomUUID } from 'crypto'
import { ACCOUNT_IDS, chooserShimEnv, makeChooserHome, readMockLog, removeChooserHome, seedRegistry, setMockControl } from '../../e2e/helpers/chooserFixture'
import type { ChooserHome, MockEvent } from '../../e2e/helpers/chooserFixture'
import { RealTerminal, cleanEnv, loadPty, prependPath, shellsHere, sleep } from './_realPty'
import type { PtyModule, ShellSpec } from './_realPty'
import { accountEnv, accountLine } from '../../src/shared/agentAccounts'
import type { AgentAccount } from '../../src/shared/agentAccounts'
import { atIdleBox, runAccountSwitch as runAccountSwitchRaw } from '../../src/main/accountSwitch'
import type { AgentStartRecord, SwitchIO } from '../../src/main/accountSwitch'
import { lookForLimit, noteEnteredLine } from '../../src/main/limitLook'
import type { LiveStart } from '../../src/main/limitLook'
import { carryTranscript, findTranscript } from '../../src/main/accountCarry'
import { parseAccountsDoc } from '../../src/main/agentAccounts'
import { stopKind } from '../../src/shared/agentStatusDetector'
import { AGENT_CLAIM, arm, holderOf, proofViewOf } from './_switchTerminal'
import { promptRule } from '../../src/main/switchGate'
import { LINE_CLEAR } from '../../src/shared/accountSwitch'
import { ACCEPT_MARK_HEAD, BUF_MARK_HEAD, CONT_MARK_HEAD, PROMPT_MARK_HEAD, PROMPT_NONCE_CHARS } from '../../src/main/shellIntegration'

const runAccountSwitch: typeof runAccountSwitchRaw = (req, ctx) => runAccountSwitchRaw(req, { ...ctx, io: arm(ctx.io) })

const PLUGIN = process.env.TERMPOLIS_ZSH_AUTOSUGGEST ?? ''
const REQUIRED = process.env.TERMPOLIS_ZSH_AUTOSUGGEST_REQUIRED === '1'
const pluginFile = PLUGIN ? join(PLUGIN, 'zsh-autosuggestions.zsh') : ''
const havePlugin = pluginFile !== '' && existsSync(pluginFile)
const pty = loadPty()
const zsh: ShellSpec | undefined = pty ? shellsHere().find((s) => s.shellType === 'zsh') : undefined

const homes: ChooserHome[] = []
const terminals: RealTerminal[] = []
const scratch: string[] = []
afterEach(() => {
  for (const t of terminals.splice(0)) t.kill()
  for (const h of homes.splice(0)) removeChooserHome(h)
  for (const d of scratch.splice(0)) rmSync(d, { recursive: true, force: true })
})

const SESSION = '3f2a9c1e-5b7d-4e8f-a012-3456789abcde'
const ID = 'T'
/** What the seeded history has after each line the switch types: drawn only as a suggestion, as it is never run. */
const TAIL = ' ; echo zz-seeded-tail'

it('has the plugin wherever the workflow says it is there', () => {
  if (REQUIRED) {
    expect(zsh, 'no zsh on this machine').toBeDefined()
    expect(havePlugin, `zsh-autosuggestions is not at ${PLUGIN || '(TERMPOLIS_ZSH_AUTOSUGGEST unset)'}`).toBe(true)
  }
})

function world(): { h: ChooserHome; A: AgentAccount; B: AgentAccount } {
  const h = makeChooserHome()
  homes.push(h)
  const userData = mkdtempSync(join(tmpdir(), 'termpolis-autosuggest-userdata-'))
  scratch.push(userData)
  seedRegistry(userData, h)
  const doc = parseAccountsDoc(JSON.parse(readFileSync(join(userData, 'agent-accounts.json'), 'utf8')))
  const byId = (id: string): AgentAccount => {
    const a = doc.file.accounts.find((x) => x.id === id)
    if (!a) throw new Error(`the seeded registry lost ${id}`)
    return a
  }
  return { h, A: byId(ACCOUNT_IDS.claudeMain), B: byId(ACCOUNT_IDS.claudeSide) }
}

/** The line the switch types to start Claude Code again on `to`, resuming SESSION. */
function lineTo(to: AgentAccount): string {
  const built = accountLine('posix', accountEnv(to, 'claude'), `claude --resume ${SESSION}`)
  if ('refused' in built) throw new Error(built.refused)
  return built.line
}

type Variant = 'default' | 'style' | 'async' | 'p10k'

/** powerlevel10k's async redraw, as gitstatus drives it: once a prompt's line holds four characters, an answer is asked for that comes
 *  back 100 ms later on a file descriptor zle watches (zle -F, no -w); its handler sets the prompt's git segment and calls
 *  `zle .reset-prompt` then `zle -R`, as p10k's _p9k_reset_prompt does. So the prompt is drawn again after the switch's last key. */
const P10K_RESET = [
  'builtin setopt prompt_subst',
  "typeset -g __rp_git='' __rp_armed=0 __rp_fd=",
  "PROMPT='${__rp_git}%# '",
  'function __rp_answer { builtin local fd=$1 got; builtin read -r -u $fd got; zle -F $fd; exec {fd}<&-; __rp_git="[git:main] "; ' +
    'builtin print -rn -- a >>"$HOME/reset.log"; zle .reset-prompt; zle -R; }',
  'function __rp_ask { (( __rp_armed )) && return 0; (( ${#BUFFER} >= 4 )) || return 0; __rp_armed=1; ' +
    'exec {__rp_fd}< <(sleep 0.1; builtin print ok); zle -F $__rp_fd __rp_answer; }',
  'function __rp_new { __rp_armed=0; }',
  'builtin autoload -Uz add-zsh-hook add-zle-hook-widget',
  'add-zsh-hook precmd __rp_new',
  'builtin zle -N __rp_ask',
  'add-zle-hook-widget line-pre-redraw __rp_ask',
]

/** The marks in a stretch of filtered output, in order: each verified one by its head's letter and suffix (v prompt, c accepted,
 *  q continuation, b buffer), a voided one as 7379. */
const marksIn = (raw: string): string => [...raw.matchAll(/\x1b\](737[89]);([^\x07\x1b]*)/g)]
  .map((m) => (m[1] === '7379' ? '7379' : m[2][0] + m[2].slice(PROMPT_NONCE_CHARS))).join(' ')
/** The output since `at` (a count of t.total). */
const rawSince = (t: RealTerminal, at: number): string => t.raw.slice(Math.max(0, t.raw.length - (t.total - at)))

/** The person's ~/.zshrc: a history seeded with each line the switch will type and more after it, the plugin, and the variant's config.
 *  `userRedraw` adds a line-pre-redraw widget of the person's own, defined the plain way (zle -N), before Termpolis's file adds its own. */
function zshrc(h: ChooserHome, lines: string[], o: { variant: Variant; userRedraw?: boolean; noHookWidget?: boolean }): void {
  writeFileSync(join(h.home, '.zsh_history'), [...lines.map((l) => l + TAIL), 'echo seeded-history-line', ''].join('\n'))
  const rc = [
    'HISTFILE="$HOME/.zsh_history"; HISTSIZE=1000; SAVEHIST=1000',
    ...(o.variant === 'style' ? ["ZSH_AUTOSUGGEST_HIGHLIGHT_STYLE='fg=magenta,bold,underline'"] : []),
    ...(o.variant === 'async' ? ['ZSH_AUTOSUGGEST_USE_ASYNC=1'] : []),
    ...(o.variant === 'p10k' ? P10K_RESET : []),
    `source ${JSON.stringify(pluginFile)}`,
    ...(o.userRedraw ? ['function __user_redraw { builtin print -rn -- r >>"$HOME/redraw.log"; }', 'builtin zle -N zle-line-pre-redraw __user_redraw'] : []),
    // A zsh without add-zle-hook-widget (before 5.3) adds no buffer mark: its autoload finds this one, which adds nothing.
    ...(o.noHookWidget ? ['function add-zle-hook-widget { return 1; }'] : []),
    '',
  ]
  writeFileSync(join(h.home, '.zshrc'), rc.join('\n'))
}

async function openZsh(h: ChooserHome): Promise<RealTerminal> {
  const shim = chooserShimEnv()
  const env = prependPath(shim.TERMPOLIS_TEST_SHIM_DIR, cleanEnv({ TERMPOLIS_TEST_AGENT_HOME: h.home, HOME: h.home, USERPROFILE: h.home, TERMPOLIS_LIMIT_CHOOSER: '1' }))
  const t = new RealTerminal(pty as PtyModule, zsh!, { cwd: h.project, env })
  terminals.push(t)
  await t.until(() => t.total > 0, 30_000, 'zsh to start')
  await quiet(t)
  return t
}

async function quiet(t: RealTerminal): Promise<void> {
  let last = -1
  while (last !== t.total) {
    last = t.total
    await sleep(700)
  }
}

const debug = (t: RealTerminal): string => `${t.screen()}\n---- raw tail ----\n${JSON.stringify(t.raw.slice(-800))}\n---- trace ----\n${t.trace.slice(-50).join('\n')}`
const eventsOf = (h: ChooserHome, agent: MockEvent['agent']): MockEvent[] => readMockLog(h).filter((e) => e.agent === agent)
const running = (pid: number): boolean => {
  try { process.kill(pid, 0); return true } catch (err) { return (err as NodeJS.ErrnoException).code === 'EPERM' }
}
/** As accountsChooserE2eMock.test.ts's: the shell is alone once no mock agent started in this home still runs. */
function ioOf(t: RealTerminal, h: ChooserHome, writes: string[]): SwitchIO {
  const alone = (): boolean => !readMockLog(h).some((e) => e.event === 'start' && typeof e.pid === 'number' && running(e.pid))
  return {
    ...t.io(writes), shellAlone: async () => alone(), inputHolder: async () => holderOf(alone()), agentProof: () => proofViewOf([AGENT_CLAIM]),
    // As terminalManager's terminalShellKind says it, so a refusal names zsh's way out (afterCursorFor).
    shell: () => 'zsh' as const,
  }
}

/** Watches the screen while a switch runs: whether the seeded tail was ever drawn (the suggestion was there to be read). */
function watchTail(t: RealTerminal): { seen: () => boolean; stop: () => void } {
  let seen = false
  const timer = setInterval(() => { if (t.screen().replace(/\n/g, '').includes('zz-seeded-tail')) seen = true }, 40)
  return { seen: () => seen, stop: () => clearInterval(timer) }
}

/** Starts Claude Code on A, has it hit its limit, and returns the start. */
async function startAtLimit(t: RealTerminal, h: ChooserHome, A: AgentAccount): Promise<LiveStart> {
  const built = accountLine('posix', accountEnv(A, 'claude'), `claude --session-id ${SESSION}`)
  if ('refused' in built) throw new Error(built.refused)
  const start: LiveStart = { at: t.total, commands: [built.line], agent: 'claude', time: Date.now() }
  t.write(built.line + '\r')
  await t.until(() => atIdleBox(t.io(), ID) !== null, 30_000, 'the mock Claude Code box')
  setMockControl(h, { redrawLimit: true })
  await hitLimit(t, start, 'please hit the limit')
  return start
}

async function hitLimit(t: RealTerminal, start: LiveStart, text: string): Promise<void> {
  noteEnteredLine(t.io(), ID, start, text, t.total, Date.now())
  t.write(text + '\r')
  const end = Date.now() + 30_000
  let seen = lookForLimit(t.io(), ID, start, Date.now())
  while (stopKind(seen.status) !== 'limit' && Date.now() < end) {
    await sleep(250)
    seen = lookForLimit(t.io(), ID, start, Date.now())
  }
  expect(stopKind(seen.status), debug(t)).toBe('limit')
}

/** One switch, from `from` to `to`, carrying the transcript; what the gate typed is kept in `writes`. */
function switchTo(t: RealTerminal, h: ChooserHome, from: AgentAccount, to: AgentAccount, start: LiveStart, writes: string[], onRecord: (r: { start: AgentStartRecord }) => void) {
  const dir = (a: AgentAccount): string => join(a.profile ?? join(h.home, '.claude'), 'projects')
  return runAccountSwitch({ terminalId: ID, targetId: to.id, shellType: 'zsh' }, {
    io: ioOf(t, h, writes), target: to, agent: 'claude', source: from, start, sessionId: SESSION,
    hasTranscript: (id) => findTranscript([dir(from), dir(to)], id) !== null,
    carry: (id) => {
      const r = carryTranscript([dir(from)], dir(to), id, Date.now())
      return r.kind === 'carried' ? { carried: true, ...(r.kept ? { kept: r.kept } : {}) } : { carried: false }
    },
    newSessionId: () => randomUUID(),
    record: (r) => onRecord(r),
  })
}

describe.skipIf(!zsh || !havePlugin)('zsh-autosuggestions on a real PTY: the buffer mark lets the switch through a suggestion', () => {
  for (const variant of ['default', 'style', 'async', 'p10k'] as const) {
    it(`${variant}: two switches in a row, each typed under a suggestion from the history, both switch`, async () => {
      const { h, A, B } = world()
      zshrc(h, [lineTo(B), lineTo(A)], { variant, userRedraw: variant === 'default' })
      const t = await openZsh(h)
      const start = await startAtLimit(t, h, A)

      const tail = watchTail(t)
      const writes: string[] = []
      const switchAt = t.total
      let recorded: { start: AgentStartRecord } | null = null
      const first = await switchTo(t, h, A, B, start, writes, (r) => { recorded = r })
      tail.stop()
      expect(first, debug(t)).toMatchObject({ kind: 'switched', resumed: true, sessionId: SESSION })
      // The suggestion was on the screen as the gate typed, and its words reached no line: the line run was exactly the one typed.
      expect(tail.seen(), debug(t)).toBe(true)
      expect(writes.join(''), debug(t)).toContain(lineTo(B))
      expect(writes.join('')).not.toContain('zz-seeded-tail')
      expect(t.raw).toContain(BUF_MARK_HEAD)
      expect(t.screen()).toContain(`resumed ${SESSION.slice(0, 8)} on .claude-b`)
      // p10k: the prompt was drawn again by the async reset during the switch, and the switch went through it.
      if (variant === 'p10k') expect(rawSince(t, switchAt), marksIn(rawSince(t, switchAt))).toContain('[git:main]')

      // The second switch, back to the first account, from the session the first one resumed.
      const start2: LiveStart = { ...recorded!.start, agent: 'claude', time: Date.now() } as LiveStart
      await t.until(() => atIdleBox(t.io(), ID) !== null, 30_000, 'the resumed Claude Code box')
      await hitLimit(t, start2, 'hit it again')
      const tail2 = watchTail(t)
      const writes2: string[] = []
      const second = await switchTo(t, h, B, A, start2, writes2, () => undefined)
      tail2.stop()
      expect(second, debug(t)).toMatchObject({ kind: 'switched', resumed: true, sessionId: SESSION })
      expect(tail2.seen(), debug(t)).toBe(true)
      expect(writes2.join(''), debug(t)).toContain(lineTo(A))

      const log = eventsOf(h, 'claude')
      expect(log.filter((e) => e.event === 'start').map((e) => e.profile)).toEqual(['(default)', '.claude-b', '(default)'])
      expect(log.filter((e) => e.event === 'line').map((e) => e.text)).toEqual(['please hit the limit', '/exit', 'hit it again', '/exit'])
      expect(log.filter((e) => e.event === 'key')).toEqual([])
      // Condition 2: the person's own line-pre-redraw widget ran all along, beside the buffer mark's.
      if (variant === 'default') {
        const log2 = join(h.home, 'redraw.log')
        expect(existsSync(log2) && statSync(log2).size > 10, 'the person\'s line-pre-redraw widget never ran').toBe(true)
      }
    }, 240_000)
  }

  it('text after the cursor that is the line\'s own is still refused; a suggestion passes only on the buffer mark', async () => {
    const { h } = world()
    zshrc(h, [], { variant: 'default', userRedraw: true })
    const t = await openZsh(h)
    const io = (): SwitchIO => t.io()
    // A suggestion: 'echo seeded' with '-history-line' drawn after it, from the history.
    let at = t.total
    t.write('echo seeded')
    await quiet(t)
    expect(t.screen(), debug(t)).toContain('echo seeded-history-line')
    expect(promptRule(io(), ID, 0, 'echo seeded', at), debug(t)).toBeNull()
    // Without a mark printed since the key (typedAt past it), the same screen is refused, as before; the harness names the shell as main
    // does (HOLD-C R8 ruling 1), so the refusal is zsh's own (option (b)'s card).
    expect(promptRule(io(), ID, 0, 'echo seeded', t.total + 1), debug(t)).toBe('after-cursor-zsh')
    expect(promptRule(io(), ID, 0, 'echo seede', at), debug(t)).toBe('screen-mismatch')
    // Real text after the cursor: typed, then the cursor moved back over five of its characters (Ctrl+B, backward-char).
    t.write('\x05\x15')
    await quiet(t)
    t.write('echo real-after-text')
    await quiet(t)
    at = t.total
    t.write('\x02'.repeat(5))
    await quiet(t)
    expect(promptRule(io(), ID, 0, 'echo real-after', at), debug(t)).toBe('screen-mismatch')
    expect(promptRule(io(), ID, 0, 'echo real-after-text', at), debug(t)).toBe('screen-mismatch')
    expect(existsSync(join(h.home, 'redraw.log')), 'the person\'s line-pre-redraw widget never ran').toBe(true)
  }, 120_000)

  it('p10k\'s async reset-prompt after the draft is typed: the prompt drawn again, then the gate\'s rule on the line (finding (b))', async () => {
    const { h } = world()
    zshrc(h, [], { variant: 'p10k' })
    const t = await openZsh(h)
    const io = (): SwitchIO => ({ ...t.io(), shell: () => 'zsh' as const })
    const draft = 'echo seeded'
    const at = t.total
    t.write(draft)
    await t.until(() => existsSync(join(h.home, 'reset.log')), 10_000, 'the async reset-prompt')
    await quiet(t)
    const since = rawSince(t, at)
    // The order of the marks from the draft's first key on, for the report: what the reset printed, and where.
    const order = marksIn(since)
    console.log(`[p10k reset-prompt] marks after the draft: ${order}`)
    expect(t.screen(), debug(t)).toContain('[git:main] ')
    expect(t.screen(), debug(t)).toContain('echo seeded-history-line')
    expect(promptRule(io(), ID, 0, draft, at), `marks: ${order}\n${debug(t)}`).toBeNull()
    // Why (the lead's HOLD-C R8 P1 ruling, zsh only): the reset drew the prompt, and a prompt mark, again, and zle's redraw does not run
    // line-pre-redraw after it, so the latest buffer mark can come BEFORE that prompt mark. It still counts: it is verified, printed after
    // the draft's first key (at/after typedAt), and no accepted or continuation mark came after it. (Before P1 the rule also asked for
    // it to follow the latest prompt mark, and this read refused; a behaviour change from the ruling, not a loosening.)
    const v = since.lastIndexOf(PROMPT_MARK_HEAD)
    const b = since.lastIndexOf(BUF_MARK_HEAD)
    expect(v, `marks: ${order}`).toBeGreaterThanOrEqual(0)
    expect(b, `marks: ${order}`).toBeGreaterThanOrEqual(0)
    expect(since.slice(b + BUF_MARK_HEAD.length).startsWith(`;B;${draft.length};${draft.length}`), `marks: ${order}`).toBe(true)
    expect(since.slice(b), `marks: ${order}`).not.toContain(ACCEPT_MARK_HEAD)
    expect(since.slice(b), `marks: ${order}`).not.toContain(CONT_MARK_HEAD)
    // And bash's rule, which keeps the old condition, refuses this very output: the zsh rule is what lets it through.
    expect(promptRule({ ...io(), shell: () => 'bash' as const }, ID, 0, draft, at), `marks: ${order}`).toBe(b > v ? null : 'after-cursor')
  }, 120_000)

  it('a zsh with no buffer mark (no add-zle-hook-widget) still refuses the suggestion, as after-cursor, and types no line', async () => {
    const { h, A, B } = world()
    zshrc(h, [lineTo(B)], { variant: 'default', noHookWidget: true })
    const t = await openZsh(h)
    const start = await startAtLimit(t, h, A)
    const tail = watchTail(t)
    const writes: string[] = []
    const outcome = await switchTo(t, h, A, B, start, writes, () => undefined)
    tail.stop()
    expect(t.raw).not.toContain(BUF_MARK_HEAD)
    expect(tail.seen(), debug(t)).toBe(true)
    expect(outcome, debug(t)).toMatchObject({ refusal: 'after-cursor-zsh' })
    expect(writes.join('')).not.toContain(lineTo(B))
    expect(eventsOf(h, 'claude').filter((e) => e.event === 'start')).toHaveLength(1)
  }, 240_000)
})

// HOLD-C R8 P1 (the lead's ruling, signoff-decisions.md 'HOLD-C R8: p10k async reset-prompt'), on a real PTY in a real zsh with Termpolis's
// integration: a reset-prompt the person's config does when it likes (here on SIGUSR1, as a clock or a git segment would), with a right
// prompt so there is always text after the cursor on the row. No plugin is needed: the right prompt is what a rule must read past.
const RESET_RC = [
  'builtin setopt prompt_subst',
  "typeset -g __rp_git=''",
  "PROMPT='${__rp_git}%# '",
  "RPROMPT='[12:00]'",
  'function TRAPUSR1 { __rp_git="[git:main] "; builtin print -rn -- a >>"$HOME/reset.log"; zle && { zle .reset-prompt; zle -R; }; return 0; }',
  '',
]
/** Takes Termpolis's precmd `;B;0;0` away, as a theme that sets precmd_functions afresh would. */
const DROP_PRECMD = 'precmd_functions=(${precmd_functions:#__termpolis_line_empty})'

describe.skipIf(!zsh)('zsh reset-prompt and precmd on a real PTY (HOLD-C R8 P1): the latest verified buffer mark since the key counts', () => {
  async function open(extra: string[] = []): Promise<{ h: ChooserHome; t: RealTerminal }> {
    const { h } = world()
    writeFileSync(join(h.home, '.zshrc'), [...RESET_RC, ...extra, ''].join('\n'))
    const t = await openZsh(h)
    return { h, t }
  }
  const resets = (h: ChooserHome): number => (existsSync(join(h.home, 'reset.log')) ? statSync(join(h.home, 'reset.log')).size : 0)
  /** The reset-prompt, now: SIGUSR1 to the shell, and its redraw waited out. */
  async function reset(t: RealTerminal, h: ChooserHome): Promise<void> {
    const n = resets(h)
    process.kill(t.pid, 'SIGUSR1')
    await t.until(() => resets(h) > n, 10_000, 'the reset-prompt')
    await quiet(t)
  }
  const zio = (t: RealTerminal): SwitchIO => ({ ...t.io(), shell: () => 'zsh' as const })
  const bio = (t: RealTerminal): SwitchIO => ({ ...t.io(), shell: () => 'bash' as const })
  async function type(t: RealTerminal, text: string): Promise<void> {
    t.write(text)
    await quiet(t)
  }
  async function line(t: RealTerminal, text: string): Promise<void> {
    const at = t.total
    t.write(text + '\r')
    await t.until(() => rawSince(t, at).includes(PROMPT_MARK_HEAD), 10_000, `the prompt after ${text}`)
    await quiet(t)
  }

  it('(1) a reset-prompt after the gate\'s draft, and on the line it cleared: allowed on the mark since its key; bash refuses the same output', async () => {
    const { h, t } = await open()
    // The draft: its keys go out at `at`.
    let at = t.total
    await type(t, 'echo hi')
    await reset(t, h)
    let since = rawSince(t, at)
    expect(t.screen(), debug(t)).toContain('[git:main] ')
    // The reset's prompt mark is the latest, after the draft's buffer mark: the case P1 is about.
    expect(since.lastIndexOf(PROMPT_MARK_HEAD), `marks: ${marksIn(since)}`).toBeGreaterThan(since.lastIndexOf(BUF_MARK_HEAD))
    expect(promptRule(zio(t), ID, 0, 'echo hi', at), `marks: ${marksIn(since)}\n${debug(t)}`).toBeNull()
    expect(promptRule(bio(t), ID, 0, 'echo hi', at), `marks: ${marksIn(since)}`).toBe('after-cursor')
    // The gate's line clear, then a reset on the empty line (twice): its `;B;0;0` since the clear key counts.
    at = t.total
    await type(t, LINE_CLEAR.posix)
    await reset(t, h)
    await reset(t, h)
    since = rawSince(t, at)
    expect(since, `marks: ${marksIn(since)}`).toContain(`${BUF_MARK_HEAD};B;0;0`)
    expect(since.lastIndexOf(PROMPT_MARK_HEAD), `marks: ${marksIn(since)}`).toBeGreaterThan(since.lastIndexOf(BUF_MARK_HEAD))
    expect(promptRule(zio(t), ID, 0, '', at), `marks: ${marksIn(since)}\n${debug(t)}`).toBeNull()
    expect(promptRule(bio(t), ID, 0, '', at), `marks: ${marksIn(since)}`).toBe('after-cursor')
  }, 120_000)

  it('(2) the person\'s own draft, there before the key, then a reset-prompt: refused; the reset is never read as a buffer mark', async () => {
    const { h, t } = await open()
    await type(t, 'ls -la')
    const at = t.total
    await reset(t, h)
    const since = rawSince(t, at)
    expect(since, `marks: ${marksIn(since)}`).toContain(PROMPT_MARK_HEAD)
    expect(since, `marks: ${marksIn(since)}`).not.toContain(BUF_MARK_HEAD)
    expect(promptRule(zio(t), ID, 0, '', at), debug(t)).toBe('screen-mismatch')
    expect(promptRule(zio(t), ID, 0, 'ls -la', at), debug(t)).toBe('after-cursor-zsh')
  }, 120_000)

  it('(3) a draft, Ctrl+C, a new prompt with a right prompt: allowed on precmd\'s `;B;0;0` alone, refused once the hook is removed', async () => {
    for (const precmd of [true, false]) {
      const { t } = await open()
      if (!precmd) await line(t, DROP_PRECMD)
      await type(t, 'echo hi')
      const at = t.total
      t.write('\x03')
      await t.until(() => rawSince(t, at).includes(PROMPT_MARK_HEAD), 10_000, 'the prompt after Ctrl+C')
      await quiet(t)
      const since = rawSince(t, at)
      expect(since.includes(`${BUF_MARK_HEAD};B;0;0`), `precmd ${precmd}, marks: ${marksIn(since)}`).toBe(precmd)
      expect(promptRule(zio(t), ID, 0, '', at), `precmd ${precmd}, marks: ${marksIn(since)}\n${debug(t)}`).toBe(precmd ? null : 'after-cursor-zsh')
      for (const x of terminals.splice(0)) x.kill()
    }
  }, 120_000)

  it('(4) typeahead while a command runs: refused until zsh reads it and prints its buffer mark since the key', async () => {
    const { t } = await open()
    const enter = t.total
    t.write('sleep 3\r')
    await t.until(() => rawSince(t, enter).includes(ACCEPT_MARK_HEAD), 10_000, 'sleep 3 accepted')
    const at = t.total
    t.write('echo hi')
    await sleep(300)
    expect(rawSince(t, at), 'the prompt came back before the typeahead was checked').not.toContain(PROMPT_MARK_HEAD)
    expect(promptRule(zio(t), ID, 0, 'echo hi', at), debug(t)).not.toBeNull()
    await t.until(() => rawSince(t, at).includes(`${BUF_MARK_HEAD};B;7;7`), 15_000, 'zle reads the typeahead')
    await quiet(t)
    const since = rawSince(t, at)
    expect(promptRule(zio(t), ID, 0, 'echo hi', at), `marks: ${marksIn(since)}\n${debug(t)}`).toBeNull()
  }, 120_000)

  it('(5) a `;B;0;0` under another nonce, printed where precmd\'s was: void, so the new prompt\'s right prompt refuses', async () => {
    const forged = 'function __forged_b { builtin printf \'\\033]7378;%s;B;0;0\\007\' ' + 'e'.repeat(32) + '; }'
    const { t } = await open([forged, 'builtin autoload -Uz add-zsh-hook; add-zsh-hook precmd __forged_b'])
    await line(t, DROP_PRECMD)
    await type(t, 'echo hi')
    const at = t.total
    t.write('\x03')
    await t.until(() => rawSince(t, at).includes(PROMPT_MARK_HEAD), 10_000, 'the prompt after Ctrl+C')
    await quiet(t)
    const since = rawSince(t, at)
    expect(since, `marks: ${marksIn(since)}`).toContain('\x1b]7379;')
    expect(since, `marks: ${marksIn(since)}`).not.toContain(`${BUF_MARK_HEAD};B;0;0`)
    expect(promptRule(zio(t), ID, 0, '', at), `marks: ${marksIn(since)}\n${debug(t)}`).toBe('after-cursor-zsh')
  }, 120_000)
})
