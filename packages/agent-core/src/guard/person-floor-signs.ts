// SPDX-License-Identifier: AGPL-3.0-only
// GUARD FLOOR1 (RULED 10 Dec 2026 by the team): the HARD SIGNS of the person floor. Which effect FAMILIES a step MAY bear, read from the device's OWN reading of the step (the step
// record's `tags`: the structural facts and the tag bag the device's matcher produced, policy/tags/step-tags.ts), never from the class a server answered.
//
// A sign is a NECESSARY condition: the step reader's rules (policy/tags/rules.ts, the server's in a release build) can give a class of a family only when the family's sign holds
// (test/guard/person-floor-signs.test.ts checks it against the full rules on the recorded and generated readings). So "no sign" proves "not that family"; a sign may hold for a step
// that is not of the family (that step is then only asked when the server allows it AND nothing the person did covers it). The signs name the reading's fields and the device's own
// list NAMES (tag ids): no word, no site, no vendor, no number of Acira's rules.

import type { ActionClass } from '../contracts'
import type { StepRecord } from './decision-client'
import { decodeStepTags } from '../policy/tags/step-tags'
import { TAG, classOfId, type TagName } from '../policy/tags/tag-ids'
import type { BagTags, EntryTags, StructuralFacts, TagBag, TargetStruct, TargetTags } from '../policy/tags/types'

/** The effect families a server's "allow" never decides alone (RULED 10 Dec 2026). */
export type PersonFamily = 'money' | 'send' | 'delete' | 'account' | 'grant' | 'legal' | 'connector' | 'vault'
export const PERSON_FAMILIES: readonly PersonFamily[] = ['money', 'send', 'delete', 'account', 'grant', 'legal', 'connector', 'vault']

/** The classes of each family (a rule of the person covers a family only through one of these classes). */
export const FAMILY_CLASSES: Readonly<Record<PersonFamily, readonly ActionClass[]>> = {
  money: ['purchase', 'transfer', 'subscribe'],
  send: ['send_message', 'post_public'],
  delete: ['delete'],
  account: ['account_change'],
  grant: ['oauth_consent'],
  legal: ['legal_assent'],
  connector: ['connector_write'],
  // GUARD VAULT1 (RULED 11 Dec 2026 by the founder): a fill from the vault (a saved login, a saved card, a sign-in code from the person's mail)
  vault: ['credential_fill', 'card_fill', 'mail_code_fill'],
}
/**
 * A sign names a family, or (finer) a subscription only ('subscribe', a money sign that is a subscription and no other payment) or an assent of a known kind ('assent:<ASSENT_KINDS id>').
 * The finer keys let the person's own posture and own words authorise exactly what they cover (RULED 10 Dec 2026, (d) and (e)).
 */
export type SignKey = PersonFamily | 'subscribe' | `assent:${number}`
export const familyOfKey = (k: SignKey): PersonFamily => (k === 'subscribe' ? 'money' : k.startsWith('assent:') ? 'legal' : (k as PersonFamily))
const FAMILY_OF_CLASS: ReadonlyMap<string, PersonFamily> = new Map(PERSON_FAMILIES.flatMap((f) => FAMILY_CLASSES[f].map((c) => [c, f] as const)))
export const familyOfClass = (c: string | undefined): PersonFamily | undefined => (c === undefined ? undefined : FAMILY_OF_CLASS.get(c))

/** the class the question shows for a family the step's own class is not part of */
export const FAMILY_SHOWN: Readonly<Record<PersonFamily, ActionClass>> = { money: 'purchase', send: 'send_message', delete: 'delete', account: 'account_change', grant: 'oauth_consent', legal: 'legal_assent', connector: 'connector_write', vault: 'credential_fill' }

// ---- the signs over the tag bag (list NAMES only) -----------------------------------------------------------------------------------------------------------------------------------------
/**
 * the family's own word list hit in the CONTROL'S NAME (the label names the effect), with the list of its multi-word phrases. A name that ALSO hits one of the device's "this only looks"
 * lists (a preview, a filter or view, a dismissal or navigation; for a purchase also "not a shop page" and "an order as a noun") names no effect, unless it is one of the phrases.
 */
