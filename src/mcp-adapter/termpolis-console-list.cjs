'use strict'
// Lists the programs on the console of one terminal's shell and prints them as JSON, for shellAlone.ts (Windows).
// Termpolis runs it as Node (ELECTRON_RUN_AS_NODE) from its own install folder (resources/mcp-adapter), through the
// proc host: see src/main/consoleListHelper.ts and src/main/consoleListServer.ts. It is shipped, never written at run time.
// It attaches to the console to read it, so it is in the list itself, which is why it prints its own pid.
//
// Two ways to run it:
//  - once: argv <the shell's pid> <node-pty's lib folder>. stdout: {"self": <its own pid>, "list": [<pid>, ...]}, exit 0;
//    exit 1 with nothing printed when the read fails.
//  - kept running (TERMPOLIS_CONSOLE_LIST_SERVE=1, the proc host's console-list server): argv <node-pty's lib folder>.
//    It loads node-pty once and prints {"ready": true, "self": <pid>}; then for each stdin line "<seq> <pid>" it prints
//    {"seq": <seq>, "self": <pid>, "list": [...]} or {"seq": <seq>, "error": "<message>"}. It exits when stdin ends,
//    which is also when the proc host that started it goes, however it goes.
const path = require('path')
const done = (code) => { process.exitCode = code; process.exit(code) }
// While it reads a terminal's console it is ON that console, so a Ctrl+C or Ctrl+Break typed there (or sent by
// Termpolis to quit an agent) reaches it too. A listener for each makes Node's console-control handler take them, for
// the whole life of the process, instead of the default handler ending it. A close of that console (SIGHUP) still
// ends it: no listener on purpose, and the proc host starts another on the next ask.
process.on('SIGINT', () => undefined)
process.on('SIGBREAK', () => undefined)
// The proc host runs below normal priority (src/main/hostPriority.ts) and a Windows child inherits its class, but a
// submit to an agent waits on this answer. So it puts ITSELF (pid 0, never another process) back to normal first.
// Best effort: where that is not allowed it lists the console anyway. Kill switch: TERMPOLIS_CONSOLE_LIST_NORMAL=0.
if (process.env.TERMPOLIS_CONSOLE_LIST_NORMAL !== '0') {
  try {
    const os = require('os')
    os.setPriority(0, os.constants.priority.PRIORITY_NORMAL)
  } catch (e) {
    // stays at the priority it started with
  }
}
const loadList = (lib) => require(path.join(lib, 'utils')).loadNativeModule('conpty_console_list').module
if (process.env.TERMPOLIS_CONSOLE_LIST_SERVE === '1') {
  let native
  try {
    native = loadList(process.argv[2])
  } catch (e) {
    done(1)
  }
  // done() does not return, so from here node-pty is loaded.
  const say = (o) => process.stdout.write(JSON.stringify(o) + '\n')
  // OF6D-DIAG (never for main): each answer is followed by a line with its flush time (hw, stamped in the write
  // callback), the stream's buffered length before/after the write, libuv's write queue after it, the stdout type and
  // how many asks this helper took between the write and its callback.
  let taken = 0
  const pt = { pipe: 1, fs: 2, tty: 3 }[process.stdout._type] || 0
  const answer = (o) => {
    const tk0 = taken
    const wl0 = process.stdout.writableLength
    let wl1 = -1
    let wq = -1
    process.stdout.write(JSON.stringify(o) + '\n', () => {
      const hw = Date.now()
      say({ seq: o.seq, w: 1, hw, wl0, wl1, wq, pt, tk: taken - tk0 })
    })
    wl1 = process.stdout.writableLength
    wq = (process.stdout._handle && process.stdout._handle.writeQueueSize) || 0
  }
  say({ ready: true, self: process.pid })
  let buf = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk) => {
    buf += chunk
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const [seq, pid] = buf.slice(0, i).trim().split(' ').map((s) => parseInt(s, 10))
      buf = buf.slice(i + 1)
      if (!Number.isInteger(seq)) continue
      taken++
      // OF6C-DIAG (never for main): the helper's own times, read in and answered.
      const hr = Date.now()
      try {
        const list = native.getConsoleProcessList(pid)
        answer({ seq, self: process.pid, list, hr, hd: Date.now() })
      } catch (e) {
        answer({ seq, error: String((e && e.message) || e), hr, hd: Date.now() })
      }
    }
  })
  process.stdin.on('end', () => done(0))
  process.stdin.on('error', () => done(0))
} else {
  try {
    const pid = parseInt(process.argv[2], 10)
    const list = loadList(process.argv[3]).getConsoleProcessList(pid)
    process.stdout.write(JSON.stringify({ self: process.pid, list: list }), () => done(0))
  } catch (e) {
    done(1)
  }
}
