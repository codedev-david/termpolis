# Spike: a Lumopolis world exported as one self-contained HTML file (option A)

Date: 2026-11-20. Throwaway feasibility test. Nothing here ships, and no file in the termpolis repo was changed. Everything lives in this folder.

## What was built

| Piece | File | What it does |
|---|---|---|
| Item texts | `src/items.mjs` | Makes one search text per building, external, edge and glossary entry: name, how, why, claims, tech, district/process, floors and member file stems for buildings; endpoints, label, how/why/claims, cargo, tech and rate for edges; `term: definition` for the glossary. The test world gives 697 items: 60 buildings, 15 externals, 612 edges and 10 glossary entries. |
| Shared core | `src/core.mjs` | The pooling and normalisation from `localEmbedder.ts` (mean over the attention mask, then L2), the query prefix on queries only, int8 packing (one float32 scale per row), cosine top-k, and BM25 (k1=1.2, b=0.75) with camel-case splitting, stopwords and light stemming. Node and the page use this same file. |
| Precompute | `src/precompute.mjs` | Node script. Runs ORT-node (the repo's `onnxruntime-web` 1.26.0-dev `ort.node.min.mjs`) with bge-small-en-v1.5 q8 on one thread, batches of 16, and writes `build/vectors-*.json` (int8, scales and float32). |
| Viewer bundle | `build/viewer.iife.js` | The repo's `vite.world.config.ts` lib build (output sent to this folder), rewrapped by esbuild as an IIFE global `LW`. It is 622 KB, Three.js included. |
| Ask runtime | `src/askPage.mjs` → `build/ask-page-{true,false}.mjs` | One esbuild ES module. It holds the repo's `bertTokenizer.ts`, `ort.wasm.bundle.min.mjs` (72 KB), the core and the UI. `SMART=false` drops ORT and the tokenizer, leaving 4 KB. |
| Builder | `src/build.mjs` | Writes one HTML file with no external references. It holds the WorldDoc (run through `validateWorld` first), the viewer, a boot script, the item texts, the int8 vectors, the WordPiece vocab (newline-separated, ordered by id), tokenizer_config, the ORT wasm and the model. Wasm and model go in as `b64` (plain base64) or `gz64` (gzip, then base64, decoded with `DecompressionStream`). `small` leaves out everything smart. `LAYOUT=paintfirst` gives the original order, kept for comparison (see Problems). |
| Measurement | `src/measure.py` | Playwright 1.60 on the global `python`. It drives Chromium (the bundled build) and Edge (`channel="msedge"`) over `file://` with `offline=True` and a `**/*` route that aborts and logs every request except the document itself. It does 3 runs per browser and variant and asks 15 questions in smart and keyword mode. It reads heap through CDP `Performance.getMetrics`, collects console and page errors, takes screenshots, and does a WebGL-disabled launch (`--disable-webgl --disable-webgl2 --disable-3d-apis`). |
| Tables | `src/report-tables.mjs` | Turns `results/measure.json` and `results/node-quality.json` (from `src/evalNode.mjs`) into the tables below. |

How the page loads:
1. Smart Ask starts only after the viewer reports its first paint, which is `drawn().buildings > 0` followed by one more animation frame.
2. Until Ask is ready, the Ask box shows "Ask is getting ready…" and its input is disabled.
3. To get ready, the page decodes the blobs, creates `InferenceSession` from the model `Uint8Array` with `env.wasm.wasmBinary` set, `numThreads=1` and `proxy=false`, unpacks the vectors and runs one warm-up embed.
4. A result shows the viewer's own card text (`buildingCard`, `edgeCard` or `techCard`). Clicking it calls `viewer.apply({type:'openCard', id})`.
5. The "keyword search" checkbox switches Ask to BM25.

The pages are:
- `world-export.html`: base64.
- `world-export-gz.html`: gzip + base64.
- `world-export-small.html`: keyword Ask only.
- `world-export-paintfirst.html` and `world-export-gz-paintfirst.html`: the original script order, kept only to show the problem.

Screenshots are in `screenshots/`:
- `chromium-b64-city.png` and `msedge-b64-city.png`: the city.
- `chromium-b64-ask-answered.png` and `msedge-b64-ask-answered.png`: Ask answered and a result clicked, with its card open.
- `fallback-2d-no-webgl.png`: the 2D fallback with WebGL off.

## Measurements

Times are milliseconds from navigation start, as `performance.now()` in the page. "Parser at end of file" is an inline script placed after the last blob.

The two browsers drew with different hardware:
- Playwright's bundled Chromium ran headless on SwiftShader, which is software GL.
- Edge ran on the laptop's Intel Arc GPU through D3D11, which is closer to what a real user gets.

The world is the full test world: 357 KB of WorldDoc, 60 buildings and 612 edges.

### Sizes
| File | Bytes | MB |
|---|---|---|
| world-export.html | 64,464,976 | 61.48 |
| world-export-gz.html | 38,086,074 | 36.32 |
| world-export-small.html | 1,184,117 | 1.13 |
| world-export-paintfirst.html | 64,464,976 | 61.48 |
| world-export-gz-paintfirst.html | 38,086,074 | 36.32 |

### Load timings (ms from navigation start, median of runs)
| Browser / variant | Parser at end of file | First 3D paint | Ask ready | all first-paint runs | all Ask-ready runs | session create | warm-up embed | blob decode | peak JS heap used (MB) |
|---|---|---|---|---|---|---|---|---|---|
| chromium/b64 | 958 | 2936 | 4429 | 2914, 2936, 2958 | 4429, 4423, 4466 | 965 | 105 | 63 | 84.1 |
| chromium/gz | 296 | 1502 | 3820 | 2482, 1502, 1414 | 5970, 3820, 3756 | 605 | 75 | 1423 | 78.6 |
| chromium/small | 70 | 1299 | 1528 | 1284, 1423, 1299 | 1528, 1700, 1516 | n/a | n/a | n/a | 76.4 |
| chromium/b64-paintfirst | 15298 | 2148 | 16350 | 2794, 1409, 2148 | 16350, 15902, 20150 | 774 | 91 | 69 | 84.7 |
| chromium/gz-paintfirst | 12306 | 2148 | 14637 | 3812, 2148, 1381 | 17573, 14637, 11167 | 655 | 72 | 1478 | 81.1 |
| msedge/b64 | 360 | 1055 | 1601 | 1878, 1054, 1039 | 2483, 1569, 1601 | 404 | 69 | 45 | 77.8 |
| msedge/gz | 241 | 968 | 1809 | 915, 1005, 968 | 1747, 1950, 1809 | 450 | 54 | 330 | 79.7 |
| msedge/small | 75 | 1123 | 1134 | 1109, 1123, 1124 | 1116, 1147, 1134 | n/a | n/a | n/a | 75.1 |
| msedge/b64-paintfirst | 1950 | 862 | 2473 | 1112, 740, 862 | 1740, 2473, 2543 | 411 | 77 | 41 | 82 |
| msedge/gz-paintfirst | 1003 | 1122 | 2027 | 765, 1122, 1142 | 2300, 2027, 2017 | 389 | 58 | 365 | 79.3 |

Browser versions: chromium 148.0.7778.96, msedge 157.0.4341.60

### Per-question latency (15 questions, first run)
| Browser / variant | smart median | smart max | keyword median | keyword max |
|---|---|---|---|---|
| chromium/b64 | 47.5 | 59.8 | 1.1 | 2.3 |
| chromium/gz | 42.5 | 57.1 | 1.2 | 2.9 |
| chromium/small | n/a | n/a | 0.9 | 4 |
| msedge/b64 | 35.4 | 44.5 | 0.8 | 2.9 |
| msedge/gz | 19.9 | 33.8 | 0.6 | 1 |
| msedge/small | n/a | n/a | 0.6 | 1.7 |

### Network attempts and console errors
- chromium/b64: requests aborted 0 []; requests seen []; console errors/warnings ["warning: [.WebGL-0x6544001b9a00]GL Driver Message (OpenGL, Performance, GL_CLOSE_PATH_NV, High): GPU stall due to ReadPixels","warning: [.WebGL-0x6544001b9a00]GL Driver Message (OpenGL, Performance, GL_CLOSE_PATH_NV, High): GPU stall due to ReadPixels (this message will no longer repeat)"]; smartError none; GL ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)
- chromium/gz: requests aborted 0 []; requests seen []; console errors/warnings []; smartError none; GL ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)
- chromium/small: requests aborted 0 []; requests seen []; console errors/warnings []; smartError none; GL ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)
- chromium/b64-paintfirst: requests aborted 0 []; requests seen []; console errors/warnings []; smartError none; GL ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)
- chromium/gz-paintfirst: requests aborted 0 []; requests seen []; console errors/warnings []; smartError none; GL ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)
- msedge/b64: requests aborted 0 []; requests seen []; console errors/warnings []; smartError none; GL ANGLE (Intel, Intel(R) Arc(TM) Pro Graphics (0x00007D55) Direct3D11 vs_5_0 ps_5_0, D3D11)
- msedge/gz: requests aborted 0 []; requests seen []; console errors/warnings []; smartError none; GL ANGLE (Intel, Intel(R) Arc(TM) Pro Graphics (0x00007D55) Direct3D11 vs_5_0 ps_5_0, D3D11)
- msedge/small: requests aborted 0 []; requests seen []; console errors/warnings []; smartError none; GL ANGLE (Intel, Intel(R) Arc(TM) Pro Graphics (0x00007D55) Direct3D11 vs_5_0 ps_5_0, D3D11)
- msedge/b64-paintfirst: requests aborted 0 []; requests seen []; console errors/warnings []; smartError none; GL ANGLE (Intel, Intel(R) Arc(TM) Pro Graphics (0x00007D55) Direct3D11 vs_5_0 ps_5_0, D3D11)
- msedge/gz-paintfirst: requests aborted 0 []; requests seen []; console errors/warnings []; smartError none; GL ANGLE (Intel, Intel(R) Arc(TM) Pro Graphics (0x00007D55) Direct3D11 vs_5_0 ps_5_0, D3D11)

