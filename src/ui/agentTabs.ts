import { useEffect, useState } from 'react';
import { agentApi, useAgentEnabled } from '../features/settings/agentSwitch';

/** The agent's presence on its tabs (96-native-agent-design.md §4.7, 98 §B), from main through aciraAgentic.onState (chrome-preload.cjs checks the
 * shape): 'working' = Acira acts there (loader lights in the tab's icon slot), 'checking' = the isolated investigator is looking at something
 * (scan lights), 'needs' = it waits for the person (accent heartbeat, accent-soft fill, one pulse, "Review" in the address field), 'control' = the
 * person has the tab (still lights; Hand back is in the presence menu), 'done' = the run just ended (a check for 4 s). `chatId` is the run's chat,
 * for Review and Go to chat. */
export type AgentTabState = 'working' | 'checking' | 'needs' | 'control' | 'done';
/** The states that carry lights (everything but the check). */
export type AgentLiveState = Exclude<AgentTabState, 'done'>;
export interface AgentTab { state: AgentTabState; chatId?: string }
export type AgentTabs = Readonly<Record<string, AgentTab>>;
/** UX pass FA (U2-16): main names an Acira (chat) page tab by the state of its OWN chat's run under this key, apart from the tabs a run holds, so the lights in the address field and the presence menu (which look a tab id up) never see it. */
export const chatTabKey = (tabId: string): string => `chat:${tabId}`;
export const isChatTabKey = (key: string): boolean => key.startsWith('chat:');

type Raw = { tabs?: Record<string, { s?: string; c?: string }>; running?: number; awaiting?: number; liveTotal?: number };
/** What the chrome's preload offers (window.aciraAgentic). Every call after `state` is feature-detected: an older preload simply offers fewer rows. */
export interface AgentBridge {
  state?: () => Raw | undefined; onState?: (listener: (state: Raw) => void) => (void | (() => void));
  stopAll?: () => Promise<unknown>; stopTab?: (tabId: string) => Promise<unknown>; showChat?: (chatId?: string) => Promise<unknown>;
  takeOver?: (tabId: string) => Promise<unknown>; handBack?: (tabId: string) => Promise<unknown>;
  look?: (settings: Record<string, unknown>) => Promise<unknown>;
  /** 99 B6/B7: Acira's pages menu rows: Keep as tab (the tab menu), Close Acira's pages (the group chip menu). */
  pages?: (request: { action: 'keep'; tabId: string } | { action: 'closeAll'; groupId?: string }) => Promise<unknown>;
}
const EMPTY: AgentTabs = Object.freeze({});
const STATES = new Set<AgentTabState>(['working', 'checking', 'needs', 'control', 'done']);
/** A tab with lights (not the check). */
export const agentLive = (state: AgentTabState | undefined): state is AgentLiveState => state !== undefined && state !== 'done';

/** Main's map, checked again at the edge: anything that is not the promised shape is no presence. */
export function readAgentTabs(raw: unknown): AgentTabs {
  const tabs = raw && typeof raw === 'object' ? (raw as Raw).tabs : undefined;
  if (!tabs || typeof tabs !== 'object') return EMPTY;
  const out: Record<string, AgentTab> = {};
  for (const [id, v] of Object.entries(tabs)) {
    if (!v || typeof v !== 'object' || !STATES.has(v.s as AgentTabState)) continue;
    out[id] = { state: v.s as AgentTabState, ...(typeof v.c === 'string' && v.c ? { chatId: v.c } : {}) };
  }
  return Object.keys(out).length ? out : EMPTY;
}

export const agentBridge = (): AgentBridge | undefined => agentApi<AgentBridge>(); // R101 UI-1: undefined while the agent is switched off (settings/agentSwitch.ts)

/** Runs and waits across every window of the browser (main's `liveTotal`); an older main that does not send it: this window's count. */
export function liveTotalOf(raw: unknown): number {
  const state = (raw && typeof raw === 'object' ? raw : {}) as Raw;
  const total = Number(state.liveTotal);
  if (state.liveTotal !== undefined && Number.isFinite(total)) return Math.max(0, Math.floor(total));
  return Math.max(0, Number(state.running) || 0) + Math.max(0, Number(state.awaiting) || 0);
}

