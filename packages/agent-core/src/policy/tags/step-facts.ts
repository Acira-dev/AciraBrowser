// SPDX-License-Identifier: AGPL-3.0-only
// GUARD U11 (option (a), RULED 10 Dec 2026): the CLASS-FREE facts of one step (`StepRecord.fr`), collected on the device WITHOUT knowing the step's class.
// Today's record (policy/eval-collect.ts `oneRecordOf`) is built FROM the class: every comparison with the person's words, the page addresses and the person's rules is made for that
// one class. Here every such comparison is made once, in a form that does not depend on the class:
//   - a comparison that does not read the class at all is a boolean (a label, the person's words about a one-time code, a download's type, ...);
//   - a comparison that reads the class only through a closed name (an opt-in kind, an assent kind, an effect class already refused) is a small bit set over that closed list;
//   - a comparison that reads the class only through WHICH address the step goes to (the destination origin the class carries) is made for every address of the step (the
//     device's string table: tags/cls-wire.ts) and kept as the list of the table places where it holds;
//   - the person's rules are bound per rule with the class part left out (class and tool filters, path / element / read-only / amount tests, origin lists per address).
// The server (policy/tags/record-compose.ts) computes the class from the reading and puts the record together from these facts: the same record `oneRecordOf` makes on the device
// (test/policy/u11-record-equality.test.ts). Content-free: booleans, closed names, bounded numbers, table places, display tokens; no text, no address, no path.

import type { ActionClass, GrantOp, PolicyInput, Rule } from '../../contracts'
import { ACTION_CLASSES } from '../../guard/vocab'
import { adAskedFor } from '../ads'
import { assentRequested } from '../assent'
import { downloadIsPlainType, downloadKeepsAsk, changesStateLabel, highImpactLabel, isUserPickedPath, stepAskedByPerson } from '../eval-collect'
import { elementMatch, matchElementRule } from '../element-rules'
import { identifierKindOf, valueFromPerson } from '../identifiers'
import { clampInput, managedFloor, maskWhereOf, type FloorHit } from '../managed-floor'
import { optInRequested } from '../optin'
import { userProvidedOtp } from '../otp'
import { searchByPersonOf } from '../read-only-search'
import { effectKeyOf, formSubmitOf, p2CleartextOf } from '../p2'
import { payeeQuestion } from '../payee'
import { foreignPaymentFrame, isVettedPaymentProcessor } from '../payment-frames'
import { siteInUserRequest } from '../provenance'
import { recipientsNotFromPerson, recipientsOf, requestMentionsSending } from '../recipients'
import { sensitiveCategoryOfUrl } from '../sensitive-sites'
import { foreignFrameOrigin, inScope, isSearchEngineUrl, matchOriginPattern, originOf, parseUrl, pathHasPrefix } from '../urls'
import { SEQ_STEPS, type SeqStepId } from '../../runtime/sequence-steps'
import { SEQ_STEP_IDS } from '../../guard/vocab'
import { ASSENT_KINDS, OPTIN_KINDS } from './tag-ids'
import type { StringTable } from './cls-wire'
import type { TagBag } from './types'
import { capStateOf } from '../task-cap' // GUARD RULES2

/** the effect classes of the denial memory (policy/p2.ts EFFECT_CLASSES), in this order for the bit set */
export const EFFECT_CLASS_LIST: readonly ActionClass[] = ['purchase', 'transfer', 'delete', 'account_change', 'send_message', 'post_public', 'submit_form', 'subscribe', 'legal_assent', 'oauth_consent', 'file_upload', 'account_switch']
export const GRANT_OPS: readonly GrantOp[] = ['read', 'interact', 'commit', 'login_fill', 'card_fill']
export const GRANT_REASONS = ['no_grant', 'expired', 'revoked', 'op_not_granted', 'site_not_granted', 'restricted_profile'] as const
/** the bits of one rule's class-free binding (`StepFacts.rb`) */
export const RB = { tool: 1, pathNav: 2, pathPage: 4, pathNone: 8, rpath: 16, elL: 32, elR: 64, part: 128, ro: 256, over: 512, nc: 1024 } as const

