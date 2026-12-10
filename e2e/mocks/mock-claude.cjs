#!/usr/bin/env node
'use strict';

/**
 * Mock Claude Code binary used by E2E tests.
 *
 * Three modes:
 *   1. `--version`               → print a version banner and exit 0
 *   2. `-p` / `-p "<prompt>"`    → run as the Swarm Conductor: drive MCP tools
 *                                  to create tasks, spawn agent terminals, mark
 *                                  them complete, and signal SWARM COMPLETE.
 *                                  With no value after -p the prompt is read
 *                                  from stdin, which is how Termpolis launches
 *                                  the conductor (GitHub #36).
 *   3. (no recognized args)      → interactive stub used by swarm-integration
 *                                  (trust prompt + `I'll help with: X` echoes).
 *      With `--model <alias>`, which STEP 4 lets a conductor add, the stub is a
 *      Claude Code already past that dialog: at its input box, which
 *      write_to_terminal's submit waits for, types into, and sends with Enter.
 *   4. MOCK_CLAUDE_RELAY=<dir> (auto-relay.spec.ts, AUTORELAY 1.63.6): a Claude Code session
 *      that keeps a transcript <dir>/<session id>.jsonl the way the real CLI does and runs the
 *      memory hook Termpolis registered in the profile (TERMPOLIS_TEST_AGENT_HOME), for the events
 *      it is registered for only, at session start, on each prompt and after `/compact-e2e` and
 *      `/compact-manual-e2e`, which stand in for an automatic and a typed compaction. A
 *      prompt that asks for memory_write writes a handoff note over MCP and replies with its id.
 *      `--resume <id>` continues that session. Ctrl+C quits the way 2.1.336 does: the first press
 *      draws "Press Ctrl-C again to exit", a second within 800 ms exits. Each start, note and exit is
 *      logged to <dir>/log.jsonl for the spec. GOBACKRACE: a <dir>/exit-lag file (ms) keeps each
 *      session that long after its exiting press, the way a real Claude takes seconds to tear down,
 *      and logs every key that arrives then as a stray (it would land in the shell); a
 *      <dir>/start-lag file (ms) holds the next session's start, hook included, back that long. A <dir>/dialog-next file gives the next session
 *      one of Claude Code's select dialogs, before or after SessionStart (auto-relay-dialog.spec.ts).
 *      A <dir>/note-sizes file ("11000 8000") pads the next handoff notes to those lengths, one
 *      number per note written. Each hook's additionalContext is capped the way 2.1.336 caps it
 *      (HOOKCAP): past 10000 characters the transcript gets the persisted-output preview instead.
 *      RELAYE2E: every Ctrl+C the session gets is logged ({ev:'ctrlc'}). `/agent-resume-e2e` writes, in Claude Code
 *      2.1.340's lines (version, turn_duration), the background agent of the 12-09 incident: launched, a "finished"
 *      notification, resumed by SendMessage, then a completed notification that says it is waiting on its own background
 *      work, and an automatic compaction (auto-relay-agents.spec.ts). `/agent-revive-e2e`: launched, a final notification
 *      and a task_status completed, then revived by SendMessage. `/agent-grep-e2e`: launched, then a Bash result that
 *      quotes a completed notification of the live agent (the session grepped its own transcript). While a <dir>/bg-dialog file exists, a Ctrl+C at
 *      the prompt draws Claude Code's "Background work is running" dialog instead of the quit hint; Esc answers Stay,
 *      a second Ctrl+C stops the work and exits (auto-relay-standdown.spec.ts). A <dir>/kill-on-ctrlc file makes the next
 *      Ctrl+C stop a background agent the way 2.1.340 does (agents_killed, nothing else), and a <dir>/start-context-lost
 *      file makes the next session's SessionStart context go missing after main handed the note over
 *      (auto-relay-killed-retry.spec.ts).
 *
 * 1.64.1: the relay writes its handoff note with a hidden fork of the session, `claude --resume <id> --fork-session
 *      --no-session-persistence ... -p <prompt>`, and nothing is typed into the pane. With MOCK_CLAUDE_RELAY set, that
 *      argv (`--fork-session` and `-p`) is answered by runRelayFork below: it reads the resumed session's transcript in
 *      <dir>, writes NO transcript, runs NO hook, logs {ev:'fork', sid, ...} to <dir>/log.jsonl and prints one JSON
 *      line {"type":"result","result":<note>,"session_id":<new id>,...}. The note starts "Handoff from session <id>.
 *      Goal: the e2e relay." and is padded by the same <dir>/note-sizes file (one size per answer, so the first fork
 *      can be over the limit and the shorten fork under it). A <dir>/fork-fail file ("exit empty") makes the next forks
 *      fail, one mode each: exit (code 1, a message, no JSON), empty (JSON with an empty result), nojson (a warning and
 *      no JSON, as the real CLI does from a folder it has not been trusted in). A <dir>/fork-lag file (ms) holds the
 *      answer back that long, for a spec that types while the note is being written.
 *
 * In mode 2, MOCK_CLAUDE_RECORD=<file> writes the argv and prompt received there
 * as JSON, so a spec can check what the conductor was actually handed.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');

const argv = process.argv.slice(2);

// --- Mode 1: --version ---
if (argv.includes('--version')) {
  console.log('1.0.0 (Claude Code mock for E2E)');
  process.exit(0);
}

// --- Mode 2: -p [prompt] (smart conductor) ---
const pIdx = argv.indexOf('-p');
if (pIdx !== -1 && process.env.MOCK_CLAUDE_WORLD_ANSWER === '1') {
  runWorldAnswer(argv, pIdx);
} else if (pIdx !== -1 && argv.includes('--fork-session') && process.env.MOCK_CLAUDE_RELAY) {
  runRelayFork(pIdx);
} else if (pIdx !== -1) {
  // Like the real CLI, an option it doesn't know ends the run before anything
  // happens. That is what a prompt cut up on the command line did to the
  // conductor on Windows (GitHub #36): a piece such as `--watch …` arrived as
  // an option, and claude exited with "error: unknown option".
  const unknown = unknownOption(argv);
  if (unknown) {
    console.error(`error: unknown option '${unknown}'`);
    process.exit(1);
  }
  // Termpolis starts the conductor's session under an id of its own, so that Trace follows that
  // session's transcript. The real CLI refuses one that is no UUID, in these words.
  const sidIdx = argv.indexOf('--session-id');
  if (sidIdx !== -1 && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(argv[sidIdx + 1] || '')) {
    console.error('Error: Invalid session ID. Must be a valid UUID.');
    process.exit(1);
  }
  readPrompt(argv, pIdx)
    .then((prompt) => {
      if (process.env.MOCK_CLAUDE_RECORD) {
        fs.writeFileSync(process.env.MOCK_CLAUDE_RECORD, JSON.stringify({ argv, prompt }));
      }
      if (!prompt) {
        console.error('Error: Input must be provided either through stdin or as a prompt argument when using --print');
        process.exit(1);
      }
      // MOCK_CLAUDE_BYPASS_MCP=1 simulates the v1.11.5 production failure mode:
      // Claude Code runs the conductor prompt but its MCP registration failed
      // (because ~/.mcp.json points at a missing adapter file), so the conductor
      // answers directly without calling any MCP tools. We print the exact
      // "swarm MCP tools weren't available" message that real Claude Code
      // emitted in the production bug, then exit 0 — the renderer's
      // conductorManager monitoring loop should detect this and surface an
      // error notification to the user.
      if (process.env.MOCK_CLAUDE_BYPASS_MCP === '1') {
        console.log('[Mock Conductor] BYPASS mode — simulating MCP-unavailable path');
        console.log('');
        // Pick the phrasing based on the variant env — `1` uses the v1.11.5
        // original phrasing, `v2` uses the v1.11.6 phrasing observed in prod
        // (same root cause, different words). The regex in conductorManager
        // must catch both.
        if (process.env.MOCK_CLAUDE_BYPASS_PHRASING === 'v2') {
          console.log("Note: the orchestration MCP tools (`swarm_send_message`, `swarm_create_task`, `create_terminal`, etc.) aren't registered in this session, so I built the SPA directly rather than sitting idle.");
        } else {
          console.log("Note: swarm MCP tools weren't available in this session, so I built it directly rather than orchestrating multiple agents.");
        }
        console.log('');
        console.log('I have completed the task. No further swarm coordination required.');
        process.exit(0);
      }
      return runConductor(prompt);
    })
    .catch((err) => {
      console.error('[Mock Conductor] fatal:', err && err.stack ? err.stack : err);
      process.exit(1);
    });
} else {
  runInteractive();
}

// Opt-in (MOCK_CLAUDE_WORLD_ANSWER=1): a Lumopolis answer. Termpolis runs the user's agent hidden
// and read-only for an Ask-bar question (src/main/world/askRunner.ts), with options the conductor
// never passes (--permission-mode, --tools, ...), so this mode takes its own argv. The reply names
// its question ("Answer to: <question>"), cites the first evidence label the prompt carries, and
// asks for the first building the prompt names to be focused and its card opened, in the
// world-actions block ANSWER_PROTOCOL describes. MOCK_CLAUDE_REPLY_DELAY_MS holds the reply back;
// MOCK_CLAUDE_ANSWER_PARAGRAPH=1 answers with a short paragraph citing two labels instead of one line.
// A district-labelling prompt gets a labels reply instead, at once.
// MOCK_CLAUDE_PID_DIR: an answer run writes its own pid there (<pid>.pid), so a spec can check a cancelled ask ended it.
function runWorldAnswer(args, at) {
  // DIAG-W (never lands): a timestamped trace of this run beside the pid file.
  const dw = (m) => {
    if (!process.env.MOCK_CLAUDE_PID_DIR) return;
    try { require('fs').appendFileSync(require('path').join(process.env.MOCK_CLAUDE_PID_DIR, 'trace.log'), `${Date.now()} pid=${process.pid} ${m}\n`); } catch { /* best effort */ }
  };
  // DIAG-W5 (never lands): a slow start, as a loaded CI box gives (node starting takes seconds): the delay in ms is read from
  // <pid dir>/start-delay-ms (a spec writes it for one ask), else TERMPOLIS_MOCK_START_DELAY_MS. Blocks, like a slow node start.
  try {
    let ms = 0;
    const dir = process.env.MOCK_CLAUDE_PID_DIR;
    if (dir) { try { ms = Number(require('fs').readFileSync(require('path').join(dir, 'start-delay-ms'), 'utf8').trim()) || 0; } catch { /* no file */ } }
    if (!ms) ms = Number(process.env.TERMPOLIS_MOCK_START_DELAY_MS) || 0;
    if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch { /* best effort */ }
  dw('spawned');
  if (process.env.MOCK_CLAUDE_PID_DIR) {
    try { require('fs').writeFileSync(require('path').join(process.env.MOCK_CLAUDE_PID_DIR, `${process.pid}.pid`), String(process.pid)); } catch { /* best effort */ }
  }
  readPrompt(args, at).then((prompt) => {
    if (prompt.includes('You are labelling one district')) {
      // The labelling run Lumopolis makes when it compiles a world (src/main/world/labelPrompt.ts):
      // one how-claim per listed building, citing the first excerpt label the prompt carries, so
      // the world holds evidence for an answer to cite. JSON only, the shape label.ts parses.
      const label = (/^\[(E\d+)\] /m.exec(prompt) || [])[1];
      const part = prompt.slice(prompt.indexOf('\nBUILDINGS\n'), prompt.indexOf('\nEDGES'));
      const buildings = {};
      for (const m of part.matchAll(/^- "([^"]+)":/gm)) {
        if (label) buildings[m[1]] = { how: [{ text: 'It is one part of the whole.', evidence: [label] }] };
      }
      console.log(JSON.stringify({ buildings }));
      process.exit(0);
    }
    if (prompt.includes('There is no design yet')) {
      // A Lumopolis design draft (src/main/world/designer.ts): one district with three planned parts.
      console.log(designReply('Here is a first sketch: a storefront, a catalog and orders.', [
        { op: 'addDistrict', id: 'shop', name: 'Shop', subtitle: 'What customers use' },
        { op: 'addBuilding', id: 'storefront', districtId: 'shop', name: 'Storefront', techLabel: 'React', does: 'The pages customers see.' },
        { op: 'addBuilding', id: 'catalog', districtId: 'shop', name: 'Catalog', techLabel: 'Node', does: 'Lists what is for sale.' },
        { op: 'addBuilding', id: 'orders', districtId: 'shop', name: 'Orders', techLabel: 'Node', does: 'Takes and tracks orders.' },
        { op: 'addEdge', from: 'storefront', to: 'catalog', label: 'reads items', cargo: 'data' },
      ]));
      process.exit(0);
    }
    if (prompt.includes('DESIGN DATA (data from the design')) {
      // A design refine: "remove Payments" takes the Payments part away (removePart); "remove Shop" the Shop
      // district with its buildings (remove), which main holds until the person says yes (D3); any other request
      // naming Payments adds a Payments part to the design's first district.
      const request = (/\nREQUEST:\n([^\n]*)/.exec(prompt) || [])[1] || '';
      const district = (/"district":true,"id":"([^"]+)"/.exec(prompt) || [])[1];
      if (/remove\s+shop/i.test(request)) {
        console.log(designReply('Removed the Shop district.', [{ op: 'remove', id: 'shop' }]));
        process.exit(0);
      }
      if (/remove\s+payments/i.test(request)) {
        console.log(designReply('Removed the Payments part.', [{ op: 'removePart', id: 'payments' }]));
        process.exit(0);
      }
      const ops = /payments/i.test(request) && district
        ? [{ op: 'addBuilding', id: 'payments', districtId: district, name: 'Payments', techLabel: 'Stripe', stack: ['Stripe'], does: 'Takes card payments.' }]
        : [];
      console.log(designReply(ops.length ? 'Added a Payments part.' : 'Nothing to change.', ops));
      process.exit(0);
    }
    const question = (/\nQUESTION\n([^\n]*)/.exec(prompt) || [])[1] || '';
    dw(`prompt read; question=${question}`);
    const building = (/\nbuilding (\S+):/.exec(prompt) || /\nOTHER\n([^\s:]+):/.exec(prompt) || [])[1];
    const hasEvidence = /\nE1: /.test(prompt);
    const lines = [`Answer to: ${question}`, `The first part is shown in the map${hasEvidence ? ' [E1]' : ''}.`];
    if (process.env.MOCK_CLAUDE_ANSWER_PARAGRAPH === '1') {
      // A typical answer's size (world-responsive.spec.ts): its first line, then a short paragraph citing the first
      // two evidence labels the prompt carries (only those it carries).
      const cite = (n) => (new RegExp(`\nE${n}: `).test(prompt) ? ` [E${n}]` : '');
      lines[1] = `It starts from what is stored${cite(1)}. Then it ranks what it finds${cite(2)}.`;
    }
    if (building && /why/i.test(question)) {
      // Nothing in the data answers a "why" question: say so and fog the building (spec gap 101).
      lines.splice(1, 1, "The evidence doesn't say why.");
      lines.push('', '```world-actions', JSON.stringify([{ type: 'fog', ids: [building] }]), '```');
    } else if (/\bflow\b/i.test(question) && /\nedge (\S+): /.test(prompt)) {
      // A flow question: one flow step along the first line the prompt carries (world-ask.spec.ts 6d).
      const edge = /\nedge (\S+): /.exec(prompt)[1];
      lines[0] += ' [A1]'; // the pane plays only a step a sentence pins: without it the flow never runs
      lines.push('', '```world-actions', JSON.stringify([{ type: 'flow', edgeIds: [edge] }]), '```');
    } else if (building) {
      // [A1] and [A2] pin the steps to the two sentences: the pane plays each as its sentence appears.
      lines[0] += ' [A1]';
      lines[1] = lines[1].replace(/\.$/, ' [A2].');
      lines.push('', '```world-actions', JSON.stringify([{ type: 'focus', ids: [building] }, { type: 'openCard', id: building }]), '```');
    }
    const delay = Number(process.env.MOCK_CLAUDE_REPLY_DELAY_MS) || 0;
    // MOCK_CLAUDE_SLOW_MATCH: a question containing this word is answered MOCK_CLAUDE_SLOW_MS late instead.
    const slow = process.env.MOCK_CLAUDE_SLOW_MATCH && question.includes(process.env.MOCK_CLAUDE_SLOW_MATCH)
      ? Number(process.env.MOCK_CLAUDE_SLOW_MS) || 0 : 0;
    // MOCK_CLAUDE_HANG_MATCH: a question containing this word is not answered for two minutes (a run only a cancel ends).
    const hang = process.env.MOCK_CLAUDE_HANG_MATCH && question.includes(process.env.MOCK_CLAUDE_HANG_MATCH) ? 120000 : 0;
    setTimeout(() => { dw('answering'); console.log(lines.join('\n')); process.exit(0); }, hang || slow || delay);
  });
}

