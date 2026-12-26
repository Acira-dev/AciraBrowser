// SPDX-License-Identifier: AGPL-3.0-only
// GUARD U11 (option (a)): the SERVER puts the step record together from the class it computes (tags/step-class.ts `serverClassificationOf`) and the device's class-free facts
// (tags/step-facts.ts `StepFacts`): the same record the device's own collector (policy/eval-collect.ts `evalRecordOf`, engine-core.ts `stepCollect`) makes for that class
// (test/policy/u11-record-equality.test.ts). This is where the class meets the facts: which class reads which comparison, which address a class goes to, how a taint raises a step,
// how the person's words clear an assent. Decision side (scripts/guard-cut.mjs DECIDE_SOURCES): it does not ship on a cut device.

import type { ActionClass } from '../../contracts'
import type { EvalRecord, OneRecord, StepRecord, StepRule } from '../../guard/decision-client'
import { ACTION_CLASSES } from '../../guard/vocab'
import { downloadTypeUnknownAtClick, NAV_LIKE, OUT_OF_SCOPE_ASKS } from '../eval-collect'
import { grantOpFor } from '../grant-ops'
import { p2CardFacts } from '../p2'
import { SEQ_STEPS } from '../../runtime/sequence-steps'
import { refIndex, strRef, WORD_REF_RE } from './cls-wire'
import { TIER_OF, type Classification } from './rules-types'
import { ASSENT_KINDS, OPTIN_KINDS } from './tag-ids'
import { EFFECT_CLASS_LIST, GRANT_OPS, GRANT_REASONS, RB, type StepFacts } from './step-facts'
import { actionAlso, keepWatched } from '../action-also' // GUARD RULES3
import { decodeStepTags } from './step-tags' // GUARD RULES1

/** policy/engine-core.ts TAINT_UPGRADEABLE (the same list: a test compares them) */
export const TAINT_UPGRADEABLE_U11: ReadonlySet<string> = new Set(['input_text', 'select', 'click', 'navigate', 'nav_new_origin', 'tab_open', 'unknown', 'read', 'connector_read', 'connector_write'])

const has = (list: readonly number[] | undefined, at: number | undefined): boolean => at !== undefined && at >= 0 && (list ?? []).includes(at)
const mk = (actionClass: ActionClass, why: string, flags: Classification['flags']): Classification => ({ actionClass, tier: TIER_OF[actionClass], why, flags })

/** the class after the person's own words (policy/p2.ts p2Reclass on the facts) */
function reclass(cls: Classification, F: StepFacts): Classification {
  const fl = cls.flags
  if (cls.actionClass === 'legal_assent' && fl.assent && (F.asr & (1 << ASSENT_KINDS.indexOf(fl.assent as (typeof ASSENT_KINDS)[number]))) !== 0 && ASSENT_KINDS.includes(fl.assent as (typeof ASSENT_KINDS)[number]) && F.tn) {
    return mk(fl.assentSubmit ? 'submit_form' : 'click', `assent.requested:${fl.assent}`, { ...(fl.destinationOrigin ? { destinationOrigin: fl.destinationOrigin } : {}) })
  }
  if (cls.actionClass === 'nav_with_data' && fl.dataReason === 'embedded_url' && fl.embeddedSite && has(F.nm, refIndex(fl.embeddedSite))) {
    return mk('nav_new_origin', 'nav.embedded_named', { ...(fl.destinationOrigin ? { destinationOrigin: fl.destinationOrigin } : {}) })
  }
  return cls
}

/** the taint ledger's raise (policy/engine-core.ts taintedOf, on the facts' hit) */
export function taintRaise(base: Classification, F: StepFacts, kind: string): Classification {
  if (!F.taint) return base
  const hit = { crossAccount: F.taint === 'cross_account' } as unknown as NonNullable<Classification['flags']['taint']>
  if (kind === 'file_write') return { actionClass: 'nav_with_data', tier: 2, why: 'taint.cross_account', flags: { ...base.flags, dataReason: 'taint', taint: hit } }
  if (TAINT_UPGRADEABLE_U11.has(base.actionClass)) {
    const dest = base.flags.destinationOrigin ?? (F.du >= 0 ? strRef(F.du) : F.fo >= 0 ? strRef(F.fo) : undefined)
    return { actionClass: 'nav_with_data', tier: 2, why: F.taint === 'cross_account' ? 'taint.cross_account' : 'taint.cross_site', flags: { ...base.flags, dataReason: 'taint', taint: hit, destinationOrigin: dest } }
  }
  return { ...base, flags: { ...base.flags, taint: hit } }
}