### Fallback (WebGL disabled)
```
{
 "hasWebGL": false,
 "canvas": false,
 "listItems": 699,
 "text": "Termpolis\ne2e\n\nchooserFixture Config · Spawn · HTTP client (gap)\n.github\n\nasc-status Config · HTTP client (gap)\nmobile\n\nApp TS (gap)\nrelay\n\npairingRoom HTTP client (gap)\nroot\n\nelectron.vite.config Config (gap)\nscripts\n\nrouterEval.eval Spawn · Config (gap)\nsrc\n\nApp TS (gap)\nmain\n\naccountsIpc Config ·",
 "cardShownAfterAskClick": true,
 "askReady": 1095.2999999523163,
 "firstPaint": 658.1000000238419,
 "webgl": false,
 "smartError": null,
 "console": [],
 "requests": []
}
```

### Size breakdown (bytes inside the HTML)

| Part | b64 | gz | small |
|---|---|---|---|
| bge-small q8 model (34,014,426 raw) | 45,352,648 | 31,801,553 | — |
| ORT wasm `ort-wasm-simd-threaded.wasm` (12,942,611 raw) | 17,256,895 | 4,429,088 | — |
| Viewer + Three.js | 622,788 | 622,788 | 622,788 |
| WorldDoc (validated) | 367,267 | 367,267 | 367,267 |
| int8 vectors + scales (697 × 384, base64) | 360,648 | 360,648 | — |
| WordPiece vocab (30,522 entries) | 231,558 | 231,558 | — |
| Item texts (for BM25 and cards) | 186,806 | 186,806 | 186,806 |
| Ask runtime (ORT JS, tokenizer, BM25, UI) | 82,632 | 82,632 | 4,096 |