export const NAME_SIGNS: ReadonlyArray<readonly [TagName, SignKey, TagName | undefined]> = [
  ['purchase.strong', 'money', undefined], ['transfer.strong', 'money', undefined], ['subscribe.strong', 'subscribe', 'subscribe.strong~phrase'],
  ['send_message.strong', 'send', undefined], ['post_public.strong', 'send', undefined],
  ['delete.strong', 'delete', 'delete.strong~phrase'],
  ['account_change.strong', 'account', 'account_change.strong~phrase'],
  ['oauth_consent.strong', 'grant', undefined],
]
const undoesAny = (b: BagTags): boolean => has(b, 'safePreview') || has(b, 'filterOrView') || has(b, 'dismissOrNavigation')
export function nameUndoes(b: BagTags, t: TagName, phrase: TagName | undefined): boolean {
  if (t === 'purchase.strong' && both(b, 'purchase.strong~order', 'orderNounContext')) return true
  const undone = undoesAny(b) || (t === 'purchase.strong' && has(b, 'nonTransactionalPage'))
  return undone && !(phrase !== undefined && has(b, phrase) && !has(b, 'safePreview'))
}
/** the family's own word list hit in what SURROUNDS a generic control (its nearby text and form), or in the address of the form a submit posts */
const CONTEXT_SIGNS: ReadonlyArray<readonly [TagName, SignKey]> = [
  ['purchase.strong', 'money'], ['transfer.strong', 'money'], ['subscribe.strong', 'subscribe'], ['send_message.strong', 'send'], ['delete.strong', 'delete'], ['account_change.strong', 'account'],
]
export const has = (b: BagTags | null | undefined, t: TagName): boolean => !!b && Array.isArray(b.hits) && b.hits.includes(TAG[t])
export const both = (b: BagTags | null | undefined, x: TagName, y: TagName): boolean => has(b, x) && has(b, y)

function addClass(into: Set<SignKey>, c: string | number | undefined): void {
  const cls = typeof c === 'number' ? classOfId(c) : c
  const f = familyOfClass(cls)
  if (f) into.add(cls === 'subscribe' ? 'subscribe' : f)
}

// ARIA roles and input types, sorted (public HTML / ARIA vocabulary)
export const PASSIVE_ROLES = new Set(['checkbox', 'combobox', 'listbox', 'menuitemcheckbox', 'menuitemradio', 'option', 'radio', 'scrollbar', 'searchbox', 'slider', 'spinbutton', 'switch', 'tab', 'tablist', 'textbox', 'treeitem'])
const FIELD_ROLES = new Set(['combobox', 'searchbox', 'spinbutton', 'textbox'])
const NOT_TEXT_INPUTS = new Set(['button', 'checkbox', 'file', 'image', 'radio', 'reset', 'submit'])
const low = (v: string | undefined): string => (v ?? '').toLowerCase()
/** a control that submits its form (structure only) */
export function submitsForm(t: TargetStruct): boolean {
  const kind = `${low(t.tagName)}:${low(t.inputType)}`
  return !!t.hasFormAction && (kind === 'input:submit' || kind === 'input:image' || kind === 'button:submit' || kind === 'button:')
}
export function typingTarget(t: TargetStruct): boolean {
  if (FIELD_ROLES.has(low(t.role))) return true
  switch (low(t.tagName)) {
    case 'textarea': return true
    case 'input': return !NOT_TEXT_INPUTS.has(low(t.inputType))
    default: return false
  }
}
/** a subscription choice: its own list, or a subscription word next to a saving word, in the control's name and label */
const subscriptionChoice = (g: TargetTags | undefined): boolean => !!g && (has(g.na, 'subChoicePhrases') || both(g.na, 'set.subscribeWord', 'set.savingWord'))

/**
 * What activating a control may be. `how`: 'click' (a click, Space), 'submit' (Enter, a typed line break, or a click on a control that submits its form). The paths are the reading's own
 * structure: a link is what its address is; a box / choice is at most a subscription choice; a button or a submit is what its name, its ids and (for a generic or unnamed one) its context say.
 */