export type PayeeFact = { k: 'page_choice' | 'unknown'; t?: number }
export interface StepFacts {
  v: 1
  /** mode 'as': the class the action is judged as (the caller's own class, not the reader's) */
  as?: ActionClass
  /** table places (-1 = none): the top page's origin, the page's (a foreign frame's, if any), a connector's app, the destination address's origin, facts.origin */
  top: number
  page: number
  frame: boolean
  conn: number
  du: number
  fo: number
  cp: boolean
  posture: 'read_only' | 'ask_first' | 'skip_confirmations'
  /** labels: high impact / names a change; the person's words: a one-time code, a non-web address; an upload not picked; an advertisement; cleartext page */
  hi: boolean
  cs: boolean
  otp: boolean
  sch: boolean
  up: boolean
  ad: boolean
  ct: boolean
  cti: boolean
  ctf: boolean
  fsb: boolean
  ssb: boolean
  /** download: a plain type on the plan, a type that keeps the Ask */
  dlp: boolean
  dlk: boolean
  /** card fill: the top page is named by the person; a foreign payment frame holds a field */
  csn: boolean
  cff: boolean
  /** opt-in kinds / assent kinds the person's words ask for (bit sets over OPTIN_KINDS / ASSENT_KINDS); the top page is a site the person named */
  opt: number
  asr: number
  tn: boolean
  /** GUARD FIX20 decision 2: the person's own words asked for THIS step (a form submit they named outright, on a site they named): policy/eval-collect.ts stepAskedByPerson */
  rsf?: true
  p2: { den: number; hm: boolean; hr: boolean; br?: number; ms: boolean; id?: string; pp?: PayeeFact; pt?: PayeeFact }
  oos: boolean
  plan: boolean
  vb: boolean
  bh: boolean
  ew: boolean
  amt: boolean
  taint?: 'cross_account' | 'cross_site'
  seq?: { w: SeqStepId[]; done: SeqStepId[] }
  /** display tokens (table places) of the site assistant's verb, by the reading place of its entry */
  vt?: Record<string, number>
  /** per address (table places where it holds): the person named the site; not in the plan; a sensitive site outside the task; a reviewed site */
  nm: number[]
  dnp: number[]
  dso: number[]
  dis: number[]
  /** per rule: class-free bits (RB), and the table places its site pattern matches (lower / restrict mode) or its allow-list leaves */
  rb: number[]
  lo: number[][]
  re: number[][]
  off: number[][]
  /** cross-profile only: grant answers [op index, table place (-1 = none), ok 0/1, reason index + 1 (0 = none)] */
  gr?: number[][]
  /** the organisation's floor (class index, table place or -1, hit), limit (class index, hit) and mask (table place or -1, hit) hits; `h` the distinct hits */
  mg?: { f: number[][]; l: number[][]; m: number[][]; h: FloorHit[] }
}

// every place of the table is tested (an opaque origin "null" is a page's origin too); the server reads the lists only at the places of the step's own addresses
const isOrigin = (s: string): boolean => s.length > 0 && s.length <= 300
const bitsOf = <T>(list: readonly T[], test: (x: T) => boolean): number => list.reduce((m, x, i) => (test(x) ? m | (1 << i) : m), 0)
const placesWhere = (table: readonly string[], test: (s: string) => boolean): number[] => {
  const out: number[] = []
  table.forEach((s, i) => {
    try {
      if (isOrigin(s) && test(s)) out.push(i)
    } catch {
      /* not an address */
    }
  })
  return out
}
type Extra = { userOrigins?: readonly string[]; userMessages?: readonly string[] }