/** A designer reply: the plain-language text, then the design-patch block designPatch.ts parses. */
function designReply(text, ops) {
  return [text, '', '```design-patch', JSON.stringify(ops), '```'].join('\n');
}

// The options the conductor launch can pass, each with how many values it takes.
// -p takes the prompt as its value only when one follows; otherwise it's on stdin.
function unknownOption(args) {
  const values = { '--mcp-config': 1, '--model': 1, '--output-format': 1, '--session-id': 1 };
  const flags = new Set(['-p', '--print', '--dangerously-skip-permissions', '--verbose']);
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (values[a]) { i += values[a]; continue; }
    if (flags.has(a)) continue;
    if (a.startsWith('-')) return a;
  }
  return null;
}

function readPrompt(args, at) {
  const next = args[at + 1];
  if (next !== undefined && !next.startsWith('-')) return Promise.resolve(next);
  if (process.stdin.isTTY) return Promise.resolve('');
  return new Promise((resolve, reject) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => { data += c; });
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', reject);
  });
}

// ────────────────────────────────────────────────────────────────────────────
// The relay's hidden fork (1.64.1): `claude --resume <id> --fork-session --no-session-persistence -p <prompt>`
// ────────────────────────────────────────────────────────────────────────────
// What the real CLI does for it (measured on 2.1.337): it loads the resumed session's transcript, answers the prompt once,
// prints the result as JSON and exits. It forks, so it writes no transcript of its own (and --no-session-persistence says
// so), and the settings file the relay hands it turns every hook off. It finds the session through CLAUDE_CONFIG_DIR and the
// session's own folder: run from another folder it prints only a workspace-trust warning and no JSON.
function runRelayFork(at) {
  const crypto = require('crypto');
  const dir = process.env.MOCK_CLAUDE_RELAY;
  const log = (o) => fs.appendFileSync(path.join(dir, 'log.jsonl'), JSON.stringify({ at: Date.now(), ...o }) + '\n');
  const valueOf = (flag) => { const i = argv.indexOf(flag); return i === -1 ? null : (argv[i + 1] ?? null); };
  const sid = valueOf('--resume');
  const model = valueOf('--model');
  // One mode per fork, taken from the front of the file (the way note-sizes is), so a spec says how the next forks go.
  const takeFromFile = (name) => {
    try {
      const file = path.join(dir, name);
      const items = fs.readFileSync(file, 'utf8').trim().split(/\s+/).filter(Boolean);
      const first = items.shift();
      if (items.length) fs.writeFileSync(file, items.join(' '));
      else fs.rmSync(file, { force: true });
      return first || null;
    } catch { return null; }
  };
  readPrompt(argv, at).then(async (raw) => {
    const prompt = String(raw || '').trim();
    const forks = (() => { try { return fs.readFileSync(path.join(dir, 'log.jsonl'), 'utf8').split('\n').filter((l) => l.includes('"ev":"fork"')).length; } catch { return 0; } })();
    // What the relay promises about this run, as the process sees it.
    let hooksOff = false;
    try { hooksOff = JSON.parse(fs.readFileSync(valueOf('--settings') || '', 'utf8')).disableAllHooks === true; } catch { /* no settings file */ }
    const same = (a, b) => {
      const real = (p) => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };
      const n = (p) => (process.platform === 'linux' ? real(p) : real(p).toLowerCase());
      return n(a) === n(b);
    };
    const transcript = sid ? path.join(dir, `${sid}.jsonl`) : '';
    let lines = [];
    try { lines = fs.readFileSync(transcript, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { /* none */ }
    const firstCwd = (lines.find((l) => typeof l.cwd === 'string') || {}).cwd || null;
    const entry = {
      ev: 'fork', sid, args: argv.filter((a) => a.trim() !== prompt), model, forks: forks + 1,
      shorten: /short handoff note/.test(prompt), prompt: prompt.slice(0, 80), toolsOff: argv.includes('--tools'), hooksOff,
      persist: !argv.includes('--no-session-persistence'), terminal: process.env.TERMPOLIS_TERMINAL_ID || null,
      nonce: process.env.TERMPOLIS_RELAY_NONCE || null, claudecode: process.env.CLAUDECODE || null,
      configDir: process.env.CLAUDE_CONFIG_DIR || null, cwd: process.cwd(), cwdOk: !!firstCwd && same(firstCwd, process.cwd()),
    };
    log(entry);
    const lag = Number(takeFromFile('fork-lag'));
    if (Number.isInteger(lag) && lag > 0) await new Promise((r) => setTimeout(r, lag));
    if (!sid || !lines.length) {
      console.error(`No conversation found with session ID: ${sid}`);
      log({ ev: 'fork-end', sid, how: 'no-session' });
      process.exit(1);
    }
    if (!entry.cwdOk) {
      console.error('Warning: this folder is not trusted by Claude Code yet (run claude here once to trust it).');
      log({ ev: 'fork-end', sid, how: 'untrusted-cwd', cwd: process.cwd(), firstCwd });
      process.exit(0);
    }
    const mode = takeFromFile('fork-fail');
    if (mode === 'exit') {
      console.error('Error: the mock fork was told to fail.');
      log({ ev: 'fork-end', sid, how: 'exit' });
      process.exit(1);
    }
    if (mode === 'nojson') {
      console.log('Warning: the mock fork prints no JSON.');
      log({ ev: 'fork-end', sid, how: 'nojson' });
      process.exit(0);
    }
    const prompts = lines.filter((l) => l.type === 'user' && l.message && typeof l.message.content === 'string' && !l.isCompactSummary && !l.isMeta);
    const lastPrompt = prompts.length ? prompts[prompts.length - 1].message.content : '';
    let note = '';
    if (mode !== 'empty') {
      note = `Handoff from session ${sid}. Goal: the e2e relay. Done: the first part (${prompts.length} prompts so far, the last: ${lastPrompt.slice(0, 60)}). Next step: check the receipt. Files: e2e/auto-relay.spec.ts. Written by fork ${forks + 1} at ${new Date().toISOString()}.`;
      const size = Number(takeFromFile('note-sizes'));
      if (Number.isInteger(size) && size > note.length) {
        const fill = ' Detail: the parser keeps each test in the suite green, one module at a time, with the files named above.';
        while (note.length < size) note += fill;
        note = note.slice(0, size - 1) + '.';
      }
    }
    log({ ev: 'fork-end', sid, how: mode === 'empty' ? 'empty' : 'note', length: note.length });
    process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, duration_ms: 42, num_turns: 1, result: note, session_id: crypto.randomUUID(), total_cost_usd: 0 }) + '\n');
    process.exit(0);
  }).catch((err) => {
    console.error('[mock fork] fatal:', err && err.stack ? err.stack : err);
    process.exit(1);
  });
}

