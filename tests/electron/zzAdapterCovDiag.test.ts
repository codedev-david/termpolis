// DIAGNOSTIC (wip/holdc-38 only): every script V8 holds for the adapter, loaded through Vitest's import and through a plain require
// (as mcpAdapterProjectScope/mcpToolPolicy load it), and whether each one's source is the file on disk byte for byte.
import { it, expect } from 'vitest'
import { Session } from 'node:inspector/promises'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const FILE = join(__dirname, '..', '..', 'src', 'mcp-adapter', 'stdio-adapter.cjs')
type Parsed = { scriptId: string; url: string; startLine: number; startColumn: number; endLine: number; hash: string }

async function scriptsNow(s: Session): Promise<Parsed[]> {
  const seen: Parsed[] = []
  const on = (m: { params: Parsed }) => { if (String(m.params.url).includes('stdio-adapter')) seen.push(m.params) }
  s.on('Debugger.scriptParsed', on as never)
  await s.post('Debugger.enable')
  await new Promise((r) => setTimeout(r, 300))
  await s.post('Debugger.disable')
  s.off('Debugger.scriptParsed', on as never)
  return seen
}

async function report(s: Session, stage: string, raw: string): Promise<number> {
  const scripts = await scriptsNow(s)
  console.log(`DIAG ${stage}: ${scripts.length} script(s)`)
  await s.post('Debugger.enable')
  for (const sc of scripts) {
    const { scriptSource } = (await s.post('Debugger.getScriptSource', { scriptId: sc.scriptId })) as { scriptSource: string }
    const noBang = raw.replace(/^#!.*\n/, '')
    console.log(`DIAG ${stage} id=${sc.scriptId} url=${sc.url} start=${sc.startLine}:${sc.startColumn} end=${sc.endLine} len=${scriptSource.length} disk=${raw.length}`,
      `equal=${scriptSource === raw}`, `containsDisk@${scriptSource.indexOf(raw)}`, `containsDiskNoBang@${scriptSource.indexOf(noBang)}`)
    console.log(`DIAG ${stage} id=${sc.scriptId} head=${JSON.stringify(scriptSource.slice(0, 400))}`)
    let i = 0; while (i < Math.min(scriptSource.length, raw.length) && scriptSource[i] === raw[i]) i++
    console.log(`DIAG ${stage} id=${sc.scriptId} firstDiff=${i} rereadKeys@${scriptSource.indexOf('function rereadKeys')} disk@${raw.indexOf('function rereadKeys')}`)
  }
  await s.post('Debugger.disable')
  return scripts.length
}

it('lists every adapter script V8 holds, by load path', async () => {
  const raw = readFileSync(FILE, 'utf8')
  const s = new Session()
  s.connect()
  await report(s, 'before', raw)
  const mod = (await import('../../src/mcp-adapter/stdio-adapter.cjs')) as unknown as { default?: { rereadKeys(): void } } & { rereadKeys(): void }
  ;(mod.default ?? mod).rereadKeys()
  const afterImport = await report(s, 'after-import', raw)
  createRequire(import.meta.url)(FILE)
  const afterRequire = await report(s, 'after-require', raw)
  s.disconnect()
  expect(afterImport + afterRequire).toBeGreaterThan(0)
})