/** Which calls the bridge offers (a row for a call that does not exist would do nothing, so it is not drawn). */
export interface AgentCaps { chat: boolean; takeOver: boolean; handBack: boolean; stopTab: boolean; stopAll: boolean }
export function agentCaps(api: AgentBridge | undefined = agentBridge()): AgentCaps {
  const has = (name: keyof AgentBridge) => typeof api?.[name] === 'function';
  return { chat: has('showChat'), takeOver: has('takeOver'), handBack: has('handBack'), stopTab: has('stopTab'), stopAll: has('stopAll') };
}

export type PresenceRow = 'chat' | 'takeOver' | 'handBack' | 'stop' | 'stopAll';
/** The presence menu on the address field (98 §A): Go to chat · Take over (working) / Hand back to Acira (control), THE divider, Stop this task ·
 *  Stop all tasks (only when two or more runs are live anywhere). Take over is not offered while the investigator checks or the run waits for
 *  a decision (the pill hides it there too). `controls` and `stops` are the two groups; the divider sits between them. */
export function presenceMenuRows(agent: AgentTab | undefined, liveTotal: number, caps: AgentCaps): { controls: PresenceRow[]; stops: PresenceRow[] } {
  if (!agent || !agentLive(agent.state)) return { controls: [], stops: [] };
  const controls: PresenceRow[] = [];
  if (caps.chat) controls.push('chat');
  if (agent.state === 'working' && caps.takeOver) controls.push('takeOver');
  if (agent.state === 'control' && caps.handBack) controls.push('handBack');
  const stops: PresenceRow[] = [];
  if (caps.stopTab) stops.push('stop');
  if (liveTotal >= 2 && caps.stopAll) stops.push('stopAll');
  return { controls, stops };
}
/** The tab's context menu when a run holds the tab (98 §A): Go to chat · Stop Acira on this tab · Stop all tasks (two or more live runs). */
export function tabMenuAgentRows(agent: AgentTab | undefined, liveTotal: number, caps: AgentCaps): PresenceRow[] {
  if (!agent || !agentLive(agent.state)) return [];
  const rows: PresenceRow[] = [];
  if (caps.chat) rows.push('chat');
  if (caps.stopTab) rows.push('stop');
  if (liveTotal >= 2 && caps.stopAll) rows.push('stopAll');
  return rows;
}
/** 99 B6/B7: the pages Acira opened and still holds in this window (tab ids, main's `agentPages`) and the tab group that holds them (`agentGroup`, a group id or null).
 *  The tab menu's "Keep as tab" is for one of those pages; the group chip menu's "Close Acira's pages" is for that group only. Both rows need `pages` on the bridge. */
export interface AgentPagesState { pages: readonly string[]; group: string | null; /** Round 101 (I3): one group per chat, so every group of this window that holds Acira pages. */ groups: readonly string[]; /** Round 101 (4.3): the chat tabs of this window that show a FORK of another chat (main's `forkTabs`): they wear the fork glyph after their title. */ forks: readonly string[] }
const NO_PAGES: AgentPagesState = Object.freeze({ pages: Object.freeze([]) as readonly string[], group: null, groups: Object.freeze([]) as readonly string[], forks: Object.freeze([]) as readonly string[] });
export function readAgentPages(raw: unknown): AgentPagesState {
  const state = (raw && typeof raw === 'object' ? raw : {}) as { agentPages?: unknown; agentGroup?: unknown; agentGroups?: unknown; forkTabs?: unknown };
  const pages = Array.isArray(state.agentPages) ? state.agentPages.filter((id): id is string => typeof id === 'string' && id.length > 0).slice(0, 48) : [];
  const group = typeof state.agentGroup === 'string' && state.agentGroup ? state.agentGroup : null;
  const groups = Array.isArray(state.agentGroups) ? state.agentGroups.filter((id): id is string => typeof id === 'string' && id.length > 0).slice(0, 24) : group ? [group] : [];
  const forks = Array.isArray(state.forkTabs) ? state.forkTabs.filter((id): id is string => typeof id === 'string' && id.length > 0).slice(0, 24) : [];
  return pages.length || group || groups.length || forks.length ? { pages, group, groups, forks } : NO_PAGES;
}
/** Whether this tab gets "Keep as tab" and whether this group gets "Close Acira's pages" (the bridge has to offer `pages`, an older one has no such rows). */
export const keepRowFor = (pages: AgentPagesState, tabId: string | undefined, api: AgentBridge | undefined = agentBridge()): boolean => Boolean(tabId) && typeof api?.pages === 'function' && pages.pages.includes(tabId as string);
export const closePagesRowFor = (pages: AgentPagesState, groupId: string | undefined, api: AgentBridge | undefined = agentBridge()): boolean => Boolean(groupId) && typeof api?.pages === 'function' && (pages.group === groupId || pages.groups.includes(groupId as string));