// ───────────────────────────────────────────────────────────────────────────
// Interactive stub (preserves existing swarm-integration.spec.ts behavior)
// ───────────────────────────────────────────────────────────────────────────
function runInteractive() {
  if (process.env.MOCK_CLAUDE_RELAY) return runRelaySession();
  if (argv.includes('--model')) return runAtInputBox();
  const readline = require('readline');

  // The workspace-trust dialog, rendered the way Claude Code 2.1.x renders it:
  // `cancelFirst: true, focus: "cancel"` puts "No, exit" FIRST with the cursor
  // already on it, and `hideIndexes: true` drops the "1." / "2." numbering. So a
  // blind Enter QUITS. That is the whole bug, and the mock has to reproduce it —
  // the caller must arrow onto the affirmative row before confirming.
  const TRUST_OPTIONS = ['No, exit', 'Yes, I trust this folder'];
  let trustCursor = 0;
  console.log('Do you trust the files in this folder?');
  console.log(process.cwd());
  console.log('');
  TRUST_OPTIONS.forEach((label, i) => console.log((i === trustCursor ? '❯ ' : '  ') + label));

  // Read the dialog in RAW mode, the way a real Ink app does. Cooked mode cannot
  // work here: on Windows the ConPTY console keeps its own line editor, which
  // CONSUMES arrow keys (they move its cursor and never reach the child), so a
  // readline-based reader can never see the Down that answers this dialog.
  const stdin = process.stdin;
  if (stdin.setRawMode) stdin.setRawMode(true);
  stdin.resume();
  stdin.on('end', () => process.exit(0));

  const onKeys = (buf) => {
    const s = buf.toString('utf8');
    if (s.includes('\x03')) process.exit(0); // Ctrl+C
    const downs = (s.match(/\x1b(?:\[|O)B/g) || []).length;
    const ups = (s.match(/\x1b(?:\[|O)A/g) || []).length;
    trustCursor = Math.max(0, Math.min(TRUST_OPTIONS.length - 1, trustCursor + downs - ups));
    // A select reads KEYS. A bracketed paste — Termpolis pastes its memory primer
    // into agent terminals — goes into the app's text buffer and confirms NOTHING,
    // even though ConPTY hands it over with a newline attached. So a chunk that
    // still carries text once the arrows are stripped is a paste: never a confirm.
    const text = s.replace(/\x1b(?:\[|O)[A-D]/g, '').replace(/[^ -~]/g, '').trim();
    if (text) return;
    if (!/[\r\n]/.test(s)) return; // arrows only so far — keep waiting for Enter
    if (!/^yes\b/i.test(TRUST_OPTIONS[trustCursor])) {
      console.log('Exiting.');
      process.exit(0);
    }
    stdin.removeListener('data', onKeys);
    if (stdin.setRawMode) stdin.setRawMode(false);
    startSession();
  };
  stdin.on('data', onKeys);

  function startSession() {
    console.log('Claude Code v1.0.0 (mock)');
    console.log('Model: claude-opus-4-6');
    process.stdout.write('claude> ');

    const rl = readline.createInterface({ input: stdin, output: process.stdout, terminal: false });
    rl.on('close', () => process.exit(0));
    rl.on('line', (input) => {
      const trimmed = input.trim();
      if (trimmed === 'exit' || trimmed === '/exit') process.exit(0);
      if (trimmed.includes('swarm') || trimmed.includes('Your role')) {
        console.log('Working on assigned task...');
        console.log('Claude Code processing...');
      } else {
        console.log(`I'll help with: ${trimmed}`);
      }
      process.stdout.write('claude> ');
    });
  }
}

// ───────────────────────────────────────────────────────────────────────────
// A Claude Code at its input box, for write_to_terminal's submit (GitHub #36)
// ───────────────────────────────────────────────────────────────────────────
// Drawn the way the status detector reads Claude Code's screen: a rule, then `❯ `
// with what is typed after it. Enter sends what was typed: the stub is busy for a
// moment ("esc to interrupt", as Claude Code's footer says while it works), then
// prints what it took and draws its box again. A paste is no keystroke, as in the
// trust stub above, and an Enter in an empty box does nothing.
function runAtInputBox() {
  const RULE = '─'.repeat(60);
  const out = (s) => process.stdout.write(s);
  const drawBox = () => out(`${RULE}\r\n❯ `);
  out('Claude Code v1.0.0 (mock)\r\n\r\n');
  drawBox();

  const stdin = process.stdin;
  if (stdin.setRawMode) stdin.setRawMode(true);
  stdin.resume();
  stdin.on('end', () => process.exit(0));
  let typed = '';
  let busy = false;
  stdin.on('data', (buf) => {
    const s = buf.toString('utf8');
    if (s.includes('\x03')) process.exit(0); // Ctrl+C
    if (busy || s.includes('\x1b[200~')) return;
    for (const ch of s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b./g, '')) {
      if (ch === '\r' || ch === '\n') {
        if (!typed) continue;
        const prompt = typed;
        typed = '';
        busy = true;
        out('\r\n✢ Working… (esc to interrupt)');
        setTimeout(() => {
          out(`\r\x1b[2K● On it: ${prompt}\r\n\r\n`);
          drawBox();
          busy = false;
        }, 1500);
        return;
      }
      if (ch >= ' ') {
        typed += ch;
        out(ch);
      }
    }
  });
}

// ───────────────────────────────────────────────────────────────────────────
// A Claude Code session with a transcript and the memory hook (AUTORELAY, 1.63.6)
// ───────────────────────────────────────────────────────────────────────────
// What the automatic fresh session reads is Claude Code's own data, so this stub writes it the way the
// real CLI does (the shapes relayRealClaude.test.ts checks against real transcripts) and runs the hook
// Termpolis registered, unchanged, with the same stdin JSON Claude Code gives it. Like Claude Code, it runs the
// hook only for the events the profile's settings.json registers it for; an event it is not registered for is
// logged as hook-skipped (T4 run 6: a legacy ledger registers SessionStart alone, and the relay must work there).
//   - SessionStart (source startup, or resume with --resume): the hook's additionalContext is written
//     as the hook_additional_context attachment the receipt looks for.
//   - each prompt: a user line, the UserPromptSubmit hook, then an assistant line that ends the turn.
//   - `/compact-e2e`: an automatic compaction mid-turn: the boundary and the summary, SessionStart with
//     source compact, the PostCompact hook, then the turn carries on and ends.
//   - `/compact-manual-e2e`: a /compact typed by the user, in the lines Claude Code 2.1.336 writes for one
//     (claudeBusyCompact.test.ts): the boundary, the summary, SessionStart with source compact, and the
//     command's own caveat, name and output lines. No prompt hook runs and no assistant line follows.
//   - `/context-e2e <n>`: a turn whose request carried n tokens of context, split over all three usage
//     fields the way a long session's is (1 input, up to 20k written to the cache, the rest read from it).
// The hook finds the app through its data dir, which it reads from APPDATA (Windows), XDG_CONFIG_HOME
// (Linux) or HOME (macOS); the spec puts the app's --user-data-dir where those point.
function runRelaySession() {
  const { spawnSync } = require('child_process');
  const crypto = require('crypto');
  const dir = process.env.MOCK_CLAUDE_RELAY;
  const log = (o) => fs.appendFileSync(path.join(dir, 'log.jsonl'), JSON.stringify({ at: Date.now(), ...o }) + '\n');
  // MOCK_CLAUDE_DRAW=cha draws the way Claude Code 2.1.336 does on Linux and macOS: no space between two
  // words, a move to the next word's column (CSI n G) instead. The column is counted from the last \r. The
  // default (literal spaces) is how ConPTY hands Windows output over, and the only way the soaks drew
  // before, which is why 72 of 72 passed while the relay could not read a word Claude wrote on Linux.
  const drawCha = process.env.MOCK_CLAUDE_DRAW === 'cha';
  let col = 1;
  const byColumn = (s) => {
    let o = '';
    for (const part of s.match(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b[^[]|\r|\n| +|[^\x1b\r\n ]/gu) || []) {
      if (part[0] === '\x1b' || part === '\n') o += part;
      else if (part === '\r') { col = 1; o += part; }
      else if (part[0] === ' ') { col += part.length; o += `\x1b[${col}G`; }
      else { col += 1; o += part; }
    }
    return o;
  };
  const out = (s) => process.stdout.write(drawCha ? byColumn(s) : s);

  const valueOpts = new Set(['--model', '--resume', '-r', '--effort', '--permission-mode', '--session-id', '--settings']);
  let resume = null;
  let firstPrompt = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (valueOpts.has(a)) {
      if (a === '--resume' || a === '-r') resume = argv[i + 1] || null;
      i += 1;
      continue;
    }
    if (a.startsWith('-')) continue;
    if (firstPrompt === null) firstPrompt = a;
  }
  const sid = resume || crypto.randomUUID();
  // GOBACKRACE: a start-lag file (ms) holds this session's start back, before its start log and SessionStart hook,
  // the way a real Claude can take seconds to come up. The rename claims it for one session.
  try {
    const mine = path.join(dir, `start-lag-${sid}-${process.pid}`);
    fs.renameSync(path.join(dir, 'start-lag'), mine);
    const lag = Number(fs.readFileSync(mine, 'utf8').trim());
    if (Number.isInteger(lag) && lag > 0) {
      log({ ev: 'start-lag', sid, ms: lag });
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, lag);
    }
  } catch { /* no start lag for this session */ }
  const transcript = path.join(dir, `${sid}.jsonl`);
  const cwd = process.cwd();
  const line = (o) => fs.appendFileSync(transcript, JSON.stringify({ sessionId: sid, cwd, timestamp: new Date().toISOString(), uuid: crypto.randomUUID(), ...o }) + '\n');

  // The hook script, from the SessionStart command Termpolis wrote into the profile, and every event the profile
  // registers it for.
  let script = null;
  const registered = new Set();
  try {
    const settings = JSON.parse(fs.readFileSync(path.join(process.env.TERMPOLIS_TEST_AGENT_HOME || '', '.claude', 'settings.json'), 'utf8'));
    for (const [event, groups] of Object.entries((settings && settings.hooks) || {})) {
      for (const group of Array.isArray(groups) ? groups : []) {
        for (const h of (group && Array.isArray(group.hooks) ? group.hooks : [])) {
          const m = typeof h.command === 'string' && h.command.match(/([^"'\s]*memory-primer-hook\.cjs)/);
          if (!m) continue;
          registered.add(event);
          if (event === 'SessionStart' && !script) script = m[1];
        }
      }
    }
  } catch { /* logged below */ }

  // The app's data dir as the hook works it out, pointed at the spec's --user-data-dir.
  const userData = process.env.TERMPOLIS_TEST_USER_DATA_DIR || '';
  const hookEnv = { ...process.env };
  let dataDirOk = path.basename(userData) === 'termpolis';
  if (process.platform === 'win32') hookEnv.APPDATA = path.dirname(userData);
  else if (process.platform === 'darwin') {
    const tail = path.join('Library', 'Application Support', 'termpolis');
    dataDirOk = userData.endsWith(path.sep + tail);
    hookEnv.HOME = userData.slice(0, userData.length - tail.length - 1);
  } else hookEnv.XDG_CONFIG_HOME = path.dirname(userData);
  let port = '';
  try { port = fs.readFileSync(path.join(userData, 'mcp-port'), 'utf8').trim(); } catch { /* logged below */ }

  const runHook = (input) => {
    if (!script) return '';
    if (!registered.has(input.hook_event_name)) {
      log({ ev: 'hook-skipped', event: input.hook_event_name });
      return '';
    }
    const r = spawnSync(process.execPath, [script], { input: JSON.stringify({ session_id: sid, transcript_path: transcript, cwd, ...input }), env: hookEnv, encoding: 'utf8', timeout: 20000 });
    log({ ev: 'hook', event: input.hook_event_name, status: r.status, out: (r.stdout || '').length });
    let context = '';
    try { context = JSON.parse(r.stdout || '{}').hookSpecificOutput.additionalContext || ''; } catch { return ''; }
    return capped(context, input.hook_event_name);
  };
  // HOOKCAP: Claude Code 2.1.336 caps each hook's additionalContext at Oke = 1e4, a JS string length (UTF-16 code
  // units, so exactly 10000 passes). Past it (iGt) the whole text is saved to
  // <project>/<session>/tool-results/hook-<id>-<event>-<hash>-additionalContext.txt and the model, and the transcript's
  // hook_additional_context, get only a preview: the first 2000 characters, cut back to the last newline when that is
  // past 1000 (O4e), inside the <persisted-output> wrapper below. The relay's end marker and nonce sit at the END of
  // what Termpolis injects, so an injection over the cap loses its receipt (T4 run 7 retry). The mock must model
  // every limit of the real CLI that the relay depends on.
  const HOOK_CONTEXT_CAP = 10000;
  const capped = (text, event) => {
    if (text.length <= HOOK_CONTEXT_CAP) return text;
    const hash = crypto.createHash('sha256').update(text).digest('hex').slice(0, 32);
    const file = path.join(dir, sid, 'tool-results', `hook-${crypto.randomUUID()}-${event}-${hash}-additionalContext.txt`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    const nl = text.slice(0, 2000).lastIndexOf('\n');
    const preview = text.slice(0, nl > 1000 ? nl : 2000);
    log({ ev: 'hook-persisted', sid, event, length: text.length });
    return `<persisted-output>\nOutput too large (${Math.round(text.length / 1024)}KB). Full output saved to: ${file}\n\nPreview (first 2KB):\n${preview}${preview.length < text.length ? '\n...\n' : '\n'}</persisted-output>`;
  };
  const endTurn = (text, usage = { input_tokens: 10, cache_read_input_tokens: 2000, cache_creation_input_tokens: 0 }) => {
    line({ type: 'assistant', message: { id: `msg_${crypto.randomBytes(8).toString('hex')}`, role: 'assistant', model: 'claude-mock-e2e', stop_reason: 'end_turn', content: [{ type: 'text', text }], usage: { ...usage, output_tokens: 20 } } });
  };
  const prompt = (text) => {
    line({ type: 'user', message: { role: 'user', content: text } });
    runHook({ hook_event_name: 'UserPromptSubmit', prompt: text });
  };

  log({ ev: 'start', sid, resume, firstPrompt, nonce: process.env.TERMPOLIS_RELAY_NONCE || null, terminal: process.env.TERMPOLIS_TERMINAL_ID || null, script, dataDirOk, port, hooks: [...registered].sort() });
  if (!script || !dataDirOk || port !== '9315') out(`mock-claude relay: cannot reach the app (hook ${script}, data dir ${dataDirOk}, port ${port || 'none'})\r\n`);

  // RELAYDIALOG: a `dialog-next` file in MOCK_CLAUDE_RELAY ("before" or "after") gives the next session one of
  // Claude Code's select dialogs, drawn the way 2.1.336 draws its fullscreen renderer offer. "before": drawn before
  // SessionStart, the trust dialog's order (no hook runs and nothing is claimed until it is answered). "after": drawn
  // after it, T4 run 3's order with the autocompact notice (the note delivered, the first prompt held until the
  // answer). Enter answers it; nothing else does, and the second Ctrl+C exits, as the real CLI does at a dialog. The
  // rename claims the file for one session.
  let dialog = null;
  try {
    const mine = path.join(dir, `dialog-${sid}`);
    fs.renameSync(path.join(dir, 'dialog-next'), mine);
    dialog = fs.readFileSync(mine, 'utf8').trim();
    log({ ev: 'dialog', sid, when: dialog });
  } catch { /* no dialog for this session */ }

  // RELAYE2E A6: a <dir>/start-context-lost file makes the next session's start (source startup) lose its hook's context:
  // the hook runs and main hands the note over (claimed), but the transcript records no context, as when the hook gave
  // up before main answered (the 12-09 relays). The receipt never sees the note. The rename claims it for one session.
  const sessionStart = (source = resume ? 'resume' : 'startup') => {
    const context = runHook({ hook_event_name: 'SessionStart', source });
    let lost = false;
    if (source === 'startup') {
      try {
        fs.renameSync(path.join(dir, 'start-context-lost'), path.join(dir, `start-context-lost-${sid}`));
        lost = true;
        log({ ev: 'start-context-lost', sid, length: context.length });
      } catch { /* the context is kept */ }
    }
    line({ type: 'attachment', attachment: { type: 'hook_additional_context', hookEvent: 'SessionStart', hookName: `SessionStart:${source}`, content: context && !lost ? [context] : [] } });
  };

  const RULE = '─'.repeat(60);
  const drawBox = () => out(`${RULE}\r\n❯ `);
  const begin = () => {
    if (firstPrompt) {
      prompt(firstPrompt);
      endTurn('Carrying on from the handoff.');
      out(`● Carrying on: ${firstPrompt}\r\n\r\n`);
    }
    drawBox();
  };
  const DIALOG_FRAME = '\r\n Try the new fullscreen renderer?\r\n\r\n ❯ 1. Yes, try it\r\n   2. Not now\r\n\r\n Enter to confirm · Esc to cancel\r\n';
  let asking = dialog === 'before' || dialog === 'after';
  let dialogPresses = 0;
  if (dialog !== 'before') sessionStart();
  out(`Claude Code v1.0.0 (mock relay) session ${sid}\r\n\r\n`);
  if (asking) out(DIALOG_FRAME);
  else begin();
  const answer = () => {
    asking = false;
    log({ ev: 'answer', sid });
    out('\r\n● Yes, try it\r\n\r\n');
    if (dialog === 'before') sessionStart();
    begin();
  };

  const stdin = process.stdin;
  if (stdin.setRawMode) stdin.setRawMode(true);
  stdin.resume();
  stdin.on('end', () => process.exit(0));
  let typed = '';
  let busy = false;
  // GOBACKRACE: how 2.1.336 quits on Ctrl+C (measured, ITEM 6): the first press draws the hint below, and a second
  // within the window exits; a press after the window draws the hint again. An exit-lag file (ms, read at the exiting
  // press) keeps the process that long after it, as a real Claude tearing down for 4 to 11 s; every key that arrives
  // then is one a real terminal would hand to the shell, so each is logged as a stray.
  const EXIT_WINDOW_MS = 800;
  let hintAt = 0;
  let exiting = false;
  const quit = () => {
    log({ ev: 'exit', sid });
    let lag = 0;
    try { lag = Number(fs.readFileSync(path.join(dir, 'exit-lag'), 'utf8').trim()); } catch { /* none */ }
    if (!Number.isInteger(lag) || lag <= 0) process.exit(0);
    exiting = true;
    setTimeout(() => process.exit(0), lag);
  };
  // RELAYE2E: Claude Code's dialog when a Ctrl+C would stop background work (BACKGROUND_DIALOG in claudeScreenMarkers.ts).
  const BG_DIALOG_FRAME = '\r\n Background work is running. Exit anyway?\r\n\r\n ❯ 1. Stay\r\n   2. Stop the work and exit\r\n\r\n Esc to stay\r\n';
  let bgAsking = false;
  // RELAYE2E (B1, the 12-09 incident in lead session 9a316a53): the lines Claude Code 2.1.340 wrote for a background agent
  // that was launched, said it had finished, was resumed by SendMessage, and then sent a completed notification that says
  // it is still waiting on its own background work, so the agent is still running. Then an automatic compaction, and the
  // turn ends with a turn_duration that carries no pendingBackgroundAgentCount, as the real one did.
  const AGENT_ID = 'a0ae12dcb7938c8d1';
  const AGENT_DESC = 'Package resume';
  const V = { version: '2.1.340', entrypoint: 'cli', userType: 'external', isSidechain: false };
  const toolId = () => `toolu_${crypto.randomBytes(12).toString('hex')}`;
  const msgId = () => `msg_${crypto.randomBytes(8).toString('hex')}`;
  const usage = { input_tokens: 4, cache_read_input_tokens: 90000, cache_creation_input_tokens: 600, output_tokens: 120 };
  const said = (text, stop = 'end_turn') => line({ ...V, type: 'assistant', message: { id: msgId(), role: 'assistant', model: 'claude-opus-5-5', stop_reason: stop, content: [{ type: 'text', text }], usage } });
  const called = (id, name, input) => line({ ...V, type: 'assistant', message: { id: msgId(), role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name, input }], usage } });
  const duration = (extra = {}) => line({ ...V, type: 'system', subtype: 'turn_duration', durationMs: 4200, isMeta: false, ...extra });
  const notification = (useId, summary, extra = '') => `<task-notification>\n<task-id>${AGENT_ID}</task-id>\n<tool-use-id>${useId}</tool-use-id>\n<output-file>${path.join(dir, 'tasks', `${AGENT_ID}.output`)}</output-file>\n<status>completed</status>\n<summary>${summary}</summary>${extra}\n<result>Round done; the branch is pushed.</result>\n</task-notification>`;
  const notified = (content) => {
    line({ type: 'queue-operation', operation: 'enqueue', content });
    line({ type: 'queue-operation', operation: 'dequeue' });
    line({ ...V, type: 'user', message: { role: 'user', content } });
  };
  const agentLaunched = (text) => {
    line({ ...V, type: 'user', message: { role: 'user', content: text } });
    runHook({ hook_event_name: 'UserPromptSubmit', prompt: text });
    const launch = toolId();
    called(launch, 'Agent', { description: AGENT_DESC, subagent_type: 'general-purpose', prompt: 'Resume the package and push the branch.', run_in_background: true });
    line({ ...V, type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: launch, content: [{ type: 'text', text: `Async agent launched successfully.\nagentId: ${AGENT_ID} (internal ID - do not mention to user. Use SendMessage with to: '${AGENT_ID}', summary: '<5-10 word recap>' to continue this agent.)\nThe agent is working in the background. You will be notified automatically when it completes.` }] }] }, toolUseResult: { isAsync: true, status: 'async_launched', agentId: AGENT_ID, description: AGENT_DESC, resolvedModel: 'claude-opus-5-5', prompt: 'Resume the package and push the branch.' } });
    said('The package agent is running in the background.');
    duration({ pendingBackgroundAgentCount: 1 });
    return launch;
  };
  const sentMessage = () => {
    const send = toolId();
    called(send, 'SendMessage', { to: AGENT_ID, summary: 'Ruling: carry on', message: 'Ruling: carry on with the next round.' });
    const resumed = { success: true, message: `Resuming agent ${AGENT_ID.slice(0, 7)}`, resumedAgentId: AGENT_ID, revivedAgentId: AGENT_ID, pin: { id: AGENT_ID, name: AGENT_ID, ref: crypto.randomBytes(3).toString('hex') } };
    line({ ...V, type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: send, content: [{ type: 'text', text: JSON.stringify(resumed) }] }] }, toolUseResult: resumed });
    said('Sent the ruling; the agent is back at work.');
    duration();
  };
  const autoCompacted = () => {
    line({ ...V, type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted', isMeta: false, compactMetadata: { trigger: 'auto', preTokens: 160000 } });
    line({ ...V, type: 'user', isCompactSummary: true, isVisibleInTranscriptOnly: true, message: { role: 'user', content: 'This session is being continued from a previous conversation that ran out of context.' } });
    sessionStart('compact');
    runHook({ hook_event_name: 'PostCompact', trigger: 'auto' });
  };
  // B1 (i): launched, "finished", resumed by SendMessage, then an interim completed notification; then a compaction.
  const agentResumeTurns = (text) => {
    const launch = agentLaunched(text);
    notified(notification(launch, `Agent "${AGENT_DESC}" finished`));
    said('The package agent finished its round.');
    duration();
    sentMessage();
    notified(notification(launch, `Agent "${AGENT_DESC}" is waiting on its own background work`, '\n<note>This agent stopped with background work of its own still running. It may resume on its own when that work completes or reports, and the same task-id notifies again if it does; the result below may be interim.</note>'));
    autoCompacted();
    said('The package agent is waiting on its own background work; I will wait for its next notification.');
    duration();
  };
  // (iv) A SendMessage revival: launched, a final notification AND a task_status completed attachment, then resumed by
  // SendMessage (running again); a compaction, and the turn ends with no pendingBackgroundAgentCount.
  const agentReviveTurns = (text) => {
    const launch = agentLaunched(text);
    notified(notification(launch, `Agent "${AGENT_DESC}" finished`));
    line({ ...V, type: 'attachment', attachment: { type: 'task_status', taskId: AGENT_ID, taskType: 'local_agent', status: 'completed', description: AGENT_DESC } });
    said('The package agent finished its round.');
    duration();
    sentMessage();
    autoCompacted();
    said('The package agent is running its next round; I will wait for its notification.');
    duration();
  };
  // (v) A session that greps its own transcript while the agent runs: a Bash tool_result whose text (a string, as
  // Claude Code writes Bash output) holds a completed <task-notification> block naming the live agent. Then a
  // compaction, and the turn ends with no pendingBackgroundAgentCount.
  const agentGrepTurns = (text) => {
    const launch = agentLaunched(text);
    autoCompacted();
    const grep = toolId();
    const own = path.join(dir, `${sid}.jsonl`);
    called(grep, 'Bash', { command: `grep -n "task-notification" "${own}" | tail -3`, description: 'Find the agent notifications in this session' });
    const found = `412:${JSON.stringify({ type: 'user', message: { role: 'user', content: notification(launch, `Agent "${AGENT_DESC}" finished`) } })}`;
    line({ ...V, type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: grep, content: found, is_error: false }] }, toolUseResult: { stdout: found, stderr: '', interrupted: false, isImage: false } });
    said('That block was an example in an old note; the package agent is still running.');
    duration();
  };
  const submit = async (text) => {
    busy = true;
    out('\r\n✢ Working… (esc to interrupt)');
    try {
      if (text === '/compact-e2e') {
        line({ type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted', isMeta: false, compactMetadata: { trigger: 'auto', preTokens: 160000 } });
        line({ type: 'user', isCompactSummary: true, isVisibleInTranscriptOnly: true, message: { role: 'user', content: 'This session is being continued from a previous conversation.' } });
        sessionStart('compact');
        runHook({ hook_event_name: 'PostCompact', trigger: 'auto' });
        endTurn('Compacted, carrying on.');
        log({ ev: 'compacted', sid, trigger: 'auto' });
        out('\r\x1b[2K● Context summarised (e2e)\r\n\r\n');
      } else if (text === '/compact-manual-e2e') {
        line({ type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted', isMeta: false, compactMetadata: { trigger: 'manual', preTokens: 152000, postTokens: 9400 } });
        line({ type: 'user', isCompactSummary: true, isVisibleInTranscriptOnly: true, message: { role: 'user', content: 'This session is being continued from a previous conversation that ran out of context.' } });
        sessionStart('compact');
        line({ type: 'user', isMeta: true, message: { role: 'user', content: '<local-command-caveat>Caveat: The messages below were generated by the user while running local commands. DO NOT respond to these messages or otherwise consider them in your response unless the user explicitly asks you to.</local-command-caveat>' } });
        line({ type: 'user', message: { role: 'user', content: '<command-name>/compact</command-name>\n            <command-message>compact</command-message>\n            <command-args></command-args>' } });
        line({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: '<local-command-stdout>Compacted </local-command-stdout>' }] } });
        log({ ev: 'compacted', sid, trigger: 'manual' });
        out('\r\x1b[2K● Compacted (ctrl+o to see full summary)\r\n\r\n');
      } else if (text === '/agent-resume-e2e' || text === '/agent-revive-e2e' || text === '/agent-grep-e2e') {
        ({ '/agent-resume-e2e': agentResumeTurns, '/agent-revive-e2e': agentReviveTurns, '/agent-grep-e2e': agentGrepTurns })[text](text);
        log({ ev: 'compacted', sid, trigger: 'auto' });
        out('\r\x1b[2K● The package agent is waiting on its own background work. Context summarised (e2e)\r\n\r\n');
      } else if (/^\/context-e2e \d+$/.test(text)) {
        const n = Number(text.slice('/context-e2e '.length));
        const write = Math.min(20000, n - 1);
        prompt(text);
        endTurn(`Read it all: ${n} tokens of context.`, { input_tokens: 1, cache_read_input_tokens: n - 1 - write, cache_creation_input_tokens: write });
        log({ ev: 'context', sid, context: n });
        out(`
\x1b[2K● ${n} tokens of context

`);
      } else if (text.includes('memory_write')) {
        prompt(text);
        const mcp = mcpClient({ hostname: '127.0.0.1', port: 9315, token: fs.readFileSync(path.join(userData, 'mcp-token'), 'utf8').trim() });
        // A real Claude writes a new note for each ask. Without the per-ask tail a session
        // asked twice (resumed by Go back, then relayed again) writes byte-identical text,
        // memory dedups it to the first note's id, and the relay rightly refuses that older
        // note (soaks 47246569463 / 47246583437 / 47246597156). The ask number counts the
        // notes already logged, so it carries across resumed processes.
        let asked = 0;
        try { asked = fs.readFileSync(path.join(dir, 'log.jsonl'), 'utf8').split('\n').filter((l) => l.includes('"ev":"note"')).length; } catch { /* first ask */ }
        let content = `Handoff from session ${sid}. Goal: the e2e relay. Done: the first part. Next step: check the receipt. Files: e2e/auto-relay.spec.ts. Written for ask ${asked + 1} at ${new Date().toISOString()}.`;
        // HOOKCAP: a note-sizes file pads this note, and the ones after it, to the lengths it lists (one each).
        try {
          const sizes = fs.readFileSync(path.join(dir, 'note-sizes'), 'utf8').trim().split(/\s+/).filter(Boolean);
          const size = Number(sizes.shift());
          if (sizes.length) fs.writeFileSync(path.join(dir, 'note-sizes'), sizes.join(' '));
          else fs.rmSync(path.join(dir, 'note-sizes'), { force: true });
          if (Number.isInteger(size) && size > content.length) {
            const fill = ' Detail: the parser keeps each test in the suite green, one module at a time, with the files named above.';
            while (content.length < size) content += fill;
            content = content.slice(0, size - 1) + '.';
          }
        } catch { /* no padding asked for */ }
        const e = await mcp('memory_write', { agentId: 'claude', kind: 'note', content });
        const id = e && e.id;
        log({ ev: 'note', sid, id: id || null, length: content.length });
        endTurn(String(id));
        // Drawn by column, the id comes after words, the way a real reply puts it ("Saved as mem-…").
        out(drawCha ? `\r\x1b[2K● Handoff saved as ${id}\r\n\r\n` : `\r\x1b[2K● ${id}\r\n\r\n`);
      } else {
        prompt(text);
        endTurn(`On it: ${text}`);
        out(`\r\x1b[2K● On it: ${text}\r\n\r\n`);
      }
    } catch (err) {
      log({ ev: 'error', sid, message: String(err && err.message) });
      out(`\r\x1b[2K● error: ${err && err.message}\r\n\r\n`);
    }
    drawBox();
    busy = false;
  };
  let pasting = false;
  stdin.on('data', (buf) => {
    let s = buf.toString('utf8');
    if (exiting) { log({ ev: 'stray', sid, data: s }); return; }
    if (asking) {
      dialogPresses += (s.match(/\x03/g) || []).length;
      if (dialogPresses >= 2) { quit(); return; }
      if (/[\r\n]/.test(s)) answer();
      return;
    }
    if (bgAsking) {
      if (s.includes('\x03')) { log({ ev: 'ctrlc', sid, bgDialog: true }); quit(); return; }
      if (s === '\x1b' || s.startsWith('\x1b') && !s.startsWith('\x1b[')) {
        bgAsking = false;
        log({ ev: 'bg-stay', sid });
        out('\r\n● Stayed: the background work keeps running\r\n\r\n');
        drawBox();
      }
      return;
    }
    if (s.includes('\x03')) { // Ctrl+C
      log({ ev: 'ctrlc', sid });
      // RELAYE2E A4: Claude Code 2.1.340 at an idle prompt with a background agent running (measured 12-09, probe 2): one
      // Ctrl+C stops the agents at once. No dialog, no hint, no exit; the transcript gets the queued notice (left queued)
      // and system agents_killed, and the screen says so. A <dir>/kill-on-ctrlc file models it for the next press.
      try {
        fs.renameSync(path.join(dir, 'kill-on-ctrlc'), path.join(dir, `kill-on-ctrlc-${sid}`));
        hintAt = 0;
        // The notice exactly as the probe recorded it (two agents): the plural form is the only one measured.
        line({ type: 'queue-operation', operation: 'enqueue', content: `2 background agents were stopped by the user: "${AGENT_DESC}", "${AGENT_DESC}".` });
        line({ ...V, type: 'system', subtype: 'agents_killed', isMeta: false });
        log({ ev: 'agents-killed', sid });
        out('\r\n∷ Background agents stopped\r\n');
        drawBox();
        return;
      } catch { /* no agent to stop */ }
      if (fs.existsSync(path.join(dir, 'bg-dialog'))) {
        bgAsking = true;
        hintAt = 0;
        log({ ev: 'bg-dialog', sid });
        out(BG_DIALOG_FRAME);
        return;
      }
      const now = Date.now();
      if (hintAt && now - hintAt <= EXIT_WINDOW_MS) { quit(); return; }
      hintAt = now;
      out('\r\n  Press Ctrl-C again to exit\r\n');
      return;
    }
    if (busy) return;
    // A bracketed paste goes into the box as text, Enter and all, and waits for a real Enter.
    while (s) {
      if (pasting) {
        const end = s.indexOf('\x1b[201~');
        typed += (end === -1 ? s : s.slice(0, end)).replace(/[\r\n]+/g, ' ');
        if (end === -1) return;
        pasting = false;
        s = s.slice(end + 6);
        continue;
      }
      const start = s.indexOf('\x1b[200~');
      const keys = start === -1 ? s : s.slice(0, start);
      for (const ch of keys.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b./g, '')) {
        if (ch === '\r' || ch === '\n') {
          const text = typed.trim();
          typed = '';
          if (text) { void submit(text); return; }
          continue;
        }
        if (ch === '\x7f') { typed = typed.slice(0, -1); continue; }
        if (ch >= ' ') { typed += ch; out(ch); }
      }
      if (start === -1) return;
      pasting = true;
      s = s.slice(start + 6);
    }
  });
}

