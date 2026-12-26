import type { BrowserAction } from '../runtime/types';
import { useSyncExternalStore } from 'react';
import { agentApi, agentEnabledNow, subscribeAgentEnabled } from '../features/settings/agentSwitch';
import { currentLocale, t } from '../i18n';

/** Audit 99 §26.3 / NTF-1: the browser's own doors to the person's chats (the sidebar's Chats section, the Acira toolbar button's menu, the
 *  "done" toast; never the New Tab, G1) all read ONE feed: what main knows about the chats of this window's profile (desktop/agent/continue-strip.cjs through
 *  aciraAgentic.continueStrip()). Titles, states and times only; read-only. Every call on the bridge is feature-detected, and anything that is not the promised
 *  shape is no chats at all, so a door draws nothing rather than something wrong. Timing values are in one named block. */
export const CHAT_DOORS_UI = Object.freeze({
  /** How often the feed is read while a door is on screen (a local read, no network); it is also read the moment the agent's counts change. */
  pollMs: 6000,
  /** The toolbar menu lists at most this many recent chats. */
  menuRecent: 3,
  /** How long the "finished / needs you" toast stays (a toast with an action stays 8 s: bible 4, transient surfaces). */
  noticeMs: 8000,
});

export type ChatKind = 'needs' | 'running' | 'done' | 'stopped' | 'error' | 'interrupted';
/** `forkOf` (R101 UI-6, N3): this chat is a fork; the id of the chat it was forked from (that chat may be gone or not listed). The tab groups and the lists read it. */
export interface ChatItem { chatId: string; title: string; kind: ChatKind; at: number; pinned?: boolean; forkOf?: string; /** 14.12 clarity: this chat has a schedule, on or paused (main: the core's schedules). */ schedule?: 'on' | 'paused'; /** A waiting chat: what its question card asks, in the card's own words (approvals/asking.ts in the panel), when the card is on screen. */ ask?: string; /** C6 (14.12 clarity): the person holds this chat's tab (a take-over): its row and its notice say "You have the tab", not "Needs you". */ wait?: 'takeover' }
export interface ChatsFeed {
  /** False until main has answered once (a door draws nothing before that, so nothing flashes in). */
  loaded: boolean;
  /** Every chat of the profile, needs you first, then running, then the rest (pinned ahead); archived ones are not in it. */
  chats: ChatItem[];
  counts: { needs: number; running: number };
}

const KINDS: ReadonlySet<string> = new Set<ChatKind>(['needs', 'running', 'done', 'stopped', 'error', 'interrupted']);
export const isLive = (kind: ChatKind): boolean => kind === 'needs' || kind === 'running';
export const EMPTY_FEED: ChatsFeed = Object.freeze({ loaded: false, chats: [], counts: { needs: 0, running: 0 } }) as ChatsFeed;

function item(value: unknown): ChatItem | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.chatId !== 'string' || !raw.chatId || typeof raw.title !== 'string' || typeof raw.kind !== 'string' || !KINDS.has(raw.kind)) return null;
  const at = Number(raw.at);
  return { chatId: raw.chatId, title: raw.title, kind: raw.kind as ChatKind, at: Number.isFinite(at) ? at : 0, ...(raw.pinned === true ? { pinned: true } : {}), ...(typeof raw.forkOf === 'string' && raw.forkOf ? { forkOf: raw.forkOf } : {}), ...(raw.schedule === 'on' || raw.schedule === 'paused' ? { schedule: raw.schedule } : {}), ...(raw.kind === 'needs' && typeof raw.ask === 'string' && raw.ask.trim() ? { ask: raw.ask.replace(/\s+/g, ' ').trim().slice(0, 160) } : {}), ...(raw.kind === 'needs' && raw.wait === 'takeover' ? { wait: 'takeover' as const } : {}) };
}
const items = (value: unknown, max: number): ChatItem[] => (Array.isArray(value) ? value : []).map(item).filter((row): row is ChatItem => !!row).slice(0, max);