Over 98% of a smart file is the model and the wasm, a fixed cost of about 37 MB (gz) or 62 MB (b64). The part that depends on the world is about 1.1 MB.

### Precompute (Node, ORT WASM backend, one thread)

| World | Items | Model load | Embedding time | Longest text | float32 vectors | int8 vectors |
|---|---|---|---|---|---|---|
| Test world (unlabelled) | 697 | 398 ms | 31,951 ms | 387 tokens | 1,070,592 B | 270,436 B |
| Website demo world (labelled) | 107 | 342 ms | 7,145 ms | 222 tokens | 164,352 B | 41,516 B |

int8 vectors cost no quality against float32. The top-1 result was identical on all 30 question-world pairs, and the top-3 was identical, in the same order, on 29 of 30. Only near-ties lower down swapped places, and the top-1 and top-3 hit counts were the same.

## Quality results

Method:
- The 15 newcomer questions and their accepted answers were written into `questions.json` before any search ran.
- Each question has one accept set for the test world and one for the labelled demo world.
- "Strict": the result is an accepted id, or an edge whose two endpoints are both accepted.
- "Lenient": also counts an edge with at least one accepted endpoint.
- Smart Ask searches every item, edges included.

Two worlds were scored:
- The test world. It has no how, why or claims at all, so its texts are mostly file names.
- The labelled website demo world (`termpolis-web/_staging/lumopolis/data/termpolis.world.json`, 24 buildings and 43 edges), scored with the same code in Node.

