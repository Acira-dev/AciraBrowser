// SPDX-License-Identifier: AGPL-3.0-only
import { DotMatrix } from './DotMatrix';
import { AgentTabLights } from './AgentTabLights';
import { LIGHTS } from '../ui/agentLights';
import type { ChatItem } from '../ui/agentChats';
import '../styles/agent-presence.css';

/** Round 101 (UI-11, founder S5: "the design of the icon of the chat is too trash"): the mark in a chat row's 16 px icon slot, from the ONE family the product uses for the agent (the toolbar's Agent button, the tab group's
 *  glyph): the browser's DotMatrix at 14 px through the `lights` path, never a stock speech bubble. working = the loader, needs you = the accent heartbeat, done (and a chat that is open in a tab) = the mark at rest (a diamond
 *  of four lit dots), stopped / did not finish / interrupted = the same grid with every light out. The agent view's rows (apps/agent-panel chats/ChatMark.tsx) draw the same marks. */
export function AgentChatMark({ kind, size = LIGHTS.size, reducedMotion }: { kind: ChatItem['kind']; size?: number; reducedMotion?: boolean }) {
  if (kind === 'needs') return <AgentTabLights state="needs" size={size} reducedMotion={reducedMotion}/>;
  if (kind === 'running') return <AgentTabLights state="working" size={size} reducedMotion={reducedMotion}/>;
  return <DotMatrix preset={kind === 'stopped' || kind === 'error' || kind === 'interrupted' ? 'off' : 'mark'} tone="ink" size={size} lights reducedMotion={reducedMotion ?? true} className="agent-lights agent-chat-rest"/>;
}