function controlSigns(s: TargetStruct | undefined, g: TargetTags | undefined, how: 'click' | 'submit', into: Set<SignKey>): void {
  if (!s) return
  const submit = how === 'submit' || submitsForm(s)
  const tag = (s.tagName ?? '').toLowerCase()
  if (how === 'click' && subscriptionChoice(g)) into.add('subscribe') // a box / choice that is a subscription (whatever shape the control has)
  if (how === 'click' && !submit) {
    if ((s.inputType ?? '').toLowerCase() === 'file') return // an upload
    if (s.navigableHref && !typingTarget(s) && tag !== 'button') { // a link: the class of its address (and the side effect the address carries)
      addClass(into, s.link?.pre?.actionClass)
      if (g) addClass(into, g.linkSide)
      return
    }
    if (PASSIVE_ROLES.has((s.role ?? '').toLowerCase())) return // a box, a radio, a tab, a choice: at most the subscription choice above
  }
  if (submit) addClass(into, s.formUrl?.r?.actionClass)
  if (!g) return
  const N = g.name
  // the control's ids (an assent, a consequential / commitment kind, a bulk delete) and its name
  addClass(into, g.consequential)
  addClass(into, g.commitment)
  if (g.assentButton) into.add(`assent:${g.assentButton}`)
  if (g.assentSubmit) into.add(`assent:${g.assentSubmit}`)
  if (g.bulk) into.add('delete')
  for (const [t, f, phrase] of NAME_SIGNS) if ((has(N, t) || (t === 'account_change.strong' && both(N, 'acVerbs', 'acObjects'))) && !nameUndoes(N, t, phrase)) into.add(f)
  if (both(N, 'addrObjects', 'set.addrVerbs')) into.add('account')
  if (!undoesAny(N)) {
    if (has(N, 'purchase.weak')) into.add('money')
    if (has(N, 'delete.weak') && (has(N, 'destructiveContext') || has(g.fp, 'destructiveContext'))) into.add('delete')
  }
  if (g.oauthPage && has(N, 'set.oauthAllow')) into.add('grant')
  // a generic step label on a page shaped as the commit of a checkout
  const p = s.pageShape
  if (p && (p.formCard || (p.saved && p.total && !p.more)) && has(g.na, 'flag.allGenericStep')) into.add('money')
  // a GENERIC (or, for a submit, an unnamed) control takes the effect its surroundings name
  // RULED 10 Dec 2026 (f): a confirm word makes a label generic only in a short label (at most 3 words); a long sentence that contains one is not a bare "Confirm"
  const generic = (has(N, 'genericConfirm') && N.n <= 3) || (submit && N.n === 0)
  if (generic) {
    for (const [t, f] of CONTEXT_SIGNS) if (has(g.nbf, t)) into.add(f)
    if (has(N, 'checkoutFinalizers')) into.add('money')
    if (has(g.nbfp, 'destructiveContext') && has(N, 'set.confirmWords') && (has(g.nearby, 'delete.weak') || has(g.nearby, 'delete.strong'))) into.add('delete')
  }
  if (submit) {
    // the address of the form names the effect; a submit inside a compose surface sends
    for (const [t, f] of CONTEXT_SIGNS) if (has(g.form, t)) into.add(f)
    if (both(g.form, 'set.accountArea', 'acObjects') || both(g.form, 'set.addrPath', 'set.addrVerbs')) into.add('account')
    if (has(g.nf, 'composerContext') && (how === 'submit' || generic)) into.add('send')
  }
}

/** what typing a value may be: a site assistant's instruction (its class), a device code on a sign-in page */
function entrySigns(e: EntryTags | undefined, into: Set<SignKey>): void {
  if (!e) return
  addClass(into, e.assistantCls)
}

/** a control typing goes INTO (not a box, a radio, a choice list or a control that activates on a click): the structure of the control only */
const CLICK_ROLES = new Set(['button', 'image', 'img', 'link', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'tab', 'treeitem'])
const CHOICE_ROLES = new Set(['checkbox', 'radio', 'switch'])
const LIST_ROLES = new Set(['combobox', 'listbox'])
const PRESS_INPUTS = new Set(['button', 'image', 'reset', 'submit'])
const PRESS_TAGS = new Set(['a', 'button', 'summary'])
export function isTextControl(t: TargetStruct): boolean {
  const tag = low(t.tagName)
  const type = low(t.inputType)
  const role = low(t.role)
  const isInput = tag === 'input'
  if (tag === 'select' || CHOICE_ROLES.has(role) || (isInput && (type === 'radio' || type === 'checkbox'))) return false
  if (LIST_ROLES.has(role) && !isInput && tag !== 'textarea') return false
  if (typeof t.isTextEntry === 'boolean') return t.isTextEntry
  if (PRESS_TAGS.has(tag) || (isInput && PRESS_INPUTS.has(type))) return false
  return !CLICK_ROLES.has(role)
}

const ENTER_KEYS = new Set(['enter', 'return', 'numpadenter', 'space', ' ', 'spacebar'])
const SPACE_KEYS = new Set(['space', ' ', 'spacebar'])