### Quality summary (strict top-1 / top-3, lenient top-1 / top-3, out of 15)
| Source | World | Smart | Keyword |
|---|---|---|---|
| Node reference | main | 4 / 7 (lenient 4 / 7) | 3 / 4 (lenient 3 / 4) |
| Node reference | labelled | 8 / 13 (lenient 11 / 13) | 6 / 12 (lenient 9 / 14) |
| Browser chromium (in the page) | main | 4 / 7 (lenient 4 / 7) | 3 / 4 (lenient 3 / 4) |
| Browser msedge (in the page) | main | 4 / 7 (lenient 4 / 7) | 3 / 4 (lenient 3 / 4) |

Browser vs Node agreement: chromium: smart top-1 identical to Node on 15/15, top-3 identical (same order) on 15/15; keyword top-5 identical on 15/15; msedge: smart top-1 identical to Node on 15/15, top-3 identical (same order) on 15/15; keyword top-5 identical on 15/15

### Every question, main world (Node reference; ✓ = strict hit)
| # | Question | Expected (decided before results) | Smart top-3 | Keyword top-3 |
|---|---|---|---|---|
| 1 | how does the phone connect to my desktop | `b-src-main-remotebridge-entry`, `b-relay`, `b-mobile` | ✓ `b-mobile`<br>✓ `b-src-main-remotebridge-entry`<br>`e-b-root--directline--b-src-main-index` | ✓ `b-src-main-remotebridge-entry`<br>✓ `b-mobile`<br>`b-tests--agenthomescratch` |
| 2 | where are passwords and API keys kept safe | `b-src-main--aisecurity` | `e-b-tests-electron--aisecurity-test--b-tests-electron--worldacceptance-test`<br>`x-api-x-io`<br>`e-b-tests-electron--aisecurity-test--b-tests-electron--agentaccounts-test` | `e-b-tests-electron--aisecurity-test--b-tests-electron--agentaccounts-test`<br>`e-b-tests-electron--aisecurity-test--b-tests-electron--worldacceptance-test`<br>`e-b-scripts--b-tests--webglbudget-test` |
| 3 | what handles typing lag | `b-src-main--aisessions`, `b-root--directline`, `b-src-main-ptyhost` | `e-b-src-preload-index--b-src-main-index`<br>`b-src-main--autoupdater`<br>`b-tests-renderer` | ✓ `b-src-main--aisessions`<br>`b-src-shared`<br>`b-tests-electron--claudenotesharness` |
| 4 | how does it remember things between sessions | `b-src-main--autoupdater`, `b-src-main-memoryhost` | `b-src-renderer-src--activityfeed`<br>`b-tests--ccrstoreasyncwrite-test`<br>✓ `b-src-main--autoupdater` | `tech:IPC`<br>`b-src-main-workflow-sessionprojects`<br>`e-b-src-main-index--b-src-main-workflow-sessionprojects` |
| 5 | which part turns text into numbers so it can search by meaning | `b-src-main-embedworker`, `b-src-main--autoupdater` | `e-b-tests-electron--claudenotesharness--x-x-example`<br>`e-b-tests-electron--claudenotesharness--x-evil-example`<br>`b-tests--common` | `tech:TCP`<br>`e-b-src-preload-index--b-src-main-index`<br>`b-mobile` |
| 6 | what shrinks the requests sent to Claude to save tokens | `b-src-main-headroomproxy-proxymain`, `b-src-main--applog` | `b-tests-electron--claudenotesharness`<br>`x-claude`<br>`e-b-tests-electron--modelfixture--x-claude` | `e-b-src-preload-index--b-tests-electron--headlessexec-test`<br>`e-b-tests-electron--modelfixture--x-claude`<br>`e-b-tests-electron--worldacceptance-test--x-claude` |
| 7 | how do several AI agents split up one big job | `b-src-main-swarmmanager`, `b-src-renderer-src--app` | `b-tests--world-harness-main`<br>`tech:MCP`<br>✓ `b-src-main-swarmmanager` | `tech:MCP`<br>`b-tests-electron--aisecurity-test`<br>`e-b-src-renderer-src--completionengine--b-src-preload-index` |
| 8 | can an agent hand work to another computer I own | `b-src-main--aisecurity` | `e-b-tests-electron--agentaccounts-test--b-src-main-index`<br>`e-b-tests--ccrstoreasyncwrite-test--b-tests-electron--agentaccounts-test`<br>`e-b-src-main--accountcarry--b-tests--ccrstoreasyncwrite-test` | `tech:Worker`<br>`b-tests-electron--agentaccounts-test`<br>`e-b-tests--launchasksheet-test--b-tests-electron--agentaccounts-test` |
| 9 | what draws the 3D city | `b-src-renderer-src--builditdialog` | ✓ `b-src-renderer-src--builditdialog`<br>`b-src-renderer-src--diffviewer`<br>`e-b-tests-electron--modelfixture--x-claude` |  |
| 10 | how do agents call the app's own tools | `b-src-main--aisecurity`, `b-src-mcp-adapter`, `tech:MCP` | `x-claude`<br>✓ `tech:MCP`<br>`x-gemini` | ✓ `tech:MCP`<br>`e-b-tests--launchasksheet-test--b-tests-electron--worldacceptance-test`<br>`e-b-tests-electron--mainagentintegrationipc-test--b-tests-electron--worldacceptance-test` |
| 11 | how does it know which functions call which | `b-src-main--brainexport` | `b-tests-electron--cliflagprobe-test`<br>`b-root--directline`<br>`b-tests-electron--watchguard-test` | `tech:HTTP client`<br>`tech:MCP`<br>`e-b-src-main--aisecurity--b-tests-electron--worldacceptance-test` |
| 12 | what runs git and other helper programs without freezing the window | `b-src-main-prochost` | `b-tests--ccrstoreasyncwrite-test`<br>`tech:Spawn`<br>`b-src-main-githooks` | `b-src-main-githooks`<br>`e-b-tests--ccrstoreasyncwrite-test--b-src-main-githooks`<br>`e-b-tests--ccrstoreasyncwrite-test--b-tests--webglbudget-test` |
| 13 | how are search results put in a better order | `b-src-main-rerankworker`, `b-src-main--autoupdater` | ✓ `e-b-src-main-rerankworker--b-src-main--autoupdater`<br>`e-b-src-main-memoryhost--b-src-main-rerankworker`<br>`e-b-e2e--b-tests-electron--claudenotesharness` | `b-src-renderer-src--commandfixbanner`<br>`b-src-main--applog`<br>`b-root--directline` |
| 14 | where do the terminal shells actually run | `b-src-main-ptyhost`, `b-src-main--aisessions` | ✓ `b-src-main--aisessions`<br>`b-src-main-terminalnames`<br>`e-b-tests-electron--cliflagprobe-test--b-tests-electron--remoteblankterminal-test` | `b-src-main-terminalnames`<br>✓ `b-src-main--aisessions`<br>`b-tests--ccrstoreasyncwrite-test` |
| 15 | how does it see what an agent did from its own session logs | `b-src-main--accountcarry`, `b-src-main--aisessions` | `b-src-renderer-src--activityfeed`<br>`b-tests--launchasksheet-test`<br>`e-b-tests-electron--agentaccounts-test--b-src-main--autoupdater` | `b-src-main-workflow-sessionprojects`<br>`e-b-src-main-index--b-src-main-workflow-sessionprojects`<br>`e-b-tests-electron--watchguard-test--b-src-main-workflow-sessionprojects` |

