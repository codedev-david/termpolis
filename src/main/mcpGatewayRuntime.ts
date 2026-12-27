// mcpGatewayRuntime.ts
//
// The stateful edge around the pure gateway: where the server list and the policy live
// on disk, and where the audit log is flushed.
//
// Kept apart from `mcpGateway/` deliberately. Everything in that directory is pure and
// exhaustively unit-tested; this file is the part that touches fs and process state and
// therefore the part that cannot be. Keeping the boundary sharp is what lets the
// interesting logic — decide/scan/redact/audit — be tested without a filesystem.

import { existsSync, mkdirSync, readFileSync } from 'fs'
import { atomicWriteText } from './agentConfigIO'
import { offMainFiles } from './offMainFiles'
import { join } from 'path'
import { createGateway, defaultPolicy, type GatewayPolicy, type Transport } from './mcpGateway'
import type { GateDecision } from './mcpGateway/policy'
import type { ArgFinding } from './mcpGateway/guard'
import { transportFor, type ServerSpec } from './mcpGateway/client'
import { setGatewayAuditSink, type GatewayAuditEntry } from './mcpGateway/audit'
import { scanText } from './aiSecurity'

interface GatewayConfig {
  policy: GatewayPolicy
  servers: ServerSpec[]
}

let dir: string | null = null
let config: GatewayConfig = { policy: defaultPolicy(), servers: [] }
const transports = new Map<string, Transport>()

function configPath(): string {
  return join(dir as string, 'gateway.json')
}

export function initMcpGateway(userDataPath: string): void {
  if (!userDataPath || typeof userDataPath !== 'string') throw new Error('initMcpGateway: userDataPath required')
  dir = join(userDataPath, 'gateway')
  try {
    mkdirSync(dir, { recursive: true })
  } catch {
    /* the gateway degrades to in-memory rather than failing app startup */
  }
  // Reset first. `init` means "this userData path is now the state", so pointing the
  // gateway at a path with no config must yield the closed default — not whatever
  // allow-list happened to be in memory from a previous path.
  config = { policy: defaultPolicy(), servers: [] }
  try {
    if (existsSync(configPath())) {
      const parsed = JSON.parse(readFileSync(configPath(), 'utf8')) as Partial<GatewayConfig>
      config = {
        policy: { ...defaultPolicy(), ...(parsed.policy ?? {}) },
        servers: Array.isArray(parsed.servers) ? parsed.servers : [],
      }
    }
  } catch {
    // A corrupt config must fail SAFE, not open: keep the default policy (ask) and no
    // servers, rather than inheriting a half-parsed allow-list.
    config = { policy: defaultPolicy(), servers: [] }
  }

  setGatewayAuditSink((entry: GatewayAuditEntry) => {
    try {
      // One line per tool call an agent makes through the gateway: on the thread pool, not on the thread that echoes keystrokes.
      void offMainFiles.append(join(dir as string, 'gateway-audit.jsonl'), `${JSON.stringify(entry)}\n`).catch(() => { /* best effort */ })
    } catch {
      /* best effort — see recordGatewayCall */
    }
  })
}

function persist(): void {
  if (!dir) return
  try {
    atomicWriteText(configPath(), JSON.stringify(config, null, 2))
  } catch {
    /* best effort */
  }
}

export function getGatewayPolicy(): GatewayPolicy {
  return config.policy
}

export function setGatewayPolicy(policy: GatewayPolicy): void {
  config.policy = policy
  persist()
}

export function listGatewayServers(): ServerSpec[] {
  return [...config.servers]
}

export function addGatewayServer(spec: ServerSpec): void {
  config.servers = [...config.servers.filter(s => s.id !== spec.id), spec]
  transports.delete(spec.id)
  persist()
}

export function removeGatewayServer(id: string): void {
  config.servers = config.servers.filter(s => s.id !== id)
  const existing = transports.get(id) as (Transport & { dispose?: () => void }) | undefined
  try {
    existing?.dispose?.()
  } catch {
    /* best effort */
  }
  transports.delete(id)
  persist()
}

