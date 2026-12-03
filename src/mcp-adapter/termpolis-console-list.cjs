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
  say({ ready: true, self: process.pid })
  let buf = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk) => {
    buf += chunk
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      if (buf.slice(0, i).trim() === 'of6g') {
        // OF6G' (measure only, never for main): this helper's OWN processor time (process.cpuUsage: libuv's
        // GetProcessTimes(GetCurrentProcess())) and its own priority class (os.getPriority(0)); no other process is read.
        buf = buf.slice(i + 1)
        try {
          const u = process.cpuUsage()
          let prio = null
          try { prio = require('os').getPriority(0) } catch (e) { prio = 'error' }
          say({ of6g: true, self: process.pid, user: u.user, system: u.system, prio, rss: process.memoryUsage().rss })
        } catch (e) {
          say({ of6g: true, error: String((e && e.message) || e) })
        }
        continue
      }
      const [seq, pid] = buf.slice(0, i).trim().split(' ').map((s) => parseInt(s, 10))
      buf = buf.slice(i + 1)
      if (!Number.isInteger(seq)) continue
      try {
        say({ seq, self: process.pid, list: native.getConsoleProcessList(pid) })
      } catch (e) {
        say({ seq, error: String((e && e.message) || e) })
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