### Every question, labelled world (Node reference; ✓ = strict hit)
| # | Question | Expected (decided before results) | Smart top-3 | Keyword top-3 |
|---|---|---|---|---|
| 1 | how does the phone connect to my desktop | `b-remote`, `x-phone`, `x-relay` | ✓ `x-phone`<br>`x-linked`<br>✓ `b-remote` | `e-main-remote`<br>`tech:Electron`<br>✓ `b-remote` |
| 2 | where are passwords and API keys kept safe | `b-memhost`, `tech:OS keystore` | `tech:TLS`<br>✓ `b-memhost`<br>✓ `tech:OS keystore` | `e-proxy-openai`<br>`e-main-mem`<br>`x-anthropic` |
| 3 | what handles typing lag | `b-terminals`, `e-keys`, `b-pty` | `b-embed`<br>`tech:WebSocket`<br>`b-main` | `b-main`<br>✓ `b-terminals`<br>`b-embed` |
| 4 | how does it remember things between sessions | `b-memhost`, `b-distiller` | ✓ `e-distill-mem`<br>`e-claude-watch`<br>`b-embed` | ✓ `b-distiller`<br>`tech:IPC`<br>`e-claude-watch` |
| 5 | which part turns text into numbers so it can search by meaning | `b-embed`, `tech:bge-small`, `tech:ONNX Runtime` | ✓ `tech:bge-small`<br>✓ `b-embed`<br>`tech:cross-encoder` | ✓ `tech:bge-small`<br>✓ `b-embed`<br>`e-mcp-mem` |
| 6 | what shrinks the requests sent to Claude to save tokens | `b-proxy` | ✓ `b-proxy`<br>`e-claude-proxy`<br>`e-proxy-main` | ✓ `b-proxy`<br>`e-claude-proxy`<br>`e-proxy-main` |
| 7 | how do several AI agents split up one big job | `b-swarm` | `tech:headless agent`<br>`tech:MCP`<br>`x-gemini` | `tech:headless agent`<br>`b-linked`<br>`tech:MCP` |
| 8 | can an agent hand work to another computer I own | `b-linked`, `x-linked` | ✓ `b-linked`<br>`e-linked-remote`<br>`e-pty-codex` | ✓ `b-linked`<br>`tech:worker thread`<br>`tech:utilityProcess` |
| 9 | what draws the 3D city | `b-lumo-pane`, `tech:three.js` | ✓ `tech:three.js`<br>✓ `b-lumo-pane`<br>`tech:WebGL` | ✓ `tech:three.js`<br>✓ `b-lumo-pane`<br>`tech:WebGL` |
| 10 | how do agents call the app's own tools | `b-mcp`, `b-stdio`, `b-gateway`, `tech:MCP` | `x-codex`<br>✓ `tech:MCP`<br>`e-codex-stdio` | `e-codex-stdio`<br>`e-claude-stdio`<br>`e-gemini-stdio` |
| 11 | how does it know which functions call which | `b-codegraph` | `e-mcp-code`<br>✓ `b-codegraph`<br>`e-claude-stdio` | `tech:tree-sitter`<br>✓ `b-codegraph`<br>`e-mcp-code` |
| 12 | what runs git and other helper programs without freezing the window | `b-proc` | ✓ `b-proc`<br>`tech:utilityProcess`<br>`b-main` | `b-main`<br>✓ `b-proc`<br>`tech:Electron` |
| 13 | how are search results put in a better order | `b-rerank`, `tech:cross-encoder` | `e-mem-rerank`<br>`tech:HNSW`<br>✓ `b-rerank` | `e-mem-rerank`<br>✓ `b-rerank`<br>`e-mcp-mem` |
| 14 | where do the terminal shells actually run | `b-pty` | ✓ `b-pty`<br>`e-pty-codex`<br>`tech:node-pty` | `tech:node-pty`<br>✓ `b-pty`<br>`e-pty-codex` |
| 15 | how does it see what an agent did from its own session logs | `b-watchers` | `e-claude-watch`<br>✓ `b-watchers`<br>`x-codex` | ✓ `b-watchers`<br>`e-claude-watch`<br>`tech:JSONL` |

