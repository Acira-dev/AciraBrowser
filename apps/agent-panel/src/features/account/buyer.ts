// SPDX-License-Identifier: AGPL-3.0-only
// PLANS (24 Dec 2026), never a second plan by mistake. A plan is bought for the account the AI uses on this profile: the page shows that account's plan and Checkout charges it. Until people have settled on
// one account, the browser's Account page of the same profile can hold ANOTHER one, and that one may pay already. So main is asked who the purchase is for and what the other account has (`account.buyer`), when the
// page opens and AGAIN at the press: Checkout opens only for the account the page shows, and only after a plan on the other one was said.
import { useCallback, useEffect, useRef, useState } from 'react'
import { accountApi } from './api'
import { planNameOf } from './billing'
import type { PlanId } from '@contracts'
import type { AccountSnapshot } from './model'
import { tr } from '../../ui/tr'

export interface Buyer {
  /** The account Checkout charges; null = the AI is signed out. */
  mine: { id?: string; email?: string } | null
  /** The browser's account on this profile when it is another one. `known` false = it could not be asked whether it has a plan. */
  other: { email: string; plan: Exclude<PlanId, 'free'> | null; known: boolean } | null
}

const words = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 320) : undefined)
/** Main's answer, or null from a shell that does not know the question (there is nothing to compare or to say then). */
export function normalizeBuyer(raw: unknown): Buyer | null {
  if (!raw || typeof raw !== 'object' || !('mine' in raw)) return null
  const r = raw as { mine?: { id?: unknown; email?: unknown } | null; other?: { email?: unknown; plan?: unknown; known?: unknown } | null }
  const o = r.other, plan = o?.plan === 'plus' || o?.plan === 'pro' || o?.plan === 'team' ? o.plan : null
  return {
    mine: r.mine ? { ...(words(r.mine.id) ? { id: words(r.mine.id) } : {}), ...(words(r.mine.email) ? { email: words(r.mine.email) } : {}) } : null,
    other: o && words(o.email) ? { email: words(o.email)!, plan, known: plan !== null || o.known === true } : null,
  }
}

/** The page shows one account and the purchase would go to another (somebody signed in or out meanwhile): nothing opens. */
export const buyerChanged = (b: Buyer, s: AccountSnapshot): boolean => !b.mine || (!!b.mine.id && !!s.account.userId && b.mine.id !== s.account.userId)

/** What has to be said before Checkout opens: the other account pays already (`paid`), or nobody could say. `key` tells whether the person has read exactly this. */
export function buyerWarning(b: Buyer | null): { key: string; paid: boolean; text: (mine: string) => string } | null {
  const o = b?.other
  if (!o || (o.known && !o.plan)) return null
  return o.plan
    ? { key: `${o.email}:${o.plan}`, paid: true, text: mine => tr('pn.plans.buyer.has', { email: o.email, plan: planNameOf(o.plan!), mine }) }
    : { key: `${o.email}:?`, paid: false, text: mine => tr('pn.plans.buyer.unknown', { email: o.email, mine }) }
}

/** The answer for the page (null until it is there), and the question asked anew. Read when the account shown changes, when the page comes into sight and when the window comes back. */
export function useBuyer(signedIn: boolean, who: string | undefined): [Buyer | null, () => Promise<Buyer | null>] {
  const [buyer, setBuyer] = useState<Buyer | null>(null)
  const turn = useRef(0) // only the newest answer is shown
  const read = useCallback(async () => {
    const mine = ++turn.current
    const b = await accountApi.buyer()
    if (mine === turn.current) setBuyer(b)
    return b
  }, [])
  useEffect(() => {
    setBuyer(null)
    if (!signedIn) return
    let asking = false // the window coming back brings both events: one question
    const ask = () => {
      if (asking || document.visibilityState === 'hidden') return
      asking = true
      void read().catch(() => undefined).finally(() => { asking = false }) // a question without an answer is asked again at the press
    }
    ask()
    // the page is there about a second before its view is on screen, and no focus follows: without this nobody was asked until the press
    document.addEventListener('visibilitychange', ask)
    window.addEventListener('focus', ask)
    return () => { turn.current++; document.removeEventListener('visibilitychange', ask); window.removeEventListener('focus', ask) }
  }, [signedIn, who, read])
  return [buyer, read]
}
