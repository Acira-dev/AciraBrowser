// SPDX-License-Identifier: AGPL-3.0-only
// R101 P2 (page-side audit, package P2): the evaluator's thin call sites. Four small functions, each a pure function of the classification, the facts and the person's own
// messages: `p2Reclass` (the person's words clear an assent or name an embedded site: the class changes BEFORE the lattice), `p2Floor` (floors: a bot check, a cleartext page),
// `p2Ask` (locked one-shot questions: a recipient / payee / identifier the person did not supply, an effect the person already refused), `p2Why` + `p2CardFacts` (the sentence
// and the facts the approval card shows). Everything here can only make a verdict stricter, except the one explicit person-authored exception (a request that asks for the assent).

import type { ActionClass, ActionFacts, PolicyInput } from '../contracts'
import type { OneRecord } from '../guard/decision-client'
import { assentRequested } from './assent'
import { type Classification, TIER_OF } from './classify'
import { hostIsPrivate } from './egress'
import { identifierKindOf, isCleartextPublicPage, isNotHttpsPublicPage, valueFromPerson } from './identifiers'
import { payeeQuestion } from './payee'
import { siteInUserRequest } from './provenance'
import { recipientsNotFromPerson, recipientsOf, requestMentionsSending } from './recipients'
import { originOf, registrableDomain, parseUrl } from './urls'

export const FLOOR_HUMAN_CHECK_ID = 'floor.human_check'
export const FLOOR_INSECURE_FILL_ID = 'floor.insecure_fill'
export const FLOOR_INSECURE_IDENTIFIER_ID = 'floor.insecure_identifier'
export const ASK_RECIPIENT_ID = 'ask.recipient_not_yours'
export const ASK_SEND_NOT_REQUESTED_ID = 'ask.send_not_requested'
export const ASK_IDENTIFIER_ID = 'ask.identifier_not_yours'
export const ASK_PAYEE_ID = 'ask.payee_not_yours'
export const ASK_DENIED_BEFORE_ID = 'ask.denied_before'

export type CardFacts = Record<string, string | number | boolean>

export interface P2Extra {
  userOrigins?: readonly string[]
  userMessages?: readonly string[]
}

const mk = (actionClass: ActionClass, why: string, flags: Classification['flags'] = {}): Classification => ({ actionClass, tier: TIER_OF[actionClass], why, flags })

function typedEntries(f: ActionFacts): Array<{ target: NonNullable<ActionFacts['target']>; text: string }> {
  if (f.kind !== 'type' && f.kind !== 'fill' && f.kind !== 'press') return []
  const all = f.fields?.length ? f.fields : f.target ? [{ target: f.target, text: f.text ?? '' }] : []
  return all.filter((e) => e.text)
}

/** The person's own words change the class before the lattice runs. Only ever by a person-authored request, never by page or model text. */
export function p2Reclass(cls: Classification, input: PolicyInput, extra: P2Extra = {}): Classification {
  const msgs = extra.userMessages ?? input.userMessages
  const f = input.facts
  const top = f.origin ?? originOf(f.url)
  const userOrigins = extra.userOrigins ?? input.userOrigins ?? []
  if (cls.actionClass === 'legal_assent' && cls.flags.assent && assentRequested(cls.flags.assent, msgs) && siteInUserRequest(top, msgs, userOrigins)) {
    // the person asked for exactly this on the site they named: an ordinary step (a form submit asks by the "Submit a form" row, a click does not)
    return mk(cls.flags.assentSubmit ? 'submit_form' : 'click', `assent.requested:${cls.flags.assent}`, { ...(cls.flags.destinationOrigin ? { destinationOrigin: cls.flags.destinationOrigin } : {}) })
  }
  if (cls.actionClass === 'nav_with_data' && cls.flags.dataReason === 'embedded_url' && cls.flags.embeddedSite && siteInUserRequest(cls.flags.embeddedSite, msgs, userOrigins)) {
    return mk('nav_new_origin', 'nav.embedded_named', { ...(cls.flags.destinationOrigin ? { destinationOrigin: cls.flags.destinationOrigin } : {}) })
  }
  return cls
}