What the results say:
- In the test world, smart Ask beats keyword Ask (4/7 against 3/4), but both are poor, because the texts are file names. Test buildings and test-to-test edges crowd out the real answers. For questions 2, 5 and 6, all three top results from both methods are test files or fixtures.
- With labels, smart Ask reaches 8/15 top-1 and 13/15 top-3, against keyword's 6/15 and 12/15. Leniently scored, keyword's top-3 (14/15) slightly beats smart (13/15).
- Labels change quality far more than the choice between meaning search and keywords. Smart Ask helps most at top-1 and on questions phrased away from the code's words, such as "remember between sessions", "split up one big job" and "better order".
- Smart Ask inside both browsers returned the same top-1 and top-3, in the same order, as the Node reference on all 15 questions. The keyword top-5 was also identical. The inlined tokenizer, ORT wasm and int8 vectors therefore reproduce the Node pipeline exactly.

## Problems hit and how they were worked around

1. **The paint-first page made Ask wait 15–20 s in Chromium.** In the first layout, the viewer booted before the 60 MB of blobs were parsed. Chromium's HTML parser yields to rendering, so while the render loop ran, parsing the rest of the file took 12–15 s. Ask could not start until the parser reached its module script.
   - A copy without the viewer parsed the same 61 MB in about 0.5 s.
   - Putting the blobs in JavaScript string literals instead of `<script type="application/octet-stream">` did not help: the parser reached the end at 13.7 s.
   - **Fix:** put every blob before the boot script, so the viewer starts after the parser is done. First paint arrives about 0.6 s later (Chromium about 2.9 s, Edge about 1.1 s). Ask ready drops from a median of 16.3 s to 4.4 s in Chromium, and from 2.5 s to 1.6 s in Edge.
   - On a real GPU the starvation is milder (Edge paint-first: 2.0–2.5 s), but a slow GPU or integrated graphics would behave more like SwiftShader. The real implementation must keep this order, or pause the render loop until `DOMContentLoaded`.