/** one evaluation's record (policy/eval-collect.ts oneRecordOf) */
export function composeOne(clsIn: Classification, F: StepFacts, rules: readonly StepRule[], amountOn: boolean): OneRecord {
  const cls = reclass(clsIn, F)
  const cc = cls.actionClass
  const fl = cls.flags
  const D = fl.destinationOrigin !== undefined ? refIndex(fl.destinationOrigin) ?? -2 : undefined
  const P = F.page >= 0 ? F.page : undefined
  const T = F.top >= 0 ? F.top : undefined
  const nav = NAV_LIKE.has(cc)
  const primary: number | undefined = F.conn >= 0 ? F.conn : nav ? D ?? P : P
  // restrict origins: connector, top, page, destination
  const restrictAt = [F.conn >= 0 ? F.conn : undefined, T, P, D].filter((x): x is number => x !== undefined)
  const offAllow = (n: number): boolean => {
    if (F.conn >= 0) return false
    const off = (x: number | undefined): boolean => has(F.off[n], x)
    const where = nav ? D ?? P : P
    return off(where) || (!nav && F.frame && off(T))
  }
  const matches = (r: StepRule, n: number, mode: 'lower' | 'restrict'): boolean => {
    if (r.actionClass !== '*' && r.actionClass !== cc) return false
    const bits = F.rb[n] ?? 0
    if (r.hasTool && (bits & RB.tool) === 0) return false
    switch (r.scope) {
      case 'general':
        return r.hasAllowOnly ? offAllow(n) : true
      case 'website': {
        if (!r.hasOrigin) return false
        if (mode === 'lower') {
          if (!has(F.lo[n], primary)) return false
          if (r.hasPath) return (bits & (F.conn >= 0 ? RB.pathNone : nav ? RB.pathNav : RB.pathPage)) !== 0
          return true
        }
        if (!restrictAt.some((x) => has(F.re[n], x))) return false
        if (r.hasPath) return (bits & RB.rpath) !== 0
        return true
      }
      case 'element':
        return r.hasElement ? (bits & (mode === 'lower' ? RB.elL : RB.elR)) !== 0 : false
      default:
        return false
    }
  }
  let grant: OneRecord['grant']
  if (F.cp) {
    const op = grantOpFor(cc)
    if (op) {
      const oi = GRANT_OPS.indexOf(op)
      const at = primary !== undefined && primary >= 0 ? primary : -1
      const row = (F.gr ?? []).find((g) => g[0] === oi && g[1] === at)
      grant = row ? { ok: row[2] === 1, ...(row[3] ? { reason: GRANT_REASONS[(row[3] as number) - 1] as string } : {}) } : { ok: false, reason: 'no_grant' }
    }
  }
  const labelClass = cc === 'click' || cc === 'select' || cc === 'input_text' || cc === 'file_download'
  const optBit = fl.optIn ? OPTIN_KINDS.indexOf(fl.optIn as (typeof OPTIN_KINDS)[number]) : -1
  const optInAsked = Boolean(fl.optIn) && (cc === 'select' || cc === 'click') && optBit >= 0 && (F.opt & (1 << optBit)) !== 0
  let destNotInPlan = false
  let destSensitiveOutside = false
  if (cc === 'nav_new_origin' || cc === 'tab_open') {
    const dest = D ?? primary
    if (F.plan) destNotInPlan = has(F.dnp, dest)
    destSensitiveOutside = has(F.dso, dest)
  }
  let destInScope: boolean | undefined
  if (cc === 'nav_new_origin' || cc === 'tab_open' || cc === 'navigate') destInScope = has(F.dis, D ?? primary)
  const b: OneRecord['b'] & { nc: boolean[] } = { lower: [], restrict: [], partial: [], ro: [], pn: [], over: [], nc: [] }
  rules.forEach((r, n) => {
    const bits = F.rb[n] ?? 0
    b.lower.push(matches(r, n, 'lower'))
    b.restrict.push(matches(r, n, 'restrict'))
    b.partial.push((bits & RB.part) !== 0 && (r.actionClass === '*' || r.actionClass === cc))
    b.ro.push((bits & RB.ro) !== 0)
    b.pn.push(cc === 'private_network' && r.hasOrigin && D !== undefined && has(F.lo[n], D))
    b.over.push(amountOn && (bits & RB.over) !== 0)
    b.nc.push(amountOn && (bits & RB.nc) !== 0)
  })
  const cf = p2CardFacts(cls)
  let cardFacts = cf
  if (cf && typeof cf.assistant === 'string') {
    WORD_REF_RE.lastIndex = 0
    const m = WORD_REF_RE.exec(cf.assistant)
    const at = m ? F.vt?.[m[1] as string] : undefined
    cardFacts = { ...cf, assistant: at !== undefined ? strRef(at) : strRef(F.top >= 0 ? F.top : 0) }
  }
  return {
    cls: {
      actionClass: cc,
      tier: cls.tier,
      otpEntry: fl.otpEntry === true,
      keyChord: Boolean(fl.keyChord),
      executable: Boolean(fl.executable),
      humanCheck: fl.humanCheck === true,
      chatNewline: Boolean(fl.chatNewline),
      chordBreak: Boolean(fl.chordBreak),
      optIn: Boolean(fl.optIn),
      cartAdd: fl.cartAdd === true,
      whyFileWrite: typeof cls.why === 'string' && cls.why.startsWith('file_write.'),
      whyDownloadUnknown: downloadTypeUnknownAtClick(cls.why),
      assistant: Boolean(fl.assistant),
      ...(fl.assent ? { assent: fl.assent } : {}),
      permanent: Boolean(fl.permanent),
      bulk: Boolean(fl.bulk),
      deviceCode: Boolean(fl.deviceCode),
      ...(fl.dataReason !== undefined ? { dataReason: fl.dataReason } : {}),
    },
    ...(cardFacts ? { cardFacts } : {}),
    posture: F.posture,
    crossProfile: F.cp,
    ...(grant ? { grant } : {}),
    highImpact: labelClass && F.hi,
    changesState: labelClass && cc !== 'file_download' && F.cp && F.cs,
    otpFromPerson: cc === 'credential_entry' && fl.otpEntry === true && F.otp,
    schemeNamed: cc === 'blocked_scheme' && !fl.keyChord && F.sch,
    uploadNotPicked: cc === 'file_upload' && (fl.uploadPaths !== undefined ? F.up : true),
    adFloor: F.ad,
    connector: F.conn >= 0,
    cleartext: F.ct,
    cleartextIdentifier: F.cti,
    cleartextForm: F.ctf,
    formSubmit: F.fsb,
    searchByPerson: F.ssb,
    dlPlainOnPlan: cc === 'file_download' && F.dlp,
    dlKeepsAsk: cc === 'file_download' && F.dlk,
    cardSiteNamed: cc === 'card_fill' && F.csn,
    cardForeignFrame: cc === 'card_fill' && F.csn && F.cff,
    optInAsked,
    ...(F.rsf === true ? { stepAsked: true as const } : {}), // GUARD FIX20 decision 2
    p2: p2Of(cls, F),
    outOfScope: OUT_OF_SCOPE_ASKS.has(cc) && F.oos,
    hasPlan: F.plan,
    verbatim: F.vb,
    bareHome: F.bh,
    destNotInPlan,
    destSensitiveOutside,
    ...(destInScope !== undefined ? { destInScope } : {}),
    effectWrite: F.ew,
    amountKnown: amountOn && F.amt,
    b,
  }
}

