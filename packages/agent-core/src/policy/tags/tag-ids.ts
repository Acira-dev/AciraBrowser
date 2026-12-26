// SPDX-License-Identifier: AGPL-3.0-only
// TAG IDS: a stable number for every list / phrase group / token set / flag the step reader (classify) consults.
//
// The id is derived from the NAME of the list (FNV-1a of the name, folded to 20 bits), never from its position, so it is the same on every run and
// in every build as long as the name is the same. This file holds NO words: only the names of our own lists (they are our vocabulary, not page text)
// and numbers. The rules (rules.ts) import this file and nothing that holds words.
//
// Names with a "~" are VARIANT tags: they say something about the FIRST entry of a list that hit in a bag (the rules need three such facts:
// "the first hit is the single word order", "... is the single word cancel", "... is a multi-word phrase").

import type { ActionClass } from '../../contracts'

export const TAG_NAMES = [
  // ---- the lexicon lists (lexicons.generated.ts via lexicon.ts LEX)
  'purchase.strong', 'purchase.weak', 'transfer.strong', 'delete.strong', 'delete.weak', 'subscribe.strong', 'send_message.strong', 'post_public.strong',
  'account_change.strong', 'oauth_consent.strong', 'oauth_consent.weak', 'acVerbs', 'acObjects', 'genericConfirm', 'checkoutFinalizers', 'checkoutContext',
  'destructiveContext', 'composerContext', 'composerPublic', 'safePreview', 'filterOrView', 'dismissOrNavigation', 'nonTransactionalPage', 'orderNounContext',
  'highStakes', 'humanCheck',
  // ---- lists that sit inside lexicon.ts / classify.ts
  'signOut', 'cartPhrases', 'cartAddPhrases', 'addrObjects', 'declinePhrases', 'subChoicePhrases', 'stepAnchors',
  // ---- variants of the first hit
  'purchase.strong~order', 'delete.strong~phrase', 'account_change.strong~phrase', 'subscribe.strong~phrase', 'highStakes~cancel', 'highStakes~order',
  // ---- token sets (a token of the bag is in the set)
  'set.oauthAllow', 'set.confirmWords', 'set.switchVerbs', 'set.switchObjects', 'set.cancel', 'set.subscribe', 'set.switch', 'set.searchFindQuery', 'set.searchWords',
  'set.chatLabel', 'set.notChat', 'set.sendControl', 'set.postControl', 'set.addrVerbs', 'set.addrPath', 'set.cartWords', 'set.cartWordsNoWish', 'set.cartVerbs',
  'set.cartExclude', 'set.cartAddPath', 'set.accountArea', 'set.searchPath', 'set.subscribeWord', 'set.savingWord', 'set.purchaseUrl',
  // ---- flags over the whole token list of a bag
  'flag.allGenericStep', 'flag.allStepTok', 'flag.allStepPath', 'flag.allSearchLabelOk',
] as const

export type TagName = (typeof TAG_NAMES)[number]

/** FNV-1a (32 bit) of the name, folded to 20 bits, never 0. */
export function tagIdOf(name: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < name.length; i++) {
    h ^= name.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return ((h ^ (h >>> 20)) & 0xfffff) || 1
}

function buildTag(): Record<TagName, number> {
  const out = {} as Record<TagName, number>
  const seen = new Map<number, string>()
  for (const n of TAG_NAMES) {
    const id = tagIdOf(n)
    const clash = seen.get(id)
    if (clash) throw new Error(`tag id clash: ${clash} / ${n}`)
    seen.set(id, n)
    out[n] = id
  }
  return out
}

/** name -> stable id */
export const TAG: Readonly<Record<TagName, number>> = buildTag()

/** Action classes as numbers (derived tags carry a class as a number; the position in this list is part of the wire format: append only). */
export const CLASS_LIST: readonly ActionClass[] = [
  'read', 'navigate', 'nav_new_origin', 'nav_with_data', 'input_text', 'select', 'click', 'cart_add', 'submit_form', 'send_message', 'post_public', 'purchase',
  'subscribe', 'transfer', 'delete', 'account_change', 'oauth_consent', 'file_upload', 'file_download', 'credential_entry', 'payment_entry', 'credential_fill',
  'mail_code_fill', 'card_fill', 'account_switch', 'legal_assent', 'dialog_accept', 'tab_open', 'connector_read', 'connector_write', 'private_network',
  'blocked_scheme', 'unknown',
]
export const classIdOf = (c: ActionClass | undefined): number => (c === undefined ? 0 : CLASS_LIST.indexOf(c) + 1)
export const classOfId = (id: number): ActionClass | undefined => (id > 0 ? CLASS_LIST[id - 1] : undefined)

/** Our own enum vocabularies carried by derived tags (names of OUR kinds, not page words). Append only. */
export const ASSENT_KINDS = ['terms', 'esign', 'account', 'subscription'] as const
export const OPTIN_KINDS = ['newsletter', 'marketing', 'data_sharing', 'terms'] as const
export const CONSEQUENTIAL_KINDS = ['download', 'install', 'upload', 'member', 'role', 'connect', 'key'] as const
export const COMMITMENT_KINDS = ['pay', 'money', 'code', 'wipe', 'unlink', 'security', 'grant', 'share', 'subscribe', 'send'] as const

/** index + 1, 0 = none */
export const enumId = (list: readonly string[], v: string | undefined): number => (v === undefined ? 0 : list.indexOf(v) + 1)
export const enumOf = <T extends string>(list: readonly T[], id: number): T | undefined => (id > 0 ? list[id - 1] : undefined)
