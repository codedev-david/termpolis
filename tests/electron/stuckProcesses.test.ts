/**
 * The stuck-process engine behind Settings ▸ Processes. Everything here runs on built snapshots
 * and fake runners, and nothing is ever signalled for real: the kill tests inject `kill`, or
 * stub `process.kill`. The last two tests scan this machine read-only.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  classifyProcesses,
  classifyStuckProcesses,
  cutCommandLine,
  displayCommand,
  killStuckProcesses,
  normalizeKillTargets,
  parseClock,
  parseLsof,
  parseMsysPs,
  parseNetstat,
  parsePosixProcesses,
  parseSs,
  parseWindowsList,
  parseWindowsProcesses,
  scanStuckProcesses,
  takeProcessSnapshot,
  tokenizeCommand,
  unreadRowsWarning,
  windowsScanScript,
  procStates,
  AGENT_PGREP_PATTERN,
  BASIC_KILL_REFUSED,
  END_MARKER,
  GIT_NAMES,
  INCOMPLETE_KILL_REFUSED,
  INCOMPLETE_WARNING,
  CEILING_WARNING,
  ROW_LIST_MARKER,
  SCAN_CANCELLED,
  START_UNKNOWN_KILL_REFUSED,
  TIMED_OUT_PARTIAL_WARNING,
  type ProcRecord,
  type ProcSnapshot,
  type StuckClassification,
  type StuckRow,
  type StuckRunner,
} from '../../src/main/stuckProcesses'
import type { ProcOutcome } from '../../src/main/procClient'
import type { ProcOptions } from '../../src/main/procHost'

const NOW = Date.UTC(2026, 8, 25, 12)
const MIN = 60_000
const SELF = 100
const SELF_MISSING = 'Termpolis could not find itself in the process list, so nothing was flagged.'
const PORTS_UNKNOWN = 'Could not read which processes are listening on ports, so nothing was marked stuck.'
const MSYS_UNKNOWN = 'Could not confirm which Git Bash processes lost their parent, so none of those were marked orphaned.'
const MANAGED_UNKNOWN = 'Could not confirm which processes launchd or systemd started, so none of those were marked orphaned.'

function proc(pid: number, over: Partial<ProcRecord> = {}): ProcRecord {
  return { pid, ppid: 0, name: 'x', cmd: '', created: NOW - 60 * MIN, cpuSec: 0, memBytes: 0, suspended: false, scope: 1, ...over }
}

/** Explorer → Termpolis → its renderer: the part of the tree that is never listed. */
function base(): ProcRecord[] {
  return [
    proc(10, { name: 'explorer', ppid: 5, cmd: 'C:\\Windows\\Explorer.EXE', created: NOW - 600 * MIN }),
    proc(SELF, { name: 'termpolis', ppid: 10, cmd: '"C:\\Program Files\\Termpolis\\Termpolis.exe"', created: NOW - 120 * MIN }),
    proc(101, { name: 'termpolis', ppid: SELF, cmd: '"C:\\Program Files\\Termpolis\\Termpolis.exe" --type=renderer', created: NOW - 119 * MIN }),
  ]
}

/** An unrelated app the user started: a live, valid parent that is not Termpolis. */
function code(): ProcRecord {
  return proc(20, { name: 'code', ppid: 10, cmd: '"C:\\Users\\Dev\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe"', created: NOW - 300 * MIN })
}

const GB = String.raw`C:\Program Files\Git\usr\bin`

/** A live `bash -c "sleep 999 | cat"` under VS Code whose `sleep` has lost its Windows parent. */
function pipeline(): ProcRecord[] {
  return [
    code(),
    proc(300, { name: 'bash', ppid: 20, cmd: `"${GB}\\bash.exe" -c "sleep 999 | cat"`, created: NOW - 20 * MIN }),
    // MSYS runs a program with a new Windows process; the one that started sleep (301) has exited.
    proc(302, { name: 'sleep', ppid: 301, cmd: `"${GB}\\sleep.exe" 999`, created: NOW - 20 * MIN + 500 }),
  ]
}

function snap(procs: ProcRecord[], over: Partial<ProcSnapshot> = {}): ProcSnapshot {
  return { procs, listening: new Map(), takenAt: NOW, platform: 'win32', warnings: [], ...over }
}

function classify(procs: ProcRecord[], over: Partial<ProcSnapshot> = {}, homeDir?: string): StuckClassification {
  return classifyProcesses(snap(procs, over), homeDir === undefined ? { selfPid: SELF } : { selfPid: SELF, homeDir })
}

const pids = (cls: StuckClassification): number[] => cls.rows.map((r) => r.pid)

function row(cls: StuckClassification, pid: number): StuckRow {
  const r = cls.rows.find((x) => x.pid === pid)
  if (!r) throw new Error(`no row for pid ${pid}; rows: ${pids(cls).join(', ')}`)
  return r
}

/** Claude Code's Bash tool on Windows, as the OS reports the command line. */
const BASH_TOOL = String.raw`"C:\Program Files\Git\bin\bash.exe" -c -l "source C:/Users/Dev/.claude/shell-snapshots/snapshot-bash-1.sh && eval 'sleep 999 && echo \"done\"' < /dev/null && pwd -P >| /tmp/claude-ab12-cwd"`

afterEach(() => {
  vi.restoreAllMocks()
})

describe('tokenizeCommand', () => {
  it('splits a command line the way CreateProcess would', () => {
    expect(tokenizeCommand('')).toEqual([])
    expect(tokenizeCommand('  git \t status  ')).toEqual(['git', 'status'])
    expect(tokenizeCommand('"C:\\Program Files\\Git\\bin\\git.exe" status')).toEqual(['C:\\Program Files\\Git\\bin\\git.exe', 'status'])
    expect(tokenizeCommand('a "" b')).toEqual(['a', '', 'b'])
    expect(tokenizeCommand('x "a b"c')).toEqual(['x', 'a bc'])
    // An escaped quote is a literal quote: it neither opens nor closes a quoted run.
    expect(tokenizeCommand('bash -c \\"echo hi\\"')).toEqual(['bash', '-c', '"echo', 'hi"'])
    expect(tokenizeCommand('a\\b')).toEqual(['a\\b'])
  })
})

describe('displayCommand', () => {
  it("shows the command an agent's Bash tool ran, not the harness around it", () => {
    expect(displayCommand(BASH_TOOL)).toBe('sleep 999 && echo "done"')
    // Claude writes a single quote inside the eval word as '"'"' — on Windows as '\"'\"'.
    const quoted = String.raw`bash -c -l "eval 'echo '\"'\"'hi there'\"'\"'' < /dev/null && pwd -P"`
    expect(displayCommand(quoted)).toBe("echo 'hi there'")
  })

  it('reads the eval word with shell quoting rules', () => {
    // Inside double quotes a backslash only escapes " \ $ and `.
    expect(displayCommand('sh -c eval "echo \\$HOME \\\\ \\`x\\` \\n" && pwd -P')).toBe('echo $HOME \\ `x` \\n')
    // Unquoted, a backslash escapes the next character.
    expect(displayCommand(`bash -c "eval 'ls'\\ -la && pwd -P"`)).toBe('ls -la')
    // An operator ends the word, and the harness tail may follow it without a space.
    expect(displayCommand(`bash -c "eval 'a'&& pwd -P"`)).toBe('a')
    // The user's own eval, inside the harness's, is part of the command.
    expect(displayCommand(String.raw`bash -c -l "eval 'eval '\"'\"'x'\"'\"'' < /dev/null && pwd -P"`)).toBe("eval 'x'")
  })

  it("unwraps an eval only when the Bash tool's tail follows it, with or without the stdin redirect", () => {
    expect(displayCommand(`bash -c -l "eval 'git status' && pwd -P >| /tmp/claude-1-cwd"`)).toBe('git status')
    expect(displayCommand(String.raw`bash -c -l "eval 'git status' \< /dev/null && pwd -P"`)).toBe('git status')
    // The first eval is not the harness's; the one the tail follows is.
    expect(displayCommand(`bash -c "eval 'a'; x && eval 'b' && pwd -P"`)).toBe('b')
  })

  it('shows the whole command line for an eval the harness did not wrap', () => {
    for (const cmd of [
      // Showing only the eval would hide the rm.
      `bash -c "rm -rf ~/work; eval 'echo hi'"`,
      `node --eval "console.log(1)"`,
      `zsh -lc 'eval "$(/opt/homebrew/bin/brew shellenv)"; brew update'`,
      `git commit -m "docs: explain eval 'x' in the README"`,
      // An unterminated quote swallows the rest, so no tail can follow it.
      `bash -c "eval 'echo hi && pwd -P`,
    ]) {
      expect(displayCommand(cmd)).toBe(cmd)
    }
  })

  it('keeps the whole command line when there is no quoted eval word to show', () => {
    expect(displayCommand(`bash -c "eval '' && pwd -P"`)).toBe(`bash -c "eval '' && pwd -P"`)
    // Whitespace is still collapsed in the command line it falls back to.
    expect(displayCommand(`bash -c "eval '   ' && pwd -P"`)).toBe(`bash -c "eval ' ' && pwd -P"`)
    expect(displayCommand("bash -c 'eval x && pwd -P'")).toBe("bash -c 'eval x && pwd -P'")
    expect(displayCommand("evaluate 'x' && pwd -P")).toBe("evaluate 'x' && pwd -P")
  })

  it('masks secrets that command lines carry', () => {
    expect(displayCommand('git clone https://user:hunter2pass@github.com/org/repo.git')).toBe(
      'git clone https://user:<redacted>@github.com/org/repo.git',
    )
    expect(displayCommand('MY_API_KEY=abc123 node x.js')).toBe('MY_API_KEY=<redacted> node x.js')
    expect(displayCommand('gh auth login --token abc123')).toBe('gh auth login --token <redacted>')
    expect(displayCommand('tool --api-key=xyz')).toBe('tool --api-key=<redacted>')
    expect(displayCommand('app --github-token s3cr3tvalue')).toBe('app --github-token <redacted>')
    expect(displayCommand('curl -H "Authorization: Basic dXNlcjpwYXNz=="')).toBe('curl -H "Authorization: Basic <redacted>"')
  })

  it('masks a quoted secret whole, where the shared log redaction alone would stop at its first space', () => {
    for (const [input, expected] of [
      [`bash -c "export SECRET='correct horse battery staple' && ./deploy.sh"`, 'bash -c "export SECRET=<redacted> && ./deploy.sh"'],
      ["PASSWORD='hunter22 is my pw' ./run.sh", 'PASSWORD=<redacted> ./run.sh'],
      ["mysqldump --password='tangerine cat 42'", 'mysqldump --password=<redacted>'],
      ["export TOKEN='abcdefgh ijkl mnop'", 'export TOKEN=<redacted>'],
      ["API_KEY='abcdefgh ijkl mnop' node x.js", 'API_KEY=<redacted> node x.js'],
    ]) {
      expect(displayCommand(input), input).toBe(expected)
    }
  })

  // Values stay under the 8 characters the shared log redaction needs, so these prove the
  // command-line rules themselves. Token shapes are built, never written out: a literal
  // token-shaped string in a test trips push protection.
  it.each([
    // URL credentials: the password of user:password, or a token used as the whole user part.
    ['git clone https://user:hunter2@github.com/o/r.git', 'git clone https://user:<redacted>@github.com/o/r.git'],
    [`git clone https://${'a'.repeat(24)}@github.com/o/r.git`, 'git clone https://<redacted>@github.com/o/r.git'],
    // Secret-named variables, quoted or not.
    [
      'DB_PASS=hunter2 GIT_AUTH=x2 MYSQL_PWD=pw AWS_ACCESS_KEY_ID=id1 SSHPASS=pw ./run',
      'DB_PASS=<redacted> GIT_AUTH=<redacted> MYSQL_PWD=<redacted> AWS_ACCESS_KEY_ID=<redacted> SSHPASS=<redacted> ./run',
    ],
    [`MY_TOKEN="a b c" CLIENT_SECRET='x y' node x.js`, 'MY_TOKEN=<redacted> CLIENT_SECRET=<redacted> node x.js'],
    // Secret-named flags, quoted, and the \"…\" form inside a quoted Windows argument.
    [
      'tool --password "hunter 2" --db-password=pw --passphrase x --secret y',
      'tool --password <redacted> --db-password=<redacted> --passphrase <redacted> --secret <redacted>',
    ],
    [String.raw`bash -c "tool --password \"hunter 2\" -v"`, String.raw`bash -c "tool --password <redacted> -v"`],
    // A command line the scanner cut mid-quote still loses the secret.
    ['tool --password "hunter', 'tool --password <redacted>'],
    ["tool --password 'hunter", 'tool --password <redacted>'],
    [String.raw`bash -c "tool --password \"hunter`, String.raw`bash -c "tool --password <redacted>`],
    // Per-tool password flags: attached for mysql (a bare -p prompts), spaced or not for the rest.
    ['mysql -u root -phunter2 db', 'mysql -u root -p<redacted> db'],
    ['sshpass -p hunter2 ssh host', 'sshpass -p <redacted> ssh host'],
    ['docker login -u bob -p hunter2 ghcr.io', 'docker login -u bob -p <redacted> ghcr.io'],
    ['redis-cli -h h -a hunter2 ping', 'redis-cli -h h -a <redacted> ping'],
    ['curl -b "sid=abc; t=1" https://x.io', 'curl -b <redacted> https://x.io'],
    // curl -u user:password keeps the user, however it is quoted.
    ['curl -u admin:hunter2 https://x.io', 'curl -u admin:<redacted> https://x.io'],
    ['curl --user "admin:hunter 2" https://x.io', 'curl --user "admin:<redacted>" https://x.io'],
    [String.raw`bash -c "curl -U \"admin:pw\" x"`, String.raw`bash -c "curl -U \"admin:<redacted>\" x"`],
    // Auth headers and cookies, in a quoted header or bare.
    ['curl -H "Authorization: Bearer abc.def"', 'curl -H "Authorization: Bearer <redacted>"'],
    ['curl -H "Cookie: sid=abc; theme=dark" x', 'curl -H "Cookie: <redacted>" x'],
    ['http x Cookie:sid=abc;t=1 y', 'http x Cookie:<redacted> y'],
    ['aws configure set aws_secret_access_key abc123', 'aws configure set aws_secret_access_key <redacted>'],
    // Signed URLs and OAuth callbacks keep everything but the secret.
    ['curl "https://api.x.io/v1?access_token=abc123&page=2"', 'curl "https://api.x.io/v1?access_token=<redacted>&page=2"'],
    ['az x "https://a.blob.core.windows.net/c?sv=1&sig=abc%2F&se=2"', 'az x "https://a.blob.core.windows.net/c?sv=1&sig=<redacted>&se=2"'],
    ['open "http://localhost:1/cb?code=abc&state=s"', 'open "http://localhost:1/cb?code=<redacted>&state=s"'],
    // A webhook URL is the secret.
    ['curl -X POST https://hooks.slack.com/services/T0/B0/xyz', 'curl -X POST https://hooks.slack.com/services/<redacted>'],
    ['curl https://discord.com/api/webhooks/1/abc', 'curl https://discord.com/api/webhooks/<redacted>'],
    // Tokens recognisable by shape alone.
    [
      `t github_pat_${'a'.repeat(22)} glpat-${'a'.repeat(20)} xoxb-${'1'.repeat(10)} npm_${'a'.repeat(36)} pypi-${'a'.repeat(50)} hf_${'a'.repeat(30)}`,
      't <redacted-token> <redacted-token> <redacted-token> <redacted-token> <redacted-token> <redacted-token>',
    ],
    [
      `t eyJ${'a'.repeat(8)}.${'b'.repeat(8)}.${'c'.repeat(8)} AIza${'a'.repeat(35)} AKIA${'A'.repeat(16)}`,
      't <redacted-token> <redacted-key> <redacted-key>',
    ],
    // Secret fields in inline JSON, including the \"…\" form inside a quoted Windows argument.
    [`curl -d '{"user":"bob","password":"hunter2"}' x`, `curl -d '{"user":"bob","password":"<redacted>"}' x`],
    [String.raw`bash -c "curl -d {\"api_key\": \"k1\", \"n\": 1}"`, String.raw`bash -c "curl -d {\"api_key\": \"<redacted>\", \"n\": 1}"`],
  ])('masks %s', (input, expected) => {
    expect(displayCommand(input)).toBe(expected)
  })

  it('leaves what only looks like a secret alone', () => {
    for (const cmd of [
      'git commit --author="Jane Doe <jane@example.com>" -m wip',
      'OAUTH_DONE=1;rm -f x',
      'BYPASS_CACHE=1 PWD=/home/dev KEY=a npm test',
      'llm --max-tokens=4096 --max-tokens 10',
      'TOKENIZERS_PARALLELISM=false GIT_AUTHOR_NAME=x python train.py',
      'git checkout -b feature',
      'pg_dump --password-file x',
      'tool --no-password --verbose',
      'mysql -p db',
      'git clone https://bob@github.com/o/r.git',
    ]) {
      expect(displayCommand(cmd)).toBe(cmd)
    }
  })

  it('shortens the home directory to ~ in every spelling, and only at a path boundary', () => {
    const home = 'C:\\Users\\Dev'
    expect(displayCommand('"C:\\Users\\Dev\\AppData\\x.exe" --cfg C:/Users/Dev/.cfg /c/Users/Dev/bin/tool c:\\users\\dev\\lower', home)).toBe(
      '"~\\AppData\\x.exe" --cfg ~/.cfg ~/bin/tool ~\\lower',
    )
    expect(displayCommand('cd C:\\Users\\Dev', home)).toBe('cd ~')
    expect(displayCommand("type 'C:\\Users\\Dev'", home)).toBe("type '~'")
    expect(displayCommand('dir C:\\Users\\Developer\\x', home)).toBe('dir C:\\Users\\Developer\\x')
    // Characters that mean something in a regex are matched literally.
    expect(displayCommand('C:\\Users\\A.B (x)\\file C:\\Users\\AxB (x)\\file', 'C:\\Users\\A.B (x)')).toBe('~\\file C:\\Users\\AxB (x)\\file')
    expect(displayCommand('cat /home/dev/.bashrc /home/developer/x', '/home/dev')).toBe('cat ~/.bashrc /home/developer/x')
    expect(displayCommand('cat /home/dev/.bashrc', '/home/dev/')).toBe('cat ~/.bashrc')
    expect(displayCommand('ls /tmp', '/')).toBe('ls /tmp')
    expect(displayCommand('ls /tmp', '')).toBe('ls /tmp')
  })

  it('collapses whitespace and caps the length', () => {
    expect(displayCommand('  git \t status \n ')).toBe('git status')
    const long = displayCommand('word '.repeat(300))
    expect(long).toHaveLength(1001)
    expect(long.endsWith('…')).toBe(true)
    expect(displayCommand('x'.repeat(1000))).toBe('x'.repeat(1000))
    expect(displayCommand('x'.repeat(1001))).toBe(`${'x'.repeat(1000)}…`)
  })

  it('reads at most 4,000 characters of a command line, so masking stays cheap however long one gets', () => {
    expect(displayCommand(`echo${' '.repeat(5_000)}tail`)).toBe('echo')
    // Near the 32,767-character Windows limit, where open-ended gaps in a pattern backtrack for minutes.
    const started = performance.now()
    displayCommand('docker login '.repeat(2_500))
    expect(performance.now() - started).toBeLessThan(1_000)
  })

  it('drops the word a 4,000-character cut splits, since part of a secret is too short for any pattern', () => {
    const token = `ghp_${'a'.repeat(36)}`
    // The cut keeps ghp_ and 12 more characters, under the 20 the GitHub-token pattern needs.
    const long = `echo${' '.repeat(3_980)}${token} done`
    expect(displayCommand(long)).toBe('echo')
    // The OS readers cut at the same length, so a command line exactly that long counts as cut.
    expect(displayCommand(long.slice(0, 4_000))).toBe('echo')
    // A word the cut does not split stays.
    expect(displayCommand(`echo${' '.repeat(3_980)}ok ${token}`)).toBe('echo ok')
  })

  // How Claude Code's Bash tool wraps a command: a version-dependent head, the eval word, a tail.
  const HEAD_WIN = String.raw`"C:\Program Files\Git\bin\bash.exe" -c -l "source C:/Users/Dev/.claude/shell-snapshots/snapshot-bash-1.sh && eval '`
  const HEAD_NEW = String.raw`"C:\Program Files\Git\bin\bash.exe" -c -l "{ \builtin unalias -- 'unsetenv'; } 2>/dev/null || true && eval '`
  const HEAD_LNX = `/bin/bash -c -l source /home/dev/.claude/shell-snapshots/snapshot-bash-1.sh && eval '`
  const TAIL_WIN = `' < /dev/null && pwd -P >| /tmp/claude-ab12-cwd"`
  const TAIL_LNX = `' < /dev/null && pwd -P >| /tmp/claude-1-cwd`
  // A single quote inside the eval word: '"'"' (on Windows '\"'\"'), or '\'' from older versions.
  const WQ = String.raw`'\"'\"'`
  const LQ = `'"'"'`
  const OQ = `'\\''`
  const LONG = ' -v x=1'.repeat(700)

  it('still shows the command of a Bash tool harness whose tail the 4,000-character cut removed', () => {
    for (const [cmd, shown] of [
      [`${HEAD_WIN}PGPASSWORD=${WQ}hunter 2 pg${WQ} psql -h db -f big.sql${LONG}${TAIL_WIN}`, 'PGPASSWORD=<redacted> psql -h db -f big.sql -v x=1 '],
      [`${HEAD_NEW}curl -u admin:${WQ}hunter 2 curl${WQ} https://x${LONG}${TAIL_WIN}`, 'curl -u admin:<redacted> https://x -v x=1 '],
      [`${HEAD_LNX}tool --api-key ${LQ}k3y value${LQ}${LONG}${TAIL_LNX}`, 'tool --api-key <redacted> -v x=1 '],
      [`${HEAD_LNX}PGPASSWORD=${OQ}hunter 2 pg${OQ} psql${LONG}${TAIL_LNX}`, 'PGPASSWORD=<redacted> psql -v x=1 '],
    ]) {
      const out = displayCommand(cmd)
      expect(out.startsWith(shown), out.slice(0, 80)).toBe(true)
      expect(out).not.toMatch(/hunter|k3y/)
    }
    // Exactly 4,000 characters counts as cut, since the OS readers stop there too.
    const cut = `${HEAD_WIN}PGPASSWORD=${WQ}hunter 2 pg${WQ} psql${LONG}${TAIL_WIN}`
    expect(displayCommand(cut.slice(0, 4_000)).startsWith('PGPASSWORD=<redacted> psql -v x=1 ')).toBe(true)
    // One shorter was not cut, and with its tail missing nothing says the harness wrapped it.
    const whole = displayCommand(cut.slice(0, 3_999))
    expect(whole.startsWith(String.raw`"C:\Program Files\Git\bin\bash.exe" -c -l "source `)).toBe(true)
    expect(whole).toContain("eval 'PGPASSWORD=<redacted> psql -v x=1 ")
  })

  it('shows the whole command line when nothing confirms a cut command is the harness', () => {
    for (const cmd of [
      // Short enough that the tail would have been read, and it is not there.
      `${HEAD_LNX.slice(0, -1)}'echo hi'`,
      // The eval word ended, and something other than the harness tail follows it.
      `${HEAD_LNX}a'; rm -rf ~/work${LONG}`,
      // No harness head before the eval.
      `bash -c "rm -rf ~/work; eval 'echo hi${LONG}`,
    ]) {
      expect(displayCommand(cmd).startsWith(cmd.slice(0, 80))).toBe(true)
    }
  })

  it('masks secret JSON fields at every level of quoting a Windows command line nests them in', () => {
    expect(
      displayCommand(`${HEAD_WIN}curl -d ${WQ}{\\"username\\":\\"deploy\\",\\"password\\":\\"Winter2026!Blue\\"}${WQ} https://x${TAIL_WIN}`),
    ).toBe(`curl -d '{"username":"deploy","password":"<redacted>"}' https://x`)
    // A backslash inside the value is still part of the secret.
    expect(displayCommand(String.raw`curl -d '{"password":"C:\vault\pw 2"}' https://x`)).toBe(`curl -d '{"password":"<redacted>"}' https://x`)
    expect(
      displayCommand(
        String.raw`${HEAD_WIN}powershell -Command \"Invoke-RestMethod -Body ${WQ}{\\\"password\\\":\\\"Winter2026!Blue\\\",\\\"client_secret\\\":\\\"s3cr3t-Value\\\"}${WQ}\"${TAIL_WIN}`,
      ),
    ).toBe(String.raw`powershell -Command "Invoke-RestMethod -Body '{\"password\":\"<redacted>\",\"client_secret\":\"<redacted>\"}'"`)
    // Outside the harness nothing is unwrapped, so the backslashes stay in what is shown.
    expect(
      displayCommand(String.raw`"C:\Program Files\Git\bin\bash.exe" -c "curl -d \"{\\\"username\\\":\\\"deploy\\\",\\\"password\\\":\\\"Winter2026!Blue\\\"}\" https://x"`),
    ).toBe(String.raw`"C:\Program Files\Git\bin\bash.exe" -c "curl -d \"{\\\"username\\\":\\\"deploy\\\",\\\"password\\\":\\\"<redacted>\\\"}\" https://x"`)
    expect(displayCommand(String.raw`"C:\Program Files\Git\bin\bash.exe" -c "curl -d \"{\\\"token\\\": \\\"abc def\\\", \\\"n\\\": 1}\" https://x"`)).toBe(
      String.raw`"C:\Program Files\Git\bin\bash.exe" -c "curl -d \"{\\\"token\\\": \\\"<redacted>\\\", \\\"n\\\": 1}\" https://x"`,
    )
  })

  it("masks a value quoted the way the harness quotes a quote, even where it is not unwrapped", () => {
    expect(displayCommand(`bash -c "eval 'PGPASSWORD=${WQ}hunter 2 pg${WQ} psql' ; echo"`)).toBe(`bash -c "eval 'PGPASSWORD=<redacted> psql' ; echo"`)
    expect(displayCommand(`bash -c "tool --password ${LQ}hunter 2 pw${LQ} -v"`)).toBe('bash -c "tool --password <redacted> -v"')
    expect(displayCommand(`bash -c 'tool --password ${OQ}hunter 2 pw${OQ} -v'`)).toBe("bash -c 'tool --password <redacted> -v'")
    const cut = displayCommand(`/bin/bash -c -l eval 'PGPASSWORD=${LQ}hunter 2 pg${LQ} psql${LONG}${TAIL_LNX}`)
    expect(cut.startsWith("/bin/bash -c -l eval 'PGPASSWORD=<redacted> psql -v x=1 ")).toBe(true)
  })

  // A quoted ; & or | before a password flag is part of an argument, not the end of the command.
  it.each([
    ['curl "https://api.example.com/items?page=1&limit=50" -b "sessionid=abc123def456ghi"', 'curl "https://api.example.com/items?page=1&limit=50" -b <redacted>'],
    ['mysql -h db -e "SELECT 1; SELECT 2" -phunter2mysql app', 'mysql -h db -e "SELECT 1; SELECT 2" -p<redacted> app'],
    ['mysqldump --where="a=1 && b=2" -phunter2mysql app', 'mysqldump --where="a=1 && b=2" -p<redacted> app'],
    ['redis-cli -h host --pattern "a|b" -a hunter2redis', 'redis-cli -h host --pattern "a|b" -a <redacted>'],
    ['sshpass -v -P "passphrase;" -p hunter2ssh ssh host', 'sshpass -v -P "passphrase;" -p <redacted> ssh host'],
    ['curl -H "Accept: text/html; q=0.9" -b "sid=abc123def456ghi" https://x', 'curl -H "Accept: text/html; q=0.9" -b <redacted> https://x'],
    ['docker login -u "bob; x" -p hunter2 ghcr.io', 'docker login -u "bob; x" -p <redacted> ghcr.io'],
    [`${HEAD_WIN}curl ${WQ}https://api.example.com/items?page=1&limit=50${WQ} -b ${WQ}sid=abc${WQ}${TAIL_WIN}`, "curl 'https://api.example.com/items?page=1&limit=50' -b <redacted>"],
    [
      String.raw`"C:\Program Files\Git\bin\bash.exe" -c "curl \"https://api.example.com/items?page=1&limit=50\" -b \"sid=abc\""`,
      String.raw`"C:\Program Files\Git\bin\bash.exe" -c "curl \"https://api.example.com/items?page=1&limit=50\" -b <redacted>"`,
    ],
  ])('masks a password flag after a quoted operator: %s', (input, expected) => {
    expect(displayCommand(input)).toBe(expected)
  })

  it('still ends the command at an operator that is not quoted', () => {
    expect(displayCommand('curl https://x && echo -b notacookie')).toBe('curl https://x && echo -b notacookie')
  })

  it.each([
    ['curl -u admin:"hunter2curl" https://x', 'curl -u admin:<redacted> https://x'],
    ["curl -u 'admin':hunter2curl https://x", "curl -u 'admin':<redacted> https://x"],
    [`curl -u "admin:pa'ssw0rdXYZ" https://x`, 'curl -u "admin:<redacted>" https://x'],
    [`curl -u "bob's:pw word" https://x`, `curl -u "bob's:<redacted>" https://x`],
    ['curl -u "admin":"x" https://x', 'curl -u "admin":<redacted> https://x'],
    [String.raw`bash -c "curl -u \"admin:x\" https://x"`, String.raw`bash -c "curl -u \"admin:<redacted>\" https://x"`],
    ['curl -u :token123 https://x', 'curl -u :<redacted> https://x'],
    ['curl -uadmin:x https://x', 'curl -uadmin:<redacted> https://x'],
    ['curl --user=admin:x https://x', 'curl --user=admin:<redacted> https://x'],
    ["curl --proxy-user 'bob:pw word' https://x", "curl --proxy-user 'bob:<redacted>' https://x"],
  ])('masks the password of curl -u however the user part is quoted: %s', (input, expected) => {
    expect(displayCommand(input)).toBe(expected)
  })

  it('leaves a -u that carries no password alone', () => {
    for (const cmd of ['git push -u origin main', 'curl -u admin https://x']) expect(displayCommand(cmd)).toBe(cmd)
  })

  it('stays fast on adversarial command lines just under the 4,000-character cut', () => {
    for (const cmd of [
      `curl -d ${'\\'.repeat(3_990)}`,
      `curl -d "${'\\\\"password\\\\":'.repeat(250)}`,
      `curl -d "${'token'.repeat(790)}`,
      `docker login ${'"'.repeat(3_980)} -p`,
      `mysql ${`-e "a" '`.repeat(495)} -p`,
      `curl -u ${`"a:\\"`.repeat(790)}`,
      `curl -b ${`'a'"b"`.repeat(600)}`,
      // Cut, with a head, so every eval is checked against it.
      `${HEAD_LNX}x' ${"eval 'x' ".repeat(440)}`,
    ]) {
      const started = performance.now()
      displayCommand(cmd)
      expect(performance.now() - started, cmd.slice(0, 40)).toBeLessThan(1_000)
    }
  })
})

