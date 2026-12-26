// SPDX-License-Identifier: AGPL-3.0-only
// VAULT2 (feature 1): the SIGN-IN LIST is the person's Website rules for the vault's sign-in classes, seen in one place, and the list of where the vault signed in is the activity log's own
// vault fills. Nothing here is a second store: a row is built from `rules.list` and `activity.list`, and a change is a `rules.upsert` / `rules.delete` the Rules sheet shows too.

export const SIGNIN_CLASSES = ['credential_fill', 'mail_code_fill'] as const
export type SignInChoice = 'ask' | 'allow' | 'never'
export const DAYS_CHOICES = [30, 90, 365, 0] as const

interface RuleLike { id: string; layer?: string; scope?: string; origin?: string; actionClass?: string; decision?: string; expiresAt?: number; lastTriggeredAt?: number; pathPrefix?: string }

export interface SignInRow {
  /** https://example.com */
  origin: string
  host: string
  choice: SignInChoice
  /** The end of an Allow (ms), when it has one. */
  expiresAt?: number
  /** An Allow whose end has passed: the vault asks again. */
  ended: boolean
  /** The last time the vault typed something for the agent here (ms). */
  lastUsed?: number
  /** class -> saved rule id */
  rules: Record<string, string>
}

export interface VaultUse {
  id: string
  at: number
  site: string
  task: string
  what: 'password' | 'authenticator' | 'card' | 'mailcode' | 'link'
  how: 'question' | 'saved_rule' | 'task_rule' | 'default'
  /** A card fill: the total and the shop the person was asked about (never the number). */
  detail?: string
}

const hostOf = (origin: string): string => { try { return new URL(origin).host } catch { return origin } }
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {})

/** What the activity log says the vault typed for the agent (newest first as the log gives them). */
export function normalizeUses(raw: unknown): VaultUse[] {
  const out: VaultUse[] = []
  for (const e of arr(obj(raw).entries)) {
    const x = obj(e)
    const use = obj(x.vaultUse)
    if (typeof use.what !== 'string' || typeof x.at !== 'number') continue
    out.push({ id: String(x.id ?? ''), at: x.at, site: String(x.site ?? ''), task: String(x.taskTitle ?? ''), what: use.what as VaultUse['what'], how: (use.how as VaultUse['how']) ?? 'default', ...(typeof use.detail === 'string' && use.detail ? { detail: use.detail.slice(0, 80) } : {}) })
  }
  return out
}

/** The activity log names a site by its host name; a rule names its origin, which may carry a port (a local or test site): the same site either way. */
const sameHost = (a: string, b: string): boolean => a.replace(/:[0-9]+$/, '') === b.replace(/:[0-9]+$/, '')

/** One row per site that has a saved Website rule for a sign-in class (a stricter class decides what the row shows: Never over Ask over Allow). */
export function buildRows(rulesRaw: unknown, uses: readonly VaultUse[], now: number): SignInRow[] {
  const byOrigin = new Map<string, SignInRow>()
  for (const r0 of arr(obj(rulesRaw).rules)) {
    const r = r0 as RuleLike
    if (r.layer !== 'user' || r.scope !== 'website' || !r.origin || r.pathPrefix || !(SIGNIN_CLASSES as readonly string[]).includes(String(r.actionClass))) continue
    const row = byOrigin.get(r.origin) ?? { origin: r.origin, host: hostOf(r.origin), choice: 'allow' as SignInChoice, ended: false, rules: {} }
    row.rules[String(r.actionClass)] = r.id
    const ended = r.decision === 'allow' && typeof r.expiresAt === 'number' && r.expiresAt <= now
    const choice: SignInChoice = r.decision === 'block' ? 'never' : r.decision === 'ask' ? 'ask' : 'allow'
    const rank = { allow: 0, ask: 1, never: 2 } as const
    if (rank[choice] > rank[row.choice]) row.choice = choice
    if (choice === 'allow' && typeof r.expiresAt === 'number') { row.expiresAt = Math.min(row.expiresAt ?? r.expiresAt, r.expiresAt); row.ended = row.ended || ended }
    byOrigin.set(r.origin, row)
  }
  for (const u of uses) {
    for (const row of byOrigin.values()) if (sameHost(row.host, u.site) && (row.lastUsed ?? 0) < u.at) row.lastUsed = u.at
  }
  return [...byOrigin.values()].sort((a, b) => a.host.localeCompare(b.host))
}

/** The rule writes that make `row` (or a new site) say `choice`: one saved Website rule per class; an Allow ends after `days` (0 = never). */
export function writesFor(origin: string, existing: Record<string, string>, choice: SignInChoice, days: number, now: number): Array<Record<string, unknown>> {
  return SIGNIN_CLASSES.map((cls) => ({
    ...(existing[cls] ? { id: existing[cls] } : {}),
    scope: 'website',
    origin,
    actionClass: cls,
    decision: choice === 'never' ? 'block' : choice,
    expiresAt: choice === 'allow' && days > 0 ? now + days * 24 * 60 * 60 * 1000 : null,
  }))
}

/** "example.com", "https://Example.com/x" -> "https://example.com" (undefined when it is not a web address). */
export function originFromInput(text: string): string | undefined {
  const t = text.trim()
  if (!t) return undefined
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return undefined
    if (!u.hostname.includes('.') && u.hostname !== 'localhost') return undefined
    return u.origin
  } catch {
    return undefined
  }
}