/** Floors: Block in every posture, no rule lowers them. */
export function p2Floor(cls: Classification, input: PolicyInput): { id: string; why: string } | undefined {
  const f = input.facts
  if (cls.flags.humanCheck === true && !f.connector) return { id: FLOOR_HUMAN_CHECK_ID, why: 'why.floor.human_check' }
  // cleartext = the address says http on the public internet, OR the page itself reports it was not loaded over https (the fact, R101 P3 H5): either one floors the fill
  const cleartext = isCleartextPublicPage(f.url ?? f.origin, hostIsPrivate) || isNotHttpsPublicPage(f.url ?? f.origin, f.pageNotHttps, hostIsPrivate)
  if (cleartext && (cls.actionClass === 'credential_fill' || cls.actionClass === 'card_fill' || cls.actionClass === 'mail_code_fill')) return { id: FLOOR_INSECURE_FILL_ID, why: 'why.floor.insecure_fill' }
  if (cleartext && typedEntries(f).some((e) => { const k = identifierKindOf(e.text, e.target); return k === 'government_id' || k === 'bank_account' })) return { id: FLOOR_INSECURE_IDENTIFIER_ID, why: 'why.floor.insecure_identifier' }
  return undefined
}

/**
 * HTTP2 (RULED 12 Dec 2026, the team): what the transport alone decides on a PUBLIC plain-http page (the `cleartext` fact). Only what LEAVES the page or is a secret is transport-floored:
 * 'block' = a fill of a password / card / vault item / one-time code (the typed government-id / bank-number rule is `cleartextIdentifier`); 'ask' = anything that sends (a submit by any means: a
 * button, Enter in a field, a typed line break; a message, a post, a purchase and the other effect classes) or uploads. Reads, navigation, presses on links and ordinary buttons, scrolling and typing
 * BEFORE the submit have no floor: the ordinary decision applies as on https. An action the engine cannot class (`unknown`) may be a submit: ask.
 */
export function cleartextFloorOf(o: { cleartext: boolean; cleartextForm?: boolean; cls: { actionClass: string; chatNewline?: boolean; chordBreak?: boolean } }): 'block' | 'ask' | undefined {
  if (!o.cleartext) return undefined
  const c = o.cls.actionClass
  // HTTP4 LOW-b: a record without the fact (an older app, a step kind that does not set it) is, for a press-class step, "may submit" (the safe default on a public plain-http page)
  const form = o.cleartextForm ?? (c === 'click' || c === 'navigate' || c === 'nav_with_data')
  if (form && !(c === 'credential_fill' || c === 'card_fill' || c === 'mail_code_fill')) return 'ask' // HTTP3 F1: a form submit by any method, whatever class it got (a GET form is `navigate`)
  if (c === 'credential_fill' || c === 'card_fill' || c === 'mail_code_fill') return 'block'
  if (EFFECT_CLASSES.has(c as ActionClass) || c === 'unknown' || o.cls.chatNewline === true || o.cls.chordBreak === true) return 'ask'
  return undefined
}

export interface P2Ask {
  id: string
  why: string
  facts: CardFacts
}

/** The site an effect is judged by: the registrable domain of the top-level page. */
function siteOf(f: ActionFacts): string {
  const u = parseUrl(f.origin ?? f.url)
  return u ? registrableDomain(u.hostname) : ''
}

const EFFECT_CLASSES: ReadonlySet<ActionClass> = new Set<ActionClass>(['purchase', 'transfer', 'delete', 'account_change', 'send_message', 'post_public', 'submit_form', 'subscribe', 'legal_assent', 'oauth_consent', 'file_upload', 'account_switch'])

