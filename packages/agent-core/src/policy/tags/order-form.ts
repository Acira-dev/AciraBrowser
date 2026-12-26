// SPDX-License-Identifier: AGPL-3.0-only
// ORDER1 (13 Dec 2026): a form SUBMIT whose only purchase word is the bare noun/verb "order" ("Submit order", "Send order request") on a page the device READ and found no money on is a form submit, not a purchase.
// Evidence of money is structural and read from the live page, never from the label: a payment-card field or provider frame, a saved payment method, a labelled total or ANY price shown on the page (page-shape.ts),
// a checkout / payment / order address (the form's or the page's), or any other purchase word in the name. Unread page facts, a link or a plain button (not a form submit) keep the control a purchase (stricter).
// Shared by the rules (tags/rules.ts), the device's own claims (guard/own-class.ts) and the person floor's signs (guard/person-floor-signs.ts) so they never disagree.
import type { BagTags, TargetStruct, TargetTags } from './types'
import { TAG, type TagName } from './tag-ids'

const has = (b: BagTags | null | undefined, t: TagName): boolean => !!b && Array.isArray(b.hits) && b.hits.includes(TAG[t])
const low = (v: unknown): string => String(v ?? '').toLowerCase()
/** a control that submits its form (structure only; the same test as guard/person-floor-signs.ts submitsForm) */
function submitsFormOf(t: TargetStruct): boolean {
  const kind = `${low(t.tagName)}:${low(t.inputType)}`
  return !!t.hasFormAction && (kind === 'input:submit' || kind === 'input:image' || kind === 'button:submit' || kind === 'button:')
}

export function bareOrderForm(s: TargetStruct, g: TargetTags): boolean {
  const p = s.pageShape
  if (!p || p.card || p.formCard || p.saved || p.total) return false // unread, or money shown: stays a purchase
  const N = g.name
  if (!has(N, 'purchase.strong~order') || has(N, 'purchase.weak') || has(N, 'transfer.strong') || has(N, 'subscribe.strong')) return false
  if (N.n === 0 || N.n > 4) return false
  if (!submitsFormOf(s)) return false
  if (has(g.form, 'set.purchaseUrl') || has(g.page, 'set.purchaseUrl') || has(g.form, 'purchase.strong') || has(g.page, 'purchase.strong')) return false
  if (has(g.form, 'set.cartWords') || has(g.page, 'set.cartWords')) return false // basket state in the address
  return true
}