/** Main's answer, checked again at the edge. */
export function readChatsFeed(raw: unknown): ChatsFeed {
  if (!raw || typeof raw !== 'object') return { ...EMPTY_FEED, loaded: true };
  const value = raw as Record<string, unknown>;
  const counts = value.counts && typeof value.counts === 'object' ? value.counts as Record<string, unknown> : {};
  return {
    loaded: true,
    chats: items(value.chats, 60),
    counts: { needs: Math.max(0, Math.floor(Number(counts.needs)) || 0), running: Math.max(0, Math.floor(Number(counts.running)) || 0) },
  };
}

/** What the chrome's preload offers (window.aciraAgentic); every call is feature-detected, an older preload simply offers fewer doors. */
export interface ChatsBridge {
  continueStrip?: () => Promise<unknown>; showChat?: (chatId?: string) => Promise<unknown>; stopAll?: () => Promise<unknown>;
  /** R101 W8: one door for what a chat row's menu does (main checks the sender and acts with the core's own chat commands). */
  chat?: (request: ChatRequest) => Promise<unknown>;
  onState?: (listener: (state: unknown) => void) => (void | (() => void));
}
/** `facts` asks whether the chat has a replay to watch; `pin` writes the person's pin mark; the rest are the row menu's own actions. */
export interface ChatRequest { chatId?: string; action: 'facts' | 'rename' | 'delete' | 'fork' | 'pin' | 'stop' | 'openTab' | 'replay' | 'hideSection' | 'newChat'; title?: string; pinned?: boolean }
export interface ChatAnswer { ok: boolean; recorded?: boolean; chatId?: string }
/** "New chat" from the browser's own doors (the sidebar's + and its section menu, the toolbar menu): main opens one more Acira tab and has the agent view start a fresh conversation in it (a plain new Acira
 *  tab shows whichever chat the view last held). With no door (an older preload) it is the plain new tab it always was. */
export async function startNewChat(dispatch: (action: BrowserAction) => void): Promise<void> {
  const answer = await chatDo({ action: 'newChat' });
  if (!answer.ok) dispatch({ type: 'tab.new', url: 'acira://chat' });
}
/** Runs one row action through main, then reads the chats again so every list agrees at once. Resolves with main's answer, or `{ok:false}` when there is no door (the agent is off). */
export async function chatDo(request: ChatRequest): Promise<ChatAnswer> {
  const door = chatsBridge()?.chat;
  if (typeof door !== 'function') return { ok: false };
  try {
    const answer = await door(request) as Partial<ChatAnswer> | null | undefined;
    return { ok: answer?.ok === true, ...(typeof answer?.recorded === 'boolean' ? { recorded: answer.recorded } : {}), ...(typeof answer?.chatId === 'string' ? { chatId: answer.chatId } : {}) };
  } catch { return { ok: false }; } finally { if (request.action !== 'facts') refreshChatsFeed(); }
}
export const chatsBridge = (): ChatsBridge | undefined => agentApi<ChatsBridge>(); // R101 UI-1: undefined while the agent is switched off
/** Opens a chat where it lives (main's one door: the Acira tab, the side panel it was asked in, or a new chat page). */
export const openChat = (chatId: string): void => { if (chatId !== ALL_CHATS) markChatSeen(chatId); void Promise.resolve(chatsBridge()?.showChat?.(chatId)).catch(() => undefined); };
/** The reserved name of "All chats": the same door with this name brings the Acira tab forward on its full chats view (main sends the agent view `{type: 'all-chats'}`). A real chat id is a UUID, never this. */
export const ALL_CHATS = 'all-chats';

// ── the shared feed: one read for every door of this renderer, started with the first subscriber and stopped with the last ──
let feed: ChatsFeed = EMPTY_FEED;
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined, off: (() => void) | undefined, soon: ReturnType<typeof setTimeout> | undefined, reading = false;
const equal = (a: ChatsFeed, b: ChatsFeed): boolean => JSON.stringify(a) === JSON.stringify(b);

