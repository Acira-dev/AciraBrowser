// SPDX-License-Identifier: AGPL-3.0-only
// What a plan holds, as the server SAID it and nothing else (the team, 24 Dec 2026: every number on the Plans page comes from the server's answer, none typed in). `planFacts` (billing.ts) fills what is missing
// from built-in figures, which is right for a limit that must always have a number; a page that sells must not: a fact the server did not give is absent here, and its line is not drawn.
// Sources, in this order: the signed-in answer's per-plan limits (credits, computers, schedules; null = no limit), this account's own allowance, the public plans answer (credits only, for a signed-out person).
// A plan's price has the same source, the server's plans, and one way to the screen (cardPrice): for the plan a person pays, the amount of their own bill; else the price in the server's plans; and while no answer
// carries one (24 Dec 2026), the list price of billing.ts, which plansFromServer.test.tsx holds to PLAN_PRICE_USD in the server's plans.mjs. Nothing else in the app may name a price (the same test).
import { formatMoney, listPrice, priceOf, type BuyablePlan, type PlanLimits } from './billing'
import type { AccountInfo, AccountSnapshot } from './model'

export interface ServerFacts { credits?: number; tasks?: number; devices?: number; /** null = no limit */ schedules?: number | null }
type Info = Pick<AccountInfo, 'plans' | 'planLimits'> | null | undefined

export function serverFacts(id: 'free' | BuyablePlan, s: AccountSnapshot | null | undefined, info?: Info): ServerFacts {
  const l: PlanLimits = { ...info?.planLimits?.[id], ...s?.planLimits?.[id] }
  const mine = s?.account.signedIn === true && s.account.plan === id && s.account.insider !== true
  const factor = s?.guardCredits?.factor ?? info?.plans?.perTask
  const credits = l.credits ?? (mine ? s.guardCredits?.limit : undefined) ?? info?.plans?.plans[id]
  // a server that counts tasks (its credits switched off, or an older one) says them for the person's own plan
  const tasks = credits !== undefined && factor ? Math.floor(credits / factor) : mine && !s.guardCredits ? s.tasks?.limit : undefined
  return { ...(credits !== undefined ? { credits } : {}), ...(tasks ? { tasks } : {}), ...(l.devices !== undefined ? { devices: l.devices } : {}), ...(l.schedules !== undefined ? { schedules: l.schedules } : {}) }
}
/**
 * The price of a month in the server's plans: `plans.<id>.price`, beside `limits`, as {amount, currency} with the amount in cents ({amount: 500, currency: 'usd'} is $5). Only US dollars, which is what the page says under
 * the cards; anything else counts as not said.
 */
export function readPlanPrices(plans: unknown): Partial<Record<BuyablePlan, number>> | undefined {
  const out: Partial<Record<BuyablePlan, number>> = {}
  for (const id of ['plus', 'pro'] as const) {
    const p = (plans as Record<string, { price?: { amount?: unknown; currency?: unknown } | null } | null> | null | undefined)?.[id]?.price
    if (p && typeof p.amount === 'number' && Number.isInteger(p.amount) && p.amount > 0 && p.amount <= 100_000 && String(p.currency).toLowerCase() === 'usd') out[id] = p.amount
  }
  return Object.keys(out).length ? out : undefined
}
/** What a month of a plan costs, wherever the app says it. */
export function cardPrice(id: 'free' | BuyablePlan, s: AccountSnapshot): string {
  const said = id === 'free' ? undefined : s.planPrices?.[id as BuyablePlan]
  return (s.account.plan === id && priceOf(s)) || (said ? formatMoney(said, 'USD') : listPrice(id))
}
/** What an Insider key gives, in tasks, or nothing when the server did not say it. */
export function insiderTasks(s: AccountSnapshot, info: Info): number | undefined {
  const credits = info?.plans?.plans.insider, factor = s.guardCredits?.factor ?? info?.plans?.perTask
  return credits && factor ? Math.floor(credits / factor) : s.account.insider === true ? serverTasks(s) : undefined
}
const serverTasks = (s: AccountSnapshot): number | undefined => (s.guardCredits ? Math.floor(s.guardCredits.limit / s.guardCredits.factor) : s.tasks?.limit)
