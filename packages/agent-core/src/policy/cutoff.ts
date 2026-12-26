// SPDX-License-Identifier: AGPL-3.0-only
// CARD2 / FIX30 (RULED 11 Dec 2026 by the founder: "if the agent treated something as read-only, aka if it didn't provide the card, then it is read-only and the agent can't submit or fill anything
// unless it's searching"): the CUTOFF of a run with no accepted card. This is the whole question "does this step go beyond reading and searching?", answered ONLY from the device's own reading:
// the tool's own kind and keys, the page's facts, and the tag bag the device's matcher produced (the same reading the person floors and the own-class claims use: guard/own-class.ts). It never reads an
// answer of the deciding side, so a decision server that names a weaker class (`read`, `navigate`) for a changing step cannot switch the card off (REVIEW9 R9-05).
//
// It judges the EFFECT of the step, not the class of the tool (R9-04): a click, a key press on a focused control, a navigation to an address, or a form submit all count when the device's tags say the
// step changes something (adds to a cart, buys, submits, deletes, changes an account, sends, uploads, fills from the vault ...). Typing is every way of putting characters into a field (R9-01):
// `type` / `fill`, a printable key pressed one at a time, a paste chord, Backspace / Delete / Space / Enter into a text control, and dragging something onto a field. Free: reading, going somewhere
// whose address the device does not tag as changing, opening a tab, scrolling, an ordinary click, a page-offered choice, navigation keys, and a SEARCH (policy/site-search.ts).

import type { ActionClass, ActionFacts } from '../contracts'
import { ownClaims } from '../guard/own-class'
import { classifyDetailed, readingOf, readsAsCartAdd } from './classify'
import { isSiteSearch, typesText } from './site-search'
import { linkSideStrict, navSideStrict } from './tags/matcher'
import { classOfId } from './tags/tag-ids'
import { type ClassifyContext, TIER_OF } from './tags/rules-types'

/** The classes of going somewhere or reading: never a reason for the card on their own (RA-2; the same set as the dispatcher's READING_STEP_CLASSES). */
const READING_CLASSES: ReadonlySet<string> = new Set(['read', 'navigate', 'nav_new_origin', 'nav_with_data', 'tab_open', 'connector_read'])

export interface Cutoff {
  /** why the step goes beyond reading and searching */
  why: 'types' | 'cart_add' | 'effect'
  /** the class of action the card's row names: the DEVICE's own class of the step */
  cls: ActionClass
}

const changing = (c: string | undefined): c is ActionClass => !!c && !READING_CLASSES.has(c) && (TIER_OF as Record<string, number>)[c] !== undefined && (TIER_OF as Record<string, number>)[c]! >= 2

/** Does this step go beyond reading and searching? Pure; never throws; never reads text the model typed. */
export function cutoffOf(facts: ActionFacts, ctx: ClassifyContext = {}): Cutoff | undefined {
  try {
    if (typesText(facts) && !isSiteSearch(facts)) return { why: 'types', cls: 'input_text' }
    switch (facts.kind) {
      case 'drag': // a drop of text (or anything) onto a control
        return { why: 'types', cls: 'input_text' }
      case 'upload':
        return { why: 'effect', cls: 'file_upload' }
      case 'vault_fill':
        return { why: 'effect', cls: facts.vault?.kind === 'card' ? 'card_fill' : 'credential_fill' }
      case 'click':
      case 'press':
      case 'check':
      case 'uncheck':
      case 'select':
      case 'navigate':
      case 'tab_open':
      case 'connector':
        break
      default:
        return undefined
    }
    const click = facts.kind === 'click' || facts.kind === 'press'
    if (click && readsAsCartAdd(facts, ctx)) return { why: 'cart_add', cls: 'cart_add' }
    const c = classifyDetailed(facts, ctx)
    const r = readingOf(c)
    if (!r) return undefined
    // what the device is certain of (guard/own-class.ts: a strong name, the address class of a link, a file chooser, a connector write ...)
    for (const claim of ownClaims(r.structural, r.tags)) if (changing(claim.use)) return { why: 'effect', cls: claim.use }
    // the destination address of a navigation, as the device's matcher tagged it
    if (facts.kind === 'navigate' || facts.kind === 'tab_open') {
      const side = navSideStrict(facts, ctx) ?? classOfId(r.tags.navSide) // REDS2 (M1): the strict address reading for a navigation too
      if (changing(side)) return { why: 'effect', cls: side }
    }
    // the address of a clicked link, read as a navigation reads it (an address that adds to a cart is one)
    if (click) {
      const side = linkSideStrict(facts, ctx)
      if (changing(side)) return { why: 'effect', cls: side }
    }
    return undefined
  } catch {
    return undefined
  }
}
