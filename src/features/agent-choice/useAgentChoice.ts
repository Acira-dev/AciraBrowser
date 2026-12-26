// SPDX-License-Identifier: AGPL-3.0-only
/* R101 UI-14: the New Tab box's controls row reads and sets "which AI, how much to ask" here. The facts come from main (window.aciraAgentic.setup: `composer-choices` and `composer-models`,
 * the same channel first-run setup uses; main checks the sender), the rules from choice.ts (shared words and logic with the side panel's composer: names.ts). What the person picks is for the chat
 * that starts from THIS tab's box; it lives here, per tab, until that chat starts or the page goes. PICK (23 Nov): a pick of a model, level or Fast is ALSO saved at once as the default of its AI
 * (main's `composer-default`: the same settings the side panel's menu writes), so the next chat starts with it and it survives a restart. There is no separate "Use for new chats". */
import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import { agentApi } from '../settings/agentSwitch';
import { connectionTitle, listFromMain, shortModelName, type ModelChoices, type PostureId } from './names';
import { defaultSelection, readSnapshot, requestChoice, shownModel, type ComposerSnapshot, type ModelPick, type RequestChoice } from './choice';
import { effortKey, splitChipName } from './menu';
import { setAiName } from '../../i18n';

type Ask = (request: Record<string, unknown>) => Promise<unknown>;
const ask = (): Ask | undefined => agentApi<{ setup?: Ask }>()?.setup;

interface Picks { posture?: PostureId; model?: ModelPick; tabs: string[] }
const EMPTY: Picks = { tabs: [] };
const picks = new Map<string, Picks>();
const listeners = new Set<() => void>();
let snapshot: ComposerSnapshot | null = null, snapshotAt = 0, snapshotJob: Promise<void> | null = null;
let lists: Record<string, ModelChoices | undefined> = {}, listsAt = 0, listsJob: Promise<void> | null = null;
let version = 0;
const bump = () => { version += 1; for (const listener of listeners) listener(); };

/** Premium pass: the AI the next chat starts with ("Claude", "ChatGPT") is the actor in the sentences of the browser's own screens (the New Tab box, the address bar, Settings). Same short name as the panel's chip. */
/** The popups of the window (a menu, the presence menu) are views of their own that open and close all the time: the last name is kept for them, so their first frame already names the AI. */
const NAME_KEY = 'acira-ai-name';
try { const kept = localStorage.getItem(NAME_KEY); if (kept) setAiName(kept); } catch { /* no storage: the name arrives with the first read */ }
/** The agent was switched off: no AI is named and the kept name goes (App.tsx). */
export function forgetAiName(): void { setAiName(''); keepName(''); }
function keepName(name: string): void { try { if (name) localStorage.setItem(NAME_KEY, name); else localStorage.removeItem(NAME_KEY); } catch { /* not kept */ } }

/** Main names the AI in the glow's pill and toast too (desktop/agent/host-ai.cjs): told whenever the name changes. */
let toldMain: string | null = null;
function tellMain(name: string): void { keepName(name); if (name === toldMain) return; toldMain = name; const call = ask(); if (call) void call({ action: 'ai-name', name }).catch(() => undefined); }
export function defaultAiName(now: ComposerSnapshot | null): string {
  return shortAiName(shownModel(now, undefined), now);
}
/** The short name of the AI `shown` stands for ("Claude", "ChatGPT", a coding agent's own name): the words of the panel chip's AI key, also beside the logo of the New Tab box's AI key. */
export function shortAiName(shown: ReturnType<typeof shownModel>, now: ComposerSnapshot | null): string {
  if (shown.kind === 'none') return '';
  const head = (name: string) => name.split(' (')[0]!.split(' · ')[0]!.trim() || name.trim();
  if (shown.kind === 'agent') return head(now?.codingAgent?.name ?? shown.label);
  const provider = now?.providers.find(p => p.id === shown.providerId);
  return head(splitChipName(shortModelName(shown.label)).ai ?? (provider ? connectionTitle(provider) : shown.label));
}
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

const SNAPSHOT_TTL = 15_000, LISTS_TTL = 5 * 60_000;

/** Reads the defaults and the connected AIs again (at most every 15 s unless `force`). Never throws: no answer leaves what is there. */
export function refreshChoices(force = false): Promise<void> {
  const call = ask();
  if (!call) return Promise.resolve();
  if (snapshotJob) return snapshotJob;
  if (!force && snapshot && Date.now() - snapshotAt < SNAPSHOT_TTL) return Promise.resolve();
  snapshotJob = call({ action: 'composer-choices' }).then(raw => { const next = readSnapshot(raw); if (next) { snapshot = next; snapshotAt = Date.now(); { const name = defaultAiName(next); setAiName(name); tellMain(name); } bump(); } }, () => undefined).finally(() => { snapshotJob = null; });
  return snapshotJob;
}

/** Each connected AI's model list (the same `providers.models` the panel's chip reads), once the switcher opens. A list that cannot be read leaves the saved model. */
export function loadModelLists(force = false): Promise<void> {
  const call = ask(), current = snapshot;
  if (!call || !current) return Promise.resolve();
  if (listsJob) return listsJob;
  if (!force && Date.now() - listsAt < LISTS_TTL && current.providers.every(p => lists[p.id])) return Promise.resolve();
  listsJob = Promise.all(current.providers.filter(p => p.kind !== 'acira').map(p => call({ action: 'composer-models', providerId: p.id }).then(raw => {
    lists = { ...lists, [p.id]: listFromMain(p.id, p.model, raw) };
  }, () => undefined))).then(() => { listsAt = Date.now(); bump(); }).finally(() => { listsJob = null; });
  return listsJob;
}

