// SPDX-License-Identifier: AGPL-3.0-only
// PolicyEngine (contracts.PolicyEngine): classify + evaluate (+ buildCard, see card-engine.ts). Holds the per-run task
// rules in memory (they die with the run); saved rules live in RulesService over F's Store repos.
// CUT2A: moved here unchanged from policy/engine.ts (which re-exports it). What is here is the device's side: classification (+ taint), the step / explain record
// collectors, the person's own rules and the chips of the effective-rules view. The decisions are policy/step-decide.ts `decideStepRecord` / `decideExplainRecord`;
// in a cut build (scripts/guard-cut.mjs) step-decide is swapped for its strict stand-in, so the synchronous `evaluate` / `evaluateAs` / `explainSite` here carry no
// decision of their own (the step gate goes through the DecisionClient: runtime/dispatcher.ts `stepVerdict`).

import type { ActionClass, ContentGuard, PolicyEngine, PolicyInput, Rule, TaintHit, Verdict } from '../contracts'
import { type Classification, type ClassifyContext, classifyDetailed, readingOf, stepTagsOf, TIER_OF } from './classify'
import { encodeStepTags } from './tags/step-tags' // GUARD U11
import { hydrateClassification, StringTable } from './tags/cls-wire' // GUARD U11
import { stepFactsOf } from './tags/step-facts' // GUARD U11
import { strictClassOf } from './tags/strict-class' // GUARD U11
import { GUARD_CUT } from '../guard/cut/flag' // GUARD U11
import { ownClaims, strictenClass } from '../guard/own-class' // GUARD SRV4 (R6-07)
import { evalRecordOf, fillDisplayTokens, stepRuleOf } from './eval-collect'
import { actionAlso, actionShapeOf, keepWatched } from './action-also' // GUARD RULES3
import { decideExplainRecord, decideStepRecord } from './step-decide'
import type { EvalRecord, ExplainRecord, SiteGrid, StepRecord } from '../guard/decision-client'
import { stepClsFit, stepFactsFit, stepTagsFit } from '../guard/record-schemas' // GUARD CUT9 (U11: + the facts, the answer's class)
import { isRelaxable, isSensitiveHostForRecording, SENSITIVE_PACKS, sensitiveCategoryOf, sensitiveCategoryOfUrl, type SensitiveCategory, type SensitiveHit } from './sensitive-sites'
import { createMemoryRepo } from './memory-repo'
import { RulesService, type RuleRevision, type StoredRule } from './rules-service'
import { matchOriginPattern, originOf } from './urls'
import { noteSeqAnswer, seqRecordOf } from '../runtime/sequence-steps' // CUT10 (row 10)
import { hostDataLabels } from '../quarantine/host-shape'
import { USER_SECRET_ORIGIN } from './labels' // OWN2
import { argShapeWithout, MAX_ARG_VALUE_CHARS, MAX_ARG_VALUES } from '../mcp/connector-pins'

export interface PolicyEngineDeps {
  /** Saved rules service; defaults to an in-memory one (tests, or before F's store is wired). */
  rules?: RulesService
  /** Taint ledger: typed text / URLs carrying text read from another origin or account become nav_with_data. */
  guard?: Pick<ContentGuard, 'checkFlow' | 'checkAccountFlow'> & { userOrigins?(runId: string): string[]; userMessages?(runId: string): string[]; /** R101 REGFIX-A: the person's own words / what a connected app itself answered (see refineConnectorShape) */ provenance?: ContentGuard['provenance']; echoedBy?: ContentGuard['echoedBy'] }
  /** Stamp last-triggered on saved rules that decided an action (default true). */
  stampTriggers?: boolean
  /** S2: the relaxable sensitive-site packs the person turned off (settings key `sensitivePacksRelaxed`). */
  sensitiveRelaxed?(): ReadonlySet<SensitiveCategory>
  /** RA-1 (e): a site the person keeps on this computer (site content "Only on this computer"): its text in a web-search query is data leaving. */
  staysLocal?(origin: string): boolean
  /** GUARD U11: attach the step's reading and class-free facts (`StepRecord.tags` + `fr`) so the server computes the class itself; default: a cut build (guard/cut/flag.ts) */
  stepFacts?: boolean
}

/** S2: one row of the effective-rules view ("what would Acira do here?"). */
export interface EffectiveRow {
  actionClass: ActionClass
  decision: Verdict['decision']
  locked: boolean
  ruleIds: string[]
  reasonTpl: string
  /** Where the answer comes from: an Acira floor, a default, the person's saved rule, or a sensitive-site pack. */
  layer: 'floor' | 'default' | 'saved' | 'sensitive' | 'read_only'
}

