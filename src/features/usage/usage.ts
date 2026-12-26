// SPDX-License-Identifier: AGPL-3.0-only
/* USAGE (23 Nov): how much of each connection's plan / quota is used and when it resets, as the provider reports it. The facts come from the agent runtime (usage.get: headers and events
 * of requests already made, plus one throttled read of the provider's own usage endpoint when Settings or the model menu opens). This file is the browser side, shared by the side panel
 * (Settings bars, the chip's ring, the model menu) and the New Tab box: a small store, the rules (which window is the most constrained, the tone) and the words (ids of the 13 catalogs).
 * Nothing here invents a number: no data, no ring and no bar. */
import { useEffect, useSyncExternalStore } from 'react';
import { currentLocale } from '../../i18n';
import { agentApi } from '../settings/agentSwitch';

export type UsageLabelKind = 'hours' | 'minutes' | 'days' | 'weekly' | 'daily' | 'monthly' | 'requests' | 'tokens' | 'credits' | 'budget' | 'named' | 'window';
export interface UsageWindowView {
  id: string;
  label: { kind: UsageLabelKind; n?: number; name?: string };
  scope: 'quota' | 'rate';
  unit: 'percent' | 'requests' | 'tokens' | 'credits' | 'usd';
  /** ALWAYS the fraction USED (0..1): the bar fills as use grows for every connection. */
  usedFraction?: number;
  /** How the provider's own app words it: 'left' ("94% left", the ChatGPT apps count down), else "6% used" (Claude counts up). Words only. */
  show?: 'used' | 'left';
  used?: number;
  limit?: number;
  remaining?: number;
  resetsAt?: number;
}
export interface UsageViewData { windows: UsageWindowView[]; state: 'ok' | 'stale' | 'unavailable'; updatedAt?: number; limitReached?: boolean; canRefresh: boolean }
/** `noReport`: this kind of connection can never report. `local`: it is a model on this computer (nothing to limit; the limits ring then has only the credits arc). */
export interface UsageReportData { view?: UsageViewData; noReport?: boolean; local?: boolean }

type Say = (id: never, params?: Record<string, string | number>) => string;

// ----- the store -----------------------------------------------------------------------------------------------------------------------------------------------------------------

export type UsageTransport = (request: { refresh?: boolean; keys?: string[] }) => Promise<unknown>;
let transport: UsageTransport | undefined;
/** The side panel hands over its IPC; the New Tab box uses the browser's agent bridge (`setup`: composer-usage). */
export function setUsageTransport(next: UsageTransport | undefined): void { transport = next; }
const defaultTransport: UsageTransport = async request => {
  const call = agentApi<{ setup?: (r: Record<string, unknown>) => Promise<unknown> }>()?.setup;
  return call ? call({ action: 'composer-usage', ...request }) : undefined;
};

let reports = new Map<string, UsageReportData>();
let version = 0, loadedAt = 0, job: Promise<void> | null = null, jobRefreshes = false;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const bump = () => { version += 1; for (const listener of listeners) listener(); };

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
function readWindow(raw: unknown): UsageWindowView | undefined {
  const w = raw as Partial<UsageWindowView> | null;
  if (!w || typeof w !== 'object' || typeof w.id !== 'string' || !w.label || typeof w.label.kind !== 'string') return undefined;
  const name = typeof w.label.name === 'string' ? w.label.name.slice(0, 40) : undefined;
  return {
    id: w.id.slice(0, 60), scope: w.scope === 'rate' ? 'rate' : 'quota', unit: (['percent', 'requests', 'tokens', 'credits', 'usd'] as const).find(u => u === w.unit) ?? 'percent',
    label: { kind: w.label.kind, ...(finite(w.label.n) ? { n: w.label.n } : {}), ...(name ? { name } : {}) },
    ...(finite(w.usedFraction) ? { usedFraction: Math.min(1, Math.max(0, w.usedFraction)) } : {}), ...(w.show === 'left' ? { show: 'left' as const } : {}), ...(finite(w.used) ? { used: w.used } : {}), ...(finite(w.limit) ? { limit: w.limit } : {}),
    ...(finite(w.remaining) ? { remaining: w.remaining } : {}), ...(finite(w.resetsAt) ? { resetsAt: w.resetsAt } : {}),
  };
}
export function readReports(raw: unknown): Map<string, UsageReportData> {
  const out = new Map<string, UsageReportData>();
  const list = (raw as { reports?: unknown } | null)?.reports;
  if (!Array.isArray(list)) return out;
  for (const item of list.slice(0, 64)) {
    const r = item as { key?: unknown; view?: { windows?: unknown; state?: unknown; updatedAt?: unknown; limitReached?: unknown; canRefresh?: unknown }; noReport?: unknown; local?: unknown } | null;
    if (!r || typeof r.key !== 'string') continue;
    const windows = Array.isArray(r.view?.windows) ? (r.view!.windows as unknown[]).map(readWindow).filter((w): w is UsageWindowView => !!w).slice(0, 12) : [];
    out.set(r.key, {
      ...(r.view ? { view: { windows, state: r.view.state === 'stale' || r.view.state === 'unavailable' ? r.view.state : 'ok', ...(finite(r.view.updatedAt) ? { updatedAt: r.view.updatedAt } : {}), ...(r.view.limitReached === true ? { limitReached: true } : {}), canRefresh: r.view.canRefresh === true } } : {}),
      ...(r.noReport === true ? { noReport: true } : {}),
      ...(r.local === true ? { local: true } : {}),
    });
  }
  return out;
}