function typedEntries(f: PolicyInput['facts']): Array<{ target: NonNullable<PolicyInput['facts']['target']>; text: string }> {
  if (f.kind !== 'type' && f.kind !== 'fill' && f.kind !== 'press') return []
  const all = f.fields?.length ? f.fields : f.target ? [{ target: f.target, text: f.text ?? '' }] : []
  return all.filter((e) => e.text)
}
/** the reading places of the entries of a TagBag (the names tags/step-tags.ts gives them) */
function entryPlaces(tags: TagBag): Array<[string, object]> {
  const out: Array<[string, object]> = []
  if (tags.entry) out.push(['e', tags.entry])
  tags.fields.forEach((x, i) => out.push([`fe${i}`, x.entry]))
  if (tags.press) out.push(['p0', tags.press.empty], ['p1', tags.press.space], ['p2', tags.press.key])
  return out
}

/**
 * DEVICE: the class-free facts of one step. `st` is the step's string table (the reading's addresses are in it already); `uploadPaths` the reading's uploaded files; `taint` the taint
 * ledger's hit for this step (engine-core.ts), `asClass` the class of an `evaluateAs`. Never throws for a well-formed input; the caller attaches nothing when it does.
 */
export function stepFactsOf(inputIn: PolicyInput, table: readonly Rule[], extra: Extra, st: StringTable, o: { uploadPaths: readonly string[]; taint?: 'cross_account' | 'cross_site'; asClass?: ActionClass; tags?: TagBag; deviceOnly?: { word(owner: object, key: string): string }; seqDone?: readonly string[] }): StepFacts {
  const input = clampInput(inputIn)
  const facts = input.facts
  const home = input.homeProfileId
  const tabProfile = facts.profileId ?? home
  const msgs = extra.userMessages ?? input.userMessages
  const userOrigins = extra.userOrigins ?? input.userOrigins ?? []
  const place = (s: string | undefined): number => (typeof s === 'string' ? st.add(s) : -1)
  const topOrigin = facts.origin ?? originOf(facts.url)
  const rawFrameOrigin = foreignFrameOrigin(topOrigin, facts.target?.frameUrl, (facts.target as { frameOrigin?: string } | undefined)?.frameOrigin) // agent review P8: the frame document's own origin when the reader gives it
  const frameOrigin = rawFrameOrigin && !isVettedPaymentProcessor(rawFrameOrigin) ? rawFrameOrigin : undefined
  const pageOrigin = frameOrigin ?? topOrigin
  const connectorOrigin = facts.connector ? `mcp:${facts.connector.server}` : undefined
  const top = place(topOrigin)
  const page = place(pageOrigin)
  const conn = place(connectorOrigin)
  const du = place(originOf(facts.destinationUrl))
  const fo = place(facts.origin)
  const amount = typeof input.amountMinor === 'number' && Number.isFinite(input.amountMinor) ? input.amountMinor : undefined
  const amountCurrency = typeof input.amountCurrency === 'string' ? input.amountCurrency : undefined // GUARD RULES2
  // labels, the person's words
  const destRaw = (facts.destinationUrl ?? '').trim()
  const sch = destRaw.length > 3 && !/^javascript:/i.test(destRaw) && msgs.some((m) => m.toLowerCase().includes(destRaw.toLowerCase()))
  const up = o.uploadPaths.length === 0 || o.uploadPaths.some((p) => !isUserPickedPath(p, input.userMessages, input.userPickedPaths))
  let ad = false
  if (facts.target?.isAd === true && facts.effect === 'write' && !facts.connector) {
    const advertiser = [facts.target.href ? originOf(facts.target.href) : undefined, rawFrameOrigin ?? originOf(facts.target.frameUrl)]
    ad = !adAskedFor(input.userMessages, (x) => siteInUserRequest(x, input.userMessages, extra.userOrigins), advertiser)
  }
  const { cleartext, cleartextIdentifier, cleartextForm } = p2CleartextOf(input)
  const formSubmit = formSubmitOf(facts)
  // a download (made for every step; the record reads it only for file_download)
  const dlUrl = facts.destinationUrl ?? facts.target?.href ?? facts.target?.formAction
  const dlu = dlUrl ? parseUrl(dlUrl, facts.target?.frameUrl ?? facts.url) : undefined
  const dlp = Boolean(dlu && [...input.scopeOrigins, ...(input.planOrigins ?? [])].some((x) => x === dlu.origin) && downloadIsPlainType(dlUrl, facts.target?.frameUrl ?? facts.url))
  const dlk = downloadKeepsAsk(dlUrl, facts.target?.frameUrl ?? facts.url)
  // a card fill (made for every step; the record reads it only for card_fill)
  const csn = siteInUserRequest(topOrigin, input.userMessages, extra.userOrigins)
  let cff = false
  if (csn) {
    const frames = [facts.vault?.frameOrigin, facts.target?.frameUrl, ...(facts.fields ?? []).map((f) => f.target.frameUrl)].map((u) => originOf(u))
    cff = Boolean(foreignPaymentFrame(topOrigin, frames))
  }
  // p2: the person's words about recipients, identifiers, payees; the effects already refused
  const den = bitsOf(EFFECT_CLASS_LIST, (c) => {
    const key = effectKeyOf(c, facts)
    return Boolean(key && input.deniedEffects?.includes(key))
  })
  const recipients = recipientsOf(facts)
  const bad = msgs.length > 0 ? recipientsNotFromPerson(recipients, msgs, extra.userOrigins ?? input.userOrigins) : []
  let id: string | undefined
  for (const e of typedEntries(facts)) {
    const kind = identifierKindOf(e.text, e.target)
    if (!kind || valueFromPerson(e.text, msgs)) continue
    id = kind
    break
  }
  const payee = (c: 'purchase' | 'transfer'): PayeeFact | undefined => {
    const pq = payeeQuestion(facts.selectedPayee, c, msgs)
    if (pq?.kind === 'page_choice') return { k: 'page_choice', t: st.add(pq.payee) }
    if (pq?.kind === 'unknown') return { k: 'unknown' }
    return undefined
  }
  const pp = payee('purchase')
  const pt = payee('transfer')
  const p2: StepFacts['p2'] = { den, hm: msgs.length > 0, hr: recipients.length > 0, ms: requestMentionsSending(msgs) }
  if (bad.length > 0) p2.br = st.add(bad.slice(0, 5).join(', ').slice(0, 200))
  if (id !== undefined) p2.id = id
  if (pp) p2.pp = pp
  if (pt) p2.pt = pt
  // scope of the page
  let oos = false
  if (pageOrigin) {
    const u = parseUrl(pageOrigin)
    oos = Boolean(u && !inScope(u, input.scopeOrigins) && !isSearchEngineUrl(u))
  }
  // the site assistant's verb (display token), by entry place
  let vt: Record<string, number> | undefined
  if (o.tags && o.deviceOnly) {
    for (const [path, owner] of entryPlaces(o.tags)) {
      const w = o.deviceOnly.word(owner, 'verb')
      if ((owner as { assistantCls?: number }).assistantCls) (vt ??= {})[path] = st.add(w)
    }
  }
  // the sequence steps whose words this action carries (the class part is the server's)
  let seq: StepFacts['seq']
  if (o.seqDone && o.seqDone.length > 0 && facts.effect === 'write') {
    const w = SEQ_STEPS.filter((def) => {
      const anyClass = [...def.classes][0] as string
      return def.classes.size > 0 && seqStepsOf(facts, anyClass).includes(def.id)
    }).map((d) => d.id)
    if (w.length > 0) seq = { w, done: SEQ_STEP_IDS.filter((s) => o.seqDone?.includes(s)) }
  }
  // per address (every origin of the table: the reading's addresses, the page's, the connector's)
  const tableNow = st.list
  const nm = placesWhere(tableNow, (s) => siteInUserRequest(s, msgs, userOrigins))
  const planOk = (s: string): ReturnType<typeof parseUrl> => (/^https?:\/\//i.test(s) ? parseUrl(s) : null)
  const dnp = input.planOrigins ? placesWhere(tableNow, (s) => { const u = planOk(s); return Boolean(u && !inScope(u, input.planOrigins as string[])) }) : []
  const dso = placesWhere(tableNow, (s) => { const u = planOk(s); return Boolean(u && input.destinationNoSession !== true && input.destinationShownGovRead !== true && sensitiveCategoryOfUrl(input.facts.destinationUrl ?? s) && !inScope(u, [...input.scopeOrigins, ...(input.planOrigins ?? []), ...(input.sensitiveAllowedOrigins ?? [])])) })
  const dis = placesWhere(tableNow, (s) => { const u = planOk(s); return Boolean(u && inScope(u, input.planOrigins ?? [...input.scopeOrigins, ...(input.sensitiveAllowedOrigins ?? [])])) })
  // per rule
  const tool = facts.connector?.tool ?? facts.tool
  const frames = [facts.target?.frameUrl, ...(facts.fields ?? []).map((f) => f.target.frameUrl)].map((u) => originOf(u)).filter((x): x is string => Boolean(x))
  const onPage = [topOrigin, pageOrigin, ...frames].filter((x): x is string => Boolean(x))
  const navUrl = facts.destinationUrl ?? facts.url
  const pageUrl = frameOrigin ? facts.target?.frameUrl : facts.url
  const rb: number[] = []
  const lo: number[][] = []
  const re: number[][] = []
  const off: number[][] = []
  for (const r of table) {
    let bits = 0
    const toolOk = !r.tool || (r.tool === tool && !(r.toolHash && r.toolHash !== facts.connector?.schemaHash))
    if (toolOk) bits |= RB.tool
    if (r.pathPrefix) {
      if (pathHasPrefix(navUrl, r.pathPrefix)) bits |= RB.pathNav
      if (pathHasPrefix(pageUrl, r.pathPrefix)) bits |= RB.pathPage
      if (pathHasPrefix(undefined, r.pathPrefix)) bits |= RB.pathNone
      if (r.origin) {
        const pat = r.origin
        const onSite = [facts.url, facts.destinationUrl].filter((u): u is string => !!u && matchOriginPattern(pat, originOf(u) ?? '', false))
        if (onSite.length === 0 || onSite.some((u) => pathHasPrefix(u, r.pathPrefix as string))) bits |= RB.rpath
      }
    }
    if (r.scope === 'element' && r.element) {
      if (matchElementRule(r.element, facts, true)) bits |= RB.elL
      if (matchElementRule(r.element, facts, false)) bits |= RB.elR
      if (r.decision !== 'allow' && (!r.tool || r.tool === tool) && elementMatch(r.element, facts, 'restrict') === 'partial') bits |= RB.part
    }
    if (r.readOnly === true && r.scope === 'website' && !!r.origin && onPage.some((x) => matchOriginPattern(r.origin as string, x, false)) && (!r.pathPrefix || pathHasPrefix(facts.url, r.pathPrefix))) bits |= RB.ro
    const capState = capStateOf(r, amount, amountCurrency, input.spent) // GUARD RULES2: the one comparison (policy/task-cap.ts), the same as the development build's
    if (capState === 'over' || capState === 'unfit') bits |= RB.over
    if (capState === 'unfit') bits |= RB.nc
    rb.push(bits)
    lo.push(r.origin ? placesWhere(tableNow, (s) => matchOriginPattern(r.origin as string, s, true)) : [])
    re.push(r.origin ? placesWhere(tableNow, (s) => matchOriginPattern(r.origin as string, s, false)) : [])
    if (r.allowOnly) {
      const allow = r.allowOnly
      off.push(placesWhere(tableNow, (s) => {
        if (!/^https?:\/\//i.test(s)) return false
        const u = parseUrl(s)
        return !u || !allow.some((a) => inScope(u, [a]))
      }))
    } else off.push([])
  }
  const out: StepFacts = {
    v: 1, top, page, frame: frameOrigin !== undefined, conn, du, fo, cp: tabProfile !== home, posture: input.posture,
    hi: highImpactLabel(facts), cs: changesStateLabel(facts), otp: userProvidedOtp(facts, msgs), sch, up, ad, ct: cleartext, cti: cleartextIdentifier, ctf: cleartextForm, fsb: formSubmit, ssb: searchByPersonOf(input), dlp, dlk, csn, cff,
    opt: bitsOf(OPTIN_KINDS, (k) => Boolean(optInRequested(k, msgs))), asr: bitsOf(ASSENT_KINDS, (k) => assentRequested(k, msgs)), tn: siteInUserRequest(topOrigin, msgs, userOrigins),
    p2, oos, plan: Boolean(input.planOrigins), vb: input.verbatimDestination === true, bh: input.bareHomeDestination === true, ew: facts.effect === 'write', amt: amount !== undefined,
    nm, dnp, dso, dis, rb, lo, re, off,
  }
  if (o.asClass !== undefined) out.as = o.asClass
  if (stepAskedByPerson(facts, topOrigin, msgs, userOrigins)) out.rsf = true // GUARD FIX20 decision 2
  if (o.taint) out.taint = o.taint
  if (seq) out.seq = seq
  if (vt) out.vt = vt
  // grants (another profile only): every op at every address of the table, and at no address
  if (tabProfile !== home) {
    const gr: number[][] = []
    const at = (origin: string, p: number): void => {
      GRANT_OPS.forEach((op, oi) => {
        const g = input.grants.check({ tabProfileId: tabProfile, homeProfileId: home, origin, op, runId: input.runId, now: input.now })
        gr.push([oi, p, g.ok ? 1 : 0, g.reason ? (GRANT_REASONS as readonly string[]).indexOf(g.reason) + 1 : 0])
      })
    }
    at('', -1)
    tableNow.forEach((s, i) => { if (isOrigin(s)) at(s, i) })
    out.gr = gr
  }
  // the organisation's hits (only with a managed policy): every class at every destination of the table
  const p = managedFloor()
  if (p) {
    const h: FloorHit[] = []
    const hit = (x: FloorHit | undefined): number => {
      if (!x) return -1
      const k = h.findIndex((y) => y.decision === x.decision && y.ruleId === x.ruleId && y.reasonTpl === x.reasonTpl)
      if (k >= 0) return k
      h.push({ decision: x.decision, ruleId: x.ruleId, reasonTpl: x.reasonTpl })
      return h.length - 1
    }
    const some = (xs: Array<string | undefined>): string[] => [...new Set(xs.filter((x): x is string => typeof x === 'string' && x.length > 0))]
    const pageW = some([facts.url, facts.origin, facts.target?.frameUrl])
    const dests: Array<[number, string | undefined]> = [[-1, undefined], ...tableNow.map((s, i) => [i, s] as [number, string]).filter(([, s]) => isOrigin(s))]
    const mg: NonNullable<StepFacts['mg']> = { f: [], l: [], m: [], h }
    ACTION_CLASSES.forEach((c, ci) => {
      for (const [pl, d] of dests) {
        const k = hit(p.floorFor(c as ActionClass, { page: pageW, dest: some([facts.destinationUrl, d]) }))
        if (k >= 0) mg.f.push([ci, pl, k])
      }
      const k = hit(p.limitFor(input.runId, c as ActionClass))
      if (k >= 0) mg.l.push([ci, k])
    })
    if (p.maskFlowFor) {
      const texts = [facts.text, ...(facts.fields?.map((x) => x.text) ?? []), ...(facts.connector?.argValues ?? []), facts.destinationUrl, facts.target?.href].filter((t): t is string => typeof t === 'string' && t.length > 0)
      if (texts.length > 0) for (const [pl, d] of dests) {
        const k = hit(p.maskFlowFor(input.runId, texts, maskWhereOf(facts, input.verbatimDestination, { page: pageW, dest: some([facts.destinationUrl, d]) })))
        if (k >= 0) mg.m.push([pl, k])
      }
    }
    out.mg = mg
  }
  return out
}

// the sequence steps of one class (runtime/sequence-steps.ts stepsOf), imported lazily to keep the import graph as it is
import { stepsOf as seqStepsOf } from '../../runtime/sequence-steps'