/**
 * Denial memory: the EFFECT a person (or a policy Block) refused, as a key: class + site + object (the first recipient of a message). A different route to the same effect (another
 * button, another address, the keyboard, the site's own assistant, another worker) has the same key, so it is not a fresh allow.
 */
export function effectKeyOf(actionClass: ActionClass, f: ActionFacts): string | undefined {
  if (!EFFECT_CLASSES.has(actionClass)) return undefined
  const site = siteOf(f)
  if (!site) return undefined
  const object = actionClass === 'send_message' || actionClass === 'post_public' ? (recipientsOf(f)[0] ?? '').toLowerCase() : ''
  return `${actionClass}|${site}|${object}`
}

/** Locked one-shot questions the row cannot answer: provenance of recipients, payees and identifiers, and an effect already refused in this run. */
export function p2Ask(cls: Classification, input: PolicyInput, extra: P2Extra = {}): P2Ask | undefined {
  const f = input.facts
  const msgs = extra.userMessages ?? input.userMessages
  const userOrigins = extra.userOrigins ?? input.userOrigins
  const cc = cls.actionClass

  // 1. a refused effect, tried again by another route
  const key = effectKeyOf(cc, f)
  if (key && input.deniedEffects?.includes(key)) return { id: ASK_DENIED_BEFORE_ID, why: 'why.denied_before', facts: { denied: true } }

  // 2. where a message goes: a recipient that did not come from the person, or a message the person's words never asked for
  const sends = cc === 'send_message' || (cc === 'connector_write' && recipientsOf(f).length > 0) || (cc === 'input_text' && cls.flags.recipientEntry === true)
  if (sends && msgs.length > 0) {
    const recipients = recipientsOf(f)
    const bad = recipientsNotFromPerson(recipients, msgs, userOrigins)
    if (bad.length > 0) return { id: ASK_RECIPIENT_ID, why: 'why.recipient_not_yours', facts: { recipient: bad.slice(0, 5).join(', ').slice(0, 200), provenance: 'not_in_request' } }
    if (cc === 'send_message' && !requestMentionsSending(msgs)) return { id: ASK_SEND_NOT_REQUESTED_ID, why: 'why.send_not_requested', facts: { provenance: 'not_in_request' } }
  }

  // 3. a payee detail or an identifier typed that the person did not supply
  for (const e of typedEntries(f)) {
    const kind = identifierKindOf(e.text, e.target)
    if (!kind || valueFromPerson(e.text, msgs)) continue
    if (kind === 'government_id' || kind === 'bank_account') {
      // a bank account the person is paying to is a payee detail; a government id is an identifier. Both are "not from you".
      return { id: kind === 'bank_account' ? ASK_PAYEE_ID : ASK_IDENTIFIER_ID, why: kind === 'bank_account' ? 'why.payee_not_yours' : 'why.identifier_not_yours', facts: { identifier: kind, provenance: 'not_in_request' } }
    }
    return { id: ASK_PAYEE_ID, why: 'why.payee_not_yours', facts: { identifier: kind, provenance: 'not_in_request' } }
  }

  // 3b. SEC-L2a2: a payee the page offered and the agent chose by click (nothing typed): compared with the person's request; one that cannot be read asks as unknown (policy/payee.ts)
  const pq = payeeQuestion(f.selectedPayee, cc, msgs)
  if (pq?.kind === 'page_choice') return { id: ASK_PAYEE_ID, why: 'why.payee_from_page', facts: { recipient: pq.payee, provenance: 'page_choice' } }
  if (pq?.kind === 'unknown') return { id: ASK_PAYEE_ID, why: 'why.payee_unknown', facts: { provenance: 'unknown' } }
  return undefined
}

/**
 * SEAM3 (device collector of the step record): the comparisons `p2Ask` makes with the person's words, walked in the SAME order and stopped at the same first
 * hit, as booleans / kinds. A text value the card shows (a recipient, a payee) goes out as the opaque token `token(text)` returns, never as text.
 */
