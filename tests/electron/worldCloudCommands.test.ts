// The cloud layer's one door (2026-12-30-cloud-layer-design.md, Safety): every command it can run is built by
// azCommands.ts from a closed list, reads only, and names only the fields the map shows.
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative, sep } from 'path'
import ts from 'typescript'
import * as az from '../../src/main/world/cloud/azCommands'

const SUB = '00000000-1111-2222-3333-444444444444'
const APP = 'aaaaaaaa-1111-2222-3333-444444444444'
const all = (): az.AzCommand[] => [
  az.azAccounts(), az.azGroups(SUB), az.azResources(SUB, 'shop-rg'), az.azHealth(SUB, 'shop-rg'), az.azSites(SUB, 'shop-rg'),
  az.azDeployments(SUB, 'shop-rg', 'shop-api'), az.azInsightsApps(SUB, 'shop-rg'), az.azPerformance(APP),
]
const valueOf = (args: readonly string[], flag: string): string => args[args.indexOf(flag) + 1]!

describe('the closed list of cloud commands', () => {
  it('has a test here for every builder it exports', () => {
    const builders = Object.keys(az).filter((k) => /^az[A-Z]/.test(k))
    expect(builders).toHaveLength(all().length)
  })

  it('uses only these verbs', () => {
    const verbs = all().map((c) => c.args.slice(0, c.args.findIndex((a) => a.startsWith('-'))).join(' '))
    expect(verbs).toEqual(['account list', 'group list', 'resource list', 'rest', 'rest', 'rest', 'rest', 'rest'])
  })

  it('only ever reads: every rest call is a GET with no body and no headers of its own', () => {
    const rest = all().filter((c) => c.args[0] === 'rest')
    for (const c of rest) {
      expect(c.args.filter((a) => a === '--method')).toHaveLength(1)
      expect(valueOf(c.args, '--method')).toBe('get')
      expect(c.args.some((a) => /^(--body|-b|--headers|--output-file|--skip-authorization-header)$/.test(a))).toBe(false)
    }
  })

  it('talks to two addresses only', () => {
    const hosts = all().filter((c) => c.args[0] === 'rest').map((c) => new URL(valueOf(c.args, '--url')).origin)
    expect([...new Set(hosts)].sort()).toEqual(['https://api.applicationinsights.io', 'https://management.azure.com'])
  })

  it('names the fields it wants, so nothing else comes back', () => {
    for (const c of all().slice(1)) expect(valueOf(c.args, '--query').length).toBeGreaterThan(5)
  })

  it('never asks for a login, a key, a setting or a publishing profile', () => {
    const text = all().map((c) => c.args.join(' ')).join('\n')
    expect(text).not.toMatch(/token|login|listkeys|\bkeys\b|appsettings|config\/|connectionstring|publishing|credential|secret/i)
  })

  it('never asks for the text of a log line', () => {
    const kql = new URL(valueOf(az.azPerformance(APP).args, '--url')).searchParams.get('query')!
    expect(kql).toMatch(/exceptions/)
    expect(kql).not.toMatch(/message|details|customDimensions|\burl\b|traces|user_|client_/i)
  })

  it.each(['', '-o', '--debug', '@file', 'a b', 'a/b', '../x', 'a?b', 'a&b', 'a"b', "a'b", 'a%2f', 'x'.repeat(91), '.', '..'])('refuses the group name %j', (g) => {
    expect(() => az.azResources(SUB, g)).toThrow(/name/i)
    expect(() => az.azHealth(SUB, g)).toThrow(/name/i)
  })

  it.each(['', 'x', `${SUB}/x`, `${SUB} `, `-${SUB.slice(1)}`])('refuses the subscription %j', (s) => {
    expect(() => az.azGroups(s)).toThrow(/subscription/i)
  })

  it('refuses an app name or an Application Insights id of the wrong shape', () => {
    expect(() => az.azDeployments(SUB, 'shop-rg', 'a/slots/b')).toThrow(/name/i)
    expect(() => az.azPerformance('../other')).toThrow(/Application Insights/i)
  })

  it('takes the group names Azure allows', () => {
    const url = valueOf(az.azSites(SUB, 'Shop_(prod).v2-é').args, '--url')
    expect(url).toContain(`/resourceGroups/${encodeURIComponent('Shop_(prod).v2-é')}/`)
  })

  it('knows its own commands, and not a copy or a changed one', () => {
    const c = az.azAccounts()
    expect(az.isListed(c)).toBe(true)
    expect(az.isListed({ ...c })).toBe(false)
    expect(az.isListed({ id: 'accounts', args: ['vm', 'delete'] })).toBe(false)
    expect(() => (c.args as string[]).push('--debug')).toThrow()
  })

  it('shows people the commands it runs, word for word, with the names left as blanks', () => {
    const shown = az.describeCommands()
    expect(shown.map((s) => s.id)).toEqual(all().map((c) => c.id))
    for (const s of shown) expect(s.why.length).toBeGreaterThan(5)
    const real = az.azDeployments(SUB, 'shop-rg', 'shop-api').args
    const text = shown.find((s) => s.id === 'deployments')!.command
    const filled = text.replaceAll('<subscription>', SUB).replaceAll('<group>', 'shop-rg').replaceAll('<app>', 'shop-api')
    expect(filled).toBe(['az', ...real].map((a) => (/[\s"'`]/.test(a) ? JSON.stringify(a) : a)).join(' '))
  })
})

describe('no other way to the cloud', () => {
  it('only azRun.ts and awsRun.ts name the programs', () => {
    const src = join(__dirname, '..', '..', 'src')
    const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx|cjs|mjs|js)$/.test(n) ? [p] : [] })
    const named: string[] = []
    // 'aws' is also what the app calls that cloud: these name the cloud, never a program.
    const CLOUD_NAMED = ['shared/world/cloud.ts', 'main/index.ts', 'main/world/cloud/cloudIpc.ts', 'main/world/cloud/awsRead.ts', 'renderer/src/components/World/CloudPanel.tsx', 'renderer/src/components/World/useWorldCloud.ts']
    for (const f of files(src)) {
      const text = readFileSync(f, 'utf8')
      if (!/\b(az|aws)\b|azure\.cli/i.test(text)) continue
      const sf = ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true)
      const visit = (n: ts.Node): void => {
        if (ts.isStringLiteralLike(n) && /^((az|aws)(\.cmd|\.exe|\.bat)?|azure\.cli)$/i.test(n.text)) {
          const at = relative(src, f).split(sep).join('/')
          if (n.text.toLowerCase() !== 'aws' || !CLOUD_NAMED.includes(at)) named.push(at)
        }
        ts.forEachChild(n, visit)
      }
      visit(sf)
    }
    expect([...new Set(named)].filter((f) => !/^main\/world\/cloud\/(az|aws)(Run|Commands)\.ts$/.test(f))).toEqual([])
  }, 30_000)
})
