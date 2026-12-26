// SPDX-License-Identifier: AGPL-3.0-only
// Masking for the vault's model-facing metadata. The model (and the phone, and the replay) only ever see these
// masked forms: never a full username, never a password, never a card number or expiry.

import type { VaultItemMeta } from '../contracts'

/** "randomdude@gmail.com" -> "ran...@gmail.com"; "bob" -> "b..."; "" -> "". */
export function maskUsername(username: string): string {
  const value = (username ?? '').trim()
  if (!value) return ''
  const at = value.lastIndexOf('@')
  if (at > 0 && at < value.length - 1) {
    const local = value.slice(0, at)
    const domain = value.slice(at + 1)
    const keep = local.length <= 3 ? 1 : 3
    return `${local.slice(0, keep)}...@${domain}`
  }
  const keep = value.length <= 3 ? 1 : 2
  return `${value.slice(0, keep)}...`
}

const BRANDS: Record<string, string> = {
  visa: 'Visa',
  mastercard: 'Mastercard',
  amex: 'American Express',
  discover: 'Discover',
  jcb: 'JCB',
  diners: 'Diners Club',
  unionpay: 'UnionPay',
}

export function brandName(network: string | undefined): string {
  if (!network) return 'Card'
  return BRANDS[network.toLowerCase()] ?? 'Card'
}

/** Row as the passwords vault index/list returns it for a login (plain values, in-process only). */
export interface RawLogin {
  id: string
  revision: number
  origin: string
  username: string
  nickname?: string
  hasTotp?: boolean
}

/** Row as the passwords vault returns it for a card (metadata only: last4, never the number). */
export interface RawCard {
  id: string
  revision: number
  network?: string
  last4: string
  expired?: boolean
  nickname?: string
}

/** A user-given card name: control characters out, 40 characters. */
export function cleanNickname(text: string | undefined): string {
  return (text ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '').trim()
    .replace(/\d(?:[ -]?\d){7,}/g, '') // a run of 8+ digits is a card-number-like string: never shown
    .trim()
    .slice(0, 40)
}

export function loginMeta(row: RawLogin): VaultItemMeta {
  return {
    itemId: row.id,
    revision: row.revision,
    kind: 'login',
    origin: row.origin,
    usernameMasked: maskUsername(row.username),
    ...(cleanNickname(row.nickname) ? { nickname: cleanNickname(row.nickname) } : {}),
    ...(row.hasTotp ? { hasTotp: true } : {}),
  }
}

export function cardMeta(row: RawCard): VaultItemMeta {
  const last4 = String(row.last4 ?? '').replace(/\D/g, '').slice(-4)
  return {
    itemId: row.id,
    revision: row.revision,
    kind: 'card',
    last4,
    brand: brandName(row.network),
    expired: Boolean(row.expired),
    ...(cleanNickname(row.nickname) ? { nickname: cleanNickname(row.nickname) } : {}),
  }
}

/** One line per item for the model and the work log. Nothing here is secret. */
export function describeMeta(meta: VaultItemMeta): string {
  if (meta.kind === 'login') {
    let host = meta.origin ?? ''
    try {
      host = new URL(meta.origin ?? '').host
    } catch {
      /* keep the raw text */
    }
    const same = meta.number ? ` (account ${meta.number} for this site${meta.addedOn ? `, added ${meta.addedOn}` : ''})` : ''
    return `login ${meta.itemId} ${host} ${meta.nickname ? `"${meta.nickname}" ` : ''}${meta.usernameMasked || '(no username)'}${same}${meta.source ? ` [from ${meta.source}]` : ''}${meta.hasTotp ? ' [2FA code saved: use fill_saved_totp]' : ''}`
  }
  const brand = meta.brand ?? 'Card'
  return `card ${meta.itemId} ${brand} ending ${meta.last4 ?? '????'}${meta.nickname ? ` "${meta.nickname}"` : ''}${meta.expired ? ' (expired)' : ''}`
}

/** Short label for approval cards / the phone: "ran...@gmail.com on login.localhost" or "Visa ending 4242". */
export function labelFor(meta: VaultItemMeta): string {
  if (meta.kind === 'card') return `${meta.brand ?? 'Card'} ending ${meta.last4 ?? '????'}${meta.nickname ? ` (${meta.nickname})` : ''}`
  let host = meta.origin ?? ''
  try {
    host = new URL(meta.origin ?? '').host
  } catch {
    /* keep the raw text */
  }
  const named = meta.usernameMasked ? `${meta.usernameMasked} on ${host}` : host
  const where = meta.nickname ? `${named} ("${meta.nickname}")` : named
  return meta.source ? `${where} (from ${meta.source})` : where
}
