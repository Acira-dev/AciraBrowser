import type { BrowserAction, BrowserSnapshot } from '../runtime/types';
import { useAgentEnabled } from '../features/settings/agentSwitch';
import { useAgentGroupColors } from './useAgentGroupColors';
import { useLayoutEffect } from 'react';
import '../styles/agent-soft-look.css';

/** Round 101 (UI-8): draws nothing; keeps the colour of the window's agent tab groups in step with what is open in them (ui/useAgentGroupColors.ts). Mounted once in App, only while the agent is switched on
 *  (a group saved with the agent mark reads as an ordinary group when it is off, and keeps the colour it has). */
function Follower({ state, dispatch }: { state: Pick<BrowserSnapshot, 'tabs' | 'tabGroups' | 'activeTabId'>; dispatch: (action: BrowserAction) => void }) {
  useAgentGroupColors(state, dispatch);
  return null;
}
/** The look's mark (L2, 22 Dec 2026: the browser's chosen and floating things wear the soft glass, styles/agent-soft-look.css, all under this mark). Beta 15 (the team's decision, 24 Dec): the look
 *  follows the BROWSER, not the agent: every window is marked whatever the agent's switch says, a private and a Tor window too (they have no agent at all), and so is the overlay page (`?view=overlay`),
 *  where the menus, pop-ups and notices over a website are drawn. Only the mark: it reads nothing of the agent's and loads nothing of the agent's. The attribute keeps its first name (the rules and
 *  their tests hang on it). */
function Mark() { useLayoutEffect(() => { const root = document.documentElement; root.dataset.agentLook = 'soft'; return () => { delete root.dataset.agentLook; }; }, []); return null; }
export function AgentLookMark() { return <Mark />; }
export function AgentGroupColors({ state, dispatch }: { state: Pick<BrowserSnapshot, 'tabs' | 'tabGroups' | 'activeTabId'>; dispatch: (action: BrowserAction) => void }) {
  const agentOn = useAgentEnabled(); // the hook runs on every render; the condition below only chooses what to draw (tests/hooks-order.test.ts reads a hook inside a ternary as conditional)
  // the mark is the browser's (always); the follower of the agent's tab groups is the agent's (only while it is on)
  return <><Mark />{agentOn ? <Follower state={state} dispatch={dispatch} /> : null}</>;
}
