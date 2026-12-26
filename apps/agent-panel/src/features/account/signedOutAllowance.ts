// SPDX-License-Identifier: AGPL-3.0-only
// CREDITUI2 (F2): the ONLY place the signed-out sentences get their numbers (nobody is signed in, so no account answer exists to read them from). LINK1: the numbers now come from the server's PUBLIC plans answer
// (GET /entitlements/plans, read in the background by the shell: account.info.plans) when it is reachable and sane; the constants below are the built-in fallback for offline, an old server or a
// malformed answer, so a signed-out panel never shows a blank or a zero. Once the person is signed in every figure comes from the account data. A cross-test (signedOutAllowance.test.ts) reads the server's own
// seed and fails when these differ.
/** Free credits a month (server: guard_credit_allowance 'free'). */
export const FREE_CREDITS = 400
/** Credits of one ordinary task (server: guard_settings credit_factor). */
export const CREDIT_FACTOR = 20
/** Insider credits a month (server: guard_credit_allowance 'insider'). */
export const INSIDER_CREDITS = 10000
/** "about N ordinary tasks" of the Free sentence. */
export const FREE_ABOUT_TASKS = FREE_CREDITS / CREDIT_FACTOR

/** The public plans answer as account.info carries it: credits a month of each plan and the credits an ordinary task costs. */
export interface PublicPlansView { perTask: number; plans: { free: number; plus: number; pro: number; insider: number; team: number } }
const PLAN_NAMES = ['free', 'plus', 'pro', 'insider', 'team'] as const
const sane = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 10_000_000
/** Defensive (it crossed IPC): all five plans and the per-task cost must be whole numbers from 1 to 10 million, else null. */
export function normalizePlans(raw: unknown): PublicPlansView | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const p = (r.plans && typeof r.plans === 'object' ? r.plans : null) as Record<string, unknown> | null
  if (!p || !sane(r.perTask) || !PLAN_NAMES.every(n => sane(p[n]))) return null
  return { perTask: r.perTask, plans: { free: p.free as number, plus: p.plus as number, pro: p.pro as number, insider: p.insider as number, team: p.team as number } }
}

export interface SignedOutNumbers { freeCredits: number; insiderCredits: number; perTask: number; freeAboutTasks: number }
export const BUILT_IN_NUMBERS: SignedOutNumbers = { freeCredits: FREE_CREDITS, insiderCredits: INSIDER_CREDITS, perTask: CREDIT_FACTOR, freeAboutTasks: FREE_ABOUT_TASKS }
/** The numbers the signed-out sentences show: the server's public answer when it is there and sane, else the built-in ones. Never a blank, never a zero. */
export function signedOutNumbers(plans: unknown): SignedOutNumbers {
  const p = normalizePlans(plans)
  if (!p) return BUILT_IN_NUMBERS
  return { freeCredits: p.plans.free, insiderCredits: p.plans.insider, perTask: p.perTask, freeAboutTasks: Math.max(1, Math.round(p.plans.free / p.perTask)) }
}
