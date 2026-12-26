// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Passwords & cards: what main reports (`vault.meta`) turned into display rows. Nothing here is secret:
// usernames are already masked by main and cards show brand + last 4 only.
import type { VaultItemMeta } from '@contracts'

import { tr } from '../../ui/tr'
export interface VaultMeta {
  enabled: boolean
  /** True while the vault is closed: no counts or items until the person unlocks with Windows Hello. */
  locked: boolean
  available: boolean
  counts: { logins: number; cards: number } | null
  items: VaultItemMeta[]
}

const asNumber = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0)

/** Tolerant: an unexpected reply (older main, mock bridge) shows as a locked, empty vault rather than a crash. */
export function normalizeMeta(raw: unknown): VaultMeta {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const items = Array.isArray(r.items)
    ? (r.items as unknown[]).filter((i): i is VaultItemMeta => !!i && typeof i === 'object' && typeof (i as VaultItemMeta).itemId === 'string' && ((i as VaultItemMeta).kind === 'login' || (i as VaultItemMeta).kind === 'card'))
    : []
  const counts =
    r.counts && typeof r.counts === 'object'
      ? { logins: asNumber((r.counts as Record<string, unknown>).logins), cards: asNumber((r.counts as Record<string, unknown>).cards) }
      : null
  return {
    enabled: r.enabled !== false,
    locked: typeof r.locked === 'boolean' ? r.locked : counts === null,
    available: r.available !== false,
    counts,
    items,
  }
}

export function hostOfOrigin(origin: string | undefined): string {
  if (!origin) return ''
  try {
    return new URL(origin).host.replace(/^www\./, '')
  } catch {
    return origin.replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '')
  }
}

export interface SiteGroup {
  host: string
  origin: string
  logins: VaultItemMeta[]
}

export function groupLogins(items: VaultItemMeta[]): SiteGroup[] {
  const groups = new Map<string, SiteGroup>()
  for (const item of items) {
    if (item.kind !== 'login') continue
    const host = hostOfOrigin(item.origin)
    const group = groups.get(host) ?? { host, origin: item.origin ?? '', logins: [] }
    group.logins.push(item)
    groups.set(host, group)
  }
  return [...groups.values()].sort((a, b) => a.host.localeCompare(b.host))
}

export function cards(items: VaultItemMeta[]): VaultItemMeta[] {
  return items.filter((i) => i.kind === 'card')
}

export function cardLabel(item: VaultItemMeta): string {
  const brand = item.brand && item.brand !== 'Card' ? item.brand : tr("vaultui.network.unknown")
  return `${brand} ${tr(item.expired ? 'pn.vault.endingExpired' : 'pn.vault.ending', { last4: item.last4 ?? '????' })}`
}

export function countsText(counts: { logins: number; cards: number }): string {
  return tr('pn.n.andTwo', { a: tr('pn.n.savedLogin', { count: counts.logins }), b: tr('pn.n.savedCard', { count: counts.cards }) })
}

// ---------------------------------------------------------------------------------------------
// "Don't let Acira fill here": a saved Block rule for class credential_fill on the site (C's rules service)
// ---------------------------------------------------------------------------------------------

export interface BlockRule {
  id: string
  host: string
}

function asRuleList(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw
  if (raw && typeof raw === 'object' && Array.isArray((raw as { rules?: unknown }).rules)) return (raw as { rules: unknown[] }).rules
  return []
}

export function normalizeBlockRules(raw: unknown): BlockRule[] {
  const out: BlockRule[] = []
  for (const r of asRuleList(raw)) {
    const rule = r as Record<string, unknown>
    if (!rule || rule.scope !== 'website' || rule.decision !== 'block' || rule.actionClass !== 'credential_fill') continue
    if (typeof rule.id !== 'string' || typeof rule.origin !== 'string') continue
    if (rule.layer !== undefined && rule.layer !== 'user') continue
    out.push({ id: rule.id, host: hostOfOrigin(rule.origin) })
  }
  return out
}

/** RuleInput for `rules.upsert` (packages/agent-core/src/policy/rules-service.ts). */
export function blockRuleInput(origin: string) {
  return { scope: 'website' as const, origin, actionClass: 'credential_fill' as const, decision: 'block' as const, source: 'user' as const }
}

/**
 * What Acira says about saved logins and the AI, in plain words. The Safety settings (stream Q) show the same lines; the list line is the disclosure
 * for "list without a prompt": the AI can see that a login exists for the page it is on (masked username), nothing more, until Windows Hello confirms a fill.
 */
export const VAULT_DISCLOSURE = {
  fill: tr("pn.vault.model.windowsHelloConfirmsEverySingle"),
  list: tr("pn.vault.model.toFillALoginThe"),
  cvv: tr("pn.vault.model.securityCodesCvvAreNever"),
} as const


// ---------------------------------------------------------------------------------------------
// 2FA keys: what the panel may know about one (never the key or a code)
// ---------------------------------------------------------------------------------------------

export const TOTP_DISCLOSURE =
  tr("pn.vault.model.a2faKeyYouAdd")
/** VAU-2: what a login nickname is for (it is not a secret). */
export const NICKNAME_HELP = tr("pn.vault.model.aShortNameForThis")

export const TOTP_PASTE_HELP =
  tr("pn.vault.model.onTheWebsiteChooseEnter")

/** One login, as a row label: masked name, plus "account 2" and the day it was added when several logins for the site look alike. */
export function loginRowLabel(login: VaultItemMeta): string {
  const masked = login.usernameMasked || 'no username'
  // VAU-2: the person's own nickname for the login ("Work") comes first when there is one
  const name = login.nickname ? `${login.nickname}: ${masked}` : masked
  return login.number ? `${name} (account ${login.number}${login.addedOn ? `, added ${login.addedOn}` : ''})` : name
}

export interface TotpScan {
  token: string
  digits: number
  period: number
  algorithm: string
  issuer?: string
}

/** The reply of a QR scan: {token, digits, period, ...} or {cancelled:true}. */
export function normalizeScan(raw: unknown): TotpScan | undefined {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  if (r.cancelled === true || typeof r.token !== 'string') return undefined
  return {
    token: r.token,
    digits: asNumber(r.digits) || 6,
    period: asNumber(r.period) || 30,
    algorithm: typeof r.algorithm === 'string' ? r.algorithm : 'SHA1',
    ...(typeof r.issuer === 'string' && r.issuer ? { issuer: r.issuer.slice(0, 60) } : {}),
  }
}

export function normalizeTotpResult(raw: unknown): { digits: number; period: number } {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  return { digits: asNumber(r.digits) || 6, period: asNumber(r.period) || 30 }
}

/** Items after one login's 2FA state changed (the vault is locked again after each change, so the list is updated here, not re-read). */
export function withTotpState(items: VaultItemMeta[], itemId: string, hasTotp: boolean): VaultItemMeta[] {
  return items.map((item) => (item.itemId === itemId ? { ...item, hasTotp } : item))
}