describe('parseWindowsProcesses', () => {
  it('reads the JSON even with a BOM and a stray line around it', () => {
    const out = '\uFEFFWARNING: something\r\n[{"i":4,"p":0,"n":"System","c":null,"t":0,"u":0,"m":0,"x":0,"s":false}]\r\n'
    expect(parseWindowsProcesses(out)).toEqual([
      { pid: 4, ppid: 0, name: 'system', cmd: '', created: 0, cpuSec: 0, memBytes: 0, suspended: false, scope: 0 },
    ])
  })

  it('maps every field, and reads anything malformed as a safe default', () => {
    const out = JSON.stringify([
      { i: 1234, p: 5, n: 'GIT.EXE', c: 'git status', a: String.raw`C:\Program Files\Git\cmd\git.exe`, t: -5, u: 25_000_000, m: 1_048_576, x: 1, s: true },
      { i: 8, a: '' },
      { i: 9, p: '5', s: 1, a: 7 },
    ])
    const procs = parseWindowsProcesses(out)
    expect(procs).toEqual([
      { pid: 1234, ppid: 5, name: 'git', cmd: 'git status', exe: String.raw`C:\Program Files\Git\cmd\git.exe`, created: 0, cpuSec: 2.5, memBytes: 1_048_576, suspended: true, scope: 1 },
      { pid: 8, ppid: 0, name: '', cmd: '', created: 0, cpuSec: 0, memBytes: 0, suspended: false, scope: 0 },
      { pid: 9, ppid: 0, name: '', cmd: '', created: 0, cpuSec: 0, memBytes: 0, suspended: false, scope: 0 },
    ])
    // An executable WMI would not give (empty, or not a string) is left out, never kept as a path.
    expect(procs.map((p) => 'exe' in p)).toEqual([true, false, false])
  })

  it('skips entries without a usable pid', () => {
    expect(parseWindowsProcesses('[null, 1, "x", [], {"i":"5"}, {"i":1.5}, {"i":-1}, {"i":7}]').map((p) => p.pid)).toEqual([7])
  })

  // 1.63.3: in Constrained Language Mode the script cannot do arithmetic on .NET values, so it prints WMI's raw fields
  // and the parse does the rest: the start time from ConvertTo-Json's date, user plus kernel CPU, and the cut.
  it('reads the raw WMI row Constrained Language Mode prints', () => {
    const long = 'node ' + 'a'.repeat(5000)
    const out = JSON.stringify([
      { i: 40, p: 4, n: 'node.exe', c: long, d: '/Date(1796008463335)/', u: 20_000_000, k: 5_000_000, m: 7, x: 1, s: true },
      { i: 41, d: '2026-11-30T03:18:02.000Z' },
      { i: 42, d: 'x/Date(5)/' },
      { i: 43, d: '/Date(5)/x' },
      { i: 44, d: 1796008463335 },
      { i: 45, d: 'soon' },
      { i: 46, t: 9, d: '/Date(5)/' },
    ])
    const rows = parseWindowsProcesses(out)
    expect(rows[0]).toEqual({ pid: 40, ppid: 4, name: 'node', cmd: long.slice(0, 4000), created: 1796008463335, cpuSec: 2.5, memBytes: 7, suspended: true, scope: 1, cmdCut: true })
    expect(rows.map((r) => [r.pid, r.created])).toEqual([[40, 1796008463335], [41, Date.UTC(2026, 10, 30, 3, 18, 2)], [42, 0], [43, 0], [44, 0], [45, 0], [46, 9]])
  })

  // A character the console's code page could not write arrives as U+FFFD: the row still counts, under the name and
  // command line it has. (Constrained Language Mode now prints ASCII only, a `?` for anything else.)
  it('keeps a process whose name or command line came through as replacement characters', () => {
    const out = '[{"i":50,"n":"caf\uFFFD.exe","c":"C:\\\\Users\\\\J\uFFFDrgen\\\\x.exe --\uFFFD","d":"/Date(10)/","s":false}]'
    expect(parseWindowsProcesses(out)).toEqual([
      { pid: 50, ppid: 0, name: 'caf\uFFFD', cmd: 'C:\\Users\\J\uFFFDrgen\\x.exe --\uFFFD', created: 10, cpuSec: 0, memBytes: 0, suspended: false, scope: 0 },
    ])
    // The bytes as a code-page console writes them (é in code page 437 is 0x82), read back as UTF-8 the way the
    // proc host reads every stdout.
    const bytes = Buffer.concat([Buffer.from('[{"i":51,"n":"caf'), Buffer.from([0x82]), Buffer.from('","c":"x'), Buffer.from([0x82, 0xe9]), Buffer.from('"}]')])
    expect(parseWindowsProcesses(bytes.toString('utf8')).map((r) => [r.pid, r.name, r.cmd])).toEqual([[51, 'caf\uFFFD', 'x\uFFFD\uFFFD']])
  })

  // R3 (Codex): the Constrained Language Mode console writes its own code page and the proc host reads UTF-8. In
  // Japanese CP932, 表 is 0x95 0x5C: the 0x5C is a backslash, which escaped the next character, so in one JSON array a
  // single such name broke the whole list. So each row is a line of its own after the marker, and a row that cannot be
  // read costs that row alone.
  it('reads one row per line after the marker, and a row a double-byte code page broke costs only that row', () => {
    const bytes = Buffer.concat([
      Buffer.from('TERMPOLIS-ROWS\r\n{"i":60,"n":"a.exe","c":"a","d":"/Date(10)/"}\r\n{"i":61,"n":"'),
      Buffer.from([0x95, 0x5c]),
      Buffer.from('.exe","c":"x"}\r\n\r\n{"i":62,"n":"b.exe","s":true}\r\n'),
    ])
    const out = bytes.toString('utf8')
    expect(ROW_LIST_MARKER).toBe('TERMPOLIS-ROWS')
    expect(parseWindowsList(out)).toEqual({
      procs: [
        { pid: 60, ppid: 0, name: 'a', cmd: 'a', created: 10, cpuSec: 0, memBytes: 0, suspended: false, scope: 0 },
        { pid: 62, ppid: 0, name: 'b', cmd: '', created: 0, cpuSec: 0, memBytes: 0, suspended: true, scope: 0 },
      ],
      dropped: 1,
      complete: false,
    })
    expect(parseWindowsProcesses(out).map((p) => p.pid)).toEqual([60, 62])
    // The same rows as one JSON array, as 1.63.3's earlier rounds printed them: the one name breaks the whole list.
    const array = Buffer.concat([Buffer.from('[{"i":60},{"i":61,"n":"'), Buffer.from([0x95, 0x5c]), Buffer.from('.exe"},{"i":62}]')])
    expect(() => parseWindowsList(array.toString('utf8'))).toThrow('Could not list processes: PowerShell returned a list that could not be read')
  })

  it('finds the marker after a BOM or a stray line, counts every row it cannot use, and needs one it can', () => {
    expect(parseWindowsList('\uFEFFTERMPOLIS-ROWS \n{"i":7}')).toEqual({ procs: [expect.objectContaining({ pid: 7 })], dropped: 0, complete: false })
    expect(parseWindowsList('WARNING: x\nTERMPOLIS-ROWS\n{"i":7}\nnull\n{"i":-1}\n[]\n{"i":"8"}\n{bad').dropped).toBe(5)
    expect(() => parseWindowsList('TERMPOLIS-ROWS\r\n\r\n')).toThrow('Could not list processes: PowerShell returned nothing')
    expect(() => parseWindowsList('TERMPOLIS-ROWS\n{bad\n{"i":"1"}')).toThrow('Could not list processes: PowerShell returned a list that could not be read')
    // The marker counts only as a line of its own, never inside a full list's process name or command line.
    expect(parseWindowsList('[{"i":4,"c":"TERMPOLIS-ROWS"}]')).toEqual({ procs: [expect.objectContaining({ pid: 4, cmd: 'TERMPOLIS-ROWS' })], dropped: 0, complete: false })
    expect(parseWindowsList('x TERMPOLIS-ROWS\n[{"i":4}]').procs.map((p) => p.pid)).toEqual([4])
  })

  it('says how many processes could not be read', () => {
    expect(unreadRowsWarning(1)).toBe('One process could not be read and is not listed.')
    expect(unreadRowsWarning(3)).toBe('3 processes could not be read and are not listed.')
  })

  // R3 (Codex): ConvertTo-Json writes a local DateTime as /Date(<ms>+hhmm)/, whose ms are UTC already. Opus I-1: a date
  // that carries notes of its own comes out as an object around the same string.
  it('reads a start time with a zone offset, or wrapped in an object, and nothing else', () => {
    const created = (d: unknown): number => parseWindowsProcesses(JSON.stringify([{ i: 1, d }]))[0].created
    expect(created('/Date(5+0530)/')).toBe(5)
    expect(created('/Date(5-0800)/')).toBe(5)
    expect(created('/Date(1796008463335+0000)/')).toBe(1796008463335)
    for (const bad of ['/Date(5+05)/', '/Date(5+05300)/', '/Date(5*0530)/', '/Date(+0530)/', '/Date(-5)/']) expect(created(bad), bad).toBe(0)
    expect(created({ value: '/Date(7)/', DisplayHint: 2, DateTime: 'Sunday, November 29, 2026 3:18:02 AM' })).toBe(7)
    expect(created({ value: '/Date(7-0500)/' })).toBe(7)
    expect(created({ value: 7 })).toBe(0)
    expect(created({ DateTime: 'Sunday, November 29, 2026 3:18:02 AM' })).toBe(0)
    expect(created(null)).toBe(0)
    expect(created(['/Date(7)/'])).toBe(0)
  })

  // R3 (Codex): the cut never keeps half a surrogate pair, on any path.
  it('cuts a command line at 4,000 UTF-16 units, one fewer rather than split a surrogate pair', () => {
    const face = '\u{1F600}'
    expect(cutCommandLine('a'.repeat(3999) + face + 'b')).toBe('a'.repeat(3999))
    expect(cutCommandLine('a'.repeat(3998) + face + 'b')).toBe('a'.repeat(3998) + face)
    expect(cutCommandLine('a'.repeat(5000))).toBe('a'.repeat(4000))
    expect(cutCommandLine('a'.repeat(3998) + face)).toBe('a'.repeat(3998) + face)
    expect(cutCommandLine('')).toBe('')
    const [w] = parseWindowsProcesses(JSON.stringify([{ i: 1, c: 'a'.repeat(3999) + face }]))
    expect(w.cmd).toBe('a'.repeat(3999))
    expect(w.cmdCut).toBe(true)
    const [p] = parsePosixProcesses('  7 1 0 S 01:00 00:00 1 node', `  7 ${'a'.repeat(3999)}${face}`, NOW, 'linux')
    expect(p.cmd).toBe('a'.repeat(3999))
    expect(p.cmdCut).toBe(true)
  })

  it('says what went wrong when there is no list to read', () => {
    expect(() => parseWindowsProcesses('')).toThrow('Could not list processes: PowerShell returned nothing')
    expect(() => parseWindowsProcesses('][')).toThrow('Could not list processes: PowerShell returned nothing')
    expect(() => parseWindowsProcesses('[{bad]')).toThrow('Could not list processes: PowerShell returned a list that could not be read')
  })
})

const NETSTAT = [
  '',
  'Active Connections',
  '',
  '  Proto  Local Address          Foreign Address        State           PID',
  '  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1234',
  '  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1234',
  '  TCP    [::]:5055              [::]:0                 LISTENING       4321',
  '  TCP    127.0.0.1:8080         0.0.0.0:0              ABHÖREN         777',
  '  tcp    127.0.0.1:9090         0.0.0.0:0              LISTEN          777',
  '  TCP    10.0.0.5:50000         20.1.2.3:443           ESTABLISHED     999',
  '  TCP    0.0.0.0:445            0.0.0.0:0              LISTENING       0',
  '  TCP    0.0.0.0:99             0.0.0.0:0              LISTENING       abc',
  '  TCP    nonsense               0.0.0.0:0              LISTENING       55',
  '  UDP    0.0.0.0:5353           *:*                                    888',
  '  UDP    0.0.0.0:500            0.0.0.0:0              X               888',
].join('\r\n')

describe('port tables', () => {
  it('reads listeners from netstat by their foreign address, whatever the state is called', () => {
    expect(parseNetstat(NETSTAT)).toEqual(
      new Map([
        [1234, [135]],
        [4321, [5055]],
        [777, [8080, 9090]],
      ]),
    )
  })

  it('reads every pid holding a socket from ss', () => {
    const out = [
      'State  Recv-Q Send-Q Local Address:Port  Peer Address:Port Process',
      'LISTEN 0      4096   127.0.0.53%lo:53         0.0.0.0:*     users:(("systemd-resolve",pid=812,fd=14))',
      'LISTEN 0      128          0.0.0.0:22         0.0.0.0:*     users:(("sshd",pid=1001,fd=3),("sshd",pid=1002,fd=3))',
      'LISTEN 0      128             [::]:22            [::]:*     users:(("sshd",pid=1001,fd=4))',
      'LISTEN 0      511          0.0.0.0:3000       0.0.0.0:*',
      'LISTEN 0      5      /run/x.sock',
      'LISTEN 0',
    ].join('\n')
    expect(parseSs(out)).toEqual(
      new Map([
        [812, [53]],
        [1001, [22]],
        [1002, [22]],
      ]),
    )
  })

  it('reads lsof field output', () => {
    const out = ['p123', 'f10', 'n*:8080', 'n127.0.0.1:9000', 'n*:8080', 'p456', 'n[::1]:5432', 'pjunk', 'n*:1111', 'p789', 'n/dev/null', ''].join('\n')
    expect(parseLsof(out)).toEqual(
      new Map([
        [123, [8080, 9000]],
        [456, [5432]],
      ]),
    )
  })
})

describe('parseClock', () => {
  it.each([
    ['05:07', 307],
    ['01:02:03', 3723],
    ['2-03:04:05', 183_845],
    ['00:01.50', 1.5],
    ['  12:34  ', 754],
    ['0:00.05', 0.05],
    ['123:45.67', 7425.67],
    ['garbage', 0],
    ['', 0],
  ])('%j → %d', (input, seconds) => {
    expect(parseClock(input)).toBeCloseTo(seconds, 6)
  })
})

describe('parsePosixProcesses', () => {
  it('joins the two ps passes, drops zombies and repairs names Linux cut at 15 characters', () => {
    const stat = [
      '    1     0     0 Ss   10-00:00:00 00:01:02  1200 systemd',
      ' 2000     1  1000 S       05:00 00:00:03  8000 git-remote-http',
      ' 2001     1  1000 Z       00:10 00:00:00     0 git',
      ' 2002     1  1000 T+   01:00:00 00:00:00  3000 -bash',
      ' 2003     1  1000 S       00:30 00:00:00   100 abcdefghijklmno',
      ' 2004     1  1000 t       00:30 00:00:00   100 fifteen-chars-x',
      'garbage line',
      '',
    ].join('\n')
    const args = [
      '    1 /sbin/init splash',
      ' 2000 /usr/lib/git-core/git-remote-https origin https://github.com/x/y.git',
      ' 2001 [git] <defunct>',
      ' 2002 -bash',
      ' 2003 /opt/bin/zzz --flag',
      '',
    ].join('\n')
    expect(parsePosixProcesses(stat, args, NOW, 'linux')).toEqual([
      { pid: 1, ppid: 0, name: 'systemd', cmd: '/sbin/init splash', created: NOW - 864_000_000, cpuSec: 62, memBytes: 1_228_800, suspended: false, scope: 0 },
      {
        pid: 2000,
        ppid: 1,
        name: 'git-remote-https',
        cmd: '/usr/lib/git-core/git-remote-https origin https://github.com/x/y.git',
        created: NOW - 300_000,
        cpuSec: 3,
        memBytes: 8_192_000,
        suspended: false,
        scope: 1000,
      },
      { pid: 2002, ppid: 1, name: 'bash', cmd: '-bash', created: NOW - 3_600_000, cpuSec: 0, memBytes: 3_072_000, suspended: true, scope: 1000 },
      { pid: 2003, ppid: 1, name: 'abcdefghijklmno', cmd: '/opt/bin/zzz --flag', created: NOW - 30_000, cpuSec: 0, memBytes: 102_400, suspended: false, scope: 1000 },
      { pid: 2004, ppid: 1, name: 'fifteen-chars-x', cmd: '', created: NOW - 30_000, cpuSec: 0, memBytes: 102_400, suspended: true, scope: 1000 },
    ])
  })

  it("takes the executable's basename on macOS, and leaves 15-character names alone there", () => {
    const stat = [
      '  300     1   501 S       01:00 00:00:01  2048 /Applications/Termpolis.app/Contents/Frameworks/Termpolis Helper (Renderer).app/Contents/MacOS/Termpolis Helper (Renderer)',
      '  301     1   501 S       01:00 00:00:00  1024 git-remote-http',
    ].join('\n')
    const out = parsePosixProcesses(stat, '  301 git-remote-https origin', NOW, 'darwin')
    expect(out.map((p) => [p.pid, p.name, p.cmd])).toEqual([
      [300, 'termpolis helper (renderer)', ''],
      [301, 'git-remote-http', 'git-remote-https origin'],
    ])
    expect(out[0]).toMatchObject({ created: NOW - 60_000, cpuSec: 1, memBytes: 2_097_152, scope: 501 })
  })

  it('never computes a start time before the epoch', () => {
    expect(parsePosixProcesses('  5 1 0 S 01:00 00:00 1 sh', '', 1000, 'linux')[0].created).toBe(0)
  })

  it('keeps at most 4,000 characters of a command line', () => {
    const [p] = parsePosixProcesses('  7 1 0 S 01:00 00:00 1 node', `  7 node ${'x'.repeat(5_000)}`, NOW, 'linux')
    expect(p.cmd).toHaveLength(4_000)
    expect(p.cmd.startsWith('node xx')).toBe(true)
  })
})

describe('parseMsysPs', () => {
  it('maps each Windows pid to the Windows pid of its POSIX parent, 0 when it has none', () => {
    const out = [
      '      PID    PPID    PGID     WINPID   TTY         UID    STIME COMMAND',
      '      201       1     201       5001  ?         197609 12:00:00 /usr/bin/bash',
      'S     202     201     201       5002  pty0      197609 12:00:01 /usr/bin/sleep',
      'I     203     202     201       5003  pty0      197609 12:00:02 /usr/bin/cat',
      // A parent this ps did not list: gone, or another install's.
      '      204     999     204       5004  ?         197609 12:00:03 /usr/bin/tail',
      // Never its own parent, whatever the table says.
      '      205     205     205       5005  ?         197609 12:00:04 /usr/bin/jq',
      '',
      'ps: not a row',
      '     12 34 56',
    ].join('\r\n')
    expect(parseMsysPs(out)).toEqual(
      new Map([
        [5001, 0],
        [5002, 5001],
        [5003, 5002],
        [5004, 0],
      ]),
    )
    expect(parseMsysPs('')).toEqual(new Map())
  })
})

type Call = { bin: string; args: string[]; opts?: ProcOptions }

/** A runner that records every call and answers with `respond` (which may throw). */
function recorder(calls: Call[], respond: (bin: string, args: string[]) => ProcOutcome): StuckRunner {
  return async (bin, args, opts) => {
    calls.push({ bin, args, opts })
    return respond(bin, args)
  }
}

const LIST = JSON.stringify([{ i: 4, p: 0, n: 'System', t: 0, x: 0 }]) + '\r\nTERMPOLIS-END {"end":1,"e":0}\r\n'
const SYSTEM: ProcRecord = { pid: 4, ppid: 0, name: 'system', cmd: '', created: 0, cpuSec: 0, memBytes: 0, suspended: false, scope: 0 }
/** The process list gets 55 s of the scan's 60-second ceiling; every other command 15 s (1.64.5). */
const LIST_OPTS = { timeout: 55_000, maxBuffer: 64 * 1024 * 1024 }
const SIDE_OPTS = { timeout: 15_000, maxBuffer: 64 * 1024 * 1024 }
const TIMED_OUT = 'Could not list processes: the scan stopped at its 60-second limit before Windows answered. Press Scan to try again.'
const isList = (bin: string): boolean => bin.toLowerCase().endsWith('powershell.exe')

