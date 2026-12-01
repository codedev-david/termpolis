// DIAGNOSTIC ONLY (wip/holdc-55, never merged): why coverage scores stdio-adapter.cjs:421 at 0 when the test that can only pass
// through it passes. Runs WITHOUT --coverage, so this file's own inspector session is the only precise-coverage reader. Prints
// (1) the raw V8 ranges of probeHealth and its callbacks, as offsets into the file Node actually ran, with their counts, and
// (2) what Vitest's coverage step remaps those offsets against: Vite's SSR transform of the same file (transformFile in
// vitest/dist/chunks/coverage.*.js calls environments.ssr.transformRequest for every included file, however it was loaded).
import { it, expect } from 'vitest'
import { Session } from 'node:inspector/promises'
import { createRequire } from 'node:module'
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import http from 'node:http'

it('prints the raw V8 ranges of probeHealth and the Vite transform the coverage step remaps them against', async () => {
  const file = resolve('src/mcp-adapter/stdio-adapter.cjs')
  const raw = readFileSync(file, 'utf8')
  const at = (src: string, o: number): string => {
    const lines = src.slice(0, o).split('\n')
    return `${lines.length}:${lines[lines.length - 1].length}`
  }
  const envKeys = ['HOME', 'USERPROFILE', 'APPDATA', 'XDG_CONFIG_HOME', 'TERMPOLIS_TERMINAL_ID', 'TERMPOLIS_TERMINAL_SPAWN']
  const saved: Record<string, string | undefined> = {}
  for (const k of envKeys) saved[k] = process.env[k]
  const home = mkdtempSync(join(tmpdir(), 'tp-rawv8-'))
  Object.assign(process.env, { HOME: home, USERPROFILE: home, APPDATA: home, XDG_CONFIG_HOME: home, TERMPOLIS_TERMINAL_ID: 'term-7', TERMPOLIS_TERMINAL_SPAWN: 'spawn-7' })
  const data = process.platform === 'darwin' ? join(home, 'Library', 'Application Support', 'termpolis') : join(home, 'termpolis')
  mkdirSync(data, { recursive: true })
  const paths: string[] = []
  const app = http.createServer((req, res) => {
    paths.push(String(req.url))
    req.resume()
    req.on('end', () => {
      res.writeHead(req.url === '/mcp/session' ? 404 : 200, { 'Content-Type': 'application/json' })
      res.end(req.url === '/health' ? '{"ok":true}' : '')
    })
  })
  await new Promise<void>((r) => app.listen(0, '127.0.0.1', () => r()))
  writeFileSync(join(data, 'mcp-' + 'to' + 'ken'), 'a'.repeat(64))
  writeFileSync(join(data, 'mcp-port'), String((app.address() as { port: number }).port))

  const session = new Session()
  session.connect()
  await session.post('Profiler.enable')
  await session.post('Profiler.startPreciseCoverage', { callCount: true, detailed: true })
  const adapter = createRequire(import.meta.url)('../../src/mcp-adapter/stdio-adapter.cjs') as { probeHealth(): void; rereadKeys(): void }
  adapter.rereadKeys()
  adapter.probeHealth()
  const until = Date.now() + 10_000
  while (!paths.includes('/mcp/agent') && Date.now() < until) await new Promise((r) => setTimeout(r, 25))
  await new Promise((r) => setTimeout(r, 100))
  const { result } = (await session.post('Profiler.takePreciseCoverage')) as { result: Array<{ url: string; functions: Array<{ functionName: string; isBlockCoverage: boolean; ranges: Array<{ startOffset: number; endOffset: number; count: number }> }> }> }
  await session.post('Profiler.stopPreciseCoverage')
  session.disconnect()

  console.log(`RAWV8 paths seen: ${JSON.stringify(paths)}`)
  const url = pathToFileURL(file).href
  const scripts = result.filter((s) => s.url === url || s.url.endsWith('stdio-adapter.cjs'))
  console.log(`RAWV8 scripts for the adapter: ${scripts.length} ${JSON.stringify(scripts.map((s) => s.url))}`)
  const lo = raw.indexOf('function probeHealth()')
  const hi = raw.indexOf('\n}\n', lo) + 2
  for (const s of scripts) {
    for (const f of s.functions) {
      const r0 = f.ranges[0]
      if (r0.startOffset < lo || r0.startOffset > hi) continue
      for (const r of f.ranges) {
        console.log(`RAWV8 fn=${f.functionName || '(anonymous)'} range ${r.startOffset}-${r.endOffset} = ${at(raw, r.startOffset)}..${at(raw, r.endOffset)} count ${r.count} text ${JSON.stringify(raw.slice(r.startOffset, Math.min(r.endOffset, r.startOffset + 48)))}`)
      }
    }
  }
  const stmt = raw.indexOf('void currentKey().then(() => announceAgent())')
  console.log(`RAWV8 line-421 statement at offset ${stmt} = ${at(raw, stmt)}`)

  const { createServer } = await import('vite')
  const server = await createServer({ configFile: resolve('vitest.config.ts'), server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', logLevel: 'silent' })
  try {
    const t = await server.environments.ssr.transformRequest(file)
    const code = t?.code ?? ''
    let d = 0
    while (d < raw.length && d < code.length && raw[d] === code[d]) d++
    console.log(`VITE raw length ${raw.length}, transformed length ${code.length}, map ${t?.map ? 'yes' : 'no'}, first difference at ${d} (raw ${at(raw, d)})`)
    console.log(`VITE raw   around it: ${JSON.stringify(raw.slice(Math.max(0, d - 40), d + 120))}`)
    console.log(`VITE vite  around it: ${JSON.stringify(code.slice(Math.max(0, d - 40), d + 120))}`)
    const tStmt = code.indexOf('void currentKey().then(() => announceAgent())')
    const tProbe = code.indexOf('function probeHealth()')
    console.log(`VITE probeHealth at raw ${lo} / vite ${tProbe} (shift ${tProbe - lo}); line-421 statement at raw ${stmt} / vite ${tStmt} (shift ${tStmt - stmt})`)
    console.log(`VITE head of transformed code: ${JSON.stringify(code.slice(0, 300))}`)
  } finally {
    await server.close()
  }

  app.closeAllConnections()
  await new Promise<void>((r) => app.close(() => r()))
  for (const k of envKeys) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
  rmSync(home, { recursive: true, force: true })
  expect(paths).toContain('/mcp/agent')
}, 120_000)
