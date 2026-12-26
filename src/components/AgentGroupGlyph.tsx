// SPDX-License-Identifier: AGPL-3.0-only
import { useMemo } from 'react';
import { DotMatrix, type MatrixPreset, type MatrixTone } from './DotMatrix';
import { AGENT_LIGHTS } from './AgentTabLights';
import { LIGHTS } from '../ui/agentLights';
import { useAgentTabs, type AgentTabs } from '../ui/agentTabs';
import { glyphState } from '../ui/agentGroupGlyphState';
import { useAgentEnabled } from '../features/settings/agentSwitch';
import '../styles/agent-presence.css';
import '../styles/agent-group.css';
import { systemReducedMotion } from '../ui/sharedMotion';

/** Round 101 (I3, spec 105 §4.1): the glyph on the chip of an agent tab group, and in the sidebar folder's icon slot. It mirrors the chat the group belongs to, on the browser's own 14 px matrix: a still frame at
 *  rest (four lit dots in a diamond), the loader while Acira works, the scan while a page is checked, the accent heartbeat when it needs you, a check for 4 s when it is done; the same canvas cross-fades between
 *  them, and it keeps animating while the group is folded. Nothing is drawn when the agent is switched off (a group saved with the mark then reads as an ordinary group). */
export function AgentGroupGlyph({ chatId, size = LIGHTS.size, reducedMotion }: { chatId: string; size?: number; reducedMotion?: boolean }) {
  const on = useAgentEnabled(), tabs = useAgentTabs();
  const mine = useMemo<AgentTabs>(() => Object.fromEntries(Object.entries(tabs).filter(([, tab]) => tab.chatId === chatId)), [tabs, chatId]);
  if (!on) return null;
  // every entry main sends for this chat (the pages its run holds and its own chat tab): the most urgent state wins
  const lit = glyphState(Object.values(mine).map(tab => tab.state));
  // the still mark at rest, the check when done, else the agent's own lights for that state (status is the glyph's, never the group colour's)
  const look: { preset: MatrixPreset; tone: MatrixTone } = lit === 'done' ? { preset: 'check', tone: 'ink' } : lit ? AGENT_LIGHTS[lit] : { preset: 'mark', tone: 'ink' };
  const quiet = reducedMotion ?? (systemReducedMotion());
  return <span className="agent-group-glyph" data-state={lit ?? 'rest'} aria-hidden="true"><DotMatrix preset={look.preset} tone={look.tone} size={size} lights reducedMotion={quiet} className="agent-lights agent-group-mark" /></span>;
}