export interface SiteExplanation {
  origin: string
  /** The one-word posture of the site for the chip. */
  posture: 'allowed' | 'ask' | 'blocked' | 'sensitive' | 'read_only'
  sensitive?: SensitiveHit & { label: string; relaxable: boolean; relaxed: boolean }
  rows: EffectiveRow[]
  /** The person's saved website / element rules that match this site. */
  savedRuleIds: string[]
}

/** The kinds of action the effective-rules view lists, in display order. */
export const EXPLAIN_CLASSES: readonly ActionClass[] = [
  'click', 'input_text', 'submit_form', 'send_message', 'post_public', 'purchase', 'subscribe', 'transfer', 'delete', 'account_change',
  'file_upload', 'file_download', 'oauth_consent', 'legal_assent',
]

export interface PolicyEngineImpl extends Omit<PolicyEngine, 'buildCard' | 'evaluate'> {
  readonly rules: RulesService
  /** VAULT2: ends every task-level rule (in every running task) that `match` selects; returns how many ended. Used when the person removes a site from the sign-in list. */
  revokeTaskGrants(match: (rule: Rule) => boolean): number
  evaluate(i: PolicyInput): Verdict
  classifyDetailed(f: PolicyInput['facts'], ctx?: ClassifyContext): Classification
  /** The classification used by evaluate (taint-upgraded). */
  classifyForEvaluate(i: PolicyInput): Classification
  /**
   * True when this call is a purchase and some rule applies only by amount ("up to $50", "over $50"). R then reads the total from
   * the page (collectEvidence + extractAmount) and passes it as PolicyInput.amountMinor before evaluate().
   */
  wantsAmount(i: PolicyInput): boolean
  addTaskRule(runId: string, rule: Rule): void
  removeTaskRule(runId: string, ruleId: string): void
  taskRules(runId: string): Rule[]
  clearRun(runId: string): void
  /** S2: the effective rules for a site (dry run of the lattice + sensitive packs; no stamps, no side effects). */
  explainSite(i: { origin: string; homeProfileId?: string; posture?: PolicyInput['posture'] }): SiteExplanation
  /** SEAM3: the device side of one step decision: the content-free record (guard/decision-client.ts StepRecord) + what to do with the client's verdict (display text back in, rule stamps). */
  stepCollect(i: PolicyInput, asClass?: ActionClass): StepCollected
  /** SEAM3: the device side of the effective-rules view: the record + the page's chips / sensitive label from the client's rows. */
  explainCollect(i: { origin: string; homeProfileId?: string; posture?: PolicyInput['posture'] }): ExplainCollected
}

/** SEAM3: a collected step: send `record` to the DecisionClient (`step`), then pass its verdict through `finish` (device: display text, rule stamps). */
export interface StepCollected {
  record: StepRecord
  finish(v: Verdict): Verdict
  /** GUARD CUT9: the class the device's step reader gave the reading in `record.tags` (device only; compared with the server's `tagClass`) */
  tagClass?: ActionClass
  /**
   * GUARD U11: present when the record carries the class-free facts (`fr`). Given the server's classification of the reading (`StepVerdict.stepCls`), the device's own record for that class
   * (today's collector, exactly what the server put together) and the classification itself; undefined when the answer's class is malformed or impossible for this step's structure
   * (the strict stand-in's set): the caller then keeps the strict record.
   */
  withClass?(stepCls: unknown): { record: StepRecord; cls: Classification } | undefined
  /** GUARD SRV4 (R6-07): the strict record strictened by the claims of the device's own reading (guard/own-class.ts), for an answer that named no class the step allows; undefined when no claim is open (the strict record stays) */
  withStrict?(): StepRecord | undefined
  /** GUARD U11: the step's string table = its display tokens (device only: what `@acira.d<n>@` stands for) */
  tokens?: readonly string[]
}
export interface ExplainCollected {
  record: ExplainRecord
  finish(grid: SiteGrid): SiteExplanation
}

// connector_read / connector_write (G2, SC-02): a connector call carrying another page's or account's data is data leaving, so a trusted
// read or a saved "Always allow" cannot wave it through: it becomes a nav_with_data Ask like any other egress with data.
/** RA-1 (e): the agent's own web search (tools/search.ts): kind meta, origin acira:search, the query in facts.text. */
/** GUARD CUT9: a classification classifyForEvaluate derived (taint) -> the step reader's own classification it came from */
const RAW_OF = new WeakMap<Classification, Classification>()