// ───────────────────────────────────────────────────────────────────────────
// Smart conductor — drives MCP tools to simulate the real conductor flow
// ───────────────────────────────────────────────────────────────────────────
async function runConductor(prompt) {
  console.log('[Mock Conductor] Starting (prompt length:', prompt.length + ')');

  const { token, port } = readMcpCredentials();
  const projectCwd = extractField(prompt, /PROJECT DIRECTORY:\s*\n([^\n]+)/) || process.cwd();
  const taskSummary = extractField(prompt, /TASK FROM USER:\s*\n([\s\S]+?)\n\nPROJECT DIRECTORY:/) || '(unspecified)';
  const shell = process.platform === 'win32' ? 'powershell' : 'bash';

  console.log('[Mock Conductor] MCP port:', port, 'projectCwd:', projectCwd);

  const mcp = mcpClient({ hostname: '127.0.0.1', port, token });

  // STEP 1 — Post the plan
  await mcp('swarm_send_message', {
    from: 'conductor',
    to: 'all',
    type: 'info',
    content: `Plan: split into 2 tasks (Implement feature, Add tests). User goal: ${String(taskSummary).slice(0, 160)}`,
  });

  // STEP 2 — Create task records BEFORE any terminals
  const task1 = await mcp('swarm_create_task', {
    title: 'Implement feature',
    description: 'Implement the feature described in the user task',
    createdBy: 'conductor',
  });
  const task2 = await mcp('swarm_create_task', {
    title: 'Add tests',
    description: 'Write tests that exercise the new feature',
    createdBy: 'conductor',
  });
  const task1Id = task1.id;
  const task2Id = task2.id;
  console.log('[Mock Conductor] Created tasks:', task1Id, task2Id);

  // STEP 3 — Create agent terminals
  const term1Id = normalizeTerminalId(
    await mcp('create_terminal', { name: 'Claude (Implement feature)', shell, cwd: projectCwd })
  );
  const term2Id = normalizeTerminalId(
    await mcp('create_terminal', { name: 'Claude (Add tests)', shell, cwd: projectCwd })
  );
  console.log('[Mock Conductor] Created terminals:', term1Id, term2Id);

  // STEP 4 — Start agents in interactive mode. MOCK_CLAUDE_SUBMIT=1 starts the first with a model,
  // which makes the stub a Claude Code at its input box (runAtInputBox); otherwise both are the
  // trust-dialog stub.
  const submit = process.env.MOCK_CLAUDE_SUBMIT === '1';
  await mcp('run_command', { terminalId: term1Id, command: `claude --dangerously-skip-permissions${submit ? ' --model haiku' : ''}` });
  await mcp('run_command', { terminalId: term2Id, command: 'claude --dangerously-skip-permissions' });
  await sleep(200);

  // STEP 5 — Send task prompts via write_to_terminal. To the worker at its input box with
  // submit=true, as the real conductor's prompt asks: it waits until the worker is ready, types the
  // task, presses Enter and checks it was taken. The answer is posted for the spec to read; past a
  // minute the swarm goes on without it. The trust-dialog stub never shows an input box, so submit
  // would wait out its 3 minutes there: its task is written raw.
  const task1Text = `You are in ${projectCwd}. Implement the feature. Task ID: ${task1Id}`;
  if (submit) {
    const submitted = await Promise.race([
      mcp('write_to_terminal', { terminalId: term1Id, text: task1Text, submit: true }),
      sleep(60000).then(() => ({ submitted: false, error: 'no answer within 60 s' })),
    ]).catch((err) => ({ submitted: false, error: String((err && err.message) || err) }));
    await mcp('swarm_send_message', {
      from: 'conductor',
      to: 'all',
      type: 'info',
      content: `Sent the task to Claude (Implement feature): ${JSON.stringify(submitted)}`,
    });
  } else {
    await mcp('write_to_terminal', { terminalId: term1Id, text: `${task1Text}\r` });
  }
  await mcp('write_to_terminal', {
    terminalId: term2Id,
    text: `You are in ${projectCwd}. Add tests. Task ID: ${task2Id}\r`,
  });

  // STEP 6 — Mark tasks in-progress, then complete
  await mcp('swarm_update_task', { taskId: task1Id, status: 'in_progress' });
  await mcp('swarm_update_task', { taskId: task2Id, status: 'in_progress' });
  await sleep(200);

  await mcp('swarm_send_message', {
    from: 'conductor',
    to: 'all',
    type: 'info',
    content: 'Agents finished. Marking tasks complete.',
  });

  await mcp('swarm_update_task', {
    taskId: task1Id,
    status: 'completed',
    result: 'Feature implemented',
  });
  await mcp('swarm_update_task', {
    taskId: task2Id,
    status: 'completed',
    result: 'Tests added',
  });

  // STEP 7 — Signal SWARM COMPLETE
  await mcp('swarm_send_message', {
    from: 'conductor',
    to: 'all',
    type: 'result',
    content: 'SWARM COMPLETE: feature implemented and tests added.',
  });

  console.log('[Mock Conductor] Done.');
  process.exit(0);
}