/** Reads the usage again: from the runtime's memory (cheap, `refresh` false) or with the provider's own endpoint read too (`refresh` true; the runtime throttles it to once a minute per connection). Never throws. */
export function loadUsage(opts: { refresh?: boolean; keys?: string[]; force?: boolean } = {}): Promise<void> {
  const call = transport ?? defaultTransport;
  // a plain memory read already in flight must not swallow a request that asks the provider: it goes right after it
  if (job) return opts.refresh && !jobRefreshes ? job.then(() => loadUsage(opts)) : job;
  if (!opts.refresh && !opts.force && Date.now() - loadedAt < 4000) return Promise.resolve();
  jobRefreshes = opts.refresh === true;
  job = call({ ...(opts.refresh ? { refresh: true } : {}), ...(opts.keys ? { keys: opts.keys } : {}) }).then(raw => {
    const next = readReports(raw);
    if (next.size > 0 || raw !== undefined) { reports = next; loadedAt = Date.now(); bump(); }
  }, () => undefined).finally(() => { job = null; jobRefreshes = false; });
  return job;
}

export function useUsageReport(key: string | undefined): UsageReportData | undefined {
  useSyncExternalStore(subscribe, () => version);
  return key ? reports.get(key) : undefined;
}
// ----- LIMUI1: Acira credits, the second measure of the limits ring --------------------------------------------------------------------------------------------------------------------
/** Acira credits this period, as the side panel's account snapshot has them: `used` already counts what running tasks hold. `resetsAt` = epoch ms of the period's end. */
export interface CreditsData { used: number; limit: number; held: number; left: number; resetsAt?: number }
let credits: CreditsData | undefined;
/** The side panel hands over what it knows of the person's credits (nothing when signed out / no account service). The New Tab box has no account: it simply has no credits arc. */
export function setCredits(next: CreditsData | undefined): void {
  const ok = next && finite(next.limit) && next.limit > 0 && finite(next.used) && finite(next.left);
  const clean: CreditsData | undefined = ok ? { used: Math.max(0, next.used), limit: next.limit, held: finite(next.held) ? Math.max(0, next.held) : 0, left: Math.max(0, next.left), ...(finite(next.resetsAt) && next.resetsAt! > 0 ? { resetsAt: next.resetsAt } : {}) } : undefined;
  if (JSON.stringify(clean) === JSON.stringify(credits)) return;
  credits = clean;
  bump();
}
export function useCredits(): CreditsData | undefined {
  useSyncExternalStore(subscribe, () => version);
  return credits;
}
/** "See full usage": the side panel registers how to open Settings (plan and models). Without one (the New Tab box) the card has no link. */
let openFullView: (() => void) | undefined;
export function setFullViewOpener(open: (() => void) | undefined): void { openFullView = open; }
export const getFullViewOpener = (): (() => void) | undefined => openFullView;

