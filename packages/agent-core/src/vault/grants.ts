// SPDX-License-Identifier: AGPL-3.0-only
// VAULT2 (feature 1): every use of the vault for the agent has a purpose (a site, a kind of use), a scope (this task, or this site) and an END. The person's SIGN-IN LIST is the
// Website rules of the classes below, seen in one place: "Ask each time" (ask), "Allow" (allow, with an end date), "Never" (block). Nothing here is a second authority: the engine
// still decides every call from the same rules and Never still wins (deny precedence). What this file adds is the vocabulary and the end date.

import type { ActionClass, Rule } from '../contracts'

/** The classes the sign-in list controls: the vault typing a saved login / authenticator code, and a code or link the person's mail holds. Cards have their own guard (vault/card-guard.ts). */
export const VAULT_SIGNIN_CLASSES: readonly ActionClass[] = ['credential_fill', 'mail_code_fill']

/** The setting (Settings > Vault): how many days a saved "Always on this site" grant lasts; 0 = no end. */
export const VAULT_GRANT_DAYS_SETTING = 'vaultGrantDays'
export const DEFAULT_VAULT_GRANT_DAYS = 30
export const MAX_VAULT_GRANT_DAYS = 3650
const DAY_MS = 24 * 60 * 60 * 1000

export const isVaultSigninClass = (cls: string): boolean => (VAULT_SIGNIN_CLASSES as readonly string[]).includes(cls)

/** The days to use from a stored setting value: a whole number from 0 (never ends) to 3650; anything else is the 30-day default. */
export function grantDaysFrom(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) return DEFAULT_VAULT_GRANT_DAYS
  return Math.min(MAX_VAULT_GRANT_DAYS, Math.floor(raw))
}

/** When a grant made now ends (undefined = never). */
export function grantEndsAt(now: number, days: number): number | undefined {
  return days > 0 ? now + days * DAY_MS : undefined
}

/** True for an Allow rule whose end date has passed: it no longer allows anything, so the vault asks again. A Block or Ask never expires (Never must stay Never). */
export function isGrantExpired(rule: Pick<Rule, 'decision' | 'expiresAt'>, now: number): boolean {
  return rule.decision === 'allow' && typeof rule.expiresAt === 'number' && rule.expiresAt <= now
}

/** The saved rules that still count: everything but expired Allow grants. */
export function liveRules<R extends Pick<Rule, 'decision' | 'expiresAt'>>(saved: readonly R[], now: number): R[] {
  return saved.some((r) => isGrantExpired(r, now)) ? saved.filter((r) => !isGrantExpired(r, now)) : [...saved]
}

/**
 * An ended Allow grant asks again, also where the default would let the vault through (a saved login is allowed by default behind Windows Hello): when the verdict is Allow, the
 * class is a vault sign-in class and an Allow grant of the person's for this site and class has ended, the answer becomes an Ask with the ordinary "renew" reason. A site with no
 * grant, or a grant that has not ended, is not touched.
 */
export function askWhenGrantEnded<V extends { decision: string; reasonTpl: string }>(
  verdict: V,
  cls: string,
  site: string | undefined,
  saved: readonly Pick<Rule, 'decision' | 'expiresAt' | 'scope' | 'actionClass' | 'origin' | 'layer'>[],
  now: number,
  matchOrigin: (pattern: string, origin: string) => boolean,
): V {
  if (verdict.decision !== 'allow' || !site || !isVaultSigninClass(cls)) return verdict
  const mine = saved.filter((r) => r.layer === 'user' && r.scope === 'website' && r.actionClass === cls && !!r.origin && r.decision === 'allow' && matchOrigin(r.origin as string, site))
  const ended = mine.length > 0 && mine.every((r) => isGrantExpired(r, now)) // a newer grant for the same site that has not ended renews it
  return ended ? ({ ...verdict, decision: 'ask', reasonTpl: 'why.rule.renew' } as V) : verdict
}