function publish(next: ChatsFeed): void {
  if (equal(feed, next)) return;
  baselineSeen(next);
  feed = next;
  for (const listener of [...listeners]) listener();
}
/** Reads main once. A failed or missing answer keeps what is shown (a door never blinks off because one read failed), except before the first answer. */
export function refreshChatsFeed(): void {
  const api = chatsBridge();
  if (typeof api?.continueStrip !== 'function' || reading || (typeof document !== 'undefined' && document.visibilityState === 'hidden')) return;
  reading = true;
  void Promise.resolve(api.continueStrip()).then(value => { publish(value === null ? { ...EMPTY_FEED, loaded: true } : readChatsFeed(value)); }, () => { if (!feed.loaded) publish({ ...EMPTY_FEED, loaded: true }); }).finally(() => { reading = false; });
}
const readSoon = () => { clearTimeout(soon); soon = setTimeout(refreshChatsFeed, 120); };

/** With the agent off nothing runs here but the switch's own listener: no timer, no page listener, nothing asked of main. */
function start(): void {
  let state: unknown;
  const sleep = (): void => {
    clearTimeout(soon);
    if (timer !== undefined) { clearInterval(timer); timer = undefined; document.removeEventListener('visibilitychange', refreshChatsFeed); }
    if (typeof state === 'function') state();
    state = undefined;
  };
  const wake = (): void => {
    if (!agentEnabledNow()) return;
    refreshChatsFeed();
    if (timer !== undefined) return;
    timer = setInterval(refreshChatsFeed, CHAT_DOORS_UI.pollMs);
    document.addEventListener('visibilitychange', refreshChatsFeed);
    const api = chatsBridge();
    // a run starting, finishing or waiting changes the agent's counts: read again at once
    state = typeof api?.onState === 'function' ? api.onState(readSoon) : undefined;
  };
  // R101 UI-1: switching the agent off empties the feed at once (no Chats zone, no menu rows) and stops the reading; switching it on reads it again
  const flip = subscribeAgentEnabled(() => { if (agentEnabledNow()) wake(); else { sleep(); publish({ ...EMPTY_FEED, loaded: true }); } });
  off = () => { sleep(); flip(); };
  wake();
}
function stopReading(): void {
  off?.(); off = undefined;
}
export function subscribeChatsFeed(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) start();
  return () => { listeners.delete(listener); if (!listeners.size) stopReading(); };
}
const idle = (): (() => void) => () => undefined;
/** The feed, kept current while a component that calls this is mounted (`enabled` false: nothing is read, e.g. a sidebar that is closed). */
export function useChatsFeed(enabled = true): ChatsFeed { return useSyncExternalStore(enabled ? subscribeChatsFeed : idle, () => feed, () => feed); }

/** The sidebar and the menu: live chats first (needs you, running), then the most recent others up to `recent`. */
export function listedChats(chats: readonly ChatItem[], recent: number): { needs: ChatItem[]; running: ChatItem[]; recent: ChatItem[] } {
  return { needs: chats.filter(chat => chat.kind === 'needs'), running: chats.filter(chat => chat.kind === 'running'), recent: chats.filter(chat => !isLive(chat.kind)).slice(0, Math.max(0, recent)) };
}

/** Round 101 (H2): "done, not looked at yet" for the quiet unread dot on a finished chat (other apps' lists do the same). A per-viewer convenience, so it lives in localStorage and is never a setting:
 *  the time each chat was last opened from a door. The first read of the feed on a profile takes everything as seen (an old chat is not "unread"); only what finishes after that is. */
