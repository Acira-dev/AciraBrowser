// SPDX-License-Identifier: AGPL-3.0-only
// The mark of a session in the activity log: the agent's own dots, one shape per state (ui/Lights.tsx). A chat list's rows have no such mark (24 Dec 2026): theirs is chats/RowMark.tsx, and only where there is something to say.
import { AgentLights, type AgentLightState } from '../ui/Lights'

export type ChatMarkKind = 'working' | 'needs' | 'done' | 'stopped'
const LIGHT: Record<ChatMarkKind, AgentLightState> = { working: 'working', needs: 'needs', done: 'rest', stopped: 'stopped' }
export const ChatMark = ({ kind }: { kind: ChatMarkKind }) => <AgentLights state={LIGHT[kind]} size={14} />