describe('takeProcessSnapshot — Windows', () => {
  it('runs one PowerShell pass and netstat from System32, with the script as a plain argument', async () => {
    const calls: Call[] = []
    const out = await takeProcessSnapshot({
      platform: 'win32',
      env: { SystemRoot: 'D:\\Win' },
      now: () => 42,
      runner: recorder(calls, (bin) => ({ stdout: isList(bin) ? LIST : NETSTAT, stderr: '' })),
    })
    expect(calls.map((c) => c.bin)).toEqual(['D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', 'D:\\Win\\System32\\NETSTAT.EXE'])
    expect(calls[0].args).toHaveLength(4)
    expect(calls[0].args.slice(0, 3)).toEqual(['-NoProfile', '-NonInteractive', '-Command'])
    const script = calls[0].args[3]
    // One argv element, so no double quotes, and never -EncodedCommand (an AV heuristic).
    expect(script).not.toContain('"')
    expect(script).not.toMatch(/encodedcommand/i)
    expect(script).toContain('Get-CimInstance Win32_Process')
    // Before anything else it puts itself back to normal priority: the proc host is below normal and Windows hands
    // that down, which made the scan time out on a busy box (1.61.1). Itself only, and never above normal.
    // (FullLanguage only: Constrained Language Mode cannot set its own priority, see the basic-list tests.)
    const fl = script.slice(script.indexOf(" } else { $ErrorActionPreference"))
    expect(fl.indexOf("[Diagnostics.Process]::GetCurrentProcess().PriorityClass = 'Normal'")).toBeGreaterThan(0)
    expect(fl.indexOf('PriorityClass')).toBeLessThan(fl.indexOf('Get-Process'))
    // As whole words: [char]::IsHighSurrogate (the command-line cut) is not a priority.
    expect(script).not.toMatch(/\b(AboveNormal|High|RealTime)\b/)
    expect(script.match(/PriorityClass = '\w+'/g)).toEqual(["PriorityClass = 'Normal'"])
    // The production script: no test delay in front of WMI, and the scan's own pid for the basic list.
    expect(script).toBe(windowsScanScript(0, process.pid))
    expect(calls[1].args).toEqual(['-ano'])
    expect(calls[0].opts).toEqual(LIST_OPTS)
    expect(calls[1].opts).toEqual(SIDE_OPTS)
    expect(out).toEqual({
      procs: [SYSTEM],
      listening: new Map([
        [1234, [135]],
        [4321, [5055]],
        [777, [8080, 9090]],
      ]),
      takenAt: 42,
      platform: 'win32',
      warnings: [],
      msysParents: new Map(),
    })
  })

  it('finds System32 from SystemRoot, then windir, then the default', async () => {
    const binFor = async (env: NodeJS.ProcessEnv | undefined): Promise<string> => {
      const calls: Call[] = []
      await takeProcessSnapshot({ platform: 'win32', ...(env ? { env } : {}), runner: recorder(calls, () => ({ stdout: LIST, stderr: '' })) })
      return calls[0].bin
    }
    expect(await binFor({ SystemRoot: '', windir: 'E:\\W' })).toBe('E:\\W\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
    expect(await binFor({})).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
    expect(await binFor(undefined)).toMatch(/\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/)
  })

  it('stamps the snapshot with the current time by default', async () => {
    const before = Date.now()
    const out = await takeProcessSnapshot({ platform: 'win32', env: {}, runner: async () => ({ stdout: LIST, stderr: '' }) })
    expect(out.takenAt).toBeGreaterThanOrEqual(before)
    expect(out.takenAt).toBeLessThanOrEqual(Date.now())
  })

  it('refuses with the reason when the process list could not be read', async () => {
    const failWith = (list: () => ProcOutcome) =>
      takeProcessSnapshot({ platform: 'win32', env: {}, runner: async (bin) => (isList(bin) ? list() : { stdout: '', stderr: '' }) })
    await expect(failWith(() => ({ stdout: '', stderr: 'Access denied\r\n', error: { message: 'Command failed', code: 1 } }))).rejects.toThrow(
      'Could not list processes: Access denied',
    )
    await expect(failWith(() => ({ stdout: '', stderr: '  ', error: { message: 'spawn EACCES', code: 'EACCES' } }))).rejects.toThrow(
      'Could not list processes: spawn EACCES',
    )
    await expect(
      failWith(() => {
        throw new Error('proc host timed out')
      }),
    ).rejects.toThrow(TIMED_OUT)
    // The host's own timeout kills PowerShell: same plain words, not node's "Command failed".
    await expect(failWith(() => ({ stdout: '', stderr: '', error: { message: 'Command failed', killed: true, signal: 'SIGTERM' } }))).rejects.toThrow(
      TIMED_OUT,
    )
    await expect(failWith(() => ({ stdout: '', stderr: '', error: { message: 'Command failed', signal: 'SIGTERM' } }))).rejects.toThrow(
      TIMED_OUT,
    )
    await expect(failWith(() => ({ stdout: '', stderr: '', error: { message: 'Command failed', killed: true } }))).rejects.toThrow(
      TIMED_OUT,
    )
    await expect(
      failWith(() => {
        throw 'boom'
      }),
    ).rejects.toThrow('Could not list processes: boom')
    // No error, but nothing printed either.
    await expect(failWith(() => ({ stdout: '', stderr: '' }))).rejects.toThrow('Could not list processes: PowerShell returned nothing')
  })

  it('still reads a list that PowerShell printed before it failed', async () => {
    const out = await takeProcessSnapshot({
      platform: 'win32',
      env: {},
      runner: async (bin) => (isList(bin) ? { stdout: LIST, stderr: 'WARNING', error: { message: 'exit 1', code: 1 } } : { stdout: '', stderr: '' }),
    })
    expect(out.procs).toEqual([SYSTEM])
    // It ended with its count, and the error was not a timeout: the list is whole.
    expect(out.incomplete).toBeUndefined()
  })

  it('lists the rows it could read from Constrained Language Mode, says how many it could not, even after an error', async () => {
    const rows = 'TERMPOLIS-ROWS\r\n{"i":4,"p":0,"n":"System","d":"/Date(0)/","x":0}\r\n{"i":5,"n":"\uFFFD\\.exe"}\r\n'
    const out = await takeProcessSnapshot({
      platform: 'win32',
      env: {},
      runner: async (bin) => (isList(bin) ? { stdout: rows, stderr: 'WARNING', error: { message: 'exit 1', code: 1 } } : { stdout: NETSTAT, stderr: '' }),
    })
    expect(out.procs).toEqual([SYSTEM])
    expect(out.warnings).toEqual(['One process could not be read and is not listed.', INCOMPLETE_WARNING])
    expect(out.incomplete).toBe(true)
  })

  it('marks the port table unknown, rather than empty, when netstat fails outright', async () => {
    const net = (outcome: ProcOutcome) =>
      takeProcessSnapshot({ platform: 'win32', env: {}, runner: async (bin) => (isList(bin) ? { stdout: LIST, stderr: '' } : outcome) })
    const failed = await net({ stdout: ' \r\n', stderr: '', error: { message: 'spawn ENOENT', code: 'ENOENT' } })
    expect(failed.listening).toBeNull()
    expect(failed.warnings).toEqual([PORTS_UNKNOWN])
    const partial = await net({ stdout: NETSTAT, stderr: '', error: { message: 'exit 1', code: 1 } })
    expect(partial.listening?.get(1234)).toEqual([135])
    expect(partial.warnings).toEqual([])
  })

  it('marks the port table unknown when netstat timed out or was killed, since it printed only part of it', async () => {
    const net = (outcome: ProcOutcome) =>
      takeProcessSnapshot({ platform: 'win32', env: {}, runner: async (bin) => (isList(bin) ? { stdout: LIST, stderr: '' } : outcome) })
    for (const error of [
      { message: 'Command timed out', killed: true, signal: 'SIGTERM' },
      { message: 'terminated', signal: 'SIGKILL' },
      { message: 'killed', killed: true },
    ]) {
      const cut = await net({ stdout: NETSTAT, stderr: '', error })
      expect(cut.listening, error.message).toBeNull()
      expect(cut.warnings, error.message).toEqual([PORTS_UNKNOWN])
    }
  })
})

/** The PowerShell list for these processes, as the scan script prints it. */
function listOf(procs: ProcRecord[]): string {
  return JSON.stringify(
    procs.map((p) => ({ i: p.pid, p: p.ppid, n: p.name, c: p.cmd, t: p.created, u: p.cpuSec * 1e7, m: p.memBytes, x: p.scope, s: p.suspended })),
  ) + `\r\nTERMPOLIS-END {"end":${procs.length},"e":0}`
}

const isPs = (bin: string): boolean => bin.toLowerCase().endsWith('\\ps.exe')
const GB_ENV = { SystemRoot: 'C:\\Windows', ProgramFiles: 'C:\\Program Files', USERPROFILE: 'C:\\Users\\Dev' }
/** `ps -a` from the Git install for pipeline(): a Windows program started bash, and bash started sleep. */
const PS_A = [
  '      PID    PPID    PGID     WINPID   TTY         UID    STIME COMMAND',
  '     1234       1    1234        300  ?         197609 12:00:00 /usr/bin/bash',
  '     1240    1234    1234        302  ?         197609 12:00:01 /usr/bin/sleep',
].join('\n')

async function gitBashSnapshot(
  procs: ProcRecord[],
  over: { env?: NodeJS.ProcessEnv; ps?: () => ProcOutcome } = {},
): Promise<{ snap: ProcSnapshot; ps: Call[] }> {
  const calls: Call[] = []
  const snap = await takeProcessSnapshot({
    platform: 'win32',
    selfPid: SELF,
    env: over.env ?? GB_ENV,
    runner: recorder(calls, (bin) => {
      if (isList(bin)) return { stdout: listOf(procs), stderr: '' }
      if (isPs(bin)) return over.ps ? over.ps() : { stdout: PS_A, stderr: '' }
      return { stdout: NETSTAT, stderr: '' }
    }),
  })
  return { snap, ps: calls.filter((c) => isPs(c.bin)) }
}

/** An MSYS program whose Windows parent is gone, started from `image`. */
const lostParent = (pid: number, image: string): ProcRecord =>
  proc(pid, { name: 'sleep', ppid: 999, cmd: `"${image}" 999`, created: NOW - 20 * MIN })

describe('takeProcessSnapshot — Git Bash parents', () => {
  it("asks the install's own ps.exe for the POSIX parent of a program whose Windows parent is gone", async () => {
    const { snap, ps } = await gitBashSnapshot([...base(), ...pipeline()])
    expect(ps).toEqual([{ bin: `${GB}\\ps.exe`, args: ['-a'], opts: SIDE_OPTS }])
    expect(snap.msysParents).toEqual(
      new Map([
        [300, 0],
        [302, 300],
      ]),
    )
    expect(snap.warnings).toEqual([])
    // So the running pipeline is nobody's orphan, and "Kill all stuck" leaves it alone.
    expect(classifyProcesses(snap, { selfPid: SELF }).rows).toEqual([])
  })

  it('asks nothing when every Git Bash program still has its Windows parent', async () => {
    const { snap, ps } = await gitBashSnapshot([
      ...base(),
      code(),
      proc(300, { name: 'bash', ppid: 20, cmd: `"${GB}\\bash.exe" -l`, created: NOW - 20 * MIN }),
      proc(302, { name: 'sleep', ppid: 300, cmd: `"${GB}\\sleep.exe" 999`, created: NOW - 19 * MIN }),
    ])
    expect(ps).toEqual([])
    expect(snap.msysParents).toEqual(new Map())
    expect(snap.warnings).toEqual([])
  })

  it('asks nothing when Termpolis is missing from the list, or about another session', async () => {
    // Nothing is listed without Termpolis itself, so there is nothing to ask about.
    expect((await gitBashSnapshot(pipeline())).ps).toEqual([])
    const elsewhere = pipeline().map((p) => (p.pid === 302 ? { ...p, scope: 2 } : p))
    const { snap, ps } = await gitBashSnapshot([...base(), ...elsewhere])
    expect(ps).toEqual([])
    expect(snap.warnings).toEqual([])
  })

  it('asks each install once, however its path is spelled, and at most three', async () => {
    const same = await gitBashSnapshot([
      ...base(),
      lostParent(300, `${GB}\\sleep.exe`),
      lostParent(301, String.raw`C:\PROGRAM FILES\GIT\USR\BIN\cat.exe`),
      lostParent(302, 'C:/Program Files/Git/usr/bin/tail.exe'),
    ])
    expect(same.ps.map((c) => c.bin)).toEqual([`${GB}\\ps.exe`])
    expect(same.snap.warnings).toEqual([])

    const many = await gitBashSnapshot([
      ...base(),
      lostParent(300, `${GB}\\sleep.exe`),
      lostParent(301, String.raw`C:\msys64\usr\bin\sleep.exe`),
      lostParent(302, String.raw`C:\cygwin64\bin\sleep.exe`),
      lostParent(303, String.raw`C:\Users\Dev\scoop\apps\git\current\usr\bin\sleep.exe`),
    ])
    expect(many.ps.map((c) => c.bin)).toEqual([
      `${GB}\\ps.exe`,
      String.raw`C:\msys64\usr\bin\ps.exe`,
      String.raw`C:\cygwin64\bin\ps.exe`,
    ])
    expect(many.snap.warnings).toEqual([MSYS_UNKNOWN])
  })

  it('never runs a ps.exe from outside a known install location', async () => {
    for (const image of [
      String.raw`\\server\share\usr\bin\sleep.exe`,
      String.raw`C:\Users\Dev\AppData\LocalLow\x\usr\bin\sleep.exe`,
      String.raw`C:\Users\Dev\AppData\Local\Temp\Low\x\usr\bin\sleep.exe`,
      String.raw`D:\stuff\usr\bin\sleep.exe`,
      String.raw`C:\Program Files\Git\..\..\evil\usr\bin\sleep.exe`,
      String.raw`C:\Program Files Evil\usr\bin\sleep.exe`,
      // Folders a sandboxed app, or anything at all, can write to.
      String.raw`C:\Users\Dev\AppData\Local\Packages\Contoso.App_8wekyb3d8bbwe\AC\usr\bin\sleep.exe`,
      String.raw`C:\Users\Dev\AppData\Local\Temp\x\usr\bin\sleep.exe`,
      String.raw`C:\Users\Dev\Documents\x\usr\bin\sleep.exe`,
      String.raw`C:\Users\Dev\Downloads\PortableGit\usr\bin\sleep.exe`,
    ]) {
      const { snap, ps } = await gitBashSnapshot([...base(), lostParent(300, image)])
      expect(ps, image).toEqual([])
      expect(snap.warnings, image).toEqual([MSYS_UNKNOWN])
    }
  })

  it('trusts Program Files, %LOCALAPPDATA%, Scoop and the usual MSYS2 and Cygwin roots, but never a whole drive', async () => {
    const asks = async (image: string, env: NodeJS.ProcessEnv): Promise<boolean> =>
      (await gitBashSnapshot([...base(), lostParent(300, image)], { env })).ps.length === 1
    expect(await asks(String.raw`C:\Program Files\Git\usr\bin\sleep.exe`, { ProgramW6432: 'C:\\Program Files' })).toBe(true)
    expect(await asks(String.raw`C:\Program Files (x86)\Git\usr\bin\sleep.exe`, { 'ProgramFiles(x86)': 'C:\\Program Files (x86)' })).toBe(true)
    expect(await asks(String.raw`C:\Program Files\Git\usr\bin\sleep.exe`, { ProgramFiles: 'C:\\Program Files\\' })).toBe(true)
    expect(await asks(String.raw`C:\Users\Dev\scoop\apps\git\current\usr\bin\sleep.exe`, { USERPROFILE: 'C:\\Users\\Dev' })).toBe(true)
    expect(await asks(String.raw`D:\scoop\apps\git\current\usr\bin\sleep.exe`, { SCOOP: 'D:\\scoop' })).toBe(true)
    // A per-user Git lives in %LOCALAPPDATA%\Programs; its Packages folder belongs to sandboxed apps.
    expect(await asks(String.raw`C:\Users\Dev\AppData\Local\Programs\Git\usr\bin\sleep.exe`, { USERPROFILE: 'C:\\Users\\Dev' })).toBe(true)
    expect(await asks(String.raw`D:\Local\Programs\Git\usr\bin\sleep.exe`, { LOCALAPPDATA: 'D:\\Local' })).toBe(true)
    const local = { LOCALAPPDATA: 'C:\\Users\\Dev\\AppData\\Local\\' }
    expect(await asks(String.raw`C:\Users\Dev\AppData\Local\Programs\Git\usr\bin\sleep.exe`, local)).toBe(true)
    expect(await asks(String.raw`C:\Users\Dev\AppData\Local\Packages\App_1\AC\usr\bin\sleep.exe`, local)).toBe(false)
    expect(await asks(String.raw`C:\msys64\usr\bin\sleep.exe`, {})).toBe(true)
    expect(await asks(String.raw`C:\tools\msys64\usr\bin\sleep.exe`, {})).toBe(true)
    expect(await asks(String.raw`D:\msys64\usr\bin\sleep.exe`, { SystemDrive: 'D:' })).toBe(true)
    expect(await asks(String.raw`D:\msys64\usr\bin\sleep.exe`, {})).toBe(false)
    expect(await asks(String.raw`C:\Program Files\Git\usr\bin\sleep.exe`, {})).toBe(false)
    // A profile at the root of a drive would trust everything on it.
    expect(await asks(String.raw`C:\anything\usr\bin\sleep.exe`, { USERPROFILE: 'C:\\' })).toBe(false)
    expect(await asks(String.raw`C:\anything\usr\bin\sleep.exe`, { LOCALAPPDATA: 'C:\\' })).toBe(false)
  })

  it('leaves Git Bash programs unmarked when ps.exe fails, but reads what it printed before failing', async () => {
    const procs = [...base(), ...pipeline()]
    const failed = await gitBashSnapshot(procs, { ps: () => ({ stdout: ' \n', stderr: 'boom', error: { message: 'exit 1', code: 1 } }) })
    expect(failed.snap.msysParents).toEqual(new Map())
    expect(failed.snap.warnings).toEqual([MSYS_UNKNOWN])
    // Unconfirmed is not orphaned: the pipeline is not offered for killing.
    const cls = classifyProcesses(failed.snap, { selfPid: SELF })
    expect(cls.rows).toEqual([])
    expect(cls.warnings).toEqual([MSYS_UNKNOWN])

    const threw = await gitBashSnapshot(procs, {
      ps: () => {
        throw new Error('proc host timed out')
      },
    })
    expect(threw.snap.msysParents).toEqual(new Map())
    expect(threw.snap.warnings).toEqual([MSYS_UNKNOWN])

    const partial = await gitBashSnapshot(procs, { ps: () => ({ stdout: PS_A, stderr: '', error: { message: 'exit 1', code: 1 } }) })
    expect(partial.snap.msysParents).toEqual(
      new Map([
        [300, 0],
        [302, 300],
      ]),
    )
    expect(partial.snap.warnings).toEqual([])
  })
})

const PS_STAT = ['  1  0    0 Ss 10:00 00:00 100 systemd', ' 42  1 1000 S  05:00 00:01 200 git'].join('\n')
const PS_ARGS = ['  1 /sbin/init', ' 42 git fetch'].join('\n')
const SS_OUT = 'LISTEN 0 128 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=42,fd=3))'

function posixRunner(calls: Call[], over: { stat?: ProcOutcome; args?: ProcOutcome; ports?: ProcOutcome; launchctl?: ProcOutcome } = {}): StuckRunner {
  return recorder(calls, (bin, args) => {
    if (bin === '/bin/launchctl') return over.launchctl ?? { stdout: '', stderr: '' }
    // No agent command line on this box: pgrep exits 1. The ps fake below answers every row whatever pids it is asked.
    if (bin.endsWith('pgrep')) return { stdout: '', stderr: '', error: { message: 'exit 1', code: 1 } }
    if (args.includes('pid=,args=')) return over.args ?? { stdout: PS_ARGS, stderr: '' }
    if (args.some((a) => a.startsWith('pid=,ppid='))) return over.stat ?? { stdout: PS_STAT, stderr: '' }
    return over.ports ?? { stdout: SS_OUT, stderr: '' }
  })
}

describe('takeProcessSnapshot — POSIX', () => {
  it('asks pgrep for agent command lines, then ps about those pids alone, and ss, on Linux', async () => {
    const calls: Call[] = []
    const out = await takeProcessSnapshot({ cpuSampleMs: 0, platform: 'linux', now: () => NOW, runner: posixRunner(calls) })
    const me = String(process.pid)
    expect(calls.map((c) => [c.bin, c.args])).toEqual([
      ['pgrep', ['-f', '-i', AGENT_PGREP_PATTERN]],
      ['ss', ['-ltnp']],
      ['ps', ['-ww', '-o', 'pid=,ppid=,uid=,stat=,etime=,time=,rss=,comm=', '-p', me]],
      ['ps', ['-ww', '-o', 'pid=,args=', '-p', me]],
    ])
    expect(calls[0].opts).toEqual(LIST_OPTS)
    for (const c of calls.slice(1)) expect(c.opts).toEqual(SIDE_OPTS)
    expect(out.procs.map((p) => [p.pid, p.name, p.cmd, p.created])).toEqual([
      [1, 'systemd', '/sbin/init', NOW - 600_000],
      [42, 'git', 'git fetch', NOW - 300_000],
    ])
    expect(out.listening).toEqual(new Map([[42, [22]]]))
    expect(out).toMatchObject({ takenAt: NOW, platform: 'linux', warnings: [] })
  })

  it('refuses without a process list or command lines, and warns without a port table', async () => {
    const calls: Call[] = []
    await expect(
      takeProcessSnapshot({ cpuSampleMs: 0, platform: 'linux', runner: posixRunner(calls, { stat: { stdout: '', stderr: 'ps: not found', error: { message: 'x', code: 127 } } }) }),
    ).rejects.toThrow('Could not list processes: ps: not found')
    await expect(
      takeProcessSnapshot({ cpuSampleMs: 0, platform: 'linux', runner: posixRunner(calls, { args: { stdout: '\n', stderr: '', error: { message: 'spawn EAGAIN', code: 'EAGAIN' } } }) }),
    ).rejects.toThrow('Could not read command lines: spawn EAGAIN')
    const noPorts = await takeProcessSnapshot({
      cpuSampleMs: 0,
      platform: 'linux',
      runner: posixRunner(calls, { ports: { stdout: '', stderr: 'ss: not found', error: { message: 'x', code: 127 } } }),
    })
    expect(noPorts.listening).toBeNull()
    expect(noPorts.warnings).toEqual([PORTS_UNKNOWN])
    // ps exits non-zero when one process vanished mid-listing; what it printed still counts.
    const partial = await takeProcessSnapshot({ cpuSampleMs: 0, platform: 'linux', runner: posixRunner(calls, { stat: { stdout: PS_STAT, stderr: '', error: { message: 'x', code: 1 } } }) })
    expect(partial.procs).toHaveLength(2)
  })

  it('uses /bin/ps and lsof on macOS, where lsof exiting 1 means nothing is listening', async () => {
    const calls: Call[] = []
    const lsof = 'p42\nn*:8080'
    const out = await takeProcessSnapshot({ cpuSampleMs: 0, platform: 'darwin', runner: posixRunner(calls, { ports: { stdout: lsof, stderr: '' } }) })
    const me = String(process.pid)
    expect(calls.map((c) => [c.bin, c.args])).toEqual([
      ['/usr/bin/pgrep', ['-f', '-i', AGENT_PGREP_PATTERN]],
      ['/usr/sbin/lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpn']],
      ['/bin/ps', ['-ww', '-o', 'pid=,ppid=,uid=,stat=,etime=,time=,rss=,comm=', '-p', me]],
      ['/bin/ps', ['-ww', '-o', 'pid=,args=', '-p', me]],
    ])
    expect(out.listening).toEqual(new Map([[42, [8080]]]))
    const none = await takeProcessSnapshot({ cpuSampleMs: 0, platform: 'darwin', runner: posixRunner([], { ports: { stdout: '', stderr: '', error: { message: 'x', code: 1 } } }) })
    expect(none.listening).toEqual(new Map())
    expect(none.warnings).toEqual([])
    const broken = await takeProcessSnapshot({ cpuSampleMs: 0, platform: 'darwin', runner: posixRunner([], { ports: { stdout: '', stderr: '', error: { message: 'x', code: 2 } } }) })
    expect(broken.listening).toBeNull()
    expect(broken.warnings).toEqual([PORTS_UNKNOWN])
  })

  /** `ps` output rows, as `pid ppid uid comm` plus a fixed state, clock and memory. */
  const psRows = (rows: [number, number, number, string][]): ProcOutcome => ({
    stdout: rows.map(([pid, ppid, uid, comm]) => `${pid} ${ppid} ${uid} S 01:00:00 00:00:01 1000 ${comm}`).join('\n'),
    stderr: '',
  })
  const psArgs = (rows: [number, number, number, string][]): ProcOutcome => ({
    stdout: rows.map(([pid, , , comm]) => `${pid} ${comm}`).join('\n'),
    stderr: '',
  })
  const errno = (code: string): NodeJS.ErrnoException => Object.assign(new Error(code), { code })

  it('asks which orphan-looking processes of its own user systemd runs as a service, and only those', async () => {
    const rows: [number, number, number, string][] = [
      [1, 0, 0, 'systemd'],
      [50, 1, 1000, 'systemd'],
      [SELF, 50, 1000, 'termpolis'],
      [200, 50, 1000, 'nightly'],
      [201, 50, 1000, 'git'],
      [202, 1, 1000, 'git'],
      [203, 1, 1000, 'backup'],
      [204, 50, 1000, 'git'],
      [205, 1, 1000, 'git'],
      [206, 1, 1000, 'git'],
      [207, 1, 1000, 'git'],
      [208, 1, 1000, 'git'],
      [209, 1, 1000, 'git'],
      [210, 999, 1000, 'git'],
      [300, SELF, 1000, 'bash'],
      [301, 200, 1000, 'git'],
      [400, 1, 0, 'cron'],
    ]
    const cgroups = new Map<string, string | NodeJS.ErrnoException>([
      ['/proc/50/cgroup', '0::/user.slice/user-1000.slice/user@1000.service/init.scope\n'],
      // A user service: a job, even though its parent is the user's systemd.
      ['/proc/200/cgroup', '0::/user.slice/user-1000.slice/user@1000.service/app.slice/nightly.service\n'],
      // Left behind by a closed ssh session and adopted by the user's systemd.
      ['/proc/201/cgroup', '0::/user.slice/user-1000.slice/session-2.scope\n'],
      ['/proc/202/cgroup', '0::/init.scope\n'],
      // cgroup v1 (hybrid): the name=systemd line wins over the empty unified one.
      ['/proc/203/cgroup', '12:memory:/system.slice/cron.service\n1:name=systemd:/system.slice/cron.service\n0::/\n'],
      // Directly in the user instance, which holds every user unit: not a job of its own.
      ['/proc/204/cgroup', '0::/user.slice/user-1000.slice/user@1000.service\n'],
      // No systemd hierarchy at all, only a controller.
      ['/proc/205/cgroup', '12:memory:/system.slice/foo.service\n'],
      ['/proc/206/cgroup', '0::/\n'],
      ['/proc/207/cgroup', errno('EACCES')],
      ['/proc/208/cgroup', errno('EACCES')],
      // Exited since the listing.
      ['/proc/209/cgroup', errno('ENOENT')],
      ['/proc/210/cgroup', '0::/user.slice/user-1000.slice/session-3.scope\n'],
    ])
    const read: string[] = []
    const readFile = async (file: string): Promise<string> => {
      read.push(file)
      const v = cgroups.get(file)
      if (v === undefined) throw new Error(`unexpected read of ${file}`)
      if (typeof v !== 'string') throw v
      return v
    }
    const calls: Call[] = []
    const out = await takeProcessSnapshot({ cpuSampleMs: 0, platform: 'linux', selfPid: SELF, readFile, runner: posixRunner(calls, { stat: psRows(rows), args: psArgs(rows) }) })
    expect(out.managedPids).toEqual(new Set([200, 203, 207, 208]))
    expect(out.warnings).toEqual([MANAGED_UNKNOWN])
    // Not itself, not what it started, not what a live parent holds, not another user's.
    expect(read.sort()).toEqual([...cgroups.keys()].sort())
    expect(calls.map((c) => c.bin)).not.toContain('/bin/launchctl')
  })

  it('asks about what init adopted even when init is not systemd, as in a container', async () => {
    const rows: [number, number, number, string][] = [
      // Root, as init is, so only the adopted git is asked about.
      [1, 0, 0, 'tini'],
      [SELF, 1, 1000, 'termpolis'],
      [250, 1, 1000, 'git'],
    ]
    const read: string[] = []
    const readFile = async (file: string): Promise<string> => {
      read.push(file)
      return '0::/system.slice/git-sync.service\n'
    }
    const out = await takeProcessSnapshot({ cpuSampleMs: 0, platform: 'linux', selfPid: SELF, readFile, runner: posixRunner([], { stat: psRows(rows), args: psArgs(rows) }) })
    expect(read).toEqual(['/proc/250/cgroup'])
    expect(out.managedPids).toEqual(new Set([250]))
  })

  it('reads /proc itself by default, and says nothing about a process that has exited', async () => {
    // No pid reaches 99999999 on Linux, so its cgroup file is missing on every platform.
    const rows: [number, number, number, string][] = [
      [1, 0, 0, 'systemd'],
      [SELF, 1, 1000, 'termpolis'],
      [99_999_999, 1, 1000, 'git'],
    ]
    const out = await takeProcessSnapshot({ cpuSampleMs: 0, platform: 'linux', selfPid: SELF, runner: posixRunner([], { stat: psRows(rows), args: psArgs(rows) }) })
    expect(out.managedPids).toEqual(new Set())
    expect(out.warnings).toEqual([])
  })

  describe('launchd jobs on macOS', () => {
    const rows: [number, number, number, string][] = [
      [1, 0, 0, '/sbin/launchd'],
      [SELF, 1, 501, '/Applications/Termpolis.app/Contents/MacOS/Termpolis'],
      [200, 1, 501, '/usr/local/bin/claude'],
      [201, 1, 501, '/usr/bin/git'],
      [300, SELF, 501, '/bin/zsh'],
      [400, 1, 0, '/usr/sbin/cfprefsd'],
    ]
    // Termpolis is a job too, but it is not one of the processes that look orphaned.
    const LIST = `PID\tStatus\tLabel\n${SELF}\t0\tapplication.com.termpolis.app.1\n200\t0\tcom.example.nightly\n-\t0\tcom.apple.idle\n400\t0\tcom.apple.cfprefsd.xpc.agent\n`
    const scan = (calls: Call[], launchctl?: ProcOutcome, list = rows) =>
      takeProcessSnapshot({ cpuSampleMs: 0, platform: 'darwin', selfPid: SELF, runner: posixRunner(calls, { stat: psRows(list), args: psArgs(list), ...(launchctl ? { launchctl } : {}) }) })

    it('asks launchctl once, and keeps only the jobs among the processes that look orphaned', async () => {
      const calls: Call[] = []
      const out = await scan(calls, { stdout: LIST, stderr: '' })
      const asked = calls.filter((c) => c.bin === '/bin/launchctl')
      expect(asked.map((c) => c.args)).toEqual([['list']])
      expect(asked[0].opts).toEqual(SIDE_OPTS)
      expect(out.managedPids).toEqual(new Set([200]))
      expect(out.warnings).toEqual([])
    })

    it('still reads a list launchctl printed before failing', async () => {
      const out = await scan([], { stdout: LIST, stderr: '', error: { message: 'x', code: 1 } })
      expect(out.managedPids).toEqual(new Set([200]))
      expect(out.warnings).toEqual([])
    })

    it('counts every candidate as a job, and says so, when launchctl gives no answer', async () => {
      const out = await scan([], { stdout: ' \n', stderr: 'launchctl: not found', error: { message: 'x', code: 127 } })
      expect(out.managedPids).toEqual(new Set([200, 201]))
      expect(out.warnings).toEqual([MANAGED_UNKNOWN])
    })

    it('does not ask at all when nothing looks orphaned', async () => {
      const calls: Call[] = []
      const out = await scan(calls, undefined, rows.filter(([pid]) => pid !== 200 && pid !== 201))
      expect(calls.map((c) => c.bin)).not.toContain('/bin/launchctl')
      expect(out.managedPids).toEqual(new Set())
    })
  })
})