const askedOnOpen = new Set<string>();
/** A chat view opened with a connection (the chip is on screen): ask ONCE per connection for a reading, so the ring is there after a restart without waiting for a first message. Only the connection in
 * use is asked (`keys`), only a provider's own endpoint answers (a hosted agent reports on its own events; a local model and a key without a usage endpoint make no request at all: the runtime has no
 * refresher for them), the runtime throttles it to once a minute per connection, and nothing runs again until the page is reloaded: no timer. No connection (agent off, no AI) = nothing. */
export function useUsageOnOpen(key: string | undefined): void {
  useEffect(() => {
    if (!key || key.startsWith('a:') || askedOnOpen.has(key)) return;
    askedOnOpen.add(key);
    void loadUsage({ refresh: true, keys: [key] });
  }, [key]);
}
/** The connection key the runtime uses for a menu / chip key (`p:<provider id>` and `a:<agent id>`). */
export const usageKeyOf = (menuKey: string | undefined): string | undefined => (menuKey ? (menuKey.startsWith('p:') ? menuKey.slice(2) : menuKey) : undefined);

/** Keeps the usage of the connections in view: read now, again every 30 s while the page is visible, and when `watch` changes (a task ended). Memory reads only: no request to a provider. */
export function useUsageFeed(watch?: unknown): void {
  useEffect(() => {
    void loadUsage({ force: true });
    const tick = () => { if (document.visibilityState === 'visible') void loadUsage({ force: true }); };
    const timer = setInterval(tick, 30_000);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
  }, [watch]);
}

// ----- the rules ------------------------------------------------------------------------------------------------------------------------------------------------------------------

export const CAUTION_FROM = 0.8;
export type Tone = 'quiet' | 'caution' | 'limit';
export const toneOf = (fraction: number): Tone => (fraction >= 1 ? 'limit' : fraction >= CAUTION_FROM ? 'caution' : 'quiet');

const hasFraction = (w: UsageWindowView): w is UsageWindowView & { usedFraction: number } => w.usedFraction !== undefined;

/** The windows worth a bar or a line: a quota always, a per-minute rate limit only once it is nearly reached. Most constrained first. */
export function shownWindows(view: UsageViewData | undefined): Array<UsageWindowView & { usedFraction: number }> {
  return (view?.windows ?? []).filter(hasFraction).filter(w => w.scope === 'quota' || w.usedFraction >= CAUTION_FROM).sort((a, b) => b.usedFraction - a.usedFraction);
}
/** The most constrained window of a connection (the ring's), or undefined: nothing to show. */
export const constraint = (view: UsageViewData | undefined) => shownWindows(view)[0];

// ----- LIMUI1: the limits ring (two arcs) and its card: the pure rules --------------------------------------------------------------------------------------------------------------------
/** An arc is quiet until it is nearly used up: caution from about 75 %, warning from 90 %, limit when it is reached (a small dot marks that). */
export type ArcTone = 'quiet' | 'caution' | 'warning' | 'limit';
export const ARC_CAUTION_FROM = 0.75;
export const ARC_WARNING_FROM = 0.9;
/** The note above the message box appears at this much of either limit, never before. */
export const NOTE_FROM = 0.9;
export const arcToneOf = (fraction: number, reached = false): ArcTone => (reached || fraction >= 1 ? 'limit' : fraction >= ARC_WARNING_FROM ? 'warning' : fraction >= ARC_CAUTION_FROM ? 'caution' : 'quiet');
const TONE_ORDER: ArcTone[] = ['quiet', 'caution', 'warning', 'limit'];
export const worstTone = (...tones: Array<ArcTone | undefined>): ArcTone | undefined => tones.filter((x): x is ArcTone => !!x).sort((a, b) => TONE_ORDER.indexOf(b) - TONE_ORDER.indexOf(a))[0];

/** The AI's own limit: `reported` (a window we can read), `unreported` (this AI says nothing: a faint empty track, never a made-up number), `none` (a model on this computer: no limit, no arc, no row). */
export interface AiArc {
  state: 'reported' | 'unreported' | 'none';
  windows: Array<UsageWindowView & { usedFraction: number }>;
  top?: UsageWindowView & { usedFraction: number };
  fraction?: number;
  tone?: ArcTone;
  reached: boolean;
  stale: boolean;
  /** An AI that reports only per-minute limits, none of them near: there is a reading, but nothing to draw. */
  near: boolean;
  view?: UsageViewData;
}
export interface CreditsArc { data: CreditsData; fraction: number; tone: ArcTone; reached: boolean }
export interface LimitsModel { ai: AiArc; credits?: CreditsArc; /** The ring is drawn at all: credits, or an AI limit we can read. */ show: boolean; tone?: ArcTone }