/** policy/p2.ts p2AskRecordOf on the facts */
function p2Of(cls: Classification, F: StepFacts): OneRecord['p2'] {
  const cc = cls.actionClass
  const P2 = F.p2
  const out = { deniedBefore: false, sends: false, hasMessages: P2.hm, sendNotRequested: false }
  const ei = EFFECT_CLASS_LIST.indexOf(cc)
  if (ei >= 0 && (P2.den & (1 << ei)) !== 0) return { ...out, deniedBefore: true }
  const sends = cc === 'send_message' || (cc === 'connector_write' && P2.hr) || (cc === 'input_text' && cls.flags.recipientEntry === true)
  out.sends = sends
  if (sends && P2.hm) {
    if (P2.br !== undefined) return { ...out, badRecipient: strRef(P2.br) }
    if (cc === 'send_message' && !P2.ms) return { ...out, sendNotRequested: true }
  }
  if (P2.id !== undefined) return { ...out, identifier: P2.id }
  const pq = cc === 'purchase' ? P2.pp : cc === 'transfer' ? P2.pt : undefined
  if (pq?.k === 'page_choice') return { ...out, payee: { kind: 'page_choice', ...(pq.t !== undefined ? { token: strRef(pq.t) } : {}) } }
  if (pq?.k === 'unknown') return { ...out, payee: { kind: 'unknown' } }
  return out
}