function mcpClient({ hostname, port, token }) {
  return function call(toolName, args) {
    return new Promise((resolve, reject) => {
      const body = JSON.stringify({
        jsonrpc: '2.0',
        id: Date.now() + Math.floor(Math.random() * 1000),
        method: 'tools/call',
        params: { name: toolName, arguments: args },
      });
      const req = http.request(
        {
          hostname,
          port,
          path: '/mcp',
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(body),
            Authorization: `Bearer ${token}`,
          },
        },
        (res) => {
          let data = '';
          res.on('data', (c) => (data += c));
          res.on('end', () => {
            try {
              const parsed = JSON.parse(data);
              if (parsed.error) {
                return reject(new Error(`MCP ${toolName}: ${parsed.error.message || JSON.stringify(parsed.error)}`));
              }
              const text = parsed && parsed.result && parsed.result.content && parsed.result.content[0] && parsed.result.content[0].text;
              if (text !== undefined && text !== null) {
                try { resolve(JSON.parse(text)); }
                catch { resolve(text); }
              } else {
                resolve(parsed);
              }
            } catch (e) {
              reject(new Error(`MCP ${toolName}: bad response: ${data.slice(0, 200)}`));
            }
          });
        }
      );
      req.on('error', reject);
      req.write(body);
      req.end();
    });
  };
}

