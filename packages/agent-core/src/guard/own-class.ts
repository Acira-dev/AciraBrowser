// SPDX-License-Identifier: AGPL-3.0-only
// GUARD SRV4 (R6-07): the class the DEVICE itself is certain of for a step, read only from the device's own reading (the structural facts and the tag bag its matcher produced:
// policy/tags/step-tags.ts, the shared control reading policy/control-reading.ts, the names of the device's own lists as guard/person-floor-signs.ts reads them), never from an answer.
// The device's floors, the run's per-class limits and the journal's class exclusion take the STRICTER of this class and the server's class (the existing tier order `TIER_OF`); the
// server's class keeps feeding everything that is not a floor (wording, the decision itself, the rest of the routing).
//
// A CLAIM says: "for this reading the step reader's rules give exactly `use`" (an exact claim: `accept` is `use` alone) or "a floor" (`accept` is every floor class). A claim is COVERED
// when the server's classification (its main class or one of its `alsoClasses`) is in `accept` or is of a stricter tier than `use`. A covered claim changes nothing: an honest server's
// class is always covered (test/guard/srv4-own-class.test.ts runs this against the full rules on the whole equality corpus). An uncovered claim means the server named a class the device
// is certain is not the step's: the device uses its own class for its floors, limits and journal, and the server's classification stays beside it (`alsoClasses`).
//
// Kinds covered: the typed value into a credential / payment field (and a payment select), a character pressed into such a field, a connector write by the tool's own annotation, the
// address class of a link, a click on a file chooser, and the strong name classes (and the assent, bulk and consequential / commitment ids) of a button or a submit. Everything else
// stays server-chosen (the residual list is in .scratch/builders/GUARD/SRV4.md): the device cannot be certain of it without the rules that left the device.

import type { ActionClass } from '../contracts'
import { FLOOR_CLASSES } from '../policy/floor-classes'
import { TIER_OF, type Classification } from '../policy/tags/rules-types'
import { classOfId, type TagName } from '../policy/tags/tag-ids'
import type { BagTags, EntryTags, StructuralFacts, TagBag, TargetStruct, TargetTags } from '../policy/tags/types'
import { inputTypeOf, roleOf, setControlOf, tagOf } from '../policy/control-reading'
import { NAME_SIGNS, PASSIVE_ROLES, both, has, isTextControl, nameUndoes, submitsForm, typingTarget } from './person-floor-signs'

export type OwnVia = 'typed' | 'select_payment' | 'press_typed' | 'connector' | 'link' | 'file_input' | 'strong' | 'assent' | 'bulk' | 'id' | 'choice'
export interface OwnClaim { use: ActionClass; accept: ReadonlySet<ActionClass>; via: OwnVia }

// RULED 13 Dec 2026 (the team, LEFT1 item 3): a subscribe step with a money signal is the purchase kind (same tier), so the device's exact subscribe claim is also covered by purchase (stricter, never weaker)
const exact = (use: ActionClass, via: OwnVia): OwnClaim => ({ use, accept: new Set(use === 'subscribe' ? [use, 'purchase' as ActionClass] : [use]), via })
const floor = (use: ActionClass, via: OwnVia): OwnClaim => ({ use, accept: FLOOR_CLASSES, via })
const humanCheck = (b: BagTags | undefined): boolean => !!b && b.n > 0 && has(b, 'humanCheck')

/** a box or a choice that is a subscription (the device's own list or a subscription word next to a saving word, in a name of a sensible length) */
const subscriptionChoice = (na: BagTags | undefined): boolean => !!na && na.n > 0 && na.n <= 14 && (has(na, 'subChoicePhrases') || both(na, 'set.subscribeWord', 'set.savingWord'))

interface Ent { s: TargetStruct; g: TargetTags | undefined; e: EntryTags | undefined }
const activates = (t: TargetStruct): boolean => !isTextControl(t) && setControlOf(t) === undefined

/** the typed-value floors of text entries: what the field or the value says by itself */
function typedFloor(ents: readonly Ent[], out: OwnClaim[], via: OwnVia): void {
  if (ents.some((x) => x.s.isCredentialField || x.s.isOtpField)) return void out.push(floor('credential_entry', via))
  if (ents.some((x) => x.s.isPaymentField)) return void out.push(floor('payment_entry', via))
  const secret = ents.reduce((a, x) => a || (x.e?.secret ?? 0), 0)
  if (secret === 1) out.push(floor('payment_entry', via))
  else if (secret === 2) out.push(floor('credential_entry', via))
}

