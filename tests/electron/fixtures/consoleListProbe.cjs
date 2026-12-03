'use strict'
// SHELLFLAKE P0 probe (not for landing). One process asks node-pty's getConsoleProcessList several times, the way a
// long-running console-list helper would. argv: <node-pty's lib folder>. stdin: one pid per line. stdout: one JSON line
// per ask, {"n": <ask number>, "ok": true, "list": [...]} or {"n": ..., "ok": false, "err": "<message>"}, plus a first
// line {"ready": true, "self": <pid>} once the native module is loaded. It exits when stdin ends.
const path = require('path')
const readline = require('readline')
let n = 0
let native
try {
  native = require(path.join(process.argv[2], 'utils')).loadNativeModule('conpty_console_list').module
} catch (e) {
  process.stdout.write(JSON.stringify({ ready: false, err: String(e && e.message) }) + '\n')
  process.exit(1)
}
process.stdout.write(JSON.stringify({ ready: true, self: process.pid }) + '\n')
const rl = readline.createInterface({ input: process.stdin })
rl.on('line', (line) => {
  n++
  const pid = parseInt(line, 10)
  try {
    process.stdout.write(JSON.stringify({ n, ok: true, list: native.getConsoleProcessList(pid) }) + '\n')
  } catch (e) {
    process.stdout.write(JSON.stringify({ n, ok: false, err: String(e && e.message) }) + '\n')
  }
})
rl.on('close', () => process.exit(0))