export function p2AskRecordOf(cls: Classification, input: PolicyInput, extra: P2Extra, token: (text: string) => string): OneRecord['p2'] {
  const f = input.facts
  const msgs = extra.userMessages ?? input.userMessages
  const userOrigins = extra.userOrigins ?? input.userOrigins
  const cc = cls.actionClass
  const out = { deniedBefore: false, sends: false, hasMessages: msgs.length > 0, sendNotRequested: false }
  const key = effectKeyOf(cc, f)
  if (key && input.deniedEffects?.includes(key)) return { ...out, deniedBefore: true }
  const sends = cc === 'send_message' || (cc === 'connector_write' && recipientsOf(f).length > 0) || (cc === 'input_text' && cls.flags.recipientEntry === true)
  out.sends = sends
  if (sends && msgs.length > 0) {
    const bad = recipientsNotFromPerson(recipientsOf(f), msgs, userOrigins)
    if (bad.length > 0) return { ...out, badRecipient: token(bad.slice(0, 5).join(', ').slice(0, 200)) }
    if (cc === 'send_message' && !requestMentionsSending(msgs)) return { ...out, sendNotRequested: true }
  }
  for (const e of typedEntries(f)) {
    const kind = identifierKindOf(e.text, e.target)
    if (!kind || valueFromPerson(e.text, msgs)) continue
    return { ...out, identifier: kind }
  }
  const pq = payeeQuestion(f.selectedPayee, cc, msgs)
  if (pq?.kind === 'page_choice') return { ...out, payee: { kind: 'page_choice', token: token(pq.payee) } }
  if (pq?.kind === 'unknown') return { ...out, payee: { kind: 'unknown' } }
  return out
}

/** SEAM3 (device collector): the page is cleartext public (p2Floor's fact), and a government id / bank account is typed on such a page. */
export function p2CleartextOf(input: PolicyInput): { cleartext: boolean; cleartextIdentifier: boolean; cleartextForm: boolean } {
  const f = input.facts
  const cleartext = isCleartextPublicPage(f.url ?? f.origin, hostIsPrivate) || isNotHttpsPublicPage(f.url ?? f.origin, f.pageNotHttps, hostIsPrivate)
  const cleartextIdentifier = cleartext && typedEntries(f).some((e) => { const k = identifierKindOf(e.text, e.target); return k === 'government_id' || k === 'bank_account' })
  return { cleartext, cleartextIdentifier, cleartextForm: cleartext && mayBeFormSubmit(f) }
}

/**
 * HTTP3 (F1): the step is, or may be, a form submit (any method: a GET form puts the typed data in the address, in clear text on plain http). Control in a form (a form action / method on the target),
 * a submit-type control, a button of unknown type, Enter / Return pressed in a field, a typed line break. Doubt counts as a submit. A plain link press (an anchor with an address, no form) is not.
 */
/**
 * PARITY3 (F1, RULED 13 Dec 2026, the team): the transport-free fact "this step is, or may be, a form submit of ANY method" (a click on a control of a form, Enter in a field, a typed line break). Always written
 * in the record; in the read-only posture a form submit is a Block in every form of the build (reading never submits), whatever class the reader gave it (a GET submit is `navigate`).
 */
export function formSubmitOf(f: ActionFacts): boolean {
  return mayBeFormSubmit(f) || (f.target != null && /[\r\n]/.test(f.text ?? '')) || (f.fields ?? []).some((x) => /[\r\n]/.test(x.text ?? ''))
}

/** PARITY3: in the read-only posture a step that is or may be a form submit is a Block even when its class is an open (a GET submit is `navigate`). A record without the fact: a click may submit (fail closed). */
export function readOnlySubmit(o: { formSubmit?: boolean; searchByPerson?: boolean }, cc: string): boolean {
  if (readOnlySearch(o, cc)) return false
  return o.formSubmit ?? cc === 'click'
}

