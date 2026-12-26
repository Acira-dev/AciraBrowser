// SPDX-License-Identifier: AGPL-3.0-only
// S2 (AP-2 / SC-08): what the person SAW on an approval card, as a comparable record. An approval is bound to the action's identity
// (digest.ts actionDigest: node, document, frame, role, name, href, form action, typed text) AND to these material facts: the action
// kind and class, the top-level and frame origin, the page's total ("$12.99"), the recipients, the typed text / field values, the
// whole-form summary around a submit, the upload file names and the destination. Immediately before the approved action runs the
// facts are collected again; any difference means the person approved something else, so nothing runs and the card is shown again
// with "Changed since you approved: Total $12.99 -> $19.99".
//
// Also here: SC-07 (the destination of a link click / form submit, derived from CDP target facts) so the card, "Not in your request",
// the lease check and the new-origin trigger see where a click goes.

import { NON_TEXT_INPUT_TYPES } from '../policy/control-reading' // GUARD SRV3
import type { ActionFacts } from '../contracts'
import type { ActedObject } from '../cdp/object-read'
import { actionIdentity } from './digest'
import { canonicalJson, originOf, sha256Hex } from './util'

/** One field of the form an approved action submits, as the card shows it (sensitive values are masked, never hashed in). */
export interface FormFieldView {
  label: string
  value: string
  /** R101 ENGINE8H: a multi-line text box read whole (up to 4000 characters): the message of a send */
  long?: boolean
}

/** The page-side part of the material facts (compose.ts collects it over CDP; tests inject it). */
export interface PageMaterial {
  /** Recipients the action would reach (e-mail addresses from typed text, mailto links, recipient lines). */
  recipients?: string[]
  /** The form the target submits: visible fields with masked values. */
  form?: { fields: FormFieldView[]; method?: string; actionOrigin?: string }
  /** R101 CARD12: what the click acts on (the item(s) a menu item or short button applies to), read from the page; see cdp/object-read.ts. */
  object?: ActedObject
}

/** R101 CARD12: the object of an approved click as the card shows it and the approval binds it: short quoted page text, the count, and a fingerprint of every name read. Display + binding only. */
export interface ObjectMaterial {
  state: 'read' | 'unreadable'
  /** The first names (<= 5), page text. */
  items: string[]
  count: number
  /** sha256 of all names read: a change anywhere in the selection changes it. */
  sha: string
}

export interface MaterialFacts {
  actionClass: string
  kind: string
  topOrigin: string | null
  frameOrigin: string | null
  destination: string | null
  /** The order total as the card shows it ("$12.99"), page-derived. */
  amount: string | null
  recipients: string[]
  /** sha256 of every typed value (target text + field texts), never the text itself. */
  typedSha: string | null
  files: string[]
  form: FormFieldView[] | null
  /** R101 CARD12: the object of a click on a menu item / short button of a delete (null = not applicable). Bound into the approval digest and the operation key: another file is another operation. */
  object?: ObjectMaterial | null
  /**
   * R101 CARD14: the account the page is signed in as when the card is shown (the masked label from the page's own signals; null = not read). Bound into the approval digest and the
   * operation key: "send as Me" and "send as Eve" are two operations (a no to one is not a no to the other, a yes to one is not a yes to the other if the page switched account while the card was open).
   */
  account?: string | null
  /** R101 CARD14: the saved card filled on this tab that an order-like click would pay with, as the card shows it ("Visa ending 4242"); null = none. Bound like every other fact of the card. */
  card?: string | null
  /**
   * R101 ENGINE8G (review red 4): sha256 of the WHOLE message a send-like click carries (the text typed into the tab in this run and every full value of the form the page reads), never the text:
   * a body that changes between the yes and the click (even after the 120 characters the card shows of a field) is another operation. Absent when there is no body.
   */
  bodySha?: string | null
}

/** R101 CARD14: facts of the run's own state the card shows next to the page's (not readable from the action's facts). */
export interface MaterialContext {
  /** The account the page is signed in as (masked label from the page's own signals). */
  account?: string
  /** The saved card filled on the tab (label with brand + last 4). */
  card?: string
  /** R101 ENGINE8G: the message a send-like click carries (text typed into this tab in this run). */
  body?: string
}

const MENU_LIKE = /^(menuitem|menuitemcheckbox|menuitemradio)$/i

/**
 * R101 CARD12: does this approved action act on an item the clicked control does not name? A delete-class click (a web page's own control, not a connector) on a menu item, or on a short button
 * ("Delete", "Move to bin", "Remove from folder": 24 characters at most): the name says what happens, not to what. A long name ("Delete project Alpha plan") contains its object and needs no read.
 */