describe('classifyProcesses — Windows', () => {
  it('flags nothing, and says so, when it cannot find itself', () => {
    const s = snap([proc(1, { name: 'git', cmd: 'git status' })], { warnings: ['earlier'] })
    const cls = classifyProcesses(s, { selfPid: SELF })
    expect(cls.rows).toEqual([])
    expect(cls.protectedPids).toEqual(new Set([SELF]))
    expect(cls.selfPid).toBe(SELF)
    expect(cls.warnings).toEqual(['earlier', SELF_MISSING])
    expect(cls.created.get(1)).toBe(NOW - 60 * MIN)
    // The snapshot's own list is not touched.
    expect(s.warnings).toEqual(['earlier'])
  })

  it('never lists itself, its ancestors or the children it depends on', () => {
    const cls = classify(base())
    expect(cls.rows).toEqual([])
    expect(cls.protectedPids).toEqual(new Set([SELF, 10, 101]))
  })

  it('lists the git and jq a status line left frozen when its bash died, as stuck', () => {
    const git = proc(500, { name: 'git', ppid: 499, cmd: 'git --no-optional-locks status --porcelain', created: NOW - 10 * MIN, suspended: true, cpuSec: 0.01, memBytes: 4096 })
    const jq = proc(501, { name: 'jq', ppid: 498, cmd: 'jq -r .model.display_name', created: NOW - 10 * MIN + 1000, suspended: true })
    const cls = classify([...base(), git, jq])
    expect(cls.rows).toEqual([
      {
        pid: 500,
        created: NOW - 10 * MIN,
        name: 'git',
        category: 'git',
        reasons: ['orphaned', 'suspended'],
        owner: 'orphaned',
        stuck: true,
        serving: [],
        ageMs: 10 * MIN,
        cpuSec: 0.01,
        memBytes: 4096,
        // Neither 200 MB nor a CPU sample: ending it frees little (1.64.5).
        significant: false,
        command: 'git --no-optional-locks status --porcelain',
        treeSize: 1,
        tree: [500],
      },
      {
        pid: 501,
        created: NOW - 10 * MIN + 1000,
        name: 'jq',
        category: 'leftover',
        reasons: ['orphaned', 'suspended'],
        owner: 'orphaned',
        stuck: true,
        serving: [],
        ageMs: 10 * MIN - 1000,
        cpuSec: 0,
        memBytes: 0,
        significant: false,
        command: 'jq -r .model.display_name',
        treeSize: 1,
        tree: [501],
      },
    ])
  })

  it("does not take a younger process that inherited a dead parent's pid for the parent", () => {
    const git = proc(600, { name: 'git', ppid: 601, cmd: 'git fetch', created: NOW - 40 * MIN })
    const reused = proc(601, { name: 'chrome', ppid: 10, created: NOW - 2 * MIN })
    const cls = classify([...base(), git, reused])
    expect(pids(cls)).toEqual([600])
    expect(row(cls, 600)).toMatchObject({ owner: 'orphaned', reasons: ['orphaned', 'long-running'], stuck: true, category: 'git' })
    expect(row(cls, 600).parentName).toBeUndefined()
    expect(cls.children.get(601)).toBeUndefined()
  })

  it('does not take a parent created after its child for its parent, even by 1 ms, and trusts an unknown start time', () => {
    const procs = [
      ...base(),
      proc(700, { ppid: 701, created: NOW - 10 * MIN }),
      proc(701, { created: NOW - 10 * MIN + 1 }),
      proc(702, { ppid: 703, created: NOW - 10 * MIN }),
      proc(703, { created: NOW - 10 * MIN }),
      proc(704, { ppid: 703, created: 0 }),
    ]
    const cls = classify(procs)
    expect(cls.children.get(701)).toBeUndefined()
    // Started in the same millisecond: still its parent.
    expect(cls.children.get(703)).toEqual([702, 704])
    expect(classify(procs, { platform: 'linux' }).children.get(701)).toEqual([700])
    // POSIX re-parents on death, so a live ppid is always the real parent.
    expect(classify(procs, { platform: 'linux' }).children.get(703)).toEqual([702, 704])
  })

  it('treats a process that names itself as its parent as parentless', () => {
    const cls = classify([...base(), proc(800, { name: 'git', ppid: 800, cmd: 'git gc --auto', created: NOW - 10 * MIN })])
    expect(row(cls, 800).owner).toBe('orphaned')
    expect(cls.children.get(800)).toBeUndefined()
  })

  it("lists the bash an agent's Bash tool left behind, showing the command instead of the harness", () => {
    const bash = proc(910, { name: 'bash', ppid: 909, cmd: BASH_TOOL, created: NOW - 10 * MIN, memBytes: 1000 })
    const sleep = proc(911, { name: 'sleep', ppid: 910, cmd: 'sleep 999', created: NOW - 10 * MIN + 100, memBytes: 500, cpuSec: 0.5 })
    const cls = classify([...base(), bash, sleep], {}, 'C:\\Users\\Dev')
    expect(pids(cls)).toEqual([910])
    expect(row(cls, 910)).toMatchObject({
      category: 'leftover',
      owner: 'orphaned',
      reasons: ['orphaned'],
      stuck: true,
      command: 'sleep 999 && echo "done"',
      treeSize: 2,
      tree: [910, 911],
      memBytes: 1500,
      cpuSec: 0.5,
    })
    expect(row(cls, 910).detail).toBeUndefined()
    expect(row(cls, 910).mcp).toBeUndefined()
  })

  it('leaves interactive and idle shells alone even when their parent is gone', () => {
    const at = { ppid: 919, created: NOW - 10 * MIN }
    const cls = classify([
      ...base(),
      proc(920, { ...at, name: 'bash', cmd: '"C:\\Program Files\\Git\\bin\\bash.exe" --login -i' }),
      proc(921, { ...at, name: 'bash', cmd: 'bash' }),
      proc(922, { ...at, name: 'bash', cmd: 'bash -l' }),
      proc(923, { ...at, name: 'node', cmd: 'node server.js' }),
    ])
    // The shells stay unlisted; the orphaned runtime beside them is listed (Windows), but not stuck under an hour.
    expect(pids(cls)).toEqual([923])
    expect(row(cls, 923)).toMatchObject({ category: 'leftover', owner: 'orphaned', stuck: false, tree: [923] })
  })

  it('roots a row at the orphaned cmd /c that started a git, naming the git as the detail', () => {
    const cmd = proc(930, { name: 'cmd', ppid: 929, cmd: 'C:\\Windows\\system32\\cmd.exe /d /s /c "git pull"', created: NOW - 10 * MIN })
    const git = proc(931, { name: 'git', ppid: 930, cmd: 'git pull', created: NOW - 10 * MIN + 50 })
    const cls = classify([...base(), cmd, git])
    expect(pids(cls)).toEqual([930])
    expect(row(cls, 930)).toMatchObject({
      category: 'git',
      detail: 'git pull',
      command: 'C:\\Windows\\system32\\cmd.exe /d /s /c "git pull"',
      tree: [930, 931],
      treeSize: 2,
    })
  })

  it('leaves an orphaned wrapper alone unless something it started is worth ending', () => {
    const at = { ppid: 939, created: NOW - 10 * MIN }
    const cls = classify([
      ...base(),
      proc(940, { ...at, name: 'cmd', cmd: 'cmd.exe /k echo hi' }),
      proc(941, { ...at, name: 'powershell', cmd: 'powershell.exe -NoProfile -Command Get-Date' }),
      proc(942, { ...at, name: 'pwsh', cmd: 'pwsh -c "Get-Content log.txt -Wait"' }),
      proc(943, { name: 'tail', ppid: 942, cmd: 'tail -f log.txt', created: NOW - 10 * MIN + 10 }),
    ])
    expect(pids(cls)).toEqual([942])
    expect(row(cls, 942)).toMatchObject({ category: 'leftover', tree: [942, 943] })
  })

  it('shows the program name when the command line could not be read', () => {
    const cls = classify([
      ...base(),
      proc(960, { name: 'jq', ppid: 959, cmd: '', created: NOW - 10 * MIN }),
      proc(961, { name: 'bash', ppid: 959, cmd: 'bash -c run', created: NOW - 10 * MIN }),
      proc(962, { name: 'mcp-proxy', ppid: 961, cmd: '', created: NOW - 10 * MIN }),
    ])
    expect(row(cls, 960).command).toBe('jq')
    expect(row(cls, 961)).toMatchObject({ category: 'leftover', mcp: true, detail: 'mcp-proxy', tree: [961, 962] })
  })

  it('never marks a tree that is serving a port as stuck', () => {
    const bash = proc(950, { name: 'bash', ppid: 949, cmd: 'bash -c "python -m http.server 8000"', created: NOW - 10 * MIN })
    const py = proc(951, { name: 'python', ppid: 950, cmd: 'python -m http.server 8000', created: NOW - 10 * MIN + 10 })
    const listening = new Map([
      [951, [8000]],
      [950, [8000, 443]],
    ])
    const cls = classify([...base(), bash, py], { listening })
    expect(row(cls, 950)).toMatchObject({ stuck: false, serving: [443, 8000], reasons: ['orphaned'] })
  })

  it('marks nothing stuck when the port table could not be read, and passes the warning on', () => {
    const git = proc(500, { name: 'git', ppid: 499, cmd: 'git status', created: NOW - 10 * MIN, suspended: true })
    const cls = classify([...base(), git], { listening: null, warnings: [PORTS_UNKNOWN] })
    expect(row(cls, 500)).toMatchObject({ stuck: false, serving: [], reasons: ['orphaned', 'suspended'] })
    expect(cls.warnings).toEqual([PORTS_UNKNOWN])
  })

  it('does not call a git frozen for under a minute frozen', () => {
    const bash = proc(970, { name: 'bash', ppid: 969, cmd: 'bash -c "git status"', created: NOW - 10 * MIN })
    const git = proc(971, { name: 'git', ppid: 970, cmd: 'git status', created: NOW - 30_000, suspended: true })
    const cls = classify([...base(), bash, git])
    expect(pids(cls)).toEqual([970])
    // Not frozen, and a git that started half a minute ago may still be working: not stuck yet.
    expect(row(cls, 970)).toMatchObject({ category: 'git', reasons: ['orphaned'], stuck: false, detail: 'git status' })
  })

  it('lists a headless agent a scheduled job started, as external and not stuck', () => {
    const task = proc(1000, { name: 'taskhostw', ppid: 5, cmd: 'taskhostw.exe', created: NOW - 600 * MIN })
    const ps = proc(1001, { name: 'powershell', ppid: 1000, cmd: 'powershell.exe -NoProfile -File C:\\jobs\\daily.ps1', created: NOW - 21 * MIN })
    const claude = proc(1002, {
      name: 'claude',
      ppid: 1001,
      cmd: 'claude -p "triage ticket 73138" --output-format stream-json',
      created: NOW - 20 * MIN,
      cpuSec: 12,
      memBytes: 300,
    })
    const cls = classify([...base(), task, ps, claude])
    expect(cls.rows).toEqual([
      {
        pid: 1002,
        created: NOW - 20 * MIN,
        name: 'claude',
        category: 'agent',
        agent: 'claude',
        reasons: ['headless'],
        owner: 'external',
        parentName: 'powershell',
        stuck: false,
        serving: [],
        ageMs: 20 * MIN,
        cpuSec: 12,
        memBytes: 300,
        significant: false,
        command: 'claude -p "triage ticket 73138" --output-format stream-json',
        treeSize: 1,
        tree: [1002],
        agentRelated: true,
      },
    ])
  })

  it('only calls an orphaned agent stuck after an hour, since it may be a deliberate nohup job', () => {
    const young = proc(1100, { name: 'claude', ppid: 1099, cmd: 'claude -p "x"', created: NOW - 30 * MIN })
    const old = proc(1101, { name: 'claude', ppid: 1099, cmd: 'claude -p "y"', created: NOW - 90 * MIN })
    const cls = classify([...base(), young, old])
    expect(pids(cls)).toEqual([1101, 1100])
    expect(row(cls, 1101)).toMatchObject({ stuck: true, reasons: ['headless', 'orphaned'], owner: 'orphaned', agent: 'claude' })
    expect(row(cls, 1100)).toMatchObject({ stuck: false, reasons: ['headless', 'orphaned'] })
  })

  it('lists a headless agent Termpolis launched itself, while every other child stays protected', () => {
    const claude = proc(1200, { name: 'claude', ppid: SELF, cmd: 'claude -p "second opinion"', created: NOW - 5 * MIN })
    const cls = classify([...base(), claude])
    expect(row(cls, 1200)).toMatchObject({ owner: 'termpolis', parentName: 'termpolis', reasons: ['headless'], stuck: false })
    expect(cls.protectedPids.has(1200)).toBe(false)
    expect(cls.protectedPids.has(101)).toBe(true)
  })

  it('lists a git that has run for half an hour in a Termpolis terminal as long-running', () => {
    const shell = proc(1300, { name: 'pwsh', ppid: SELF, cmd: 'pwsh.exe -NoLogo', created: NOW - 100 * MIN })
    const git = proc(1301, { name: 'git', ppid: 1300, cmd: 'git fetch --all', created: NOW - 45 * MIN })
    const fresh = proc(1302, { name: 'git', ppid: 1300, cmd: 'git fetch origin', created: NOW - 29 * MIN })
    const cls = classify([...base(), shell, git, fresh])
    expect(pids(cls)).toEqual([1301])
    expect(row(cls, 1301)).toMatchObject({ owner: 'termpolis', parentName: 'pwsh', reasons: ['long-running'], category: 'git', stuck: false })
  })

  it('lists nested agents once, rooted at the outermost', () => {
    const outer = proc(1401, { name: 'claude', ppid: 20, cmd: 'claude -p "review" --output-format stream-json', created: NOW - 20 * MIN })
    // Started in the same millisecond with a lower pid, so it is visited first and has to defer to its parent.
    const inner = proc(1400, { name: 'claude', ppid: 1401, cmd: 'claude -p "sub-task"', created: NOW - 20 * MIN })
    const cls = classify([...base(), code(), outer, inner])
    expect(pids(cls)).toEqual([1401])
    expect(row(cls, 1401)).toMatchObject({ tree: [1401, 1400], owner: 'external', parentName: 'code' })
    expect(row(cls, 1401).detail).toBeUndefined()
  })

  it('keeps a frozen git its own row, even under an agent', () => {
    const agent = proc(1410, { name: 'codex', ppid: 20, cmd: 'codex exec "fix the build"', created: NOW - 20 * MIN })
    const git = proc(1411, { name: 'git', ppid: 1410, cmd: 'git status', created: NOW - 2 * MIN, suspended: true })
    const cls = classify([...base(), code(), agent, git])
    expect(pids(cls)).toEqual([1411, 1410])
    expect(row(cls, 1411)).toMatchObject({ stuck: true, reasons: ['suspended'], parentName: 'codex' })
    expect(row(cls, 1410)).toMatchObject({ agent: 'codex', tree: [1410], stuck: false })
  })

  it('roots an orphaned shell that ran an agent as an agent row, naming the agent as the detail', () => {
    const bash = proc(1450, { name: 'bash', ppid: 1449, cmd: 'bash -c "claude -p hi"', created: NOW - 71 * MIN })
    const claude = proc(1451, { name: 'claude', ppid: 1450, cmd: 'claude -p hi', created: NOW - 70 * MIN })
    const cls = classify([...base(), bash, claude])
    expect(pids(cls)).toEqual([1450])
    expect(row(cls, 1450)).toMatchObject({ category: 'agent', agent: 'claude', detail: 'claude -p hi', reasons: ['headless', 'orphaned'], stuck: true })
  })

  it('lists long-running git once per tree, and never a git waiting on a pager or an editor', () => {
    const fetch = proc(1500, { name: 'git', ppid: 20, cmd: 'git fetch origin', created: NOW - 40 * MIN })
    // Started in the same millisecond with a lower pid, so it is visited first and has to defer to its parent.
    const remote = proc(1499, { name: 'git-remote-https', ppid: 1500, cmd: 'git-remote-https origin https://github.com/x/y.git', created: NOW - 40 * MIN })
    const log = proc(1600, { name: 'git', ppid: 20, cmd: 'git log', created: NOW - 40 * MIN })
    const less = proc(1601, { name: 'less', ppid: 1600, cmd: 'less', created: NOW - 40 * MIN + 10 })
    const rebase = proc(1700, { name: 'git', ppid: 20, cmd: 'git rebase -i HEAD~3', created: NOW - 40 * MIN })
    const sh = proc(1701, { name: 'sh', ppid: 1700, cmd: 'sh -c "vim .git/rebase-merge/git-rebase-todo"', created: NOW - 40 * MIN + 10 })
    const vim = proc(1702, { name: 'vim', ppid: 1701, cmd: 'vim .git/rebase-merge/git-rebase-todo', created: NOW - 40 * MIN + 20 })
    const cls = classify([...base(), code(), fetch, remote, log, less, rebase, sh, vim])
    expect(pids(cls)).toEqual([1500])
    expect(row(cls, 1500)).toMatchObject({
      tree: [1500, 1499],
      reasons: ['long-running'],
      category: 'git',
      owner: 'external',
      parentName: 'code',
      stuck: false,
    })
  })

  it('never lists git daemons, or a git whose command line it could not read', () => {
    const at = { ppid: 1799, created: NOW - 10 * MIN, name: 'git' }
    const cls = classify([
      ...base(),
      proc(1800, { ...at, cmd: 'git fsmonitor--daemon run' }),
      proc(1801, { ...at, cmd: 'git -C C:\\repo credential-cache--daemon C:\\sock' }),
      proc(1802, { ...at, cmd: 'git daemon --reuseaddr' }),
      proc(1803, { ...at, cmd: 'git cat-file --batch-check' }),
      proc(1804, { ...at, cmd: '' }),
      proc(1805, { ...at, cmd: 'git cat-file -p HEAD' }),
      proc(1806, { ...at, cmd: 'git --version' }),
    ])
    expect(pids(cls)).toEqual([1805, 1806])
  })

  it('lists a leftover MCP server, with the home directory shortened to ~', () => {
    const node = proc(1850, {
      name: 'node',
      ppid: 1849,
      cmd: '"C:\\Program Files\\nodejs\\node.exe" C:\\Users\\Dev\\.termpolis\\mcp-adapter.cjs --port 7777',
      created: NOW - 10 * MIN,
    })
    const cls = classify([...base(), node], {}, 'C:\\Users\\Dev')
    expect(row(cls, 1850)).toMatchObject({
      category: 'leftover',
      mcp: true,
      stuck: true,
      command: '"C:\\Program Files\\nodejs\\node.exe" ~\\.termpolis\\mcp-adapter.cjs --port 7777',
    })
    expect(row(cls, 1850).detail).toBeUndefined()
  })

  it('lists an orphaned helper of a crashed Termpolis, but never another Termpolis window', () => {
    const at = { name: 'termpolis', ppid: 1899, created: NOW - 30 * MIN }
    const helper = proc(1900, { ...at, cmd: '"C:\\Program Files\\Termpolis\\Termpolis.exe" --type=gpu-process --field-trial-handle=1' })
    const other = proc(1901, { ...at, cmd: '"C:\\Program Files\\Termpolis\\Termpolis.exe"' })
    const cls = classify([...base(), helper, other])
    expect(pids(cls)).toEqual([1900])
    expect(row(cls, 1900)).toMatchObject({ category: 'leftover', stuck: true, owner: 'orphaned' })
  })

  it('lists an orphaned console host on Windows only', () => {
    const host = proc(1950, { name: 'openconsole', ppid: 1949, cmd: 'OpenConsole.exe --headless', created: NOW - 10 * MIN })
    expect(pids(classify([...base(), host]))).toEqual([1950])
    expect(pids(classify([...base(), host], { platform: 'linux' }))).toEqual([])
  })

  it('lists only processes in its own Windows session', () => {
    const git = proc(1960, { name: 'git', ppid: 1959, cmd: 'git status', created: NOW - 10 * MIN, scope: 0 })
    expect(classify([...base(), git]).rows).toEqual([])
  })

  it('puts stuck rows first, then the oldest', () => {
    const frozen = proc(2100, { name: 'git', ppid: 2099, cmd: 'git status', created: NOW - 6 * MIN, suspended: true })
    const older = proc(2101, { name: 'claude', ppid: 20, cmd: 'claude -p a', created: NOW - 50 * MIN })
    const newer = proc(2102, { name: 'codex', ppid: 20, cmd: 'codex exec b', created: NOW - 40 * MIN })
    const unknown = proc(2103, { name: 'gemini', ppid: 20, cmd: 'gemini -p c', created: 0 })
    const cls = classify([...base(), code(), newer, unknown, frozen, older])
    expect(pids(cls)).toEqual([2100, 2101, 2102, 2103])
    expect(row(cls, 2103).ageMs).toBe(0)
  })

  it('never lists the agent that launched Termpolis', () => {
    const launcher = proc(2200, { name: 'claude', ppid: 2199, cmd: 'claude -p "run the e2e suite"', created: NOW - 200 * MIN })
    const self = proc(SELF, { name: 'termpolis', ppid: 2200, cmd: 'Termpolis.exe', created: NOW - 120 * MIN })
    const cls = classify([launcher, self])
    expect(cls.rows).toEqual([])
    expect(cls.protectedPids).toEqual(new Set([SELF, 2200]))
  })

  it('never lists an agent someone is using in a terminal, or the MCP servers it started', () => {
    // A terminal whose parent went away while the session inside it carries on.
    const wrapper = proc(3000, { name: 'cmd', ppid: 2999, cmd: 'C:\\Windows\\system32\\cmd.exe /d /s /c "claude"', created: NOW - 90 * MIN })
    const claude = proc(3001, { name: 'claude', ppid: 3000, cmd: 'claude', created: NOW - 90 * MIN + 50 })
    const mcp = proc(3002, { name: 'npx', ppid: 3001, cmd: 'npx -y @playwright/mcp@latest', created: NOW - 89 * MIN })
    // An agent started with --mcp-config is a client of MCP servers, not one itself.
    const viaNode = proc(3010, {
      name: 'node',
      ppid: 3009,
      cmd: String.raw`node C:\Users\Dev\AppData\Roaming\npm\node_modules\@anthropic-ai\claude-code\cli.js --mcp-config C:\Users\Dev\mcp.json`,
      created: NOW - 90 * MIN,
    })
    expect(classify([...base(), wrapper, claude, mcp, viaNode]).rows).toEqual([])
  })

  it('lists an orphaned headless agent that is waiting on an editor window, but never calls it stuck', () => {
    const claude = proc(3100, { name: 'claude', ppid: 3099, cmd: 'claude -p "commit the fix"', created: NOW - 90 * MIN })
    const git = proc(3101, { name: 'git', ppid: 3100, cmd: 'git commit', created: NOW - 5 * MIN })
    const editor = proc(3102, { name: 'code', ppid: 3101, cmd: 'code --wait .git/COMMIT_EDITMSG', created: NOW - 5 * MIN + 10 })
    const cls = classify([...base(), claude, git, editor])
    expect(pids(cls)).toEqual([3100])
    expect(row(cls, 3100)).toMatchObject({
      category: 'agent',
      reasons: ['headless', 'orphaned'],
      owner: 'orphaned',
      stuck: false,
      tree: [3100, 3101, 3102],
    })
  })

  it('never lists an orphaned git that is waiting on an editor, however long it has waited', () => {
    const commit = (pid: number, created: number): ProcRecord[] => [
      proc(pid, { name: 'git', ppid: pid - 1, cmd: '"C:\\Program Files\\Git\\mingw64\\bin\\git.exe" commit', created }),
      proc(pid + 1, { name: 'vim', ppid: pid, cmd: 'vim .git/COMMIT_EDITMSG', created: created + 10 }),
    ]
    expect(classify([...base(), ...commit(3200, NOW - 10 * MIN), ...commit(3210, NOW - 45 * MIN)]).rows).toEqual([])
  })

  it('judges a tree by its root, so a frozen process inside never makes a healthy agent stuck', () => {
    const agent = proc(3300, { name: 'claude', ppid: 20, cmd: 'claude -p "build it"', created: NOW - 20 * MIN })
    const rustc = proc(3301, { name: 'rustc', ppid: 3300, cmd: 'rustc src/main.rs', created: NOW - 5 * MIN, suspended: true })
    const cls = classify([...base(), code(), agent, rustc])
    expect(pids(cls)).toEqual([3300])
    expect(row(cls, 3300)).toMatchObject({ reasons: ['headless'], owner: 'external', stuck: false, tree: [3300, 3301] })
  })

  it('gives a frozen git its own row before an orphaned agent can claim it, so only the git is stuck', () => {
    const agent = proc(3400, { name: 'claude', ppid: 3399, cmd: 'claude -p "x"', created: NOW - 10 * MIN })
    const git = proc(3401, { name: 'git', ppid: 3400, cmd: 'git status', created: NOW - 2 * MIN, suspended: true })
    const cls = classify([...base(), agent, git])
    expect(pids(cls)).toEqual([3401, 3400])
    expect(row(cls, 3401)).toMatchObject({ stuck: true, reasons: ['suspended'], owner: 'external', parentName: 'claude', tree: [3401] })
    expect(row(cls, 3400)).toMatchObject({ stuck: false, reasons: ['headless', 'orphaned'], owner: 'orphaned', tree: [3400] })
  })

  it('still lists a long-running git whose editor froze, since nobody can type into a frozen editor', () => {
    const git = proc(3500, { name: 'git', ppid: 20, cmd: 'git commit', created: NOW - 45 * MIN })
    const vim = proc(3501, { name: 'vim', ppid: 3500, cmd: 'vim .git/COMMIT_EDITMSG', created: NOW - 45 * MIN + 10, suspended: true })
    const cls = classify([...base(), code(), git, vim])
    expect(pids(cls)).toEqual([3500])
    expect(row(cls, 3500)).toMatchObject({ reasons: ['long-running'], stuck: false, tree: [3500, 3501] })
  })

  it('still ends a frozen git gc: frozen, it is not doing any maintenance', () => {
    const gc = proc(3600, { name: 'git', ppid: 3599, cmd: 'git gc --auto', created: NOW - 45 * MIN, suspended: true })
    const cls = classify([...base(), gc])
    expect(row(cls, 3600)).toMatchObject({ owner: 'orphaned', reasons: ['orphaned', 'suspended'], stuck: true })
  })

  it.each(['gui', 'citool', 'difftool --dir-diff', 'mergetool', '-c mergetool.keepBackup=false mergetool'])(
    'never lists git %s: someone is working in its window',
    (sub) => {
      const attached = proc(3700, { name: 'git', ppid: 20, cmd: `git ${sub}`, created: NOW - 45 * MIN })
      const orphaned = proc(3710, { name: 'git', ppid: 3709, cmd: `git ${sub}`, created: NOW - 45 * MIN })
      // What the merge tool opened is not a known editor, so only the subcommand says someone is there.
      const meld = proc(3711, { name: 'meld', ppid: 3710, cmd: 'meld LOCAL BASE REMOTE', created: NOW - 45 * MIN + 10 })
      expect(classify([...base(), code(), attached, orphaned, meld]).rows).toEqual([])
    },
  )

  it.each([
    'less', 'more', 'most', 'moar', 'ov', 'vim', 'vi', 'gvim', 'mvim', 'nvim', 'nvim-qt', 'neovide',
    'nano', 'pico', 'micro', 'joe', 'mcedit', 'hx', 'helix', 'kak', 'emacs', 'emacsclient', 'code',
    'code-insiders', 'code - insiders', 'codium', 'vscodium', 'cursor', 'windsurf', 'zed', 'zeditor',
    'subl', 'sublime_text', 'mate', 'bbedit', 'gedit', 'kate', 'notepad', 'notepad++', 'gitk', 'git-gui',
  ])('never lists a git waiting on %s', (name) => {
    const tree = (child: string): ProcRecord[] => [
      proc(3800, { name: 'bash', ppid: 20, cmd: 'bash', created: NOW - 50 * MIN }),
      proc(3801, { name: 'git', ppid: 3800, cmd: 'git commit', created: NOW - 45 * MIN }),
      proc(3802, { name: child, ppid: 3801, cmd: `${child} .git/COMMIT_EDITMSG`, created: NOW - 45 * MIN + 10 }),
    ]
    expect(classify([...base(), code(), ...tree(name)]).rows).toEqual([])
    // The control: a child nobody types into.
    expect(pids(classify([...base(), code(), ...tree('cat')]))).toEqual([3801])
  })
})