// ARIA roles, sorted (public vocabulary)
const REAL_ROLES = new Set(['button', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'switch', 'tab'])
const UNNAMED_ROLES = new Set(['', 'button', 'generic', 'img', 'link', 'menuitem', 'none'])
/** which of the device's name lists is read first when several hit in one name (lower first) */
const NAME_RANK: Readonly<Record<string, number>> = { transfer: 1, purchase: 2, delete: 3, account_change: 4, oauth_consent: 5, subscribe: 6, send_message: 7, post_public: 8 }
/** the classes of a name list that win against an assent id (the others lose to it) */
const STRONGER = new Set<ActionClass>(['account_change', 'delete', 'oauth_consent', 'purchase', 'transfer'])

/** the first class whose name list hits in the control's name, with the lengths the device reads them at; `invalid` = a hit that does not count (the next list is NOT read then) */
function nameClass(N: BagTags, real: boolean): { cls?: ActionClass; invalid?: true } {
  if (N.n === 0) return {}
  const valid = new Set<ActionClass>()
  for (const [t, , phrase] of NAME_SIGNS as ReadonlyArray<readonly [TagName, unknown, TagName | undefined]>) {
    if (!(has(N, t) || (t === 'account_change.strong' && both(N, 'acVerbs', 'acObjects')))) continue
    if (!nameUndoes(N, t, phrase)) valid.add(t.split('.')[0] as ActionClass)
  }
  const cls = [...valid].sort((a, b) => (NAME_RANK[a] ?? 99) - (NAME_RANK[b] ?? 99))[0]
  if (!cls) return {}
  if ((cls === 'subscribe' && N.n > (real ? 12 : 4)) || (cls === 'account_change' && !real && N.n > 8)) return { invalid: true }
  return { cls }
}

/** a purchase that the page's checkout step may turn into an ordinary click (the device's own reading of "a step toward paying") is not claimed */
function stepDemotable(s: TargetStruct, g: TargetTags): boolean {
  if (!s.pageShape) return false
  const na = g.na
  if (na.n === 0 || na.n > 8 || na.nd === 0) return false
  const label = (na.nd <= 3 && has(na, 'flag.allGenericStep')) || (has(na, 'stepAnchors') && has(na, 'flag.allStepTok'))
  if (!label) return false
  const p = s.pageShape
  if (p.card || p.formCard || (p.saved && p.total && !p.more)) return false
  return !(g.form.n > 0 && !has(g.form, 'flag.allStepPath'))
}

/** a click on a control: a link is the class of its address; a button or a submit is what its name's list, its assent / bulk ids and its consequential ids say */
function controlClaims(s: TargetStruct, g: TargetTags | undefined, out: OwnClaim[]): void {
  if (!s.resolved || !g) return
  if (inputTypeOf(s) === 'file') return void out.push(exact('file_upload', 'file_input'))
  if (humanCheck(g.na)) return
  const submit = submitsForm(s)
  if (s.navigableHref && !submit && !typingTarget(s) && tagOf(s) !== 'button') {
    const l = s.link
    if (!l || l.state !== 'ok') return
    const c = (l.needSide ? classOfId(g.linkSide) : undefined) ?? l.pre?.actionClass
    if (c) out.push(TIER_OF[c] === 4 ? floor(c, 'link') : exact(c, 'link'))
    return
  }
  if (!submit && PASSIVE_ROLES.has(roleOf(s))) return void (subscriptionChoice(g.na) && out.push(exact('subscribe', 'choice')))
  if (submit && humanCheck(g.name)) return
  if (!submit && g.name.n === 0 && UNNAMED_ROLES.has(roleOf(s))) return
  const real = submit || tagOf(s) === 'button' || tagOf(s) === 'input' || REAL_ROLES.has(roleOf(s))
  const name = nameClass(g.name, real)
  if (name.invalid) return
  const aid = submit ? g.assentSubmit : g.assentButton
  let cls: ActionClass | undefined
  let via: OwnVia = 'strong'
  if (name.cls && STRONGER.has(name.cls)) cls = name.cls
  else if (aid) { cls = 'legal_assent'; via = 'assent' }
  else if (g.bulk) { cls = 'delete'; via = 'bulk' }
  else if (name.cls) {
    cls = name.cls === 'send_message' && classOfId(g.commitment) === 'transfer' ? 'transfer' : name.cls
  } else {
    cls = classOfId(g.consequential) ?? classOfId(g.commitment)
    via = 'id'
  }
  if (!cls || TIER_OF[cls] < 3) return
  if (cls === 'purchase' && stepDemotable(s, g)) return
  out.push(exact(cls, via))
}

