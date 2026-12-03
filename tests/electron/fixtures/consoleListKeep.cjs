'use strict'
// consoleListServer.win.test.ts: the first program of a terminal (node-pty), standing in for its shell. It starts, ON
// its console (no windowsHide), the kept console-list helper and two plain Node programs that show which console control
// events arrive: ctlC has no listener (Ctrl+C ends it), ctlB listens for Ctrl+C only (Ctrl+Break ends it). It records
// every exit and every helper line in <out>/events.jsonl and sends the helper an ask "<k> <its own pid>" for each
// <out>/ask-<k> file the test writes.
// argv: <helper script> <node-pty lib folder> <out folder>
const { spawn } = require('child_process')
const fs = require('fs')
const path = require('path')
const [, , helperScript, lib, out] = process.argv
// It outlives both events, and a close of its console by a few seconds (Windows ends it then), so it can record how
// the helper went.
process.on('SIGINT', () => undefined)
process.on('SIGBREAK', () => undefined)
process.on('SIGHUP', () => undefined)
const ev = (o) => fs.appendFileSync(path.join(out, 'events.jsonl'), JSON.stringify(Object.assign({ t: Date.now() }, o)) + '\n')
const keep = 'setInterval(() => undefined, 1000)'
const run = (name, args, opts) => {
  const c = spawn(process.execPath, args, opts)
  c.on('exit', (code, signal) => ev({ exit: name, code, signal }))
  c.on('error', (e) => ev({ error: name, message: String(e && e.message) }))
  return c
}
const ctlC = run('ctlC', ['-e', keep], { stdio: 'ignore' })
const ctlB = run('ctlB', ['-e', `process.on('SIGINT', () => undefined); ${keep}`], { stdio: 'ignore' })
const helper = run('helper', [helperScript, lib], {
  env: Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '1', TERMPOLIS_CONSOLE_LIST_SERVE: '1' }),
  stdio: ['pipe', 'pipe', 'ignore'],
})
let buf = ''
helper.stdout.on('data', (d) => {
  buf += d.toString()
  let i
  while ((i = buf.indexOf('\n')) >= 0) {
    ev({ helper: JSON.parse(buf.slice(0, i)) })
    buf = buf.slice(i + 1)
  }
})
helper.stdin.on('error', () => undefined)
ev({ pids: { launcher: process.pid, ctlC: ctlC.pid, ctlB: ctlB.pid, helper: helper.pid } })
let sent = 0
setInterval(() => {
  if (fs.existsSync(path.join(out, `ask-${sent + 1}`))) {
    sent++
    helper.stdin.write(`${sent} ${process.pid}\n`)
  }
}, 50)
