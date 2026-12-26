// SPDX-License-Identifier: AGPL-3.0-only
// The agent's ONE sign (21 Dec 2026, @browser/features/agent-ui/Sign.tsx): a round field of dots, one shape per state, everywhere the panel says what the agent is doing. This file only names the panel's states:
// working = the light from the middle out, reading / preparing = across, needs you = the question mark in the accent, paused / stopped = two bars, done = the tick, idle / rest = the even field.
// Lit dots take the parent's `color`. Sizes: 13-14 in rows, 16 in lines, 22 in the head, 24 on its own.
import { Sign, type SignState } from '@browser/features/agent-ui/Sign'
import { reducedMotion } from './tokens'

export type AgentLightState = 'working' | 'reading' | 'needs' | 'paused' | 'done' | 'preparing' | 'idle' | 'rest' | 'stopped'
const SIGN: Record<AgentLightState, SignState> = { working: 'work', preparing: 'think', reading: 'think', needs: 'ask', paused: 'pause', done: 'done', idle: 'rest', rest: 'rest', stopped: 'pause' }

export function AgentLights({ state = 'working', size = 16, label, className }: { state?: AgentLightState; size?: 13 | 14 | 16 | 20 | 22 | 24; label?: string; className?: string }) {
  return <Sign state={SIGN[state]} size={size} reducedMotion={reducedMotion()} label={label} className={`ap-lights ${className ?? ''}`.trim()} />
}
