import type { AgentStatus } from './wire'

const LABELS: Record<AgentStatus, string> = {
  starting: 'Starting',
  thinking: 'Thinking',
  waiting_for_input: 'Waiting for you',
  working: 'Working',
  idle: 'Idle',
  errored: 'Error',
  completed: 'Done',
  blocked: 'Blocked',
}

/** The words the phone uses for an agent's state. */
export function statusLabel(status: AgentStatus): string {
  return LABELS[status]
}

/** The state that wants the person's attention. */
export function needsAttention(status: AgentStatus): boolean {
  return status === 'waiting_for_input' || status === 'errored' || status === 'blocked'
}