export function limitsOf(report: UsageReportData | undefined, creditsData: CreditsData | undefined): LimitsModel {
  const view = report?.view;
  const windows = shownWindows(view);
  const top = windows[0];
  let ai: AiArc;
  if (view && top) {
    const reached = top.usedFraction >= 1 || (view.limitReached === true && view.state !== 'stale');
    ai = { state: 'reported', windows, top, fraction: reached ? 1 : top.usedFraction, tone: arcToneOf(top.usedFraction, reached), reached, stale: view.state === 'stale', near: false, view };
  } else if (report?.local === true && report.noReport === true) {
    ai = { state: 'none', windows: [], reached: false, stale: false, near: false };
  } else {
    ai = { state: 'unreported', windows: [], reached: false, stale: false, near: !!view && view.windows.some(w => w.usedFraction !== undefined), ...(view ? { view } : {}) };
  }
  let arc: CreditsArc | undefined;
  if (creditsData && creditsData.limit > 0) {
    const fraction = Math.min(1, Math.max(0, creditsData.used / creditsData.limit));
    const reached = creditsData.left <= 0 || fraction >= 1;
    arc = { data: creditsData, fraction: reached ? 1 : fraction, tone: arcToneOf(fraction, reached), reached };
  }
  return { ai, ...(arc ? { credits: arc } : {}), show: !!arc || ai.state === 'reported', ...(worstTone(ai.tone, arc?.tone) ? { tone: worstTone(ai.tone, arc?.tone) } : {}) };
}

// ----- the words ------------------------------------------------------------------------------------------------------------------------------------------------------------------

export function durationText(t: Say, ms: number): string {
  if (ms < 60_000) return t('ulim.dur.lt' as never);
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return t('ulim.dur.lt' as never);
  if (minutes < 60) return t('ulim.dur.min' as never, { n: minutes });
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  if (hours < 48) return rest ? t('ulim.dur.hmin' as never, { h: hours, m: rest }) : t('ulim.dur.h' as never, { h: hours });
  const days = Math.floor(hours / 24), left = hours % 24;
  return left ? t('ulim.dur.dh' as never, { d: days, h: left }) : t('ulim.dur.d' as never, { d: days });
}

export function labelText(t: Say, w: UsageWindowView): string {
  const { kind, n, name } = w.label;
  if (kind === 'named') return name ?? t('ulim.label.window' as never);
  // LIMUI1: the per-minute amount of an API key is "Per-minute limit" here, never the word "token"
  const base = kind === 'hours' ? t('ulim.label.hours' as never, { n: n ?? 1 }) : kind === 'minutes' ? t('ulim.label.minutes' as never, { n: n ?? 1 }) : kind === 'days' ? t('ulim.label.days' as never, { n: n ?? 1 }) : kind === 'tokens' ? t('ulim.label.perMinute' as never) : t(`ulim.label.${kind}` as never);
  return name ? t('ulim.label.with' as never, { label: base, name }) : base;
}

const money = (value: number): string => { try { return new Intl.NumberFormat(currentLocale(), { style: 'currency', currency: 'USD', maximumFractionDigits: value >= 100 ? 0 : 2 }).format(value); } catch { return `$${value.toFixed(2)}`; } };
const plain = (value: number): string => { try { return new Intl.NumberFormat(currentLocale(), { maximumFractionDigits: 2 }).format(value); } catch { return String(value); } };