describe('frozen processes (Windows)', () => {
  const cases: { what: string; over: Partial<ProcRecord>; parent: 'app' | 'none' | Partial<ProcRecord>; listed: boolean }[] = [
    { what: 'git', over: { name: 'git', cmd: 'git status' }, parent: 'app', listed: true },
    { what: 'a shell running a command', over: { name: 'bash', cmd: 'bash -c x' }, parent: 'app', listed: true },
    { what: 'an idle shell', over: { name: 'bash', cmd: 'bash' }, parent: 'app', listed: false },
    { what: 'cmd /c', over: { name: 'cmd', cmd: 'cmd /c x' }, parent: 'app', listed: true },
    { what: 'a headless agent', over: { name: 'claude', cmd: 'claude -p x' }, parent: 'app', listed: true },
    { what: 'an MCP server', over: { name: 'node', cmd: 'node mcp-server.js' }, parent: 'app', listed: true },
    { what: 'an agent that is a client of MCP servers', over: { name: 'node', cmd: String.raw`node C:\npm\node_modules\@anthropic-ai\claude-code\cli.js --mcp-config mcp.json` }, parent: 'app', listed: false },
    { what: 'a script a shell started', over: { name: 'node', cmd: 'node build.js' }, parent: { name: 'bash', cmd: 'bash' }, listed: true },
    { what: 'a script a wrapper started', over: { name: 'python', cmd: 'python job.py' }, parent: { name: 'powershell', cmd: 'powershell' }, listed: true },
    { what: 'a script whose parent is gone', over: { name: 'node', cmd: 'node build.js' }, parent: 'none', listed: true },
    { what: 'a runtime an app started', over: { name: 'node', cmd: 'node build.js' }, parent: 'app', listed: false },
    { what: 'an app', over: { name: 'notepad', cmd: 'notepad.exe' }, parent: 'app', listed: false },
  ]
  it.each(cases)('$what → listed: $listed', ({ over, parent, listed }) => {
    const procs = [...base(), code()]
    let ppid = 20
    if (parent === 'none') ppid = 2999
    else if (parent !== 'app') {
      procs.push(proc(2001, { ppid: 20, created: NOW - 50 * MIN, ...parent }))
      ppid = 2001
    }
    procs.push(proc(2002, { ppid, created: NOW - 2 * MIN, suspended: true, ...over }))
    const cls = classify(procs)
    expect(pids(cls)).toEqual(listed ? [2002] : [])
    if (listed) expect(row(cls, 2002)).toMatchObject({ stuck: true, reasons: expect.arrayContaining(['suspended']) })
  })

  it('ignores a process frozen for less than a minute', () => {
    const git = proc(2002, { name: 'git', cmd: 'git status', ppid: 20, created: NOW - 30_000, suspended: true })
    expect(classify([...base(), code(), git]).rows).toEqual([])
  })
})

describe('Git Bash programs (Windows)', () => {
  it('hangs a Git Bash program whose Windows parent exited under its POSIX parent', () => {
    const cls = classify([...base(), ...pipeline()], { msysParents: new Map([[302, 300]]) })
    expect(cls.rows).toEqual([])
    expect(cls.children.get(300)).toEqual([302])
  })

  it('calls it orphaned once its own install says it has no parent', () => {
    const cls = classify([...base(), ...pipeline()], { msysParents: new Map([[302, 0]]) })
    expect(pids(cls)).toEqual([302])
    expect(row(cls, 302)).toMatchObject({ owner: 'orphaned', reasons: ['orphaned'], stuck: true, category: 'leftover' })
  })

  it('does not call it orphaned when its install was not asked, unlike a native program', () => {
    const jq = proc(303, { name: 'jq', ppid: 399, cmd: '"C:\\Tools\\jq.exe" .', created: NOW - 20 * MIN })
    const overs: Partial<ProcSnapshot>[] = [{}, { msysParents: new Map() }]
    for (const over of overs) expect(pids(classify([...base(), ...pipeline(), jq], over))).toEqual([303])
  })

  it('never hangs anything under the System Idle process, whose pid is 0', () => {
    const idle = proc(0, { name: 'system idle process', scope: 0, created: 0 })
    const cls = classify([idle, ...base(), ...pipeline()], { msysParents: new Map([[302, 0]]) })
    expect(row(cls, 302).owner).toBe('orphaned')
    expect(cls.children.get(0) ?? []).not.toContain(302)
  })

  it('offers a pipeline whose shell lost its parent as one row, stages included', () => {
    const procs = [...base(), ...pipeline()].map((p) => (p.pid === 300 ? { ...p, ppid: 299 } : p))
    const cls = classify(procs, {
      msysParents: new Map([
        [300, 0],
        [302, 300],
      ]),
    })
    expect(pids(cls)).toEqual([300])
    expect(row(cls, 300)).toMatchObject({ owner: 'orphaned', stuck: true, treeSize: 2, tree: [300, 302] })
  })
})

describe('orphaned runtimes (Windows)', () => {
  /** The Node.js installer's node.exe, as WMI resolves it. */
  const NODE_EXE = String.raw`C:\Program Files\nodejs\node.exe`
  /** Another app's own node.exe, which it ships in its own folder. */
  const VENDOR_NODE = String.raw`C:\Program Files\VendorApp\resources\node.exe`
  /** A node (or other runtime) left running after the Git Bash that started it exited, with a worker of its own. */
  const orphan = (over: Partial<ProcRecord> = {}): ProcRecord[] => [
    proc(940, { name: 'node', ppid: 2999, cmd: String.raw`"C:\Program Files\nodejs\node.exe" C:\Users\Dev\.claude\statusline.js`, exe: NODE_EXE, created: NOW - 61 * MIN, ...over }),
    proc(941, { name: 'node', ppid: 940, cmd: 'node worker.js', created: (over.created ?? NOW - 61 * MIN) + 100 }),
  ]

  it.each([
    ['node', NODE_EXE],
    ['python', String.raw`C:\Users\Dev\AppData\Local\Programs\Python\Python312\python.exe`],
    ['uv', String.raw`C:\Users\Dev\.local\bin\uv.exe`],
    ['uvx', String.raw`C:\Users\Dev\.local\bin\uvx.exe`],
  ])('lists an orphaned %s over an hour old as a stuck leftover, with its tree', (name, exe) => {
    const cls = classify([...base(), ...orphan({ name, exe })])
    expect(pids(cls)).toEqual([940])
    expect(row(cls, 940)).toMatchObject({ category: 'leftover', owner: 'orphaned', reasons: ['orphaned'], stuck: true, tree: [940, 941], ageMs: 61 * MIN })
    expect(row(cls, 940).mcp).toBeUndefined()
  })

  it.each([
    String.raw`\\?\C:\Program Files\nodejs\node.exe`,
    String.raw`\\.\C:\Program Files\nodejs\node.exe`,
    String.raw`\\?\C:\Program Files\Python312\python.exe`,
  ])('treats a long-path prefixed install as the install: %s', (exe) => {
    const cls = classify([...base(), ...orphan({ exe })])
    expect(row(cls, 940)).toMatchObject({ category: 'leftover', owner: 'orphaned', stuck: true })
  })

  it('marks one stuck at exactly an hour old', () => {
    expect(row(classify([...base(), ...orphan({ created: NOW - 60 * MIN })]), 940).stuck).toBe(true)
  })

  it('lists one under an hour old, but does not mark it stuck', () => {
    const cls = classify([...base(), ...orphan({ created: NOW - 59 * MIN })])
    expect(pids(cls)).toEqual([940])
    expect(row(cls, 940)).toMatchObject({ category: 'leftover', owner: 'orphaned', reasons: ['orphaned'], stuck: false })
  })

  it("lists an orphan whose dead parent's pid went to another orphan half a second later, and keeps the two apart", () => {
    // The starter of 940 exited and Windows handed its pid, 2999, to the next process: here another orphaned node.
    const holder = proc(2999, { name: 'node', ppid: 3999, cmd: String.raw`"C:\Program Files\nodejs\node.exe" C:\Users\Dev\other.js`, exe: NODE_EXE, created: NOW - 61 * MIN + 500 })
    const cls = classify([...base(), ...orphan(), holder])
    expect(pids(cls).sort((a, b) => a - b)).toEqual([940, 2999])
    expect(cls.children.get(2999)).toBeUndefined()
    expect(row(cls, 940)).toMatchObject({ category: 'leftover', owner: 'orphaned', reasons: ['orphaned'], stuck: true, tree: [940, 941] })
    expect(row(cls, 2999)).toMatchObject({ category: 'leftover', owner: 'orphaned', reasons: ['orphaned'], stuck: true, tree: [2999] })
  })

  it('never lists one under 5 minutes old', () => {
    expect(classify([...base(), ...orphan({ created: NOW - 4 * MIN })]).rows).toEqual([])
  })

  it('never lists a runtime whose parent is still running', () => {
    expect(classify([...base(), code(), ...orphan({ ppid: 20 })]).rows).toEqual([])
  })

  it('never lists one from another Windows session', () => {
    expect(classify([...base(), ...orphan({ scope: 2 })]).rows).toEqual([])
  })

  it('lists one that listens on a TCP port, but never marks it stuck', () => {
    const cls = classify([...base(), ...orphan()], { listening: new Map([[941, [3000]]]) })
    expect(row(cls, 940)).toMatchObject({ owner: 'orphaned', stuck: false, serving: [3000] })
  })

  it('never lists one whose tree someone is using', () => {
    const cls = classify([...base(), ...orphan(), proc(942, { name: 'nvim', ppid: 941, cmd: 'nvim notes.md', created: NOW - 30 * MIN })])
    expect(cls.rows).toEqual([])
  })

  it.each(['linux', 'darwin'] as const)('never lists an orphaned runtime on %s', (platform) => {
    const posix = [
      proc(1, { name: platform === 'linux' ? 'systemd' : 'launchd', ppid: 0, cmd: '/sbin/init', created: NOW - 900 * MIN, scope: 0 }),
      proc(SELF, { name: 'termpolis', ppid: 1, cmd: '/opt/Termpolis/termpolis', created: NOW - 120 * MIN }),
      proc(940, { name: 'node', ppid: 1, cmd: 'node /home/dev/server.js', created: NOW - 61 * MIN }),
    ]
    expect(classify(posix, { platform }).rows).toEqual([])
  })

  it('gives an orphaned runtime whose tree holds git the git category and its 30 minutes, not the hour', () => {
    const cls = classify([
      ...base(),
      ...orphan({ created: NOW - 40 * MIN }),
      proc(943, { name: 'git', ppid: 941, cmd: 'git fetch', created: NOW - 35 * MIN }),
    ])
    expect(pids(cls)).toEqual([940])
    expect(row(cls, 940)).toMatchObject({ category: 'git', owner: 'orphaned', stuck: true, detail: 'git fetch', tree: [940, 941, 943] })
  })

  // A bare runtime is marked stuck only when it is a general-purpose install: another app's own node.exe or
  // python.exe, its launcher gone, may still be doing that app's work, and the session check does not tell them apart.
  it.each([
    ['node', NODE_EXE],
    ['node', String.raw`C:\Program Files (x86)\nodejs\node.exe`],
    ['node', String.raw`D:\Program Files\nodejs\node.exe`],
    ['node', String.raw`C:\Users\Dev\AppData\Roaming\nvm\v20.11.1\node.exe`],
    ['node', String.raw`C:\Users\Dev\AppData\Roaming\fnm\node-versions\v22.3.0\installation\node.exe`],
    ['node', String.raw`C:\Users\Dev\AppData\Local\Volta\tools\image\node\20.11.1\node.exe`],
    ['node', String.raw`C:\Users\Dev\scoop\apps\nodejs-lts\22.11.0\node.exe`],
    ['node', String.raw`C:\Users\Dev\scoop\apps\nodejs\current\node.exe`],
    ['python', String.raw`C:\Users\Dev\scoop\apps\python\3.12.4\python.exe`],
    ['python', String.raw`C:\Program Files\Python312\python.exe`],
    ['pythonw', String.raw`C:\Program Files (x86)\Python311-32\pythonw.exe`],
    ['python', String.raw`C:\Users\Dev\AppData\Local\Programs\Python\Python312\python.exe`],
    ['pythonw', String.raw`C:\Users\Dev\AppData\Local\Programs\Python\Python311-32\pythonw.exe`],
    ['python3.12', String.raw`C:\Program Files\WindowsApps\PythonSoftwareFoundation.Python.3.12_3.12.2032.0_x64__qbz5n2kfra8p0\python3.12.exe`],
    ['python', String.raw`C:\Program Files\WindowsApps\PythonSoftwareFoundation.Python.3.12_3.12.2032.0_x64__qbz5n2kfra8p0\python.exe`],
    ['python', String.raw`C:\Users\Dev\AppData\Roaming\uv\python\cpython-3.12.7-windows-x86_64-none\python.exe`],
    ['uv', String.raw`C:\Users\Dev\.local\bin\uv.exe`],
    ['uvx', String.raw`C:\Users\Dev\.local\bin\uvx.exe`],
    ['node', String.raw`c:\program files\nodejs\node.exe`],
    ['node', String.raw`C:\PROGRAM FILES\NODEJS\NODE.EXE`],
  ])('marks an orphaned %s from a general-purpose install stuck at an hour: %s', (name, exe) => {
    expect(row(classify([...base(), ...orphan({ name, exe, created: NOW - 60 * MIN })]), 940)).toMatchObject({ category: 'leftover', stuck: true })
  })

  it.each([
    String.raw`C:\Program Files\VendorApp\resources\node.exe`,
    String.raw`C:\hostedtoolcache\windows\node\22.11.0\x64\node.exe`,
    String.raw`C:\Program Files\nodejs\tools\node.exe`,
    String.raw`C:\Apps\Program Files\nodejs\node.exe`,
    // The prefix is stripped before matching, so only a path that is not an install under it stays unmarked.
    String.raw`\\?\C:\Program Files\VendorApp\resources\node.exe`,
    String.raw`\\?\UNC\host\share\Program Files\nodejs\node.exe`,
    String.raw`C:\Program Files\VendorApp\python\python.exe`,
    String.raw`C:\Users\Dev\AppData\Local\Programs\VendorApp\python\python.exe`,
    String.raw`C:\Users\Dev\AppData\Local\VendorApp\.local\bin\node.exe`,
  ])('lists an orphaned runtime from any other path as a leftover, but never marks it stuck: %s', (exe) => {
    const cls = classify([...base(), ...orphan({ exe, created: NOW - 600 * MIN })])
    expect(pids(cls)).toEqual([940])
    expect(row(cls, 940)).toMatchObject({ category: 'leftover', owner: 'orphaned', reasons: ['orphaned'], stuck: false, tree: [940, 941] })
  })

  it.each([
    ['no executable', {}],
    ['an empty one', { exe: '' }],
  ])('lists an orphaned runtime with %s as a leftover, but never marks it stuck', (_label, exe) => {
    const [root, worker] = orphan({ created: NOW - 600 * MIN })
    const { exe: _dropped, ...bare } = root
    const cls = classify([...base(), { ...bare, ...exe }, worker])
    expect(row(cls, 940)).toMatchObject({ category: 'leftover', owner: 'orphaned', stuck: false })
  })

  it("never marks another app's own node stuck because its tree holds git", () => {
    const cls = classify([
      ...base(),
      ...orphan({ exe: VENDOR_NODE, created: NOW - 600 * MIN }),
      proc(943, { name: 'git', ppid: 941, cmd: 'git fetch', created: NOW - 35 * MIN }),
    ])
    expect(row(cls, 940)).toMatchObject({ category: 'git', owner: 'orphaned', stuck: false, tree: [940, 941, 943] })
  })

  it("never marks another app's own node stuck because its tree holds a headless agent", () => {
    const cls = classify([
      ...base(),
      ...orphan({ exe: VENDOR_NODE, created: NOW - 600 * MIN }),
      proc(944, { name: 'claude', ppid: 941, cmd: 'claude -p hi', created: NOW - 300 * MIN }),
    ])
    expect(row(cls, 940)).toMatchObject({ category: 'agent', owner: 'orphaned', stuck: false })
  })

  it('still marks an orphaned MCP server stuck as soon as it is listed, wherever its node lives', () => {
    const cls = classify([...base(), proc(951, { name: 'node', ppid: 2999, cmd: 'node mcp-server.js', exe: VENDOR_NODE, created: NOW - 10 * MIN })])
    expect(row(cls, 951)).toMatchObject({ category: 'leftover', owner: 'orphaned', mcp: true, stuck: true })
  })

  it('still marks an orphaned MCP server stuck as soon as it is listed', () => {
    const cls = classify([...base(), proc(950, { name: 'node', ppid: 2999, cmd: 'node mcp-server.js', created: NOW - 10 * MIN })])
    expect(row(cls, 950)).toMatchObject({ category: 'leftover', owner: 'orphaned', mcp: true, stuck: true })
  })
})

describe('which shells count as running a command', () => {
  it.each([
    ['bash', false],
    ['bash --login -i', false],
    ['bash script.sh', true],
    ['bash --', false],
    ['bash -- script.sh', true],
    ['fish --command=ls', true],
    ['fish --command ls', true],
    ['bash -o pipefail', false],
    ['bash -o pipefail s.sh', true],
    ['bash --rcfile x.rc', false],
    ['bash -lc x', true],
    ['bash -ic x', false],
    ['bash -e -x', false],
    ['bash +x s.sh', true],
  ])('%s → %s', (cmd, listed) => {
    const shell = proc(3000, { name: cmd.split(' ')[0], ppid: 10, cmd, created: NOW - 2 * MIN, suspended: true })
    expect(pids(classify([...base(), shell]))).toEqual(listed ? [3000] : [])
  })
})

describe('which wrappers count as running a command', () => {
  it.each([
    ['powershell -NoProfile -Command x', true],
    ['powershell -NoExit -Command x', false],
    ['pwsh script.ps1', true],
    ['pwsh -NoExit script.ps1', false],
    ['powershell -File x.ps1', true],
    ['pwsh -c x', true],
    ['powershell -ec ZQBjAGgAbwA=', true],
    ['powershell -ExecutionPolicy Bypass -File x.ps1', true],
    ['powershell -ep Bypass x.ps1', true],
    ['powershell -noe -c x', false],
    ['pwsh --Command x', true],
    ['powershell /Command x', true],
    ['powershell -com x', true],
    ['powershell -NoLogo', false],
    ['powershell -co', false],
    ['cmd /d /s /c "x"', true],
    ['cmd /R x', true],
    ['cmd /k x', false],
    ['cmd git status', false],
    ['cmd /q', false],
  ])('%s → %s', (cmd, listed) => {
    const wrapper = proc(3100, { name: cmd.split(' ')[0], ppid: 10, cmd, created: NOW - 2 * MIN, suspended: true })
    expect(pids(classify([...base(), wrapper]))).toEqual(listed ? [3100] : [])
  })
})

describe('which processes count as a headless agent', () => {
  it.each([
    ['claude', 'claude -p hi', 'claude'],
    ['claude', 'claude --print hi', 'claude'],
    ['claude', 'claude --output-format=stream-json', 'claude'],
    ['claude', 'claude --input-format stream-json', 'claude'],
    ['claude', 'claude mcp serve', 'claude'],
    ['claude', 'claude', null],
    ['claude', 'claude mcp list', null],
    ['claude', 'claude mcp', null],
    ['codex', 'codex exec "fix it"', 'codex'],
    ['codex', 'codex -m gpt-5 exec x', 'codex'],
    ['codex', 'codex --full-auto e x', 'codex'],
    ['codex', 'codex -m exec', null],
    ['codex', 'codex "fix"', null],
    ['codex-x86_64-pc-windows-msvc', 'codex-x86_64-pc-windows-msvc.exe app-server', 'codex'],
    ['gemini', 'gemini -p hi', 'gemini'],
    ['gemini', 'gemini --prompt=hi', 'gemini'],
    ['gemini', 'gemini --acp', 'gemini'],
    ['agy', 'agy -p hi', 'gemini'],
    ['gemini', 'gemini', null],
    ['node', '"C:\\Program Files\\nodejs\\node.exe" C:\\Users\\Dev\\AppData\\Roaming\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js -p hi', 'claude'],
    ['node', 'node /usr/local/lib/node_modules/@google/gemini-cli/dist/index.js --prompt=x', 'gemini'],
    ['node', 'node /usr/local/bin/claude -p x', 'claude'],
    ['node', 'node --require x.js /opt/codex.js exec', 'codex'],
    ['node', 'node --inspect claude.mjs -p x', 'claude'],
    ['node', 'node -- claude -p', 'claude'],
    ['node', 'node -e "claude -p"', null],
    ['node', 'node --eval=x claude -p', null],
    ['node', 'node --', null],
    ['node', 'node --inspect', null],
    ['node', 'node server.js -p', null],
    ['python3.12', 'python3.12 /opt/claude -p x', 'claude'],
    ['pythonw', 'pythonw C:\\tools\\gemini -p x', 'gemini'],
    ['npm exec @openai/codex', 'npm exec @openai/codex exec x', 'codex'],
    // The wrapper is not the agent: the agent is the runtime it starts.
    ['cmd', 'cmd /c npx @anthropic-ai/claude-code -p x', null],
  ])('%s: %s → %s', (name, cmd, agent) => {
    const cls = classify([...base(), proc(3200, { name, ppid: 10, cmd, created: NOW - 2 * MIN })])
    expect(cls.rows.map((r) => r.agent)).toEqual(agent ? [agent] : [])
  })
})

