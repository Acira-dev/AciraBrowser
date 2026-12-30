import { useEffect, useMemo, useRef, useState } from 'react';
import type { BrowserSnapshot, TabSession } from '../../runtime/types';
import { useLiveMedia } from '../../components/MediaChip';
import { isLiveDownload, profileDownloads } from '../../ui/downloadActivity';
import { isPreviewRow } from '../../ui/previewMedia';
import { isSiteRow, useSidePanelState } from '../../ui/sidePanelSites';
import { downloadStays, newsUntil, openedBehind, orderItems, STAY, tabIds, type IslandItem } from './islandItems';
import { dropCode, useIslandTold, type Notch } from './islandStore';

/** What the island has to show now. `sounds`: other tabs' music and video; `news`: downloads and tabs opened behind; `on`: anything at all (timers and codes come with it). `hold`: the item whose card is open stays while it is. */
export function useIslandItems(state: BrowserSnapshot, ask: (notch: Notch | null) => { on: boolean; sounds: boolean; news: boolean }, hold: string | null): { items: IslandItem[]; near: number; notch: Notch | null } {
  const { live, main } = useLiveMedia(state), panel = useSidePanelState(), told = useIslandTold(ask(null).on), shows = ask(told.notch), [, look] = useState(0), clock = useRef(0);
  const downloads = useRef(new Map<string, { at: number; done?: number }>()), known = useRef<Set<string> | null>(null), behind = useRef<{ tab: TabSession; at: number } | null>(null);
  const now = Date.now(), list: IslandItem[] = [], seen = downloads.current;
  // ── A tab opened behind the one on screen ──
  const ids = useMemo(() => tabIds(state), [state.tabs, state.otherWorkspaceTabs]);
  if (known.current !== ids) {
    const fresh = shows.news ? openedBehind(known.current, state, tab => !tab.fromTab) : null;
    known.current = ids; if (fresh) behind.current = { tab: fresh, at: now };
  }
  if (behind.current) {
    const { tab, at } = behind.current, today = state.tabs.find(item => item.id === tab.id);
    if (!shows.news || !today || today.id === state.activeTabId || now - at >= STAY.tab && hold !== `tab:${tab.id}`) behind.current = null;
    else list.push({ kind: 'tab', id: `tab:${tab.id}`, at, tab: today });
  }
  for (const timer of told.timers) list.push({ kind: 'timer', id: `timer:${timer.id}`, at: timer.at, timer });
  const reads = state.settings.islandCodes === true; useEffect(() => { if (!reads) dropCode(); }, [reads]);
  if (reads) for (const code of told.codes) list.push({ kind: 'code', id: `code:${code.id}`, at: code.at, code });
  if (shows.news) for (const item of profileDownloads(state, state.activeBrowserProfileId)) {
    if (isLiveDownload(item) && !seen.has(item.id)) seen.set(item.id, { at: item.startedAt || now });
    const was = seen.get(item.id); if (was && !isLiveDownload(item) && was.done === undefined) was.done = now; else if (was && isLiveDownload(item)) delete was.done;
    const id = `download:${item.id}`;
    if (downloadStays(item, seen, now) || hold === id && was) list.push({ kind: 'download', id, at: was!.done ?? was!.at, item });
  }
  // ── Sound: never the page that is on screen ──
  if (shows.sounds) {
    const shown = new Set([state.activeTabId, ...state.windowUi.split?.tabIds?.includes(state.activeTabId) ? state.windowUi.split.tabIds : []]);
    for (const tab of live) if (isSiteRow(tab) ? panel.open !== tab.id : isPreviewRow(tab) ? !!tab.away : !shown.has(tab.id)) list.push({ kind: 'media', id: `media:${tab.id}`, at: tab.mediaAt ?? 0, tab, main: tab.id === main });
  }
  // What leaves by itself or is news no longer: one timer to the first that does, none while nothing does.
  const ends = Math.min(...[behind.current ? behind.current.at + STAY.tab : Infinity, ...[...seen.values()].map(was => was.done === undefined || now - was.done >= STAY.done ? Infinity : was.done + STAY.done), ...list.map(item => newsUntil(item)).filter(until => until > now)]);
  useEffect(() => { window.clearTimeout(clock.current); if (ends === Infinity) return; clock.current = window.setTimeout(() => look(n => n + 1), Math.max(30, ends - Date.now() + 20)); return () => window.clearTimeout(clock.current); }, [ends]);
  return { items: orderItems(list), near: told.near, notch: told.notch };
}