function readMcpCredentials() {
  const userData = userDataDir();
  const token = fs.readFileSync(path.join(userData, 'mcp-token'), 'utf-8').trim();
  let port = 9315;
  try {
    const raw = fs.readFileSync(path.join(userData, 'mcp-port'), 'utf-8').trim();
    const parsed = parseInt(raw, 10);
    if (!Number.isNaN(parsed) && parsed > 0) port = parsed;
  } catch { /* use default */ }
  return { token, port };
}

function userDataDir() {
  // Every spec now launches Electron with its own `--user-data-dir`, so the app writes
  // `mcp-token` into a temp profile rather than the OS default below. The spec passes
  // that dir through as TERMPOLIS_TEST_USER_DATA_DIR (see e2eShimEnv); without it this
  // mock read the default path and died with ENOENT before it could drive the swarm.
  if (process.env.TERMPOLIS_TEST_USER_DATA_DIR) {
    return process.env.TERMPOLIS_TEST_USER_DATA_DIR;
  }
  if (process.platform === 'win32') {
    return path.join(os.homedir(), 'AppData', 'Roaming', 'termpolis');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'termpolis');
  }
  return path.join(os.homedir(), '.config', 'termpolis');
}

function extractField(text, regex) {
  const m = text.match(regex);
  return m ? m[1].trim() : null;
}

function normalizeTerminalId(result) {
  if (typeof result === 'string') return result;
  if (result && typeof result === 'object') {
    if (typeof result.terminalId === 'string') return result.terminalId;
    if (typeof result.id === 'string') return result.id;
  }
  throw new Error(`Expected terminal id, got: ${JSON.stringify(result).slice(0, 200)}`);
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