describe('classifyProcesses — POSIX', () => {
  const linux = { platform: 'linux' as const }
  const u = { scope: 1000 }

  /** init → systemd --user → Termpolis → renderer. */
  function posixBase(): ProcRecord[] {
    return [
      proc(1, { name: 'systemd', ppid: 0, cmd: '/sbin/init', created: NOW - 900 * MIN, scope: 0 }),
      proc(50, { ...u, name: 'systemd', ppid: 1, cmd: '/lib/systemd/systemd --user', created: NOW - 800 * MIN }),
      proc(SELF, { ...u, name: 'termpolis', ppid: 50, cmd: '/opt/Termpolis/termpolis', created: NOW - 120 * MIN }),
      proc(101, { ...u, name: 'termpolis', ppid: SELF, cmd: '/opt/Termpolis/termpolis --type=renderer', created: NOW - 119 * MIN }),
    ]
  }

  it('treats a process adopted by init or by a systemd user instance as orphaned', () => {
    const cls = classify(
      [
        ...posixBase(),
        proc(300, { ...u, name: 'git', ppid: 1, cmd: 'git fetch', created: NOW - 40 * MIN }),
        proc(301, { ...u, name: 'git', ppid: 50, cmd: 'git pull', created: NOW - 40 * MIN }),
        // Orphaned too, but a clone may still be working ten minutes in.
        proc(302, { ...u, name: 'git', ppid: 1, cmd: 'git clone https://example.com/big.git', created: NOW - 10 * MIN }),
      ],
      linux,
    )
    expect(pids(cls)).toEqual([300, 301, 302])
    expect(row(cls, 300)).toMatchObject({ owner: 'orphaned', parentName: 'systemd', reasons: ['orphaned', 'long-running'], stuck: true })
    expect(row(cls, 301)).toMatchObject({ owner: 'orphaned', parentName: 'systemd', stuck: true })
    expect(row(cls, 302)).toMatchObject({ owner: 'orphaned', parentName: 'systemd', reasons: ['orphaned'], stuck: false })
    expect(cls.protectedPids).toEqual(new Set([SELF, 50, 1, 101]))
  })

  it('only lists an orphaned shell, wrapper or tool when it holds git, an agent or an MCP server', () => {
    const at = { ...u, created: NOW - 10 * MIN }
    const cls = classify(
      [
        ...posixBase(),
        proc(310, { ...at, name: 'bash', ppid: 1, cmd: 'bash -c "sleep 999"' }),
        proc(311, { ...at, name: 'sleep', ppid: 310, cmd: 'sleep 999' }),
        proc(312, { ...at, name: 'bash', ppid: 1, cmd: 'bash -c "git pull"' }),
        proc(313, { ...at, name: 'git', ppid: 312, cmd: 'git pull' }),
        proc(314, { ...at, name: 'tail', ppid: 1, cmd: 'tail -f /var/log/syslog' }),
        proc(315, { ...at, name: 'pwsh', ppid: 1, cmd: 'pwsh -c "git fetch"' }),
        proc(316, { ...at, name: 'git', ppid: 315, cmd: 'git fetch' }),
        proc(317, { ...at, name: 'gnome-terminal-server', ppid: 50, cmd: '/usr/libexec/gnome-terminal-server' }),
      ],
      linux,
    )
    expect(pids(cls)).toEqual([312, 315])
    expect(row(cls, 312)).toMatchObject({ category: 'git', detail: 'git pull', tree: [312, 313] })
    expect(row(cls, 315)).toMatchObject({ category: 'git', detail: 'git fetch', tree: [315, 316] })
  })

  it('does not call a stopped job stuck: on POSIX that is usually a Ctrl+Z', () => {
    const term = proc(320, { ...u, name: 'gnome-terminal-server', ppid: 50, cmd: '/usr/libexec/gnome-terminal-server', created: NOW - 100 * MIN })
    const shell = proc(321, { ...u, name: 'bash', ppid: 320, cmd: 'bash', created: NOW - 99 * MIN })
    const young = proc(322, { ...u, name: 'git', ppid: 321, cmd: 'git log -p', created: NOW - 10 * MIN, suspended: true })
    const old = proc(323, { ...u, name: 'git', ppid: 321, cmd: 'git bisect run make', created: NOW - 40 * MIN, suspended: true })
    const cls = classify([...posixBase(), term, shell, young, old], linux)
    expect(pids(cls)).toEqual([323])
    expect(row(cls, 323)).toMatchObject({ reasons: ['suspended'], stuck: false, owner: 'external', parentName: 'bash' })
  })

  it('never lists a git whose editor is stopped: on POSIX that is a Ctrl+Z someone can resume', () => {
    const term = proc(340, { ...u, name: 'gnome-terminal-server', ppid: 50, cmd: '/usr/libexec/gnome-terminal-server', created: NOW - 100 * MIN })
    const shell = proc(341, { ...u, name: 'bash', ppid: 340, cmd: 'bash', created: NOW - 99 * MIN })
    const git = proc(342, { ...u, name: 'git', ppid: 341, cmd: 'git commit', created: NOW - 45 * MIN })
    const vim = proc(343, { ...u, name: 'vim', ppid: 342, cmd: 'vim .git/COMMIT_EDITMSG', created: NOW - 45 * MIN + 10, suspended: true })
    expect(classify([...posixBase(), term, shell, git, vim], linux).rows).toEqual([])
  })

  it('lists every uid when it does not know its own, and only its own when it does', () => {
    const git = proc(330, { name: 'git', ppid: 1, cmd: 'git gc', created: NOW - 10 * MIN, scope: 0 })
    const unknownSelf = posixBase().map((p) => (p.pid === SELF ? { ...p, scope: undefined } : p))
    expect(pids(classify([...unknownSelf, git], linux))).toEqual([330])
    expect(pids(classify([...posixBase(), git], linux))).toEqual([])
  })

  it('survives cycles in the parent chain', () => {
    const cls = classify(
      [
        // Termpolis inside a loop of ancestors that are also its descendants.
        proc(SELF, { name: 'termpolis', ppid: 102, cmd: 'termpolis' }),
        proc(102, { name: 'a', ppid: 103 }),
        proc(103, { name: 'b', ppid: SELF }),
        // A git whose ancestors loop without ever reaching another git.
        proc(340, { name: 'git', ppid: 341, cmd: 'git fetch', created: NOW - 40 * MIN }),
        proc(341, { name: 'bash', ppid: 340, cmd: 'bash -c "git fetch"', created: NOW - 41 * MIN }),
      ],
      linux,
    )
    expect(cls.protectedPids).toEqual(new Set([SELF, 102, 103]))
    expect(pids(cls)).toEqual([340])
    expect(row(cls, 340)).toMatchObject({ tree: [340, 341], reasons: ['long-running'], owner: 'external', parentName: 'bash' })
  })

  it('lists an orphaned macOS helper of a crashed Termpolis', () => {
    const cls = classify(
      [
        proc(1, { name: 'launchd', ppid: 0, cmd: '/sbin/launchd', scope: 0 }),
        proc(SELF, { ...u, name: 'termpolis', ppid: 1, cmd: '/Applications/Termpolis.app/Contents/MacOS/Termpolis', created: NOW - 120 * MIN }),
        proc(400, {
          ...u,
          name: 'termpolis helper (gpu)',
          ppid: 1,
          cmd: '/Applications/Termpolis.app/Contents/Frameworks/Termpolis Helper (GPU).app/Contents/MacOS/Termpolis Helper (GPU) --type=gpu-process',
          created: NOW - 300 * MIN,
        }),
      ],
      { platform: 'darwin' },
    )
    expect(pids(cls)).toEqual([400])
    expect(row(cls, 400)).toMatchObject({ owner: 'orphaned', parentName: 'launchd', stuck: true, category: 'leftover' })
  })

  it('names the MCP server as the detail of the orphaned shell that started it', () => {
    const cls = classify(
      [
        ...posixBase(),
        proc(410, { ...u, name: 'bash', ppid: 1, cmd: 'bash -c "uvx mcp-server-fetch"', created: NOW - 10 * MIN }),
        proc(411, { ...u, name: 'uvx', ppid: 410, cmd: 'uvx mcp-server-fetch', created: NOW - 10 * MIN }),
      ],
      linux,
    )
    expect(row(cls, 410)).toMatchObject({ category: 'leftover', mcp: true, detail: 'uvx mcp-server-fetch', tree: [410, 411] })
  })

  it("gives an orphaned git half an hour, and never calls git's own gc or maintenance stuck", () => {
    const at = { ...u, name: 'git', ppid: 1, created: NOW - 45 * MIN }
    const cls = classify(
      [
        ...posixBase(),
        proc(600, { ...at, cmd: 'git gc --auto' }),
        proc(601, { ...at, cmd: 'git -C /home/dev/repo maintenance run --auto' }),
        proc(602, { ...at, cmd: 'git for-each-repo --config=maintenance.repo maintenance run --schedule=hourly' }),
        // A git whose subcommand cannot be read is not maintenance.
        proc(603, { ...at, cmd: 'git' }),
        proc(604, { ...at, cmd: 'git -c core.x=1' }),
        proc(605, { ...at, cmd: 'git push', created: NOW - 30 * MIN }),
        proc(606, { ...at, cmd: 'git push', created: NOW - 30 * MIN + 1 }),
      ],
      linux,
    )
    expect([...pids(cls)].sort((a, b) => a - b)).toEqual([600, 601, 602, 603, 604, 605, 606])
    for (const pid of [600, 601, 602]) expect(row(cls, pid)).toMatchObject({ owner: 'orphaned', reasons: ['orphaned', 'long-running'], stuck: false })
    for (const pid of [603, 604, 605]) expect(row(cls, pid)).toMatchObject({ owner: 'orphaned', reasons: ['orphaned', 'long-running'], stuck: true })
    expect(row(cls, 606)).toMatchObject({ owner: 'orphaned', reasons: ['orphaned'], stuck: false })
  })

  it('leaves a launchd job alone: its parent is launchd because that is where it belongs', () => {
    const mac = (over: Partial<ProcSnapshot>): StuckClassification =>
      classify(
        [
          proc(1, { name: 'launchd', ppid: 0, cmd: '/sbin/launchd', scope: 0 }),
          proc(SELF, { ...u, name: 'termpolis', ppid: 1, cmd: '/Applications/Termpolis.app/Contents/MacOS/Termpolis', created: NOW - 120 * MIN }),
          proc(500, { ...u, name: 'claude', ppid: 1, cmd: 'claude -p "summarize the nightly build"', created: NOW - 90 * MIN }),
        ],
        { platform: 'darwin', ...over },
      )
    expect(row(mac({ managedPids: new Set([500]) }), 500)).toMatchObject({ owner: 'external', parentName: 'launchd', reasons: ['headless'], stuck: false })
    expect(row(mac({}), 500)).toMatchObject({ owner: 'orphaned', parentName: 'launchd', reasons: ['headless', 'orphaned'], stuck: true })
  })

  it('treats a process adopted by a container init that is not systemd as orphaned', () => {
    const cls = classify(
      [
        proc(1, { ...u, name: 'tini', ppid: 0, cmd: '/sbin/tini -- /opt/Termpolis/termpolis', created: NOW - 900 * MIN }),
        proc(SELF, { ...u, name: 'termpolis', ppid: 1, cmd: '/opt/Termpolis/termpolis', created: NOW - 800 * MIN }),
        proc(700, { ...u, name: 'git', ppid: 1, cmd: 'git fetch', created: NOW - 40 * MIN }),
      ],
      linux,
    )
    expect(row(cls, 700)).toMatchObject({ owner: 'orphaned', parentName: 'tini', stuck: true })
  })
})

describe('scanStuckProcesses', () => {
  it('returns the stray agent rows without their kill trees, the heaviest first, and leaves out the rest (1.64.5)', async () => {
    const MB = 1024 * 1024
    const mcp = 'node C:\\Users\\Dev\\AppData\\Roaming\\npm\\node_modules\\@modelcontextprotocol\\server-memory\\dist\\index.js'
    const list = JSON.stringify([
      { i: 10, p: 5, n: 'explorer.exe', c: 'C:\\Windows\\Explorer.EXE', t: NOW - 600 * MIN, x: 1, s: false },
      { i: SELF, p: 10, n: 'Termpolis.exe', c: 'Termpolis.exe', t: NOW - 120 * MIN, x: 1, s: false },
      // A frozen git no agent started: stuck, but not an agent's, so not listed.
      { i: 500, p: 499, n: 'git.exe', c: 'git status', t: NOW - 10 * MIN, m: 4096, x: 1, s: true },
      // Two orphaned MCP servers: the light one after the heavy one.
      { i: 600, p: 599, n: 'node.exe', c: mcp, t: NOW - 10 * MIN, m: 20 * MB, x: 1, s: false },
      { i: 700, p: 699, n: 'node.exe', c: mcp, t: NOW - 10 * MIN, m: 300 * MB, x: 1, s: false },
    ]) + '\r\nTERMPOLIS-END {"end":5,"e":0}'
    const scan = await scanStuckProcesses({
      runner: async (bin) => ({ stdout: isList(bin) ? list : '', stderr: '' }),
      platform: 'win32',
      selfPid: SELF,
      now: () => NOW,
      homeDir: 'C:\\Users\\Dev',
      env: { SystemRoot: 'C:\\Windows' },
    })
    expect(scan.processes.map((p) => [p.pid, p.owner, p.significant, p.memBytes])).toEqual([
      [700, 'orphaned', true, 300 * MB],
      [600, 'orphaned', false, 20 * MB],
    ])
    expect(scan).toMatchObject({ scannedAt: NOW, platform: 'win32', totalProcesses: 5, warnings: [] })
    for (const p of scan.processes) {
      expect(p).not.toHaveProperty('tree')
      expect(p).not.toHaveProperty('agentRelated')
    }
    expect(scan).not.toHaveProperty('cutShort')
  })
})

describe('normalizeKillTargets', () => {
  it('refuses anything that is not a short list of pid + start time pairs', () => {
    expect(() => normalizeKillTargets('all')).toThrow('A list of processes to end is required')
    expect(() => normalizeKillTargets({ pid: 1, created: 1 })).toThrow('A list of processes to end is required')
    expect(() => normalizeKillTargets(new Array(1001).fill({ pid: 1, created: 1 }))).toThrow('At most 1000 processes can be ended at once')
    for (const bad of [null, 5, [1, 2], {}, { pid: 0, created: 1 }, { pid: -1, created: 1 }, { pid: 1.5, created: 1 }, { pid: '1', created: 1 },
      { pid: 2 ** 53, created: 1 }, { pid: 1 }, { pid: 1, created: Infinity }, { pid: 1, created: Number.NaN }, { pid: 1, created: '5' }]) {
      expect(() => normalizeKillTargets([{ pid: 9, created: 9 }, bad])).toThrow('Each process to end needs a pid and a start time')
    }
  })

  it('accepts exactly the limit, keeps the first of a repeated pid and drops extra fields', () => {
    expect(normalizeKillTargets(Array.from({ length: 1000 }, (_, i) => ({ pid: i + 1, created: 0 })))).toHaveLength(1000)
    expect(
      normalizeKillTargets([
        { pid: 5, created: 1, extra: 'x' },
        { pid: 5, created: 2 },
        { pid: 6, created: -3 },
      ]),
    ).toEqual([
      { pid: 5, created: 1 },
      { pid: 6, created: -3 },
    ])
  })
})

function stuckRow(pid: number, tree: number[], created: number): StuckRow {
  return {
    pid,
    created,
    name: 'x',
    category: 'leftover',
    reasons: ['orphaned'],
    owner: 'orphaned',
    stuck: true,
    serving: [],
    ageMs: 0,
    cpuSec: 0,
    memBytes: 0,
    command: 'x',
    treeSize: tree.length,
    tree,
    agentRelated: true,
  }
}

/**
 * Row 10 owns 11 and — to prove the kill-time guard — also lists the protected 12 and this
 * process (1). 13 is a child of 10 that belongs to no row. Row 20 stands alone.
 */
function killCls(extra: StuckRow[] = []): StuckClassification {
  return {
    rows: [stuckRow(10, [10, 11, 12, 1], 1000), stuckRow(20, [20], 5000), ...extra],
    protectedPids: new Set([1, 12]),
    created: new Map([
      [1, 1],
      [10, 1000],
      [11, 1500],
      [12, 1600],
      [13, 1700],
      [20, 5000],
      [40, 7000],
    ]),
    children: new Map([
      [10, [11, 12, 13]],
      [11, [1]],
    ]),
    selfPid: 1,
    warnings: [],
  }
}

const sysErr = (code: string): Error => Object.assign(new Error(`kill ${code}`), { code })

describe('killStuckProcesses', () => {
  it('refuses a malformed request before scanning, and does nothing for an empty one', async () => {
    const classify = vi.fn(async () => killCls())
    await expect(killStuckProcesses('all', { classify })).rejects.toThrow('A list of processes to end is required')
    expect(await killStuckProcesses([], { classify })).toEqual({ killed: [], failed: [], skipped: [] })
    expect(classify).not.toHaveBeenCalled()
  })

  it('ends each target and its tree parent-first on Windows, skipping protected pids and stale targets', async () => {
    const kill = vi.fn((pid: number, _sig?: NodeJS.Signals) => {
      if (pid === 11) throw sysErr('ESRCH')
    })
    const classify = vi.fn(async () => killCls())
    const result = await killStuckProcesses(
      [
        { pid: 10, created: 1000 },
        { pid: 11, created: 1500 },
        { pid: 20, created: 1000 },
        { pid: 30, created: 1 },
        { pid: 13, created: 1700 },
        { pid: 40, created: 1 },
      ],
      { classify, kill, platform: 'win32' },
    )
    expect(result).toEqual({
      // 11 had already exited, which is what was asked for.
      killed: [10, 11],
      failed: [],
      skipped: [
        { pid: 20, reason: 'pid reused by a different process' },
        { pid: 30, reason: 'already exited' },
        { pid: 13, reason: 'still running but no longer listed' },
        { pid: 40, reason: 'pid reused by a different process' },
      ],
    })
    expect(kill.mock.calls).toEqual([
      [10, undefined],
      [11, undefined],
    ])
    expect(classify).toHaveBeenCalledTimes(1)
  })

  it('accepts a start time within the platform tolerance and refuses one outside it', async () => {
    const deps = { classify: async () => killCls(), kill: vi.fn(), alive: () => false }
    expect((await killStuckProcesses([{ pid: 20, created: 7000 }], { ...deps, platform: 'win32' })).killed).toEqual([20])
    expect((await killStuckProcesses([{ pid: 20, created: 7001 }], { ...deps, platform: 'win32' })).skipped).toHaveLength(1)
    expect((await killStuckProcesses([{ pid: 20, created: 10_000 }], { ...deps, platform: 'linux' })).killed).toEqual([20])
    expect((await killStuckProcesses([{ pid: 20, created: 10_001 }], { ...deps, platform: 'linux' })).skipped).toHaveLength(1)
  })

  it('with stuckOnly, skips a target that is still listed but no longer stuck', async () => {
    const kill = vi.fn()
    // 40 was resumed, re-adopted or started serving a port after the list was drawn.
    const classify = async (): Promise<StuckClassification> => killCls([{ ...stuckRow(40, [40], 7000), stuck: false }])
    const targets = [
      { pid: 40, created: 7000 },
      { pid: 20, created: 5000 },
    ]
    expect(await killStuckProcesses(targets, { classify, kill, platform: 'win32' }, { stuckOnly: true })).toEqual({
      killed: [20],
      failed: [],
      skipped: [{ pid: 40, reason: 'no longer stuck' }],
    })
    expect(kill.mock.calls).toEqual([[20, undefined]])

    // "Kill selected" names each process on purpose, stuck or not.
    kill.mockClear()
    expect(await killStuckProcesses(targets, { classify, kill, platform: 'win32' }, { stuckOnly: false })).toEqual({
      killed: [40, 20],
      failed: [],
      skipped: [],
    })
    expect(kill.mock.calls).toEqual([
      [40, undefined],
      [20, undefined],
    ])
  })

  it('sends SIGTERM, wakes stopped processes, waits, then SIGKILLs what is left', async () => {
    const calls: [number, NodeJS.Signals | undefined][] = []
    const kill = (pid: number, sig?: NodeJS.Signals): void => {
      calls.push([pid, sig])
      if (sig === 'SIGTERM' && pid === 11) throw sysErr('ESRCH')
      if (sig === 'SIGTERM' && pid === 40) throw sysErr('EPERM')
      // Exited between the two signals: not an error.
      if (sig === 'SIGCONT' && pid === 10) throw sysErr('ESRCH')
    }
    const wait = vi.fn(async (_ms: number) => {})
    const result = await killStuckProcesses(
      [
        { pid: 10, created: 1000 },
        { pid: 11, created: 1500 },
        { pid: 20, created: 1000 },
        { pid: 30, created: 1 },
        { pid: 40, created: 7000 },
      ],
      { classify: async () => killCls([stuckRow(40, [40], 7000)]), kill, alive: (pid) => pid === 20, wait, platform: 'linux' },
    )
    expect(result).toEqual({
      killed: [11, 10, 20],
      failed: [{ pid: 40, error: 'access denied — elevated or owned by another user' }],
      skipped: [{ pid: 30, reason: 'already exited' }],
    })
    expect(calls).toEqual([
      [10, 'SIGTERM'],
      [11, 'SIGTERM'],
      [20, 'SIGTERM'],
      [40, 'SIGTERM'],
      [10, 'SIGCONT'],
      [20, 'SIGCONT'],
      [20, 'SIGKILL'],
    ])
    expect(wait.mock.calls).toEqual(new Array(12).fill([250]))
  })

  it('stops waiting as soon as everything has exited', async () => {
    let checks = 0
    const kill = vi.fn()
    const wait = vi.fn(async (_ms: number) => {})
    const result = await killStuckProcesses([{ pid: 20, created: 5000 }], {
      classify: async () => killCls(),
      kill,
      wait,
      alive: () => ++checks <= 2,
      platform: 'darwin',
    })
    expect(result).toEqual({ killed: [20], failed: [], skipped: [] })
    expect(wait).toHaveBeenCalledTimes(2)
    expect(kill.mock.calls).toEqual([
      [20, 'SIGTERM'],
      [20, 'SIGCONT'],
    ])
  })

  it('counts a process that exits just before SIGKILL as killed, once', async () => {
    const kill = (_pid: number, sig?: NodeJS.Signals): void => {
      if (sig === 'SIGKILL') throw sysErr('ESRCH')
    }
    const result = await killStuckProcesses([{ pid: 20, created: 5000 }], {
      classify: async () => killCls(),
      kill,
      alive: () => true,
      wait: async () => {},
      platform: 'linux',
    })
    expect(result).toEqual({ killed: [20], failed: [], skipped: [] })
  })

  // kill(pid, 0) still answers for a process that died but is not reaped yet (macOS answers 0 on purpose, per
  // POSIX). Such a process has ended: Kill must not wait out the grace on it or send it SIGKILL.
  it('reads a process that died but is not reaped yet (a zombie) as ended: no wait, no SIGKILL', async () => {
    const kill = vi.fn()
    const wait = vi.fn(async (_ms: number) => {})
    // Running at the read before the SIGTERM; a zombie at the next.
    let n = 0
    const states = vi.fn(async (pids: number[]) => new Map(pids.map((pid) => [pid, { zombie: ++n > 1, start: 'Thu Dec 10 09:00:02 2026' }])))
    const result = await killStuckProcesses([{ pid: 20, created: 5000 }], {
      classify: async () => killCls(),
      kill,
      wait,
      alive: () => true,
      states,
      platform: 'darwin',
    })
    expect(result).toEqual({ killed: [20], failed: [], skipped: [] })
    expect(states.mock.calls).toEqual([[[20]], [[20]]])
    expect(wait).not.toHaveBeenCalled()
    expect(kill.mock.calls).toEqual([
      [20, 'SIGTERM'],
      [20, 'SIGCONT'],
    ])
    // Nothing left to ask about once kill(pid, 0) finds nothing.
    states.mockClear()
    await killStuckProcesses([{ pid: 20, created: 5000 }], { classify: async () => killCls(), kill, wait, alive: () => false, states, platform: 'darwin' })
    expect(states.mock.calls).toEqual([[[20]]])
  })

  // The grace is 3 s: a target can end in it, be reaped, and its pid be given to another process, which kill(pid, 0)
  // answers for just the same. Kill reads each target's start time before the SIGTERM and again right before a SIGKILL,
  // and sends the SIGKILL only to the same process (OF-45).
  const ST = { zombie: false }
  it('sends no SIGKILL to a pid that another process took during the grace', async () => {
    const kill = vi.fn()
    const wait = vi.fn(async (_ms: number) => {})
    const reads: number[][] = []
    // 10 and 11 keep their start times; 20's pid now belongs to a process that started later; 21 has gone.
    const states = vi.fn(async (pids: number[]) => {
      reads.push(pids)
      const later = reads.length > 1
      const all = new Map([
        [10, { ...ST, start: 'Thu Dec 10 09:00:00 2026' }],
        [11, { ...ST, start: 'Thu Dec 10 09:00:01 2026' }],
        [20, { ...ST, start: later ? 'Fri Dec 11 06:00:00 2026' : 'Thu Dec 10 09:00:02 2026' }],
        ...(later ? [] : [[21, { ...ST, start: 'Thu Dec 10 09:00:03 2026' }] as const]),
      ])
      return new Map([...all].filter(([pid]) => pids.includes(pid)))
    })
    const result = await killStuckProcesses(
      [
        { pid: 10, created: 1000 },
        { pid: 20, created: 5000 },
        { pid: 21, created: 5000 },
      ],
      { classify: async () => killCls([stuckRow(21, [21], 5000)]), kill, wait, alive: () => true, states, platform: 'darwin' },
    )
    // Read once before the SIGTERM, for every target.
    expect(reads[0]).toEqual([10, 11, 20, 21])
    expect(kill.mock.calls.filter(([, sig]) => sig === 'SIGKILL').map(([pid]) => pid)).toEqual([10, 11])
    expect([...result.killed].sort((x, y) => x - y)).toEqual([10, 11, 20, 21])
    expect(result.failed).toEqual([])
  })

  it('sends no SIGKILL where it cannot confirm the process: a read before the SIGTERM or before the SIGKILL that failed', async () => {
    // 1: the read before the SIGTERM fails; 2: every read after it does.
    for (const failing of [1, 2]) {
      const kill = vi.fn()
      let n = 0
      const states = vi.fn(async (pids: number[]) => ((failing === 1 ? ++n === 1 : ++n >= 2) ? null : new Map(pids.map((pid) => [pid, { ...ST, start: 'Thu Dec 10 09:00:02 2026' }]))))
      const result = await killStuckProcesses([{ pid: 20, created: 5000 }], {
        classify: async () => killCls(),
        kill,
        wait: async () => {},
        alive: () => true,
        states,
        platform: 'darwin',
      })
      expect(kill.mock.calls).toEqual([[20, 'SIGTERM'], [20, 'SIGCONT']])
      expect(result).toEqual({ killed: [], failed: [{ pid: 20, error: 'not force-ended: could not confirm it is still the same process' }], skipped: [] })
    }
  })

  it('asks the default state read (ps, through the scan runner) on macOS when no probe is handed in', async () => {
    const calls: { bin: string; args: string[] }[] = []
    const runner: StuckRunner = async (bin, args) => {
      calls.push({ bin, args })
      return { stdout: `   20 ${calls.length > 1 ? 'Z' : 'S'}    Thu Dec 10 09:00:02 2026\n`, stderr: '' }
    }
    const wait = vi.fn(async (_ms: number) => {})
    const kill = vi.fn()
    const own = process.kill
    // kill(pid, 0) answers for the zombie, as macOS does; nothing else may be signalled for real.
    process.kill = ((pid: number, sig?: string | number) => { if (sig !== 0) throw new Error(`unexpected ${pid} ${sig}`); return true }) as typeof process.kill
    try {
      const result = await killStuckProcesses([{ pid: 20, created: 5000 }], { classify: async () => killCls(), kill, wait, scan: { runner }, platform: 'darwin' })
      expect(result).toEqual({ killed: [20], failed: [], skipped: [] })
    } finally {
      process.kill = own
    }
    const args = ['-o', 'pid=', '-o', 'stat=', '-o', 'lstart=', '-p', '20']
    expect(calls).toEqual([{ bin: '/bin/ps', args }, { bin: '/bin/ps', args }])
    expect(wait).not.toHaveBeenCalled()
  })

  it('reports any other failure with its message', async () => {
    const kill = (pid: number): void => {
      if (pid === 10) throw new Error('weird')
      throw 'nope'
    }
    const result = await killStuckProcesses(
      [
        { pid: 10, created: 1000 },
        { pid: 20, created: 5000 },
      ],
      { classify: async () => killCls(), kill, platform: 'win32' },
    )
    expect(result).toEqual({
      killed: [],
      failed: [
        { pid: 10, error: 'weird' },
        { pid: 11, error: 'nope' },
        { pid: 20, error: 'nope' },
      ],
      skipped: [],
    })
  })

  it('signals with process.kill and polls with signal 0 by default', async () => {
    let n = 0
    const spy = vi.spyOn(process, 'kill').mockImplementation(((_pid: number, _sig?: string | number) => {
      n++
      // SIGTERM, SIGCONT, alive; then still there but not ours (EPERM), then gone.
      if (n === 4) throw sysErr('EPERM')
      if (n === 5) throw sysErr('ESRCH')
      return true
    }) as typeof process.kill)
    // The start-time read goes through the scan's file reader: pid 20 is the same process at every read.
    const readFile = vi.fn(async (_file: string) => '20 (node) S 1 20 20 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 4242 0 0')
    const result = await killStuckProcesses([{ pid: 20, created: 5000 }], { classify: async () => killCls(), scan: { readFile }, platform: 'linux' })
    expect(result).toEqual({ killed: [20], failed: [], skipped: [] })
    expect(readFile).toHaveBeenCalledWith('/proc/20/stat')
    expect(spy.mock.calls).toEqual([
      [20, 'SIGTERM'],
      [20, 'SIGCONT'],
      [20, 0],
      [20, 0],
      [20, 0],
    ])
  })

  it('terminates with process.kill and no signal on Windows by default', async () => {
    const spy = vi.spyOn(process, 'kill').mockImplementation((() => true) as typeof process.kill)
    const result = await killStuckProcesses([{ pid: 20, created: 5000 }], { classify: async () => killCls(), platform: 'win32' })
    expect(result.killed).toEqual([20])
    expect(spy.mock.calls).toEqual([[20, undefined]])
  })
})

describe('on this machine (read-only)', () => {
  it('scans the real process table and never lists itself', async () => {
    const scan = await scanStuckProcesses()
    expect(scan.totalProcesses).toBeGreaterThan(0)
    expect(scan.platform).toBe(process.platform)
    expect(scan.processes.some((p) => p.pid === process.pid)).toBe(false)
    expect(scan.warnings).not.toContain(SELF_MISSING)
  }, 400_000)

  it('refuses to end a pid that is not a listed row, without signalling anything', async () => {
    // A pid no process holds, and one every OS's ps accepts (macOS rejects 2 ** 30 as "too large"): the top of the
    // 16-bit range, walked down to the first free one.
    let target = 65_000
    while (target > 1000) {
      try { process.kill(target, 0); target-- } catch { break }
    }
    // Stubbed anyway, so a bug here can never end a real process.
    const spy = vi.spyOn(process, 'kill').mockImplementation((() => true) as typeof process.kill)
    expect(await killStuckProcesses([{ pid: target, created: 0 }])).toEqual({
      killed: [],
      failed: [],
      skipped: [{ pid: target, reason: 'already exited' }],
    })
    expect(spy).not.toHaveBeenCalled()
  }, 400_000)
})