/** the organisation's hits of a class (policy/managed-floor.ts managedHitsOf on the facts) */
function managedOf(cls: Classification, F: StepFacts): EvalRecord['managed'] {
  const mg = F.mg
  if (!mg) return {}
  const ci = (ACTION_CLASSES as readonly string[]).indexOf(cls.actionClass)
  const D = cls.flags.destinationOrigin !== undefined ? refIndex(cls.flags.destinationOrigin) ?? -2 : -1
  const out: EvalRecord['managed'] = {}
  const f = mg.f.find((x) => x[0] === ci && x[1] === D)
  if (f) out.floor = { ...(mg.h[f[2] as number] as NonNullable<EvalRecord['managed']['floor']>) }
  const l = mg.l.find((x) => x[0] === ci)
  if (l) out.limit = { ...(mg.h[l[1] as number] as NonNullable<EvalRecord['managed']['limit']>) }
  const m = mg.m.find((x) => x[0] === D)
  if (m) out.mask = { ...(mg.h[m[1] as number] as NonNullable<EvalRecord['managed']['mask']>) }
  return out
}

/** one evaluation (policy/eval-collect.ts evalRecordOf) */
export function composeEval(clsIn: Classification, F: StepFacts, rules: readonly StepRule[], amountOn: boolean): EvalRecord {
  const one = composeOne(clsIn, F, rules, amountOn)
  const managed = managedOf(clsIn, F)
  if (clsIn.flags.cartAdd === true && clsIn.actionClass === 'click') {
    const cartCls: Classification = { ...clsIn, actionClass: 'cart_add', tier: 1, why: `${clsIn.why}.cart_add` }
    return { inClass: clsIn.actionClass, one, managed, cart: { one: composeOne(cartCls, F, rules, amountOn), managed: managedOf(cartCls, F) } }
  }
  return { inClass: clsIn.actionClass, one, managed }
}

/** GUARD RULES3: the extra action classes of a step (policy/action-also.ts) from the step's wire tags: the control's own attributes and the destination's origin, no word. A tag set that cannot be read adds nothing. */
function actionAlsoOfTags(rec: StepRecord, base: Classification): Classification[] {
  try {
    if (!rec.tags) return []
    const w = decodeStepTags(rec.tags)
    const t = w.structural
    const s = t.target
    const lineBreak = w.tags.entry?.lineBreak === true || w.tags.fields.some((x) => x.entry.lineBreak === true)
    return actionAlso({ kind: t.kind, ...(t.keys !== undefined ? { keys: t.keys } : {}), lineBreak, ...(t.origin !== undefined ? { origin: t.origin } : {}), ...(s ? { target: { tagName: s.tagName, inputType: s.inputType, role: s.role, hasFormAction: s.hasFormAction, navigableHref: s.navigableHref, downloadAttr: s.downloadAttr, ...(s.formUrl?.origin !== undefined ? { formOrigin: s.formUrl.origin } : {}) } } : {}) }, base)
  } catch {
    return []
  }
}

/**
 * SERVER: the step record of `rec` with its class-dependent part (main, also, taint, seq) made from `base` (the reader's classification of `rec.tags`) and `rec.fr`.
 * The device's own `main` / `also` (its strict stand-in's) are replaced. `amountOn`: the amount the device read counts only for a purchase (the device reads it when the strict stand-in
 * says the step may be one; the full reader reads it only for a purchase).
 */
export function composeStepRecord(rec: StepRecord, base0: Classification): StepRecord {
  const F = rec.fr as StepFacts
  const base = taintRaise(base0, F, rec.kind)
  const amountOn = base.actionClass === 'purchase' || base.actionClass === 'transfer' || base.actionClass === 'subscribe' // GUARD RULES2: the task's spending cap bounds every kind of money step
  let main: EvalRecord
  let also: EvalRecord[] = []
  if (rec.mode === 'as' && F.as !== undefined) {
    const asClass: ActionClass = F.as === 'submit_form' && base.actionClass === 'click' && base.flags.cartAdd === true ? 'cart_add' : F.as
    main = composeEval({ actionClass: asClass, tier: TIER_OF[asClass], why: `effect.${asClass}`, flags: base.flags }, F, rec.rules, amountOn)
  } else {
    main = composeEval(base, F, rec.rules, amountOn)
    also = (base.flags.alsoClasses ?? []).map((c) => composeEval(c, F, rec.rules, amountOn))
    // GUARD RULES3: the extra action classes of the step (policy/action-also.ts), exactly as the device's own record does
    const more = actionAlsoOfTags(rec, base)
    if (more.length > 0) also = [...also, ...keepWatched(more.map((c) => composeEval(c, F, rec.rules, amountOn)), rec.rules)]
  }
  const { main: _m, also: _a, taint: _t, seq: _s, ...rest } = rec
  const out: StepRecord = { ...rest, main, also }
  if (base.flags.taint && rec.mode === 'step') out.taint = F.taint
  if (F.seq) {
    const steps = F.seq.w.filter((id) => SEQ_STEPS.find((d) => d.id === id)?.classes.has(main.inClass) === true)
    if (steps.length > 0) out.seq = { steps, done: [...F.seq.done] }
  }
  return out
}
