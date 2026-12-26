import { useEffect, useRef, useState } from 'react';
import { groupForTab } from '../runtime/tabGroups';
import type { BrowserAction, BrowserSnapshot, TabGroup, TabSession } from '../runtime/types';
import { chooseAgentColor, isAgentGroupColor, seededAgentColor, settleAgentColor, startSettle, type AgentPage, type SettleState } from './agentGroupColor';
import { LOGO_COLOURED_SHARE, iconColor, iconPending, tabIconSource, useIconColors } from './siteIconColor';

/** Round 101 (UI-8): keeps the colour of every agent tab group in step with what is open in it (ui/agentGroupColor.ts has the rules). The colour is written to the group (`tab.group.update` colour + `auto:true`, the
 *  browser's own "Automatic" colour flag), so the strip, the sidebar, the Mini rail, the colour menu and every other window draw it from the group like any other group's colour, and it comes back after a restart.
 *  A person who picks a colour for the group in its editor sets `auto:false` and the group keeps their pick: nothing here touches it. The icons are read by the browser's own reader (one read and one cache for
 *  the favicon ring, the tab glow and the folders): nothing is fetched. Mounted once per window (App). */

const siteOf = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, '') || url; } catch { return url; } };
const isWebPage = (tab: Pick<TabSession, 'url'>) => /^https?:/i.test(tab.url);

/** The groups that follow their pages: agent groups the person has not given a colour of their own (`auto` is false once they pick one). */
export const followsPages = (group: Pick<TabGroup, 'agent' | 'auto'>): boolean => !!group.agent && group.auto !== false;

/** A page's icon colour for the vote: a colour, null (no real colour, or an icon that cannot be read), and whether it is still being read (or the page still loads and has no icon yet). */
export function readPage(tab: Pick<TabSession, 'url' | 'favicon' | 'loading'>): { color: ReturnType<typeof iconColor>; waiting: boolean } {
  const src = tabIconSource(tab.url, tab.favicon);
  if (!src) return { color: null, waiting: !!tab.loading };
  const color = iconColor('', src, true, LOGO_COLOURED_SHARE);
  return { color: color === undefined ? null : color, waiting: color === undefined && iconPending('', src, LOGO_COLOURED_SHARE) };
}

/** The pages of an agent group, as the vote sees it: its web pages only (the chat tab is Acira's own page and votes for nothing). `waiting`: some icon is still being read. */
export function agentGroupPages(state: Pick<BrowserSnapshot, 'tabs' | 'tabGroups'>, groupId: string, activeAt: ReadonlyMap<string, number>, read: typeof readPage = readPage): { pages: AgentPage[]; waiting: boolean } {
  const pages: AgentPage[] = [];
  let waiting = false;
  state.tabs.forEach((tab, index) => {
    if (groupForTab(state, tab)?.id !== groupId || !isWebPage(tab)) return;
    const page = read(tab);
    waiting ||= page.waiting;
    pages.push({ site: siteOf(tab.url), color: page.color, recency: (activeAt.get(tab.id) ?? 0) + index * 1e-3 });
  });
  return { pages, waiting };
}

export function useAgentGroupColors(state: Pick<BrowserSnapshot, 'tabs' | 'tabGroups' | 'activeTabId'>, dispatch: (action: BrowserAction) => void): void {
  const following = state.tabGroups.filter(followsPages);
  // subscribe to the icon reads: a finished read renders again
  useIconColors(following.flatMap(group => state.tabs.filter(tab => groupForTab(state, tab)?.id === group.id && isWebPage(tab)).map(tab => ({ key: tab.id, site: '', src: tabIconSource(tab.url, tab.favicon), minShare: LOGO_COLOURED_SHARE }))));
  const activeAt = useRef(new Map<string, number>()), settled = useRef(new Map<string, SettleState>()), sent = useRef(new Map<string, { value: string; at: number }>());
  const [, wake] = useState(0);
  useEffect(() => { activeAt.current.set(state.activeTabId, Date.now()); }, [state.activeTabId]);
  useEffect(() => {
    const now = Date.now();
    let next: number | null = null;
    const ids = new Set(following.map(group => group.id));
    for (const map of [settled.current, sent.current]) for (const id of [...map.keys()]) if (!ids.has(id)) map.delete(id);
    for (const group of following) {
      const chatId = group.agent!.chatId;
      const { pages, waiting } = agentGroupPages(state, group.id, activeAt.current);
      const choice = { ...chooseAgentColor(chatId, pages), pending: waiting };
      // a group that does not wear one of the agent colours yet (saved before this) starts from the seed, drawn at once
      const shown = isAgentGroupColor(group.color) ? group.color : seededAgentColor(chatId);
      const known = settled.current.get(group.id);
      const step = settleAgentColor(known && known.shown === shown ? known : startSettle(shown, now), choice, now);
      settled.current.set(group.id, step.state);
      const value = `${step.state.shown}|auto`, last = sent.current.get(group.id);
      if ((step.state.shown !== group.color || group.auto !== true) && !(last && last.value === value && now - last.at < 1500)) {
        sent.current.set(group.id, { value, at: now });
        dispatch({ type: 'tab.group.update', id: group.id, patch: { color: step.state.shown, auto: true } });
      }
      if (step.wait !== null) next = next === null ? step.wait : Math.min(next, step.wait);
    }
    if (next === null) return undefined;
    // the dwell is a wait: look again when it is over
    const timer = setTimeout(() => wake(n => n + 1), next);
    return () => clearTimeout(timer);
  });
}
