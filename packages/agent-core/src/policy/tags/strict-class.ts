// SPDX-License-Identifier: AGPL-3.0-only
// GUARD CUT9: the STRICT STAND-IN of the step reader, for the day tags/rules.ts leaves the device (a cut build without the server's class). NOT WIRED YET (see
// .scratch/builders/GUARD/CUT9.md): today every build still runs the full rules on the device.
//
// It reads the STRUCTURE of the step only (what kind of step and control; the device's own address verdicts; whether a typed value is card- / key-shaped or an
// auth address, which are floors by definition), never a word tag. One class cannot be strict for every consumer at once (a floor wants credential_entry, the buy
// counter wants purchase, the away client any risky class), so the answer is a SET: `maybe` holds every class the full rules could give this structure, and a
// consumer must take the worst over the set (a floor if ANY member is a floor class, risky if ANY is risky, counted in EVERY counter a member belongs to).
// `cls` (display and tier) is the member with the highest tier. Exact (a single member) only where the full rules read structure alone.

import type { ActionClass } from '../../contracts'
import { ACTION_CLASSES } from '../../guard/vocab'
import { FLOOR_CLASSES } from '../floor-classes'
import { TIER_OF } from './rules-types'
import { classOfId } from './tag-ids' // GUARD U11
import type { EntryTags, StructuralFacts, TagBag, TargetStruct } from './types'

export interface StrictClass {
  cls: ActionClass
  maybe: ReadonlySet<ActionClass>
}

/** every class a page address can carry as its side effect (the device's address reading: a commit class, a sign-out, a form submit) */
const SIDE: readonly ActionClass[] = ['purchase', 'transfer', 'delete', 'account_change', 'oauth_consent', 'subscribe', 'send_message', 'post_public', 'account_switch', 'submit_form']
/** everything an acting step on a control can turn out to be, except the floor classes (those come from the structure below) */
const ACTING: readonly ActionClass[] = ACTION_CLASSES.filter((c) => !FLOOR_CLASSES.has(c))
const MODIFIER_NAMES = new Set(['ctrl', 'control', 'alt', 'meta', 'cmd', 'command', 'win', 'windows', 'super', 'option', 'os', 'altgraph', 'hyper', 'fn'])

function of(set: Iterable<ActionClass>): StrictClass {
  const maybe = new Set(set)
  let cls: ActionClass = 'unknown'
  let tier = -1
  for (const c of maybe) if (TIER_OF[c] > tier || (TIER_OF[c] === tier && c === 'unknown')) { cls = c; tier = TIER_OF[c] }
  return { cls, maybe }
}
const one = (c: ActionClass): StrictClass => of([c])

/** the floors a control's structure and its typed value say by themselves */
function controlFloors(targets: readonly TargetStruct[], entries: readonly (EntryTags | undefined)[], into: Set<ActionClass>): void {
  for (const t of targets) {
    if (t.isCredentialField || t.isOtpField) into.add('credential_entry')
    if (t.isPaymentField) into.add('payment_entry')
    for (const v of [t.link?.pre, t.formUrl?.r]) if (v) into.add(v.actionClass)
  }
  for (const e of entries) {
    if (!e) continue
    if (e.secret === 1) into.add('payment_entry')
    if (e.secret === 2 || e.authUrl) into.add('credential_entry')
  }
}

/**
 * The stand-in's answer. `tags` is read ONLY for the typed value's own shape (`secret`, `authUrl`): a card- or key-shaped value and an auth address are floors by
 * definition, found by the device's value detectors, not by a word list.
 */
export function strictClassOf(s: StructuralFacts, tags?: TagBag): StrictClass {
  if (s.connectorMode) {
    const c = s.connector
    if (!c) return one('unknown')
    if (c.argShape) return one('nav_with_data')
    return of(['nav_with_data', c.readOnlyHint === true ? 'connector_read' : 'connector_write'])
  }
  if (s.dialog !== 'none') return one(s.dialog === 'dismiss' ? 'click' : 'dialog_accept')
  if (s.readKind) return one('read')
  switch (s.kind) {
    case 'meta':
      return one(s.effect === 'read' ? 'read' : 'unknown')
    case 'navigate':
    case 'tab_open': {
      const n = s.nav
      if (!n || n.state === 'none') return one(s.effect === 'read' ? 'read' : 'unknown')
      if (n.state === 'unparseable' || !n.r) return one('unknown')
      const res = n.r.actionClass
      if (res !== 'navigate' && res !== 'nav_new_origin') return one(res)
      // GUARD U11: the address's side effect is the device's own reading of it (the matcher's class id `navSide`): a navigation is exact when the reading is there
      if (tags) return one(classOfId(tags.navSide) ?? (s.kind === 'tab_open' ? 'tab_open' : res))
      return of([s.kind === 'tab_open' ? 'tab_open' : res, ...SIDE])
    }
    case 'tab_close':
      return one('tab_open')
    case 'download':
      return s.download ? one(s.download.actionClass) : one('unknown')
    case 'upload':
      return one('file_upload')
    case 'file_write':
      return one(s.fileWrite ? 'file_download' : 'unknown')
    case 'vault_fill': {
      const v = s.vault
      if (v?.part === 'save') return one('account_change')
      if (v?.part === 'mailcode' || v?.part === 'maillink') return one('mail_code_fill')
      return one(v?.kind === 'card' || (!v && s.toolMentionsCard) || s.anyFieldPayment ? 'card_fill' : 'credential_fill')
    }
    case 'type':
    case 'fill':
    case 'select':
    case 'check':
    case 'uncheck':
    case 'drag':
    case 'press':
    case 'click': {
      const set = new Set<ActionClass>(ACTING)
      const targets = [...(s.target ? [s.target] : []), ...(s.fields ?? []).map((x) => x.target)]
      const entries = [tags?.entry, ...(tags?.fields ?? []).map((x) => x.entry), ...(tags?.press ? [tags.press.empty, tags.press.space, tags.press.key] : [])]
      controlFloors(targets, entries, set)
      if (s.kind === 'press') {
        const parts = (s.keys ?? '').split('+').map((p) => p.trim().toLowerCase()).filter(Boolean)
        if (parts.some((p) => MODIFIER_NAMES.has(p)) || parts.some((p) => /^f\d{1,2}$/.test(p))) set.add('blocked_scheme') // a chord or a function key may act on the browser itself
      }
      return of(set)
    }
    default:
      return one(s.effect === 'read' ? 'read' : 'unknown')
  }
}
