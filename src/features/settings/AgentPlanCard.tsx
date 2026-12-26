// SPDX-License-Identifier: AGPL-3.0-only
/* PLANS (24 Dec 2026): the plan card, where people find the plans without hunting: on Settings › Account right under the person's own card (the Insider card
 * peeks above it) and on the front of Settings › Your AI under the switch. It is this profile's AGENT plan (main's setup action `account-plan`: plain numbers,
 * never a token or an address): the plan's name, what it gives in one line, the tasks left in words over a bar that fills as they are used, and one key, See plans (Settings › Your AI ›
 * Plans). Signed out of the agent's account it still offers the plans. Nothing says or suggests that Acira has an AI of its own. */
import { useEffect, useState } from 'react';
import { DotMatrix } from '../../components/DotMatrix';
import { PLAN_SIGNS } from '../../components/planSigns';
import { arcToneOf } from '../usage/usage';
import { currentLocale, t } from '../../i18n';
import { Key } from '../agent-ui/Parts';
import { reducedMotion } from '../../ui/sharedMotion';
import { agentApi, useAgentEnabled } from './agentSwitch';
import './agent-plan.css';
import {PLAN_NAME} from '../account/planNames';

export interface AgentPlan { ok: boolean; configured?: boolean; signedIn?: boolean; usedPercent?: number | null; /** what Plus gives in a month, as the server said it */ plusTasks?: number | null; /** the paying account's address, masked as the service masks it (j***@example.com) */ emailMasked?: string; plan?: 'free' | 'plus' | 'pro' | 'team'; state?: string; helpers?: number; left?: number | null; limit?: number | null; periodEnd?: number | null; renewsAt?: number | null; endsAt?: number | null; graceEndsAt?: number | null; amount?: number | null; currency?: string | null }
type Ask = (request: Record<string, unknown>) => Promise<unknown>;
const NAME: Record<string, string> = PLAN_NAME; // the one list of plan names (the agent panel's Plans page reads it too)
const day = (ms?: number | null) => (ms ? new Intl.DateTimeFormat(currentLocale(), { month: 'short', day: 'numeric' }).format(new Date(ms)) : '');
const count = (n: number) => new Intl.NumberFormat(currentLocale()).format(n);
const money = (minor: number, currency: string) => new Intl.NumberFormat(currentLocale(), { style: 'currency', currency, minimumFractionDigits: minor % 100 ? 2 : 0 }).format(minor / 100);

export function useAgentPlan(profileId: string): AgentPlan | null {
  const on = useAgentEnabled();
  const [plan, setPlan] = useState<AgentPlan | null>(null);
  useEffect(() => {
    let alive = true;
    const ask = agentApi<{ setup?: Ask }>()?.setup;
    if (!on || !ask || !profileId) { setPlan(null); return; }
    const read = () => void ask({ action: 'account-plan', profileId }).then(out => { if (alive) setPlan(out && typeof out === 'object' ? out as AgentPlan : null); }, () => { if (alive) setPlan(null); });
    read();
    const again = window.setInterval(read, 30_000); // a plan bought or a task done elsewhere shows within half a minute; the page reads it again when it is opened
    const seen = () => { if (document.visibilityState === 'visible') read(); };
    document.addEventListener('visibilitychange', seen);
    return () => { alive = false; window.clearInterval(again); document.removeEventListener('visibilitychange', seen); };
  }, [on, profileId]);
  return plan;
}

/** The browser account's address masked the way the service masks the agent account's (first letter, ***, the domain), so the two can be compared without the browser ever seeing the other in full. */
const masked = (email: string): string => { const [name = '', domain = ''] = email.toLowerCase().split('@'); return domain ? `${name.slice(0, 1)}${name.length > 1 ? '***' : ''}@${domain}` : ''; };
/** The team's call (24 Dec): the card shows the plan of the account that pays, with its address when it is not the browser account's. */
export function otherAccount(plan: AgentPlan, browserEmail?: string | null): string {
  const agent = (plan.emailMasked ?? '').toLowerCase();
  if (!plan.signedIn || !agent || !browserEmail) return '';
  const same = agent.includes('*') ? masked(browserEmail) === agent : browserEmail.toLowerCase() === agent;
  return same ? '' : plan.emailMasked!;
}