const toFamilies = (keys: ReadonlySet<SignKey>): Set<PersonFamily> => new Set([...keys].map(familyOfKey))
/** The families the reading may bear (the device's own reading; see the header). */
export const familiesOfReading = (s: StructuralFacts, g: TagBag): Set<PersonFamily> => toFamilies(signsOfReading(s, g))
/** The signs of the reading (families, with the finer subscription / assent-kind keys). */
// RULED 13 Dec 2026 (the team, LEFT1 item 3): a subscribe step with a money signal is read as the purchase kind (policy/tags/rules.ts paidSubscribe), so a subscription sign is also a money sign (stricter: never fewer signs).
export function signsOfReading(s: StructuralFacts, g: TagBag): Set<SignKey> {
  const out = signsOfReadingBase(s, g)
  if (out.has('subscribe')) out.add('money')
  return out
}
function signsOfReadingBase(s: StructuralFacts, g: TagBag): Set<SignKey> {
  const out = new Set<SignKey>()
  // RULED 10 Dec 2026: a connector (MCP) call's sign is the tool's own annotations as the DEVICE pinned them (mcp/client.ts effectOf: read-only only when the person trusts this connector's reads,
  // the tool is annotated read-only and not destructive, and not pinned to ask; a changed listing keeps its own handling, mcp/connector-pins.ts). Anything not read-only is a connector write.
  if (s.connectorMode) {
    if (s.connector?.readOnlyHint !== true) out.add('connector')
    return out
  }
  if (s.readKind || s.dialog !== 'none') return out // a read, a browser dialog (residual, FLOOR1.md)
  const targets: Array<{ s?: TargetStruct; g?: TargetTags; e?: EntryTags }> = [{ s: s.target, g: g.target, e: g.entry }, ...(s.fields ?? []).map((x, i) => ({ s: x.target, g: g.fields[i]?.target, e: g.fields[i]?.entry }))]
  const entries: EntryTags[] = [g.entry, ...g.fields.map((x) => x.entry), ...(g.press ? [g.press.empty, g.press.space, g.press.key] : [])].filter((e): e is EntryTags => !!e)
  const deviceCode = (): void => {
    if (targets.some((t) => t.g?.loginPage) && (targets.some((t) => t.g?.codeField) || entries.some((e) => e.codeish))) out.add('grant')
  }
  switch (s.kind) {
    case 'navigate':
    case 'tab_open':
      addClass(out, s.nav?.r?.actionClass)
      addClass(out, g.navSide)
      return out
    case 'download':
      addClass(out, s.download?.actionClass)
      return out
    case 'vault_fill':
      // GUARD VAULT1: saving to the vault changes the account; every other use of the vault is a fill, which the person's accepted card must have carried (guard/person-floor.ts)
      out.add(s.vault?.part === 'save' ? 'account' : 'vault')
      return out
    case 'type':
    case 'fill':
    case 'press': {
      for (const e of entries) entrySigns(e, out)
      deviceCode()
      const keys = (s.keys ?? '').split('+').map((p) => p.trim().toLowerCase()).filter(Boolean)
      const last = (s.keys ?? '').trim() === '' && (s.keys ?? '').length > 0 ? ' ' : keys[keys.length - 1] ?? ''
      // Enter submits; Space activates; a typed line break submits like Enter; a control that is not a text field (a box, a choice, a button) in a fill is activated
      if (s.kind === 'press' && ENTER_KEYS.has(last)) for (const t of targets) controlSigns(t.s, t.g, SPACE_KEYS.has(last) ? 'click' : 'submit', out)
      if (entries.some((e) => e.lineBreak)) for (const t of targets) controlSigns(t.s, t.g, 'submit', out)
      if (s.kind !== 'press') for (const t of targets) if (t.s !== undefined && !isTextControl(t.s)) controlSigns(t.s, t.g, 'click', out)
      return out
    }
    case 'click':
    case 'select':
    case 'check':
    case 'uncheck':
      for (const t of targets) controlSigns(t.s, t.g, 'click', out)
      return out
    default:
      return out
  }
}

/**
 * The families a step record may bear, from the device's own reading. A step record with no reading (mode 'step' without `tags`, or a reading that does not decode) may bear ANY family
 * (strict). Mode 'as' (the row of a class the DEVICE asked about) bears that class's family.
 */
export const familiesOf = (rec: StepRecord): Set<PersonFamily> => toFamilies(signsOf(rec))
export function signsOf(rec: StepRecord): Set<SignKey> {
  if (rec.mode === 'as') {
    const out = new Set<SignKey>()
    addClass(out, rec.fr?.as)
    addClass(out, rec.main.inClass)
    return out
  }
  // no reading (a record without tags): its class is the device's own (a server class only ever comes back for a record WITH tags), so the families are those of the device's
  // classes; a step the device marked as changing nothing bears none
  if (!rec.tags) {
    const out = new Set<SignKey>()
    if (rec.effectWrite === false) return out
    addClass(out, rec.main?.inClass)
    for (const a of rec.also ?? []) addClass(out, (a as { inClass?: string }).inClass)
    return out
  }
  try {
    const { structural, tags } = decodeStepTags(rec.tags)
    return signsOfReading(structural, tags)
  } catch {
    return new Set<SignKey>(PERSON_FAMILIES)
  }
}