export function needsObject(facts: ActionFacts, actionClass: string): boolean {
  if (actionClass !== 'delete' || facts.effect !== 'write' || facts.connector) return false
  if (facts.kind !== 'click' && facts.kind !== 'press') return false
  const t = facts.target
  if (!t) return false
  return MENU_LIKE.test(t.role ?? '') || (t.name ?? '').trim().length <= 24
}

function objectMaterial(o: ActedObject): ObjectMaterial {
  if (o.state !== 'read' || o.names.length === 0) return { state: 'unreadable', items: [], count: 0, sha: '' }
  return { state: 'read', items: o.names.slice(0, 5), count: o.count, sha: sha256Hex(JSON.stringify(o.names)) }
}

const NAV_CLICK_KINDS = new Set(['click', 'press'])

function isSubmitControl(t: NonNullable<ActionFacts['target']>): boolean {
  if (t.formAction === undefined) return false
  const tag = (t.tagName ?? '').toLowerCase()
  const type = (t.inputType ?? '').toLowerCase()
  if (tag === 'input') return type === 'submit' || type === 'image'
  if (tag === 'button') return type === 'submit' || type === ''
  return false
}

function isTyping(t: NonNullable<ActionFacts['target']>): boolean {
  const role = (t.role ?? '').toLowerCase()
  const tag = (t.tagName ?? '').toLowerCase()
  return role === 'textbox' || role === 'searchbox' || role === 'combobox' || tag === 'textarea' || (tag === 'input' && !NON_TEXT_INPUT_TYPES.includes((t.inputType ?? '').toLowerCase()))
}

function navigableHref(href: string | undefined): string | undefined {
  if (!href) return undefined
  const lower = href.trim().toLowerCase()
  if (lower.startsWith('javascript:') || lower === '#' || lower.startsWith('#')) return undefined
  try {
    const u = new URL(href)
    if (u.protocol !== 'http:' && u.protocol !== 'https:' && u.protocol !== 'mailto:') return undefined
    return u.href
  } catch {
    return undefined
  }
}

/**
 * SC-07: where a click or Enter goes, from the CDP target facts (never model text): a link's href, a submit control's form action
 * (the button's own formaction wins, A's target-facts already resolves it), or the form of a field Enter submits. Only fills in a
 * destination the tool did not set itself; returns the facts unchanged otherwise.
 */
export function withClickDestination(facts: ActionFacts): ActionFacts {
  if (facts.destinationUrl || !NAV_CLICK_KINDS.has(facts.kind) || !facts.target) return facts
  const t = facts.target
  let dest: string | undefined
  if (facts.kind === 'click') {
    if (isSubmitControl(t)) dest = t.formAction
    else if (!isTyping(t)) dest = navigableHref(t.href)
  } else if (facts.kind === 'press') {
    const enter = /(^|\+)enter$/i.test((facts.keys ?? '').trim())
    if (enter && t.formAction && isTyping(t)) dest = t.formAction
    else if (enter && !isTyping(t)) dest = navigableHref(t.href) ?? (isSubmitControl(t) ? t.formAction : undefined)
  }
  if (!dest) return facts
  try {
    const u = new URL(dest, facts.url)
    if (u.protocol !== 'http:' && u.protocol !== 'https:' && u.protocol !== 'mailto:') return facts
    return { ...facts, destinationUrl: u.href }
  } catch {
    return facts
  }
}

const TYPING_KINDS = new Set(['type', 'fill', 'select'])

/**
 * S3 (Q2 / INC-04): where the form around a field the agent TYPES into sends what it holds, when that is another site than the page's. A page can submit it
 * by itself (an oninput / timer script, an auto-submit on the last field): the agent never presses Submit, so the click destination (SC-07) never applies and
 * the card used to say nothing about where the text goes. From the CDP target facts only (the form's resolved action), never model text; undefined when the
 * action does not type, the form posts to the page's own origin, or there is no form. Same-site forms are the normal case and are not announced.
 */
export function typedFormDestination(facts: ActionFacts): string | undefined {
  if (facts.destinationUrl || !TYPING_KINDS.has(facts.kind)) return undefined
  const targets = [facts.target, ...(facts.fields?.map((f) => f.target) ?? [])]
  const page = facts.origin ?? originOf(facts.url)
  for (const t of targets) {
    if (!t?.formAction) continue
    try {
      const u = new URL(t.formAction, facts.url)
      if (u.protocol !== 'http:' && u.protocol !== 'https:') continue
      if (page && u.origin === page) continue
      return u.href
    } catch {
      /* not a usable form action */
    }
  }
  return undefined
}

export function typedShaOf(facts: ActionFacts): string | null {
  const typed = [facts.text, ...(facts.fields?.map((f) => f.text) ?? [])].filter((t): t is string => typeof t === 'string')
  return typed.length ? sha256Hex(JSON.stringify(typed)) : null
}