/** The words of the card for this plan (exported for the tests). */
export function planCardWords(p: AgentPlan): { title: string; line: string; low: boolean; meter: number | null; main: boolean } {
  if (!p.signedIn) return { title: t('pn.plans.cardOut'), line: t('pn.plans.cardOutLine'), low: false, meter: null, main: false };
  const left = typeof p.left === 'number' ? p.left : null, limit = typeof p.limit === 'number' && p.limit > 0 ? p.limit : null;
  const meter = left !== null && limit && typeof p.usedPercent === 'number' ? Math.max(0, Math.min(100, p.usedPercent)) : null; // it fills as tasks are used, with the ring's own number; the words say what is left
  const low = left !== null && limit !== null && left <= Math.max(2, Math.ceil(limit * 0.1));
  const name = NAME[p.plan ?? 'free'] ?? '';
  const state = p.state ?? 'free';
  if (state === 'grace' || state === 'grace_over') return { title: t('pn.plans.top.failed'), line: p.graceEndsAt && state === 'grace' ? t('pn.pay.graceUntil', { plan: name, date: day(p.graceEndsAt) }) : t('pn.pay.graceOver'), low: true, meter: null, main: true };
  if (state === 'cancel') return { title: p.endsAt ? t('pn.plans.top.ends', { plan: name, date: day(p.endsAt) }) : name, line: t('pn.plans.top.endsSub'), low: false, meter, main: false };
  if (state === 'insider') return { title: t('pn.plans.top.insider'), line: left !== null && limit ? t('pn.plans.top.insiderSub', { limit: count(limit), left: count(left), date: day(p.periodEnd) }) : '', low, meter, main: false };
  if (state === 'free' || state === 'ended') {
    const offer = low && left !== null && typeof p.plusTasks === 'number'; // what Plus gives is the server's figure, or it is not said
    const line = offer ? t('pn.plans.cardLowLine', { left: count(left), plus: count(p.plusTasks!) }) : limit ? t('pn.plans.cardFreeLine', { n: count(limit) }) : '';
    return { title: t('pn.plans.cardFree'), line: [line, !offer && left !== null && limit ? t('pn.plans.top.left', { left: count(left), limit: count(limit) }) : ''].filter(Boolean).join(' '), low, meter, main: true };
  }
  const renew = p.renewsAt ? (p.amount && p.currency ? t('pn.pay.renewsFor', { date: day(p.renewsAt), price: money(p.amount, p.currency) }) : t('pn.pay.renews', { date: day(p.renewsAt) })) : '';
  return { title: t('pn.plans.top.plan', { plan: name }), line: [left !== null && limit ? t('pn.plans.top.left', { left: count(left), limit: count(limit) }) : '', renew].filter(Boolean).join(' '), low, meter, main: false };
}

export function AgentPlanCard({ profileId, open, id = 'agent-plan', browserEmail }: { profileId: string; open: () => void; id?: string; /** the browser account's address (Settings › Account): the card names the paying account when it is another one */ browserEmail?: string | null }) {
  const plan = useAgentPlan(profileId);
  if (!plan || !plan.ok || plan.configured === false) return null; // no agent, or an account service this build does not offer: no card
  const words = planCardWords(plan);
  const other = otherAccount(plan, browserEmail);
  const still = reducedMotion();
  return (
    <section className="sx-plan" id={id} data-setting={id} aria-label={words.title} data-low={words.low || undefined}>
      <span className="sx-plan__sign" aria-hidden="true"><DotMatrix shape={plan.signedIn ? PLAN_SIGNS[0] : undefined} preset="still" size={22} reducedMotion={still} label="" /></span>
      <span className="sx-plan__words"><b className="sx-plan__title">{words.title}</b>{words.line && <span className="sx-plan__line">{words.line}</span>}{other && <span className="sx-plan__line" data-other-account="">{t('pn.plans.cardFor', { email: other })}</span>}</span>
      <Key kind={words.main ? 'main' : 'quiet'} className="sx-plan__key" onClick={open}>{t('pn.gate.seePlans')}</Key>
      {words.meter !== null && <span className="sx-plan__meter" data-tone={arcToneOf(words.meter / 100)} aria-hidden="true"><span className="sx-plan__fill" style={{ width: `${words.meter}%` }} /></span>}
    </section>
  );
}