const read = (tabId: string): Picks => picks.get(tabId) ?? EMPTY;
const write = (tabId: string, next: Picks) => { if (!next.posture && !next.model && next.tabs.length === 0) picks.delete(tabId); else picks.set(tabId, next); bump(); };

/** FIX-MENU: the last pick of one model is remembered (here at once, in main's settings for every other place that reads it). Only a coding agent's pick goes this way; an AI's pick is saved by `saveDefault`. */
function remember(providerId: string, model: string, pick: string | undefined): void {
  if (snapshot) { snapshot = { ...snapshot, modelEfforts: { ...(snapshot.modelEfforts ?? {}), [effortKey(providerId, model)]: pick ?? '' } }; bump(); }
  const call = ask();
  if (call) void call({ action: 'composer-remember', providerId, model, effort: pick ?? '' }).catch(() => undefined);
}

/** PICK: what the person just picked for one of their AIs becomes that AI's default (and the default AI) at once, and is read back from main. The snapshot is updated first so the next box opens with it. */
function saveDefault(pick: ModelPick): void {
  const call = ask(), now = snapshot, provider = now?.providers.find(p => p.id === pick.providerId);
  if (!call || !now || !provider || provider.kind === 'acira') return;
  const model = pick.model ?? provider.model, effort = pick.effort ?? '';
  const { defaultEffort: _was, ...rest } = now;
  snapshot = { ...rest, defaultProviderId: provider.id, providers: now.providers.map(p => p.id === provider.id ? { ...p, model } : p), ...(effort ? { defaultEffort: { providerId: provider.id, model, effort } } : {}), modelEfforts: { ...(now.modelEfforts ?? {}), [effortKey(provider.id, model)]: effort } };
  { const name = defaultAiName(snapshot); setAiName(name); tellMain(name); }
  bump();
  void call({ action: 'composer-default', providerId: provider.id, model, effort }).then(() => refreshChoices(true), () => undefined);
}

/** Forgets this tab's picks (its chat started, or the box was left): the next time starts from the defaults again. */
export function forgetPicks(tabId: string): void { if (picks.delete(tabId)) bump(); }

export interface AgentChoice {
  /** The defaults and the connected AIs have arrived. */
  ready: boolean;
  snapshot: ComposerSnapshot | null;
  /** How much to ask for this chat: the pick, else the default. */
  posture: PostureId;
  shown: ReturnType<typeof shownModel>;
  lists: Record<string, ModelChoices | undefined>;
  tabs: readonly string[];
  setPosture(posture: PostureId): void;
  setModel(pick: ModelPick): void;
  /** MODEL-MENU: the "Thinking" level of the model in use (undefined = the model's own). */
  setEffort(effort: string | undefined): void;
  toggleTab(tabId: string): void;
  clearTabs(): void;
  /** The switcher opened: the model lists are read, and the connections once more (an AI saved in Settings meanwhile). */
  opened(): void;
  /** What the chat starts with beyond the defaults (nothing at all when nothing was touched). */
  request(): RequestChoice;
}

/** The choice for the chat that will start from tab `tabId`'s box. `active`: the box is the Ask Acira composer now (the defaults are read then, not while the page only shows a search box). */
export function useAgentChoice(tabId: string, active: boolean): AgentChoice {
  useSyncExternalStore(subscribe, () => version);
  useEffect(() => { if (active) void refreshChoices(); }, [active]);
  const mine = read(tabId), snap = snapshot, known = lists;
  const shown = useMemo(() => shownModel(snap, mine.model, known), [snap, mine.model, known]);
  const setPosture = useCallback((posture: PostureId) => write(tabId, { ...read(tabId), posture }), [tabId]);
  const setModel = useCallback((pick: ModelPick) => { write(tabId, { ...read(tabId), model: pick }); saveDefault(pick); }, [tabId]);
  const setEffort = useCallback((effort: string | undefined) => {
    const now = read(tabId), base = now.model ?? (snapshot ? defaultSelection(snapshot) : null);
    if (!base) return;
    write(tabId, { ...now, model: { providerId: base.providerId, ...(base.model ? { model: base.model } : {}), ...(effort ? { effort } : {}) } });
    const own = snapshot?.providers.find(p => p.id === base.providerId)?.model ?? snapshot?.codingAgent?.currentModel ?? '';
    const model = base.model ?? own;
    // a coding agent's pick is only remembered; an AI's pick is saved as its default (which remembers it too)
    if (snapshot?.providers.some(p => p.id === base.providerId)) saveDefault({ providerId: base.providerId, ...(base.model ? { model: base.model } : {}), ...(effort ? { effort } : {}) });
    else if (model) remember(base.providerId, model, effort);
  }, [tabId]);
  const toggleTab = useCallback((id: string) => { const now = read(tabId); write(tabId, { ...now, tabs: now.tabs.includes(id) ? now.tabs.filter(x => x !== id) : [...now.tabs, id].slice(0, 8) }); }, [tabId]);
  const clearTabs = useCallback(() => write(tabId, { ...read(tabId), tabs: [] }), [tabId]);
  const opened = useCallback(() => { void refreshChoices(true).then(() => loadModelLists()); }, []);
  const request = useCallback(() => requestChoice(snapshot, { posture: read(tabId).posture, model: read(tabId).model, tabs: read(tabId).tabs }), [tabId]);
  return { ready: snap !== null, snapshot: snap, posture: mine.posture ?? snap?.posture ?? 'ask_first', shown, lists: known, tabs: mine.tabs, setPosture, setModel, setEffort, toggleTab, clearTabs, opened, request };
}