/** The part of the material facts that needs no page access. */
export function materialOf(facts: ActionFacts, actionClass: string, page: PageMaterial | undefined, amount: string | undefined, context: MaterialContext = {}): MaterialFacts {
  const frameUrl = facts.target?.frameUrl ?? facts.fields?.find((f) => f.target.frameUrl)?.target.frameUrl
  // R101 finishc (SB-1/SB-2): the digest covers ALL fields of the form and the FULL text (the card DISPLAYS a clipped copy below)
  const bodyParts = [context.body ?? null, ...(page?.form?.fields ?? []).map((f) => `${f.label}\u0000${f.value}`)].filter((x): x is string => typeof x === 'string' && x.length > 0)
  return {
    ...(bodyParts.length ? { bodySha: sha256Hex(JSON.stringify(bodyParts)) } : {}),
    actionClass,
    kind: facts.kind,
    topOrigin: facts.origin ?? originOf(facts.url) ?? null,
    frameOrigin: originOf(frameUrl) ?? null,
    destination: facts.destinationUrl ?? typedFormDestination(facts) ?? null,
    amount: amount ? amount.replace(/\s+/g, ' ').trim() : null,
    recipients: [...new Set((page?.recipients ?? []).map((r) => r.toLowerCase().trim()).filter(Boolean))].sort(),
    typedSha: typedShaOf(facts),
    files: facts.files ? [...facts.files].map((f) => f.split(/[\\/]/).pop() ?? f).sort() : [],
    form: page?.form?.fields?.length ? page.form.fields.slice(0, 20).map((f) => ({ label: f.label.slice(0, 60), value: f.value.slice(0, 120) })) : null,
    // R101 CARD12: where an object matters and none could be read, the material says so ("unreadable"): the card shows the plain sentence and the approval is bound to it
    object: needsObject(facts, actionClass) ? objectMaterial(page?.object ?? { state: 'unreadable', names: [], count: 0 }) : null,
    account: context.account ? context.account.replace(/\s+/g, ' ').trim().slice(0, 120) : null,
    card: context.card ? context.card.replace(/\s+/g, ' ').trim().slice(0, 60) : null,
  }
}

/** The approval digest: the action's identity plus everything material the card showed. */
export function approvalDigest(facts: ActionFacts, m: MaterialFacts): string {
  return sha256Hex(canonicalJson({ id: actionIdentity(facts), m }))
}

/**
 * SEC-REAL-1: the operation as the PERSON sees it on the card (what kind of action, where, the button's role and name, and every material
 * fact), without the volatile parts of the digest (snapshot refs, DOM node ids that change when a trial reloads the page). Used only to
 * count the person's refusals of the same operation in a run; never to grant anything.
 *
 * R101 CARD14: ONE "no" ends an operation (MAX_DENIALS_PER_OP = 1), so the key must hold EVERY material field: two operations that differ in any of them are never the same
 * operation (a no to one must not silence the other). Besides the card's facts (`m`: class, origin, frame, destination, total, recipients, typed text, files by name, form, object, the
 * account the page acts as) it holds: the tool and kind, the profile and tab, the control (role, name, address, form action, the row text) and each field's control, the key chord, the
 * FULL file paths, the recipients the layer read, the chosen payee, the vault item (id, revision, kind, part, shop and total), the saved document (name, format, folder, content), and a
 * connected app's server + tool + schema + arguments. Never the volatile parts (node ids, snapshot refs, document ids).
 */
export function operationKey(facts: ActionFacts, m: MaterialFacts): string {
  const control = (t: NonNullable<ActionFacts['target']>): Record<string, string> => ({ role: t.role ?? '', name: t.name ?? '', href: t.href ?? '', formAction: t.formAction ?? '', near: (t.nearbyText ?? '').replace(/\s+/g, ' ').trim().slice(0, 120) })
  const v = facts.vault
  const fw = facts.fileWrite
  return sha256Hex(
    canonicalJson({
      tool: facts.tool,
      kind: facts.kind,
      profile: facts.profileId ?? null,
      tab: facts.tabId ?? null,
      target: facts.target ? control(facts.target) : null,
      fields: facts.fields ? facts.fields.map((f) => control(f.target)) : null,
      keys: facts.keys ?? null,
      files: facts.files ? [...facts.files].sort() : null,
      recipients: facts.recipients ? [...new Set(facts.recipients.map((r) => r.toLowerCase().trim()))].sort() : null,
      payee: facts.selectedPayee ?? null,
      vault: v ? { itemId: v.itemId, revision: v.revision, kind: v.kind, part: v.part ?? null, frameOrigin: v.frameOrigin ?? null, order: v.order ? { merchant: v.order.merchant, totalMinor: v.order.totalMinor, currency: v.order.currency } : null } : null,
      fileWrite: fw ? { format: fw.format, fileName: fw.fileName, folder: fw.folder, textSha: sha256Hex(fw.text ?? '') } : null,
      m,
      ...(facts.connector ? { connector: { server: facts.connector.server, tool: facts.connector.tool, args: facts.connector.args ?? '', schemaHash: facts.connector.schemaHash ?? '' } } : {}),
    }),
  )
}

