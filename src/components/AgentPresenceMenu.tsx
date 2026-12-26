import { Fragment, useEffect, useRef, type ReactNode } from 'react';
import { t } from '../i18n';
import { Bookmark, MessageSquare, Pause, Play, Square, SquareStack, X } from './AppIcons';
import type { BrowserMenuIcon } from './BrowserMenu';
import { useAgentState } from '../features/newtab/AgentNewTabComposer';
import { agentBridge, agentCaps, agentLive, chatTabKey, closePagesRowFor, keepRowFor, presenceMenuRows, tabMenuAgentRows, useAgentPages, useAgentTabs, type PresenceRow } from '../ui/agentTabs';

/** The browser popup sheet's own row helper (App.tsx `Popup`'s `row`): a 30 px `.menu-row` with a 16 px icon, the label and an optional key. */
export type MenuRow = (label: string, Icon: BrowserMenuIcon, action: () => void, hint?: string, tip?: string) => ReactNode;

/** Mod+Shift+. stays "Stop all tasks" (98, founder decision 3): the row says so. */
const STOP_ALL_KEY = 'Ctrl Shift .';
const ICONS: Record<PresenceRow, BrowserMenuIcon> = { chat: MessageSquare, takeOver: Pause, handBack: Play, stop: Square, stopAll: SquareStack };

/** What a row does: it closes the sheet first, then asks main (every call is feature-detected on the bridge; a missing one has no row). */
const act = (kind: PresenceRow, tabId: string, chatId: string | undefined, close: () => void) => () => {
  const api = agentBridge();
  close();
  if (kind === 'chat') void api?.showChat?.(chatId);
  else if (kind === 'takeOver') void api?.takeOver?.(tabId);
  else if (kind === 'handBack') void api?.handBack?.(tabId);
  else if (kind === 'stop') void api?.stopTab?.(tabId);
  else void api?.stopAll?.();
};

/** The words: the address field's presence menu and the tab's context menu name the same actions slightly differently. */
const words = (kind: PresenceRow, scope: 'presence' | 'tab'): string => scope === 'presence'
  ? { chat: t('agent.presence.goToChat'), takeOver: t('agent.presence.takeOver'), handBack: t('agent.presence.handBack'), stop: t('agent.presence.stopTask'), stopAll: t('agent.presence.stopAll') }[kind]
  : { chat: t('tabmenu.agentGoToChat'), takeOver: t('agent.presence.takeOver'), handBack: t('agent.presence.handBack'), stop: t('tabmenu.agentStop'), stopAll: t('tabmenu.agentStopAll') }[kind];

/** The address field's presence menu (98 §A, 'toolbar-context' node `agent-presence`): Go to chat · Take over (working) / Hand back to Acira (control),
 *  THE divider, Stop this task · Stop all tasks (two or more runs live anywhere). It is a window on the run holding the active tab: when the run goes
 *  away the sheet closes. */
export function AgentPresenceMenu({ tabId, row, close }: { tabId: string; row: MenuRow; close: () => void }) {
  const agent = useAgentTabs()[tabId], { liveTotal } = useAgentState();
  const closeRef = useRef(close); closeRef.current = close;
  const live = agentLive(agent?.state);
  useEffect(() => { if (!live) closeRef.current(); }, [live]);
  const { controls, stops } = presenceMenuRows(agent, liveTotal, agentCaps());
  const draw = (kind: PresenceRow) => <Fragment key={kind}>{row(words(kind, 'presence'), ICONS[kind], act(kind, tabId, agent?.chatId, close), kind === 'stopAll' ? STOP_ALL_KEY : undefined)}</Fragment>;
  if (!controls.length && !stops.length) return null;
  // THE divider separates two groups; between two single rows (Go to chat / Stop this task, while the run waits for the person) it only cuts a short menu in two, so it is left out (audit 99 D8)
  return <>{controls.map(draw)}{controls.length > 0 && stops.length > 0 && controls.length + stops.length > 2 && <hr/>}{stops.map(draw)}</>;
}

/** The tab's context menu, first rows (strip and sidebar rows): Go to chat · Keep as tab (a page Acira opened and still holds) · Stop Acira on this tab · Stop all tasks (two or more runs), then THE divider.
 *  Nothing when no run holds the tab and it is not one of Acira's pages. */
export function AgentTabMenuRows({ tabId, row, close }: { tabId: string; row: MenuRow; close: () => void }) {
  const tabs = useAgentTabs(), own = tabs[tabId], agent = own ?? tabs[chatTabKey(tabId)], { liveTotal } = useAgentState(), pages = useAgentPages();
  // UX pass FA (U2-24): an Acira chat tab of a chat that runs has Stop this task too (the tab is the chat: no "Go to chat" on itself)
  const rows = tabMenuAgentRows(agent, liveTotal, agentCaps()).filter(kind => own || kind !== 'chat');
  const keep = keepRowFor(pages, tabId);
  if (!rows.length && !keep) return null;
  const draw = (kind: PresenceRow) => <Fragment key={kind}>{row(words(kind, 'tab'), ICONS[kind], act(kind, tabId, agent?.chatId, close), kind === 'stopAll' ? STOP_ALL_KEY : undefined)}</Fragment>;
  /* Keep as tab sits after Go to chat and before the stops */
  const first = rows.filter(kind => kind === 'chat'), rest = rows.filter(kind => kind !== 'chat');
  return <>{first.map(draw)}{keep && row(t('tabmenu.agentKeep'), Bookmark, () => { close(); void agentBridge()?.pages?.({ action: 'keep', tabId }); })}{rest.map(draw)}<hr/></>;
}

/** The tab group chip's menu: "Close Acira's pages" (round 101: one group per chat, each its own), only for a group that holds Acira's pages (it closes the ones the person never looked at or kept: main decides which). */
export function AgentGroupMenuRows({ groupId, row, close }: { groupId: string | undefined; row: MenuRow; close: () => void }) {
  const pages = useAgentPages();
  if (!closePagesRowFor(pages, groupId)) return null;
  return <><hr/>{row(t('tabmenu.agentClosePages'), X, () => { close(); void agentBridge()?.pages?.({ action: 'closeAll', ...(groupId ? { groupId } : {}) }); })}</>;
}
