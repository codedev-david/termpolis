// DIAGNOSTIC (wip/holdc-37 only): what V8 ran for the adapter imported through Vitest, against the file on disk.
import { it, expect } from 'vitest'
import { Session } from 'node:inspector/promises'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

it('prints the executed adapter source', async () => {
  const s = new Session()
  s.connect()
  const scripts: Array<{ scriptId: string; url: string; startLine: number; startColumn: number; length?: number; hasSourceURL?: boolean; sourceMapURL?: string }> = []
  s.on('Debugger.scriptParsed', (m) => { if (String(m.params.url).includes('stdio-adapter')) scripts.push(m.params as never) })
  const mod = (await import('../../src/mcp-adapter/stdio-adapter.cjs')) as unknown as { default?: { rereadKeys(): void } } & { rereadKeys(): void }
  const a = mod.default ?? mod
  for (let i = 0; i < 7; i++) a.rereadKeys()
  await s.post('Debugger.enable')
  await new Promise((r) => setTimeout(r, 200))
  const raw = readFileSync(join(__dirname, '..', '..', 'src', 'mcp-adapter', 'stdio-adapter.cjs'), 'utf8')
  console.log('DIAG raw length', raw.length, JSON.stringify(raw.slice(0, 120)))
  for (const sc of scripts) {
    const { scriptSource } = (await s.post('Debugger.getScriptSource', { scriptId: sc.scriptId })) as { scriptSource: string }
    console.log('DIAG script', sc.url, 'start', sc.startLine, sc.startColumn, 'len', scriptSource.length, 'map', String(sc.sourceMapURL ?? '').slice(0, 60))
    console.log('DIAG head', JSON.stringify(scriptSource.slice(0, 700)))
    const at = scriptSource.indexOf('function rereadKeys')
    console.log('DIAG rereadKeys at', at, 'raw at', raw.indexOf('function rereadKeys'))
    const tail = scriptSource.lastIndexOf('module.exports')
    console.log('DIAG tail', JSON.stringify(scriptSource.slice(tail, tail + 400)))
  }
  await s.post('Debugger.disable')
  s.disconnect()
  expect(scripts.length).toBeGreaterThan(0)
})