const SEEN_KEY = 'acira.chats.seen.v1', SEEN_BASE = '__base';
const seenRead = (): Record<string, number> | null => { try { const raw = JSON.parse(localStorage.getItem(SEEN_KEY) || 'null') as unknown; return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, number> : null; } catch { return null; } };
const seenWrite = (value: Record<string, number>): void => { try { const keep = Object.entries(value).sort((a, b) => b[1] - a[1]).slice(0, 200); localStorage.setItem(SEEN_KEY, JSON.stringify(Object.fromEntries(keep))); } catch { /* blocked: nothing is learned */ } };
let seenCache: Record<string, number> | null | undefined;
const seenNow = (): Record<string, number> | null => seenCache === undefined ? (seenCache = seenRead()) : seenCache;
/** The person looked at this chat (opened it from a door): it is not unread any more. */
export function markChatSeen(chatId: string, at = Date.now()): void {
  const map = { ...(seenNow() ?? {}), [chatId]: at }; seenCache = map; seenWrite(map);
  feed = { ...feed }; // a new snapshot, so every door that draws the dot reads it again
  for (const listener of [...listeners]) listener();
}
function baselineSeen(next: ChatsFeed): void {
  if (!next.loaded || seenNow() !== null || !next.chats.length) return;
  const map: Record<string, number> = { [SEEN_BASE]: Date.now() }; for (const chat of next.chats) map[chat.chatId] = Math.max(chat.at, Date.now()); seenCache = map; seenWrite(map);
}
/** A finished chat (done, stopped, did not finish) that ended after the person last opened it. A live chat says its state with the lights, never with this dot. */
export const isUnread = (chat: ChatItem): boolean => chat.kind === 'done' && chat.at > (seenNow()?.[chat.chatId] ?? seenNow()?.[SEEN_BASE] ?? Infinity);
/** The quiet note at a Chats row's end: the time today, the weekday this week, else the day and month ("3:41 PM", "Tue", "18 Nov"), in the interface language
 *  (14.10: they were in the Mac's own form, so a German sidebar said "Tue" and "3:41 PM"; the same fault an earlier pass fixed on the Settings pages). */
export function chatWhen(at: number, now = Date.now(), lang: string = currentLocale()): string {
  if (!Number.isFinite(at) || at <= 0) return '';
  const d = new Date(at), n = new Date(now), day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime(), apart = Math.round((day(n) - day(d)) / 86400000);
  try {
    if (apart <= 0) return d.toLocaleTimeString(lang, { hour: 'numeric', minute: '2-digit' });
    if (apart < 7) return d.toLocaleDateString(lang, { weekday: 'short' });
    return d.toLocaleDateString(lang, { day: 'numeric', month: 'short' });
  } catch { return ''; }
}

/** Which chats changed to a state the person should hear about (NTF-1): a chat that was live and ended without the person asking, or one that now needs the person.
 *  A chat the person stopped themselves ('stopped') is not news to them. `before` is null until the first read, so opening the browser announces nothing. */
export interface ChatNotice { chatId: string; title: string; kind: 'done' | 'needs' | 'error' }
/** 17 Dec (founder; the co-founder's open problem 3): a chat that waits for the person, said while it is not on screen, is ONE notice in the browser's own toast that names the chat and
 *  has one button, Open, which opens the question (main's one door to a chat, desktop/question-toast.cjs). It stays until the question is answered (ui/toastQueue.ts staysUntilAnswered):
 *  no display time, and it leaves when the chat no longer needs the person. A finished chat keeps its quiet toast. */