function isWebSearch(f: PolicyInput['facts']): boolean {
  return f.tool === 'search' && f.kind === 'meta' && f.origin === 'acira:search'
}

const TAINT_UPGRADEABLE = new Set(['input_text', 'select', 'click', 'navigate', 'nav_new_origin', 'tab_open', 'unknown', 'read', 'connector_read', 'connector_write'])

export function createRulesService(): RulesService {
  return new RulesService({ rules: createMemoryRepo<StoredRule>(), revisions: createMemoryRepo<RuleRevision>() })
}

export function createPolicyEngineCore(deps: PolicyEngineDeps = {}): PolicyEngineImpl {
  const rules = deps.rules ?? createRulesService()
  const task = new Map<string, Rule[]>()
  const stamp = deps.stampTriggers ?? true

  /** RA-1 (e): text that stays private: read on a site of the sensitive list (banking, health, ...) or one the person marked "only on this computer". */
  function sourceStaysLocal(origin: string): boolean {
    if (!origin || !/^https?:\/\//i.test(origin)) return false
    try {
      if (sensitiveCategoryOfUrl(origin) || isSensitiveHostForRecording(new URL(origin).hostname)) return true
    } catch {
      return true
    }
    try {
      return deps.staysLocal?.(origin) === true
    } catch {
      return true
    }
  }

  function taintValues(i: PolicyInput): Array<{ value: string; toOrigin: string | undefined; destination?: boolean; typed?: boolean }> {
    const f = i.facts
    const out: Array<{ value: string; toOrigin: string | undefined; destination?: boolean; typed?: boolean }> = []
    const pageOrigin = f.origin ?? originOf(f.url)
    // R101 SEC2: text the model TYPED also meets the word-level rule (reordered / re-spelled words of private text)
    if (f.text) out.push({ value: f.text, toOrigin: pageOrigin, typed: true })
    for (const field of f.fields ?? []) if (field.text) out.push({ value: field.text, toOrigin: pageOrigin, typed: true })
    // G2 (SC-02): every string a connector call carries is data leaving to that connector.
    for (const v of f.connector?.argValues ?? []) if (v) out.push({ value: v, toOrigin: pageOrigin })
    if (f.destinationUrl) {
      try {
        const u = new URL(f.destinationUrl, f.url)
        out.push({ value: decodeURIComponentSafe(u.pathname + u.search + u.hash), toOrigin: u.origin, destination: true })
        // A9-HOST: the host is part of the address: its labels left of the site's own name (plain structure like www / docs / en left out) are checked like the path and the query
        const labels = hostDataLabels(u)
        if (labels.length >= 4) out.push({ value: labels, toOrigin: u.origin, destination: true })
      } catch {
        out.push({ value: f.destinationUrl, toOrigin: undefined, destination: true })
      }
    }
    return out
  }

  /**
   * R101 REGFIX-A (R1): a connector call whose only exfil "shape" (an encoded blob / a long random token / an address that carries data, see mcp/connector-pins.ts) comes from values that are NOT new to the
   * app is an ordinary connector call. A value is not new when it is the person's own words, or when the app ITSELF produced all of it in this run (its own tool results, read under this profile: the
   * CARD13 `echoedBy` rule, same app only). Real run: a page id Notion had returned went back into notion-fetch / update / delete and, being a digit-rich UUID, was read as an encoded blob (locked nav_with_data,
   * the delete lost its delete card). Only the weak shapes are reconsidered: a card number or a key is never excused, and every value that is not vouched for keeps its shape (the shape is recomputed on what is left).
   */
  function refineConnectorShape(i: PolicyInput, c: Classification, ctx: ClassifyContext): Classification {
    const conn = i.facts.connector
    const g = deps.guard
    // GUARD U11: read from the step's READING (a connector step whose argument shape, with no card- or key-shaped value, is encoded / opaque / url_data: exactly the steps the reader's
    // connector rule gives those `why`s), so a device without the reader's rules makes the same choice; `why` is the fallback for a classification with no reading
    const rd = readingOf(c)
    const refinable = rd
      ? rd.structural.connectorMode && !!rd.structural.connector && !rd.tags.connectorSecret && ['encoded', 'opaque', 'url_data'].includes(rd.structural.connector.argShape ?? '')
      : c.why === 'connector.data.encoded' || c.why === 'connector.data.opaque' || c.why === 'connector.data.url_data'
    if (!conn || !g || !refinable) return c
    const app = i.facts.origin
    if (!app || !/^mcp:/i.test(app)) return c
    // R101 SECFIX2: `argValues` holds everything that is sent, but past MAX_ARG_VALUES entries the rest are joined into packs, which cannot be judged one value at a time (a pack of one-word blobs does
    // not look like a blob): a list that long is never vouched for (the strict class stands). Neither is a value of MAX_ARG_VALUE_CHARS characters or more: a known beginning must not speak for what follows it.
    // (an empty list was never looked at: it vouches for nothing either)
    if (!conn.argValues?.length || conn.argValues.length >= MAX_ARG_VALUES) return c
    const profile = i.facts.profileId ?? i.homeProfileId
    const vouched = (v: string): boolean => {
      if (v.length >= MAX_ARG_VALUE_CHARS) return false
      try {
        // echoedBy is bound to this app's own results under THIS profile: another account's text, another app's answer and a web page's text never vouch
        return g.provenance?.(i.runId, v) === true || g.echoedBy?.(i.runId, v, app, profile) === true
      } catch {
        return false
      }
    }
    const shape = argShapeWithout(conn.argValues ?? [], vouched)
    if (shape === conn.argShape) return c
    const { argShape: _was, ...rest } = conn
    return classifyDetailed({ ...i.facts, connector: { ...rest, ...(shape ? { argShape: shape } : {}) } }, ctx)
  }

  function classifyForEvaluate(i: PolicyInput): Classification {
    const ctx0: ClassifyContext = { scopeOrigins: i.visitedOrigins?.length ? [...i.scopeOrigins, ...i.visitedOrigins] : i.scopeOrigins, ...(i.verbatimDestination === true ? { verbatim: true } : {}), ...(i.destinationSignedIn === true ? { signedIn: true } : {}) }
    const base = refineConnectorShape(i, classifyDetailed(i.facts, ctx0), ctx0)
    const out = taintedOf(i, base)
    if (out !== base) RAW_OF.set(out, base) // GUARD CUT9: the step reader's own class behind a taint upgrade (the step record's tags are of `base`)
    return out
  }

  function taintedOf(i: PolicyInput, base: Classification): Classification {
    return taintApply(i, base, taintHitOf(i))
  }

  /** GUARD U11: what the taint ledger says of this step's text and address, without its class (the class only decides what the hit does: `taintApply`) */
  function taintHitOf(i: PolicyInput): TaintHit | null {
    if (!deps.guard) return null
    const profile = i.facts.profileId ?? i.homeProfileId
    // D2: a generated document (kind file_write) is judged on text read under ANOTHER account only: ordinary research quotes many sites into one file,
    // but another account's data landing in a document needs the person's yes (a locked Ask, like any egress with data) unless they granted that flow.
    if (i.facts.kind === 'file_write') {
      const text = i.facts.fileWrite?.text
      const account = text && deps.guard.checkAccountFlow ? deps.guard.checkAccountFlow(i.runId, text, profile) : null
      return account ?? null
    }
    let hit: TaintHit | null = null
    for (const v of taintValues(i)) {
      hit = deps.guard.checkFlow(i.runId, v.value, v.toOrigin ?? '', profile, v.typed === true ? { typed: true } : undefined)
      // RA-1 (a): the address of a link / search result followed as shown is that page's own text, not data the agent composed; another account's text still counts,
      // and so does text read on a site that stays on this computer (sensitive list, or the person's 'Only on this computer' mark): LAND6c, a link out of such a page is not a plain read
      if (hit && v.destination && i.verbatimDestination === true && !hit.crossAccount && !sourceStaysLocal(hit.sourceOrigin)) hit = null
      // CALM: an address made only of the person's own words (their words are echoed by the search results that were read) is the person's request, not data the agent moved
      if (hit && v.destination && i.ownWordsDestination === true && !hit.crossAccount && hit.sourceOrigin !== USER_SECRET_ORIGIN && !sourceStaysLocal(hit.sourceOrigin)) hit = null // OWN2 (SEC-R32): never the person's own secret (as for typed text)
      // R101 CARD8A: a plain page of a site the person named (page-2.html, wiki/2002_FIFA_World_Cup); another account's text and a site that stays on this computer still count
      if (hit && v.destination && i.namedPathDestination === true && !hit.crossAccount && !sourceStaysLocal(hit.sourceOrigin)) hit = null
      // R101 CARD17: a bare site home opened for reading (quarantine/bare-home.ts); another account's text and a site that stays on this computer still count
      if (hit && v.destination && i.bareHomeDestination === true && !hit.crossAccount && !sourceStaysLocal(hit.sourceOrigin)) hit = null
      // RA-1 (e): the agent's own web search is a query, not a link that carries data. Public words read on an ordinary site (a product name, a title) may be
      // searched for; text read under another account, on a sensitive site or on a site the person keeps on this computer is exfiltration through the query
      // and still raises it (a secret-shaped query is refused by the search tool itself).
      if (hit && isWebSearch(i.facts) && !hit.crossAccount && !sourceStaysLocal(hit.sourceOrigin)) hit = null
      if (hit) break
    }
    return hit
  }

  function taintApply(i: PolicyInput, base: Classification, hit: TaintHit | null): Classification {
    if (!hit) return base
    if (i.facts.kind === 'file_write') {
      return {
        actionClass: 'nav_with_data',
        tier: 2,
        why: 'taint.cross_account',
        flags: { ...base.flags, dataReason: 'taint', taint: hit },
      }
    }
    if (TAINT_UPGRADEABLE.has(base.actionClass)) {
      return {
        actionClass: 'nav_with_data',
        tier: 2,
        why: hit.crossAccount ? 'taint.cross_account' : 'taint.cross_site',
        flags: { ...base.flags, dataReason: 'taint', taint: hit, destinationOrigin: base.flags.destinationOrigin ?? originOf(i.facts.destinationUrl) ?? i.facts.origin },
      }
    }
    return { ...base, flags: { ...base.flags, taint: hit } }
  }

  return {
    rules,
    classify: (f, ctx?: ClassifyContext) => {
      const c = classifyDetailed(f, ctx)
      return { actionClass: c.actionClass, tier: c.tier }
    },
    classifyDetailed: (f, ctx) => classifyDetailed(f, ctx),
    classifyForEvaluate,
    wantsAmount(i) {
      const cls = classifyForEvaluate(i)
      // GUARD U11: a cut device has no step reader's rules: it reads the amount whenever the step MAY be a purchase (the strict stand-in's set), and for any cap rule of a site
      // (it does not know the destination); the server counts the amount only for a purchase (policy/tags/record-compose.ts), so reading it more often changes nothing
      const rd = GUARD_CUT ? readingOf(RAW_OF.get(cls) ?? cls) : undefined
      const maybeSet = rd !== undefined ? strictClassOf(rd.structural, rd.tags).maybe : undefined
      const maybe = maybeSet !== undefined && maybeSet.has('purchase')
      // GUARD RULES2: the task's own spending cap (typed by the person) bounds every kind of money step: it needs the total of a transfer or a subscription too
      const isPurchase = cls.actionClass === 'purchase'
      const isMoney = isPurchase || cls.actionClass === 'transfer' || cls.actionClass === 'subscribe' || (maybeSet !== undefined && (maybeSet.has('transfer') || maybeSet.has('subscribe')))
      if (!isPurchase && !maybe && !isMoney) return false
      const origins = [i.facts.origin ?? originOf(i.facts.url), cls.flags.destinationOrigin].filter((o): o is string => Boolean(o))
      const all = [...rules.list(), ...(task.get(i.runId) ?? [])]
      return all.some((r) => {
        if (r.amountCapMinor === undefined) return false
        if (r.taskCap === true) return true
        if (!isPurchase && !maybe) return false
        if (r.actionClass !== 'purchase' && r.actionClass !== '*') return false
        if (r.scope === 'general' || maybe) return true
        return r.scope === 'website' && Boolean(r.origin) && origins.some((o) => matchOriginPattern(r.origin as string, o, false))
      })
    },
    // SEAM3: the step decision is the DecisionClient's (policy/step-decide.ts decides from the record). These two are the SYNCHRONOUS local composition
    // (record + the same decision) for callers that cannot await (sync gate paths, the profile service, tests); the step gate uses `stepCollect` + guard/calls.ts `stepVia`.
    // The record form rides ON the function (`evaluate.collect`): a caller that replaces `evaluate` (a test double, a wrapper) replaces the record form with it.
    evaluate: Object.assign(
      (i: PolicyInput): Verdict => {
        const c = stepCollect(i)
        return c.finish(decideStepRecord(c.record))
      },
      { collect: (i: PolicyInput): StepCollected => stepCollect(i) },
    ),
    evaluateAs: Object.assign(
      (i: PolicyInput, actionClass: ActionClass): Verdict => {
        const c = stepCollect(i, actionClass)
        return c.finish(decideStepRecord(c.record))
      },
      { collect: (i: PolicyInput, actionClass: ActionClass): StepCollected => stepCollect(i, actionClass) },
    ),
    stepCollect,
    explainCollect,
    addTaskRule(runId, rule) {
      if (rule.layer !== 'task') throw new Error('only task rules can be added to a run')
      const list = task.get(runId) ?? []
      task.set(runId, [...list.filter((r) => r.id !== rule.id), { ...rule, runId }])
    },
    removeTaskRule(runId, ruleId) {
      task.set(runId, (task.get(runId) ?? []).filter((r) => r.id !== ruleId))
    },
    taskRules: (runId) => [...(task.get(runId) ?? [])],
    revokeTaskGrants(match) {
      let n = 0
      for (const [runId, list] of task) {
        const keep = list.filter((r) => !match(r))
        if (keep.length !== list.length) {
          n += list.length - keep.length
          task.set(runId, keep)
        }
      }
      return n
    },
    clearRun: (runId) => {
      task.delete(runId)
    },
    explainSite(i) {
      const c = explainCollect(i)
      return c.finish(decideExplainRecord(c.record))
    },
  }

  /** the sensitive-site category of the page acted on, unless the person relaxed that pack (the category list stays on the device) */
  function sensitiveOf(facts: PolicyInput['facts']): SensitiveCategory | undefined {
    const hit = sensitiveCategoryOf(facts)
    if (!hit) return undefined
    const relaxed = deps.sensitiveRelaxed?.() ?? new Set<SensitiveCategory>()
    return isRelaxable(hit.category) && relaxed.has(hit.category) ? undefined : hit.category
  }

  /**
   * SEAM3 DEVICE COLLECTOR of one step decision (today's evaluate / evaluateAs): the classification (classify + taint, device), the person's words and origins, the
   * saved and task rules as typed rows bound to this action, the company hits, the sensitive category. `finish` fills the card's display text back in and stamps the
   * person's rules that decided (evaluate only), exactly as today's evaluate did after deciding.
   */
  function stepCollect(i: PolicyInput, asClassIn?: ActionClass): StepCollected {
    const i0 = i
    const base = classifyForEvaluate(i)
    const userOrigins = [...(deps.guard?.userOrigins?.(i.runId) ?? []), ...(i.userOrigins ?? [])]
    const userMessages = [...(deps.guard?.userMessages?.(i.runId) ?? []), ...i.userMessages]
    const extra = { userOrigins, userMessages }
    const clock = typeof i.now === 'number' ? i.now : Date.now()
    const saved = rules.list()
    const taskRules = task.get(i.runId) ?? []
    const table: Rule[] = [...saved, ...taskRules]
    const home = i.homeProfileId
    const tabProfile = i.facts.profileId ?? home
    // GUARD U11: the reading and the class-free facts (the server computes the class from them); their string table is also the list of the record's display tokens
    let facts: { st: StringTable; tags: NonNullable<StepRecord['tags']>; fr: NonNullable<StepRecord['fr']>; rd: NonNullable<ReturnType<typeof readingOf>>; hit: TaintHit | null } | undefined
    if (deps.stepFacts ?? GUARD_CUT) {
      try {
        const rd = readingOf(RAW_OF.get(base) ?? base)
        const st = new StringTable()
        const wire = rd ? encodeStepTags(rd.structural, rd.tags, st) : undefined
        if (rd && wire) {
          const hit = taintHitOf(i)
          const fr = stepFactsOf(i, table, extra, st, {
            uploadPaths: rd.structural.uploadPaths, ...(hit ? { taint: hit.crossAccount ? ('cross_account' as const) : ('cross_site' as const) } : {}), ...(asClassIn !== undefined ? { asClass: asClassIn } : {}),
            tags: rd.tags, deviceOnly: rd.deviceOnly as unknown as { word(owner: object, key: string): string }, ...(i.seqDone ? { seqDone: i.seqDone } : {}),
          })
          if (stepTagsFit(wire) && stepFactsFit(fr)) facts = { st, tags: wire, fr, rd, hit }
        }
      } catch {
        facts = undefined // a step outside the bounds carries no facts: the server cannot compute its class and the device keeps its strict record
      }
    }
    const tokens: string[] = facts ? facts.st.list : []
    const build = (b: Classification, into: string[], i: PolicyInput = i0): StepRecord => {
    let main: EvalRecord
    let also: EvalRecord[] = []
    if (asClassIn !== undefined) {
      // R101 W-EFFECTS: the row of `actionClass` decides what this action turned out to do (typing that submits = "Submit a form"); R101 CARD: an "Add to cart" press's
      // held submit is the add to the basket. No rule-trigger stamps (the action's own evaluate() already stamped).
      const asClass: ActionClass = asClassIn === 'submit_form' && b.actionClass === 'click' && b.flags.cartAdd === true ? 'cart_add' : asClassIn
      const cls: Classification = { actionClass: asClass, tier: TIER_OF[asClass], why: `effect.${asClass}`, flags: b.flags }
      main = evalRecordOf(cls, i, table, extra, into)
    } else {
      main = evalRecordOf(b, i, table, extra, into)
      // a fill with several kinds of entries is judged as each entry would be on its own (the strictest wins)
      also = (b.flags.alsoClasses ?? []).map((c) => evalRecordOf(c, i, table, extra, into))
      // GUARD RULES3: every action class the step is or may be (submit a form by any means, click, open another website, download, new tab) is also judged, for the person's and the task's rules only (policy/action-also.ts)
      const more = actionAlso(actionShapeOf(i.facts), b)
      if (more.length > 0) also = [...also, ...keepWatched(more.map((c) => evalRecordOf(c, i, table, extra, into)), table)]
    }
    const siteOfCall = i.facts.origin ?? originOf(i.facts.url)
    const sensitive = sensitiveOf(i.facts)
    const seq = seqRecordOf(i.facts, main.inClass, i.seqDone) // CUT10 (row 10): the closed step names of this action and of what the task did before on the account
    return {
      v: 1,
      mode: asClassIn !== undefined ? 'as' : 'step',
      now: clock,
      rules: table.map((r) => stepRuleOf(r, home, tabProfile, i.runId)),
      saved: saved.map((_, n) => n),
      task: taskRules.map((_, n) => saved.length + n),
      main,
      also,
      hasSite: Boolean(siteOfCall),
      siteMatch: table.map((r, n) => n < saved.length && Boolean(siteOfCall) && Boolean(r.origin) && matchOriginPattern(r.origin as string, siteOfCall as string, false)),
      ...(b.flags.taint && asClassIn === undefined ? { taint: b.flags.taint.crossAccount ? ('cross_account' as const) : ('cross_site' as const) } : {}),
      kind: i.facts.kind,
      effectWrite: i.facts.effect === 'write',
      ...(sensitive ? { sensitive } : {}),
      ...(seq ? { seq } : {}),
    }
    }
    const record = build(base, tokens)
    // GUARD CUT9: the content-free reading behind the step's class (policy/tags/step-tags.ts), so the server runs the step reader's rules on it (shadow: the device keeps deciding on its own class)
    const reading = asClassIn === undefined ? stepTagsOf(RAW_OF.get(base) ?? base) : undefined
    if (reading && stepTagsFit(reading.wire)) record.tags = reading.wire // only a reading that fits its schema: the tags can never get a step record refused
    // GUARD U11: the richer reading (the address verdicts' typed flags, references into the table) and the class-free facts
    if (facts) {
      record.tags = facts.tags
      record.fr = facts.fr
    }
    const withClass = facts
      ? (stepCls: unknown): { record: StepRecord; cls: Classification } | undefined => {
          const f = facts as NonNullable<typeof facts>
          try {
            if (!stepClsFit(stepCls)) return undefined
            const cls = hydrateClassification(stepCls as Classification, { table: f.st.list, ...f.rd })
            // the answer's class (and every class of a batch fill) must be one the step's STRUCTURE allows (the strict stand-in's set): a server that names another one is not believed
            const maybe = strictClassOf(f.rd.structural, f.rd.tags).maybe
            if (![cls, ...(cls.flags.alsoClasses ?? [])].every((c) => maybe.has(c.actionClass))) return undefined
            // GUARD SRV4 (R6-07): the device's floors, per-class limits and journal read the STRICTER of the server's class and the class the device's own reading is certain of (guard/own-class.ts); a server class that covers the device's own claims changes nothing
            const own = taintApply(i, asClassIn === undefined ? strictenClass(cls, ownClaims(f.rd.structural, f.rd.tags)) : cls, f.hit)
            // the amount the device read counts only for a purchase (a cut device reads it whenever the step MAY be one): exactly what the server composes
            const { amountMinor: _amount, ...noAmount } = i
            // the same token list: the display words this record adds (a recipient, a label) are filled back by `finish` like the sent record's (the server's references stay below)
            const rec = build(own, f.st.list, own.actionClass === 'purchase' ? i : noAmount)
            return { record: { ...rec, tags: f.tags, fr: f.fr }, cls }
          } catch {
            return undefined
          }
        }
      : undefined
    const withStrict = facts && asClassIn === undefined
      ? (): StepRecord | undefined => {
          const f = facts as NonNullable<typeof facts>
          try {
            const cls = strictenClass(base, ownClaims(f.rd.structural, f.rd.tags))
            if (cls === base) return undefined
            const { amountMinor: _amount, ...noAmount } = i
            const rec = build(cls, f.st.list, cls.actionClass === 'purchase' ? i : noAmount)
            return { ...rec, tags: f.tags, fr: f.fr }
          } catch {
            return undefined
          }
        }
      : undefined
    return {
      ...(reading && record.tags ? { tagClass: reading.cls } : {}),
      ...(withClass ? { withClass, tokens } : {}),
      ...(withStrict ? { withStrict } : {}),
      record,
      finish(v: Verdict): Verdict {
        const out = fillDisplayTokens(v, tokens)
        noteSeqAnswer(i.facts, out.actionClass, out) // CUT10 (row 10): the pairs the decision named, kept for the question of this step
        if (asClassIn === undefined && stamp && out.ruleIds.length > 0) rules.stampTriggered(out.ruleIds.filter((id) => !id.startsWith('default.') && !id.startsWith('floor.') && !id.startsWith('posture.')))
        return out
      },
    }
  }

  /** SEAM3 DEVICE COLLECTOR of the effective-rules view of one site (today's explainSite): one record per listed class, the client decides the rows, the chips are built here. */
  function explainCollect({ origin, homeProfileId = 'home', posture = 'ask_first' }: { origin: string; homeProfileId?: string; posture?: PolicyInput['posture'] }): ExplainCollected {
    const page = originOf(origin) ?? origin
    const url = `${page}/`
    const relaxed = deps.sensitiveRelaxed?.() ?? new Set<SensitiveCategory>()
    const saved = rules.list()
    const tokens: string[] = []
    const facts = { tool: 'explain', kind: 'click' as const, effect: 'write' as const, url, origin: page }
    const input: PolicyInput = { facts, runId: 'explain', homeProfileId, posture, scopeOrigins: [page], userMessages: [], grants: { check: () => ({ ok: true }), flowAllowed: () => true, revoke: () => undefined }, now: Date.now() }
    const rowsIn = EXPLAIN_CLASSES.map((actionClass) => evalRecordOf({ actionClass, tier: TIER_OF[actionClass], why: 'explain', flags: {} }, input, saved, {}, tokens))
    const sensitive = sensitiveOf(facts)
    const record: ExplainRecord = { v: 1, rules: saved.map((r) => stepRuleOf(r, homeProfileId, homeProfileId, 'explain')), saved: saved.map((_, n) => n), rows: rowsIn, ...(sensitive ? { sensitive } : {}) }
    return { record, finish: (grid) => explanationOf(page, url, relaxed, saved, grid) }
  }

  function explanationOf(page: string, url: string, relaxed: ReadonlySet<SensitiveCategory>, saved: readonly Rule[], grid: SiteGrid): SiteExplanation {
      const rows: EffectiveRow[] = grid.rows.map((r) => ({ actionClass: r.actionClass as ActionClass, decision: r.verdict, locked: r.locked, ruleIds: r.ruleIds, reasonTpl: r.reasonTpl, layer: r.layer }))
      const hit = sensitiveCategoryOfUrl(url)
      const pack = hit ? SENSITIVE_PACKS.find((p) => p.id === hit.category) : undefined
      const plain = rows.find((r) => r.actionClass === 'click')
      const readOnly = saved.some((r) => r.readOnly === true && r.scope === 'website' && !!r.origin && matchOriginPattern(r.origin, page, false))
      const posture2: SiteExplanation['posture'] =
        plain?.decision === 'block'
          ? 'blocked'
          : hit && !(isRelaxable(hit.category) && relaxed.has(hit.category))
            ? 'sensitive'
            : readOnly
              ? 'read_only'
              : plain?.decision === 'ask'
                ? 'ask'
                : 'allowed'
      const savedRuleIds = saved
        .filter((r) => (r.scope === 'website' && r.origin && matchOriginPattern(r.origin, page, false)) || (r.scope === 'element' && r.element && matchOriginPattern(r.element.origin, page, false)))
        .map((r) => r.id)
      return {
        origin: page,
        posture: posture2,
        ...(hit && pack ? { sensitive: { ...hit, label: pack.label, relaxable: pack.relaxable, relaxed: relaxed.has(hit.category) } } : {}),
        rows,
        savedRuleIds,
      }
  }
}

function decodeURIComponentSafe(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}