2. **The viewer crashed with `i.claims is not iterable`.** The test world predates `claims`. The app runs `validateWorld` before the viewer sees a doc, and that call fills in the defaults. The builder now embeds `validateWorld(doc).doc`. The real export must embed the validated doc, never the raw file.
3. **ORT's references to fetch, URLs and Workers.** `ort.wasm.bundle.min.mjs` still contains `new URL("ort-wasm-simd-threaded.wasm", import.meta.url)`, 4 calls to `fetch(` and 2 Worker references. With `wasmBinary` set, `numThreads=1` and `proxy=false`, none of them ran: the request log shows **0 requests attempted** in every run, in both browsers and for every variant, the WebGL-off run included. Console errors were zero. The only console warnings were two SwiftShader "GPU stall due to ReadPixels" messages in the bundled Chromium, which come from the renderer and not from Ask.
4. **The vite build.** `vite build --configLoader runner` failed with `__dirname is not defined`. The default loader worked; it writes a temp file to the repo's gitignored `node_modules/.vite-temp`, removes it afterwards, and leaves the repo unchanged. `--outDir` sent the output to this folder, so nothing went into `out/`, `dist/` or `dist-world/`.
5. **Heap could only be measured in part.** CDP `JSHeapUsedSize` peaked at 75–85 MB for every variant, the keyword-only page included. That figure leaves out ArrayBuffers and the wasm linear memory, where the 34 MB model and ORT's tensors live, so the real memory per tab is clearly higher. Measuring per-process memory would have needed process enumeration, which is not allowed on this laptop. `measureUserAgentSpecificMemory` needs cross-origin isolation, which a `file://` page does not have.
6. **Cosmetic problems in the spike UI.** The card text in the results joins headings without spaces ("TSBuilt · no test results yetWhat it does…"). Long unbroken file lists overflow the Ask panel and scroll it sideways, as in `msedge-b64-ask-answered.png`. Neither affects feasibility. The real UI needs `overflow-wrap:anywhere` and card text built from data, not from stripped HTML.
7. **Smaller problems.**
   - `require('onnxruntime-web/package.json')` is blocked by the package's `exports`; the version was read from the file instead.
   - `Uint8Array.fromBase64` is used where the browser has it, with an `atob` fallback.
   - Base64 adds 33% to the model. Gzip shrinks the wasm to a third but the quantised model only by about 6%, so gz64 costs 31.8 MB for the model.