export interface MaterialChange {
  key: 'amount' | 'recipients' | 'destination' | 'form' | 'typed' | 'files' | 'frame' | 'page' | 'kind' | 'object' | 'account' | 'card'
  before: string
  after: string
}

const show = (v: string | null | undefined, empty = 'none'): string => (v && v.length ? v : empty)

function formText(f: FormFieldView[] | null): string {
  return f ? f.map((x) => `${x.label}: ${x.value}`).join(', ') : ''
}

/**
 * What changed between the facts the person approved and the facts right before the action. A value that could be read when the
 * card was shown and can no longer be read IS a change (the page cannot hide its total to slip past this check); a value that was
 * never readable stays unknown on both sides.
 */
export function diffMaterial(a: MaterialFacts, b: MaterialFacts): MaterialChange[] {
  const out: MaterialChange[] = []
  if (a.kind !== b.kind || a.actionClass !== b.actionClass) out.push({ key: 'kind', before: a.actionClass, after: b.actionClass })
  if (a.topOrigin !== b.topOrigin) out.push({ key: 'page', before: show(a.topOrigin), after: show(b.topOrigin) })
  if (a.frameOrigin !== b.frameOrigin) out.push({ key: 'frame', before: show(a.frameOrigin), after: show(b.frameOrigin) })
  if (a.destination !== b.destination) out.push({ key: 'destination', before: show(a.destination), after: show(b.destination) })
  if (a.amount !== b.amount && a.amount !== null) out.push({ key: 'amount', before: show(a.amount), after: show(b.amount, 'not shown') })
  if (a.recipients.join(',') !== b.recipients.join(',')) out.push({ key: 'recipients', before: show(a.recipients.join(', ')), after: show(b.recipients.join(', ')) })
  // R101 CARD14: the page was signed in as one account when the card was shown and as another one now: the person approved the first (a value never read, or no longer read, is not a switch)
  if (a.account && b.account && a.account !== b.account) out.push({ key: 'account', before: a.account, after: b.account })
  // R101 CARD14: the saved card an order would be paid with: another card (or none where one was filled) is not what the person approved
  if (a.card && a.card !== b.card) out.push({ key: 'card', before: a.card, after: b.card ?? 'none' })
  if (a.typedSha !== b.typedSha || (a.bodySha ?? null) !== (b.bodySha ?? null)) out.push({ key: 'typed', before: 'the text you saw', after: 'different text' })
  if (a.files.join('|') !== b.files.join('|')) out.push({ key: 'files', before: show(a.files.join(', ')), after: show(b.files.join(', ')) })
  // R101 CARD12: the item(s) the click applies to: any difference (another file, another count, one that could not be read before and can now, or the reverse) is a different approval
  const ao = a.object ?? null
  const bo = b.object ?? null
  if (ao !== null && (bo === null || ao.state !== bo.state || ao.count !== bo.count || ao.sha !== bo.sha)) out.push({ key: 'object', before: objectText(ao), after: bo ? objectText(bo) : 'not shown' })
  if (a.form !== null && formText(a.form) !== formText(b.form)) out.push({ key: 'form', before: clip(formText(a.form)), after: clip(formText(b.form)) || 'no form' })
  return out
}

/** "“a.pdf”" / "3 items: “a.pdf”, “b.pdf”, “c.pdf”" / "not readable" (page text, quoted). */
export function objectText(o: ObjectMaterial): string {
  if (o.state !== 'read') return 'not readable'
  const list = o.items.map((i) => `“${i}”`).join(', ')
  return o.count > 1 ? `${o.count} items: ${list}${o.count > o.items.length ? ', …' : ''}` : list
}

const LABEL: Record<MaterialChange['key'], string> = {
  card: 'Card',
  account: 'Account',
  object: 'Item',
  amount: 'Total',
  recipients: 'Recipients',
  destination: 'Goes to',
  form: 'Form',
  typed: 'Text',
  files: 'Files',
  frame: 'Frame',
  page: 'Page',
  kind: 'Action',
}

function clip(s: string, n = 120): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s
}

/** "Total: $12.99 -> $19.99; Recipients: a@x.com -> b@y.com" (values are page-derived; the panel shows them escaped). */
export function describeChanges(changes: MaterialChange[]): string {
  return clip(changes.map((c) => `${LABEL[c.key]}: ${c.before} -> ${c.after}`).join('; '), 400)
}

/** The whole-form summary for the card ("name: Ana, email: a@x.com, quantity: 2"). */
export function formSummary(m: MaterialFacts): string | undefined {
  return m.form ? clip(formText(m.form), 400) : undefined
}
