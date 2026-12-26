import { useCallback, useRef, useState } from 'react';
import { t } from '../i18n';
import { CheckMark } from './CheckMark';
import { MessageSquare } from './AppIcons';
import { AgentTabLights } from './AgentTabLights';
import { DotMatrix } from './DotMatrix';
import { LIGHTS } from '../ui/agentLights';
import { useAgentButtonShown } from '../ui/agentButtonShown';
import { agentBridge, agentLive, useAgentTabs } from '../ui/agentTabs';
import '../styles/agent-presence.css';

/** Audit 99 D4: below this width of the address field (CSS px) the "Review" chip is drawn as an icon, so the page's address is never pushed out of the field and the chip's word is never cut ("Revie"). */
export const AGENT_ADDRESS = Object.freeze({ compactBelow: 400 });

/** Whether the address field this status sits in is narrower than AGENT_ADDRESS.compactBelow, and the ref to hang on the status. */
function useNarrowField(): [boolean, (node: HTMLElement | null) => void] {
  const [narrow, setNarrow] = useState(false), watch = useRef<ResizeObserver | null>(null);
  const ref = useCallback((node: HTMLElement | null) => {
    watch.current?.disconnect(); watch.current = null;
    const field = node?.closest<HTMLElement>('.address-bar');
    if (!field) return;
    const read = () => setNarrow(field.clientWidth > 0 && field.clientWidth < AGENT_ADDRESS.compactBelow);
    read();
    if (typeof ResizeObserver === 'function') { watch.current = new ResizeObserver(read); watch.current.observe(field); }
  }, []);
  return [narrow, ref];
}

/** The address field of a page Acira works on (98 §A, 96 §4.7, 99 CHR-1): a 24 px button holding the agent's lights (14 px; unlit grid always drawn, loader working, scan checking, accent heartbeat
 * needs you, still while you have the tab) that opens the presence menu (Go to chat, Take over / Hand back, Stop this task, Stop all tasks), and
 * beside it one soft-accent "Review" chip (the browser's own address chip: 22 px, 4 px radius, tinted fill; an icon in a narrow field) when the run needs you (it opens the run's chat). Done: a quiet check for the 4 s main keeps it. Nothing for any
 * other tab, and no Stop square: Stop lives in the menu, in the composer and in the pill. */
export function AgentAddressStatus({ tabId, reducedMotion, menuOpen, onMenu }: { tabId: string; reducedMotion?: boolean; menuOpen?: boolean; onMenu?: (anchor: { x: number; y: number; width: number; height: number }) => void }) {
  const agent = useAgentTabs()[tabId], [narrow, ref] = useNarrowField(), buttonShown = useAgentButtonShown();
  if (!agent) return null;
  if (!agentLive(agent.state)) return <span className="address-agent-run" data-state="done" aria-hidden="true"><CheckMark size={12}/></span>;
  const name = t('agent.presence.menu'), tip = t(({ working: 'agent.presence.tipWorking', checking: 'agent.presence.tipChecking', needs: 'agent.presence.tipNeeds', control: 'agent.presence.tipControl' } as const)[agent.state]), review = t('agent.presence.review');
  return <span ref={ref} className="address-agent-run" data-state={agent.state}>
    <button type="button" className="address-agent-run-lights" aria-label={name} title={tip} data-popup-trigger aria-haspopup="menu" aria-expanded={menuOpen === true} onClick={event => { const r = event.currentTarget.getBoundingClientRect(); onMenu?.({ x: r.x, y: r.y, width: r.width, height: r.height }); }}>
      {/* ONE animated mark in the toolbar row: the Agent button's. While it is on the row this one is still (the mark, the steady accent for needs you); hidden or folded away, it animates. */}
      {buttonShown ? <DotMatrix preset={agent.state === 'needs' ? 'needsYou' : 'mark'} tone={agent.state === 'needs' ? 'accent' : 'ink'} size={LIGHTS.size} lights reducedMotion className="agent-lights"/> : <AgentTabLights state={agent.state} reducedMotion={reducedMotion}/>}
    </button>
    {agent.state === 'needs' && <button type="button" className="address-agent-run-review" data-compact={narrow || undefined} aria-label={narrow ? review : undefined} title={narrow ? review : undefined} onClick={() => { void agentBridge()?.showChat?.(agent.chatId); }}>{narrow ? <MessageSquare size={14} aria-hidden="true"/> : review}</button>}
  </span>;
}