## Verdict

Option A works. A single `file://` HTML file, with the network off, painted the 3D city in about 1–3 s. It got smart Ask ready in a median 1.6 s (Edge, real GPU) to 4.4 s (Chromium, software GL), then answered each question in 20–50 ms. It made zero network attempts and logged zero console errors, its answers were identical to the Node reference on all 15 questions, and the 2D fallback worked with WebGL off, Ask included.

The real costs are size and quality, not feasibility:
- Every smart export carries a fixed 36 MB (gzip variant) to 61 MB (plain base64) of model and wasm, around about 1 MB of actual world. That is too big for most email attachments. The 1.1 MB keyword-only file is the natural default, or the fallback offered when sharing.
- On an unlabelled world, meaning search gets only 4/15 top-1 (7/15 top-3), because the texts are file names. On a labelled world it gets 8/15 top-1 and 13/15 top-3, against keyword's 6/15 and 12/15.

For 2.0, the real implementation must:
- put the blobs before the viewer boots, or hold the render loop until the parser finishes; otherwise Ask waits 15–20 s on weak GPUs;
- embed the `validateWorld`-normalised doc;
- precompute vectors at export time (about 32 s for 700 items on one thread, so show progress, or reuse the app's embedder cache);
- leave test files and test-to-test edges out of the index, or down-rank them;
- export only labelled worlds with smart Ask, or warn that unlabelled ones answer poorly;
- prefer the gz variant (less to read and parse, about 0.3–1.4 s of gunzip);
- check real tab memory on low-end machines, which this spike could not measure;
- test Firefox and Safari, which this spike did not cover.
