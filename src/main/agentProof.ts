// Who holds a terminal's input, proven (HOLD-C R7 H7-5): the account switch types a key to an agent only where the OS shows a pid
// proven to be that agent holding the input. A name the OS shows twice proves nothing (a pager, an editor, another node program). A pid
// is proven one of two ways, both kept here per terminal:
//
//   (i)  the Termpolis MCP server the agent started says so: its adapter reads the TERMPOLIS_TERMINAL_ID it inherited and posts that
//        and its parent's pid (mcpServer.ts POST /mcp/agent, stdio-adapter.cjs announceAgent);
//   (ii) the switch's own gated launch Enter: the program that came to hold the input right after it (switchGate.ts proveLaunch).
//
// Neither is enough alone: the switch's gate counts a pid only where both of its bracketing answers from the OS show it holding the
// terminal's input. Nothing here reads another process's command line.

/** How many pids a terminal keeps, newest last: an agent, the one it replaced, and their interpreters. */
export const AGENT_PIDS_MAX = 4

const proofs = new Map<string, number[]>()

/** Notes `pid` as one an agent in `terminalId` runs as. */
export function noteAgentPid(terminalId: string, pid: number): void {
  if (!Number.isSafeInteger(pid) || pid <= 0) return
  const list = (proofs.get(terminalId) ?? []).filter((p) => p !== pid)
  list.push(pid)
  proofs.set(terminalId, list.slice(-AGENT_PIDS_MAX))
}

/** The pids noted for `terminalId`, newest last; none where nothing was noted. */
export function agentPids(terminalId: string): number[] {
  return [...(proofs.get(terminalId) ?? [])]
}

/** Forgets what was noted for `terminalId`: its terminal ended. */
export function clearAgentProof(terminalId: string): void {
  proofs.delete(terminalId)
}