// 1.63.3: on a managed Windows laptop WMI's first answer can take minutes. The scan waits for it inside PowerShell, in a
// runspace of its own, and when it has not answered in time hands back what Get-Process alone can say: a basic list,
// with nothing marked stuck and nothing that can be ended from it. 1.64.5: the wait is 42 s, inside the scan's 60-second
// ceiling, and both the WMI pass and the basic list ask about agent processes only.
describe('Windows: a basic list when WMI does not answer (1.63.3)', () => {
  const BASIC = 'TERMPOLIS-BASIC-LIST '
  /** The guard the script opens with: anything but FullLanguage (WDAC, AppLocker) runs the cmdlets-only pass alone. */
  const GUARD = "if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') { "
  /** The script opens by defining the scoped pass as the script block `$sb`, which runs and writes nothing. */
  const SB = '$sb = { param($d, $asc) '
  /** The scoped pass both branches run, the body of `$sb`. */
  const body = (script: string): string => {
    expect(script.startsWith(SB)).toBe(true)
    const at = script.indexOf(` }; ${GUARD}`)
    expect(at).toBeGreaterThan(0)
    return script.slice(SB.length, at)
  }
  /** The script's two branches: Constrained Language Mode runs `$sb` itself; FullLanguage runs it in a runspace. */
  const branches = (script: string): { clm: string; full: string } => {
    const from = SB.length + body(script).length + ' }; '.length
    expect(script.indexOf(GUARD)).toBe(from)
    expect(script.endsWith(' }')).toBe(true)
    const at = script.indexOf(' } else { ', from)
    return { clm: script.slice(from + GUARD.length, at), full: script.slice(at + ' } else { '.length, -2) }
  }
  const fullLanguage = (script: string): string => branches(script).full
  /** Every `$p.<property>` the text reads, sorted. */
  const props = (text: string): string[] => [...new Set([...text.matchAll(/\$p\.(\w+)/g)].map((m) => m[1]))].sort()
  /** What the script prints from Get-Process alone: no parent, no command line. */
  const basicOut = (procs: ProcRecord[]): string =>
    BASIC + JSON.stringify(procs.map((p) => ({ i: p.pid, n: p.name, t: p.created, u: p.cpuSec * 1e7, m: p.memBytes, x: p.scope, s: p.suspended })))
  const basicSnap = (out: ProcOutcome) => {
    const calls: Call[] = []
    const run = takeProcessSnapshot({
      platform: 'win32',
      env: {},
      now: () => NOW,
      selfPid: SELF,
      runner: recorder(calls, (bin) => (isList(bin) ? out : { stdout: NETSTAT, stderr: '' })),
    })
    return { calls, run }
  }

  it('waits for WMI in a runspace of its own, timed from inside PowerShell, and falls back to Get-Process', () => {
    const script = fullLanguage(windowsScanScript())
    expect(script).not.toContain('"')
    expect(script).toContain('[powershell]::Create()')
    expect(script).toContain('$h = $q.BeginInvoke()')
    // 42 s of waiting, measured once PowerShell is already running, so the list (55 s) ends inside the 60 s ceiling.
    expect(script).toContain('[Diagnostics.Stopwatch]::StartNew()')
    expect(script).toContain('$h.AsyncWaitHandle.WaitOne([int][Math]::Max(0, 42000 - $w0.ElapsedMilliseconds))')
    // No answer, or an empty one: the basic list, written straight to stdout, and PowerShell ends without waiting
    // on the WMI call that never came back.
    expect(script).toContain('if ($r.Count -gt 0) {')
    // The marker, then how many processes Get-Process found, then the list.
    expect(script).toContain("[Console]::Out.Write('TERMPOLIS-BASIC-LIST ' + $a.Count + ' ' + (ConvertTo-Json -InputObject $b -Compress))")
    expect(script.indexOf('[Console]::Out.Flush()')).toBeGreaterThan(script.indexOf('TERMPOLIS-BASIC-LIST'))
    expect(script.indexOf('[Console]::Out.Flush()')).toBeLessThan(script.indexOf('[Environment]::Exit(0)'))
    // The basic list is Get-Process only: name, start, CPU, memory, session and frozen.
    expect(script).toContain('n = [string]$p.ProcessName')
    expect(script).toContain('m = [long]$p.WorkingSet64; x = [int]$p.SessionId; s = [bool]$f')
    // Priority first, then the scoped pass in the runspace, and only after the wait Get-Process by agent name.
    const at = (t: string): number => script.indexOf(t)
    expect(at('PriorityClass')).toBeGreaterThan(-1)
    expect(at('PriorityClass')).toBeLessThan(at('[powershell]::Create()'))
    expect(at('$h = $q.BeginInvoke()')).toBeLessThan(at('Get-Process -Name'))
    // The runspace runs exactly the pass Constrained Language Mode runs, `$sb`, with no test delay unless one is asked
    // for; WMI is asked nowhere else.
    expect(script).toContain('[powershell]::Create().AddScript($sb).AddArgument(0).AddArgument(0); ')
    expect(script).not.toContain('Get-CimInstance')
    expect(branches(windowsScanScript()).clm).toBe('& $sb 0 1')
  })

  it('writes nothing in FullLanguage before switching its output to UTF-8, since PowerShell keeps the encoding of its first write', () => {
    // Windows PowerShell 5.1 fixes a redirected stdout's encoding at the first thing written. After any output the
    // UTF-8 line has no effect, and names come out in the console's code page (a hosted runner wrote é as 0x82 and 表
    // as ?). So the script opens with the language-mode guard, and FullLanguage only assigns until the UTF-8 line.
    const UTF8 = 'try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}; '
    const ASSIGNS = /^(try \{ )?(\$\w+|\[[\w.]+\]::\w+(\(\))?(\.\w+)*) ?= ?'[^';]*'( \} catch \{\})?$/
    const script = windowsScanScript(0, 4242)
    // Ahead of the guard, only the definition of `$sb`, which writes nothing.
    expect(script.slice(0, script.indexOf(GUARD))).toBe(`${SB}${body(script)} }; `)
    const full = fullLanguage(script)
    expect(full.split(UTF8).length).toBe(2)
    const before = full.slice(0, full.indexOf(UTF8)).split(';').map((t) => t.trim()).filter((t) => t)
    expect(before).toEqual(["$ErrorActionPreference='SilentlyContinue'", "try { [Diagnostics.Process]::GetCurrentProcess().PriorityClass = 'Normal' } catch {}"])
    for (const t of before) expect(t, t).toMatch(ASSIGNS)
    // A statement that writes (a string, a cmdlet's output) is not an assignment.
    for (const t of ["'TERMPOLIS-MODE x'", 'Get-Date', '$x', "$x = 'a'; 'b'"]) expect(t, t).not.toMatch(ASSIGNS)
  })

  it('puts only a whole number of seconds into the script for the test delay', () => {
    const delay = (n: number): string => {
      const s = windowsScanScript(n)
      const clm = /\{ & \$sb (\d+) 1 \}/.exec(s)?.[1]
      const full = /\.AddScript\(\$sb\)\.AddArgument\((\d+)\)\.AddArgument\(0\); /.exec(s)?.[1]
      expect(clm, String(n)).toBe(full)
      return full ?? 'none'
    }
    expect(delay(130)).toBe('130')
    expect(delay(2.9)).toBe('2')
    expect(delay(-5)).toBe('0')
    expect(delay(Number.NaN)).toBe('0')
    expect(delay(Number.POSITIVE_INFINITY)).toBe('86400')
    expect(delay(1e12)).toBe('86400')
    expect(delay('1); Remove-Item x' as unknown as number)).toBe('0')
    expect(windowsScanScript(5).replace('& $sb 5 1', '& $sb 0 1').replace('AddScript($sb).AddArgument(5)', 'AddScript($sb).AddArgument(0)')).toBe(windowsScanScript())
  })

  it('runs a single pass of cmdlets only when PowerShell is not in FullLanguage (WDAC or AppLocker)', () => {
    const script = windowsScanScript(130, SELF)
    // The guard is the first thing the script runs (the definition of `$sb` ahead of it runs nothing), so nothing .NET
    // runs ahead of it.
    const { clm: run, full } = branches(script)
    // The pass with the test delay and the ASCII switch: the same pass the FullLanguage runspace runs.
    expect(run).toBe('& $sb 130 1')
    expect(body(script).startsWith("$ErrorActionPreference='SilentlyContinue'; ")).toBe(true)
    expect(full).toContain('AddScript($sb).AddArgument(130).AddArgument(0)')
    // What Constrained Language Mode runs: the definition and the call.
    const clm = `${SB}${body(script)} }; ${run}`
    // Constrained Language Mode refuses conversions to all but its core types, [pscustomobject] among them: v1.63.2
    // built every row with one, so on such a PC it listed nothing. No type name, no static or instance method call.
    expect(clm).not.toMatch(/\[[A-Za-z][\w.]*\]/)
    expect(clm).not.toContain('::')
    expect(clm).not.toMatch(/\.\w+\(/)
    expect(clm).not.toContain('pscustomobject')
    expect(clm).not.toMatch(/New-Object|Add-Type|Invoke-Expression/i)
    // What Constrained Language Mode refuses lives in the FullLanguage branch only: no runspace, no stopwatch, no
    // fallback there. The scan's 60 s ceiling covers it.
    for (const t of ['[Diagnostics.Stopwatch]', '[powershell]::Create()', '[Math]::Max', '[Console]::Out.Write', '[Environment]::Exit', '[Collections.ArrayList]', 'AddArgument(130)', BASIC, 'PriorityClass', '[Console]::OutputEncoding']) {
      expect(clm).not.toContain(t)
      expect(full).toContain(t)
    }
  })

  // R3 (Codex): everything the Constrained Language Mode branch prints is printable ASCII, the same bytes on every code
  // page, so a double-byte code page can never put a backslash into the JSON. R4 (Opus I-2): the whole row at once, after
  // ConvertTo-Json, and case-sensitively: -replace ignores case, so K (U+212A) and İ (U+0130) passed as the ASCII
  // letters they fold to. ConvertTo-Json writes every escape in ASCII, so a `?` can never land inside one.
  it('keeps the Constrained Language Mode output to printable ASCII: each whole row, and the markers', () => {
    const clm = body(windowsScanScript())
    const ascii = "-creplace '[^\\x20-\\x7E]','?'"
    expect(clm.split(ascii)).toHaveLength(2)
    expect(clm).not.toContain("-replace '[^")
    // Only when $asc is set: FullLanguage writes UTF-8.
    expect(clm).toContain(`if ($asc) { $o ${ascii} } else { $o } }; `)
    expect(clm).toContain("n = '' + $w.Name; c = '' + $w.CommandLine; a = '' + $w.ExecutablePath; d = $dd; ")
    // The start time as one invariant ASCII string (ISO 8601 round trip, the same on every culture), never an object.
    expect(clm).toContain("$dd = ''; if ($w.CreationDate) { $dd = Get-Date -Date $w.CreationDate -Format o }; ")
    // The count of rows written and of WMI errors seen, printed last.
    expect(clm).toContain('-ErrorVariable ce')
    expect(clm.endsWith("'TERMPOLIS-END ' + (ConvertTo-Json -Compress -InputObject @{ end = $j; e = $st.e })")).toBe(true)
    // One JSON line per row, after the marker, which is printed once, before any row.
    expect(clm.split("'TERMPOLIS-ROWS'; ")).toHaveLength(2)
    expect(clm.indexOf("'TERMPOLIS-ROWS'; ")).toBeLessThan(clm.indexOf('ConvertTo-Json'))
    expect(clm).toContain('ConvertTo-Json -Compress -InputObject @{ ')
    expect(windowsScanScript()).toMatch(/^[\x20-\x7E]*$/)
  })

  it('stays well inside 8191 characters, the longest line cmd.exe runs (the code-page proof starts it from cmd.exe)', () => {
    // The pass is written once (`$sb`): written into both branches it was 8514 characters.
    expect(windowsScanScript(86_400, 2 ** 31 - 1).length).toBeLessThan(6000)
    expect(windowsScanScript(86_400, 2 ** 31 - 1, Array.from({ length: 40 }, (_, i) => 2 ** 31 - 1 - i)).length).toBeLessThan(8191 - 400)
  })

  // 1.64.5: the basic list names agents only; it no longer opens Git or any helper by name.
  it('names only agents in the basic list, and spells no Git helper or credential word anywhere', () => {
    const full = fullLanguage(windowsScanScript(0, SELF))
    expect(full).toContain(`$a = @(Get-Process -Id ${SELF}) + @(Get-Process -Name claude*,codex*,gemini*,agy*); `)
    expect(full.match(/Get-Process -Name/g)).toHaveLength(1)
    expect(windowsScanScript()).not.toMatch(/git|credential|upload-pack|receive-pack|password|secret|token|oauth/i)
  })

  it('keeps FullLanguage on UTF-8, set before anything is written', () => {
    const full = fullLanguage(windowsScanScript())
    const utf8 = full.indexOf('try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}; ')
    expect(utf8).toBeGreaterThan(0)
    expect(utf8).toBeLessThan(full.indexOf('ConvertTo-Json'))
    expect(utf8).toBeLessThan(full.indexOf('[Console]::Out.Write'))
  })

  it('opens no process on the normal path: it reads only the ids and threads Get-Process already holds, and only for agent families', () => {
    const script = windowsScanScript(0, SELF)
    const clm = body(script)
    const full = fullLanguage(script)
    const wait = full.indexOf('$h.AsyncWaitHandle.WaitOne(')
    expect(wait).toBeGreaterThan(0)
    // The suspended flag, for the listed pids alone: the threads Get-Process's snapshot already holds.
    expect(props(clm)).toEqual(['Id', 'Threads'])
    expect(clm.match(/Get-Process[^;]*/g)).toEqual(['Get-Process -Id $ids)) { $n = 0'])
    // Start times, CPU and memory come from WMI, never from the Get-Process objects, and no process object goes whole
    // into ConvertTo-Json or Select-Object, which would read every property.
    for (const h of ['StartTime', 'TotalProcessorTime', 'WorkingSet64', '| ConvertTo-Json', 'ConvertTo-Json -InputObject $p', 'ConvertTo-Json -InputObject @(Get-Process']) {
      expect(clm).not.toContain(h)
    }
    // WMI is always asked with a filter: never every process on the machine.
    expect(clm.match(/Get-CimInstance[^;]*/g)).toEqual(['Get-CimInstance Win32_Process -Filter $w -Property $pp -ErrorVariable ce)'])
    // Two: one row per process, and the closing count (R4), both of hashtables built here.
    expect(clm.match(/ConvertTo-Json/g)).toEqual(['ConvertTo-Json', 'ConvertTo-Json'])
    expect(clm).toContain('ConvertTo-Json -Compress -InputObject @{ i = $w.ProcessId; ')
    // Up to the wait for WMI, FullLanguage reads no process at all: the pass runs in the runspace.
    expect(props(full.slice(0, wait))).toEqual([])
    // The fallback, and only the fallback, reads what needs a handle: start time and CPU (memory too, read last), and
    // only for Termpolis and the processes named like an agent, in its own session.
    const fallback = full.slice(full.indexOf('else { ', wait))
    expect(full.indexOf('else { ', wait)).toBeGreaterThan(wait)
    expect(props(full)).toEqual(['Id', 'ProcessName', 'SessionId', 'StartTime', 'Threads', 'TotalProcessorTime', 'WorkingSet64'])
    expect(props(fallback)).toEqual(['Id', 'ProcessName', 'SessionId', 'StartTime', 'Threads', 'TotalProcessorTime', 'WorkingSet64'])
    const session = fallback.indexOf('foreach ($p in $a) { if ($p.SessionId -ne $me) { continue }; ')
    expect(session).toBeGreaterThan(0)
    expect(fallback).toContain('$me = -1; try { $me = (Get-Process -Id $PID).SessionId } catch {}; ')
    for (const h of ['$p.StartTime', '$p.TotalProcessorTime', '$p.WorkingSet64']) {
      expect(full.indexOf(h)).toBe(full.lastIndexOf(h))
      expect(fallback.indexOf(h)).toBeGreaterThan(session)
    }
    expect(fallback).toContain('$null = $b.Add([pscustomobject]@{ i = [int]$p.Id; n = [string]$p.ProcessName; t = $t; u = $u; m = [long]$p.WorkingSet64; x = [int]$p.SessionId; s = [bool]$f }) }; ')
  })

  it('puts only a whole positive pid into the script for Termpolis itself', () => {
    const self = (s: string): string => {
      const me = /\$me=(-?\d+); /.exec(s)?.[1] ?? 'none'
      expect(s.match(/\$me=-?\d+; /g)).toHaveLength(1)
      expect(s).toContain(`@(Get-Process -Id ${me})`)
      return me
    }
    expect(self(windowsScanScript(0, 4321))).toBe('4321')
    expect(self(windowsScanScript())).toBe('-1')
    expect(self(windowsScanScript(0, 0))).toBe('-1')
    expect(self(windowsScanScript(0, -3))).toBe('-1')
    expect(self(windowsScanScript(0, 2.5))).toBe('-1')
    expect(self(windowsScanScript(0, Number.NaN))).toBe('-1')
    expect(self(windowsScanScript(0, '1 -or 1' as unknown as number))).toBe('-1')
  })

  it('passes the test delay through from the scan', async () => {
    const calls: Call[] = []
    await takeProcessSnapshot({ platform: 'win32', env: {}, cimDelaySec: 130, runner: recorder(calls, (bin) => ({ stdout: isList(bin) ? LIST : NETSTAT, stderr: '' })) })
    expect(calls[0].args[3]).toBe(windowsScanScript(130, process.pid))
    // The scan's own pid goes in too, so Termpolis is in the basic list it is told apart by.
    calls.length = 0
    await takeProcessSnapshot({ platform: 'win32', env: {}, selfPid: SELF, runner: recorder(calls, (bin) => ({ stdout: isList(bin) ? LIST : NETSTAT, stderr: '' })) })
    expect(calls[0].args[3]).toBe(windowsScanScript(0, SELF))
  })

  it('reads the basic list into a snapshot marked basic, and asks nothing else', async () => {
    const procs = [proc(SELF, { name: 'termpolis' }), proc(201, { name: 'claude', suspended: true, cpuSec: 2, memBytes: 9 })]
    const { calls, run } = basicSnap({ stdout: basicOut(procs), stderr: '' })
    const snap = await run
    expect(snap.basic).toBe(true)
    expect(snap.procs).toEqual(procs.map((p) => ({ ...p, ppid: 0, cmd: '' })))
    expect(snap.takenAt).toBe(NOW)
    expect(snap.msysParents).toBeUndefined()
    // No command lines, so no Git Bash install is asked about its processes.
    expect(calls.map((c) => c.bin.split('\\').at(-1))).toEqual(['powershell.exe', 'NETSTAT.EXE'])
  })

  it('says how many processes Get-Process saw, though the basic list carries only the few it can name', async () => {
    const out = BASIC + '250 ' + JSON.stringify([{ i: SELF, n: 'Termpolis', t: NOW - 60_000, u: 0, m: 1, x: 1, s: false }])
    const snap = await basicSnap({ stdout: out, stderr: '' }).run
    expect(snap.basic).toBe(true)
    expect(snap.seen).toBe(250)
    expect(snap.procs.map((p) => p.pid)).toEqual([SELF])
    const scan = await scanStuckProcesses({
      platform: 'win32',
      env: {},
      now: () => NOW,
      selfPid: SELF,
      runner: async (bin) => ({ stdout: isList(bin) ? out : NETSTAT, stderr: '' }),
    })
    expect(scan.totalProcesses).toBe(250)
    expect(scan.basic).toEqual([])
    // Without a count (an older script, or a hand-written list) the list's own length stands.
    expect((await basicSnap({ stdout: basicOut([proc(4), proc(5)]), stderr: '' }).run).seen).toBeUndefined()
    // A full list never carries one.
    expect((await basicSnap({ stdout: LIST, stderr: '' }).run).seen).toBeUndefined()
  })

  it('takes the marker only at the start of the output, never from a process name inside a full list', async () => {
    const full = JSON.stringify([{ i: 4, p: 0, n: 'TERMPOLIS-BASIC-LIST ', t: 0, x: 0 }])
    expect((await basicSnap({ stdout: full, stderr: '' }).run).basic).toBeUndefined()
    expect((await basicSnap({ stdout: `\r\n  ${basicOut([proc(4)])}`, stderr: '' }).run).basic).toBe(true)
    expect((await basicSnap({ stdout: `x${basicOut([proc(4)])}`, stderr: '' }).run).basic).toBeUndefined()
  })

  it('classifies nothing from a basic snapshot, not even what would be stuck in a full one', () => {
    const procs = [
      ...base(),
      // Frozen git, orphaned: stuck in a full scan.
      proc(300, { name: 'git', ppid: 999, cmd: 'git status', suspended: true, created: NOW - 10 * MIN }),
    ]
    const full = classify(procs)
    expect(full.rows.map((r) => [r.pid, r.stuck])).toEqual([[300, true]])
    const basic = classify(procs, { warnings: ['w'], basic: true })
    expect(basic.rows).toEqual([])
    expect(basic.basic).toBe(true)
    expect(basic.warnings).toEqual(['w'])
    expect(full.basic).toBeUndefined()
    // Still a basic list when Termpolis is missing from it, so Kill refuses it for that reason.
    const lost = classify([proc(201, { name: 'claude' })], { basic: true })
    expect(lost.rows).toEqual([])
    expect(lost.basic).toBe(true)
    expect(lost.warnings).toEqual([SELF_MISSING])
  })

  it('lists Git and AI agents by name, and frozen shells and tools, from this session only, frozen first', async () => {
    const at = (min: number) => NOW - min * MIN
    const procs = [
      proc(SELF, { name: 'Termpolis', created: at(500) }),
      proc(201, { name: 'claude', created: at(40), cpuSec: 3, memBytes: 100 }),
      proc(202, { name: 'Codex', created: at(30) }),
      proc(203, { name: 'git', created: at(2), suspended: true }),
      proc(204, { name: 'bash', created: at(5), suspended: true }),
      // Frozen, but only for half a minute: a blip, not frozen.
      proc(205, { name: 'bash', created: NOW - 30_000, suspended: true }),
      proc(206, { name: 'bash', created: at(90) }),
      proc(207, { name: 'claude', created: at(10), scope: 2 }),
      proc(208, { name: 'notepad', created: at(90), suspended: true }),
      proc(209, { name: 'node', created: at(3), suspended: true }),
      proc(210, { name: 'python3', created: at(4), suspended: true }),
      proc(211, { name: 'git-remote-https', created: at(20) }),
      proc(212, { name: 'pwsh', created: at(6), suspended: true }),
      proc(213, { name: 'jq', created: at(7), suspended: true }),
      proc(214, { name: 'gemini', created: at(8) }),
    ]
    const scan = await scanStuckProcesses({
      platform: 'win32',
      env: {},
      now: () => NOW,
      selfPid: SELF,
      runner: async (bin) => ({ stdout: isList(bin) ? basicOut(procs) : NETSTAT, stderr: '' }),
    })
    expect(scan.processes).toEqual([])
    expect(scan.totalProcesses).toBe(procs.length)
    expect(scan.warnings).toEqual([])
    const row = (pid: number, kind: string, frozen: boolean, extra: Record<string, unknown> = {}) => {
      const p = procs.find((q) => q.pid === pid) as ProcRecord
      return { pid, created: p.created, name: p.name.toLowerCase(), kind, frozen, ageMs: NOW - p.created, cpuSec: p.cpuSec, memBytes: p.memBytes, ...extra }
    }
    expect(scan.basic).toEqual([
      row(213, 'other', true),
      row(212, 'other', true),
      row(204, 'other', true),
      row(210, 'other', true),
      row(209, 'other', true),
      row(203, 'git', true),
      row(201, 'agent', false, { agent: 'claude' }),
      row(202, 'agent', false, { agent: 'codex' }),
      row(211, 'git', false),
      row(214, 'agent', false, { agent: 'gemini' }),
    ])
  })

  it('never lists Termpolis itself, whatever its name', async () => {
    const procs = [proc(SELF, { name: 'git', created: NOW - 50 * MIN }), proc(201, { name: 'git', created: NOW - 5 * MIN })]
    const scan = await scanStuckProcesses({
      platform: 'win32',
      env: {},
      now: () => NOW,
      selfPid: SELF,
      runner: async (bin) => ({ stdout: isList(bin) ? basicOut(procs) : NETSTAT, stderr: '' }),
    })
    expect(scan.basic?.map((b) => b.pid)).toEqual([201])
  })

  // A start time Windows would not give is 0: the age is unknown, so nothing is called frozen, and the P1 rule holds.
  it('pin: lists a process whose start time is unknown with no age and never as frozen, and a kill of it is refused', async () => {
    const procs = [
      proc(SELF, { name: 'Termpolis', created: NOW - 500 * MIN }),
      proc(201, { name: 'claude', created: 0 }),
      proc(202, { name: 'bash', created: 0, suspended: true }),
      proc(203, { name: 'git', created: 0, suspended: true }),
    ]
    const deps = {
      platform: 'win32' as const,
      env: {},
      now: () => NOW,
      selfPid: SELF,
      runner: async (bin: string) => ({ stdout: isList(bin) ? basicOut(procs) : NETSTAT, stderr: '' }),
    }
    const scan = await scanStuckProcesses(deps)
    expect(scan.basic).toEqual([
      { pid: 201, created: 0, name: 'claude', kind: 'agent', agent: 'claude', frozen: false, ageMs: 0, cpuSec: 0, memBytes: 0 },
      { pid: 203, created: 0, name: 'git', kind: 'git', frozen: false, ageMs: 0, cpuSec: 0, memBytes: 0 },
    ])
    const kill = vi.fn()
    const result = await killStuckProcesses([{ pid: 201, created: 0 }], {
      classify: async () => (await classifyStuckProcesses(deps)).cls,
      kill,
      platform: 'win32',
    })
    expect(result).toEqual({ killed: [], failed: [], skipped: [{ pid: 201, reason: BASIC_KILL_REFUSED }] })
    expect(kill).not.toHaveBeenCalled()
  })

  it('lists nothing from a basic list that does not hold Termpolis itself, and says so', async () => {
    const scan = await scanStuckProcesses({
      platform: 'win32',
      env: {},
      now: () => NOW,
      selfPid: SELF,
      runner: async (bin) => ({ stdout: isList(bin) ? basicOut([proc(201, { name: 'claude' })]) : NETSTAT, stderr: '' }),
    })
    expect(scan.basic).toEqual([])
    expect(scan.warnings).toEqual([SELF_MISSING])
  })

  it('a full scan carries no basic list', async () => {
    const scan = await scanStuckProcesses({ platform: 'win32', env: {}, selfPid: 4, runner: async (bin) => ({ stdout: isList(bin) ? LIST : NETSTAT, stderr: '' }) })
    expect(scan).not.toHaveProperty('basic')
  })

  it('refuses every kill when the fresh check could only get the basic list', async () => {
    const kill = vi.fn()
    const cls: StuckClassification = {
      rows: [],
      protectedPids: new Set([SELF]),
      created: new Map([[20, 5000]]),
      children: new Map(),
      selfPid: SELF,
      warnings: [],
      basic: true,
    }
    const result = await killStuckProcesses([{ pid: 20, created: 5000 }, { pid: 21, created: 1 }], { classify: async () => cls, kill, platform: 'win32' })
    expect(result).toEqual({
      killed: [],
      failed: [],
      skipped: [
        { pid: 20, reason: BASIC_KILL_REFUSED },
        { pid: 21, reason: BASIC_KILL_REFUSED },
      ],
    })
    expect(BASIC_KILL_REFUSED).toBe("Windows' process details service did not answer, so it could not be checked")
    expect(kill).not.toHaveBeenCalled()
  })
})

describe('cancel (1.63.3)', () => {
  it('hands the cancel signal to every command a scan runs, and nothing extra without one', async () => {
    const seen: unknown[][] = []
    const runner = (async (...a: unknown[]) => {
      seen.push(a)
      return { stdout: isList(a[0] as string) ? LIST : NETSTAT, stderr: '' }
    }) as StuckRunner
    await takeProcessSnapshot({ platform: 'win32', env: {}, runner })
    // Every command gets a signal of the scan's own, so its clock can stop it even when the caller passes none.
    expect(seen.map((a) => a.length)).toEqual([4, 4])
    expect(seen.every((a) => a[3] instanceof AbortSignal)).toBe(true)
    const ctl = new AbortController()
    seen.length = 0
    // The caller's cancel reaches the command: cancelling aborts the signal the running command was handed.
    const aborted: boolean[] = []
    const cancelling = (async (...a: unknown[]) => {
      seen.push(a)
      ctl.abort()
      aborted.push((a[3] as AbortSignal).aborted)
      return { stdout: isList(a[0] as string) ? LIST : NETSTAT, stderr: '' }
    }) as StuckRunner
    await expect(takeProcessSnapshot({ platform: 'win32', env: {}, runner: cancelling, signal: ctl.signal })).rejects.toThrow(SCAN_CANCELLED)
    expect(aborted.length).toBeGreaterThan(0)
    expect(aborted.every(Boolean)).toBe(true)
  })

  it('reports a cancelled scan as cancelled, not as a failed one, on Windows and elsewhere', async () => {
    expect(SCAN_CANCELLED).toBe('Scan cancelled.')
    for (const platform of ['win32', 'linux'] as const) {
      const ctl = new AbortController()
      const runner: StuckRunner = async () => {
        ctl.abort()
        return { stdout: '', stderr: '', error: { message: 'cancelled', code: 'ABORT_ERR' } }
      }
      await expect(takeProcessSnapshot({ platform, env: {}, runner, signal: ctl.signal })).rejects.toThrow(/^Scan cancelled\.$/)
    }
  })

  it('a signal nobody aborted changes nothing', async () => {
    const ctl = new AbortController()
    const out = await takeProcessSnapshot({ platform: 'win32', env: {}, now: () => 1, signal: ctl.signal, runner: async (bin) => ({ stdout: isList(bin) ? LIST : NETSTAT, stderr: '' }) })
    expect(out.procs).toEqual([SYSTEM])
  })
})

// 1.63.3 R4 (Codex R3 HIGH, Opus I-1): a list Windows did not finish must never drive a kill. Each pass ends with the
// count of rows it wrote and of WMI errors it saw. A list without that line, with another count, with an error or a
// row that could not be read, or from a run that was killed or timed out, is incomplete: its rows are shown, nothing is
// marked orphaned or stuck, and Kill refuses everything.
describe('an incomplete process list (1.63.3 R4)', () => {
  const KILLED = { message: 'Command failed', killed: true, signal: 'SIGTERM' }
  const winSnap = (list: ProcOutcome) =>
    takeProcessSnapshot({ platform: 'win32', env: {}, now: () => NOW, selfPid: SELF, runner: async (bin) => (isList(bin) ? list : { stdout: NETSTAT, stderr: '' }) })

  it('takes a list as whole only when its last line counts every row it wrote and no error', () => {
    expect(END_MARKER).toBe('TERMPOLIS-END')
    const rows = 'TERMPOLIS-ROWS\n{"i":7}\n{"i":8}\n'
    const whole = (out: string): boolean => parseWindowsList(out).complete
    expect(whole(`${rows}TERMPOLIS-END {"end":2,"e":0}\n`)).toBe(true)
    expect(whole(`${rows}TERMPOLIS-END {"e":0,"end":2}`)).toBe(true)
    expect(whole(`${rows.replace(/\n/g, '\r\n')}TERMPOLIS-END {"end":2,"e":0}\r\n\r\n`)).toBe(true)
    expect(whole(rows)).toBe(false)
    for (const end of ['{"end":3,"e":0}', '{"end":1,"e":0}', '{"end":2,"e":1}', '{"end":1.5,"e":0}', '{"end":-1,"e":0}', '{"end":2}', '{"e":0}',
      '{"end":"2","e":0}', '{"end":2,"e":-1}', '{"end":2,"e":0.5}', '{"end":2,"e":"0"}', 'x', '{"end":2,"e":0} x', '[2,0]', 'null', '']) {
      expect(whole(`${rows}TERMPOLIS-END ${end}\n`), end).toBe(false)
    }
    // Rows after the count: it was not the last line.
    expect(whole('TERMPOLIS-ROWS\n{"i":7}\nTERMPOLIS-END {"end":1,"e":0}\n{"i":8}\n')).toBe(false)
    // Only the last line counts, even when an earlier count would have matched.
    expect(whole('TERMPOLIS-ROWS\n{"i":7}\nTERMPOLIS-END {"end":1,"e":0}\nTERMPOLIS-END x\n')).toBe(false)
    // The count is never a row of its own, and a row that cannot be read leaves the list incomplete even when counted.
    expect(parseWindowsList(`${rows}TERMPOLIS-END {"end":2,"e":0}`)).toEqual({
      procs: [expect.objectContaining({ pid: 7 }), expect.objectContaining({ pid: 8 })],
      dropped: 0,
      complete: true,
    })
    expect(parseWindowsList('TERMPOLIS-ROWS\n{"i":7}\n{bad\nTERMPOLIS-END {"end":2,"e":0}')).toEqual({
      procs: [expect.objectContaining({ pid: 7 })],
      dropped: 1,
      complete: false,
    })
  })

  it('reads the count after a FullLanguage list too, and counts a row there it could not use', () => {
    expect(parseWindowsList('[{"i":7}]\r\nTERMPOLIS-END {"end":1,"e":0}\r\n')).toEqual({ procs: [expect.objectContaining({ pid: 7 })], dropped: 0, complete: true })
    expect(parseWindowsList('[{"i":7},{"i":-1}]\r\nTERMPOLIS-END {"end":2,"e":0}')).toEqual({ procs: [expect.objectContaining({ pid: 7 })], dropped: 1, complete: false })
    expect(parseWindowsList('[{"i":7}]').complete).toBe(false)
    expect(parseWindowsList('[{"i":7}]\r\nTERMPOLIS-END {"end":1,"e":2}').complete).toBe(false)
  })

  it('ends every pass with how many rows it wrote and how many WMI errors it saw', () => {
    const script = windowsScanScript()
    const each = "'TERMPOLIS-ROWS'; $j = 0; foreach ($w in @($all.Values)) { $j++; "
    const end = "'TERMPOLIS-END ' + (ConvertTo-Json -Compress -InputObject @{ end = $j; e = $st.e })"
    // One pass, `$sb`, run by both branches: FullLanguage prints what its runspace returns as is.
    expect(script.split(each)).toHaveLength(2)
    expect(script.split(end)).toHaveLength(2)
    expect(script.indexOf(`${end} }; if ($ExecutionContext`)).toBeGreaterThan(0)
    const full = script.slice(script.indexOf(' } else { $ErrorActionPreference'))
    // Every WMI query adds its errors to the count, and the CPU sample's errors are not counted (they cost no row).
    expect(script).toContain('function tpq($w, $pp) { $r = @(Get-CimInstance Win32_Process -Filter $w -Property $pp -ErrorVariable ce); $st.e += @($ce).Count; $r }')
    expect(script).toContain('$e0 = $st.e; ')
    expect(script).toContain('$st.e = $e0; ')
    // A tree deeper than the descent limit counts as an error, so the list is never called complete.
    expect(script).toContain('if ($lv -ge 12) { $st.e += 1; break }')
    expect(full).toContain('if ($r.Count -gt 0) { $r } else { ')
  })

  // Opus I-1: the marker is printed before WMI is asked, so it says nothing about whether the list finished.
  it('says a scan timed out when it was killed before any row, marker or not', async () => {
    const timedOut = 'Could not list processes: the scan stopped at its 60-second limit before Windows answered. Press Scan to try again.'
    await expect(winSnap({ stdout: 'TERMPOLIS-ROWS\r\n', stderr: '', error: KILLED })).rejects.toThrow(timedOut)
    await expect(winSnap({ stdout: 'TERMPOLIS-ROWS\r\n{bad', stderr: '', error: KILLED })).rejects.toThrow(timedOut)
    // A FullLanguage list cut off part way is no JSON at all.
    await expect(winSnap({ stdout: '[{"i":4,"p":0},{"i":5', stderr: '', error: KILLED })).rejects.toThrow(timedOut)
  })

  it('lists what a scan killed part way had written, as incomplete, and says it timed out', async () => {
    const one = 'TERMPOLIS-ROWS\r\n{"i":4,"p":0,"n":"System","x":0}\r\n'
    for (const error of [KILLED, { message: 'Command failed', signal: 'SIGTERM' }, { message: 'Command failed', killed: true }, { message: 'Command timed out', code: 1 }]) {
      const out = await winSnap({ stdout: one, stderr: '', error })
      expect(out.procs, error.message).toEqual([SYSTEM])
      expect(out.incomplete, error.message).toBe(true)
      expect(out.warnings, error.message).toEqual([TIMED_OUT_PARTIAL_WARNING])
      expect(out.msysParents, error.message).toBeUndefined()
    }
    const half = await winSnap({ stdout: `${one}{"i":5,"p":4,"n":"sv`, stderr: '', error: KILLED })
    expect(half.procs).toEqual([SYSTEM])
    expect(half.incomplete).toBe(true)
    expect(half.warnings).toEqual([unreadRowsWarning(1), TIMED_OUT_PARTIAL_WARNING])
    // Even a list that counted itself whole: the run was cut off, so it is not trusted.
    const counted = await winSnap({ stdout: LIST, stderr: '', error: KILLED })
    expect(counted.procs).toEqual([SYSTEM])
    expect(counted.incomplete).toBe(true)
    expect(counted.warnings).toEqual([TIMED_OUT_PARTIAL_WARNING])
  })

  /** A Constrained Language Mode row for `p`, as the script prints it. */
  const clmRow = (p: ProcRecord): string =>
    JSON.stringify({ i: p.pid, p: p.ppid, n: `${p.name}.exe`, c: p.cmd, d: new Date(p.created).toISOString(), u: 0, k: 0, m: p.memBytes, x: p.scope, s: p.suspended })
  const clmList = (lines: string[], end = lines.length): string =>
    ['TERMPOLIS-ROWS', ...lines, `TERMPOLIS-END {"end":${end},"e":0}`].join('\r\n') + '\r\n'
  const git600 = (): ProcRecord => proc(600, { name: 'git', ppid: 20, cmd: 'git fetch', created: NOW - 40 * MIN })
  const deps = (out: string) => ({
    runner: (async (bin: string) => ({ stdout: isList(bin) ? out : NETSTAT, stderr: '' })) as StuckRunner,
    platform: 'win32' as const,
    env: {},
    selfPid: SELF,
    homeDir: '',
    now: () => NOW,
  })

  // Codex R3: a parent whose row was lost made its child look orphaned, so Kill all could end a git under a live VS Code.
  it('marks nothing orphaned or stuck when the parent row could not be read, and Kill refuses it', async () => {
    const lines = [...base(), code(), git600()].map((p) => (p.pid === 20 ? '{"i":20,"n":"\uFFFD\\.exe"}' : clmRow(p)))
    const out = clmList(lines)
    const { snap, cls } = await classifyStuckProcesses(deps(out))
    expect(snap.incomplete).toBe(true)
    expect(snap.warnings).toEqual([unreadRowsWarning(1), INCOMPLETE_WARNING])
    expect(snap.msysParents).toBeUndefined()
    expect(cls.incomplete).toBe(true)
    expect(row(cls, 600)).toMatchObject({ owner: 'external', stuck: false, reasons: ['long-running'] })
    const scan = await scanStuckProcesses(deps(out))
    expect(scan.incomplete).toBe(true)
    expect(scan.warnings).toEqual([unreadRowsWarning(1), INCOMPLETE_WARNING])
    // 1.64.5: git is not an agent's, so it is not listed at all; the classification above is what decides.
    expect(scan.processes).toEqual([])
    const kill = vi.fn()
    const result = await killStuckProcesses([{ pid: 600, created: NOW - 40 * MIN }], {
      classify: async () => (await classifyStuckProcesses(deps(out))).cls,
      kill,
      platform: 'win32',
    })
    expect(result).toEqual({ killed: [], failed: [], skipped: [{ pid: 600, reason: INCOMPLETE_KILL_REFUSED }] })
    expect(kill).not.toHaveBeenCalled()
  })

  it('the same list with the parent truly gone, and counted whole, does mark the child orphaned and stuck', async () => {
    const out = clmList([...base(), git600()].map(clmRow))
    const { snap, cls } = await classifyStuckProcesses(deps(out))
    expect(snap.incomplete).toBeUndefined()
    expect(snap.warnings).toEqual([])
    expect(cls.incomplete).toBeUndefined()
    expect(row(cls, 600)).toMatchObject({ owner: 'orphaned', stuck: true })
    expect((await scanStuckProcesses(deps(out))).incomplete).toBeUndefined()
  })

  it('a list that was not counted whole marks nothing orphaned or stuck, even a frozen process', async () => {
    const frozen = proc(700, { name: 'git', ppid: 20, cmd: 'git status', created: NOW - 10 * MIN, suspended: true })
    const out = clmList([...base(), code(), frozen, git600()].map(clmRow), 4)
    const { snap, cls } = await classifyStuckProcesses(deps(out))
    expect(snap.incomplete).toBe(true)
    expect(snap.warnings).toEqual([INCOMPLETE_WARNING])
    expect(cls.rows.filter((r) => r.stuck || r.owner === 'orphaned')).toEqual([])
    expect(row(cls, 700).reasons).toEqual(['suspended'])
  })

  it('refuses every kill when the fresh check got an incomplete list', async () => {
    const kill = vi.fn()
    const cls: StuckClassification = {
      rows: [stuckRow(20, [20], 5000)],
      protectedPids: new Set([SELF]),
      created: new Map([[20, 5000]]),
      children: new Map(),
      selfPid: SELF,
      warnings: [],
      incomplete: true,
    }
    const result = await killStuckProcesses([{ pid: 20, created: 5000 }, { pid: 21, created: 1 }], { classify: async () => cls, kill, platform: 'win32' })
    expect(result).toEqual({
      killed: [],
      failed: [],
      skipped: [
        { pid: 20, reason: INCOMPLETE_KILL_REFUSED },
        { pid: 21, reason: INCOMPLETE_KILL_REFUSED },
      ],
    })
    expect(kill).not.toHaveBeenCalled()
  })

  // Codex R3 MED: a start time that could not be read is 0, and a 0 on both sides matched, so a reused pid could pass.
  it('refuses to end a row whose start time is unknown, in the fresh scan or in the list it was picked from', async () => {
    const kill = vi.fn()
    const cls = killCls([stuckRow(30, [30], 0)])
    cls.created.set(30, 0)
    const both = await killStuckProcesses([{ pid: 30, created: 0 }, { pid: 20, created: 0 }], { classify: async () => cls, kill, platform: 'win32' })
    expect(both).toEqual({
      killed: [],
      failed: [],
      skipped: [
        { pid: 30, reason: START_UNKNOWN_KILL_REFUSED },
        { pid: 20, reason: START_UNKNOWN_KILL_REFUSED },
      ],
    })
    const fresh = await killStuckProcesses([{ pid: 30, created: 5 }], { classify: async () => cls, kill, platform: 'win32' })
    expect(fresh.skipped).toEqual([{ pid: 30, reason: START_UNKNOWN_KILL_REFUSED }])
    expect(kill).not.toHaveBeenCalled()
  })

  // Codex R3 MED: the display only knew a line was cut when it was 4,000 units long, so one cut to 3,999 (to keep a
  // surrogate pair whole) showed its last, partial word as if it were whole.
  it('shows a command line cut at 3,999 units as cut, by a flag the cut sets', () => {
    const face = '\u{1F600}'
    const cmd = 'git' + ' '.repeat(3985) + 'x'.repeat(11) + face + 'a'.repeat(30) + ' done'
    expect(cmd.charCodeAt(3999)).toBe(0xd83d)
    const cut = cutCommandLine(cmd)
    expect(cut).toHaveLength(3999)
    expect(displayCommand(cut, '', true)).toBe('git')
    expect(displayCommand(cut)).toBe('git ' + 'x'.repeat(11))
    const gitOver = { name: 'git', ppid: 20, cmd: cut, suspended: true, created: NOW - 10 * MIN }
    expect(row(classify([...base(), code(), proc(500, { ...gitOver, cmdCut: true })]), 500).command).toBe('git')
    expect(row(classify([...base(), code(), proc(500, gitOver)]), 500).command).toBe('git ' + 'x'.repeat(11))
    // The cut command line of the process that defines a row, shown under it.
    const bash = proc(510, { name: 'bash', ppid: 20, cmd: 'bash -c x', suspended: true, created: NOW - 10 * MIN })
    const child = proc(511, { name: 'git', ppid: 510, cmd: cut, cmdCut: true, created: NOW - 9 * MIN })
    expect(row(classify([...base(), code(), bash, child]), 510)).toMatchObject({ command: 'bash -c x', detail: 'git' })
    // The flag comes from PowerShell (FullLanguage cuts there) or from the cut here.
    const [z, plain, long] = parseWindowsProcesses(JSON.stringify([{ i: 1, c: 'short', z: 1 }, { i: 2, c: 'short' }, { i: 3, c: cmd }]))
    expect(z.cmdCut).toBe(true)
    expect(plain.cmdCut).toBeUndefined()
    expect(long.cmdCut).toBe(true)
    const [p] = parsePosixProcesses('  7 1 0 S 01:00 00:00 1 node', '  7 node x', NOW, 'linux')
    expect(p.cmdCut).toBeUndefined()
  })

  // Codex R3 MED: Constrained Language Mode now writes the start time as Get-Date's round-trip string.
  it('reads an ISO 8601 start time, with or without a zone, strictly, and nothing else', () => {
    const created = (d: unknown): number => parseWindowsProcesses(JSON.stringify([{ i: 1, d }]))[0].created
    expect(created('2026-11-30T03:18:02.1234567-08:00')).toBe(Date.UTC(2026, 10, 30, 11, 18, 2, 123))
    expect(created('2026-11-30T03:18:02.5Z')).toBe(Date.UTC(2026, 10, 30, 3, 18, 2, 500))
    expect(created('2026-11-30T03:18:02Z')).toBe(Date.UTC(2026, 10, 30, 3, 18, 2))
    expect(created('2026-11-30T03:18:02+05:30')).toBe(Date.UTC(2026, 10, 29, 21, 48, 2))
    expect(created('2026-11-30T03:18:02+14:00')).toBe(Date.UTC(2026, 10, 29, 13, 18, 2))
    expect(created('2024-02-29T00:00:00Z')).toBe(Date.UTC(2024, 1, 29))
    // No zone: the PC's own time.
    expect(created('2026-11-30T03:18:02.1234567')).toBe(new Date(2026, 10, 30, 3, 18, 2, 123).getTime())
    for (const bad of ['2026-13-01T00:00:00Z', '2026-00-10T00:00:00Z', '2026-11-00T00:00:00Z', '2026-02-30T00:00:00Z', '2025-02-29T00:00:00Z',
      '2026-11-31T00:00:00Z', '2026-11-30T24:00:00Z', '2026-11-30T23:60:00Z', '2026-11-30T23:59:60Z', '2026-11-30', 'soon',
      '2026-11-30T03:18:02+0800', '2026-11-30T03:18:02+15:00', '2026-11-30T03:18:02+05:60', ' 2026-11-30T03:18:02Z', '2026-11-30T03:18:02Z ',
      '2026-11-30 03:18:02Z', '2026-11-30T03:18:02.Z', '2026-11-30T3:18:02Z', 'Sunday, November 29, 2026 3:18:02 AM', '']) {
      expect(created(bad), bad).toBe(0)
    }
  })

  // PORT163: CI runs in UTC, where the PC's own time and UTC are the same; a PC east of Greenwich tells them apart.
  it('reads an ISO start time with no zone as the PC\'s own time, not as UTC, on a PC outside UTC', () => {
    const created = (d: unknown): number => parseWindowsProcesses(JSON.stringify([{ i: 1, d }]))[0].created
    const tz = process.env.TZ
    process.env.TZ = 'Asia/Kolkata'
    try {
      // The zone took: India is 5:30 ahead of UTC all year (no daylight saving).
      expect(new Date(2026, 10, 30).getTimezoneOffset()).toBe(-330)
      expect(created('2026-11-30T03:18:02.1234567')).toBe(Date.UTC(2026, 10, 29, 21, 48, 2, 123))
      expect(created('2026-11-30T03:18:02')).toBe(created('2026-11-30T03:18:02+05:30'))
    } finally {
      if (tz === undefined) delete process.env.TZ
      else process.env.TZ = tz
    }
  })

  // Opus I-2: the whole row goes through the `?` at once. ConvertTo-Json writes every escape in ASCII (as
  // JSON.stringify does), so the row stays JSON and a `?` replaces only characters, never part of an escape.
  it('a whole row with each non-ASCII character made a `?` is still the same row', () => {
    const name = 'K\u212A\u0130\u8868\u00e9.exe'
    const cmd = 'a\u0001b\t"\\ \u2028\u{1F600}<>&\''
    const line = JSON.stringify({ i: 7, p: 4, n: name, c: cmd, d: '2026-11-30T03:18:02Z' }).replace(/[^\x20-\x7E]/g, '?')
    expect(line).toMatch(/^[\x20-\x7E]*$/)
    expect(JSON.parse(line)).toEqual({ i: 7, p: 4, n: 'K????.exe', c: 'a\u0001b\t"\\ ???<>&\'', d: '2026-11-30T03:18:02Z' })
    const list = parseWindowsList(`TERMPOLIS-ROWS\r\n${line}\r\nTERMPOLIS-END {"end":1,"e":0}\r\n`)
    expect(list.complete).toBe(true)
    expect(list.procs).toEqual([expect.objectContaining({ pid: 7, ppid: 4, name: 'k????', created: Date.UTC(2026, 10, 30, 3, 18, 2) })])
  })

  it('says in plain words why nothing can be marked or ended', () => {
    expect(INCOMPLETE_WARNING).toBe(
      'Windows did not return the whole process list, so nothing is marked orphaned or stuck, and nothing can be ended from this scan. Press Refresh to try again.',
    )
    expect(TIMED_OUT_PARTIAL_WARNING).toBe(
      "Windows did not finish the process list within the scan's 60-second limit, so it is incomplete: nothing is marked orphaned or stuck, and nothing can be ended from this scan. Press Refresh to try again.",
    )
    expect(CEILING_WARNING).toBe(
      'The scan stopped at its 60-second limit; what it found by then is shown. Press Refresh to try again.',
    )
    expect(INCOMPLETE_KILL_REFUSED).toBe('Windows did not return the whole process list, so it could not be checked')
    expect(START_UNKNOWN_KILL_REFUSED).toBe('start time unknown, so a reused pid could not be ruled out')
  })
})

describe('procStates', () => {
  const at = (zombie: boolean, start: string) => ({ zombie, start })
  it('reads nothing on Windows or for no pids, and asks nothing', async () => {
    const runner = vi.fn()
    expect(await procStates([5], 'win32', { runner })).toEqual(new Map())
    expect(await procStates([], 'darwin', { runner })).toEqual(new Map())
    expect(runner).not.toHaveBeenCalled()
    expect(await procStates([])).toEqual(new Map())
  })

  it('reads the real /proc by default on Linux; a pid with no entry is left out', async () => {
    expect(await procStates([2 ** 30], 'linux')).toEqual(new Map())
  })

  it('reads /proc on Linux: the state after the name, whatever the name holds, and the start time (field 22)', async () => {
    const tail = '1 5 5 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0'
    const stats: Record<string, string> = {
      '/proc/5/stat': `5 (we) ird) Z ${tail} 111 0 0`,
      '/proc/6/stat': `6 (node) S ${tail} 222 0 0`,
      '/proc/7/stat': `7 (Z) R ${tail} 333 0 0`,
      // Cut short: no start time to read, so left out.
      '/proc/9/stat': '9 (node) S 1 9 9 0',
    }
    const read = async (file: string): Promise<string> => {
      if (!(file in stats)) throw new Error('ENOENT')
      return stats[file]
    }
    expect(await procStates([5, 6, 7, 8, 9], 'linux', { read })).toEqual(
      new Map([
        [5, at(true, '111')],
        [6, at(false, '222')],
        [7, at(false, '333')],
      ]),
    )
  })

  it('asks ps once for every pid elsewhere, in the C locale with one -o per column, and takes only the listed pids', async () => {
    const calls: { bin: string; args: string[]; env?: Record<string, string | undefined> }[] = []
    const runner: StuckRunner = async (bin, args, opts) => {
      calls.push({ bin, args, env: opts?.env })
      return {
        stdout: '  5 Z    Thu Dec 10 09:00:00 2026\n  6 S+   Thu Dec 10 09:00:01 2026\n 99 Z    Thu Dec 10 09:00:02 2026\n  7 Zs   Thu Dec 10 09:00:03 2026\nnot a row\n',
        stderr: '',
        error: { message: 'exit 1', code: 1 },
      }
    }
    expect(await procStates([5, 6, 7, 8], 'darwin', { runner })).toEqual(
      new Map([
        [5, at(true, 'Thu Dec 10 09:00:00 2026')],
        [6, at(false, 'Thu Dec 10 09:00:01 2026')],
        [7, at(true, 'Thu Dec 10 09:00:03 2026')],
      ]),
    )
    expect((await procStates([5], 'freebsd', { runner }))?.get(5)).toEqual(at(true, 'Thu Dec 10 09:00:00 2026'))
    expect(calls.map((c) => c.bin)).toEqual(['/bin/ps', 'ps'])
    expect(calls[0].args).toEqual(['-o', 'pid=', '-o', 'stat=', '-o', 'lstart=', '-p', '5,6,7,8'])
    expect(calls[0].env?.LC_ALL).toBe('C')
  })

  it('answers null when ps cannot be run, times out or fails other than for a gone pid', async () => {
    const thrown: StuckRunner = async () => {
      throw new Error('proc host gone')
    }
    expect(await procStates([5], 'darwin', { runner: thrown })).toBeNull()
    const timedOut: StuckRunner = async () => ({ stdout: '', stderr: '', error: { message: 'timed out', code: 1, killed: true } })
    expect(await procStates([5], 'darwin', { runner: timedOut })).toBeNull()
    const other: StuckRunner = async () => ({ stdout: '', stderr: 'ps: illegal option', error: { message: 'exit 2', code: 2 } })
    expect(await procStates([5], 'darwin', { runner: other })).toBeNull()
  })
})