export function questionToast(notice: Pick<ChatNotice, 'chatId' | 'title'> & { ask?: string; wait?: 'takeover' }): Extract<BrowserAction, { type: 'toast' }> {
  const toast: Extract<BrowserAction, { type: 'toast' }> = { type: 'toast', text: t('agent.chats.noticeNeeds', { title: notice.title }), i18n: { id: 'agent.chats.noticeNeeds', params: { title: notice.title } }, tone: 'info',
    action: { label: t('agent.chats.open'), labelId: 'agent.chats.open', command: { type: 'agent.chat.show', chatId: notice.chatId } } };
  // 21 Dec: what its card asks rides along as one more parameter of the same message (questionLines draws it); the sentence itself does not change
  // C6: a take-over is said as what it is ("You have the tab · Hand back"), with the same sentence logged
  if (notice.wait === 'takeover') return { ...toast, i18n: { id: 'agent.chats.noticeNeeds', params: { title: notice.title, wait: 'takeover', ...(notice.ask ? { ask: notice.ask } : {}) } } };
  return notice.ask ? { ...toast, i18n: { id: 'agent.chats.noticeNeeds', params: { title: notice.title, ask: notice.ask } } } : toast;
}
/** 21 Dec (the agent's redesign, the drawn notification): the notice in the interface is two lines, the task's name and what it needs; the one sentence above stays what is logged, sent and read out. Null for any other toast. */
// When the card is on screen (questionToast's `ask`, a parameter of the same message: the sentence that is logged stays the same), line one is what it asks, as the card asks it, and line two is the task's name; else the task's name and "Needs your OK".
export function questionLines(toast: { i18n?: { id: string; params?: Record<string, string | number> } } | null | undefined, say: (id: 'agent.chats.needsOk' | 'agent.chats.youHaveTheTabHandBack') => string): { text: string; detail: string } | null {
  const title = toast?.i18n?.id === 'agent.chats.noticeNeeds' ? String(toast.i18n.params?.title ?? '').trim() : '';
  if (!title) return null;
  const ask = String(toast?.i18n?.params?.ask ?? '').trim();
  // C6: while the person holds the tab the panel reports it as the chat's ask ("You have the tab · Give back"); until it does, the browser says it itself. Never "Needs your OK" then
  if (!ask && toast?.i18n?.params?.wait === 'takeover') return { text: title, detail: say('agent.chats.youHaveTheTabHandBack') };
  return ask ? { text: ask, detail: title } : { text: title, detail: say('agent.chats.needsOk') };
}
/** 17 Dec: which waiting chats to say now. Every chat that needs the person is said once in its wait (`said`: the chats already said; a chat that stops waiting leaves it, so its next
 *  question is said again), whenever the person is not looking at the agent (`quiet`: the chat page or the side panel is in front, whose own banner says it, or Settings turned the notice off;
 *  nothing is marked then, so moving to a website says it). Nothing before the feed's first read. Returns the chats to say and the new `said`. */
export function questionsToSay(feed: ChatsFeed, said: ReadonlySet<string>, quiet: boolean): { say: ChatItem[]; said: Set<string> } {
  if (!feed.loaded) return { say: [], said: new Set(said) };
  const needing = feed.chats.filter(chat => chat.kind === 'needs'), waiting = new Set(needing.map(chat => chat.chatId));
  const kept = new Set([...said].filter(id => waiting.has(id)));
  if (quiet) return { say: [], said: kept };
  const say = needing.filter(chat => !kept.has(chat.chatId));
  for (const chat of say) kept.add(chat.chatId);
  return { say, said: kept };
}
export function chatNotices(before: ChatsFeed | null, after: ChatsFeed): ChatNotice[] {
  if (!before || !before.loaded || !after.loaded) return [];
  const was = new Map(before.chats.map(chat => [chat.chatId, chat.kind]));
  const out: ChatNotice[] = [];
  for (const chat of after.chats) {
    const prior = was.get(chat.chatId);
    if (prior === chat.kind) continue;
    if (chat.kind === 'needs') out.push({ chatId: chat.chatId, title: chat.title, kind: 'needs' });
    else if (prior && isLive(prior) && chat.kind === 'done') out.push({ chatId: chat.chatId, title: chat.title, kind: 'done' });
    else if (prior && isLive(prior) && (chat.kind === 'error' || chat.kind === 'interrupted')) out.push({ chatId: chat.chatId, title: chat.title, kind: 'error' });
  }
  return out;
}