type BuiltinTransports = () => Transport[]

let builtinSource: BuiltinTransports | null = null

/**
 * Register the providers Termpolis ships itself (Lumopolis). `index.ts` calls this once the
 * pieces they need exist, so this module never imports their code. They are the ONLY transports
 * whose `trusted` flag survives: see `untrusted` below.
 */
export function setBuiltinTransports(fn: BuiltinTransports | null): void {
  builtinSource = fn
}

/** The registered built-ins. A source that throws or answers nonsense yields none: a broken
 *  built-in must not take the user's own servers down with it. */
function builtinTransports(): Transport[] {
  if (!builtinSource) return []
  try {
    const list = builtinSource()
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}

/** A transport made from user config, rebuilt here with `trusted: false` whatever the spec or
 *  the transport claimed. The flag must not be settable from `gateway.json`: a config entry that
 *  could mark itself trusted would skip the 'ask' prompt, which is the gateway's job. */
function untrusted(inner: Transport): Transport {
  return {
    id: inner.id,
    listTools: () => inner.listTools(),
    callTool: (tool, args) => inner.callTool(tool, args),
    dispose: () => (inner as Transport & { dispose?: () => void }).dispose?.(),
    trusted: false,
  } as Transport & { dispose: () => void }
}

/** Transports are memoised: stdio servers hold a live child process that must be reused
 *  across calls (MCP servers expect `initialize` once), and re-spawning per call would
 *  be both slow and protocol-wrong. The built-ins come last, and a config server with a
 *  built-in's id is skipped: it would otherwise shadow it (calls go to the first id match). */
function liveTransports(): Transport[] {
  const builtins = builtinTransports()
  const reserved = new Set(builtins.map(t => t.id))
  const out: Transport[] = []
  for (const spec of config.servers) {
    if (reserved.has(spec.id)) continue
    let transport = transports.get(spec.id)
    if (!transport) {
      transport = untrusted(transportFor(spec))
      transports.set(spec.id, transport)
    }
    out.push(transport)
  }
  out.push(...builtins)
  return out
}

export type GatewayPrompt = (server: string, tool: string, findings: ArgFinding[]) => Promise<GateDecision>

let promptHandler: GatewayPrompt | null = null

/**
 * Install the human in the loop.
 *
 * Injected rather than imported so this module stays free of `electron` — everything
 * here is testable in a bare node process, and reaching for `dialog` directly would end
 * that. `index.ts` registers the real one once a window exists.
 *
 * Until something registers one, `defaultDecision: 'ask'` still resolves to deny: the
 * wrapper below THROWS when no handler is set, and `resolveAsk` treats a throwing prompt
 * as "no human available", which fails closed. That is the same guarantee the previous
 * `prompt`-less construction gave, kept deliberately — a headless run must not silently
 * grant an external server everything.
 */
export function setGatewayPrompt(fn: GatewayPrompt | null): void {
  promptHandler = fn
}

const gateway = createGateway({
  getPolicy: () => config.policy,
  transports: liveTransports,
  scanSecrets: scanText,
  prompt: async (server, tool, findings) => {
    if (!promptHandler) throw new Error('mcp gateway: no prompt handler registered')
    return await promptHandler(server, tool, findings)
  },
})

export async function gatewayListTools(): Promise<unknown> {
  return await gateway.listTools()
}

export async function gatewayCall(opts: { tool: string; arguments?: unknown }): Promise<unknown> {
  const result = await gateway.callTool(opts.tool, opts.arguments ?? {})
  return result.ok ? { ok: true, text: result.text } : { ok: false, error: result.error }
}

export function disposeGateway(): void {
  for (const [, transport] of transports) {
    try {
      ;(transport as Transport & { dispose?: () => void }).dispose?.()
    } catch {
      /* best effort */
    }
  }
  transports.clear()
}