/** The claims of the device's own reading of one step (see the header). */
export function ownClaims(s: StructuralFacts, g: TagBag): OwnClaim[] {
  const out: OwnClaim[] = []
  if (s.connectorMode) {
    const c = s.connector
    if (c && !c.argShape && !g.connectorSecret && c.readOnlyHint !== true) out.push(exact('connector_write', 'connector'))
    return out
  }
  if (s.dialog !== 'none' || s.readKind) return out
  const ents: Ent[] = s.fields?.length
    ? s.fields.map((x, i) => ({ s: x.target, g: g.fields[i]?.target, e: g.fields[i]?.entry }))
    : s.target ? [{ s: s.target, g: g.target, e: g.entry }] : []
  switch (s.kind) {
    case 'type':
    case 'fill':
      typedFloor(ents.filter((x) => isTextControl(x.s)), out, 'typed')
      for (const x of ents) if (activates(x.s)) controlClaims(x.s, x.g, out)
      break
    case 'select':
      for (const x of ents) {
        if (activates(x.s)) controlClaims(x.s, x.g, out)
        else if (x.s.resolved && x.s.isPaymentField) out.push(floor('payment_entry', 'select_payment'))
      }
      break
    case 'check':
    case 'uncheck':
      for (const x of ents) {
        if (activates(x.s)) controlClaims(x.s, x.g, out)
        else if (s.kind === 'check' && x.s.resolved && subscriptionChoice(x.g?.na)) out.push(exact('subscribe', 'choice'))
      }
      break
    case 'click':
      for (const x of ents) controlClaims(x.s, x.g, out)
      break
    case 'press': {
      const t = s.target
      if (!t || !t.resolved) break
      const parts = (s.keys ?? '').split('+').map((p) => p.trim().toLowerCase()).filter(Boolean)
      if (parts.length !== 1) break
      const key = parts[0] as string
      if ((key === 'backspace' || key === 'delete' || key === 'del' || key.length === 1) && (t.isTextEntry === true || typingTarget(t))) typedFloor([{ s: t, g: g.target, e: g.press?.key }], out, 'press_typed')
      break
    }
    default:
      break
  }
  return out
}

/**
 * True when the classes of the server's answer (`classes[0]` is its main class, the rest its batch classes) cover the claim: the main class is of a stricter tier, or it is of the claim's
 * tier and the claim's class (or one the claim accepts) is the main class or a batch class. The main class is the one the verdict reports, so a batch class never covers a weaker main class.
 */
export const covers = (claim: OwnClaim, classes: readonly ActionClass[]): boolean => {
  const main = classes[0]
  if (main === undefined) return false
  return TIER_OF[main] > TIER_OF[claim.use] || (TIER_OF[main] === TIER_OF[claim.use] && classes.some((c) => claim.accept.has(c)))
}
const classesOf = (c: Classification): ActionClass[] => [c.actionClass, ...(c.flags.alsoClasses ?? []).map((a) => a.actionClass)]

/**
 * The classification the device's floors, limits and journal read: the server's own when it covers every claim of the device's reading (the same object, nothing changes); else the
 * device's class of the strictest claim it does not cover as the main class, the device's other open claims and the server's classes that still cover a claim of the reading as batch
 * classes. A server class that covers no claim is dropped: the device is certain it is not the step's class, and a batch class it named must not become the one the verdict reports.
 */
export function strictenClass(cls: Classification, claims: readonly OwnClaim[]): Classification {
  const have = classesOf(cls)
  const open = claims.filter((c) => !covers(c, have))
  if (open.length === 0) return cls
  const first = open.reduce((a, b) => (TIER_OF[b.use] > TIER_OF[a.use] ? b : a))
  const mine = (c: OwnClaim): Classification => ({ actionClass: c.use, tier: TIER_OF[c.use], why: 'strict', flags: {} })
  const { alsoClasses: more, ...flags } = cls.flags
  const theirs = [{ ...cls, flags }, ...(more ?? [])].filter((e) => claims.some((c) => covers(c, [e.actionClass])))
  const also = [...theirs]
  for (const c of open) if (c !== first && c.use !== first.use && !also.some((e) => e.actionClass === c.use)) also.push(mine(c))
  return { ...mine(first), flags: { alsoClasses: also } }
}