/** How many 30 px rows the agent adds to the tab menu of `tabId` right now (popup.ts tabMenuRows; the measured height corrects the divider). */
export function agentTabMenuRows(tabId: string | undefined): number {
  if (!tabId) return 0;
  const api = agentBridge(); let raw: Raw | undefined;
  try { raw = api?.state?.(); } catch { return 0; }
  const tabs = readAgentTabs(raw), own = tabs[tabId], agent = own ?? tabs[chatTabKey(tabId)];
  return tabMenuAgentRows(agent, liveTotalOf(raw), agentCaps(api)).filter(kind => own || kind !== 'chat').length + (keepRowFor(readAgentPages(raw), tabId, api) ? 1 : 0);
}
/** How many 30 px rows the agent adds to the group chip menu of `groupId` (popup.ts: Close Acira's pages, only for the group that holds Acira's pages). */
export function agentGroupMenuRows(groupId: string | undefined): number {
  if (!groupId) return 0;
  const api = agentBridge(); let raw: Raw | undefined;
  try { raw = api?.state?.(); } catch { return 0; }
  return closePagesRowFor(readAgentPages(raw), groupId, api) ? 1 : 0;
}

/** 98 D16: the chrome's EFFECTIVE look, pushed to the agent surfaces through aciraAgentic.look(): the appearance settings main already knows plus the three
 *  values it cannot derive from the stored settings (the desktop's accent, the toolbar's frame tint, the private / Tor finish). Plain booleans, numbers and
 *  short strings only: nothing else of the settings leaves the interface. */
export const AGENT_LOOK_KEYS = ['colorPreset', 'accentColor', 'browserTint', 'glassOpacity', 'surfaceColor', 'sidebarColor', 'toolbarColor', 'tabColor', 'interfaceScale', 'reducedTransparency', 'reducedMotion', 'animationSpeed', 'systemAccent', 'frameTint', 'windowFinish', 'frameMaterial', 'frameAngle', 'template', 'colourSource'] as const;
export function agentLookOf(effective: unknown): Record<string, boolean | number | string> {
  const source = (effective && typeof effective === 'object' ? effective : {}) as Record<string, unknown>, out: Record<string, boolean | number | string> = {};
  for (const key of AGENT_LOOK_KEYS) {
    const value = source[key];
    if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)) || (typeof value === 'string' && value.length > 0 && value.length <= 64)) out[key] = value;
  }
  return out;
}

/** Every tab the agent is on in this window, kept current. Equal maps keep their identity, so rows only render again on a real change. */
export function useAgentTabs(): AgentTabs {
  const enabled = useAgentEnabled();
  const [tabs, setTabs] = useState<AgentTabs>(() => readAgentTabs(agentBridge()?.state?.()));
  useEffect(() => {
    const api = agentBridge();
    if (!api?.onState) { setTabs(old => (Object.keys(old).length ? readAgentTabs(undefined) : old)); return; } // the agent was switched off: no lights, no agent rows
    const off = api.onState(next => setTabs(old => { const value = readAgentTabs(next); return JSON.stringify(value) === JSON.stringify(old) ? old : value; }));
    return typeof off === 'function' ? off : undefined;
  }, [enabled]);
  return tabs;
}

/** 99 B6/B7: Acira's pages and their group in this window (see AgentPagesState), kept current. Equal values keep their identity. */
export function useAgentPages(): AgentPagesState {
  const enabled = useAgentEnabled();
  const [pages, setPages] = useState<AgentPagesState>(() => { try { return readAgentPages(agentBridge()?.state?.()); } catch { return NO_PAGES; } });
  useEffect(() => {
    const api = agentBridge();
    if (!api?.onState) { setPages(old => (old === NO_PAGES ? old : NO_PAGES)); return; }
    const off = api.onState(next => setPages(old => { const value = readAgentPages(next); return JSON.stringify(value) === JSON.stringify(old) ? old : value; }));
    return typeof off === 'function' ? off : undefined;
  }, [enabled]);
  return pages;
}