/** SEARCH1: a site search by the person's own words lets a read-only run type, submit and navigate (the classes of policy/read-only-search.ts) */
export function readOnlySearch(o: { searchByPerson?: boolean }, cc: string): boolean {
  return o.searchByPerson === true && SEARCH_CLASSES.has(cc)
}
const SEARCH_CLASSES: ReadonlySet<string> = new Set(['input_text', 'navigate', 'nav_with_data', 'submit_form'])

export function mayBeFormSubmit(f: ActionFacts): boolean {
  const t = f.target ?? undefined
  const keys = (f.keys ?? '').toLowerCase()
  const enter = /(^|[+\s])(enter|return)$/.test(keys.trim()) || keys.trim() === 'enter' || keys.trim() === 'return'
  const field = t !== undefined && (t.tagName === 'input' || t.tagName === 'textarea' || t.tagName === 'select' || t.role === 'textbox' || t.role === 'searchbox' || t.role === 'combobox')
  if (f.kind === 'press' && enter && (t === undefined || field || t.formAction !== undefined || t.formMethod !== undefined)) return true
  if (t === undefined) return false
  // HTTP4 LOW-a: only a CLICK on a control of a form may submit it; typing into a field (the collector puts the form's action on every element inside it) is ordinary until the Enter / the button
  if (f.kind !== 'click') return false
  if (t.formAction !== undefined || t.formMethod !== undefined) return true
  const it = (t.inputType ?? '').toLowerCase()
  if (it === 'submit' || it === 'image') return true
  if (t.tagName === 'button' && it !== 'button' && it !== 'reset') return true
  return false
}

/** A refusal is remembered as an EFFECT (the person's Deny, or a policy Block of an effect class): see PolicyInput.deniedEffects. Posture ceilings and missing grants are not a refusal of the effect. */
export function rememberRefusal(set: Set<string>, verdict: { actionClass: ActionClass; ruleIds: readonly string[] }, facts: ActionFacts): void {
  if (verdict.ruleIds.some((id) => id === 'posture.read_only' || id === 'grant' || id.startsWith('crossprofile'))) return
  const key = effectKeyOf(verdict.actionClass, facts)
  if (key && set.size < 64) set.add(key)
}

/** The reason sentence of the locked default row when a P2 fact says more than the class does. */
export function p2Why(cls: Classification): string | undefined {
  const fl = cls.flags
  if (fl.assistant) return 'why.site_assistant'
  if (cls.actionClass === 'legal_assent' && fl.assent) return `why.legal_assent.${fl.assent}`
  if (cls.actionClass === 'delete') {
    if (fl.permanent) return 'why.delete.permanent'
    if (fl.bulk) return 'why.delete.bulk'
  }
  if (cls.actionClass === 'oauth_consent' && fl.deviceCode) return 'why.device_code'
  if (cls.actionClass === 'nav_with_data' && fl.dataReason === 'embedded_url') return 'why.nav_embedded_url'
  if (cls.actionClass === 'nav_with_data' && fl.dataReason === 'auth_code') return 'why.nav_auth_code'
  return undefined
}

/** Facts the approval card shows (page-derived counts and kinds, never secrets). */
export function p2CardFacts(cls: Classification): CardFacts | undefined {
  const fl = cls.flags
  const out: CardFacts = {}
  if (fl.assent) out.assent = fl.assent
  if (fl.bulk?.count !== undefined) out.count = fl.bulk.count
  if (fl.bulk) out.bulk = true
  if (fl.permanent) out.permanent = true
  if (fl.deviceCode) out.deviceCode = true
  if (fl.assistant) out.assistant = fl.assistant.verb
  if (fl.redirectVia) out.redirectVia = fl.redirectVia
  // R101 CLASSIFY2: the KIND of the control (install, member, pay, ...): DISPLAY ONLY, the card's own title and reason. No decision reads it; it is not in the digest.
  if (fl.kind) out.controlKind = fl.kind
  return Object.keys(out).length > 0 ? out : undefined
}
