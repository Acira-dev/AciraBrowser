// SPDX-License-Identifier: AGPL-3.0-only
// Plan limits (PAY2, spec 3.3): what the plan holds, by the plan the person is on, and "See plans", which opens the plans card: one place to buy, with the price and the terms. Nothing is sold in a notice.
// The numbers come from the same adapter as the plans card (features/account/billing.ts). Security is never gated: rules, approvals, quarantine and Stop are the same on every plan.
import { AskCard } from '../approvals/AskCard'
import { Key } from '../../../../src/features/agent-ui/Parts'
import { openSettings } from '../state/app'
import { isFreeLike, planFacts, planStateOf } from '../features/account/billing'
import { accountGateStore, useGateSnapshot } from '../features/account/gate'
import { stripInvisible } from '../ui/safeText'

import { tr } from '../ui/tr'
export type PlanLimit = 'workers' | 'schedules' | 'included_ai' | 'ai_busy' | 'other'

/** Notice templates that mean "over your plan's limit": `notice.plan_limit` {limit, max?} (and `plan.*` / `*.over_limit` spellings). */
export function planLimitOf(tpl: string, values?: Record<string, string | number | boolean>): PlanLimit | undefined {
  const isPlan = tpl === 'notice.plan_limit' || tpl === 'plan.limit' || tpl.startsWith('plan.') || /(^|\.)(workers|schedules)_(cap|over_limit)$/.test(tpl)
  if (!isPlan) return undefined
  const hint = String(values?.limit ?? values?.kind ?? tpl).toLowerCase()
  if (hint.includes('busy')) return 'ai_busy'
  if (hint.includes('worker') || hint.includes('parallel')) return 'workers'
  if (hint.includes('schedule')) return 'schedules'
  if (hint.includes('ai') || hint.includes('credit')) return 'included_ai'
  return 'other'
}

/** The cap the plan has, when the notice says (`max`): a positive whole number, else undefined. */
export function planLimitMax(values?: Record<string, string | number | boolean>): number | undefined {
  const n = Number(values?.max)
  return Number.isInteger(n) && n > 0 ? n : undefined
}

/** The words for a limit, for the plan this person is on. `max` = the cap the notice itself names. */
export function planLimitText(limit: PlanLimit, max?: number): string {
  const s = accountGateStore.get().snapshot
  const plan = s?.account.plan ?? 'free'
  const own = plan === 'plus' || plan === 'pro' ? planFacts(plan, s) : plan === 'free' ? planFacts('free', s) : undefined
  const free = !s || isFreeLike(planStateOf(s)) || plan === 'free'
  switch (limit) {
    case 'workers': {
      if (free) return tr('pn.pay.limit.helpersFree', { plus: planFacts('plus', s).helpers, pro: planFacts('pro', s).helpers })
      const n = max ?? own?.helpers
      return n ? tr('pn.pay.limit.helpersPlan', { n }) : tr('pn.run.planNotice.thisIsOverYourPlan')
    }
    case 'schedules': {
      const n = max ?? own?.schedules ?? undefined
      if (!n) return tr('pn.run.planNotice.thisIsOverYourPlan')
      return free && s?.account.insider !== true ? tr('pn.pay.limit.schedulesFree', { n }) : tr('pn.pay.limit.schedulesPlan', { n })
    }
    case 'included_ai': return tr('pn.pay.limit.ownAi')
    // the shared daily ceiling of the included AI was reached (not this person's credits): try later, or use their own AI
    case 'ai_busy': return tr('pn.pay.limit.aiBusy')
    default: return tr('pn.run.planNotice.thisIsOverYourPlan')
  }
}

/** An IPC failure that means "over your plan's limit": `{ok:false, code:'plan_limit', limit:'schedules', upgrade:true, message}`. */
export function planLimitFailure(out: { ok?: boolean; code?: string; limit?: string; upgrade?: boolean; message?: string; max?: number } | undefined): { limit: PlanLimit; max?: number; message?: string } | undefined {
  if (!out || out.ok !== false || (out.code !== 'plan_limit' && out.upgrade !== true)) return undefined
  const limit = planLimitOf('notice.plan_limit', { limit: String(out.limit ?? '') }) ?? 'other'
  const message = typeof out.message === 'string' && out.message.trim() ? stripInvisible(out.message).trim().slice(0, 240) : undefined
  return { limit, ...(typeof out.max === 'number' && out.max > 0 ? { max: Math.floor(out.max) } : {}), ...(message ? { message } : {}) }
}

export const PLAN_SAFETY_NOTE = tr("pn.run.planNotice.safetyChecksApprovalsAndRules")

/** The one way from a limit to the plans: Settings, at the plans card. */
export function SeePlansButton() {
  return <Key kind="main" onClick={() => openSettings('plans')}>{tr('pn.gate.seePlans')}</Key>
}

/** Inline notice: the limit in words, "See plans" where another plan would change it, and the reminder that security is never limited by plan. */
export function PlanLimitNotice({ limit, max, message }: { limit: PlanLimit; max?: number; /** The app’s own plain-words text for a failed call (IPC `message`): used for a limit this panel has no words for. */ message?: string }) {
  const s = useGateSnapshot()
  // helpers at once is information, an AI of one's own is chosen elsewhere, and nobody on Pro is shown plans
  const key = (limit === 'schedules' || limit === 'other') && s?.account.plan !== 'pro' && s?.account.plan !== 'team'
  return (
    <AskCard role="note" data-plan-limit={limit} title={limit === 'other' && message ? message : planLimitText(limit, max)} line={key ? PLAN_SAFETY_NOTE : undefined} keys={key ? <SeePlansButton /> : undefined} />
  )
}