/** "62% used" / "$6 of $10 used" / "12.5 left". */
export function amountText(t: Say, w: UsageWindowView): string {
  if (w.usedFraction === undefined) return w.remaining !== undefined ? t('ulim.left' as never, { amount: w.unit === 'usd' ? money(w.remaining) : plain(w.remaining) }) : '';
  if (w.unit === 'usd' && w.used !== undefined && w.limit !== undefined) return t('ulim.usd' as never, { used: money(w.used), limit: money(w.limit) });
  // the same number the provider's own app shows: ChatGPT counts what is LEFT, Claude what is USED (the bar always fills with use)
  if (w.show === 'left') return t('ulim.pctLeft' as never, { pct: String(Math.min(100, Math.max(0, 100 - Math.round(w.usedFraction * 100)))) });
  const pct = w.usedFraction > 0 && w.usedFraction < 0.01 ? '<1' : String(Math.round(w.usedFraction * 100));
  return t('ulim.pct' as never, { pct });
}

/** "resets in 3 h 12 min" (the near ones) or the clock time ("resets 2:40 PM", with the weekday when it is not today). */
export function resetText(t: Say, w: UsageWindowView, now = Date.now(), absolute = false): string {
  if (w.resetsAt === undefined) return '';
  const left = w.resetsAt - now;
  if (left <= 0) return '';
  if (!absolute) return t('ulim.resetsIn' as never, { time: durationText(t, left) });
  try {
    const at = new Date(w.resetsAt), sameDay = at.toDateString() === new Date(now).toDateString();
    const time = new Intl.DateTimeFormat(currentLocale(), { hour: 'numeric', minute: '2-digit', ...(sameDay ? {} : { weekday: 'short' as const }) }).format(at);
    return t('ulim.resetsAt' as never, { time });
  } catch { return t('ulim.resetsIn' as never, { time: durationText(t, left) }); }
}

/** "Resets in 2 h 10 min": the muted line under a bar (empty when the provider names no reset). */
export function resetLine(t: Say, w: UsageWindowView, now = Date.now()): string {
  if (w.resetsAt === undefined || w.resetsAt - now <= 0) return '';
  return t('ulim.resetLine' as never, { time: durationText(t, w.resetsAt - now) });
}

/** One window as one sentence: "5-hour limit: 62% used · resets 2:40 PM". */
export function windowSentence(t: Say, w: UsageWindowView, now = Date.now()): string {
  const rest = [amountText(t, w), resetText(t, w, now, true)].filter(Boolean).join(' · ');
  return rest ? `${labelText(t, w)}: ${rest}` : labelText(t, w);
}

/** "updated 14 min ago" for a reading that has gone stale. */
export function staleText(t: Say, view: UsageViewData, now = Date.now()): string {
  return view.state === 'stale' && view.updatedAt !== undefined ? t('ulim.updated' as never, { time: durationText(t, Math.max(0, now - view.updatedAt)) }) : '';
}

// ----- LIMUI1: the words of the limits card ---------------------------------------------------------------------------------------------------------------------------------------------
const dayText = (ms: number): string => { try { return new Intl.DateTimeFormat(currentLocale(), { month: 'short', day: 'numeric' }).format(new Date(ms)); } catch { return ''; } };

/** "3,200 of 10,000 used" / "6,800 left · resets 1 Jan" / "200 held for running tasks" (empty when nothing is held). */
export function creditsLines(t: Say, c: CreditsData): { used: string; left: string; held: string } {
  const date = c.resetsAt !== undefined ? dayText(c.resetsAt) : '';
  return {
    used: t('ulim.card.creditsUsed' as never, { used: plain(c.used), limit: plain(c.limit) }),
    left: date ? t('ulim.card.creditsLeft' as never, { left: plain(c.left), date }) : t('ulim.card.creditsLeftNoDate' as never, { left: plain(c.left) }),
    held: c.held > 0 ? t('ulim.card.creditsHeld' as never, { held: plain(c.held) }) : '',
  };
}

/** The ring's accessible description: both measures in one sentence ("Acira credits: 3,200 of 10,000 used · 5-hour limit: 42% used · resets 6:40 PM"). */
export function limitsSentence(t: Say, m: LimitsModel, now = Date.now()): string {
  const parts: string[] = [];
  if (m.credits) parts.push(t('ulim.sr.credits' as never, { used: plain(m.credits.data.used), limit: plain(m.credits.data.limit) }));
  if (m.ai.state === 'reported' && m.ai.top && m.ai.view) parts.push([windowSentence(t, m.ai.top, now), staleText(t, m.ai.view, now)].filter(Boolean).join(' · '));
  return parts.join(' · ');
}

